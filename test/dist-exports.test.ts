import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

/**
 * Import the published JS entrypoints once after a build. Source tests cover
 * the implementation; this catches bundling or export-map mistakes such as a
 * missing default export or a stale generated contract.
 */
const root = join(import.meta.dir, "..")
const built = existsSync(join(root, "dist", "index.js"))

describe("built package entrypoints", () => {
  test.skipIf(!built)("export the server plugin, RPC contract and RPC client", async () => {
    const server = (await import(pathToFileURL(join(root, "dist", "index.js")).href)) as {
      default?: { id?: unknown; setup?: unknown }
    }
    expect(server.default?.id).toBe("greenscape.prompt-logger")
    expect(typeof server.default?.setup).toBe("function")

    const rpc = (await import(pathToFileURL(join(root, "dist", "rpc.js")).href)) as {
      CONTRACT_VERSION?: unknown
      PromptLogger?: { id?: unknown; methods?: Record<string, unknown> }
    }
    expect(rpc.CONTRACT_VERSION).toBe(8)
    expect(rpc.PromptLogger?.id).toBe("prompt-logger")
    expect(rpc.PromptLogger?.methods?.version).toBeDefined()
    expect(rpc.PromptLogger?.methods?.status).toBeDefined()
    expect(rpc.PromptLogger?.methods?.updateSessionScope).toBeDefined()

    const client = (await import(pathToFileURL(join(root, "dist", "rpc-client.js")).href)) as {
      promptLogApi?: unknown
    }
    expect(typeof client.promptLogApi).toBe("function")
  })
})
