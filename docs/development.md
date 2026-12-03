# Development

## Requirements

- **OpenCode 2.4.3 or newer.** The viewer uses the RPC and TUI plugin APIs added
  in 2.4. V1 plugin implementations do not run in V2.
- **Windows, macOS, and Linux.** The default store path follows the state
  directory of your OS; nothing in the plugin is POSIX-specific.
- **OpenCode Desktop** is optional; its GUI plugin API is experimental. The TUI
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
9. In Desktop, the session-header **Prompt log** button, the **Prompt log** side
   tab, the **+** menu and the palette command all open the panel; the **Prompt
   logger** settings page shows the path, size, cache, warnings and delete
   actions. The palette commands work on Home without a session. If the desktop
   GUI API is not available in your app version, the TUI panel and the store are
   unaffected.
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

## Build and test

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
- `src/settings.ts` — the stored settings, defaults, sanitization and strict
  validation.
- `src/session-scope.ts` — the per-session allowlist, its transitions and labels.
- `src/logging-indicator.ts` — the shared state and label resolver behind the TUI
  footer badge and the desktop record marks.
- `src/runtime-state.ts` — the small TTL cache behind the settings and scope
  gates, with forced refreshes for the RPC handlers.
- `src/index.ts` — the server plugin: hooks always registered and gated by the
  stored settings and session scope, the writer, the viewer RPC and the coalesced
  change event.
- `src/tui.tsx` / `src/tui-panel/` — the TUI entry, session panel, keymap and
  request view. `src/tui-status.tsx` owns the footer status badge.
- `src/gui.tsx` / `src/gui/` — the desktop panel, settings page, stateful
  session-header chip, titlebar pill and styles.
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
- `scripts/screenshots.ts` — renders the HTML previews in `docs/preview` to the
  PNGs used by the README and docs. Run `bun run screenshots`; set `CHROME_PATH`
  if Chrome or Chromium is not in a standard location.
- `test/gui-bundle.test.ts` — evaluates the published CJS with the app's shared
  module map. `test/tui-bundle.test.ts` imports the published TUI entry and runs
  its setup against a minimal context.

For local development, build once and point `plugins` at the **package root**,
not at `src`. The host resolves the package's `exports`, so the same entry serves
the server, the TUI and the desktop GUI:

```sh
bun run build       # dist/index.js, dist/tui.js, dist/gui-experimental.cjs
bun run dev:gui     # optional: rebuild the desktop bundle on every change
```

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/opencode-prompt-logger"
    }
  ]
}
```

A GUI rebuild reloads the bundle in every Desktop window. Server or TUI source
changes need `bun run build` and `opencode service restart` (or a config reload).
Pointing at `src` no longer works with the 2.4 host resolver: it expects the
package's `./server` and `./tui` exports, which only the root manifest provides.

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

### README images on npm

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

1. Bump `version` in `package.json`, commit, and push.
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
