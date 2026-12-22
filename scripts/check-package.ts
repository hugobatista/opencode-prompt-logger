/**
 * Package smoke check, run after `bun run build`.
 *
 * Verifies the published exports, the zero-build Psychoscript GUI folder, the
 * shared pure kernel and the capability documentation in the README.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"

const root = join(import.meta.dir, "..")
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version?: string
  exports?: Record<string, unknown>
  files?: string[]
}
const manifestPath = join(root, "gui", "plugin.toml")

function fail(message: string): never {
  console.error(`check:package FAIL ${message}`)
  process.exit(1)
}

function fileOf(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry
  if (entry !== null && typeof entry === "object") {
    const record = entry as Record<string, unknown>
    for (const key of ["import", "default", "types"]) {
      const value = record[key]
      if (typeof value === "string") return value
    }
  }
  return undefined
}

function walk(dir: string, files: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".") || name === "node_modules" || name === "target") continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, files)
    else files.push(path)
  }
  return files
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")
}

if (!existsSync(manifestPath)) fail("missing gui/plugin.toml")
if (pkg.exports?.["./gui-experimental"] !== "./gui/plugin.toml") {
  fail("exports[./gui-experimental] must point at ./gui/plugin.toml")
}

for (const [name, entry] of Object.entries(pkg.exports ?? {})) {
  const file = fileOf(entry)
  if (file === undefined) fail(`export ${name} has no file`)
  if (!existsSync(join(root, file))) fail(`export ${name} points at missing ${file}`)
}

for (const file of [
  "dist/index.js",
  "dist/index.d.ts",
  "dist/rpc.js",
  "dist/rpc.d.ts",
  "dist/rpc-client.js",
  "dist/rpc-client.d.ts",
  "dist/tui.js",
  "dist/tui.d.ts",
  "dist/gui/lib/contracts.d.ts",
]) {
  if (!existsSync(join(root, file))) fail(`missing ${file}`)
}
if (existsSync(join(root, "dist", "gui-experimental.cjs"))) {
  fail("legacy dist/gui-experimental.cjs is still present")
}

for (const required of ["gui", "dist"]) {
  if (!pkg.files?.includes(required)) fail(`files must include ${required}`)
}
for (const entry of pkg.files ?? []) {
  if (!existsSync(join(root, entry))) fail(`files entry is missing: ${entry}`)
}

const manifest = readFileSync(manifestPath, "utf8")
function field(name: string): string | undefined {
  const match = manifest.match(new RegExp(`^\\s*${name}\\s*=\\s*"([^"]*)"`, "m"))
  return match?.[1]
}
const id = field("id")
const version = field("version")
const contract = field("contract")
const entry = field("entry")
if (id === undefined || !/^[a-z][a-z0-9-]{0,63}$/.test(id)) fail("invalid plugin.toml id")
if (version !== pkg.version) fail(`plugin.toml version ${version ?? "(missing)"} != package.json ${pkg.version}`)
if (contract === undefined || !/^\d+\.\d+$/.test(contract)) fail("invalid plugin.toml contract")
if (entry === undefined || !/\.(?:ts|tsx)$/.test(entry)) fail("plugin.toml entry must be a zero-build .ts or .tsx module")
if (!existsSync(join(root, "gui", entry))) fail(`plugin.toml entry gui/${entry} is missing`)

const capabilitiesBlock = manifest.match(/^\s*capabilities\s*=\s*\[([^\]]*)\]/m)?.[1] ?? ""
const capabilities = [...capabilitiesBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1] as string)
const allowedCapabilities = new Set([
  "process",
  "network",
  "workspace-write",
  "terminal",
  "server-write",
  "servers",
  "secrets",
  "embeds",
  "windows",
  "microphone",
  "clipboard-read",
  "power",
])
for (const capability of capabilities) {
  if (!allowedCapabilities.has(capability)) fail(`unknown capability: ${capability}`)
}
const guiFiles = walk(join(root, "gui"))
const guiSources = guiFiles.filter((path) => /\.(?:ts|tsx|js|jsx)$/.test(path))
const guiText = guiSources.map((path) => stripComments(readFileSync(path, "utf8"))).join("\n")
if (/\bRpcAsync\s*\(/.test(guiText) && !capabilities.includes("server-write")) {
  fail("GUI calls Server.RpcAsync without the server-write capability")
}
const readme = existsSync(join(root, "README.md")) ? readFileSync(join(root, "README.md"), "utf8") : ""
for (const capability of capabilities) {
  if (!readme.includes(capability)) fail(`README.md does not document capability ${capability}`)
}

if (!existsSync(join(root, "gui", "tsconfig.json"))) fail("missing gui/tsconfig.json")
const guiTsconfig = JSON.parse(readFileSync(join(root, "gui", "tsconfig.json"), "utf8")) as { extends?: string }
if (guiTsconfig.extends !== "@opencode/plugin/gui-experimental/tsconfig.json") {
  fail("gui/tsconfig.json must extend @opencode/plugin/gui-experimental/tsconfig.json")
}

const guiRoot = resolve(root, "gui")
const libRoot = resolve(root, "gui", "lib")
const allowedHostModules = new Set(["@opencode/plugin", "@opencode/ui"])
const sourceSpecifier = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/g
const domPatterns: Array<[string, RegExp]> = [
  ["document API", /\bdocument\s*\./],
  ["window API", /\bwindow\s*\./],
  ["HTMLElement", /\bHTMLElement\b|\bHTMLDivElement\b/],
  ["DOM events", /\b(?:KeyboardEvent|MouseEvent|PointerEvent|WheelEvent|PopStateEvent)\b/],
  ["querySelector", /\bquerySelector(?:All)?\b/],
  ["getElementById", /\bgetElementById\b/],
  ["addEventListener", /\baddEventListener\b|\bremoveEventListener\b/],
  ["animation frame", /\brequestAnimationFrame\b/],
  ["DOM observer", /\b(?:Resize|Mutation|Intersection)Observer\b/],
  ["computed style", /\bgetComputedStyle\b/],
  ["browser storage", /\b(?:localStorage|sessionStorage|indexedDB)\b/],
  ["fetch/WebSocket", /\bfetch\s*\(|\bnew\s+WebSocket\b|\bXMLHttpRequest\b/],
  ["Node/Bun APIs", /\bprocess\s*\.|\bBuffer\b|\b__dirname\b|\b__filename\b/],
]

for (const path of guiFiles) {
  const short = relative(root, path).split(sep).join("/")
  if (/\.(?:css|scss|sass|less|cjs)$/.test(path)) fail(`legacy GUI artefact in gui folder: ${short}`)
  if (!/\.(?:ts|tsx|js|jsx|json|toml|svg)$/.test(path)) fail(`unexpected file type in gui folder: ${short}`)
  if (!/\.(?:ts|tsx|js|jsx)$/.test(path)) continue
  const source = stripComments(readFileSync(path, "utf8"))
  if (/\bserver\s*:\s*["']\*["']|\ballServers\s*:\s*true\b/.test(source)) {
    fail(`${short} uses server: "*" or allServers; omit the filter (a server-delivered plugin is pinned to its origin) and filter event.serverId`)
  }
  const inLib = path === libRoot || path.startsWith(`${libRoot}${sep}`)
  for (const match of source.matchAll(sourceSpecifier)) {
    const specifier = match[1] as string
    if (specifier.includes("?")) fail(`${short} imports a bundler asset: ${specifier}`)
    if (specifier.startsWith(".")) {
      const base = resolve(dirname(path), specifier)
      const insideGui = base === guiRoot || base.startsWith(`${guiRoot}${sep}`)
      if (!insideGui) fail(`${short} imports outside gui/: ${specifier}`)
      if (inLib && !(base === libRoot || base.startsWith(`${libRoot}${sep}`))) {
        fail(`${short} (pure gui/lib) imports outside gui/lib: ${specifier}`)
      }
      const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, join(base, "index.ts")]
      if (!candidates.some((candidate) => existsSync(candidate))) fail(`${short} imports missing module: ${specifier}`)
      continue
    }
    if (inLib) fail(`${short} (pure gui/lib) has a non-relative import: ${specifier}`)
    if (!allowedHostModules.has(specifier)) fail(`${short} imports forbidden module: ${specifier}`)
  }
  for (const [label, pattern] of domPatterns) {
    if (pattern.test(source)) fail(`${short} uses forbidden ${label}`)
  }
  if (inLib) {
    if (/\b(?:task|setTimeout|setInterval|clearTimeout|clearInterval)\b/.test(source)) {
      fail(`${short} (pure gui/lib) uses a host runtime or timer global`)
    }
  }
}

for (const path of guiFiles) {
  if (!path.endsWith(".svg")) continue
  const short = relative(root, path).split(sep).join("/")
  const svg = readFileSync(path, "utf8")
  if (!/<svg[\s>]/.test(svg) || !/\bviewBox=|\bwidth=/.test(svg)) fail(`invalid SVG icon: ${short}`)
  if (/<script\b|\bon\w+\s*=|<foreignObject\b/i.test(svg)) fail(`unsafe content in SVG icon: ${short}`)
}
for (const path of guiFiles.filter((file) => file.includes(`${sep}locales${sep}`))) {
  const short = relative(root, path).split(sep).join("/")
  if (!path.endsWith(".json")) fail(`locale must be JSON: ${short}`)
  const catalog = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
  for (const [key, value] of Object.entries(catalog)) {
    if (typeof value !== "string") fail(`locale ${short} value for ${key} is not a string`)
  }
}

console.log(
  `check:package ok · ${Object.keys(pkg.exports ?? {}).length} exports · ${guiSources.length} GUI modules · capabilities ${capabilities.join(", ") || "none"}`,
)
