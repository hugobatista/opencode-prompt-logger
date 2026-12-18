import { describe, expect, test } from "bun:test"
import { gzipSync } from "node:zlib"
import { captureBodyBytes, sliceUtf8 } from "../server/log/body"

function request(body: BodyInit, headers: Record<string, string> = {}): Request {
  return new Request("https://api.example.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  })
}

describe("body capture", () => {
  test("keeps the raw bytes and detects gzip without decoding on the hot path", async () => {
    const payload = JSON.stringify({ messages: [{ role: "user", content: "hello" }] })
    const compressed = gzipSync(Buffer.from(payload))
    const captured = await captureBodyBytes(
      request(compressed, { "content-encoding": "gzip" }),
    )
    expect(captured.bytes.equals(compressed)).toBe(true)
    expect(captured.encoding).toBe("gzip")
    expect(captured.bodyBytes).toBe(compressed.length)
    expect(captured.truncated).toBe(false)
    expect("text" in captured).toBe(false)
  })

  test("slices at a UTF-8 boundary", () => {
    const text = "aé€😀z"
    expect(sliceUtf8(text, 100)).toBe(text)
    expect(Buffer.byteLength(sliceUtf8(text, 1), "utf8")).toBe(1)
    expect(sliceUtf8(text, 2)).toBe("a")
    // 1 + 2 + 3 bytes fit; the next 4-byte emoji does not.
    expect(sliceUtf8(text, 6)).toBe("aé€")
    expect(sliceUtf8(text, 0)).toBe("")
  })
})
