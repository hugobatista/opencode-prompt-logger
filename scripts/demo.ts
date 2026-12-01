/**
 * Generate a realistic prompt log for manual QA and screenshots.
 *
 *   bun run demo
 *   bun run demo -- --file /tmp/opencode/prompts.ndjson --records 60
 *
 * The log includes assembled prompts, HTTP bodies, ANSI escapes, a very large
 * record, a malformed line and CRLF content, so the viewer's limits and the
 * terminal sanitizer are exercised by hand as well as by the unit tests.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { tmpdir } from "node:os"

const args = process.argv.slice(2)
const fileArg = args.indexOf("--file")
const recordsArg = args.indexOf("--records")
const file = fileArg === -1 ? join(tmpdir(), "prompt-logger-demo", "prompts.ndjson") : resolve(args[fileArg + 1] ?? "")
const records = recordsArg === -1 ? 40 : Math.max(1, Math.min(500, Number.parseInt(args[recordsArg + 1] ?? "40", 10) || 40))

const models = [
  { providerID: "anthropic", id: "claude-sonnet-4-6" },
  { providerID: "openai", id: "gpt-5" },
  { providerID: "opencode", id: "claude-haiku-4-5" },
]
const demoModel = { providerID: "anthropic", id: "claude-sonnet-4-6" }
const agents = ["plan", "build", "review"]

function at(index: number): string {
  return new Date(Date.UTC(2026, 11, 1, 10, 0, index)).toISOString()
}

function systemPrompt(index: number): string {
  return [
    "# Agent instructions",
    "You are a careful coding agent.",
    `\x1b[31mThis line carries an ANSI colour sequence so the viewer must strip it.\x1b[0m`,
    index % 5 === 0 ? "This record also carries a bidi control: \u202e spoofed" : "",
    "x".repeat(index % 7 === 0 ? 12_000 : 400),
  ]
    .filter(Boolean)
    .join("\n\n")
}

const lines: string[] = []
for (let index = 0; index < records; index++) {
  const model = models[index % models.length] ?? demoModel
  const sessionID = `ses_demo_${index % 5}`
  const agent = agents[index % agents.length]
  if (index % 2 === 0) {
    lines.push(
      JSON.stringify({
        at: at(index),
        type: "assembled",
        kind: "context",
        sessionID,
        agent,
        model,
        system: [{ type: "text", text: systemPrompt(index) }],
        messages: [
          { role: "user", parts: [{ type: "text", text: "Explain why the skill did not reach the model." }] },
          { role: "assistant", parts: [{ type: "text", text: "The request body is below." }] },
        ],
        tools: ["read", "write", "shell", "edit"],
      }) + "\n",
    )
  } else {
    lines.push(
      JSON.stringify({
        at: at(index),
        type: "http",
        kind: index % 10 === 1 ? "title" : "primary",
        sessionID,
        agent,
        model,
        url: "https://api.example.com/v1/messages",
        body: JSON.stringify({
          model: model.id,
          messages: [{ role: "user", content: `A raw HTTP body with a tool result: ${"y".repeat(index % 9 === 0 ? 20_000 : 300)}` }],
          tools: [{ name: "read" }, { name: "write" }],
        }),
      }) + "\n",
    )
  }
}

// A malformed line and a CRLF line, so the viewer's fallback paths are visible.
lines.push('{"type":"assembled","kind":"context","sessionID":"ses_broken"\n')
lines.push(JSON.stringify({ at: at(records), type: "http", kind: "generate", sessionID: "ses_crlf", agent: "build", model: demoModel, url: "", body: "" }) + "\r\n")

mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
writeFileSync(file, lines.join(""), { mode: 0o600 })

console.log(`wrote ${lines.length} lines to ${file}`)
console.log("")
console.log("Point the plugin at it, for example:")
console.log(
  JSON.stringify(
    {
      plugins: [
        {
          package: "opencode-prompt-logger",
          options: { enabled: true, file, http: true, rotateBytes: 268435456 },
        },
      ],
    },
    null,
    2,
  ),
)
