/** Default disk budget when no setting is configured: 256 MiB. */
export const DEFAULT_DISK_BUDGET = 256 * 1024 * 1024

/**
 * Every setting. The plugin's server storage is the only source of truth: the
 * configuration file registers the plugin, but it never carries settings.
 */
export type Settings = {
  /** Master switch: off hides the viewer and stops the plugin runtime. */
  readonly enabled: boolean
  /** Capture new prompts and model requests. */
  readonly capture: boolean
  readonly http: boolean
  /** Total store budget in bytes. Zero means no byte budget. */
  readonly diskBudget: number
  /** Remove sessions inactive for longer than this. Zero means unlimited. */
  readonly retentionMaxAgeDays: number
  /** Keep at most this many sessions. Zero means unlimited. */
  readonly retentionMaxSessions: number
  /** Store root. Empty means the platform default. */
  readonly directory: string
  /** Allow destructive actions from the viewer. */
  readonly maintenance: boolean
  /** Write `[prompt-logger]` diagnostic lines to the server log file. */
  readonly debug: boolean
}

/** Settings live under this key. */
export const SETTINGS_KEY = "settings"

/** A setting must stay sane; the UI offers presets well below these limits. */
export const MAX_SETTINGS_DISK_BUDGET = 8 * 1024 * 1024 * 1024
export const MAX_SETTINGS_RETENTION_DAYS = 3650
export const MAX_SETTINGS_RETENTION_SESSIONS = 10_000
export const MAX_SETTINGS_DIRECTORY = 4096

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  capture: true,
  http: false,
  diskBudget: DEFAULT_DISK_BUDGET,
  retentionMaxAgeDays: 30,
  retentionMaxSessions: 200,
  directory: "",
  maintenance: true,
  debug: false,
}

/** A fresh copy of the built-in settings, safe for an editor to mutate. */
export function defaultSettings(): Settings {
  return { ...DEFAULT_SETTINGS }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isBoundedInteger(value: unknown, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    Math.floor(value) === value &&
    value <= max
  )
}

function boundedInteger(value: unknown, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return fallback
  return Math.min(max, Math.floor(value))
}

function directoryValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  return value.trim().slice(0, MAX_SETTINGS_DIRECTORY)
}

function overlay(target: Settings, value: unknown): Settings {
  if (!isRecord(value)) return target
  const next: { -readonly [K in keyof Settings]: Settings[K] } = { ...target }
  // Before the master/capture split, `enabled` meant "capture". A stored
  // object without `capture` is the old shape: keep its logging choice and
  // turn the new master switch on.
  if (typeof value.capture === "boolean") {
    next.capture = value.capture
    if (typeof value.enabled === "boolean") next.enabled = value.enabled
  } else if (typeof value.enabled === "boolean") {
    next.capture = value.enabled
    next.enabled = true
  }
  if (typeof value.http === "boolean") next.http = value.http
  next.diskBudget = boundedInteger(value.diskBudget, MAX_SETTINGS_DISK_BUDGET, next.diskBudget)
  next.retentionMaxAgeDays = boundedInteger(
    value.retentionMaxAgeDays,
    MAX_SETTINGS_RETENTION_DAYS,
    next.retentionMaxAgeDays,
  )
  next.retentionMaxSessions = boundedInteger(
    value.retentionMaxSessions,
    MAX_SETTINGS_RETENTION_SESSIONS,
    next.retentionMaxSessions,
  )
  const directory = directoryValue(value.directory)
  if (directory !== undefined) next.directory = directory
  if (typeof value.maintenance === "boolean") next.maintenance = value.maintenance
  if (typeof value.debug === "boolean") next.debug = value.debug
  return next
}

/**
 * Read a stored value defensively. A value written by a newer version, a
 * manual edit or a corrupted store is replaced field by field with a default
 * instead of breaking logging.
 */
export function sanitizeSettings(value: unknown): Settings {
  return overlay(defaultSettings(), value)
}

/**
 * Strict validation for a user action. Unlike `sanitizeSettings`, a malformed
 * request fails loudly instead of being silently repaired.
 */
export function isValidSettings(value: unknown): value is Settings {
  if (!isRecord(value)) return false
  if (typeof value.enabled !== "boolean" || typeof value.capture !== "boolean" || typeof value.http !== "boolean") return false
  if (typeof value.maintenance !== "boolean") return false
  if (typeof value.debug !== "boolean") return false
  if (typeof value.directory !== "string" || value.directory.length > MAX_SETTINGS_DIRECTORY) return false
  return (
    isBoundedInteger(value.diskBudget, MAX_SETTINGS_DISK_BUDGET) &&
    isBoundedInteger(value.retentionMaxAgeDays, MAX_SETTINGS_RETENTION_DAYS) &&
    isBoundedInteger(value.retentionMaxSessions, MAX_SETTINGS_RETENTION_SESSIONS)
  )
}

/** Reads the `{ settings }` envelope used by the RPC methods and event. */
export function settingsFromEnvelope(value: unknown): Settings {
  return sanitizeSettings(isRecord(value) ? value.settings : undefined)
}

/**
 * Strip the computed `retention` policy that only exists in the status view
 * before writing a settings object back over the RPC.
 */
export function pickSettings(value: Settings): Settings {
  return {
    enabled: value.enabled,
    capture: value.capture,
    http: value.http,
    diskBudget: value.diskBudget,
    retentionMaxAgeDays: value.retentionMaxAgeDays,
    retentionMaxSessions: value.retentionMaxSessions,
    directory: value.directory,
    maintenance: value.maintenance,
    debug: value.debug,
  }
}
