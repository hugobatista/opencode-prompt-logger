/** Entries returned by one `list` call. */
export const DEFAULT_PAGE = 50
export const MAX_PAGE = 200

/** One request returned by `read`, before the viewer asks for more. */
export const MAX_RECORD_BYTES = 2 * 1024 * 1024

/** Hard ceiling for an explicit "load complete entry" read. */
export const MAX_FULL_RECORD_BYTES = 16 * 1024 * 1024

/** Characters returned by one expanded section chunk. */
export const SECTION_CHUNK_CHARS = 64 * 1024

/** Characters returned by one pretty JSON copy chunk. */
export const COPY_CHUNK_CHARS = 256 * 1024

/** Maximum chunks shown for one expanded section in the desktop viewer. */
export const MAX_SECTION_CHUNKS = 4

/** A full-text search stops at whichever budget expires first. */
export const MAX_SEARCH_BYTES = 128 * 1024 * 1024
export const MAX_SEARCH_MS = 2_000
export const MAX_SEARCH_QUERY = 500
export const MAX_SEARCH_RESULTS = 100

/** One `changed` event per second at most, however busy the store is. */
export const EVENT_COALESCE_MS = 1_000

/**
 * Bench ceilings. They are intentionally loose: a regression that parses a
 * whole request or rescans a session file is orders of magnitude slower.
 */
export const BENCH_BUDGETS = {
  listMs: 20,
  readMs: 100,
  searchMs: 2_000,
  heapMb: 256,
} as const

export function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function clampPage(value: unknown): number {
  return clampInteger(value, 1, MAX_PAGE, DEFAULT_PAGE)
}

export function clampReadBytes(value: unknown): number {
  return clampInteger(value, 1024, MAX_FULL_RECORD_BYTES, MAX_RECORD_BYTES)
}

export function clampSearchBytes(value: unknown): number {
  return clampInteger(value, 1024 * 1024, MAX_SEARCH_BYTES, MAX_SEARCH_BYTES)
}

export function clampSearchMs(value: unknown): number {
  return clampInteger(value, 100, MAX_SEARCH_MS, MAX_SEARCH_MS)
}

export function boundedString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (trimmed === "") return undefined
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed
}
