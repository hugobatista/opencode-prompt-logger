import { sanitizeTerminal, sanitizeTerminalInfo } from "./log/sanitize"
import { MAX_FULL_RECORD_BYTES } from "./log/limits"
import type { LogSummary, ModelRef } from "./log/types"

/** Shared by the TUI panel and the desktop panel. */
export const PANEL_NAME = "prompt-logger.log"

/** Lines rendered in one detail page. */
export const DETAIL_PAGE = 30

/** Characters of one section shown before the user asks for more. */
export const PREVIEW_LIMIT = 16 * 1024

/**
 * Upper bound for a section that the viewer expanded. It matches the full-read
 * budget, so a section of a completely loaded request can be revealed without
 * a second hidden cap.
 */
const FULL_SECTION_LIMIT = MAX_FULL_RECORD_BYTES

/**
 * Pretty-printing a compact JSON value can expand it by orders of magnitude
 * (indentation at every depth). Sections and HTTP bodies get separate budgets:
 * a raw message preview is worth formatting, while a pathological body is not.
 */
const SECTION_PRETTY_SOURCE_CHARS = 4 * 1024 * 1024
const SECTION_PRETTY_OUTPUT_CHARS = 8 * 1024 * 1024
const BODY_PRETTY_SOURCE_CHARS = 256 * 1024
const BODY_PRETTY_OUTPUT_CHARS = 1024 * 1024

export type SectionTone =
  | "metadata"
  | "system"
  | "messages"
  | "tools"
  | "http-meta"
  | "http-body"
  | "warning"

export type SectionLanguage = "text" | "json" | "key-value"

export type Section = {
  readonly title: string
  readonly text: string
  readonly tone?: SectionTone
  readonly language?: SectionLanguage
  /** True when `text` is a prefix; `expand` recomputes the rest on demand. */
  readonly truncated?: boolean
  /** Computes the expanded text on first use; only present when requested. */
  readonly expand?: () => string
}

export type SectionsOptions = {
  /** False when HTTP body capture is disabled; adds an explanatory hint. */
  readonly httpEnabled?: boolean
  /**
   * Make truncated sections expandable. The expanded text is not built until
   * the viewer calls `expand`, so a large request does not pay for it on open.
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


const encoder = new TextEncoder()

function byteLength(text: string): number {
  return encoder.encode(text).length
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
  const expand =
    full && preview.truncated ? () => sanitizeTerminalInfo(text, FULL_SECTION_LIMIT).text : undefined
  return {
    title,
    text: preview.text,
    tone,
    language,
    ...(preview.truncated ? { truncated: true } : {}),
    ...(expand === undefined ? {} : { expand }),
  }
}

function prettyJson(
  value: unknown,
  sourceLimit: number,
  outputLimit: number,
): { readonly text: string; readonly pretty: boolean } {
  const compact = JSON.stringify(value) ?? "null"
  if (compact.length > sourceLimit) return { text: compact, pretty: false }
  const pretty = JSON.stringify(value, null, 2) ?? compact
  return pretty.length <= outputLimit ? { text: pretty, pretty: true } : { text: compact, pretty: false }
}

function jsonText(value: unknown): string {
  return prettyJson(value, SECTION_PRETTY_SOURCE_CHARS, SECTION_PRETTY_OUTPUT_CHARS).text
}

function section(
  title: string,
  value: unknown,
  limit: number,
  tone: SectionTone,
  language?: SectionLanguage,
  full = false,
): Section | null {
  if (value === undefined || value === null) return null
  const isText = typeof value === "string"
  const text = isText ? value : jsonText(value)
  if (text === undefined) return null
  return withText(
    `${title} (${formatBytes(byteLength(text))})`,
    text,
    limit,
    tone,
    language ?? (isText ? "text" : "json"),
    full,
  )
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
    let pretty = http.body
    let language: SectionLanguage = "text"
    if (http.body.length <= BODY_PRETTY_SOURCE_CHARS) {
      try {
        const formatted = prettyJson(JSON.parse(http.body), BODY_PRETTY_SOURCE_CHARS, BODY_PRETTY_OUTPUT_CHARS)
        pretty = formatted.text
        language = "json"
      } catch {
        // Not JSON: show the raw text, still capped and sanitized.
      }
    }
    sections.push(
      withText(`${title} (${formatBytes(byteLength(pretty))})`, pretty, limit, "http-body", language, full),
    )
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
 * Expand every section that carries an `expand` callback. The desktop
 * "Load complete entry" uses this so the 16 KB previews are replaced as soon
 * as the full request has arrived.
 */
export function expandAllSections(
  sections: readonly Section[],
): { readonly expanded: ReadonlySet<number>; readonly texts: Record<number, string> } {
  const expanded = new Set<number>()
  const texts: Record<number, string> = {}
  sections.forEach((section, index) => {
    if (section.expand === undefined) return
    expanded.add(index)
    texts[index] = section.expand()
  })
  return { expanded, texts }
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
    const systemSection = section("System prompt", system, limit, "system", "text", full)
    if (systemSection !== null) sections.push(systemSection)

    if (Array.isArray(object.messages)) {
      const total = typeof object.messageCount === "number" ? object.messageCount : object.messages.length
      const roles = object.messages
        .map((message) => asObject(message)?.role)
        .filter((role): role is string => typeof role === "string")
      const summary = [
        `messages: ${total}`,
        ...(object.messages.length < total ? [`previewed: ${object.messages.length}`] : []),
        ...roles.slice(0, 40).map((role, index) => `${index + 1}. ${role}`),
      ]
      if (object.messages.length > 40) summary.push(`… ${object.messages.length - 40} more`)
      sections.push(withText("Messages", summary.join("\n"), limit, "messages", "text", full))
      const raw = section("Messages (raw preview)", object.messages, limit, "messages", "json", full)
      if (raw !== null) sections.push(raw)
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
    const raw = section("Record", record, limit, "metadata", "json", full)
    if (raw !== null) sections.push(raw)
  }

  return sections
}
