/** @jsxImportSource @opentui/solid */
import { TextAttributes, type RGBA } from "@opentui/core"
import type { Context } from "@opencode/plugin/tui/context"
import { For, Show } from "solid-js"
import type { LogSummary } from "../../gui/lib/log/types"
import { MAX_FULL_RECORD_BYTES, MAX_RECORD_BYTES } from "../../gui/lib/log/limits"
import type { DetailLine, DetailToken } from "../detail-lines"
import { DETAIL_PAGE, entryTitle, formatBytes, type Section, type SectionTone } from "../../gui/lib/view-model"

export type DetailData = {
  readonly entry: LogSummary
  readonly record: unknown | null
  readonly truncated: boolean
  readonly moreAvailable?: boolean
  readonly fullBytes?: number
  readonly httpEnabled?: boolean
}

export type Detail = {
  readonly entry: LogSummary
  readonly sections: readonly Section[]
}

function sectionColor(ctx: Context, tone: SectionTone | undefined): RGBA {
  switch (tone) {
    case "metadata":
      return ctx.theme.text.muted
    case "system":
      return ctx.theme.text.feedback.info.base
    case "messages":
      return ctx.theme.text.feedback.success.base
    case "tools":
      return ctx.theme.text.feedback.warning.base
    case "http-meta":
    case "http-body":
      return ctx.theme.text.action.primary.base
    case "warning":
      return ctx.theme.text.feedback.warning.base
    default:
      return ctx.theme.text.base
  }
}

function tokenColor(ctx: Context, token: DetailToken | undefined, fallback: RGBA): RGBA {
  switch (token) {
    case "key":
      return ctx.theme.syntax.variable
    case "string":
      return ctx.theme.syntax.string
    case "number":
      return ctx.theme.syntax.number
    case "boolean":
      return ctx.theme.syntax.keyword
    case "null":
      return ctx.theme.syntax.comment
    case "punctuation":
      return ctx.theme.syntax.punctuation
    default:
      return fallback
  }
}

/** The paged request detail, separated from the list/fetch state in LogView. */
export function DetailPane(props: {
  readonly ctx: Context
  readonly detail: Detail
  readonly lines: readonly DetailLine[]
  readonly page: readonly DetailLine[]
  readonly offset: number
  readonly data: DetailData | undefined
  readonly loading: boolean
  readonly expanded: boolean
  readonly hasTruncated: boolean
}) {
  return (
    <box flexDirection="column" flexGrow={1}>
      <text fg={props.ctx.theme.text.base} attributes={TextAttributes.BOLD}>
        {entryTitle(props.detail.entry)}
      </text>
      <text fg={props.ctx.theme.text.muted}>
        section page {Math.floor(props.offset / DETAIL_PAGE) + 1} of{" "}
        {Math.max(1, Math.ceil(props.lines.length / DETAIL_PAGE))} · j/k scroll ·{" "}
        {props.expanded ? "e collapse" : props.hasTruncated ? "e expand" : "no truncated sections"} ·{" "}
        {props.data?.moreAvailable === true ? "shift+e full · " : ""}esc back · q close
      </text>
      <text fg={props.ctx.theme.text.muted}>{""}</text>
      <Show when={props.data?.truncated === true}>
        <text fg={props.ctx.theme.text.feedback.warning.base}>
          {props.data?.moreAvailable === true
            ? `the request is ${formatBytes(props.data?.fullBytes ?? 0)} and is truncated at the ${formatBytes(MAX_RECORD_BYTES)} read budget; press shift+e to load the complete request`
            : `the request is ${formatBytes(props.data?.fullBytes ?? 0)}${
                (props.data?.fullBytes ?? 0) > MAX_FULL_RECORD_BYTES
                  ? `, larger than the ${formatBytes(MAX_FULL_RECORD_BYTES)} viewer limit`
                  : "; it is still truncated for display"
              }; the stored files may contain more`}
        </text>
      </Show>
      <Show when={props.loading}>
        <text fg={props.ctx.theme.text.muted}>loading the request…</text>
      </Show>
      <For each={props.page}>
        {(line) => {
          const lineColor = line.tone === undefined ? props.ctx.theme.text.base : sectionColor(props.ctx, line.tone)
          return (
            <text fg={lineColor} attributes={line.bold === true ? TextAttributes.BOLD : undefined}>
              <For each={line.segments}>
                {(segment) => (
                  <span {...({ fg: tokenColor(props.ctx, segment.kind, lineColor) } as {})}>{segment.text}</span>
                )}
              </For>
            </text>
          )
        }}
      </For>
      <text fg={props.ctx.theme.text.muted}>{""}</text>
      <text fg={props.ctx.theme.text.muted}>
        {props.offset + 1}–{Math.min(props.offset + DETAIL_PAGE, props.lines.length)} of {props.lines.length} lines · the
        request is displayed as sanitized plain text
      </text>
    </box>
  )
}
