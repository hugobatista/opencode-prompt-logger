import { createEffect, createSignal, onCleanup } from "solid-js"
import type { OpenCodeClient } from "@opencode/client"
import type { LoggingState } from "../logging-indicator"
import { promptLogApi, type RpcLocation } from "../rpc-client"

export type LoggingSource = {
  readonly client: OpenCodeClient
  readonly location?: RpcLocation
}

/**
 * Keep one logging state in sync with a server.
 *
 * A window can show sessions from different servers, so the source is a
 * function: when the routed session moves, the effect aborts the old status
 * read and event subscription and starts one for the new server. There is no
 * polling; settings changes arrive through `settingsChanged`.
 */
export function createLoggingState(source: () => LoggingSource | undefined): {
  readonly state: () => LoggingState | undefined
  readonly unavailable: () => boolean
} {
  const [state, setState] = createSignal<LoggingState>()
  const [unavailable, setUnavailable] = createSignal(false)

  createEffect(() => {
    const current = source()
    if (current === undefined) {
      setState(undefined)
      setUnavailable(false)
      return
    }

    const controller = new AbortController()
    const api = promptLogApi(current.client, current.location)
    setState(undefined)
    setUnavailable(false)

    void api
      .status(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        setState({ enabled: result.settings.enabled, scope: result.sessionScope })
      })
      .catch(() => {
        if (!controller.signal.aborted) setUnavailable(true)
      })

    let unsubscribe = () => {}
    try {
      unsubscribe = api.onSettingsChanged((event) => {
        if (controller.signal.aborted) return
        setUnavailable(false)
        setState({ enabled: event.settings.enabled, scope: event.sessionScope })
      }, controller.signal)
    } catch {
      // The event stream is optional; the initial status read still works.
    }

    onCleanup(() => {
      controller.abort()
      unsubscribe()
    })
  })

  return { state, unavailable }
}
