import type { LogSource } from "./types"

/** Entries returned by one `list` call. */
export const DEFAULT_PAGE = 50
export const MAX_PAGE = 200

/** One record returned by `read`, before the viewer asks for more. */
export const MAX_RECORD_BYTES = 2 * 1024 * 1024

/** A full-text search stops at whichever budget expires first. */
export const MAX_SEARCH_BYTES = 128 * 1024 * 1024
export const MAX_SEARCH_MS = 2_000
export const MAX_SEARCH_QUERY = 500
export const MAX_SEARCH_RESULTS = 100

/** The index never scans more than this in one pass; the tail wins. */
export const MAX_SCAN_BYTES = 512 * 1024 * 1024
export const MAX_INDEX_ENTRIES = 50_000
export const SCAN_CHUNK_BYTES = 1024 * 1024
export const HEAD_BYTES = 4 * 1024

/** Parsed records kept for back/forward navigation. */
export const DETAIL_CACHE_BYTES = 8 * 1024 * 1024

/** One `changed` event per second at most, however busy the log is. */
export const EVENT_COALESCE_MS = 1_000

/**
 * Bench ceilings. They are intentionally loose: a regression that parses a
 * whole record or scans the file again is orders of magnitude slower.
 */
export const BENCH_BUDGETS = {
  scanMs: 1_500,
  listMs: 20,
  readMs: 100,
  searchMs: 2_000,
  heapMb: 256,
} as const

export const SOURCES: readonly LogSource[] = ["current", "backup"]

export function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function clampPage(value: unknown): number {
  return clampInteger(value, 1, MAX_PAGE, DEFAULT_PAGE)
}

export function clampMaxBytes(value: unknown): number {
  return clampInteger(value, 1024, MAX_RECORD_BYTES, MAX_RECORD_BYTES)
}

export function clampSearchBytes(value: unknown): number {
  return clampInteger(value, 1024 * 1024, MAX_SEARCH_BYTES, MAX_SEARCH_BYTES)
}

export function clampSearchMs(value: unknown): number {
  return clampInteger(value, 100, MAX_SEARCH_MS, MAX_SEARCH_MS)
}

export function normalizeSource(value: unknown): LogSource {
  return value === "backup" ? "backup" : "current"
}

export function boundedString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (trimmed === "") return undefined
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed
}
