import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join as pathJoin } from "node:path"
import {
  formatPluginSource,
  greenscapeStateDir,
  loadGreenscapeManifest,
  stableJson,
} from "../server/heartbeat"

const roots: string[] = []

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop()
    if (root !== undefined) rmSync(root, { recursive: true, force: true })
  }
})

function tempWorkspace(): string {
  const root = mkdtempSync(pathJoin(tmpdir(), "heartbeat-test-"))
  roots.push(root)
  mkdirSync(pathJoin(root, ".greenscape"), { recursive: true })
  writeFileSync(
    pathJoin(root, ".greenscape", "manifest.json"),
    JSON.stringify({
      sdk_version: "2.6.7",
      opentui_floor: "0.9.10",
      expected_config_hash: "a".repeat(64),
      required_agents: ["pipeline/build"],
    }),
    "utf8",
  )
  return root
}

describe("greenscape heartbeat helpers", () => {
  test("stableJson sorts object keys recursively", () => {
    expect(stableJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}')
  })

  test("formatPluginSource stringifies package and local sources", () => {
    expect(formatPluginSource({ type: "package", target: "opencode-prompt-logger", version: "0.4.3" })).toBe(
      "opencode-prompt-logger@0.4.3",
    )
    expect(formatPluginSource({ type: "local", path: ".opencode/plugins/foo" })).toBe(".opencode/plugins/foo")
  })

  test("greenscapeStateDir requires manifest", () => {
    const root = tempWorkspace()
    expect(greenscapeStateDir(root)).toBe(pathJoin(root, ".greenscape", "state"))
    expect(greenscapeStateDir(pathJoin(root, "missing"))).toBeNull()
  })

  test("loadGreenscapeManifest reads sdk and hash", () => {
    const root = tempWorkspace()
    const manifest = loadGreenscapeManifest(root)
    expect(manifest?.sdk_version).toBe("2.6.7")
    expect(manifest?.expected_config_hash).toHaveLength(64)
  })

  test("plugin setup writes heartbeat when manifest present", async () => {
    const root = tempWorkspace()
    const plugin = (await import("../server/index")).default
    const hooks = new Map<string, Array<(event: Record<string, unknown>) => Promise<void> | void>>()

    const ctx = {
      options: {},
      app: { name: "opencode", version: "2.6.7", channel: "stable" },
      location: {
        directory: root,
        project: { id: "prj_test", directory: root, canonical: root },
      },
      storage: {
        get: async () => undefined,
        set: async () => {},
        remove: async () => {},
        scan: async () => ({ entries: [] }),
      },
      plugin: {
        list: async () => ({
          location: { directory: root },
          data: [{ id: "greenscape.prompt-logger", source: { type: "package", target: "opencode-prompt-logger", version: "0.4.3" }, state: { status: "active" }, features: {} }],
        }),
      },
      agent: { list: () => [{ id: "pipeline/build" }] },
      model: { list: () => [] },
      tool: { list: () => [{ id: "read" }] },
      session: {
        form: {},
        hook: async (name: string, cb: (event: Record<string, unknown>) => Promise<void>) => {
          hooks.set(name, [...(hooks.get(name) ?? []), cb])
          return { dispose: async () => {} }
        },
      },
      rpc: { register: async () => null },
    }

    const cleanup = await plugin.setup(ctx as never)
    const heartbeatPath = pathJoin(root, ".greenscape", "state", "heartbeat.json")
    expect(existsSync(heartbeatPath)).toBe(true)
    const doc = JSON.parse(readFileSync(heartbeatPath, "utf8")) as Record<string, unknown>
    expect(doc.schema_version).toBe(1)
    expect(String(doc.config_resolved_hash)).toHaveLength(64)
    expect((doc.probes as Record<string, unknown>).storage_roundtrip).toBeDefined()

    const contextHooks = hooks.get("context") ?? []
    expect(contextHooks.length).toBeGreaterThan(0)
    await contextHooks[0]!({
      sessionID: "ses_1",
      messages: [{ role: "user" }],
      tools: { read: {} },
    })

    const after = JSON.parse(readFileSync(heartbeatPath, "utf8")) as {
      probes?: Record<string, { value: boolean }>
    }
    expect(after.probes?.context_hook_fired?.value).toBe(true)
    expect(after.probes?.form_reply_available?.value).toBe(true)

    await cleanup?.()
  })
})