import { describe, expect, test } from "bun:test"
import { loggingIndicator, type LoggingState } from "../gui/lib/logging-indicator"
import { emptySessionScope, onlySession, type SessionScope } from "../gui/lib/session-scope"

const ALL: SessionScope = emptySessionScope()
const ONLY_THIS: SessionScope = onlySession(ALL, "ses_this")
const PAUSED: SessionScope = { mode: "only", sessions: [], max: 50 }

function state(enabled: boolean, scope: SessionScope | undefined): LoggingState {
  return { enabled, scope }
}

describe("loggingIndicator", () => {
  test("the master switch off wins over every scope", () => {
    expect(loggingIndicator({ ...state(false, ALL), sessionID: "ses_this" }).tone).toBe("off")
    expect(loggingIndicator({ ...state(false, ONLY_THIS), sessionID: "ses_this" }).tone).toBe("off")
    expect(loggingIndicator(state(false, undefined)).label).toBe("log: off")
  })

  test("a missing scope is unavailable, not a silent off", () => {
    const indicator = loggingIndicator(state(true, undefined))
    expect(indicator.tone).toBe("off")
    expect(indicator.label).toBe("log: unavailable")
    expect(indicator.detail).toContain("unavailable")
  })

  test("all sessions is recording from a session and from Home", () => {
    expect(loggingIndicator({ ...state(true, ALL), sessionID: "ses_this" })).toEqual({
      tone: "recording",
      label: "log: all",
      detail: "Recording all sessions",
    })
    expect(loggingIndicator(state(true, ALL)).label).toBe("log: all")
  })

  test("an empty limited scope is paused everywhere", () => {
    expect(loggingIndicator({ ...state(true, PAUSED), sessionID: "ses_this" }).tone).toBe("paused")
    expect(loggingIndicator(state(true, PAUSED)).tone).toBe("paused")
  })

  test("a selected session is recording", () => {
    const indicator = loggingIndicator({ ...state(true, ONLY_THIS), sessionID: "ses_this" })
    expect(indicator.tone).toBe("recording")
    expect(indicator.label).toBe("log: this")
  })

  test("a session outside the limited scope is paused", () => {
    const indicator = loggingIndicator({ ...state(true, ONLY_THIS), sessionID: "ses_other" })
    expect(indicator.tone).toBe("paused")
    expect(indicator.label).toBe("log: paused")
    expect(indicator.detail).toContain("paused for this session")
  })

  test("Home reports the selected session count", () => {
    const scope: SessionScope = { mode: "only", sessions: ["ses_a", "ses_b"], max: 50 }
    expect(loggingIndicator(state(true, scope))).toEqual({
      tone: "recording",
      label: "log: 2",
      detail: "Recording 2 sessions",
    })
  })

  test("Home uses the singular for one selected session", () => {
    expect(loggingIndicator(state(true, ONLY_THIS)).detail).toBe("Recording 1 session")
  })
})
