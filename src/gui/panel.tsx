/** @jsxImportSource solid-js */
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { createLatest, usePanel, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type { LogSummary } from "../log/types"
import { MAX_FULL_RECORD_BYTES, MAX_RECORD_BYTES } from "../log/limits"
import { CONTRACT_VERSION, type ListResponse } from "../rpc"
import { promptLogApi } from "../rpc-client"
import { SectionList } from "./section"
import { errorMessage, warningLabel } from "../ui-support"
import { isSelected, scopeLabel } from "../session-scope"
import {
  PREVIEW_LIMIT,
  displayText,
  entryLine,
  entryTitle,
  expandAllSections,
  formatBytes,
  mergeSummaries,
  sectionsFor,
  summaryKey,
  type Section,
} from "../view-model"

type Props = {
  readonly session: MountedSession
}

type Scope = "session" | "all"
type TypeFilter = "all" | "assembled" | "http"

/**
 * Desktop prompt log panel. It is session scoped by default, reads only
 * summaries until a row is opened, and stops polling while the panel is
 * hidden. A section is previewed at 16 KB and can be expanded in place; the
 * request itself is capped at MAX_RECORD_BYTES by the server.
 */
export function LogPanel(props: Props) {
  const ctx = usePlugin()
  const panel = usePanel()

  const [scope, setScope] = createSignal<Scope>("session")
  const [type, setType] = createSignal<TypeFilter>("all")
  const [filterInput, setFilterInput] = createSignal("")
  const [filter, setFilter] = createSignal("")
  const [live, setLive] = createSignal(true)
  const [tick, setTick] = createSignal(0)
  const [rows, setRows] = createSignal<readonly LogSummary[]>([])
  const [hasMore, setHasMore] = createSignal(false)
  const [selected, setSelected] = createSignal<LogSummary>()
  const [expanded, setExpanded] = createSignal<ReadonlySet<number>>(new Set<number>())
  const [expandedTexts, setExpandedTexts] = createSignal<Record<number, string>>({})
  const [collapsedSections, setCollapsedSections] = createSignal<ReadonlySet<number>>(new Set<number>())
  const [fullRead, setFullRead] = createSignal(false)
  const [detailHttpEnabled, setDetailHttpEnabled] = createSignal<boolean>()
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  let filterTimer: ReturnType<typeof setTimeout> | undefined
  let moreAbort: AbortController | undefined
  let listScroller: HTMLDivElement | undefined
  let detailScroller: HTMLDivElement | undefined

  const api = () => promptLogApi(props.session.server.client, { directory: props.session.directory })

  function notify(title: string, description: string, variant: "default" | "success" | "error" = "default"): void {
    ctx.toast.show({ title, description: displayText(description, 800), variant })
  }

  function resetRows(): void {
    moreAbort?.abort()
    setRows([])
    setSelected(undefined)
    setExpanded(new Set<number>())
    setExpandedTexts({})
    setCollapsedSections(new Set<number>())
    setFullRead(false)
    setHasMore(false)
  }

  function listInput() {
    return {
      ...(scope() === "session" ? { sessionID: props.session.id } : {}),
      ...(type() === "all" ? {} : { type: type() }),
      ...(filter() === "" ? {} : { query: filter() }),
      limit: 50,
    }
  }

  const statusSource = createMemo(() => {
    tick()
    if (!panel.visible()) return undefined
    return { client: props.session.server.client, directory: props.session.directory }
  })
  const status = createLatest(statusSource, (value, signal) =>
    promptLogApi(value.client, { directory: value.directory }).status(signal),
  )

  const searchMode = () => filter() !== ""

  const listSource = createMemo(() => {
    tick()
    if (!panel.visible()) return undefined
    // A primitive key keeps createLatest from re-running on object identity.
    // tick() is part of it so the live refresh still fetches a new page.
    return [tick(), scope(), type(), filter(), searchMode() ? "search" : "list", props.session.id, props.session.directory ?? ""].join("\u0000")
  })
  const list = createLatest(listSource, async (key, signal) => {
    const api = promptLogApi(props.session.server.client, { directory: props.session.directory })
    if (searchMode()) {
      const result = await api.search(
        { ...listInput(), query: filter(), limit: 50, ignoreCase: true },
        signal,
      )
      return {
        entries: result.matches.map((match) => match.entry),
        hasMore: false,
        records: result.matches.length,
        error: result.error,
        search: true as const,
        key,
      }
    }
    const result = await api.list(listInput(), signal)
    return { ...result, search: false as const, key }
  })

  const detailSource = createMemo(() => {
    const entry = selected()
    if (entry === undefined || !panel.visible()) return undefined
    return {
      client: props.session.server.client,
      directory: props.session.directory,
      entry,
      maxBytes: fullRead() ? MAX_FULL_RECORD_BYTES : undefined,
    }
  })
  const detail = createLatest(detailSource, async (value, signal) => {
    const result = await promptLogApi(value.client, { directory: value.directory }).read(
      {
        key: value.entry.key,
        ...(value.maxBytes === undefined ? {} : { maxBytes: value.maxBytes }),
      },
      signal,
    )
    return { ...result, key: value.entry.key }
  })
  const currentDetail = createMemo(() => {
    const latest = detail.latest
    const entry = selected()
    if (latest === undefined || entry === undefined || latest.key !== entry.key) return undefined
    return latest
  })

  createEffect(() => {
    const latest = list.latest
    if (latest === undefined) return
    // A source change keeps the previous result in createLatest while the new
    // one loads. Do not paint rows from the old query, scope or type.
    if (latest.key !== listSource()) return
    if (latest.records === 0 && latest.entries.length === 0) {
      setRows([])
      setHasMore(false)
      setSelected(undefined)
      return
    }
    if (latest.search) {
      setRows(latest.entries)
      setHasMore(false)
      return
    }
    setRows((current) => mergeSummaries(current, latest.entries))
    setHasMore(latest.hasMore)
  })

  createEffect(() => {
    if (!panel.visible() || !live()) return
    const timer = setInterval(() => setTick((value) => value + 1), 2000)
    onCleanup(() => clearInterval(timer))
  })

  createEffect(() => {
    if (!panel.visible()) return
    const client = props.session.server.client
    const directory = props.session.directory
    let unsubscribe: (() => void) | undefined
    let unsubscribeSettings: (() => void) | undefined
    try {
      unsubscribe = promptLogApi(client, { directory }).onChanged((event) => {
        if (event.store !== status.latest?.store.path) return
        if (event.reason === "truncate") {
          resetRows()
          setTick((value) => value + 1)
          return
        }
        if (live()) setTick((value) => value + 1)
      })
      unsubscribeSettings = promptLogApi(client, { directory }).onSettingsChanged(() => {
        setTick((value) => value + 1)
      })
    } catch {
      // The event stream is optional; polling is the fallback.
    }
    onCleanup(() => {
      unsubscribe?.()
      unsubscribeSettings?.()
    })
  })

  createEffect(
    on(
      () => props.session.id,
      () => {
        resetRows()
        setTick((value) => value + 1)
      },
      { defer: true },
    ),
  )

  onCleanup(() => {
    moreAbort?.abort()
    if (filterTimer !== undefined) clearTimeout(filterTimer)
  })

  createEffect(() => {
    if (!panel.visible()) return
    const target = selected() === undefined ? listScroller : detailScroller
    queueMicrotask(() => target?.focus())
  })

  function onPanelKeyDown(event: KeyboardEvent): void {
    const tag = (event.target as HTMLElement | null)?.tagName
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
    const scroller = selected() === undefined ? listScroller : detailScroller
    if (scroller === undefined) return
    const page = Math.max(120, Math.floor(scroller.clientHeight * 0.9))
    switch (event.key) {
      case "ArrowDown":
        scroller.scrollTop += 40
        break
      case "ArrowUp":
        scroller.scrollTop -= 40
        break
      case "PageDown":
        scroller.scrollTop += page
        break
      case "PageUp":
        scroller.scrollTop -= page
        break
      case "Home":
        scroller.scrollTop = 0
        break
      case "End":
        scroller.scrollTop = scroller.scrollHeight
        break
      case "Escape":
        if (selected() === undefined) return
        closeEntry()
        break
      default:
        return
    }
    event.preventDefault()
  }

  function changeScope(next: Scope): void {
    if (next === scope()) return
    resetRows()
    setScope(next)
  }

  function changeType(next: TypeFilter): void {
    if (next === type()) return
    resetRows()
    setType(next)
  }

  function onFilterInput(value: string): void {
    setFilterInput(value)
    if (filterTimer !== undefined) clearTimeout(filterTimer)
    filterTimer = setTimeout(() => {
      filterTimer = undefined
      resetRows()
      setFilter(value.trim())
    }, 250)
    ;(filterTimer as { unref?: () => void }).unref?.()
  }

  function refresh(): void {
    setTick((value) => value + 1)
  }

  function openEntry(entry: LogSummary): void {
    setExpanded(new Set<number>())
    setExpandedTexts({})
    setCollapsedSections(new Set<number>())
    setFullRead(false)
    setDetailHttpEnabled(status.latest?.settings.http)
    setSelected(entry)
  }

  function closeEntry(): void {
    setExpanded(new Set<number>())
    setExpandedTexts({})
    setCollapsedSections(new Set<number>())
    setFullRead(false)
    setSelected(undefined)
  }

  function toggleCollapse(index: number): void {
    const next = new Set(collapsedSections())
    if (next.has(index)) next.delete(index)
    else next.add(index)
    setCollapsedSections(next)
  }

  function loadComplete(): void {
    if (currentDetail()?.moreAvailable !== true) return
    setExpanded(new Set<number>())
    setExpandedTexts({})
    setFullRead(true)
    queueMicrotask(() => detailScroller?.focus())
  }

  function toggleSection(index: number, section: Section): void {
    const next = new Set(expanded())
    if (next.has(index)) {
      next.delete(index)
      setExpandedTexts((current) => {
        const copy = { ...current }
        delete copy[index]
        return copy
      })
    } else {
      next.add(index)
      setExpandedTexts((current) => ({ ...current, [index]: section.expand?.() ?? section.text }))
    }
    setExpanded(next)
  }

  async function loadMore(): Promise<void> {
    if (searchMode()) return
    const last = rows().at(-1)
    if (last === undefined || !hasMore() || loadingMore()) return
    moreAbort?.abort()
    const controller = new AbortController()
    moreAbort = controller
    setLoadingMore(true)
    try {
      const result: ListResponse = await api().list(
        { ...listInput(), cursor: last.cursor },
        controller.signal,
      )
      let loaded = 0
      setRows((current) => {
        const known = new Set(current.map(summaryKey))
        const next = [...current, ...result.entries.filter((entry) => !known.has(summaryKey(entry)))]
        loaded = next.length
        return next.slice(0, 200)
      })
      setHasMore(result.hasMore && loaded < 200)
    } catch (cause) {
      if (!(cause !== null && typeof cause === "object" && "name" in cause && (cause as { name?: string }).name === "AbortError")) {
        notify("Prompt log", errorMessage(cause), "error")
      }
    } finally {
      setLoadingMore(false)
    }
  }

  async function truncate(target: "current" | "all"): Promise<void> {
    if (status.latest?.settings.maintenance === false) {
      notify("Prompt log", "delete actions are disabled in the settings", "error")
      return
    }
    const what = target === "current" ? "this session's log" : "all session logs"
    const confirmed = await ctx.dialogs.confirm({
      title: "Delete the prompt log?",
      description: `This removes ${what}. The action cannot be undone.`,
      confirm: "Delete",
      danger: true,
    })
    if (confirmed !== true) return
    setBusy(true)
    try {
      const result = await api().truncate(target, target === "current" ? props.session.id : undefined)
      notify("Prompt log", `removed ${formatBytes(result.bytesFreed)}`, "success")
      resetRows()
      refresh()
    } catch (cause) {
      notify("Prompt log", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function copyRecord(): Promise<void> {
    const latest = currentDetail()
    if (latest === undefined || latest.record === null) return
    const text = JSON.stringify(latest.record, null, 2)
    try {
      await ctx.system.copy(text)
      notify("Prompt log", "record copied to the clipboard", "success")
    } catch (cause) {
      notify("Prompt log", errorMessage(cause), "error")
    }
  }

  async function reveal(path: string | undefined): Promise<void> {
    if (path === undefined) return
    if (ctx.desktop !== undefined) {
      const revealed = await ctx.desktop.reveal(path)
      if (!revealed) await ctx.system.copy(path)
      return
    }
    await ctx.system.copy(path)
  }

  function requestPath(): string | undefined {
    return currentDetail()?.paths?.requests
  }

  function revealRequest(): void {
    void reveal(requestPath())
  }

  function revealBody(): void {
    void reveal(currentDetail()?.paths?.body)
  }

  function openSettings(): void {
    ctx.layout.settings("prompt-logger")
  }

  async function setSessionLogging(checked: boolean): Promise<void> {
    setBusy(true)
    try {
      const result = await api().updateSessionScope(
        checked
          ? { action: "only", sessionID: props.session.id }
          : { action: "disarm", sessionID: props.session.id },
      )
      notify(
        "Prompt log",
        `logging: ${scopeLabel(result.sessionScope, result.settings.capture, props.session.id)}`,
        "success",
      )
      setTick((value) => value + 1)
    } catch (cause) {
      notify("Prompt log", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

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
    if (current.settings.maintenance === false) list.push("delete actions are disabled in the settings")
    if (current.lastWriteError !== null) list.push(`last write failed: ${current.lastWriteError.message}`)
    return [...new Set(list)].map((warning) => displayText(warning, 800))
  })

  const subtitle = createMemo(() => {
    const current = status.latest
    if (current === undefined) return "waiting for the prompt logger rpc…"
    const logging =
      current.settings.capture === false
        ? " · logging off"
        : current.sessionScope !== undefined && current.sessionScope.mode === "only"
          ? ` · logging ${scopeLabel(current.sessionScope, true, props.session.id)}`
          : ""
    return `${displayText(current.store.path, 500)} · ${formatBytes(current.store.bytes)} · ${current.cache.requests} requests${
      searchMode() ? ` · search “${displayText(filter(), 120)}”` : ""
    }${logging}`
  })

  /**
   * The empty state has to explain why nothing is listed: the capture switch,
   * a paused selection, or a selection that excludes this session. The plain
   * "no requests match" is misleading in all three cases.
   */
  function loggingHint(): string | undefined {
    const current = status.latest
    if (current === undefined) return undefined
    if (current.settings.capture === false) {
      return "Logging is off. Enable it in Settings, then send a prompt."
    }
    const scope = current.sessionScope
    if (scope === undefined || scope.mode === "all") return undefined
    if (scope.sessions.length === 0) {
      return "Logging is paused. Open Settings and log all sessions to resume."
    }
    if (!isSelected(scope, props.session.id)) {
      return "Logging is limited to other sessions. Turn on “Log only this session” to record this one."
    }
    return undefined
  }

  const detailSections = createMemo(() => {
    const latest = currentDetail()
    if (latest === undefined) return []
    if (latest.record === null) {
      return [
        {
          title: latest.truncated ? "Record (truncated)" : "Record",
          text: "the record could not be read",
          tone: "warning" as const,
          language: "text" as const,
        },
      ]
    }
    return sectionsFor(latest.record, PREVIEW_LIMIT, {
      httpEnabled: detailHttpEnabled(),
      full: true,
    })
  })

  // "Load complete entry" must also reveal the loaded sections; otherwise the
  // 16 KB previews still end with [truncated] and look like a failed load.
  createEffect(() => {
    if (!fullRead()) return
    const latest = currentDetail()
    if (latest === undefined || latest.moreAvailable === true) return
    const { expanded, texts } = expandAllSections(detailSections())
    setExpanded(expanded)
    setExpandedTexts(texts)
  })

  return (
    <div data-component="pl-panel" onKeyDown={onPanelKeyDown}>
      <Show
        when={status.latest?.settings.enabled !== false}
        fallback={<div data-slot="pl-disabled">Prompt logger is disabled.</div>}
      >
      <Show
        when={selected() !== undefined}
        fallback={
          <>
            <div data-slot="pl-header">
              <div data-slot="pl-title-row">
                <span data-slot="pl-title">Prompt log</span>
                <span data-slot="pl-subtitle" title={subtitle()}>
                  {subtitle()}
                </span>
              </div>
              <div data-slot="pl-controls">
                <ctx.ui.Select
                  label="Show"
                  value={scope()}
                  options={[
                    { value: "session", label: "This session" },
                    { value: "all", label: "All sessions" },
                  ]}
                  onChange={(value) => changeScope(value as Scope)}
                />
                <ctx.ui.Select
                  label="Type"
                  value={type()}
                  options={[
                    { value: "all", label: "All requests" },
                    { value: "assembled", label: "Assembled prompts" },
                    { value: "http", label: "With HTTP body" },
                  ]}
                  onChange={(value) => changeType(value as TypeFilter)}
                />
                <ctx.ui.TextInput
                  label="Search"
                  placeholder="Search prompt content…"
                  value={filterInput()}
                  onInput={onFilterInput}
                />
                <ctx.ui.Switch label="Live" checked={live()} onChange={setLive} />
                <ctx.ui.Switch
                  label="Log only this session"
                  checked={isSelected(status.latest?.sessionScope, props.session.id)}
                  disabled={busy() || status.latest === undefined}
                  onChange={(checked) => void setSessionLogging(checked)}
                />
                <ctx.ui.Button size="small" variant="ghost" onClick={refresh}>
                  Refresh
                </ctx.ui.Button>
                <ctx.ui.Button size="small" variant="ghost" onClick={openSettings}>
                  Settings
                </ctx.ui.Button>
              </div>
            </div>
            <Show when={warnings().length > 0}>
              <div data-slot="pl-warning">{warnings().join(" · ")}</div>
            </Show>
            <div
              data-slot="pl-body"
              ref={(element) => {
                listScroller = element
              }}
              tabIndex={0}
            >
              <Show when={list.error !== undefined}>
                <div data-slot="pl-error" title={displayText(errorMessage(list.error), 800)}>
                  {displayText(errorMessage(list.error), 800)}
                </div>
              </Show>
              <Show when={rows().length === 0 && list.loading}>
                <div data-slot="pl-loading">
                  {searchMode() ? "Searching the prompt content…" : "Loading the store…"}
                </div>
              </Show>
              <Show when={rows().length === 0 && !list.loading && list.error === undefined}>
                <div data-slot="pl-empty">
                  {searchMode()
                    ? `No content matched “${displayText(filter(), 200)}” in the system prompt, messages or HTTP bodies.`
                    : (loggingHint() ?? "No requests match. The store fills as requests are logged.")}
                </div>
              </Show>
              <div data-slot="pl-rows">
                <For each={rows()}>
                  {(entry) => (
                    <button
                      type="button"
                      data-slot="pl-row"
                      data-type={entry.type ?? "unknown"}
                      data-selected={selected() !== undefined && summaryKey(selected()!) === summaryKey(entry)}
                      title={entryTitle(entry)}
                      onClick={() => openEntry(entry)}
                    >
                      {entryLine(entry)}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <div data-slot="pl-footer">
              <Show when={hasMore()}>
                <ctx.ui.Button size="small" variant="neutral" busy={loadingMore()} onClick={() => void loadMore()}>
                  Load older
                </ctx.ui.Button>
              </Show>
              <ctx.ui.Button size="small" variant="danger" disabled={busy()} onClick={() => void truncate("current")}>
                Delete session log
              </ctx.ui.Button>
              <ctx.ui.Button size="small" variant="ghost" onClick={() => void reveal(status.latest?.store.path)}>
                Reveal store
              </ctx.ui.Button>
            </div>
          </>
        }
      >
        <div data-slot="pl-detail-head">
          <ctx.ui.Button size="small" variant="ghost" onClick={closeEntry}>
            ← Back
          </ctx.ui.Button>
          <span data-slot="pl-subtitle" title={selected() ? entryTitle(selected()!) : ""}>
            {selected() ? entryTitle(selected()!) : ""}
          </span>
        </div>
        <div
          data-slot="pl-detail"
          ref={(element) => {
            detailScroller = element
          }}
          tabIndex={0}
        >
          <Show when={detail.loading}>
            <div data-slot="pl-loading">Loading the request…</div>
          </Show>
          <Show when={detail.error !== undefined}>
            <div data-slot="pl-error">{displayText(errorMessage(detail.error), 800)}</div>
          </Show>
          <Show when={currentDetail()?.truncated === true}>
            <div data-slot="pl-warning">
              {currentDetail()?.moreAvailable === true
                ? `The request is ${formatBytes(currentDetail()?.fullBytes ?? currentDetail()?.bytes ?? 0)} and is truncated at the ${formatBytes(MAX_RECORD_BYTES)} read budget. Load the complete entry, or use Reveal request/body.`
                : `The request is ${formatBytes(currentDetail()?.fullBytes ?? currentDetail()?.bytes ?? 0)}${
                    (currentDetail()?.fullBytes ?? 0) > MAX_FULL_RECORD_BYTES
                      ? `, larger than the ${formatBytes(MAX_FULL_RECORD_BYTES)} viewer limit`
                      : "; it is still truncated for display"
                  }. Use Reveal request or Reveal body to inspect the stored files.`}
            </div>
          </Show>
          <SectionList
            sections={detailSections()}
            expanded={expanded()}
            expandedTexts={expandedTexts()}
            collapsed={collapsedSections()}
            onToggle={toggleSection}
            onCollapse={toggleCollapse}
          />
        </div>
        <div data-slot="pl-footer">
          <ctx.ui.Button size="small" variant="neutral" disabled={currentDetail() === undefined} onClick={() => void copyRecord()}>
            Copy JSON
          </ctx.ui.Button>
          <Show when={currentDetail()?.moreAvailable === true}>
            <ctx.ui.Button size="small" variant="neutral" busy={detail.loading} onClick={loadComplete}>
              Load complete entry
            </ctx.ui.Button>
          </Show>
          <ctx.ui.Button
            size="small"
            variant="ghost"
            disabled={requestPath() === undefined}
            onClick={() => void revealRequest()}
          >
            Reveal request
          </ctx.ui.Button>
          <Show when={currentDetail()?.paths?.body !== undefined}>
            <ctx.ui.Button size="small" variant="ghost" onClick={() => void revealBody()}>
              Reveal body
            </ctx.ui.Button>
          </Show>
          <ctx.ui.Button size="small" variant="ghost" onClick={refresh}>
            Refresh
          </ctx.ui.Button>
        </div>
      </Show>
      </Show>
    </div>
  )
}
