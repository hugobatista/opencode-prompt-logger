import { isEnabled, resolveRotateBytes, shouldLogHttp, type Options } from "./core"

export type SettingsOverrides = {
  readonly enabled?: boolean
  readonly http?: boolean
  readonly rotateBytes?: false | number
}

export type EffectiveSettings = {
  readonly enabled: boolean
  readonly http: boolean
  readonly rotateBytes: number
}

export type SettingOrigin = "config" | "override"

export type SettingsView = {
  readonly enabled: { readonly value: boolean; readonly origin: SettingOrigin }
  readonly http: { readonly value: boolean; readonly origin: SettingOrigin }
  readonly rotateBytes: { readonly value: number; readonly origin: SettingOrigin }
}

export const SETTINGS_KEY = "settings.v1"

/** An override must stay sane; the UI offers presets well below this. */
export const MAX_OVERRIDE_ROTATE_BYTES = 8 * 1024 * 1024 * 1024

function validRotateBytes(value: unknown): false | number | undefined {
  if (value === false) return false
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined
  return Math.min(MAX_OVERRIDE_ROTATE_BYTES, Math.floor(value))
}

/**
 * Read the stored overrides defensively. A value written by a newer version,
 * a manual edit or a corrupted store is ignored instead of breaking logging.
 */
export function parseOverrides(value: unknown): SettingsOverrides | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const overrides: { enabled?: boolean; http?: boolean; rotateBytes?: false | number } = {}
  if (typeof record.enabled === "boolean") overrides.enabled = record.enabled
  if (typeof record.http === "boolean") overrides.http = record.http
  const rotateBytes = validRotateBytes(record.rotateBytes)
  if (rotateBytes !== undefined) overrides.rotateBytes = rotateBytes
  return overrides
}

export function mergeSettings(options: Options, overrides: SettingsOverrides): EffectiveSettings {
  return {
    enabled: overrides.enabled ?? isEnabled(options),
    http: overrides.http ?? shouldLogHttp(options),
    rotateBytes:
      overrides.rotateBytes === undefined
        ? resolveRotateBytes(options)
        : overrides.rotateBytes === false
          ? 0
          : Math.floor(overrides.rotateBytes),
  }
}

export function settingsView(options: Options, overrides: SettingsOverrides): SettingsView {
  return {
    enabled: {
      value: overrides.enabled ?? isEnabled(options),
      origin: overrides.enabled === undefined ? "config" : "override",
    },
    http: {
      value: overrides.http ?? shouldLogHttp(options),
      origin: overrides.http === undefined ? "config" : "override",
    },
    rotateBytes: {
      value:
        overrides.rotateBytes === undefined
          ? resolveRotateBytes(options)
          : overrides.rotateBytes === false
            ? 0
            : Math.floor(overrides.rotateBytes),
      origin: overrides.rotateBytes === undefined ? "config" : "override",
    },
  }
}

/** Only the keys the user actually changed are persisted. */
export function overridesForStorage(overrides: SettingsOverrides): Record<string, boolean | number> {
  const stored: Record<string, boolean | number> = {}
  if (overrides.enabled !== undefined) stored.enabled = overrides.enabled
  if (overrides.http !== undefined) stored.http = overrides.http
  if (overrides.rotateBytes !== undefined) stored.rotateBytes = overrides.rotateBytes
  return stored
}
