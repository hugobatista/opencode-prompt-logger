// Build the npm entrypoints into a staging directory, then swap it into
// `dist` in one rename. The running plugin service watches `dist`; deleting it
// in place would make it observe missing entrypoints for the whole build.
import solidPlugin from "@opentui/solid/bun-plugin"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"

const root = join(import.meta.dir, "..")
const dist = join(root, "dist")
const staging = join(root, ".dist-build")
const previous = join(root, ".dist-old")

// A build killed between the two renames leaves the last working tree in
// `.dist-old`. Restore it before anything else, so a stale build never leaves
// the package without an entrypoint.
if (!existsSync(dist) && existsSync(previous)) renameSync(previous, dist)

rmSync(staging, { recursive: true, force: true })

// Build each public entrypoint separately: the source folders no longer mirror
// the flat dist output names, and `naming.entry` keeps
// dist/index.js, dist/rpc.js, dist/rpc-client.js and dist/tui.js stable.
const entries: ReadonlyArray<readonly [string, string]> = [
  ["server/index.ts", "index.js"],
  ["protocol/rpc.ts", "rpc.js"],
  ["protocol/rpc-client.ts", "rpc-client.js"],
  ["tui/index.tsx", "tui.js"],
]
for (const [entry, output] of entries) {
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: staging,
    naming: { entry: output },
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
    console.error(`bun build failed for ${entry}`)
    process.exit(1)
  }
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

function walkDeclarations(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) walkDeclarations(path, files)
    else if (path.endsWith(".d.ts")) files.push(path)
  }
  return files
}

/**
 * Keep the public declaration layout stable while the sources live in
 * `server/`, `tui/`, `protocol/` and the shared kernel lives in `gui/lib/`.
 *
 * - `server/*` declarations move to the root (`index.d.ts`, `log/*.d.ts`, ...).
 * - `protocol/*` declarations move to the root (`rpc.d.ts`, `rpc-client.d.ts`,
 *   `debug-rpc.d.ts`, `debug-client.d.ts`, `version.d.ts`).
 * - `tui/index.d.ts` becomes `tui.d.ts`; `tui/status.d.ts` and
 *   `tui/detail-lines.d.ts` keep their historical names, and `tui/panel/`
 *   becomes `tui-panel/`.
 * - `gui/lib/*` declarations stay under `gui/lib/`.
 *
 * Relative imports are recomputed against the new locations, so the package
 * types remain self-contained and the public export paths do not change.
 */
function relocateDeclarations(): void {
  const relocated = new Map<string, string>()
  const newRelative = (original: string): string => {
    const parts = original.split(sep)
    if (parts[0] === "server") return parts.slice(1).join(sep)
    if (parts[0] === "protocol") return parts.slice(1).join(sep)
    if (parts[0] === "tui") {
      const rest = parts.slice(1)
      if (rest.length === 1 && rest[0] === "index.d.ts") return "tui.d.ts"
      if (rest.length === 1 && rest[0] === "status.d.ts") return "tui-status.d.ts"
      if (rest.length === 1 && rest[0] === "detail-lines.d.ts") return "detail-lines.d.ts"
      if (rest[0] === "panel") return join("tui-panel", ...rest.slice(1))
    }
    return original
  }

  const declarations = walkDeclarations(staging)
  for (const file of declarations) {
    const rel = relative(staging, file)
    if (rel.startsWith(`server${sep}`) || rel.startsWith(`protocol${sep}`) || rel.startsWith(`tui${sep}`)) {
      relocated.set(file, join(staging, newRelative(rel)))
    }
  }

  const resolveDeclaration = (from: string, specifier: string): string | undefined => {
    const base = join(dirname(from), specifier)
    const candidates = [`${base}.d.ts`, join(base, "index.d.ts")]
    return candidates.find((candidate) => existsSync(candidate))
  }

  const rewritten = new Map<string, string>()
  for (const [oldPath, newPath] of relocated) {
    const source = readFileSync(oldPath, "utf8")
    const updated = source.replace(
      /((?:from\s+|import\s*\(\s*)["'])(\.[^"']*)(["'])/g,
      (match, prefix: string, specifier: string, quote: string) => {
        const target = resolveDeclaration(oldPath, specifier)
        if (target === undefined) return match
        const finalTarget = relocated.get(target) ?? target
        let next = relative(dirname(newPath), finalTarget).split(sep).join("/")
        if (next.endsWith(".d.ts")) next = next.slice(0, -".d.ts".length)
        if (next.endsWith("/index")) next = next.slice(0, -"/index".length)
        if (!next.startsWith(".")) next = `./${next}`
        return `${prefix}${next}${quote}`
      },
    )
    rewritten.set(newPath, updated)
  }

  for (const [newPath, content] of rewritten) {
    mkdirSync(dirname(newPath), { recursive: true })
    writeFileSync(newPath, content)
  }
  for (const dir of ["server", "protocol", "tui"]) {
    rmSync(join(staging, dir), { recursive: true, force: true })
  }
}

relocateDeclarations()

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

console.log("built dist/index.js + dist/rpc.js + dist/rpc-client.js + dist/tui.js + declarations")
