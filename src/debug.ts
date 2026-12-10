import { appendFileSync, chmodSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

const PLUGIN_ID = "prompt-logger"
const PREFIX = `[${PLUGIN_ID}]`
const MAX_BYTES = 1_048_576
const MAX_FIELD = 2_000

export type DebugLevel = "debug" | "warn" | "error"

/**
 * The per-user state directory. The `opencode` tree is shared with the host and
 * every other plugin, so the plugin keeps its own directory.
 *
 * - Windows: `%LOCALAPPDATA%\opencode\prompt-logger\debug.log`
 * - macOS: `~/Library/Application Support/opencode/prompt-logger/debug.log`
 * - Linux/other: `$XDG_STATE_HOME/opencode/prompt-logger/debug.log`,
 *   falling back to `~/.local/state/opencode/prompt-logger/debug.log`
 */
export function debugPath(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): string {
  const name = join("opencode", PLUGIN_ID, "debug.log")
  const home = env.HOME ?? env.USERPROFILE ?? homedir()
  if (platform === "win32") {
    return join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), name)
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", name)
  }
  return join(env.XDG_STATE_HOME ?? join(home, ".local", "state"), name)
}

let bytes = -1

function currentSize(path: string): number {
  if (bytes >= 0) return bytes
  try {
    bytes = statSync(path).size
  } catch {
    bytes = 0
  }
  return bytes
}

function rotate(path: string): void {
  try {
    renameSync(path, `${path}.1`)
  } catch {
    // A missing or locked file must not break the caller.
  }
  bytes = 0
}

function field(value: string): string {
  const single = value.replace(/\r?\n/g, " ").trim()
  return single.length > MAX_FIELD ? `${single.slice(0, MAX_FIELD)}…` : single
}

/** Append one line to the plugin log. Failures are deliberately silent. */
export function writeDebug(level: DebugLevel, message: string, details?: string): void {
  const path = debugPath()
  try {
    const directory = dirname(path)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    if (process.platform !== "win32") {
      try {
        chmodSync(directory, 0o700)
      } catch {
        // A directory we do not own keeps its mode.
      }
    }

    const line = `${new Date().toISOString()} ${PREFIX} ${level} ${field(message)}${
      details === undefined ? "" : ` ${field(details)}`
    }\n`
    const size = currentSize(path)
    const next = Buffer.byteLength(line)
    if (size + next > MAX_BYTES) rotate(path)
    appendFileSync(path, line, { mode: 0o600 })
    if (process.platform !== "win32") {
      try {
        chmodSync(path, 0o600)
      } catch {
        // The file mode is best effort; the line is already written.
      }
    }
    bytes = (bytes < 0 ? 0 : bytes) + next
  } catch {
    // Debug logging must never fail the plugin or the command it observes.
  }
}

/** Size of the active debug log, or 0 when it does not exist yet. */
export function debugSize(): number {
  return currentSize(debugPath())
}

export function clearDebug(): void {
  try {
    rmSync(debugPath(), { force: true })
  } catch {
    // Clearing is best effort too.
  }
  bytes = 0
}
