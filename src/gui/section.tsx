/** @jsxImportSource solid-js */
import { For, Show, createMemo, createSignal } from "solid-js"
import { splitKeyValueLine, tokenizeJson, type Section } from "../view-model"

/** Above this, tokenising every character into a span is slower than plain text. */
const TOKENIZE_LIMIT = 4 * 1024 * 1024

/** Reveal an expanded section in chunks instead of one multi-megabyte text node. */
const EXPANDED_CHUNK = 4 * 1024 * 1024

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

function SectionBody(props: { readonly section: Section; readonly text: string }) {
  const large = () => props.text.length > TOKENIZE_LIMIT
  return (
    <Show
      when={!large() && props.section.language === "json"}
      fallback={
        <Show
          when={!large() && props.section.language === "key-value"}
          fallback={<pre data-slot="pl-pre">{props.text}</pre>}
        >
          <KeyValuePre text={props.text} />
        </Show>
      }
    >
      <JsonPre text={props.text} />
    </Show>
  )
}

function SectionButtons(props: {
  readonly expanded: boolean
  readonly hasMore: boolean
  readonly onToggle: () => void
  readonly onMore: () => void
}) {
  return (
    <>
      <button type="button" data-slot="pl-section-toggle" disabled={!props.expanded} onClick={props.onToggle}>
        Show less
      </button>
      <button
        type="button"
        data-slot="pl-section-toggle"
        disabled={props.expanded && !props.hasMore}
        onClick={props.onMore}
      >
        Show more
      </button>
    </>
  )
}

/** The request sections with their optional in-place expansion controls. */
export function SectionList(props: {
  readonly sections: readonly Section[]
  readonly expanded: ReadonlySet<number>
  readonly expandedTexts: Record<number, string>
  readonly collapsed: ReadonlySet<number>
  readonly onToggle: (index: number, section: Section) => void
  readonly onCollapse: (index: number) => void
}) {
  return (
    <For each={props.sections}>
      {(section, index) => {
        const isCollapsed = () => props.collapsed.has(index())
        const isExpanded = () => props.expanded.has(index())
        const fullText = () => (isExpanded() ? (props.expandedTexts[index()] ?? section.text) : section.text)
        const [shown, setShown] = createSignal(EXPANDED_CHUNK)
        const hasMore = () => isExpanded() && shown() < fullText().length
        const text = () => (isExpanded() ? fullText().slice(0, shown()) : section.text)
        const more = () => {
          if (!isExpanded()) {
            props.onToggle(index(), section)
            return
          }
          setShown((value) => value + EXPANDED_CHUNK)
        }
        return (
          <section
            data-slot="pl-section"
            data-tone={section.tone ?? "metadata"}
            data-collapsed={isCollapsed()}
          >
            <div data-slot="pl-section-head">
              <button
                type="button"
                data-slot="pl-section-collapse"
                aria-expanded={!isCollapsed()}
                title={isCollapsed() ? "Expand section" : "Collapse section"}
                onClick={() => props.onCollapse(index())}
              >
                {isCollapsed() ? "▸" : "▾"}
              </button>
              <div data-slot="pl-section-title">{section.title}</div>
              <Show when={section.expand !== undefined && !isCollapsed()}>
                <div data-slot="pl-section-controls">
                  <SectionButtons
                    expanded={isExpanded()}
                    hasMore={hasMore()}
                    onToggle={() => props.onToggle(index(), section)}
                    onMore={more}
                  />
                </div>
              </Show>
            </div>
            <Show when={!isCollapsed()}>
              <SectionBody section={section} text={text()} />
              <Show when={section.expand !== undefined}>
                <div data-slot="pl-section-actions">
                  <SectionButtons
                    expanded={isExpanded()}
                    hasMore={hasMore()}
                    onToggle={() => props.onToggle(index(), section)}
                    onMore={more}
                  />
                </div>
              </Show>
            </Show>
          </section>
        )
      }}
    </For>
  )
}
