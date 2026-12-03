import { DEFAULT_DISK_BUDGET } from "./core"

/**
 * Every user-facing setting. The plugin's server storage is the single source
 * of truth: `opencode.json(c)` only seeds these values on the first run (see
 * `settingsFromOptions`) and is never consulted again.
 */
export type Settings = {
  readonly enabled: boolean
  readonly http: boolean
  /** Total store budget in bytes. Zero means no byte budget. */
  readonly diskBudget: number
  /** Remove sessions inactive for longer than this. Zero means unlimited. */
  readonly retentionMaxAgeDays: number
  /** Keep at most this many sessions. Zero means unlimited. */
  readonly retentionMaxSessions: number
  /** Store root. Empty means the platform default. */
  readonly directory: string
}

/** Runtime settings live under this key. */
export const SETTINGS_KEY = "settings"
/** Older builds stored partial overrides under a versioned key. */
export const LEGACY_SETTINGS_KEY = "settings.v1"

/** A setting must stay sane; the UI offers presets well below these limits. */
export const MAX_SETTINGS_DISK_BUDGET = 8 * 1024 * 1024 * 1024
export const MAX_SETTINGS_RETENTION_DAYS = 3650
export const MAX_SETTINGS_RETENTION_SESSIONS = 10_000
export const MAX_SETTINGS_DIRECTORY = 4096

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  http: false,
  diskBudget: DEFAULT_DISK_BUDGET,
  retentionMaxAgeDays: 30,
  retentionMaxSessions: 200,
  directory: "",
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

/** `false` and `0` both mean no byte budget; a negative or malformed value is ignored. */
function budgetValue(value: unknown): number | undefined {
  if (value === false) return 0
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined
  return Math.min(MAX_SETTINGS_DISK_BUDGET, Math.floor(value))
}

/** The old configuration treated a non-positive limit as unlimited. */
function retentionDaysValue(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined
  return value > 0 ? Math.min(MAX_SETTINGS_RETENTION_DAYS, Math.floor(value)) : 0
}

function retentionSessionsValue(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined
  return value > 0 ? Math.min(MAX_SETTINGS_RETENTION_SESSIONS, Math.floor(value)) : 0
}

function overlay(target: Settings, value: unknown): Settings {
  if (!isRecord(value)) return target
  const next: { -readonly [K in keyof Settings]: Settings[K] } = { ...target }
  if (typeof value.enabled === "boolean") next.enabled = value.enabled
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
 * True when a value has every field of a complete settings object, even if one
 * of them is malformed. Used to tell a migrated full object from the partial
 * overrides older builds wrote under the same key.
 */
export function hasSettingsShape(value: unknown): boolean {
  if (!isRecord(value)) return false
  return (
    "enabled" in value &&
    "http" in value &&
    "diskBudget" in value &&
    "retentionMaxAgeDays" in value &&
    "retentionMaxSessions" in value &&
    "directory" in value
  )
}

/**
 * Strict validation for a user action. Unlike `sanitizeSettings`, a malformed
 * request fails loudly instead of being silently repaired.
 */
export function isValidSettings(value: unknown): value is Settings {
  if (!isRecord(value)) return false
  if (typeof value.enabled !== "boolean" || typeof value.http !== "boolean") return false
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
 * Strip fields that only exist in the status view (`maintenance`, the computed
 * `retention` policy) before writing a settings object back over the RPC.
 */
export function pickSettings(value: Settings): Settings {
  return {
    enabled: value.enabled,
    http: value.http,
    diskBudget: value.diskBudget,
    retentionMaxAgeDays: value.retentionMaxAgeDays,
    retentionMaxSessions: value.retentionMaxSessions,
    directory: value.directory,
  }
}

/**
 * One-time migration from the old `opencode.json(c)` options plus the partial
 * overrides older builds stored under `settings` or `settings.v1`. The result
 * is written to storage on first run, so later changes only happen through the
 * settings page.
 */
export function settingsFromOptions(options: unknown, legacy?: unknown): Settings {
  const next: { -readonly [K in keyof Settings]: Settings[K] } = { ...defaultSettings() }
  if (isRecord(options)) {
    const retention = isRecord(options.retention) ? options.retention : undefined
    const budget =
      budgetValue(retention?.maxTotalBytes) ??
      budgetValue(options.diskBudget) ??
      budgetValue(options.rotateBytes)
    if (budget !== undefined) next.diskBudget = budget
    if (typeof options.enabled === "boolean") next.enabled = options.enabled
    if (typeof options.http === "boolean") next.http = options.http
    const days = retentionDaysValue(retention?.maxAgeDays)
    if (days !== undefined) next.retentionMaxAgeDays = days
    const sessions = retentionSessionsValue(retention?.maxSessions)
    if (sessions !== undefined) next.retentionMaxSessions = sessions
    const directory = directoryValue(options.directory)
    if (directory !== undefined) next.directory = directory
  }
  if (isRecord(legacy)) {
    if (typeof legacy.enabled === "boolean") next.enabled = legacy.enabled
    if (typeof legacy.http === "boolean") next.http = legacy.http
    const budget = budgetValue(legacy.diskBudget) ?? budgetValue(legacy.rotateBytes)
    if (budget !== undefined) next.diskBudget = budget
    const days = retentionDaysValue(legacy.retentionMaxAgeDays)
    if (days !== undefined) next.retentionMaxAgeDays = days
    const sessions = retentionSessionsValue(legacy.retentionMaxSessions)
    if (sessions !== undefined) next.retentionMaxSessions = sessions
  }
  return sanitizeSettings(next)
}
