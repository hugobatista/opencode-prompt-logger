# opencode-prompt-logger 📝

[![GitHub Tag](https://img.shields.io/github/v/tag/hugobatista/opencode-prompt-logger?logo=github&label=latest)](https://go.hugobatista.com/gh/opencode-prompt-logger/releases)
[![Lint](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-prompt-logger/lint.yml?label=Lint)](https://go.hugobatista.com/gh/opencode-prompt-logger/actions/workflows/lint.yml)
[![Test](https://img.shields.io/github/actions/workflow/status/hugobatista/opencode-prompt-logger/test.yml?label=Test)](https://go.hugobatista.com/gh/opencode-prompt-logger/actions/workflows/test.yml)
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
OpenCode **2.4.3 or newer**. Works on Windows, macOS and Linux.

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

The package ships the server plugin, a TUI panel and an experimental OpenCode
Desktop panel. Both clients read the same server RPC, so they work against a
local or a remote server.

### OpenCode Desktop

Open the **Prompt log** side tab, the session-header button, the **+** menu or the
command palette. Filter by request type, search prompt content, copy the JSON,
reveal the stored files and follow live updates. The settings page holds the
stored settings, store health and maintenance actions.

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
| [Configuration and safety][config] | Settings, retention, disk usage, sensitive data, disable and uninstall |
| [How it works][internals]          | Capture hooks, storage format, RPC, analysis recipes, performance      |
| [Development][development]         | Build, test, verify, desktop troubleshooting, release                  |

[usage]: https://github.com/hugobatista/opencode-prompt-logger/blob/main/docs/usage.md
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

- **OpenCode 2.4.3 or newer.** The viewer uses the plugin RPC and the TUI/desktop
  plugin APIs added in 2.4.
- **Windows, macOS or Linux.** The default store follows the state directory of
  your OS.
- **OpenCode Desktop is optional.** Its GUI plugin API is experimental; the TUI
  panel and the store work without it.
- **Nothing else at runtime.** Bun is only needed to develop the plugin.

## License

MIT — see [LICENSE](./LICENSE). Author: Hugo Batista
(<https://github.com/hugobatista>).
