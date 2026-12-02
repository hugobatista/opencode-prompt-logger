import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../src/index"
import type { Options } from "../src/core"
import type { ListResponse, StatusResponse } from "../src/rpc"
import { clearIndexes } from "../src/log/scan"
import { clearReadCache } from "../src/log/read"

type Event = Record<string, unknown>
type Callback = (event: Event) => Promise<void> | void
type Handler = (input: unknown, context: unknown) => Promise<unknown>

const ROOT = mkdtempSync(join(tmpdir(), "prompt-logger-plugin-"))

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
  clearIndexes()
  clearReadCache()
})

function readRecords(file: string): Array<Record<string, unknown>> {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

/** Minimal plugin context: records hooks, storage and RPC handlers. */
async function createHarness(options: Options, initialStorage?: Record<string, unknown>) {
  const hooks = new Map<string, Callback[]>()
  const handlers = new Map<string, Handler>()
  const storage = new Map<string, unknown>(Object.entries(initialStorage ?? {}))
  const emitted: unknown[][] = []

  const ctx = {
    options,
    location: { directory: ROOT },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => {
        storage.set(key, value)
      },
      remove: async (key: string) => {
        storage.delete(key)
      },
      scan: async () => ({ entries: [] }),
    },
    rpc: {
      register: async (_definition: unknown, registered: Record<string, Handler>) => {
        for (const [name, handler] of Object.entries(registered)) handlers.set(name, handler)
        return {
          dispose: async () => {},
          events: {
            emit: async (...args: unknown[]) => {
              emitted.push(args)
            },
          },
        }
      },
    },
    session: {
      hook: async (name: string, callback: Callback) => {
        hooks.set(name, [...(hooks.get(name) ?? []), callback])
        return { dispose: async () => {} }
      },
    },
  }

  const cleanup = await plugin.setup(ctx as never)
  const context = {
    signal: new AbortController().signal,
    error: (type: string, message: string, data: unknown) => ({ type, message, data }),
  }

  return {
    names: [...hooks.keys()],
    emitted,
    storage,
    async run(name: string, event: Event) {
      for (const callback of hooks.get(name) ?? []) await callback(event)
    },
    async call(name: string, input: unknown = {}) {
      const handler = handlers.get(name)
      if (handler === undefined) throw new Error(`the plugin did not register ${name}`)
      return handler(input, context)
    },
    async cleanup() {
      await cleanup?.()
    },
  }
}

async function waitList(harness: Awaited<ReturnType<typeof createHarness>>, input: Record<string, unknown> = {}): Promise<ListResponse> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = (await harness.call("list", input)) as ListResponse
    if (!result.indexing) return result
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error("list never finished indexing")
}

function contextEvent(sessionID: string): Event {
  return {
    sessionID,
    agent: "plan",
    model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
    system: [{ type: "text", text: "You are an agent." }],
    messages: [{ role: "user", parts: [] }],
    tools: { read: { description: "Read a file" } },
  }
}

describe("prompt-logger plugin", () => {
  test("registers one hook per model request kind plus the HTTP hook", async () => {
    const harness = await createHarness({ file: join(ROOT, "hooks.ndjson") })
    expect(harness.names).toEqual(["context", "compaction", "generate", "title", "http.request"])
    await harness.cleanup()
  })

  test("keeps the HTTP hook registered but writes nothing when HTTP is disabled", async () => {
    const file = join(ROOT, "no-http.ndjson")
    const harness = await createHarness({ file, http: false })
    expect(harness.names).toContain("http.request")

    const request = {
      url: "https://api.example.com/v1/messages",
      clone: () => {
        throw new Error("must not clone a disabled body")
      },
    } as unknown as Request

    await harness.run("http.request", {
      kind: "primary",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      request,
    })
    expect(existsSync(file)).toBe(false)
    await harness.cleanup()
  })

  test("does not write or create a directory when disabled, but keeps the rpc", async () => {
    const file = join(ROOT, "disabled-dir", "prompts.ndjson")
    const harness = await createHarness({ file, enabled: false })
    expect(harness.names).toHaveLength(5)

    await harness.run("context", contextEvent("ses_1"))
    expect(existsSync(file)).toBe(false)
    expect(existsSync(join(ROOT, "disabled-dir"))).toBe(false)

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.enabled).toEqual({ value: false, origin: "config" })
    expect(status.file.exists).toBe(false)
    await harness.cleanup()
  })

  test("rotates the log through the configured rotateBytes", async () => {
    const file = join(ROOT, "rotate.ndjson")
    const harness = await createHarness({ file, rotateBytes: 1 })

    for (const sessionID of ["ses_1", "ses_2", "ses_3"]) {
      await harness.run("context", contextEvent(sessionID))
    }

    expect(readRecords(file).map((record) => record.sessionID)).toEqual(["ses_3"])
    expect(readRecords(`${file}.1`).map((record) => record.sessionID)).toEqual(["ses_2"])
    await harness.cleanup()
  })

  test("writes the assembled prompt of the agent loop", async () => {
    const file = join(ROOT, "context.ndjson")
    const harness = await createHarness({ file })

    await harness.run("context", contextEvent("ses_1"))

    const [record, ...rest] = readRecords(file)
    expect(rest).toHaveLength(0)
    expect(record).toMatchObject({
      type: "assembled",
      kind: "context",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      system: [{ type: "text", text: "You are an agent." }],
      tools: ["read"],
    })
    expect(typeof record?.at).toBe("string")
    await harness.cleanup()
  })

  test("writes title requests without agent or tools", async () => {
    const file = join(ROOT, "title.ndjson")
    const harness = await createHarness({ file })

    await harness.run("title", {
      sessionID: "ses_2",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      system: [],
      messages: [],
    })

    const [record] = readRecords(file)
    expect(record).toMatchObject({ type: "assembled", kind: "title", tools: [] })
    expect(record?.agent).toBeUndefined()
    await harness.cleanup()
  })

  test("writes the raw provider body", async () => {
    const file = join(ROOT, "http.ndjson")
    const harness = await createHarness({ file, http: true })

    await harness.run("http.request", {
      kind: "primary",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      request: new Request("https://api.example.com/v1/messages", {
        method: "POST",
        body: JSON.stringify({ max_tokens: 100 }),
      }),
    })

    const [record] = readRecords(file)
    expect(record).toMatchObject({
      type: "http",
      kind: "primary",
      sessionID: "ses_1",
      url: "https://api.example.com/v1/messages",
      body: JSON.stringify({ max_tokens: 100 }),
    })
    await harness.cleanup()
  })

  test("creates missing parent directories on the first write", async () => {
    const file = join(ROOT, "creates", "parents", "prompts.ndjson")
    const harness = await createHarness({ file })

    await harness.run("generate", { ...contextEvent("ses_3"), agent: "build" })

    expect(readRecords(file)).toHaveLength(1)
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
    await harness.cleanup()
  })

  test("turns logging on at runtime through a stored override", async () => {
    const file = join(ROOT, "enable.ndjson")
    const harness = await createHarness({ file, enabled: false })

    await harness.run("context", contextEvent("ses_1"))
    expect(existsSync(file)).toBe(false)

    await harness.call("updateSettings", { enabled: true })
    expect(harness.storage.get("settings.v1")).toEqual({ enabled: true })

    await harness.run("context", contextEvent("ses_2"))
    expect(readRecords(file).map((record) => record.sessionID)).toEqual(["ses_2"])

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.enabled).toEqual({ value: true, origin: "override" })
    await harness.cleanup()
  })

  test("turns the HTTP body on at runtime", async () => {
    const file = join(ROOT, "http-override.ndjson")
    const harness = await createHarness({ file })
    const event: Event = {
      kind: "primary",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      request: new Request("https://api.example.com/v1/messages", { method: "POST", body: "{}" }),
    }

    await harness.run("http.request", event)
    expect(existsSync(file)).toBe(false)

    await harness.call("updateSettings", { http: true })
    await harness.run("http.request", event)
    expect(readRecords(file)).toHaveLength(1)
    await harness.cleanup()
  })

  test("resets overrides back to the configuration", async () => {
    const file = join(ROOT, "reset.ndjson")
    const harness = await createHarness({ file, enabled: false }, { "settings.v1": { enabled: true } })

    await harness.run("context", contextEvent("ses_1"))
    expect(readRecords(file)).toHaveLength(1)

    await harness.call("resetSettings")
    expect(harness.storage.has("settings.v1")).toBe(false)
    await harness.run("context", contextEvent("ses_2"))
    expect(readRecords(file)).toHaveLength(1)

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.enabled).toEqual({ value: false, origin: "config" })
    await harness.cleanup()
  })

  test("serves the viewer rpc over the written log", async () => {
    const file = join(ROOT, "viewer.ndjson")
    const harness = await createHarness({ file, http: true })
    await harness.run("context", contextEvent("ses_1"))
    await harness.run("http.request", {
      kind: "primary",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      request: new Request("https://api.example.com/v1/messages", { method: "POST", body: "{}" }),
    })

    const page = await waitList(harness, { sessionID: "ses_1" })
    expect(page.entries).toHaveLength(2)
    expect(page.entries[0]?.type).toBe("http")

    const entry = page.entries[0]
    expect(entry).toBeDefined()
    const read = (await harness.call("read", { offset: entry?.offset ?? 0, bytes: entry?.bytes ?? 1 })) as {
      record: Record<string, unknown> | null
    }
    expect(read.record?.type).toBe("http")
  })

  test("truncates and rotates through the rpc with confirmation", async () => {
    const file = join(ROOT, "maintenance.ndjson")
    const harness = await createHarness({ file })
    await harness.run("context", contextEvent("ses_1"))
    await harness.run("context", contextEvent("ses_2"))

    const rotated = (await harness.call("rotate", { confirm: true })) as { rotated: boolean }
    expect(rotated.rotated).toBe(true)
    expect(existsSync(`${file}.1`)).toBe(true)
    expect(existsSync(file)).toBe(false)

    await harness.run("context", contextEvent("ses_3"))
    const truncated = (await harness.call("truncate", { target: "current", confirm: true })) as {
      bytesFreed: number
    }
    expect(truncated.bytesFreed).toBeGreaterThan(0)
    expect(statSync(file).size).toBe(0)
  })

  test("refuses maintenance when the configuration disables it", async () => {
    const file = join(ROOT, "read-only.ndjson")
    const harness = await createHarness({ file, maintenance: false })
    const result = (await harness.call("truncate", { target: "current", confirm: true })) as {
      type?: string
    }
    expect(result.type).toBe("forbidden")
  })

  test("writes and reads the v2 per-session store", async () => {
    const root = join(ROOT, "v2-store")
    const harness = await createHarness({ directory: root, http: true })
    await harness.run("context", contextEvent("ses_v2"))
    await harness.run("http.request", {
      kind: "primary",
      sessionID: "ses_v2",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      request: new Request("https://api.example.com/v1/messages", {
        method: "POST",
        headers: { "content-encoding": "gzip", "content-type": "application/json" },
        body: gzipSync(Buffer.from(JSON.stringify({ messages: [{ role: "user", content: "hello" }] }))),
      }),
    })

    const status = (await harness.call("status")) as StatusResponse
    expect(status.format).toBe("v2")
    expect(status.file.path).toBe(root)
    expect(status.settings.file.value).toBe(root)

    const page = await waitList(harness, { sessionID: "ses_v2" })
    expect(page.entries).toHaveLength(1)
    expect(page.entries[0]?.type).toBe("assembled")
    expect(page.entries[0]?.hasBody).toBe(true)
    expect(page.entries[0]?.key).toBeString()

    const read = (await harness.call("read", { key: page.entries[0]?.key })) as {
      record: Record<string, unknown>
    }
    expect(read.record.type).toBe("assembled")
    expect((read.record.http as Record<string, unknown>).body).toContain("hello")

    const found = (await harness.call("search", { query: "hello", ignoreCase: true })) as {
      matches: readonly { snippet: string }[]
    }
    expect(found.matches.length).toBeGreaterThan(0)
    expect(found.matches[0]?.snippet).toContain("hello")

    const updated = (await harness.call("updateSettings", {
      retentionMaxAgeDays: 7,
      retentionMaxSessions: 50,
    })) as { effective: { retentionMaxAgeDays: number; retentionMaxSessions: number } }
    expect(updated.effective.retentionMaxAgeDays).toBe(7)
    expect(updated.effective.retentionMaxSessions).toBe(50)
    const settings = (await harness.call("status")) as StatusResponse
    expect(settings.settings.retentionMaxAgeDays).toEqual({ value: 7, origin: "override" })
    expect(settings.settings.retentionMaxSessions).toEqual({ value: 50, origin: "override" })
    await harness.call("resetSettings")

    const truncated = (await harness.call("truncate", {
      target: "current",
      sessionID: "ses_v2",
      confirm: true,
    })) as { bytesFreed: number }
    expect(truncated.bytesFreed).toBeGreaterThan(0)
    expect((await waitList(harness, { sessionID: "ses_v2" })).entries).toHaveLength(0)
    await harness.cleanup()
  })

  test("rejects an invalid settings override without persisting it", async () => {
    const file = join(ROOT, "bad-override.ndjson")
    const harness = await createHarness({ file })
    const result = (await harness.call("updateSettings", { rotateBytes: -1 })) as { type?: string }
    expect(result.type).toBe("bad_request")
    expect(harness.storage.has("settings.v1")).toBe(false)

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.rotateBytes.origin).toBe("config")
    await harness.cleanup()
  })
})
