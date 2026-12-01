import { afterAll, describe, expect, test } from "bun:test"
import {
  appendFileSync,
  mkdtempSync,
  renameSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  armIndex,
  clearIndexes,
  ensureIndex,
  entriesFor,
  indexInfo,
  invalidateIndex,
  noteWrite,
} from "../src/log/scan"
import { parseHead } from "../src/log/head"

const ROOT = mkdtempSync(join(tmpdir(), "prompt-logger-scan-"))

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
  clearIndexes()
})

function line(fields: Record<string, unknown>): string {
  return JSON.stringify(fields) + "\n"
}

async function waitForIndex(file: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    ensureIndex(file)
    if (indexInfo(file).state !== "scanning") return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error("index scan did not finish")
}

function bytesOf(text: string): number {
  return Buffer.byteLength(text, "utf8")
}

describe("log index", () => {
  test("indexes complete lines with byte offsets", async () => {
    const file = join(ROOT, "basic.ndjson")
    const first = line({ at: "2026-12-01T10:00:00.000Z", type: "assembled", kind: "context", sessionID: "ses_1" })
    const second = line({ at: "2026-12-01T10:01:00.000Z", type: "http", kind: "primary", sessionID: "ses_2" })
    writeFileSync(file, first + second)

    armIndex(file)
    await waitForIndex(file)

    const entries = entriesFor(file)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ offset: 0, bytes: bytesOf(first), type: "assembled", sessionID: "ses_1" })
    expect(entries[1]).toMatchObject({ offset: bytesOf(first), bytes: bytesOf(second), type: "http" })
    expect(indexInfo(file)).toMatchObject({ state: "warm", scannedTo: bytesOf(first) + bytesOf(second), capped: false })
  })

  test("does not read the log when the index is warm", async () => {
    const file = join(ROOT, "warm.ndjson")
    writeFileSync(file, line({ at: "2026-12-01T10:00:00.000Z", type: "assembled" }))

    armIndex(file)
    await waitForIndex(file)
    const before = indexInfo(file)

    ensureIndex(file)
    expect(indexInfo(file)).toEqual(before)
    expect(entriesFor(file)).toHaveLength(1)
  })

  test("picks up an external append incrementally", async () => {
    const file = join(ROOT, "append.ndjson")
    writeFileSync(file, line({ type: "assembled", sessionID: "ses_1" }))

    armIndex(file)
    await waitForIndex(file)
    expect(entriesFor(file)).toHaveLength(1)

    appendFileSync(file, line({ type: "http", sessionID: "ses_2" }))
    await waitForIndex(file)
    expect(entriesFor(file).map((entry) => entry.sessionID)).toEqual(["ses_1", "ses_2"])
  })

  test("leaves an in-flight line until its newline arrives", async () => {
    const file = join(ROOT, "partial.ndjson")
    const complete = line({ type: "assembled", sessionID: "ses_1" })
    writeFileSync(file, complete + '{"type":"assembled","sessionID":"ses_2"}')

    armIndex(file)
    await waitForIndex(file)
    expect(entriesFor(file)).toHaveLength(1)
    expect(indexInfo(file).state).toBe("warm")

    appendFileSync(file, "\n")
    await waitForIndex(file)
    expect(entriesFor(file)).toHaveLength(2)
    expect(entriesFor(file)[1]?.sessionID).toBe("ses_2")
  })

  test("skips empty lines and indexes malformed lines as unknown", async () => {
    const file = join(ROOT, "malformed.ndjson")
    writeFileSync(file, "\n" + "not json\n" + line({ type: "assembled", sessionID: "ses_1" }))

    armIndex(file)
    await waitForIndex(file)

    const entries = entriesFor(file)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ type: null, sessionID: null })
    expect(entries[1]?.sessionID).toBe("ses_1")
  })

  test("handles CRLF without losing the fields", async () => {
    const file = join(ROOT, "crlf.ndjson")
    writeFileSync(file, JSON.stringify({ at: "x", type: "assembled", sessionID: "ses_1" }) + "\r\n")

    armIndex(file)
    await waitForIndex(file)

    expect(entriesFor(file)[0]?.sessionID).toBe("ses_1")
  })

  test("indexes a record much larger than a read chunk", async () => {
    const file = join(ROOT, "huge.ndjson")
    const huge = line({
      at: "2026-12-01T10:00:00.000Z",
      type: "assembled",
      kind: "context",
      sessionID: "ses_big",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude" },
      system: [{ type: "text", text: "x".repeat(10 * 1024 * 1024) }],
    })
    writeFileSync(file, huge)

    armIndex(file)
    await waitForIndex(file)

    const entries = entriesFor(file)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ offset: 0, bytes: bytesOf(huge), sessionID: "ses_big" })
  })

  test("resets when the file is truncated", async () => {
    const file = join(ROOT, "truncate.ndjson")
    writeFileSync(file, line({ sessionID: "ses_1" }) + line({ sessionID: "ses_2" }))
    armIndex(file)
    await waitForIndex(file)
    expect(entriesFor(file)).toHaveLength(2)

    truncateSync(file, 0)
    await waitForIndex(file)
    expect(entriesFor(file)).toHaveLength(0)
    expect(indexInfo(file).scannedTo).toBe(0)
  })

  test("resets when the file is rotated away", async () => {
    const file = join(ROOT, "rotate.ndjson")
    writeFileSync(file, line({ sessionID: "ses_1" }))
    armIndex(file)
    await waitForIndex(file)

    renameSync(file, `${file}.1`)
    writeFileSync(file, line({ sessionID: "ses_2" }))
    await waitForIndex(file)

    expect(entriesFor(file).map((entry) => entry.sessionID)).toEqual(["ses_2"])
  })

  test("accepts a writer line only at the indexed end", async () => {
    const file = join(ROOT, "writer.ndjson")
    writeFileSync(file, "")
    armIndex(file)
    await waitForIndex(file)

    const text = line({ at: "2026-12-01T10:00:00.000Z", type: "assembled", sessionID: "ses_1" })
    writeFileSync(file, text)
    noteWrite(file, { offset: 0, bytes: bytesOf(text), ...parseHead(text) }, false)
    expect(entriesFor(file)).toHaveLength(1)
    expect(entriesFor(file)[0]?.sessionID).toBe("ses_1")

    // A line that does not start at the indexed end is left to the scanner.
    noteWrite(file, { offset: 999, bytes: 10, ...parseHead(text) }, false)
    expect(entriesFor(file)).toHaveLength(1)
  })

  test("invalidating a file clears its entries", async () => {
    const file = join(ROOT, "invalidate.ndjson")
    writeFileSync(file, line({ sessionID: "ses_1" }))
    armIndex(file)
    await waitForIndex(file)
    expect(entriesFor(file)).toHaveLength(1)

    invalidateIndex(file)
    expect(entriesFor(file)).toHaveLength(0)
    expect(indexInfo(file).state).toBe("cold")
  })
})
