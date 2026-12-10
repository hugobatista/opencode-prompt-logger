import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createLoggingState } from "../src/gui/logging-state"

type SettingsEvent = {
  readonly settings: { readonly enabled: boolean; readonly capture: boolean }
  readonly sessionScope: { readonly mode: "all" | "only"; readonly sessions: readonly string[]; readonly max: number }
}

describe("createLoggingState", () => {
  test("reads the status once and follows settings events", async () => {
    let settingsHandler: ((event: { data: SettingsEvent }) => void) | undefined
    let unsubscribed = false
    const client = {
      rpc: () => ({
        status: async () => ({
          settings: { enabled: true, capture: true },
          sessionScope: { mode: "all", sessions: [], max: 50 },
        }),
        events: {
          on: (name: string, handler: (event: { data: SettingsEvent }) => void) => {
            if (name === "settingsChanged") settingsHandler = handler
            return () => {
              unsubscribed = true
              settingsHandler = undefined
            }
          },
        },
      }),
    }

    const state = createRoot((dispose) => {
      const logging = createLoggingState(() => ({ client: client as never }))
      return { ...logging, dispose }
    })

    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(state.state()?.enabled).toBe(true)
    expect(state.unavailable()).toBe(false)

    settingsHandler?.({
      data: {
        settings: { enabled: true, capture: false },
        sessionScope: { mode: "only", sessions: ["ses_a"], max: 50 },
      },
    })
    expect(state.state()).toEqual({
      master: true,
      enabled: false,
      scope: { mode: "only", sessions: ["ses_a"], max: 50 },
    })

    state.dispose()
    expect(unsubscribed).toBe(true)
  })
})
