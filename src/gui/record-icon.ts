import type { IconName } from "@opencode/plugin/gui"
import type { LoggingIndicatorTone } from "../logging-indicator"

/** The record marks a plugin declares, by state. */
export type RecordIcons = {
  readonly on: IconName
  readonly paused: IconName
  readonly off: IconName
}

/** Pick the record mark for a state; unknown and off share the hollow mark. */
export function recordIcon(tone: LoggingIndicatorTone | "unknown", icons: RecordIcons): IconName {
  if (tone === "recording") return icons.on
  if (tone === "paused") return icons.paused
  return icons.off
}
