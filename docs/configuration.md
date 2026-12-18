# Configuration and safety

All settings are edited in the app and stored in the plugin's server storage.
`opencode.json(c)` only registers the plugin; it does not carry options.

## Settings

The plugin starts with these built-in values; change them in the settings page:

| Setting                  | Default            | Description                                                                 |
| ------------------------ | ------------------ | --------------------------------------------------------------------------- |
| Log model requests       | on                 | Record one assembled request per model call. Off writes nothing.            |
| Log HTTP bodies          | off                | Opt in to the raw provider body; usually the largest part of the store.     |
| Retention budget         | 256 MiB            | Total store budget. The oldest sessions are removed first.                   |
| Retention age            | 30 days            | Remove sessions inactive for longer than this. Zero means unlimited.         |
| Retention session count  | 200                | Keep at most this many sessions. Zero means unlimited.                       |
| Storage directory        | OS state directory | One directory per session. A change applies on the next server start.        |
| Delete actions           | allowed            | Allow destructive actions from the viewer.                                   |

Default paths when the storage directory is empty:

| OS      | Store root                                                                                                           |
| ------- | -------------------------------------------------------------------------------------------------------------------- |
| Windows | `%LOCALAPPDATA%\opencode\prompt-logger`                                                                              |
| macOS   | `~/Library/Application Support/opencode/prompt-logger`                                                               |
| Linux   | `$XDG_STATE_HOME/opencode/prompt-logger`, or `~/.local/state/opencode/prompt-logger` when `XDG_STATE_HOME` is unset |

> **HTTP bodies are opt-in.** A fresh install records assembled requests only.
> Enable **Log HTTP bodies** in the settings page to keep the exact provider
> bytes.

### How settings are stored

The TUI settings dialog (`c` in the panel, or **Prompt logger settings** in the
palette) and the Desktop **Settings → Prompt logger** page edit the same stored
object: `enabled`, `http`, `diskBudget`, `retentionMaxAgeDays`,
`retentionMaxSessions`, `directory` and `maintenance`. Changes apply
immediately, except `directory`, which applies on the next server start.

The values live in the plugin's server storage:

```text
app setting  >  built-in default
```

There is no configuration layer at all. **Reset** restores the built-in defaults
and clears the session scope; it does not delete log data. Settings are global to
the plugin, not to one project. A running location re-checks them at most about
once per second, and an RPC event pushes a change to open TUI and Desktop
windows immediately.

**Delete actions** is a UI guardrail: turning it off makes the destructive
actions read-only, but anyone who can edit these settings can turn it back on.
It is not a security boundary.

### Session scope

The same server-side storage holds the **session scope**. By default every
session is recorded. **Log only this session** (`Shift+L` in the TUI, the
desktop switch, or `/prompt-log-only`) switches the scope to `only` and selects
that session; **Clear selected** pauses logging without falling back to every
session. Selecting a session while the master switch is off turns it on, and
turning that session off again restores the previous state: the master switch
goes back off and the scope that was active before the arm returns. An explicit
master-switch or scope change cancels that restore. The scope affects only future
writes — the viewer still shows every session already on disk — and **Reset**
clears it too. Like the settings, the scope is global and reaches running
locations within about a second.

![Prompt logger settings in OpenCode Desktop](screenshot-desktop-settings.png)

*UI preview: the settings page, including retention and maintenance. Cues are
illustrative.*

## Storage location and permissions

The store is created with **owner-only permissions** (`0600` files, `0700`
directories on POSIX), because it holds unredacted prompts. The default location
is a plugin-owned directory under the per-user state directory of your OS, never
a shared temp directory. Defaults are listed in [Settings](#settings).

A custom `directory` keeps the plugin's own directories private, but its parent
is not the plugin's to restrict: don't point it at a shared or world-readable
location. The UI reports a warning when it detects one.

`0600` and `0700` are POSIX modes; on Windows the files inherit the user's ACLs.
The store contains unredacted prompts, so treat the directory as sensitive even
when the permissions are correct.

## Retention and disk usage

Prompts and tool output are large, and every model request carries the whole
conversation. The store avoids copying that history into every request, but a
busy agent still writes tens of MB per hour, and a forgotten store fills the disk
in hours to days. A full disk does not only break logging: it breaks everything
else on the host, including OpenCode's own database and logs.

### Retention

The store is pruned, not rotated. By default it keeps at most **256 MiB**,
sessions newer than **30 days**, and at most **200 sessions**. The oldest
sessions are removed first; a session written in the last 15 minutes is left
alone so a prune cannot race an active request. Pruning runs shortly after
startup and then hourly.

Set these in **Settings → Prompt logger** (Desktop) or with `c` (TUI):

- **Retention budget**: total budget, for example 512 MiB; zero means no byte
  budget.
- **Retention age**: 14 days.
- **Retention session count**: 100.
- **Storage directory**: `/var/log/opencode-prompts`.

A budget is approximate: the store can overshoot by one session, and a request is
never cut in half.

### Monitor

The store root defaults to the plugin state directory. Point `ROOT` at the
storage directory from the settings page if you changed it.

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
removes this session's directory and body blobs, and **Delete all** removes every
session.

The shell commands below remain safe to run while OpenCode is up: the plugin only
appends, and a deleted session directory is recreated by the next request.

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

- Turn logging off from the viewer settings (`c` in the TUI, **Prompt logger** in
  Desktop). Cheapest fix, and nothing else is written.
- Leave HTTP bodies off (the default). Enable **Log HTTP bodies** only while you
  need the exact provider bytes: they are usually the largest part of the store.
- Lower the retention budget, age or session count in the same settings page.
- Point the storage directory at a volume with room, not at a small or
  memory-backed one. A directory change applies on the next server start.
- The writer keeps hash sets for at most 32 sessions and the reader caches at
  most 8 message maps, so memory does not grow with the whole store.

## Sensitive data

Every record is plain, **unredacted** JSON. A log contains:

- the fully assembled system prompt, including your `AGENTS.md` files,
  environment details, and skill instructions;
- the whole message history, which usually carries file contents, command
  output, and other tool results;
- the raw request body sent to the provider, including the tool schemas, when
  HTTP capture is enabled (it is off by default);
- session, agent, model, and URL identifiers.

Logging prompts is a **troubleshooting tool**, not a permanent feature. Use it to
audit what actually reaches the context, analyse context and token usage, debug a
prompt, investigate why the model saw (or did not see) something, and compare two
runs. That is what it is for.

Do not leave it running as everyday logging:

- **Regulated or personal data** — if a session handles PII, PHI, secrets, or
  client data, the log reproduces all of it.
- **Credentials in context** — anything that reached the model (API keys in tool
  output, tokens, private keys) lands in the store, including in body blobs.
- **Shared machines** — the default store is `0600` files in `0700` directories
  on POSIX, and inherits the user's ACLs on Windows. A custom `directory` keeps
  the plugin's own directories private, but its parent is not the plugin's to
  restrict: don't point it at a shared or world-readable location. The UI
  reports a warning when it detects one.
- **Sharing** — never paste a session directory, a request line, or a record into
  an issue, a chat, or a support ticket without redacting it first.
- **Terminal content** — the viewer strips ANSI, OSC, control and bidi characters
  before rendering, so a prompt or a tool output cannot rewrite the terminal. The
  raw store keeps the original bytes; **Copy JSON** copies the raw record.
- **The viewer RPC** is served by the OpenCode server and uses the same access as
  the rest of its API. Any client with server access can read the log. Turn off
  **Delete actions** in the settings page to keep the viewer read-only on a
  shared server.

Enable it while you investigate, disable it when you are done, and delete the
store afterwards.

## Enabling, disabling and uninstalling

### Enable

Enabled is the default: after installing, the plugin starts logging on the next
model request. Use the settings page or the TUI dialog to change it later.

### Disable

**1. The settings page (recommended).** Turn off **Log model requests** in
**Settings → Prompt logger** (Desktop) or press `c` in the prompt log panel
(TUI). The plugin stays installed and loaded: its hooks return immediately, it
creates no store directory, and it writes nothing. The viewer RPC remains
available, so the same switch turns logging back on. The setting is stored in the
plugin storage and needs no restart.

**Desktop GUI trust.** The GUI requests the `server-write` capability and asks
for approval the first time it runs. Approval is tied to the `gui/` folder hash,
so changing GUI files asks again. Turn the GUI off or reload it in
**Settings → Extensions → Plugins**, or remove the package with
`opencode plugin remove opencode-prompt-logger`; see
[Desktop GUI and trust](desktop.md).

**2. The plugin ID in `plugins`.** OpenCode processes `plugins` entries in order,
and an ID prefixed with `-` disables everything registered so far. The line
therefore has to come **after** the package entry:

```jsonc
{
  "plugins": ["opencode-prompt-logger", "-prompt-logger"]
}
```

To re-enable, remove the `-prompt-logger` line — or put the package entry after
it, because a later entry for the same ID re-enables the plugin. This ordering is
easy to get wrong: a `-prompt-logger` line left in place silently keeps the
plugin off. Run `opencode plugin list` to see whether it is active.

### Uninstall

```sh
opencode plugin remove opencode-prompt-logger
```

Or remove the package entry from `plugins` in your `opencode.json(c)` and restart
OpenCode. Then delete the store, which the plugin will not touch again
(`rm -rf "$ROOT/sessions"`; see [Truncate](#truncate) for how to set `$ROOT`).

The stored settings and session scope remain in OpenCode's plugin KV namespace
(`~/.local/share/opencode/opencode.db`, table `kv`, keys prefixed with
`plugin:<plugin id>:`). They are harmless and are reused if you reinstall. To
clear them, use **Reset** before removing the plugin.

## Next

- [Using the prompt log](usage.md) — viewer keys and panels.
- [How it works](internals.md) — storage format, RPC and performance.

---

[← Back to the README](../README.md)
