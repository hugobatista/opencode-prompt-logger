import { Rpc } from "@opencode/plugin/rpc"
import type { EffectiveSettings, SettingOrigin, SettingsOverrides } from "./settings"
import type { IndexState, LogSource, LogSummary } from "./log/types"
import type { SearchMatch } from "./log/read"
import type { TruncateTarget } from "./log/maintain"

export const CONTRACT_VERSION = 2

export type FileStatusView = {
  readonly path: string
  readonly exists: boolean
  readonly bytes: number
  readonly mtimeMs: number | null
  readonly regular: boolean
  readonly symlink: boolean
  readonly mode: number | null
  readonly directoryMode: number | null
  readonly warnings: readonly string[]
}

export type IndexView = {
  readonly armed: boolean
  readonly state: IndexState
  readonly entries: number
  readonly scannedTo: number
  readonly size: number
  readonly capped: boolean
  readonly lastScanMs: number
  readonly error: string | null
}

export type StatusResponse = {
  readonly version: number
  readonly format: "v1" | "v2"
  readonly file: FileStatusView
  readonly backup: FileStatusView
  readonly settings: {
    readonly enabled: { readonly value: boolean; readonly origin: SettingOrigin }
    readonly http: { readonly value: boolean; readonly origin: SettingOrigin }
    readonly rotateBytes: { readonly value: number; readonly origin: SettingOrigin }
    readonly file: { readonly value: string; readonly origin: "config" | "default" }
    readonly maintenance: boolean
    /** Runtime retention age limit in days (0 = unlimited). */
    readonly retentionMaxAgeDays: { readonly value: number; readonly origin: SettingOrigin }
    /** Runtime session-count limit (0 = unlimited). */
    readonly retentionMaxSessions: { readonly value: number; readonly origin: SettingOrigin }
    /** Effective v2 retention policy. `null` means unlimited. */
    readonly retention: {
      readonly maxTotalBytes: number | null
      readonly maxAgeDays: number
      readonly maxSessions: number | null
    }
  }
  readonly index: IndexView
  readonly lastWriteAt: string | null
  readonly lastWriteError: { readonly at: string; readonly code?: string; readonly message: string } | null
}

export type ListRequest = {
  readonly source?: LogSource
  readonly sessionID?: string
  readonly type?: string
  readonly kind?: string
  readonly agent?: string
  readonly model?: string
  readonly query?: string
  readonly limit?: number
  readonly before?: number
  readonly cursor?: string
}

export type ListResponse = {
  readonly entries: readonly LogSummary[]
  readonly hasMore: boolean
  readonly indexing: boolean
  readonly capped: boolean
  readonly records: number
  readonly scannedTo: number
  readonly size: number
  readonly error: string | null
  readonly warnings: readonly string[]
}

export type ReadRequest = {
  readonly source?: LogSource
  readonly key?: string
  readonly offset?: number
  readonly bytes?: number
  readonly maxBytes?: number
}

export type ReadResponse = {
  readonly record: unknown | null
  readonly raw?: string
  readonly bytes: number
  readonly truncated: boolean
  readonly stale: boolean
  readonly parseError: boolean
  /** Concrete v2 files backing this record, for "Reveal" actions. */
  readonly paths?: {
    readonly session?: string
    readonly requests?: string
    readonly body?: string
  }
}

export type SearchRequest = {
  readonly source?: LogSource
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
  readonly indexing: boolean
  readonly scannedBytes: number
  readonly skipped: number
  readonly capped: boolean
  readonly error: string | null
}

export type TruncateRequest = {
  readonly target: TruncateTarget
  /** v2: the session whose directory is deleted by `current`. */
  readonly sessionID?: string
  readonly confirm: true
}

export type TruncateResponse = {
  readonly target: TruncateTarget
  readonly bytesFreed: number
}

export type RotateRequest = {
  readonly confirm: true
}

export type RotateResponse = {
  readonly rotated: boolean
  readonly bytes: number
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

export type ChangedReason = "append" | "rotate" | "truncate" | "indexed" | "error"

export type ChangedEvent = {
  readonly file: string
  readonly size: number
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
    offset: { type: "number" },
    bytes: { type: "number" },
    at: nullableString,
    type: nullableString,
    kind: nullableString,
    sessionID: nullableString,
    agent: nullableString,
    model: modelSchema,
    url: nullableString,
    key: { type: "string" },
    cursor: { type: "string" },
    messages: { type: "number" },
    bodyBytes: { type: "number" },
    hasBody: { type: "boolean" },
  },
  required: ["offset", "bytes", "at", "type", "kind", "sessionID", "agent", "model", "url"],
  additionalProperties: false,
} as const

const fileStatusSchema = {
  type: "object",
  properties: {
    path: { type: "string" },
    exists: { type: "boolean" },
    bytes: { type: "number" },
    mtimeMs: { anyOf: [{ type: "number" }, { type: "null" }] },
    regular: { type: "boolean" },
    symlink: { type: "boolean" },
    mode: { anyOf: [{ type: "number" }, { type: "null" }] },
    directoryMode: { anyOf: [{ type: "number" }, { type: "null" }] },
    warnings: { type: "array", items: { type: "string" } },
  },
  required: ["path", "exists", "bytes", "mtimeMs", "regular", "symlink", "mode", "directoryMode", "warnings"],
  additionalProperties: false,
} as const

const indexSchema = {
  type: "object",
  properties: {
    armed: { type: "boolean" },
    state: { type: "string", enum: ["cold", "scanning", "warm", "error"] },
    entries: { type: "number" },
    scannedTo: { type: "number" },
    size: { type: "number" },
    capped: { type: "boolean" },
    lastScanMs: { type: "number" },
    error: nullableString,
  },
  required: ["armed", "state", "entries", "scannedTo", "size", "capped", "lastScanMs", "error"],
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

const fileSettingSchema = {
  type: "object",
  properties: {
    value: { type: "string" },
    origin: { type: "string", enum: ["config", "default"] },
  },
  required: ["value", "origin"],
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
  source: { type: "string", enum: ["current", "backup"] },
  sessionID: { type: "string", maxLength: 200 },
  type: { type: "string", maxLength: 80 },
  kind: { type: "string", maxLength: 80 },
  agent: { type: "string", maxLength: 200 },
  model: { type: "string", maxLength: 200 },
  query: { type: "string", maxLength: 200 },
} as const

const sourceSchema = { type: "string", enum: ["current", "backup"] } as const

export const PromptLogger = Rpc.define({
  id: "prompt-logger",
  methods: {
    status: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: {
        type: "object",
        properties: {
          version: { type: "number" },
          format: { type: "string", enum: ["v1", "v2"] },
          file: fileStatusSchema,
          backup: fileStatusSchema,
          settings: {
            type: "object",
            properties: {
              enabled: settingSchema,
              http: settingSchema,
              rotateBytes: settingSchema,
              file: fileSettingSchema,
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
              "rotateBytes",
              "file",
              "maintenance",
              "retentionMaxAgeDays",
              "retentionMaxSessions",
              "retention",
            ],
            additionalProperties: false,
          },
          index: indexSchema,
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
        required: ["version", "format", "file", "backup", "settings", "index", "lastWriteAt", "lastWriteError"],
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
          before: { type: "number" },
          cursor: { type: "string" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          entries: { type: "array", items: summarySchema },
          hasMore: { type: "boolean" },
          indexing: { type: "boolean" },
          capped: { type: "boolean" },
          records: { type: "number" },
          scannedTo: { type: "number" },
          size: { type: "number" },
          error: nullableString,
          warnings: { type: "array", items: { type: "string" } },
        },
        required: ["entries", "hasMore", "indexing", "capped", "records", "scannedTo", "size", "error", "warnings"],
        additionalProperties: false,
      },
      errors,
    },
    read: {
      input: {
        type: "object",
        properties: {
          source: sourceSchema,
          key: { type: "string", maxLength: 300 },
          offset: { type: "number" },
          bytes: { type: "number" },
          maxBytes: { type: "number" },
        },
        // Either `key` (v2) or `offset`+`bytes` (v1). The handler validates
        // this: the RPC schema combinator cannot intersect anyOf branches.
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          record: {},
          raw: { type: "string" },
          bytes: { type: "number" },
          truncated: { type: "boolean" },
          stale: { type: "boolean" },
          parseError: { type: "boolean" },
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
        required: ["record", "bytes", "truncated", "stale", "parseError"],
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
          indexing: { type: "boolean" },
          scannedBytes: { type: "number" },
          skipped: { type: "number" },
          capped: { type: "boolean" },
          error: nullableString,
        },
        required: ["matches", "partial", "indexing", "scannedBytes", "skipped", "capped", "error"],
        additionalProperties: false,
      },
      errors,
    },
    truncate: {
      input: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["current", "backup", "all"] },
          sessionID: { type: "string", maxLength: 200 },
          confirm: { type: "boolean", enum: [true] },
        },
        required: ["target", "confirm"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["current", "backup", "all"] },
          bytesFreed: { type: "number" },
        },
        required: ["target", "bytesFreed"],
        additionalProperties: false,
      },
      errors,
    },
    rotate: {
      input: {
        type: "object",
        properties: { confirm: { type: "boolean", enum: [true] } },
        required: ["confirm"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { rotated: { type: "boolean" }, bytes: { type: "number" } },
        required: ["rotated", "bytes"],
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
              rotateBytes: { anyOf: [{ type: "boolean", enum: [false] }, { type: "number" }] },
              retentionMaxAgeDays: { type: "number" },
              retentionMaxSessions: { type: "number" },
            },
            additionalProperties: false,
          },
          effective: {
            type: "object",
            properties: {
              enabled: { type: "boolean" },
              http: { type: "boolean" },
              rotateBytes: { type: "number" },
              retentionMaxAgeDays: { type: "number" },
              retentionMaxSessions: { type: "number" },
            },
            required: ["enabled", "http", "rotateBytes", "retentionMaxAgeDays", "retentionMaxSessions"],
            additionalProperties: false,
          },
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
          effective: {
            type: "object",
            properties: {
              enabled: { type: "boolean" },
              http: { type: "boolean" },
              rotateBytes: { type: "number" },
              retentionMaxAgeDays: { type: "number" },
              retentionMaxSessions: { type: "number" },
            },
            required: ["enabled", "http", "rotateBytes", "retentionMaxAgeDays", "retentionMaxSessions"],
            additionalProperties: false,
          },
        },
        required: ["overrides", "effective"],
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
          file: { type: "string" },
          size: { type: "number" },
          reason: { type: "string", enum: ["append", "rotate", "truncate", "indexed", "error"] },
          at: { type: "string" },
        },
        required: ["file", "size", "reason", "at"],
        additionalProperties: false,
      },
    },
  },
})
