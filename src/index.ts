import { statSync } from "node:fs"
import { Plugin } from "@opencode/plugin"
import {
  CONTEXT_KINDS,
  type Options,
  type WriteError,
} from "./core"
import { EVENT_COALESCE_MS } from "./log/limits"
import { LogError } from "./log/errors"
import { inspectPath, resolveLogDirectory } from "./log/paths"
import {
  createV2Writer,
  disarmV2,
  invalidateV2,
  isV2Armed,
  resolveRetention,
  v2Delete,
  v2List,
  v2Prune,
  v2Read,
  v2Search,
  v2Status,
} from "./log/v2"
import {
  CONTRACT_VERSION,
  PromptLogger,
  type ChangedEvent,
  type ChangedReason,
  type ListRequest,
  type ListResponse,
  type ReadRequest,
  type ReadResponse,
  type ResetSettingsResponse,
  type SearchRequest,
  type SearchResponse,
  type StatusResponse,
  type TruncateRequest,
  type TruncateResponse,
  type UpdateSessionScopeRequest,
  type UpdateSessionScopeResponse,
  type UpdateSettingsRequest,
  type UpdateSettingsResponse,
} from "./rpc"
import {
  LEGACY_SETTINGS_KEY,
  SETTINGS_KEY,
  overridesForStorage,
  parseOverrides,
  settingsView,
} from "./settings"
import {
  SESSION_SCOPE_KEY,
  changeSessionScope,
  sessionAllowed,
} from "./session-scope"
import { createRuntimeState } from "./runtime-state"

type Registration = { dispose: () => Promise<void> }
type EventSink = { emit: (name: "changed", data: ChangedEvent) => Promise<void> }
type ErrorContext = {
  error: (type: "io" | "not_found" | "bad_request" | "forbidden", message: string, data: {}) => unknown
}

function rpcFailure(context: ErrorContext, error: unknown): never {
  if (error instanceof LogError) {
    return context.error(error.code, error.message, {}) as never
  }
  return context.error("io", "the prompt store is unavailable", {}) as never
}

function originOf(options: Options): "config" | "default" {
  return options.directory !== undefined && options.directory !== "" ? "config" : "default"
}

/**
 * The RPC schema already rejects these, but the handler validates again: a
 * stored value can be dropped silently, while a user action must fail loudly.
 */
function validSettingsInput(input: UpdateSettingsRequest): boolean {
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") return false
  if (input.http !== undefined && typeof input.http !== "boolean") return false
  for (const value of [input.diskBudget, input.rotateBytes]) {
    if (value !== undefined) {
      if (value !== false && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
        return false
      }
    }
  }
  if (
    input.retentionMaxAgeDays !== undefined &&
    (typeof input.retentionMaxAgeDays !== "number" ||
      !Number.isFinite(input.retentionMaxAgeDays) ||
      input.retentionMaxAgeDays < 0)
  ) {
    return false
  }
  if (
    input.retentionMaxSessions !== undefined &&
    (typeof input.retentionMaxSessions !== "number" ||
      !Number.isFinite(input.retentionMaxSessions) ||
      input.retentionMaxSessions < 0)
  ) {
    return false
  }
  return true
}

/**
 * A scope change is one of three actions or one of two modes. Mixing both is
 * ambiguous, and selecting a session needs a real ID.
 */
function validSessionScopeInput(input: UpdateSessionScopeRequest): boolean {
  if (input.mode !== undefined && input.mode !== "all" && input.mode !== "only") return false
  if (input.action !== undefined && input.action !== "only" && input.action !== "disarm" && input.action !== "clear") {
    return false
  }
  if (input.mode !== undefined && input.action !== undefined) return false
  if (input.mode === undefined && input.action === undefined) return false
  if (input.sessionID !== undefined) {
    if (typeof input.sessionID !== "string" || input.sessionID.length > 200) return false
  }
  if (input.action === "only" || input.action === "disarm") {
    if (typeof input.sessionID !== "string" || input.sessionID.trim() === "") return false
  }
  return true
}

/**
 * Capture what is actually sent to the model: `event.system` is the fully
 * assembled system prompt (agent prompt + environment + AGENTS.md + skills),
 * and the `http.request` body is the provider-level payload after lowering.
 * Both are read-only observations; nothing is rewritten.
 *
 * The store is per session: message and system dedupe, one request line per
 * model call and the raw HTTP body as a gzip/binary blob. The viewer RPC is
 * registered even when logging is disabled.
 */
export default Plugin.define({
  id: "prompt-logger",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    if ("file" in options) {
      console.warn("prompt-logger: the 'file' option is no longer supported; set 'directory' instead")
    }
    const configured = options.directory !== undefined && options.directory !== ""
    const root = resolveLogDirectory(configured ? options.directory : undefined, ctx.location?.directory)
    const maintenance = options.maintenance !== false

    const runtime = createRuntimeState(
      options,
      {
        settings: async () => {
          let stored = await ctx.storage.get(SETTINGS_KEY)
          if (stored === undefined) stored = await ctx.storage.get(LEGACY_SETTINGS_KEY)
          return stored
        },
        scope: () => ctx.storage.get(SESSION_SCOPE_KEY),
      },
      {
        onError: (source, error) => {
          const label = source === "settings" ? "settings" : "the session scope"
          console.error(`prompt-logger: could not read ${label}: ${String(error)}`)
        },
      },
    )
    await runtime.refresh(true)

    let lastWriteAt: string | null = null
    let lastWriteError: WriteError | null = null
    let events: EventSink | null = null
    let notifyTimer: ReturnType<typeof setTimeout> | null = null
    let pendingReason: ChangedReason | null = null

    const notify = (reason: ChangedReason): void => {
      // Without a viewer there is nobody to notify; the first viewer builds
      // its page from disk and does not need a replay of past writes.
      if (!isV2Armed(root)) return
      pendingReason = reason
      if (notifyTimer !== null) return
      notifyTimer = setTimeout(() => {
        notifyTimer = null
        const pending = pendingReason
        pendingReason = null
        if (events === null || pending === null) return
        void events
          .emit("changed", { store: root, reason: pending, at: new Date().toISOString() })
          .catch(() => {})
      }, EVENT_COALESCE_MS)
      ;(notifyTimer as { unref?: () => void }).unref?.()
    }

    const reportError = (error: unknown): void => {
      lastWriteError = {
        at: new Date().toISOString(),
        message: error instanceof Error ? error.message : String(error),
      }
      notify("error")
    }

    const writer = createV2Writer(root, {
      onWrite: (written) => {
        lastWriteAt = written.at
        lastWriteError = null
        notify("append")
      },
      onError: reportError,
    })

    const registrations: Registration[] = []
    for (const kind of CONTEXT_KINDS) {
      registrations.push(
        await ctx.session.hook(kind, async (event) => {
          await runtime.refresh()
          if (!runtime.effective.enabled) return
          if (!sessionAllowed(runtime.scope, event.sessionID)) return
          writer.writeAssembled(kind, event)
        }),
      )
    }
    registrations.push(
      await ctx.session.hook("http.request", async (event) => {
        await runtime.refresh()
        if (!runtime.effective.enabled || !runtime.effective.http) return
        if (!sessionAllowed(runtime.scope, event.sessionID)) return
        await writer.writeHttp(event)
      }),
    )

    const retentionPolicy = () => {
      const base = resolveRetention(options, runtime.effective.diskBudget)
      const total =
        runtime.overrides.diskBudget === undefined
          ? base.maxTotalBytes
          : runtime.effective.diskBudget > 0
            ? runtime.effective.diskBudget
            : Number.POSITIVE_INFINITY
      return {
        maxTotalBytes: total,
        maxAgeDays: runtime.effective.retentionMaxAgeDays,
        maxSessions:
          runtime.effective.retentionMaxSessions === 0
            ? Number.POSITIVE_INFINITY
            : runtime.effective.retentionMaxSessions,
      }
    }

    const prune = async (): Promise<void> => {
      await runtime.refresh()
      if (!runtime.effective.enabled) return
      try {
        v2Prune(root, retentionPolicy(), writer.active)
      } catch (error) {
        console.error(`prompt-logger: retention failed: ${String(error)}`)
      }
    }
    const initialPrune = setTimeout(() => void prune(), 5_000)
    ;(initialPrune as { unref?: () => void }).unref?.()
    const pruneTimer = setInterval(() => void prune(), 60 * 60 * 1000)
    ;(pruneTimer as { unref?: () => void }).unref?.()

    const registration = await ctx.rpc
      .register(PromptLogger, {
        status: async (): Promise<StatusResponse> => {
          await runtime.refresh(true)
          const settings = settingsView(options, runtime.overrides)
          const info = v2Status(root)
          const policy = retentionPolicy()
          const state = inspectPath(root)
          const stats = (() => {
            try {
              return statSync(root)
            } catch {
              return null
            }
          })()
          return {
            version: CONTRACT_VERSION,
            store: {
              path: root,
              exists: stats !== null,
              bytes: info.bytes,
              mtimeMs: stats?.mtimeMs ?? null,
              directory: stats?.isDirectory() ?? false,
              symlink: state.symlink,
              mode: state.mode,
              directoryMode: state.directoryMode,
              warnings: info.warnings,
            },
            settings: {
              enabled: settings.enabled,
              http: settings.http,
              diskBudget: settings.diskBudget,
              directory: { value: root, origin: originOf(options) },
              maintenance,
              retentionMaxAgeDays: settings.retentionMaxAgeDays,
              retentionMaxSessions: settings.retentionMaxSessions,
              retention: {
                maxTotalBytes: Number.isFinite(policy.maxTotalBytes) ? policy.maxTotalBytes : null,
                maxAgeDays: policy.maxAgeDays,
                maxSessions: Number.isFinite(policy.maxSessions) ? policy.maxSessions : null,
              },
            },
            sessionScope: runtime.scope,
            cache: {
              requests: info.requests,
              requestBytes: info.requestBytes,
              lastScanMs: info.lastScanMs,
              error: info.error,
            },
            lastWriteAt,
            lastWriteError,
          }
        },

        list: async (input): Promise<ListResponse> => {
          return v2List(root, input as ListRequest)
        },

        read: async (input, context): Promise<ReadResponse> => {
          try {
            const key = (input as ReadRequest).key
            if (key === undefined) {
              return context.error("bad_request", "a read needs a key", {}) as never
            }
            const result = v2Read(root, key, (input as ReadRequest).maxBytes)
            if (result.notFound) return context.error("not_found", "log entry not found", {}) as never
            return {
              record: result.record,
              bytes: result.bytes,
              truncated: result.truncated,
              moreAvailable: result.moreAvailable,
              fullBytes: result.fullBytes,
              paths: result.paths,
            }
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        search: async (input, context): Promise<SearchResponse> => {
          try {
            return await v2Search(root, input as SearchRequest, context.signal)
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        truncate: async (input, context): Promise<TruncateResponse> => {
          if (!maintenance) return context.error("forbidden", "maintenance is disabled", {}) as never
          try {
            const request = input as TruncateRequest
            if (request.target === "current" && request.sessionID === undefined) {
              return context.error("bad_request", "sessionID is required to delete one session", {}) as never
            }
            const bytesFreed = v2Delete(root, request.target, request.sessionID)
            invalidateV2(root)
            notify("truncate")
            return { target: request.target, bytesFreed }
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        updateSettings: async (input, context): Promise<UpdateSettingsResponse> => {
          const request = input as UpdateSettingsRequest
          if (!validSettingsInput(request)) return context.error("bad_request", "invalid settings", {}) as never
          // Another location may have changed the storage since this one read
          // it; merge against the current values instead of its stale copy.
          await runtime.refresh(true)
          const next = parseOverrides({ ...runtime.overrides, ...request })
          if (next === null) return context.error("bad_request", "invalid settings", {}) as never
          try {
            await ctx.storage.set(SETTINGS_KEY, overridesForStorage(next))
          } catch (error) {
            console.error(`prompt-logger: could not persist settings: ${String(error)}`)
            return context.error("io", "could not persist settings", {}) as never
          }
          const wasEnabled = runtime.effective.enabled
          runtime.applySettings(next)
          if (!wasEnabled && runtime.effective.enabled) void prune()
          return { overrides: runtime.overrides, effective: runtime.effective }
        },

        resetSettings: async (_input, context): Promise<ResetSettingsResponse> => {
          try {
            await ctx.storage.remove(SETTINGS_KEY)
            await ctx.storage.remove(LEGACY_SETTINGS_KEY)
            await ctx.storage.remove(SESSION_SCOPE_KEY)
          } catch (error) {
            console.error(`prompt-logger: could not reset settings: ${String(error)}`)
            return context.error("io", "could not reset settings", {}) as never
          }
          const wasEnabled = runtime.effective.enabled
          runtime.reset()
          if (!wasEnabled && runtime.effective.enabled) void prune()
          return { overrides: runtime.overrides, effective: runtime.effective }
        },

        updateSessionScope: async (input, context): Promise<UpdateSessionScopeResponse> => {
          const request = input as UpdateSessionScopeRequest
          if (!validSessionScopeInput(request)) {
            return context.error("bad_request", "invalid session scope", {}) as never
          }
          // The scope and the master switch may have been changed elsewhere;
          // compute the transition from the current state, not a stale copy.
          await runtime.refresh(true)
          const next = changeSessionScope(runtime.scope, request)

          // Persist the limited scope before enabling logging: if the settings
          // write fails, logging stays off instead of falling back to all.
          try {
            await ctx.storage.set(SESSION_SCOPE_KEY, { mode: next.mode, sessions: next.sessions })
          } catch (error) {
            console.error(`prompt-logger: could not persist the session scope: ${String(error)}`)
            return context.error("io", "could not persist the session scope", {}) as never
          }
          runtime.applyScope(next)

          const wasEnabled = runtime.effective.enabled
          if (request.action === "only" && !runtime.effective.enabled) {
            const nextOverrides = { ...runtime.overrides, enabled: true }
            try {
              await ctx.storage.set(SETTINGS_KEY, overridesForStorage(nextOverrides))
            } catch (error) {
              console.error(`prompt-logger: could not persist settings: ${String(error)}`)
              return context.error("io", "could not persist settings", {}) as never
            }
            runtime.applySettings(nextOverrides)
          }
          if (!wasEnabled && runtime.effective.enabled) void prune()
          return { sessionScope: runtime.scope, effective: runtime.effective }
        },
      })
      .catch((error: unknown) => {
        console.error(`prompt-logger: could not register the viewer rpc: ${String(error)}`)
        return null
      })

    if (registration !== null) events = registration.events as unknown as EventSink

    return async () => {
      if (notifyTimer !== null) {
        clearTimeout(notifyTimer)
        notifyTimer = null
      }
      clearInterval(pruneTimer)
      clearTimeout(initialPrune)
      invalidateV2(root)
      disarmV2(root)
      await registration?.dispose()
      for (const hook of registrations) await hook.dispose()
    }
  },
})
