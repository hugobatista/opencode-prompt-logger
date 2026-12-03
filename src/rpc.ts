import { Rpc } from "@opencode/plugin/rpc"
import type { SessionScope, SessionScopeChange } from "./session-scope"
import type { EffectiveSettings, SettingOrigin, SettingsOverrides } from "./settings"
import type { LogSummary, SearchMatch } from "./log/types"

export const CONTRACT_VERSION = 5

export type StoreStatusView = {
  readonly path: string
  readonly exists: boolean
  readonly bytes: number
  readonly mtimeMs: number | null
  /** True when the store root is a directory. */
  readonly directory: boolean
  readonly symlink: boolean
  readonly mode: number | null
  readonly directoryMode: number | null
  readonly warnings: readonly string[]
}

export type CacheView = {
  readonly requests: number
  readonly requestBytes: number
  readonly lastScanMs: number
  readonly error: string | null
}

export type StatusResponse = {
  readonly version: number
  readonly store: StoreStatusView
  readonly settings: {
    readonly enabled: { readonly value: boolean; readonly origin: SettingOrigin }
    readonly http: { readonly value: boolean; readonly origin: SettingOrigin }
    readonly diskBudget: { readonly value: number; readonly origin: SettingOrigin }
    readonly directory: { readonly value: string; readonly origin: "config" | "default" }
    readonly maintenance: boolean
    /** Runtime retention age limit in days (0 = unlimited). */
    readonly retentionMaxAgeDays: { readonly value: number; readonly origin: SettingOrigin }
    /** Runtime session-count limit (0 = unlimited). */
    readonly retentionMaxSessions: { readonly value: number; readonly origin: SettingOrigin }
    /** Effective retention policy. `null` means unlimited. */
    readonly retention: {
      readonly maxTotalBytes: number | null
      readonly maxAgeDays: number
      readonly maxSessions: number | null
    }
  }
  /** Which sessions are written while logging is enabled. */
  readonly sessionScope: SessionScope
  readonly cache: CacheView
  readonly lastWriteAt: string | null
  readonly lastWriteError: { readonly at: string; readonly code?: string; readonly message: string } | null
}

export type ListRequest = {
  readonly sessionID?: string
  readonly type?: string
  readonly kind?: string
  readonly agent?: string
  readonly model?: string
  readonly query?: string
  readonly limit?: number
  readonly cursor?: string
}

export type ListResponse = {
  readonly entries: readonly LogSummary[]
  readonly hasMore: boolean
  readonly records: number
  readonly error: string | null
}

export type ReadRequest = {
  /** Opaque v2 request key from the list. */
  readonly key: string
  /**
   * Read budget in bytes. Omit for the preview budget; an explicit
   * "load complete entry" may ask for up to `MAX_FULL_RECORD_BYTES`.
   */
  readonly maxBytes?: number
}

export type ReadResponse = {
  readonly record: unknown
  readonly bytes: number
  readonly truncated: boolean
  /** A larger `maxBytes` could return more of the same request. */
  readonly moreAvailable?: boolean
  /** Logical size of the complete request, including the decoded body. */
  readonly fullBytes?: number
  /** Concrete files backing this record, for "Reveal" actions. */
  readonly paths?: {
    readonly session?: string
    readonly requests?: string
    readonly body?: string
  }
}

export type SearchRequest = {
  readonly sessionID?: string
  readonly type?: string
  readonly kind?: string
  readonly agent?: string
  readonly model?: string
  readonly query: string
  readonly limit?: number
  readonly ignoreCase?: boolean
  readonly budgetBytes?: number
  readonly budgetMs?: number
}

export type SearchResponse = {
  readonly matches: readonly SearchMatch[]
  readonly partial: boolean
  readonly scannedBytes: number
  readonly skipped: number
  readonly error: string | null
}

export type TruncateTarget = "current" | "all"

export type TruncateRequest = {
  readonly target: TruncateTarget
  /** The session whose directory is deleted by `current`. */
  readonly sessionID?: string
  readonly confirm: true
}

export type TruncateResponse = {
  readonly target: TruncateTarget
  readonly bytesFreed: number
}

export type UpdateSettingsRequest = SettingsOverrides

export type UpdateSettingsResponse = {
  readonly overrides: SettingsOverrides
  readonly effective: EffectiveSettings
}

export type ResetSettingsResponse = {
  readonly overrides: SettingsOverrides
  readonly effective: EffectiveSettings
}

/** The scope transition accepted by `updateSessionScope`. */
export type UpdateSessionScopeRequest = SessionScopeChange

export type UpdateSessionScopeResponse = {
  readonly sessionScope: SessionScope
  /** Selecting a session while logging is off turns the master switch on. */
  readonly effective: EffectiveSettings
}

export type ChangedReason = "append" | "truncate" | "error"

export type ChangedEvent = {
  /** The store root, not a single file. */
  readonly store: string
  readonly reason: ChangedReason
  readonly at: string
}

const nullableString = { type: ["string", "null"] } as const
const modelSchema = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      properties: {
        providerID: { type: "string" },
        id: { type: "string" },
        variant: { type: "string" },
      },
      additionalProperties: false,
    },
  ],
} as const

const summarySchema = {
  type: "object",
  properties: {
    key: { type: "string" },
    cursor: { type: "string" },
    bytes: { type: "number" },
    at: nullableString,
    type: nullableString,
    kind: nullableString,
    sessionID: nullableString,
    agent: nullableString,
    model: modelSchema,
    url: nullableString,
    messages: { type: "number" },
    bodyBytes: { type: "number" },
    hasBody: { type: "boolean" },
  },
  required: ["key", "cursor", "bytes", "at", "type", "kind", "sessionID", "agent", "model", "url"],
  additionalProperties: false,
} as const

const storeStatusSchema = {
  type: "object",
  properties: {
    path: { type: "string" },
    exists: { type: "boolean" },
    bytes: { type: "number" },
    mtimeMs: { anyOf: [{ type: "number" }, { type: "null" }] },
    directory: { type: "boolean" },
    symlink: { type: "boolean" },
    mode: { anyOf: [{ type: "number" }, { type: "null" }] },
    directoryMode: { anyOf: [{ type: "number" }, { type: "null" }] },
    warnings: { type: "array", items: { type: "string" } },
  },
  required: ["path", "exists", "bytes", "mtimeMs", "directory", "symlink", "mode", "directoryMode", "warnings"],
  additionalProperties: false,
} as const

const cacheSchema = {
  type: "object",
  properties: {
    requests: { type: "number" },
    requestBytes: { type: "number" },
    lastScanMs: { type: "number" },
    error: nullableString,
  },
  required: ["requests", "requestBytes", "lastScanMs", "error"],
  additionalProperties: false,
} as const

const settingSchema = {
  type: "object",
  properties: {
    value: { anyOf: [{ type: "boolean" }, { type: "number" }] },
    origin: { type: "string", enum: ["config", "override"] },
  },
  required: ["value", "origin"],
  additionalProperties: false,
} as const

const directorySettingSchema = {
  type: "object",
  properties: {
    value: { type: "string" },
    origin: { type: "string", enum: ["config", "default"] },
  },
  required: ["value", "origin"],
  additionalProperties: false,
} as const

const sessionScopeSchema = {
  type: "object",
  properties: {
    mode: { type: "string", enum: ["all", "only"] },
    sessions: { type: "array", items: { type: "string", maxLength: 200 } },
    max: { type: "number" },
  },
  required: ["mode", "sessions", "max"],
  additionalProperties: false,
} as const

const effectiveSchema = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    http: { type: "boolean" },
    diskBudget: { type: "number" },
    retentionMaxAgeDays: { type: "number" },
    retentionMaxSessions: { type: "number" },
  },
  required: ["enabled", "http", "diskBudget", "retentionMaxAgeDays", "retentionMaxSessions"],
  additionalProperties: false,
} as const

const errorSchema = {
  type: "object",
  properties: { message: { type: "string" } },
  additionalProperties: false,
} as const

const errors = {
  io: errorSchema,
  not_found: errorSchema,
  bad_request: errorSchema,
  forbidden: errorSchema,
} as const

const filtersSchema = {
  sessionID: { type: "string", maxLength: 200 },
  type: { type: "string", maxLength: 80 },
  kind: { type: "string", maxLength: 80 },
  agent: { type: "string", maxLength: 200 },
  model: { type: "string", maxLength: 200 },
  query: { type: "string", maxLength: 200 },
} as const

export const PromptLogger = Rpc.define({
  id: "prompt-logger",
  methods: {
    status: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          version: { type: "number" },
          store: storeStatusSchema,
          settings: {
            type: "object",
            properties: {
              enabled: settingSchema,
              http: settingSchema,
              diskBudget: settingSchema,
              directory: directorySettingSchema,
              maintenance: { type: "boolean" },
              retentionMaxAgeDays: settingSchema,
              retentionMaxSessions: settingSchema,
              retention: {
                type: "object",
                properties: {
                  maxTotalBytes: { anyOf: [{ type: "number" }, { type: "null" }] },
                  maxAgeDays: { type: "number" },
                  maxSessions: { anyOf: [{ type: "number" }, { type: "null" }] },
                },
                required: ["maxTotalBytes", "maxAgeDays", "maxSessions"],
                additionalProperties: false,
              },
            },
            required: [
              "enabled",
              "http",
              "diskBudget",
              "directory",
              "maintenance",
              "retentionMaxAgeDays",
              "retentionMaxSessions",
              "retention",
            ],
            additionalProperties: false,
          },
          sessionScope: sessionScopeSchema,
          cache: cacheSchema,
          lastWriteAt: { anyOf: [{ type: "string" }, { type: "null" }] },
          lastWriteError: {
            anyOf: [
              { type: "null" },
              {
                type: "object",
                properties: {
                  at: { type: "string" },
                  code: { type: "string" },
                  message: { type: "string" },
                },
                required: ["at", "message"],
                additionalProperties: false,
              },
            ],
          },
        },
        required: ["version", "store", "settings", "sessionScope", "cache", "lastWriteAt", "lastWriteError"],
        additionalProperties: false,
      },
      errors,
    },
    list: {
      input: {
        type: "object",
        properties: {
          ...filtersSchema,
          limit: { type: "number" },
          cursor: { type: "string" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          entries: { type: "array", items: summarySchema },
          hasMore: { type: "boolean" },
          records: { type: "number" },
          error: nullableString,
        },
        required: ["entries", "hasMore", "records", "error"],
        additionalProperties: false,
      },
      errors,
    },
    read: {
      input: {
        type: "object",
        properties: {
          key: { type: "string", maxLength: 300 },
          maxBytes: { type: "number" },
        },
        required: ["key"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          record: {},
          bytes: { type: "number" },
          truncated: { type: "boolean" },
          moreAvailable: { type: "boolean" },
          fullBytes: { type: "number" },
          paths: {
            type: "object",
            properties: {
              session: { type: "string" },
              requests: { type: "string" },
              body: { type: "string" },
            },
            additionalProperties: false,
          },
        },
        required: ["record", "bytes", "truncated"],
        additionalProperties: false,
      },
      errors,
    },
    search: {
      input: {
        type: "object",
        properties: {
          ...filtersSchema,
          query: { type: "string", minLength: 1, maxLength: 500 },
          limit: { type: "number" },
          ignoreCase: { type: "boolean" },
          budgetBytes: { type: "number" },
          budgetMs: { type: "number" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          matches: {
            type: "array",
            items: {
              type: "object",
              properties: { entry: summarySchema, snippet: { type: "string" } },
              required: ["entry", "snippet"],
              additionalProperties: false,
            },
          },
          partial: { type: "boolean" },
          scannedBytes: { type: "number" },
          skipped: { type: "number" },
          error: nullableString,
        },
        required: ["matches", "partial", "scannedBytes", "skipped", "error"],
        additionalProperties: false,
      },
      errors,
    },
    truncate: {
      input: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["current", "all"] },
          sessionID: { type: "string", maxLength: 200 },
          confirm: { type: "boolean", enum: [true] },
        },
        required: ["target", "confirm"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["current", "all"] },
          bytesFreed: { type: "number" },
        },
        required: ["target", "bytesFreed"],
        additionalProperties: false,
      },
      errors,
    },
    updateSettings: {
      input: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          http: { type: "boolean" },
          diskBudget: { anyOf: [{ type: "boolean", enum: [false] }, { type: "number", minimum: 0 }] },
          // Deprecated alias kept for older clients.
          rotateBytes: { anyOf: [{ type: "boolean", enum: [false] }, { type: "number", minimum: 0 }] },
          retentionMaxAgeDays: { type: "number", minimum: 0 },
          retentionMaxSessions: { type: "number", minimum: 0 },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          overrides: {
            type: "object",
            properties: {
              enabled: { type: "boolean" },
              http: { type: "boolean" },
              diskBudget: { anyOf: [{ type: "boolean", enum: [false] }, { type: "number" }] },
              rotateBytes: { anyOf: [{ type: "boolean", enum: [false] }, { type: "number" }] },
              retentionMaxAgeDays: { type: "number" },
              retentionMaxSessions: { type: "number" },
            },
            additionalProperties: false,
          },
          effective: effectiveSchema,
        },
        required: ["overrides", "effective"],
        additionalProperties: false,
      },
      errors,
    },
    resetSettings: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          overrides: { type: "object", additionalProperties: true },
          effective: effectiveSchema,
        },
        required: ["overrides", "effective"],
        additionalProperties: false,
      },
      errors,
    },
    updateSessionScope: {
      input: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["all", "only"] },
          action: { type: "string", enum: ["only", "disarm", "clear"] },
          sessionID: { type: "string", maxLength: 200 },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          sessionScope: sessionScopeSchema,
          effective: effectiveSchema,
        },
        required: ["sessionScope", "effective"],
        additionalProperties: false,
      },
      errors,
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: {
          store: { type: "string" },
          reason: { type: "string", enum: ["append", "truncate", "error"] },
          at: { type: "string" },
        },
        required: ["store", "reason", "at"],
        additionalProperties: false,
      },
    },
  },
})
