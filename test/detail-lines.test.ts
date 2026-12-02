import { describe, expect, test } from "bun:test"
import { detailLinesForSections } from "../src/detail-lines"
import type { Section } from "../src/view-model"

describe("detail line formatting", () => {
  test("tones section headers and keeps body lines plain", () => {
    const sections: Section[] = [
      { title: "Metadata", text: "type: assembled", tone: "metadata", language: "key-value" },
      { title: "System prompt", text: "You are an agent.", tone: "system", language: "text" },
    ]
    const lines = detailLinesForSections(sections)
    expect(lines[0]?.segments.map((segment) => segment.text).join("")).toBe("== Metadata ==")
    expect(lines[0]?.tone).toBe("metadata")
    expect(lines[0]?.bold).toBe(true)
    expect(lines[1]?.segments).toEqual([
      { text: "type", token: "key" },
      { text: ":", token: "punctuation" },
      { text: " assembled", token: "value" },
    ])
    expect(lines[3]?.segments[0]?.text).toBe("== System prompt ==")
  })

  test("tokenizes JSON into per-line segments", () => {
    const sections: Section[] = [
      { title: "HTTP body", text: '{\n  "key": "value",\n  "n": 1\n}', tone: "http-body", language: "json" },
    ]
    const lines = detailLinesForSections(sections)
    const text = lines.map((line) => line.segments.map((segment) => segment.text).join("")).join("\n")
    expect(text).toContain('"key": "value"')
    expect(lines.some((line) => line.segments.some((segment) => segment.token === "key"))).toBe(true)
    expect(lines.some((line) => line.segments.some((segment) => segment.token === "string"))).toBe(true)
    expect(lines.some((line) => line.segments.some((segment) => segment.token === "number"))).toBe(true)
  })

  test("marks an unavailable body as a warning", () => {
    const lines = detailLinesForSections([
      { title: "HTTP body (unavailable)", text: "the body blob is missing", tone: "warning", language: "text" },
    ])
    expect(lines[0]?.tone).toBe("warning")
    expect(lines[1]?.tone).toBe("warning")
  })
})
