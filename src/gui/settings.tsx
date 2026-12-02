/** @jsxImportSource solid-js */
import { Show, createMemo, createSignal } from "solid-js"
import { createLatest, usePlugin } from "@opencode/plugin/gui"
import { CONTRACT_VERSION } from "../rpc"
import type { SettingsOverrides } from "../settings"
import { promptLogApi } from "../rpc-client"
import { displayText, formatBytes } from "../view-model"

const ROTATE_PRESETS = [
  { value: "64", bytes: 64 * 1024 * 1024, label: "64 MB" },
  { value: "256", bytes: 256 * 1024 * 1024, label: "256 MB" },
  { value: "1024", bytes: 1024 * 1024 * 1024, label: "1 GB" },
  { value: "off", bytes: 0, label: "Never rotate" },
] as const

function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  if (cause !== null && typeof cause === "object" && "message" in cause) return String((cause as { message: unknown }).message)
  return "the prompt logger rpc is unavailable"
}

function warningLabel(warning: string): string {
  switch (warning) {
    case "file-permissions":
      return "the log is readable by other users"
    case "directory-permissions":
      return "the log directory is writable by others"
    case "symlink":
      return "the log path is a symlink"
    case "not-regular":
      return "the log path is not a regular file"
    default:
      return warning
  }
}

/**
 * Settings page: effective log settings, file health and the maintenance
 * actions. It never lists records; the session panel is the viewer.
 */
export function LogSettings() {
  const ctx = usePlugin()
  const [tick, setTick] = createSignal(0)
  const [busy, setBusy] = createSignal(false)

  const api = () => promptLogApi(ctx.client)
  const source = createMemo(() => {
    tick()
    return { client: ctx.client }
  })
  const status = createLatest(source, (value, signal) => promptLogApi(value.client).status(signal))

  function notify(title: string, description: string, variant: "default" | "success" | "error" = "default"): void {
    ctx.toast.show({ title, description: displayText(description, 800), variant })
  }

  function refresh(): void {
    setTick((value) => value + 1)
  }

  async function apply(input: SettingsOverrides): Promise<void> {
    setBusy(true)
    try {
      await api().updateSettings(input)
      notify("Prompt logger", "settings saved", "success")
      refresh()
    } catch (cause) {
      notify("Prompt logger", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function resetSettings(): Promise<void> {
    const confirmed = await ctx.dialogs.confirm({
      title: "Reset the prompt logger settings?",
      description: "Every runtime override is removed and the options in opencode.json(c) apply again.",
      confirm: "Reset",
      danger: true,
    })
    if (confirmed !== true) return
    setBusy(true)
    try {
      await api().resetSettings()
      notify("Prompt logger", "settings reset to the configuration file", "success")
      refresh()
    } catch (cause) {
      notify("Prompt logger", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function truncate(target: "current" | "backup" | "all"): Promise<void> {
    const what = target === "current" ? "the current log" : target === "backup" ? "the rotated backup" : "the current log and its backup"
    const confirmed = await ctx.dialogs.confirm({
      title: "Delete the prompt log?",
      description: `This removes ${what}. The action cannot be undone.`,
      confirm: "Delete",
      danger: true,
    })
    if (confirmed !== true) return
    setBusy(true)
    try {
      const result = await api().truncate(target)
      notify("Prompt logger", `removed ${formatBytes(result.bytesFreed)}`, "success")
      refresh()
    } catch (cause) {
      notify("Prompt logger", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function rotate(): Promise<void> {
    const confirmed = await ctx.dialogs.confirm({
      title: "Rotate the prompt log now?",
      description: "The current log becomes <file>.1 and the previous backup is replaced.",
      confirm: "Rotate",
      danger: true,
    })
    if (confirmed !== true) return
    setBusy(true)
    try {
      const result = await api().rotate()
      notify("Prompt logger", result.rotated ? `rotated ${formatBytes(result.bytes)}` : "there is no log to rotate", "success")
      refresh()
    } catch (cause) {
      notify("Prompt logger", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function copyPath(): Promise<void> {
    const path = status.latest?.file.path
    if (path === undefined) return
    try {
      await ctx.system.copy(path)
      notify("Prompt logger", "log path copied to the clipboard", "success")
    } catch (cause) {
      notify("Prompt logger", errorMessage(cause), "error")
    }
  }

  async function revealPath(): Promise<void> {
    const path = status.latest?.file.path
    if (path === undefined) return
    if (ctx.desktop !== undefined) {
      const revealed = await ctx.desktop.reveal(path)
      if (!revealed) await ctx.system.copy(path)
      return
    }
    await ctx.system.copy(path)
  }

  const rotateValue = createMemo<string | undefined>(() => {
    const value = status.latest?.settings.rotateBytes.value
    if (value === undefined) return undefined
    if (value === 0) return "off"
    const preset = ROTATE_PRESETS.find((entry) => entry.bytes === value)
    return preset?.value ?? "custom"
  })

  const rotateOptions = createMemo<readonly { value: string; label: string }[]>(() => {
    const options: { value: string; label: string }[] = ROTATE_PRESETS.map((preset) => ({
      value: preset.value,
      label: preset.value === "off" ? (isV2() ? "No budget" : preset.label) : preset.label,
    }))
    const value = status.latest?.settings.rotateBytes.value
    if (value !== undefined && value !== 0 && !ROTATE_PRESETS.some((preset) => preset.bytes === value)) {
      options.push({ value: "custom", label: `Custom (${formatBytes(value)})` })
    }
    return options
  })

  function changeRotation(value: string): void {
    if (value === "custom") return
    void apply({ rotateBytes: value === "off" ? false : Number(value) })
  }

  const warnings = createMemo(() => {
    const current = status.latest
    if (current === undefined) return []
    const list: string[] = []
    if (current.version !== CONTRACT_VERSION) {
      list.push(`the server plugin speaks contract ${current.version}; this viewer expects ${CONTRACT_VERSION}`)
    }
    for (const warning of current.file.warnings) list.push(warningLabel(warning))
    if (current.file.exists === false) list.push("the log file does not exist yet")
    if (current.index.error !== null) list.push(`index: ${current.index.error}`)
    if (current.lastWriteError !== null) list.push(`last write failed: ${current.lastWriteError.message}`)
    return [...new Set(list)].map((warning) => displayText(warning, 800))
  })

  const maintenance = () => status.latest?.settings.maintenance !== false
  const current = () => status.latest
  const isV2 = () => status.latest?.format === "v2"

  return (
    <ctx.ui.SettingsLayout
      title="Prompt logger"
      description="The assembled system prompt and raw provider bodies, stored on the server."
      actions={
        <ctx.ui.Button size="small" variant="ghost" onClick={refresh}>
          Refresh
        </ctx.ui.Button>
      }
    >
      <Show when={status.error !== undefined}>
        <div data-slot="pl-error" title={displayText(errorMessage(status.error), 800)}>
          {displayText(errorMessage(status.error), 800)}
        </div>
      </Show>

      <ctx.ui.SettingsSection title="Logging">
        <ctx.ui.SettingsRow
          id="enabled"
          title="Log model requests"
          description={`Registers the model-request hooks. Turning this off keeps the viewer available. Origin: ${
            current()?.settings.enabled.origin ?? "…"
          }.`}
        >
          <ctx.ui.Switch
            label="Log model requests"
            hideLabel
            checked={current()?.settings.enabled.value ?? false}
            disabled={busy() || current() === undefined}
            onChange={(checked) => void apply({ enabled: checked })}
          />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="http"
          title="Log HTTP bodies"
          description={`Adds the raw provider request body. It roughly doubles the volume. Origin: ${
            current()?.settings.http.origin ?? "…"
          }.`}
        >
          <ctx.ui.Switch
            label="Log HTTP bodies"
            hideLabel
            checked={current()?.settings.http.value ?? false}
            disabled={busy() || current() === undefined}
            onChange={(checked) => void apply({ http: checked })}
          />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="rotate"
          title={isV2() ? "Retention budget" : "Rotation point"}
          description={
            isV2()
              ? `Sessions are pruned to this total storage budget, oldest first. Origin: ${
                  current()?.settings.rotateBytes.origin ?? "…"
                }.`
              : `The current file becomes <file>.1; only one backup is kept. Origin: ${
                  current()?.settings.rotateBytes.origin ?? "…"
                }.`
          }
        >
          <ctx.ui.Select
            label={isV2() ? "Retention budget" : "Rotation point"}
            value={rotateValue()}
            placeholder="Loading…"
            options={rotateOptions()}
            disabled={busy() || current() === undefined}
            onChange={changeRotation}
          />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="reset"
          title="Reset to configuration"
          description="Remove every runtime override and use the options in opencode.json(c)."
        >
          <ctx.ui.Button size="small" variant="neutral" disabled={busy()} onClick={() => void resetSettings()}>
            Reset
          </ctx.ui.Button>
        </ctx.ui.SettingsRow>
      </ctx.ui.SettingsSection>

      <ctx.ui.SettingsSection title="Log storage">
        <ctx.ui.SettingsRow
          id="path"
          title={isV2() ? "Directory" : "Path"}
          description={<span data-slot="pl-path">{current() === undefined ? "loading…" : displayText(current()!.file.path, 500)}</span>}
        >
          <div data-slot="pl-row-actions">
            <ctx.ui.Button size="small" variant="ghost" onClick={() => void copyPath()}>
              Copy
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="ghost" onClick={() => void revealPath()}>
              Reveal
            </ctx.ui.Button>
          </div>
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="size"
          title="Size"
          description={
            current() === undefined
              ? "loading…"
              : isV2()
                ? formatBytes(current()!.file.bytes)
                : `${formatBytes(current()!.file.bytes)} · backup ${formatBytes(current()!.backup.bytes)}`
          }
        />
        <ctx.ui.SettingsRow
          id="index"
          title="Index"
          description={
            current() === undefined
              ? "loading…"
              : `${current()!.index.entries} ${isV2() ? "requests" : "records"} · ${current()!.index.state}${
                  current()!.index.capped ? " · capped" : ""
                }`
          }
        />
        <ctx.ui.SettingsRow
          id="maintenance"
          title="Maintenance"
          description="Set from the maintenance option in opencode.json(c); it is not changed by the viewer."
        >
          <span data-slot="pl-path">{maintenance() ? "enabled" : "disabled"}</span>
        </ctx.ui.SettingsRow>
        <Show when={warnings().length > 0}>
          <ctx.ui.SettingsRow
            id="warnings"
            title="Warnings"
            description={<span data-slot="pl-warning">{warnings().join(" · ")}</span>}
          />
        </Show>
      </ctx.ui.SettingsSection>

      <ctx.ui.SettingsSection
        title="Maintenance"
        footer={
          <Show when={!maintenance()}>
            <span data-slot="pl-warning">Maintenance is disabled in the configuration; the actions are read-only.</span>
          </Show>
        }
      >
        <Show when={!isV2()}>
          <ctx.ui.SettingsRow
            id="truncate-current"
            title="Truncate the current log"
            description="Empty the file in place; the backup is kept."
          >
            <ctx.ui.Button
              size="small"
              variant="danger"
              disabled={busy() || !maintenance()}
              onClick={() => void truncate("current")}
            >
              Truncate
            </ctx.ui.Button>
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow
            id="truncate-backup"
            title="Delete the rotated backup"
            description="Remove <file>.1 and reclaim its space."
          >
            <ctx.ui.Button
              size="small"
              variant="danger"
              disabled={busy() || !maintenance()}
              onClick={() => void truncate("backup")}
            >
              Delete backup
            </ctx.ui.Button>
          </ctx.ui.SettingsRow>
        </Show>
        <ctx.ui.SettingsRow
          id="truncate-all"
          title={isV2() ? "Delete all session logs" : "Truncate everything"}
          description={isV2() ? "Remove every session directory and its body blobs." : "Empty the current log and remove the backup."}
        >
          <ctx.ui.Button
            size="small"
            variant="danger"
            disabled={busy() || !maintenance()}
            onClick={() => void truncate("all")}
          >
            {isV2() ? "Delete all" : "Truncate all"}
          </ctx.ui.Button>
        </ctx.ui.SettingsRow>
        <Show when={!isV2()}>
          <ctx.ui.SettingsRow
            id="rotate-now"
            title="Rotate now"
            description="Move the current log to <file>.1, replacing the previous backup."
          >
            <ctx.ui.Button
              size="small"
              variant="danger"
              disabled={busy() || !maintenance()}
              onClick={() => void rotate()}
            >
              Rotate
            </ctx.ui.Button>
          </ctx.ui.SettingsRow>
        </Show>
      </ctx.ui.SettingsSection>
    </ctx.ui.SettingsLayout>
  )
}
