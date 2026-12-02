# opencode-prompt-logger 📝

[![GitHub Tag](https://img.shields.io/github/v/tag/hugobatista/opencode-prompt-logger?logo=github&label=latest)](https://go.hugobatista.com/gh/opencode-prompt-logger/releases)
[![Lint](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-prompt-logger/lint.yml?label=Lint)](https://go.hugobatista.com/gh/opencode-prompt-logger/actions/workflows/lint.yml)
[![Test](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-prompt-logger/test.yml?label=Test)](https://go.hugobatista.com/gh/opencode-prompt-logger/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/opencode-prompt-logger.svg)](https://www.npmjs.com/package/opencode-prompt-logger)

OpenCode plugin. Records what is actually sent to the model — the fully
assembled system prompt and the raw provider request body — and reads it back in
a terminal panel or an OpenCode Desktop panel. The default v2 store keeps one
directory per session, stores each message and system prompt once, and keeps
compressed bodies as byte blobs, so a long conversation is not copied into every
request. A single-file NDJSON format remains available with the `file` option.
Nothing is rewritten; the plugin only observes the request path.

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
  and writes one request record per call with `system`, `messages`, `model`,
  `sessionID`, and the names of the available `tools`.
- Registers `ctx.session.hook("http.request", …)` and, when the `http` option is
  enabled, keeps the raw request body as the bytes that went on the wire. Bodies
  are one-shot streams, so the plugin reads a clone and leaves the original
  untouched. A gzip/brotli/deflate body is decompressed only when the viewer
  opens it; the stored blob stays lossless.
- Uses the **v2 per-session store** by default: `sessions/<id>/systems.ndjson`,
  `messages.ndjson`, `requests.ndjson`, and content-addressed
  `bodies/<sha256>.bin`. Messages and system prompts are hashed and written once
  per session; each request stores an ordered hash list instead of repeating the
  whole history. An `http` line is linked to the assembled request it belongs
  to, so the viewer shows one row per model call.
- Keeps the **legacy v1 NDJSON file** when the `file` option is set (and
  `directory` is not). It remains fully readable and is the right choice when
  you need one line per request for `jq`, an external log shipper, or an older
  workflow.
- Creates the store with **owner-only permissions** (`0600` files, `0700`
  directories on POSIX), because it holds unredacted prompts. An existing file
  created by an older version is hardened before the first append.
- Writes to a plugin-owned directory under the per-user state directory of
  your OS by default — never a shared temp directory. Windows uses
  `%LOCALAPPDATA%\opencode\prompt-logger\`, macOS
  `~/Library/Application Support/opencode/prompt-logger/`, and Linux
  `$XDG_STATE_HOME/opencode/prompt-logger/`. Override it with the `directory`
  option.
- Bounds the v2 store by retention: a total byte budget (256 MiB by default,
  from `rotateBytes`), a maximum age (30 days) and a maximum session count (200).
  The oldest sessions are removed first, and a session still being written is
  left alone for a short grace period. Set `retention` to tune it, or use the
  legacy `file` format to keep its single-file rotation.
- Serves a bounded **viewer RPC** to the TUI and desktop parts, and to any
  other client: status, paged summaries, one record at a time, a bounded
  content search on v1, and confirmed maintenance. The RPC stays registered when
  logging is disabled, so an existing log can still be inspected and logging
  turned back on.
- Builds the index **lazily, only when a viewer first asks**. The v1 write path
  never parses or summarises a record; the v2 writer hashes only the new
  messages and appends them. While a viewer is open, new writes schedule a
  coalesced change notification.
- Is **enabled by default** after installation, and can be turned off with the
  `enabled` option or from the viewer settings without uninstalling. Disabled
  means **no writes**: hooks stay registered and return immediately, the RPC
  stays available, and no directory or file is created.
- Sanitizes every record before it is rendered: ANSI, OSC, control and bidi
  characters are stripped, and the viewer never interprets log content as
  markup.
- Swallows write and retention failures: they are reported on stderr, shown as
  a warning in the viewer, and never break a model request.

## Viewer

The package ships three parts from one installation: the server plugin, a TUI
panel (`./tui`) and an experimental desktop GUI (`./gui-experimental`). Both
clients read the same server RPC, so they work against a local or a remote
server and never open the log file themselves.

### TUI

In a session, run **`/prompt-log`** (or **Prompt log** in the command palette).
The panel opens full screen and lists the newest records for that session.

From **Home**, the palette's **Prompt log** opens the global page instead: all
sessions, and the same settings and maintenance actions. **Prompt logger
settings** opens that page with the settings dialog already open. This is how
logging is turned on before any session exists — the slash command needs a
session, the palette command does not.

| Key            | Action                                                       |
| -------------- | ------------------------------------------------------------ |
| `j` / `k`      | Move the cursor                                              |
| `g` / `G`      | First / last entry                                           |
| `Enter`        | Open the selected record                                     |
| `n`            | Load older entries (at most 200 are kept in memory)          |
| `s`            | Switch between the current log and the `<file>.1` backup (v1) |
| `a`            | Switch between this session and all sessions (in the panel)  |
| `t`            | Cycle all / assembled / HTTP records                         |
| `f`            | Search prompt content and metadata                           |
| `l`            | Toggle live updates                                          |
| `r`            | Rotate the log now (confirmed, v1)                           |
| `x`            | Truncate the current file (v1) or delete this session (v2)   |
| `b`            | Delete the rotated backup (confirmed, v1)                    |
| `c`            | Runtime settings and reset to the config                     |
| `R`            | Refresh                                                      |
| `?`            | Help                                                         |
| `Esc`          | Back from a record, close the panel, or return Home          |

The record view is sanitized text with semantic colours: metadata, the assembled
system prompt, the message summary and role list, the tool names, and the raw
HTTP body each have their own section tone. JSON bodies are token-highlighted
(keys, strings, numbers, booleans, null and punctuation), and a binary body is
shown as metadata plus a bounded base64 preview. A record is read only when it
is opened, so the list stays cheap even on a large store.

### OpenCode Desktop

The same data is available in a **Prompt log** side tab, a session-header
button, the **+** menu, the command palette, and a **Prompt logger** settings
page. Install the package in `opencode.json(c)`; the desktop app reads its GUI
from that server. The side tab is session-scoped by default and has the same
scope/type/filter controls, a live toggle, a record view with **Copy JSON** and
**Reveal file**, and the confirmed delete actions. The source picker and
rotation actions appear only for the legacy v1 file; the v2 store has no rotated
backup. The settings page holds the effective configuration, runtime overrides,
storage path and permissions warnings, index status and maintenance actions.

The palette commands are available without a session as well: **Prompt log**
falls back to the settings page on Home, and **Prompt logger settings** always
opens it. Logging can therefore be enabled before the first session starts.

Add `opencode-prompt-logger` to `cli.json` only if the terminal runs against a
remote server that cannot load the package's TUI part. The desktop GUI API is
experimental in OpenCode; the package pins the SDK version it is built against.

### What the list shows

The list carries metadata only: time, record type and kind, session, agent,
model, size, message count and whether the request has an HTTP body. Prompt and
body content is never part of the list response. The viewer follows the store
with a coalesced server event and a cheap status poll while it is visible; a
hidden panel does no polling. The `search` RPC scans the system prompt, the
messages and the raw HTTP body, with a 2 s / 128 MB budget. The filter box uses
it in both formats; in v2 it also matches metadata, and in v1 the other filters
(session, type, kind, agent, model) still narrow the scan.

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
  tool output, tokens, private keys) lands in the store, including in the v1
  `<file>.1` backup and in v2 body blobs.
- **Shared machines** — the default store is `0600` files in `0700`
  directories on POSIX, and inherits the user's ACLs on Windows. A custom
  `file` or `directory` keeps the plugin's own files private, but its parent is
  not the plugin's to restrict: don't point it at a shared or world-readable
  location. The UI reports a warning when it detects one.
- **Sharing** — never paste the file, a line, or a record into an issue, a
  chat, or a support ticket without redacting it first.
- **Terminal content** — the viewer strips ANSI, OSC, control and bidi
  characters before rendering, so a prompt or a tool output cannot rewrite the
  terminal. The raw file keeps the original bytes; **Copy JSON** copies the
  raw record.
- **The viewer RPC** is served by the OpenCode server and uses the same access
  as the rest of its API. Any client with server access can read the log. Set
  `"maintenance": false` to keep the viewer read-only on a shared server.

Enable it while you investigate, disable it when you are done, and delete the
store afterwards.

## Disk usage

Prompts and tool output are large, and every model request carries the whole
conversation. The v2 store avoids copying that history into every request, but a
busy agent still writes tens of MB per hour, and a forgotten store fills the
disk in hours to days. A full disk does not only break the log: it breaks
everything else on the host, including OpenCode's own database and logs.

### v2 retention

The v2 store is pruned, not rotated. By default it keeps at most **256 MiB**,
sessions newer than **30 days**, and at most **200 sessions**. The oldest
sessions are removed first; a session written in the last 15 minutes is left
alone so a prune cannot race an active request. Pruning runs shortly after
startup and then hourly.

```jsonc
"options": {
  "directory": "/var/log/opencode-prompts",
  "rotateBytes": 536870912,        // total budget: 512 MiB
  "retention": {
    "maxAgeDays": 14,
    "maxSessions": 100,
    "maxTotalBytes": 536870912     // overrides rotateBytes; false = no byte cap
  }
}
```

`rotateBytes` is reused as the v2 total budget so an existing configuration
keeps its intent. A budget is approximate: the store can overshoot by one
session, and a request is never cut in half.

### Legacy v1 rotation

With `"file": "…/prompts.ndjson"`, the plugin keeps the single-file format. It
rotates at 256 MiB by default: the current file becomes `<file>.1` and logging
continues in a fresh file. Only one backup is kept, so the plugin uses roughly
twice `rotateBytes`. This format repeats the whole history in every `assembled`
record and, when HTTP capture is enabled, writes a second `http` record per
request, so it grows faster than v2. The measured values below come from that
format:

| Measurement     | Value                                     |
| --------------- | ----------------------------------------- |
| Average record  | ~500 KB                                   |
| Largest record  | 676 KB                                    |
| Observed growth | 12 MB → 46 MB in 6 minutes of one session |

`rotateBytes` is a rotation point, not a size cap. The size is read before every
write, so two OpenCode processes sharing the same log still rotate at the point
instead of both appending past it.

```jsonc
"options": {
  "file": "/var/log/opencode-prompts.ndjson",
  "rotateBytes": 1073741824,  // rotate at 1 GiB
  // "rotateBytes": false     // never rotate: one file grows until the disk is full
}
```

### Monitor

The v2 root defaults to the plugin state directory. Point `ROOT` at your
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

The legacy v1 file is a single path:

```sh
export LOG="$ROOT/prompts.ndjson"
ls -lh "$LOG"*      # the current log and its .1 backup
wc -l "$LOG"
```

```powershell
# Windows (PowerShell), v1
$LOG = "$env:LOCALAPPDATA\opencode\prompt-logger\prompts.ndjson"
Get-Item "$LOG*"
(Get-Content $LOG | Measure-Object -Line).Lines
```

### Truncate

The viewer exposes the same actions with a confirmation. For v2, **Delete
session log** removes this session's directory and body blobs, and **Delete
all** removes every session. For v1, **Truncate** empties the current file,
**Delete backup** removes `<file>.1`, **Truncate all** does both, and **Rotate
now** moves the current file to `<file>.1`.

The shell commands below remain safe to run while OpenCode is up: the plugin
only appends, and a deleted session directory is recreated by the next request.

```sh
# v2: remove one session (use the encoded directory name from `ls`)
rm -rf "$ROOT/sessions/ses_abc-0123456789abcdef"

# v2: remove every session
rm -rf "$ROOT/sessions"

# v1: empty the current log and keep the file
truncate -s 0 "$LOG"

# v1: free the current log and the rotated backup
rm -f "$LOG" "$LOG.1"
```

```powershell
# Windows (PowerShell)
Remove-Item "$env:LOCALAPPDATA\opencode\prompt-logger\sessions" -Recurse -ErrorAction SilentlyContinue
Clear-Content $LOG -ErrorAction SilentlyContinue
Remove-Item $LOG, "$LOG.1" -ErrorAction SilentlyContinue
```

### Keep it small

- Turn logging off from the viewer settings (`c` in the TUI, **Prompt logger**
  in Desktop) or set `"enabled": false` when the investigation is over.
  Cheapest fix, and nothing else is written.
- Leave HTTP bodies off (the default). Enable `"http": true` only while you
  need the exact provider bytes: in v2 they are usually the largest part of the
  store; in v1 the `http` record roughly doubles each request.
- Lower `retention.maxTotalBytes`, `maxAgeDays` or `maxSessions`.
- Point `directory` (or the legacy `file`) at a volume with room, not at a
  small or memory-backed one.
- The viewer index lives in memory only while a panel is open. The v2 writer
  keeps hash sets for at most 32 sessions and the reader caches at most 8
  message maps, so memory does not grow with the whole store.

## Performance

The writer is designed to add little to the model request path:

- **v2** hashes each message once in memory before appending it, writes a
  request line with hashes, and stores the HTTP body as a blob without
  decompressing it. Repeated messages are not written again. The writer keeps
  hash sets for at most 32 sessions; the reader caches at most 8 message maps.
  Content search is bounded by both bytes and time, and a five-second result
  cache keeps the live poll from rescanning the store.
- **v1** does one `stat` and one append. Until a viewer first asks for entries,
  it builds no index and schedules no event.
- Once a viewer is open, a write only schedules a coalesced change notification.
  The viewer refreshes the first page and status at most every two seconds; a
  hidden panel does no polling.
- A v2 `list` stats each session's `requests.ndjson` and reparses only a file
  whose size changed. A warm v1 `list` reads **no bytes** from the log.
- A record is read only when it is opened, capped at 2 MB. A v2 body is decoded
  at that point; a binary or oversized body is truncated for display, never
  loaded into the list. A v1 content search has a 2 s / 128 MB budget.
- The v1 index is capped at 50,000 entries, the detail cache at 8 MB, and the UI
  keeps at most 200 rows. Lists are 50 rows per page.

`bun run bench --budget` checks the v1 scan, warm list, read and search ceilings
against a synthetic log. `bun run bench --size 128` runs the same checks on a
larger file.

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

With no options the plugin is **enabled**, writes the v2 store to the per-user
state directory of your OS (see the default paths in
[Configuration](#configuration)), logs the HTTP body of every request, and keeps
at most 256 MiB of sessions. The same package provides the TUI panel and the
Desktop GUI; the TUI part loads automatically beside the server plugin, and
Desktop reads its GUI from the background server that loads
`opencode.json(c)`.

> This is a **server** plugin. Configure it in `opencode.json(c)`. If the TUI
> connects to a remote server, add `opencode-prompt-logger` to `cli.json` too so
> the terminal has the TUI part locally.

## Configuration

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
        "rotateBytes": 268435456,
        "retention": { "maxAgeDays": 30, "maxSessions": 200 }
      }
    }
  ]
}
```

| Option        | Type                  | Default               | Description                                                                                                                                     |
| ------------- | --------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`     | boolean               | `true`                | `false` means no writes and no files. The viewer RPC stays active, so an existing store can still be inspected and logging turned back on.       |
| `directory`   | string                | OS state directory    | v2 store root. One directory per session, with deduplicated messages and body blobs. A relative path is resolved against the project directory. |
| `file`        | string                | —                     | Legacy v1 NDJSON destination. Setting it (without `directory`) selects the single-file format instead of v2.                                     |
| `http`        | boolean               | `false`               | Opt in to the raw provider body. `true` stores the exact bytes and links them to the assembled request; `false` records assembled requests only.  |
| `rotateBytes` | number or false       | `268435456` (256 MiB) | v1: rotation point, with one `<file>.1` backup. v2: total retention budget unless `retention.maxTotalBytes` overrides it. `false` disables it.   |
| `retention`   | object                | see below             | v2 only: `maxTotalBytes` (number or `false`), `maxAgeDays` (30), `maxSessions` (200).                                                           |
| `maintenance` | boolean               | `true`                | Allow the viewer to delete sessions or truncate/rotate. `false` makes those actions read-only; `enabled` and `http` can still be changed.         |

Default paths when neither `directory` nor `file` is set:

| OS      | v2 store root                                                                                                        |
| ------- | -------------------------------------------------------------------------------------------------------------------- |
| Windows | `%LOCALAPPDATA%\opencode\prompt-logger`                                                                              |
| macOS   | `~/Library/Application Support/opencode/prompt-logger`                                                               |
| Linux   | `$XDG_STATE_HOME/opencode/prompt-logger`, or `~/.local/state/opencode/prompt-logger` when `XDG_STATE_HOME` is unset |

The legacy v1 file lives inside that root as `prompts.ndjson` by default. If
`file` is set explicitly, the plugin keeps v1 at that path.

> **Default storage changed.** A configuration with neither option now writes
> the v2 store; an existing `file` option keeps the v1 file, so an older setup
> continues to work unchanged. Set `file` to keep v1, or move to `directory` to
> get deduplication, body blobs and retention.

> **HTTP bodies are opt-in.** A configuration that does not set `http` records
> assembled requests only. Set `"http": true` (or use the viewer switch) to keep
> the exact provider bytes. Existing stores and explicit `http` values are
> unchanged.

### Runtime overrides

The viewer can change `enabled`, `http`, `rotateBytes` (the total disk budget),
`retention.maxAgeDays` and `retention.maxSessions` without a restart. Those
choices are stored in the plugin's server-side storage, not written back to
`opencode.json(c)`, and they take precedence:

```text
viewer override  >  opencode.json(c) option  >  built-in default
```

The settings page and the TUI settings dialog always show the effective value
and its origin, and **Reset to configuration** removes every override. The
storage path (`file`/`directory`) and `maintenance` are intentionally not
overridable: changing the format or moving the store is a configuration
decision, and `maintenance` is the guardrail that can forbid destructive
actions on a shared server.

## Enabling, disabling and uninstalling

### Enable

Enabled is the default: after installing, the plugin starts logging on the
next model request. `enabled: true` is optional and only useful to make the
intent explicit in a shared config.

### Disable

Both ways below need a config reload: `opencode service restart`, or wait for
the config watcher to reload it.

**1. The `enabled` option (recommended).** The plugin stays installed and
loaded: its hooks return immediately, it creates no file, and it writes
nothing. The viewer RPC remains available; the settings page can turn logging
back on through a runtime override without editing the config.

```jsonc
{
  "plugins": [
    {
      "package": "opencode-prompt-logger",
      "options": { "enabled": false }
    }
  ]
}
```

Set `"enabled": true` again (or remove the option) to go back to logging.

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
(`rm -rf "$ROOT/sessions"` on v2, or `rm -f "$LOG" "$LOG.1"` for the legacy v1
file; see [Truncate](#truncate) for how to set `$ROOT`/`$LOG`).

## Storage format

### v2 per-session store (default)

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

Retention removes whole session directories, so there is no `.1` backup in v2.
Use `directory`, `retention`, and the viewer's delete actions.

### Legacy v1 NDJSON

Set `file` (without `directory`) to keep this format. Every line is one JSON
object with an `at` ISO-8601 timestamp, a `type`, and the `kind` of the model
request: `context`, `compaction`, `generate`, or `title`. After a rotation,
`<file>.1` holds the previous file in the same format. The formats below
describe this legacy file; the v2 store is not a single NDJSON stream.

### `assembled`

| Field       | Notes                                                        |
| ----------- | ------------------------------------------------------------ |
| `type`      | `"assembled"`                                                |
| `kind`      | `context`, `compaction`, `generate`, or `title`              |
| `sessionID` | Session that issued the request                              |
| `agent`     | Absent on `title` requests                                   |
| `model`     | `{ providerID, id, variant? }`                               |
| `system`    | The assembled system prompt parts, in order                  |
| `messages`  | The message array sent to the model                          |
| `tools`     | Names of the available tools; `[]` on `title` requests       |

### `http`

| Field       | Notes                                                        |
| ----------- | ------------------------------------------------------------ |
| `type`      | `"http"`                                                     |
| `kind`      | `primary`, `compaction`, `title`, or `generate`              |
| `sessionID` | Session that issued the request                              |
| `agent`     | Agent that issued the request                                |
| `model`     | `{ providerID, id, variant? }`                               |
| `url`       | Request URL                                                  |
| `body`      | Decoded body as text; absent when the body is binary or could not be read |
| `bodyBase64`| Raw bytes as base64 when the body is not UTF-8 text          |
| `bodyEncoding` | `identity`, `gzip`, `deflate`, `br`, `zstd`, or `unknown` |
| `contentType` | The request `content-type` header                          |
| `bodyBytes` / `decodedBytes` | Wire size and decoded size                    |
| `bodyHash`  | SHA-256 of the complete wire body                            |

The v1 writer captures bodies as bytes, so a gzip body is no longer corrupted
into UTF-8 replacement characters. Use the `body` field for text and
`bodyBase64` for an exact binary copy.

## RPC

The package exports its contract as `opencode-prompt-logger/rpc`, so another
plugin or a script can read the log through the OpenCode client without
opening the file:

```ts
import type { OpenCodeClient } from "@opencode/client"
import { promptLogApi } from "opencode-prompt-logger/rpc-client"

function inspect(client: OpenCodeClient) {
  const api = promptLogApi(client, { directory: "/path/to/project" })
  return api.list({ limit: 20 })
}
```

The definition is `PromptLogger`; the generated client returns schema-typed
`unknown`, so `promptLogApi` is the one place that casts and clamps. The
methods are `status`, `list`, `read`, `search`, `truncate`, `rotate`,
`updateSettings` and `resetSettings`, plus the coalesced `changed` event.
`status.format` is `v1` or `v2`. A v2 list entry carries an opaque `key` and a
`cursor`; pass `key` to `read` and the last `cursor` to the next `list`. A v1
`read` uses `offset` and `bytes` instead. `search` works on both formats: v2
searches the system prompt, messages, HTTP bodies and metadata. `truncate
("current")` on v2 requires `sessionID`. Limits live in `src/log/limits.ts` and
apply on both sides: 50/200 rows, 2 MB per record, 2 s / 128 MB per search.
`truncate` and `rotate` require `confirm: true`; `maintenance: false` returns
`forbidden`.

## Analysing the log with jq

The examples use the **legacy v1 file** and `$LOG`, the path you configured —
set it as shown in [Monitor](#monitor). Add `.1` to read the rotated copy too
(`cat "$LOG.1" "$LOG"`). Records are one JSON object per line, so `jq -c` keeps
them on a single line — that matters whenever you pipe into `tail`.

For v2, read `requests.ndjson` for metadata, then join the hashes against
`messages.ndjson` and `systems.ndjson` in the same session directory. Body blobs
are raw bytes: `bodies/<sha256>.bin` may be gzip, so decode it with
`gunzip -c` when the `http` line says `bodyEncoding: "gzip"`.

These are POSIX shell examples (Linux, macOS, WSL, or Git Bash on Windows).
On Windows, install `jq` with `winget install jqlang.jq`.

### Overview

```sh
# records per type and kind
jq -r '[.type, .kind] | join("/")' "$LOG" | sort | uniq -c

# largest records first: type, kind, size in characters
jq -r '[.type, .kind, (tostring | length)] | @tsv' "$LOG" |
  sort -k3 -rn | head

# how many requests a session produced
jq -r '[.sessionID, .type] | @tsv' "$LOG" | sort | uniq -c
```

### System prompt

```sh
# the system prompt of the last agent-loop request
jq -c 'select(.type == "assembled" and .kind == "context")' "$LOG" |
  tail -1 | jq -r '.system[]?.text'

# its size in characters
jq -c 'select(.type == "assembled" and .kind == "context")' "$LOG" |
  tail -1 | jq '[.system[]?.text // ""] | join("\n") | length'

# did an instruction file reach the model?
jq -c 'select(.type == "assembled")' "$LOG" |
  grep -c 'AGENTS.md'
```

To diff two moments (before and after a config change), extract into files and
compare:

```sh
jq -c 'select(.type == "assembled" and .kind == "context")' "$LOG" |
  tail -1 | jq -r '.system[]?.text' > after.txt
diff -u before.txt after.txt
```

### Skills

A loaded skill is advertised inside the assembled system prompt as an
`<id>name</id>` entry, next to the file-backed instruction blocks. So "did a
skill reach the model?" is a system-prompt question and reuses the
last-context-record pattern from [System prompt](#system-prompt). Keep the two
filters straight: `assembled` + `context` is what OpenCode built, and `http` +
`primary` is the raw body of that same agent loop — the request kinds are named
differently on the two record types.

```sh
# set the skill you are checking
skill=handoff

# was it advertised in the last agent-loop system prompt?
jq -c 'select(.type == "assembled" and .kind == "context")' "$LOG" |
  tail -1 | jq -r '[.system[].text] | join("\n")' |
  grep -qF "<id>$skill</id>" &&
  echo "advertised in the last system prompt" ||
  echo "NOT in the last system prompt"

# list everything that was advertised
jq -c 'select(.type == "assembled" and .kind == "context")' "$LOG" |
  tail -1 | jq -r '[.system[].text] | join("\n")' |
  grep -oP '(?<=<id>)[^<]+(?=</id>)'
```

`grep -oP` is GNU grep, available on Linux and WSL. macOS ships BSD grep, which
has no `-P`; use `ggrep` from Homebrew, or the portable jq form
`jq -r '[.system[].text] | join("\n") | scan("<id>([^<]+)</id>")[0]'`.

Then check the request that was actually sent:

```sh
# the same check against the provider payload for that agent loop
jq -c 'select(.type == "http" and .kind == "primary")' "$LOG" |
  tail -1 | jq -r '.body | fromjson | .messages[0].content' |
  grep -qF "<id>$skill</id>" &&
  echo "advertised in the request that was sent" ||
  echo "NOT in the request that was sent"
```

`.body` is text, so `fromjson` parses it first. `.messages[0].content` is the
system message on the **chat/completions** protocol; on the **responses**
protocol there is no `messages` array and the system prompt is `.instructions`
— detect the protocol as shown in [Raw HTTP bodies](#raw-http-bodies).
Cross-checking the two records is how you catch a skill that OpenCode assembled
but the provider never received.

### Messages and tools

```sh
# message count of the last agent-loop request
jq -c 'select(.type == "assembled" and .kind == "context")' "$LOG" |
  tail -1 | jq '.messages | length'

# roles across the whole log
jq -r '.messages[]?.role // empty' "$LOG" | sort | uniq -c

# transcript size per request
jq -r 'select(.type == "assembled") | [.at, (.messages | tostring | length)] | @tsv' \
  "$LOG"

# tools offered in the last agent-loop request
jq -c 'select(.type == "assembled" and .kind == "context")' "$LOG" |
  tail -1 | jq -r '.tools | join(", ")'

# how the tool set changed over the session
jq -c 'select(.type == "assembled") | { at, tools }' "$LOG" | tail -20
```

### Raw HTTP bodies

```sh
# last body sent to the provider, pretty-printed
jq -c 'select(.type == "http")' "$LOG" |
  tail -1 | jq -r '.body' | jq .

# requests per endpoint
jq -r 'select(.type == "http") | .url' "$LOG" | sort | uniq -c

# which protocol each body was lowered to (chat completions vs responses)
jq -r 'select(.type == "http") | .body' "$LOG" |
  jq -r 'if has("messages") then "chat/completions" elif has("input") then "responses" else "unknown" end' |
  sort | uniq -c

# reasoning settings sent to the model
jq -r 'select(.type == "http") | .body' "$LOG" |
  jq -r 'if has("reasoning") then (.reasoning | tostring) else empty end' | sort | uniq -c
```

### Sessions, agents, and models

```sh
# lines per session
jq -r '.sessionID' "$LOG" | sort | uniq -c | sort -rn | head

# requests per model
jq -r '.model | if . == null then "unknown" else (.providerID + "/" + .id) end' \
  "$LOG" | sort | uniq -c

# requests per agent
jq -r '.agent // "unknown"' "$LOG" | sort | uniq -c

# timeline of one session
jq -c 'select(.sessionID == "ses_…") | { at, type, kind }' "$LOG"

# everything recorded in one hour
jq -c 'select(.at >= "2026-09-25T17:00:00" and .at < "2026-09-25T18:00:00")' \
  "$LOG"
```

### Searching and exporting

```sh
# any record mentioning a string, anywhere in the payload
jq -c 'select(tostring | contains("opencode-branch-guard"))' "$LOG"

# faster on very large files: search the raw lines first, then parse one line
grep -n 'opencode-branch-guard' "$LOG" | head -5

# keep only the assembled records (drops the duplicate payloads)
jq -c 'select(.type == "assembled")' "$LOG" > assembled.ndjson

# keep only the most recent 1000 records
tail -1000 "$LOG" > recent.ndjson

# records of one session, ready to share after redacting
jq -c 'select(.sessionID == "ses_…")' "$LOG" > one-session.ndjson
```

`jq` reads the file line by line, so it stays usable on large logs. For a
first pass over a multi-hundred-MB file, `grep` or `rg` is faster.

## Verify

After configuring, restart OpenCode and check:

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
   hourly). With the legacy `"file"` option, a small `"rotateBytes"` produces a
   `<file>.1` copy at the rotation point instead.
7. From TUI **Home**, open the command palette and run **Prompt logger
   settings**: the global page opens with the settings dialog, so logging can
   be enabled before a session exists. `Esc` returns Home.
8. In a session, `/prompt-log` opens the panel, lists the requests and opens
   one; `Esc` closes it. The settings dialog (`c`) changes a runtime option and
   **Reset to configuration** restores the config value.
9. In Desktop, the session-header **Prompt log** button, the **Prompt log**
   side tab, the **+** menu and the palette command all open the panel; the
   **Prompt logger** settings page shows the path, size, index, warnings and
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
bun test            # unit, integration, performance invariants and bundle tests
bun run build       # dist server/TUI bundles, declarations and the GUI CJS
bun run check:package
bun run bench       # performance harness; add --budget to enforce ceilings
bun run demo        # generate a synthetic log for manual QA
```

- `src/core.ts` — options, v1 record building, and the append-only NDJSON
  writer. It reads the current size before each write, rotates to `<file>.1`,
  creates the file `0600` and the plugin directory `0700`, and reports a write
  error without ever breaking a model request.
- `src/log/body.ts` — lossless request-body capture: raw bytes, compression
  detection, SHA-256, bounded decompression, UTF-8 text or base64.
- `src/log/v2.ts` — the v2 per-session store: deduplicating writer, request
  index, reconstructed reads, body blobs, bounded caches and retention.
- `src/log/` — the v1 reader: path hardening, the incremental head parser, the
  lazy in-memory index, bounded `list`/`read`/`search`, the maintenance
  operations, and the terminal sanitizer. Every limit is shared with the RPC
  and the clients through `limits.ts`.
- `src/rpc.ts` / `src/rpc-client.ts` — the JSON Schema contract and the typed
  client wrapper used by both viewers.
- `src/settings.ts` — runtime overrides, precedence and validation.
- `src/index.ts` — the server plugin: hooks always registered and gated by the
  effective settings, the writer, the viewer RPC and the coalesced change event.
- `src/tui.tsx` / `src/tui-panel/` — the TUI entry, session panel, keymap and
  record view.
- `src/gui.tsx` / `src/gui/` — the desktop panel, settings page and styles.
- `src/view-model.ts` — formatting and record sections shared by both viewers.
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
