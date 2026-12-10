import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

/**
 * Load the published desktop bundle the way the app does: a real CommonJS
 * loader whose `require` only serves the app's shared modules. This catches a
 * bundle that builds but fails at startup (a module-scope DOM call, a missing
 * shared module, a broken `Plugin.define`) before a Desktop window sees it.
 *
 * A fresh checkout has no `dist`; `bun run build` creates it and CI builds
 * before the test suite.
 */
const root = join(import.meta.dir, "..")
const bundlePath = join(root, "dist", "gui-experimental.cjs")
const hostSpecifiers = ["solid-js", "solid-js/web", "@opencode/plugin/gui", "@opencode/plugin/rpc"] as const

function writeHostModules(dir: string, modules: Record<string, unknown>): void {
  ;(globalThis as { __GUI_BUNDLE_MODULES__?: Record<string, unknown> }).__GUI_BUNDLE_MODULES__ = modules

  const solid = join(dir, "node_modules", "solid-js")
  mkdirSync(solid, { recursive: true })
  writeFileSync(
    join(solid, "package.json"),
    JSON.stringify({
      name: "solid-js",
      version: "0.0.0",
      exports: {
        ".": { require: "./index.cjs", default: "./index.cjs" },
        "./web": { require: "./web.cjs", default: "./web.cjs" },
      },
    }),
  )
  writeFileSync(join(solid, "index.cjs"), 'module.exports = globalThis.__GUI_BUNDLE_MODULES__["solid-js"]')
  writeFileSync(join(solid, "web.cjs"), 'module.exports = globalThis.__GUI_BUNDLE_MODULES__["solid-js/web"]')

  const plugin = join(dir, "node_modules", "@opencode", "plugin")
  mkdirSync(plugin, { recursive: true })
  writeFileSync(
    join(plugin, "package.json"),
    JSON.stringify({
      name: "@opencode/plugin",
      version: "0.0.0",
      exports: {
        "./gui": { require: "./gui.cjs", default: "./gui.cjs" },
        "./rpc": { require: "./rpc.cjs", default: "./rpc.cjs" },
      },
    }),
  )
  writeFileSync(join(plugin, "gui.cjs"), 'module.exports = globalThis.__GUI_BUNDLE_MODULES__["@opencode/plugin/gui"]')
  writeFileSync(join(plugin, "rpc.cjs"), 'module.exports = globalThis.__GUI_BUNDLE_MODULES__["@opencode/plugin/rpc"]')
}

function element(tag: string, props: Record<string, unknown>): HTMLElement {  const node = document.createElement(tag)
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

async function waitFor(check: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for the render")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

if (existsSync(bundlePath)) {
  describe("the built Desktop bundle", () => {
    let webClient: typeof import("solid-js/web")
    let modules: Record<string, unknown>
    let tempDir: string | undefined
    let loads = 0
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
      tempDir = mkdtempSync(join(tmpdir(), "opencode-prompt-logger-gui-"))
      writeHostModules(tempDir, modules)
    })

    afterAll(() => {
      delete (globalThis as { __GUI_BUNDLE_MODULES__?: Record<string, unknown> }).__GUI_BUNDLE_MODULES__
      if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true })
      GlobalRegistrator.unregister()
    })

    function loadPlugin(): { setup?: (ctx: unknown) => (() => void) | void } | undefined {
      if (tempDir === undefined) throw new Error("the bundle loader was not initialized")
      // A unique copy per load gives every test a fresh module instance, like a
      // new Desktop window, without depending on the CommonJS cache.
      const copy = join(tempDir, `gui-experimental-${loads++}.cjs`)
      copyFileSync(bundlePath, copy)
      return (require(copy) as {
        default?: { setup?: (ctx: unknown) => (() => void) | void }
      }).default
    }

    function resolveItems(
      contributions: Array<{ kind: unknown; item: unknown }>,
    ): Array<Record<string, unknown>> {
      return contributions
        .map((entry) =>
          typeof entry.item === "function"
            ? (entry.item as () => Record<string, unknown>)()
            : (entry.item as Record<string, unknown>),
        )
        .filter((item): item is Record<string, unknown> => item !== undefined)
    }

    function setupPlugin(options: {
      readonly sessions?: { current: () => unknown }
      readonly layout?: { open: (...args: unknown[]) => void; settings: () => void }
      readonly id?: string
    } = {}): {
      readonly plugin: { setup?: (ctx: unknown) => (() => void) | void } | undefined
      contributions: Array<{ kind: unknown; item: unknown }>
      cleanup?: () => void
    } {
      const plugin = loadPlugin()
      const contributions: Array<{ kind: unknown; item: unknown }> = []
      const cleanup = plugin?.setup?.({
        id: options.id ?? "prompt-logger",
        add: (kind: unknown, item: unknown) => {
          contributions.push({ kind, item })
          return () => {}
        },
        icons: {
          record: "record",
          recordOn: "record-on",
          recordPaused: "record-paused",
          recordOff: "record-off",
        },
        sessions: options.sessions ?? { current: () => undefined },
        layout: options.layout ?? { open: () => {}, settings: () => {} },
        toast: { show: () => {} },
      })
      return { plugin, contributions, ...(cleanup === undefined ? {} : { cleanup }) }
    }

    test("requires only the host modules", () => {
      const required = [...readFileSync(bundlePath, "utf8").matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)]
        .map((match) => match[1])
        .filter((name): name is string => name !== undefined)
      expect([...new Set(required)].sort()).toEqual([...hostSpecifiers].sort())
    })

    test("evaluates to a Plugin.define with a setup", async () => {
      const { plugin, contributions } = setupPlugin()
      expect(plugin).toBeDefined()
      expect(typeof plugin?.setup).toBe("function")
      expect(Object.keys((plugin as { icons?: Record<string, string> }).icons ?? {}).sort()).toEqual([
        "record",
        "recordOff",
        "recordOn",
        "recordPaused",
      ])

      expect(contributions).toHaveLength(9)

      const items = resolveItems(contributions)
      const panel = items.find((item) => item.region === "side") as
        | { list: (input: { open: string[] }) => unknown[] }
        | undefined
      expect(panel).toBeDefined()
      expect(panel?.list({ open: ["log"] })).toHaveLength(1)
      expect(panel?.list({ open: [] })).toHaveLength(0)

      expect(items.some((item) => item.menu === "session.panel")).toBe(true)
      expect(items.some((item) => item.slash !== undefined && (item.slash as { name?: string }).name === "prompt-log")).toBe(true)
      expect(items.some((item) => item.slash !== undefined && (item.slash as { name?: string }).name === "prompt-log-only")).toBe(true)
      expect(items.some((item) => item.id === "settings" && item.run !== undefined)).toBe(true)
      expect(items.some((item) => item.at === "session.header" && typeof item.render === "function")).toBe(true)
      const settings = items.find((item) => item.id === "prompt-logger") as
        | { entries?: readonly unknown[] }
        | undefined
      expect(settings).toBeDefined()
      expect((settings?.entries ?? []).length).toBeGreaterThan(0)
      expect(typeof contributions[0]?.item).toBe("string")
    })

    test("shows the titlebar pill for the routed session's server", async () => {
      const status = {
        settings: { enabled: true, capture: true },
        sessionScope: { mode: "all", sessions: [], max: 50 },
      }
      const client = {
        rpc: () => ({
          status: async () => status,
          events: { on: () => () => {} },
        }),
      }
      const session = { id: "ses_1", directory: "/tmp/acme", server: { id: "srv_1", client } }
      let opened: unknown
      const { contributions, cleanup } = setupPlugin({
        sessions: { current: () => session },
        layout: {
          open: (...args: unknown[]) => {
            opened = args
          },
          settings: () => {},
        },
      })

      await new Promise((resolve) => setTimeout(resolve, 0))
      const items = resolveItems(contributions)
      const pill = items.find((item) => item.id === "recording") as
        | { readonly icon: string; run: () => void }
        | undefined
      expect(pill).toBeDefined()
      expect(pill?.icon).toBe("record-on")
      pill?.run()
      expect(opened).toEqual(["prompt-logger:log", session, { tab: "select" }])
      cleanup?.()
    })

    test("renders the session header chip with the effective state", async () => {
      const status = {
        settings: { enabled: true, capture: true },
        sessionScope: { mode: "all", sessions: [], max: 50 },
      }
      const client = {
        rpc: () => ({
          status: async () => status,
          events: { on: () => () => {} },
        }),
      }
      const session = { id: "ses_1", directory: "/tmp/acme", server: { id: "srv_1", client } }
      const { contributions, cleanup } = setupPlugin({ sessions: { current: () => session } })

      const header = contributions.find(
        (entry) => (entry.item as { at?: string } | undefined)?.at === "session.header",
      )?.item as { render: (input: Record<string, unknown>) => unknown } | undefined
      expect(header).toBeDefined()

      const solid = modules["solid-js"] as typeof import("solid-js")
      const button = (props: Record<string, unknown>) => {
        const node = element("button", props)
        solid.createEffect(() => {
          node.className = typeof props.class === "string" ? props.class : ""
        })
        return node
      }
      const container = document.createElement("div")
      document.body.append(container)
      const dispose = webClient.render(
        () =>
          solid.createComponent(PluginContext.Provider, {
            value: {
              id: "prompt-logger",
              ui: {
                Tooltip: (props: Record<string, unknown>) => element("span", props),
                Button: button,
                IconButton: button,
              },
              layout: { open: () => {} },
            },
            get children() {
              return header?.render({ session, compact: false, active: true, screen: undefined }) as any
            },
          }),
        container,
      )
      await waitFor(() => (container.querySelector("button")?.className ?? "").includes("pl-status-recording"))
      const chip = container.querySelector("button") as HTMLButtonElement | null
      expect(chip?.textContent).toContain("Prompt log")
      expect(chip?.className).toContain("pl-status-recording")
      dispose()
      cleanup?.()
      container.remove()
    })

    test("renders the settings page without an empty Select", async () => {
      const { contributions } = setupPlugin()
      const items = resolveItems(contributions)
      const settings = items.find((item) => item.id === "prompt-logger") as
        | { render?: (input: { target?: string }) => unknown }
        | undefined
      expect(typeof settings?.render).toBe("function")

      const status = {
        version: 6,
        store: {
          path: "/tmp/opencode/prompt-logger",
          exists: true,
          bytes: 1024,
          mtimeMs: 1,
          directory: true,
          symlink: false,
          mode: 0o700,
          directoryMode: 0o755,
          warnings: [],
        },
        settings: {
          enabled: true,
          capture: true,
          http: true,
          diskBudget: 268435456,
          directory: "/tmp/opencode/prompt-logger",
          maintenance: true,
          retentionMaxAgeDays: 30,
          retentionMaxSessions: 200,
          retention: { maxTotalBytes: 268435456, maxAgeDays: 30, maxSessions: 200 },
        },
        sessionScope: { mode: "all", sessions: [], max: 50 },
        cache: {
          requests: 3,
          requestBytes: 1,
          lastScanMs: 1,
          error: null,
        },
        lastWriteAt: null,
        lastWriteError: null,
      }
      const calls: unknown[] = []
      const rpc = {
        status: async () => status,
        setSettings: async (input: unknown) => {
          calls.push(input)
          return {
            settings: (input as { settings: unknown }).settings,
            sessionScope: status.sessionScope,
          }
        },
        resetSettings: async () => ({ settings: status.settings, sessionScope: status.sessionScope }),
        events: { on: () => () => {} },
      }
      const ui = {
        SettingsLayout: (props: Record<string, unknown>) => element("main", props),
        SettingsSection: (props: Record<string, unknown>) => element("section", props),
        SettingsRow: (props: Record<string, unknown>) => element("div", props),
        Button: (props: Record<string, unknown>) => element("button", props),
        Switch: (props: Record<string, unknown>) => {
          const input = element("input", props) as HTMLInputElement
          input.checked = props.checked === true
          if (typeof props.onChange === "function") {
            input.addEventListener("change", () => {
              ;(props.onChange as (checked: boolean) => void)(input.checked)
            })
          }
          return input
        },
        Select: (props: Record<string, unknown>) => {
          if (!Array.isArray(props.options)) throw new TypeError("Select.options is not an array")
          return element("select", props)
        },
      }
      const ctx = {
        client: { rpc: () => rpc },
        ui,
        toast: { show: () => {} },
        dialogs: { confirm: async () => false, prompt: async () => undefined },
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
      expect(text).toContain("Capture prompts")
      expect(text).toContain("Request cache")
      expect(text).toContain("Reset settings")
      expect(text).toContain("Delete actions")

      const toggle = container.querySelector("input") as HTMLInputElement | null
      expect(toggle).not.toBeNull()
      toggle!.checked = false
      toggle!.dispatchEvent(new Event("change"))
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(calls).toEqual([
        {
          settings: {
            enabled: false,
            capture: true,
            http: true,
            diskBudget: 268435456,
            retentionMaxAgeDays: 30,
            retentionMaxSessions: 200,
            directory: "/tmp/opencode/prompt-logger",
            maintenance: true,
          },
        },
      ])
    })
  })
}
