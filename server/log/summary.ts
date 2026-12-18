import type { ModelRef } from "../../gui/lib/log/types"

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


