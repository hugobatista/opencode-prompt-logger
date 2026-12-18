import {
  splitKeyValueLine,
  tokenizeJson,
  type JsonTokenKind,
  type Section,
  type SectionTone,
} from "../gui/lib/view-model"

export type DetailToken = JsonTokenKind | "key" | "value"

export type DetailSegment = {
  readonly text: string
  readonly kind?: DetailToken
}

export type DetailLine = {
  readonly segments: readonly DetailSegment[]
  readonly tone?: SectionTone
  readonly bold?: boolean
}

function textLine(text: string, kind?: DetailToken): DetailLine {
  return { segments: [{ text, ...(kind === undefined ? {} : { kind }) }] }
}

function jsonLines(text: string): DetailLine[] {
  const lines: DetailLine[] = []
  let segments: DetailSegment[] = []
  const flush = (): void => {
    lines.push({ segments: segments.length === 0 ? [{ text: "" }] : segments })
    segments = []
  }

  for (const token of tokenizeJson(text)) {
    const parts = token.text.split("\n")
    for (let index = 0; index < parts.length; index += 1) {
      if (index > 0) flush()
      const part = parts[index] ?? ""
      if (part !== "") {
        segments.push({ text: part, ...(token.kind === "plain" ? {} : { kind: token.kind }) })
      }
    }
  }
  flush()
  return lines
}

function keyValueLines(text: string): DetailLine[] {
  return text.split("\n").map((line) => {
    const parts = splitKeyValueLine(line)
    if (parts === null) return textLine(line)
    return {
      segments: [
        { text: parts.key, kind: "key" },
        { text: ":", kind: "punctuation" },
        { text: parts.value, kind: "value" },
      ],
    }
  })
}

function bodyLines(section: Section): DetailLine[] {
  if (section.language === "json") return jsonLines(section.text)
  if (section.language === "key-value") return keyValueLines(section.text)
  return section.text.split("\n").map((line) => ({
    ...textLine(line),
    ...(section.tone === "warning" ? { tone: section.tone } : {}),
  }))
}

/**
 * Turn the shared detail sections into TUI rows. Section headers are bold and
 * toned; JSON and key/value bodies carry token kinds, and every other body line
 * stays plain text. The result is paged by line, exactly like the old strings.
 */
export function detailLinesForSections(sections: readonly Section[]): DetailLine[] {
  const lines: DetailLine[] = []
  for (const section of sections) {
    lines.push({
      segments: [{ text: `== ${section.title} ==` }],
      ...(section.tone === undefined ? {} : { tone: section.tone }),
      bold: true,
    })
    lines.push(...bodyLines(section))
    lines.push(textLine(""))
  }
  return lines
}
