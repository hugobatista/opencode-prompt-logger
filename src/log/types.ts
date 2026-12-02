/** One NDJSON line, as parsed by the writer and the reader. */
export type LogRecord = Record<string, unknown>

/** Which file the viewer is reading. */
export type LogSource = "current" | "backup"

export type ModelRef = {
  readonly providerID?: string
  readonly id?: string
  readonly variant?: string
}

/**
 * Index entry for one NDJSON line. It carries only what the list and the
 * filters need - never the prompt, the messages or the HTTP body.
 */
export type LogSummary = {
  /** Byte offset of the first character of the line. */
  readonly offset: number
  /** Byte length of the line, including the trailing newline. */
  readonly bytes: number
  readonly at: string | null
  readonly type: string | null
  readonly kind: string | null
  readonly sessionID: string | null
  readonly agent: string | null
  readonly model: ModelRef | null
  /** Request URL, on `http` records. */
  readonly url: string | null
  /** Opaque key for a v2 request; absent on v1 entries. */
  readonly key?: string
  /** Stable pagination cursor for a v2 request. */
  readonly cursor?: string
  /** Message count on a v2 assembled request. */
  readonly messages?: number
  /** Decoded body size on a v2 request with an HTTP body. */
  readonly bodyBytes?: number
  readonly hasBody?: boolean
}

/** Summary fields a writer can produce before the line is on disk. */
export type SummaryFields = Omit<LogSummary, "offset" | "bytes">

export type LogFilters = {
  readonly source?: LogSource
  readonly sessionID?: string
  readonly type?: string
  readonly kind?: string
  readonly agent?: string
  readonly model?: string
  /** Metadata filter; never searches prompt content. */
  readonly query?: string
}

export type IndexState = "cold" | "scanning" | "warm" | "error"

export type IndexInfo = {
  readonly armed: boolean
  readonly state: IndexState
  readonly entries: number
  readonly scannedTo: number
  readonly size: number
  readonly capped: boolean
  readonly lastScanMs: number
  readonly error: string | null
}
