import { sanitizeTerminal } from "./log/sanitize"
import type { LogSummary, ModelRef } from "./log/types"

/** Shared by the TUI panel and the desktop panel. */
export const PANEL_NAME = "prompt-logger.log"

/** Lines rendered in one detail page. */
export const DETAIL_PAGE = 30

/** Bytes of one section shown before the user asks for more. */
export const PREVIEW_LIMIT = 16 * 1024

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
}

export type SectionsOptions = {
  /** False when HTTP body capture is disabled; adds an explanatory hint. */
  readonly httpEnabled?: boolean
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
  return entry.key ?? `v1:${entry.offset}`
}

/**
 * Merge a refreshed page into the rows already loaded. v1 pages are ordered by
 * file offset, so a newer index that starts behind the current one means the
 * file was rotated or truncated and the rows must be replaced. v2 pages are
 * ordered by cursor and deduplicated by key: refreshing keeps older pages
 * loaded while the newest requests are prepended.
 */
export function mergeSummaries(
  current: readonly LogSummary[],
  incoming: readonly LogSummary[],
  limit = 200,
): readonly LogSummary[] {
  if (incoming.length === 0) return current
  const paged = incoming[0]?.cursor !== undefined || current[0]?.cursor !== undefined
  if (!paged) {
    if (current.length === 0) return incoming
    const currentNewest = current[0]?.offset ?? -1
    const nextNewest = incoming[0]?.offset ?? -1
    if (currentNewest !== -1 && nextNewest !== -1 && nextNewest < currentNewest) return incoming
    const known = new Set(current.map((entry) => entry.offset))
    return [...incoming.filter((entry) => !known.has(entry.offset)), ...current].slice(0, limit)
  }

  const known = new Set(current.map(summaryKey))
  const fresh = incoming.filter((entry) => !known.has(summaryKey(entry)))
  const merged = [...fresh, ...current]
  merged.sort((left, right) => (right.cursor ?? "").localeCompare(left.cursor ?? ""))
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

function section(
  title: string,
  value: unknown,
  limit: number,
  tone: SectionTone,
  language?: SectionLanguage,
): Section | null {
  if (value === undefined || value === null) return null
  const isText = typeof value === "string"
  const text = isText ? value : JSON.stringify(value, null, 2)
  if (text === undefined) return null
  return {
    title: `${title} (${formatBytes(byteLength(text))})`,
    text: sanitizeTerminal(text, limit),
    tone,
    language: language ?? (isText ? "text" : "json"),
  }
}

/**
 * HTTP body metadata and content, shared by a v2 assembled request (whose
 * `http` field carries the provider body) and a standalone v1/v2 http record.
 * A binary body is never dumped as a giant base64 string; the viewer shows its
 * size and a bounded preview. The raw blob stays on disk.
 */
function httpSections(value: unknown, limit: number, title = "HTTP body"): Section[] {
  const http = asObject(value)
  if (http === null) return []

  const meta: string[] = []
  if (typeof http.url === "string") meta.push(`url: ${http.url}`)
  if (typeof http.bodyEncoding === "string") meta.push(`encoding: ${http.bodyEncoding}`)
  if (typeof http.contentType === "string") meta.push(`content-type: ${http.contentType}`)
  if (typeof http.bodyBytes === "number") meta.push(`wire bytes: ${formatBytes(http.bodyBytes)}`)
  if (typeof http.decodedBytes === "number") meta.push(`decoded bytes: ${formatBytes(http.decodedBytes)}`)
  if (http.bodyTruncated === true || http.truncated === true) meta.push("the body was capped while capturing")

  const sections: Section[] = []
  if (meta.length > 0) {
    sections.push({
      title: `${title} metadata`,
      text: sanitizeTerminal(meta.join("\n"), limit),
      tone: "http-meta",
      language: "key-value",
    })
  }

  if (typeof http.body === "string") {
    let pretty = http.body
    let language: SectionLanguage = "text"
    try {
      pretty = JSON.stringify(JSON.parse(http.body), null, 2)
      language = "json"
    } catch {
      // Not JSON: show the raw text, still capped and sanitized.
    }
    sections.push({
      title: `${title} (${formatBytes(byteLength(pretty))})`,
      text: sanitizeTerminal(pretty, limit),
      tone: "http-body",
      language,
    })
  } else if (typeof http.bodyBase64 === "string") {
    const preview = http.bodyBase64.slice(0, Math.min(2048, limit))
    const suffix = http.bodyBase64.length > preview.length ? "\n… [base64 preview truncated]" : ""
    sections.push({
      title: `${title} (binary)`,
      text: sanitizeTerminal(`binary body\n${preview}${suffix}`, limit),
      tone: "http-body",
      language: "text",
    })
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
  const object = asObject(record)
  if (object === null) {
    return [{ title: "Record", text: sanitizeTerminal(String(record), limit), tone: "warning", language: "text" }]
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
    { title: "Metadata", text: sanitizeTerminal(meta.join("\n") || "—", limit), tone: "metadata", language: "key-value" },
  ]

  if (object.type === "assembled") {
    const system = textOf(object.system)
    const systemSection = section("System prompt", system, limit, "system", "text")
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
      sections.push({
        title: "Messages",
        text: sanitizeTerminal(summary.join("\n"), limit),
        tone: "messages",
        language: "text",
      })
      const raw = section("Messages (raw preview)", object.messages, limit, "messages", "json")
      if (raw !== null) sections.push(raw)
    }

    if (Array.isArray(object.tools)) {
      const tools = object.tools.filter((tool): tool is string => typeof tool === "string")
      sections.push({
        title: `Tools (${tools.length})`,
        text: sanitizeTerminal(tools.join(", ") || "none", limit),
        tone: "tools",
        language: "text",
      })
    }
    if (object.http !== undefined) {
      sections.push(...httpSections(object.http, limit, "HTTP request"))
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
    sections.push(...httpSections(object, limit))
  } else {
    const raw = section("Record", record, limit, "metadata", "json")
    if (raw !== null) sections.push(raw)
  }

  return sections
}
