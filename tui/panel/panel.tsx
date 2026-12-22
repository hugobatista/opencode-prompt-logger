/** @jsxImportSource @opentui/solid */
import { TextAttributes, type RGBA } from "@opentui/core"
import type { Context } from "@opencode/plugin/tui/context"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import type { LogSummary } from "../../gui/lib/log/types"
import { MAX_FULL_RECORD_BYTES } from "../../gui/lib/log/limits"
import { promptLogApi } from "../../protocol/rpc-client"
import { errorMessage, warningLabel } from "../../gui/lib/ui-support"
import { CONTRACT_VERSION, type ListResponse, type StatusResponse, type UpdateSessionScopeResponse } from "../../protocol/rpc"
import type { Settings } from "../../gui/lib/settings"
import { PLUGIN_VERSION } from "../../protocol/version"
import { createDebugClient, type DebugInfo } from "../../protocol/debug-client"
import { isSelected, scopeLabel } from "../../gui/lib/session-scope"
import { toggleSessionArmed } from "../../gui/lib/session-scope-client"
import { detailLinesForSections } from "../detail-lines"
import { DetailPane, type Detail, type DetailData } from "./detail"
import {
  DETAIL_PAGE,
  PREVIEW_LIMIT,
  displayText,
  entryLine,
  fitText,
  formatBytes,
  mergeSummaries,
  sectionsFor,
  summaryKey,
  type Section,
} from "../../gui/lib/view-model"

type Scroller = { scrollChildIntoView?: ((id: string) => void) | undefined }
type ListMode = "reset" | "refresh" | "more"
type Scope = "session" | "all"
type TypeFilter = "all" | "assembled" | "http"

/** Expanded sections stay bounded so the line tokenizer cannot freeze the TUI. */
const TUI_SECTION_LIMIT = 256 * 1024

const BUDGET_PRESETS: readonly { title: string; value: number | false }[] = [
  { title: "64 MB", value: 64 * 1024 * 1024 },
  { title: "256 MB", value: 256 * 1024 * 1024 },
  { title: "1 GB", value: 1024 * 1024 * 1024 },
  { title: "No budget", value: false },
]

function budgetLabel(value: number): string {
  return value === 0 ? "no budget" : formatBytes(value)
}

/**
 * The prompt log viewer, shared by the session panel and the global page.
 *
 * - With `sessionID`, it starts scoped to that session (the panel).
 * - Without it, it starts on all sessions and works from Home, before any
 *   session exists; the settings dialog can then turn logging on.
 *
 * It owns the keyboard while mounted: j/k navigate, Enter opens one record,
 * and every metadata change goes through the bounded RPC, never the file.
 */
export function LogView(props: {
  readonly ctx: Context
  readonly sessionID?: string
  readonly initialScope?: "session" | "all"
  /** Open the settings dialog once the status is available (global page). */
  readonly openSettings?: boolean
  /** Terminal columns available to the list; long rows are truncated. */
  readonly width?: number
  readonly close: () => void
}) {
  const [status, setStatus] = createSignal<StatusResponse>()
  const [entries, setEntries] = createSignal<readonly LogSummary[]>([])
  const debug = createDebugClient(() => props.ctx.client, () => props.ctx.location)
  const [debugInfo, setDebugInfo] = createSignal<DebugInfo>()
  void debug.info().then(setDebugInfo)
  const [cursor, setCursor] = createSignal(0)
  const [scope, setScope] = createSignal<Scope>(
    props.initialScope ?? (props.sessionID === undefined ? "all" : "session"),
  )
  const [type, setType] = createSignal<TypeFilter>("all")
  const [filter, setFilter] = createSignal("")
  const [live, setLive] = createSignal(true)
  const [loading, setLoading] = createSignal(false)
  const [hasMore, setHasMore] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [help, setHelp] = createSignal(false)
  const [detailData, setDetailData] = createSignal<DetailData>()
  const [expanded, setExpanded] = createSignal(false)
  const [detailLoading, setDetailLoading] = createSignal(false)
  const [detailOffset, setDetailOffset] = createSignal(0)

  const api = () => promptLogApi(props.ctx.client, props.ctx.location)
  let scroller: Scroller | undefined
  let listAbort: AbortController | undefined
  let detailAbort: AbortController | undefined
  let listGeneration = 0
  let statusGeneration = 0
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let unsubscribe: (() => void) | undefined
  let unsubscribeSettings: (() => void) | undefined
  let disposed = false
  let lastSearchKey = ""
  let lastSearchAt = 0

  function isAbort(cause: unknown): boolean {
    return cause !== null && typeof cause === "object" && "name" in cause && (cause as { name?: string }).name === "AbortError"
  }

  function toast(message: string, variant: "info" | "success" | "warning" | "error" = "info"): void {
    props.ctx.ui.toast.show({ message: displayText(message, 600), variant })
  }

  function listInput(cursorValue?: string) {
    return {
      ...(scope() === "session" && props.sessionID !== undefined ? { sessionID: props.sessionID } : {}),
      ...(type() === "all" ? {} : { type: type() }),
      ...(filter().trim() === "" ? {} : { query: filter().trim() }),
      limit: 50,
      ...(cursorValue === undefined ? {} : { cursor: cursorValue }),
    }
  }

  async function refreshStatus(): Promise<void> {
    const generation = ++statusGeneration
    try {
      const next = await api().status()
      if (generation === statusGeneration) {
        setStatus(next)
        setError(undefined)
      }
    } catch (cause) {
      if (generation === statusGeneration && !isAbort(cause)) setError(errorMessage(cause))
    }
  }

  async function refreshList(mode: ListMode = "refresh"): Promise<void> {
    const generation = ++listGeneration
    listAbort?.abort()
    const controller = new AbortController()
    listAbort = controller
    setLoading(true)
    try {
      const query = filter().trim()
      if (query !== "") {
        if (mode === "more") {
          setHasMore(false)
          return
        }
        const searchKey = `${query}\u0000${scope()}\u0000${props.sessionID ?? ""}\u0000${type()}`
        // The live poll refreshes the normal list every two seconds. A content
        // search over the store is heavier: keep its result for a few seconds
        // unless the user explicitly refreshes or changes a filter.
        if (mode === "refresh" && searchKey === lastSearchKey && Date.now() - lastSearchAt < 5_000) return
        const result = await api().search(
          {
            ...(scope() === "session" && props.sessionID !== undefined ? { sessionID: props.sessionID } : {}),
            ...(type() === "all" ? {} : { type: type() }),
            query,
            limit: 50,
            ignoreCase: true,
          },
          controller.signal,
        )
        if (generation !== listGeneration) return
        lastSearchKey = searchKey
        lastSearchAt = Date.now()
        setEntries(result.matches.map((match) => match.entry))
        setHasMore(false)
        setError(result.error ?? undefined)
        setCursor(0)
        return
      }

      const last = mode === "more" ? entries().at(-1) : undefined
      const result: ListResponse = await api().list(
        listInput(last?.cursor),
        controller.signal,
      )
      if (generation !== listGeneration) return
      setError(result.error ?? undefined)

      if (mode === "reset") {
        setEntries(result.entries)
        setHasMore(result.hasMore)
        setCursor(0)
      } else if (mode === "more") {
        const known = new Set(entries().map(summaryKey))
        const next = [...entries(), ...result.entries.filter((entry) => !known.has(summaryKey(entry)))]
        setEntries(next.slice(0, 200))
        setHasMore(result.hasMore && next.length < 200)
      } else if (result.records === 0 && result.entries.length === 0) {
        // The store was deleted by another process: do not keep showing keys
        // that no longer exist.
        setEntries([])
        setHasMore(false)
        setCursor(0)
      } else {
        const merged = mergeSummaries(entries(), result.entries)
        setEntries(merged)
        if (result.hasMore) setHasMore(true)
        setCursor((value) => Math.min(value, Math.max(0, merged.length - 1)))
      }
    } catch (cause) {
      if (generation === listGeneration && !isAbort(cause)) setError(errorMessage(cause))
    } finally {
      if (generation === listGeneration) setLoading(false)
    }
  }

  function schedulePoll(delay = 2000): void {
    if (disposed || pollTimer !== undefined) return
    pollTimer = setTimeout(() => {
      pollTimer = undefined
      if (disposed) return
      void (async () => {
        await refreshStatus()
        await refreshList("refresh")
        if (!disposed && live()) schedulePoll(2000)
      })()
    }, delay)
    ;(pollTimer as { unref?: () => void }).unref?.()
  }

  function subscribe(): void {
    try {
      unsubscribe = api().onChanged((event) => {
        const current = status()
        if (current !== undefined && event.store !== current.store.path) return
        if (event.reason === "truncate") {
          setEntries([])
          setCursor(0)
          setDetailData(undefined)
          setDetailOffset(0)
          void refreshStatus()
          void refreshList("reset")
          return
        }
        if (!live()) return
        if (debounceTimer !== undefined) return
        debounceTimer = setTimeout(() => {
          debounceTimer = undefined
          void refreshStatus()
          void refreshList("refresh")
        }, 250)
        ;(debounceTimer as { unref?: () => void }).unref?.()
      })
      unsubscribeSettings = api().onSettingsChanged(() => {
        void refreshStatus()
      })
    } catch {
      // The event stream is optional; the poll below is the fallback.
    }
  }

  function move(delta: number): void {
    const length = entries().length
    if (length === 0) return
    const next = Math.max(0, Math.min(length - 1, cursor() + delta))
    setCursor(next)
    queueMicrotask(() => scroller?.scrollChildIntoView?.(`row-${next}`))
  }

  function moveEdge(toEnd: boolean): void {
    const length = entries().length
    if (length === 0) return
    const next = toEnd ? length - 1 : 0
    setCursor(next)
    queueMicrotask(() => scroller?.scrollChildIntoView?.(`row-${next}`))
  }

  async function loadMore(): Promise<void> {
    if (!hasMore() || loading()) return
    await refreshList("more")
  }

  async function readDetail(entry: LogSummary, full: boolean): Promise<void> {
    detailAbort?.abort()
    const controller = new AbortController()
    detailAbort = controller
    setDetailLoading(true)
    try {
      const result = await api().read(
        {
          key: entry.key,
          ...(full ? { maxBytes: MAX_FULL_RECORD_BYTES } : {}),
        },
        controller.signal,
      )
      setDetailData({
        entry,
        record: result.record,
        truncated: result.truncated,
        moreAvailable: result.moreAvailable,
        fullBytes: result.fullBytes,
        httpEnabled: status()?.settings.http,
      })
      // A full load should reveal more than the 16 KB preview straight away.
      setExpanded(full)
      setDetailOffset(0)
    } catch (cause) {
      if (!isAbort(cause)) setError(errorMessage(cause))
    } finally {
      setDetailLoading(false)
    }
  }

  async function openDetail(): Promise<void> {
    const entry = entries()[cursor()]
    if (entry === undefined) return
    await readDetail(entry, false)
  }

  async function loadFullDetail(): Promise<void> {
    const data = detailData()
    if (data === undefined || data.moreAvailable !== true) return
    await readDetail(data.entry, true)
  }

  function buildDetailSections(data: DetailData, full: boolean): readonly Section[] {
    const limit = full ? TUI_SECTION_LIMIT : PREVIEW_LIMIT
    if (data.record === null) {
      return [
        {
          title: data.truncated ? "Record (truncated)" : "Record",
          text: "the record could not be read",
          tone: "warning",
          language: "text",
        },
      ]
    }
    return sectionsFor(data.record, limit, { httpEnabled: data.httpEnabled })
  }

  const detail = createMemo<Detail | undefined>(() => {
    const data = detailData()
    if (data === undefined) return undefined
    return { entry: data.entry, sections: buildDetailSections(data, expanded()) }
  })

  const hasTruncated = createMemo(() => detail()?.sections.some((section) => section.truncated === true) ?? false)

  function closeDetail(): void {
    setDetailData(undefined)
    setExpanded(false)
    setDetailOffset(0)
  }

  function toggleExpand(): void {
    if (!expanded() && !hasTruncated()) return
    setExpanded((value) => !value)
    setDetailOffset(0)
  }

  const detailLines = createMemo(() => {
    const current = detail()
    if (current === undefined) return []
    return detailLinesForSections(current.sections)
  })

  const detailPage = createMemo(() => detailLines().slice(detailOffset(), detailOffset() + DETAIL_PAGE))
  const rowWidth = (): number => Math.max(40, (props.width ?? 100) - 4)

  function scrollDetail(delta: number): void {
    const total = detailLines().length
    setDetailOffset((value) => Math.max(0, Math.min(Math.max(0, total - 1), value + delta)))
  }

  async function truncate(target: "current" | "all"): Promise<void> {
    if (status()?.settings.maintenance === false) {
      toast("delete actions are disabled in the settings", "warning")
      return
    }
    if (target === "current" && props.sessionID === undefined) {
      toast("open a session to delete its log", "warning")
      return
    }
    const what = target === "current" ? "this session's log" : "all session logs"
    const confirmed = await props.ctx.ui.dialog.confirm({
      title: "Delete the prompt log?",
      message: `This removes ${what}. The action cannot be undone.`,
      label: { confirm: "Delete", cancel: "Cancel" },
    })
    if (confirmed !== true) return
    try {
      const result = await api().truncate(target, target === "current" ? props.sessionID : undefined)
      toast(`removed ${formatBytes(result.bytesFreed)}`, "success")
      setDetailData(undefined)
      setDetailOffset(0)
      await refreshStatus()
      await refreshList("reset")
    } catch (cause) {
      toast(errorMessage(cause), "warning")
    }
  }

  async function applySettings(next: Settings): Promise<void> {
    try {
      await api().setSettings(next)
      toast("settings saved", "success")
      await refreshStatus()
    } catch (cause) {
      toast(errorMessage(cause), "warning")
    }
  }

  async function applySessionScope(run: () => Promise<UpdateSessionScopeResponse>): Promise<void> {
    try {
      const result = await run()
      toast(`logging: ${scopeLabel(result.sessionScope, result.settings.capture, props.sessionID)}`, "success")
      await refreshStatus()
    } catch (cause) {
      toast(errorMessage(cause), "warning")
    }
  }

  async function toggleSessionScope(): Promise<void> {
    const sessionID = props.sessionID
    if (sessionID === undefined) {
      toast("open a session to log only that session", "info")
      return
    }
    await applySessionScope(() => toggleSessionArmed(api(), sessionID))
  }

  async function settingsDialog(): Promise<void> {
    const current = status()
    if (current === undefined) {
      toast("the prompt logger status is not available yet", "warning")
      return
    }
    const settings = current.settings
    if (!settings.enabled) {
      const choice = await props.ctx.ui.dialog.select<string>({
        title: "Prompt logger settings",
        options: [
          { title: "Enabled", value: "enabled", description: "off", category: "General" },
          {
            title: "Version",
            value: "version",
            description: `v${PLUGIN_VERSION}`,
            category: "About",
            disabled: true,
          },
          { title: "Done", value: "done" },
        ],
      })
      if (choice === "enabled") await applySettings({ ...settings, enabled: true })
      return
    }
    const choice = await props.ctx.ui.dialog.select<string>({
      title: "Prompt logger settings",
      options: [
        {
          title: `Enabled: ${settings.enabled ? "on" : "off"}`,
          description: "Turn the plugin on or off. Off hides the viewer and stops capture; the settings stay available.",
          value: "enabled",
        },
        {
          title: `Capture prompts: ${settings.capture ? "on" : "off"}`,
          description:
            "Record one assembled request per model call: system prompt, messages, agent, model and tools. Off writes nothing and keeps the viewer and existing logs available.",
          value: "capture",
        },
        {
          title:
            props.sessionID === undefined
              ? `Session scope: ${scopeLabel(current.sessionScope, settings.capture)}`
              : `Log only this session: ${isSelected(current.sessionScope, props.sessionID) ? "on" : "off"}`,
          description:
            props.sessionID === undefined
              ? "All sessions are recorded by default. Select a session from its prompt log panel to record only that session. Clearing the selection pauses logging instead of recording everything."
              : "Record only this session from now on and pause the others. Turning it off pauses this session; it does not fall back to logging every session.",
          value: "sessionScope",
        },
        {
          title: `HTTP bodies: ${settings.http ? "on" : "off"}`,
          description:
            "Capture the exact provider request body as bytes and link it to the assembled request. Gzip and binary bodies stay lossless. Usually the largest part of the store.",
          value: "http",
        },
        {
          title: `Disk budget: ${budgetLabel(settings.diskBudget)}`,
          description: `Total size of all sessions. Oldest sessions are deleted first. Also keeps sessions for at most ${
            settings.retention.maxAgeDays === 0 ? "unlimited time" : `${settings.retention.maxAgeDays} days`
          } and ${
            settings.retention.maxSessions === null
              ? "unlimited sessions"
              : `${settings.retention.maxSessions} sessions`
          }.`,
          value: "budget",
        },
        {
          title: `Retention age: ${
            settings.retentionMaxAgeDays === 0 ? "unlimited" : `${settings.retentionMaxAgeDays} days`
          }`,
          description:
            "Delete sessions whose last write is older than this when retention runs. Zero means unlimited.",
          value: "age",
        },
        {
          title: `Retention sessions: ${
            settings.retentionMaxSessions === 0 ? "unlimited" : `${settings.retentionMaxSessions} sessions`
          }`,
          description:
            "Keep at most this many sessions after the age and byte limits are applied. Zero means unlimited.",
          value: "sessions",
        },
        {
          title: `Storage directory: ${settings.directory === "" ? "default" : settings.directory}`,
          description:
            "Where the per-session store lives. The value is saved now and applies on the next server start; the current store keeps being used until then.",
          value: "directory",
        },
        {
          title: `Delete actions: ${settings.maintenance ? "allowed" : "read-only"}`,
          description:
            "Allow destructive actions from the viewer. This is a UI guardrail, not a security boundary.",
          value: "maintenance",
        },
        {
          title: "Reset settings",
          description:
            "Restore logging, HTTP capture, the disk budget, retention, the storage directory and delete actions to their built-in defaults. Does not delete data.",
          value: "reset",
        },
        {
          title: `Debug logging: ${settings.debug ? "on" : "off"}`,
          description:
            "Write [prompt-logger] diagnostic lines to the server log file. Never includes prompts, messages or request bodies.",
          value: "debug",
        },
        {
          title: `Log file: ${debugInfo() === undefined ? "loading…" : `${debugInfo()!.path} · ${formatBytes(debugInfo()!.bytes)}`}`,
          description: "The debug log path and size on the server.",
          value: "debugInfo",
          disabled: true,
        },
        {
          title: "Clear debug log",
          description: "Remove the current debug log file.",
          value: "debugClear",
        },
        {
          title: "Version",
          description: `v${PLUGIN_VERSION}`,
          value: "version",
          disabled: true,
        },
      ],
    })
    if (choice === undefined) return

    if (choice === "enabled") {
      await applySettings({ ...settings, enabled: !settings.enabled })
      return
    }
    if (choice === "capture") {
      await applySettings({ ...settings, capture: !settings.capture })
      return
    }
    if (choice === "sessionScope") {
      if (props.sessionID !== undefined) {
        await toggleSessionScope()
        return
      }
      const next = await props.ctx.ui.dialog.select<string>({
        title: "Session scope",
        current: current.sessionScope?.mode,
        options: [
          {
            title: "Log all sessions",
            description:
              "Record every session again, subject to the capture switch. The selected list is cleared; use a session panel to select one again.",
            value: "all",
          },
          {
            title: "Clear selected sessions (pause)",
            description:
              "Keep the scope limited but select nothing: no session is recorded until one is selected again. It does not delete data.",
            value: "clear",
          },
        ],
      })
      if (next === "all") await applySessionScope(() => api().updateSessionScope({ mode: "all" }))
      if (next === "clear") await applySessionScope(() => api().updateSessionScope({ action: "clear" }))
      return
    }
    if (choice === "http") {
      await applySettings({ ...settings, http: !settings.http })
      return
    }
    if (choice === "maintenance") {
      await applySettings({ ...settings, maintenance: !settings.maintenance })
      return
    }
    if (choice === "debug") {
      await applySettings({ ...settings, debug: !settings.debug })
      return
    }
    if (choice === "debugInfo") {
      const info = debugInfo()
      await props.ctx.ui.dialog.alert({
        title: "Debug log",
        message: info === undefined ? "The log is not available yet." : `${info.path} · ${formatBytes(info.bytes)}`,
      })
      return
    }
    if (choice === "debugClear") {
      await debug.clear()
      toast("debug log cleared", "success")
      return
    }
    if (choice === "reset") {
      try {
        await api().resetSettings()
        toast("settings reset to defaults", "success")
        await refreshStatus()
      } catch (cause) {
        toast(errorMessage(cause), "warning")
      }
      return
    }
    if (choice === "directory") {
      const value = await props.ctx.ui.dialog.prompt({
        title: "Storage directory",
        description:
          "Absolute path, ~ path, or a path relative to the project. Leave empty for the platform default. Applies on the next server start.",
        value: settings.directory,
      })
      if (value !== undefined) {
        await applySettings({ ...settings, directory: value.trim() })
        toast("storage directory saved; restart the server to apply", "info")
      }
      return
    }
    if (choice === "age") {
      const value = await props.ctx.ui.dialog.select<number>({
        title: "Retention age",
        current: settings.retentionMaxAgeDays,
        options: [
          { title: "Unlimited", description: "Never delete a session by age.", value: 0 },
          { title: "7 days", description: "Remove sessions inactive for more than a week.", value: 7 },
          { title: "30 days", description: "Default; remove sessions inactive for more than a month.", value: 30 },
          { title: "90 days", description: "Keep a quarter of history.", value: 90 },
          { title: "1 year", description: "Keep a year of history.", value: 365 },
        ],
      })
      if (value !== undefined) await applySettings({ ...settings, retentionMaxAgeDays: value })
      return
    }
    if (choice === "sessions") {
      const value = await props.ctx.ui.dialog.select<number>({
        title: "Retention session count",
        current: settings.retentionMaxSessions,
        options: [
          { title: "Unlimited", description: "Never delete by session count.", value: 0 },
          { title: "50 sessions", description: "Keep the 50 newest sessions.", value: 50 },
          { title: "200 sessions", description: "Default; keep the 200 newest sessions.", value: 200 },
          { title: "500 sessions", description: "Keep the 500 newest sessions.", value: 500 },
          { title: "1000 sessions", description: "Keep the 1000 newest sessions.", value: 1000 },
        ],
      })
      if (value !== undefined) await applySettings({ ...settings, retentionMaxSessions: value })
      return
    }

    const value = await props.ctx.ui.dialog.select<number | false>({
      title: "Retention disk budget",
      current: settings.diskBudget === 0 ? false : settings.diskBudget,
      options: BUDGET_PRESETS.map((preset) => ({
        title: preset.value === false ? "No budget" : preset.title,
        description:
          preset.value === false
            ? "No total byte budget. The age and session limits still apply."
            : `${preset.title} total budget across all sessions; the oldest sessions are removed first.`,
        value: preset.value,
      })),
    })
    if (value !== undefined) await applySettings({ ...settings, diskBudget: value === false ? 0 : value })
  }

  async function filterDialog(): Promise<void> {
    const value = await props.ctx.ui.dialog.prompt({
      title: "Search entries",
      description:
        "Searches the system prompt, messages, HTTP bodies and metadata. Leave empty to clear the search.",
      placeholder: "AGENTS.md, tool output, a model name…",
      value: filter(),
    })
    if (value !== undefined) setFilter(value.trim())
  }

  function toggleLive(): void {
    const next = !live()
    setLive(next)
    if (next) schedulePoll(0)
  }

  function toggleScope(): void {
    if (props.sessionID === undefined) {
      toast("No session is routed; the viewer shows all sessions", "info")
      return
    }
    setScope(scope() === "session" ? "all" : "session")
  }

  function cycleType(): void {
    setType(type() === "all" ? "assembled" : type() === "assembled" ? "http" : "all")
  }

  function refreshAll(): void {
    void refreshStatus()
    void refreshList("reset")
  }

  const headerLines = createMemo(() => {
    const current = status()
    const path = current === undefined ? "…" : props.ctx.ui.format.path(current.store.path)
    const settings = current?.settings
    const lines = [
      `Prompt log${props.sessionID === undefined ? " · all sessions" : ""} · ${path}`,
      current === undefined
        ? "waiting for the prompt logger rpc…"
        : `size ${formatBytes(current.store.bytes)} · ${current.cache.requests} requests`,
      settings === undefined
        ? `show ${scope()} · type ${type()} · live ${live() ? "on" : "off"}`
        : `show ${scope()} · type ${type()} · live ${live() ? "on" : "off"}${
            filter() === "" ? "" : ` · search “${filter()}”`
          } · logging ${scopeLabel(current?.sessionScope, settings.capture, props.sessionID)} · http ${
            settings.http ? "on" : "off"
          } · budget ${budgetLabel(settings.diskBudget)}`,
    ]
    return lines.map((line) => displayText(line, 800))
  })

  const warningLines = createMemo(() => {
    const current = status()
    if (current === undefined) return []
    const warnings: string[] = []
    if (current.version !== CONTRACT_VERSION) {
      warnings.push(`the server plugin speaks contract ${current.version}; this viewer expects ${CONTRACT_VERSION}`)
    }
    for (const warning of current.store.warnings) warnings.push(warningLabel(warning))
    if (current.store.exists === false) warnings.push("the store does not exist yet")
    if (current.cache.error !== null) warnings.push(`cache: ${current.cache.error}`)
    if (current.settings.maintenance === false) warnings.push("delete actions are disabled in the settings")
    if (current.lastWriteError !== null) {
      warnings.push(`last write failed at ${current.lastWriteError.at}: ${current.lastWriteError.message}`)
    }
    return [...new Set(warnings)].map((warning) => displayText(warning, 800))
  })

  const emptyLines = createMemo(() => {
    const current = status()
    if (current?.settings.capture === false) {
      return "logging is off; enable it from the settings (c)"
    }
    const sessionScope = current?.sessionScope
    if (sessionScope?.mode === "only" && sessionScope.sessions.length === 0) {
      return "logging is paused; press c to log all sessions again"
    }
    if (sessionScope?.mode === "only") {
      if (props.sessionID !== undefined && !isSelected(sessionScope, props.sessionID)) {
        return `logging is limited to ${sessionScope.sessions.length} selected session${
          sessionScope.sessions.length === 1 ? "" : "s"
        }; press shift+l to record this session`
      }
      if (props.sessionID === undefined) {
        return `logging is limited to ${sessionScope.sessions.length} selected session${
          sessionScope.sessions.length === 1 ? "" : "s"
        }`
      }
    }
    return "no entries yet; the store fills as requests are logged"
  })

  const listFooter = createMemo(() => {
    if (!help()) return "j/k move · enter open · n more · ? help · esc close"
    return "j/k move · g/G first/last · enter open · n more · a show · t type · f search · l live · shift+l only this session · x delete session · R refresh · c settings · esc close"
  })

  const helpLines = createMemo(() => [
    "j/k or arrows move the cursor; g/G jump to the ends.",
    "Enter opens the assembled prompt, the messages and the raw HTTP body.",
    "n loads older entries; the viewer keeps at most 200 in memory.",
    "a changes what the viewer shows: this session or all sessions; t cycles the request type.",
    "shift+l records only this session and pauses the others. Turning it off pauses this session instead of logging every session.",
    "f searches prompt content: system prompt, messages, HTTP bodies and metadata.",
    "In a request, e expands or collapses the truncated sections and j/k scrolls.",
    "shift+e loads the complete request when the preview read budget was hit.",
    "x deletes this session's log, shift+x deletes every session log, and c opens settings. Retention prunes the store instead of rotating a file.",
    "The log contains unredacted prompts. Treat a screenshot or a copy as sensitive data.",
  ])

  props.ctx.keymap.layer(() => {
    const command = (id: string, title: string, bind: string, run: () => void | Promise<void>) => ({ id, title, bind, run })

    if (detail() !== undefined) {
      return {
        commands: [
          command("prompt-logger.detail.up", "Scroll up", "up", () => scrollDetail(-1)),
          command("prompt-logger.detail.up.k", "Scroll up", "k", () => scrollDetail(-1)),
          command("prompt-logger.detail.down", "Scroll down", "down", () => scrollDetail(1)),
          command("prompt-logger.detail.down.j", "Scroll down", "j", () => scrollDetail(1)),
          command("prompt-logger.detail.page.up", "Page up", "pageup", () => scrollDetail(-DETAIL_PAGE)),
          command("prompt-logger.detail.page.down", "Page down", "pagedown", () => scrollDetail(DETAIL_PAGE)),
          command("prompt-logger.detail.home", "First line", "home", () => {
            setDetailOffset(0)
          }),
          command("prompt-logger.detail.end", "Last line", "end", () => {
            setDetailOffset(Math.max(0, detailLines().length - DETAIL_PAGE))
          }),
          command("prompt-logger.detail.expand", "Expand or collapse sections", "e", toggleExpand),
          command("prompt-logger.detail.full", "Load the complete request", "shift+e", () => void loadFullDetail()),
          command("prompt-logger.detail.back", "Back to the list", "escape", closeDetail),
          command("prompt-logger.detail.backspace", "Back to the list", "backspace", closeDetail),
          command("prompt-logger.detail.close", "Close the viewer", "q", () => props.close()),
        ],
      }
    }

    return {
      commands: [
        command("prompt-logger.up", "Move up", "up", () => move(-1)),
        command("prompt-logger.up.k", "Move up", "k", () => move(-1)),
        command("prompt-logger.down", "Move down", "down", () => move(1)),
        command("prompt-logger.down.j", "Move down", "j", () => move(1)),
        command("prompt-logger.page.up", "Page up", "pageup", () => move(-10)),
        command("prompt-logger.page.down", "Page down", "pagedown", () => move(10)),
        command("prompt-logger.first", "First entry", "g", () => moveEdge(false)),
        command("prompt-logger.last", "Last entry", "shift+g", () => moveEdge(true)),
        command("prompt-logger.open", "Open the record", "return", () => void openDetail()),
        command("prompt-logger.more", "Load older entries", "n", () => void loadMore()),
        command("prompt-logger.scope", "Toggle session/all sessions", "a", toggleScope),
        command("prompt-logger.type", "Cycle record type", "t", cycleType),
        command("prompt-logger.filter", "Filter entries", "f", () => void filterDialog()),
        command("prompt-logger.live", "Toggle live updates", "l", toggleLive),
        command("prompt-logger.only", "Log only this session", "shift+l", () => void toggleSessionScope()),
        command("prompt-logger.refresh", "Refresh", "shift+r", refreshAll),
        command("prompt-logger.truncate", "Delete this session's log", "x", () => void truncate("current")),
        command("prompt-logger.truncate.all", "Delete every session log", "shift+x", () => void truncate("all")),
        command("prompt-logger.settings", "Settings", "c", () => void settingsDialog()),
        command("prompt-logger.help", "Help", "?", () => {
          setHelp((value) => !value)
        }),
        command("prompt-logger.close", "Close the viewer", "escape", () => props.close()),
        command("prompt-logger.close.q", "Close the viewer", "q", () => props.close()),
      ],
    }
  })

  createEffect(
    on(
      [scope, type, filter],
      () => {
        setCursor(0)
        setDetailData(undefined)
        setDetailOffset(0)
        void refreshList("reset")
      },
      { defer: true },
    ),
  )

  let settingsOpened = false
  createEffect(() => {
    if (props.openSettings !== true || settingsOpened || status() === undefined) return
    settingsOpened = true
    void settingsDialog()
  })

  void refreshStatus()
  void refreshList("reset")
  subscribe()
  schedulePoll(2000)

  onCleanup(() => {
    disposed = true
    listAbort?.abort()
    detailAbort?.abort()
    if (pollTimer !== undefined) clearTimeout(pollTimer)
    if (debounceTimer !== undefined) clearTimeout(debounceTimer)
    unsubscribe?.()
    unsubscribeSettings?.()
  })

  const color = (tone: "base" | "muted" | "warning" | "accent"): RGBA => {
    switch (tone) {
      case "muted":
        return props.ctx.theme.text.muted
      case "warning":
        return props.ctx.theme.text.feedback.warning.base
      case "accent":
        return props.ctx.theme.text.feedback.info.base
      default:
        return props.ctx.theme.text.base
    }
  }

  return (
    <box flexDirection="column" paddingLeft={1} paddingRight={1}>
      <Show
        when={detail() !== undefined}
        fallback={
          <scrollbox
            flexGrow={1}
            scrollY={true}
            ref={(target: unknown) => {
              scroller = target as Scroller
              const focusable = target as { focusable?: boolean }
              if (focusable !== null && typeof focusable === "object") focusable.focusable = false
            }}
            verticalScrollbarOptions={{ visible: true }}
          >
            <For each={headerLines()}>{(line) => <text fg={color("base")}>{line}</text>}</For>
            <For each={warningLines()}>{(line) => <text fg={color("warning")}>warning: {line}</text>}</For>
            <text fg={color("muted")}>{""}</text>
            <Show when={help()}>
              <For each={helpLines()}>
                {(line) => <text fg={color("muted")}>{line}</text>}
              </For>
              <text fg={color("muted")}>{""}</text>
            </Show>
            <For each={entries()}>
              {(entry, index) => {
                const selected = () => index() === cursor()
                return (
                  <text
                    id={`row-${index()}`}
                    fg={entry.type === "http" ? color("accent") : color("base")}
                    bg={selected() ? props.ctx.theme.background.raised.high : undefined}
                    attributes={selected() ? TextAttributes.BOLD : undefined}
                  >
                    {fitText(entryLine(entry), rowWidth())}
                  </text>
                )
              }}
            </For>
            <Show when={entries().length === 0}>
              <text fg={color("muted")}>{emptyLines()}</text>
            </Show>
            <Show when={loading()}>
              <text fg={color("muted")}>loading…</text>
            </Show>
            <Show when={error() !== undefined}>
              <text fg={color("warning")}>error: {displayText(error(), 800)}</text>
            </Show>
            <text fg={color("muted")}>{""}</text>
            <text fg={color("muted")}>{listFooter()}</text>
          </scrollbox>
        }
      >
        <Show when={detail()}>
          {(current) => (
            <DetailPane
              ctx={props.ctx}
              detail={current()}
              lines={detailLines()}
              page={detailPage()}
              offset={detailOffset()}
              data={detailData()}
              loading={detailLoading()}
              expanded={expanded()}
              hasTruncated={hasTruncated()}
            />
          )}
        </Show>
      </Show>
    </box>
  )
}
