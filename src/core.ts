import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs"
import { dirname } from "node:path"
import { captureBody } from "./log/body"
import { ensureRegularFile, hardenDirectory, hardenFile, isDefaultDir, resolveLogFile } from "./log/paths"

export { defaultFile } from "./log/paths"

export type Options = {
  /**
   * Legacy v1 NDJSON destination. When set (and `directory` is not), the
   * plugin keeps the single-file format.
   */
  file?: string
  /**
   * v2 log root: one directory per session with deduplicated messages and
   * HTTP body blobs. Defaults to the plugin's per-user state directory.
   */
  directory?: string
  /**
   * v2 retention. The total budget otherwise follows `rotateBytes`; sessions
   * older than `maxAgeDays` and beyond `maxSessions` are removed.
   */
  retention?: {
    maxTotalBytes?: number | false
    maxAgeDays?: number
    maxSessions?: number
  }
  /**
   * Opt in to the raw HTTP body of every model request. Off by default: the
   * assembled request is recorded regardless, and bodies are usually the
   * largest part of the store.
   */
  http?: boolean
  /** Turn logging off: no writes, no output file. The viewer RPC stays active. */
  enabled?: boolean
  /**
   * Rotate the log at this many bytes, keeping the previous copy as
   * `<file>.1`. It is a rotation point, not a hard cap: with a log and its
   * backup the plugin uses up to about twice this value. `false` keeps a
   * single growing file.
   */
  rotateBytes?: number | false
  /**
   * Allow the viewer to truncate the log or rotate it. Defaults to `true`.
   * Set `false` on a shared server where the RPC should be read-only.
   */
  maintenance?: boolean
}

/** Rotation point used when no `rotateBytes` option is configured: 256 MiB. */
export const DEFAULT_ROTATE_BYTES = 256 * 1024 * 1024

/** Model request kinds captured through one hook each. */
export const CONTEXT_KINDS = ["context", "compaction", "generate", "title"] as const

export type ContextKind = (typeof CONTEXT_KINDS)[number]

export type LogRecord = Record<string, unknown>

/**
 * Structural view of the `context`, `compaction`, `generate` and `title` hook
 * events. `agent` and `tools` are only present on the kinds that carry them
 * (`title` has neither), so every field accepts the shape of the event it
 * actually receives.
 */
export type AssembledEvent = {
  readonly sessionID: string
  readonly model?: unknown
  readonly system?: unknown
  readonly messages?: unknown
  readonly agent?: unknown
  readonly tools?: Record<string, unknown>
}

/** Structural view of the `http.request` hook event. */
export type HttpEvent = {
  readonly sessionID: string
  readonly agent: unknown
  readonly model: unknown
  readonly kind: string
  readonly request: Request
}

export function resolveFile(options: Options, base?: string): string {
  return resolveLogFile(options.file, base)
}

export function isEnabled(options: Options): boolean {
  return options.enabled !== false
}

export function shouldLogHttp(options: Options): boolean {
  return options.http === true
}

/** Rotation point in bytes. `0` means one file that grows without a limit. */
export function resolveRotateBytes(options: Options): number {
  const value = options.rotateBytes
  if (value === false) return 0
  if (value === undefined) return DEFAULT_ROTATE_BYTES
  return value > 0 ? Math.floor(value) : 0
}

function existingSize(file: string): number {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

export type Write = (record: LogRecord) => void

export type WrittenRecord = {
  readonly at: string
  readonly rotated: boolean
}

export type WriteError = {
  readonly at: string
  readonly code?: string
  readonly message: string
}

export type WriterOptions = {
  /** Called after a successful append. It must stay O(1); it is never awaited. */
  readonly observe?: (written: WrittenRecord) => void
  /** Called on a swallowed write or rotation error. It never carries a prompt. */
  readonly onError?: (error: WriteError) => void
}

/**
 * Append one NDJSON line per record, rotating to `<file>.1` once the file
 * passes `rotateBytes`. The size is read from the file before every write, so
 * a second writer on the same file (a TUI and a server, say) cannot push it
 * past the rotation point unnoticed. A failed write or rotation is reported on
 * stderr and swallowed: a logger must never break a model request.
 *
 * The parent directory is created on the first write, not when the plugin
 * loads: a disabled plugin must not create a directory. The file is created
 * owner-only where POSIX allows, and an existing file is hardened once before
 * the first append.
 *
 * `rotateBytes` may be a getter so a runtime override takes effect without
 * re-registering hooks. The observer is called after the append and only
 * copies small metadata; it never parses or serialises the record again.
 */
export function createWriter(
  file: string,
  rotateBytes: number | (() => number) = DEFAULT_ROTATE_BYTES,
  options: WriterOptions = {},
): Write {
  const backup = `${file}.1`
  const directory = dirname(file)
  const privateDirectory = isDefaultDir(directory)
  const limit = typeof rotateBytes === "function" ? rotateBytes : () => rotateBytes
  let ready = false

  const prepare = () => {
    if (ready) return
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    if (privateDirectory) hardenDirectory(directory)
    // A directory, a device or a FIFO at the path would fail obscurely or
    // block the append. A symlink to a regular file is fine.
    ensureRegularFile(file)
    // An older version created the file with the process umask (0644 under
    // 0022). Harden it before the first append, so a rotation keeps the mode.
    hardenFile(file)
    ready = true
  }

  const report = (error: unknown): void => {
    const code = error !== null && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : undefined
    try {
      options.onError?.({ at: new Date().toISOString(), ...(code === undefined ? {} : { code }), message: String(error) })
    } catch {
      // Reporting an error must not raise a second one.
    }
  }

  return (record) => {
    try {
      prepare()
      const at = new Date().toISOString()
      const line = JSON.stringify({ at, ...record }) + "\n"
      const size = Buffer.byteLength(line, "utf8")
      const current = existingSize(file)
      let rotated = false

      // `current > 0` keeps a single oversized record from rotating an empty
      // or missing file.
      const rotateAt = limit()
      if (rotateAt > 0 && current > 0 && current + size > rotateAt) {
        try {
          // One backup: the previous copy is replaced on every rotation.
          renameSync(file, backup)
          rotated = true
        } catch (error) {
          report(error)
          console.error(`prompt-logger: rotation failed: ${String(error)}`)
        }
      }

      appendFileSync(file, line, { mode: 0o600 })

      if (options.observe !== undefined) {
        try {
          options.observe({ at, rotated })
        } catch {
          // A viewer notification must never break a model request.
        }
      }
    } catch (error) {
      report(error)
      console.error(`prompt-logger: ${String(error)}`)
    }
  }
}

export function assembledRecord(kind: ContextKind, event: AssembledEvent): LogRecord {
  return {
    type: "assembled",
    kind,
    sessionID: event.sessionID,
    agent: event.agent,
    model: event.model,
    system: event.system,
    messages: event.messages,
    tools: event.tools ? Object.keys(event.tools) : [],
  }
}

export async function httpRecord(event: HttpEvent): Promise<LogRecord> {
  let captured
  try {
    // Bodies are one-shot streams; capture a clone as bytes, not as text.
    captured = await captureBody(event.request)
  } catch (error) {
    return {
      type: "http",
      kind: event.kind,
      sessionID: event.sessionID,
      agent: event.agent,
      model: event.model,
      url: event.request.url,
      body: `unreadable: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  return {
    type: "http",
    kind: event.kind,
    sessionID: event.sessionID,
    agent: event.agent,
    model: event.model,
    url: event.request.url,
    ...(captured.text === null ? {} : { body: captured.text }),
    ...(captured.base64 === null ? {} : { bodyBase64: captured.base64 }),
    bodyEncoding: captured.encoding,
    contentType: captured.contentType,
    bodyBytes: captured.bodyBytes,
    decodedBytes: captured.decodedBytes,
    ...(captured.truncated ? { bodyTruncated: true } : {}),
    bodyHash: captured.hash,
  }
}
