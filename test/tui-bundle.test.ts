import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

/**
 * Evaluate the published TUI bundle the way the host does: a normal module
 * import. A fresh checkout has no `dist`; `bun run build` creates it and CI
 * builds before this test. A broken JSX transform fails here rather than in a
 * user's terminal.
 */
const bundle = join(import.meta.dir, "..", "dist", "tui.js")

if (existsSync(bundle)) {
  describe("the built TUI bundle", () => {
    test("exports a Plugin.define with an id and setup", async () => {
      const module = (await import(pathToFileURL(bundle).href)) as { default?: { id?: unknown; setup?: unknown } }
      expect(module.default).toBeDefined()
      expect(module.default?.id).toBe("prompt-logger.tui")
      expect(typeof module.default?.setup).toBe("function")
    })
  })
}
