import { describe, expect, test } from "bun:test"
import type { PromptLogApi } from "../protocol/rpc-client"
import type { SessionScope } from "../gui/lib/session-scope"
import { toggleSessionArmed } from "../gui/lib/session-scope-client"

const SETTINGS = {
  enabled: true,
  http: false,
  diskBudget: 0,
  retentionMaxAgeDays: 0,
  retentionMaxSessions: 0,
  directory: "",
  maintenance: true,
} as const

function fakeApi(scope: SessionScope, calls: unknown[]): PromptLogApi {
  return {
    status: async () => ({ sessionScope: scope }),
    updateSessionScope: async (input: unknown) => {
      calls.push(input)
      return { sessionScope: scope, settings: SETTINGS }
    },
  } as unknown as PromptLogApi
}

describe("session scope client", () => {
  test("selects this session from the default all-sessions scope", async () => {
    const calls: unknown[] = []
    await toggleSessionArmed(fakeApi({ mode: "all", sessions: [], max: 50 }, calls), "ses_1")
    expect(calls).toEqual([{ action: "only", sessionID: "ses_1" }])
  })

  test("disarms this session when it is selected", async () => {
    const calls: unknown[] = []
    await toggleSessionArmed(fakeApi({ mode: "only", sessions: ["ses_1"], max: 50 }, calls), "ses_1")
    expect(calls).toEqual([{ action: "disarm", sessionID: "ses_1" }])
  })

  test("replaces a different selected session", async () => {
    const calls: unknown[] = []
    await toggleSessionArmed(fakeApi({ mode: "only", sessions: ["ses_2"], max: 50 }, calls), "ses_1")
    expect(calls).toEqual([{ action: "only", sessionID: "ses_1" }])
  })
})
