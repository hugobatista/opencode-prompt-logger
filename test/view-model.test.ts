import { describe, expect, test } from "bun:test"
import {
  entryLine,
  entryTitle,
  expandAllSections,
  fitText,
  formatBytes,
  formatTime,
  mergeSummaries,
  modelLabel,
  PREVIEW_LIMIT,
  sectionsFor,
  splitKeyValueLine,
  summaryKey,
  tokenizeJson,
} from "../src/view-model"
import type { LogSummary } from "../src/log/types"

const entry: LogSummary = {
  key: "v2:session:1",
  cursor: "2026-12-01T10:03:04.000Z|1",
  bytes: 2048,
  at: "2026-12-01T10:03:04.000Z",
  type: "assembled",
  kind: "context",
  sessionID: "ses_1234567890abcdef",
  agent: "plan",
  model: { providerID: "anthropic", id: "claude-sonnet-4-6", variant: "high" },
  url: null,
}

describe("view-model formatting", () => {
  test("formats bytes and times", () => {
    expect(formatBytes(0)).toBe("0 B")
    expect(formatBytes(1024)).toBe("1.0 KB")
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB")
    expect(formatTime("2026-12-01T10:03:04.000Z")).toBe("10:03:04")
    expect(formatTime(null)).toBe("—")
    expect(formatTime("not a date")).toBe("not a date")
  })

  test("fits a list row into the terminal width", () => {
    expect(fitText("abcdef", 4)).toBe("abc…")
    expect(fitText("abc", 3)).toBe("abc")
    expect(fitText("abc", 0)).toBe("")
  })

  test("formats the model and the list line", () => {
    expect(modelLabel(null)).toBe("—")
    expect(modelLabel({ id: "gpt-5" })).toBe("gpt-5")
    expect(modelLabel({ providerID: "openai", id: "gpt-5" })).toBe("openai/gpt-5")
    expect(modelLabel(entry.model)).toBe("anthropic/claude-sonnet-4-6/high")
    expect(entryLine(entry)).toContain("assembled/context")
    expect(entryLine(entry)).toContain("ses_12345678")
    expect(entryLine(entry)).toContain("2.0 KB")
    expect(entryTitle(entry)).toContain("ses_1234567890abcdef")
    expect(entryTitle({ ...entry, messages: 3, hasBody: true })).toContain("3 messages · HTTP body")
  })

  test("deduplicates and orders rows by cursor", () => {
    const first = { ...entry, key: "v2:a:1", cursor: "2026-12-01T10:00:00.000Z|1" }
    const second = { ...entry, key: "v2:a:2", cursor: "2026-12-01T10:01:00.000Z|2" }
    const third = { ...entry, key: "v2:a:3", cursor: "2026-12-01T10:02:00.000Z|3" }
    expect(summaryKey(first)).toBe("v2:a:1")
    expect(mergeSummaries([second, first], [third, second]).map(summaryKey)).toEqual([
      "v2:a:3",
      "v2:a:2",
      "v2:a:1",
    ])
    expect(mergeSummaries([first], [], 10)).toEqual([first])
  })
})

describe("sectionsFor", () => {
  test("tokenizes JSON without losing a byte and classifies its parts", () => {
    const text = '{\n  "key": "value",\n  "n": -12.5,\n  "ok": true,\n  "none": null\n}'
    const tokens = tokenizeJson(text)
    expect(tokens.map((token) => token.text).join("")).toBe(text)
    expect(tokens.find((token) => token.text === '"key"')?.kind).toBe("key")
    expect(tokens.find((token) => token.text === '"value"')?.kind).toBe("string")
    expect(tokens.find((token) => token.text === "-12.5")?.kind).toBe("number")
    expect(tokens.find((token) => token.text === "true")?.kind).toBe("boolean")
    expect(tokens.find((token) => token.text === "null")?.kind).toBe("null")
  })

  test("keeps escaped strings and truncated fragments intact", () => {
    const text = `{"quote":"a \\"quoted\\" value","path":"a\\\\b"}\n[truncated]`
    const tokens = tokenizeJson(text)
    expect(tokens.map((token) => token.text).join("")).toBe(text)
    expect(tokens.find((token) => token.text.includes("quoted"))?.kind).toBe("string")
    expect(tokens.find((token) => token.text === "truncated")?.kind).toBe("plain")
  })

  test("splits a metadata line at the first colon", () => {
    expect(splitKeyValueLine("url: https://example.com/a:b")).toEqual({
      key: "url",
      value: " https://example.com/a:b",
    })
    expect(splitKeyValueLine("no separator")).toBeNull()
    expect(splitKeyValueLine(": leading")).toBeNull()
  })

  test("builds the assembled sections without the full payload in the metadata", () => {
    const sections = sectionsFor({
      at: entry.at,
      type: "assembled",
      kind: "context",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude" },
      system: [{ type: "text", text: "\x1b[31mYou are an agent.\x1b[0m" }],
      messages: [{ role: "user" }, { role: "assistant" }],
      tools: ["read", "write"],
    })

    expect(sections[0]?.title).toBe("Metadata")
    expect(sections[0]?.text).toContain("sessionID: ses_1")
    expect(sections[0]?.tone).toBe("metadata")
    expect(sections[0]?.language).toBe("key-value")
    expect(sections.find((section) => section.title.startsWith("System prompt"))?.tone).toBe("system")
    expect(sections.find((section) => section.title.startsWith("System prompt"))?.text).toBe("You are an agent.")
    expect(sections.find((section) => section.title === "Messages")?.tone).toBe("messages")
    expect(sections.find((section) => section.title === "Tools (2)")?.tone).toBe("tools")
    expect(sections.find((section) => section.title === "Messages")?.text).toContain("messages: 2")
    expect(sections.find((section) => section.title === "Tools (2)")?.text).toBe("read, write")
  })

  test("pretty-prints an HTTP body and sanitizes it", () => {
    const sections = sectionsFor({
      type: "http",
      url: "https://api.example.com/v1/chat",
      body: JSON.stringify({ messages: [{ role: "user", content: "\x1b[2Jhello" }] }),
    })
    const body = sections.find((section) => section.title.startsWith("HTTP body ("))
    expect(body?.text).toContain('"role": "user"')
    expect(body?.text).toContain("hello")
    expect(body?.text).not.toContain("\x1b")
    expect(body?.tone).toBe("http-body")
    expect(body?.language).toBe("json")
    expect(sections[0]?.text).toContain("url: https://api.example.com/v1/chat")
  })

  test("keeps a non-JSON body as text", () => {
    const sections = sectionsFor({ type: "http", body: "not json" })
    expect(sections.find((section) => section.title.startsWith("HTTP body ("))?.text).toBe("not json")
  })

  test("shows a binary body as metadata and a bounded preview", () => {
    const sections = sectionsFor({ type: "http", bodyBase64: "AAEC//4=", bodyBytes: 5, bodyEncoding: "identity" })
    expect(sections.find((section) => section.title.startsWith("HTTP body (binary"))?.text).toContain("AAEC")
    expect(sections.find((section) => section.title === "HTTP body metadata")?.text).toContain("wire bytes")
  })

  test("shows the HTTP body attached to a v2 assembled request", () => {
    const sections = sectionsFor({
      type: "assembled",
      system: [],
      messages: [],
      messageCount: 0,
      tools: [],
      http: { url: "https://api.example.com", body: "{}", bodyEncoding: "identity" },
    })
    expect(sections.some((section) => section.title.startsWith("HTTP request ("))).toBe(true)
  })

  test("hints when HTTP bodies are disabled", () => {
    const record = { type: "assembled", system: [], messages: [], tools: [] }
    const hint = (enabled: boolean | undefined) =>
      sectionsFor(record, undefined, { httpEnabled: enabled }).find(
        (section) => section.title === "HTTP body (not captured)",
      )

    expect(hint(false)?.tone).toBe("warning")
    expect(hint(false)?.text).toContain("Log HTTP bodies")
    expect(hint(true)).toBeUndefined()
    expect(hint(undefined)).toBeUndefined()
    expect(
      sectionsFor(
        { ...record, http: { url: "https://api.example.com", body: "{}", bodyEncoding: "identity" } },
        undefined,
        { httpEnabled: false },
      ).some((section) => section.title === "HTTP body (not captured)"),
    ).toBe(false)
  })

  test("caps a large section", () => {
    const sections = sectionsFor({ type: "assembled", system: [{ type: "text", text: "x".repeat(1000) }] }, 100)
    const system = sections.find((section) => section.title.startsWith("System prompt"))
    expect(system?.text).toContain("[truncated]")
    expect(system?.text.length).toBeLessThan(200)
    expect(system?.truncated).toBe(true)
    expect(system?.expand).toBeUndefined()
  })

  test("keeps the expanded text when the viewer asks for it", () => {
    const sections = sectionsFor(
      { type: "assembled", system: [{ type: "text", text: "x".repeat(1000) }] },
      100,
      { full: true },
    )
    const system = sections.find((section) => section.title.startsWith("System prompt"))
    expect(system?.truncated).toBe(true)
    const expanded = system?.expand?.()
    expect(expanded?.length).toBe(1000)
    expect(expanded).not.toContain("[truncated]")
  })

  test("offers expansion for a truncated tools list", () => {
    const tools = Array.from({ length: 500 }, (_, index) => `tool-${index}-${"x".repeat(100)}`)
    const sections = sectionsFor({ type: "assembled", system: [], messages: [], tools }, 100, { full: true })
    const section = sections.find((item) => item.title.startsWith("Tools"))
    expect(section?.truncated).toBe(true)
    expect(section?.expand?.().length).toBeGreaterThan(100)
  })

  test("expands every section that has an expand callback", () => {
    const sections = [
      { title: "one", text: "one", expand: () => "full one" },
      { title: "two", text: "two" },
      { title: "three", text: "three", expand: () => "full three" },
    ]
    const result = expandAllSections(sections)
    expect([...result.expanded]).toEqual([0, 2])
    expect(result.texts).toEqual({ 0: "full one", 2: "full three" })
  })

  test("keeps a large raw messages preview formatted and coloured", () => {
    const messages = Array.from({ length: 300 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `${index}: ${"x".repeat(1024)}`,
    }))
    const sections = sectionsFor(
      { type: "assembled", system: [], messages, tools: [] },
      PREVIEW_LIMIT,
      { full: true },
    )
    const raw = sections.find((section) => section.title.startsWith("Messages (raw preview)"))
    expect(raw?.language).toBe("json")
    expect(raw?.text.startsWith("[\n")).toBe(true)
    expect(raw?.expand?.().length).toBeGreaterThan(256 * 1024)
  })

  test("handles an unknown record and a non-object", () => {
    expect(sectionsFor({ type: "other", value: 1 }).some((section) => section.title.startsWith("Record"))).toBe(true)
    expect(sectionsFor("plain").at(0)?.text).toBe("plain")
  })

  test("sanitizes untrusted metadata before display", () => {
    const dirty: LogSummary = {
      ...entry,
      sessionID: "ses_\x1b[31mred",
      agent: "plan\u202e",
    }
    expect(entryLine(dirty)).not.toContain("\x1b")
    expect(entryLine(dirty)).not.toContain("\u202e")
    expect(entryTitle(dirty)).not.toContain("\x1b")

    const sections = sectionsFor({
      type: "assembled",
      sessionID: "ses_\x1b[2Jclear",
      system: [],
      messages: [],
      tools: [],
    })
    expect(sections[0]?.text).not.toContain("\x1b")
  })
})
