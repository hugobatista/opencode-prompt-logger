import { describe, expect, test } from "bun:test"
import {
  MAX_SESSION_SCOPE,
  allSessions,
  changeSessionScope,
  clearSessions,
  emptySessionScope,
  isSelected,
  onlySession,
  parseScopeRestore,
  parseSessionScope,
  removeSession,
  scopeLabel,
  serializeSessionScope,
  sessionAllowed,
} from "../gui/lib/session-scope"

describe("session scope", () => {
  test("defaults to logging every session", () => {
    expect(parseSessionScope(undefined)).toEqual({ mode: "all", sessions: [], max: MAX_SESSION_SCOPE })
    expect(parseSessionScope(null)).toEqual({ mode: "all", sessions: [], max: MAX_SESSION_SCOPE })
    expect(parseSessionScope("x")).toEqual({ mode: "all", sessions: [], max: MAX_SESSION_SCOPE })
    expect(parseSessionScope([])).toEqual({ mode: "all", sessions: [], max: MAX_SESSION_SCOPE })
    expect(parseSessionScope({})).toEqual({ mode: "all", sessions: [], max: MAX_SESSION_SCOPE })
  })

  test("reads a stored selection defensively", () => {
    expect(parseSessionScope({ mode: "only", sessions: ["ses_1", "ses_2"] })).toEqual({
      mode: "only",
      sessions: ["ses_1", "ses_2"],
      max: MAX_SESSION_SCOPE,
    })
    expect(parseSessionScope({ mode: "only", sessions: [" ses_1 ", "ses_1", 3, "", "ses_2"] })).toEqual({
      mode: "only",
      sessions: ["ses_1", "ses_2"],
      max: MAX_SESSION_SCOPE,
    })
    expect(parseSessionScope({ mode: "nonsense", sessions: "x" })).toEqual({
      mode: "all",
      sessions: [],
      max: MAX_SESSION_SCOPE,
    })
  })

  test("bounds and deduplicates a stored list", () => {
    const stored = parseSessionScope({
      mode: "only",
      sessions: Array.from({ length: MAX_SESSION_SCOPE + 10 }, (_, index) => `ses_${index}`),
    })
    expect(stored.sessions).toHaveLength(MAX_SESSION_SCOPE)
    expect(stored.sessions[0]).toBe("ses_0")
    expect(stored.sessions.at(-1)).toBe(`ses_${MAX_SESSION_SCOPE - 1}`)
  })

  test("stores and restores the scope captured before an arm", () => {
    const all = emptySessionScope()
    const only = onlySession(all, "ses_1")

    expect(serializeSessionScope(only)).toEqual({ mode: "only", sessions: ["ses_1"] })
    expect(parseScopeRestore({ mode: "only", sessions: ["ses_1"] })).toEqual(only)
    expect(parseScopeRestore({ mode: "all", sessions: [] })).toEqual(all)
  })

  test("ignores a missing or malformed restore marker", () => {
    expect(parseScopeRestore(undefined)).toBeUndefined()
    expect(parseScopeRestore(null)).toBeUndefined()
    expect(parseScopeRestore("x")).toBeUndefined()
    expect(parseScopeRestore([])).toBeUndefined()
    expect(parseScopeRestore({})).toBeUndefined()
    expect(parseScopeRestore({ mode: "nonsense", sessions: [] })).toBeUndefined()
    expect(parseScopeRestore({ mode: "only", sessions: "ses_1" })).toBeUndefined()
  })

  test("separates what is written from what is selected", () => {
    const all = emptySessionScope()
    expect(sessionAllowed(all, "ses_1")).toBe(true)
    expect(isSelected(all, "ses_1")).toBe(false)

    const only = onlySession(all, "ses_1")
    expect(sessionAllowed(only, "ses_1")).toBe(true)
    expect(sessionAllowed(only, "ses_2")).toBe(false)
    expect(isSelected(only, "ses_1")).toBe(true)
    expect(isSelected(only, "ses_2")).toBe(false)
    expect(sessionAllowed(only, undefined)).toBe(false)
  })

  test("labels the states used by the viewers", () => {
    const all = emptySessionScope()
    expect(scopeLabel(all, true)).toBe("all sessions")
    expect(scopeLabel(all, false)).toBe("off")
    expect(scopeLabel(undefined, true)).toBe("unavailable")

    const only = onlySession(all, "ses_1")
    expect(scopeLabel(only, true)).toBe("1 session")
    expect(scopeLabel(only, true, "ses_1")).toBe("this session")
    expect(scopeLabel(only, true, "ses_2")).toBe("1 session")

    const paused = clearSessions(only)
    expect(scopeLabel(paused, true)).toBe("paused")

    const two = { mode: "only" as const, sessions: ["ses_1", "ses_2"], max: MAX_SESSION_SCOPE }
    expect(scopeLabel(two, true)).toBe("2 sessions")
  })

  test("only, disarm, clear and all are deliberate transitions", () => {
    const all = emptySessionScope()
    const only = onlySession(all, "ses_1")
    expect(only).toEqual({ mode: "only", sessions: ["ses_1"], max: MAX_SESSION_SCOPE })

    const disarmed = removeSession(only, "ses_1")
    expect(disarmed).toEqual({ mode: "only", sessions: [], max: MAX_SESSION_SCOPE })
    expect(sessionAllowed(disarmed, "ses_1")).toBe(false)

    const cleared = clearSessions(only)
    expect(cleared).toEqual({ mode: "only", sessions: [], max: MAX_SESSION_SCOPE })

    const restored = allSessions(cleared)
    expect(restored).toEqual({ mode: "all", sessions: [], max: MAX_SESSION_SCOPE })
    expect(sessionAllowed(restored, "ses_2")).toBe(true)
  })

  test("applies a validated change", () => {
    const all = emptySessionScope()
    const only = changeSessionScope(all, { action: "only", sessionID: " ses_1 " })
    expect(only).toEqual({ mode: "only", sessions: ["ses_1"], max: MAX_SESSION_SCOPE })

    expect(changeSessionScope(only, { action: "disarm", sessionID: "ses_1" })).toEqual({
      mode: "only",
      sessions: [],
      max: MAX_SESSION_SCOPE,
    })
    expect(changeSessionScope(only, { action: "clear" })).toEqual({
      mode: "only",
      sessions: [],
      max: MAX_SESSION_SCOPE,
    })
    expect(changeSessionScope(only, { mode: "all" })).toEqual({
      mode: "all",
      sessions: [],
      max: MAX_SESSION_SCOPE,
    })
    expect(changeSessionScope(only, { action: "only", sessionID: " " })).toEqual(only)
  })
})
