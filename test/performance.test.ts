import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { armIndex, clearIndexes, ensureIndex, entriesFor, indexInfo } from "../src/log/scan"
import { fileStatus, listLog } from "../src/log/read"

const ROOT = mkdtempSync(join(tmpdir(), "prompt-logger-perf-"))

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
  clearIndexes()
})

function line(n: number): string {
  return (
    JSON.stringify({
      at: `2026-12-01T10:00:${String(n).padStart(2, "0")}.000Z`,
      type: "assembled",
      kind: "context",
      sessionID: `ses_${n}`,
      agent: "plan",
      model: { providerID: "anthropic", id: "claude" },
      system: [{ type: "text", text: "x".repeat(1000) }],
      messages: [],
      tools: ["read"],
    }) + "\n"
  )
}

async function warm(file: string): Promise<void> {
  armIndex(file)
  for (let attempt = 0; attempt < 200; attempt++) {
    ensureIndex(file)
    if (indexInfo(file).state !== "scanning") return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error("index did not warm up")
}

describe("reader performance invariants", () => {
  test("a warm list reads no log bytes", async () => {
    const file = join(ROOT, "warm.ndjson")
    writeFileSync(file, Array.from({ length: 20 }, (_, index) => line(index)).join(""))
    await warm(file)

    const before = indexInfo(file)
    const entriesBefore = entriesFor(file).length
    const result = listLog(file, { limit: 10 })

    expect(result.entries).toHaveLength(10)
    expect(indexInfo(file).scannedTo).toBe(before.scannedTo)
    expect(indexInfo(file).entries).toBe(before.entries)
    expect(entriesFor(file)).toHaveLength(entriesBefore)
  })

  test("file status does not arm or scan the index", () => {
    const file = join(ROOT, "status.ndjson")
    writeFileSync(file, line(1))

    const status = fileStatus(file)
    expect(status.bytes).toBeGreaterThan(0)
    expect(indexInfo(file).armed).toBe(false)
    expect(indexInfo(file).state).toBe("cold")
  })

  test("the index scans each byte once and is incremental", async () => {
    const file = join(ROOT, "incremental.ndjson")
    writeFileSync(file, line(1) + line(2))
    await warm(file)
    const first = indexInfo(file)
    expect(first.scannedTo).toBe(Buffer.byteLength(line(1) + line(2)))

    writeFileSync(file, line(1) + line(2) + line(3))
    await warm(file)
    const second = indexInfo(file)
    expect(second.scannedTo).toBe(Buffer.byteLength(line(1) + line(2) + line(3)))
    expect(second.entries).toBe(3)
  })
})
