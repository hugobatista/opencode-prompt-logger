import type { OpenCodeClient } from "@opencode/client"
import {
  CONTRACT_VERSION,
  PromptLogger,
  type ChangedEvent,
  type ListRequest,
  type ListResponse,
  type ReadRequest,
  type ReadResponse,
  type ResetSettingsResponse,
  type SearchRequest,
  type SearchResponse,
  type StatusResponse,
  type TruncateResponse,
  type UpdateSessionScopeRequest,
  type UpdateSessionScopeResponse,
  type UpdateSettingsRequest,
  type UpdateSettingsResponse,
} from "./rpc"
import {
  MAX_SEARCH_RESULTS,
  boundedString,
  clampInteger,
  clampPage,
  clampReadBytes,
  clampSearchBytes,
  clampSearchMs,
} from "./log/limits"

export type RpcLocation = { readonly directory?: string }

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

    updateSettings(input: UpdateSettingsRequest): Promise<UpdateSettingsResponse> {
      return rpc.updateSettings(input, options()) as Promise<UpdateSettingsResponse>
    },

    resetSettings(): Promise<ResetSettingsResponse> {
      return rpc.resetSettings({}, options()) as Promise<ResetSettingsResponse>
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
      return rpc.events.on(
        "changed",
        (event) => handler(event.data as ChangedEvent),
        signal === undefined ? undefined : { signal },
      )
    },

    contractVersion: CONTRACT_VERSION,
  }
}

export type PromptLogApi = ReturnType<typeof promptLogApi>

function filtersOf(input: ListRequest | SearchRequest): Partial<ListRequest> {
  const sessionID = boundedString(input.sessionID, 200)
  const type = boundedString(input.type, 80)
  const kind = boundedString(input.kind, 80)
  const agent = boundedString(input.agent, 200)
  const model = boundedString(input.model, 200)
  return {
    ...(sessionID === undefined ? {} : { sessionID }),
    ...(type === undefined ? {} : { type }),
    ...(kind === undefined ? {} : { kind }),
    ...(agent === undefined ? {} : { agent }),
    ...(model === undefined ? {} : { model }),
  }
}

function clampList(input: ListRequest): ListRequest {
  return {
    ...filtersOf(input),
    ...(boundedString(input.query, 200) === undefined ? {} : { query: boundedString(input.query, 200) }),
    limit: clampPage(input.limit),
    ...(boundedString(input.cursor, 400) === undefined ? {} : { cursor: boundedString(input.cursor, 400) }),
  }
}

function clampRead(input: ReadRequest): ReadRequest {
  return {
    key: boundedString(input.key, 300) ?? "",
    maxBytes: clampReadBytes(input.maxBytes),
  }
}

function clampSearch(input: SearchRequest): SearchRequest {
  return {
    ...filtersOf(input),
    query: (input.query ?? "").trim().slice(0, 500),
    limit: clampInteger(input.limit, 1, MAX_SEARCH_RESULTS, 50),
    ignoreCase: input.ignoreCase === true,
    budgetBytes: clampSearchBytes(input.budgetBytes),
    budgetMs: clampSearchMs(input.budgetMs),
  }
}
