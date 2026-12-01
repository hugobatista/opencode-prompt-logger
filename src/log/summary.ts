import type { LogRecord, ModelRef, SummaryFields } from "./types"

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

/** Keep only the small, stable fields of a model reference. */
export function modelRef(value: unknown): ModelRef | null {
  if (value === null || typeof value !== "object") return null
  const record = value as Record<string, unknown>
  const model: { providerID?: string; id?: string; variant?: string } = {}
  if (typeof record.providerID === "string") model.providerID = record.providerID
  if (typeof record.id === "string") model.id = record.id
  if (typeof record.variant === "string") model.variant = record.variant
  return Object.keys(model).length === 0 ? null : model
}

/**
 * The list entry for a record the writer just serialised. It copies strings
 * and a tiny model reference; it never retains the prompt, the messages or the
 * HTTP body, and it never re-serialises the record.
 */
export function summarizeRecord(record: LogRecord, at: string): SummaryFields {
  return {
    at,
    type: stringOrNull(record.type),
    kind: stringOrNull(record.kind),
    sessionID: stringOrNull(record.sessionID),
    agent: stringOrNull(record.agent),
    model: modelRef(record.model),
    url: stringOrNull(record.url),
  }
}
