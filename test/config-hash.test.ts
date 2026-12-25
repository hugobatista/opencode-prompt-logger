import { describe, expect, test } from "bun:test"
import { configResolvedHash, mergeDebugConfigLayers } from "../server/config-hash"

describe("config hash", () => {
  test("mergeDebugConfigLayers merges document info blocks", () => {
    const merged = mergeDebugConfigLayers([
      { info: { model: "local/a" } },
      { info: { model: "local/main", plugins: ["x"] } },
    ])
    expect(merged.model).toBe("local/main")
    expect(merged.plugins).toEqual(["x"])
  })

  test("configResolvedHash is 64 hex chars", () => {
    const hash = configResolvedHash({ model: "local/main" }, "/tmp/ws", ["compaction.auto"])
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })
})