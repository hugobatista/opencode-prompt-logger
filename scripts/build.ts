// Build the npm entrypoints into a staging directory, then swap it into
// `dist` in one rename. The running plugin service watches `dist`; deleting it
// in place would make it observe missing entrypoints for the whole build.
import solidPlugin from "@opentui/solid/bun-plugin"
import { existsSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const dist = join(root, "dist")
const staging = join(root, ".dist-build")
const previous = join(root, ".dist-old")

// A build killed between the two renames leaves the last working tree in
// `.dist-old`. Restore it before anything else, so a stale build never leaves
// the package without an entrypoint.
if (!existsSync(dist) && existsSync(previous)) renameSync(previous, dist)

rmSync(staging, { recursive: true, force: true })

const result = await Bun.build({
  entrypoints: ["src/index.ts", "src/rpc.ts", "src/rpc-client.ts", "src/tui.tsx"],
  outdir: staging,
  target: "bun",
  format: "esm",
  sourcemap: "external",
  // The host compiles Solid JSX with this transform. Without it, Bun emits a
  // jsx-dev-runtime import that has no runtime behind it inside node_modules.
  plugins: [solidPlugin],
  // The plugin SDK, the TUI runtime and the theme are host-provided.
  external: [
    "@opencode/plugin",
    "@opencode/plugin/rpc",
    "@opencode/plugin/tui",
    "@opencode/plugin/tui/context",
    "@opencode/theme",
    "@opentui/core",
    "@opentui/solid",
    "solid-js",
  ],
})

for (const log of result.logs) {
  if (log.level === "error") console.error(log.message)
}
if (!result.success) {
  console.error("bun build failed")
  process.exit(1)
}

// Run the TypeScript entry directly: `tsc` on PATH depends on node_modules/.bin
// and resolves to a .cmd shim on Windows, which spawn cannot execute.
const tsc = join(root, "node_modules", "typescript", "lib", "tsc.js")
const proc = Bun.spawnSync([process.execPath, tsc, "-p", "tsconfig.build.json", "--outDir", staging], {
  cwd: root,
  stdio: ["ignore", "inherit", "inherit"],
})
if (proc.exitCode !== 0) {
  console.error("tsc declarations failed")
  process.exit(1)
}

// Vite reads vite.config.ts, compiles the Solid JSX, and writes the single
// gui-experimental.cjs bundle into staging. The preset keeps the host modules
// external and does not empty the directory, so the Bun outputs survive.
const vite = join(root, "node_modules", "vite", "bin", "vite.js")
const gui = Bun.spawnSync([process.execPath, vite, "build"], {
  cwd: root,
  stdio: ["ignore", "inherit", "inherit"],
  env: { ...process.env, OPENCODE_PROMPT_LOGGER_DIST: staging },
})
if (gui.exitCode !== 0) {
  console.error("vite build failed")
  process.exit(1)
}

// Swap the complete staging directory in one rename. The old tree is moved
// aside first, then restored if the final rename fails, so a failed build
// leaves the last working `dist` intact.
rmSync(previous, { recursive: true, force: true })
try {
  if (existsSync(dist)) renameSync(dist, previous)
  renameSync(staging, dist)
} catch (error) {
  if (!existsSync(dist) && existsSync(previous)) renameSync(previous, dist)
  console.error(`could not replace dist: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
rmSync(previous, { recursive: true, force: true })

console.log("built dist/index.js + dist/rpc.js + dist/rpc-client.js + dist/tui.js + dist/gui-experimental.cjs + declarations")
