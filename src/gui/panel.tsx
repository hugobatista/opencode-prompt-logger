/** @jsxImportSource solid-js */
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { createLatest, usePanel, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import type { LogSummary } from "../log/types"
import { CONTRACT_VERSION, type ListResponse } from "../rpc"
import { promptLogApi } from "../rpc-client"
import { PREVIEW_LIMIT, displayText, entryLine, entryTitle, formatBytes, mergeSummaries, sectionsFor, splitKeyValueLine, summaryKey, tokenizeJson, type Section } from "../view-model"

type Props = {
  readonly session: MountedSession
}

type Scope = "session" | "all"
type Source = "current" | "backup"
type TypeFilter = "all" | "assembled" | "http"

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

function JsonPre(props: { readonly text: string }) {
  const tokens = createMemo(() => tokenizeJson(props.text))
  return (
    <pre data-slot="pl-pre" data-language="json">
      <For each={tokens()}>{(token) => <span data-token={token.kind}>{token.text}</span>}</For>
    </pre>
  )
}

function KeyValuePre(props: { readonly text: string }) {
  const lines = createMemo(() => props.text.split("\n"))
  return (
    <pre data-slot="pl-pre" data-language="key-value">
      <For each={lines()}>
        {(line, index) => {
          const parts = splitKeyValueLine(line)
          return (
            <>
              {parts === null ? (
                line
              ) : (
                <>
                  <span data-token="key">{parts.key}</span>
                  <span data-token="punctuation">:</span>
                  <span data-token="value">{parts.value}</span>
                </>
              )}
              {index() < lines().length - 1 ? "\n" : ""}
            </>
          )
        }}
      </For>
    </pre>
  )
}

function SectionBody(props: { readonly section: Section }) {
  return (
    <Show
      when={props.section.language === "json"}
      fallback={
        <Show when={props.section.language === "key-value"} fallback={<pre data-slot="pl-pre">{props.section.text}</pre>}>
          <KeyValuePre text={props.section.text} />
        </Show>
      }
    >
      <JsonPre text={props.section.text} />
    </Show>
  )
}

/**
 * Desktop prompt log panel. It is session scoped by default, reads only
 * summaries until a row is opened, and stops polling while the panel is
 * hidden. The record view is sanitized plain text.
 */
export function LogPanel(props: Props) {
  const ctx = usePlugin()
  const panel = usePanel()

  const [scope, setScope] = createSignal<Scope>("session")
  const [source, setSource] = createSignal<Source>("current")
  const [type, setType] = createSignal<TypeFilter>("all")
  const [filterInput, setFilterInput] = createSignal("")
  const [filter, setFilter] = createSignal("")
  const [live, setLive] = createSignal(true)
  const [tick, setTick] = createSignal(0)
  const [rows, setRows] = createSignal<readonly LogSummary[]>([])
  const [hasMore, setHasMore] = createSignal(false)
  const [selected, setSelected] = createSignal<LogSummary>()
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  let filterTimer: ReturnType<typeof setTimeout> | undefined
  let moreAbort: AbortController | undefined

  const api = () => promptLogApi(props.session.server.client, { directory: props.session.directory })

  function notify(title: string, description: string, variant: "default" | "success" | "error" = "default"): void {
    ctx.toast.show({ title, description: displayText(description, 800), variant })
  }

  function resetRows(): void {
    moreAbort?.abort()
    setRows([])
    setSelected(undefined)
    setHasMore(false)
  }

  function listInput() {
    return {
      source: source(),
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
    return {
      client: props.session.server.client,
      directory: props.session.directory,
      search: searchMode(),
      input: listInput(),
    }
  })
  const list = createLatest(listSource, async (value, signal) => {
    const api = promptLogApi(value.client, { directory: value.directory })
    if (value.search) {
      const result = await api.search(
        { ...value.input, query: value.input.query ?? "", limit: 50, ignoreCase: true },
        signal,
      )
      return {
        entries: result.matches.map((match) => match.entry),
        hasMore: false,
        indexing: false,
        capped: false,
        records: result.matches.length,
        scannedTo: result.scannedBytes,
        size: result.scannedBytes,
        error: result.error,
        warnings: [],
      } satisfies ListResponse
    }
    return api.list(value.input, signal)
  })

  const detailSource = createMemo(() => {
    const entry = selected()
    if (entry === undefined || !panel.visible()) return undefined
    return {
      client: props.session.server.client,
      directory: props.session.directory,
      source: source(),
      entry,
    }
  })
  const detail = createLatest(detailSource, (value, signal) =>
    promptLogApi(value.client, { directory: value.directory }).read(
      {
        source: value.source,
        ...(value.entry.key === undefined ? {} : { key: value.entry.key }),
        offset: value.entry.offset,
        bytes: value.entry.bytes,
      },
      signal,
    ),
  )

  function isV2(): boolean {
    return status.latest?.format === "v2"
  }

  createEffect(() => {
    const latest = list.latest
    if (latest === undefined) return
    if (!latest.indexing && latest.records === 0 && latest.entries.length === 0) {
      setRows([])
      setHasMore(false)
      setSelected(undefined)
      return
    }
    if (searchMode()) {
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
    const latest = list.latest
    if (latest?.indexing !== true || !panel.visible()) return
    const timer = setTimeout(() => setTick((value) => value + 1), 400)
    onCleanup(() => clearTimeout(timer))
  })

  createEffect(() => {
    if (!panel.visible()) return
    const client = props.session.server.client
    const directory = props.session.directory
    let unsubscribe: (() => void) | undefined
    try {
      unsubscribe = promptLogApi(client, { directory }).onChanged((event) => {
        if (event.reason === "rotate" || event.reason === "truncate") {
          resetRows()
          setTick((value) => value + 1)
          return
        }
        if (live()) setTick((value) => value + 1)
      })
    } catch {
      // The event stream is optional; polling is the fallback.
    }
    onCleanup(() => unsubscribe?.())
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

  function changeScope(next: Scope): void {
    if (next === scope()) return
    resetRows()
    setScope(next)
  }

  function changeSource(next: Source): void {
    if (next === source()) return
    resetRows()
    setSource(next)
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
        { ...listInput(), ...(last.cursor === undefined ? { before: last.offset } : { cursor: last.cursor }) },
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

  async function truncate(target: "current" | "backup" | "all"): Promise<void> {
    if (status.latest?.settings.maintenance === false) {
      notify("Prompt log", "maintenance is disabled in the configuration", "error")
      return
    }
    if (isV2() && target === "backup") {
      notify("Prompt log", "the v2 store has no rotated backup", "error")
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
    const confirmed = await ctx.dialogs.confirm({
      title: "Delete the prompt log?",
      description: `This removes ${what}. The action cannot be undone.`,
      confirm: "Delete",
      danger: true,
    })
    if (confirmed !== true) return
    setBusy(true)
    try {
      const result = await api().truncate(target, isV2() ? props.session.id : undefined)
      notify("Prompt log", `removed ${formatBytes(result.bytesFreed)}`, "success")
      resetRows()
      refresh()
    } catch (cause) {
      notify("Prompt log", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function rotate(): Promise<void> {
    if (isV2()) {
      notify("Prompt log", "the v2 store is per session; rotation is replaced by retention", "error")
      return
    }
    if (status.latest?.settings.maintenance === false) {
      notify("Prompt log", "maintenance is disabled in the configuration", "error")
      return
    }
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
      notify("Prompt log", result.rotated ? `rotated ${formatBytes(result.bytes)}` : "there is no log to rotate", "success")
      resetRows()
      refresh()
    } catch (cause) {
      notify("Prompt log", errorMessage(cause), "error")
    } finally {
      setBusy(false)
    }
  }

  async function copyRecord(): Promise<void> {
    const latest = detail.latest
    if (latest === undefined) return
    const text =
      latest.record === null
        ? latest.raw ?? ""
        : JSON.stringify(latest.record, null, 2)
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

  function revealRequest(): void {
    const latest = detail.latest
    void reveal(latest?.paths?.requests ?? status.latest?.file.path)
  }

  function revealBody(): void {
    void reveal(detail.latest?.paths?.body)
  }

  function openSettings(): void {
    ctx.layout.settings("prompt-logger")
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
    if (current.settings.maintenance === false) list.push("maintenance is disabled in the configuration")
    if (current.lastWriteError !== null) list.push(`last write failed: ${current.lastWriteError.message}`)
    return [...new Set(list)].map((warning) => displayText(warning, 800))
  })

  const subtitle = createMemo(() => {
    const current = status.latest
    if (current === undefined) return "waiting for the prompt logger rpc…"
    return `${displayText(current.file.path, 500)} · ${formatBytes(current.file.bytes)} · ${current.index.entries} ${
      current.format === "v2" ? "requests" : "records"
    }${current.index.capped ? " (capped)" : ""}${
      searchMode() ? ` · search “${displayText(filter(), 120)}”` : ""
    }`
  })

  const detailSections = createMemo(() => {
    const latest = detail.latest
    if (latest === undefined) return []
    if (latest.record === null) {
      return [
        {
          title: latest.truncated ? "Record (truncated)" : "Record",
          text: latest.raw ?? (latest.parseError ? "the line is not valid JSON" : "the record could not be read"),
        },
      ]
    }
    return sectionsFor(latest.record, PREVIEW_LIMIT, {
      httpEnabled: status.latest?.settings.http.value,
    })
  })

  return (
    <div data-component="pl-panel">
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
                  label="Scope"
                  value={scope()}
                  options={[
                    { value: "session", label: "This session" },
                    { value: "all", label: "All sessions" },
                  ]}
                  onChange={(value) => changeScope(value as Scope)}
                />
                <Show when={!isV2()}>
                  <ctx.ui.Select
                    label="Source"
                    value={source()}
                    options={[
                      { value: "current", label: "Current log" },
                      { value: "backup", label: "Rotated backup" },
                    ]}
                    onChange={(value) => changeSource(value as Source)}
                  />
                </Show>
                <ctx.ui.Select
                  label="Type"
                  value={type()}
                  options={[
                    { value: "all", label: "All records" },
                    { value: "assembled", label: "Assembled prompts" },
                    { value: "http", label: isV2() ? "With HTTP body" : "HTTP bodies" },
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
            <div data-slot="pl-body">
              <Show when={list.error !== undefined}>
                <div data-slot="pl-error" title={displayText(errorMessage(list.error), 800)}>
                  {displayText(errorMessage(list.error), 800)}
                </div>
              </Show>
              <Show when={rows().length === 0 && list.loading}>
                <div data-slot="pl-loading">
                  {searchMode() ? "Searching the prompt content…" : "Loading the log…"}
                </div>
              </Show>
              <Show when={rows().length === 0 && !list.loading && list.error === undefined}>
                <div data-slot="pl-empty">
                  {searchMode()
                    ? `No content matched “${displayText(filter(), 200)}” in the system prompt, messages or HTTP bodies.`
                    : source() === "backup" && status.latest?.backup.exists === false
                      ? "No rotated backup exists yet. Switch back to the current log."
                      : status.latest?.settings.enabled.value === false
                        ? "Logging is off. Enable it in Settings, then send a prompt."
                        : "No entries match. The index fills as the log is read."}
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
                      onClick={() => setSelected(entry)}
                    >
                      {entryLine(entry)}
                    </button>
                  )}
                </For>
              </div>
              <Show when={list.latest?.indexing === true}>
                <div data-slot="pl-loading">Indexing the log…</div>
              </Show>
              <Show when={list.latest?.capped === true}>
                <div data-slot="pl-loading">The index is capped; the oldest entries are not listed.</div>
              </Show>
            </div>
            <div data-slot="pl-footer">
              <Show when={hasMore()}>
                <ctx.ui.Button size="small" variant="neutral" busy={loadingMore()} onClick={() => void loadMore()}>
                  Load older
                </ctx.ui.Button>
              </Show>
              <ctx.ui.Button size="small" variant="danger" disabled={busy()} onClick={() => void truncate("current")}>
                {isV2() ? "Delete session log" : "Truncate"}
              </ctx.ui.Button>
              <Show when={!isV2()}>
                <ctx.ui.Button size="small" variant="danger" disabled={busy()} onClick={() => void truncate("backup")}>
                  Delete backup
                </ctx.ui.Button>
                <ctx.ui.Button size="small" variant="danger" disabled={busy()} onClick={() => void rotate()}>
                  Rotate now
                </ctx.ui.Button>
              </Show>
              <ctx.ui.Button size="small" variant="ghost" onClick={() => void revealRequest()}>
                Reveal request
              </ctx.ui.Button>
              <Show when={detail.latest?.paths?.body !== undefined}>
                <ctx.ui.Button size="small" variant="ghost" onClick={() => void revealBody()}>
                  Reveal body
                </ctx.ui.Button>
              </Show>
            </div>
          </>
        }
      >
        <div data-slot="pl-detail-head">
          <ctx.ui.Button size="small" variant="ghost" onClick={() => setSelected(undefined)}>
            ← Back
          </ctx.ui.Button>
          <span data-slot="pl-subtitle" title={selected() ? entryTitle(selected()!) : ""}>
            {selected() ? entryTitle(selected()!) : ""}
          </span>
        </div>
        <div data-slot="pl-detail">
          <Show when={detail.loading}>
            <div data-slot="pl-loading">Loading the record…</div>
          </Show>
          <Show when={detail.error !== undefined}>
            <div data-slot="pl-error">{displayText(errorMessage(detail.error), 800)}</div>
          </Show>
          <Show when={detail.latest?.stale === true}>
            <div data-slot="pl-warning">The log changed under the viewer. Refresh the list and open the record again.</div>
          </Show>
          <For each={detailSections()}>
            {(section) => (
              <section data-slot="pl-section" data-tone={section.tone ?? "metadata"}>
                <div data-slot="pl-section-title">{section.title}</div>
                <SectionBody section={section} />
              </section>
            )}
          </For>
          <Show when={detail.latest?.truncated === true}>
            <div data-slot="pl-warning">The record is larger than the 2 MB view budget.</div>
          </Show>
          <div data-slot="pl-footer">
            <ctx.ui.Button size="small" variant="neutral" disabled={detail.latest === undefined} onClick={() => void copyRecord()}>
              Copy JSON
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="ghost" onClick={() => void reveal(status.latest?.file.path)}>
              {isV2() ? "Reveal store" : "Reveal file"}
            </ctx.ui.Button>
            <ctx.ui.Button size="small" variant="ghost" onClick={refresh}>
              Refresh
            </ctx.ui.Button>
          </div>
        </div>
      </Show>
    </div>
  )
}
