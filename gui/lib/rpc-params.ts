import type { ListRequest, ReadRequest, SearchRequest } from "./contracts"
import {
  MAX_SEARCH_RESULTS,
  boundedString,
  clampInteger,
  clampPage,
  clampReadBytes,
  clampSearchBytes,
  clampSearchMs,
} from "./log/limits"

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

export function clampList(input: ListRequest): ListRequest {
  return {
    ...filtersOf(input),
    ...(boundedString(input.query, 200) === undefined ? {} : { query: boundedString(input.query, 200) }),
    limit: clampPage(input.limit),
    ...(boundedString(input.cursor, 400) === undefined ? {} : { cursor: boundedString(input.cursor, 400) }),
  }
}

export function clampRead(input: ReadRequest): ReadRequest {
  return {
    key: boundedString(input.key, 300) ?? "",
    maxBytes: clampReadBytes(input.maxBytes),
  }
}

export function clampSearch(input: SearchRequest): SearchRequest {
  return {
    ...filtersOf(input),
    query: (input.query ?? "").trim().slice(0, 500),
    limit: clampInteger(input.limit, 1, MAX_SEARCH_RESULTS, 50),
    ignoreCase: input.ignoreCase === true,
    budgetBytes: clampSearchBytes(input.budgetBytes),
    budgetMs: clampSearchMs(input.budgetMs),
  }
}
