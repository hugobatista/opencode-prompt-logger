import type { OpenCodeClient } from "@opencode/client"
import {
  CONTRACT_VERSION,
  PromptLogger,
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
  type SetSettingsRequest,
  type SettingsChangedEvent,
  type SettingsResponse,
  type StatusResponse,
  type TruncateResponse,
  type UpdateSessionScopeRequest,
  type UpdateSessionScopeResponse,
} from "./rpc"
import { pickSettings, settingsFromEnvelope, type Settings } from "../gui/lib/settings"
import { boundedString, clampInteger } from "../gui/lib/log/limits"
import { clampList, clampRead, clampSearch } from "../gui/lib/rpc-params"

export type RpcLocation = { readonly directory?: string }

/** Defensive decode of a settings response or event payload. */
function asSettingsResponse(value: unknown): SettingsResponse {
  const response = value as SettingsResponse
  return {
    settings: settingsFromEnvelope(value),
    sessionScope: response.sessionScope,
  }
}

/**
 * Typed client for the prompt-logger RPC, shared by the TUI and the desktop
 * GUI. JSON Schema returns `unknown`; this is the one place it is cast back to
 * the declared types, after the same clamps the server applies. Defence in
 * depth: a stale client cannot ask for an unbounded page.
 */
export function promptLogApi(client: OpenCodeClient, location?: RpcLocation) {
  const rpc = client.rpc(PromptLogger)
  const options = (signal?: AbortSignal) => ({
    ...(location?.directory === undefined ? {} : { location: { directory: location.directory } }),
    ...(signal === undefined ? {} : { signal }),
  })

  return {
    status(signal?: AbortSignal): Promise<StatusResponse> {
      return rpc.status({}, options(signal)) as Promise<StatusResponse>
    },

    list(input: ListRequest = {}, signal?: AbortSignal): Promise<ListResponse> {
      return rpc.list(clampList(input), options(signal)) as Promise<ListResponse>
    },

    read(input: ReadRequest, signal?: AbortSignal): Promise<ReadResponse> {
      return rpc.read(clampRead(input), options(signal)) as Promise<ReadResponse>
    },

    sections(input: SectionsRequest, signal?: AbortSignal): Promise<SectionsResponse> {
      return rpc.sections(
        { key: boundedString(input.key, 300) ?? "" },
        options(signal),
      ) as Promise<SectionsResponse>
    },

    chunk(input: ChunkRequest, signal?: AbortSignal): Promise<ChunkResponse> {
      const request: ChunkRequest = {
        key: boundedString(input.key, 300) ?? "",
        chunk: clampInteger(input.chunk, 0, 100_000, 0),
        ...(input.section === undefined
          ? {}
          : { section: clampInteger(input.section, 0, 10_000, 0) }),
      }
      return rpc.chunk(request, options(signal)) as Promise<ChunkResponse>
    },

    search(input: SearchRequest, signal?: AbortSignal): Promise<SearchResponse> {
      return rpc.search(clampSearch(input), options(signal)) as Promise<SearchResponse>
    },

    truncate(target: "current" | "all", sessionID?: string): Promise<TruncateResponse> {
      return rpc.truncate(
        {
          target,
          confirm: true,
          ...(sessionID === undefined ? {} : { sessionID: boundedString(sessionID, 200) }),
        },
        options(),
      ) as Promise<TruncateResponse>
    },

    getSettings(): Promise<SettingsResponse> {
      return rpc.getSettings({}, options()).then(asSettingsResponse) as Promise<SettingsResponse>
    },

    setSettings(settings: Settings): Promise<SettingsResponse> {
      const input: SetSettingsRequest = { settings: pickSettings(settings) }
      return rpc.setSettings(input, options()).then(asSettingsResponse) as Promise<SettingsResponse>
    },

    resetSettings(): Promise<SettingsResponse> {
      return rpc.resetSettings({}, options()).then(asSettingsResponse) as Promise<SettingsResponse>
    },

    updateSessionScope(input: UpdateSessionScopeRequest): Promise<UpdateSessionScopeResponse> {
      const sessionID = boundedString(input.sessionID, 200)
      return rpc.updateSessionScope(
        {
          ...(input.mode === undefined ? {} : { mode: input.mode }),
          ...(input.action === undefined ? {} : { action: input.action }),
          ...(sessionID === undefined ? {} : { sessionID }),
        },
        options(),
      ) as Promise<UpdateSessionScopeResponse>
    },

    onChanged(handler: (event: ChangedEvent) => void, signal?: AbortSignal): () => void {
      if (typeof rpc.events?.on !== "function") return () => {}
      return rpc.events.on(
        "changed",
        (event) => handler(event.data as ChangedEvent),
        signal === undefined ? undefined : { signal },
      )
    },

    onSettingsChanged(handler: (event: SettingsChangedEvent) => void, signal?: AbortSignal): () => void {
      if (typeof rpc.events?.on !== "function") return () => {}
      return rpc.events.on(
        "settingsChanged",
        (event) => handler(asSettingsResponse(event.data)),
        signal === undefined ? undefined : { signal },
      )
    },

    contractVersion: CONTRACT_VERSION,
  }
}

export type PromptLogApi = ReturnType<typeof promptLogApi>

