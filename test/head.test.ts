import { describe, expect, test } from "bun:test"
import { parseHead } from "../src/log/head"

const at = "2026-12-01T10:00:00.000Z"

describe("parseHead", () => {
  test("extracts the index fields from an assembled line", () => {
    const line = JSON.stringify({
      at,
      type: "assembled",
      kind: "context",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6", variant: "high" },
      system: [{ type: "text", text: "x".repeat(20_000) }],
      messages: [{ role: "user", content: "private" }],
      tools: ["read", "write"],
    })

    expect(parseHead(line)).toEqual({
      at,
      type: "assembled",
      kind: "context",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6", variant: "high" },
      url: null,
    })
  })

  test("extracts the URL from an HTTP line", () => {
    const line = JSON.stringify({
      at,
      type: "http",
      kind: "primary",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      url: "https://api.example.com/v1/messages",
      body: JSON.stringify({ messages: [] }),
    })

    expect(parseHead(line)).toMatchObject({
      type: "http",
      url: "https://api.example.com/v1/messages",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
    })
  })

  test("decodes escaped strings", () => {
    const line = JSON.stringify({
      at,
      type: "assembled",
      kind: "context",
      sessionID: 'ses_"quoted"',
      agent: "a\\b",
      model: { providerID: "p", id: "i" },
      system: [],
    })

    expect(parseHead(line)).toMatchObject({
      sessionID: 'ses_"quoted"',
      agent: "a\\b",
    })
  })

  test("tolerates a head cut inside the payload", () => {
    const line = JSON.stringify({
      at,
      type: "assembled",
      kind: "context",
      sessionID: "ses_1",
      agent: "plan",
      model: { providerID: "anthropic", id: "claude" },
      system: [{ type: "text", text: "x".repeat(1000) }],
    })

    const cut = parseHead(line.slice(0, 200))
    expect(cut.at).toBe(at)
    expect(cut.type).toBe("assembled")
    expect(cut.kind).toBe("context")
    expect(cut.sessionID).toBe("ses_1")
    // The model may start before the cut and end after it; either parsed or null.
    expect(cut.model === null || cut.model.id !== undefined).toBe(true)
  })

  test("tolerates a head cut inside a string", () => {
    const line = JSON.stringify({ at, type: "assembled", kind: "context", sessionID: "ses_1", system: [] })
    const parsed = parseHead(line.slice(0, line.indexOf("ses_1") + 2))
    expect(parsed.at).toBe(at)
    expect(parsed.sessionID).toBeNull()
  })

  test("returns empty fields for malformed and foreign lines", () => {
    expect(parseHead("")).toEqual({
      at: null,
      type: null,
      kind: null,
      sessionID: null,
      agent: null,
      model: null,
      url: null,
    })
    expect(parseHead("not json").type).toBeNull()
    expect(parseHead('{"foo":1}').type).toBeNull()
  })

  test("skips unknown fields without losing the known ones", () => {
    const line = '{"extra":{"nested":[1,2,{"x":"y"}]},"at":"' + at + '","type":"http"}'
    expect(parseHead(line)).toMatchObject({ at, type: "http" })
  })

  test("stops at the payload instead of scanning it", () => {
    // A `type` after `system` must not be picked up: the parser stops at the
    // first payload key, exactly like the real records.
    const line = `{"at":"${at}","system":[],"type":"after"}`
    expect(parseHead(line)).toMatchObject({ at, type: null })
  })

  test("ignores a model that is not an object", () => {
    const line = `{"at":"${at}","model":"x","type":"assembled"}`
    expect(parseHead(line).model).toBeNull()
  })
})
