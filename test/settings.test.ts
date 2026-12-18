import { describe, expect, test } from "bun:test"
import {
  DEFAULT_SETTINGS,
  MAX_SETTINGS_DIRECTORY,
  MAX_SETTINGS_DISK_BUDGET,
  MAX_SETTINGS_RETENTION_SESSIONS,
  defaultSettings,
  isValidSettings,
  pickSettings,
  sanitizeSettings,
  settingsFromEnvelope,
} from "../gui/lib/settings"

describe("settings", () => {
  test("defaults are complete and every call returns a fresh copy", () => {
    expect(DEFAULT_SETTINGS).toEqual({
      enabled: true,
      capture: true,
      http: false,
      diskBudget: 256 * 1024 * 1024,
      retentionMaxAgeDays: 30,
      retentionMaxSessions: 200,
      directory: "",
      maintenance: true,
      debug: false,
    })
    const first = defaultSettings() as { enabled: boolean }
    first.enabled = false
    expect(defaultSettings().enabled).toBe(true)
  })

  test("migrates the old enabled flag to capture and turns the master on", () => {
    const settings = sanitizeSettings({ enabled: false })
    expect(settings.enabled).toBe(true)
    expect(settings.capture).toBe(false)
  })

  test("keeps the master and capture independent in the new shape", () => {
    const settings = sanitizeSettings({ enabled: false, capture: true })
    expect(settings.enabled).toBe(false)
    expect(settings.capture).toBe(true)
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
        maintenance: false,
      }),
    ).toEqual({
      enabled: true,
      capture: false,
      http: true,
      diskBudget: 1024,
      retentionMaxAgeDays: 0,
      retentionMaxSessions: 50,
      directory: "~/logs",
      maintenance: false,
      debug: false,
    })

    expect(
      sanitizeSettings({
        enabled: "yes",
        http: 1,
        diskBudget: -1,
        retentionMaxAgeDays: Number.NaN,
        retentionMaxSessions: -1,
        directory: 42,
        maintenance: 0,
      }),
    ).toEqual(DEFAULT_SETTINGS)
  })

  test("clamps and floors stored values to the same bounds as the RPC schema", () => {
    expect(sanitizeSettings({ debug: true }).debug).toBe(true)
    expect(sanitizeSettings({ debug: "yes" }).debug).toBe(false)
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
    expect(isValidSettings({ ...DEFAULT_SETTINGS, maintenance: 1 })).toBe(false)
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

  test("strips the computed retention policy before a write", () => {
    expect(
      pickSettings({
        ...DEFAULT_SETTINGS,
        retention: { maxTotalBytes: null, maxAgeDays: 30, maxSessions: null },
      } as never),
    ).toEqual(DEFAULT_SETTINGS)
  })
})
