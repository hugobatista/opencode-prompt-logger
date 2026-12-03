import { describe, expect, test } from "bun:test"
import {
  DEFAULT_SETTINGS,
  MAX_SETTINGS_DIRECTORY,
  MAX_SETTINGS_DISK_BUDGET,
  MAX_SETTINGS_RETENTION_SESSIONS,
  defaultSettings,
  hasSettingsShape,
  isValidSettings,
  pickSettings,
  sanitizeSettings,
  settingsFromEnvelope,
  settingsFromOptions,
} from "../src/settings"

describe("settings", () => {
  test("defaults are complete and every call returns a fresh copy", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      enabled: true,
      http: false,
      diskBudget: 256 * 1024 * 1024,
      retentionMaxAgeDays: 30,
      retentionMaxSessions: 200,
      directory: "",
    })
    const first = defaultSettings() as { enabled: boolean }
    first.enabled = false
    expect(defaultSettings().enabled).toBe(true)
  })

  test("sanitizes stored values field by field", () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS)
    expect(sanitizeSettings("x")).toEqual(DEFAULT_SETTINGS)
    expect(sanitizeSettings([])).toEqual(DEFAULT_SETTINGS)
    expect(
      sanitizeSettings({
        enabled: false,
        http: true,
        diskBudget: 1024,
        retentionMaxAgeDays: 0,
        retentionMaxSessions: 50,
        directory: "  ~/logs  ",
      }),
    ).toEqual({
      enabled: false,
      http: true,
      diskBudget: 1024,
      retentionMaxAgeDays: 0,
      retentionMaxSessions: 50,
      directory: "~/logs",
    })

    expect(
      sanitizeSettings({
        enabled: "yes",
        http: 1,
        diskBudget: -1,
        retentionMaxAgeDays: Number.NaN,
        retentionMaxSessions: -1,
        directory: 42,
      }),
    ).toEqual(DEFAULT_SETTINGS)
  })

  test("clamps and floors stored values to the same bounds as the RPC schema", () => {
    expect(sanitizeSettings({ diskBudget: Number.MAX_SAFE_INTEGER }).diskBudget).toBe(
      MAX_SETTINGS_DISK_BUDGET,
    )
    expect(sanitizeSettings({ diskBudget: 1024.9 }).diskBudget).toBe(1024)
    expect(sanitizeSettings({ retentionMaxSessions: 1.5 }).retentionMaxSessions).toBe(1)
    expect(
      sanitizeSettings({ directory: "x".repeat(MAX_SETTINGS_DIRECTORY + 10) }).directory.length,
    ).toBe(MAX_SETTINGS_DIRECTORY)
  })

  test("validates a user action strictly", () => {
    expect(isValidSettings(DEFAULT_SETTINGS)).toBe(true)
    expect(isValidSettings({ ...DEFAULT_SETTINGS, enabled: "yes" })).toBe(false)
    expect(isValidSettings({ ...DEFAULT_SETTINGS, diskBudget: -1 })).toBe(false)
    expect(isValidSettings({ ...DEFAULT_SETTINGS, diskBudget: 1.5 })).toBe(false)
    expect(isValidSettings({ ...DEFAULT_SETTINGS, retentionMaxSessions: MAX_SETTINGS_RETENTION_SESSIONS + 1 })).toBe(
      false,
    )
    expect(isValidSettings({ ...DEFAULT_SETTINGS, directory: 1 })).toBe(false)
    expect(
      isValidSettings({ ...DEFAULT_SETTINGS, directory: "x".repeat(MAX_SETTINGS_DIRECTORY + 1) }),
    ).toBe(false)
  })

  test("reads the settings envelope used by the RPC", () => {
    expect(settingsFromEnvelope(undefined)).toEqual(DEFAULT_SETTINGS)
    expect(settingsFromEnvelope({})).toEqual(DEFAULT_SETTINGS)
    expect(settingsFromEnvelope({ settings: { ...DEFAULT_SETTINGS, enabled: false } }).enabled).toBe(false)
  })

  test("distinguishes a complete stored object from partial legacy overrides", () => {
    expect(hasSettingsShape(DEFAULT_SETTINGS)).toBe(true)
    expect(hasSettingsShape({ ...DEFAULT_SETTINGS, diskBudget: -1 })).toBe(true)
    expect(hasSettingsShape({ enabled: true, http: false })).toBe(false)
    expect(hasSettingsShape(null)).toBe(false)
    expect(hasSettingsShape([])).toBe(false)
  })

  test("strips status-only fields before a write", () => {
    expect(
      pickSettings({
        ...DEFAULT_SETTINGS,
        maintenance: true,
        retention: { maxTotalBytes: null, maxAgeDays: 30, maxSessions: null },
      } as never),
    ).toEqual(DEFAULT_SETTINGS)
  })

  test("migrates the old configuration options", () => {
    expect(settingsFromOptions(undefined)).toEqual(DEFAULT_SETTINGS)
    expect(
      settingsFromOptions({
        enabled: false,
        http: true,
        diskBudget: 1024,
        retention: { maxAgeDays: 7, maxSessions: 50 },
        directory: "~/logs",
      }),
    ).toEqual({
      enabled: false,
      http: true,
      diskBudget: 1024,
      retentionMaxAgeDays: 7,
      retentionMaxSessions: 50,
      directory: "~/logs",
    })

    expect(settingsFromOptions({ rotateBytes: 2048 }).diskBudget).toBe(2048)
    expect(settingsFromOptions({ diskBudget: 1024, retention: { maxTotalBytes: 2048 } }).diskBudget).toBe(2048)
    expect(settingsFromOptions({ retention: { maxAgeDays: 0, maxSessions: 0 } })).toMatchObject({
      retentionMaxAgeDays: 0,
      retentionMaxSessions: 0,
    })
  })

  test("overlays the legacy v1 overrides on top of the configuration", () => {
    expect(
      settingsFromOptions(
        { enabled: false, http: false, diskBudget: 1024 },
        { enabled: true, http: true, diskBudget: false, retentionMaxAgeDays: 7 },
      ),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      enabled: true,
      http: true,
      diskBudget: 0,
      retentionMaxAgeDays: 7,
    })
  })
})
