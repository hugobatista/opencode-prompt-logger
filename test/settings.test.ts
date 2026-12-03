import { describe, expect, test } from "bun:test"
import {
  MAX_OVERRIDE_DISK_BUDGET,
  mergeSettings,
  overridesForStorage,
  parseOverrides,
  settingsView,
} from "../src/settings"

describe("settings", () => {
  test("merges configuration and overrides with override precedence", () => {
    expect(mergeSettings({}, {})).toEqual({
      enabled: true,
      http: false,
      diskBudget: 256 * 1024 * 1024,
      retentionMaxAgeDays: 30,
      retentionMaxSessions: 200,
    })
    expect(mergeSettings({ enabled: false, http: false, diskBudget: 1024 }, { enabled: true })).toEqual({
      enabled: true,
      http: false,
      diskBudget: 1024,
      retentionMaxAgeDays: 30,
      retentionMaxSessions: 200,
    })
    expect(mergeSettings({}, { diskBudget: false })).toEqual({
      enabled: true,
      http: false,
      diskBudget: 0,
      retentionMaxAgeDays: 30,
      retentionMaxSessions: 200,
    })
    expect(mergeSettings({ rotateBytes: 2048 }, {}).diskBudget).toBe(2048)
    expect(mergeSettings({}, { rotateBytes: false }).diskBudget).toBe(0)
    expect(mergeSettings({ http: true }, {})).toMatchObject({ http: true })
    expect(mergeSettings({}, { http: true })).toMatchObject({ http: true })
    expect(mergeSettings({}, { diskBudget: 4096.9 }).diskBudget).toBe(4096)
    expect(mergeSettings({ retention: { maxAgeDays: 7, maxSessions: 50 } }, {})).toMatchObject({
      retentionMaxAgeDays: 7,
      retentionMaxSessions: 50,
    })
    expect(mergeSettings({}, { retentionMaxAgeDays: 0, retentionMaxSessions: 0 })).toMatchObject({
      retentionMaxAgeDays: 0,
      retentionMaxSessions: 0,
    })
  })

  test("reports the value and where it came from", () => {
    expect(settingsView({}, {})).toEqual({
      enabled: { value: true, origin: "config" },
      http: { value: false, origin: "config" },
      diskBudget: { value: 256 * 1024 * 1024, origin: "config" },
      retentionMaxAgeDays: { value: 30, origin: "config" },
      retentionMaxSessions: { value: 200, origin: "config" },
    })
    expect(settingsView({}, { enabled: false, http: false, diskBudget: 1024, retentionMaxAgeDays: 7 })).toEqual({
      enabled: { value: false, origin: "override" },
      http: { value: false, origin: "override" },
      diskBudget: { value: 1024, origin: "override" },
      retentionMaxAgeDays: { value: 7, origin: "override" },
      retentionMaxSessions: { value: 200, origin: "config" },
    })
  })

  test("rejects malformed stored values", () => {
    expect(parseOverrides(null)).toBeNull()
    expect(parseOverrides("x")).toBeNull()
    expect(parseOverrides([])).toBeNull()
    expect(parseOverrides({})).toEqual({})
    expect(parseOverrides({ enabled: "yes", http: 1, diskBudget: "big" })).toEqual({})
    expect(parseOverrides({ enabled: false, http: true, diskBudget: false })).toEqual({
      enabled: false,
      http: true,
      diskBudget: false,
    })
    expect(parseOverrides({ rotateBytes: false })).toEqual({ diskBudget: false })
    expect(parseOverrides({ diskBudget: 512, rotateBytes: 1024 })).toEqual({ diskBudget: 512 })
    expect(parseOverrides({ diskBudget: -1 })).toEqual({})
    expect(parseOverrides({ diskBudget: 1.9 })).toEqual({ diskBudget: 1 })
    expect(parseOverrides({ diskBudget: Number.MAX_SAFE_INTEGER })).toEqual({
      diskBudget: MAX_OVERRIDE_DISK_BUDGET,
    })
  })

  test("persists only the keys that were overridden, under the new names", () => {
    expect(overridesForStorage({})).toEqual({})
    expect(overridesForStorage({ enabled: true, diskBudget: false })).toEqual({ enabled: true, diskBudget: false })
    expect(overridesForStorage({ rotateBytes: false })).toEqual({ diskBudget: false })
    expect(overridesForStorage({ retentionMaxAgeDays: 0, retentionMaxSessions: 50 })).toEqual({
      retentionMaxAgeDays: 0,
      retentionMaxSessions: 50,
    })
  })
})
