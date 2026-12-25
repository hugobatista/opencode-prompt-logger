import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Context } from "@opencode/plugin"
import { PLUGIN_VERSION } from "../protocol/version"

const HEARTBEAT_KEY = "__greenscape_heartbeat_probe__"
const MIN_REFRESH_MS = 30_000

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
}

type GreenscapeManifest = {
  sdk_version?: string
  opentui_floor?: string
  expected_config_hash?: string
  required_agents?: string[]
  prompt_logger?: { package?: string; plugin_id?: string }
}

function utcNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z")
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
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
    return version ? `${target}@${version}` : target
  }
  if (type === "local" && typeof row.path === "string") return row.path
  if (type === "builtin") return "builtin"
  if (type === "sdk") return "sdk"
  return JSON.stringify(source)
}

function resolveConfigHash(manifest: GreenscapeManifest | null, plugins: HeartbeatDocument["plugins"]): string {
  const expected = manifest?.expected_config_hash
  if (typeof expected === "string" && /^[0-9a-f]{64}$/i.test(expected)) {
    return expected.toLowerCase()
  }
  return sha256Hex(stableJson({ plugins }))
}

function probeTrue(evidence: string): ProbeCell {
  const at = utcNow()
  return { value: true, at, evidence }
}

function writeAtomic(stateDir: string, doc: HeartbeatDocument): void {
  mkdirSync(stateDir, { recursive: true })
  const dest = join(stateDir, "heartbeat.json")
  const tmp = join(stateDir, "heartbeat.json.tmp")
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, "utf8")
  renameSync(tmp, dest)
}

async function storageRoundtrip(ctx: Context): Promise<ProbeCell> {
  const token = utcNow()
  try {
    await ctx.storage.set(HEARTBEAT_KEY, token)
    const read = await ctx.storage.get(HEARTBEAT_KEY)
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

async function collectPlugins(ctx: Context): Promise<HeartbeatDocument["plugins"]> {
  try {
    const listed = await ctx.plugin.list()
    const rows = listed?.data ?? []
    return rows
      .filter((row) => row.state?.status === "active")
      .map((row) => ({
        id: String(row.id ?? "unknown"),
        source: formatPluginSource(row.source),
      }))
  } catch {
    return []
  }
}

function collectAgents(ctx: Context, manifest: GreenscapeManifest | null): string[] {
  try {
    const live = ctx.agent.list().map((agent) => String(agent.id))
    if (live.length > 0) return live
  } catch {
    // fall through
  }
  const required = manifest?.required_agents
  if (Array.isArray(required)) return required.map(String)
  return []
}

function collectModelLimits(ctx: Context): HeartbeatDocument["model_limits"] {
  const out: HeartbeatDocument["model_limits"] = {}
  try {
    for (const model of ctx.model.list()) {
      const limit = (model as { limit?: { context?: number; input?: number; output?: number } }).limit
      if (!limit) continue
      const context = limit.context ?? limit.input
      const input = limit.input ?? limit.context
      const output = limit.output
      if (context === undefined || input === undefined || output === undefined) continue
      const provider = (model as { providerID?: string }).providerID ?? "local"
      const id = (model as { id?: string }).id ?? "main"
      const alias = `${provider}/${id}`
      out[alias] = { context, input, output }
    }
  } catch {
    // optional
  }
  return out
}

export type HeartbeatRuntime = {
  onContextHook(event: Record<string, unknown>): Promise<void>
  flushSetup(): Promise<void>
}

export async function createHeartbeatRuntime(ctx: Context): Promise<HeartbeatRuntime | null> {
  const directory = ctx.location?.directory
  const stateDir = greenscapeStateDir(directory)
  if (stateDir === null || directory === undefined) return null

  const manifest = loadGreenscapeManifest(directory)
  let lastWrittenAt = 0
  let requestIndex = 0
  let probes: Record<string, ProbeCell> = {
    idle_hook_fired: { value: false, at: null },
  }

  const build = async (patch: Record<string, ProbeCell>): Promise<void> => {
    probes = { ...probes, ...patch }
    const plugins = await collectPlugins(ctx)
    const agents = collectAgents(ctx, manifest)
    const model_limits = collectModelLimits(ctx)
    const appVersion = ctx.app?.version ?? ""
    const sdk = manifest?.sdk_version ?? appVersion
    const opentui = manifest?.opentui_floor ?? ""

    const location: HeartbeatDocument["location"] = {
      directory,
      project_id: ctx.location?.project?.id ? String(ctx.location.project.id) : undefined,
      canonical: ctx.location?.project?.canonical ? String(ctx.location.project.canonical) : directory,
    }

    const doc: HeartbeatDocument = {
      schema_version: 1,
      written_at: utcNow(),
      app_version: appVersion,
      plugin_sdk_version: sdk,
      opentui_version: opentui,
      location,
      plugins,
      agents,
      model_limits,
      probes,
      config_resolved_hash: resolveConfigHash(manifest, plugins),
    }

    writeAtomic(stateDir, doc)
    lastWrittenAt = Date.now()
  }

  const maybeThrottle = async (patch: Record<string, ProbeCell>, force = false): Promise<void> => {
    const now = Date.now()
    if (!force && now - lastWrittenAt < MIN_REFRESH_MS) return
    await build(patch)
  }

  return {
    async flushSetup() {
      const toolIds = ctx.tool.list().map((tool) => String(tool.id))
      const storage = await storageRoundtrip(ctx)
      const initial: Record<string, ProbeCell> = {
        storage_roundtrip: storage,
        execute_state_absent: executeAbsentProbe(toolIds),
        form_reply_available: {
          value: false,
          at: null,
          evidence: "session form probe not run at setup",
        },
      }
      await build(initial)
    },

    async onContextHook(event) {
      requestIndex += 1
      const patch: Record<string, ProbeCell> = {
        context_hook_fired: contextHookProbe(event, requestIndex),
      }
      const toolProbe = toolHookProbe(event)
      if (toolProbe !== null) patch.tool_hook_fired = toolProbe
      await maybeThrottle(patch, requestIndex === 1)
    },
  }
}

export function heartbeatEnabledForTests(): { packageVersion: string } {
  return { packageVersion: PLUGIN_VERSION }
}