import { isEnabled, resolveDiskBudget, shouldLogHttp, type Options } from "./core"

export type SettingsOverrides = {
  readonly enabled?: boolean
  readonly http?: boolean
  readonly diskBudget?: false | number
  /** @deprecated Use `diskBudget`. Parsed for existing stored overrides. */
  readonly rotateBytes?: false | number
  readonly retentionMaxAgeDays?: number
  readonly retentionMaxSessions?: number
}

export type EffectiveSettings = {
  readonly enabled: boolean
  readonly http: boolean
  readonly diskBudget: number
  readonly retentionMaxAgeDays: number
  readonly retentionMaxSessions: number
}

export type SettingOrigin = "config" | "override"

export type SettingsView = {
  readonly enabled: { readonly value: boolean; readonly origin: SettingOrigin }
  readonly http: { readonly value: boolean; readonly origin: SettingOrigin }
  readonly diskBudget: { readonly value: number; readonly origin: SettingOrigin }
  readonly retentionMaxAgeDays: { readonly value: number; readonly origin: SettingOrigin }
  readonly retentionMaxSessions: { readonly value: number; readonly origin: SettingOrigin }
}

/** Runtime overrides live under this key. */
export const SETTINGS_KEY = "settings"
/** Older builds stored the same overrides under a versioned key. */
export const LEGACY_SETTINGS_KEY = "settings.v1"

/** An override must stay sane; the UI offers presets well below this. */
export const MAX_OVERRIDE_DISK_BUDGET = 8 * 1024 * 1024 * 1024
export const MAX_OVERRIDE_RETENTION_DAYS = 3650
export const MAX_OVERRIDE_RETENTION_SESSIONS = 10_000

function validDiskBudget(value: unknown): false | number | undefined {
  if (value === false) return false
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined
  return Math.min(MAX_OVERRIDE_DISK_BUDGET, Math.floor(value))
}

function validRetentionDays(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined
  return Math.min(MAX_OVERRIDE_RETENTION_DAYS, Math.floor(value))
}

function validRetentionSessions(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined
  return Math.min(MAX_OVERRIDE_RETENTION_SESSIONS, Math.floor(value))
}

function configuredRetentionDays(options: Options): number {
  const value = options.retention?.maxAgeDays
  if (value === undefined) return 30
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function configuredRetentionSessions(options: Options): number {
  const value = options.retention?.maxSessions
  if (value === undefined) return 200
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function budgetOf(value: false | number): number {
  return value === false ? 0 : Math.floor(value)
}

function overrideBudget(overrides: SettingsOverrides): false | number | undefined {
  return overrides.diskBudget !== undefined ? overrides.diskBudget : overrides.rotateBytes
}

/**
 * Read the stored overrides defensively. A value written by a newer version,
 * a manual edit or a corrupted store is ignored instead of breaking logging.
 * `rotateBytes` is the v1-era alias of `diskBudget`; it is mapped here so a
 * stored override survives the rename.
 */
export function parseOverrides(value: unknown): SettingsOverrides | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const overrides: { -readonly [K in keyof SettingsOverrides]: SettingsOverrides[K] } = {}
  if (typeof record.enabled === "boolean") overrides.enabled = record.enabled
  if (typeof record.http === "boolean") overrides.http = record.http
  const diskBudget = validDiskBudget(record.diskBudget) ?? validDiskBudget(record.rotateBytes)
  if (diskBudget !== undefined) overrides.diskBudget = diskBudget
  const retentionMaxAgeDays = validRetentionDays(record.retentionMaxAgeDays)
  if (retentionMaxAgeDays !== undefined) overrides.retentionMaxAgeDays = retentionMaxAgeDays
  const retentionMaxSessions = validRetentionSessions(record.retentionMaxSessions)
  if (retentionMaxSessions !== undefined) overrides.retentionMaxSessions = retentionMaxSessions
  return overrides
}

export function mergeSettings(options: Options, overrides: SettingsOverrides): EffectiveSettings {
  const budget = overrideBudget(overrides)
  return {
    enabled: overrides.enabled ?? isEnabled(options),
    http: overrides.http ?? shouldLogHttp(options),
    diskBudget: budget === undefined ? resolveDiskBudget(options) : budgetOf(budget),
    retentionMaxAgeDays: overrides.retentionMaxAgeDays ?? configuredRetentionDays(options),
    retentionMaxSessions: overrides.retentionMaxSessions ?? configuredRetentionSessions(options),
  }
}

export function settingsView(options: Options, overrides: SettingsOverrides): SettingsView {
  const budget = overrideBudget(overrides)
  return {
    enabled: {
      value: overrides.enabled ?? isEnabled(options),
      origin: overrides.enabled === undefined ? "config" : "override",
    },
    http: {
      value: overrides.http ?? shouldLogHttp(options),
      origin: overrides.http === undefined ? "config" : "override",
    },
    diskBudget: {
      value: budget === undefined ? resolveDiskBudget(options) : budgetOf(budget),
      origin: budget === undefined ? "config" : "override",
    },
    retentionMaxAgeDays: {
      value: overrides.retentionMaxAgeDays ?? configuredRetentionDays(options),
      origin: overrides.retentionMaxAgeDays === undefined ? "config" : "override",
    },
    retentionMaxSessions: {
      value: overrides.retentionMaxSessions ?? configuredRetentionSessions(options),
      origin: overrides.retentionMaxSessions === undefined ? "config" : "override",
    },
  }
}

/** Only the keys the user actually changed are persisted, under the new names. */
export function overridesForStorage(overrides: SettingsOverrides): Record<string, boolean | number> {
  const stored: Record<string, boolean | number> = {}
  if (overrides.enabled !== undefined) stored.enabled = overrides.enabled
  if (overrides.http !== undefined) stored.http = overrides.http
  const budget = overrides.diskBudget ?? overrides.rotateBytes
  if (budget !== undefined) stored.diskBudget = budget
  if (overrides.retentionMaxAgeDays !== undefined) stored.retentionMaxAgeDays = overrides.retentionMaxAgeDays
  if (overrides.retentionMaxSessions !== undefined) stored.retentionMaxSessions = overrides.retentionMaxSessions
  return stored
}
