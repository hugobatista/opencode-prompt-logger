import { closeSync, existsSync, ftruncateSync, openSync, renameSync, statSync, unlinkSync } from "node:fs"
import { ensureRegularFile, hardenFile } from "./paths"
import { LogError, clearReadCache } from "./read"
import { invalidateIndex } from "./scan"

export type TruncateTarget = "current" | "backup" | "all"

export type TruncateResult = {
  readonly target: TruncateTarget
  readonly bytesFreed: number
}

export type RotateResult = {
  readonly rotated: boolean
  readonly bytes: number
}

// Maintenance is serialised: two clients pressing "truncate" and "rotate" at
// the same time must not interleave their syscalls. The queue never rejects,
// so one failed action does not block the next.
let queue: Promise<unknown> = Promise.resolve()

function exclusive<T>(action: () => Promise<T>): Promise<T> {
  const run = queue.then(action, action)
  queue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

function sizeOf(file: string): number {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

function assertRegular(file: string): void {
  try {
    ensureRegularFile(file)
  } catch (error) {
    throw new LogError("io", error instanceof Error ? error.message : String(error))
  }
}

/** Empty the current file in place, keeping its inode for the open writer. */
function truncateCurrent(file: string): number {
  const before = sizeOf(file)
  if (before === 0 && !existsSync(file)) return 0
  assertRegular(file)
  let fd: number | undefined
  try {
    fd = openSync(file, "r+")
    ftruncateSync(fd, 0)
  } catch (error) {
    throw new LogError("io", error instanceof Error ? error.message : String(error))
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  hardenFile(file)
  return before
}

/** Remove the rotated copy, if any. */
function removeBackup(file: string): number {
  const backup = `${file}.1`
  const before = sizeOf(backup)
  if (!existsSync(backup)) return 0
  assertRegular(backup)
  try {
    unlinkSync(backup)
  } catch (error) {
    throw new LogError("io", error instanceof Error ? error.message : String(error))
  }
  return before
}

function invalidate(file: string): void {
  invalidateIndex(file)
  invalidateIndex(`${file}.1`)
  clearReadCache()
}

export async function truncateLog(file: string, target: TruncateTarget): Promise<TruncateResult> {
  return exclusive(async () => {
    let bytesFreed = 0
    if (target === "current" || target === "all") bytesFreed += truncateCurrent(file)
    if (target === "backup" || target === "all") bytesFreed += removeBackup(file)
    invalidate(file)
    return { target, bytesFreed }
  })
}

export async function rotateLog(file: string): Promise<RotateResult> {
  return exclusive(async () => {
    const bytes = sizeOf(file)
    if (!existsSync(file)) return { rotated: false, bytes: 0 }
    assertRegular(file)

    const backup = `${file}.1`
    try {
      renameSync(file, backup)
    } catch (error) {
      // Windows and some antivirus products refuse to replace an existing
      // backup. Removing it first is the same result the POSIX rename gives.
      if (isReplaceError(error) && existsSync(backup)) {
        try {
          unlinkSync(backup)
          renameSync(file, backup)
        } catch (retry) {
          throw new LogError("io", retry instanceof Error ? retry.message : String(retry))
        }
      } else {
        throw new LogError("io", error instanceof Error ? error.message : String(error))
      }
    }

    invalidate(file)
    return { rotated: true, bytes }
  })
}

function isReplaceError(error: unknown): boolean {
  if (error === null || typeof error !== "object" || !("code" in error)) return false
  const code = String((error as { code: unknown }).code)
  return code === "EEXIST" || code === "EPERM" || code === "EACCES" || code === "EBUSY"
}
