/**
 * Session-scoped logging. `enabled` stays the capture switch; this scope only
 * decides which sessions are written while it is on.
 *
 * The scope is runtime state, persisted in the plugin's server storage next to
 * the settings. `mode: "all"` keeps the historical behaviour.
 * `mode: "only"` writes the listed sessions and nothing else; an empty list is
 * a deliberate pause, not a fallback to every session.
 */
export type SessionMode = "all" | "only"

export type SessionScope = {
  readonly mode: SessionMode
  readonly sessions: readonly string[]
  readonly max: number
}

/**
 * A validated transition request. `mode` and `action` are mutually exclusive:
 * a mode switches the whole scope, an action changes the selected session.
 */
export type SessionScopeChange = {
  /** Switch every session back on, or keep the current selection limited. */
  readonly mode?: SessionMode
  /**
   * `only` records exactly this session and pauses the others; `disarm` drops
   * this session from the selection (the scope stays limited); `clear` drops
   * every selection and pauses logging.
   */
  readonly action?: "only" | "disarm" | "clear"
  readonly sessionID?: string
}

/** Runtime key. The settings key is "settings"; this is the same kind of state. */
export const SESSION_SCOPE_KEY = "sessionScope"

/**
 * Internal marker written when "Log only this session" turns the capture switch
 * on. While it exists, disarming the last selected session restores the scope
 * it captured and turns logging back off instead of leaving the capture switch
 * on with a paused scope.
 */
export const SESSION_SCOPE_RESTORE_KEY = "sessionScopeRestore"

/** A bounded allowlist keeps stale session IDs from accumulating forever. */
export const MAX_SESSION_SCOPE = 50

export function emptySessionScope(): SessionScope {
  return { mode: "all", sessions: [], max: MAX_SESSION_SCOPE }
}

/**
 * Read a stored scope defensively. A value written by a newer version, a
 * manual edit or a corrupted store falls back to the default (all sessions)
 * instead of breaking logging. Session IDs are bounded and deduplicated.
 */
export function parseSessionScope(value: unknown): SessionScope {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return emptySessionScope()
  }
  const record = value as Record<string, unknown>
  const sessions: string[] = []
  const seen = new Set<string>()
  if (Array.isArray(record.sessions)) {
    for (const entry of record.sessions) {
      if (typeof entry !== "string") continue
      const sessionID = entry.trim()
      if (sessionID === "" || sessionID.length > 200 || seen.has(sessionID)) continue
      seen.add(sessionID)
      sessions.push(sessionID)
      if (sessions.length >= MAX_SESSION_SCOPE) break
    }
  }
  return {
    mode: record.mode === "only" ? "only" : "all",
    sessions,
    max: MAX_SESSION_SCOPE,
  }
}

/** The stored form of a scope. `max` is derived on read, so it is not persisted. */
export function serializeSessionScope(scope: SessionScope): { mode: SessionMode; sessions: string[] } {
  return { mode: scope.mode, sessions: [...scope.sessions] }
}

/**
 * Read the restore marker defensively. A missing or corrupted marker is
 * treated as absent: restoring the wrong state is worse than leaving the
 * current one.
 */
export function parseScopeRestore(value: unknown): SessionScope | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (record.mode !== "all" && record.mode !== "only") return undefined
  if (!Array.isArray(record.sessions)) return undefined
  return parseSessionScope(record)
}

/**
 * What the hook gate asks: is this session written at all? Unlike
 * `isSelected`, a session in `mode: "all"` is allowed even though it is not in
 * the list.
 */
export function sessionAllowed(scope: SessionScope, sessionID: string | undefined): boolean {
  if (sessionID === undefined || sessionID === "") return false
  return scope.mode === "all" || scope.sessions.includes(sessionID)
}

/** Whether the user explicitly selected this session in the limited scope. */
export function isSelected(scope: SessionScope | undefined, sessionID: string | undefined): boolean {
  if (scope === undefined || scope.mode !== "only" || sessionID === undefined) return false
  return scope.sessions.includes(sessionID)
}

/** Short label shared by the TUI header, the desktop subtitle and toasts. */
export function scopeLabel(scope: SessionScope | undefined, enabled: boolean, sessionID?: string): string {
  if (!enabled) return "off"
  if (scope === undefined) return "unavailable"
  if (scope.mode === "all") return "all sessions"
  if (scope.sessions.length === 0) return "paused"
  if (sessionID !== undefined && isSelected(scope, sessionID)) return "this session"
  return scope.sessions.length === 1 ? "1 session" : `${scope.sessions.length} sessions`
}

/** "Log only this session": an exclusive selection. */
export function onlySession(scope: SessionScope, sessionID: string): SessionScope {
  return { mode: "only", sessions: [sessionID], max: scope.max }
}

/** Remove one selected session; the scope stays limited, possibly paused. */
export function removeSession(scope: SessionScope, sessionID: string): SessionScope {
  return {
    mode: scope.mode,
    sessions: scope.sessions.filter((entry) => entry !== sessionID),
    max: scope.max,
  }
}

/** Keep the limited scope but select nothing: logging is paused. */
export function clearSessions(scope: SessionScope): SessionScope {
  return { mode: "only", sessions: [], max: scope.max }
}

/** Back to the historical behaviour: every session is written. */
export function allSessions(scope: SessionScope): SessionScope {
  return { mode: "all", sessions: [], max: scope.max }
}

/**
 * Apply a validated change. The handler rejects unknown or incomplete
 * requests first; an empty ID here is a defensive no-op, never a selection
 * with an empty string.
 */
export function changeSessionScope(scope: SessionScope, change: SessionScopeChange): SessionScope {
  const sessionID = change.sessionID?.trim() ?? ""
  if (change.action === "only") return sessionID === "" ? scope : onlySession(scope, sessionID)
  if (change.action === "disarm") return sessionID === "" ? scope : removeSession(scope, sessionID)
  if (change.action === "clear") return clearSessions(scope)
  if (change.mode === "all") return allSessions(scope)
  return { ...scope, mode: "only" }
}
