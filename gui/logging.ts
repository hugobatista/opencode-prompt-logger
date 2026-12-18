import { promptLogApi, type RpcTarget } from "./api"
import type { GuiEnv } from "./env"
import { loggingIndicator, type LoggingIndicator } from "./lib/logging-indicator"
import type { SessionScope } from "./lib/session-scope"

export type LoggingSnapshot = {
  readonly master: boolean
  readonly enabled: boolean
  readonly scope: SessionScope | undefined
  readonly unavailable: boolean
  readonly loaded: boolean
}

type Entry = {
  readonly target: RpcTarget
  snapshot: LoggingSnapshot
  started: boolean
  loading: boolean
  generation: number
  connection?: Connection
}

function sameTarget(left: RpcTarget, right: RpcTarget): boolean {
  return left.server === right.server && left.directory === right.directory
}

function keyOf(target: RpcTarget): string {
  return `${target.server ?? "active"}|${target.directory ?? ""}`
}

export type LoggingMonitor = {
  State(target: RpcTarget): LoggingSnapshot
  Refresh(target: RpcTarget): void
  MasterFor(target: RpcTarget): boolean
  Indicator(target: RpcTarget, sessionId?: string): LoggingIndicator | undefined
}

/**
 * Keeps the shared logging status for the surfaces that do not render the
 * full panel: the titlebar pill, the session-header slot and command guards.
 * The server remains the source of truth; settingsChanged events keep every
 * open surface in sync.
 */
export function createLoggingMonitor(env: GuiEnv, onChange?: () => void): LoggingMonitor {
  const entries = new Map<string, Entry>()
  const unloaded = (): LoggingSnapshot => ({
    master: true,
    enabled: false,
    scope: undefined,
    unavailable: false,
    loaded: false,
  })

  function load(entry: Entry): void {
    entry.loading = true
    const generation = ++entry.generation
    const api = promptLogApi(env.services.Server, entry.target)
    task.spawn(async () => {
      try {
        const status = await api.status()
        if (generation !== entry.generation) return
        entry.snapshot = {
          master: status.settings.enabled,
          enabled: status.settings.capture,
          scope: status.sessionScope,
          unavailable: false,
          loaded: true,
        }
        entry.loading = false
      } catch {
        if (generation !== entry.generation) return
        entry.loading = false
        entry.snapshot = { ...entry.snapshot, unavailable: true }
      }
      env.Bump()
      onChange?.()
    })
  }

  function subscribe(entry: Entry): void {
    const api = promptLogApi(env.services.Server, entry.target)
    try {
      entry.connection = api.onSettingsChanged((event) => {
        entry.snapshot = {
          master: event.settings.enabled,
          enabled: event.settings.capture,
          scope: event.sessionScope,
          unavailable: false,
          loaded: true,
        }
        entry.loading = false
        env.Bump()
        onChange?.()
      })
    } catch {
      // The event stream is optional; the initial status read still works.
    }
  }

  function entryFor(target: RpcTarget): Entry {
    const key = keyOf(target)
    const existing = entries.get(key)
    if (existing !== undefined && sameTarget(existing.target, target)) return existing
    existing?.connection?.Disconnect()
    const entry: Entry = {
      target,
      snapshot: unloaded(),
      started: false,
      loading: false,
      generation: 0,
    }
    entries.set(key, entry)
    task.defer(() => {
      if (entry.started) return
      entry.started = true
      subscribe(entry)
      load(entry)
    })
    return entry
  }

  env.services.Server.Connected.Connect((connected) => {
    if (!connected) return
    for (const entry of entries.values()) {
      if (entry.started) load(entry)
    }
  })

  env.services.Servers.Changed.Connect(() => {
    for (const entry of entries.values()) {
      if (entry.started && entry.target.server === undefined) load(entry)
    }
  })

  return {
    State(target: RpcTarget): LoggingSnapshot {
      const entry = entryFor(target)
      return entry.snapshot
    },
    Refresh(target: RpcTarget): void {
      const entry = entryFor(target)
      if (entry.started) load(entry)
    },
    MasterFor(target: RpcTarget): boolean {
      return entryFor(target).snapshot.master
    },
    Indicator(target: RpcTarget, sessionId?: string): LoggingIndicator | undefined {
      const snapshot = entryFor(target).snapshot
      if (!snapshot.loaded || snapshot.unavailable) return undefined
      if (!snapshot.master) return loggingIndicator({ enabled: false, scope: snapshot.scope, sessionID: sessionId })
      return loggingIndicator({ enabled: snapshot.enabled, scope: snapshot.scope, sessionID: sessionId })
    },
  }
}
