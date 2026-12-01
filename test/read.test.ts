import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { armIndex, clearIndexes, ensureIndex, indexInfo } from "../src/log/scan"
import { clearReadCache, fileStatus, listLog, readLog, searchLog } from "../src/log/read"

const ROOT = mkdtempSync(join(tmpdir(), "prompt-logger-read-"))

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
  clearIndexes()
  clearReadCache()
})

function line(fields: Record<string, unknown>): string {
  return JSON.stringify(fields) + "\n"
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

function fixture(name: string): { file: string; first: string; second: string } {
  const file = join(ROOT, `${name}.ndjson`)
  const first = line({
    at: "2026-12-01T10:00:00.000Z",
    type: "assembled",
    kind: "context",
    sessionID: "ses_1",
    agent: "plan",
    model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
    system: [{ type: "text", text: "needle in the system prompt" }],
    messages: [],
    tools: ["read"],
  })
  const second = line({
    at: "2026-12-01T10:01:00.000Z",
    type: "http",
    kind: "primary",
    sessionID: "ses_2",
    agent: "build",
    model: { providerID: "openai", id: "gpt-5" },
    url: "https://api.example.com/v1/chat",
    body: JSON.stringify({ messages: [{ role: "user", content: "needle in the body" }] }),
  })
  writeFileSync(file, first + second)
  return { file, first, second }
}

describe("fileStatus", () => {
  test("reports a missing file without throwing", () => {
    const status = fileStatus(join(ROOT, "missing.ndjson"))
    expect(status.exists).toBe(false)
    expect(status.bytes).toBe(0)
    expect(status.warnings).toEqual([])
  })

  test("reports the size and mode of an existing file", () => {
    const { file, first, second } = fixture("status")
    const status = fileStatus(file)
    expect(status.exists).toBe(true)
    expect(status.bytes).toBe(Buffer.byteLength(first + second))
    expect(status.regular).toBe(true)
  })
})

describe("listLog", () => {
  test("returns newest first and starts the index on first use", async () => {
    const { file } = fixture("list")
    const firstPage = listLog(file, {})
    expect(firstPage.indexing).toBe(true)
    expect(firstPage.entries).toHaveLength(0)

    await warm(file)
    const secondPage = listLog(file, {})
    expect(secondPage.indexing).toBe(false)
    expect(secondPage.entries.map((entry) => entry.sessionID)).toEqual(["ses_2", "ses_1"])
    expect(secondPage.entries[0]).toMatchObject({ type: "http", kind: "primary", agent: "build" })
  })

  test("filters by metadata without touching content", async () => {
    const { file } = fixture("filters")
    await warm(file)

    expect(listLog(file, { sessionID: "ses_1" }).entries).toHaveLength(1)
    expect(listLog(file, { type: "http" }).entries[0]?.sessionID).toBe("ses_2")
    expect(listLog(file, { kind: "context" }).entries[0]?.sessionID).toBe("ses_1")
    expect(listLog(file, { agent: "build" }).entries[0]?.sessionID).toBe("ses_2")
    expect(listLog(file, { model: "openai/gpt-5" }).entries[0]?.sessionID).toBe("ses_2")
    expect(listLog(file, { query: "needle" }).entries).toHaveLength(0)
    expect(listLog(file, { query: "ses_1" }).entries).toHaveLength(1)
  })

  test("paginates with a stable offset cursor", async () => {
    const { file } = fixture("page")
    await warm(file)

    const first = listLog(file, { limit: 1 })
    expect(first.entries).toHaveLength(1)
    expect(first.hasMore).toBe(true)
    const cursor = first.entries[0]?.offset

    const second = listLog(file, { limit: 1, before: cursor })
    expect(second.entries).toHaveLength(1)
    expect(second.entries[0]?.sessionID).toBe("ses_1")
    expect(second.hasMore).toBe(false)
  })

  test("uses the backup source", async () => {
    const { file, first } = fixture("backup")
    writeFileSync(`${file}.1`, first)
    await warm(`${file}.1`)

    const result = listLog(file, { source: "backup" })
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0]?.sessionID).toBe("ses_1")
  })
})

describe("readLog", () => {
  test("returns the structured record at its offset", async () => {
    const { file, first } = fixture("read")
    await warm(file)

    const entry = listLog(file, {}).entries.find((item) => item.sessionID === "ses_1")
    expect(entry).toBeDefined()
    const result = await readLog(file, { offset: entry?.offset ?? 0, bytes: entry?.bytes ?? 1 })
    expect(result.truncated).toBe(false)
    expect(result.stale).toBe(false)
    expect(result.record).toMatchObject({ type: "assembled", sessionID: "ses_1" })
    expect(entry?.bytes).toBe(Buffer.byteLength(first))
  })

  test("caps a large record and reports the prefix", async () => {
    const file = join(ROOT, "large.ndjson")
    writeFileSync(file, line({ type: "assembled", body: "x".repeat(5000) }))
    await warm(file)

    const entry = listLog(file, {}).entries[0]
    const result = await readLog(file, { offset: entry?.offset ?? 0, bytes: entry?.bytes ?? 1, maxBytes: 1024 })
    expect(result.truncated).toBe(true)
    expect(result.record).toBeNull()
    expect(result.raw?.length).toBe(1024)
  })

  test("reports a malformed record instead of throwing", async () => {
    const file = join(ROOT, "parse-error.ndjson")
    writeFileSync(file, "not json\n")
    await warm(file)

    const entry = listLog(file, {}).entries[0]
    const result = await readLog(file, { offset: entry?.offset ?? 0, bytes: entry?.bytes ?? 1 })
    expect(result.parseError).toBe(true)
    expect(result.record).toBeNull()
    expect(result.raw).toBe("not json\n")
  })

  test("reports stale when the file shrank", async () => {
    const { file } = fixture("stale")
    await warm(file)
    const entry = listLog(file, {}).entries[0]

    truncateSync(file, 0)
    const result = await readLog(file, { offset: entry?.offset ?? 0, bytes: entry?.bytes ?? 1 })
    expect(result.stale).toBe(true)
  })

  test("rejects an invalid range", async () => {
    const { file } = fixture("invalid")
    await warm(file)
    await expect(readLog(file, { offset: -1, bytes: 10 })).rejects.toThrow(/offset/)
    await expect(readLog(file, { offset: 0, bytes: 0 })).rejects.toThrow(/bytes/)
  })

  test("throws not_found for a missing file", async () => {
    await expect(readLog(join(ROOT, "missing-file.ndjson"), { offset: 0, bytes: 1 })).rejects.toThrow(/not found/)
  })
})

describe("searchLog", () => {
  test("finds raw content and returns a snippet", async () => {
    const { file } = fixture("search")
    await warm(file)

    const result = await searchLog(file, { query: "needle in the body" })
    expect(result.indexing).toBe(false)
    expect(result.matches).toHaveLength(1)
    expect(result.matches[0]?.entry.sessionID).toBe("ses_2")
    expect(result.matches[0]?.snippet).toContain("needle in the body")
  })

  test("is case sensitive unless asked otherwise", async () => {
    const { file } = fixture("case")
    await warm(file)

    expect((await searchLog(file, { query: "NEEDLE" })).matches).toHaveLength(0)
    expect((await searchLog(file, { query: "NEEDLE", ignoreCase: true })).matches).toHaveLength(2)
  })

  test("combines metadata filters with the content query", async () => {
    const { file } = fixture("search-filter")
    await warm(file)

    const result = await searchLog(file, { query: "needle", sessionID: "ses_1" })
    expect(result.matches).toHaveLength(1)
    expect(result.matches[0]?.entry.sessionID).toBe("ses_1")
  })

  test("returns indexing before the scan is warm", async () => {
    const { file } = fixture("search-cold")
    // No warm() here: the first search arms the index and reports progress.
    const result = await searchLog(file, { query: "needle" })
    expect(result.indexing).toBe(true)
  })
})
