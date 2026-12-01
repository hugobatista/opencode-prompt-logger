import { statSync } from "node:fs"
import { open, type FileHandle } from "node:fs/promises"
import { parseHead } from "./head"
import { HEAD_BYTES, MAX_INDEX_ENTRIES, MAX_SCAN_BYTES, SCAN_CHUNK_BYTES } from "./limits"
import type { IndexInfo, IndexState, LogSummary } from "./types"

const NEWLINE = 0x0a

type Cache = {
  readonly path: string
  armed: boolean
  state: IndexState
  entries: LogSummary[]
  scannedTo: number
  size: number
  dev: number
  ino: number
  capped: boolean
  lastScanMs: number
  error: string | null
  scanning: { readonly generation: number; readonly promise: Promise<void> } | null
  /** Bumped by any reset, so a scan of a replaced file cannot publish entries. */
  generation: number
}

const caches = new Map<string, Cache>()

function cacheFor(file: string): Cache {
  let cache = caches.get(file)
  if (cache === undefined) {
    cache = {
      path: file,
      armed: false,
      state: "cold",
      entries: [],
      scannedTo: 0,
      size: 0,
      dev: 0,
      ino: 0,
      capped: false,
      lastScanMs: 0,
      error: null,
      scanning: null,
      generation: 0,
    }
    caches.set(file, cache)
  }
  return cache
}

function reset(cache: Cache): void {
  cache.generation += 1
  cache.state = "cold"
  cache.entries = []
  cache.scannedTo = 0
  cache.size = 0
  cache.dev = 0
  cache.ino = 0
  cache.capped = false
  cache.lastScanMs = 0
  cache.error = null
}

/** Start indexing this file. Until the first viewer asks, the writer's hot path is untouched. */
export function armIndex(file: string): void {
  cacheFor(file).armed = true
}

export function invalidateIndex(file: string): void {
  const cache = caches.get(file)
  if (cache !== undefined) reset(cache)
}

/** Whether a viewer has ever asked for this file. */
export function isArmed(file: string): boolean {
  return caches.get(file)?.armed === true
}

/** Drop every cache. Used by the benchmark and by tests. */
export function clearIndexes(): void {
  caches.clear()
}

/**
 * Make sure a scan is running or the index is current. It never waits: the
 * first page can be built while the file is still being scanned, and the
 * viewer polls until `indexing` clears.
 */
export function ensureIndex(file: string): void {
  const cache = cacheFor(file)
  if (!cache.armed) return

  let stats
  try {
    stats = statSync(file)
  } catch {
    reset(cache)
    return
  }
  if (!stats.isFile()) {
    reset(cache)
    cache.state = "error"
    cache.error = "not a regular file"
    return
  }

  // A scan of the current generation is already reading this file. A scan of
  // an older generation was invalidated and may still be winding down.
  if (cache.scanning !== null && cache.scanning.generation === cache.generation) return

  const identityChanged = cache.ino !== 0 && (cache.dev !== stats.dev || cache.ino !== stats.ino)
  if (identityChanged || stats.size < cache.scannedTo) reset(cache)

  // A retry against the same size would loop on a permanent read error.
  if (cache.state === "error" && cache.size === stats.size) return

  const previousSize = cache.size
  cache.size = stats.size
  cache.dev = stats.dev
  cache.ino = stats.ino

  if (stats.size === 0) {
    cache.state = "warm"
    cache.scannedTo = 0
    cache.error = null
    return
  }
  // `previousSize` is the size the warm index reached. A trailing line without
  // its newline keeps `scannedTo` below it; only new bytes start a new scan.
  if (cache.state === "warm" && stats.size === previousSize) return

  cache.state = "scanning"
  cache.error = null
  const generation = cache.generation
  const promise = scanFile(cache, file, stats.size, generation).catch((error: unknown) => {
    if (cache.generation !== generation) return
    cache.state = "error"
    cache.error = error instanceof Error ? error.message : String(error)
  })
  let tracked: Promise<void>
  tracked = promise.finally(() => {
    if (cache.scanning?.promise === tracked) cache.scanning = null
    if (cache.generation === generation && cache.state === "scanning") cache.state = "warm"
  })
  cache.scanning = { generation, promise: tracked }
  void tracked
}

async function scanFile(cache: Cache, file: string, size: number, generation: number): Promise<void> {
  const started = performance.now()
  let handle: FileHandle | undefined
  try {
    handle = await open(file, "r")

    let start = cache.scannedTo
    let tail = false
    if (start === 0 && size > MAX_SCAN_BYTES) {
      start = await alignToLine(handle, size - MAX_SCAN_BYTES, size)
      tail = true
    }
    cache.capped = cache.capped || tail

    const chunk = Buffer.allocUnsafe(SCAN_CHUNK_BYTES)
    const head = Buffer.allocUnsafe(HEAD_BYTES)
    let headLength = 0
    let lineStart = start
    let lineBytes = 0
    let position = start

    while (position < size) {
      // A truncate, a rotation or a new file invalidated this scan between
      // chunks: do not publish offsets that belong to the old inode.
      if (cache.generation !== generation) return
      const length = Math.min(SCAN_CHUNK_BYTES, size - position)
      const { bytesRead } = await handle.read(chunk, 0, length, position)
      if (bytesRead === 0) break

      let cursor = 0
      while (cursor < bytesRead) {
        const newline = chunk.indexOf(NEWLINE, cursor)
        const end = newline === -1 ? bytesRead : newline
        const take = end - cursor

        if (headLength < HEAD_BYTES) {
          const copy = Math.min(take, HEAD_BYTES - headLength)
          chunk.copy(head, headLength, cursor, cursor + copy)
          headLength += copy
        }
        lineBytes += take

        if (newline === -1) {
          cursor = bytesRead
          break
        }

        // The newline belongs to the line. A bare newline is an empty line and
        // is skipped; CRLF still leaves the JSON parser its trailing \r.
        lineBytes += 1
        if (lineBytes > 1) {
          const fields = parseHead(head.toString("utf8", 0, headLength))
          cache.entries.push({ offset: lineStart, bytes: lineBytes, ...fields })
        }

        lineStart += lineBytes
        lineBytes = 0
        headLength = 0
        cache.scannedTo = lineStart
        cursor = end + 1
      }

      if (cache.entries.length > MAX_INDEX_ENTRIES + 1024) {
        cache.entries.splice(0, cache.entries.length - MAX_INDEX_ENTRIES)
        cache.capped = true
      }

      position += bytesRead
    }

    if (cache.generation !== generation) return
    // A line without its newline is an in-flight append: leave it for the next
    // scan instead of indexing a partial JSON document.
    cache.state = "warm"
    cache.lastScanMs = Math.round(performance.now() - started)
  } finally {
    if (handle !== undefined) await handle.close()
  }
}

/** Find the first complete line at or after `start`. */
async function alignToLine(handle: FileHandle, start: number, size: number): Promise<number> {
  const chunk = Buffer.allocUnsafe(SCAN_CHUNK_BYTES)
  let position = start
  while (position < size) {
    const length = Math.min(SCAN_CHUNK_BYTES, size - position)
    const { bytesRead } = await handle.read(chunk, 0, length, position)
    if (bytesRead === 0) return size
    const newline = chunk.indexOf(NEWLINE, 0)
    if (newline !== -1) return position + newline + 1
    position += bytesRead
  }
  return size
}

/**
 * Add a line the writer just appended. It is trusted only when the index is
 * warm and the line starts exactly at the indexed end: a second writer can
 * append between our stat and our write, in which case the next scan picks the
 * line up from disk.
 */
export function noteWrite(file: string, entry: LogSummary, rotated: boolean): void {
  const cache = caches.get(file)
  if (rotated) {
    if (cache !== undefined) reset(cache)
    return
  }
  if (cache === undefined || !cache.armed || cache.state !== "warm") return
  if (entry.offset !== cache.scannedTo) return

  cache.entries.push(entry)
  cache.scannedTo += entry.bytes
  cache.size = cache.scannedTo
  if (cache.entries.length > MAX_INDEX_ENTRIES + 1024) {
    cache.entries.splice(0, cache.entries.length - MAX_INDEX_ENTRIES)
    cache.capped = true
  }
}

export function indexInfo(file: string): IndexInfo {
  const cache = caches.get(file)
  if (cache === undefined) {
    return {
      armed: false,
      state: "cold",
      entries: 0,
      scannedTo: 0,
      size: 0,
      capped: false,
      lastScanMs: 0,
      error: null,
    }
  }
  return {
    armed: cache.armed,
    state: cache.state,
    entries: cache.entries.length,
    scannedTo: cache.scannedTo,
    size: cache.size,
    capped: cache.capped,
    lastScanMs: cache.lastScanMs,
    error: cache.error,
  }
}

export function entriesFor(file: string): readonly LogSummary[] {
  return caches.get(file)?.entries ?? []
}
