# opencode-prompt-logger 📝

[![GitHub Tag](https://img.shields.io/github/v/tag/hugobatista/opencode-prompt-logger?logo=github&label=latest)](https://go.hugobatista.com/gh/opencode-prompt-logger/releases)
[![Lint](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-prompt-logger/lint.yml?label=Lint)](https://go.hugobatista.com/gh/opencode-prompt-logger/actions/workflows/lint.yml)
[![Test](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-prompt-logger/test.yml?label=Test)](https://go.hugobatista.com/gh/opencode-prompt-logger/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/opencode-prompt-logger.svg)](https://www.npmjs.com/package/opencode-prompt-logger)

OpenCode plugin. Records what is actually sent to the model — the fully
assembled system prompt and the raw provider request body — and reads it back in
a terminal panel or an OpenCode Desktop panel. The store keeps one directory per
session, stores each message and system prompt once, and keeps compressed bodies
as byte blobs, so a long conversation is not copied into every request. Nothing
is rewritten; the plugin only observes the request path.

> **Requires OpenCode V2.4.3 or newer.** The viewer uses the plugin RPC and the
> TUI/desktop plugin APIs added in 2.4. The desktop part is experimental in the
> OpenCode SDK; the terminal panel is the stable surface.

## Motivation

The session transcript shows your message and the model's answer. It does not
show what the model actually received:

- The **assembled system prompt** is the agent prompt plus the environment
  block, every `AGENTS.md` in scope, and the descriptions of the loaded skills.
  It changes whenever an instruction file changes, and it is easy to write a
  config that silently never reaches the model.
- The **raw request body** is the provider-level payload after OpenCode lowers
  it to the selected protocol. It carries the real tool schemas, the resolved
  model parameters, and the message layout the API sees.

Both matter when you are debugging a prompt, estimating context size, or
diffing two runs that behaved differently. This plugin records the assembled
request by default and, when `http` is enabled, the raw body as well — per model
request, in a store you can inspect directly — and exposes the same records in a
terminal panel and in OpenCode Desktop, so you do not have to leave the session
to inspect the request that produced it.

## What it does

- Registers `ctx.session.hook(kind, …)` for `context` (the agent loop,
  including tool-driven continuations), `compaction`, `generate`, and `title`,
  and writes one request line per call with the model, session, agent, tool
  names, system hash and ordered message hashes.
- Registers `ctx.session.hook("http.request", …)` and, when HTTP capture is
  enabled, keeps the raw request body as the bytes that went on the wire. Bodies
  are one-shot streams, so the plugin reads a clone and leaves the original
  untouched. A gzip/brotli/deflate body is decompressed only when the viewer
  opens it; the stored blob stays lossless.
- Uses a **per-session store**: `sessions/<id>/systems.ndjson`,
  `messages.ndjson`, `requests.ndjson`, and content-addressed
  `bodies/<sha256>.bin`. Messages and system prompts are hashed and written once
  per session; each request stores an ordered hash list instead of repeating the
  whole history. An `http` line is linked to the assembled request it belongs
  to, so the viewer shows one row per model call.
- Creates the store with **owner-only permissions** (`0600` files, `0700`
  directories on POSIX), because it holds unredacted prompts.
- Writes to a plugin-owned directory under the per-user state directory of
  your OS by default — never a shared temp directory. Windows uses
  `%LOCALAPPDATA%\opencode\prompt-logger\`, macOS
  `~/Library/Application Support/opencode/prompt-logger/`, and Linux
  `$XDG_STATE_HOME/opencode/prompt-logger/`. Set it in the `directory` option on
  the first run, or in the settings page afterwards.
- Bounds the store by retention: a total byte budget (256 MiB by default,
  from `diskBudget`), a maximum age (30 days) and a maximum session count (200).
  The oldest sessions are removed first, and a session still being written is
  left alone for a short grace period. Set `retention` to tune it.
- Serves a bounded **viewer RPC** to the TUI and desktop parts, and to any
  other client: status, paged summaries, one request at a time, and a bounded
  content search. The RPC stays registered when logging is disabled, so an
  existing store can still be inspected and logging turned back on.
- Builds its cache **lazily, only when a viewer first asks**. The writer hashes
  only the new messages and appends them; it never parses or summarises a
  request. While a viewer is open, new writes schedule a coalesced change
  notification.
- Is **enabled by default** after installation, and can be turned off from the
  viewer settings without uninstalling. Disabled means **no writes**: hooks stay
  registered and return immediately, the RPC stays available, and no directory
  or file is created.
- Sanitizes every record before it is rendered: ANSI, OSC, control and bidi
  characters are stripped, and the viewer never interprets log content as
  markup.
- Can **limit logging to selected sessions** from the viewer (`Shift+L` in the
  TUI, the switch in the desktop panel, or `/prompt-log-only`). The scope is
  runtime state stored on the server; the viewer still shows every session
  already on disk, and **Reset** returns to every session.
- Swallows write and retention failures: they are reported on stderr, shown as
  a warning in the viewer, and never break a model request.

## Viewer

The package ships three parts from one installation: the server plugin, a TUI
panel (`./tui`) and an experimental desktop GUI (`./gui-experimental`). Both
clients read the same server RPC, so they work against a local or a remote
server and never open the store themselves.

### TUI

In a session, run **`/prompt-log`** (or **Prompt log** in the command palette).
The panel opens full screen and lists the newest records for that session.
**`/prompt-log-only`** records only that session from the next request on; run
it again to stop. The panel offers the same toggle in **Settings** and on
`Shift+L`.

From **Home**, the palette's **Prompt log** opens the global page instead: all
sessions, and the same settings and maintenance actions. **Prompt logger
settings** opens that page with the settings dialog already open. This is how
logging is turned on before any session exists — the slash command needs a
session, the palette command does not.

| Key            | Action                                                       |
| -------------- | ------------------------------------------------------------ |
| `j` / `k`      | Move the cursor; scroll a request                            |
| `g` / `G`      | First / last entry                                           |
| `Enter`        | Open the selected request                                    |
| `n`            | Load older entries (at most 200 are kept in memory)          |
| `e`            | Expand or collapse truncated sections in the request view    |
| `Shift+E`      | Load the complete request (up to 16 MB) when truncated      |
| `a`            | Switch what is shown: this session or all sessions (panel)   |
| `t`            | Cycle all / assembled / with-body requests                   |
| `f`            | Search prompt content and metadata                           |
| `l`            | Toggle live updates                                          |
| `Shift+L`      | Log only this session (press again to pause it)              |
| `x`            | Delete this session's log (confirmed)                        |
| `X`            | Delete every session's log (confirmed)                       |
| `c`            | Settings, reset to defaults, session scope                   |
| `R`            | Refresh                                                      |
| `?`            | Help                                                         |
| `Esc`          | Back from a request, close the panel, or return Home         |

The request view is sanitized text with semantic colours: metadata, the assembled
system prompt, the message summary and role list, the tool names, and the raw
HTTP body each have their own section tone. JSON bodies are token-highlighted
(keys, strings, numbers, booleans, null and punctuation), and a binary body is
shown as metadata plus a bounded base64 preview. A section is previewed at
16 KB; when it is longer, `e` reveals up to 256 KB in the terminal. When the
request itself exceeded the 2 MB read budget, `Shift+E` loads the complete
request (up to 16 MB) before the sections are rebuilt. A request is read only
when it is opened, so the list stays cheap even on a large store.

### OpenCode Desktop

The same data is available in a **Prompt log** side tab, a session-header
button, the **+** menu, the command palette, and a **Prompt logger** settings
page. Install the package in `opencode.json(c)`; the desktop app reads its GUI
from that server. The side tab is session-scoped by default and has the same
show/type/filter controls, a live toggle, a **Log only this session** switch, a
request view with **Copy JSON**, **Reveal request** and **Reveal body**, and the
confirmed delete actions; the list footer has **Reveal store**. The
**Log only this session** command (and `/prompt-log-only`) does the same from
the palette. A truncated section shows a **Show more**
button; the expanded text is computed only when clicked, revealed in 4 MB
chunks, and rendered as plain text above 200k characters so the initial view
stays responsive. The
section controls stay in sticky bars at the top and bottom, so **Show less** is
always reachable; the chevron on the left collapses the whole section so the
other sections are visible. When the 2 MB read budget cut the request,
**Load complete entry** requests up to 16 MB; beyond that, use **Reveal
request** or **Reveal body**. The list and detail pane take keyboard focus:
arrows scroll, PageUp/PageDown page, and Home/End jump to the ends. The settings
page
holds the stored settings, storage path and permissions warnings, cache status
and maintenance actions. Settings are edited here, not in `opencode.json(c)`.

The palette commands are available without a session as well: **Prompt log**
falls back to the settings page on Home, and **Prompt logger settings** always
opens it. Logging can therefore be enabled before the first session starts.

Add `opencode-prompt-logger` to `cli.json` only if the terminal runs against a
remote server that cannot load the package's TUI part. The desktop GUI API is
experimental in OpenCode; the package pins the SDK version it is built against.

### What the list shows

The list carries metadata only: time, request type and kind, session, agent,
model, size, message count and whether the request has an HTTP body. Prompt and
body content is never part of the list response. The viewer follows the store
with a coalesced server event and a cheap status poll while it is visible; a
hidden panel does no polling. The `search` RPC scans the system prompt, the
messages, the raw HTTP body and the metadata, with a 2 s / 128 MB budget.

## Sensitive data

Every record is plain, **unredacted** JSON. A log contains:

- the fully assembled system prompt, including your `AGENTS.md` files,
  environment details, and skill instructions;
- the whole message history, which usually carries file contents, command
  output, and other tool results;
- the raw request body sent to the provider, including the tool schemas, when
  HTTP capture is enabled (it is off by default);
- session, agent, model, and URL identifiers.

Logging prompts is a **troubleshooting tool**, not a permanent feature. Use it
to audit what actually reaches the context, analyse context and token usage,
debug a prompt, investigate why the model saw (or did not see) something, and
compare two runs. That is what it is for.

Do not leave it running as everyday logging:

- **Regulated or personal data** — if a session handles PII, PHI, secrets, or
  client data, the log reproduces all of it.
- **Credentials in context** — anything that reached the model (API keys in
  tool output, tokens, private keys) lands in the store, including in body
  blobs.
- **Shared machines** — the default store is `0600` files in `0700`
  directories on POSIX, and inherits the user's ACLs on Windows. A custom
  `directory` keeps the plugin's own directories private, but its parent is
  not the plugin's to restrict: don't point it at a shared or world-readable
  location. The UI reports a warning when it detects one.
- **Sharing** — never paste a session directory, a request line, or a record
  into an issue, a chat, or a support ticket without redacting it first.
- **Terminal content** — the viewer strips ANSI, OSC, control and bidi
  characters before rendering, so a prompt or a tool output cannot rewrite the
  terminal. The raw store keeps the original bytes; **Copy JSON** copies the
  raw record.
- **The viewer RPC** is served by the OpenCode server and uses the same access
  as the rest of its API. Any client with server access can read the log. Set
  `"maintenance": false` to keep the viewer read-only on a shared server.

Enable it while you investigate, disable it when you are done, and delete the
store afterwards.

## Disk usage

Prompts and tool output are large, and every model request carries the whole
conversation. The store avoids copying that history into every request, but a
busy agent still writes tens of MB per hour, and a forgotten store fills the
disk in hours to days. A full disk does not only break logging: it breaks
everything else on the host, including OpenCode's own database and logs.

### Retention

The store is pruned, not rotated. By default it keeps at most **256 MiB**,
sessions newer than **30 days**, and at most **200 sessions**. The oldest
sessions are removed first; a session written in the last 15 minutes is left
alone so a prune cannot race an active request. Pruning runs shortly after
startup and then hourly.

```jsonc
"options": {
  "directory": "/var/log/opencode-prompts",
  "diskBudget": 536870912,        // total budget: 512 MiB
  "retention": {
    "maxAgeDays": 14,
    "maxSessions": 100,
    "maxTotalBytes": 536870912     // legacy alias of diskBudget; false = no byte cap
  }
}
```

`diskBudget` is the total budget; `rotateBytes` and `retention.maxTotalBytes`
remain deprecated aliases that are read during the first-run migration. A
budget is approximate: the store can overshoot by one session, and a request is
never cut in half.

### Monitor

The store root defaults to the plugin state directory. Point `ROOT` at your
`directory` option if you changed it.

```sh
# Linux (default)
export ROOT="$HOME/.local/state/opencode/prompt-logger"
# macOS (default)
# export ROOT="$HOME/Library/Application Support/opencode/prompt-logger"
# Windows, Git Bash or WSL (%LOCALAPPDATA% is usually C:\Users\you\AppData\Local)
# export ROOT="$LOCALAPPDATA/opencode/prompt-logger"

du -sh "$ROOT"
find "$ROOT/sessions" -name requests.ndjson | wc -l   # sessions
# per-session totals, newest first
du -sh "$ROOT"/sessions/* | sort -h | tail
```

### Truncate

The viewer exposes the same actions with a confirmation: **Delete session log**
removes this session's directory and body blobs, and **Delete all** removes
every session.

The shell commands below remain safe to run while OpenCode is up: the plugin
only appends, and a deleted session directory is recreated by the next request.

```sh
# remove one session (use the encoded directory name from `ls`)
rm -rf "$ROOT/sessions/ses_abc-0123456789abcdef"

# remove every session
rm -rf "$ROOT/sessions"
```

```powershell
# Windows (PowerShell)
Remove-Item "$env:LOCALAPPDATA\opencode\prompt-logger\sessions" -Recurse -ErrorAction SilentlyContinue
```

### Keep it small

- Turn logging off from the viewer settings (`c` in the TUI, **Prompt logger**
  in Desktop). Cheapest fix, and nothing else is written.
- Leave HTTP bodies off (the default). Enable **Log HTTP bodies** only while you
  need the exact provider bytes: they are usually the largest part of the
  store.
- Lower the retention budget, age or session count in the same settings page.
- Point the storage directory at a volume with room, not at a small or
  memory-backed one. A directory change applies on the next server start.
- The writer keeps hash sets for at most 32 sessions and the reader caches at
  most 8 message maps, so memory does not grow with the whole store.

## Performance

The writer is designed to add little to the model request path:

- The writer hashes each message once in memory before appending it, writes a
  request line with hashes, and stores the HTTP body as a blob without
  decompressing it. Repeated messages are not written again. The writer keeps
  hash sets for at most 32 sessions; the reader caches at most 8 message maps.
  Content search is bounded by both bytes and time, and a five-second result
  cache keeps the live poll from rescanning the store.
- Once a viewer is open, a write only schedules a coalesced change notification.
  The viewer refreshes the first page and status at most every two seconds; a
  hidden panel does no polling.
- A `list` stats each session's `requests.ndjson` and reparses only a file whose
  size changed.
- A request is read only when it is opened, capped at 2 MB for the initial
  view. An explicit **Load complete entry** (`Shift+E` in the TUI) can request
  up to 16 MB; beyond that, the raw files are revealed instead. A body is
  decoded at that point; a binary or oversized body is truncated for display,
  never loaded into the list. The detail view previews each section at 16 KB
  and expands it on demand.
- A session whose shared message/system maps exceed 64 MB is read by streaming
  only the requested hashes; its content search stays on metadata and HTTP
  bodies and reports the skipped values.
- The UI keeps at most 200 rows. Lists are 50 rows per page.

`bun run bench --budget` checks the warm list, read and search ceilings against
a synthetic store. `bun run bench --size 128` runs the same checks on a larger
store.

## Requirements

- **OpenCode V2.4.3 or newer.** The viewer uses the RPC and TUI plugin APIs
  added in 2.4. V1 plugin implementations do not run in V2.
- **Windows, macOS, and Linux.** The default store path follows the state
  directory of your OS; nothing in the plugin is POSIX-specific.
- **OpenCode Desktop** is optional; its GUI plugin API is experimental. The TUI
  panel works without it.
- Nothing else at runtime. [Bun](https://bun.sh) is needed to develop the
  plugin, not to use it. `jq` is only needed for the analysis examples.

## Install

```sh
opencode plugin add opencode-prompt-logger
```

Or add the package to `opencode.json(c)` (project or
`~/.config/opencode/opencode.jsonc`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-prompt-logger"]
}
```

On the first run the plugin seeds its settings from any `opencode.json(c)`
options, then stores them in the plugin's server-side storage. After that, the
TUI settings dialog and the Desktop settings page are the source of truth; the
configuration file is only read once, to migrate an existing setup. The defaults
are **enabled**, the per-user state directory of your OS (see the default paths
below), assembled requests on, HTTP bodies off, and at most 256 MiB of sessions.

> This is a **server** plugin. Register it in `opencode.json(c)`. If the TUI
> connects to a remote server, add `opencode-prompt-logger` to `cli.json` too so
> the terminal has the TUI part locally.

## Configuration

The `options` below are **initial values**. They are copied into the plugin
storage on the first run and are not consulted again; edit the settings in the
app afterwards.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-prompt-logger",
      "options": {
        "enabled": true,
        "directory": "/home/me/.local/state/opencode/prompt-logger",
        // Opt in to the exact provider bytes; off by default.
        "http": true,
        "diskBudget": 268435456,
        "retention": { "maxAgeDays": 30, "maxSessions": 200 }
      }
    }
  ]
}
```

| Option        | Type                  | Default               | Description                                                                                                                                     |
| ------------- | --------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`     | boolean               | `true`                | Initial value. `false` means no writes and no store directory. The viewer RPC stays active, so an existing store can still be inspected and logging turned back on in the app. |
| `directory`   | string                | OS state directory    | Initial store root. One directory per session, with deduplicated messages and body blobs. A relative path is resolved against the project directory. A later change in the app applies on the next server start. |
| `http`        | boolean               | `false`               | Initial value. Opt in to the raw provider body. `true` stores the exact bytes and links them to the assembled request; `false` records assembled requests only.  |
| `diskBudget`  | number or false       | `268435456` (256 MiB) | Initial value. Total retention budget. `false` disables the byte budget. `rotateBytes` is a deprecated alias.                                  |
| `retention`   | object                | see below             | Initial values for `maxAgeDays` (30) and `maxSessions` (200); `maxTotalBytes` is a legacy alias of `diskBudget`. See [Disk usage](#disk-usage). |
| `maintenance` | boolean               | `true`                | Server policy: allow the viewer to delete sessions. Read from the configuration on every start; not stored and not editable in the app.          |

Default paths when `directory` is not set:

| OS      | Store root                                                                                                           |
| ------- | -------------------------------------------------------------------------------------------------------------------- |
| Windows | `%LOCALAPPDATA%\opencode\prompt-logger`                                                                              |
| macOS   | `~/Library/Application Support/opencode/prompt-logger`                                                               |
| Linux   | `$XDG_STATE_HOME/opencode/prompt-logger`, or `~/.local/state/opencode/prompt-logger` when `XDG_STATE_HOME` is unset |

> **HTTP bodies are opt-in.** A fresh install whose configuration does not set
> `http` records assembled requests only. Set `"http": true` (or use the viewer
> switch) to keep the exact provider bytes. Existing stores keep their stored
> value.

### Settings

The TUI settings dialog (`c` in the panel, or **Prompt logger settings** in the
palette) and the Desktop **Settings → Prompt logger** page edit the same stored
object: `enabled`, `http`, `diskBudget`, `retentionMaxAgeDays`,
`retentionMaxSessions` and `directory`. Changes apply immediately, except
`directory`, which applies on the next server start.

The values live in the plugin's server storage, not in `opencode.json(c)`:

```text
app setting  >  built-in default
```

There is no configuration layer at runtime. **Reset** restores the built-in
defaults and clears the session scope; it does not delete log data. Settings are
global to the plugin, not to one project. A running location re-checks them at
most about once per second, and an RPC event pushes a change to open TUI and
Desktop windows immediately.

`maintenance` is the one exception: it is a server policy, read from the plugin
configuration on every start, so a shared server can keep destructive actions
read-only regardless of what a viewer asks for.

The same server-side storage holds the **session scope**. By default every
session is recorded. **Log only this session** (`Shift+L` in the TUI, the
desktop switch, or `/prompt-log-only`) switches the scope to `only` and selects
that session; **Clear selected** pauses logging without falling back to every
session. Selecting a session while the master switch is off turns it on. The
scope affects only future writes — the viewer still shows every session already
on disk — and **Reset** clears it too. Like the settings, the scope is global
and reaches running locations within about a second.

## Enabling, disabling and uninstalling

### Enable

Enabled is the default: after installing, the plugin starts logging on the
next model request. Use the settings page or the TUI dialog to change it later.

### Disable

**1. The settings page (recommended).** Turn off **Log model requests** in
**Settings → Prompt logger** (Desktop) or press `c` in the prompt log panel
(TUI). The plugin stays installed and loaded: its hooks return immediately, it
creates no store directory, and it writes nothing. The viewer RPC remains
available, so the same switch turns logging back on. The setting is stored in the
plugin storage and needs no restart.

> The `enabled` option in `opencode.json(c)` only seeds a fresh install. It does
> not override a stored setting; use the app after the first run.

**2. The plugin ID in `plugins`.** OpenCode processes `plugins` entries in
order, and an ID prefixed with `-` disables everything registered so far. The
line therefore has to come **after** the package entry:

```jsonc
{
  "plugins": [
    { "package": "opencode-prompt-logger", "options": {} },
    "-prompt-logger"
  ]
}
```

To re-enable, remove the `-prompt-logger` line — or put the package entry
after it, because a later entry for the same ID re-enables the plugin. This
ordering is easy to get wrong: a `-prompt-logger` line left in place silently
keeps the plugin off. Run `opencode plugin list` to see whether it is active.

### Uninstall

```sh
opencode plugin remove opencode-prompt-logger
```

Or remove the package entry from `plugins` in your `opencode.json(c)` and
restart OpenCode. Then delete the store, which the plugin will not touch again
(`rm -rf "$ROOT/sessions"`; see [Truncate](#truncate) for how to set `$ROOT`).

The stored settings and session scope remain in OpenCode's plugin KV namespace
(`~/.local/share/opencode/opencode.db`, table `kv`, keys prefixed with
`plugin:<plugin id>:`). They are harmless and are reused if you reinstall. To
clear them, use **Reset** before removing the plugin.

## Storage format

### Per-session store

```text
<directory>/
  sessions/
    <encoded-session-id>/
      systems.ndjson     # {"v":2,"hash":"…","system":…}
      messages.ndjson    # {"v":2,"hash":"…","message":…}
      requests.ndjson    # assembled + optional http metadata, linked by requestID
      bodies/
        <sha256>.bin     # raw request bytes, compressed exactly as sent
```

The encoded directory name is the session ID with unsafe characters replaced,
plus a short hash so two IDs cannot collide. Files are `0600` and directories
`0700` on POSIX. A session's messages and system prompt are written once and
referenced by hash; an `assembled` request line stores the system hash, the
ordered message hashes, the tool names and the original size. The linked `http`
line stores the URL, content encoding, content type, wire/decoded sizes and the
body hash. The body blob keeps the compressed bytes; the viewer decompresses it
when the record is opened. One body is capped at 32 MiB on the wire and 64 MiB
after decompression to bound memory; the record is then marked as truncated.

Retention removes whole session directories. Use `directory`, `retention`, and
the viewer's delete actions.

A request is reconstructed from the hashes when it is opened. The assembled
payload is capped at 2 MB for the initial view: if the system prompt, messages
and body do not fit, the response is marked as truncated and the request view
says so. **Load complete entry** (Desktop) or `Shift+E` (TUI) requests up to
16 MB; beyond that, the **Reveal request** and **Reveal body** actions open the stored
files. A section that is longer than 16 KB is previewed and gets a
**Show more** button; the TUI equivalent is `e`.

## RPC

The package exports its contract as `opencode-prompt-logger/rpc`, so another
plugin or a script can read the store through the OpenCode client without
opening the files:

```ts
import type { OpenCodeClient } from "@opencode/client"
import { promptLogApi } from "opencode-prompt-logger/rpc-client"

function inspect(client: OpenCodeClient) {
  const api = promptLogApi(client, { directory: "/path/to/project" })
  return api.list({ limit: 20 })
}
```

The definition is `PromptLogger`; the generated client returns schema-typed
`unknown`, so `promptLogApi` is the one place that casts and clamps. The current
contract is version 6. The methods are `status`, `list`, `read`, `search`,
`truncate`, `getSettings`, `setSettings`, `resetSettings` and
`updateSessionScope`, plus the coalesced `changed` event and the
`settingsChanged` event.
A list entry carries an opaque `key` and a `cursor`; pass `key` to `read` and
the last `cursor` to the next `list`. `search` covers the system prompt,
messages, HTTP bodies and metadata. `truncate("current")` requires `sessionID`;
`truncate("all")` removes every session. Limits live in `src/log/limits.ts` and
apply on both sides: 50/200 rows, 2 MB per preview read, 16 MB for an explicit
full read, 2 s / 128 MB per search.
`truncate` requires `confirm: true`; `maintenance: false` returns `forbidden`.
`read` takes `key` and an optional `maxBytes`: omit it for the 2 MB preview, or
ask for up to 16 MB for an explicit full read. The response carries
`moreAvailable` and `fullBytes` so a viewer knows whether loading more can help.
`status.sessionScope` carries `{ mode, sessions, max }`. `getSettings` and
`setSettings` move the complete settings object; `setSettings` replaces it and
emits `settingsChanged` with the new settings and scope. `updateSessionScope`
takes one of `mode: "all" | "only"` or `action: "only" | "disarm" | "clear"`
(the latter two need a `sessionID`); it returns the new scope and the stored
settings, because selecting a session can turn logging on.

## Analysing the store

The store is not one JSON object per request. `requests.ndjson` is the index;
the system prompt and the messages live in `systems.ndjson` and
`messages.ndjson` and are referenced by hash. The examples below are POSIX
shell (Linux, macOS, WSL, or Git Bash on Windows). On Windows, install `jq` with
`winget install jqlang.jq`.

```sh
export ROOT="$HOME/.local/state/opencode/prompt-logger"   # Linux default
# export ROOT="$HOME/Library/Application Support/opencode/prompt-logger"  # macOS
# export ROOT="$LOCALAPPDATA/opencode/prompt-logger"                     # Windows

SESSION=$(ls -t "$ROOT/sessions" | head -1)
REQ="$ROOT/sessions/$SESSION/requests.ndjson"
SYS="$ROOT/sessions/$SESSION/systems.ndjson"
MSG="$ROOT/sessions/$SESSION/messages.ndjson"
```

### Overview

```sh
# requests per type and kind
jq -r '[.type, .kind] | join("/")' "$REQ" | sort | uniq -c

# largest logical requests first: type, kind, bytes
jq -r '[.type, .kind, .bytes] | @tsv' "$REQ" | sort -k3 -rn | head

# one session's timeline
jq -c '{ at, type, kind }' "$REQ"
```

### System prompt

An assembled request stores only `systemHash`; join it against `systems.ndjson`.

```sh
# the system prompt of the last agent-loop request
HASH=$(jq -r 'select(.type == "assembled" and .kind == "context") | .systemHash' "$REQ" | tail -1)
jq -r --arg hash "$HASH" 'select(.hash == $hash) | .system[]?.text' "$SYS"

# its size in characters
jq -r --arg hash "$HASH" 'select(.hash == $hash) | [.system[]?.text // ""] | join("\n") | length' "$SYS"

# did an instruction file reach the model?
jq -r --arg hash "$HASH" 'select(.hash == $hash) | .system[]?.text' "$SYS" | grep -c 'AGENTS.md'
```

### Skills

A loaded skill is advertised inside the assembled system prompt as an
`<id>name</id>` entry. Reuse the system-prompt join above:

```sh
skill=handoff
HASH=$(jq -r 'select(.type == "assembled" and .kind == "context") | .systemHash' "$REQ" | tail -1)
if jq -r --arg hash "$HASH" 'select(.hash == $hash) | .system[]?.text' "$SYS" |
  grep -qF "<id>$skill</id>"; then
  echo "advertised in the last system prompt"
else
  echo "NOT in the last system prompt"
fi
```

The raw body is a separate `http` line linked by `requestID`; see
[Raw HTTP bodies](#raw-http-bodies).

### Messages and tools

```sh
# message count of the last agent-loop request
jq -r 'select(.type == "assembled" and .kind == "context") | .messages' "$REQ" | tail -1

# expand the message hashes of that request, in order
jq -c 'select(.type == "assembled" and .kind == "context") | .messageHashes' "$REQ" |
  tail -1 |
  jq -r '.[]' |
  while read -r hash; do
    jq -c --arg hash "$hash" 'select(.hash == $hash) | .message' "$MSG"
  done

# tools offered in the last agent-loop request
jq -c 'select(.type == "assembled" and .kind == "context") | .tools' "$REQ" | tail -1
```

The message loop is fine for a quick inspection. For a large session, load the
map once (`jq -s 'map({key: .hash, value: .message}) | from_entries' "$MSG"`)
and join in a single `jq` invocation.

### Raw HTTP bodies

```sh
# the last body sent to the provider
LINE=$(jq -c 'select(.type == "http")' "$REQ" | tail -1)
HASH=$(printf '%s' "$LINE" | jq -r '.bodyHash')
ENC=$(printf '%s' "$LINE" | jq -r '.bodyEncoding')
printf '%s' "$LINE" | jq -r '.url'
case "$ENC" in
  gzip)     gunzip -c "$ROOT/sessions/$SESSION/bodies/$HASH.bin" | jq . ;;
  deflate)  python3 -c 'import sys,zlib; sys.stdout.buffer.write(zlib.decompress(sys.stdin.buffer.read()))' \
              < "$ROOT/sessions/$SESSION/bodies/$HASH.bin" | jq . ;;
  *)        jq . < "$ROOT/sessions/$SESSION/bodies/$HASH.bin" ;;
esac

# requests per endpoint
jq -r 'select(.type == "http") | .url' "$REQ" | sort | uniq -c
```

Brotli and zstd bodies need `brotli -d` or `zstd -d`; the blob is stored exactly
as it went on the wire.

### Sessions, agents, and models

```sh
# requests per session
jq -r '.sessionID' "$REQ" | sort | uniq -c | sort -rn | head

# requests per model
jq -r '.model | if . == null then "unknown" else (.providerID + "/" + .id) end' "$REQ" |
  sort | uniq -c

# requests per agent
jq -r '.agent // "unknown"' "$REQ" | sort | uniq -c

# everything recorded in one hour
jq -c 'select(.at >= "2026-09-25T17:00:00" and .at < "2026-09-25T18:00:00")' "$REQ"
```

### Searching and exporting

```sh
# any request metadata mentioning a string
rg -n 'opencode-branch-guard' "$ROOT"/sessions/*/requests.ndjson

# the shared message map mentions it too
rg -n 'opencode-branch-guard' "$ROOT"/sessions/*/messages.ndjson

# keep only the assembled request lines of one session
jq -c 'select(.type == "assembled")' "$REQ" > assembled.ndjson
```

Body blobs may be gzip/brotli, so `rg` cannot search them as text. Use the
viewer, or decompress the blob first. `jq` reads `requests.ndjson` line by line,
so it stays usable on large sessions; `rg` is faster for a first pass.

## Verify

After configuring a fresh install, restart OpenCode and check:

1. `opencode plugin list` includes `prompt-logger`.
2. Send one prompt to the agent.
3. With `$ROOT` set as in [Monitor](#monitor), a session directory appears
   under `$ROOT/sessions`; `tail -1 "$ROOT"/sessions/*/requests.ndjson | jq .type`
   prints `assembled`, and the same file has a linked `http` line when HTTP
   capture is enabled.
4. With the default (`"http"` unset), no `type: "http"` line appears and the
   list row has no body marker; the request detail says that body logging is
   disabled. With `"http": true`, both appear.
5. With `"enabled": false`, no new session directory or line appears after
   another prompt; `opencode plugin list` still lists the plugin.
6. With a small `"retention": { "maxTotalBytes": … }` or `maxSessions`, old
   session directories disappear on the next prune (shortly after startup, then
   hourly).
7. From TUI **Home**, open the command palette and run **Prompt logger
   settings**: the global page opens with the settings dialog, so logging can
   be enabled before a session exists. `Esc` returns Home.
8. In a session, `/prompt-log` opens the panel, lists the requests and opens
   one; `Esc` closes it. Press `e` on a long section to expand it; press
   `Shift+E` when the request itself is truncated at 2 MB. The settings
   dialog (`c`) edits the stored settings; **Reset** restores the built-in
   defaults.
9. In Desktop, the session-header **Prompt log** button, the **Prompt log**
   side tab, the **+** menu and the palette command all open the panel; the
   **Prompt logger** settings page shows the path, size, cache, warnings and
   maintenance. The palette commands work on Home without a session.
   If the desktop GUI API is not available in your app version, the TUI panel
   and the store are unaffected.
10. On POSIX, `stat -c '%a %n' "$ROOT" "$ROOT/sessions"` reports `700`, and a
    session's `.ndjson` files report `600`.

### Desktop panel missing

The desktop app reads the plugin's `features` from the background service. The
service computes that map when it starts: after changing the package path or
adding `./tui`/`./rpc`/`./gui-experimental` to an existing checkout, a config
reload is not enough. Restart the service, then the app:

```sh
opencode service restart
opencode api get /api/plugin   # prompt-logger must list gui:true and tui:true
```

Then restart the terminal UI and reopen OpenCode Desktop. In Desktop, check
**Settings > Extensions > Plugins** that `prompt-logger` is listed and its GUI
switch is on. If the API still reports only `server:true`, the service is still
running the old feature map.

## Development

```sh
bun install
bun run typecheck   # server, TUI and GUI type checks
bun test            # unit, integration and bundle tests
bun run build       # dist server/TUI bundles, declarations and the GUI CJS
bun run check:package
bun run bench       # performance harness; add --budget to enforce ceilings
bun run demo        # generate a synthetic store for manual QA
```

- `src/core.ts` — hook event types and the default disk budget.
- `src/log/body.ts` — lossless request-body capture: raw bytes, compression
  detection, SHA-256, bounded decompression, UTF-8 text or base64.
- `src/log/v2.ts` — the per-session store: deduplicating writer, request cache,
  reconstructed reads, body blobs, bounded caches and retention.
- `src/log/paths.ts` — the default store root, path resolution, permissions and
  the warnings the UI shows.
- `src/log/sanitize.ts` — the terminal sanitizer and its truncation flag.
- `src/log/errors.ts` / `src/log/limits.ts` / `src/log/types.ts` — the shared
  error type, limits and data contracts.
- `src/rpc.ts` / `src/rpc-client.ts` — the JSON Schema contract and the typed
  client wrapper used by both viewers.
- `src/settings.ts` — the stored settings, defaults, validation and the one-time
  migration from `opencode.json(c)` and `settings.v1`.
- `src/session-scope.ts` — the per-session allowlist, its transitions and labels.
- `src/runtime-state.ts` — the small TTL cache behind the settings and scope
  gates, with forced refreshes for the RPC handlers.
- `src/index.ts` — the server plugin: hooks always registered and gated by the
  stored settings and session scope, the writer, the viewer RPC and the
  coalesced change event.
- `src/tui.tsx` / `src/tui-panel/` — the TUI entry, session panel, keymap and
  request view.
- `src/gui.tsx` / `src/gui/` — the desktop panel, settings page and styles.
- `src/view-model.ts` — formatting and request sections shared by both viewers,
  including the per-section preview and its expandable text.
- `scripts/build.ts` — Bun builds the server, TUI and RPC entries into
  `.dist-build`, TypeScript emits the declarations, Vite writes the single
  `gui-experimental.cjs`, and the complete tree is swapped into `dist` in one
  rename. A failed build leaves the previous `dist` intact, and a `.dist-old`
  from an interrupted swap is restored on the next run.
- `scripts/check-package.ts` — every export resolves, the GUI bundle has no
  dynamic imports, no Node/Bun builtins, and only requires modules the app
  provides.
- `test/gui-bundle.test.ts` — evaluates the published CJS with the app's shared
  module map. `test/tui-bundle.test.ts` imports the published TUI entry and
  runs its setup against a minimal context.

For local development, build once and point `plugins` at the **package root**,
not at `src`. The host resolves the package's `exports`, so the same entry
serves the server, the TUI and the desktop GUI:

```sh
bun run build       # dist/index.js, dist/tui.js, dist/gui-experimental.cjs
bun run dev:gui     # optional: rebuild the desktop bundle on every change
```

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/opencode-prompt-logger",
      "options": { "directory": "/home/me/.local/state/opencode/prompt-logger" }
    }
  ]
}
```

A GUI rebuild reloads the bundle in every Desktop window. Server or TUI source
changes need `bun run build` and `opencode service restart` (or a config
reload). Pointing at `src` no longer works with the 2.4 host resolver: it
expects the package's `./server` and `./tui` exports, which only the root
manifest provides.

## Pre-release checklist

```sh
bun install
bun run typecheck
bun run build
bun test
bun run check:package
bun run bench --budget --size 30
npm pack --dry-run
```

Inspect the pack list (`dist/`, `README.md`, `LICENSE` only). Scan for secrets
before `npm publish` — the test fixtures and this README must not contain real
prompts.

## Releasing

The first version is published by hand, because npm trusted publishing can only
be configured for a package that already exists:

```sh
npm login
npm publish --access public
```

Then configure the trusted publisher at npmjs.com: package
`opencode-prompt-logger`, repository `hugobatista/opencode-prompt-logger`,
workflow `npm.yml`. Allow the `npm publish` action explicitly — trusted
publisher configurations created after 2026-09-03 default to `npm stage
publish` only.

After that, every release is automatic:

1. Bump `version` in `package.json`, commit, and push.
2. Run `gh workflow run create_draft_release.yml`. It builds `dist/`, pushes a
   `release/vX.Y.Z` branch, and creates a **draft** GitHub release with the
   build assets.
3. Review the draft and publish it. Publishing creates the tag `vX.Y.Z` and
   triggers `npm.yml`, which publishes to npm with provenance over OIDC.

`npm.yml` skips a version that is already on npm, so publishing the release for
a version you published by hand is safe: the workflow reports a skip instead of
failing. Tags come from published releases, and the version badge in this
README reads them; pushing a tag on its own triggers nothing.

## License

MIT — see [LICENSE](./LICENSE). Author: Hugo Batista
(<https://github.com/hugobatista>).
