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
    expect(mergeSettings({}, {})).toEqual({ enabled: true, http: true, rotateBytes: 256 * 1024 * 1024 })
    expect(mergeSettings({ enabled: false, http: false, rotateBytes: 1024 }, { enabled: true })).toEqual({
      enabled: true,
      http: false,
      rotateBytes: 1024,
    })
    expect(mergeSettings({}, { rotateBytes: false })).toEqual({
      enabled: true,
      http: true,
      rotateBytes: 0,
    })
    expect(mergeSettings({}, { rotateBytes: 4096.9 }).rotateBytes).toBe(4096)
  })

  test("reports the value and where it came from", () => {
    expect(settingsView({}, {})).toEqual({
      enabled: { value: true, origin: "config" },
      http: { value: true, origin: "config" },
      rotateBytes: { value: 256 * 1024 * 1024, origin: "config" },
    })
    expect(settingsView({}, { enabled: false, http: false, rotateBytes: 1024 })).toEqual({
      enabled: { value: false, origin: "override" },
      http: { value: false, origin: "override" },
      rotateBytes: { value: 1024, origin: "override" },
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
  })
})
