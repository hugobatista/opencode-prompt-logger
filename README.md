# opencode-prompt-logger 📝

[![GitHub Tag](https://img.shields.io/github/v/tag/hugobatista/opencode-prompt-logger?logo=github&label=latest)](https://go.hugobatista.com/gh/opencode-prompt-logger/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-prompt-logger/ci.yml?label=CI)](https://go.hugobatista.com/gh/opencode-prompt-logger/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/opencode-prompt-logger.svg)](https://www.npmjs.com/package/opencode-prompt-logger)
[![Check my other OpenCode addons](https://img.shields.io/badge/Check_my_other-OpenCode_addons-1f6feb?logo=opencode&logoColor=white)](https://github.com/stars/hugobatista/lists/my-opencode-addons)

**See exactly what OpenCode sends to the model.** The assembled system prompt,
every message and, when you opt in, the raw provider request body — including the
tool schemas and resolved model parameters. Inspect it in a terminal panel or in
OpenCode Desktop, without leaving the session.

![Prompt log request detail in OpenCode Desktop](docs/screenshot-desktop-detail.png)

*UI preview: one model call, with the assembled prompt, messages, tools and raw
HTTP body. Numbered cues are illustrative.*

```sh
opencode plugin add opencode-prompt-logger
```

Or add `"opencode-prompt-logger"` to `plugins` in `opencode.json(c)`. Requires
OpenCode **2.6.0 or newer** (OpenCode Desktop **2.6+** for the GUI). Works on
Windows, macOS and Linux.

On OpenCode **<2.6**, use the last legacy GUI release,
`opencode-prompt-logger@0.3.0`; the 2.6 line does not ship a legacy `.cjs` GUI.

## Quick start

1. Install the plugin and restart OpenCode.
2. Send a prompt to any agent.
3. Open the viewer:
   - **Terminal:** run `/prompt-log` in the session, or **Prompt log** from the
     Home command palette.
   - **Desktop:** open the **Prompt log** side tab, the session-header button,
     the **+** menu or the command palette.

Logging is on by default. HTTP bodies are opt-in in the settings page.

## Why it exists

The transcript shows your message and the model's answer. It does not show what
the model actually received.

- **Confirm what reached the context.** Check whether an `AGENTS.md`, a skill, a
  tool schema or a system instruction is really in the assembled prompt.
- **Measure the real request.** See the exact prompt size, message count and
  provider payload — not an estimate.
- **Debug and compare.** Keep every `context`, `compaction`, `generate` and
  `title` call, then diff two runs that behaved differently.

## What you can inspect

- **The assembled system prompt** — agent instructions, the environment block,
  every `AGENTS.md` in scope and the loaded skill descriptions.
- **The full message history** — roles, tool results and the order the provider
  sees.
- **The raw HTTP body** — the exact bytes sent to the provider, including tool
  schemas and resolved model parameters. Off by default.
- **Every request kind** — one row per model call, with model, agent, size,
  message count and whether a body was captured.

## One log, two surfaces

The package ships the server plugin, a TUI panel and an OpenCode 2.6
Psychoscript panel. Both viewers read the same server RPC; the TUI works against
a local or a remote server. On OpenCode 2.6.7+ the GUI is served by the active
server: Desktop reads local-path plugins from its local sidecar and
server-delivered plugins from the active remote `opencode serve` server, and
OpenCode Web loads the page server's copy (2.6.0 to 2.6.6 only load the local
sidecar). Server-delivered GUI plugins are isolated per originating server
(trust, settings, RPC/events and sessions). A plugin from the hub/page server
stays mounted while another server is active but is confined to the hub
(`Sessions.Routed()` and `Servers.Current()` are `null`); install the plugin on
each server for its sessions. Cross-server live data is not supported in 2.6.7
(`anomalyco/opencode#74029`).

### OpenCode Desktop

Open the **Prompt log** side tab, the session-header button, the **+** menu or the
command palette. Filter by request type, search prompt content, copy the JSON,
reveal the stored files and follow live updates. The settings page holds the
stored settings, store health and maintenance actions. Its **About** section and
the TUI settings dialog show the installed plugin version. `enabled` is the
master switch (off hides the viewer and stops the runtime); `capture` records new
prompts and model requests while the viewer keeps working with existing logs. When the plugin is disabled, only **General → Enabled** and **About** remain; enable it to edit the other settings.

#### Debug log

**Debug logging** writes settings, retention, viewer and error events to a
per-user file. It never includes prompts, message content, request bodies, tokens
or credentials. The file is capped at 1 MiB and rotated to `debug.log.1`.

- Linux: `$XDG_STATE_HOME/opencode/prompt-logger/debug.log`, falling back to
  `~/.local/state/opencode/prompt-logger/debug.log`.
- macOS: `~/Library/Application Support/opencode/prompt-logger/debug.log`.
- Windows: `%LOCALAPPDATA%\opencode\prompt-logger\debug.log`.

The Desktop Debug section shows `path · size`, copies or reveals the server-side
file and can clear it; the TUI dialog shows the same path and size. Errors are
written even when debug logging is off.

### Breaking change in 0.4.0

OpenCode Desktop 2.6 loads GUI plugins from a zero-build Psychoscript folder
(`gui/plugin.toml`), not from the old CommonJS bundle. The 0.4.0 release requires
OpenCode **2.6.0 or newer** and has no 2.5-compatible GUI. If you use OpenCode
**<2.6**, pin `opencode-prompt-logger@0.3.0`, which stays the frozen legacy
release. The server, TUI, RPC contracts, settings and stored data format are
unchanged.

### Upgrading from the legacy GUI

OpenCode's background service caches package entrypoints from `package.json` at
startup. After installing a release that changes `exports` or the GUI target
(notably 0.3.0 CJS → 0.4.0 `gui/plugin.toml`), restart the service —
`opencode service restart`, or stop and start the service/app — not only the
Desktop window. If the cache is stale, the logs show
`Unsupported ./gui-experimental target` or
`ignoring invalid ./gui-experimental export` pointing at the old
`dist/gui-experimental.cjs` file.

### Desktop trust and permissions

`gui/plugin.toml` requests the **`server-write`** capability. It allows the GUI
to call the server plugin's RPC methods through `Server.RpcAsync`, including the
mutating methods that save settings, clear debug logs and delete stored logs;
without it the viewer could not read or change the server-side store. No other
privileged capability is requested.

Before the GUI first runs, OpenCode Desktop shows a trust prompt listing the
plugin's folder provenance and every requested capability. Approval is tied to
the SHA-256 hash of the GUI folder's files, so editing files under `gui/` asks
for approval again. Turn the GUI off or reload it in
**Settings → Extensions → Plugins**; to remove the package, use
`opencode plugin remove opencode-prompt-logger` or remove its `opencode.json(c)`
entry. The server and TUI parts can be managed separately in `opencode.json(c)`.
On OpenCode 2.6.7+, Desktop loads the GUI from the local sidecar for local-path
plugins and from the active server for server-delivered plugins, including
remote servers; OpenCode Web loads the page server's copy. Each server asks for
trust separately. Local-path plugins configured in Desktop's local
`opencode.json(c)` are not server-scoped and keep access across the window's
servers. The GUI never uses `{ server: "*" }` event filters; the 2.6.7 host
rejects wildcard subscriptions for server-delivered plugins.

See [Desktop GUI and trust](https://github.com/hugobatista/opencode-prompt-logger/blob/main/docs/desktop.md)
for the Psychoscript layout, trust details and differences from the legacy GUI.

### Breaking change in 0.3.0

The old `enabled` setting meant "capture prompts". It is migrated to `capture`,
and the new master `enabled` starts `true`; the viewer stays available when
capture is off.

![Request list in the desktop panel](docs/screenshot-desktop-list.png)

*UI preview: every request for the session, newest first. Cues are illustrative.*

### Terminal

Run **`/prompt-log`** in a session, or **Prompt log** from the Home palette. The
panel opens full screen with the same list, sections and search. `j`/`k` move,
`Enter` opens a request, `e` expands a section and `Shift+E` loads the full
request when the preview budget was hit.

![Request list in the terminal](docs/screenshot-tui-list.png)

*UI preview: the TUI list, with keyboard cues and the recording badge in the
footer.*

The full key map is in
[Using the prompt log](https://github.com/hugobatista/opencode-prompt-logger/blob/main/docs/usage.md#terminal-panel).

### Recording status

Logging is visible outside the panel: a record mark in the session header and a
recording pill in the desktop titlebar, or a footer badge in the TUI. The state
reads recording, paused by a limited scope, or off.

![Desktop logging indicators](docs/status-indicators-desktop.png)

![Terminal logging badge](docs/status-indicators-tui.png)

## Built to stay out of the way

- **Enabled by default, easy to stop.** Disabling it writes nothing and keeps
  the viewer available; no restart and no uninstall.
- **Private by default.** The store lives in the OS state directory with
  owner-only files, never in a shared temp directory.
- **Bounded by default.** The default retention is 256 MiB, 30 days and 200
  sessions. The oldest sessions are pruned first.
- **Deduplicated.** Messages and system prompts are written once per session and
  referenced by hash, so a long conversation is not copied into every request.
- **Cheap on the request path.** The writer hashes, appends and returns; it never
  parses or summarises a request while the model waits.
- **Bounded reads.** 2 MB previews, 16 MB full reads, a 2 s search budget and a
  200-row UI cap.
- **Safe to render.** ANSI, OSC, control and bidi characters are stripped, and
  log content is never interpreted as markup.
- **Failures are swallowed.** A write or retention error is reported in the
  viewer and on stderr, and never breaks a model request.

## Documentation

| Page                               | What it covers                                                         |
| ---------------------------------- | ---------------------------------------------------------------------- |
| [Using the prompt log][usage]      | TUI keys, desktop panel, search, status indicators                     |
| [Desktop GUI and trust][desktop]   | Psychoscript folder, capabilities, trust prompt, remote behaviour      |
| [Configuration and safety][config] | Settings, retention, disk usage, sensitive data, disable and uninstall |
| [How it works][internals]          | Capture hooks, storage format, RPC, analysis recipes, performance      |
| [Development][development]         | Build, test, verify, desktop troubleshooting, release                  |

[usage]: https://github.com/hugobatista/opencode-prompt-logger/blob/main/docs/usage.md
[desktop]: https://github.com/hugobatista/opencode-prompt-logger/blob/main/docs/desktop.md
[config]: https://github.com/hugobatista/opencode-prompt-logger/blob/main/docs/configuration.md
[internals]: https://github.com/hugobatista/opencode-prompt-logger/blob/main/docs/internals.md
[development]: https://github.com/hugobatista/opencode-prompt-logger/blob/main/docs/development.md

> **The store holds unredacted prompts.** It can contain `AGENTS.md` contents,
> tool output, credentials that reached the model and, with HTTP bodies enabled,
> the full provider payload. Use it for troubleshooting, not as permanent
> logging. Read
> [Sensitive data](https://github.com/hugobatista/opencode-prompt-logger/blob/main/docs/configuration.md#sensitive-data)
> before sharing a store or a screenshot.

## Requirements

- **OpenCode 2.6.0 or newer.** The Desktop GUI uses the zero-build Psychoscript
  API; the server and TUI use the plugin RPC and TUI APIs. For OpenCode `<2.6`,
  pin the frozen legacy release `opencode-prompt-logger@0.3.0`.
- **Windows, macOS or Linux.** The default store follows the state directory of
  your OS.
- **OpenCode Desktop 2.6+ is optional.** Its GUI plugin API is experimental;
  local-path plugins load from the local sidecar and, from OpenCode 2.6.7,
  server-delivered plugins load from the active server and OpenCode Web. The
  TUI panel and the store work without it.
- **Nothing else at runtime.** Bun is only needed to develop the plugin.

## License

MIT — see [LICENSE](./LICENSE). Author: Hugo Batista
(<https://github.com/hugobatista>).
