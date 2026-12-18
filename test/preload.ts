import { mock } from "bun:test"
import * as clientSolid from "solid-js/dist/solid.js"

/**
 * Test-only preload.
 *
 * Bun resolves the bare `solid-js` specifier to `dist/server.js`, where signals
 * do not track and render effects run once. The TUI host resolves the client
 * build, so every module loaded by the tests must share that one instance.
 */
mock.module("solid-js", () => clientSolid)
