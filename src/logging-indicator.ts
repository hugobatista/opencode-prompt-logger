import { isSelected, type SessionScope } from "./session-scope"

/** The effective logging state a viewer knows about. */
export type LoggingState = {
  readonly enabled: boolean
  readonly scope: SessionScope | undefined
}

export type LoggingIndicatorTone = "recording" | "paused" | "off"

/**
 * A short, viewer-independent description of the logging state.
 *
 * The TUI renders `label` in its footer; the desktop uses `detail` in a
 * tooltip and the tone to pick an icon. Keeping the decision here means the
 * two clients cannot disagree about what "paused" means.
 */
export type LoggingIndicator = {
  readonly tone: LoggingIndicatorTone
  /** Compact label for a status bar, e.g. `log: all`. */
  readonly label: string
  /** Full sentence for a tooltip or accessible name. */
  readonly detail: string
}

/**
 * Resolve the state for one session, or for Home when `sessionID` is omitted.
 *
 * `enabled` is the capture switch. When it is on, a limited scope can still
 * exclude this session: that is `paused`, not `off`, and the distinction is
 * the reason the indicator exists.
 */
export function loggingIndicator(
  state: LoggingState & { readonly sessionID?: string },
): LoggingIndicator {
  if (!state.enabled) {
    return { tone: "off", label: "log: off", detail: "Logging is off" }
  }

  const scope = state.scope
  if (scope === undefined) {
    return { tone: "off", label: "log: unavailable", detail: "Prompt logger status is unavailable" }
  }

  if (scope.mode === "all") {
    return { tone: "recording", label: "log: all", detail: "Recording all sessions" }
  }

  const sessionID = state.sessionID
  if (sessionID !== undefined) {
    if (isSelected(scope, sessionID)) {
      return { tone: "recording", label: "log: this", detail: "Recording this session only" }
    }
    return {
      tone: "paused",
      label: "log: paused",
      detail: "Logging is on, but paused for this session",
    }
  }

  const count = scope.sessions.length
  if (count === 0) {
    return { tone: "paused", label: "log: paused", detail: "Logging is paused: no session is selected" }
  }
  return {
    tone: "recording",
    label: `log: ${count}`,
    detail: count === 1 ? "Recording 1 session" : `Recording ${count} sessions`,
  }
}
