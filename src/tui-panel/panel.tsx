/** @jsxImportSource @opentui/solid */
import { TextAttributes, type RGBA } from "@opentui/core"
import type { Context } from "@opencode/plugin/tui/context"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import type { LogSummary } from "../log/types"
import { promptLogApi } from "../rpc-client"
import { CONTRACT_VERSION, type ListResponse, type StatusResponse } from "../rpc"
import type { SettingsOverrides } from "../settings"
import { detailLinesForSections, type DetailToken } from "../detail-lines"
import { DETAIL_PAGE, PREVIEW_LIMIT, displayText, entryLine, entryTitle, fitText, formatBytes, mergeSummaries, sectionsFor, summaryKey, type Section, type SectionTone } from "../view-model"

type Scroller = { scrollChildIntoView?: ((id: string) => void) | undefined }
type Detail = { readonly entry: LogSummary; readonly sections: readonly Section[] }
type ListMode = "reset" | "refresh" | "more"
type Source = "current" | "backup"
type Scope = "session" | "all"
type TypeFilter = "all" | "assembled" | "http"

const ROTATE_PRESETS: readonly { title: string; value: number | false }[] = [
  { title: "64 MB", value: 64 * 1024 * 1024 },
  { title: "256 MB", value: 256 * 1024 * 1024 },
  { title: "1 GB", value: 1024 * 1024 * 1024 },
  { title: "Never rotate", value: false },
]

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
  const [cursor, setCursor] = createSignal(0)
  const [source, setSource] = createSignal<Source>("current")
  const [scope, setScope] = createSignal<Scope>(
    props.initialScope ?? (props.sessionID === undefined ? "all" : "session"),
  )
  const [type, setType] = createSignal<TypeFilter>("all")
  const [filter, setFilter] = createSignal("")
  const [live, setLive] = createSignal(true)
  const [loading, setLoading] = createSignal(false)
  const [indexing, setIndexing] = createSignal(false)
  const [hasMore, setHasMore] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [help, setHelp] = createSignal(false)
  const [detail, setDetail] = createSignal<Detail>()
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
  let disposed = false
  let lastSearchKey = ""
  let lastSearchAt = 0

  function errorMessage(cause: unknown): string {
    if (cause instanceof Error) return cause.message
    if (cause !== null && typeof cause === "object" && "message" in cause) return String((cause as { message: unknown }).message)
    return "the prompt logger rpc is unavailable"
  }

  function isAbort(cause: unknown): boolean {
    return cause !== null && typeof cause === "object" && "name" in cause && (cause as { name?: string }).name === "AbortError"
  }

  function toast(message: string, variant: "info" | "success" | "warning" | "error" = "info"): void {
    props.ctx.ui.toast.show({ message: displayText(message, 600), variant })
  }

  function listInput(before?: number, cursor?: string) {
    return {
      source: source(),
      ...(scope() === "session" && props.sessionID !== undefined ? { sessionID: props.sessionID } : {}),
      ...(type() === "all" ? {} : { type: type() }),
      ...(filter().trim() === "" ? {} : { query: filter().trim() }),
      limit: 50,
      ...(before === undefined ? {} : { before }),
      ...(cursor === undefined ? {} : { cursor }),
    }
  }

  function isV2(): boolean {
    return status()?.format === "v2"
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
        const searchKey = `${query}\u0000${source()}\u0000${scope()}\u0000${props.sessionID ?? ""}\u0000${type()}`
        // The live poll refreshes the normal list every two seconds. A content
        // search over the store is heavier: keep its result for a few seconds
        // unless the user explicitly refreshes or changes a filter.
        if (mode === "refresh" && searchKey === lastSearchKey && Date.now() - lastSearchAt < 5_000) return
        const result = await api().search(
          {
            source: source(),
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
        setIndexing(false)
        setError(result.error ?? undefined)
        setCursor(0)
        return
      }

      const last = mode === "more" ? entries().at(-1) : undefined
      const before = last?.cursor === undefined ? last?.offset : undefined
      const cursor = last?.cursor
      const result: ListResponse = await api().list(listInput(before, cursor), controller.signal)
      if (generation !== listGeneration) return
      setIndexing(result.indexing)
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
      } else if (!result.indexing && result.records === 0 && result.entries.length === 0) {
        // The log was truncated or rotated by another process: do not keep
        // showing offsets that no longer exist.
        setEntries([])
        setHasMore(false)
        setCursor(0)
      } else {
        const current = entries()
        const paged = result.entries[0]?.cursor !== undefined || current[0]?.cursor !== undefined
        if (paged) {
          const merged = mergeSummaries(current, result.entries)
          setEntries(merged)
          if (result.hasMore) setHasMore(true)
          setCursor((value) => Math.min(value, Math.max(0, merged.length - 1)))
        } else {
          const currentNewest = current[0]?.offset ?? -1
          const nextNewest = result.entries[0]?.offset ?? -1
          const known = new Set(current.map((entry) => entry.offset))
          const fresh = result.entries.filter((entry) => !known.has(entry.offset))
          // A newer index that starts behind the current one belongs to a
          // rotated or truncated file: replace instead of merging stale rows.
          const merged =
            nextNewest !== -1 && currentNewest !== -1 && nextNewest < currentNewest
              ? [...result.entries]
              : [...fresh, ...current].slice(0, 200)
          setEntries(merged)
          if (result.hasMore) setHasMore(true)
          setCursor((value) => Math.min(value, Math.max(0, merged.length - 1)))
        }
      }
      if (result.indexing) {
        // Do not wait for the two-second live poll while the first page is
        // still being indexed.
        if (pollTimer !== undefined) {
          clearTimeout(pollTimer)
          pollTimer = undefined
        }
        schedulePoll(400)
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
        if (!disposed && (live() || indexing())) schedulePoll(indexing() ? 400 : 2000)
      })()
    }, delay)
    ;(pollTimer as { unref?: () => void }).unref?.()
  }

  function subscribe(): void {
    try {
      unsubscribe = api().onChanged((event) => {
        const current = status()
        if (current !== undefined && event.file !== current.file.path) return
        if (event.reason === "rotate" || event.reason === "truncate") {
          setEntries([])
          setCursor(0)
          setDetail(undefined)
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

  async function openDetail(): Promise<void> {
    const entry = entries()[cursor()]
    if (entry === undefined) return
    detailAbort?.abort()
    const controller = new AbortController()
    detailAbort = controller
    setDetailLoading(true)
    try {
      const result = await api().read(
        {
          source: source(),
          ...(entry.key === undefined ? {} : { key: entry.key }),
          offset: entry.offset,
          bytes: entry.bytes,
        },
        controller.signal,
      )
      if (result.stale) {
        toast("the log changed under the viewer; refreshing", "warning")
        setDetail(undefined)
        await refreshList("reset")
        return
      }
      const sections =
        result.record === null
          ? [
              {
                title: result.truncated ? "Record (truncated)" : "Record",
                text:
                  result.raw ??
                  (result.parseError ? "the line is not valid JSON" : "the record could not be read"),
              },
            ]
          : sectionsFor(result.record, PREVIEW_LIMIT, {
              httpEnabled: status()?.settings.http.value,
            })
      setDetail({ entry, sections })
      setDetailOffset(0)
    } catch (cause) {
      if (!isAbort(cause)) setError(errorMessage(cause))
    } finally {
      setDetailLoading(false)
    }
  }

  function closeDetail(): void {
    setDetail(undefined)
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

  function rotateLabel(value: number): string {
    return value === 0 ? (isV2() ? "no budget" : "off") : formatBytes(value)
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

  async function truncate(target: "current" | "backup" | "all"): Promise<void> {
    if (status()?.settings.maintenance === false) {
      toast("maintenance is disabled in the configuration", "warning")
      return
    }
    if (isV2() && target === "backup") {
      toast("the v2 store has no rotated backup", "warning")
      return
    }
    if (isV2() && target === "current" && props.sessionID === undefined) {
      toast("open a session to delete its log", "warning")
      return
    }
    const what = isV2()
      ? target === "current"
        ? "this session's log"
        : "all session logs"
      : target === "current"
        ? "the current log"
        : target === "backup"
          ? "the rotated backup"
          : "the current log and its backup"
    const confirmed = await props.ctx.ui.dialog.confirm({
      title: "Delete the prompt log?",
      message: `This removes ${what}. The action cannot be undone.`,
      label: { confirm: "Delete", cancel: "Cancel" },
    })
    if (confirmed !== true) return
    try {
      const result = await api().truncate(target, isV2() ? props.sessionID : undefined)
      toast(`removed ${formatBytes(result.bytesFreed)}`, "success")
      setDetail(undefined)
      setDetailOffset(0)
      await refreshStatus()
      await refreshList("reset")
    } catch (cause) {
      toast(errorMessage(cause), "warning")
    }
  }

  async function rotate(): Promise<void> {
    if (isV2()) {
      toast("the v2 store is per session; rotation is replaced by retention", "warning")
      return
    }
    if (status()?.settings.maintenance === false) {
      toast("maintenance is disabled in the configuration", "warning")
      return
    }
    const confirmed = await props.ctx.ui.dialog.confirm({
      title: "Rotate the prompt log now?",
      message: "The current log becomes <file>.1 and the previous backup is replaced.",
      label: { confirm: "Rotate", cancel: "Cancel" },
    })
    if (confirmed !== true) return
    try {
      const result = await api().rotate()
      toast(result.rotated ? `rotated ${formatBytes(result.bytes)}` : "there is no log to rotate", "success")
      setDetail(undefined)
      setDetailOffset(0)
      await refreshStatus()
      await refreshList("reset")
    } catch (cause) {
      toast(errorMessage(cause), "warning")
    }
  }

  async function applySettings(input: SettingsOverrides): Promise<void> {
    try {
      await api().updateSettings(input)
      toast("settings saved", "success")
      await refreshStatus()
    } catch (cause) {
      toast(errorMessage(cause), "warning")
    }
  }

  async function settingsDialog(): Promise<void> {
    const current = status()
    if (current === undefined) {
      toast("the prompt logger status is not available yet", "warning")
      return
    }
    const origin = (value: { origin: "config" | "override" }): string => value.origin
    const choice = await props.ctx.ui.dialog.select<string>({
      title: "Prompt logger settings",
      options: [
        {
          title: `Logging: ${current.settings.enabled.value ? "on" : "off"} (${origin(current.settings.enabled)})`,
          description:
            "Record one assembled request per model call: system prompt, messages, agent, model and tools. Off writes nothing and keeps the viewer available.",
          value: "enabled",
        },
        {
          title: `HTTP bodies: ${current.settings.http.value ? "on" : "off"} (${origin(current.settings.http)})`,
          description:
            "Capture the exact provider request body as bytes and link it to the assembled request. Gzip and binary bodies stay lossless. Usually the largest part of the store.",
          value: "http",
        },
        {
          title: `${isV2() ? "Disk budget" : "Rotation"}: ${rotateLabel(current.settings.rotateBytes.value)} (${origin(
            current.settings.rotateBytes,
          )})`,
          description: isV2()
            ? `Total size of all sessions. Oldest sessions are deleted first. Also keeps sessions for at most ${
                current.settings.retention?.maxAgeDays === 0
                  ? "unlimited time"
                  : `${current.settings.retention?.maxAgeDays ?? "…"} days`
              } and ${
                current.settings.retention?.maxSessions === null
                  ? "unlimited sessions"
                  : `${current.settings.retention?.maxSessions ?? "…"} sessions`
              }.`
            : "Rename the current file to <file>.1 and start a fresh file. Only one backup is kept.",
          value: "rotate",
        },
        {
          title: "Reset to the configuration file",
          description:
            "Remove every runtime override for logging, HTTP capture, the disk budget and retention limits. Applies opencode.json(c) again; does not delete data.",
          value: "reset",
        },
        {
          title: `Retention age: ${
            current.settings.retentionMaxAgeDays?.value === 0
              ? "unlimited"
              : `${current.settings.retentionMaxAgeDays?.value ?? "…"} days`
          } (${origin(current.settings.retentionMaxAgeDays ?? { origin: "config" })})`,
          description:
            "Delete sessions whose last write is older than this when retention runs. Zero means unlimited. This is a runtime override.",
          value: "age",
        },
        {
          title: `Retention sessions: ${
            current.settings.retentionMaxSessions?.value === 0
              ? "unlimited"
              : `${current.settings.retentionMaxSessions?.value ?? "…"} sessions`
          } (${origin(current.settings.retentionMaxSessions ?? { origin: "config" })})`,
          description:
            "Keep at most this many sessions after the age and byte limits are applied. Zero means unlimited. This is a runtime override.",
          value: "sessions",
        },
      ],
    })
    if (choice === undefined) return

    if (choice === "enabled") {
      await applySettings({ enabled: !current.settings.enabled.value })
      return
    }
    if (choice === "http") {
      await applySettings({ http: !current.settings.http.value })
      return
    }
    if (choice === "reset") {
      try {
        await api().resetSettings()
        toast("settings reset to the configuration file", "success")
        await refreshStatus()
      } catch (cause) {
        toast(errorMessage(cause), "warning")
      }
      return
    }
    if (choice === "age") {
      const value = await props.ctx.ui.dialog.select<number>({
        title: "Retention age",
        current: current.settings.retentionMaxAgeDays?.value ?? 0,
        options: [
          { title: "Unlimited", description: "Never delete a session by age.", value: 0 },
          { title: "7 days", description: "Remove sessions inactive for more than a week.", value: 7 },
          { title: "30 days", description: "Default; remove sessions inactive for more than a month.", value: 30 },
          { title: "90 days", description: "Keep a quarter of history.", value: 90 },
          { title: "1 year", description: "Keep a year of history.", value: 365 },
        ],
      })
      if (value !== undefined) await applySettings({ retentionMaxAgeDays: value })
      return
    }
    if (choice === "sessions") {
      const value = await props.ctx.ui.dialog.select<number>({
        title: "Retention session count",
        current: current.settings.retentionMaxSessions?.value ?? 0,
        options: [
          { title: "Unlimited", description: "Never delete by session count.", value: 0 },
          { title: "50 sessions", description: "Keep the 50 newest sessions.", value: 50 },
          { title: "200 sessions", description: "Default; keep the 200 newest sessions.", value: 200 },
          { title: "500 sessions", description: "Keep the 500 newest sessions.", value: 500 },
          { title: "1000 sessions", description: "Keep the 1000 newest sessions.", value: 1000 },
        ],
      })
      if (value !== undefined) await applySettings({ retentionMaxSessions: value })
      return
    }

    const value = await props.ctx.ui.dialog.select<number | false>({
      title: isV2() ? "Retention disk budget" : "Rotate the log at",
      current: current.settings.rotateBytes.value === 0 ? false : current.settings.rotateBytes.value,
      options: ROTATE_PRESETS.map((preset) => ({
        title: preset.value === false ? (isV2() ? "No budget" : "Never rotate") : preset.title,
        description:
          preset.value === false
            ? isV2()
              ? "No total byte budget. The age and session limits still apply."
              : "The file grows without a size limit."
            : isV2()
              ? `${preset.title} total budget across all sessions; the oldest sessions are removed first.`
              : `Rotate when the file reaches ${preset.title}.`,
        value: preset.value,
      })),
    })
    if (value !== undefined) await applySettings({ rotateBytes: value })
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

  function toggleSource(): void {
    if (isV2()) {
      toast("the v2 store has no rotated backup", "info")
      return
    }
    setSource(source() === "current" ? "backup" : "current")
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
    const path = current === undefined ? "…" : props.ctx.ui.format.path(current.file.path)
    const index = current?.index
    const settings = current?.settings
    const lines = [
      `Prompt log${props.sessionID === undefined ? " · all sessions" : ""} · ${path}`,
      current === undefined
        ? "waiting for the prompt logger rpc…"
        : isV2()
          ? `size ${formatBytes(current.file.bytes)} · ${index?.entries ?? 0} requests${
              index?.state === "scanning" ? " (indexing…)" : ""
            }${index?.capped === true ? " (capped)" : ""}`
          : `size ${formatBytes(current.file.bytes)} · backup ${formatBytes(current.backup.bytes)} · records ${index?.entries ?? 0}${
              index?.state === "scanning" ? " (indexing…)" : ""
            }${index?.capped === true ? " (capped)" : ""}`,
      settings === undefined
        ? `scope ${scope()} · type ${type()} · live ${live() ? "on" : "off"}`
        : `scope ${scope()} · ${isV2() ? "" : `source ${source()} · `}type ${
            isV2() && type() === "http" ? "with-body" : type()
          } · live ${live() ? "on" : "off"}${
            filter() === "" ? "" : ` · search “${filter()}”`
          } · logging ${settings.enabled.value ? "on" : "off"} (${settings.enabled.origin}) · http ${
            settings.http.value ? "on" : "off"
          } · ${isV2() ? "budget" : "rotate"} ${rotateLabel(settings.rotateBytes.value)}`,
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
    for (const warning of current.file.warnings) warnings.push(warningLabel(warning))
    if (current.file.exists === false) warnings.push("the log file does not exist yet")
    if (current.index.error !== null) warnings.push(`index: ${current.index.error}`)
    if (current.settings.maintenance === false) warnings.push("maintenance is disabled in the configuration")
    if (current.lastWriteError !== null) {
      warnings.push(`last write failed at ${current.lastWriteError.at}: ${current.lastWriteError.message}`)
    }
    return [...new Set(warnings)].map((warning) => displayText(warning, 800))
  })

  const listFooter = createMemo(() => {
    if (!help()) return "j/k move · enter open · n more · ? help · esc close"
    return isV2()
      ? `j/k move · g/G first/last · enter open · n more · a scope · t type · f search · l live · x delete session · R refresh · c settings · esc close`
      : `j/k move · g/G first/last · enter open · n more · s source · a scope · t type · f search · l live · r rotate · x truncate · b backup · R refresh · c settings · esc close`
  })

  const helpLines = createMemo(() => [
    "j/k or arrows move the cursor; g/G jump to the ends.",
    "Enter opens the assembled prompt, the messages and the raw HTTP body.",
    "n loads older entries; the viewer keeps at most 200 in memory.",
    isV2()
      ? "a shows all sessions; t cycles the record type. The v2 store has no rotated backup."
      : "s switches to the rotated backup; a shows all sessions; t cycles the record type.",
    "f searches prompt content: system prompt, messages, HTTP bodies and metadata.",
    isV2()
      ? "x deletes this session's log, shift+x deletes every session log, and c opens settings. Retention prunes the store instead of rotating a file."
      : "r rotates now, x truncates the current log, b deletes the backup, c opens settings.",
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
        command("prompt-logger.source", "Toggle current/backup", "s", toggleSource),
        command("prompt-logger.scope", "Toggle session/all sessions", "a", toggleScope),
        command("prompt-logger.type", "Cycle record type", "t", cycleType),
        command("prompt-logger.filter", "Filter entries", "f", () => void filterDialog()),
        command("prompt-logger.live", "Toggle live updates", "l", toggleLive),
        command("prompt-logger.refresh", "Refresh", "shift+r", refreshAll),
        command("prompt-logger.rotate", "Rotate now", "r", () => void rotate()),
        command("prompt-logger.truncate", "Truncate the current log", "x", () => void truncate("current")),
        command("prompt-logger.truncate.all", "Truncate everything", "shift+x", () => void truncate("all")),
        command("prompt-logger.backup", "Delete the backup", "b", () => void truncate("backup")),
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
      [source, scope, type, filter],
      () => {
        setCursor(0)
        setDetail(undefined)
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

  const sectionColor = (tone: SectionTone | undefined): RGBA => {
    switch (tone) {
      case "metadata":
        return props.ctx.theme.text.muted
      case "system":
        return props.ctx.theme.text.feedback.info.base
      case "messages":
        return props.ctx.theme.text.feedback.success.base
      case "tools":
        return props.ctx.theme.text.feedback.warning.base
      case "http-meta":
      case "http-body":
        return props.ctx.theme.text.action.primary.base
      case "warning":
        return props.ctx.theme.text.feedback.warning.base
      default:
        return props.ctx.theme.text.base
    }
  }

  const tokenColor = (token: DetailToken | undefined, fallback: RGBA): RGBA => {
    switch (token) {
      case "key":
        return props.ctx.theme.syntax.variable
      case "string":
        return props.ctx.theme.syntax.string
      case "number":
        return props.ctx.theme.syntax.number
      case "boolean":
        return props.ctx.theme.syntax.keyword
      case "null":
        return props.ctx.theme.syntax.comment
      case "punctuation":
        return props.ctx.theme.syntax.punctuation
      default:
        return fallback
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
            <Show when={entries().length === 0 && !indexing()}>
              <text fg={color("muted")}>
                {source() === "backup" && status()?.backup.exists === false
                  ? "no rotated backup exists yet; press s for the current log"
                  : status()?.settings.enabled.value === false
                    ? "logging is off; enable it from the settings (c)"
                    : "no entries yet; the index will fill as the log is read"}
              </text>
            </Show>
            <Show when={indexing()}>
              <text fg={color("muted")}>indexing the log…</text>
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
        <box flexDirection="column" flexGrow={1}>
          <Show when={detail()}>
            {(current) => (
              <>
                <text fg={color("base")} attributes={TextAttributes.BOLD}>
                  {entryTitle(current().entry)}
                </text>
                <text fg={color("muted")}>
                  section page {Math.floor(detailOffset() / DETAIL_PAGE) + 1} of{" "}
                  {Math.max(1, Math.ceil(detailLines().length / DETAIL_PAGE))} · j/k scroll · esc back · q close
                </text>
                <text fg={color("muted")}>{""}</text>
                <Show when={detailLoading()}>
                  <text fg={color("muted")}>loading the record…</text>
                </Show>
                <For each={detailPage()}>
                  {(line) => {
                    const lineColor = line.tone === undefined ? color("base") : sectionColor(line.tone)
                    return (
                      <text fg={lineColor} attributes={line.bold === true ? TextAttributes.BOLD : undefined}>
                        <For each={line.segments}>
                          {(segment) => (
                            <span {...({ fg: tokenColor(segment.token, lineColor) } as {})}>{segment.text}</span>
                          )}
                        </For>
                      </text>
                    )
                  }}
                </For>
                <text fg={color("muted")}>{""}</text>
                <text fg={color("muted")}>
                  {detailOffset() + 1}–{Math.min(detailOffset() + DETAIL_PAGE, detailLines().length)} of{" "}
                  {detailLines().length} lines · the record is displayed as sanitized plain text
                </text>
              </>
            )}
          </Show>
        </box>
      </Show>
    </box>
  )
}
