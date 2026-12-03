/** @jsxImportSource solid-js */
import { Show, createMemo, createSignal } from "solid-js"
import { createLatest, usePlugin } from "@opencode/plugin/gui"
import { CONTRACT_VERSION, type UpdateSessionScopeRequest } from "../rpc"
import type { SettingsOverrides } from "../settings"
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
 * Settings page: effective log settings, store health and the maintenance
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

  async function applySessionScope(input: UpdateSessionScopeRequest): Promise<void> {
    setBusy(true)
    try {
      const result = await api().updateSessionScope(input)
      notify("Prompt logger", `logging: ${scopeLabel(result.sessionScope, result.effective.enabled)}`, "success")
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
  const current = () => status.latest

  const budgetValue = createMemo<string | undefined>(() => {
    const value = status.latest?.settings.diskBudget.value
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
    const value = status.latest?.settings.diskBudget.value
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
    const value = status.latest?.settings.retentionMaxAgeDays?.value
    if (value !== undefined && value !== 0 && !AGE_PRESETS.some((preset) => Number(preset.value) === value)) {
      options.push({ value: "custom", label: `Custom (${value} days)` })
    }
    return options
  })

  const sessionOptions = createMemo<readonly { value: string; label: string }[]>(() => {
    const options: { value: string; label: string }[] = SESSION_PRESETS.map((preset) => ({ ...preset }))
    const value = status.latest?.settings.retentionMaxSessions?.value
    if (value !== undefined && value !== 0 && !SESSION_PRESETS.some((preset) => Number(preset.value) === value)) {
      options.push({ value: "custom", label: `Custom (${value} sessions)` })
    }
    return options
  })

  function changeBudget(value: string): void {
    if (value === "custom") return
    void apply({ diskBudget: value === "off" ? false : Number(value) })
  }

  function changeRetentionAge(value: string): void {
    if (value === "custom") return
    void apply({ retentionMaxAgeDays: Number(value) })
  }

  function changeRetentionSessions(value: string): void {
    if (value === "custom") return
    void apply({ retentionMaxSessions: Number(value) })
  }

  const scopeDescription = createMemo(() => {
    const scope = status.latest?.sessionScope
    if (scope === undefined) {
      return "This server does not expose a session scope; update the plugin to use it."
    }
    if (scope.mode === "all") {
      return "Every session is recorded, subject to the master switch. Select a session from its prompt log panel to record only that session."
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
          description={`Records one row per model call with the assembled system prompt, the messages, the agent, the model and the tool names. Turning it off writes nothing; this viewer and these settings stay available. Origin: ${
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
          description={`Stores the exact bytes the provider received and links them to the assembled request. Gzip, deflate, brotli and binary bodies are preserved and decoded only when opened. Off by default; this is usually the largest part of the store. Origin: ${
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
          }. Origin: ${current()?.settings.diskBudget.origin ?? "…"}.`}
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
          description={`Sessions whose last write is older than this are removed when retention runs. Zero means unlimited. Origin: ${
            current()?.settings.retentionMaxAgeDays?.origin ?? "…"
          }.`}
        >
          <ctx.ui.Select
            label="Retention age"
            value={current()?.settings.retentionMaxAgeDays?.value === 0 ? "0" : String(current()?.settings.retentionMaxAgeDays?.value ?? "")}
            placeholder="Loading…"
            options={ageOptions()}
            disabled={busy() || current() === undefined}
            onChange={changeRetentionAge}
          />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="retention-sessions"
          title="Retention session count"
          description={`Retention keeps at most this many sessions after the age and byte limits are applied. Zero means unlimited. Origin: ${
            current()?.settings.retentionMaxSessions?.origin ?? "…"
          }.`}
        >
          <ctx.ui.Select
            label="Retention session count"
            value={current()?.settings.retentionMaxSessions?.value === 0 ? "0" : String(current()?.settings.retentionMaxSessions?.value ?? "")}
            placeholder="Loading…"
            options={sessionOptions()}
            disabled={busy() || current() === undefined}
            onChange={changeRetentionSessions}
          />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow
          id="reset"
          title="Reset runtime settings"
          description="Removes every viewer override for logging, HTTP capture and the retention budget, and applies the values in opencode.json(c) again. It does not delete any log data."
        >
          <ctx.ui.Button size="small" variant="neutral" disabled={busy()} onClick={() => void resetSettings()}>
            Reset
          </ctx.ui.Button>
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
          description={`When disabled, every destructive action in this page and in the panel is refused. It is set by the maintenance option in opencode.json(c), not by this page. Current state: ${
            maintenance() ? "enabled" : "disabled"
          }.`}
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
    </ctx.ui.SettingsLayout>
  )
}
