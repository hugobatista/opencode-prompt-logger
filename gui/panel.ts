import ui from "@opencode/ui"
import { promptLogApi, type PromptLogApi, type RpcTarget } from "./api"
import { notify, openSettings, sessionTarget, type GuiEnv } from "./env"
import {
  CONTRACT_VERSION,
  type ChangedEvent,
  type ListResponse,
  type SectionsResponse,
  type StatusResponse,
} from "./lib/contracts"
import { MAX_FULL_RECORD_BYTES } from "./lib/log/limits"
import type { LogSummary } from "./lib/log/types"
import { isSelected, scopeLabel } from "./lib/session-scope"
import { errorMessage, warningLabel } from "./lib/ui-support"
import {
  displayText,
  entryLine,
  entryTitle,
  formatBytes,
  mergeSummaries,
  summaryKey,
  type SectionPreview,
} from "./lib/view-model"
import { MAX_SECTION_CHUNKS, renderSectionList } from "./sections"

type Scope = "session" | "all"
type TypeFilter = "all" | "assembled" | "http"

type DetailState = {
  readonly key: string
  readonly response?: SectionsResponse
  readonly loading: boolean
  readonly error?: string
}

type PanelState = {
  readonly env: GuiEnv
  readonly key: string
  readonly sessionId: string
  readonly target: RpcTarget
  readonly api: PromptLogApi
  readonly connections: Connection[]
  active: boolean
  closed: boolean
  started: boolean
  revision: number
  scope: Scope
  typeFilter: TypeFilter
  filterInput: string
  filter: string
  live: boolean
  rows: LogSummary[]
  hasMore: boolean
  loading: boolean
  loadingMore: boolean
  error?: string
  listGen: number
  moreGen: number
  statusGen: number
  detailGen: number
  detailRevision: number
  status?: StatusResponse
  statusError?: string
  selected?: LogSummary
  detail?: DetailState
  expanded: Set<number>
  expandedChunks: Record<number, string[]>
  sectionLoading: Record<number, boolean>
  sectionDone: Record<number, boolean>
  sectionNext: Record<number, number>
  sectionRequest: Record<number, number>
  collapsed: Set<number>
  busy: boolean
  visibleFirst: number
  scrollTarget?: number
  pollHandle?: TaskHandle
  filterTimer?: TaskHandle
}

function filtersOf(state: PanelState): { sessionID?: string; type?: string; query?: string } {
  return {
    ...(state.scope === "session" ? { sessionID: state.sessionId } : {}),
    ...(state.typeFilter === "all" ? {} : { type: state.typeFilter }),
    ...(state.filter === "" ? {} : { query: state.filter }),
  }
}

function bump(state: PanelState): void {
  if (state.closed) return
  state.revision += 1
  state.env.Bump()
}

function resetRows(state: PanelState): void {
  state.listGen += 1
  state.moreGen += 1
  state.detailGen += 1
  state.detailRevision += 1
  state.rows = []
  state.hasMore = false
  state.loadingMore = false
  state.error = undefined
  state.selected = undefined
  state.detail = undefined
  state.expanded = new Set<number>()
  state.expandedChunks = {}
  state.sectionLoading = {}
  state.sectionDone = {}
  state.sectionNext = {}
  state.sectionRequest = {}
  state.collapsed = new Set<number>()
  state.visibleFirst = 0
  state.scrollTarget = undefined
}

function refreshStatus(state: PanelState): void {
  if (state.closed) return
  const generation = ++state.statusGen
  state.statusError = undefined
  task.spawn(async () => {
    try {
      const result = await state.api.status()
      if (generation !== state.statusGen) return
      state.status = result
      state.statusError = undefined
    } catch (cause) {
      if (generation !== state.statusGen) return
      state.statusError = errorMessage(cause)
    }
    if (generation !== state.statusGen) return
    bump(state)
  })
}

function refreshList(state: PanelState): void {
  if (state.closed) return
  const generation = ++state.listGen
  state.moreGen += 1
  state.loading = true
  state.loadingMore = false
  state.error = undefined
  const search = state.filter !== ""
  const filters = filtersOf(state)
  task.spawn(async () => {
    try {
      let nextRows: LogSummary[]
      let nextHasMore: boolean
      let listError: string | undefined
      if (search) {
        const result = await state.api.search({
          ...filters,
          query: state.filter,
          limit: 50,
          ignoreCase: true,
        })
        if (generation !== state.listGen) return
        nextRows = result.matches.map((match) => match.entry)
        nextHasMore = false
        listError = result.error ?? undefined
      } else {
        const result: ListResponse = await state.api.list({ ...filters, limit: 50 })
        if (generation !== state.listGen) return
        nextRows = result.entries as LogSummary[]
        nextHasMore = result.hasMore
        listError = result.error ?? undefined
      }
      if (generation !== state.listGen) return
      if (nextRows.length === 0) {
        state.rows = []
        state.hasMore = false
        state.selected = undefined
        state.detail = undefined
      } else if (search) {
        state.rows = nextRows
        state.hasMore = false
      } else {
        state.rows = [...mergeSummaries(state.rows, nextRows)]
        state.hasMore = nextHasMore
      }
      state.error = listError
      state.loading = false
    } catch (cause) {
      if (generation !== state.listGen) return
      state.error = errorMessage(cause)
      state.loading = false
    }
    if (generation !== state.listGen) return
    bump(state)
  })
}

function loadMore(state: PanelState): void {
  if (state.closed || state.filter !== "") return
  const last = state.rows.at(-1)
  if (last === undefined || !state.hasMore || state.loadingMore) return
  const generation = ++state.moreGen
  state.loadingMore = true
  bump(state)
  task.spawn(async () => {
    try {
      const result = await state.api.list({ ...filtersOf(state), limit: 50, cursor: last.cursor })
      if (generation !== state.moreGen) return
      const known = new Set(state.rows.map(summaryKey))
      const fresh = result.entries.filter((entry) => !known.has(summaryKey(entry)))
      const merged = [...state.rows, ...fresh]
      const loaded = merged.length
      state.rows = merged.slice(0, 200)
      state.hasMore = result.hasMore && loaded < 200
      state.error = result.error ?? undefined
    } catch (cause) {
      if (generation !== state.moreGen) return
      notify(state.env, "Prompt log", errorMessage(cause), "error")
    }
    if (generation !== state.moreGen) return
    state.loadingMore = false
    bump(state)
  })
}

function clearExpansion(state: PanelState): void {
  state.expanded = new Set<number>()
  state.expandedChunks = {}
  state.sectionLoading = {}
  state.sectionDone = {}
  state.sectionNext = {}
  state.sectionRequest = {}
}

function resetDetailExpansion(state: PanelState): void {
  state.detailRevision += 1
  clearExpansion(state)
  state.collapsed = new Set<number>()
}

function removeExpansion(state: PanelState, index: number): void {
  const next = new Set(state.expanded)
  next.delete(index)
  state.expanded = next
  const chunks = { ...state.expandedChunks }
  delete chunks[index]
  state.expandedChunks = chunks
  const loading = { ...state.sectionLoading }
  delete loading[index]
  state.sectionLoading = loading
  const done = { ...state.sectionDone }
  delete done[index]
  state.sectionDone = done
  const nextChunk = { ...state.sectionNext }
  delete nextChunk[index]
  state.sectionNext = nextChunk
  const request = { ...state.sectionRequest }
  delete request[index]
  state.sectionRequest = request
}

function requestSectionChunk(state: PanelState, index: number, reset: boolean): void {
  if (state.closed) return
  const detail = currentDetail(state)
  const selected = state.selected
  if (detail === undefined || selected === undefined) return
  if (state.sectionLoading[index] === true) return

  if (reset) {
    if (state.expanded.has(index)) return
    const expanded = new Set(state.expanded)
    expanded.add(index)
    state.expanded = expanded
    state.expandedChunks = { ...state.expandedChunks, [index]: [] }
    state.sectionDone = { ...state.sectionDone, [index]: false }
    state.sectionNext = { ...state.sectionNext, [index]: 0 }
  } else {
    if (!state.expanded.has(index) || state.sectionDone[index] === true) return
    const chunks = state.expandedChunks[index] ?? []
    if (chunks.length >= MAX_SECTION_CHUNKS) {
      state.sectionDone = { ...state.sectionDone, [index]: true }
      state.detailRevision += 1
      bump(state)
      return
    }
  }

  const chunkIndex = reset ? 0 : (state.sectionNext[index] ?? 0)
  const requestToken = (state.sectionRequest[index] ?? 0) + 1
  state.sectionRequest = { ...state.sectionRequest, [index]: requestToken }
  state.sectionLoading = { ...state.sectionLoading, [index]: true }
  state.detailRevision += 1
  bump(state)

  const detailGeneration = state.detailGen
  const key = selected.key
  task.spawn(async () => {
    try {
      const chunk = await state.api.chunk({ key, section: index, chunk: chunkIndex })
      if (state.closed || state.detailGen !== detailGeneration || state.selected?.key !== key) return
      if (state.sectionRequest[index] !== requestToken || !state.expanded.has(index)) return
      const chunks = state.expandedChunks[index] ?? []
      const nextChunks = chunk.text === "" ? chunks : [...chunks, chunk.text]
      state.expandedChunks = { ...state.expandedChunks, [index]: nextChunks }
      state.sectionNext = { ...state.sectionNext, [index]: chunkIndex + 1 }
      state.sectionDone = {
        ...state.sectionDone,
        [index]: chunk.done || nextChunks.length >= MAX_SECTION_CHUNKS,
      }
    } catch (cause) {
      if (state.closed || state.detailGen !== detailGeneration || state.selected?.key !== key) return
      if (state.sectionRequest[index] !== requestToken) return
      state.sectionDone = { ...state.sectionDone, [index]: true }
      notify(state.env, "Prompt log", errorMessage(cause), "error")
    } finally {
      if (!state.closed && state.sectionRequest[index] === requestToken) {
        state.sectionLoading = { ...state.sectionLoading, [index]: false }
      }
    }
    if (state.closed || state.detailGen !== detailGeneration || state.selected?.key !== key) return
    if (state.sectionRequest[index] !== requestToken) return
    state.detailRevision += 1
    bump(state)
  })
}

function loadDetail(state: PanelState): void {
  if (state.closed) return
  const entry = state.selected
  if (entry === undefined) return
  const generation = ++state.detailGen
  state.detailRevision += 1
  state.detail = { key: entry.key, loading: true }
  bump(state)
  task.spawn(async () => {
    try {
      const result = await state.api.sections({ key: entry.key })
      if (generation !== state.detailGen || state.selected?.key !== entry.key) return
      state.detailRevision += 1
      state.detail = { key: entry.key, response: result, loading: false }
    } catch (cause) {
      if (generation !== state.detailGen || state.selected?.key !== entry.key) return
      state.detailRevision += 1
      state.detail = { key: entry.key, loading: false, error: errorMessage(cause) }
    }
    if (generation !== state.detailGen) return
    bump(state)
  })
}

function openEntry(state: PanelState, entry: LogSummary): void {
  resetDetailExpansion(state)
  state.selected = entry
  state.visibleFirst = 0
  state.scrollTarget = undefined
  loadDetail(state)
}

function closeEntry(state: PanelState): void {
  state.detailGen += 1
  resetDetailExpansion(state)
  state.selected = undefined
  state.detail = undefined
  bump(state)
}

function currentDetail(state: PanelState): SectionsResponse | undefined {
  const detail = state.detail
  const selected = state.selected
  if (detail === undefined || selected === undefined || detail.key !== selected.key) return undefined
  if (detail.response === undefined) return undefined
  return detail.response
}

function detailSections(response?: SectionsResponse): readonly SectionPreview[] {
  return response?.sections ?? []
}

function toggleSection(state: PanelState, index: number, section: SectionPreview): void {
  if (state.expanded.has(index)) {
    removeExpansion(state, index)
    state.detailRevision += 1
    bump(state)
    return
  }
  if (!section.expandable) return
  requestSectionChunk(state, index, true)
}

function collapseSection(state: PanelState, index: number): void {
  state.detailRevision += 1
  const next = new Set(state.collapsed)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  state.collapsed = next
  bump(state)
}

function moreSection(state: PanelState, index: number, section: SectionPreview): void {
  if (!state.expanded.has(index)) {
    if (!section.expandable) return
    requestSectionChunk(state, index, true)
    return
  }
  requestSectionChunk(state, index, false)
}

function truncate(state: PanelState, target: "current" | "all"): void {
  if (state.status?.settings.maintenance === false) {
    notify(state.env, "Prompt log", "delete actions are disabled in the settings", "error")
    return
  }
  const what = target === "current" ? "this session's log" : "all session logs"
  task.spawn(async () => {
    const confirmed = await state.env.services.Dialog.ConfirmAsync({
      title: "Delete the prompt log?",
      body: `This removes ${what}. The action cannot be undone.`,
      confirmLabel: "Delete",
      destructive: true,
    })
    if (!confirmed) return
    state.busy = true
    bump(state)
    try {
      const result = await state.api.truncate(target, target === "current" ? state.sessionId : undefined)
      notify(state.env, "Prompt log", `removed ${formatBytes(result.bytesFreed)}`, "success")
      if (!state.closed) {
        resetRows(state)
        refreshStatus(state)
        refreshList(state)
      }
    } catch (cause) {
      notify(state.env, "Prompt log", errorMessage(cause), "error")
    } finally {
      state.busy = false
      bump(state)
    }
  })
}

function copyRecord(state: PanelState): void {
  const detail = state.detail
  const selected = state.selected
  if (detail === undefined || selected === undefined || detail.key !== selected.key) return
  const key = detail.key
  task.spawn(async () => {
    try {
      const parts: string[] = []
      let chunkIndex = 0
      for (;;) {
        const chunk = await state.api.chunk({ key, chunk: chunkIndex })
        if (chunk.text !== "") parts.push(chunk.text)
        if (chunk.done) break
        chunkIndex += 1
        if (state.closed) return
      }
      state.env.services.System.CopyText(parts.join(""))
      notify(state.env, "Prompt log", "record copied to the clipboard", "success")
    } catch (cause) {
      notify(state.env, "Prompt log", errorMessage(cause), "error")
    }
  })
}

function revealPath(state: PanelState, path: string | undefined): void {
  if (path === undefined) return
  try {
    state.env.services.System.Reveal(path)
  } catch (cause) {
    try {
      state.env.services.System.CopyText(path)
      notify(state.env, "Prompt log", "path copied to the clipboard", "default")
    } catch {
      notify(state.env, "Prompt log", errorMessage(cause), "error")
    }
  }
}

function setSessionLogging(state: PanelState, checked: boolean): void {
  state.busy = true
  bump(state)
  task.spawn(async () => {
    try {
      const result = await state.api.updateSessionScope(
        checked
          ? { action: "only", sessionID: state.sessionId }
          : { action: "disarm", sessionID: state.sessionId },
      )
      notify(
        state.env,
        "Prompt log",
        `logging: ${scopeLabel(result.sessionScope, result.settings.capture, state.sessionId)}`,
        "success",
      )
      if (!state.closed) {
        refreshStatus(state)
        refreshList(state)
      }
    } catch (cause) {
      notify(state.env, "Prompt log", errorMessage(cause), "error")
    } finally {
      state.busy = false
      bump(state)
    }
  })
}

function scheduleFilter(state: PanelState, immediate = false): void {
  if (state.filterTimer !== undefined) {
    task.cancel(state.filterTimer)
    state.filterTimer = undefined
  }
  const apply = (): void => {
    state.filterTimer = undefined
    if (state.closed) return
    const next = state.filterInput.trim()
    if (next === state.filter) return
    resetRows(state)
    state.filter = next
    refreshList(state)
    bump(state)
  }
  if (immediate) {
    apply()
    return
  }
  state.filterTimer = task.delay(0.25, apply)
}

function cancelPolling(state: PanelState): void {
  if (state.pollHandle === undefined) return
  task.cancel(state.pollHandle)
  state.pollHandle = undefined
}

function panelOnScreen(state: PanelState): boolean {
  if (state.closed) return false
  const routed = state.env.services.Sessions.Routed()
  if (routed !== null && routed.id !== state.sessionId) return false
  try {
    const layoutState = state.env.services.Layout.PanelState("log", state.sessionId)
    return layoutState === "selected" || layoutState === "visible"
  } catch {
    return state.active
  }
}

function ensurePolling(state: PanelState): void {
  if (state.closed || !state.active || !state.live || state.pollHandle !== undefined) return
  state.pollHandle = task.delay(2, () => {
    state.pollHandle = undefined
    if (state.closed || !state.active || !state.live || !panelOnScreen(state)) return
    refreshStatus(state)
    refreshList(state)
    ensurePolling(state)
  })
}

function start(state: PanelState): void {
  if (state.started || state.closed) return
  state.started = true
  try {
    state.connections.push(
      state.api.onChanged((event: ChangedEvent) => {
        if (state.status !== undefined && event.store !== state.status.store.path) return
        if (event.reason === "truncate") {
          resetRows(state)
          refreshStatus(state)
          refreshList(state)
          bump(state)
          return
        }
        if (state.live) {
          refreshStatus(state)
          refreshList(state)
        }
      }),
    )
  } catch {
    // The event stream is optional; polling is the fallback.
  }
  try {
    state.connections.push(
      state.api.onSettingsChanged(() => {
        refreshStatus(state)
        if (state.live) refreshList(state)
        bump(state)
      }),
    )
  } catch {
    // The event stream is optional.
  }
  refreshStatus(state)
  refreshList(state)
}

function createPanel(env: GuiEnv) {
  const states = new Map<string, PanelState>()
  // One search editor per window keeps its host editor index (and hot-reload
  // identity) stable; per-panel state stores the text/filter for each session.
  const filterEditor = env.ctx.CreateEditor("")
  let activeState: PanelState | undefined
  let syncingEditor = false

  filterEditor.Changed.Connect((text) => {
    if (syncingEditor) return
    const state = activeState
    if (state === undefined || state.closed) return
    state.filterInput = text
    scheduleFilter(state, false)
  })
  filterEditor.Submitted.Connect((text) => {
    if (syncingEditor) return
    const state = activeState
    if (state === undefined || state.closed) return
    state.filterInput = text
    scheduleFilter(state, true)
  })

  function targetFor(sessionId: string, directory?: string): { target: RpcTarget; key: string } {
    const target = sessionTarget(env, sessionId, directory)
    return { target, key: `${target.server ?? "active"}|${sessionId}|${target.directory ?? ""}` }
  }

  function stateFor(sessionId: string, directory: string): PanelState {
    const { target, key } = targetFor(sessionId, directory)
    const existing = states.get(key)
    if (existing !== undefined) return existing
    const initialFilter = filterEditor.Text()
    const state: PanelState = {
      env,
      key,
      sessionId,
      target,
      api: promptLogApi(env.services.Server, target),
      connections: [],
      active: false,
      closed: false,
      started: false,
      revision: 0,
      scope: "session",
      typeFilter: "all",
      filterInput: initialFilter,
      filter: initialFilter.trim(),
      live: true,
      rows: [],
      hasMore: false,
      loading: false,
      loadingMore: false,
      error: undefined,
      listGen: 0,
      moreGen: 0,
      statusGen: 0,
      detailGen: 0,
      detailRevision: 0,
      status: undefined,
      statusError: undefined,
      selected: undefined,
      detail: undefined,
      expanded: new Set<number>(),
      expandedChunks: {},
      sectionLoading: {},
      sectionDone: {},
      sectionNext: {},
      sectionRequest: {},
      collapsed: new Set<number>(),
      busy: false,
      visibleFirst: 0,
      scrollTarget: undefined,
      pollHandle: undefined,
      filterTimer: undefined,
    }
    states.set(key, state)
    return state
  }

  function closePanel(sessionId: string, directory?: string): void {
    const { key } = targetFor(sessionId, directory)
    const state = states.get(key)
    if (state === undefined) return
    states.delete(key)
    state.closed = true
    state.active = false
    state.listGen += 1
    state.moreGen += 1
    state.detailGen += 1
    state.statusGen += 1
    cancelPolling(state)
    if (state.filterTimer !== undefined) {
      task.cancel(state.filterTimer)
      state.filterTimer = undefined
    }
    if (activeState === state) activeState = undefined
    for (const connection of state.connections) connection.Disconnect()
    state.connections.length = 0
  }

  env.ctx.Disposing.Connect(() => {
    for (const state of states.values()) {
      state.closed = true
      state.active = false
      cancelPolling(state)
      if (state.filterTimer !== undefined) {
        task.cancel(state.filterTimer)
        state.filterTimer = undefined
      }
    }
  })

  function warningsOf(state: PanelState): string[] {
    const current = state.status
    const list: string[] = []
    if (state.statusError !== undefined) list.push(`status: ${state.statusError}`)
    if (current === undefined) return [...new Set(list)].map((warning) => displayText(warning, 800))
    if (current.version !== CONTRACT_VERSION) {
      list.push(`the server plugin speaks contract ${current.version}; this viewer expects ${CONTRACT_VERSION}`)
    }
    for (const warning of current.store.warnings) list.push(warningLabel(warning))
    if (current.store.exists === false) list.push("the store does not exist yet")
    if (current.cache.error !== null) list.push(`cache: ${current.cache.error}`)
    if (current.settings.maintenance === false) list.push("delete actions are disabled in the settings")
    if (current.lastWriteError !== null) list.push(`last write failed: ${current.lastWriteError.message}`)
    return [...new Set(list)].map((warning) => displayText(warning, 800))
  }

  function subtitleOf(state: PanelState): string {
    const current = state.status
    if (current === undefined) return "waiting for the prompt logger rpc…"
    const logging =
      current.settings.capture === false
        ? " · logging off"
        : current.sessionScope !== undefined && current.sessionScope.mode === "only"
          ? ` · logging ${scopeLabel(current.sessionScope, true, state.sessionId)}`
          : ""
    return `${displayText(current.store.path, 500)} · ${formatBytes(current.store.bytes)} · ${current.cache.requests} requests${
      state.filter !== "" ? ` · search “${displayText(state.filter, 120)}”` : ""
    }${logging}`
  }

  function loggingHint(state: PanelState): string | undefined {
    const current = state.status
    if (current === undefined) return undefined
    if (current.settings.capture === false) {
      return "Logging is off. Enable it in Settings, then send a prompt."
    }
    const scope = current.sessionScope
    if (scope === undefined || scope.mode === "all") return undefined
    if (scope.sessions.length === 0) {
      return "Logging is paused. Open Settings and log all sessions to resume."
    }
    if (!isSelected(scope, state.sessionId)) {
      return "Logging is limited to other sessions. Turn on “Log only this session” to record this one."
    }
    return undefined
  }

  function rowNode(state: PanelState, entry: LogSummary): UiNode {
    return ui.option(
      {
        key: summaryKey(entry),
        label: entryTitle(entry),
        help: entryTitle(entry),
        w: "full",
        minH: 24,
        px: 6,
        py: 2,
        gap: 4,
        radius: 3,
        align: "center",
        hover: "surface-hover",
        press: "surface-press",
        hoverTransition: "instant",
        onPress: () => openEntry(state, entry),
      },
      [
        ui.text(entryLine(entry), {
          size: 11,
          mono: true,
          color: entry.type === "http" ? "accent" : "text-base",
          noWrap: true,
          truncate: true,
          grow: 1,
          shrink: true,
          minW: 0,
        }),
      ],
    )
  }

  function handleListKey(state: PanelState, keyName: string | undefined): void {
    if (keyName === "PageDown" || keyName === "PageUp") {
      const count = state.rows.length
      if (count === 0) return
      const step = 10
      const next = Math.min(count - 1, Math.max(0, state.visibleFirst + (keyName === "PageDown" ? step : -step)))
      state.scrollTarget = next
      bump(state)
    }
  }

  function renderDetail(view: View, state: PanelState): UiNode[] {
    const selected = state.selected
    if (selected === undefined) return []
    const response = currentDetail(state)
    const nodes: UiNode[] = []

    nodes.push(
      ui.row({ key: "detail-head", align: "center", gap: 8, px: 12, py: 6, w: "full" }, [
        ui.button({
          key: "detail-back",
          text: "← Back",
          size: "small",
          variant: "ghost",
          onPress: () => closeEntry(state),
        }),
        ui.text(entryTitle(selected), {
          size: 11,
          color: "text-weak",
          grow: 1,
          truncate: true,
          help: entryTitle(selected),
        }),
      ]),
      ui.divider(),
    )

    // Keep the expensive request body memoized separately: live polling can
    // refresh status/list state, but must not rebuild a multi-megabyte detail
    // whose content and expansion state did not change.
    const detailContent = view.Memo(
      "detail-content",
      `${state.detailRevision}|${selected.key}|${env.PresentationVersion()}`,
      () => {
        const currentDetailState = state.detail
        const currentResponse = currentDetail(state)
        const content: UiNode[] = []
        if (currentDetailState?.loading === true) {
          content.push(ui.text("Loading the request…", { size: 12, color: "text-weak" }))
        }
        if (currentDetailState?.error !== undefined) {
          content.push(
            ui.text(displayText(currentDetailState.error, 800), {
              size: 12,
              color: "status-danger",
              wrap: true,
            }),
          )
        }
        if (currentResponse?.truncated === true) {
          const fullBytes = currentResponse.fullBytes ?? currentResponse.bytes
          const warning = `The request is ${formatBytes(fullBytes)}${
            fullBytes > MAX_FULL_RECORD_BYTES
              ? `, larger than the ${formatBytes(MAX_FULL_RECORD_BYTES)} viewer limit`
              : "; it is still truncated for display"
          }. Use Reveal request or Reveal body to inspect the stored files.`
          content.push(ui.text(warning, { size: 11, color: "status-warning", wrap: true }))
        }
        if (currentResponse !== undefined) {
          const sections = detailSections(currentResponse)
          content.push(
            ...renderSectionList(
              sections,
              {
                expanded: state.expanded,
                expandedChunks: state.expandedChunks,
                collapsed: state.collapsed,
                done: state.sectionDone,
                loading: state.sectionLoading,
              },
              {
                toggle: (index, section) => toggleSection(state, index, section),
                collapse: (index) => collapseSection(state, index),
                more: (index, section) => moreSection(state, index, section),
              },
            ),
          )
        }
        return ui.col({ key: "detail-content", w: "full", gap: 4 }, content)
      },
    )

    nodes.push(
      ui.frame(
        {
          key: "detail-scroll",
          grow: 1,
          minH: 0,
          w: "full",
          direction: "col",
          gap: 4,
          px: 12,
          py: 6,
          scrollY: true,
          focusable: true,
          role: "region",
          label: "Request detail",
          keys: ["Escape"],
          onKey: (event) => {
            if (event.keyName === "Escape") closeEntry(state)
          },
        },
        detailContent === null ? [] : [detailContent],
      ),
      ui.divider(),
      ui.row({ key: "detail-footer", gap: 6, wrap: true, px: 12, py: 8, w: "full" }, [
        ui.button({
          key: "copy-json",
          text: "Copy JSON",
          size: "small",
          variant: "neutral",
          disabled: response === undefined,
          onPress: () => copyRecord(state),
        }),
        ui.button({
          key: "reveal-request",
          text: "Reveal request",
          size: "small",
          variant: "ghost",
          disabled: response?.paths?.requests === undefined,
          onPress: () => revealPath(state, response?.paths?.requests),
        }),
        ...(response?.paths?.body === undefined
          ? []
          : [
              ui.button({
                key: "reveal-body",
                text: "Reveal body",
                size: "small",
                variant: "ghost",
                onPress: () => revealPath(state, response.paths?.body),
              }),
            ]),
        ui.button({
          key: "detail-refresh",
          text: "Refresh",
          size: "small",
          variant: "ghost",
          onPress: () => {
            refreshStatus(state)
            refreshList(state)
            loadDetail(state)
          },
        }),
      ]),
    )
    return nodes
  }

  function renderListBody(state: PanelState): UiNode[] {
    const nodes: UiNode[] = []
    if (state.error !== undefined) {
      nodes.push(ui.text(displayText(state.error, 800), { size: 12, color: "status-danger", wrap: true, px: 12, py: 8 }))
    }
    const loading = state.loading || !state.started
    if (state.rows.length === 0 && loading) {
      nodes.push(
        ui.text(state.filter !== "" ? "Searching the prompt content…" : "Loading the store…", {
          size: 12,
          color: "text-weak",
          px: 12,
          py: 8,
        }),
      )
    }
    if (state.rows.length === 0 && !loading && state.error === undefined) {
      const empty =
        state.filter !== ""
          ? `No content matched “${displayText(state.filter, 200)}” in the system prompt, messages or HTTP bodies.`
          : (loggingHint(state) ?? "No requests match. The store fills as requests are logged.")
      nodes.push(ui.text(empty, { size: 12, color: "text-weak", wrap: true, px: 12, py: 8 }))
    }
    if (state.rows.length > 0) {
      const rows = [...state.rows]
      const list = ui.virtualList({
        key: "rows",
        w: "full",
        h: "full",
        minH: 0,
        shrink: true,
        count: rows.length,
        estimatedRowHeight: 24,
        version: `${state.revision}:${rows.length}:${state.scope}:${state.typeFilter}:${state.filter}`,
        scrollY: true,
        onVisibleRows: (event) => {
          if (event.first !== undefined) state.visibleFirst = event.first
        },
        gap: 2,
        scrollToIndex: state.scrollTarget,
        rowKey: (index) => {
          const entry = rows[index]
          return entry === undefined ? `row-${index}` : summaryKey(entry)
        },
        renderRow: (index) => {
          const entry = rows[index]
          return entry === undefined
            ? ui.text("", { size: 12 })
            : rowNode(state, entry)
        },
      })
      nodes.push(
        ui.listbox(
          {
            key: "list-focus",
            label: "Prompt log requests",
            w: "full",
            grow: 1,
            minH: 0,
            direction: "col",
            focusGroup: true,
            keys: ["PageUp", "PageDown"],
            onKey: (event) => handleListKey(state, event.keyName),
          },
          [list],
        ),
      )
    }
    return nodes
  }

  function renderPanel(view: View, props: PanelProps): UiNode | null {
    const state = stateFor(props.sessionId, props.directory)
    state.active = props.active
    if (props.active && activeState !== state) {
      activeState = state
      if (filterEditor.Text() !== state.filterInput) {
        syncingEditor = true
        filterEditor.SetText(state.filterInput)
        syncingEditor = false
      }
    }
    if (!state.started) task.defer(() => start(state))
    if (state.active && state.live) task.defer(() => ensurePolling(state))
    else task.defer(() => cancelPolling(state))

    return view.Memo(
      `panel-${state.key}`,
      env.Version(`${state.key}|${state.revision}|${props.width}|${props.height}|${props.active}`),
      () => {
        if (state.status?.settings.enabled === false) {
          return ui.col({ w: "full", h: "full", fill: "bg-base", color: "text-base", pad: 12 }, [
            ui.text("Prompt logger is disabled.", { size: 12, color: "text-weak" }),
          ])
        }

        const subtitle = subtitleOf(state)
        const warnings = warningsOf(state)
        const disabled = state.busy || state.status === undefined
        const selected = state.selected
        const controls = ui.row({ key: "controls", gap: 6, wrap: true, align: "center", w: "full" }, [
          ui.row({ align: "center", gap: 4 }, [
            ui.text("Show", { size: 11, color: "text-weak" }),
            ui.select({
              label: "Show",
              value: state.scope,
              options: [
                { value: "session", label: "This session" },
                { value: "all", label: "All sessions" },
              ],
              onChange: (event) => {
                const next = event.value as Scope | undefined
                if (next === undefined || next === state.scope) return
                state.scope = next
                resetRows(state)
                refreshList(state)
                bump(state)
              },
            }),
          ]),
          ui.row({ align: "center", gap: 4 }, [
            ui.text("Type", { size: 11, color: "text-weak" }),
            ui.select({
              label: "Type",
              value: state.typeFilter,
              options: [
                { value: "all", label: "All requests" },
                { value: "assembled", label: "Assembled prompts" },
                { value: "http", label: "With HTTP body" },
              ],
              onChange: (event) => {
                const next = event.value as TypeFilter | undefined
                if (next === undefined || next === state.typeFilter) return
                state.typeFilter = next
                resetRows(state)
                refreshList(state)
                bump(state)
              },
            }),
          ]),
          ui.field({
            editor: filterEditor,
            placeholder: "Search prompt content…",
            label: "Search",
            size: "small",
            clearable: true,
            grow: 1,
            minW: 160,
          }),
          ui.row({ align: "center", gap: 4 }, [
            ui.text("Live", { size: 11, color: "text-weak" }),
            ui.switch({
              label: "Live",
              checked: state.live,
              onChange: (event) => {
                state.live = event.checked === true
                if (state.live && state.active) ensurePolling(state)
                else cancelPolling(state)
                bump(state)
              },
            }),
          ]),
          ui.row({ align: "center", gap: 4 }, [
            ui.text("Log only this session", { size: 11, color: "text-weak" }),
            ui.switch({
              label: "Log only this session",
              checked: isSelected(state.status?.sessionScope, state.sessionId),
              disabled,
              onChange: (event) => setSessionLogging(state, event.checked === true),
            }),
          ]),
          ui.button({
            key: "refresh",
            text: "Refresh",
            size: "small",
            variant: "ghost",
            onPress: () => {
              refreshStatus(state)
              refreshList(state)
            },
          }),
          ui.button({
            key: "settings",
            text: "Settings",
            size: "small",
            variant: "ghost",
            onPress: () => openSettings(env),
          }),
        ])

        const header = ui.col({ key: "header", gap: 6, px: 12, py: 8, w: "full" }, [
          ui.row({ justify: "between", align: "center", gap: 8, w: "full" }, [
            ui.text("Prompt log", { size: 13, weight: "semibold", color: "text-strong" }),
            ui.text(subtitle, {
              size: 11,
              color: "text-weak",
              grow: 1,
              truncate: true,
              textAlign: "end",
              help: subtitle,
            }),
          ]),
          controls,
          ...(warnings.length > 0
            ? [ui.text(warnings.join(" · "), { size: 11, color: "status-warning", wrap: true })]
            : []),
        ])

        if (selected !== undefined) {
          return ui.col({ key: "panel", w: "full", h: "full", fill: "bg-base", color: "text-base", gap: 0 }, [
            header,
            ui.divider(),
            ...renderDetail(view, state),
          ])
        }

        return ui.col({ key: "panel", w: "full", h: "full", fill: "bg-base", color: "text-base", gap: 0 }, [
          header,
          ui.divider(),
          ui.col({ key: "list-body", grow: 1, minH: 0, w: "full" }, renderListBody(state)),
          ui.divider(),
          ui.row({ key: "footer", gap: 6, wrap: true, px: 12, py: 8, w: "full" }, [
            ...(state.hasMore
              ? [
                  ui.button({
                    key: "load-older",
                    text: "Load older",
                    size: "small",
                    variant: "neutral",
                    loading: state.loadingMore,
                    onPress: () => loadMore(state),
                  }),
                ]
              : []),
            ui.button({
              key: "delete-session",
              text: "Delete session log",
              size: "small",
              variant: "danger",
              disabled: state.busy,
              onPress: () => truncate(state, "current"),
            }),
            ui.button({
              key: "reveal-store",
              text: "Reveal store",
              size: "small",
              variant: "ghost",
              disabled: state.status?.store.path === undefined,
              onPress: () => revealPath(state, state.status?.store.path),
            }),
          ]),
        ])
      },
    )
  }

  return { renderPanel, closePanel }
}

export type PanelController = ReturnType<typeof createPanel>

export { createPanel }
