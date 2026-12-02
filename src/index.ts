import { statSync } from "node:fs"
import { Plugin } from "@opencode/plugin"
import {
  CONTEXT_KINDS,
  assembledRecord,
  createWriter,
  httpRecord,
  resolveFile,
  type Options,
  type WriteError,
} from "./core"
import { EVENT_COALESCE_MS } from "./log/limits"
import { rotateLog, truncateLog } from "./log/maintain"
import { inspectPath, resolveLogDirectory, type PathWarning } from "./log/paths"
import { LogError, clearReadCache, fileStatus, listLog, readLog, searchLog } from "./log/read"
import { invalidateIndex, indexInfo, isArmed } from "./log/scan"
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
  type RotateResponse,
  type SearchRequest,
  type SearchResponse,
  type StatusResponse,
  type TruncateRequest,
  type TruncateResponse,
  type UpdateSettingsRequest,
  type UpdateSettingsResponse,
} from "./rpc"
import {
  SETTINGS_KEY,
  mergeSettings,
  overridesForStorage,
  parseOverrides,
  settingsView,
  type EffectiveSettings,
  type SettingsOverrides,
} from "./settings"

type Registration = { dispose: () => Promise<void> }
type EventSink = { emit: (name: "changed", data: ChangedEvent) => Promise<void> }
type ErrorContext = {
  error: (type: "io" | "not_found" | "bad_request" | "forbidden", message: string, data: {}) => unknown
}
type LogFormat = "v1" | "v2"

function rpcFailure(context: ErrorContext, error: unknown): never {
  if (error instanceof LogError) {
    return context.error(error.code, error.message, {}) as never
  }
  return context.error("io", "the prompt log is unavailable", {}) as never
}

function sizeOf(file: string): number {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

function originOf(options: Options): "config" | "default" {
  const configuredFile = options.file !== undefined && options.file !== ""
  const configuredDirectory = options.directory !== undefined && options.directory !== ""
  return configuredDirectory || configuredFile ? "config" : "default"
}

function emptyFile(path: string) {
  return {
    path,
    exists: false,
    bytes: 0,
    mtimeMs: null,
    regular: false,
    symlink: false,
    mode: null,
    directoryMode: null,
    warnings: [] as readonly PathWarning[],
  }
}

/**
 * The RPC schema already rejects these, but the handler validates again: a
 * stored value can be dropped silently, while a user action must fail loudly.
 */
function validSettingsInput(input: UpdateSettingsRequest): boolean {
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") return false
  if (input.http !== undefined && typeof input.http !== "boolean") return false
  if (input.rotateBytes !== undefined) {
    if (
      input.rotateBytes !== false &&
      (typeof input.rotateBytes !== "number" || !Number.isFinite(input.rotateBytes) || input.rotateBytes < 0)
    ) {
      return false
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
 * Capture what is actually sent to the model: `event.system` is the fully
 * assembled system prompt (agent prompt + environment + AGENTS.md + skills),
 * and the `http.request` body is the provider-level payload after lowering.
 * Both are read-only observations; nothing is rewritten.
 *
 * v1 is the legacy single NDJSON file (`file`). v2 is the per-session store
 * (`directory`): message/system dedupe, one request line per model call and
 * the raw HTTP body as a gzip/binary blob. The viewer RPC is registered even
 * when logging is disabled.
 */
export default Plugin.define({
  id: "prompt-logger",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    const configuredFile = options.file !== undefined && options.file !== ""
    const configuredDirectory = options.directory !== undefined && options.directory !== ""
    const format: LogFormat = configuredFile && !configuredDirectory ? "v1" : "v2"
    const file = format === "v1" ? resolveFile(options, ctx.location?.directory) : ""
    const root = format === "v2" ? resolveLogDirectory(configuredDirectory ? options.directory : undefined, ctx.location?.directory) : ""
    const backup = format === "v1" ? `${file}.1` : ""
    const maintenance = options.maintenance !== false

    let overrides: SettingsOverrides = {}
    try {
      overrides = parseOverrides(await ctx.storage.get(SETTINGS_KEY)) ?? {}
    } catch (error) {
      console.error(`prompt-logger: could not read settings: ${String(error)}`)
    }
    let effective: EffectiveSettings = mergeSettings(options, overrides)

    let lastWriteAt: string | null = null
    let lastWriteError: WriteError | null = null
    let events: EventSink | null = null
    let notifyTimer: ReturnType<typeof setTimeout> | null = null
    let pendingReason: ChangedReason | null = null

    const notify = (reason: ChangedReason): void => {
      // Without a viewer there is nobody to notify; the first viewer builds
      // its page from disk and does not need a replay of past writes.
      if (format === "v1" ? !isArmed(file) : !isV2Armed(root)) return
      pendingReason = reason
      if (notifyTimer !== null) return
      notifyTimer = setTimeout(() => {
        notifyTimer = null
        const pending = pendingReason
        pendingReason = null
        if (events === null || pending === null) return
        const size = format === "v1" ? sizeOf(file) : 0
        void events
          .emit("changed", { file: format === "v1" ? file : root, size, reason: pending, at: new Date().toISOString() })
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

    const write =
      format === "v1"
        ? createWriter(file, () => effective.rotateBytes, {
            observe: (written) => {
              lastWriteAt = written.at
              lastWriteError = null
              if (!isArmed(file)) return
              if (written.rotated) {
                invalidateIndex(file)
                invalidateIndex(backup)
                clearReadCache()
                notify("rotate")
              } else {
                notify("append")
              }
            },
            onError: (error) => {
              lastWriteError = error
              notify("error")
            },
          })
        : null

    const v2 =
      format === "v2"
        ? createV2Writer(root, {
            onWrite: (written) => {
              lastWriteAt = written.at
              lastWriteError = null
              notify("append")
            },
            onError: reportError,
          })
        : null

    const registrations: Registration[] = []
    for (const kind of CONTEXT_KINDS) {
      registrations.push(
        await ctx.session.hook(kind, (event) => {
          if (!effective.enabled) return
          if (format === "v1") {
            write?.(assembledRecord(kind, event))
            return
          }
          v2?.writeAssembled(kind, event)
        }),
      )
    }
    registrations.push(
      await ctx.session.hook("http.request", async (event) => {
        if (!effective.enabled || !effective.http) return
        if (format === "v1") {
          write?.(await httpRecord(event))
          return
        }
        await v2?.writeHttp(event)
      }),
    )

    const retentionPolicy = () => {
      const base = resolveRetention(options, effective.rotateBytes)
      const total =
        overrides.rotateBytes === undefined
          ? base.maxTotalBytes
          : effective.rotateBytes > 0
            ? effective.rotateBytes
            : Number.POSITIVE_INFINITY
      return {
        maxTotalBytes: total,
        maxAgeDays: effective.retentionMaxAgeDays,
        maxSessions: effective.retentionMaxSessions === 0 ? Number.POSITIVE_INFINITY : effective.retentionMaxSessions,
      }
    }

    const prune = (): void => {
      if (format !== "v2" || v2 === null || !effective.enabled) return
      try {
        v2Prune(root, retentionPolicy(), v2.active)
      } catch (error) {
        console.error(`prompt-logger: v2 retention failed: ${String(error)}`)
      }
    }
    let pruneTimer: ReturnType<typeof setInterval> | null = null
    let initialPrune: ReturnType<typeof setTimeout> | null = null
    if (format === "v2") {
      initialPrune = setTimeout(prune, 5_000)
      ;(initialPrune as { unref?: () => void }).unref?.()
      pruneTimer = setInterval(prune, 60 * 60 * 1000)
      ;(pruneTimer as { unref?: () => void }).unref?.()
    }

    const registration = await ctx.rpc
      .register(PromptLogger, {
        status: async (): Promise<StatusResponse> => {
          const settings = settingsView(options, overrides)
          if (format === "v1") {
            return {
              version: CONTRACT_VERSION,
              format: "v1",
              file: fileStatus(file),
              backup: fileStatus(backup),
              settings: {
                enabled: settings.enabled,
                http: settings.http,
                rotateBytes: settings.rotateBytes,
                file: { value: file, origin: originOf(options) },
                maintenance,
                retentionMaxAgeDays: settings.retentionMaxAgeDays,
                retentionMaxSessions: settings.retentionMaxSessions,
                retention: { maxTotalBytes: null, maxAgeDays: 0, maxSessions: null },
              },
              index: indexInfo(file),
              lastWriteAt,
              lastWriteError,
            }
          }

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
            format: "v2",
            file: {
              path: root,
              exists: stats !== null,
              bytes: info.bytes,
              mtimeMs: stats?.mtimeMs ?? null,
              regular: stats?.isDirectory() ?? false,
              symlink: state.symlink,
              mode: state.mode,
              directoryMode: state.directoryMode,
              warnings: info.warnings,
            },
            backup: emptyFile(`${root}_backup`),
            settings: {
              enabled: settings.enabled,
              http: settings.http,
              rotateBytes: settings.rotateBytes,
              file: { value: root, origin: originOf(options) },
              maintenance,
              retentionMaxAgeDays: settings.retentionMaxAgeDays,
              retentionMaxSessions: settings.retentionMaxSessions,
              retention: {
                maxTotalBytes: Number.isFinite(policy.maxTotalBytes) ? policy.maxTotalBytes : null,
                maxAgeDays: policy.maxAgeDays,
                maxSessions: Number.isFinite(policy.maxSessions) ? policy.maxSessions : null,
              },
            },
            index: {
              armed: true,
              state: "warm",
              entries: info.requests,
              scannedTo: info.requestBytes,
              size: info.requestBytes,
              capped: false,
              lastScanMs: info.lastScanMs,
              error: info.error,
            },
            lastWriteAt,
            lastWriteError,
          }
        },

        list: async (input): Promise<ListResponse> => {
          if (format === "v2") {
            const result = v2List(root, input as ListRequest)
            return { ...result, warnings: [] }
          }
          return listLog(file, input as ListRequest)
        },

        read: async (input, context): Promise<ReadResponse> => {
          try {
            if (format === "v2") {
              const key = (input as ReadRequest).key
              if (key === undefined) {
                return context.error("bad_request", "a v2 read needs a key", {}) as never
              }
              const result = v2Read(root, key, (input as ReadRequest).maxBytes)
              if (result.notFound) return context.error("not_found", "log entry not found", {}) as never
              return {
                record: result.record,
                bytes: result.bytes,
                truncated: result.truncated,
                stale: result.stale,
                parseError: result.parseError,
                paths: result.paths,
              }
            }
            const legacy = input as ReadRequest
            if (legacy.offset === undefined || legacy.bytes === undefined) {
              return context.error("bad_request", "a v1 read needs offset and bytes", {}) as never
            }
            return await readLog(file, legacy as ReadRequest & { offset: number; bytes: number })
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        search: async (input, context): Promise<SearchResponse> => {
          try {
            if (format === "v2") {
              return await v2Search(root, input as SearchRequest, context.signal)
            }
            return await searchLog(file, input as SearchRequest, context.signal)
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        truncate: async (input, context): Promise<TruncateResponse> => {
          if (!maintenance) return context.error("forbidden", "maintenance is disabled", {}) as never
          try {
            const request = input as TruncateRequest
            if (format === "v2") {
              if (request.target === "current" && request.sessionID === undefined) {
                return context.error("bad_request", "sessionID is required for a v2 truncate", {}) as never
              }
              const bytesFreed = v2Delete(root, request.target, request.sessionID)
              invalidateV2(root)
              notify("truncate")
              return { target: request.target, bytesFreed }
            }
            const result = await truncateLog(file, request.target)
            notify("truncate")
            return result
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        rotate: async (_input, context): Promise<RotateResponse> => {
          if (!maintenance) return context.error("forbidden", "maintenance is disabled", {}) as never
          if (format === "v2") return { rotated: false, bytes: 0 }
          try {
            const result = await rotateLog(file)
            notify("rotate")
            return result
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        updateSettings: async (input, context): Promise<UpdateSettingsResponse> => {
          const request = input as UpdateSettingsRequest
          if (!validSettingsInput(request)) return context.error("bad_request", "invalid settings", {}) as never
          const next = parseOverrides({ ...overrides, ...request })
          if (next === null) return context.error("bad_request", "invalid settings", {}) as never
          try {
            await ctx.storage.set(SETTINGS_KEY, overridesForStorage(next))
          } catch (error) {
            console.error(`prompt-logger: could not persist settings: ${String(error)}`)
            return context.error("io", "could not persist settings", {}) as never
          }
          overrides = next
          const wasEnabled = effective.enabled
          effective = mergeSettings(options, overrides)
          if (!wasEnabled && effective.enabled) prune()
          return { overrides, effective }
        },

        resetSettings: async (_input, context): Promise<ResetSettingsResponse> => {
          try {
            await ctx.storage.remove(SETTINGS_KEY)
          } catch (error) {
            console.error(`prompt-logger: could not reset settings: ${String(error)}`)
            return context.error("io", "could not reset settings", {}) as never
          }
          overrides = {}
          const wasEnabled = effective.enabled
          effective = mergeSettings(options, overrides)
          if (!wasEnabled && effective.enabled) prune()
          return { overrides, effective }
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
      if (pruneTimer !== null) clearInterval(pruneTimer)
      if (initialPrune !== null) clearTimeout(initialPrune)
      if (format === "v2") {
        invalidateV2(root)
        disarmV2(root)
      }
      await registration?.dispose()
      for (const hook of registrations) await hook.dispose()
    }
  },
})
