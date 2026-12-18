import { afterAll, describe, expect, test } from "bun:test"
import { basename, join } from "node:path"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { gzipSync } from "node:zlib"
import {
  createV2Writer,
  ensureV2,
  invalidateV2,
  v2Delete,
  v2List,
  v2Prune,
  v2Read,
  v2Search,
  v2SessionDir,
  v2Status,
} from "../server/log/v2"
import { MAX_FULL_RECORD_BYTES } from "../gui/lib/log/limits"

const ROOT = mkdtempSync(join(tmpdir(), "prompt-logger-v2-"))

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
  invalidateV2(ROOT)
})

function assembled(sessionID: string, messages: unknown[], system: unknown = [{ type: "text", text: "You are an agent." }]) {
  return {
    sessionID,
    agent: "plan",
    model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
    system,
    messages,
    tools: { read: {}, write: {} },
  }
}

function request(body: BodyInit, headers: Record<string, string> = {}) {
  return new Request("https://api.example.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  })
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 2))
}

function ageSession(dir: string, date: Date): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) ageSession(path, date)
    else utimesSync(path, date, date)
  }
  utimesSync(dir, date, date)
}

describe("v2 writer", () => {
  test("deduplicates messages and systems across requests", async () => {
    const writer = createV2Writer(ROOT, { onError: (error) => { throw error } })
    const first = assembled("ses_a", [{ role: "user", content: "one" }])
    await writer.writeAssembled("context", first)
    await writer.writeAssembled("context", {
      ...first,
      messages: [{ role: "user", content: "one" }, { role: "assistant", content: "two" }],
    })

    const files = readFileSync(join(v2SessionDir(ROOT, "ses_a"), "messages.ndjson"), "utf8").trim().split("\n")
    expect(files).toHaveLength(2)
    expect(readFileSync(join(v2SessionDir(ROOT, "ses_a"), "systems.ndjson"), "utf8").trim().split("\n")).toHaveLength(1)

    const list = v2List(ROOT, { limit: 10 })
    expect(list.entries).toHaveLength(2)
    expect(list.entries[0]?.type).toBe("assembled")
    expect(list.entries[0]?.sessionID).toBe("ses_a")
    expect(Object.prototype.hasOwnProperty.call(list.entries[0], "bodyBytes")).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(list.entries[0], "messages")).toBe(true)
    const newest = list.entries.reduce((left, right) => ((left.messages ?? 0) >= (right.messages ?? 0) ? left : right))
    expect(newest.messages).toBe(2)
    expect(list.entries[0]?.key).toBeString()
    expect(list.entries[0]?.cursor).toBeString()
  })

  test("links an assembled request to its gzip HTTP body without corrupting it", async () => {
    const writer = createV2Writer(join(ROOT, "linked"), { onError: (error) => { throw error } })
    const payload = JSON.stringify({ messages: [{ role: "user", content: "hello" }] })
    const event = assembled("ses_b", [{ role: "user", content: "hello" }])
    await writer.writeAssembled("context", event)
    await writer.writeHttp({
      sessionID: "ses_b",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude" },
      kind: "primary",
      request: new Request("https://api.example.com/v1/messages", {
        method: "POST",
        headers: { "content-encoding": "gzip", "content-type": "application/json" },
        body: gzipSync(Buffer.from(payload)),
      }),
    })

    const list = v2List(join(ROOT, "linked"), { limit: 10 })
    expect(list.entries).toHaveLength(1)
    expect(list.entries[0]?.type).toBe("assembled")
    expect(list.entries[0]?.hasBody).toBe(true)

    const key = list.entries[0]?.key
    expect(key).toBeString()
    const read = v2Read(join(ROOT, "linked"), key ?? "")
    const record = read.record as Record<string, unknown>
    expect(record.type).toBe("assembled")
    expect(Array.isArray(record.messages)).toBe(true)
    expect((record.messages as unknown[]).length).toBe(1)
    expect(read.paths?.requests).toEndWith("requests.ndjson")
    expect(read.paths?.body).toEndWith(".bin")
    const http = record.http as Record<string, unknown>
    expect(http.body).toBe(payload)
    expect(http.bodyEncoding).toBe("gzip")
    expect(String(http.body)).not.toContain("\uFFFD")
  })

  test("stores a binary body as base64 and keeps it readable", async () => {
    const writer = createV2Writer(join(ROOT, "binary"), { onError: (error) => { throw error } })
    const bytes = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe])
    await writer.writeHttp({
      sessionID: "ses_bin",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude" },
      kind: "primary",
      request: new Request("https://api.example.com/v1/binary", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: bytes,
      }),
    })

    const list = v2List(join(ROOT, "binary"), { limit: 10 })
    const entry = list.entries[0]
    expect(entry?.type).toBe("http")
    // Optional summary fields must be absent, not present with `undefined`:
    // the RPC schema validates the in-memory object before serialising it.
    expect(Object.prototype.hasOwnProperty.call(entry, "messages")).toBe(false)
    const read = v2Read(join(ROOT, "binary"), entry?.key ?? "")
    const record = read.record as Record<string, unknown>
    expect(record.type).toBe("http")
    expect(record.bodyBase64).toBe(bytes.toString("base64"))
    expect(record.body).toBeUndefined()
  })

  test("filters one request per entry and by HTTP body", async () => {
    const writer = createV2Writer(join(ROOT, "filters"), { onError: (error) => { throw error } })
    await writer.writeAssembled("context", assembled("ses_1", [{ role: "user", content: "a" }]))
    await writer.writeHttp({
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude" },
      kind: "primary",
      request: request(JSON.stringify({ a: 1 })),
    })
    await writer.writeAssembled("title", assembled("ses_2", [{ role: "user", content: "title" }]))

    const all = v2List(join(ROOT, "filters"), { limit: 10 })
    expect(all.entries).toHaveLength(2)
    expect(v2List(join(ROOT, "filters"), { limit: 10, type: "http" }).entries.every((entry) => entry.hasBody === true)).toBe(true)
    expect(v2List(join(ROOT, "filters"), { limit: 10, sessionID: "ses_2" }).entries).toHaveLength(1)
    expect(v2List(join(ROOT, "filters"), { limit: 10, cursor: all.entries[0]?.cursor }).entries.length).toBeLessThan(2)
  })

  test("deletes one session and all sessions", async () => {
    const writer = createV2Writer(join(ROOT, "delete"), { onError: (error) => { throw error } })
    await writer.writeAssembled("context", assembled("ses_1", [{ role: "user", content: "a" }]))
    await writer.writeAssembled("context", assembled("ses_2", [{ role: "user", content: "b" }]))
    await flush()

    const freed = v2Delete(join(ROOT, "delete"), "current", "ses_1")
    expect(freed).toBeGreaterThan(0)
    expect(v2List(join(ROOT, "delete"), { limit: 10 }).entries.map((entry) => entry.sessionID)).toEqual(["ses_2"])

    v2Delete(join(ROOT, "delete"), "all")
    expect(v2List(join(ROOT, "delete"), { limit: 10 }).entries).toHaveLength(0)
  })

  test("recreates a deleted session on the next write", async () => {
    const root = join(ROOT, "recreate-delete")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    await writer.writeAssembled("context", assembled("ses_again", [{ role: "user", content: "one" }]))

    v2Delete(root, "current", "ses_again")
    expect(v2List(root, { limit: 10 }).entries).toHaveLength(0)

    await writer.writeAssembled("context", assembled("ses_again", [{ role: "user", content: "two" }]))
    expect(v2List(root, { limit: 10 }).entries).toHaveLength(1)
  })

  test("recreates a pruned session on the next write", async () => {
    const root = join(ROOT, "recreate-prune")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    await writer.writeAssembled("context", assembled("ses_pruned", [{ role: "user", content: "old" }]))

    const dir = v2SessionDir(root, "ses_pruned")
    ageSession(dir, new Date(Date.now() - 40 * 24 * 60 * 60 * 1000))
    v2Prune(root, { maxTotalBytes: 1, maxAgeDays: 0, maxSessions: 100 }, new Set())
    expect(v2List(root, { limit: 10 }).entries).toHaveLength(0)

    await writer.writeAssembled("context", assembled("ses_pruned", [{ role: "user", content: "new" }]))
    expect(v2List(root, { limit: 10 }).entries).toHaveLength(1)
  })

  test("prunes old sessions by budget, skipping active ones", async () => {
    const root = join(ROOT, "prune")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    await writer.writeAssembled("context", assembled("ses_old", [{ role: "user", content: "old" }]))
    await writer.writeAssembled("context", assembled("ses_new", [{ role: "user", content: "new" }]))

    const oldDir = v2SessionDir(root, "ses_old")
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
    ageSession(oldDir, old)

    const active = new Set([basename(v2SessionDir(root, "ses_new"))])
    const result = v2Prune(root, { maxTotalBytes: 1, maxAgeDays: 0, maxSessions: 100 }, active)
    expect(result.removed).toBe(1)
    expect(existsSync(oldDir)).toBe(false)
    expect(v2List(root, { limit: 10 }).entries.map((entry) => entry.sessionID)).toEqual(["ses_new"])
  })

  test("does not pin an active session forever", async () => {
    const root = join(ROOT, "prune-active")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    await writer.writeAssembled("context", assembled("ses_idle", [{ role: "user", content: "idle" }]))
    const dir = v2SessionDir(root, "ses_idle")
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
    ageSession(dir, old)

    const result = v2Prune(root, { maxTotalBytes: 1, maxAgeDays: 0, maxSessions: 100 }, writer.active)
    expect(result.removed).toBe(1)
    expect(existsSync(dir)).toBe(false)
  })

  test("caps a huge decoded body and flags the record as truncated", async () => {
    const root = join(ROOT, "cap")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    const payload = "x".repeat(4096)
    await writer.writeHttp({
      sessionID: "ses_cap",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude" },
      kind: "primary",
      request: request(payload, { "content-type": "text/plain" }),
    })
    const entry = v2List(root, { limit: 1 }).entries[0]
    const read = v2Read(root, entry?.key ?? "", 1024)
    const http = (read.record as Record<string, unknown>).http as Record<string, unknown> | undefined
    const body = (read.record as Record<string, unknown>).body as string | undefined
    const text = http?.body ?? body
    expect(typeof text).toBe("string")
    expect((text as string).length).toBeLessThanOrEqual(1024)
    expect(read.truncated).toBe(true)
  })

  test("caps a huge system prompt", async () => {
    const root = join(ROOT, "system-cap")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    writer.writeAssembled("context", assembled("ses_system", [], [{ type: "text", text: "s".repeat(4096) }]))
    const entry = v2List(root, { limit: 1 }).entries[0]
    const read = v2Read(root, entry?.key ?? "", 1024)
    const system = (read.record as Record<string, unknown>).system as Array<{ text?: string }>
    expect(read.truncated).toBe(true)
    expect(read.moreAvailable).toBe(true)
    expect(system[0]?.text?.length ?? 0).toBeLessThanOrEqual(1024)
  })

  test("returns the rest with an explicit full read budget", async () => {
    const root = join(ROOT, "full-read")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    const payload = "x".repeat(2 * 1024 * 1024 + 1024)
    await writer.writeAssembled("context", assembled("ses_full", [{ role: "user", content: payload }]))

    const entry = v2List(root, { limit: 1 }).entries[0]
    const preview = v2Read(root, entry?.key ?? "")
    expect(preview.truncated).toBe(true)
    expect(preview.moreAvailable).toBe(true)
    expect((preview.record as Record<string, unknown>).messages).toEqual([])

    const full = v2Read(root, entry?.key ?? "", MAX_FULL_RECORD_BYTES)
    expect(full.truncated).toBe(false)
    expect(full.moreAvailable).toBe(false)
    expect((full.record as Record<string, unknown>).messages).toHaveLength(1)
    expect(full.fullBytes).toBeGreaterThan(2 * 1024 * 1024)
  })

  test("searches system, messages, HTTP bodies and metadata", async () => {
    const root = join(ROOT, "search")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    writer.writeAssembled("context", assembled("ses_search", [{ role: "user", content: "a needle in a message" }], [
      { type: "text", text: "system prompt with a needle" },
    ]))
    await writer.writeHttp({
      sessionID: "ses_search",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude" },
      kind: "primary",
      request: request(gzipSync(Buffer.from(JSON.stringify({ body: "a needle in the provider body" }))), {
        "content-encoding": "gzip",
      }),
    })

    const bySystem = v2Search(root, { query: "needle", ignoreCase: true })
    expect(bySystem.matches).toHaveLength(1)
    expect(bySystem.matches[0]?.snippet).toContain("needle")

    const byMessage = v2Search(root, { query: "a needle in a message", ignoreCase: true })
    expect(byMessage.matches).toHaveLength(1)

    const byBody = v2Search(root, { query: "provider body", ignoreCase: true })
    expect(byBody.matches).toHaveLength(1)

    const byMetadata = v2Search(root, { query: "ses_search" })
    expect(byMetadata.matches).toHaveLength(1)

    const byMissing = v2Search(root, { query: "not-present-anywhere" })
    expect(byMissing.matches).toHaveLength(0)

    const bySession = v2Search(root, { query: "needle", sessionID: "other" })
    expect(bySession.matches).toHaveLength(0)
  })

  test("reports the decoded size of a compressed body", async () => {
    const root = join(ROOT, "full-read-gzip")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    const payload = JSON.stringify({ text: "x".repeat(3 * 1024 * 1024) })
    await writer.writeAssembled("context", assembled("ses_gzip", []))
    await writer.writeHttp({
      sessionID: "ses_gzip",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude" },
      kind: "primary",
      request: new Request("https://api.example.com/v1/messages", {
        method: "POST",
        headers: { "content-encoding": "gzip", "content-type": "application/json" },
        body: gzipSync(Buffer.from(payload)),
      }),
    })

    const entry = v2List(root, { limit: 1 }).entries[0]
    const preview = v2Read(root, entry?.key ?? "")
    expect(preview.truncated).toBe(true)
    expect(preview.moreAvailable).toBe(true)
    expect(preview.fullBytes).toBeGreaterThan(3 * 1024 * 1024)

    const full = v2Read(root, entry?.key ?? "", MAX_FULL_RECORD_BYTES)
    expect(full.truncated).toBe(false)
    const http = (full.record as Record<string, unknown>).http as Record<string, unknown>
    expect((http.body as string).length).toBe(payload.length)
    expect(full.fullBytes).toBeGreaterThan(3 * 1024 * 1024)
  })

  test("streams requested hashes instead of loading a whole session map", async () => {
    const root = join(ROOT, "streamed-maps")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    await writer.writeAssembled("context", assembled("ses_stream", [
      { role: "user", content: "first" },
      { role: "assistant", content: "second" },
    ]))

    const entry = v2List(root, { limit: 1 }).entries[0]
    const cached = v2Read(root, entry?.key ?? "", MAX_FULL_RECORD_BYTES)
    const streamed = v2Read(root, entry?.key ?? "", MAX_FULL_RECORD_BYTES, { maxMapBytes: 0 })
    expect(streamed.record).toEqual(cached.record)
    expect(streamed.truncated).toBe(false)
    expect(streamed.fullBytes).toBe(cached.fullBytes)
  })

  test("marks a record with a missing message line as truncated", async () => {
    const root = join(ROOT, "missing")
    const writer = createV2Writer(root, { onError: (error) => { throw error } })
    writer.writeAssembled("context", assembled("ses_missing", [{ role: "user", content: "gone" }]))
    const entry = v2List(root, { limit: 1 }).entries[0]
    rmSync(join(v2SessionDir(root, "ses_missing"), "messages.ndjson"))
    const read = v2Read(root, entry?.key ?? "")
    expect(read.truncated).toBe(true)
    expect(read.moreAvailable).toBe(false)
    expect((read.record as Record<string, unknown>).messages).toEqual([])
  })

  test("status reports storage and request counts", () => {
    const root = join(ROOT, "status")
    const writer = createV2Writer(root)
    writer.writeAssembled("context", assembled("ses_1", [{ role: "user", content: "a" }]))
    ensureV2(root)
    const status = v2Status(root)
    expect(status.sessions).toBe(1)
    expect(status.requests).toBe(1)
    expect(status.bytes).toBeGreaterThan(0)
  })

  test("keeps a hostile session id inside the root", () => {
    const root = join(ROOT, "hostile")
    const dir = v2SessionDir(root, "../../escape")
    expect(dir.startsWith(join(root, "sessions"))).toBe(true)
    expect(basename(dir)).not.toBe("..")
    expect(dir).not.toContain("/../")
  })
})
