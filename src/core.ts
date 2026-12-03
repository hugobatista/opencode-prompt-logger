export type Options = {
  /**
   * Root of the per-session store. Defaults to the plugin's per-user state
   * directory. Each session gets its own directory with deduplicated messages,
   * system prompts, request lines and HTTP body blobs.
   */
  directory?: string
  /**
   * Retention. The total budget otherwise follows `diskBudget`; sessions
   * older than `maxAgeDays` and beyond `maxSessions` are removed.
   */
  retention?: {
    maxTotalBytes?: number | false
    maxAgeDays?: number
    maxSessions?: number
  }
  /**
   * Opt in to the raw HTTP body of every model request. Off by default: the
   * assembled request is recorded regardless, and bodies are usually the
   * largest part of the store.
   */
  http?: boolean
  /** Turn logging off: no writes, no output directory. The viewer RPC stays active. */
  enabled?: boolean
  /**
   * Total disk budget for the store. When it is passed, retention removes the
   * oldest sessions first. `false` (or `0`) means no byte budget; the age and
   * session limits still apply.
   */
  diskBudget?: number | false
  /** @deprecated Use `diskBudget`. Accepted so existing configurations keep working. */
  rotateBytes?: number | false
  /**
   * Allow the viewer to delete sessions. Defaults to `true`. Set `false` on a
   * shared server where the RPC should be read-only.
   */
  maintenance?: boolean
}

/** Default disk budget when no `diskBudget` option is configured: 256 MiB. */
export const DEFAULT_DISK_BUDGET = 256 * 1024 * 1024

/** Model request kinds captured through one hook each. */
export const CONTEXT_KINDS = ["context", "compaction", "generate", "title"] as const

export type ContextKind = (typeof CONTEXT_KINDS)[number]

/**
 * Structural view of the `context`, `compaction`, `generate` and `title` hook
 * events. `agent` and `tools` are only present on the kinds that carry them
 * (`title` has neither), so every field accepts the shape of the event it
 * actually receives.
 */
export type AssembledEvent = {
  readonly sessionID: string
  readonly model?: unknown
  readonly system?: unknown
  readonly messages?: unknown
  readonly agent?: unknown
  readonly tools?: Record<string, unknown>
}

/** Structural view of the `http.request` hook event. */
export type HttpEvent = {
  readonly sessionID: string
  readonly agent: unknown
  readonly model: unknown
  readonly kind: string
  readonly request: Request
}

export function isEnabled(options: Options): boolean {
  return options.enabled !== false
}

export function shouldLogHttp(options: Options): boolean {
  return options.http === true
}

/** Disk budget in bytes. `diskBudget` wins over the deprecated `rotateBytes`. */
export function resolveDiskBudget(options: Options): number {
  const value = options.diskBudget ?? options.rotateBytes
  if (value === false) return 0
  if (value === undefined) return DEFAULT_DISK_BUDGET
  return value > 0 ? Math.floor(value) : 0
}

export type WriteError = {
  readonly at: string
  readonly code?: string
  readonly message: string
}
