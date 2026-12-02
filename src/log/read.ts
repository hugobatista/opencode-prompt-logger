import { open, type FileHandle } from "node:fs/promises"
import { statSync } from "node:fs"
import { ensureRegularFile, inspectPath, type PathState } from "./paths"
import {
  MAX_RECORD_BYTES,
  MAX_SEARCH_QUERY,
  MAX_SEARCH_RESULTS,
  DETAIL_CACHE_BYTES,
  boundedString,
  clampInteger,
  clampMaxBytes,
  clampPage,
  clampSearchBytes,
  clampSearchMs,
  normalizeSource,
} from "./limits"
import { armIndex, ensureIndex, entriesFor, indexInfo } from "./scan"
import type { LogFilters, LogSource, LogSummary } from "./types"

export type LogErrorCode = "bad_request" | "not_found" | "io"

export class LogError extends Error {
  readonly code: LogErrorCode

  constructor(code: LogErrorCode, message: string) {
    super(message)
    this.name = "LogError"
    this.code = code
  }
}

export type FileStatus = {
  readonly path: string
  readonly exists: boolean
  readonly bytes: number
  readonly mtimeMs: number | null
  readonly regular: boolean
  readonly symlink: boolean
  readonly mode: number | null
  readonly directoryMode: number | null
  readonly warnings: PathState["warnings"]
}

export function sourcePath(file: string, source: LogSource): string {
  return source === "backup" ? `${file}.1` : file
}

export function fileStatus(file: string): FileStatus {
  let bytes = 0
  let mtimeMs: number | null = null
  try {
    const stats = statSync(file)
    bytes = stats.size
    mtimeMs = stats.mtimeMs
  } catch {
    return {
      path: file,
      exists: false,
      bytes: 0,
      mtimeMs: null,
      regular: false,
      symlink: false,
      mode: null,
      directoryMode: null,
      warnings: [],
    }
  }
  const state = inspectPath(file)
  return {
    path: file,
    exists: true,
    bytes,
    mtimeMs,
    regular: state.regular,
    symlink: state.symlink,
    mode: state.mode,
    directoryMode: state.directoryMode,
    warnings: state.warnings,
  }
}

export type ListInput = LogFilters & {
  readonly limit?: number
  /** Return entries with an offset strictly below this cursor (v1). */
  readonly before?: number
  /** Return entries with a cursor strictly below this cursor (v2). */
  readonly cursor?: string
}

export type ListOutput = {
  readonly entries: readonly LogSummary[]
  readonly hasMore: boolean
  readonly indexing: boolean
  readonly capped: boolean
  readonly records: number
  readonly scannedTo: number
  readonly size: number
  readonly error: string | null
  readonly warnings: FileStatus["warnings"]
}

function modelLabel(model: LogSummary["model"]): string {
  if (model === null) return ""
  return [model.providerID, model.id, model.variant].filter((part) => part !== undefined).join("/")
}

function matches(entry: LogSummary, filters: LogFilters): boolean {
  if (filters.sessionID !== undefined && entry.sessionID !== filters.sessionID) return false
  if (filters.type !== undefined && entry.type !== filters.type) return false
  if (filters.kind !== undefined && entry.kind !== filters.kind) return false
  if (filters.agent !== undefined && entry.agent !== filters.agent) return false
  if (filters.model !== undefined && !modelLabel(entry.model).toLowerCase().includes(filters.model.toLowerCase())) {
    return false
  }
  if (filters.query !== undefined) {
    const haystack = [entry.at, entry.type, entry.kind, entry.sessionID, entry.agent, modelLabel(entry.model), entry.url]
      .filter((value) => value !== null)
      .join(" ")
      .toLowerCase()
    if (!haystack.includes(filters.query.toLowerCase())) return false
  }
  return true
}

export function normalizeFilters(input: LogFilters): LogFilters {
  return {
    sessionID: boundedString(input.sessionID, 200),
    type: boundedString(input.type, 80),
    kind: boundedString(input.kind, 80),
    agent: boundedString(input.agent, 200),
    model: boundedString(input.model, 200),
    query: boundedString(input.query, 200),
  }
}

export function listLog(file: string, input: ListInput): ListOutput {
  const source = normalizeSource(input.source)
  const path = sourcePath(file, source)
  const filters = normalizeFilters(input)

  armIndex(path)
  ensureIndex(path)

  const info = indexInfo(path)
  const status = fileStatus(path)
  const limit = clampPage(input.limit)
  const before = typeof input.before === "number" && Number.isFinite(input.before) ? Math.max(0, Math.floor(input.before)) : undefined

  const entries: LogSummary[] = []
  let hasMore = false
  const all = entriesFor(path)
  for (let i = all.length - 1; i >= 0; i--) {
    const entry = all[i]
    if (entry === undefined) continue
    if (before !== undefined && entry.offset >= before) continue
    if (!matches(entry, filters)) continue
    entries.push(entry)
    if (entries.length > limit) {
      hasMore = true
      entries.pop()
      break
    }
  }

  return {
    entries,
    hasMore,
    indexing: info.state === "scanning",
    capped: info.capped,
    records: info.entries,
    scannedTo: info.scannedTo,
    size: status.bytes,
    error: info.error,
    warnings: status.warnings,
  }
}

export type ReadInput = {
  readonly source?: LogSource
  /** v2 request key. When present, offset/bytes are ignored. */
  readonly key?: string
  readonly offset?: number
  readonly bytes?: number
  readonly maxBytes?: number
}

export type ReadOutput = {
  readonly record: unknown | null
  readonly raw?: string
  readonly bytes: number
  readonly truncated: boolean
  readonly stale: boolean
  readonly parseError: boolean
}

type CachedRecord = {
  readonly text: string
  readonly record: unknown | null
  readonly parseError: boolean
}

const recordCache = new Map<string, CachedRecord>()
let recordCacheBytes = 0

/** Maintenance and rotation invalidate every offset-addressed record. */
export function clearReadCache(): void {
  recordCache.clear()
  recordCacheBytes = 0
}

function cacheGet(key: string): CachedRecord | undefined {
  const value = recordCache.get(key)
  if (value === undefined) return undefined
  // Refresh insertion order: this is a least-recently-used cache.
  recordCache.delete(key)
  recordCache.set(key, value)
  return value
}

function cacheSet(key: string, value: CachedRecord): void {
  const bytes = value.text.length
  if (bytes > DETAIL_CACHE_BYTES) return
  while (recordCacheBytes + bytes > DETAIL_CACHE_BYTES) {
    const oldest = recordCache.keys().next().value
    if (oldest === undefined) break
    const removed = recordCache.get(oldest)
    recordCache.delete(oldest)
    recordCacheBytes -= removed?.text.length ?? 0
  }
  recordCache.set(key, value)
  recordCacheBytes += bytes
}

export async function readLog(file: string, input: ReadInput): Promise<ReadOutput> {
  const source = normalizeSource(input.source)
  const path = sourcePath(file, source)
  const status = fileStatus(path)
  if (!status.exists) throw new LogError("not_found", "log file not found")

  if (typeof input.offset !== "number" || !Number.isFinite(input.offset) || input.offset < 0) {
    throw new LogError("bad_request", "offset must be a non-negative integer")
  }
  if (typeof input.bytes !== "number" || !Number.isFinite(input.bytes) || input.bytes <= 0) {
    throw new LogError("bad_request", "bytes must be a positive integer")
  }
  const offset = Math.floor(input.offset)
  const bytes = Math.floor(input.bytes)

  // A list entry can outlive a rotation or a truncate. Tell the viewer to
  // refresh instead of reading a different line at the same offset.
  if (offset + bytes > status.bytes) {
    return { record: null, bytes: 0, truncated: false, stale: true, parseError: false }
  }

  ensureRegularFile(path)
  const maxBytes = clampMaxBytes(input.maxBytes)
  const length = Math.min(bytes, maxBytes)
  const truncated = length < bytes
  const key = `${path}\u0000${offset}\u0000${bytes}\u0000${length}`

  const cached = cacheGet(key)
  if (cached !== undefined) {
    return {
      record: cached.record,
      ...(cached.record === null ? { raw: cached.text } : {}),
      bytes: length,
      truncated,
      stale: false,
      parseError: cached.parseError,
    }
  }

  let handle: FileHandle | undefined
  let text: string
  try {
    handle = await open(path, "r")
    const opened = await handle.stat()
    if (opened.size !== status.bytes) {
      return { record: null, bytes: 0, truncated: false, stale: true, parseError: false }
    }
    const buffer = Buffer.allocUnsafe(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    text = buffer.toString("utf8", 0, bytesRead)
  } catch (error) {
    throw new LogError("io", error instanceof Error ? error.message : String(error))
  } finally {
    if (handle !== undefined) await handle.close()
  }

  if (truncated) {
    return { record: null, raw: text, bytes: length, truncated: true, stale: false, parseError: false }
  }

  let record: unknown | null = null
  let parseError = false
  try {
    record = JSON.parse(text) as unknown
  } catch {
    parseError = true
  }

  cacheSet(key, { text, record, parseError })
  return {
    record,
    ...(record === null ? { raw: text } : {}),
    bytes: length,
    truncated: false,
    stale: false,
    parseError,
  }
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
  readonly indexing: boolean
  readonly scannedBytes: number
  readonly skipped: number
  readonly capped: boolean
  readonly error: string | null
}

const SEARCH_SNIPPET = 160

export async function searchLog(file: string, input: SearchInput, signal?: AbortSignal): Promise<SearchOutput> {
  const source = normalizeSource(input.source)
  const path = sourcePath(file, source)
  const status = fileStatus(path)
  if (!status.exists) throw new LogError("not_found", "log file not found")
  if (!status.regular) throw new LogError("io", "not a regular file")

  const query = boundedString(input.query, MAX_SEARCH_QUERY)
  if (query === undefined) throw new LogError("bad_request", "query must not be empty")

  armIndex(path)
  ensureIndex(path)
  const info = indexInfo(path)
  if (info.state !== "warm") {
    return {
      matches: [],
      partial: true,
      indexing: true,
      scannedBytes: 0,
      skipped: 0,
      capped: info.capped,
      error: info.error,
    }
  }

  // `query` is the content search, not the metadata filter: keep the latter
  // empty so every entry is considered before the raw line is read.
  const filters = normalizeFilters({ ...input, query: undefined })
  const limit = clampInteger(input.limit, 1, MAX_SEARCH_RESULTS, 50)
  const budgetBytes = clampSearchBytes(input.budgetBytes)
  const budgetMs = clampSearchMs(input.budgetMs)
  const ignoreCase = input.ignoreCase === true
  const needle = ignoreCase ? query.toLowerCase() : query
  const started = performance.now()

  const found: SearchMatch[] = []
  let scannedBytes = 0
  let skipped = 0
  let partial = false

  let handle: FileHandle | undefined
  try {
    handle = await open(path, "r")
    const opened = await handle.stat()
    if (opened.size !== status.bytes) {
      return {
        matches: [],
        partial: true,
        indexing: true,
        scannedBytes: 0,
        skipped: 0,
        capped: info.capped,
        error: info.error,
      }
    }
    const all = entriesFor(path)
    for (let i = all.length - 1; i >= 0; i--) {
      if (signal?.aborted === true) {
        partial = true
        break
      }
      if (performance.now() - started >= budgetMs || scannedBytes >= budgetBytes) {
        partial = true
        break
      }

      const entry = all[i]
      if (entry === undefined || !matches(entry, filters)) continue
      if (entry.bytes > MAX_RECORD_BYTES) {
        skipped += 1
        continue
      }

      const buffer = Buffer.allocUnsafe(entry.bytes)
      let read: number
      try {
        const result = await handle.read(buffer, 0, entry.bytes, entry.offset)
        read = result.bytesRead
      } catch {
        skipped += 1
        continue
      }
      scannedBytes += read
      const text = buffer.toString("utf8", 0, read)
      const haystack = ignoreCase ? text.toLowerCase() : text
      const index = haystack.indexOf(needle)
      if (index === -1) continue

      const from = Math.max(0, index - SEARCH_SNIPPET / 2)
      const to = Math.min(text.length, index + needle.length + SEARCH_SNIPPET / 2)
      found.push({ entry, snippet: text.slice(from, to) })
      if (found.length >= limit) {
        partial = true
        break
      }
    }
  } catch (error) {
    throw new LogError("io", error instanceof Error ? error.message : String(error))
  } finally {
    if (handle !== undefined) await handle.close()
  }

  return {
    matches: found,
    partial,
    indexing: false,
    scannedBytes,
    skipped,
    capped: info.capped,
    error: info.error,
  }
}


