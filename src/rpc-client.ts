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
  type RotateResponse,
  type SearchRequest,
  type SearchResponse,
  type StatusResponse,
  type TruncateResponse,
  type UpdateSettingsRequest,
  type UpdateSettingsResponse,
} from "./rpc"
import {
  MAX_SEARCH_RESULTS,
  boundedString,
  clampInteger,
  clampMaxBytes,
  clampPage,
  clampSearchBytes,
  clampSearchMs,
  normalizeSource,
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

    truncate(target: "current" | "backup" | "all", sessionID?: string): Promise<TruncateResponse> {
      return rpc.truncate(
        {
          target,
          confirm: true,
          ...(sessionID === undefined ? {} : { sessionID: boundedString(sessionID, 200) }),
        },
        options(),
      ) as Promise<TruncateResponse>
    },

    rotate(): Promise<RotateResponse> {
      return rpc.rotate({ confirm: true }, options()) as Promise<RotateResponse>
    },

    updateSettings(input: UpdateSettingsRequest): Promise<UpdateSettingsResponse> {
      return rpc.updateSettings(input, options()) as Promise<UpdateSettingsResponse>
    },

    resetSettings(): Promise<ResetSettingsResponse> {
      return rpc.resetSettings({}, options()) as Promise<ResetSettingsResponse>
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
    ...(input.source === undefined ? {} : { source: normalizeSource(input.source) }),
    ...(boundedString(input.query, 200) === undefined ? {} : { query: boundedString(input.query, 200) }),
    limit: clampPage(input.limit),
    ...(input.before === undefined || !Number.isFinite(input.before)
      ? {}
      : { before: Math.max(0, Math.floor(input.before)) }),
    ...(boundedString(input.cursor, 400) === undefined ? {} : { cursor: boundedString(input.cursor, 400) }),
  }
}

function clampRead(input: ReadRequest): ReadRequest {
  const key = boundedString(input.key, 300)
  return {
    ...(input.source === undefined ? {} : { source: normalizeSource(input.source) }),
    ...(key === undefined ? {} : { key }),
    offset: clampInteger(input.offset, 0, Number.MAX_SAFE_INTEGER, 0),
    bytes: clampInteger(input.bytes, 1, Number.MAX_SAFE_INTEGER, 1),
    maxBytes: clampMaxBytes(input.maxBytes),
  }
}

function clampSearch(input: SearchRequest): SearchRequest {
  return {
    ...filtersOf(input),
    ...(input.source === undefined ? {} : { source: normalizeSource(input.source) }),
    query: (input.query ?? "").trim().slice(0, 500),
    limit: clampInteger(input.limit, 1, MAX_SEARCH_RESULTS, 50),
    ignoreCase: input.ignoreCase === true,
    budgetBytes: clampSearchBytes(input.budgetBytes),
    budgetMs: clampSearchMs(input.budgetMs),
  }
}
