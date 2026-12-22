# Development

## Requirements

- **OpenCode 2.6.0 or newer.** The Desktop GUI targets contract `1.21` in the
  2.6 zero-build Psychoscript runtime; the server and TUI use the RPC and TUI
  plugin APIs. The last legacy release is `opencode-prompt-logger@0.3.0` for
  OpenCode `<2.6`.
- **Windows, macOS, and Linux.** The default store path follows the state
  directory of your OS; nothing in the plugin is POSIX-specific.
- **OpenCode Desktop 2.6+** is optional; its GUI plugin API is experimental
  (local-path plugins load from the local sidecar; OpenCode 2.6.7+ also loads
  server-delivered plugins from the active remote server and in Web). The TUI
  panel works without it.
- Nothing else at runtime. [Bun](https://bun.sh) is needed to develop the plugin,
  not to use it. `jq` is only needed for the analysis examples.

## Verify

After configuring a fresh install, restart OpenCode and check:

1. `opencode plugin list` includes `prompt-logger`.
2. Send one prompt to the agent.
3. With `$ROOT` set as in [Monitor](configuration.md#monitor), a session directory
   appears under `$ROOT/sessions`; `tail -1 "$ROOT"/sessions/*/requests.ndjson | jq .type`
   prints `assembled`, and the same file has a linked `http` line when HTTP
   capture is enabled.
4. With HTTP bodies off (the default), no `type: "http"` line appears and the list
   row has no body marker; the request detail says that body logging is disabled.
   Enable **Log HTTP bodies** in the settings page to see both.
5. Turn off **Log model requests**; no new session directory or line appears
   after another prompt, and `opencode plugin list` still lists the plugin.
6. Lower the retention budget or session count in the settings page; old session
   directories disappear on the next prune (shortly after startup, then hourly).
7. From TUI **Home**, open the command palette and run **Prompt logger settings**:
   the global page opens with the settings dialog, so logging can be enabled
   before a session exists. `Esc` returns Home.
8. In a session, `/prompt-log` opens the panel, lists the requests and opens one;
   `Esc` closes it. Press `e` on a long section to expand it; press `Shift+E` when
   the request itself is truncated at 2 MB. The settings dialog (`c`) edits the
   stored settings; **Reset** restores the built-in defaults.
9. In Desktop 2.6+, approve the trust prompt for `server-write`; the
   session-header **Prompt log** button, the **Prompt log** side tab, the **+**
   menu and the palette command all open the panel; the **Prompt logger**
   settings page shows the path, size, cache, warnings, debug and delete
   actions, and About uses the server version RPC. The palette commands work on
   Home without a session. If the Desktop GUI is not available, the TUI panel
   and the store are unaffected. On OpenCode 2.6.7+, also verify the GUI when
   served by a remote server or OpenCode Web: it must load without a wildcard
   event error and stay scoped to its origin server.
10. On POSIX, `stat -c '%a %n' "$ROOT" "$ROOT/sessions"` reports `700`, and a
    session's `.ndjson` files report `600`.

### Desktop panel missing

The Desktop app loads local-path GUI plugins from the local sidecar (and, on
OpenCode 2.6.7+, server-delivered GUI plugins from the active server), and
OpenCode's background service caches `package.json` entrypoints at startup.
After changing the
package path, updating `exports`, or upgrading from the legacy CJS GUI to
`gui/plugin.toml`, a config reload or Desktop window restart is not enough.
Restart the service, then the app:

```sh
opencode service restart
opencode plugin check
opencode-desktop --plugin-index
```

Stale-cache logs show `Unsupported ./gui-experimental target` or
`ignoring invalid ./gui-experimental export` pointing at the old
`dist/gui-experimental.cjs`. In Desktop, check **Settings → Extensions →
Plugins** that `prompt-logger` is listed and its GUI switch is on. For local GUI
work, run `opencode-desktop --plugin-dir gui --plugin-hot`; the host loads
`gui/plugin.toml` directly and reloads edited GUI files in place. Since
`gui/` is hashed for trust, changes can trigger the approval prompt again.

## Build and test

```sh
bun install
bun run typecheck   # root (server/TUI/protocol) and gui/ Psychoscript programs
bun test            # unit, integration and TUI bundle tests
bun run build       # dist server/TUI/RPC bundles and declarations
bun run check:package
bun run check:tarball
bun run bench       # performance harness; add --budget to enforce ceilings
bun run demo        # generate a synthetic store for manual QA
```

- `server/core.ts` — hook event types and the default disk budget re-export.
- `server/log/body.ts` — lossless request-body capture: raw bytes, compression
  detection, SHA-256, bounded decompression, UTF-8 text or base64.
- `server/log/v2.ts` — the per-session store: deduplicating writer, request cache,
  reconstructed reads, body blobs, bounded caches and retention.
- `server/log/paths.ts` — the default store root, path resolution, permissions and
  the warnings the UI shows.
- `server/log/errors.ts` — the shared error type.
- `server/runtime-state.ts` — the small TTL cache behind the settings and scope
  gates, with forced refreshes for the RPC handlers.
- `server/index.ts` — the server plugin: hooks always registered and gated by the
  stored settings and session scope, the writer, the viewer RPC (including the
  `version` method) and the coalesced change event.
- `server/debug.ts` — owner-only debug log file writer and rotation.
- `protocol/rpc.ts` and `protocol/debug-rpc.ts` — host-bound `Rpc.define(...)`
  bindings for the pure contracts in `gui/lib/contracts.ts` and
  `gui/lib/debug-contracts.ts`.
- `protocol/rpc-client.ts` and `protocol/debug-client.ts` — the typed client
  wrappers used by the TUI and compatibility consumers; they import the pure
  kernel relatively.
- `protocol/version.ts` — the installed package version for the server RPC and
  TUI About display; the Desktop GUI reads it over RPC and never imports it.
- `tui/index.tsx`, `tui/panel/`, `tui/status.tsx`, `tui/detail-lines.ts` — the TUI
  entry, session panel, keymap, request view, footer badge and detail helpers.
- `gui/plugin.toml` and `gui/init.ts` — the zero-build Psychoscript manifest and
  window entry (commands, panel, menu, titlebar, slot and settings page).
- `gui/panel.ts`, `gui/settings.ts`, `gui/sections.ts`, `gui/api.ts`,
  `gui/logging.ts`, `gui/env.ts` — the Desktop panel, settings sync, section
  renderer, RPC bridge, logging-status monitor and service helper.
- `gui/icons/` — the four currentColor SVG record icons; there is no CSS file.
- `gui/lib/` — the **single pure kernel** shared by GUI, TUI, server and
  protocol: `log/limits.ts`, `log/sanitize.ts`, `log/types.ts`,
  `logging-indicator.ts`, `session-scope.ts`, `session-scope-client.ts`,
  `settings.ts`, `ui-support.ts`, `view-model.ts`, `rpc-params.ts`, `contracts.ts`
  and `debug-contracts.ts`. It imports only files inside `gui/lib/`; the purity
  rule is enforced by `scripts/check-package.ts`. It lives inside the manifest
  folder because OpenCode 2.6 Desktop can import only files inside the folder
  that contains `plugin.toml`.
- `scripts/build.ts` — Bun builds the four public entries into `.dist-build`,
  TypeScript emits declarations with the repository root as `rootDir`, and the
  build relocates declarations back to the stable `dist/` names while rewriting
  their relative imports to `dist/gui/lib`. The complete tree is swapped into
  `dist` in one rename; a failed build leaves the previous `dist` intact and a
  `.dist-old` from an interrupted swap is restored on the next run. Only the
  legacy Vite GUI build was removed.
- `scripts/check-package.ts` — every export resolves, `gui/plugin.toml` matches
  `package.json`, the GUI entry/capabilities, `gui/tsconfig.json`, SVG/locale
  rules, pure-kernel imports, forbidden DOM/Node/Bun APIs and README capability
  documentation are checked. `scripts/check-tarball.ts` checks the published
  `dist/` and `gui/` files.
- `scripts/screenshots.ts` — renders the illustrative HTML previews in
  `docs/preview` to the PNGs used by the README and docs. Run
  `bun run screenshots`; set `CHROME_PATH` if Chrome or Chromium is not in a
  standard location.
- `test/tui-bundle.test.ts` — imports the published TUI entry and runs its setup
  against a minimal context. `test/dist-exports.test.ts` imports the built
  server, RPC and RPC-client entries. `test/host-resolve.test.ts` resolves the
  server, TUI, RPC and Psychoscript `gui/plugin.toml` entries exactly as the host
  does.

For local development, build the server/TUI entries and either point the host at
the package root or launch Desktop directly on the GUI folder:

```sh
bun run build       # dist/index.js, dist/rpc.js, dist/rpc-client.js, dist/tui.js
opencode-desktop --plugin-dir gui --plugin-hot
```

Pointing `plugins` at the **package root** resolves the package's `exports`, so
the same package serves the server, TUI and GUI:

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/opencode-prompt-logger"
    }
  ]
}
```

The GUI is source-only and reloads in place with `--plugin-hot` (or when the
Desktop reloads the folder). Server or TUI source changes need `bun run build`
and `opencode service restart` (or a config reload). After upgrading from the
legacy release, restart the background service so it re-resolves
`./gui-experimental` to `gui/plugin.toml`. `package.json` and `gui/plugin.toml`
versions must stay equal; `check:package` fails on drift.

## README images on npm

The README uses relative `docs/...` paths. npm rewrites them against the
repository in `package.json` (`repository.url`) to
`https://raw.githubusercontent.com/<owner>/<repo>/HEAD/<path>`, so the same
Markdown renders on GitHub and on the npm package page. `docs/` does not need to
be in the published tarball; `opencode-peak-badge` uses the same setup.

Keep these constraints in mind:

- The repository must stay public and the default branch must keep the images at
  the same paths. npm resolves against `HEAD`, not the release tag.
- `npm publish` is what updates the README on the package page. Editing the
  README without publishing leaves the current page unchanged.
- Documentation links in the README are absolute GitHub URLs, so they do not
  depend on npm's link rewriting.
- After publishing, open the npm page and check the hero, the gallery and the
  documentation links.
- If an image ever fails to load on npm, switch that image to an absolute
  `https://raw.githubusercontent.com/hugobatista/opencode-prompt-logger/main/docs/...`
  URL. Keep the relative path for GitHub and local previews.

## Releasing

Run the [pre-release checklist](../CONTRIBUTING.md#pre-release-checklist) before
publishing.

The first version is published by hand, because npm trusted publishing can only be
configured for a package that already exists:

```sh
npm login
npm publish --access public
```

Then configure the trusted publisher at npmjs.com: package
`opencode-prompt-logger`, repository `hugobatista/opencode-prompt-logger`,
workflow `npm.yml`. Allow the `npm publish` action explicitly — trusted publisher
configurations created after 2026-09-03 default to `npm stage publish` only.

After that, every release is automatic:

1. Bump `version` in both `package.json` and `gui/plugin.toml`, commit, and push.
2. Run `gh workflow run create_draft_release.yml`. It builds `dist/`, pushes a
   `release/vX.Y.Z` branch, and creates a **draft** GitHub release with the build
   assets.
3. Review the draft and publish it. Publishing creates the tag `vX.Y.Z` and
   triggers `npm.yml`, which publishes to npm with provenance over OIDC.

`npm.yml` skips a version that is already on npm, so publishing the release for a
version you published by hand is safe: the workflow reports a skip instead of
failing. Tags come from published releases, and the version badge in the README
reads them; pushing a tag on its own triggers nothing.

## Contributing

Read [CONTRIBUTING.md](../CONTRIBUTING.md) before opening a pull request. Keep
changes small and focused, and include the validation commands above in the PR.

---

[← Back to the README](../README.md)
