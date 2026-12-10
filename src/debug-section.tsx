import { Show, type Accessor } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { formatBytes, type DebugInfo } from "./debug-client"
export type DebugSectionProps = {
  readonly debug: Accessor<boolean>
  readonly onToggle: (enabled: boolean) => void
  readonly info: Accessor<DebugInfo | undefined>
  readonly onClear: () => Promise<void>
}

/**
 * The normalized Debug section: one switch, the server log path with copy and
 * reveal actions, and a clear action. The version/About section stays last.
 */
export function DebugSection(props: DebugSectionProps) {
  const plugin = usePlugin()
  const ui = plugin.ui

  async function copyPath() {
    const value = props.info()?.path
    if (value === undefined) return
    try {
      await plugin.system.copy(value)
      plugin.toast.show({ title: "Prompt logger", description: "Debug log path copied to the clipboard." })
    } catch {
      plugin.toast.show({
        title: "Prompt logger",
        description: "Could not copy the debug log path.",
        variant: "error",
      })
    }
  }

  async function revealPath() {
    const value = props.info()?.path
    if (value === undefined) return
    if (plugin.desktop !== undefined) {
      try {
        if (await plugin.desktop.reveal(value)) return
      } catch {
        // Fall through to copying the path.
      }
    }
    await copyPath()
  }

  async function clearLog() {
    try {
      await props.onClear()
      plugin.toast.show({ title: "Prompt logger", description: "Debug log cleared." })
    } catch {
      plugin.toast.show({
        title: "Prompt logger",
        description: "Could not clear the debug log.",
        variant: "error",
      })
    }
  }

  return (
    <ui.SettingsSection title="Debug">
      <ui.SettingsRow
        id="prompt-logger-debug"
        title="Debug logging"
        description="Write [prompt-logger] diagnostic lines to the log file on the server. The log never includes prompts, command output, tokens or credentials."
      >
        <ui.Switch
          label="Debug logging"
          hideLabel
          checked={props.debug()}
          onChange={props.onToggle}
        />
      </ui.SettingsRow>
      <ui.SettingsRow
        id="prompt-logger-debug-path"
        title="Log file"
        description={
          <Show when={props.info()} fallback={<span>Loading…</span>}>
            {(info: Accessor<DebugInfo>) => <span>{`${info().path} · ${formatBytes(info().bytes)}`}</span>}
          </Show>
        }
      >
        <div style={{ display: "flex", gap: "6px" }}>
          <ui.Button size="small" variant="ghost" onClick={() => void copyPath()}>
            Copy
          </ui.Button>
          <ui.Button size="small" variant="ghost" onClick={() => void revealPath()}>
            Reveal
          </ui.Button>
        </div>
      </ui.SettingsRow>
      <ui.SettingsRow
        id="prompt-logger-debug-clear"
        title="Clear debug log"
        description="Remove the current debug log file. The next debug line creates it again."
      >
        <ui.Button size="small" variant="danger" onClick={() => void clearLog()}>
          Clear
        </ui.Button>
      </ui.SettingsRow>
    </ui.SettingsSection>
  )
}
