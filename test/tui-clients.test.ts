import { describe, expect, test } from "bun:test"
import type { OpenCodeClient } from "@opencode/client"
import { errorMessage } from "../gui/lib/ui-support"
import { createDebugClient } from "../protocol/debug-client"

describe("TUI debug client", () => {
  test("passes location and formats plain object errors", async () => {
    const calls: Array<{ method: string; args: unknown[] }> = []
    const rpc = {
      write: async (...args: unknown[]) => {
        calls.push({ method: "write", args })
        return {}
      },
      info: async (...args: unknown[]) => {
        calls.push({ method: "info", args })
        return { path: "/tmp/prompt-logger/debug.log", bytes: 24 }
      },
      clear: async (...args: unknown[]) => {
        calls.push({ method: "clear", args })
        return {}
      },
    }
    const client = { rpc: () => rpc } as unknown as OpenCodeClient
    const debug = createDebugClient(() => client, () => ({ directory: "/workspace" }))
    const original = console.error
    console.error = () => {}
    try {
      debug.error("failed", { type: "rpc", message: "debug unavailable" })
    } finally {
      console.error = original
    }
    await debug.info()
    await debug.clear()
    expect(calls.map((call) => call.method)).toEqual(["write", "info", "clear"])
    for (const call of calls) {
      expect(call.args).toHaveLength(2)
      expect(call.args[1]).toEqual({ location: { directory: "/workspace" } })
    }
    expect(calls[0]?.args[0]).toEqual({
      level: "error",
      message: "failed",
      details: JSON.stringify({ error: "debug unavailable" }),
    })
  })

  test("errorMessage reads Error, object rejections and string causes", () => {
    expect(errorMessage(new Error("real error"))).toBe("real error")
    expect(errorMessage({ type: "rpc", message: "object error" })).toBe("object error")
    expect(errorMessage("plain")).toBe("plain")
  })
})
