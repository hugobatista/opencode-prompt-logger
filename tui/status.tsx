/** @jsxImportSource @opentui/solid */
import { Show, createSignal } from "solid-js"
import type { Context } from "@opencode/plugin/tui/context"
import { loggingIndicator, type LoggingState } from "../gui/lib/logging-indicator"
import { promptLogApi } from "../protocol/rpc-client"

type Snapshot = LoggingState & { readonly master: boolean }

/**
 * The logging state shared by the Home and session footer badges.
 *
 * The server emits `settingsChanged` for every settings or scope write, so a
 * badge never polls. The one status read on startup covers a viewer opened
 * after logging was already configured; `server.connected` retries it after a
 * reconnect, when the first read may have raced the server.
 */
export function createLoggingSnapshot(ctx: Context): {
  readonly current: () => Snapshot | undefined
  readonly master: () => boolean
  readonly dispose: () => void
} {
  const [snapshot, setSnapshot] = createSignal<Snapshot>()
  const api = promptLogApi(ctx.client, ctx.location)
  let disposed = false

  const apply = (master: boolean, enabled: boolean, scope: Snapshot["scope"]): void => {
    if (disposed) return
    setSnapshot({ master, enabled, scope })
  }

  const refresh = async (): Promise<void> => {
    try {
      const status = await api.status()
      apply(status.settings.enabled, status.settings.capture, status.sessionScope)
    } catch {
      // The panel reports the full error when it opens. Keep the last known
      // state rather than flashing a misleading "off" badge.
    }
  }

  void refresh()

  let unsubscribeSettings = () => {}
  try {
    unsubscribeSettings = api.onSettingsChanged((event) => {
      apply(event.settings.enabled, event.settings.capture, event.sessionScope)
    })
  } catch {
    // The event stream is optional; the initial status read still works.
  }

  let unsubscribeConnected = () => {}
  try {
    if (typeof ctx.data?.on === "function") {
      unsubscribeConnected = ctx.data.on("server.connected", () => {
        void refresh()
      })
    }
  } catch {
    // The connection events are optional; the settings event and initial read
    // still cover a normal session.
  }

  return {
    current: snapshot,
    master: () => snapshot()?.master ?? false,
    dispose() {
      disposed = true
      unsubscribeSettings()
      unsubscribeConnected()
    },
  }
}

/**
 * The footer badge. It is absent while logging is off: presence itself is the
 * signal, and a permanent "off" chip would only take room from the footer.
 */
export function LoggingBadge(props: {
  readonly snapshot: () => Snapshot | undefined
  readonly theme: Context["theme"]
  readonly sessionID?: string
}) {
  const indicator = () => {
    const current = props.snapshot()
    if (current === undefined) return undefined
    return loggingIndicator({
      enabled: current.enabled,
      scope: current.scope,
      ...(props.sessionID === undefined ? {} : { sessionID: props.sessionID }),
    })
  }

  const visible = () => {
    if (!props.snapshot()?.master) return false
    const current = indicator()
    return current !== undefined && current.tone !== "off"
  }

  const color = () => {
    const tone = indicator()?.tone
    if (tone === "recording") return props.theme.text.feedback.success.base
    if (tone === "paused") return props.theme.text.feedback.warning.base
    return props.theme.text.muted
  }

  const label = () => {
    const current = indicator()
    if (current === undefined) return ""
    return `${current.tone === "paused" ? "◐" : "●"} ${current.label}`
  }

  return (
    <Show when={visible()}>
      <text fg={color()}>{label()}</text>
    </Show>
  )
}
