/** @jsxImportSource solid-js */
import { Show, createMemo } from "solid-js"
import { usePlugin, type MountedSession } from "@opencode/plugin/gui"
import { loggingIndicator } from "../logging-indicator"
import { createLoggingState } from "./logging-state"
import { recordIcon, type RecordIcons } from "./record-icon"

export type LogHeaderIcons = RecordIcons

type HeaderInput = {
  readonly session: MountedSession
  readonly compact: boolean
}

/**
 * The session-header entry point. The record mark carries the effective state:
 * filled while this session is recorded, half-filled when a limited scope
 * excludes it, and hollow when logging is off. The tooltip spells out which
 * one it is; the button still opens the panel rather than toggling logging.
 */
export function LogHeaderButton(props: {
  readonly input: HeaderInput
  readonly icons: LogHeaderIcons
}) {
  const ctx = usePlugin()

  const logging = createLoggingState(() => {
    const session = props.input.session
    return { client: session.server.client, location: { directory: session.directory } }
  })

  const indicator = createMemo(() => {
    const current = logging.state()
    if (current === undefined || !current.master) return undefined
    return loggingIndicator({ ...current, sessionID: props.input.session.id })
  })

  const tone = () => indicator()?.tone ?? "unknown"

  const icon = () => recordIcon(tone(), props.icons)

  const detail = () => {
    const current = indicator()
    if (current !== undefined) return current.detail
    if (logging.unavailable()) return "Prompt logger status is unavailable"
    return "Loading the prompt logger status…"
  }

  const open = () => {
    ctx.layout.open(`${ctx.id}:log`, props.input.session, { tab: "select" })
  }

  return (
    <Show when={logging.state()?.master !== false}>
    <ctx.ui.Tooltip value={detail()}>
      <Show
        when={props.input.compact !== true}
        fallback={
          <ctx.ui.IconButton
            size="small"
            variant="ghost-muted"
            icon={icon()}
            label={`Prompt log: ${detail()}`}
            class={`pl-status-chip pl-status-${tone()}`}
            onClick={open}
          />
        }
      >
        <ctx.ui.Button
          size="small"
          variant={tone() === "recording" ? "ghost" : "ghost-muted"}
          icon={icon()}
          class={`pl-status-chip pl-status-${tone()}`}
          onClick={open}
        >
          Prompt log
        </ctx.ui.Button>
      </Show>
    </ctx.ui.Tooltip>
    </Show>
  )
}
