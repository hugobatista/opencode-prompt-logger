import {
  createSanitizedReader,
  SANITIZE_CHUNK_CHARS,
  sanitizeTerminal,
  sanitizeTerminalInfo,
} from "./log/sanitize"
import type { LogSummary, ModelRef } from "./log/types"

/** Shared by the TUI panel and the desktop panel. */
export const PANEL_NAME = "prompt-logger.log"

/** Lines rendered in one detail page. */
export const DETAIL_PAGE = 30

/** Characters of one section shown before the user asks for more. */
export const PREVIEW_LIMIT = 16 * 1024

/** Characters returned by one bounded JSON chunk. */
export const JSON_CHUNK_CHARS = 64 * 1024

/** Characters processed by one sanitized-text chunk. */
export const TEXT_CHUNK_CHARS = SANITIZE_CHUNK_CHARS

/**
 * Parsing and pretty-printing an HTTP body is bounded independently from the
 * response preview. Larger bodies stay raw text and are still shown safely in
 * chunks; the exact bytes remain on disk.
 */
const BODY_PRETTY_SOURCE_CHARS = 64 * 1024

/**
 * UTF-8 size shown in section titles is exact for short strings. For long
 * strings a small prefix is measured and scaled: titles are informational, and
 * scanning a multi-megabyte string in the interpreter would blow the frame
 * budget.
 */
const BYTE_COUNT_EXACT_LIMIT = 16 * 1024
const BYTE_COUNT_SAMPLE = 4096

export type SectionTone =
  | "metadata"
  | "system"
  | "messages"
  | "tools"
  | "http-meta"
  | "http-body"
  | "warning"

export type SectionLanguage = "text" | "json" | "key-value"

export type SectionChunk = {
  readonly text: string
  readonly done: boolean
}

export type SectionReader = {
  next(limit?: number): SectionChunk
}

export type Section = {
  readonly title: string
  readonly text: string
  readonly tone?: SectionTone
  readonly language?: SectionLanguage
  /** True when `text` is a prefix; `open` streams the rest on demand. */
  readonly truncated?: boolean
  /**
   * Opens a bounded reader over the full section content. Callers pull small
   * chunks instead of materializing a multi-megabyte string in one callback.
   */
  readonly open?: () => SectionReader
}

/** Serialisable section preview sent to the Psychoscript GUI. */
export type SectionPreview = {
  readonly title: string
  readonly text: string
  readonly tone?: SectionTone
  readonly language?: SectionLanguage
  readonly truncated?: boolean
  readonly expandable: boolean
}

/** Strip the closures from sections so the desktop GUI can render them safely. */
export function previewSections(sections: readonly Section[]): SectionPreview[] {
  return sections.map((section) => ({
    title: section.title,
    text: section.text,
    ...(section.tone === undefined ? {} : { tone: section.tone }),
    ...(section.language === undefined ? {} : { language: section.language }),
    ...(section.truncated === true ? { truncated: true } : {}),
    expandable: section.open !== undefined,
  }))
}

export type SectionsOptions = {
  /** False when HTTP body capture is disabled; adds an explanatory hint. */
  readonly httpEnabled?: boolean
  /**
   * Make truncated sections expandable. The full content is not serialized or
   * sanitized until the viewer pulls chunks from `open`.
   */
  readonly full?: boolean
}

export type JsonTokenKind = "key" | "string" | "number" | "boolean" | "null" | "punctuation" | "plain"

export type JsonToken = {
  readonly text: string
  readonly kind: JsonTokenKind
}

/** Split a metadata line into its key and the part after the first colon. */
export function splitKeyValueLine(line: string): { key: string; value: string } | null {
  const at = line.indexOf(":")
  if (at <= 0) return null
  return { key: line.slice(0, at), value: line.slice(at + 1) }
}

/**
 * Best-effort JSON tokenizer. It deliberately does not require the whole text
 * to parse: a record can be capped with `[truncated]`, and a body can be a
 * fragment. Every input character is preserved, only its kind is classified.
 */
export function tokenizeJson(text: string): JsonToken[] {
  const tokens: JsonToken[] = []
  const push = (value: string, kind: JsonTokenKind): void => {
    if (value === "") return
    const previous = tokens.at(-1)
    if (previous !== undefined && previous.kind === kind) {
      tokens[tokens.length - 1] = { text: previous.text + value, kind }
      return
    }
    tokens.push({ text: value, kind })
  }

  let index = 0
  while (index < text.length) {
    const char = text[index] as string
    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      let end = index + 1
      while (end < text.length && /[ \t\n\r]/.test(text[end] as string)) end += 1
      push(text.slice(index, end), "plain")
      index = end
      continue
    }
    if (char === '"') {
      let end = index + 1
      while (end < text.length) {
        if (text[end] === "\\") {
          end += 2
          continue
        }
        end += 1
        if (text[end - 1] === '"') break
      }
      let lookahead = end
      while (lookahead < text.length && /[ \t\n\r]/.test(text[lookahead] as string)) lookahead += 1
      push(text.slice(index, end), text[lookahead] === ":" ? "key" : "string")
      index = end
      continue
    }
    if (char === "-" || (char >= "0" && char <= "9")) {
      let end = index + 1
      while (end < text.length && /[0-9.eE+-]/.test(text[end] as string)) end += 1
      push(text.slice(index, end), "number")
      index = end
      continue
    }
    if (text.startsWith("true", index) || text.startsWith("false", index)) {
      const value = text.startsWith("true", index) ? "true" : "false"
      push(value, "boolean")
      index += value.length
      continue
    }
    if (text.startsWith("null", index)) {
      push("null", "null")
      index += 4
      continue
    }
    if ("{}[],:".includes(char)) {
      push(char, "punctuation")
      index += 1
      continue
    }
    let end = index + 1
    while (end < text.length) {
      const next = text[end] as string
      if (next === '"' || next === "-" || (next >= "0" && next <= "9")) break
      if ("{}[],:".includes(next) || next === " " || next === "\t" || next === "\n" || next === "\r") break
      end += 1
    }
    push(text.slice(index, end), "plain")
    index = end
  }
  return tokens
}


function exactByteLength(text: string, end = text.length): number {
  let bytes = 0
  for (let index = 0; index < end; index += 1) {
    const code = text.charCodeAt(index)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      index + 1 < text.length &&
      text.charCodeAt(index + 1) >= 0xdc00 &&
      text.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4
      index += 1
    } else {
      bytes += 3
    }
  }
  return bytes
}

function byteLength(text: string): number {
  if (text.length <= BYTE_COUNT_EXACT_LIMIT) return exactByteLength(text)
  const sampleLength = Math.min(text.length, BYTE_COUNT_SAMPLE)
  const sample = exactByteLength(text, sampleLength)
  return Math.round((sample * text.length) / sampleLength)
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "?"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

export function formatTime(at: string | null): string {
  if (at === null) return "—"
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return at.length > 19 ? at.slice(11, 19) : at
  return date.toISOString().slice(11, 19)
}

export function modelLabel(model: ModelRef | null): string {
  if (model === null) return "—"
  const base = [model.providerID, model.id].filter((part) => part !== undefined && part !== "").join("/")
  if (base === "") return "—"
  return model.variant === undefined ? base : `${base}/${model.variant}`
}

/** Display-only text from an untrusted field. */
export function displayText(value: string | null | undefined, limit = 500): string {
  return sanitizeTerminal(value ?? "", limit)
}

/** One terminal row: never let a list entry wrap into the next record. */
export function fitText(text: string, width: number): string {
  if (width <= 0) return ""
  if (text.length <= width) return text
  return `${text.slice(0, Math.max(0, width - 1))}…`
}

function shortSession(sessionID: string | null): string {
  if (sessionID === null) return "—"
  return sessionID.length <= 12 ? sessionID : sessionID.slice(0, 12)
}

export function entryLine(entry: LogSummary): string {
  const base = entry.type === null ? "?" : entry.kind === null ? entry.type : `${entry.type}/${entry.kind}`
  // In v2 an HTTP body is attached to its assembled request; make that visible
  // in the list instead of pretending it is a separate record.
  const type =
    entry.hasBody === true && entry.type === "assembled"
      ? `${entry.kind ?? "assembled"}+http`
      : entry.hasBody === true && entry.type !== "http"
        ? `${base}+http`
        : base
  const extra = [
    entry.messages === undefined ? null : `${entry.messages} msg`,
    entry.hasBody === true ? "body" : null,
  ].filter((value): value is string => value !== null)
  return sanitizeTerminal(
    [
      formatTime(entry.at),
      type.padEnd(18),
      shortSession(entry.sessionID).padEnd(12),
      (entry.agent ?? "—").padEnd(9),
      modelLabel(entry.model).padEnd(26),
      formatBytes(entry.bytes),
      ...extra,
    ].join("  "),
    400,
  )
}

export function entryTitle(entry: LogSummary): string {
  return sanitizeTerminal(
    `${formatTime(entry.at)} · ${entry.type ?? "unknown"}${entry.kind === null ? "" : `/${entry.kind}`} · ${
      entry.sessionID ?? "no session"
    } · ${formatBytes(entry.bytes)}${entry.messages === undefined ? "" : ` · ${entry.messages} messages`}${
      entry.hasBody === true ? " · HTTP body" : ""
    }`,
    500,
  )
}

/** A stable identity for a summary row across refreshes and pages. */
export function summaryKey(entry: LogSummary): string {
  return entry.key
}

/**
 * Merge a refreshed page into the rows already loaded. Pages are ordered by
 * cursor and deduplicated by key: refreshing keeps older pages loaded while the
 * newest requests are prepended.
 */
export function mergeSummaries(
  current: readonly LogSummary[],
  incoming: readonly LogSummary[],
  limit = 200,
): readonly LogSummary[] {
  if (incoming.length === 0) return current
  const known = new Set(current.map(summaryKey))
  const fresh = incoming.filter((entry) => !known.has(summaryKey(entry)))
  const merged = [...fresh, ...current]
  merged.sort((left, right) => right.cursor.localeCompare(left.cursor))
  return merged.slice(0, limit)
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function textOf(value: unknown): string | null {
  if (typeof value === "string") return value
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const part of value) {
      const record = asObject(part)
      if (record !== null && typeof record.text === "string") parts.push(record.text)
    }
    return parts.length === 0 ? null : parts.join("\n\n")
  }
  return null
}

function withText(
  title: string,
  text: string,
  limit: number,
  tone: SectionTone,
  language: SectionLanguage,
  full: boolean,
): Section {
  const preview = sanitizeTerminalInfo(text, limit)
  return {
    title,
    text: preview.text,
    tone,
    language,
    ...(preview.truncated ? { truncated: true } : {}),
    ...(full && preview.truncated ? { open: () => createSanitizedReader(text) } : {}),
  }
}

function textSection(
  title: string,
  text: string,
  limit: number,
  tone: SectionTone,
  language: SectionLanguage,
  full: boolean,
): Section {
  return withText(`${title} (${formatBytes(byteLength(text))})`, text, limit, tone, language, full)
}

type JsonValueFrame = {
  readonly kind: "value"
  readonly value: unknown
  readonly indent: number
}

type JsonArrayFrame = {
  readonly kind: "array"
  readonly items: readonly unknown[]
  index: number
  readonly indent: number
}

type JsonObjectFrame = {
  readonly kind: "object"
  readonly value: Record<string, unknown>
  readonly keys: readonly string[]
  index: number
  readonly indent: number
}

type JsonStringFrame = {
  readonly kind: "string"
  readonly raw: string
  position: number
  opened: boolean
}

type JsonFrame = JsonValueFrame | JsonArrayFrame | JsonObjectFrame | JsonStringFrame

function indentOf(level: number): string {
  return "\n" + "  ".repeat(level)
}

function hex4(code: number): string {
  return `\\u${code.toString(16).padStart(4, "0")}`
}

function isJsonEscapedControl(code: number): boolean {
  return (
    code === 0x7f ||
    (code >= 0x80 && code <= 0x9f) ||
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  )
}

/**
 * Incremental pretty JSON writer with a hard per-call output budget. It never
 * serializes a whole multi-megabyte value in one run in the interpreter.
 * JSON control characters and bidi controls are escaped in the output, so a
 * chunk is safe to render as-is and still valid JSON.
 */
function createJsonChunker(root: unknown): SectionReader {
  const stack: JsonFrame[] = [{ kind: "value", value: root, indent: 0 }]
  let complete = false

  return {
    next(limit = JSON_CHUNK_CHARS): SectionChunk {
      if (complete) return { text: "", done: true }
      const budget = Math.max(1, Math.floor(limit))
      const parts: string[] = []
      let used = 0

      const push = (value: string): void => {
        if (value === "") return
        parts.push(value)
        used += value.length
      }

      while (stack.length > 0 && used < budget) {
        const frame = stack[stack.length - 1] as JsonFrame

        if (frame.kind === "value") {
          stack.pop()
          const value = frame.value
          if (value === null || value === undefined) {
            push("null")
          } else if (typeof value === "string") {
            stack.push({ kind: "string", raw: value, position: 0, opened: false })
          } else if (typeof value === "number") {
            push(Number.isFinite(value) ? String(value) : "null")
          } else if (typeof value === "boolean") {
            push(value ? "true" : "false")
          } else if (Array.isArray(value)) {
            push("[")
            if (value.length === 0) {
              push("]")
            } else {
              stack.push({
                kind: "array",
                items: value,
                index: 0,
                indent: frame.indent,
              })
            }
          } else if (typeof value === "object") {
            const object = value as Record<string, unknown>
            const keys: string[] = []
            const allKeys = Object.keys(object)
            for (let index = 0; index < allKeys.length; index += 1) {
              const key = allKeys[index] as string
              const item = object[key]
              if (item === undefined || typeof item === "function" || typeof item === "symbol") continue
              keys.push(key)
            }
            push("{")
            if (keys.length === 0) {
              push("}")
            } else {
              stack.push({
                kind: "object",
                value: object,
                keys,
                index: 0,
                indent: frame.indent,
              })
            }
          } else {
            push("null")
          }
          continue
        }

        if (frame.kind === "array") {
          if (frame.index >= frame.items.length) {
            stack.pop()
            push(`${indentOf(frame.indent)}]`)
            continue
          }
          if (frame.index > 0) push(",")
          push(indentOf(frame.indent + 1))
          const item = frame.items[frame.index]
          frame.index += 1
          stack.push({ kind: "value", value: item, indent: frame.indent + 1 })
          continue
        }

        if (frame.kind === "object") {
          if (frame.index >= frame.keys.length) {
            stack.pop()
            push(`${indentOf(frame.indent)}}`)
            continue
          }
          if (frame.index > 0) push(",")
          const key = frame.keys[frame.index] as string
          frame.index += 1
          push(indentOf(frame.indent + 1))
          push(JSON.stringify(key) ?? '""')
          push(": ")
          stack.push({ kind: "value", value: frame.value[key], indent: frame.indent + 1 })
          continue
        }

        // String frame: emit a bounded slice, preserving escapes across calls.
        if (!frame.opened) {
          push('"')
          frame.opened = true
        }
        const raw = frame.raw
        while (frame.position < raw.length && used < budget) {
          const runStart = frame.position
          while (frame.position < raw.length && used + (frame.position - runStart) < budget) {
            const code = raw.charCodeAt(frame.position)
            if (
              code === 0x22 ||
              code === 0x5c ||
              code < 0x20 ||
              isJsonEscapedControl(code) ||
              (code >= 0xd800 && code <= 0xdfff)
            ) {
              break
            }
            frame.position += 1
          }
          if (frame.position > runStart) {
            push(raw.slice(runStart, frame.position))
            if (used >= budget) break
          }
          if (frame.position >= raw.length) break

          const code = raw.charCodeAt(frame.position)
          if (code === 0x22) {
            push('\\"')
            frame.position += 1
          } else if (code === 0x5c) {
            push("\\\\")
            frame.position += 1
          } else if (code === 0x08) {
            push("\\b")
            frame.position += 1
          } else if (code === 0x0c) {
            push("\\f")
            frame.position += 1
          } else if (code === 0x0a) {
            push("\\n")
            frame.position += 1
          } else if (code === 0x0d) {
            push("\\r")
            frame.position += 1
          } else if (code === 0x09) {
            push("\\t")
            frame.position += 1
          } else if (code < 0x20 || isJsonEscapedControl(code)) {
            push(hex4(code))
            frame.position += 1
          } else if (code >= 0xd800 && code <= 0xdbff && frame.position + 1 < raw.length) {
            const next = raw.charCodeAt(frame.position + 1)
            if (next >= 0xdc00 && next <= 0xdfff) {
              push(raw.slice(frame.position, frame.position + 2))
              frame.position += 2
            } else {
              push(hex4(code))
              frame.position += 1
            }
          } else {
            push(hex4(code))
            frame.position += 1
          }
        }
        if (frame.position >= raw.length && used < budget) {
          push('"')
          stack.pop()
        }
      }

      if (stack.length === 0) complete = true
      return { text: parts.join(""), done: complete }
    },
  }
}

/** A bounded pretty-JSON reader, also used by the desktop Copy JSON action. */
export function createJsonReader(value: unknown, defaultLimit = JSON_CHUNK_CHARS): SectionReader {
  const chunker = createJsonChunker(value)
  return {
    next(limit = defaultLimit): SectionChunk {
      return chunker.next(limit)
    },
  }
}

function jsonSection(
  title: string,
  value: unknown,
  limit: number,
  tone: SectionTone,
  full: boolean,
): Section {
  const first = createJsonChunker(value).next(limit)
  const text = first.done ? first.text : `${first.text}\n… [truncated]`
  return {
    title,
    text,
    tone,
    language: "json",
    ...(first.done ? {} : { truncated: true }),
    ...(full && !first.done ? { open: () => createJsonReader(value) } : {}),
  }
}

/**
 * HTTP body metadata and content, shared by an assembled request (whose `http`
 * field carries the provider body) and a standalone http record. A binary body
 * is never dumped as a giant base64 string; the viewer shows its size and a
 * bounded preview. The raw blob stays on disk.
 */
function httpSections(value: unknown, limit: number, title = "HTTP body", full = false): Section[] {
  const http = asObject(value)
  if (http === null) return []

  const meta: string[] = []
  if (typeof http.url === "string") meta.push(`url: ${http.url}`)
  if (typeof http.bodyEncoding === "string") meta.push(`encoding: ${http.bodyEncoding}`)
  if (typeof http.contentType === "string") meta.push(`content-type: ${http.contentType}`)
  if (typeof http.bodyBytes === "number") meta.push(`wire bytes: ${formatBytes(http.bodyBytes)}`)
  if (typeof http.decodedBytes === "number") meta.push(`decoded bytes: ${formatBytes(http.decodedBytes)}`)
  if (http.bodyTruncated === true || http.truncated === true) {
    meta.push(http.bodyCapped === true || http.truncated === true ? "the body was capped while capturing" : "the body was truncated for display")
  }

  const sections: Section[] = []
  if (meta.length > 0) {
    sections.push(withText(`${title} metadata`, meta.join("\n"), limit, "http-meta", "key-value", full))
  }

  if (typeof http.body === "string") {
    const body = http.body
    const sizeHint =
      typeof http.decodedBytes === "number"
        ? http.decodedBytes
        : typeof http.bodyBytes === "number"
          ? http.bodyBytes
          : byteLength(body)
    let parsed: unknown
    let isJson = false
    if (body.length <= BODY_PRETTY_SOURCE_CHARS) {
      try {
        parsed = JSON.parse(body)
        isJson = true
      } catch {
        // Not JSON: show the raw text, still capped and sanitized.
      }
    }
    if (isJson) {
      sections.push(jsonSection(`${title} (${formatBytes(sizeHint)})`, parsed, limit, "http-body", full))
    } else {
      sections.push(withText(`${title} (${formatBytes(sizeHint)})`, body, limit, "http-body", "text", full))
    }
  } else if (typeof http.bodyBase64 === "string") {
    const preview = http.bodyBase64.slice(0, Math.min(2048, limit))
    const suffix = http.bodyBase64.length > preview.length ? "\n… [base64 preview truncated]" : ""
    sections.push(
      withText(
        `${title} (binary)`,
        `binary body\n${preview}${suffix}`,
        limit,
        "http-body",
        "text",
        false,
      ),
    )
  } else if (http.bodyUnavailable === true) {
    sections.push({
      title: `${title} (unavailable)`,
      text: "the body blob is missing from the log",
      tone: "warning",
      language: "text",
    })
  }

  return sections
}

/**
 * Structured sections for one record. The text is sanitized before it leaves
 * this module; the tone and language only describe how the renderers paint it.
 * JSON and key/value bodies are tokenized by the caller.
 */
export function sectionsFor(
  record: unknown,
  limit = PREVIEW_LIMIT,
  options: SectionsOptions = {},
): Section[] {
  const full = options.full === true
  const object = asObject(record)
  if (object === null) {
    return [withText("Record", String(record), limit, "warning", "text", full)]
  }

  const meta: string[] = []
  for (const key of ["at", "type", "kind", "sessionID", "agent"] as const) {
    if (typeof object[key] === "string") meta.push(`${key}: ${object[key] as string}`)
  }
  const model = asObject(object.model)
  if (model !== null) {
    meta.push(
      `model: ${modelLabel({
        providerID: typeof model.providerID === "string" ? model.providerID : undefined,
        id: typeof model.id === "string" ? model.id : undefined,
        variant: typeof model.variant === "string" ? model.variant : undefined,
      })}`,
    )
  }
  if (typeof object.url === "string") meta.push(`url: ${object.url}`)
  const http = asObject(object.http)
  if (http !== null) {
    const encoding = typeof http.bodyEncoding === "string" ? http.bodyEncoding : "unknown"
    const size = typeof http.bodyBytes === "number" ? `, ${formatBytes(http.bodyBytes)} on the wire` : ""
    meta.push(http.bodyUnavailable === true ? "http body: missing blob" : `http body: captured (${encoding}${size})`)
  }

  const sections: Section[] = [
    withText("Metadata", meta.join("\n") || "—", limit, "metadata", "key-value", full),
  ]

  if (object.type === "assembled") {
    const system = textOf(object.system)
    if (system !== null) {
      sections.push(textSection("System prompt", system, limit, "system", "text", full))
    }

    if (Array.isArray(object.messages)) {
      const total = typeof object.messageCount === "number" ? object.messageCount : object.messages.length
      const roles: string[] = []
      const roleCount = Math.min(object.messages.length, 40)
      for (let index = 0; index < roleCount; index += 1) {
        const role = asObject(object.messages[index])?.role
        if (typeof role === "string") roles.push(`${index + 1}. ${role}`)
      }
      const summary = [
        `messages: ${total}`,
        ...(object.messages.length < total ? [`previewed: ${object.messages.length}`] : []),
        ...roles,
      ]
      if (object.messages.length > 40) summary.push(`… ${object.messages.length - 40} more`)
      sections.push(withText("Messages", summary.join("\n"), limit, "messages", "text", full))
      sections.push(jsonSection("Messages (raw preview)", object.messages, limit, "messages", full))
    }

    if (Array.isArray(object.tools)) {
      const tools = object.tools.filter((tool): tool is string => typeof tool === "string")
      sections.push(withText(`Tools (${tools.length})`, tools.join(", ") || "none", limit, "tools", "text", full))
    }
    if (object.http !== undefined) {
      sections.push(...httpSections(object.http, limit, "HTTP request", full))
    } else if (options.httpEnabled === false) {
      sections.push({
        title: "HTTP body (not captured)",
        text:
          'HTTP body logging is disabled, so the provider bytes for this request are not in the store. ' +
          'Enable "Log HTTP bodies" in the Prompt logger settings and repeat the request to capture them.',
        tone: "warning",
        language: "text",
      })
    }
  } else if (object.type === "http") {
    sections.push(...httpSections(object, limit, "HTTP body", full))
  } else {
    sections.push(jsonSection("Record", record, limit, "metadata", full))
  }

  return sections
}
