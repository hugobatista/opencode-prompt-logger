
const DebugWrite = {
  type: "object",
  properties: {
    level: { type: "string", enum: ["debug", "warn", "error"] },
    message: { type: "string" },
    details: { type: "string" },
  },
  required: ["level", "message"],
  additionalProperties: false,
} as const

export type DebugInfo = {
  readonly path: string
  readonly bytes: number
}

const InfoOutput = {
  type: "object",
  properties: {
    path: { type: "string" },
    bytes: { type: "number" },
  },
  required: ["path", "bytes"],
  additionalProperties: false,
} as const

const Empty = { type: "object", additionalProperties: false } as const

/**
 * The shared debug contract: every surface reports lines to the server, which
 * owns the log file, and the settings page reads its path and clears it.
 */
export const PromptLoggerDebugContract = {
  id: "prompt-logger.debug",
  methods: {
    info: { input: Empty, output: InfoOutput },
    write: { input: DebugWrite, output: Empty },
    clear: { input: Empty, output: Empty },
  },
  events: {},
} as const
