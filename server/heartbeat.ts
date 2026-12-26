import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
/** Minimal plugin `setup` context used by the heartbeat writer. */
export type HeartbeatCtx = {
  app?: { version?: string }
  location?: {
    directory?: string
    project?: { id?: string; canonical?: string }
  }
  storage: {
    get: (key: string) => Promise<unknown>
    set: (key: string, value: unknown) => Promise<void>
    remove: (key: string) => Promise<void>
  }
  plugin: { list: () => Promise<{ data?: Array<Record<string, unknown>> }> }
  agent: { list: () => Array<{ id: string }> }
  model: { list: () => Array<Record<string, unknown>> }
  tool: { list: () => Array<{ id: string }> }
  session: Record<string, unknown>
}
import { createRequire } from "node:module"
import {
  boundModelFromOpencodeJsonc,
  configResolvedHash,
  loadMergedConfigViaCli,
  modelLimitsForBound,
} from "./config-hash"

const require = createRequire(import.meta.url)

const HEARTBEAT_KEY = "__greenscape_heartbeat_probe__"
const MIN_REFRESH_MS = 30_000
const KEEPALIVE_MS = 120_000

export type ProbeCell = {
  value: boolean
  at: string | null
  evidence?: string
}

export type HeartbeatDocument = {
  schema_version: 1
  written_at: string
  app_version: string
  plugin_sdk_version: string
  opentui_version: string
  location?: {
    directory: string
    project_id?: string
    canonical?: string
  }
  plugins: Array<{ id: string; source: string | null }>
  agents: string[]
  model_limits: Record<string, { context: number; input: number; output: number }>
  probes: Record<string, ProbeCell>
  config_resolved_hash: string
  debug_config?: Record<string, unknown>
}

type GreenscapeManifest = {
  sdk_version?: string
  opentui_floor?: string
  expected_config_hash?: string
  required_agents?: string[]
  ignored_config_keys?: string[]
  prompt_logger?: { package?: string; plugin_id?: string }
}

function utcNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z")
}

/** Stable JSON for hashing (match estate ``canonical_json``). */
export function stableJson(obj: unknown): string {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj)
  if (Array.isArray(obj)) return `[${obj.map((v) => stableJson(v)).join(",")}]`
  const record = obj as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(record[k])}`).join(",")}}`
}

export function greenscapeStateDir(workspaceDirectory: string | undefined): string | null {
  if (workspaceDirectory === undefined || workspaceDirectory === "") return null
  const manifestPath = join(workspaceDirectory, ".greenscape", "manifest.json")
  if (!existsSync(manifestPath)) return null
  return join(workspaceDirectory, ".greenscape", "state")
}

export function loadGreenscapeManifest(workspaceDirectory: string): GreenscapeManifest | null {
  const path = join(workspaceDirectory, ".greenscape", "manifest.json")
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, "utf8")) as GreenscapeManifest
  } catch {
    return null
  }
}

export function formatPluginSource(source: unknown): string | null {
  if (source === null || source === undefined) return null
  if (typeof source === "string") return source
  if (typeof source !== "object") return String(source)
  const row = source as Record<string, unknown>
  const type = row.type
  if (type === "package") {
    const target = typeof row.target === "string" ? row.target : "package"
    const version = typeof row.version === "string" ? row.version : undefined
    if (version && target.endsWith(`@${version}`)) return target
    return version ? `${target}@${version}` : target
  }
  if (type === "local" && typeof row.path === "string") return row.path
  if (type === "builtin") return "builtin"
  if (type === "sdk") return "sdk"
  return JSON.stringify(source)
}

function resolvePluginId(liveId: string, source: string | null, manifest: GreenscapeManifest | null): string {
  const pkg = source ?? ""
  const pl = manifest?.prompt_logger
  if (pl?.plugin_id && (pkg.includes("opencode-prompt-logger") || liveId === "prompt-logger")) {
    return pl.plugin_id
  }
  if (pkg.includes("cc-safety-net") || liveId.includes("cc-safety")) return "greenscape.cc-safety-net"
  if (pkg.includes("opencode-dcp") || liveId === "dcp") return "dcp"
  if (pkg.includes("greenscape-gate") || liveId.includes("submit")) return "greenscape.submit"
  if (pkg.includes("plan-readonly")) return "greenscape.plan-readonly"
  if (pkg.includes("greenscape-resident") || liveId.includes("resident")) return "greenscape.resident"
  return liveId
}

function probeTrue(evidence: string): ProbeCell {
  return { value: true, at: utcNow(), evidence }
}

function writeAtomic(stateDir: string, doc: HeartbeatDocument): void {
  mkdirSync(stateDir, { recursive: true })
  const dest = join(stateDir, "heartbeat.json")
  const tmp = join(stateDir, "heartbeat.json.tmp")
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, "utf8")
  renameSync(tmp, dest)
}

function readPackageVersion(name: string): string {
  try {
    const pkg = require(`${name}/package.json`) as { version?: string }
    return typeof pkg.version === "string" ? pkg.version : ""
  } catch {
    return ""
  }
}

function resolveVersionTriple(ctx: HeartbeatCtx, manifest: GreenscapeManifest | null): {
  app: string
  sdk: string
  opentui: string
} {
  const app = ctx.app?.version ?? ""
  const sdk = readPackageVersion("@opencode/plugin") || manifest?.sdk_version || app
  const opentui = readPackageVersion("@opentui/core") || manifest?.opentui_floor || ""
  return { app, sdk, opentui }
}

async function storageRoundtrip(ctx: HeartbeatCtx): Promise<ProbeCell> {
  if (ctx.storage?.set === undefined) {
    return { value: false, at: utcNow(), evidence: "storage api absent" }
  }
  const token = utcNow()
  try {
    await ctx.storage.set(HEARTBEAT_KEY, token)
    const read = await ctx.storage.get(HEARTBEAT_KEY)
    await ctx.storage.remove(HEARTBEAT_KEY)
    if (read === token) return probeTrue("plugin storage key ok")
    return { value: false, at: utcNow(), evidence: "storage read mismatch" }
  } catch (error) {
    return { value: false, at: utcNow(), evidence: error instanceof Error ? error.message : "storage failed" }
  }
}

function executeAbsentProbe(toolIds: readonly string[]): ProbeCell {
  const hasExecute = toolIds.some((id) => id === "execute" || id.endsWith("/execute"))
  if (!hasExecute) return probeTrue("execute not in tool list")
  return { value: false, at: utcNow(), evidence: "execute tool present" }
}

function formDomainProbe(ctx: HeartbeatCtx): ProbeCell {
  const session = ctx.session as { form?: unknown }
  if (session.form && typeof session.form === "object") {
    return probeTrue("session.form domain present")
  }
  return { value: false, at: null, evidence: "session.form unavailable" }
}

function toolHookProbe(event: Record<string, unknown>): ProbeCell | null {
  const tools = event.tools
  if (tools === undefined || tools === null) return null
  const count = typeof tools === "object" ? Object.keys(tools as object).length : 0
  return probeTrue(`context tools=${count}`)
}

function contextHookProbe(event: Record<string, unknown>, requestIndex: number): ProbeCell {
  const messages = event.messages
  const msgCount = Array.isArray(messages) ? messages.length : 0
  const tools = event.tools
  const toolCount = tools && typeof tools === "object" ? Object.keys(tools as object).length : 0
  return probeTrue(`req#${requestIndex} messages=${msgCount} tools=${toolCount}`)
}

async function collectPlugins(ctx: HeartbeatCtx, manifest: GreenscapeManifest | null): Promise<HeartbeatDocument["plugins"]> {
  try {
    const listed = await ctx.plugin.list()
    const rows = listed?.data ?? []
    return rows
      .filter((row) => (row.state as { status?: string } | undefined)?.status === "active")
      .filter((row) => {
        const source = formatPluginSource(row.source)
        return source !== "builtin" && source !== "sdk"
      })
      .map((row) => {
        const liveId = String(row.id ?? "unknown")
        const source = formatPluginSource(row.source)
        return {
          id: resolvePluginId(liveId, source, manifest),
          source,
        }
      })
  } catch {
    return []
  }
}

function collectAgents(ctx: HeartbeatCtx, manifest: GreenscapeManifest | null): string[] {
  try {
    const live = ctx.agent.list().map((agent) => String(agent.id))
    if (live.length > 0) return live
  } catch {
    /* fall through to manifest */
  }
  const required = manifest?.required_agents
  if (Array.isArray(required)) {
    return required.map((id) => String(id))
  }
  return []
}

export type HeartbeatRuntime = {
  touchModelHook(kind: string, event: Record<string, unknown>): Promise<void>
  flushSetup(): Promise<void>
  dispose(): void
}

type Registration = { dispose: () => Promise<void> }

export async function createHeartbeatRuntime(ctx: HeartbeatCtx): Promise<HeartbeatRuntime | null> {
  const directory = ctx.location?.directory
  const stateDir = greenscapeStateDir(directory)
  if (stateDir === null || directory === undefined) return null

  const manifest = loadGreenscapeManifest(directory)
  let lastWrittenAt = 0
  let requestIndex = 0
  let mergedConfig: Record<string, unknown> | null = null
  let probes: Record<string, ProbeCell> = {
    idle_hook_fired: { value: false, at: null },
  }

  const build = async (patch: Record<string, ProbeCell>, force = false): Promise<void> => {
    if (Object.keys(patch).length > 0) {
      probes = { ...probes, ...patch }
    }
    const now = Date.now()
    if (!force && now - lastWrittenAt < MIN_REFRESH_MS) {
      return
    }

    if (mergedConfig === null) {
      try {
        mergedConfig = await loadMergedConfigViaCli(directory)
      } catch {
        mergedConfig = {}
      }
    }

    const plugins = await collectPlugins(ctx, manifest)
    const agents = collectAgents(ctx, manifest)
    const versions = resolveVersionTriple(ctx, manifest)
    const bound = boundModelFromOpencodeJsonc(directory)
    const model_limits = modelLimitsForBound(mergedConfig, bound)

    const location: HeartbeatDocument["location"] = {
      directory,
      project_id: ctx.location?.project?.id ? String(ctx.location.project.id) : undefined,
      canonical: ctx.location?.project?.canonical ? String(ctx.location.project.canonical) : directory,
    }

    const hash = configResolvedHash(mergedConfig, directory, manifest?.ignored_config_keys)

    const doc: HeartbeatDocument = {
      schema_version: 1,
      written_at: utcNow(),
      app_version: versions.app,
      plugin_sdk_version: versions.sdk,
      opentui_version: versions.opentui,
      location,
      plugins,
      agents,
      model_limits,
      probes,
      config_resolved_hash: hash,
      debug_config: mergedConfig,
    }

    writeAtomic(stateDir, doc)
    lastWrittenAt = Date.now()
  }

  const keepalive = setInterval(() => {
    void build({}, true)
  }, KEEPALIVE_MS)
  ;(keepalive as { unref?: () => void }).unref?.()

  const setupProbePatch = async (): Promise<Record<string, ProbeCell>> => {
    let toolIds: string[] = []
    try {
      toolIds = ctx.tool.list().map((tool) => String(tool.id))
    } catch {
      toolIds = []
    }
    const out: Record<string, ProbeCell> = {}
    try {
      out.storage_roundtrip = await storageRoundtrip(ctx)
    } catch (error) {
      out.storage_roundtrip = {
        value: false,
        at: utcNow(),
        evidence: error instanceof Error ? error.message : "storage_roundtrip failed",
      }
    }
    out.execute_state_absent = executeAbsentProbe(toolIds)
    out.form_reply_available = formDomainProbe(ctx)
    return out
  }

  return {
    async flushSetup() {
      await build(await setupProbePatch(), true)
    },

    async touchModelHook(kind, event) {
      const patch: Record<string, ProbeCell> = {}
      if (kind === "context") {
        requestIndex += 1
        if (requestIndex === 1 && probes.storage_roundtrip === undefined) {
          Object.assign(patch, await setupProbePatch())
        }
        patch.context_hook_fired = contextHookProbe(event, requestIndex)
        const toolProbe = toolHookProbe(event)
        if (toolProbe !== null) patch.tool_hook_fired = toolProbe
      }
      if (kind === "experimental.idle" || kind === "idle") {
        patch.idle_hook_fired = probeTrue("experimental.idle hook")
      }
      const force =
        kind === "context" && requestIndex === 1
      await build(patch, force)
    },

    dispose() {
      clearInterval(keepalive)
    },
  }
}

export async function registerIdleHeartbeatHook(ctx: HeartbeatCtx, runtime: HeartbeatRuntime): Promise<Registration | null> {
  const session = ctx.session as { hook: (name: string, cb: () => Promise<void>) => Promise<Registration> }
  try {
    return await session.hook("experimental.idle", async () => {
      await runtime.touchModelHook("experimental.idle", {})
    })
  } catch {
    return null
  }
}