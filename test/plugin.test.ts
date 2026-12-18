import { afterAll, describe, expect, setSystemTime, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../server/index"
import { DEFAULT_SETTINGS, type Settings } from "../gui/lib/settings"
import { MAX_FULL_RECORD_BYTES, SECTION_CHUNK_CHARS } from "../gui/lib/log/limits"
import {
  CONTRACT_VERSION,
  type ChunkResponse,
  type ListResponse,
  type SectionsResponse,
  type SettingsResponse,
  type StatusResponse,
} from "../protocol/rpc"
import { invalidateV2, v2SessionDir } from "../server/log/v2"
import { PLUGIN_VERSION } from "../protocol/version"
import { SESSION_SCOPE_RESTORE_KEY } from "../gui/lib/session-scope"

type Event = Record<string, unknown>
type Callback = (event: Event) => Promise<void> | void
type Handler = (input: unknown, context: unknown) => Promise<unknown>

const ROOT = mkdtempSync(join(tmpdir(), "prompt-logger-plugin-"))

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
  invalidateV2(ROOT)
})

function readRecords(file: string): Array<Record<string, unknown>> {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

/** Minimal plugin context: records hooks, storage and RPC handlers. */
async function createHarness(
  settings: Partial<Settings> = {},
  initialStorage?: Record<string, unknown>,
  sharedStorage?: Map<string, unknown>,
) {
  const hooks = new Map<string, Callback[]>()
  const handlers = new Map<string, Handler>()
  const storage = sharedStorage ?? new Map<string, unknown>(Object.entries(initialStorage ?? {}))
  if (!storage.has("settings")) storage.set("settings", { ...DEFAULT_SETTINGS, ...settings })
  const emitted: unknown[][] = []

  const ctx = {
    options: {},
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
  return (await harness.call("list", input)) as ListResponse
}

type Harness = Awaited<ReturnType<typeof createHarness>>

async function setSettings(harness: Harness, patch: Partial<Settings>): Promise<SettingsResponse> {
  const current = (await harness.call("getSettings")) as SettingsResponse
  return (await harness.call("setSettings", {
    settings: { ...current.settings, ...patch },
  })) as SettingsResponse
}

function contextEvent(sessionID: string): Event {
  return {
    sessionID,
    agent: "plan",
    model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
    system: [{ type: "text", text: "You are an agent." }],
    messages: [{ role: "user", content: "hello" }],
    tools: { read: { description: "Read a file" } },
  }
}

function storeOf(name: string): string {
  return join(ROOT, name)
}

describe("prompt-logger plugin", () => {
  test("registers one hook per model request kind plus the HTTP hook", async () => {
    const harness = await createHarness({ directory: storeOf("hooks") })
    expect(harness.names).toEqual(["context", "compaction", "generate", "title", "http.request"])
    await harness.cleanup()
  })

  test("reports the installed package version through the version rpc", async () => {
    const harness = await createHarness({ directory: storeOf("version-rpc") })
    expect(await harness.call("version")).toEqual({ version: PLUGIN_VERSION })
    await harness.cleanup()
  })

  test("keeps the HTTP hook registered but writes nothing when HTTP is disabled", async () => {
    const store = storeOf("no-http")
    const harness = await createHarness({ directory: store, http: false })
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
    expect(existsSync(join(store, "sessions"))).toBe(false)
    await harness.cleanup()
  })

  test("does not write or create a directory when disabled, but keeps the rpc", async () => {
    const store = storeOf("disabled")
    const harness = await createHarness({ directory: store, capture: false })
    expect(harness.names).toHaveLength(5)

    await harness.run("context", contextEvent("ses_1"))
    expect(existsSync(join(store, "sessions"))).toBe(false)

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.capture).toBe(false)
    expect(status.store.exists).toBe(false)
    expect(status.store.directory).toBe(false)
    expect(status.store.path).toBe(store)
    expect(status.settings.directory).toBe(store)
    expect(harness.storage.get("settings")).toMatchObject({ capture: false, directory: store })
    await harness.cleanup()
  })

  test("writes the assembled prompt and its shared messages", async () => {
    const store = storeOf("context")
    const harness = await createHarness({ directory: store })

    await harness.run("context", contextEvent("ses_1"))

    const dir = v2SessionDir(store, "ses_1")
    const requests = readRecords(join(dir, "requests.ndjson"))
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      v: 2,
      type: "assembled",
      kind: "context",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      tools: ["read"],
      messages: 1,
    })
    expect(typeof requests[0]?.at).toBe("string")
    expect(readRecords(join(dir, "messages.ndjson"))).toHaveLength(1)
    expect(readRecords(join(dir, "systems.ndjson"))).toHaveLength(1)

    const status = (await harness.call("status")) as StatusResponse
    expect(status.cache.requests).toBe(1)
    expect(status.cache.requestBytes).toBeGreaterThan(0)
    expect(status.cache.error).toBeNull()
    await harness.cleanup()
  })

  test("writes title requests without agent or tools", async () => {
    const store = storeOf("title")
    const harness = await createHarness({ directory: store })

    await harness.run("title", {
      sessionID: "ses_2",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      system: [],
      messages: [],
    })

    const [request] = readRecords(join(v2SessionDir(store, "ses_2"), "requests.ndjson"))
    expect(request).toMatchObject({ type: "assembled", kind: "title", tools: [] })
    expect(request?.agent).toBeUndefined()
    await harness.cleanup()
  })

  test("links the raw provider body to its assembled request", async () => {
    const store = storeOf("http")
    const harness = await createHarness({ directory: store, http: true })

    await harness.run("context", contextEvent("ses_1"))
    await harness.run("http.request", {
      kind: "primary",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      request: new Request("https://api.example.com/v1/messages", {
        method: "POST",
        headers: { "content-encoding": "gzip", "content-type": "application/json" },
        body: gzipSync(Buffer.from(JSON.stringify({ max_tokens: 100 }))),
      }),
    })

    const page = await waitList(harness, { sessionID: "ses_1" })
    expect(page.entries).toHaveLength(1)
    expect(page.entries[0]?.type).toBe("assembled")
    expect(page.entries[0]?.hasBody).toBe(true)

    const read = (await harness.call("read", { key: page.entries[0]?.key })) as {
      record: Record<string, unknown>
    }
    expect(read.record.type).toBe("assembled")
    const http = read.record.http as Record<string, unknown>
    expect(http.body).toBe(JSON.stringify({ max_tokens: 100 }))
    expect(http.bodyEncoding).toBe("gzip")
    await harness.cleanup()
  })

  test("creates the session directory on the first write with owner-only files", async () => {
    const store = storeOf("creates")
    const harness = await createHarness({ directory: store })

    await harness.run("generate", { ...contextEvent("ses_3"), agent: "build" })

    const file = join(v2SessionDir(store, "ses_3"), "requests.ndjson")
    expect(readRecords(file)).toHaveLength(1)
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
    await harness.cleanup()
  })

  test("turns logging on at runtime through the stored settings", async () => {
    const store = storeOf("enable")
    const harness = await createHarness({ directory: store, capture: false })

    await harness.run("context", contextEvent("ses_1"))
    expect(existsSync(join(store, "sessions"))).toBe(false)

    await setSettings(harness, { capture: true })
    expect(harness.storage.get("settings")).toMatchObject({ capture: true, directory: store })

    await harness.run("context", contextEvent("ses_2"))
    expect((await waitList(harness, { sessionID: "ses_2" })).entries).toHaveLength(1)

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.capture).toBe(true)
    await harness.cleanup()
  })

  test("turns the HTTP body on at runtime", async () => {
    const store = storeOf("http-override")
    const harness = await createHarness({ directory: store })
    const event: Event = {
      kind: "primary",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      request: new Request("https://api.example.com/v1/messages", { method: "POST", body: "{}" }),
    }

    await harness.run("http.request", event)
    expect(existsSync(join(store, "sessions"))).toBe(false)

    await setSettings(harness, { http: true })
    await harness.run("http.request", event)
    expect((await waitList(harness, { sessionID: "ses_1" })).entries).toHaveLength(1)
    await harness.cleanup()
  })

  test("resets every setting to the built-in defaults", async () => {
    const store = storeOf("reset")
    const harness = await createHarness({ directory: store, capture: false })

    await harness.run("context", contextEvent("ses_1"))
    expect((await waitList(harness)).entries).toHaveLength(0)

    await setSettings(harness, { capture: true, http: true, diskBudget: 1024, retentionMaxAgeDays: 7 })
    await harness.run("context", contextEvent("ses_1"))
    expect((await waitList(harness)).entries).toHaveLength(1)

    await harness.call("resetSettings")
    expect(harness.storage.get("settings")).toEqual(DEFAULT_SETTINGS)
    expect(harness.storage.has("settings.v1")).toBe(false)
    expect(harness.storage.has("sessionScope")).toBe(false)

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.capture).toBe(true)
    expect(status.settings.http).toBe(false)
    expect(status.settings.diskBudget).toBe(DEFAULT_SETTINGS.diskBudget)
    expect(status.settings.directory).toBe("")
    expect(status.store.path).toBe(store)
    await harness.cleanup()
  })

  test("repairs an invalid stored settings object", async () => {
    const store = storeOf("repair")
    const harness = await createHarness(undefined, {
      settings: { ...DEFAULT_SETTINGS, directory: store, capture: "yes" },
    })
    expect(harness.storage.get("settings")).toEqual({ ...DEFAULT_SETTINGS, directory: store })

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.capture).toBe(true)
    expect(status.store.path).toBe(store)
    await harness.cleanup()
  })

  test("serves the viewer rpc over the written store", async () => {
    const store = storeOf("viewer")
    const harness = await createHarness({ directory: store, http: true })
    await harness.run("context", contextEvent("ses_1"))
    await harness.run("http.request", {
      kind: "primary",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      request: new Request("https://api.example.com/v1/messages", { method: "POST", body: "{}" }),
    })

    const page = await waitList(harness, { sessionID: "ses_1" })
    expect(page.entries).toHaveLength(1)
    const entry = page.entries[0]
    expect(entry?.key).toBeString()

    const read = (await harness.call("read", { key: entry?.key })) as { record: Record<string, unknown> }
    expect(read.record.type).toBe("assembled")

    const found = (await harness.call("search", { query: "hello", ignoreCase: true })) as {
      matches: readonly { snippet: string }[]
    }
    expect(found.matches.length).toBeGreaterThan(0)
    await harness.cleanup()
  })

  test("serves bounded detail previews and chunks without sending the record", async () => {
    const store = storeOf("bounded-detail")
    const harness = await createHarness({ directory: store, http: true })
    const content = `${"é".repeat(40_000)}-tail-marker`
    await harness.run("context", {
      ...contextEvent("ses_detail"),
      messages: [
        { role: "user", content },
        { role: "assistant", content: "plain answer" },
      ],
    })

    const page = await waitList(harness, { sessionID: "ses_detail" })
    const key = page.entries[0]?.key
    expect(key).toBeString()

    const detail = (await harness.call("sections", { key })) as SectionsResponse & { record?: unknown }
    expect(detail.record).toBeUndefined()
    expect(detail.sections.some((section) => section.title === "Metadata")).toBe(true)
    const raw = detail.sections.find((section) => section.title.startsWith("Messages (raw preview)"))
    expect(raw?.expandable).toBe(true)
    expect(raw?.text.length).toBeLessThan(17 * 1024)

    const sectionIndex = detail.sections.findIndex((section) => section.title.startsWith("Messages (raw preview)"))
    expect(sectionIndex).toBeGreaterThanOrEqual(0)
    const sectionParts: string[] = []
    for (let chunk = 0; chunk < 100; chunk += 1) {
      const part = (await harness.call("chunk", { key, section: sectionIndex, chunk })) as ChunkResponse
      expect(part.text.length).toBeLessThanOrEqual(SECTION_CHUNK_CHARS + 6)
      sectionParts.push(part.text)
      if (part.done) break
    }
    expect(sectionParts.join("")).toContain("-tail-marker")

    const full = (await harness.call("read", { key, maxBytes: MAX_FULL_RECORD_BYTES })) as {
      record: Record<string, unknown>
    }
    const copyParts: string[] = []
    for (let chunk = 0; chunk < 100; chunk += 1) {
      const part = (await harness.call("chunk", { key, chunk })) as ChunkResponse
      copyParts.push(part.text)
      if (part.done) break
    }
    expect(copyParts.join("")).toBe(JSON.stringify(full.record, null, 2))
    await harness.cleanup()
  })

  test("emits a changed event scoped to the store", async () => {
    const store = storeOf("changed")
    const harness = await createHarness({ directory: store })
    // Listing arms the store, which is what makes the coalesced event fire.
    await waitList(harness)
    await harness.run("context", contextEvent("ses_1"))
    await new Promise((resolve) => setTimeout(resolve, 1_100))

    const event = harness.emitted.find((entry) => entry[0] === "changed")
    expect(event).toBeDefined()
    const data = event?.[1] as { store?: string; reason?: string; size?: unknown }
    expect(data.store).toBe(store)
    expect(data.reason).toBe("append")
    expect(data.size).toBeUndefined()
    await harness.cleanup()
  })

  test("persists retention settings through the rpc", async () => {
    const store = storeOf("retention")
    const harness = await createHarness({ directory: store })

    const updated = await setSettings(harness, {
      diskBudget: 1024,
      retentionMaxAgeDays: 7,
      retentionMaxSessions: 50,
    })
    expect(updated.settings.diskBudget).toBe(1024)
    expect(updated.settings.retentionMaxAgeDays).toBe(7)
    expect(updated.settings.retentionMaxSessions).toBe(50)

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.diskBudget).toBe(1024)
    expect(status.settings.retentionMaxAgeDays).toBe(7)
    expect(status.settings.retentionMaxSessions).toBe(50)
    expect(status.settings.retention).toMatchObject({ maxAgeDays: 7, maxSessions: 50 })

    await harness.call("resetSettings")
    const reset = (await harness.call("status")) as StatusResponse
    expect(reset.settings.diskBudget).toBe(DEFAULT_SETTINGS.diskBudget)
    expect(reset.settings.retentionMaxAgeDays).toBe(DEFAULT_SETTINGS.retentionMaxAgeDays)
    expect(reset.settings.retentionMaxSessions).toBe(DEFAULT_SETTINGS.retentionMaxSessions)
    await harness.cleanup()
  })

  test("emits settingsChanged with the full snapshot", async () => {
    const store = storeOf("settings-event")
    const harness = await createHarness({ directory: store })

    await setSettings(harness, { http: true })

    const event = harness.emitted.find((entry) => entry[0] === "settingsChanged")
    expect(event).toBeDefined()
    const data = event?.[1] as SettingsResponse
    expect(data.settings.http).toBe(true)
    expect(data.settings.capture).toBe(true)
    expect(data.sessionScope.mode).toBe("all")
    await harness.cleanup()
  })

  test("stores a new directory but keeps the active root until restart", async () => {
    const store = storeOf("directory")
    const moved = join(ROOT, "directory-moved")
    const storage = new Map<string, unknown>()
    const first = await createHarness({ directory: store }, undefined, storage)

    await setSettings(first, { directory: moved })
    const status = (await first.call("status")) as StatusResponse
    expect(status.settings.directory).toBe(moved)
    expect(status.store.path).toBe(store)

    const second = await createHarness({}, undefined, storage)
    const restarted = (await second.call("status")) as StatusResponse
    expect(restarted.store.path).toBe(moved)

    await second.cleanup()
    await first.cleanup()
  })

  test("reads the complete request with an explicit budget", async () => {
    const store = storeOf("full-read")
    const harness = await createHarness({ directory: store })
    const payload = "x".repeat(2 * 1024 * 1024 + 1024)
    await harness.run("context", {
      ...contextEvent("ses_full"),
      messages: [{ role: "user", content: payload }],
    })

    const page = await waitList(harness)
    const entry = page.entries[0]
    const preview = (await harness.call("read", { key: entry?.key })) as {
      record: Record<string, unknown>
      truncated: boolean
      moreAvailable?: boolean
    }
    expect(preview.truncated).toBe(true)
    expect(preview.moreAvailable).toBe(true)
    expect(preview.record.messages).toEqual([])

    const full = (await harness.call("read", {
      key: entry?.key,
      maxBytes: MAX_FULL_RECORD_BYTES,
    })) as {
      record: Record<string, unknown>
      truncated: boolean
      moreAvailable?: boolean
    }
    expect(full.truncated).toBe(false)
    expect(full.moreAvailable).toBe(false)
    expect(full.record.messages).toHaveLength(1)
    await harness.cleanup()
  })

  test("deletes one session and every session through the rpc", async () => {
    const store = storeOf("maintenance")
    const harness = await createHarness({ directory: store })
    await harness.run("context", contextEvent("ses_1"))
    await harness.run("context", contextEvent("ses_2"))

    const one = (await harness.call("truncate", {
      target: "current",
      sessionID: "ses_1",
      confirm: true,
    })) as { bytesFreed: number }
    expect(one.bytesFreed).toBeGreaterThan(0)
    expect((await waitList(harness)).entries.map((entry) => entry.sessionID)).toEqual(["ses_2"])

    const all = (await harness.call("truncate", { target: "all", confirm: true })) as { bytesFreed: number }
    expect(all.bytesFreed).toBeGreaterThan(0)
    expect((await waitList(harness)).entries).toHaveLength(0)
    await harness.cleanup()
  })

  test("refuses delete actions when the settings disable them", async () => {
    const store = storeOf("read-only")
    const harness = await createHarness({ directory: store, maintenance: false })
    const result = (await harness.call("truncate", {
      target: "all",
      confirm: true,
    })) as { type?: string }
    expect(result.type).toBe("forbidden")
    await harness.cleanup()
  })

  test("rejects an invalid settings object without persisting it", async () => {
    const store = storeOf("bad-settings")
    const harness = await createHarness({ directory: store })
    const before = harness.storage.get("settings")
    const result = (await harness.call("setSettings", {
      settings: { ...DEFAULT_SETTINGS, diskBudget: -1 },
    })) as { type?: string }
    expect(result.type).toBe("bad_request")
    expect(harness.storage.get("settings")).toEqual(before)

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.diskBudget).toBe(DEFAULT_SETTINGS.diskBudget)
    await harness.cleanup()
  })

  test("logs every session by default and exposes the scope", async () => {
    const store = storeOf("scope-default")
    const harness = await createHarness({ directory: store })
    await harness.run("context", contextEvent("ses_1"))
    await harness.run("context", contextEvent("ses_2"))

    const page = await waitList(harness)
    expect(page.entries.map((entry) => entry.sessionID).sort()).toEqual(["ses_1", "ses_2"])

    const status = (await harness.call("status")) as StatusResponse
    expect(status.version).toBe(CONTRACT_VERSION)
    expect(status.sessionScope).toEqual({ mode: "all", sessions: [], max: 50 })
    await harness.cleanup()
  })

  test("limits logging to the selected session", async () => {
    const store = storeOf("scope-only")
    const harness = await createHarness({ directory: store, http: true })

    const selected = (await harness.call("updateSessionScope", {
      action: "only",
      sessionID: "ses_1",
    })) as { sessionScope: { mode: string; sessions: string[]; max: number }; settings: { capture: boolean } }
    expect(selected.sessionScope).toEqual({ mode: "only", sessions: ["ses_1"], max: 50 })
    expect(selected.settings.capture).toBe(true)

    await harness.run("context", contextEvent("ses_1"))
    await harness.run("context", contextEvent("ses_2"))
    await harness.run("http.request", {
      kind: "primary",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      request: new Request("https://api.example.com/v1/messages", { method: "POST", body: "{}" }),
    })
    await harness.run("http.request", {
      kind: "primary",
      sessionID: "ses_2",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      request: new Request("https://api.example.com/v1/messages", { method: "POST", body: "{}" }),
    })

    const page = await waitList(harness)
    expect(page.entries.map((entry) => entry.sessionID)).toEqual(["ses_1"])
    expect(page.entries[0]?.hasBody).toBe(true)
    expect(harness.storage.get("sessionScope")).toEqual({ mode: "only", sessions: ["ses_1"] })
    await harness.cleanup()
  })

  test("selecting a session while disabled turns logging on", async () => {
    const store = storeOf("scope-enable")
    const harness = await createHarness({ directory: store, capture: false })

    await harness.call("updateSessionScope", { action: "only", sessionID: "ses_1" })

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.capture).toBe(true)
    expect(status.sessionScope).toEqual({ mode: "only", sessions: ["ses_1"], max: 50 })
    expect(harness.storage.get("settings")).toMatchObject({ capture: true, directory: store })

    await harness.run("context", contextEvent("ses_1"))
    await harness.run("context", contextEvent("ses_2"))
    expect((await waitList(harness)).entries.map((entry) => entry.sessionID)).toEqual(["ses_1"])
    await harness.cleanup()
  })

  test("disarming the last session pauses instead of logging everything", async () => {
    const store = storeOf("scope-pause")
    const harness = await createHarness({ directory: store })

    await harness.call("updateSessionScope", { action: "only", sessionID: "ses_1" })
    const disarmed = (await harness.call("updateSessionScope", {
      action: "disarm",
      sessionID: "ses_1",
    })) as {
      sessionScope: { mode: string; sessions: string[]; max: number }
      settings: { capture: boolean }
    }
    expect(disarmed.sessionScope).toEqual({ mode: "only", sessions: [], max: 50 })
    expect(disarmed.settings.capture).toBe(true)

    await harness.run("context", contextEvent("ses_1"))
    await harness.run("context", contextEvent("ses_2"))
    expect((await waitList(harness)).entries).toHaveLength(0)
    await harness.cleanup()
  })

  test("disarming a session that turned logging on restores the previous off state", async () => {
    const store = storeOf("scope-restore-off")
    const harness = await createHarness({ directory: store, capture: false })

    await harness.call("updateSessionScope", { action: "only", sessionID: "ses_1" })
    expect(harness.storage.get(SESSION_SCOPE_RESTORE_KEY)).toEqual({ mode: "all", sessions: [] })

    const disarmed = (await harness.call("updateSessionScope", {
      action: "disarm",
      sessionID: "ses_1",
    })) as {
      sessionScope: { mode: string; sessions: string[]; max: number }
      settings: { capture: boolean }
    }
    expect(disarmed.sessionScope).toEqual({ mode: "all", sessions: [], max: 50 })
    expect(disarmed.settings.capture).toBe(false)
    expect(harness.storage.get("sessionScope")).toEqual({ mode: "all", sessions: [] })
    expect(harness.storage.get("settings")).toMatchObject({ capture: false, directory: store })
    expect(harness.storage.has(SESSION_SCOPE_RESTORE_KEY)).toBe(false)

    await harness.run("context", contextEvent("ses_1"))
    await harness.run("context", contextEvent("ses_2"))
    expect((await waitList(harness)).entries).toHaveLength(0)
    await harness.cleanup()
  })

  test("restores the limited scope that was active before the arm", async () => {
    const store = storeOf("scope-restore-limited")
    const harness = await createHarness(
      { directory: store, capture: false },
      { sessionScope: { mode: "only", sessions: ["ses_2"] } },
    )

    await harness.call("updateSessionScope", { action: "only", sessionID: "ses_1" })
    expect(harness.storage.get(SESSION_SCOPE_RESTORE_KEY)).toEqual({ mode: "only", sessions: ["ses_2"] })

    const disarmed = (await harness.call("updateSessionScope", {
      action: "disarm",
      sessionID: "ses_1",
    })) as {
      sessionScope: { mode: string; sessions: string[]; max: number }
      settings: { capture: boolean }
    }
    expect(disarmed.sessionScope).toEqual({ mode: "only", sessions: ["ses_2"], max: 50 })
    expect(disarmed.settings.capture).toBe(false)
    await harness.cleanup()
  })

  test("disarming one of several selected sessions keeps logging on", async () => {
    const store = storeOf("scope-disarm-many")
    const harness = await createHarness(
      { directory: store, capture: true },
      {
        sessionScope: { mode: "only", sessions: ["ses_1", "ses_2"] },
        [SESSION_SCOPE_RESTORE_KEY]: { mode: "all", sessions: [] },
      },
    )

    const disarmed = (await harness.call("updateSessionScope", {
      action: "disarm",
      sessionID: "ses_1",
    })) as {
      sessionScope: { mode: string; sessions: string[]; max: number }
      settings: { capture: boolean }
    }
    expect(disarmed.sessionScope).toEqual({ mode: "only", sessions: ["ses_2"], max: 50 })
    expect(disarmed.settings.capture).toBe(true)
    // The marker stays so disarming the last session can still undo the arm.
    expect(harness.storage.get(SESSION_SCOPE_RESTORE_KEY)).toEqual({ mode: "all", sessions: [] })
    await harness.cleanup()
  })

  test("an explicit master-switch change cancels the restore", async () => {
    const store = storeOf("scope-restore-settings")
    const harness = await createHarness({ directory: store, capture: false })

    await harness.call("updateSessionScope", { action: "only", sessionID: "ses_1" })
    await setSettings(harness, { capture: false })
    expect(harness.storage.has(SESSION_SCOPE_RESTORE_KEY)).toBe(false)

    const disarmed = (await harness.call("updateSessionScope", {
      action: "disarm",
      sessionID: "ses_1",
    })) as {
      sessionScope: { mode: string; sessions: string[]; max: number }
      settings: { capture: boolean }
    }
    expect(disarmed.sessionScope).toEqual({ mode: "only", sessions: [], max: 50 })
    expect(disarmed.settings.capture).toBe(false)
    await harness.cleanup()
  })

  test("an explicit scope transition cancels the restore", async () => {
    const store = storeOf("scope-restore-transition")
    const harness = await createHarness({ directory: store, capture: false })

    await harness.call("updateSessionScope", { action: "only", sessionID: "ses_1" })
    await harness.call("updateSessionScope", { action: "clear" })
    expect(harness.storage.has(SESSION_SCOPE_RESTORE_KEY)).toBe(false)

    const status = (await harness.call("status")) as StatusResponse
    expect(status.settings.capture).toBe(true)
    expect(status.sessionScope).toEqual({ mode: "only", sessions: [], max: 50 })
    await harness.cleanup()
  })

  test("a disarm in another location restores the auto-enabled off state", async () => {
    const store = storeOf("scope-restore-cross-location")
    const storage = new Map<string, unknown>()
    const first = await createHarness({ directory: store, capture: false }, undefined, storage)
    const second = await createHarness({ directory: store, capture: false }, undefined, storage)

    await first.call("updateSessionScope", { action: "only", sessionID: "ses_1" })
    const disarmed = (await second.call("updateSessionScope", {
      action: "disarm",
      sessionID: "ses_1",
    })) as {
      sessionScope: { mode: string; sessions: string[]; max: number }
      settings: { capture: boolean }
    }
    expect(disarmed.sessionScope).toEqual({ mode: "all", sessions: [], max: 50 })
    expect(disarmed.settings.capture).toBe(false)
    expect(storage.get("settings")).toMatchObject({ capture: false, directory: store })

    await second.cleanup()
    await first.cleanup()
  })

  test("resumes all sessions, clears the selection and resets the scope", async () => {
    const store = storeOf("scope-resume")
    const harness = await createHarness({ directory: store })

    await harness.call("updateSessionScope", { action: "only", sessionID: "ses_1" })
    await harness.run("context", contextEvent("ses_2"))
    expect((await waitList(harness)).entries).toHaveLength(0)

    await harness.call("updateSessionScope", { mode: "all" })
    await harness.run("context", contextEvent("ses_2"))
    expect((await waitList(harness)).entries).toHaveLength(1)

    await harness.call("updateSessionScope", { action: "clear" })
    await harness.run("context", contextEvent("ses_3"))
    expect((await waitList(harness)).entries).toHaveLength(1)

    await harness.call("resetSettings")
    const status = (await harness.call("status")) as StatusResponse
    expect(status.sessionScope).toEqual({ mode: "all", sessions: [], max: 50 })
    expect(harness.storage.has("sessionScope")).toBe(false)

    await harness.run("context", contextEvent("ses_3"))
    expect((await waitList(harness)).entries).toHaveLength(2)
    await harness.cleanup()
  })

  test("reads a persisted scope before the first request", async () => {
    const store = storeOf("scope-persisted")
    const harness = await createHarness(
      { directory: store },
      { sessionScope: { mode: "only", sessions: ["ses_1"] } },
    )

    await harness.run("context", contextEvent("ses_1"))
    await harness.run("context", contextEvent("ses_2"))
    expect((await waitList(harness)).entries.map((entry) => entry.sessionID)).toEqual(["ses_1"])
    await harness.cleanup()
  })

  test("rejects an ambiguous or incomplete scope change", async () => {
    const store = storeOf("scope-invalid")
    const harness = await createHarness({ directory: store })

    const missing = (await harness.call("updateSessionScope", { action: "only" })) as { type?: string }
    expect(missing.type).toBe("bad_request")

    const empty = (await harness.call("updateSessionScope", {})) as { type?: string }
    expect(empty.type).toBe("bad_request")

    const mixed = (await harness.call("updateSessionScope", {
      mode: "all",
      action: "only",
      sessionID: "ses_1",
    })) as { type?: string }
    expect(mixed.type).toBe("bad_request")
    expect(harness.storage.has("sessionScope")).toBe(false)
    await harness.cleanup()
  })

  test("status sees settings written by another location without waiting", async () => {
    const store = storeOf("cross-location-status")
    const storage = new Map<string, unknown>()
    const first = await createHarness({ directory: store }, undefined, storage)
    const second = await createHarness({ directory: store }, undefined, storage)

    await setSettings(first, { capture: false })
    const status = (await second.call("status")) as StatusResponse
    expect(status.settings.capture).toBe(false)

    await second.cleanup()
    await first.cleanup()
  })

  test("a settings change in another location reaches a running session", async () => {
    const store = storeOf("cross-location-settings")
    const storage = new Map<string, unknown>()
    const first = await createHarness({ directory: store }, undefined, storage)
    const second = await createHarness({ directory: store }, undefined, storage)

    await setSettings(first, { capture: false })
    const future = Date.now() + 1_100
    setSystemTime(new Date(future))
    try {
      await second.run("context", contextEvent("ses_1"))
    } finally {
      setSystemTime()
    }
    expect((await waitList(second)).entries).toHaveLength(0)

    await second.cleanup()
    await first.cleanup()
  })

  test("a scope change in another location reaches a running session", async () => {
    const store = storeOf("cross-location-scope")
    const storage = new Map<string, unknown>()
    const first = await createHarness({ directory: store }, undefined, storage)
    const second = await createHarness({ directory: store }, undefined, storage)

    await first.call("updateSessionScope", { action: "only", sessionID: "ses_1" })
    const future = Date.now() + 1_100
    setSystemTime(new Date(future))
    try {
      await second.run("context", contextEvent("ses_1"))
      await second.run("context", contextEvent("ses_2"))
    } finally {
      setSystemTime()
    }

    const page = await waitList(second)
    expect(page.entries.map((entry) => entry.sessionID)).toEqual(["ses_1"])

    await second.cleanup()
    await first.cleanup()
  })

  test("selecting a session reads the current capture from another location", async () => {
    const store = storeOf("cross-location-enable")
    const storage = new Map<string, unknown>()
    const first = await createHarness({ directory: store }, undefined, storage)
    const second = await createHarness({ directory: store }, undefined, storage)

    await setSettings(first, { capture: false })
    // `second` still has the setup snapshot (`capture: true`). Selecting a
    // session must refresh it before deciding whether to turn logging on.
    const selected = (await second.call("updateSessionScope", {
      action: "only",
      sessionID: "ses_1",
    })) as { settings: { capture: boolean } }
    expect(selected.settings.capture).toBe(true)
    expect(storage.get("settings")).toMatchObject({ capture: true, directory: store })

    await second.run("context", contextEvent("ses_1"))
    await second.run("context", contextEvent("ses_2"))
    expect((await waitList(second)).entries.map((entry) => entry.sessionID)).toEqual(["ses_1"])

    await second.cleanup()
    await first.cleanup()
  })
})
