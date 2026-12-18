import {
  CONTRACT_VERSION,
  PromptLoggerContract,
  type ChangedEvent,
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
  type SettingsChangedEvent,
  type SettingsResponse,
  type StatusResponse,
  type TruncateResponse,
  type UpdateSessionScopeRequest,
  type UpdateSessionScopeResponse,
  type VersionResponse,
} from "./lib/contracts"
import { PromptLoggerDebugContract, type DebugInfo } from "./lib/debug-contracts"
import { boundedString, clampInteger } from "./lib/log/limits"
import { clampList, clampRead, clampSearch } from "./lib/rpc-params"
import { parseSessionScope } from "./lib/session-scope"
import { pickSettings, settingsFromEnvelope, type Settings } from "./lib/settings"

export type RpcTarget = {
  readonly server?: string
  readonly directory?: string
}

function optionsOf(target: RpcTarget | undefined): ServerRequestOptions | undefined {
  if (target === undefined) return undefined
  const options: ServerRequestOptions = {}
  if (target.server !== undefined) options.server = target.server
  if (target.directory !== undefined) options.directory = target.directory
  return Object.keys(options).length === 0 ? undefined : options
}

function unwrapResponse(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  const record = value as Record<string, unknown>
  if ("output" in record) return record.output
  const data = record.data
  if (data !== null && typeof data === "object" && "output" in (data as Record<string, unknown>)) {
    return (data as Record<string, unknown>).output
  }
  return value
}

async function rpc<T>(
  server: ServerService,
  id: string,
  method: string,
  input: unknown,
  target?: RpcTarget,
): Promise<T> {
  const response = await server.RpcAsync(id, method, input ?? {}, optionsOf(target))
  if (!response.ok) {
    throw new Error(
      response.error ?? (response.text !== "" ? response.text : `RPC ${method} failed (${response.status})`),
    )
  }
  const value = unwrapResponse(response.json)
  if (value === undefined || value === null) throw new Error(`RPC ${method} returned no result`)
  return value as T
}

function eventPayload(value: unknown): unknown {
  let current = value
  for (let depth = 0; depth < 3; depth += 1) {
    if (current === null || typeof current !== "object") return current
    const record = current as Record<string, unknown>
    if ("output" in record) {
      current = record.output
      continue
    }
    if (
      "data" in record &&
      !("settings" in record) &&
      !("sessionScope" in record) &&
      !("store" in record) &&
      !("reason" in record)
    ) {
      current = record.data
      continue
    }
    return current
  }
  return current
}

function asSettingsResponse(value: unknown): SettingsResponse {
  const record = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {}
  return {
    settings: settingsFromEnvelope(value),
    sessionScope: parseSessionScope(record.sessionScope),
  }
}

export function promptLogApi(server: ServerService, target?: RpcTarget) {
  const id = PromptLoggerContract.id
  return {
    contractVersion: CONTRACT_VERSION,

    version(): Promise<string> {
      return rpc<VersionResponse>(server, id, "version", {}, target).then((response) => response.version)
    },

    status(): Promise<StatusResponse> {
      return rpc<StatusResponse>(server, id, "status", {}, target)
    },

    list(input: ListRequest = {}): Promise<ListResponse> {
      return rpc<ListResponse>(server, id, "list", clampList(input), target)
    },

    read(input: ReadRequest): Promise<ReadResponse> {
      return rpc<ReadResponse>(server, id, "read", clampRead(input), target)
    },

    sections(input: SectionsRequest): Promise<SectionsResponse> {
      return rpc<SectionsResponse>(
        server,
        id,
        "sections",
        { key: boundedString(input.key, 300) ?? "" },
        target,
      )
    },

    chunk(input: ChunkRequest): Promise<ChunkResponse> {
      return rpc<ChunkResponse>(
        server,
        id,
        "chunk",
        {
          key: boundedString(input.key, 300) ?? "",
          chunk: clampInteger(input.chunk, 0, 100_000, 0),
          ...(input.section === undefined
            ? {}
            : { section: clampInteger(input.section, 0, 10_000, 0) }),
        },
        target,
      )
    },

    search(input: SearchRequest): Promise<SearchResponse> {
      return rpc<SearchResponse>(server, id, "search", clampSearch(input), target)
    },

    truncate(targetName: "current" | "all", sessionID?: string): Promise<TruncateResponse> {
      return rpc<TruncateResponse>(
        server,
        id,
        "truncate",
        {
          target: targetName,
          confirm: true,
          ...(sessionID === undefined ? {} : { sessionID: boundedString(sessionID, 200) }),
        },
        target,
      )
    },

    getSettings(): Promise<SettingsResponse> {
      return rpc<unknown>(server, id, "getSettings", {}, target).then(asSettingsResponse)
    },

    setSettings(settings: Settings): Promise<SettingsResponse> {
      return rpc<unknown>(server, id, "setSettings", { settings: pickSettings(settings) }, target).then(
        asSettingsResponse,
      )
    },

    resetSettings(): Promise<SettingsResponse> {
      return rpc<unknown>(server, id, "resetSettings", {}, target).then(asSettingsResponse)
    },

    updateSessionScope(input: UpdateSessionScopeRequest): Promise<UpdateSessionScopeResponse> {
      const sessionID = boundedString(input.sessionID, 200)
      return rpc<UpdateSessionScopeResponse>(
        server,
        id,
        "updateSessionScope",
        {
          ...(input.mode === undefined ? {} : { mode: input.mode }),
          ...(input.action === undefined ? {} : { action: input.action }),
          ...(sessionID === undefined ? {} : { sessionID }),
        },
        target,
      )
    },

    onChanged(handler: (event: ChangedEvent) => void): Connection {
      const signal =
        target?.server === undefined
          ? server.OnEvent(`rpc.${id}.changed`)
          : server.OnEvent(`rpc.${id}.changed`, { server: target.server })
      return signal.Connect((event) => {
        const payload = eventPayload(event.data)
        if (payload !== null && typeof payload === "object") handler(payload as ChangedEvent)
      })
    },

    onSettingsChanged(handler: (event: SettingsChangedEvent) => void): Connection {
      const signal =
        target?.server === undefined
          ? server.OnEvent(`rpc.${id}.settingsChanged`)
          : server.OnEvent(`rpc.${id}.settingsChanged`, { server: target.server })
      return signal.Connect((event) => {
        handler(asSettingsResponse(eventPayload(event.data)))
      })
    },
  }
}

export type PromptLogApi = ReturnType<typeof promptLogApi>

export function debugApi(server: ServerService, target?: RpcTarget) {
  const id = PromptLoggerDebugContract.id
  return {
    info(): Promise<DebugInfo> {
      return rpc<DebugInfo>(server, id, "info", {}, target)
    },
    clear(): Promise<void> {
      return rpc<Record<string, never>>(server, id, "clear", {}, target).then(() => {})
    },
  }
}
