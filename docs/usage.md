# Using the prompt log

The package ships three parts from one installation: the server plugin, a TUI
panel (`./tui`) and a Desktop GUI (`./gui-experimental`, loaded from
`gui/plugin.toml`). The server and TUI work against a local or a remote server
and never open the store themselves; the GUI uses the same server RPC bridge.
OpenCode 2.6+ is required for the Psychoscript GUI (OpenCode 2.6.7+ for Web and
remote-server GUIs; 2.6.0 to 2.6.6 load it only from the local sidecar);
`opencode-prompt-logger@0.3.0` is the frozen legacy release for OpenCode `<2.6`.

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
| `Shift+L` | Log only this session (press again to stop it)             |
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
Install the package in `opencode.json(c)`; OpenCode Desktop 2.6 loads local-path
plugins from the local sidecar and, on 2.6.7+, loads server-delivered plugins
from the active server (including remote `opencode serve`); OpenCode Web loads
the page server's copy. Server-delivered plugins are isolated per originating
server, so a plugin from the hub/page server stays mounted while another server
is active but cannot read or observe that server; install the plugin on each
server for its sessions. The first run shows the trust prompt on each server;
the GUI requests only `server-write`, needed for its settings, debug and
maintenance RPC calls. See [Desktop GUI and trust](desktop.md).

The side tab is session-scoped by default and has the same show/type/filter
controls, a live toggle, a **Log only this session** switch, a request view with
**Copy JSON**, **Reveal request** and **Reveal body**, and the confirmed delete
actions; the list footer has **Reveal store**. The **Log only this session**
command (and `/prompt-log-only`) does the same from the palette. The list uses a
native virtual list: arrow keys and Home/End move focus between visible rows,
PageUp/PageDown move through the list in pages, and `Escape` returns from a
request; native scrolling handles the detail pane. A truncated section has
**Show less/Show more** controls; expanded text is computed on the server only
when clicked and streamed to the viewer in 64 KiB chunks, rendered as plain text
above 64 KiB so the initial view stays responsive. The chevron on the left
collapses the whole section. The server previews the request up to 16 MB; beyond
that, use **Reveal request** or **Reveal body**. The settings page
holds the stored settings, storage path and permissions warnings, cache status,
powered by the same server storage as the TUI. Settings are edited here, not in
`opencode.json(c)`.

The palette commands are available without a session as well: **Prompt log**
falls back to the settings page on Home, and **Prompt logger settings** always
opens it. Logging can therefore be enabled before the first session starts. The
session header and the titlebar show the effective state; see
[Status indicators](#status-indicators).

Add `opencode-prompt-logger` to `cli.json` only if the terminal runs against a
remote server that cannot load the package's TUI part. The Desktop GUI API is
experimental in OpenCode; the package pins the SDK version it is built against.
The legacy DOM layout (custom CSS, sticky section bars and pixel scroll
increments) is replaced by native host components and theme tokens; see
[Desktop GUI and trust](desktop.md#behaviour-and-differences-from-the-legacy-gui).

## Status indicators

The logger exposes its state outside the panel, so it is clear whether a model
request will be recorded.

**Desktop.** The session-header **Prompt log** button carries the record mark:
filled while this session is recorded, half-filled when a limited scope excludes
it, and hollow when logging is off. The icon inherits the host theme's current
color. While logging is on for the routed session's server, a recording pill
appears in the titlebar; click it to open the panel. The same record icon is used
in the session menu, the mobile switcher and the settings page.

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
(`gui/lib/logging-indicator.ts`), so the two clients cannot disagree about the
scope. They follow the server's `settingsChanged` event; a viewer opened after
logging was configured reads the status once and does not poll.

## What the list shows

The list carries metadata only: time, request type and kind, session, agent,
model, size, message count and whether the request has an HTTP body. Prompt and
body content is never part of the list response. The viewer follows the store with
a coalesced server event and a cheap status poll while it is visible; a hidden
panel does no polling. The `search` RPC scans the system prompt, the messages, the
raw HTTP body and the metadata, with a 2 s / 128 MB budget.

## Next

- [Desktop GUI and trust](desktop.md) — Psychoscript layout, capabilities and
  differences from the legacy GUI.
- [Configuration and safety](configuration.md) — settings, retention and the
  sensitive-data rules.
- [How it works](internals.md) — capture hooks, storage format and the RPC.

---

[← Back to the README](../README.md)
