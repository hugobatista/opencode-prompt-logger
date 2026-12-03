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

export function sanitizeTerminalInfo(input: string, limit = 64_000): SanitizedText {
  const parts: string[] = []
  let length = 0
  let truncated = false
  let i = 0

  const append = (value: string): void => {
    if (length >= limit) {
      truncated = true
      return
    }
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

    append(input[i] as string)
    i += 1
  }

  const text = parts.join("")
  if (truncated) return { text: `${text.slice(0, limit)}\n… [truncated]`, truncated: true }
  return { text, truncated: false }
}

export function sanitizeTerminal(input: string, limit = 64_000): string {
  return sanitizeTerminalInfo(input, limit).text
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
  if (code === 0x061c || code === 0x200e || code === 0x200f) return true
  if (code >= 0x202a && code <= 0x202e) return true
  if (code >= 0x2066 && code <= 0x2069) return true
  return false
}
