/** The provider, model and optional variant of one request. */
export type ModelRef = {
  readonly providerID?: string
  readonly id?: string
  readonly variant?: string
}

/**
 * Index entry for one model request. It carries only what the list and the
 * filters need - never the prompt, the messages or the HTTP body.
 */
export type LogSummary = {
  /** Opaque key of the v2 request. */
  readonly key: string
  /** Stable pagination cursor: request time plus request ID. */
  readonly cursor: string
  /** Logical size of the request: system prompt, messages and tools. */
  readonly bytes: number
  readonly at: string | null
  readonly type: string | null
  readonly kind: string | null
  readonly sessionID: string | null
  readonly agent: string | null
  readonly model: ModelRef | null
  /** Request URL, when the request has an HTTP body. */
  readonly url: string | null
  /** Message count on an assembled request. */
  readonly messages?: number
  /** Wire body size on a request with an HTTP body. */
  readonly bodyBytes?: number
  readonly hasBody?: boolean
}

export type LogFilters = {
  readonly sessionID?: string
  readonly type?: string
  readonly kind?: string
  readonly agent?: string
  readonly model?: string
  /** Metadata filter; never searches prompt content. */
  readonly query?: string
}

export type SearchInput = LogFilters & {
  readonly query: string
  readonly limit?: number
  readonly ignoreCase?: boolean
  readonly budgetBytes?: number
  readonly budgetMs?: number
}

export type SearchMatch = {
  readonly entry: LogSummary
  readonly snippet: string
}

export type SearchOutput = {
  readonly matches: readonly SearchMatch[]
  readonly partial: boolean
  readonly scannedBytes: number
  readonly skipped: number
  readonly error: string | null
}
