import { statSync } from "node:fs"
import { Plugin } from "@opencode/plugin"
import { PromptLoggerDebugRpc } from "../protocol/debug-rpc"
import { errorMessage } from "../gui/lib/ui-support"
import { clearDebug, debugPath, debugSize, writeDebug } from "./debug"
import {
  CONTEXT_KINDS,
  type WriteError,
} from "./core"
import {
  COPY_CHUNK_CHARS,
  EVENT_COALESCE_MS,
  MAX_FULL_RECORD_BYTES,
  SECTION_CHUNK_CHARS,
} from "../gui/lib/log/limits"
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
  type ChunkRequest,
  type ChunkResponse,
  type ListRequest,
  type ListResponse,
  type ReadRequest,
  type ReadResponse,
  type SearchRequest,
  type SearchResponse,
  type SectionsRequest,
  type SectionsResponse,
  type SettingsResponse,
  type StatusResponse,
  type TruncateRequest,
  type TruncateResponse,
  type UpdateSessionScopeRequest,
  type UpdateSessionScopeResponse,
} from "../protocol/rpc"
import {
  PREVIEW_LIMIT,
  createJsonReader,
  previewSections,
  sectionsFor,
} from "../gui/lib/view-model"
import {
  SETTINGS_KEY,
  defaultSettings,
  isValidSettings,
  sanitizeSettings,
  type Settings,
} from "../gui/lib/settings"
import {
  SESSION_SCOPE_KEY,
  SESSION_SCOPE_RESTORE_KEY,
  changeSessionScope,
  emptySessionScope,
  parseScopeRestore,
  serializeSessionScope,
  sessionAllowed,
  type SessionScope,
} from "../gui/lib/session-scope"
import { createRuntimeState } from "./runtime-state"
import { createHeartbeatRuntime, registerIdleHeartbeatHook } from "./heartbeat"
import { PLUGIN_VERSION } from "../protocol/version"

type Registration = { dispose: () => Promise<void> }
type EventSink = {
  emit(name: "changed", data: ChangedEvent): Promise<void>
  emit(name: "settingsChanged", data: SettingsResponse): Promise<void>
}
type ErrorContext = {
  error: (type: "io" | "not_found" | "bad_request" | "forbidden", message: string, data: {}) => unknown
}

function rpcFailure(context: ErrorContext, error: unknown): never {
  if (error instanceof LogError) {
    return context.error(error.code, error.message, {}) as never
  }
  return context.error("io", "the prompt store is unavailable", {}) as never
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
  id: "greenscape.prompt-logger",
  async setup(ctx) {
    function logError(message: string, cause: unknown): void {
      writeDebug("error", message, errorMessage(cause))
      console.error(`[prompt-logger] ${message}`, cause)
    }

    function debugLog(enabled: boolean, message: string, details?: Record<string, unknown>): void {
      if (!enabled) return
      let text: string | undefined
      if (details !== undefined) {
        try {
          text = JSON.stringify(details)
        } catch {
          text = "[unserializable details]"
        }
      }
      writeDebug("debug", message, text)
    }

    // The server storage is the only source of truth. The configuration file
    // registers the plugin; it does not carry settings.
    let initialSettings: Settings
    try {
      const stored = await ctx.storage.get(SETTINGS_KEY)
      initialSettings = sanitizeSettings(stored)
      if (stored === undefined || !isValidSettings(stored)) {
        try {
          await ctx.storage.set(SETTINGS_KEY, initialSettings)
        } catch (error) {
          logError("could not persist the initial settings", error)
        }
      }
    } catch (error) {
      logError("could not read settings", error)
      initialSettings = sanitizeSettings(undefined)
    }

    const root = resolveLogDirectory(
      initialSettings.directory === "" ? undefined : initialSettings.directory,
      ctx.location?.directory,
    )

    debugLog(initialSettings.debug, "settings loaded", {
      enabled: initialSettings.enabled,
      http: initialSettings.http,
      directory: initialSettings.directory,
    })

    const runtime = createRuntimeState(
      initialSettings,
      {
        settings: async () => {
          const stored = await ctx.storage.get(SETTINGS_KEY)
          if (stored !== undefined) return stored
          // If the first-run write failed, keep the defaults instead of
          // dropping the runtime to an empty value.
          return initialSettings
        },
        scope: () => ctx.storage.get(SESSION_SCOPE_KEY),
      },
      {
        onError: (source, error) => {
          const label = source === "settings" ? "settings" : "the session scope"
          logError(`could not read ${label}`, error)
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

    const emitSettings = async (): Promise<void> => {
      if (events === null) return
      try {
        await events.emit("settingsChanged", {
          settings: runtime.settings,
          sessionScope: runtime.scope,
        })
      } catch {
        // The event stream is best-effort; clients also read the settings.
      }
    }

    const reportError = (error: unknown): void => {
      lastWriteError = {
        at: new Date().toISOString(),
        message: errorMessage(error),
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

    const heartbeat = await createHeartbeatRuntime(ctx as unknown as import("./heartbeat").HeartbeatCtx)

    if (heartbeat !== null) {
      try {
        await heartbeat.flushSetup()
      } catch (error: unknown) {
        logError("could not write greenscape heartbeat (setup)", error)
      }
    }

    const registrations: Registration[] = []
    for (const kind of CONTEXT_KINDS) {
      registrations.push(
        await ctx.session.hook(kind, async (event) => {
          if (heartbeat !== null) {
            void heartbeat.touchModelHook(kind, event as unknown as Record<string, unknown>)
          }
          await runtime.refresh()
          if (!runtime.settings.enabled || !runtime.settings.capture) return
          if (!sessionAllowed(runtime.scope, event.sessionID)) return
          writer.writeAssembled(kind, event)
        }),
      )
    }
    registrations.push(
      await ctx.session.hook("http.request", async (event) => {
        await runtime.refresh()
        if (!runtime.settings.enabled || !runtime.settings.capture || !runtime.settings.http) return
        if (!sessionAllowed(runtime.scope, event.sessionID)) return
        await writer.writeHttp(event)
      }),
    )

    const retentionPolicy = () => resolveRetention(runtime.settings)

    const prune = async (): Promise<void> => {
      await runtime.refresh()
      if (!runtime.settings.enabled) return
      try {
        v2Prune(root, retentionPolicy(), writer.active)
      } catch (error) {
        logError("retention failed", error)
      }
    }
    const initialPrune = setTimeout(() => void prune(), 5_000)
    ;(initialPrune as { unref?: () => void }).unref?.()
    const pruneTimer = setInterval(() => void prune(), 60 * 60 * 1000)
    ;(pruneTimer as { unref?: () => void }).unref?.()

    const scopeRestoreLabel = "the session scope restore marker"

    /** Persist one storage value; the RPC message is stable for every caller. */
    const persist = async (
      key: string,
      value: Parameters<typeof ctx.storage.set>[1],
      label: string,
    ): Promise<string | null> => {
      try {
        await ctx.storage.set(key, value)
        return null
      } catch (error) {
        logError(`could not persist ${label}`, error)
        return `could not persist ${label}`
      }
    }

    const clearStored = async (key: string, label: string): Promise<string | null> => {
      try {
        await ctx.storage.remove(key)
        return null
      } catch (error) {
        logError(`could not clear ${label}`, error)
        return `could not clear ${label}`
      }
    }

    const readScopeRestore = async (): Promise<SessionScope | undefined> => {
      try {
        return parseScopeRestore(await ctx.storage.get(SESSION_SCOPE_RESTORE_KEY))
      } catch (error) {
        logError(`could not read ${scopeRestoreLabel}`, error)
        return undefined
      }
    }

    /**
     * Undo an arm that turned capture on. Capture goes off before the scope
     * widens: a failure must never leave logging on with every session allowed.
     */
    const restoreScopeState = async (restore: SessionScope): Promise<string | null> => {
      const nextSettings = { ...runtime.settings, capture: false }
      const settingsFailure = await persist(SETTINGS_KEY, nextSettings, "settings")
      if (settingsFailure !== null) return settingsFailure
      runtime.applySettings(nextSettings)
      const scopeFailure = await persist(SESSION_SCOPE_KEY, serializeSessionScope(restore), "the session scope")
      if (scopeFailure !== null) return scopeFailure
      runtime.applyScope(restore)
      // A stale marker only repeats this same restore, so this is best-effort.
      await clearStored(SESSION_SCOPE_RESTORE_KEY, scopeRestoreLabel)
      return null
    }

    /**
     * Apply a scope transition. An explicit transition drops the restore
     * marker; an arm that turns logging on writes it before enabling, so a
     * later disarm can undo the whole arm.
     */
    const advanceScopeState = async (
      request: UpdateSessionScopeRequest,
      previousScope: SessionScope,
      next: SessionScope,
      wasEnabled: boolean,
    ): Promise<string | null> => {
      if (request.action !== "only" && request.action !== "disarm") {
        const clearFailure = await clearStored(SESSION_SCOPE_RESTORE_KEY, scopeRestoreLabel)
        if (clearFailure !== null) return clearFailure
      }
      const armEnables = request.action === "only" && !wasEnabled
      if (armEnables) {
        const markerFailure = await persist(
          SESSION_SCOPE_RESTORE_KEY,
          serializeSessionScope(previousScope),
          scopeRestoreLabel,
        )
        if (markerFailure !== null) return markerFailure
      }
      const scopeFailure = await persist(SESSION_SCOPE_KEY, serializeSessionScope(next), "the session scope")
      if (scopeFailure !== null) return scopeFailure
      runtime.applyScope(next)
      if (armEnables) {
        const nextSettings = { ...runtime.settings, capture: true }
        const settingsFailure = await persist(SETTINGS_KEY, nextSettings, "settings")
        if (settingsFailure !== null) return settingsFailure
        runtime.applySettings(nextSettings)
      }
      return null
    }

    const registration = await ctx.rpc
      .register(PromptLogger, {
        version: async () => ({ version: PLUGIN_VERSION }),
        status: async (): Promise<StatusResponse> => {
          await runtime.refresh(true)
          const settings = runtime.settings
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
              ...settings,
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

        sections: async (input, context): Promise<SectionsResponse> => {
          try {
            const key = (input as SectionsRequest).key
            if (typeof key !== "string" || key === "") {
              return context.error("bad_request", "sections needs a key", {}) as never
            }
            const result = v2Read(root, key, MAX_FULL_RECORD_BYTES)
            if (result.notFound) return context.error("not_found", "log entry not found", {}) as never
            const sections =
              result.record === null
                ? [
                    {
                      title: result.truncated ? "Record (truncated)" : "Record",
                      text: "the record could not be read",
                      tone: "warning" as const,
                      language: "text" as const,
                      expandable: false,
                    },
                  ]
                : previewSections(
                    sectionsFor(result.record, PREVIEW_LIMIT, {
                      httpEnabled: runtime.settings.http,
                      full: true,
                    }),
                  )
            return {
              sections,
              bytes: result.bytes,
              truncated: result.truncated,
              fullBytes: result.fullBytes,
              paths: result.paths,
            }
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        chunk: async (input, context): Promise<ChunkResponse> => {
          try {
            const request = input as ChunkRequest
            if (typeof request.key !== "string" || request.key === "") {
              return context.error("bad_request", "chunk needs a key", {}) as never
            }
            const chunkIndex = Number.isInteger(request.chunk) ? request.chunk : Math.trunc(request.chunk)
            if (!Number.isFinite(chunkIndex) || chunkIndex < 0 || chunkIndex > 100_000) {
              return context.error("bad_request", "invalid chunk index", {}) as never
            }
            const result = v2Read(root, request.key, MAX_FULL_RECORD_BYTES)
            if (result.notFound) return context.error("not_found", "log entry not found", {}) as never
            if (result.record === null) return { text: "", done: true }

            if (request.section === undefined) {
              const reader = createJsonReader(result.record, COPY_CHUNK_CHARS)
              let chunk = reader.next(COPY_CHUNK_CHARS)
              for (let index = 0; index < chunkIndex && !chunk.done; index += 1) {
                chunk = reader.next(COPY_CHUNK_CHARS)
              }
              return { text: chunk.text, done: chunk.done }
            }

            if (!Number.isInteger(request.section) || request.section < 0) {
              return context.error("bad_request", "invalid section index", {}) as never
            }
            const sections = sectionsFor(result.record, PREVIEW_LIMIT, {
              httpEnabled: runtime.settings.http,
              full: true,
            })
            const section = sections[request.section]
            if (section === undefined || section.open === undefined) return { text: "", done: true }
            const reader = section.open()
            let chunk = reader.next(SECTION_CHUNK_CHARS)
            for (let index = 0; index < chunkIndex && !chunk.done; index += 1) {
              chunk = reader.next(SECTION_CHUNK_CHARS)
            }
            return { text: chunk.text, done: chunk.done }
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
          if (!runtime.settings.maintenance) {
            return context.error("forbidden", "delete actions are disabled", {}) as never
          }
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

        getSettings: async (): Promise<SettingsResponse> => {
          await runtime.refresh(true)
          return { settings: runtime.settings, sessionScope: runtime.scope }
        },

        setSettings: async (input, context): Promise<SettingsResponse> => {
          const request = (input as { settings?: unknown }).settings
          if (!isValidSettings(request)) return context.error("bad_request", "invalid settings", {}) as never
          const next = sanitizeSettings(request)
          // Another location may have changed capture since this location last
          // read it; use the current value for the prune decision.
          await runtime.refresh(true)
          const wasCapturing = runtime.settings.capture
          // An explicit capture change is the user's decision: a later disarm
          // must not undo it. Clear the marker before writing settings, so a
          // failed removal leaves both the storage and the marker intact.
          if (next.capture !== wasCapturing) {
            const clearFailure = await clearStored(SESSION_SCOPE_RESTORE_KEY, scopeRestoreLabel)
            if (clearFailure !== null) return context.error("io", clearFailure, {}) as never
          }
          const persistFailure = await persist(SETTINGS_KEY, next, "settings")
          if (persistFailure !== null) return context.error("io", persistFailure, {}) as never
          runtime.applySettings(next)
          debugLog(next.debug, "settings saved", {
            enabled: next.enabled,
            capture: next.capture,
            http: next.http,
            diskBudget: next.diskBudget,
            retentionMaxAgeDays: next.retentionMaxAgeDays,
            retentionMaxSessions: next.retentionMaxSessions,
          })
          if (!wasCapturing && next.capture) void prune()
          await emitSettings()
          return { settings: runtime.settings, sessionScope: runtime.scope }
        },

        resetSettings: async (_input, context): Promise<SettingsResponse> => {
          debugLog(runtime.settings.debug, "settings reset")
          const next = defaultSettings()
          try {
            await ctx.storage.set(SETTINGS_KEY, next)
            await ctx.storage.remove(SESSION_SCOPE_KEY)
            await ctx.storage.remove(SESSION_SCOPE_RESTORE_KEY)
          } catch (error) {
            logError("could not reset settings", error)
            return context.error("io", "could not reset settings", {}) as never
          }
          const wasCapturing = runtime.settings.capture
          runtime.applySettings(next)
          runtime.applyScope(emptySessionScope())
          if (!wasCapturing && next.capture) void prune()
          await emitSettings()
          return { settings: runtime.settings, sessionScope: runtime.scope }
        },

        updateSessionScope: async (input, context): Promise<UpdateSessionScopeResponse> => {
          const request = input as UpdateSessionScopeRequest
          if (!validSessionScopeInput(request)) {
            return context.error("bad_request", "invalid session scope", {}) as never
          }
          // The scope and the capture switch may have been changed elsewhere;
          // compute the transition from the current state, not a stale copy.
          await runtime.refresh(true)
          const previousScope = runtime.scope
          const wasCapturing = runtime.settings.capture
          const next = changeSessionScope(previousScope, request)

          // Only the disarm that empties the selection can undo an arm. The
          // marker implies the capture switch was off before that arm; a disarm
          // with logging already on keeps the documented pause instead.
          const restore =
            request.action === "disarm" && next.mode === "only" && next.sessions.length === 0
              ? await readScopeRestore()
              : undefined
          const failure =
            restore !== undefined
              ? await restoreScopeState(restore)
              : await advanceScopeState(request, previousScope, next, wasCapturing)
          if (failure !== null) return context.error("io", failure, {}) as never

          if (!wasCapturing && runtime.settings.capture) void prune()
          await emitSettings()
          return { sessionScope: runtime.scope, settings: runtime.settings }
        },
      })
      .catch((error: unknown) => {
        logError("could not register the viewer rpc", error)
        return null
      })

    if (registration !== null) events = registration.events as unknown as EventSink

    if (heartbeat !== null) {
      try {
        const idleHook = await registerIdleHeartbeatHook(
          ctx as unknown as import("./heartbeat").HeartbeatCtx,
          heartbeat,
        )
        if (idleHook !== null) registrations.push(idleHook)
      } catch (error) {
        logError("could not register greenscape heartbeat idle hook", error)
      }
    }

    await ctx.rpc.register(PromptLoggerDebugRpc, {
      info: async () => ({ path: debugPath(), bytes: debugSize() }),
      write: async (input) => {
        const value = input as { level?: unknown; message?: unknown; details?: unknown }
        if (value.level === "debug" || value.level === "warn" || value.level === "error") {
          if (typeof value.message === "string") {
            writeDebug(value.level, value.message, typeof value.details === "string" ? value.details : undefined)
          }
        }
        return {}
      },
      clear: async () => {
        clearDebug()
        return {}
      },
    })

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
      heartbeat?.dispose()
    }
  },
})
