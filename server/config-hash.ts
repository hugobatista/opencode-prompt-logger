import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { stableJson } from "./heartbeat"

const VOLATILE_TOP = new Set(["$schema"])

export function mergeDebugConfigLayers(layers: unknown): Record<string, unknown> {
  if (!Array.isArray(layers)) return {}
  let merged: Record<string, unknown> = {}
  for (const layer of layers) {
    if (layer && typeof layer === "object" && "info" in layer) {
      const info = (layer as { info?: unknown }).info
      if (info && typeof info === "object") {
        merged = deepMerge(merged, info as Record<string, unknown>)
      }
    }
  }
  return merged
}

function deepMerge(base: Record<string, unknown>, overlay: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(overlay)) {
    const prev = out[key]
    if (prev && typeof prev === "object" && !Array.isArray(prev) && value && typeof value === "object" && !Array.isArray(value)) {
      out[key] = deepMerge(prev as Record<string, unknown>, value as Record<string, unknown>)
    } else {
      out[key] = value
    }
  }
  return out
}

function deleteDottedKey(obj: Record<string, unknown>, dotted: string): void {
  const parts = dotted.split(".")
  let cur: unknown = obj
  for (const part of parts.slice(0, -1)) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur) || !(part in (cur as object))) return
    cur = (cur as Record<string, unknown>)[part]
  }
  if (cur && typeof cur === "object" && !Array.isArray(cur)) {
    delete (cur as Record<string, unknown>)[parts[parts.length - 1]!]
  }
}

function normalizePaths(value: unknown, workspace: string): unknown {
  if (typeof value === "string") return value.split(workspace).join("<workspace>")
  if (Array.isArray(value)) return value.map((item) => normalizePaths(item, workspace))
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = normalizePaths(v, workspace)
    }
    return out
  }
  return value
}

export function stripConfigForHash(
  config: Record<string, unknown>,
  workspace: string,
  ignoredKeys: string[] | undefined,
): Record<string, unknown> {
  const out = JSON.parse(JSON.stringify(config)) as Record<string, unknown>
  for (const key of VOLATILE_TOP) {
    delete out[key]
  }
  for (const dotted of ignoredKeys ?? []) deleteDottedKey(out, dotted)
  return normalizePaths(out, workspace) as Record<string, unknown>
}

export function configResolvedHash(
  config: Record<string, unknown>,
  workspace: string,
  ignoredKeys: string[] | undefined,
): string {
  const stripped = stripConfigForHash(config, workspace, ignoredKeys)
  return createHash("sha256").update(stableJson(stripped), "utf8").digest("hex")
}

export async function loadMergedConfigViaCli(workspace: string): Promise<Record<string, unknown>> {
  const proc = Bun.spawn(["opencode", "debug", "config"], {
    cwd: workspace,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) {
    throw new Error(stderr.trim() || stdout.trim() || "opencode debug config failed")
  }
  const layers = JSON.parse(stdout) as unknown
  return mergeDebugConfigLayers(layers)
}

export function boundModelFromOpencodeJsonc(workspace: string): string | null {
  const path = join(workspace, "opencode.jsonc")
  if (!existsSync(path)) return null
  const text = readFileSync(path, "utf8")
  const modelMatch = /"model"\s*:\s*"([^"]+)"/.exec(text)
  return modelMatch?.[1] ?? null
}

export function modelLimitsForBound(
  merged: Record<string, unknown>,
  boundRef: string | null,
): Record<string, { context: number; input: number; output: number }> {
  if (boundRef === null || boundRef === "" || !boundRef.includes("/")) return {}
  const parts = boundRef.split("/", 2)
  const providerId = parts[0]
  const modelId = parts[1]
  if (providerId === undefined || modelId === undefined) return {}
  const providers = merged.providers
  if (!providers || typeof providers !== "object") return {}
  const provider = (providers as Record<string, unknown>)[providerId]
  if (!provider || typeof provider !== "object") return {}
  const models = (provider as Record<string, unknown>).models
  if (!models || typeof models !== "object") return {}
  const entry = (models as Record<string, unknown>)[modelId]
  if (!entry || typeof entry !== "object") return {}
  const limit = (entry as Record<string, unknown>).limit
  if (!limit || typeof limit !== "object") return {}
  const row = limit as Record<string, unknown>
  const context = (row.context ?? row.input) as number | undefined
  const input = (row.input ?? row.context) as number | undefined
  const output = row.output as number | undefined
  if (typeof context !== "number" || typeof input !== "number" || typeof output !== "number") return {}
  return { [boundRef]: { context, input, output } }
}