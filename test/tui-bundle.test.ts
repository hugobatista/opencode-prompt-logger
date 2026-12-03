import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

/**
 * Evaluate the published TUI bundle the way the host does: a normal module
 * import, then `setup` against a small context. A fresh checkout has no
 * `dist`; `bun run build` creates it and CI builds before this test. A broken
 * JSX transform or a bad slot/command fails here, not in a user's terminal.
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

    test("registers the session panel and the /prompt-log command", async () => {
      const module = (await import(pathToFileURL(bundle).href)) as {
        default: { setup: (ctx: unknown) => (() => void) | void }
      }
      const slots: Array<Record<string, unknown>> = []
      const pages: Array<Record<string, unknown>> = []
      const layers: Array<{ commands?: Array<Record<string, unknown>> }> = []
      const navigations: unknown[] = []
      const ctx = {
        client: {
          rpc: () => ({
            status: async () => ({
              settings: { enabled: true },
              sessionScope: { mode: "all", sessions: [], max: 50 },
            }),
            events: { on: () => () => {} },
          }),
        },
        location: undefined,
        data: { on: () => () => {} },
        ui: {
          slot: (claim: Record<string, unknown>) => {
            slots.push(claim)
            return () => {}
          },
          router: {
            register: (page: Record<string, unknown>) => {
              pages.push(page)
              return () => {}
            },
            navigate: (route: unknown) => {
              navigations.push(route)
            },
            current: () => ({ type: "home" }),
          },
          panel: { open: () => true, current: () => undefined, close: () => {} },
          toast: { show: () => {} },
        },
        keymap: {
          layer: (factory: () => { commands?: Array<Record<string, unknown>> }) => {
            layers.push(factory())
          },
        },
      }
      const cleanup = module.default.setup(ctx)
      expect(slots.map((slot) => slot.append).sort()).toEqual([
        "home.footer.status",
        "prompt.footer.status",
        "session.panel",
      ])
      expect(typeof slots.find((slot) => slot.append === "prompt.footer.status")?.render).toBe("function")
      expect(pages).toHaveLength(1)
      expect(pages[0]?.name).toBe("prompt-logger")
      expect(typeof pages[0]?.render).toBe("function")
      expect(layers).toHaveLength(1)
      expect(layers[0]?.commands?.[0]?.slash).toEqual({ name: "prompt-log" })
      expect(layers[0]?.commands?.[1]?.title).toBe("Prompt logger settings")
      ;(layers[0]?.commands?.[1] as { run?: () => void }).run?.()
      expect(navigations).toContainEqual({
        type: "plugin",
        name: "prompt-logger",
        data: { settings: true },
      })
      cleanup?.()
    })
  })
}
