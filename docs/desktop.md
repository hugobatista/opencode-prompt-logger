# Desktop GUI and trust

OpenCode Desktop 2.6 loads the GUI from the folder containing `plugin.toml`.
This package exposes that folder through the fixed `./gui-experimental` export:

```json
{
  "exports": {
    "./gui-experimental": "./gui/plugin.toml"
  },
  "files": ["dist", "gui"]
}
```

There is no bundler step for the GUI. `gui/` contains zero-build TypeScript,
`plugin.toml`, local assets and the pure shared kernel. The server, TUI, RPC and
stored data remain normal host modules and are published from `dist/`.

## Layout

```text
gui/
  plugin.toml          # id, version, contract 1.21, entry init.ts, server-write
  init.ts              # plugin.defineWindow contributions
  api.ts               # Server.RpcAsync / Server.OnEvent client
  panel.ts             # Prompt log side panel
  settings.ts          # Prompt logger settings page and sync
  sections.ts          # request sections rendered with ui.* nodes
  logging.ts           # shared logging-status monitor for header/titlebar
  env.ts               # typed host services and render-version helper
  icons/*.svg          # record, record-on, record-paused, record-off
  lib/                 # pure kernel shared with TUI and server
  tsconfig.json        # extends @opencode/plugin/gui-experimental/tsconfig.json
server/                # plugin entry, hooks, store, debug, runtime state
tui/                   # TUI entry, panel, status and detail view
protocol/              # Rpc.define bindings, typed RPC/debug clients, version
```

`gui/lib/` is the single source for pure logic shared by all surfaces: formatting
and request sections, limits, sanitization, settings validation, session scope,
logging indicator labels, RPC parameter clamps, pure RPC contracts and the
session-toggle helper. It imports only files inside `gui/lib/`. Server, TUI and
`protocol/` import it with relative paths. The purity rule is enforced by
`bun run check:package`.

The pure RPC contracts live in `gui/lib/contracts.ts` and
`gui/lib/debug-contracts.ts`. Host-bound `Rpc.define(...)` calls live in
`protocol/rpc.ts` and `protocol/debug-rpc.ts`; the GUI cannot import those
because `@opencode/plugin/rpc` is not available inside the Psychoscript sandbox.
The GUI calls the server through `Server.RpcAsync` and follows events through
`Server.OnEvent`.

## Capabilities and the trust prompt

`gui/plugin.toml` requests only:

| Capability | Grants | Why it is needed |
| --- | --- | --- |
| `server-write` | Mutating OpenCode server requests, including `Server.RpcAsync` | Settings save/reset, session-scope changes, log deletion, debug clear and the viewer's read/snapshot RPC calls |

Before the GUI first runs, OpenCode Desktop shows a trust prompt with the plugin
folder's provenance (including remote/plugin source information) and every
requested capability. Approval is tied to the SHA-256 hash of the files in the
`gui/` folder: changing any GUI file asks again. Declare no capability that the
plugin does not use.

To turn the GUI off or reload it, open **Settings → Extensions → Plugins** and
use the plugin switch or **Reload**. To remove the package, use
`opencode plugin remove opencode-prompt-logger` or remove its `opencode.json(c)`
entry; restart the background service if you changed the package's `exports`.
Server and TUI parts can still be configured in `opencode.json(c)`
independently.

## Local sidecar, remote servers and the Web

OpenCode 2.6.7+ serves the GUI from the active server: Desktop reads local-path
plugins from its local sidecar and server-delivered plugins from the active
remote `opencode serve` server, and OpenCode Web loads the page server's copy.
On 2.6.0 to 2.6.6 only the local sidecar loads the GUI. The GUI talks to its
origin server through the RPC bridge; paths shown in the UI are server-side
paths.

Server-delivered plugins are confined to their originating server: trust,
settings, RPC/HTTP requests, sessions/servers/tabs and events stay on that
server. The GUI subscribes without a `{ server: "*" }` filter (the 2.6.7 host
rejects wildcard subscriptions for server-delivered plugins) and filters
`event.serverId`. A plugin from the hub/page server stays mounted while another
server's session is active, but it is confined to the hub
(`Sessions.Routed()` and `Servers.Current()` are `null`) and cannot read or
observe the other server; install the plugin on each server for its sessions.
Cross-server live data is not supported in 2.6.7 (`anomalyco/opencode#74029`).
Local-path plugins configured in Desktop's local `opencode.json(c)` are not
server-scoped.

After installing or upgrading a package whose `exports` or GUI target changed
(especially 0.3.0 CJS → `gui/plugin.toml`), restart the OpenCode background
service (`opencode service restart`, or stop and start the service/app), not only
the Desktop window. The running service caches `package.json` entrypoints at
startup. Stale-cache logs show `Unsupported ./gui-experimental target` or
`ignoring invalid ./gui-experimental export` pointing at the old
`dist/gui-experimental.cjs`.

## Behaviour and differences from the legacy GUI

The 0.4.0 GUI keeps the panel, settings page, commands, session-header button,
titlebar pill, menu item, search, live updates, detail sections, copy/reveal
actions, debug section, maintenance actions and About version row. It is built
from native `ui.*` nodes and semantic theme tokens, so it follows the host theme
in light and dark mode without custom CSS.

- **List:** `ui.virtualList` builds only visible rows inside a focusable
  `ui.listbox` of `ui.option` rows. Arrow keys/Home/End move between focused rows
  and native wheel or scrollbar scrolling moves through the list. PageUp/PageDown
  move the virtual list's target row in pages; `Escape` closes an open request.
  The exact pixel scroll increments of the legacy DOM panel are not reproduced.
- **Detail:** sections arrive as bounded previews from the server `sections` RPC
  and are rendered with `ui.*` nodes in a native scrolling frame. JSON previews
  use the host code highlighter up to 64 KiB and plain monospace text above that;
  key/value and plain sections are sanitized monospace text. Show less/Show more
  pulls 64 KiB `chunk` responses on demand, up to 4 chunks per section; the GUI
  never receives the full raw record. Sticky section bars from the legacy DOM
  layout are not present on contract 1.21.
- **Settings:** the server remains the single source of truth. The page uses
  optimistic local state, a short debounced save queue, echo suppression, a
  refresh after pending saves, per-server state and a reconnect reload. It reads
  the installed version through the `version` RPC, never from `package.json`.
- **Debug:** info/clear use `prompt-logger.debug` through the RPC bridge; the
  debug log still never contains prompt content or credentials.
- **Icons and tokens:** icons are ordinary `gui/icons/*.svg` files using
  `currentColor`; the header and titlebar choose `record-on`, `record-paused` or
  `record-off` based on the shared logging resolver. No CSS files or DOM
  selectors exist in the GUI folder.

The Desktop screenshots in `docs/` are illustrative UI previews of the data
layout; the native 2.6 rendering uses the host's current controls and spacing.

## Local development

Point Desktop at the GUI folder while editing (`--plugin-hot` reloads it in
place) after building the server/TUI entries:

```sh
bun run build
opencode-desktop --plugin-dir gui --plugin-hot
```

`opencode plugin check` validates the package metadata, and
`opencode-desktop --plugin-index` prints every resolved entrypoint and state.
Keeping `package.json` and `gui/plugin.toml` versions equal is enforced by
`bun run check:package`.
