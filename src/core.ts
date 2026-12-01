import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs"
import { dirname } from "node:path"
import { defaultFile, hardenDirectory, hardenFile, isDefaultDir, resolveLogFile } from "./log/paths"

export { defaultFile } from "./log/paths"

export type Options = {
  /** NDJSON destination for captured prompts. */
  file?: string
  /** Log the raw HTTP body of every model request. */
  http?: boolean
  /** Turn logging off: no hooks, no output file. */
  enabled?: boolean
  /**
   * Rotate the log at this many bytes, keeping the previous copy as
   * `<file>.1`. It is a rotation point, not a hard cap: with a log and its
   * backup the plugin uses up to about twice this value. `false` keeps a
   * single growing file.
   */
  rotateBytes?: number | false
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
  return options.http !== false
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
 */
export function createWriter(file: string, rotateBytes: number = DEFAULT_ROTATE_BYTES): Write {
  const backup = `${file}.1`
  const directory = dirname(file)
  const privateDirectory = isDefaultDir(directory)
  let ready = false

  const prepare = () => {
    if (ready) return
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    if (privateDirectory) hardenDirectory(directory)
    // An older version created the file with the process umask (0644 under
    // 0022). Harden it before the first append, so a rotation keeps the mode.
    hardenFile(file)
    ready = true
  }

  return (record) => {
    try {
      prepare()
      const line = JSON.stringify({ at: new Date().toISOString(), ...record }) + "\n"
      const size = Buffer.byteLength(line, "utf8")
      const current = existingSize(file)

      // `current > 0` keeps a single oversized record from rotating an empty
      // or missing file.
      if (rotateBytes > 0 && current > 0 && current + size > rotateBytes) {
        try {
          // One backup: the previous copy is replaced on every rotation.
          renameSync(file, backup)
        } catch (error) {
          console.error(`prompt-logger: rotation failed: ${String(error)}`)
        }
      }

      appendFileSync(file, line, { mode: 0o600 })
    } catch (error) {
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
  let body: string | undefined
  try {
    // Bodies are one-shot streams; clone before reading.
    body = await event.request.clone().text()
  } catch (error) {
    body = `unreadable: ${String(error)}`
  }
  return {
    type: "http",
    kind: event.kind,
    sessionID: event.sessionID,
    agent: event.agent,
    model: event.model,
    url: event.request.url,
    body,
  }
}
