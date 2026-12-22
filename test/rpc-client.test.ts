import { describe, expect, test } from "bun:test"
import { promptLogApi } from "../protocol/rpc-client"
import { DEFAULT_SETTINGS, type Settings } from "../gui/lib/settings"
import type { SessionScope } from "../gui/lib/session-scope"

const SCOPE: SessionScope = { mode: "all", sessions: [], max: 50 }

describe("prompt log rpc client", () => {
  test("sends a plain settings object and subscribes to settings events", async () => {
    const calls: unknown[] = []
    let listener: ((event: { data: unknown }) => void) | undefined
    let subscribed: string | undefined

    const rpc = {
      status: async () => ({}),
      getSettings: async () => ({ settings: DEFAULT_SETTINGS, sessionScope: SCOPE }),
      setSettings: async (input: unknown) => {
        calls.push(input)
        return {
          settings: (input as { settings: Settings }).settings,
          sessionScope: SCOPE,
        }
      },
      resetSettings: async () => ({ settings: DEFAULT_SETTINGS, sessionScope: SCOPE }),
      events: {
        on: (name: string, handler: (event: { data: unknown }) => void) => {
          subscribed = name
          listener = handler
          return () => {
            listener = undefined
          }
        },
      },
    }

    const api = promptLogApi({ rpc: () => rpc } as never)
    const result = await api.setSettings({
      ...DEFAULT_SETTINGS,
      enabled: false,
      // The computed retention policy must never reach the server.
      retention: { maxTotalBytes: null, maxAgeDays: 30, maxSessions: null },
    } as Settings)

    expect(result.settings.enabled).toBe(false)
    expect(calls).toEqual([{ settings: { ...DEFAULT_SETTINGS, enabled: false } }])

    const events: unknown[] = []
    const off = api.onSettingsChanged((event) => events.push(event))
    expect(subscribed).toBe("settingsChanged")
    listener?.({ data: { settings: { ...DEFAULT_SETTINGS, http: true }, sessionScope: SCOPE } })
    expect(events).toHaveLength(1)
    off()
    expect(listener).toBeUndefined()
  })

  test("passes the active location to method calls", async () => {
    const options: unknown[] = []
    const rpc = {
      status: async (_input: unknown, callOptions: unknown) => {
        options.push(callOptions)
        return {}
      },
      events: { on: () => () => {} },
    }
    const api = promptLogApi({ rpc: () => rpc } as never, { directory: "/workspace" })
    await api.status()
    expect(options).toEqual([{ location: { directory: "/workspace" } }])
  })

  test("returns a no-op subscription when the host has no event stream", () => {
    const api = promptLogApi({ rpc: () => ({}) } as never)
    expect(() => api.onSettingsChanged(() => {})()).not.toThrow()
  })
})
