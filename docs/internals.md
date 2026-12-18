# How it works

The plugin observes the request path and never rewrites it. It records what
OpenCode assembles and, when enabled, what the provider receives, then exposes the
same records through a bounded RPC used by both viewers. The TUI binds the RPC
through `protocol/rpc.ts`; the Desktop Psychoscript GUI calls it through
`Server.RpcAsync` and follows its events with `Server.OnEvent`. Pure formatting,
validation, limits and contract data live once in `gui/lib/` and are imported
relatively by the server, TUI and protocol code; that folder imports nothing
outside itself, and `bun run check:package` enforces the rule.

## Capture

### Request hooks

The plugin registers `ctx.session.hook(kind, …)` for `context` (the agent loop,
including tool-driven continuations), `compaction`, `generate`, and `title`, and
writes one request line per call with the model, session, agent, tool names,
system hash and ordered message hashes.

### Raw HTTP bodies

It also registers `ctx.session.hook("http.request", …)` and, when HTTP capture is
enabled, keeps the raw request body as the bytes that went on the wire. Bodies are
one-shot streams, so the plugin reads a clone and leaves the original untouched.
A gzip/brotli/deflate body is decompressed only when the viewer opens it; the
stored blob stays lossless.

One body is capped at 32 MiB on the wire and 64 MiB after decompression to bound
memory; the record is then marked as truncated.

### Enabled, disabled and scoped

The plugin is enabled by default after installation and can be turned off from the
viewer settings without uninstalling. Disabled means **no writes**: hooks stay
registered and return immediately, the RPC stays available, and no directory or
file is created.

Logging can also be limited to selected sessions from the viewer (`Shift+L` in the
TUI, the switch in the desktop panel, or `/prompt-log-only`). The scope is runtime
state stored on the server; the viewer still shows every session already on disk,
and **Reset** returns to every session.

### Failures

Write and retention failures are swallowed: they are reported on stderr, shown as
a warning in the viewer, and never break a model request.

## Store

### Per-session store

The store keeps one directory per session. A request is linked to the assembled
request it belongs to, so the viewer shows one row per model call instead of
pretending an HTTP body is a separate record.

### Deduplication

Messages and system prompts are hashed and written once per session; each request
stores an ordered hash list instead of repeating the whole history. The HTTP body
is kept as a content-addressed byte blob. A long conversation is therefore not
copied into every request.

### Permissions

The store is created with **owner-only permissions** (`0600` files, `0700`
directories on POSIX), because it holds unredacted prompts. The default location
is the per-user state directory of your OS, never a shared temp directory. See
[Storage location and permissions](configuration.md#storage-location-and-permissions).

### Lazy cache

The cache is built **lazily, only when a viewer first asks**. The writer hashes
only the new messages and appends them; it never parses or summarises a request.
While a viewer is open, new writes schedule a coalesced change notification.

### Viewer RPC

A bounded **viewer RPC** is served to the TUI and desktop parts, and to any other
client: status, paged summaries, one request at a time, and a bounded content
search. The RPC stays registered when logging is disabled, so an existing store
can still be inspected and logging turned back on.

### Sanitization

Every record is sanitized before it is rendered: ANSI, OSC, control and bidi
characters are stripped, and the viewer never interprets log content as markup.

## Storage format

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

Retention removes whole session directories. Use the storage directory, retention
settings and delete actions in the settings page.

A request is reconstructed from the hashes on the server when it is opened. The
TUI starts with a 2 MB read budget and **Shift+E** requests up to 16 MB; the
Desktop `sections` RPC serialises previews server-side (up to 16 MB) and sends
only bounded section text, never the full record. Expanded Desktop sections are
pulled as 64 KiB `chunk` RPC responses; **Copy JSON** streams 256 KiB chunks.
Beyond 16 MB, the **Reveal request** and **Reveal body** actions open the stored
files. A section longer than 16 KB is previewed with a **Show more** button; the
TUI equivalent is `e`.

## RPC

The package exports its contract as `opencode-prompt-logger/rpc`, so another
plugin or a script can read the store through the OpenCode client without opening
the files:

```ts
import type { OpenCodeClient } from "@opencode/client"
import { promptLogApi } from "opencode-prompt-logger/rpc-client"

function inspect(client: OpenCodeClient) {
  const api = promptLogApi(client, { directory: "/path/to/project" })
  return api.list({ limit: 20 })
}
```

The definition is `PromptLogger`; the generated client returns schema-typed
`unknown`, so `promptLogApi` is the one place that casts and clamps. The pure
JSON Schema/types are in `gui/lib/contracts.ts`; the host-bound `Rpc.define`
binding is in `protocol/rpc.ts`. The current contract is version 8. The methods
are `version`, `status`, `list`, `read`, `sections`, `chunk`, `search`, `truncate`,
`getSettings`, `setSettings`, `resetSettings` and `updateSessionScope`, plus the coalesced
`changed` event and the `settingsChanged` event. `version` returns the installed
package version from the server, so the Desktop About row never imports
`package.json` or a generated version module. A list entry carries an opaque
`key` and a `cursor`; pass `key` to `read` and the last `cursor` to the next
`list`. `search` covers the system prompt, messages, HTTP bodies and metadata.
`truncate("current")` requires `sessionID`; `truncate("all")` removes every
session. Limits live in `gui/lib/log/limits.ts` and apply on both sides: 50/200
rows, 2 MB per preview read,
16 MB for an explicit full read, 2 s / 128 MB per search. `truncate` requires
`confirm: true`; `maintenance: false` returns `forbidden`. `read` takes `key` and
an optional `maxBytes`: omit it for the 2 MB preview, or ask for up to 16 MB for
an explicit full read. The response carries `moreAvailable` and `fullBytes` so a
viewer knows whether loading more can help. `sections` takes a `key` and returns
bounded section previews plus file paths; `chunk` takes a `key`, a chunk index and
an optional `section` index to stream an expanded section (or pretty JSON when
`section` is omitted). `status.sessionScope` carries
`{ mode, sessions, max }`. `getSettings` and `setSettings` move the complete
settings object; `setSettings` replaces it and emits `settingsChanged` with the
new settings and scope. `updateSessionScope` takes one of
`mode: "all" | "only"` or `action: "only" | "disarm" | "clear"` (the latter two
need a `sessionID`); it returns the new scope and the stored settings, because
selecting a session can turn logging on. When an arm turns the master switch on,
a `sessionScopeRestore` storage key captures the previous scope. Disarming the
last selected session then writes the master switch off first, restores that
scope and drops the marker, so the arm is fully undone. An explicit settings or
scope change removes the marker: a user decision is never reverted.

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
- A request is read only when it is opened. The TUI view starts at a 2 MB read
  cap and can request up to 16 MB with `Shift+E`; the Desktop `sections` RPC
  builds bounded previews on the server, so the Psychoscript GUI never receives
  the full record. Expanded sections and pretty JSON copies arrive as small
  `chunk` responses. Beyond 16 MB, the raw files are revealed instead. A body is
  decoded at that point; a binary or oversized body is truncated for display,
  never loaded into the list.
- A session whose shared message/system maps exceed 64 MB is read by streaming
  only the requested hashes; its content search stays on metadata and HTTP bodies
  and reports the skipped values.
- The UI keeps at most 200 rows. Lists are 50 rows per page.

`bun run bench --budget` checks the warm list, read and search ceilings against a
synthetic store. `bun run bench --size 128` runs the same checks on a larger
store.

## Analysing the store

The store is not one JSON object per request. `requests.ndjson` is the index; the
system prompt and the messages live in `systems.ndjson` and `messages.ndjson` and
are referenced by hash. The examples below are POSIX shell (Linux, macOS, WSL, or
Git Bash on Windows). On Windows, install `jq` with `winget install jqlang.jq`.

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
map once (`jq -s 'map({key: .hash, value: .message}) | from_entries' "$MSG"`) and
join in a single `jq` invocation.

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

Body blobs may be gzip/brotli, so `rg` cannot search them as text. Use the viewer,
or decompress the blob first. `jq` reads `requests.ndjson` line by line, so it
stays usable on large sessions; `rg` is faster for a first pass.

## Next

- [Configuration and safety](configuration.md) — retention, permissions and
  sensitive data.
- [Development](development.md) — build, test and release.

---

[← Back to the README](../README.md)
