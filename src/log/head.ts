import { modelRef } from "./summary"
import type { SummaryFields } from "./types"

const WANTED = new Set(["at", "type", "kind", "sessionID", "agent", "model", "url"])

// Everything after these is the payload. The head parser stops there: the
// fields the index needs are written before the prompt, the messages and the
// body, so a 10 MB record costs the same four kilobytes as a small one.
const STOP = new Set(["system", "messages", "tools", "body"])

type Scanned = { readonly value: string; readonly end: number }

function skipWhitespace(text: string, start: number): number {
  let i = start
  while (i < text.length) {
    const code = text.charCodeAt(i)
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) i += 1
    else break
  }
  return i
}

/** Scan one JSON string starting at `start`. `null` when it is truncated. */
function scanString(text: string, start: number): Scanned | null {
  if (text[start] !== '"') return null
  let i = start + 1
  while (i < text.length) {
    const char = text[i]
    if (char === "\\") {
      i += 2
      continue
    }
    if (char === '"') {
      try {
        return { value: JSON.parse(text.slice(start, i + 1)) as string, end: i + 1 }
      } catch {
        return null
      }
    }
    i += 1
  }
  return null
}

/**
 * End position of one JSON value, or -1 when the head ends inside it. A
 * truncated object/array is not usable by the caller, so it is reported as
 * truncated rather than partially parsed.
 */
function skipValue(text: string, start: number): number {
  const first = text[start]
  if (first === '"') return scanString(text, start)?.end ?? -1
  if (first === "{" || first === "[") {
    const stack: string[] = [first === "{" ? "}" : "]"]
    let i = start + 1
    while (i < text.length) {
      const char = text[i]
      if (char === '"') {
        const scanned = scanString(text, i)
        if (scanned === null) return -1
        i = scanned.end
        continue
      }
      if (char === "{" || char === "[") {
        stack.push(char === "{" ? "}" : "]")
        i += 1
        continue
      }
      if (char === "}" || char === "]") {
        if (stack.pop() !== char) return -1
        if (stack.length === 0) return i + 1
        i += 1
        continue
      }
      i += 1
    }
    return -1
  }
  let i = start
  while (i < text.length) {
    const code = text.charCodeAt(i)
    if (code === 0x2c || code === 0x7d || code === 0x5d || code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) break
    i += 1
  }
  return i > start ? i : -1
}

/**
 * Parse the small prefix of one NDJSON line. It is deliberately tolerant: a
 * malformed or foreign line still gets an index entry, just with fewer fields.
 * It never parses the prompt, the messages or the body.
 */
export function parseHead(text: string): SummaryFields {
  const out: {
    at: string | null
    type: string | null
    kind: string | null
    sessionID: string | null
    agent: string | null
    model: SummaryFields["model"]
    url: string | null
  } = { at: null, type: null, kind: null, sessionID: null, agent: null, model: null, url: null }

  let i = skipWhitespace(text, 0)
  if (text[i] !== "{") return out
  i += 1

  while (i < text.length) {
    i = skipWhitespace(text, i)
    if (i >= text.length || text[i] === "}") break
    if (text[i] === ",") {
      i += 1
      continue
    }
    if (text[i] !== '"') break
    const key = scanString(text, i)
    if (key === null) break
    i = skipWhitespace(text, key.end)
    if (text[i] !== ":") break
    i = skipWhitespace(text, i + 1)

    if (STOP.has(key.value)) break

    if (!WANTED.has(key.value)) {
      const end = skipValue(text, i)
      if (end < 0) break
      i = end
    } else if (key.value === "model") {
      const end = skipValue(text, i)
      if (end < 0) break
      try {
        out.model = modelRef(JSON.parse(text.slice(i, end)) as unknown)
      } catch {
        out.model = null
      }
      i = end
    } else if (text[i] === '"') {
      const value = scanString(text, i)
      if (value === null) break
      if (key.value === "at") out.at = value.value
      else if (key.value === "type") out.type = value.value
      else if (key.value === "kind") out.kind = value.value
      else if (key.value === "sessionID") out.sessionID = value.value
      else if (key.value === "agent") out.agent = value.value
      else if (key.value === "url") out.url = value.value
      i = value.end
    } else {
      // A wanted field with an unexpected type: skip it, keep the rest.
      const end = skipValue(text, i)
      if (end < 0) break
      i = end
    }

    i = skipWhitespace(text, i)
    if (text[i] === ",") i += 1
  }

  return out
}
