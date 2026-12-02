import { describe, expect, test } from "bun:test"
import {
  MAX_OVERRIDE_ROTATE_BYTES,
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
      rotateBytes: 256 * 1024 * 1024,
      retentionMaxAgeDays: 30,
      retentionMaxSessions: 200,
    })
    expect(mergeSettings({ enabled: false, http: false, rotateBytes: 1024 }, { enabled: true })).toEqual({
      enabled: true,
      http: false,
      rotateBytes: 1024,
      retentionMaxAgeDays: 30,
      retentionMaxSessions: 200,
    })
    expect(mergeSettings({}, { rotateBytes: false })).toEqual({
      enabled: true,
      http: false,
      rotateBytes: 0,
      retentionMaxAgeDays: 30,
      retentionMaxSessions: 200,
    })
    expect(mergeSettings({ http: true }, {})).toMatchObject({ http: true })
    expect(mergeSettings({}, { http: true })).toMatchObject({ http: true })
    expect(mergeSettings({}, { rotateBytes: 4096.9 }).rotateBytes).toBe(4096)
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
      rotateBytes: { value: 256 * 1024 * 1024, origin: "config" },
      retentionMaxAgeDays: { value: 30, origin: "config" },
      retentionMaxSessions: { value: 200, origin: "config" },
    })
    expect(settingsView({}, { enabled: false, http: false, rotateBytes: 1024, retentionMaxAgeDays: 7 })).toEqual({
      enabled: { value: false, origin: "override" },
      http: { value: false, origin: "override" },
      rotateBytes: { value: 1024, origin: "override" },
      retentionMaxAgeDays: { value: 7, origin: "override" },
      retentionMaxSessions: { value: 200, origin: "config" },
    })
  })

  test("rejects malformed stored values", () => {
    expect(parseOverrides(null)).toBeNull()
    expect(parseOverrides("x")).toBeNull()
    expect(parseOverrides([])).toBeNull()
    expect(parseOverrides({})).toEqual({})
    expect(parseOverrides({ enabled: "yes", http: 1, rotateBytes: "big" })).toEqual({})
    expect(parseOverrides({ enabled: false, http: true, rotateBytes: false })).toEqual({
      enabled: false,
      http: true,
      rotateBytes: false,
    })
    expect(parseOverrides({ rotateBytes: -1 })).toEqual({})
    expect(parseOverrides({ rotateBytes: 1.9 })).toEqual({ rotateBytes: 1 })
    expect(parseOverrides({ rotateBytes: Number.MAX_SAFE_INTEGER })).toEqual({
      rotateBytes: MAX_OVERRIDE_ROTATE_BYTES,
    })
  })

  test("persists only the keys that were overridden", () => {
    expect(overridesForStorage({})).toEqual({})
    expect(overridesForStorage({ enabled: true, rotateBytes: false })).toEqual({ enabled: true, rotateBytes: false })
    expect(overridesForStorage({ retentionMaxAgeDays: 0, retentionMaxSessions: 50 })).toEqual({
      retentionMaxAgeDays: 0,
      retentionMaxSessions: 50,
    })
  })
})
