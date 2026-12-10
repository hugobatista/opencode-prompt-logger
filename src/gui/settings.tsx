/** @jsxImportSource solid-js */
import { Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { createLatest, usePlugin } from "@opencode/plugin/gui"
import { CONTRACT_VERSION, type UpdateSessionScopeRequest } from "../rpc"
import type { Settings } from "../settings"
import { PLUGIN_VERSION } from "../version"
import { createDebugClient, type DebugInfo } from "../debug-client"
import { DebugSection } from "../debug-section"
import { promptLogApi } from "../rpc-client"
import { errorMessage, warningLabel } from "../ui-support"
import { displayText, formatBytes } from "../view-model"
import { scopeLabel } from "../session-scope"

const BUDGET_PRESETS = [
  { value: "64", bytes: 64 * 1024 * 1024, label: "64 MB" },
  { value: "256", bytes: 256 * 1024 * 1024, label: "256 MB" },
  { value: "1024", bytes: 1024 * 1024 * 1024, label: "1 GB" },
  { value: "off", bytes: 0, label: "No budget" },
] as const

/**
 * Settings page: stored log settings, store health and the maintenance
 * actions. It never lists records; the session panel is the viewer.
 */
export function LogSettings() {
  const ctx = usePlugin()
  const [tick, setTick] = createSignal(0)
  const [busy, setBusy] = createSignal(false)
  const debug = createDebugClient(() => ctx.client)
  const [debugInfo, setDebugInfo] = createSignal<DebugInfo>()
  void debug.info().then(setDebugInfo)

  const api = () => promptLogApi(ctx.client)
  const source = createMemo(() => {
    tick()
    return { client: ctx.client }
  })
  const status = createLatest(source, (value, signal) => promptLogApi(value.client).status(signal))
  const current = () => status.latest
  const settings = () => current()?.settings

  createEffect(() => {
    let unsubscribe: (() => void) | undefined
    try {
      unsubscribe = promptLogApi(ctx.client).onSettingsChanged(() => refresh())
    } catch {
      // The event stream is optional; the page refreshes after every action.
    }
    onCleanup(() => unsubscribe?.())
  })

  function notify(title: string, description: string, variant: "default" | "success" | "error" = "default"): void {
    ctx.toast.show({ title, description: displayText(description, 800), variant })
  }

  function refresh(): void {
    setTick((value) => value + 1)
  }

  function patch(mutate: (next: Settings) => Settings): void {
    const base = settings()
    if (base === undefined) return
    void apply(mutate(base))
  }

  async function apply(next: Settings): Promise<void> {
    setBusy(true)
    try {
      await api().setSettings(next)
      notify("Prompt logger", "settings saved", "success")
      refresh()
    } catch (cause) {
      notify("Prompt logger", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function applySessionScope(input: UpdateSessionScopeRequest): Promise<void> {
    setBusy(true)
    try {
      const result = await api().updateSessionScope(input)
      notify("Prompt logger", `logging: ${scopeLabel(result.sessionScope, result.settings.capture)}`, "success")
      refresh()
    } catch (cause) {
      notify("Prompt logger", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function resetSettings(): Promise<void> {
    const confirmed = await ctx.dialogs.confirm({
      title: "Reset settings?",
      description: "Every setting returns to its built-in default. The stored log data is kept.",
      confirm: "Reset",
      danger: true,
    })
    if (confirmed !== true) return
    setBusy(true)
    try {
      await api().resetSettings()
      notify("Prompt logger", "settings reset to defaults", "success")
      refresh()
    } catch (cause) {
      notify("Prompt logger", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function deleteAll(): Promise<void> {
    const confirmed = await ctx.dialogs.confirm({
      title: "Delete every prompt log?",
      description:
        "This removes every session directory, its shared messages and its HTTP body blobs. The action cannot be undone.",
      confirm: "Delete",
      danger: true,
    })
    if (confirmed !== true) return
    setBusy(true)
    try {
      const result = await api().truncate("all")
      notify("Prompt logger", `removed ${formatBytes(result.bytesFreed)}`, "success")
      refresh()
    } catch (cause) {
      notify("Prompt logger", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function copyPath(): Promise<void> {
    const path = status.latest?.store.path
    if (path === undefined) return
    try {
      await ctx.system.copy(path)
      notify("Prompt logger", "store path copied to the clipboard", "success")
    } catch (cause) {
      notify("Prompt logger", errorMessage(cause), "error")
    }
  }

  async function revealPath(): Promise<void> {
    const path = status.latest?.store.path
    if (path === undefined) return
    if (ctx.desktop !== undefined) {
      const revealed = await ctx.desktop.reveal(path)
      if (!revealed) await ctx.system.copy(path)
      return
    }
    await ctx.system.copy(path)
  }

  const maintenance = () => status.latest?.settings.maintenance !== false

  const budgetValue = createMemo<string | undefined>(() => {
    const value = status.latest?.settings.diskBudget
    if (value === undefined) return undefined
    if (value === 0) return "off"
    const preset = BUDGET_PRESETS.find((entry) => entry.bytes === value)
    return preset?.value ?? "custom"
  })

  const budgetOptions = createMemo<readonly { value: string; label: string }[]>(() => {
    const options: { value: string; label: string }[] = BUDGET_PRESETS.map((preset) => ({
      value: preset.value,
      label: preset.label,
    }))
    const value = status.latest?.settings.diskBudget
    if (value !== undefined && value !== 0 && !BUDGET_PRESETS.some((preset) => preset.bytes === value)) {
      options.push({ value: "custom", label: `Custom (${formatBytes(value)})` })
    }
    return options
  })

  const AGE_PRESETS = [
    { value: "0", label: "Unlimited" },
    { value: "7", label: "7 days" },
    { value: "14", label: "14 days" },
    { value: "30", label: "30 days" },
    { value: "90", label: "90 days" },
    { value: "365", label: "1 year" },
  ] as const
  const SESSION_PRESETS = [
    { value: "0", label: "Unlimited" },
    { value: "50", label: "50 sessions" },
    { value: "100", label: "100 sessions" },
    { value: "200", label: "200 sessions" },
    { value: "500", label: "500 sessions" },
    { value: "1000", label: "1000 sessions" },
  ] as const

  const ageOptions = createMemo<readonly { value: string; label: string }[]>(() => {
    const options: { value: string; label: string }[] = AGE_PRESETS.map((preset) => ({ ...preset }))
    const value = status.latest?.settings.retentionMaxAgeDays
    if (value !== undefined && value !== 0 && !AGE_PRESETS.some((preset) => Number(preset.value) === value)) {
      options.push({ value: "custom", label: `Custom (${value} days)` })
    }
    return options
  })

  const sessionOptions = createMemo<readonly { value: string; label: string }[]>(() => {
    const options: { value: string; label: string }[] = SESSION_PRESETS.map((preset) => ({ ...preset }))
    const value = status.latest?.settings.retentionMaxSessions
    if (value !== undefined && value !== 0 && !SESSION_PRESETS.some((preset) => Number(preset.value) === value)) {
      options.push({ value: "custom", label: `Custom (${value} sessions)` })
    }
    return options
  })

  function changeBudget(value: string): void {
    if (value === "custom") return
    patch((next) => ({ ...next, diskBudget: value === "off" ? 0 : Number(value) }))
  }

  function changeRetentionAge(value: string): void {
    if (value === "custom") return
    patch((next) => ({ ...next, retentionMaxAgeDays: Number(value) }))
  }

  function changeRetentionSessions(value: string): void {
    if (value === "custom") return
    patch((next) => ({ ...next, retentionMaxSessions: Number(value) }))
  }

  async function changeDirectory(): Promise<void> {
    const value = await ctx.dialogs.prompt({
      title: "Storage directory",
      description: "Absolute path, ~ path, or a path relative to the project. Applies on the next server start.",
      placeholder: settings()?.directory === "" ? "default" : settings()?.directory,
    })
    const base = settings()
    if (value === undefined || base === undefined) return
    await apply({ ...base, directory: value.trim() })
    notify("Prompt logger", "storage directory saved; restart the server to apply", "default")
  }

  async function useDefaultDirectory(): Promise<void> {
    const base = settings()
    if (base === undefined) return
    await apply({ ...base, directory: "" })
    notify("Prompt logger", "storage directory reset; restart the server to apply", "default")
  }

  const scopeDescription = createMemo(() => {
    const scope = status.latest?.sessionScope
    if (scope === undefined) {
      return "This server does not expose a session scope; update the plugin to use it."
    }
    if (scope.mode === "all") {
      return "Every session is recorded, subject to the capture switch. Select a session from its prompt log panel to record only that session."
    }
    if (scope.sessions.length === 0) {
      return "Logging is paused: the scope is limited to selected sessions and none is selected. Use “Log all sessions” to resume."
    }
    return `Logging is limited to ${scope.sessions.length} selected session${
      scope.sessions.length === 1 ? "" : "s"
    }. Only future requests are affected; retention still applies.`
  })

  const warnings = createMemo(() => {
    const current = status.latest
    if (current === undefined) return []
    const list: string[] = []
    if (current.version !== CONTRACT_VERSION) {
      list.push(`the server plugin speaks contract ${current.version}; this viewer expects ${CONTRACT_VERSION}`)
    }
    for (const warning of current.store.warnings) list.push(warningLabel(warning))
    if (current.store.exists === false) list.push("the store does not exist yet")
    if (current.cache.error !== null) list.push(`cache: ${current.cache.error}`)
    if (current.lastWriteError !== null) list.push(`last write failed: ${current.lastWriteError.message}`)
    return [...new Set(list)].map((warning) => displayText(warning, 800))
  })

  return (
    <ctx.ui.SettingsLayout
      title="Prompt logger"
      description="The assembled system prompt and raw provider bodies, stored on the server. Settings are stored on the server and shared by the TUI and Desktop."
      actions={
        <ctx.ui.Button size="small" variant="ghost" onClick={refresh}>
          Refresh
        </ctx.ui.Button>
      }
    >
      <Show when={status.error !== undefined}>
        <ctx.ui.SettingsSection title="Connection">
          <ctx.ui.SettingsRow
            title="Server unavailable"
            description={displayText(errorMessage(status.error), 800)}
          >
            <ctx.ui.Button size="small" onClick={refresh}>
              Retry
            </ctx.ui.Button>
          </ctx.ui.SettingsRow>
        </ctx.ui.SettingsSection>
      </Show>

      <ctx.ui.SettingsSection title="General">
        <ctx.ui.SettingsRow
          id="enabled"
          title="Enabled"
          description="Turn the plugin on or off. Off hides the viewer and stops capture; the settings stay available."
        >
          <ctx.ui.Switch
            label="Enabled"
            hideLabel
            checked={current()?.settings.enabled ?? false}
            disabled={busy() || current() === undefined}
            onChange={(checked) => patch((next) => ({ ...next, enabled: checked }))}
          />
        </ctx.ui.SettingsRow>
        <Show when={current()?.settings.enabled !== false}>
        <ctx.ui.SettingsRow
          id="capture"
          title="Capture prompts"
          description="Record one assembled request per model call. Off writes nothing; the viewer and existing logs stay available."
        >
          <ctx.ui.Switch
            label="Capture prompts"
            hideLabel
            checked={current()?.settings.capture ?? false}
            disabled={busy() || current() === undefined}
            onChange={(checked) => patch((next) => ({ ...next, capture: checked }))}
          />
        </ctx.ui.SettingsRow>
        </Show>
      </ctx.ui.SettingsSection>

      <Show when={current()?.settings.enabled !== false}>
        <>
      <ctx.ui.SettingsSection title="Logging">
        <Show when={current()?.sessionScope !== undefined}>
          <ctx.ui.SettingsRow id="session-scope" title="Session scope" description={scopeDescription()}>
            <div data-slot="pl-row-actions">
              <ctx.ui.Button
                size="small"
                variant="neutral"
                disabled={busy() || current()?.sessionScope?.mode === "all"}
                onClick={() => void applySessionScope({ mode: "all" })}
              >
                Log all sessions
              </ctx.ui.Button>
              <ctx.ui.Button
                size="small"
                variant="ghost"
                disabled={busy() || (current()?.sessionScope?.sessions.length ?? 0) === 0}
                onClick={() => void applySessionScope({ action: "clear" })}
              >
                Clear selected
              </ctx.ui.Button>
            </div>
          </ctx.ui.SettingsRow>
        </Show>
        <ctx.ui.SettingsRow
          id="http"
          title="Log HTTP bodies"
          description="Stores the exact bytes the provider received and links them to the assembled request. Gzip, deflate, brotli and binary bodies are preserved and decoded only when opened. Off by default; this is usually the largest part of the store."
        >
          <ctx.ui.Switch
            label="Log HTTP bodies"
            hideLabel
            checked={current()?.settings.http ?? false}
            disabled={busy() || current() === undefined}
            onChange={(checked) => patch((next) => ({ ...next, http: checked }))}
          />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="budget"
          title="Retention budget"
          description={`Total disk budget for every session. When the store passes it, the oldest sessions are deleted first. This value also keeps sessions for at most ${
            current()?.settings.retention?.maxAgeDays === 0
              ? "unlimited time"
              : `${current()?.settings.retention?.maxAgeDays ?? "…"} days`
          } and ${
            current()?.settings.retention?.maxSessions === null
              ? "unlimited sessions"
              : `at most ${current()?.settings.retention?.maxSessions ?? "…"} sessions`
          }.`}
        >
          <ctx.ui.Select
            label="Retention budget"
            value={budgetValue()}
            placeholder="Loading…"
            options={budgetOptions()}
            disabled={busy() || current() === undefined}
            onChange={changeBudget}
          />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="retention-age"
          title="Retention age"
          description="Sessions whose last write is older than this are removed when retention runs. Zero means unlimited."
        >
          <ctx.ui.Select
            label="Retention age"
            value={current()?.settings.retentionMaxAgeDays === 0 ? "0" : String(current()?.settings.retentionMaxAgeDays ?? "")}
            placeholder="Loading…"
            options={ageOptions()}
            disabled={busy() || current() === undefined}
            onChange={changeRetentionAge}
          />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="retention-sessions"
          title="Retention session count"
          description="Retention keeps at most this many sessions after the age and byte limits are applied. Zero means unlimited."
        >
          <ctx.ui.Select
            label="Retention session count"
            value={current()?.settings.retentionMaxSessions === 0 ? "0" : String(current()?.settings.retentionMaxSessions ?? "")}
            placeholder="Loading…"
            options={sessionOptions()}
            disabled={busy() || current() === undefined}
            onChange={changeRetentionSessions}
          />
        </ctx.ui.SettingsRow>
      </ctx.ui.SettingsSection>

      <ctx.ui.SettingsSection title="Log storage">
        <ctx.ui.SettingsRow
          id="path"
          title="Storage directory"
          description={
            <span data-slot="pl-path">
              {current() === undefined
                ? "loading…"
                : `${displayText(current()!.store.path, 500)} — one directory per session, with requests, shared messages, system prompts and body blobs.`}
            </span>
          }
        >
          <div data-slot="pl-row-actions">
            <ctx.ui.Button size="small" variant="ghost" onClick={() => void copyPath()}>
              Copy
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="ghost" onClick={() => void revealPath()}>
              Reveal directory
            </ctx.ui.Button>
          </div>
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="directory-setting"
          title="Configured directory"
          description={
            current() === undefined
              ? "loading…"
              : current()!.settings.directory === ""
                ? "The platform default is used. A change applies on the next server start."
                : `${displayText(current()!.settings.directory, 500)} — applies on the next server start.`
          }
        >
          <div data-slot="pl-row-actions">
            <ctx.ui.Button
              size="small"
              variant="ghost"
              disabled={busy() || current() === undefined}
              onClick={() => void changeDirectory()}
            >
              Change
            </ctx.ui.Button>
            <ctx.ui.Button
              size="small"
              variant="ghost"
              disabled={busy() || current() === undefined || current()?.settings.directory === ""}
              onClick={() => void useDefaultDirectory()}
            >
              Use default
            </ctx.ui.Button>
          </div>
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="size"
          title="Storage size"
          description={
            current() === undefined
              ? "loading…"
              : `${formatBytes(current()!.store.bytes)} on disk across all sessions and body blobs.`
          }
        />
        <ctx.ui.SettingsRow
          id="cache"
          title="Request cache"
          description={
            current() === undefined
              ? "loading…"
              : `${current()!.cache.requests} requests cached · scan ${current()!.cache.lastScanMs} ms. The cache is built lazily when the viewer first asks for this store.`
          }
        />
        <ctx.ui.SettingsRow
          id="maintenance"
          title="Delete actions"
          description="When disabled, every destructive action in this page and in the panel is refused. This is a UI guardrail, not a security boundary: anyone who can edit these settings can turn it back on."
        >
          <ctx.ui.Switch
            label="Delete actions"
            hideLabel
            checked={maintenance()}
            disabled={busy() || current() === undefined}
            onChange={(checked) => patch((next) => ({ ...next, maintenance: checked }))}
          />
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
            <span data-slot="pl-warning">Delete actions are disabled in the settings; the actions are read-only.</span>
          </Show>
        }
      >
        <ctx.ui.SettingsRow
          id="delete-all"
          title="Delete all session logs"
          description="Removes every session directory, its shared messages and its HTTP body blobs. The next request starts a fresh session store. This cannot be undone."
        >
          <ctx.ui.Button
            size="small"
            variant="danger"
            disabled={busy() || !maintenance()}
            onClick={() => void deleteAll()}
          >
            Delete all
          </ctx.ui.Button>
        </ctx.ui.SettingsRow>
      </ctx.ui.SettingsSection>

      <DebugSection
        debug={() => settings()?.debug ?? false}
        onToggle={(enabled) => {
          const base = settings()
          if (base !== undefined) void apply({ ...base, debug: enabled })
        }}
        info={debugInfo}
        onClear={async () => {
          await debug.clear()
          setDebugInfo(await debug.info())
        }}
      />

      <ctx.ui.SettingsSection title="Reset">
        <ctx.ui.SettingsRow
          id="reset"
          title="Reset settings"
          description="Restore the built-in settings, including capture, HTTP bodies, retention and the storage directory. Existing log data is kept."
        >
          <ctx.ui.Button size="small" variant="neutral" disabled={busy()} onClick={() => void resetSettings()}>
            Reset
          </ctx.ui.Button>
        </ctx.ui.SettingsRow>
      </ctx.ui.SettingsSection>
        </>
      </Show>

      <ctx.ui.SettingsSection title="About">
        <ctx.ui.SettingsRow
          id="version"
          title="Version"
          description="Installed Prompt logger plugin version."
        >
          <span>{`v${PLUGIN_VERSION}`}</span>
        </ctx.ui.SettingsRow>
      </ctx.ui.SettingsSection>
    </ctx.ui.SettingsLayout>
  )
}
