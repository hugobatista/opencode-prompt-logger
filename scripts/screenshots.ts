/**
 * Render the HTML UI previews in docs/preview to the PNGs used by the docs.
 *
 *   bun run screenshots
 *   CHROME_PATH=/path/to/chrome bun run screenshots
 *
 * The previews are illustrative mockups, not captures of a running app. They
 * share docs/preview/viewer.css so the layout stays consistent.
 */
import { existsSync, mkdirSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

type Shot = {
  readonly page: string
  readonly output: string
  readonly width: number
  readonly height: number
}

const root = resolve(import.meta.dir, "..")

const shots: readonly Shot[] = [
  { page: "desktop-detail.html", output: "screenshot-desktop-detail.png", width: 1000, height: 950 },
  { page: "desktop-list.html", output: "screenshot-desktop-list.png", width: 1000, height: 620 },
  { page: "desktop-settings.html", output: "screenshot-desktop-settings.png", width: 1000, height: 860 },
  { page: "tui-list.html", output: "screenshot-tui-list.png", width: 1000, height: 540 },
  { page: "tui-detail.html", output: "screenshot-tui-detail.png", width: 1000, height: 760 },
]

const DIRECT = [
  process.env.CHROME_PATH,
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
]

function findChrome(): string {
  for (const candidate of DIRECT) {
    if (candidate !== undefined && candidate !== "" && existsSync(candidate)) return candidate
  }

  // Playwright keeps its browsers in a per-user cache. Reuse one when the
  // caller has not set CHROME_PATH, so the screenshots need no extra install.
  const cache = join(homedir(), ".cache", "ms-playwright")
  if (existsSync(cache)) {
    for (const entry of readdirSync(cache).sort().reverse()) {
      for (const relative of [
        "chrome-linux64/chrome",
        "chrome-linux/chrome",
        "chrome-headless-shell-linux64/chrome-headless-shell",
      ]) {
        const candidate = join(cache, entry, relative)
        if (existsSync(candidate)) return candidate
      }
    }
  }

  throw new Error(
    "Chrome or Chromium was not found. Install one, or set CHROME_PATH to the executable.",
  )
}

function render(chrome: string, shot: Shot): void {
  const page = resolve(root, "docs", "preview", shot.page)
  const output = resolve(root, "docs", shot.output)
  if (!existsSync(page)) throw new Error(`missing preview page: ${page}`)
  mkdirSync(dirname(output), { recursive: true })

  const result = Bun.spawnSync(
    [
      chrome,
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      "--run-all-compositor-stages-before-draw",
      "--virtual-time-budget=1500",
      "--force-device-scale-factor=2",
      `--window-size=${shot.width},${shot.height}`,
      `--screenshot=${output}`,
      pathToFileURL(page).href,
    ],
    { stdout: "pipe", stderr: "pipe" },
  )

  if (result.exitCode !== 0) {
    const detail = result.stderr.toString().trim() || result.stdout.toString().trim()
    throw new Error(`chrome exited with ${result.exitCode} while rendering ${shot.page}\n${detail}`)
  }
  if (!existsSync(output)) throw new Error(`chrome did not write ${output}`)
  console.log(`wrote docs/${shot.output} (${shot.width * 2}×${shot.height * 2})`)
}

const chrome = findChrome()
console.log(`using ${chrome}`)
for (const shot of shots) render(chrome, shot)
