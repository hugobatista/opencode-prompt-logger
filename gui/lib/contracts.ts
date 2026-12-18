import type { SessionScope, SessionScopeChange } from "./session-scope"
import {
  MAX_SETTINGS_DIRECTORY,
  MAX_SETTINGS_DISK_BUDGET,
  MAX_SETTINGS_RETENTION_DAYS,
  MAX_SETTINGS_RETENTION_SESSIONS,
  type Settings,
} from "./settings"
import type { LogSummary, SearchMatch } from "./log/types"
import type { SectionPreview } from "./view-model"

export const CONTRACT_VERSION = 8

export type VersionResponse = {
  readonly version: string
}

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

/** Settings plus the computed retention policy. */
export type StatusSettings = Settings & {
  /** Effective retention policy. `null` means unlimited. */
  readonly retention: {
    readonly maxTotalBytes: number | null
    readonly maxAgeDays: number
    readonly maxSessions: number | null
  }
}

export type StatusResponse = {
  readonly version: number
  readonly store: StoreStatusView
  readonly settings: StatusSettings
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

/**
 * Desktop detail preview. The GUI never receives the raw multi-megabyte
 * record: the server serialises the sections and sends only bounded text.
 */
export type SectionsRequest = {
  readonly key: string
}

export type SectionsResponse = {
  readonly sections: readonly SectionPreview[]
  readonly bytes: number
  readonly truncated: boolean
  readonly fullBytes?: number
  readonly paths?: {
    readonly session?: string
    readonly requests?: string
    readonly body?: string
  }
}

/**
 * Pull one bounded chunk. With `section` it returns the next chunk of that
 * expanded section; without it, it returns the next pretty-JSON copy chunk.
 */
export type ChunkRequest = {
  readonly key: string
  readonly chunk: number
  readonly section?: number
}

export type ChunkResponse = {
  readonly text: string
  readonly done: boolean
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

export type SettingsResponse = {
  readonly settings: Settings
  readonly sessionScope: SessionScope
}

export type SetSettingsRequest = {
  readonly settings: Settings
}

/** The scope transition accepted by `updateSessionScope`. */
export type UpdateSessionScopeRequest = SessionScopeChange

export type UpdateSessionScopeResponse = {
  readonly sessionScope: SessionScope
  /** Selecting a session while logging is off turns the capture switch on. */
  readonly settings: Settings
}

export type SettingsChangedEvent = SettingsResponse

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

const settingsSchema = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    capture: { type: "boolean" },
    http: { type: "boolean" },
    diskBudget: { type: "number", minimum: 0, maximum: MAX_SETTINGS_DISK_BUDGET },
    retentionMaxAgeDays: { type: "number", minimum: 0, maximum: MAX_SETTINGS_RETENTION_DAYS },
    retentionMaxSessions: { type: "number", minimum: 0, maximum: MAX_SETTINGS_RETENTION_SESSIONS },
    directory: { type: "string", maxLength: MAX_SETTINGS_DIRECTORY },
    maintenance: { type: "boolean" },
    debug: { type: "boolean" },
  },
  required: [
    "enabled",
    "capture",
    "http",
    "diskBudget",
    "retentionMaxAgeDays",
    "retentionMaxSessions",
    "directory",
    "maintenance",
    "debug",
  ],
  additionalProperties: false,
} as const

const statusSettingsSchema = {
  type: "object",
  properties: {
    ...settingsSchema.properties,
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
  required: [...settingsSchema.required, "retention"],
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

const settingsResponseSchema = {
  type: "object",
  properties: {
    settings: settingsSchema,
    sessionScope: sessionScopeSchema,
  },
  required: ["settings", "sessionScope"],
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

const recordPathsSchema = {
  type: "object",
  properties: {
    session: { type: "string" },
    requests: { type: "string" },
    body: { type: "string" },
  },
  additionalProperties: false,
} as const

const sectionPreviewSchema = {
  type: "object",
  properties: {
    title: { type: "string" },
    text: { type: "string" },
    tone: {
      type: "string",
      enum: ["metadata", "system", "messages", "tools", "http-meta", "http-body", "warning"],
    },
    language: { type: "string", enum: ["text", "json", "key-value"] },
    truncated: { type: "boolean" },
    expandable: { type: "boolean" },
  },
  required: ["title", "text", "expandable"],
  additionalProperties: false,
} as const

const chunkResponseSchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    done: { type: "boolean" },
  },
  required: ["text", "done"],
  additionalProperties: false,
} as const

const filtersSchema = {
  sessionID: { type: "string", maxLength: 200 },
  type: { type: "string", maxLength: 80 },
  kind: { type: "string", maxLength: 80 },
  agent: { type: "string", maxLength: 200 },
  model: { type: "string", maxLength: 200 },
  query: { type: "string", maxLength: 200 },
} as const

export const PromptLoggerContract = {
  id: "prompt-logger",
  methods: {
    version: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: { version: { type: "string" } },
        required: ["version"],
        additionalProperties: false,
      },
      errors,
    },
    status: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          version: { type: "number" },
          store: storeStatusSchema,
          settings: statusSettingsSchema,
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
    sections: {
      input: {
        type: "object",
        properties: { key: { type: "string", maxLength: 300 } },
        required: ["key"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          sections: { type: "array", items: sectionPreviewSchema },
          bytes: { type: "number" },
          truncated: { type: "boolean" },
          fullBytes: { type: "number" },
          paths: recordPathsSchema,
        },
        required: ["sections", "bytes", "truncated"],
        additionalProperties: false,
      },
      errors,
    },
    chunk: {
      input: {
        type: "object",
        properties: {
          key: { type: "string", maxLength: 300 },
          chunk: { type: "number", minimum: 0, maximum: 100_000 },
          section: { type: "number", minimum: 0, maximum: 10_000 },
        },
        required: ["key", "chunk"],
        additionalProperties: false,
      },
      output: chunkResponseSchema,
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
    getSettings: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: settingsResponseSchema,
      errors,
    },
    setSettings: {
      input: {
        type: "object",
        properties: { settings: settingsSchema },
        required: ["settings"],
        additionalProperties: false,
      },
      output: settingsResponseSchema,
      errors,
    },
    resetSettings: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: settingsResponseSchema,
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
          settings: settingsSchema,
        },
        required: ["sessionScope", "settings"],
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
    settingsChanged: {
      schema: settingsResponseSchema,
    },
  },
} as const
