# Using the prompt log

The package ships three parts from one installation: the server plugin, a TUI
panel (`./tui`) and an experimental desktop GUI (`./gui-experimental`). Both
clients read the same server RPC, so they work against a local or a remote server
and never open the store themselves.

## Terminal panel

In a session, run **`/prompt-log`** (or **Prompt log** in the command palette).
The panel opens full screen and lists the newest records for that session.
**`/prompt-log-only`** records only that session from the next request on; run it
again to stop. The panel offers the same toggle in **Settings** and on `Shift+L`.
While logging is on, the footer status bar shows the badge described in
[Status indicators](#status-indicators).

From **Home**, the palette's **Prompt log** opens the global page instead: all
sessions, and the same settings and maintenance actions. **Prompt logger
settings** opens that page with the settings dialog already open. This is how
logging is turned on before any session exists — the slash command needs a
session, the palette command does not.

| Key       | Action                                                      |
| --------- | ----------------------------------------------------------- |
| `j` / `k` | Move the cursor; scroll a request                           |
| `g` / `G` | First / last entry                                          |
| `Enter`   | Open the selected request                                   |
| `n`       | Load older entries (at most 200 are kept in memory)         |
| `e`       | Expand or collapse truncated sections in the request view   |
| `Shift+E` | Load the complete request (up to 16 MB) when truncated     |
| `a`       | Switch what is shown: this session or all sessions (panel)  |
| `t`       | Cycle all / assembled / with-body requests                  |
| `f`       | Search prompt content and metadata                          |
| `l`       | Toggle live updates                                         |
| `Shift+L` | Log only this session (press again to pause it)             |
| `x`       | Delete this session's log (confirmed)                       |
| `X`       | Delete every session's log (confirmed)                      |
| `c`       | Settings, reset to defaults, session scope                  |
| `R`       | Refresh                                                     |
| `?`       | Help                                                        |
| `Esc`     | Back from a request, close the panel, or return Home        |

The request view is sanitized text with semantic colours: metadata, the assembled
system prompt, the message summary and role list, the tool names, and the raw
HTTP body each have their own section tone. JSON bodies are token-highlighted
(keys, strings, numbers, booleans, null and punctuation), and a binary body is
shown as metadata plus a bounded base64 preview. A section is previewed at
16 KB; when it is longer, `e` reveals up to 256 KB in the terminal. When the
request itself exceeded the 2 MB read budget, `Shift+E` loads the complete
request (up to 16 MB) before the sections are rebuilt. A request is read only
when it is opened, so the list stays cheap even on a large store.

![Request detail in the terminal](screenshot-tui-detail.png)

*UI preview: sanitized sections and keyboard cues in the TUI.*

## OpenCode Desktop

The same data is available in a **Prompt log** side tab, a session-header button,
the **+** menu, the command palette, and a **Prompt logger** settings page.
Install the package in `opencode.json(c)`; the desktop app reads its GUI from that
server. The side tab is session-scoped by default and has the same
show/type/filter controls, a live toggle, a **Log only this session** switch, a
request view with **Copy JSON**, **Reveal request** and **Reveal body**, and the
confirmed delete actions; the list footer has **Reveal store**. The **Log only
this session** command (and `/prompt-log-only`) does the same from the palette. A
truncated section shows a **Show more** button; the expanded text is computed
only when clicked, revealed in 4 MB chunks, and rendered as plain text above
200k characters so the initial view stays responsive. The section controls stay
in sticky bars at the top and bottom, so **Show less** is always reachable; the
chevron on the left collapses the whole section so the other sections are
visible. When the 2 MB read budget cut the request, **Load complete entry**
requests up to 16 MB; beyond that, use **Reveal request** or **Reveal body**. The
list and detail pane take keyboard focus: arrows scroll, PageUp/PageDown page,
and Home/End jump to the ends. The settings page holds the stored settings,
storage path and permissions warnings, cache status and maintenance actions.
Settings are edited here, not in `opencode.json(c)`.

The palette commands are available without a session as well: **Prompt log**
falls back to the settings page on Home, and **Prompt logger settings** always
opens it. Logging can therefore be enabled before the first session starts. The
session header and the titlebar show the effective state; see
[Status indicators](#status-indicators).

Add `opencode-prompt-logger` to `cli.json` only if the terminal runs against a
remote server that cannot load the package's TUI part. The desktop GUI API is
experimental in OpenCode; the package pins the SDK version it is built against.

## Status indicators

The logger exposes its state outside the panel, so it is clear whether a model
request will be recorded.

**Desktop.** The session-header **Prompt log** button carries the record mark:
green and filled while this session is recorded, amber and half-filled when a
limited scope excludes it, and hollow when logging is off. While logging is on
for the routed session's server, a recording pill appears in the titlebar; click
it to open the panel. The same record icon replaces the generic terminal icon in
the session menu, the mobile switcher and the settings page.

![Preview of the desktop status indicators](status-indicators-desktop.png)

*UI preview: the session-header record mark and the titlebar recording pill.*

**Terminal.** The footer status bar carries a badge only while logging is on:

| Badge           | Meaning                                                                 |
| --------------- | ----------------------------------------------------------------------- |
| `● log: all`    | Every session is recorded.                                              |
| `● log: this`   | A limited scope records this session.                                   |
| `● log: 2`      | Home: two sessions are selected.                                        |
| `◐ log: paused` | Logging is on, but this session is excluded (or no session is selected). |
| no badge        | Logging is off.                                                         |

![Preview of the terminal status badge](status-indicators-tui.png)

*UI preview: the footer badge while logging is on.*

The badge and the desktop marks come from one resolver
(`src/logging-indicator.ts`), so the two clients cannot disagree about the scope.
They follow the server's `settingsChanged` event; a viewer opened after logging
was configured reads the status once and does not poll.

## What the list shows

The list carries metadata only: time, request type and kind, session, agent,
model, size, message count and whether the request has an HTTP body. Prompt and
body content is never part of the list response. The viewer follows the store with
a coalesced server event and a cheap status poll while it is visible; a hidden
panel does no polling. The `search` RPC scans the system prompt, the messages, the
raw HTTP body and the metadata, with a 2 s / 128 MB budget.

## Next

- [Configuration and safety](configuration.md) — settings, retention and the
  sensitive-data rules.
- [How it works](internals.md) — capture hooks, storage format and the RPC.

---

[← Back to the README](../README.md)
