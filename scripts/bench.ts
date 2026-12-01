/**
 * Performance harness for the reader. It builds a synthetic NDJSON log with
 * realistic record sizes, then times the operations the viewer performs:
 *
 *   bun run bench                 # ~30 MB log, prints the numbers
 *   bun run bench --budget        # exits non-zero when a budget is blown
 *   bun run bench --size 128      # size in MB
 *
 * The budgets are deliberately generous: a regression in the index (a full
 * parse per line, a missing LIMIT) trips them long before a user notices.
 */
import { appendFileSync, mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BENCH_BUDGETS } from "../src/log/limits"
import { listLog, readLog, searchLog } from "../src/log/read"
import { armIndex, clearIndexes, ensureIndex, indexInfo, entriesFor } from "../src/log/scan"

const args = process.argv.slice(2)
const budgetMode = args.includes("--budget")
const sizeArg = args.indexOf("--size")
const targetMb = sizeArg === -1 ? 30 : Math.max(1, Number.parseInt(args[sizeArg + 1] ?? "30", 10) || 30)

const root = mkdtempSync(join(tmpdir(), "prompt-logger-bench-"))
const file = join(root, "prompts.ndjson")

function record(index: number, payload: number): string {
  return (
    JSON.stringify({
      at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      type: "assembled",
      kind: "context",
      sessionID: `ses_${index % 7}`,
      agent: "plan",
      model: { providerID: "anthropic", id: "claude-sonnet-4-6" },
      system: [{ type: "text", text: `needle-${index} ${"s".repeat(payload)}` }],
      messages: [{ role: "user", parts: [{ type: "text", text: "m".repeat(payload) }] }],
      tools: ["read", "write", "shell"],
    }) + "\n"
  )
}

try {
  // Small records first (the common title/compaction shape) and a few large
  // ones, so the scanner sees both ends of the distribution.
  const targetBytes = targetMb * 1024 * 1024
  let written = 0
  let index = 0
  while (written < targetBytes) {
    const payload = index % 10 === 0 ? 512 * 1024 : 2 * 1024
    const line = record(index, payload)
    appendFileSync(file, line)
    written += Buffer.byteLength(line)
    index += 1
  }

  const size = statSync(file).size
  const started = performance.now()
  armIndex(file)
  for (let attempt = 0; attempt < 1000; attempt++) {
    ensureIndex(file)
    if (indexInfo(file).state !== "scanning") break
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  const scanMs = performance.now() - started
  const info = indexInfo(file)
  const heapMb = process.memoryUsage().heapUsed / 1024 / 1024

  const listStarted = performance.now()
  const page = listLog(file, { limit: 50 })
  const listMs = performance.now() - listStarted

  const entry = entriesFor(file).at(-1)
  const readStarted = performance.now()
  const detail = entry === undefined ? undefined : await readLog(file, { offset: entry.offset, bytes: entry.bytes, maxBytes: 1024 * 1024 })
  const readMs = performance.now() - readStarted

  const searchStarted = performance.now()
  const search = await searchLog(file, { query: "needle-0", limit: 10 })
  const searchMs = performance.now() - searchStarted

  const sizeMb = size / 1024 / 1024
  const rows = [
    ["log", `${sizeMb.toFixed(1)} MB, ${info.entries} entries`],
    ["cold scan", `${scanMs.toFixed(1)} ms`],
    ["index heap", `${heapMb.toFixed(1)} MB`],
    ["warm list", `${listMs.toFixed(2)} ms (${page.entries.length} rows, indexing=${page.indexing})`],
    ["read 1 MB", `${readMs.toFixed(2)} ms (${detail?.bytes ?? 0} bytes, stale=${detail?.stale ?? false})`],
    ["search", `${searchMs.toFixed(0)} ms (${search.matches.length} matches, partial=${search.partial})`],
  ]

  for (const [name, value] of rows) console.log(`  ${String(name).padEnd(12)} ${value}`)

  if (budgetMode) {
    const failures: string[] = []
    if (scanMs > BENCH_BUDGETS.scanMs) failures.push(`cold scan ${scanMs.toFixed(0)}ms > ${BENCH_BUDGETS.scanMs}ms`)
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
  rmSync(root, { recursive: true, force: true })
  clearIndexes()
}
