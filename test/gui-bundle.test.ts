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

function element(tag: string, props: Record<string, unknown>): HTMLElement {
  const node = document.createElement(tag)
  const read = (value: unknown): unknown => (typeof value === "function" ? (value as () => unknown)() : value)
  const append = (value: unknown): void => {
    const resolved = read(value)
    if (resolved === undefined || resolved === null || resolved === false || resolved === true) return
    if (Array.isArray(resolved)) {
      for (const child of resolved) append(child)
      return
    }
    if (resolved instanceof Node) {
      node.append(resolved)
      return
    }
    node.append(document.createTextNode(String(resolved)))
  }
  append(props.title)
  append(props.description)
  append(props.children)
  return node
}

if (existsSync(bundlePath)) {
  describe("the built Desktop bundle", () => {
    let webClient: typeof import("solid-js/web")
    let modules: Record<string, unknown>
    // The internal context is intentionally not part of the public SDK.
    let PluginContext: { Provider: any }

    beforeAll(async () => {
      GlobalRegistrator.register()
      // Bun resolves `solid-js/web` to the server build, which throws from
      // `template()`. The Desktop window uses the client build.
      webClient = await import(pathToFileURL(join(root, "node_modules", "solid-js", "web", "dist", "web.js")).href)
      mock.module("solid-js/web", () => webClient)
      modules = {
        "solid-js": await import("solid-js"),
        "solid-js/web": webClient,
        "@opencode/plugin/gui": await import("@opencode/plugin/gui"),
        "@opencode/plugin/rpc": await import("@opencode/plugin/rpc"),
      }
      PluginContext = (
        await import(join(root, "node_modules", "@opencode/plugin", "dist", "gui", "internal.js"))
      ).PluginContext
    })

    afterAll(() => {
      GlobalRegistrator.unregister()
    })

    test("evaluates to a Plugin.define with a setup", async () => {
      const code = readFileSync(bundlePath, "utf8")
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

    test("renders the settings page without an empty Select", async () => {
      const code = readFileSync(bundlePath, "utf8")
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
      const contributions: Array<{ kind: unknown; item: unknown }> = []
      plugin?.setup?.({
        add: (kind: unknown, item: unknown) => {
          contributions.push({ kind, item })
          return () => {}
        },
        sessions: { current: () => undefined },
        layout: { open: () => {}, settings: () => {} },
        toast: { show: () => {} },
      })
      const items = contributions.map((entry) =>
        typeof entry.item === "function" ? (entry.item as () => Record<string, unknown>)() : (entry.item as Record<string, unknown>),
      )
      const settings = items.find((item) => item.id === "prompt-logger") as
        | { render?: (input: { target?: string }) => unknown }
        | undefined
      expect(typeof settings?.render).toBe("function")

      const status = {
        version: 2,
        format: "v2",
        file: {
          path: "/tmp/opencode/prompt-logger",
          exists: true,
          bytes: 1024,
          mtimeMs: 1,
          regular: true,
          symlink: false,
          mode: 0o700,
          directoryMode: 0o755,
          warnings: [],
        },
        backup: {
          path: "/tmp/opencode/prompt-logger_backup",
          exists: false,
          bytes: 0,
          mtimeMs: null,
          regular: false,
          symlink: false,
          mode: null,
          directoryMode: null,
          warnings: [],
        },
        settings: {
          enabled: { value: true, origin: "config" },
          http: { value: true, origin: "config" },
          rotateBytes: { value: 268435456, origin: "config" },
          file: { value: "/tmp/opencode/prompt-logger", origin: "config" },
          maintenance: true,
          retention: { maxTotalBytes: 268435456, maxAgeDays: 30, maxSessions: 200 },
        },
        index: {
          armed: true,
          state: "warm",
          entries: 3,
          scannedTo: 1,
          size: 1,
          capped: false,
          lastScanMs: 1,
          error: null,
        },
        lastWriteAt: null,
        lastWriteError: null,
      }
      const ui = {
        SettingsLayout: (props: Record<string, unknown>) => element("main", props),
        SettingsSection: (props: Record<string, unknown>) => element("section", props),
        SettingsRow: (props: Record<string, unknown>) => element("div", props),
        Button: (props: Record<string, unknown>) => element("button", props),
        Switch: (props: Record<string, unknown>) => element("input", props),
        Select: (props: Record<string, unknown>) => {
          if (!Array.isArray(props.options)) throw new TypeError("Select.options is not an array")
          return element("select", props)
        },
      }
      const ctx = {
        client: { rpc: () => ({ status: async () => status }) },
        ui,
        toast: { show: () => {} },
        dialogs: { confirm: async () => false },
        system: { copy: async () => {} },
        desktop: undefined,
      }
      const solid = modules["solid-js"] as typeof import("solid-js")
      const container = document.createElement("div")
      document.body.append(container)
      webClient.render(
        () =>
          solid.createComponent(PluginContext.Provider, {
            value: ctx,
            get children() {
              return settings?.render?.({}) as any
            },
          }),
        container,
      )
      await new Promise((resolve) => setTimeout(resolve, 200))
      const text = container.textContent ?? ""
      expect(text).toContain("Log model requests")
      expect(text).toContain("Reset runtime settings")
      expect(text).toContain("Delete and truncate actions")
    })
  })
}
