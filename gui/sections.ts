import ui from "@opencode/ui"
import { MAX_SECTION_CHUNKS } from "./lib/log/limits"
import type { SectionPreview, SectionTone } from "./lib/view-model"

/** Above this, plain text is cheaper to lay out than syntax highlighting. */
const TOKENIZE_LIMIT = 64 * 1024

export { MAX_SECTION_CHUNKS }

function toneColor(tone: SectionTone | undefined): SemanticToken {
  switch (tone) {
    case "system":
      return "status-info"
    case "messages":
      return "status-success"
    case "tools":
      return "status-warning"
    case "http-meta":
    case "http-body":
      return "accent"
    case "warning":
      return "status-warning"
    case "metadata":
    default:
      return "text-weak"
  }
}

function bodyNode(section: SectionPreview, text: string): UiNode {
  if (section.language === "json" && text.length <= TOKENIZE_LIMIT) {
    return ui.code({ content: text, language: "json", wrap: true })
  }
  return ui.text(text, {
    mono: true,
    selectable: true,
    size: 12,
    lineHeight: 17,
    wrap: true,
    color: "text-base",
  })
}

export type SectionListState = {
  readonly expanded: ReadonlySet<number>
  readonly expandedChunks: Readonly<Record<number, readonly string[]>>
  readonly collapsed: ReadonlySet<number>
  readonly done: Readonly<Record<number, boolean>>
  readonly loading: Readonly<Record<number, boolean>>
}

export type SectionListActions = {
  toggle(index: number, section: SectionPreview): void
  collapse(index: number): void
  more(index: number, section: SectionPreview): void
}

export function renderSectionList(
  sections: readonly SectionPreview[],
  state: SectionListState,
  actions: SectionListActions,
): UiNode[] {
  return sections.map((section, index) => {
    const collapsed = state.collapsed.has(index)
    const expanded = state.expanded.has(index)
    const canExpand = section.expandable
    const hasMore = expanded && state.done[index] !== true
    const loading = state.loading[index] === true
    const tone = toneColor(section.tone)

    const controls: UiNode[] = []
    if (canExpand && !collapsed) {
      controls.push(
        ui.button({
          key: `less-${index}`,
          text: "Show less",
          size: "small",
          variant: "ghost",
          disabled: !expanded || loading,
          loading,
          onPress: () => actions.toggle(index, section),
        }),
        ui.button({
          key: `more-${index}`,
          text: "Show more",
          size: "small",
          variant: "ghost",
          disabled: loading || (expanded && !hasMore),
          loading,
          onPress: () => actions.more(index, section),
        }),
      )
    }

    const header = ui.row(
      { key: `head-${index}`, align: "center", gap: 4, wrap: true, w: "full" },
      [
        ui.button({
          key: `toggle-${index}`,
          text: collapsed ? "▸" : "▾",
          label: collapsed ? `Expand ${section.title}` : `Collapse ${section.title}`,
          size: "small",
          variant: "ghost",
          onPress: () => actions.collapse(index),
        }),
        ui.text(section.title, {
          size: 11,
          weight: "semibold",
          color: tone,
          grow: 1,
          wrap: true,
        }),
        ...controls,
      ],
    )

    const content: UiNode[] = [header]
    if (!collapsed) {
      if (expanded) {
        const chunks = state.expandedChunks[index] ?? []
        const placeholder =
          loading && chunks.length === 0
            ? ui.text("Loading section…", { size: 11, color: "text-weak" })
            : ui.text("No displayable text in this chunk.", { size: 11, color: "text-weak" })
        content.push(
          ui.box(
            { key: `body-${index}`, w: "full" },
            chunks.length === 0
              ? [placeholder]
              : chunks.map((chunk, chunkIndex) =>
                  ui.box({ key: `chunk-${index}-${chunkIndex}`, w: "full" }, [bodyNode(section, chunk)]),
                ),
          ),
        )
      } else {
        content.push(ui.box({ key: `body-${index}`, w: "full" }, [bodyNode(section, section.text)]))
      }
      if (canExpand && expanded) {
        content.push(
          ui.row({ key: `actions-${index}`, justify: "end", gap: 4, w: "full", pt: 2 }, [
            ui.button({
              key: `less-bottom-${index}`,
              text: "Show less",
              size: "small",
              variant: "ghost",
              disabled: !expanded || loading,
              onPress: () => actions.toggle(index, section),
            }),
            ui.button({
              key: `more-bottom-${index}`,
              text: "Show more",
              size: "small",
              variant: "ghost",
              disabled: loading || !hasMore,
              loading,
              onPress: () => actions.more(index, section),
            }),
          ]),
        )
      }
    }

    return ui.row(
      { key: `section-${index}`, gap: 8, align: "stretch", mt: 8, w: "full" },
      [
        ui.box({ w: 2, fill: tone, shrink: false }),
        ui.col({ grow: 1, gap: 4 }, content),
      ],
    )
  })
}
