import { describe, expect, test } from "bun:test"
import { createSanitizedReader, sanitizeTerminal, sanitizeTerminalInfo } from "../gui/lib/log/sanitize"

describe("sanitizeTerminal", () => {
  test("strips colour and cursor sequences", () => {
    expect(sanitizeTerminal("\x1b[31mred\x1b[0m plain")).toBe("red plain")
    expect(sanitizeTerminal("a\x1b[2Kb\x1b[1;1Hc")).toBe("abc")
  })

  test("strips OSC titles and hyperlinks", () => {
    expect(sanitizeTerminal("\x1b]0;owned title\x07visible")).toBe("visible")
    expect(sanitizeTerminal("\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\")).toBe("link")
  })

  test("strips DCS, SOS, PM and APC strings", () => {
    for (const introducer of ["P", "X", "^", "_"]) {
      expect(sanitizeTerminal(`a\x1b${introducer}payload\x1b\\b`)).toBe("ab")
    }
  })

  test("strips two-byte escapes", () => {
    expect(sanitizeTerminal("a\x1b7b\x1b8c\x1b=d")).toBe("abcd")
  })

  test("normalises CRLF and drops bare CR", () => {
    expect(sanitizeTerminal("a\r\nb\rc")).toBe("a\nb\nc")
  })

  test("drops NUL, DEL and C1 controls", () => {
    expect(sanitizeTerminal("a\u0000b\u007fc\u0085d")).toBe("abcd")
  })

  test("drops bidi controls", () => {
    expect(sanitizeTerminal("a\u202eb\u200fc\u2066d\u2069e")).toBe("abcde")
  })

  test("keeps tabs, newlines and emoji", () => {
    expect(sanitizeTerminal("a\tb\n😀")).toBe("a\tb\n😀")
  })

  test("caps the output and marks it", () => {
    const text = sanitizeTerminal("x".repeat(100), 10)
    expect(text.startsWith("x".repeat(10))).toBe(true)
    expect(text).toContain("[truncated]")
  })

  test("reports whether the preview was cut", () => {
    expect(sanitizeTerminalInfo("short", 10)).toEqual({ text: "short", truncated: false })
    const cut = sanitizeTerminalInfo("x".repeat(100), 10)
    expect(cut.truncated).toBe(true)
    expect(cut.text).toContain("[truncated]")
  })

  test("never cuts a surrogate pair at the limit", () => {
    const text = sanitizeTerminal("😀😀", 3)
    expect(text).toBe("😀\n… [truncated]")
  })

  test("never leaves a partial escape sequence", () => {
    expect(sanitizeTerminal("a\x1b[31")).toBe("a")
    expect(sanitizeTerminal("a\x1b]0;title")).toBe("a")
    expect(sanitizeTerminal("a\x1b")).toBe("a")
  })

  test("is stable when applied twice", () => {
    const input = "\x1b[31mhello\x1b[0m\u202e world\r\n"
    const once = sanitizeTerminal(input)
    expect(sanitizeTerminal(once)).toBe(once)
  })

  test("streams sanitized chunks without splitting controls or surrogate pairs", () => {
    const input = `\x1b[31mred\x1b[0m\r\nemoji 😀 and \x1b]0;title\x07text\u202e end`
    const reader = createSanitizedReader(input)
    const parts: string[] = []
    for (;;) {
      const chunk = reader.next(4)
      expect(chunk.text).not.toContain("\x1b")
      expect(chunk.text).not.toContain("\u202e")
      parts.push(chunk.text)
      if (chunk.done) break
    }
    expect(parts.join("")).toBe(sanitizeTerminal(input))
  })
})
