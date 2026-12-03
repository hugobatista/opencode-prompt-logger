import { createHash, randomUUID } from "node:crypto"
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import type { AssembledEvent, HttpEvent } from "../core"
import { captureBodyBytes, decodeStoredBody, sliceUtf8, type BodyEncoding } from "./body"
import {
  MAX_FULL_RECORD_BYTES,
  MAX_RECORD_BYTES,
  MAX_SEARCH_QUERY,
  MAX_SEARCH_RESULTS,
  boundedString,
  clampInteger,
  clampPage,
  clampReadBytes,
  clampSearchBytes,
  clampSearchMs,
} from "./limits"
import { LogError } from "./errors"
import { hardenDirectory, hardenFile, inspectPath } from "./paths"
import { modelRef } from "./summary"
import type {
  LogFilters,
  LogSummary,
  ModelRef,
  SearchInput,
  SearchMatch,
  SearchOutput,
} from "./types"

const V2 = 2
const SESSION_DIR = "sessions"
const MESSAGES_FILE = "messages.ndjson"
const SYSTEMS_FILE = "systems.ndjson"
const REQUESTS_FILE = "requests.ndjson"
const BODIES_DIR = "bodies"

export type V2Retention = {
  readonly maxTotalBytes: number
  readonly maxAgeDays: number
  readonly maxSessions: number
}

/** The retention budget, with the configured disk budget as the total cap. */
export function resolveRetention(
  options: {
    readonly diskBudget?: number | false
    readonly retention?: {
      readonly maxTotalBytes?: number | false
      readonly maxAgeDays?: number
      readonly maxSessions?: number
    }
  },
  effectiveDiskBudget: number,
): V2Retention {
  const configured = options.retention?.maxTotalBytes
  const maxTotalBytes =
    configured === false
      ? Number.POSITIVE_INFINITY
      : typeof configured === "number" && Number.isFinite(configured) && configured > 0
        ? Math.floor(configured)
        : effectiveDiskBudget > 0
          ? effectiveDiskBudget
          : Number.POSITIVE_INFINITY
  const maxAgeDays = options.retention?.maxAgeDays ?? 30
  const maxSessions = options.retention?.maxSessions ?? 200
  return {
    maxTotalBytes,
    maxAgeDays: Number.isFinite(maxAgeDays) && maxAgeDays > 0 ? maxAgeDays : 0,
    maxSessions:
      Number.isFinite(maxSessions) && maxSessions > 0 ? Math.floor(maxSessions) : Number.POSITIVE_INFINITY,
  }
}

type V2AssembledLine = {
  readonly v: number
  readonly type: "assembled"
  readonly requestID: string
  readonly at: string
  readonly kind: string
  readonly sessionID: string
  readonly agent?: string
  readonly model?: unknown
  readonly systemHash: string
  readonly messageHashes: readonly string[]
  readonly tools: readonly string[]
  readonly messages: number
  readonly bytes: number
}

type V2HttpLine = {
  readonly v: number
  readonly type: "http"
  readonly requestID: string
  readonly at: string
  readonly kind: string
  readonly sessionID: string
  readonly agent?: string
  readonly model?: unknown
  readonly url: string
  readonly bodyHash: string
  readonly bodyEncoding: BodyEncoding
  readonly contentType?: string | null
  readonly bodyBytes: number
  readonly decodedBytes?: number | null
  readonly truncated?: true
  readonly bytes: number
}

type V2Entry = {
  readonly key: string
  readonly cursor: string
  readonly sessionDir: string
  readonly sessionID: string
  readonly requestID: string
  at: string
  kind: string
  type: "assembled" | "http"
  agent: string | null
  model: ModelRef | null
  bytes: number
  messages: number | null
  hasBody: boolean
  bodyBytes: number | null
  assembled: V2AssembledLine | null
  http: V2HttpLine | null
}

type SessionCache = {
  readonly dir: string
  readonly file: string
  size: number
  entries: Map<string, V2Entry>
}

type Cache = {
  readonly root: string
  sessions: Map<string, SessionCache>
  byKey: Map<string, V2Entry>
  sorted: V2Entry[]
  requestBytes: number
  lastScanMs: number
  error: string | null
}

const caches = new Map<string, Cache>()
const readCaches = new Map<string, MapCache>()
const searchCaches = new Map<string, { at: number; output: SearchOutput }>()
const armedV2 = new Set<string>()

/** A viewer has read from this store; writes may now emit change events. */
export function armV2(root: string): void {
  armedV2.add(root)
}

export function isV2Armed(root: string): boolean {
  return armedV2.has(root)
}

export function disarmV2(root: string): void {
  armedV2.delete(root)
}

const MAX_READ_CACHES = 8
const MAX_READ_CACHE_BYTES = 64 * 1024 * 1024
const MAX_SESSION_MAP_BYTES = 64 * 1024 * 1024
const STREAM_CHUNK_BYTES = 1024 * 1024

type MapCache = {
  readonly key: string
  readonly systemsFile: string
  readonly messagesFile: string
  systemsSize: number
  messagesSize: number
  systems: Map<string, unknown> | null
  messages: Map<string, unknown> | null
  bytes: number
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex")
}

function safeDirName(sessionID: string): string {
  const safe = sessionID.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80)
  const suffix = sha256(sessionID).slice(0, 16)
  return `${safe === "" || safe === "." || safe === ".." ? "session" : safe}-${suffix}`
}

function sessionsRoot(root: string): string {
  return join(root, SESSION_DIR)
}

function sessionDir(root: string, sessionDirName: string): string {
  return join(sessionsRoot(root), sessionDirName)
}

function line(value: unknown): string {
  return `${JSON.stringify(value)}\n`
}

function hashSet(file: string): Set<string> {
  try {
    const text = readFileSync(file, "utf8")
    const set = new Set<string>()
    for (const entry of text.split("\n")) {
      const match = /^\{"v":2,"hash":"([^"]+)"/.exec(entry)
      if (match?.[1] !== undefined) set.add(match[1])
    }
    return set
  } catch {
    return new Set()
  }
}

const hardenedFiles = new Set<string>()

function appendLines(file: string, lines: readonly string[]): void {
  if (lines.length === 0) return
  appendFileSync(file, lines.join("\n") + "\n", { mode: 0o600 })
  // The mode is applied when the file is created. Only a pre-existing file
  // needs a chmod, and doing it once keeps the model-request path free of
  // extra syscalls.
  if (!hardenedFiles.has(file)) {
    hardenFile(file)
    hardenedFiles.add(file)
  }
}

function ensureSessionRoot(root: string): string {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  hardenDirectory(root)
  const dir = sessionsRoot(root)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  hardenDirectory(dir)
  return dir
}

function ensureSessionDir(root: string, sessionID: string): string {
  ensureSessionRoot(root)
  const dir = join(sessionsRoot(root), safeDirName(sessionID))
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  hardenDirectory(dir)
  return dir
}

const PENDING_TTL_MS = 5 * 60 * 1000

type SessionWriter = {
  readonly dir: string
  readonly requestsFile: string
  readonly systemsFile: string
  readonly messagesFile: string
  readonly bodiesDir: string
  knownSystems: Set<string> | null
  knownMessages: Set<string> | null
  readonly pending: Map<string, Array<{ readonly id: string; readonly at: number }>>
}

export type V2Writer = {
  readonly writeAssembled: (kind: string, event: AssembledEvent) => void
  readonly writeHttp: (event: HttpEvent) => Promise<void>
  readonly active: Set<string>
}

export type V2WriterOptions = {
  readonly onWrite?: (written: { readonly at: string }) => void
  readonly onError?: (error: unknown) => void
}

/** The HTTP kind an assembled kind belongs to. */
function httpKind(kind: string): string {
  return kind === "context" ? "primary" : kind
}

export function createV2Writer(root: string, options: V2WriterOptions = {}): V2Writer {
  const sessions = new Map<string, SessionWriter>()
  const active = new Set<string>()
  // Keep the hot per-session hash sets bounded. A long-running server can see
  // thousands of sessions; reloading a missing session from disk is cheap and
  // only happens when that session is written again.
  const MAX_CACHED_SESSIONS = 32

  const fail = (error: unknown): void => {
    try {
      options.onError?.(error)
    } catch {
      // Reporting an error must not raise another one.
    }
  }

  const evict = (): void => {
    if (sessions.size <= MAX_CACHED_SESSIONS) return
    const now = Date.now()
    for (const [id, writer] of sessions) {
      let live = false
      for (const [kind, queue] of writer.pending) {
        while (queue.length > 0 && now - queue[0]!.at > PENDING_TTL_MS) queue.shift()
        if (queue.length === 0) writer.pending.delete(kind)
        else live = true
      }
      if (live) continue
      sessions.delete(id)
      return
    }
    // Every cached session has a request waiting for its HTTP body. Keep them;
    // the map will shrink once those requests finish.
  }

  const session = (sessionID: string): SessionWriter => {
    const existing = sessions.get(sessionID)
    if (existing !== undefined) {
      // A viewer can delete a session, and retention can prune one, while this
      // writer still holds its directory and hash sets. Recreate it instead of
      // appending to a path that no longer exists.
      if (!existsSync(existing.dir)) {
        sessions.delete(sessionID)
      } else {
        // Map insertion order doubles as an LRU.
        sessions.delete(sessionID)
        sessions.set(sessionID, existing)
        return existing
      }
    }
    const dir = ensureSessionDir(root, sessionID)
    active.add(safeDirName(sessionID))
    const next: SessionWriter = {
      dir,
      requestsFile: join(dir, REQUESTS_FILE),
      systemsFile: join(dir, SYSTEMS_FILE),
      messagesFile: join(dir, MESSAGES_FILE),
      bodiesDir: join(dir, BODIES_DIR),
      knownSystems: null,
      knownMessages: null,
      pending: new Map(),
    }
    sessions.set(sessionID, next)
    evict()
    return next
  }

  const writeAssembled = (kind: string, event: AssembledEvent): void => {
    try {
      const current = session(event.sessionID)
      current.knownSystems ??= hashSet(current.systemsFile)
      current.knownMessages ??= hashSet(current.messagesFile)

      const systemJson = JSON.stringify(event.system ?? [])
      const systemHash = sha256(systemJson)
      const systemLines: string[] = []
      if (!current.knownSystems.has(systemHash)) {
        systemLines.push(`{"v":2,"hash":"${systemHash}","system":${systemJson}}`)
        current.knownSystems.add(systemHash)
      }

      const messages = Array.isArray(event.messages) ? event.messages : []
      const messageHashes: string[] = []
      const messageLines: string[] = []
      let messageBytes = 0
      for (const message of messages) {
        const json = JSON.stringify(message) ?? "null"
        const hash = sha256(json)
        messageHashes.push(hash)
        messageBytes += Buffer.byteLength(json, "utf8")
        if (!current.knownMessages.has(hash)) {
          messageLines.push(`{"v":2,"hash":"${hash}","message":${json}}`)
          current.knownMessages.add(hash)
        }
      }

      const tools = event.tools === undefined ? [] : Object.keys(event.tools)
      const bytes =
        Buffer.byteLength(systemJson, "utf8") +
        messageBytes +
        tools.reduce((total, tool) => total + Buffer.byteLength(tool, "utf8"), 0)

      appendLines(current.systemsFile, systemLines)
      appendLines(current.messagesFile, messageLines)

      const requestID = randomUUID()
      const at = new Date().toISOString()
      const request: V2AssembledLine = {
        v: V2,
        type: "assembled",
        requestID,
        at,
        kind,
        sessionID: event.sessionID,
        ...(typeof event.agent === "string" ? { agent: event.agent } : {}),
        ...(event.model === undefined ? {} : { model: event.model }),
        systemHash,
        messageHashes,
        tools,
        messages: messages.length,
        bytes,
      }
      appendLines(current.requestsFile, [line(request)])

      const queue = current.pending.get(httpKind(kind)) ?? []
      queue.push({ id: requestID, at: Date.now() })
      // A provider error can leave a request without an HTTP counterpart. Keep
      // the queue bounded instead of retaining IDs for the process lifetime.
      if (queue.length > 16) queue.shift()
      current.pending.set(httpKind(kind), queue)
      options.onWrite?.({ at })
    } catch (error) {
      fail(error)
    }
  }

  const writeHttp = async (event: HttpEvent): Promise<void> => {
    try {
      const current = session(event.sessionID)
      const captured = await captureBodyBytes(event.request)
      mkdirSync(current.bodiesDir, { recursive: true, mode: 0o700 })
      hardenDirectory(current.bodiesDir)
      const bodyFile = join(current.bodiesDir, `${captured.hash}.bin`)
      if (!existsSync(bodyFile)) {
        const temporary = join(current.bodiesDir, `${captured.hash}.${randomUUID()}.tmp`)
        writeFileSync(temporary, captured.bytes, { mode: 0o600 })
        renameSync(temporary, bodyFile)
        hardenFile(bodyFile)
      }

      const queue = current.pending.get(event.kind) ?? []
      const now = Date.now()
      // A failed request can leave an assembled ID behind. Do not pair a new
      // body with a stale request from minutes ago.
      while (queue.length > 0 && now - queue[0]!.at > PENDING_TTL_MS) queue.shift()
      const requestID = queue.shift()?.id ?? randomUUID()
      if (queue.length === 0) current.pending.delete(event.kind)
      else current.pending.set(event.kind, queue)
      const at = new Date().toISOString()
      const request: V2HttpLine = {
        v: V2,
        type: "http",
        requestID,
        at,
        kind: event.kind,
        sessionID: event.sessionID,
        ...(typeof event.agent === "string" ? { agent: event.agent } : {}),
        ...(event.model === undefined ? {} : { model: event.model }),
        url: event.request.url,
        bodyHash: captured.hash,
        bodyEncoding: captured.encoding,
        contentType: captured.contentType,
        bodyBytes: captured.bodyBytes,
        decodedBytes: null,
        ...(captured.truncated ? { truncated: true as const } : {}),
        bytes: captured.bodyBytes,
      }
      appendLines(current.requestsFile, [line(request)])
      options.onWrite?.({ at })
    } catch (error) {
      fail(error)
    }
  }

  return { writeAssembled, writeHttp, active }
}

function emptyCache(root: string): Cache {
  return {
    root,
    sessions: new Map(),
    byKey: new Map(),
    sorted: [],
    requestBytes: 0,
    lastScanMs: 0,
    error: null,
  }
}

function parseRequestFile(file: string, sessionDirName: string): Map<string, V2Entry> {
  const entries = new Map<string, V2Entry>()
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch {
    return entries
  }
  for (const raw of text.split("\n")) {
    if (raw === "") continue
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>
    } catch {
      continue
    }
    if (parsed.v !== V2) continue
    if (parsed.type === "assembled") {
      const assembled = parsed as unknown as V2AssembledLine
      if (typeof assembled.requestID !== "string" || typeof assembled.at !== "string") {
        continue
      }
      const key = `v2:${sessionDirName}:${assembled.requestID}`
      const existing = entries.get(assembled.requestID)
      const entry: V2Entry = {
        key,
        cursor: `${assembled.at}|${assembled.requestID}`,
        sessionDir: sessionDirName,
        sessionID: assembled.sessionID,
        requestID: assembled.requestID,
        at: assembled.at,
        kind: assembled.kind,
        type: "assembled",
        agent: typeof assembled.agent === "string" ? assembled.agent : null,
        model: modelRef(assembled.model),
        bytes: assembled.bytes,
        messages: assembled.messages,
        hasBody: existing?.http != null,
        bodyBytes: existing?.bodyBytes ?? null,
        assembled,
        http: existing?.http ?? null,
      }
      entries.set(assembled.requestID, entry)
    } else if (parsed.type === "http") {
      const http = parsed as unknown as V2HttpLine
      if (typeof http.requestID !== "string" || typeof http.at !== "string") {
        continue
      }
      const existing = entries.get(http.requestID)
      const key = existing?.key ?? `v2:${sessionDirName}:${http.requestID}`
      const entry: V2Entry = {
        key,
        cursor: `${http.at}|${http.requestID}`,
        sessionDir: sessionDirName,
        sessionID: http.sessionID,
        requestID: http.requestID,
        at: existing?.assembled === null || existing?.assembled === undefined ? http.at : existing.at,
        kind: existing?.assembled === null || existing?.assembled === undefined ? http.kind : existing.kind,
        type: existing?.assembled === null || existing?.assembled === undefined ? "http" : "assembled",
        agent:
          existing?.assembled === null || existing?.assembled === undefined
            ? typeof http.agent === "string"
              ? http.agent
              : null
            : existing.agent,
        model:
          existing?.assembled === null || existing?.assembled === undefined ? modelRef(http.model) : existing.model,
        bytes:
          existing?.assembled === null || existing?.assembled === undefined
            ? http.bytes
            : existing.bytes,
        messages: existing?.messages ?? null,
        hasBody: true,
        bodyBytes: http.bodyBytes,
        assembled: existing?.assembled ?? null,
        http,
      }
      entries.set(http.requestID, entry)
    }
  }
  return entries
}

export function invalidateV2(root: string): void {
  caches.delete(root)
  const prefix = join(root, "")
  for (const key of readCaches.keys()) {
    if (key.startsWith(prefix)) readCaches.delete(key)
  }
  for (const key of searchCaches.keys()) {
    if (key.startsWith(`${root}|`)) searchCaches.delete(key)
  }
}

export function ensureV2(root: string): Cache {
  let cache = caches.get(root)
  if (cache === undefined) {
    cache = emptyCache(root)
    caches.set(root, cache)
  }

  const started = performance.now()
  const next = new Map<string, SessionCache>()
  let changed = false
  let requestBytes = 0

  let directories: string[] = []
  try {
    directories = readdirSync(sessionsRoot(root), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    directories = []
  }

  for (const dirName of directories) {
    const file = join(sessionsRoot(root), dirName, REQUESTS_FILE)
    let stats
    try {
      stats = statSync(file)
    } catch {
      continue
    }
    if (!stats.isFile()) continue
    requestBytes += stats.size
    const existing = cache.sessions.get(dirName)
    if (existing !== undefined && existing.size === stats.size) {
      next.set(dirName, existing)
      continue
    }
    next.set(dirName, {
      dir: dirName,
      file,
      size: stats.size,
      entries: parseRequestFile(file, dirName),
    })
    changed = true
  }

  if (next.size !== cache.sessions.size) changed = true
  if (!changed) {
    cache.requestBytes = requestBytes
    cache.lastScanMs = Math.round(performance.now() - started)
    return cache
  }

  const byKey = new Map<string, V2Entry>()
  const sorted: V2Entry[] = []
  for (const session of next.values()) {
    for (const entry of session.entries.values()) {
      byKey.set(entry.key, entry)
      sorted.push(entry)
    }
  }
  sorted.sort((left, right) => {
    if (left.at !== right.at) return left.at < right.at ? 1 : -1
    return left.requestID < right.requestID ? 1 : left.requestID > right.requestID ? -1 : 0
  })

  cache.sessions = next
  cache.byKey = byKey
  cache.sorted = sorted
  cache.requestBytes = requestBytes
  cache.error = null
  cache.lastScanMs = Math.round(performance.now() - started)
  return cache
}

function matches(entry: V2Entry, filters: LogFilters): boolean {
  if (filters.sessionID !== undefined && entry.sessionID !== filters.sessionID) return false
  if (filters.kind !== undefined && entry.kind !== filters.kind) return false
  if (filters.agent !== undefined && entry.agent !== filters.agent) return false
  if (filters.type === "assembled" && entry.assembled === null) return false
  if (filters.type === "http" && !entry.hasBody) return false
  const modelLabel = entry.model === null ? "" : [entry.model.providerID, entry.model.id, entry.model.variant].filter(Boolean).join("/")
  if (filters.model !== undefined && !modelLabel.toLowerCase().includes(filters.model.toLowerCase())) return false
  if (filters.query !== undefined) {
    const haystack = [entry.at, entry.type, entry.kind, entry.sessionID, entry.agent, modelLabel, entry.http?.url]
      .filter((value) => typeof value === "string")
      .join(" ")
      .toLowerCase()
    if (!haystack.includes(filters.query.toLowerCase())) return false
  }
  return true
}

export type V2ListInput = LogFilters & {
  readonly limit?: number
  readonly cursor?: string
}

export type V2ListOutput = {
  readonly entries: readonly LogSummary[]
  readonly hasMore: boolean
  readonly records: number
  readonly error: string | null
}

function summaryOf(entry: V2Entry): LogSummary {
  return {
    key: entry.key,
    cursor: entry.cursor,
    bytes: entry.bytes,
    at: entry.at,
    type: entry.type,
    kind: entry.kind,
    sessionID: entry.sessionID,
    agent: entry.agent,
    model: entry.model,
    url: entry.http?.url ?? null,
    ...(entry.messages === null ? {} : { messages: entry.messages }),
    ...(entry.bodyBytes === null ? {} : { bodyBytes: entry.bodyBytes }),
    hasBody: entry.hasBody,
  }
}

export function v2List(root: string, input: V2ListInput): V2ListOutput {
  armV2(root)
  const cache = ensureV2(root)
  const limit = clampPage(input.limit)
  const entries: LogSummary[] = []
  let hasMore = false
  for (const entry of cache.sorted) {
    if (input.cursor !== undefined && entry.cursor >= input.cursor) continue
    if (!matches(entry, input)) continue
    entries.push(summaryOf(entry))
    if (entries.length > limit) {
      hasMore = true
      entries.pop()
      break
    }
  }

  return {
    entries,
    hasMore,
    records: cache.sorted.length,
    error: cache.error,
  }
}

function snippetOf(text: string, needle: string, ignoreCase: boolean): string {
  const haystack = ignoreCase ? text.toLowerCase() : text
  const at = haystack.indexOf(ignoreCase ? needle.toLowerCase() : needle)
  if (at < 0) return ""
  const start = Math.max(0, at - 60)
  const end = Math.min(text.length, at + needle.length + 80)
  const body = text.slice(start, end).replace(/\s+/g, " ").trim()
  return `${start > 0 ? "…" : ""}${body}${end < text.length ? "…" : ""}`
}

function metadataText(entry: V2Entry): string {
  const model = entry.model === null ? "" : [entry.model.providerID, entry.model.id, entry.model.variant].filter(Boolean).join("/")
  return [entry.at, entry.type, entry.kind, entry.sessionID, entry.agent, model, entry.http?.url]
    .filter((value): value is string => typeof value === "string" && value !== "")
    .join(" ")
}

/**
 * Bounded content search over the v2 store. Metadata is checked first, then the
 * system prompt, the message bodies and finally the raw HTTP body. Body blobs
 * are decoded only when their entry is reached, and both a byte and a time
 * budget stop the scan early.
 */
export function v2Search(root: string, input: SearchInput, signal?: AbortSignal): SearchOutput {
  armV2(root)
  const cache = ensureV2(root)
  const query = boundedString(input.query, MAX_SEARCH_QUERY)
  if (query === undefined) throw new LogError("bad_request", "query must not be empty")

  const cacheKey = [
    root,
    cache.requestBytes,
    input.sessionID ?? "",
    input.type ?? "",
    input.kind ?? "",
    input.agent ?? "",
    input.model ?? "",
    input.limit ?? "",
    input.budgetBytes ?? "",
    input.budgetMs ?? "",
    input.ignoreCase === true ? "i" : "s",
    query,
  ].join("|")
  const cached = searchCaches.get(cacheKey)
  if (cached !== undefined && Date.now() - cached.at < 5_000) return cached.output

  const limit = clampInteger(input.limit, 1, MAX_SEARCH_RESULTS, 50)
  const budgetBytes = clampSearchBytes(input.budgetBytes)
  const budgetMs = clampSearchMs(input.budgetMs)
  const filters = { ...input, query: undefined }
  const ignoreCase = input.ignoreCase === true
  const needle = ignoreCase ? query.toLowerCase() : query
  const matchesOut: SearchMatch[] = []
  let scannedBytes = 0
  let skipped = 0
  let partial = false
  const started = performance.now()
  const sessionMaps = new Map<string, ValueMaps | null>()

  for (const entry of cache.sorted) {
    if (signal?.aborted === true || performance.now() - started >= budgetMs || scannedBytes >= budgetBytes) {
      partial = true
      break
    }
    if (!matches(entry, filters)) continue

    const metadata = metadataText(entry)
    const metadataHaystack = ignoreCase ? metadata.toLowerCase() : metadata
    if (metadataHaystack.includes(needle)) {
      matchesOut.push({ entry: summaryOf(entry), snippet: snippetOf(metadata, query, ignoreCase) })
      if (matchesOut.length >= limit) {
        partial = true
        break
      }
      continue
    }

    let snippet = ""
    if (entry.assembled !== null) {
      let maps = sessionMaps.get(entry.sessionDir)
      if (maps === undefined) {
        maps =
          sessionMapBytes(root, entry.sessionDir) <= MAX_SESSION_MAP_BYTES ? mapsFor(root, entry.sessionDir) : null
        sessionMaps.set(entry.sessionDir, maps)
      }
      if (maps === null) {
        // A very large session is not loaded into memory for a content scan;
        // metadata and the HTTP body are still searched below.
        skipped += 1
      } else {
        const system = maps.systems.get(entry.assembled.systemHash)
        if (system !== undefined) {
          const text = JSON.stringify(system) ?? ""
          scannedBytes += Buffer.byteLength(text, "utf8")
          snippet = snippetOf(text, query, ignoreCase)
        } else {
          skipped += 1
        }
        if (snippet === "") {
          for (const hash of entry.assembled.messageHashes) {
            const message = maps.messages.get(hash)
            if (message === undefined) {
              skipped += 1
              continue
            }
            const text = JSON.stringify(message) ?? ""
            scannedBytes += Buffer.byteLength(text, "utf8")
            snippet = snippetOf(text, query, ignoreCase)
            if (snippet !== "") break
            if (scannedBytes >= budgetBytes || performance.now() - started >= budgetMs) break
          }
        }
      }
    }
    if (snippet === "" && entry.http !== null) {
      const stored = readBody(root, entry.sessionDir, entry.http.bodyHash)
      if (stored === null) {
        skipped += 1
      } else {
        const decoded = decodeStoredBody(stored, entry.http.bodyEncoding)
        if (decoded.text === null) {
          skipped += 1
        } else {
          scannedBytes += Buffer.byteLength(decoded.text, "utf8")
          snippet = snippetOf(decoded.text, query, ignoreCase)
        }
      }
    }

    if (snippet !== "") {
      matchesOut.push({ entry: summaryOf(entry), snippet })
      if (matchesOut.length >= limit) {
        partial = true
        break
      }
    }
  }

  const output: SearchOutput = {
    matches: matchesOut,
    partial,
    scannedBytes,
    skipped,
    error: cache.error,
  }
  searchCaches.set(cacheKey, { at: Date.now(), output })
  while (searchCaches.size > 8) {
    const oldest = searchCaches.keys().next().value
    if (oldest === undefined) break
    searchCaches.delete(oldest)
  }
  return output
}

function mapCache(root: string, sessionDirName: string): MapCache {
  const key = join(root, sessionDirName)
  const existing = readCaches.get(key)
  if (existing !== undefined) {
    // Map insertion order doubles as an LRU.
    readCaches.delete(key)
    readCaches.set(key, existing)
    return existing
  }
  const cache: MapCache = {
    key,
    systemsFile: join(sessionDir(root, sessionDirName), SYSTEMS_FILE),
    messagesFile: join(sessionDir(root, sessionDirName), MESSAGES_FILE),
    systemsSize: -1,
    messagesSize: -1,
    systems: null,
    messages: null,
    bytes: 0,
  }
  readCaches.set(key, cache)
  // Message and system maps can be large. Keep only the sessions the viewer is
  // actively reading; the next read reloads from disk.
  while (readCaches.size > MAX_READ_CACHES) {
    const oldest = readCaches.keys().next().value
    if (oldest === undefined) break
    readCaches.delete(oldest)
  }
  return cache
}

/** Keep the parsed-map cache within a byte budget, not only a session count. */
function trimReadCaches(protect: string): void {
  let total = 0
  for (const cache of readCaches.values()) total += cache.bytes
  for (const [key, cache] of readCaches) {
    if (readCaches.size <= 1 || total <= MAX_READ_CACHE_BYTES) break
    if (key === protect) continue
    readCaches.delete(key)
    total -= cache.bytes
  }
}

function loadMap(file: string, field: "system" | "message"): Map<string, unknown> {
  const map = new Map<string, unknown>()
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch {
    return map
  }
  for (const entry of text.split("\n")) {
    if (entry === "") continue
    try {
      const parsed = JSON.parse(entry) as Record<string, unknown>
      if (parsed.v !== V2 || typeof parsed.hash !== "string") continue
      map.set(parsed.hash, parsed[field])
    } catch {
      // A partial trailing line from a crash is ignored.
    }
  }
  return map
}

function mapsFor(root: string, sessionDirName: string): { systems: Map<string, unknown>; messages: Map<string, unknown> } {
  const cache = mapCache(root, sessionDirName)
  let systemsSize = -1
  let messagesSize = -1
  try {
    systemsSize = statSync(cache.systemsFile).size
    messagesSize = statSync(cache.messagesFile).size
  } catch {
    // Missing files are empty maps.
  }
  if (cache.systems === null || cache.systemsSize !== systemsSize) {
    cache.systems = loadMap(cache.systemsFile, "system")
    cache.systemsSize = systemsSize
  }
  if (cache.messages === null || cache.messagesSize !== messagesSize) {
    cache.messages = loadMap(cache.messagesFile, "message")
    cache.messagesSize = messagesSize
  }
  cache.bytes = Math.max(0, systemsSize) + Math.max(0, messagesSize)
  trimReadCaches(cache.key)
  return { systems: cache.systems, messages: cache.messages }
}

function readBody(root: string, sessionDirName: string, bodyHash: string): Buffer | null {
  if (!/^[a-f0-9]{64}$/.test(bodyHash)) return null
  try {
    return readFileSync(join(sessionDir(root, sessionDirName), BODIES_DIR, `${bodyHash}.bin`))
  } catch {
    return null
  }
}

export type V2ReadOutput = {
  readonly record: Record<string, unknown> | null
  readonly bytes: number
  readonly truncated: boolean
  /** A larger `maxBytes` could return more of the same request. */
  readonly moreAvailable: boolean
  /** Logical size of the complete request, including the decoded body. */
  readonly fullBytes: number
  readonly notFound: boolean
  readonly paths?: {
    readonly session: string
    readonly requests: string
    readonly body?: string
  }
}

type ValueMaps = {
  readonly systems: Map<string, unknown>
  readonly messages: Map<string, unknown>
}

/** Read only the requested hashes, streaming the NDJSON file instead of loading it. */
function readValuesFromDisk(file: string, field: "system" | "message", wanted: ReadonlySet<string>): Map<string, unknown> {
  const found = new Map<string, unknown>()
  if (wanted.size === 0) return found
  let fd: number | undefined
  try {
    fd = openSync(file, "r")
    const buffer = Buffer.allocUnsafe(STREAM_CHUNK_BYTES)
    let carry = Buffer.alloc(0)
    while (true) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      const chunk =
        carry.length === 0
          ? buffer.subarray(0, bytesRead)
          : Buffer.concat([carry, buffer.subarray(0, bytesRead)])
      let start = 0
      while (true) {
        const newline = chunk.indexOf(0x0a, start)
        if (newline === -1) break
        const line = chunk.toString("utf8", start, newline)
        const hash = /^\{"v":2,"hash":"([a-f0-9]{64})"/.exec(line)?.[1]
        if (hash !== undefined && wanted.has(hash) && !found.has(hash)) {
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>
            if (parsed.v === V2) found.set(hash, parsed[field])
          } catch {
            // A partial or malformed line is treated as missing.
          }
          if (found.size === wanted.size) return found
        }
        start = newline + 1
      }
      carry = Buffer.from(chunk.subarray(start))
    }
    if (carry.length > 0) {
      const line = carry.toString("utf8")
      const hash = /^\{"v":2,"hash":"([a-f0-9]{64})"/.exec(line)?.[1]
      if (hash !== undefined && wanted.has(hash) && !found.has(hash)) {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>
          if (parsed.v === V2) found.set(hash, parsed[field])
        } catch {
          // Ignore the partial trailing line from a crash.
        }
      }
    }
  } catch {
    // Missing or unreadable file: every requested hash stays missing.
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  return found
}

function sessionMapBytes(root: string, sessionDirName: string): number {
  let total = 0
  try {
    total += statSync(join(sessionDir(root, sessionDirName), SYSTEMS_FILE)).size
  } catch {
    // Missing systems file.
  }
  try {
    total += statSync(join(sessionDir(root, sessionDirName), MESSAGES_FILE)).size
  } catch {
    // Missing messages file.
  }
  return total
}

function mapsForRead(root: string, entry: V2Entry, maxMapBytes: number): ValueMaps | null {
  if (entry.assembled === null) return null
  if (sessionMapBytes(root, entry.sessionDir) <= maxMapBytes) {
    return mapsFor(root, entry.sessionDir)
  }
  const systems = readValuesFromDisk(
    join(sessionDir(root, entry.sessionDir), SYSTEMS_FILE),
    "system",
    new Set([entry.assembled.systemHash]),
  )
  const messages = readValuesFromDisk(
    join(sessionDir(root, entry.sessionDir), MESSAGES_FILE),
    "message",
    new Set(entry.assembled.messageHashes),
  )
  return { systems, messages }
}

type SystemPart = {
  readonly system: unknown
  readonly used: number
  readonly truncated: boolean
  readonly budgetTruncated: boolean
}

type MessagePart = {
  readonly messages: unknown[]
  readonly used: number
  readonly truncated: boolean
  readonly budgetTruncated: boolean
}

type HttpPart = {
  readonly http: Record<string, unknown> | null
  readonly used: number
  readonly truncated: boolean
  readonly budgetTruncated: boolean
  readonly bodyLogicalBytes: number | null
}

function assembleSystem(entry: V2Entry, maps: ValueMaps | null, max: number): SystemPart {
  const stored = entry.assembled === null || maps === null ? undefined : maps.systems.get(entry.assembled.systemHash)
  let system: unknown = stored ?? []
  let used = Buffer.byteLength(JSON.stringify(system), "utf8")
  if (used <= max) return { system, used, truncated: false, budgetTruncated: false }

  // A pathological system prompt must still respect the record cap. Keep its
  // serialized prefix so the viewer can show what the model received.
  const text = sliceUtf8(JSON.stringify(system), Math.max(0, max - 64))
  system = [{ type: "text", text }]
  used = Buffer.byteLength(text, "utf8")
  return { system, used, truncated: true, budgetTruncated: true }
}

function assembleMessages(entry: V2Entry, maps: ValueMaps | null, max: number, used: number): MessagePart {
  const messages: unknown[] = []
  let truncated = false
  let budgetTruncated = false
  if (entry.assembled === null || maps === null) {
    return { messages, used, truncated, budgetTruncated }
  }

  for (const hash of entry.assembled.messageHashes) {
    const message = maps.messages.get(hash)
    if (message === undefined) {
      // A message line can be missing after a crash or a partial prune; the
      // request is still readable, but it is incomplete.
      truncated = true
      continue
    }
    const size = Buffer.byteLength(JSON.stringify(message), "utf8")
    if (used + size > max) {
      truncated = true
      budgetTruncated = true
      break
    }
    messages.push(message)
    used += size
  }
  return { messages, used, truncated, budgetTruncated }
}

function assembleHttp(entry: V2Entry, root: string, max: number, used: number): HttpPart {
  if (entry.http === null) {
    return { http: null, used, truncated: false, budgetTruncated: false, bodyLogicalBytes: null }
  }

  const stored = readBody(root, entry.sessionDir, entry.http.bodyHash)
  if (stored === null) {
    return {
      http: {
        url: entry.http.url,
        bodyUnavailable: true,
        bodyEncoding: entry.http.bodyEncoding,
        bodyBytes: entry.http.bodyBytes,
      },
      used,
      truncated: false,
      budgetTruncated: false,
      bodyLogicalBytes: null,
    }
  }

  const decoded = decodeStoredBody(stored, entry.http.bodyEncoding)
  // The line records the wire size; the decoded size is what the viewer budget
  // actually counts. Compute it before slicing the body.
  const decodedBodyBytes =
    decoded.decodedBytes ??
    (decoded.text !== null ? Buffer.byteLength(decoded.text, "utf8") : (decoded.base64?.length ?? 0))
  const bodyLogicalBytes = entry.http.truncated === true ? entry.http.bodyBytes : decodedBodyBytes
  let body = decoded.text
  let bodyBase64 = decoded.base64
  const bodyCapped = entry.http.truncated === true
  let bodyTruncated = bodyCapped
  let budgetTruncated = false
  const remaining = Math.max(0, max - used)
  if (body !== null) {
    const bodyBytes = Buffer.byteLength(body, "utf8")
    if (bodyBytes > remaining) {
      body = sliceUtf8(body, remaining)
      bodyTruncated = true
      budgetTruncated = true
    }
  } else if (bodyBase64 !== null) {
    const kept = Math.min(bodyBase64.length, remaining)
    if (kept < bodyBase64.length) {
      bodyBase64 = bodyBase64.slice(0, kept)
      bodyTruncated = true
      budgetTruncated = true
    }
  }
  const http: Record<string, unknown> = {
    url: entry.http.url,
    ...(body === null ? {} : { body }),
    ...(bodyBase64 === null ? {} : { bodyBase64 }),
    bodyEncoding: entry.http.bodyEncoding,
    ...(entry.http.contentType === undefined ? {} : { contentType: entry.http.contentType }),
    bodyBytes: entry.http.bodyBytes,
    ...(decoded.decodedBytes === null ? {} : { decodedBytes: decoded.decodedBytes }),
    ...(bodyCapped ? { bodyCapped: true } : {}),
    ...(bodyTruncated ? { bodyTruncated: true } : {}),
  }
  return {
    http,
    used: used + (body === null ? (bodyBase64?.length ?? 0) : Buffer.byteLength(body, "utf8")),
    truncated: bodyTruncated,
    budgetTruncated,
    bodyLogicalBytes,
  }
}

function buildRecord(
  entry: V2Entry,
  system: unknown,
  messages: unknown[],
  http: Record<string, unknown> | null,
): Record<string, unknown> {
  return {
    type: entry.assembled === null ? "http" : "assembled",
    at: entry.at,
    kind: entry.kind,
    sessionID: entry.sessionID,
    ...(entry.agent === null ? {} : { agent: entry.agent }),
    ...(entry.model === null ? {} : { model: entry.model }),
    ...(entry.assembled === null
      ? {}
      : {
          system,
          messages,
          tools: entry.assembled.tools,
          messageCount: entry.assembled.messages,
          bytes: entry.assembled.bytes,
        }),
    ...(entry.http === null ? {} : { url: entry.http.url }),
    ...(entry.assembled === null && http !== null ? http : {}),
    ...(entry.assembled !== null && http !== null ? { http } : {}),
  }
}

function fullBytesOf(entry: V2Entry, bodyLogicalBytes: number | null): number {
  const httpBytes = entry.http === null ? 0 : (bodyLogicalBytes ?? entry.http.bodyBytes)
  return entry.assembled === null ? (entry.http === null ? entry.bytes : httpBytes) : entry.bytes + httpBytes
}

export type V2ReadOptions = {
  /** Test hook: force the streaming path with a value below the session size. */
  readonly maxMapBytes?: number
}

export function v2Read(
  root: string,
  key: string,
  maxBytes: number = MAX_RECORD_BYTES,
  options: V2ReadOptions = {},
): V2ReadOutput {
  armV2(root)
  const cache = ensureV2(root)
  const entry = cache.byKey.get(key)
  if (entry === undefined) {
    return { record: null, bytes: 0, truncated: false, moreAvailable: false, fullBytes: 0, notFound: true }
  }

  const max = clampReadBytes(maxBytes)
  const maps = mapsForRead(root, entry, options.maxMapBytes ?? MAX_SESSION_MAP_BYTES)
  const system = assembleSystem(entry, maps, max)
  const messages = assembleMessages(entry, maps, max, system.used)
  const http = assembleHttp(entry, root, max, messages.used)
  const record = buildRecord(entry, system.system, messages.messages, http.http)
  const budgetTruncated = system.budgetTruncated || messages.budgetTruncated || http.budgetTruncated

  return {
    record,
    bytes: entry.bytes,
    truncated: system.truncated || messages.truncated || http.truncated,
    moreAvailable: budgetTruncated && max < MAX_FULL_RECORD_BYTES,
    fullBytes: fullBytesOf(entry, http.bodyLogicalBytes),
    notFound: false,
    paths: {
      session: sessionDir(root, entry.sessionDir),
      requests: join(sessionDir(root, entry.sessionDir), REQUESTS_FILE),
      ...(entry.http === null
        ? {}
        : { body: join(sessionDir(root, entry.sessionDir), BODIES_DIR, `${entry.http.bodyHash}.bin`) }),
    },
  }
}

function storageBytes(root: string): number {
  const now = Date.now()
  const key = `storage:${root}`
  const previous = storageCache.get(key)
  if (previous !== undefined && now - previous.at < 30_000) return previous.bytes
  let total = 0
  try {
    for (const session of readdirSync(sessionsRoot(root), { withFileTypes: true })) {
      if (!session.isDirectory()) continue
      const dir = join(sessionsRoot(root), session.name)
      for (const file of readdirSync(dir, { withFileTypes: true })) {
        if (file.isFile()) {
          try {
            total += statSync(join(dir, file.name)).size
          } catch {
            // A file removed by retention while scanning.
          }
        } else if (file.isDirectory()) {
          for (const child of readdirSync(join(dir, file.name), { withFileTypes: true })) {
            if (!child.isFile()) continue
            try {
              total += statSync(join(dir, file.name, child.name)).size
            } catch {
              // A file removed by retention while scanning.
            }
          }
        }
      }
    }
  } catch {
    total = 0
  }
  storageCache.set(key, { at: now, bytes: total })
  return total
}

const storageCache = new Map<string, { at: number; bytes: number }>()

export type V2Status = {
  readonly bytes: number
  readonly sessions: number
  readonly requests: number
  readonly requestBytes: number
  readonly lastScanMs: number
  readonly error: string | null
  readonly warnings: readonly string[]
}

export function v2Status(root: string): V2Status {
  const cache = ensureV2(root)
  const bytes = storageBytes(root)
  const path = inspectPath(root)
  const warnings: string[] = []
  let directory = false
  try {
    directory = statSync(root).isDirectory()
  } catch {
    // Missing root: the writer will create it on the next enabled request.
  }
  if (process.platform !== "win32" && path.mode !== null && (path.mode & 0o077) !== 0) warnings.push("directory-permissions")
  if (path.symlink) warnings.push("symlink")
  if (path.exists && !directory) warnings.push("not-regular")
  return {
    bytes,
    sessions: cache.sessions.size,
    requests: cache.sorted.length,
    requestBytes: cache.requestBytes,
    lastScanMs: cache.lastScanMs,
    error: cache.error,
    warnings,
  }
}

export function v2Delete(root: string, target: "current" | "all", sessionID?: string): number {
  let freed = 0
  const remove = (dir: string): void => {
    try {
      for (const file of readdirSync(dir, { withFileTypes: true })) {
        if (file.isFile()) {
          try {
            freed += statSync(join(dir, file.name)).size
          } catch {
            // Missing file.
          }
        } else if (file.isDirectory()) {
          for (const child of readdirSync(join(dir, file.name), { withFileTypes: true })) {
            if (!child.isFile()) continue
            try {
              freed += statSync(join(dir, file.name, child.name)).size
            } catch {
              // Missing file.
            }
          }
        }
      }
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // A session already removed.
    }
  }

  if (target === "all") {
    try {
      for (const entry of readdirSync(sessionsRoot(root), { withFileTypes: true })) {
        if (entry.isDirectory()) remove(join(sessionsRoot(root), entry.name))
      }
    } catch {
      // No sessions directory.
    }
  } else if (sessionID !== undefined) {
    remove(join(sessionsRoot(root), safeDirName(sessionID)))
  }
  invalidateV2(root)
  storageCache.delete(`storage:${root}`)
  return freed
}

export type V2PruneResult = { readonly removed: number; readonly bytesFreed: number }

/**
 * A session that is still being written is left alone, but only for a grace
 * period. The writer's `active` set lives for the whole process, so treating it
 * as permanently pinned would make retention stop pruning every session that
 * was used since startup.
 */
const ACTIVE_GRACE_MS = 15 * 60 * 1000

export function v2Prune(root: string, retention: V2Retention, active: ReadonlySet<string>): V2PruneResult {
  let directories: string[] = []
  try {
    directories = readdirSync(sessionsRoot(root), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return { removed: 0, bytesFreed: 0 }
  }

  const sessions: Array<{ name: string; dir: string; mtime: number; bytes: number }> = []
  for (const name of directories) {
    const dir = join(sessionsRoot(root), name)
    let mtime = 0
    let bytes = 0
    try {
      mtime = statSync(dir).mtimeMs
      for (const file of readdirSync(dir, { withFileTypes: true })) {
        if (file.isFile()) {
          const stats = statSync(join(dir, file.name))
          bytes += stats.size
          mtime = Math.max(mtime, stats.mtimeMs)
        } else if (file.isDirectory()) {
          for (const child of readdirSync(join(dir, file.name), { withFileTypes: true })) {
            if (!child.isFile()) continue
            const stats = statSync(join(dir, file.name, child.name))
            bytes += stats.size
            mtime = Math.max(mtime, stats.mtimeMs)
          }
        }
      }
    } catch {
      continue
    }
    sessions.push({ name, dir, mtime, bytes })
  }

  sessions.sort((left, right) => left.mtime - right.mtime)
  const now = Date.now()
  const maxAge = retention.maxAgeDays * 24 * 60 * 60 * 1000
  let total = sessions.reduce((sum, session) => sum + session.bytes, 0)
  let remaining = sessions.length
  let removed = 0
  let bytesFreed = 0

  for (const session of sessions) {
    const tooOld = maxAge > 0 && now - session.mtime > maxAge
    const tooMany = remaining > retention.maxSessions
    const tooLarge = total > retention.maxTotalBytes
    if (!tooOld && !tooMany && !tooLarge) break
    if (active.has(session.name) && now - session.mtime < ACTIVE_GRACE_MS) continue
    rmSync(session.dir, { recursive: true, force: true })
    total -= session.bytes
    remaining -= 1
    bytesFreed += session.bytes
    removed += 1
  }

  if (removed > 0) {
    invalidateV2(root)
    storageCache.delete(`storage:${root}`)
  }
  return { removed, bytesFreed }
}

/** Exposed for tests. */
export function v2SessionDir(root: string, sessionID: string): string {
  return join(sessionsRoot(root), safeDirName(sessionID))
}
