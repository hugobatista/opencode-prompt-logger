/**
 * Untrusted log content is rendered as plain text. Prompts and tool output can
 * contain terminal control sequences: an escape sequence could clear the TUI,
 * move the cursor, spoof a prompt, or set the window title. The viewer strips
 * them before rendering, and caps the result so one record cannot freeze the
 * layout.
 *
 * The raw record is never modified; this is a display-only transformation.
 */
export type SanitizedText = {
  readonly text: string
  /** True when `limit` cut the input; the text carries a visible marker. */
  readonly truncated: boolean
}

export type SanitizedChunk = {
  readonly text: string
  readonly done: boolean
}

export type SanitizedReader = {
  next(limit?: number): SanitizedChunk
}

/** Default characters processed by one `SanitizedReader.next` call. */
export const SANITIZE_CHUNK_CHARS = 64 * 1024

export function sanitizeTerminalInfo(input: string, limit = 64_000): SanitizedText {
  const parts: string[] = []
  let length = 0
  let truncated = false
  let i = 0

  const append = (value: string): void => {
    if (value === "") return
    parts.push(value)
    length += value.length
  }

  while (i < input.length) {
    if (length >= limit) {
      truncated = true
      break
    }

    const code = input.charCodeAt(i)

    if (code === 0x1b) {
      i = skipEscape(input, i)
      continue
    }
    if (code === 0x0d) {
      append("\n")
      i += input.charCodeAt(i + 1) === 0x0a ? 2 : 1
      continue
    }
    if (code === 0x0a || code === 0x09) {
      append(input[i] as string)
      i += 1
      continue
    }
    // C0 controls, DEL and C1 controls have no place in a plain text view.
    if (code < 0x20 || code === 0x7f) {
      i += 1
      continue
    }
    if (code >= 0x80 && code <= 0x9f) {
      i += 1
      continue
    }
    if (isBidiControl(code)) {
      i += 1
      continue
    }

    // Keep surrogate pairs together: a lone half would render as a
    // replacement character and corrupt emoji.
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      if (length + 2 > limit) {
        truncated = true
        break
      }
      append(input.slice(i, i + 2))
      i += 2
      continue
    }

    // Copy a whole run of ordinary characters at once. Pushing one-character
    // strings through the interpreter is needlessly expensive on large logs.
    // Stop scanning at the remaining output budget: a huge plain string must
    // not be walked to its end just to display a 16 KB preview.
    const remaining = limit - length
    let end = i + 1
    while (end < input.length && end - i < remaining && fromSafeRange(input.charCodeAt(end))) end += 1
    const take = Math.min(end - i, remaining)
    if (take <= 0) {
      truncated = true
      break
    }
    append(input.slice(i, i + take))
    i += take
    if (i < end) {
      truncated = true
      break
    }
  }

  if (i < input.length) truncated = true
  const text = parts.join("")
  if (truncated) return { text: `${text.slice(0, limit)}\n… [truncated]`, truncated: true }
  return { text, truncated: false }
}

export function sanitizeTerminal(input: string, limit = 64_000): string {
  return sanitizeTerminalInfo(input, limit).text
}

/**
 * Stateful sanitizer for expanded GUI sections. Each `next` call scans at most
 * `limit` input characters, so a multi-megabyte section stays inside the
 * Psychoscript slice budget instead of being sanitized in one synchronous run.
 */
export function createSanitizedReader(input: string, defaultLimit = SANITIZE_CHUNK_CHARS): SanitizedReader {
  let position = 0

  return {
    next(limit = defaultLimit): SanitizedChunk {
      if (position >= input.length) return { text: "", done: true }
      const budget = Math.max(1, Math.floor(limit))
      const parts: string[] = []
      let length = 0
      let scanned = 0

      const append = (value: string): void => {
        if (value === "") return
        parts.push(value)
        length += value.length
      }

      while (position < input.length && length < budget && scanned < budget) {
        const code = input.charCodeAt(position)

        if (code === 0x1b) {
          const next = skipEscape(input, position)
          scanned += Math.max(1, next - position)
          position = next
          continue
        }
        if (code === 0x0d) {
          append("\n")
          position += input.charCodeAt(position + 1) === 0x0a ? 2 : 1
          scanned += 1
          continue
        }
        if (code === 0x0a || code === 0x09) {
          append(input[position] as string)
          position += 1
          scanned += 1
          continue
        }
        if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f) || isBidiControl(code)) {
          position += 1
          scanned += 1
          continue
        }
        if (code >= 0xd800 && code <= 0xdbff && position + 1 < input.length) {
          if (length + 2 > budget) break
          append(input.slice(position, position + 2))
          position += 2
          scanned += 1
          continue
        }

        let end = position + 1
        while (end < input.length && fromSafeRange(input.charCodeAt(end))) end += 1
        const room = Math.min(budget - length, budget - scanned)
        if (room <= 0) break
        const take = Math.min(end - position, room)
        append(input.slice(position, position + take))
        position += take
        scanned += take
      }

      return { text: parts.join(""), done: position >= input.length }
    },
  }
}

function fromSafeRange(code: number): boolean {
  return !(
    code === 0x1b ||
    code === 0x0d ||
    code === 0x0a ||
    code === 0x09 ||
    code < 0x20 ||
    code === 0x7f ||
    (code >= 0x80 && code <= 0x9f) ||
    isBidiControl(code) ||
    (code >= 0xd800 && code <= 0xdbff)
  )
}

/** Skip one escape sequence and return the position after it. */
function skipEscape(input: string, start: number): number {
  const next = input[start + 1]
  if (next === undefined) return start + 1

  // CSI: ESC [ ... final byte in 0x40-0x7e.
  if (next === "[") {
    let i = start + 2
    while (i < input.length) {
      const code = input.charCodeAt(i)
      i += 1
      if (code >= 0x40 && code <= 0x7e) break
    }
    return i
  }

  // OSC: ESC ] ... BEL or ST. DCS/SOS/PM/APC: ESC P/X/^/_ ... ST.
  if (next === "]" || next === "P" || next === "X" || next === "^" || next === "_") {
    let i = start + 2
    while (i < input.length) {
      const code = input.charCodeAt(i)
      if (code === 0x07) return i + 1
      if (code === 0x1b && input[i + 1] === "\\") return i + 2
      i += 1
    }
    return i
  }

  // Two-byte escape such as ESC 7, ESC 8, ESC =, ESC >.
  return start + 2
}

function isBidiControl(code: number): boolean {
  return (
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  )
}
