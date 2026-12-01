# opencode-prompt-logger 📝

[![GitHub Tag](https://img.shields.io/github/v/tag/hugobatista/opencode-prompt-logger?logo=github&label=latest)](https://go.hugobatista.com/gh/opencode-prompt-logger/releases)
[![Lint](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-prompt-logger/lint.yml?label=Lint)](https://go.hugobatista.com/gh/opencode-prompt-logger/actions/workflows/lint.yml)
[![Test](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-prompt-logger/test.yml?label=Test)](https://go.hugobatista.com/gh/opencode-prompt-logger/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/opencode-prompt-logger.svg)](https://www.npmjs.com/package/opencode-prompt-logger)

OpenCode plugin. Appends what is actually sent to the model — the fully
assembled system prompt and the raw provider request body — to an NDJSON file,
one line per model request. A terminal panel and an OpenCode Desktop panel read
it back, with session filters, a structured record view, runtime settings and
confirmed truncate/rotate actions. Nothing is rewritten; the plugin only
observes the request path.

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
diffing two runs that behaved differently. This plugin records both, per model
request, in a file you can search with `jq` — and exposes the same records in a
terminal panel and in OpenCode Desktop, so you do not have to leave the session
to inspect the request that produced it.

## What it does

- Registers `ctx.session.hook(kind, …)` for `context` (the agent loop,
  including tool-driven continuations), `compaction`, `generate`, and `title`,
  and writes one `assembled` record per request with `system`, `messages`,
  `model`, `sessionID`, and the names of the available `tools`.
- Registers `ctx.session.hook("http.request", …)` and writes one `http` record
  with the request `url` and the raw body. Bodies are one-shot streams, so the
  plugin reads a clone and leaves the original untouched.
- Creates the log with **owner-only permissions** (`0600` on POSIX) and its
  own directory with `0700`, because the log holds unredacted prompts. An
  existing file created by an older version is hardened before the first
  append.
- Writes to a plugin-owned directory under the per-user state directory of
  your OS by default — never a shared temp directory. Windows uses
  `%LOCALAPPDATA%\opencode\prompt-logger\`, macOS
  `~/Library/Application Support/opencode/prompt-logger/`, and Linux
  `$XDG_STATE_HOME/opencode/prompt-logger/`. Override it with the `file`
  option.
- Rotates at `rotateBytes` (256 MiB by default), keeping the previous copy as
  `<file>.1`, so a forgotten log cannot fill the disk unbounded.
- Serves a bounded **viewer RPC** to the TUI and desktop parts, and to any
  other client: status, paged summaries, one record at a time, a bounded
  content search, and confirmed maintenance. The RPC stays registered when
  logging is disabled, so an existing log can still be inspected and logging
  turned back on.
- Builds the index **lazily, only when a viewer first asks**. The write path
  never parses or summarises a record: while a viewer is open, new bytes are
  scanned from the file on the viewer's next refresh, and a write only schedules
  a coalesced change notification.
- Is **enabled by default** after installation, and can be turned off with the
  `enabled` option or from the viewer settings without uninstalling. Disabled
  means **no writes**: hooks stay registered and return immediately, the RPC
  stays available, and no directory or file is created.
- Sanitizes every record before it is rendered: ANSI, OSC, control and bidi
  characters are stripped, and the viewer never interprets log content as
  markup.
- Swallows write and rotation failures: they are reported on stderr, shown as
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
| `s`            | Switch between the current log and the `<file>.1` backup     |
| `a`            | Switch between this session and all sessions (in the panel)  |
| `t`            | Cycle all / assembled / HTTP records                         |
| `f`            | Filter metadata (session, agent, model, type, kind, URL)     |
| `l`            | Toggle live updates                                          |
| `r`            | Rotate the log now (confirmed)                               |
| `x`            | Truncate the current log (confirmed)                         |
| `b`            | Delete the rotated backup (confirmed)                        |
| `c`            | Runtime settings and reset to the config                     |
| `R`            | Refresh                                                      |
| `?`            | Help                                                         |
| `Esc`          | Back from a record, close the panel, or return Home          |

The record view is plain, sanitized text: metadata, the assembled system
prompt, a message summary and role list, the tool names, the raw HTTP body
pretty-printed when it is JSON, and a capped raw preview. A record is read only
when it is opened, so the list stays cheap even on a large log.

### OpenCode Desktop

The same data is available in a **Prompt log** side tab, a session-header
button, the **+** menu, the command palette, and a **Prompt logger** settings
page. Install the package in `opencode.json(c)`; the desktop app reads its GUI
from that server. The side tab is session-scoped by default and has the same
scope/source/type/filter controls, a live toggle, a record view with **Copy
JSON** and **Reveal file**, and the confirmed truncate/rotate actions. The
settings page holds the effective configuration, runtime overrides, file path
and permissions warnings, index status and the maintenance actions.

The palette commands are available without a session as well: **Prompt log**
falls back to the settings page on Home, and **Prompt logger settings** always
opens it. Logging can therefore be enabled before the first session starts.

Add `opencode-prompt-logger` to `cli.json` only if the terminal runs against a
remote server that cannot load the package's TUI part. The desktop GUI API is
experimental in OpenCode; the package pins the SDK version it is built against.

### What the list shows

The list carries metadata only: time, record type and kind, session, agent,
model, and size. Prompt and body content is never part of the list response.
The viewer follows the log with a coalesced server event and a cheap status
poll while it is visible; a hidden panel does no polling. The server also
exposes a bounded content search (`search` on the RPC) for clients that need
it; the built-in panels filter metadata and open one record at a time.

## Sensitive data

Every record is plain, **unredacted** JSON. A log contains:

- the fully assembled system prompt, including your `AGENTS.md` files,
  environment details, and skill instructions;
- the whole message history, which usually carries file contents, command
  output, and other tool results;
- the raw request body sent to the provider, including the tool schemas;
- session, agent, model, and URL identifiers.

Logging prompts is a **troubleshooting tool**, not a permanent feature. Use it
to audit what actually reaches the context, analyse context and token usage,
debug a prompt, investigate why the model saw (or did not see) something, and
compare two runs. That is what it is for.

Do not leave it running as everyday logging:

- **Regulated or personal data** — if a session handles PII, PHI, secrets, or
  client data, the log reproduces all of it in a single file.
- **Credentials in context** — anything that reached the model (API keys in
  tool output, tokens, private keys) lands in the file, including in
  `<file>.1`.
- **Shared machines** — the default log is `0600` in a `0700` plugin
  directory on POSIX, and inherits the user's ACLs on Windows. A custom
  `file` keeps the file `0600`, but its parent directory is not the plugin's
  to restrict: don't point `file` at a shared or world-readable location. The
  UI reports a warning when it detects one.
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
file afterwards.

## Disk usage

The log grows fast. Measured on one machine running agent sessions:

| Measurement          | Value                                     |
| -------------------- | ----------------------------------------- |
| Average record       | ~500 KB                                   |
| Largest record       | 676 KB                                    |
| Observed growth      | 12 MB → 46 MB in 6 minutes of one session |

Two things drive that growth:

- Every `assembled` record carries the whole message history, so a record is
  as large as the conversation at that point. Records grow with the session.
- Every model request writes two records: the `assembled` view plus the `http`
  body, which repeats the payload. Roughly 2× per request.

A busy agent therefore writes tens of MB per hour, and a forgotten log fills
the disk in hours to days. A full disk does not only break the log: it breaks
everything else on the host, including OpenCode's own database and logs.

### Rotation

By default the plugin rotates at 256 MiB. The current file is renamed to
`<file>.1` and logging continues in a fresh file; only one backup is kept, so
the plugin never uses much more than twice `rotateBytes`.

`rotateBytes` is a rotation point, not a size cap. A file grows past it and is
then renamed, so what bounds the disk is roughly twice the value — the current
file plus the one backup.

The size is read from the file before every write, so two OpenCode processes
sharing the same log (a TUI and a server, for example) still rotate at the
point instead of both appending past it.

```jsonc
"options": {
  "rotateBytes": 1073741824,  // rotate at 1 GiB
  // "rotateBytes": false     // never rotate: one file grows until the disk is full
}
```

The limit is approximate: a record is never cut in half, so a file can
overshoot by up to one record (~500 KB).

### Monitor

Set the log path once; every command below uses it.

```sh
# Linux (default)
export LOG="$HOME/.local/state/opencode/prompt-logger/prompts.ndjson"
# macOS (default)
# export LOG="$HOME/Library/Application Support/opencode/prompt-logger/prompts.ndjson"
# Windows, Git Bash or WSL (%LOCALAPPDATA% is usually C:\Users\you\AppData\Local)
# export LOG="$LOCALAPPDATA/opencode/prompt-logger/prompts.ndjson"
# Override: set LOG to whatever the `file` option says.

ls -lh "$LOG"*      # the current log and its .1 backup
wc -l "$LOG"
```

```powershell
# Windows (PowerShell)
$LOG = "$env:LOCALAPPDATA\opencode\prompt-logger\prompts.ndjson"
Get-Item "$LOG*"
(Get-Content $LOG | Measure-Object -Line).Lines
```

### Truncate

The viewer exposes the same actions with a confirmation: **Truncate** empties
the current file, **Delete backup** removes `<file>.1`, **Truncate all** does
both, and **Rotate now** moves the current file to `<file>.1`. The shell
commands below remain safe to run while OpenCode is up: the plugin only
appends.

```sh
# empty the current log and keep the file
truncate -s 0 "$LOG"

# free the current log and the rotated backup
rm -f "$LOG" "$LOG.1"
```

```powershell
# Windows (PowerShell)
Clear-Content $LOG -ErrorAction SilentlyContinue
Remove-Item $LOG, "$LOG.1" -ErrorAction SilentlyContinue
```

Both files are recreated on the next model request.

### Keep it small

- Turn logging off from the viewer settings (`c` in the TUI, **Prompt logger**
  in Desktop) or set `"enabled": false` when the investigation is over.
  Cheapest fix, and nothing else is written.
- Set `"http": false` to drop the duplicate payload: roughly half the volume.
- Point `file` at a volume with room, not at a small or memory-backed one.
- The viewer index lives in memory only while a panel is open. It stores a few
  hundred bytes per record and is capped, so it does not grow with the prompt
  size.

## Performance

The viewer is designed to add nothing to the model request path:

- Until a viewer first asks for entries, the writer does exactly what it did
  before: one `stat`, one append, no summary, no index, no event.
- Once a viewer is open, a write only schedules a coalesced change
  notification. The new bytes are scanned from the file on the viewer's next
  refresh; the write path never parses or summarises a record.
- The index is built lazily from the file in 1 MB chunks. Each line is parsed
  only up to its first four kilobytes; a 10 MB record costs the same as a small
  one.
- `status` is a `stat`, not a scan. The first `list` returns partial results
  while the index fills, and the viewer polls until it is ready.
- A warm `list` reads **no bytes** from the log. A record is read only when it
  is opened, capped at 2 MB; a content search has a 2 s / 128 MB budget.
- The index is capped at 50,000 entries, the detail cache at 8 MB, and the UI
  keeps at most 200 rows. Lists are 50 rows per page.
- A hidden panel does no polling. While visible, status and the first page are
  refreshed at most once every two seconds, and the server coalesces its change
  event to one per second.

`bun run bench --budget` checks the scan, warm list, read and search ceilings
against a synthetic log. `bun run bench --size 128` runs the same checks on a
larger file.

## Requirements

- **OpenCode V2.4.3 or newer.** The viewer uses the RPC and TUI plugin APIs
  added in 2.4. V1 plugin implementations do not run in V2.
- **Windows, macOS, and Linux.** The default log path follows the state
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

With no options the plugin is **enabled**, writes to the per-user state
directory of your OS (see the default paths in
[Configuration](#configuration)), logs the HTTP body of every request, and
rotates at 256 MiB. The same package provides the TUI panel and the Desktop GUI;
the TUI part loads automatically beside the server plugin, and Desktop reads its
GUI from the background server that loads `opencode.json(c)`.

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
        "file": "/home/me/.local/state/opencode/prompt-logger/prompts.ndjson", // Linux default
        "http": true,
        "rotateBytes": 268435456
      }
    }
  ]
}
```

| Option        | Type             | Default               | Description                                                                                                                                    |
| ------------- | ---------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`     | boolean          | `true`                | `false` means no writes and no file. The viewer RPC stays active, so an existing log can still be inspected and logging turned back on.          |
| `file`        | string           | OS state directory    | NDJSON destination. The file is created `0600` on POSIX; a relative path is resolved against the project directory.                              |
| `http`        | boolean          | `true`                | Log the raw provider body. `false` keeps only the `assembled` records.                                                                          |
| `rotateBytes` | number or false  | `268435456` (256 MiB) | Rotation point: the file is renamed to `<file>.1` and a fresh one starts, so the disk is bounded at roughly twice this value. `false` never rotates. |
| `maintenance` | boolean          | `true`                | Allow the viewer to truncate or rotate the log. `false` makes those actions read-only; `enabled` and `http` can still be changed.                 |

Default paths when `file` is not set:

| OS      | Default log path                                                              |
| ------- | ----------------------------------------------------------------------------- |
| Windows | `%LOCALAPPDATA%\opencode\prompt-logger\prompts.ndjson`                        |
| macOS   | `~/Library/Application Support/opencode/prompt-logger/prompts.ndjson`         |
| Linux   | `$XDG_STATE_HOME/opencode/prompt-logger/prompts.ndjson`, or `~/.local/state/opencode/prompt-logger/prompts.ndjson` when `XDG_STATE_HOME` is unset |

> **Changed in 0.2.0.** The default moved from
> `.../opencode/prompts.ndjson` to the plugin-owned
> `.../opencode/prompt-logger/prompts.ndjson`, so the plugin can create a
> private directory without chmodding the shared `opencode` tree. Set `file`
> to the old path to keep using an existing log.

### Runtime overrides

The viewer can change `enabled`, `http` and `rotateBytes` without a restart.
Those choices are stored in the plugin's server-side storage, not written back
to `opencode.json(c)`, and they take precedence:

```text
viewer override  >  opencode.json(c) option  >  built-in default
```

The settings page and the TUI settings dialog always show the effective value
and its origin, and **Reset to configuration** removes every override. `file`
and `maintenance` are intentionally not overridable: moving the log or opening
the destructive actions at runtime is a configuration decision, not a UI
toggle.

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
restart OpenCode. Then delete the log, which the plugin will not touch again
(`rm -f "$LOG" "$LOG.1"` on POSIX, `Remove-Item $LOG, "$LOG.1"` in PowerShell;
see [Truncate](#truncate) for how to set `$LOG`).

## NDJSON format

Every line is one JSON object with an `at` ISO-8601 timestamp, a `type`, and
the `kind` of the model request: `context`, `compaction`, `generate`, or
`title`. After a rotation, `<file>.1` holds the previous file in the same
format.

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
| `body`      | Raw body as text; `unreadable: …` if the clone could not be read |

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
Limits live in `src/log/limits.ts` and apply on both sides: 50/200 rows,
2 MB per record, 2 s / 128 MB per search. `truncate` and `rotate` require
`confirm: true`; `maintenance: false` returns `forbidden`.

## Analysing the log with jq

The examples use `$LOG`, the path you configured — set it as shown in
[Monitor](#monitor). Add `.1` to read the rotated copy too (`cat "$LOG.1" "$LOG"`).
Records are one JSON object per line, so `jq -c` keeps them on a single line —
that matters whenever you pipe into `tail`.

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
3. With `$LOG` set as in [Monitor](#monitor), `tail -1 "$LOG" | jq .type` prints
   `assembled` (and `http` when the HTTP hook ran).
4. With `"http": false`, no `type: "http"` record appears.
5. With `"enabled": false`, no new line appears after another prompt, and no
   output directory is created; `opencode plugin list` still lists the plugin.
6. With a small `"rotateBytes"`, a `<file>.1` copy appears once the rotation
   point is passed, and the current file starts again at one record.
7. From TUI **Home**, open the command palette and run **Prompt logger
   settings**: the global page opens with the settings dialog, so logging can
   be enabled before a session exists. `Esc` returns Home.
8. In a session, `/prompt-log` opens the panel, lists the records and opens
   one; `Esc` closes it. The settings dialog (`c`) changes a runtime option and
   **Reset to configuration** restores the config value.
9. In Desktop, the session-header **Prompt log** button, the **Prompt log**
   side tab, the **+** menu and the palette command all open the panel; the
   **Prompt logger** settings page shows the path, size, index, warnings and
   maintenance. The palette commands work on Home without a session.
   If the desktop GUI API is not available in your app version, the TUI panel
   and the NDJSON file are unaffected.
10. On POSIX, `stat -c '%a %n' "$LOG" "$(dirname "$LOG")"` reports `600` and
    `700` for the default location.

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

- `src/core.ts` — options, record building, and the append-only NDJSON writer.
  It reads the current size before each write, rotates to `<file>.1`, creates
  the file `0600` and the plugin directory `0700`, and reports a write error
  without ever breaking a model request.
- `src/log/` — the reader: path hardening, the incremental head parser, the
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
      "options": { "file": "/home/me/.local/state/opencode/prompt-logger/prompts.ndjson" }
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
