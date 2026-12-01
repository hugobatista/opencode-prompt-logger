import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { rotateLog, truncateLog } from "../src/log/maintain"
import { clearIndexes } from "../src/log/scan"
import { clearReadCache } from "../src/log/read"

const ROOT = mkdtempSync(join(tmpdir(), "prompt-logger-maintain-"))

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
  clearIndexes()
  clearReadCache()
})

function line(n: number): string {
  return JSON.stringify({ type: "assembled", sessionID: `ses_${n}` }) + "\n"
}

describe("truncateLog", () => {
  test("empties the current file and keeps the backup", async () => {
    const file = join(ROOT, "current.ndjson")
    writeFileSync(file, line(1) + line(2))
    writeFileSync(`${file}.1`, line(0))

    const result = await truncateLog(file, "current")
    expect(result.bytesFreed).toBe(Buffer.byteLength(line(1) + line(2)))
    expect(statSync(file).size).toBe(0)
    expect(existsSync(`${file}.1`)).toBe(true)
  })

  test("removes the backup and keeps the current file", async () => {
    const file = join(ROOT, "backup.ndjson")
    writeFileSync(file, line(1))
    writeFileSync(`${file}.1`, line(0))

    const result = await truncateLog(file, "backup")
    expect(result.bytesFreed).toBe(Buffer.byteLength(line(0)))
    expect(existsSync(`${file}.1`)).toBe(false)
    expect(statSync(file).size).toBeGreaterThan(0)
  })

  test("clears both with all", async () => {
    const file = join(ROOT, "all.ndjson")
    writeFileSync(file, line(1))
    writeFileSync(`${file}.1`, line(0))

    await truncateLog(file, "all")
    expect(statSync(file).size).toBe(0)
    expect(existsSync(`${file}.1`)).toBe(false)
  })

  test("is a no-op for a missing file", async () => {
    const result = await truncateLog(join(ROOT, "missing.ndjson"), "all")
    expect(result.bytesFreed).toBe(0)
  })
})

describe("rotateLog", () => {
  test("moves the current file to the single backup", async () => {
    const file = join(ROOT, "rotate.ndjson")
    writeFileSync(file, line(1) + line(2))

    const result = await rotateLog(file)
    expect(result.rotated).toBe(true)
    expect(result.bytes).toBe(Buffer.byteLength(line(1) + line(2)))
    expect(existsSync(file)).toBe(false)
    expect(readFileSync(`${file}.1`, "utf8")).toBe(line(1) + line(2))
  })

  test("replaces an existing backup", async () => {
    const file = join(ROOT, "replace.ndjson")
    writeFileSync(file, line(2))
    writeFileSync(`${file}.1`, line(1))

    await rotateLog(file)
    expect(readFileSync(`${file}.1`, "utf8")).toBe(line(2))
  })

  test("reports no rotation for a missing file", async () => {
    expect(await rotateLog(join(ROOT, "nothing.ndjson"))).toEqual({ rotated: false, bytes: 0 })
  })
})
