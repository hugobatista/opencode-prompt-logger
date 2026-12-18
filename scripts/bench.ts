/**
 * Performance harness for the v2 reader. It builds a synthetic per-session
 * store with realistic request sizes, then times the operations the viewer
 * performs:
 *
 *   bun run bench                 # ~30 MB store, prints the numbers
 *   bun run bench --budget        # exits non-zero when a budget is blown
 *   bun run bench --size 128      # size in MB
 *
 * The budgets are deliberately generous: a regression that reparses every
 * session on a warm list, or that assembles a whole request twice, trips them
 * long before a user notices.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BENCH_BUDGETS } from "../gui/lib/log/limits"
import {
  createV2Writer,
  ensureV2,
  invalidateV2,
  v2List,
  v2Read,
  v2Search,
  v2Status,
} from "../server/log/v2"

const args = process.argv.slice(2)
const budgetMode = args.includes("--budget")
const sizeArg = args.indexOf("--size")
const targetMb = sizeArg === -1 ? 30 : Math.max(1, Number.parseInt(args[sizeArg + 1] ?? "30", 10) || 30)

const root = mkdtempSync(join(tmpdir(), "prompt-logger-bench-"))
const writer = createV2Writer(root, { onError: (error) => { throw error } })

try {
  // Small requests first (the common title/compaction shape) and a few large
  // ones, so the reader sees both ends of the distribution.
  const targetBytes = targetMb * 1024 * 1024
  let written = 0
  let index = 0
  while (written < targetBytes) {
    const payload = index % 10 === 0 ? 256 * 1024 : 2 * 1024
    const system = [{ type: "text", text: `system-${index} ${"s".repeat(Math.floor(payload / 4))}` }]
    const messages = [{ role: "user", content: `needle-${index} ${"m".repeat(payload)}` }]
    writer.writeAssembled("context", {
      sessionID: `ses_${index % 7}`,
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      system,
      messages,
      tools: { read: {}, write: {}, shell: {} },
    })
    written += payload + 1024
    index += 1
  }

  ensureV2(root)
  const info = v2Status(root)
  const heapMb = process.memoryUsage().heapUsed / 1024 / 1024

  const listStarted = performance.now()
  const page = v2List(root, { limit: 50 })
  const listMs = performance.now() - listStarted

  const entry = page.entries[0]
  const readStarted = performance.now()
  const detail = entry === undefined ? undefined : v2Read(root, entry.key, 1024 * 1024)
  const readMs = performance.now() - readStarted

  const searchStarted = performance.now()
  const search = v2Search(root, { query: "needle-0", limit: 10 })
  const searchMs = performance.now() - searchStarted

  const sizeMb = info.bytes / 1024 / 1024
  const rows = [
    ["store", `${sizeMb.toFixed(1)} MB, ${info.requests} requests`],
    ["heap", `${heapMb.toFixed(1)} MB`],
    ["warm list", `${listMs.toFixed(2)} ms (${page.entries.length} rows)`],
    ["read 1 MB", `${readMs.toFixed(2)} ms (${detail?.bytes ?? 0} bytes, truncated=${detail?.truncated ?? false})`],
    ["search", `${searchMs.toFixed(0)} ms (${search.matches.length} matches, partial=${search.partial})`],
  ]

  for (const [name, value] of rows) console.log(`  ${String(name).padEnd(12)} ${value}`)

  if (budgetMode) {
    const failures: string[] = []
    if (listMs > BENCH_BUDGETS.listMs) failures.push(`warm list ${listMs.toFixed(1)}ms > ${BENCH_BUDGETS.listMs}ms`)
    if (readMs > BENCH_BUDGETS.readMs) failures.push(`read ${readMs.toFixed(1)}ms > ${BENCH_BUDGETS.readMs}ms`)
    if (searchMs > BENCH_BUDGETS.searchMs) failures.push(`search ${searchMs.toFixed(0)}ms > ${BENCH_BUDGETS.searchMs}ms`)
    if (heapMb > BENCH_BUDGETS.heapMb) failures.push(`heap ${heapMb.toFixed(0)}MB > ${BENCH_BUDGETS.heapMb}MB`)
    if (failures.length > 0) {
      for (const failure of failures) console.error(`FAIL ${failure}`)
      process.exitCode = 1
    }
  }
} finally {
  invalidateV2(root)
  rmSync(root, { recursive: true, force: true })
}
