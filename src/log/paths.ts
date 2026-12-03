import { chmodSync, lstatSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"

/**
 * The store lives in its own directory, never directly in the shared `opencode`
 * tree. That lets the plugin keep the directory private (`0700`) without
 * touching a directory OpenCode and every other plugin also write to.
 *
 * - Windows: `%LOCALAPPDATA%\opencode\prompt-logger`
 * - macOS: `~/Library/Application Support/opencode/prompt-logger`
 * - Linux/other: `$XDG_STATE_HOME/opencode/prompt-logger`,
 *   falling back to `~/.local/state/opencode/prompt-logger`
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

/** Expand a leading `~` or `~/` the way every shell does. */
export function expandHome(path: string, home: string = homedir()): string {
  if (path === "~") return home
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(home, path.slice(2))
  return path
}

/**
 * Resolve the effective store root. A configured path may be absolute, start
 * with `~`, or be relative to the project location. The result is always an
 * absolute path, so the writer, the reader and the UI act on the same store.
 */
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

const POSIX = process.platform !== "win32"

/**
 * Keep the plugin's own directory private. A configured root is not ours to
 * chmod, but the per-session directories created inside it are.
 */
export function hardenDirectory(dir: string): void {
  if (!POSIX) return
  try {
    chmodSync(dir, 0o700)
  } catch {
    // A read-only or foreign directory: the file mode still protects it.
  }
}

/** The store carries unredacted prompts, so every file is owner-only on POSIX. */
export function hardenFile(file: string): void {
  if (!POSIX) return
  try {
    if (statSync(file).isFile()) chmodSync(file, 0o600)
  } catch {
    // Missing file or a directory at the path: the caller reports the error.
  }
}

export type PathState = {
  readonly exists: boolean
  readonly regular: boolean
  readonly symlink: boolean
  readonly mode: number | null
  readonly directoryMode: number | null
}

/**
 * The filesystem facts the UI needs: whether the path exists, its mode and
 * whether it is a symlink. It never changes anything. The store-specific
 * warnings are built by the v2 status, because they depend on it being a
 * directory rather than a file.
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
    }
  }

  let symlink = false
  try {
    symlink = lstatSync(file).isSymbolicLink()
  } catch {
    // The path disappeared between stat and lstat: report what stat saw.
  }

  let directoryMode: number | null = null
  try {
    directoryMode = statSync(dirname(file)).mode & 0o777
  } catch {
    // The parent is gone: no mode to judge.
  }

  return {
    exists: true,
    regular: stats.isFile(),
    symlink,
    mode: stats.mode & 0o777,
    directoryMode,
  }
}
