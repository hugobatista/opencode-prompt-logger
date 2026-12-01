import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

/**
 * Evaluate the published desktop bundle the way the app does: one CommonJS
 * function whose `require` is the app's shared-module map. This catches a
 * bundle that builds but fails at startup (a module-scope DOM call, a missing
 * shared module, a broken `Plugin.define`) before a Desktop window sees it.
 *
 * A fresh checkout has no `dist`; `bun run build` creates it and CI builds
 * before the test suite.
 */
const root = join(import.meta.dir, "..")
const bundlePath = join(root, "dist", "gui-experimental.cjs")

if (existsSync(bundlePath)) {
  describe("the built Desktop bundle", () => {
    beforeAll(async () => {
      GlobalRegistrator.register()
      // Bun resolves `solid-js/web` to the server build, which throws from
      // `template()`. The Desktop window uses the client build.
      const web = await import(pathToFileURL(join(root, "node_modules", "solid-js", "web", "dist", "web.js")).href)
      mock.module("solid-js/web", () => web)
    })

    afterAll(() => {
      GlobalRegistrator.unregister()
    })

    test("evaluates to a Plugin.define with a setup", async () => {
      const code = readFileSync(bundlePath, "utf8")
      const modules: Record<string, unknown> = {
        "solid-js": await import("solid-js"),
        "solid-js/web": await import("solid-js/web"),
        "@opencode/plugin/gui": await import("@opencode/plugin/gui"),
        "@opencode/plugin/rpc": await import("@opencode/plugin/rpc"),
      }
      const module = { exports: {} as Record<string, unknown> }
      new Function("require", "module", "exports", code)(
        (name: string) => {
          if (!(name in modules)) throw new Error(`the GUI bundle requires an unexpected module: ${name}`)
          return modules[name]
        },
        module,
        module.exports,
      )
      const plugin = module.exports.default as { setup?: (ctx: unknown) => void } | undefined
      expect(plugin).toBeDefined()
      expect(typeof plugin?.setup).toBe("function")

      const contributions: Array<{ kind: unknown; item: unknown }> = []
      const ctx = {
        add: (kind: unknown, item: unknown) => {
          contributions.push({ kind, item })
          return () => {}
        },
        sessions: { current: () => undefined },
        layout: { open: () => {}, settings: () => {} },
        toast: { show: () => {} },
      }
      plugin?.setup?.(ctx)
      expect(contributions).toHaveLength(7)

      const items = contributions.map((entry) =>
        typeof entry.item === "function" ? (entry.item as () => Record<string, unknown>)() : (entry.item as Record<string, unknown>),
      )
      const panel = items.find((item) => item.region === "side") as
        | { list: (input: { open: string[] }) => unknown[] }
        | undefined
      expect(panel).toBeDefined()
      expect(panel?.list({ open: ["log"] })).toHaveLength(1)
      expect(panel?.list({ open: [] })).toHaveLength(0)

      expect(items.some((item) => item.menu === "session.panel")).toBe(true)
      expect(items.some((item) => item.slash !== undefined && (item.slash as { name?: string }).name === "prompt-log")).toBe(true)
      expect(items.some((item) => item.id === "settings" && item.run !== undefined)).toBe(true)
      expect(items.some((item) => item.at === "session.header" && typeof item.render === "function")).toBe(true)
      const settings = items.find((item) => item.id === "prompt-logger") as
        | { entries?: readonly unknown[] }
        | undefined
      expect(settings).toBeDefined()
      expect((settings?.entries ?? []).length).toBeGreaterThan(0)
      expect(typeof contributions[0]?.item).toBe("string")
    })
  })
}
