import { describe, expect, test } from "bun:test"
import { createRuntimeState } from "../src/runtime-state"
import { MAX_SESSION_SCOPE } from "../src/session-scope"

function clock(start = 0) {
  let time = start
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms
    },
  }
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe("runtime state", () => {
  test("caches settings and scope for one refresh interval", async () => {
    const time = clock()
    let settingsReads = 0
    let scopeReads = 0
    const state = createRuntimeState(
      {},
      {
        settings: async () => {
          settingsReads += 1
          return { enabled: false, diskBudget: 1024 }
        },
        scope: async () => {
          scopeReads += 1
          return { mode: "only", sessions: ["ses_1"] }
        },
      },
      { ttlMs: 1_000, now: time.now },
    )

    await state.refresh(true)
    expect(settingsReads).toBe(1)
    expect(scopeReads).toBe(1)
    expect(state.effective.enabled).toBe(false)
    expect(state.effective.diskBudget).toBe(1024)
    expect(state.overrides).toEqual({ enabled: false, diskBudget: 1024 })
    expect(state.scope.sessions).toEqual(["ses_1"])

    for (let index = 0; index < 100; index += 1) await state.refresh()
    expect(settingsReads).toBe(1)
    expect(scopeReads).toBe(1)

    time.advance(1_001)
    await state.refresh()
    expect(settingsReads).toBe(2)
    expect(scopeReads).toBe(2)
  })

  test("applies local changes immediately and resets to the configuration", async () => {
    const time = clock()
    let reads = 0
    const state = createRuntimeState(
      { enabled: false },
      {
        settings: async () => {
          reads += 1
          return { enabled: false }
        },
        scope: async () => {
          reads += 1
          return { mode: "all", sessions: [] }
        },
      },
      { ttlMs: 1_000, now: time.now },
    )

    await state.refresh(true)
    state.applySettings({ enabled: true, retentionMaxAgeDays: 7 })
    state.applyScope({ mode: "only", sessions: ["ses_1"], max: MAX_SESSION_SCOPE })
    expect(state.effective.enabled).toBe(true)
    expect(state.effective.retentionMaxAgeDays).toBe(7)
    expect(state.scope.sessions).toEqual(["ses_1"])

    await state.refresh()
    expect(reads).toBe(2)

    state.reset()
    expect(state.effective.enabled).toBe(false)
    expect(state.scope).toEqual({ mode: "all", sessions: [], max: MAX_SESSION_SCOPE })
  })

  test("keeps the last good values when a read fails", async () => {
    const time = clock()
    let fail = false
    let errors = 0
    const state = createRuntimeState(
      {},
      {
        settings: async () => {
          if (fail) throw new Error("settings unavailable")
          return { enabled: false }
        },
        scope: async () => {
          if (fail) throw new Error("scope unavailable")
          return { mode: "only", sessions: ["ses_1"] }
        },
      },
      {
        ttlMs: 1_000,
        now: time.now,
        onError: () => {
          errors += 1
        },
      },
    )

    await state.refresh(true)
    fail = true
    time.advance(1_001)
    await state.refresh()
    expect(state.effective.enabled).toBe(false)
    expect(state.scope.sessions).toEqual(["ses_1"])
    expect(errors).toBe(2)

    time.advance(1_001)
    await state.refresh()
    expect(errors).toBe(2)
  })

  test("a read in flight cannot overwrite a local change", async () => {
    const time = clock()
    const pending = deferred<unknown>()
    let settingsReads = 0
    const state = createRuntimeState(
      {},
      {
        settings: async () => {
          settingsReads += 1
          return settingsReads === 1 ? { enabled: true } : pending.promise
        },
        scope: async () => ({ mode: "all", sessions: [] }),
      },
      { ttlMs: 1_000, now: time.now },
    )

    await state.refresh(true)
    expect(state.effective.enabled).toBe(true)

    time.advance(1_001)
    const refresh = state.refresh()
    await Promise.resolve()
    state.applySettings({ enabled: false })
    pending.resolve({ enabled: true })
    await refresh

    expect(state.effective.enabled).toBe(false)
  })

  test("deduplicates concurrent refreshes", async () => {
    const time = clock()
    const gate = deferred<unknown>()
    let settingsReads = 0
    const state = createRuntimeState(
      {},
      {
        settings: async () => {
          settingsReads += 1
          if (settingsReads === 1) return { enabled: true }
          return gate.promise
        },
        scope: async () => ({ mode: "all", sessions: [] }),
      },
      { ttlMs: 1_000, now: time.now },
    )

    await state.refresh(true)
    time.advance(1_001)
    const first = state.refresh()
    const second = state.refresh()
    await Promise.resolve()
    gate.resolve({ enabled: false })
    await Promise.all([first, second])

    expect(settingsReads).toBe(2)
    expect(state.effective.enabled).toBe(false)
  })
})
