import { chmodSync, lstatSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"

/**
 * The log lives in its own directory, never directly in the shared `opencode`
 * tree. That lets the plugin keep the directory private (`0700`) without
 * touching a directory OpenCode and every other plugin also write to.
 *
 * - Windows: `%LOCALAPPDATA%\opencode\prompt-logger\prompts.ndjson`
 * - macOS: `~/Library/Application Support/opencode/prompt-logger/prompts.ndjson`
 * - Linux/other: `$XDG_STATE_HOME/opencode/prompt-logger/prompts.ndjson`,
 *   falling back to `~/.local/state/opencode/prompt-logger/prompts.ndjson`
 *
 * Pure by design so every OS can be asserted from any machine.
 */
export function defaultDir(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): string {
  const name = join("opencode", "prompt-logger")
  if (platform === "win32") {
    return join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), name)
  }
  if (platform === "darwin") {
    return join(homedir(), "Library", "Application Support", name)
  }
  return join(env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), name)
}

/** NDJSON destination used when no `file` option is configured. */
export function defaultFile(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): string {
  return join(defaultDir(env, platform), "prompts.ndjson")
}

/** Expand a leading `~` or `~/` the way every shell does. */
export function expandHome(path: string, home: string = homedir()): string {
  if (path === "~") return home
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(home, path.slice(2))
  return path
}

/**
 * Resolve the effective log path. A configured path may be absolute, start
 * with `~`, or be relative to the project location. The result is always an
 * absolute path, so the writer, the reader and the UI act on the same file.
 */
export function resolveLogFile(
  configured: string | undefined,
  base?: string,
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): string {
  if (configured === undefined || configured === "") return resolve(defaultFile(env, platform))
  const expanded = expandHome(configured)
  return isAbsolute(expanded) ? resolve(expanded) : resolve(base ?? process.cwd(), expanded)
}

/** Resolve the v2 log directory the same way a v1 file path is resolved. */
export function resolveLogDirectory(
  configured: string | undefined,
  base?: string,
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): string {
  if (configured === undefined || configured === "") return resolve(defaultDir(env, platform))
  const expanded = expandHome(configured)
  return isAbsolute(expanded) ? resolve(expanded) : resolve(base ?? process.cwd(), expanded)
}

/** Whether `dir` is the plugin's own default directory. */
export function isDefaultDir(
  dir: string,
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): boolean {
  const actual = resolve(dir)
  const expected = resolve(defaultDir(env, platform))
  return platform === "win32" ? actual.toLowerCase() === expected.toLowerCase() : actual === expected
}

/**
 * A configured path must not be a directory, a device or a FIFO: appending or
 * truncating would fail obscurely, or block. Symlinks to a regular file are
 * followed because moving the state directory to another disk is legitimate.
 * A missing file is fine - the writer creates it.
 */
export function ensureRegularFile(path: string): void {
  let stats
  try {
    stats = statSync(path)
  } catch {
    return
  }
  if (!stats.isFile()) throw new Error(`not a regular file: ${path}`)
}

const POSIX = process.platform !== "win32"

/**
 * Keep the plugin's own directory private. It is called only for the default
 * directory: a user-chosen parent directory (a shared temp directory, a log
 * volume) is not ours to chmod.
 */
export function hardenDirectory(dir: string): void {
  if (!POSIX) return
  try {
    chmodSync(dir, 0o700)
  } catch {
    // A read-only or foreign directory: the file mode still protects it.
  }
}

/** The log carries unredacted prompts, so it is owner-only on POSIX. */
export function hardenFile(file: string): void {
  if (!POSIX) return
  try {
    if (statSync(file).isFile()) chmodSync(file, 0o600)
  } catch {
    // Missing file or a directory at the path: the caller reports the error.
  }
}

export type PathWarning =
  | "file-permissions"
  | "directory-permissions"
  | "symlink"
  | "not-regular"

export type PathState = {
  readonly exists: boolean
  readonly regular: boolean
  readonly symlink: boolean
  readonly mode: number | null
  readonly directoryMode: number | null
  readonly warnings: readonly PathWarning[]
}

/**
 * What the UI needs to warn about: a log readable by other users, a directory
 * others can write to, or a path that is not a regular file. It never changes
 * anything.
 */
export function inspectPath(file: string): PathState {
  let stats
  try {
    stats = statSync(file)
  } catch {
    return {
      exists: false,
      regular: false,
      symlink: false,
      mode: null,
      directoryMode: null,
      warnings: [],
    }
  }

  let symlink = false
  try {
    symlink = lstatSync(file).isSymbolicLink()
  } catch {
    // The file disappeared between stat and lstat: report what stat saw.
  }

  let directoryMode: number | null = null
  try {
    directoryMode = statSync(dirname(file)).mode & 0o777
  } catch {
    // The parent is gone: no mode to judge.
  }

  const mode = stats.mode & 0o777
  const warnings: PathWarning[] = []
  if (!stats.isFile()) warnings.push("not-regular")
  if (POSIX) {
    if ((mode & 0o077) !== 0) warnings.push("file-permissions")
    if (directoryMode !== null && (directoryMode & 0o022) !== 0) warnings.push("directory-permissions")
  }
  if (symlink) warnings.push("symlink")

  return {
    exists: true,
    regular: stats.isFile(),
    symlink,
    mode,
    directoryMode,
    warnings,
  }
}
