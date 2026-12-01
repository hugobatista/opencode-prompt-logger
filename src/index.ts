import { statSync } from "node:fs"
import { Plugin } from "@opencode/plugin"
import {
  CONTEXT_KINDS,
  assembledRecord,
  createWriter,
  httpRecord,
  resolveFile,
  resolveRotateBytes,
  isEnabled,
  shouldLogHttp,
  type Options,
  type WriteError,
} from "./core"
import { EVENT_COALESCE_MS } from "./log/limits"
import { rotateLog, truncateLog } from "./log/maintain"
import { LogError, clearReadCache, fileStatus, listLog, readLog, searchLog } from "./log/read"
import { invalidateIndex, indexInfo, isArmed, noteWrite } from "./log/scan"
import { summarizeRecord } from "./log/summary"
import type { LogSource } from "./log/types"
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
  type RotateRequest,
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
  return options.file === undefined || options.file === "" ? "default" : "config"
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
  return true
}

/**
 * Capture what is actually sent to the model: `event.system` is the fully
 * assembled system prompt (agent prompt + environment + AGENTS.md + skills),
 * and the `http.request` body is the provider-level payload after lowering.
 * Both are read-only observations; nothing is rewritten.
 *
 * The same setup serves the viewer RPC. It stays registered when logging is
 * disabled, so the UI can still inspect the existing log and turn logging back
 * on. Hooks are always present and gated by a boolean; a disabled plugin does
 * no work on the request path.
 */
export default Plugin.define({
  id: "prompt-logger",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    const file = resolveFile(options, ctx.location?.directory)
    const backup = `${file}.1`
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
      // the index from the file and does not need a replay of past writes.
      if (!isArmed(file)) return
      pendingReason = reason
      if (notifyTimer !== null) return
      notifyTimer = setTimeout(() => {
        notifyTimer = null
        const pending = pendingReason
        pendingReason = null
        if (events === null || pending === null) return
        void events
          .emit("changed", { file, size: sizeOf(file), reason: pending, at: new Date().toISOString() })
          .catch(() => {})
      }, EVENT_COALESCE_MS)
      ;(notifyTimer as { unref?: () => void }).unref?.()
    }

    const write = createWriter(file, () => effective.rotateBytes, {
      observe: (written) => {
        lastWriteAt = written.at
        lastWriteError = null
        // Until a viewer opens, the hot path does not even build a summary.
        if (!isArmed(file)) return
        const summary = summarizeRecord(written.record, written.at)
        noteWrite(file, { ...summary, offset: written.offset, bytes: written.bytes }, written.rotated)
        if (written.rotated) {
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

    const registrations: Registration[] = []
    for (const kind of CONTEXT_KINDS) {
      registrations.push(
        await ctx.session.hook(kind, (event) => {
          if (!effective.enabled) return
          write(assembledRecord(kind, event))
        }),
      )
    }
    registrations.push(
      await ctx.session.hook("http.request", async (event) => {
        if (!effective.enabled || !effective.http) return
        write(await httpRecord(event))
      }),
    )

    const registration = await ctx.rpc
      .register(PromptLogger, {
        status: async (): Promise<StatusResponse> => {
          const settings = settingsView(options, overrides)
          return {
            version: CONTRACT_VERSION,
            file: fileStatus(file),
            backup: fileStatus(backup),
            settings: {
              enabled: settings.enabled,
              http: settings.http,
              rotateBytes: settings.rotateBytes,
              file: { value: file, origin: originOf(options) },
              maintenance,
            },
            index: indexInfo(file),
            lastWriteAt,
            lastWriteError,
          }
        },

        list: async (input): Promise<ListResponse> => {
          return listLog(file, input as ListRequest)
        },

        read: async (input, context): Promise<ReadResponse> => {
          try {
            return await readLog(file, input as ReadRequest)
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        search: async (input, context): Promise<SearchResponse> => {
          try {
            return await searchLog(file, input as SearchRequest, context.signal)
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        truncate: async (input, context): Promise<TruncateResponse> => {
          if (!maintenance) return context.error("forbidden", "maintenance is disabled", {}) as never
          try {
            const request = input as TruncateRequest
            const result = await truncateLog(file, request.target)
            notify("truncate")
            return result
          } catch (error) {
            return rpcFailure(context, error)
          }
        },

        rotate: async (_input, context): Promise<RotateResponse> => {
          if (!maintenance) return context.error("forbidden", "maintenance is disabled", {}) as never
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
          effective = mergeSettings(options, overrides)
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
          effective = mergeSettings(options, overrides)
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
      await registration?.dispose()
      for (const hook of registrations) await hook.dispose()
    }
  },
})
