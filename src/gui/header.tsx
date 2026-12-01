/** @jsxImportSource solid-js */
import { usePlugin, type MountedSession } from "@opencode/plugin/gui"

/**
 * A small session-header entry point to the side panel. The panel tab, the
 * menu item and the command all open the same view; the header button makes it
 * discoverable in the session where the log is useful.
 */
export function LogHeaderButton(props: { readonly session: MountedSession }) {
  const ctx = usePlugin()

  return (
    <ctx.ui.Button
      size="small"
      variant="ghost-muted"
      icon="terminal"
      onClick={() => ctx.layout.open(`${ctx.id}:log`, props.session, { tab: "select" })}
    >
      Prompt log
    </ctx.ui.Button>
  )
}
