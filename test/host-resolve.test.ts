import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Host } from "@opencode/plugin/host"

/**
 * Resolve the package exactly as the host does from a local checkout. This is
 * the check that catches a missing `./server` export: without it, the host
 * tries the bare package subpath first and stops before the `.` entry.
 */
const root = join(import.meta.dir, "..")
const built = existsSync(join(root, "dist", "index.js"))

describe("host entrypoints", () => {
  test.skipIf(!built)("resolve the server, TUI, RPC and Psychoscript GUI entries", () => {
    const entries = Host.resolve({ directory: root })
    expect(entries.server).toContain(join("dist", "index.js"))
    expect(entries.tui).toContain(join("dist", "tui.js"))
    expect(entries.rpc).toContain(join("dist", "rpc.js"))
    expect(entries.gui?.format).toBe("psychoscript")
    if (entries.gui?.format === "psychoscript") {
      expect(fileURLToPath(entries.gui.manifest)).toBe(join(root, "gui", "plugin.toml"))
    }
    expect(entries.guiError).toBeUndefined()
  })
})
