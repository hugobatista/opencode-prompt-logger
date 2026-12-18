import ui from "@opencode/ui"
import { debugApi, promptLogApi, type PromptLogApi, type RpcTarget } from "./api"
import { activeServerTarget, notify, type GuiEnv } from "./env"
import {
  CONTRACT_VERSION,
  type SettingsResponse,
  type StatusResponse,
  type UpdateSessionScopeRequest,
} from "./lib/contracts"
import type { DebugInfo } from "./lib/debug-contracts"
import { pickSettings, type Settings } from "./lib/settings"
import { scopeLabel } from "./lib/session-scope"
import { errorMessage, warningLabel } from "./lib/ui-support"
import { displayText, formatBytes } from "./lib/view-model"

const BUDGET_PRESETS = [
  { value: "64", bytes: 64 * 1024 * 1024, label: "64 MB" },
  { value: "256", bytes: 256 * 1024 * 1024, label: "256 MB" },
  { value: "1024", bytes: 1024 * 1024 * 1024, label: "1 GB" },
  { value: "off", bytes: 0, label: "No budget" },
] as const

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

type SettingsState = {
  readonly key: string
  readonly target: RpcTarget
  readonly api: PromptLogApi
  readonly debug: ReturnType<typeof debugApi>
  readonly connections: Connection[]
  started: boolean
  revision: number
  snapshot?: StatusResponse
  local?: Settings
  pending?: Settings
  saving: boolean
  busy: boolean
  refreshPending: boolean
  afterSave?: () => void
  saveTimer?: TaskHandle
  statusLoading: boolean
  statusError?: string
  version?: string
  versionError: boolean
  debugInfo?: DebugInfo
  statusGen: number
  versionGen: number
  debugGen: number
}

function bump(state: SettingsState, env: GuiEnv): void {
  state.revision += 1
  env.Bump()
}

function currentSettings(state: SettingsState): Settings | undefined {
  return state.local ?? state.snapshot?.settings
}

function budgetValue(settings: Settings | undefined): string | undefined {
  const value = settings?.diskBudget
  if (value === undefined) return undefined
  if (value === 0) return "off"
  const preset = BUDGET_PRESETS.find((entry) => entry.bytes === value)
  return preset?.value ?? "custom"
}

function budgetOptions(settings: Settings | undefined): UiSelectOption[] {
  const options: { value: string; label: string }[] = BUDGET_PRESETS.map((preset) => ({
    value: preset.value,
    label: preset.label,
  }))
  const value = settings?.diskBudget
  if (value !== undefined && value !== 0 && !BUDGET_PRESETS.some((preset) => preset.bytes === value)) {
    options.push({ value: "custom", label: `Custom (${formatBytes(value)})` })
  }
  return options
}

function ageOptions(settings: Settings | undefined): UiSelectOption[] {
  const options: { value: string; label: string }[] = AGE_PRESETS.map((preset) => ({ ...preset }))
  const value = settings?.retentionMaxAgeDays
  if (value !== undefined && value !== 0 && !AGE_PRESETS.some((preset) => Number(preset.value) === value)) {
    options.push({ value: "custom", label: `Custom (${value} days)` })
  }
  return options
}

function sessionOptions(settings: Settings | undefined): UiSelectOption[] {
  const options: { value: string; label: string }[] = SESSION_PRESETS.map((preset) => ({ ...preset }))
  const value = settings?.retentionMaxSessions
  if (value !== undefined && value !== 0 && !SESSION_PRESETS.some((preset) => Number(preset.value) === value)) {
    options.push({ value: "custom", label: `Custom (${value} sessions)` })
  }
  return options
}

function settingsEntries() {
  return [
    {
      id: "enabled",
      title: "Enabled",
      description: "Turn the plugin on or off",
      keywords: "master enable disable plugin",
    },
    {
      id: "capture",
      title: "Capture prompts",
      description: "Record one assembled request per model call",
      keywords: "capture prompt logging enabled disable",
    },
    {
      id: "session-scope",
      title: "Session scope",
      description: "Record only selected sessions and pause the others",
      keywords: "session scope only selected logging pause",
    },
    {
      id: "http",
      title: "Log HTTP bodies",
      description: "Capture the raw request bytes sent to the provider (off by default)",
      keywords: "http body request gzip provider",
    },
    {
      id: "budget",
      title: "Retention budget",
      description: "Total disk budget; oldest sessions are removed first",
      keywords: "retention budget rotate bytes size storage age sessions",
    },
    {
      id: "retention-age",
      title: "Retention age",
      description: "Maximum age of a session before retention removes it",
      keywords: "retention age days expiry",
    },
    {
      id: "retention-sessions",
      title: "Retention session count",
      description: "Maximum number of sessions kept",
      keywords: "retention sessions count limit",
    },
    {
      id: "path",
      title: "Storage directory",
      description: "Where the per-session store lives",
      keywords: "file path location directory",
    },
    {
      id: "directory-setting",
      title: "Configured directory",
      description: "Storage root used after the next server start",
      keywords: "directory path storage restart apply",
    },
    {
      id: "size",
      title: "Storage size",
      description: "Bytes used by every session and body blob",
      keywords: "size disk usage bytes",
    },
    {
      id: "cache",
      title: "Request cache",
      description: "Cached requests and the last store scan",
      keywords: "index cache requests records scan",
    },
    {
      id: "maintenance",
      title: "Delete actions",
      description: "Whether destructive actions are allowed",
      keywords: "maintenance read-only delete",
    },
    {
      id: "reset",
      title: "Reset settings",
      description: "Restore the built-in defaults",
      keywords: "reset defaults",
    },
    {
      id: "delete-all",
      title: "Delete all session logs",
      description: "Remove every session and body blob",
      keywords: "delete clear all sessions",
    },
  ]
}

export function createSettingsPage(env: GuiEnv) {
  const states = new Map<string, SettingsState>()

  function activeKey(): string {
    return env.services.Servers.Current() ?? "active"
  }

  function stateFor(key: string): SettingsState {
    const existing = states.get(key)
    if (existing !== undefined) return existing
    const target: RpcTarget = key === "active" ? activeServerTarget(env) : { server: key }
    const state: SettingsState = {
      key,
      target,
      api: promptLogApi(env.services.Server, target),
      debug: debugApi(env.services.Server, target),
      connections: [],
      started: false,
      revision: 0,
      snapshot: undefined,
      local: undefined,
      pending: undefined,
      saving: false,
      busy: false,
      refreshPending: false,
      afterSave: undefined,
      saveTimer: undefined,
      statusLoading: false,
      statusError: undefined,
      version: undefined,
      versionError: false,
      debugInfo: undefined,
      statusGen: 0,
      versionGen: 0,
      debugGen: 0,
    }
    states.set(key, state)
    return state
  }

  function loadStatus(state: SettingsState): void {
    const generation = ++state.statusGen
    if (state.snapshot === undefined) state.statusLoading = true
    state.statusError = undefined
    task.spawn(async () => {
      try {
        const result = await state.api.status()
        if (generation !== state.statusGen) return
        state.snapshot = result
        if (!state.saving && state.pending === undefined) state.local = undefined
        state.statusError = undefined
      } catch (cause) {
        if (generation !== state.statusGen) return
        state.statusError = errorMessage(cause)
      }
      if (generation !== state.statusGen) return
      state.statusLoading = false
      bump(state, env)
    })
  }

  function loadVersion(state: SettingsState): void {
    const generation = ++state.versionGen
    task.spawn(async () => {
      try {
        const version = await state.api.version()
        if (generation !== state.versionGen) return
        state.version = version
        state.versionError = false
      } catch {
        if (generation !== state.versionGen) return
        state.version = undefined
        state.versionError = true
      }
      if (generation !== state.versionGen) return
      bump(state, env)
    })
  }

  function loadDebug(state: SettingsState): void {
    const generation = ++state.debugGen
    task.spawn(async () => {
      try {
        const info = await state.debug.info()
        if (generation !== state.debugGen) return
        state.debugInfo = info
      } catch {
        // The debug surface is optional; the server may be older or unavailable.
      }
      if (generation !== state.debugGen) return
      bump(state, env)
    })
  }

  function reload(state: SettingsState): void {
    loadStatus(state)
    loadVersion(state)
    loadDebug(state)
  }

  function start(state: SettingsState): void {
    if (state.started) return
    state.started = true
    try {
      state.connections.push(
        state.api.onSettingsChanged((event) => {
          if (state.saving || state.pending !== undefined) {
            state.refreshPending = true
            return
          }
          const current = currentSettings(state)
          if (state.snapshot === undefined) {
            loadStatus(state)
            return
          }
          const same =
            current !== undefined && JSON.stringify(pickSettings(current)) === JSON.stringify(pickSettings(event.settings))
          state.snapshot = {
            ...state.snapshot,
            settings: { ...event.settings, retention: state.snapshot.settings.retention },
            sessionScope: event.sessionScope,
          }
          if (same) {
            bump(state, env)
            return
          }
          state.local = undefined
          loadDebug(state)
          bump(state, env)
        }),
      )
    } catch {
      // The event stream is optional; the page refreshes after every action.
    }
    reload(state)
  }

  function flush(state: SettingsState): void {
    if (state.saving) return
    const next = state.pending
    if (next === undefined) {
      state.busy = false
      return
    }
    state.pending = undefined
    state.saving = true
    state.busy = true
    state.statusGen += 1
    const debugBefore = state.snapshot?.settings.debug
    bump(state, env)
    task.spawn(async () => {
      try {
        const response: SettingsResponse = await state.api.setSettings(pickSettings(next))
        state.snapshot = state.snapshot === undefined
          ? undefined
          : { ...state.snapshot, settings: { ...response.settings, retention: state.snapshot.settings.retention }, sessionScope: response.sessionScope }
        if (state.pending !== undefined) {
          state.saving = false
          bump(state, env)
          flush(state)
          return
        }
        const debugChanged = debugBefore !== response.settings.debug
        state.local = undefined
        state.saving = false
        state.busy = false
        if (state.snapshot === undefined) loadStatus(state)
        if (debugChanged) loadDebug(state)
        if (state.refreshPending) {
          state.refreshPending = false
          loadStatus(state)
        }
        notify(env, "Prompt logger", "settings saved", "success")
        const afterSave = state.afterSave
        state.afterSave = undefined
        afterSave?.()
      } catch (cause) {
        state.pending = undefined
        state.local = undefined
        state.afterSave = undefined
        state.saving = false
        state.busy = false
        notify(env, "Prompt logger", errorMessage(cause), "error")
        loadStatus(state)
      }
      bump(state, env)
    })
  }

  function apply(state: SettingsState, next: Settings, afterSave?: () => void): void {
    state.local = next
    state.pending = next
    state.busy = true
    if (afterSave !== undefined) state.afterSave = afterSave
    if (state.saveTimer !== undefined) {
      task.cancel(state.saveTimer)
      state.saveTimer = undefined
    }
    bump(state, env)
    // If a save is already in flight, its completion drains the new pending
    // value; scheduling another timer here would hit the `saving` guard.
    if (state.saving) return
    state.saveTimer = task.delay(0.15, () => {
      state.saveTimer = undefined
      flush(state)
    })
  }

  function patch(state: SettingsState, mutate: (next: Settings) => Settings): void {
    const base = currentSettings(state)
    if (base === undefined) return
    apply(state, mutate(pickSettings(base)))
  }

  function applySessionScope(state: SettingsState, input: UpdateSessionScopeRequest): void {
    state.busy = true
    state.statusGen += 1
    bump(state, env)
    task.spawn(async () => {
      try {
        const result = await state.api.updateSessionScope(input)
        notify(env, "Prompt logger", `logging: ${scopeLabel(result.sessionScope, result.settings.capture)}`, "success")
        loadStatus(state)
      } catch (cause) {
        notify(env, "Prompt logger", errorMessage(cause), "error")
      } finally {
        state.busy = false
        state.refreshPending = false
        bump(state, env)
      }
    })
  }

  function resetSettings(state: SettingsState): void {
    task.spawn(async () => {
      const confirmed = await env.services.Dialog.ConfirmAsync({
        title: "Reset settings?",
        body: "Every setting returns to its built-in default. The stored log data is kept.",
        confirmLabel: "Reset",
        destructive: true,
      })
      if (!confirmed) return
      if (state.saveTimer !== undefined) {
        task.cancel(state.saveTimer)
        state.saveTimer = undefined
      }
      state.pending = undefined
      state.local = undefined
      state.afterSave = undefined
      state.busy = true
      state.statusGen += 1
      bump(state, env)
      try {
        const response = await state.api.resetSettings()
        state.local = undefined
        state.snapshot = state.snapshot === undefined
          ? undefined
          : { ...state.snapshot, settings: { ...response.settings, retention: state.snapshot.settings.retention }, sessionScope: response.sessionScope }
        notify(env, "Prompt logger", "settings reset to defaults", "success")
        loadStatus(state)
        loadDebug(state)
      } catch (cause) {
        notify(env, "Prompt logger", errorMessage(cause), "error")
      } finally {
        state.busy = false
        state.refreshPending = false
        bump(state, env)
      }
    })
  }

  function deleteAll(state: SettingsState): void {
    task.spawn(async () => {
      const confirmed = await env.services.Dialog.ConfirmAsync({
        title: "Delete every prompt log?",
        body: "This removes every session directory, its shared messages and its HTTP body blobs. The action cannot be undone.",
        confirmLabel: "Delete",
        destructive: true,
      })
      if (!confirmed) return
      state.busy = true
      state.statusGen += 1
      bump(state, env)
      try {
        const result = await state.api.truncate("all")
        notify(env, "Prompt logger", `removed ${formatBytes(result.bytesFreed)}`, "success")
        loadStatus(state)
      } catch (cause) {
        notify(env, "Prompt logger", errorMessage(cause), "error")
      } finally {
        state.busy = false
        state.refreshPending = false
        bump(state, env)
      }
    })
  }

  function changeDirectory(state: SettingsState): void {
    task.spawn(async () => {
      const initial = currentSettings(state)
      if (initial === undefined) return
      const value = await env.services.Dialog.PromptAsync({
        title: "Storage directory",
        body: "Absolute path, ~ path, or a path relative to the project. Applies on the next server start.",
        placeholder: initial.directory === "" ? "default" : initial.directory,
      })
      if (value === null || value === undefined) return
      const latest = currentSettings(state)
      if (latest === undefined) return
      apply(state, { ...pickSettings(latest), directory: value.trim() }, () =>
        notify(env, "Prompt logger", "storage directory saved; restart the server to apply", "default"),
      )
    })
  }

  function useDefaultDirectory(state: SettingsState): void {
    const base = currentSettings(state)
    if (base === undefined) return
    apply(state, { ...pickSettings(base), directory: "" }, () =>
      notify(env, "Prompt logger", "storage directory reset; restart the server to apply", "default"),
    )
  }

  function copyPath(path: string | undefined): void {
    if (path === undefined) return
    try {
      env.services.System.CopyText(path)
      notify(env, "Prompt logger", "store path copied to the clipboard", "success")
    } catch (cause) {
      notify(env, "Prompt logger", errorMessage(cause), "error")
    }
  }

  function revealPath(path: string | undefined): void {
    if (path === undefined) return
    try {
      env.services.System.Reveal(path)
    } catch (cause) {
      notify(env, "Prompt logger", errorMessage(cause), "error")
    }
  }

  function clearDebug(state: SettingsState): void {
    task.spawn(async () => {
      try {
        await state.debug.clear()
        loadDebug(state)
        notify(env, "Prompt logger", "Debug log cleared.", "success")
      } catch (cause) {
        notify(env, "Prompt logger", errorMessage(cause), "error")
      }
    })
  }

  function scopeDescription(state: SettingsState): string {
    const scope = state.snapshot?.sessionScope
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
  }

  function warningsOf(state: SettingsState): string[] {
    const current = state.snapshot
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
  }

  function buttonRow(buttons: UiNode[]): UiNode {
    return ui.row({ gap: 6, wrap: true, align: "center" }, buttons)
  }

  function buildPage(view: View, state: SettingsState): UiNode {
    const snapshot = state.snapshot
    const settings = currentSettings(state)
    const busy = state.busy || state.statusLoading
    const enabled = settings?.enabled ?? true
    const maintenance = settings?.maintenance !== false
    const warnings = warningsOf(state)
    const sections: UiNode[] = []

    if (state.statusError !== undefined) {
      sections.push(
        ui.settingsList({ title: "Connection" }, [
          ui.settingsRow(
            {
              id: "connection",
              title: "Server unavailable",
              description: displayText(state.statusError, 800),
            },
            ui.button({
              key: "retry",
              text: "Retry",
              size: "small",
              variant: "neutral",
              onPress: () => reload(state),
            }),
          ),
        ]),
      )
    }

    const generalRows: UiNode[] = [
      ui.settingsRow(
        {
          id: "enabled",
          title: "Enabled",
          description: "Turn the plugin on or off. Off hides the viewer and stops capture; the settings stay available.",
        },
        ui.switch({
          label: "Enabled",
          checked: settings?.enabled ?? false,
          disabled: busy || settings === undefined,
          onChange: (event) => patch(state, (next) => ({ ...next, enabled: event.checked === true })),
        }),
      ),
    ]
    if (enabled !== false) {
      generalRows.push(
        ui.settingsRow(
          {
            id: "capture",
            title: "Capture prompts",
            description: "Record one assembled request per model call. Off writes nothing; the viewer and existing logs stay available.",
          },
          ui.switch({
            label: "Capture prompts",
            checked: settings?.capture ?? false,
            disabled: busy || settings === undefined,
            onChange: (event) => patch(state, (next) => ({ ...next, capture: event.checked === true })),
          }),
        ),
      )
    }
    sections.push(ui.settingsList({ title: "General" }, generalRows))

    if (enabled !== false) {
      const loggingRows: UiNode[] = []
      if (snapshot?.sessionScope !== undefined) {
        loggingRows.push(
          ui.settingsRow(
            { id: "session-scope", title: "Session scope", description: scopeDescription(state) },
            buttonRow([
              ui.button({
                key: "scope-all",
                text: "Log all sessions",
                size: "small",
                variant: "neutral",
                disabled: busy || snapshot.sessionScope.mode === "all",
                onPress: () => applySessionScope(state, { mode: "all" }),
              }),
              ui.button({
                key: "scope-clear",
                text: "Clear selected",
                size: "small",
                variant: "ghost",
                disabled: busy || snapshot.sessionScope.sessions.length === 0,
                onPress: () => applySessionScope(state, { action: "clear" }),
              }),
            ]),
          ),
        )
      }
      loggingRows.push(
        ui.settingsRow(
          {
            id: "http",
            title: "Log HTTP bodies",
            description:
              "Stores the exact bytes the provider received and links them to the assembled request. Gzip, deflate, brotli and binary bodies are preserved and decoded only when opened. Off by default; this is usually the largest part of the store.",
          },
          ui.switch({
            label: "Log HTTP bodies",
            checked: settings?.http ?? false,
            disabled: busy || settings === undefined,
            onChange: (event) => patch(state, (next) => ({ ...next, http: event.checked === true })),
          }),
        ),
        ui.settingsRow(
          {
            id: "budget",
            title: "Retention budget",
            description: `Total disk budget for every session. When the store passes it, the oldest sessions are deleted first. This value also keeps sessions for at most ${
              snapshot?.settings.retention?.maxAgeDays === 0
                ? "unlimited time"
                : `${snapshot?.settings.retention?.maxAgeDays ?? "…"} days`
            } and ${
              snapshot?.settings.retention?.maxSessions === null
                ? "unlimited sessions"
                : `at most ${snapshot?.settings.retention?.maxSessions ?? "…"} sessions`
            }.`,
          },
          ui.select({
            label: "Retention budget",
            value: budgetValue(settings),
            placeholder: "Loading…",
            options: budgetOptions(settings),
            disabled: busy || settings === undefined,
            onChange: (event) => {
              if (event.value === undefined || event.value === "custom") return
              patch(state, (next) => ({ ...next, diskBudget: event.value === "off" ? 0 : Number(event.value) }))
            },
          }),
        ),
        ui.settingsRow(
          {
            id: "retention-age",
            title: "Retention age",
            description: "Sessions whose last write is older than this are removed when retention runs. Zero means unlimited.",
          },
          ui.select({
            label: "Retention age",
            value: settings?.retentionMaxAgeDays === 0 ? "0" : String(settings?.retentionMaxAgeDays ?? ""),
            placeholder: "Loading…",
            options: ageOptions(settings),
            disabled: busy || settings === undefined,
            onChange: (event) => {
              if (event.value === undefined || event.value === "custom") return
              patch(state, (next) => ({ ...next, retentionMaxAgeDays: Number(event.value) }))
            },
          }),
        ),
        ui.settingsRow(
          {
            id: "retention-sessions",
            title: "Retention session count",
            description: "Retention keeps at most this many sessions after the age and byte limits are applied. Zero means unlimited.",
          },
          ui.select({
            label: "Retention session count",
            value: settings?.retentionMaxSessions === 0 ? "0" : String(settings?.retentionMaxSessions ?? ""),
            placeholder: "Loading…",
            options: sessionOptions(settings),
            disabled: busy || settings === undefined,
            onChange: (event) => {
              if (event.value === undefined || event.value === "custom") return
              patch(state, (next) => ({ ...next, retentionMaxSessions: Number(event.value) }))
            },
          }),
        ),
      )
      sections.push(ui.settingsList({ title: "Logging" }, loggingRows))

      const storageRows: UiNode[] = [
        ui.settingsRow(
          {
            id: "path",
            title: "Storage directory",
            description:
              snapshot === undefined
                ? "loading…"
                : `${displayText(snapshot.store.path, 500)} — one directory per session, with requests, shared messages, system prompts and body blobs.`,
          },
          buttonRow([
            ui.button({
              key: "copy-path",
              text: "Copy",
              size: "small",
              variant: "ghost",
              disabled: snapshot === undefined,
              onPress: () => copyPath(snapshot?.store.path),
            }),
            ui.button({
              key: "reveal-path",
              text: "Reveal directory",
              size: "small",
              variant: "ghost",
              disabled: snapshot === undefined,
              onPress: () => revealPath(snapshot?.store.path),
            }),
          ]),
        ),
        ui.settingsRow(
          {
            id: "directory-setting",
            title: "Configured directory",
            description:
              snapshot === undefined
                ? "loading…"
                : snapshot.settings.directory === ""
                  ? "The platform default is used. A change applies on the next server start."
                  : `${displayText(snapshot.settings.directory, 500)} — applies on the next server start.`,
          },
          buttonRow([
            ui.button({
              key: "change-directory",
              text: "Change",
              size: "small",
              variant: "ghost",
              disabled: busy || settings === undefined,
              onPress: () => changeDirectory(state),
            }),
            ui.button({
              key: "default-directory",
              text: "Use default",
              size: "small",
              variant: "ghost",
              disabled: busy || settings === undefined || snapshot?.settings.directory === "",
              onPress: () => useDefaultDirectory(state),
            }),
          ]),
        ),
        ui.settingsRow({
          id: "size",
          title: "Storage size",
          description:
            snapshot === undefined
              ? "loading…"
              : `${formatBytes(snapshot.store.bytes)} on disk across all sessions and body blobs.`,
        }),
        ui.settingsRow({
          id: "cache",
          title: "Request cache",
          description:
            snapshot === undefined
              ? "loading…"
              : `${snapshot.cache.requests} requests cached · scan ${snapshot.cache.lastScanMs} ms. The cache is built lazily when the viewer first asks for this store.`,
        }),
        ui.settingsRow(
          {
            id: "maintenance",
            title: "Delete actions",
            description:
              "When disabled, every destructive action in this page and in the panel is refused. This is a UI guardrail, not a security boundary: anyone who can edit these settings can turn it back on.",
          },
          ui.switch({
            label: "Delete actions",
            checked: maintenance,
            disabled: busy || settings === undefined,
            onChange: (event) => patch(state, (next) => ({ ...next, maintenance: event.checked === true })),
          }),
        ),
      ]
      if (warnings.length > 0) {
        storageRows.push(
          ui.settingsRow({
            id: "warnings",
            title: "Warnings",
            description: warnings.join(" · "),
          }),
        )
      }
      sections.push(ui.settingsList({ title: "Log storage" }, storageRows))

      const maintenanceRows: UiNode[] = [
        ui.settingsRow(
          {
            id: "delete-all",
            title: "Delete all session logs",
            description:
              "Removes every session directory, its shared messages and its HTTP body blobs. The next request starts a fresh session store. This cannot be undone.",
          },
          ui.button({
            key: "delete-all",
            text: "Delete all",
            size: "small",
            variant: "danger",
            disabled: busy || !maintenance,
            onPress: () => deleteAll(state),
          }),
        ),
      ]
      const maintenanceList = ui.settingsList({ title: "Maintenance" }, maintenanceRows)
      sections.push(
        maintenance
          ? maintenanceList
          : ui.col({ key: "maintenance-section", gap: 6, w: "full" }, [
              ui.text("Delete actions are disabled in the settings; the actions are read-only.", {
                size: 11,
                color: "status-warning",
                wrap: true,
              }),
              maintenanceList,
            ]),
      )

      const debugInfo = state.debugInfo
      sections.push(
        ui.settingsList({ title: "Debug" }, [
          ui.settingsRow(
            {
              id: "prompt-logger-debug",
              title: "Debug logging",
              description:
                "Write [prompt-logger] diagnostic lines to the log file on the server. The log never includes prompts, command output, tokens or credentials.",
            },
            ui.switch({
              label: "Debug logging",
              checked: settings?.debug ?? false,
              disabled: busy || settings === undefined,
              onChange: (event) => patch(state, (next) => ({ ...next, debug: event.checked === true })),
            }),
          ),
          ui.settingsRow(
            {
              id: "prompt-logger-debug-path",
              title: "Log file",
              description:
                debugInfo === undefined ? "Loading…" : `${displayText(debugInfo.path, 800)} · ${formatBytes(debugInfo.bytes)}`,
            },
            buttonRow([
              ui.button({
                key: "debug-copy",
                text: "Copy",
                size: "small",
                variant: "ghost",
                disabled: debugInfo === undefined,
                onPress: () => {
                  if (debugInfo === undefined) return
                  try {
                    env.services.System.CopyText(debugInfo.path)
                    notify(env, "Prompt logger", "Debug log path copied to the clipboard.", "success")
                  } catch {
                    notify(env, "Prompt logger", "Could not copy the debug log path.", "error")
                  }
                },
              }),
              ui.button({
                key: "debug-reveal",
                text: "Reveal",
                size: "small",
                variant: "ghost",
                disabled: debugInfo === undefined,
                onPress: () => {
                  if (debugInfo === undefined) return
                  try {
                    env.services.System.Reveal(debugInfo.path)
                  } catch {
                    notify(env, "Prompt logger", "Could not reveal the debug log path.", "error")
                  }
                },
              }),
            ]),
          ),
          ui.settingsRow(
            {
              id: "prompt-logger-debug-clear",
              title: "Clear debug log",
              description: "Remove the current debug log file. The next debug line creates it again.",
            },
            ui.button({
              key: "debug-clear",
              text: "Clear",
              size: "small",
              variant: "danger",
              onPress: () => clearDebug(state),
            }),
          ),
        ]),
      )

      sections.push(
        ui.settingsList({ title: "Reset" }, [
          ui.settingsRow(
            {
              id: "reset",
              title: "Reset settings",
              description:
                "Restore the built-in settings, including capture, HTTP bodies, retention and the storage directory. Existing log data is kept.",
            },
            ui.button({
              key: "reset",
              text: "Reset",
              size: "small",
              variant: "neutral",
              disabled: busy,
              onPress: () => resetSettings(state),
            }),
          ),
        ]),
      )
    }

    const versionText =
      state.version !== undefined
        ? `v${state.version}`
        : state.versionError
          ? "unavailable (server did not report a version)"
          : "loading…"
    sections.push(
      ui.settingsList({ title: "About" }, [
        ui.settingsRow(
          {
            id: "version",
            title: "Version",
            description: "Installed Prompt logger plugin version.",
          },
          ui.text(displayText(versionText, 200), { size: 12, color: "text-base" }),
        ),
      ]),
    )

    return ui.col({ key: "settings-page", gap: 16, pad: 16, w: "full" }, sections)
  }

  function activeState(): SettingsState {
    return stateFor(activeKey())
  }

  let activeKeySeen: string | undefined

  function ensureStarted(state: SettingsState): void {
    if (!state.started) {
      activeKeySeen = state.key
      task.defer(() => start(state))
      return
    }
    // Switching the routed server within the window reloads that server's
    // settings instead of showing state cached before the switch/reconnect.
    if (activeKeySeen !== undefined && activeKeySeen !== state.key) {
      activeKeySeen = state.key
      task.defer(() => {
        if (state.started) reload(state)
      })
    }
  }

  env.services.Servers.Changed.Connect(() => {
    env.Bump()
  })

  env.services.Server.Connected.Connect((connected) => {
    if (!connected) return
    for (const state of states.values()) {
      if (state.started) reload(state)
    }
  })

  env.ctx.Disposing.Connect(() => {
    for (const state of states.values()) {
      if (state.saveTimer !== undefined) {
        task.cancel(state.saveTimer)
        state.saveTimer = undefined
      }
    }
  })

  return {
    entries: settingsEntries(),
    render(view: View, props: SettingsPageProps): UiNode | null {
      const state = activeState()
      ensureStarted(state)
      return view.Memo(
        `settings-${state.key}`,
        env.Version(`${state.key}|${state.revision}|${props.target ?? ""}`),
        () => buildPage(view, state),
      )
    },
    renderActions(view: View): UiNode | null {
      const state = activeState()
      ensureStarted(state)
      return view.Memo(`settings-actions-${state.key}`, env.Version(`${state.key}|${state.revision}`), () =>
        ui.button({
          key: "settings-refresh",
          text: "Refresh",
          size: "small",
          variant: "ghost",
          onPress: () => reload(state),
        }),
      )
    },
  }
}

export type SettingsPageController = ReturnType<typeof createSettingsPage>
