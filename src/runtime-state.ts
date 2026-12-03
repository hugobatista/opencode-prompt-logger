import type { Options } from "./core"
import {
  mergeSettings,
  parseOverrides,
  type EffectiveSettings,
  type SettingsOverrides,
} from "./settings"
import {
  emptySessionScope,
  parseSessionScope,
  type SessionScope,
} from "./session-scope"

/**
 * How often a running location re-reads the global runtime state. Settings and
 * the session scope can be changed from any location (or another process
 * sharing the same storage), so a cached value must expire eventually. A
 * second keeps the hot path free of storage reads while a change still reaches
 * every active session promptly.
 */
export const RUNTIME_REFRESH_MS = 1_000

export type RuntimeReader = {
  readonly settings: () => Promise<unknown>
  readonly scope: () => Promise<unknown>
}

export type RuntimeStateOptions = {
  readonly ttlMs?: number
  readonly now?: () => number
  readonly onError?: (source: "settings" | "scope", error: unknown) => void
}

export type RuntimeState = {
  readonly effective: EffectiveSettings
  readonly overrides: SettingsOverrides
  readonly scope: SessionScope
  refresh(force?: boolean): Promise<void>
  applySettings(overrides: SettingsOverrides): void
  applyScope(scope: SessionScope): void
  reset(): void
}

type Slot<T> = {
  readonly value: T
  refresh(force?: boolean): Promise<void>
  set(value: T): void
  reset(): void
}

type SlotOptions<T> = {
  readonly ttlMs: number
  readonly now: () => number
  readonly onError?: (error: unknown) => void
  readonly onChange?: (value: T) => void
}

/**
 * A small read-through cache for one stored value. It never reads on the hot
 * path while the value is fresh, deduplicates concurrent reads, and lets a
 * local update win over a read that was already in flight.
 */
function createSlot<T>(
  initial: T,
  read: () => Promise<unknown>,
  parse: (raw: unknown) => T,
  options: SlotOptions<T>,
): Slot<T> {
  let value = initial
  let readAt = Number.NEGATIVE_INFINITY
  let revision = 0
  let inFlight: Promise<void> | null = null
  let inFlightId = 0
  let callSeq = 0
  let lastReadStart = 0
  let lastError: string | null = null

  const apply = (next: T): void => {
    value = next
    options.onChange?.(next)
  }

  const refresh = async (force = false): Promise<void> => {
    if (!force && options.now() - readAt < options.ttlMs) return

    const call = ++callSeq
    if (inFlight !== null) {
      await inFlight.catch(() => {})
      // A non-forced caller is satisfied by the read that just finished. A
      // forced caller reuses it only when it started after this call began.
      if (!force) return
      if (lastReadStart > call) return
    }
    if (!force && options.now() - readAt < options.ttlMs) return

    const startedRevision = revision
    const id = ++callSeq
    lastReadStart = id
    inFlightId = id
    // Mark the attempt now: a failed read backs off for one TTL instead of
    // hammering storage on every model request.
    readAt = options.now()

    const pending = (async () => {
      try {
        const next = parse(await read())
        lastError = null
        if (startedRevision !== revision) return
        apply(next)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message !== lastError) {
          lastError = message
          options.onError?.(error)
        }
      } finally {
        if (inFlightId === id) {
          inFlight = null
          inFlightId = 0
        }
      }
    })()

    inFlight = pending
    return pending
  }

  const set = (next: T): void => {
    revision += 1
    readAt = options.now()
    lastError = null
    apply(next)
  }

  return {
    get value() {
      return value
    },
    refresh,
    set,
    reset: () => set(initial),
  }
}

/**
 * The runtime state shared by every hook: the effective settings and the
 * session scope. Both are global (stored in the plugin's server-side storage),
 * but each location loads its own copy. The TTL is what lets a running
 * location observe a change made by another one without reading storage on
 * every request.
 */
export function createRuntimeState(
  options: Options,
  read: RuntimeReader,
  state: RuntimeStateOptions = {},
): RuntimeState {
  const ttlMs = state.ttlMs ?? RUNTIME_REFRESH_MS
  const now = state.now ?? Date.now
  let effective = mergeSettings(options, {})

  const settings = createSlot<SettingsOverrides>(
    {},
    read.settings,
    (raw) => parseOverrides(raw) ?? {},
    {
      ttlMs,
      now,
      onError: (error) => state.onError?.("settings", error),
      onChange: (next) => {
        effective = mergeSettings(options, next)
      },
    },
  )

  const scope = createSlot<SessionScope>(
    emptySessionScope(),
    read.scope,
    parseSessionScope,
    {
      ttlMs,
      now,
      onError: (error) => state.onError?.("scope", error),
    },
  )

  return {
    get effective() {
      return effective
    },
    get overrides() {
      return settings.value
    },
    get scope() {
      return scope.value
    },
    async refresh(force = false) {
      await Promise.all([settings.refresh(force), scope.refresh(force)])
    },
    applySettings(next) {
      settings.set(next)
    },
    applyScope(next) {
      scope.set(next)
    },
    reset() {
      settings.reset()
      scope.reset()
    },
  }
}
