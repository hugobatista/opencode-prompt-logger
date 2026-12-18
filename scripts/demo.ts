/**
 * Generate a realistic prompt store for manual QA and screenshots.
 *
 *   bun run demo
 *   bun run demo -- --directory /tmp/opencode/prompt-logger-demo --requests 60
 *
 * The store includes assembled prompts, paired HTTP bodies, ANSI escapes, a
 * very large request that hits the 2 MB read budget and enough messages to
 * exercise the 16 KB section preview.
 */
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createV2Writer } from "../server/log/v2"

const args = process.argv.slice(2)
const directoryArg = args.indexOf("--directory")
const requestsArg = args.indexOf("--requests")
const root =
  directoryArg === -1
    ? mkdtempSync(join(tmpdir(), "prompt-logger-demo-"))
    : resolve(args[directoryArg + 1] ?? "")
const requests = requestsArg === -1 ? 40 : Math.max(1, Math.min(500, Number.parseInt(args[requestsArg + 1] ?? "40", 10) || 40))

const models = [
  { providerID: "anthropic", id: "claude-sonnet-4-6" },
  { providerID: "openai", id: "gpt-5" },
  { providerID: "opencode", id: "claude-haiku-4-5" },
]
const demoModel = { providerID: "anthropic", id: "claude-sonnet-4-6" }
const agents = ["plan", "build", "review"]

function systemPrompt(index: number): string {
  return [
    "# Agent instructions",
    "You are a careful coding agent.",
    `\x1b[31mThis line carries an ANSI colour sequence so the viewer must strip it.\x1b[0m`,
    index % 5 === 0 ? "This record also carries a bidi control: \u202e spoofed" : "",
    "x".repeat(index % 7 === 0 ? 30_000 : 400),
  ]
    .filter(Boolean)
    .join("\n\n")
}

const writer = createV2Writer(root, {
  onError: (error) => {
    throw error
  },
})

for (let index = 0; index < requests; index++) {
  const model = models[index % models.length] ?? demoModel
  const sessionID = `ses_demo_${index % 5}`
  const agent = agents[index % agents.length]
  // The first request is deliberately larger than the 2 MB read budget; it
  // shows the truncation warning and the Reveal action.
  const huge = index === 0 ? 2_300_000 : 0
  writer.writeAssembled("context", {
    sessionID,
    agent,
    model,
    system: [{ type: "text", text: systemPrompt(index) }],
    messages: [
      { role: "user", content: "Explain why the skill did not reach the model." },
      { role: "assistant", content: "The request body is below." },
      { role: "tool", content: "y".repeat(huge) },
    ],
    tools: { read: {}, write: {}, shell: {}, edit: {} },
  })

  if (index % 2 === 0) {
    const body = JSON.stringify({
      model: model.id,
      messages: [{ role: "user", content: `A raw HTTP body with a tool result: ${"y".repeat(index % 9 === 0 ? 20_000 : 300)}` }],
      tools: [{ name: "read" }, { name: "write" }],
    })
    await writer.writeHttp({
      sessionID,
      agent,
      model,
      kind: "primary",
      request: new Request("https://api.example.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
    })
  }
}

console.log(`wrote ${requests} requests to ${root}`)
console.log("")
console.log("Point the plugin at it, for example:")
console.log(
  JSON.stringify(
    {
      plugins: [
        {
          package: "opencode-prompt-logger",
          options: { enabled: true, directory: root, http: true, diskBudget: 268435456 },
        },
      ],
    },
    null,
    2,
  ),
)
