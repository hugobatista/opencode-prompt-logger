import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import {
  defaultDir,
  defaultFile,
  ensureRegularFile,
  expandHome,
  hardenDirectory,
  hardenFile,
  inspectPath,
  isDefaultDir,
  resolveLogFile,
} from "../src/log/paths"

const ROOT = mkdtempSync(join(tmpdir(), "prompt-logger-paths-"))
const POSIX = process.platform !== "win32"

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
})

describe("default paths", () => {
  test("uses a plugin-owned subdirectory on every OS", () => {
    expect(defaultDir({}, "linux")).toBe(
      join(homedir(), ".local", "state", "opencode", "prompt-logger"),
    )
    expect(defaultFile({}, "linux")).toBe(
      join(homedir(), ".local", "state", "opencode", "prompt-logger", "prompts.ndjson"),
    )
    expect(defaultDir({}, "darwin")).toBe(
      join(homedir(), "Library", "Application Support", "opencode", "prompt-logger"),
    )
    expect(defaultDir({}, "win32")).toBe(
      join(homedir(), "AppData", "Local", "opencode", "prompt-logger"),
    )
  })

  test("honours XDG_STATE_HOME and LOCALAPPDATA", () => {
    expect(defaultDir({ XDG_STATE_HOME: "/state" }, "linux")).toBe(
      join("/state", "opencode", "prompt-logger"),
    )
    expect(defaultDir({ LOCALAPPDATA: "C:\\Local" }, "win32")).toBe(
      join("C:\\Local", "opencode", "prompt-logger"),
    )
  })

  test("expands a leading home marker", () => {
    expect(expandHome("~", "/home/me")).toBe("/home/me")
    expect(expandHome("~/prompts.ndjson", "/home/me")).toBe("/home/me/prompts.ndjson")
    expect(expandHome("~/prompts.ndjson")).toBe(join(homedir(), "prompts.ndjson"))
    expect(expandHome("/var/log/prompts.ndjson", "/home/me")).toBe("/var/log/prompts.ndjson")
  })

  test("resolves the configured file against the project location", () => {
    expect(resolveLogFile(undefined, "/project")).toBe(defaultFile())
    expect(resolveLogFile("logs/prompts.ndjson", "/project")).toBe("/project/logs/prompts.ndjson")
    expect(resolveLogFile("/var/log/prompts.ndjson", "/project")).toBe("/var/log/prompts.ndjson")
    expect(resolveLogFile("~/prompts.ndjson", "/project")).toBe(join(homedir(), "prompts.ndjson"))
  })

  test("recognises only the plugin's own default directory", () => {
    expect(isDefaultDir(defaultDir())).toBe(true)
    expect(isDefaultDir(join(defaultDir(), "nested"))).toBe(false)
    expect(isDefaultDir(ROOT)).toBe(false)
  })
})

describe("regular file guard", () => {
  test("accepts a missing path and a regular file", () => {
    expect(() => ensureRegularFile(join(ROOT, "missing.ndjson"))).not.toThrow()
    const file = join(ROOT, "regular.ndjson")
    writeFileSync(file, "")
    expect(() => ensureRegularFile(file)).not.toThrow()
  })

  test("refuses a directory", () => {
    const dir = join(ROOT, "a-directory")
    mkdirSync(dir, { recursive: true })
    expect(() => ensureRegularFile(dir)).toThrow(/not a regular file/)
  })
})

describe("permissions", () => {
  test("hardens a directory and a file", () => {
    if (!POSIX) return
    const dir = join(ROOT, "modes")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "prompts.ndjson")
    writeFileSync(file, "")
    chmodSync(dir, 0o755)
    chmodSync(file, 0o644)

    hardenDirectory(dir)
    hardenFile(file)

    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  test("reports an insecure file and directory", () => {
    if (!POSIX) return
    const dir = join(ROOT, "insecure")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "prompts.ndjson")
    writeFileSync(file, "")
    chmodSync(dir, 0o775)
    chmodSync(file, 0o644)

    const state = inspectPath(file)
    expect(state.exists).toBe(true)
    expect(state.regular).toBe(true)
    expect(state.warnings).toContain("file-permissions")
    expect(state.warnings).toContain("directory-permissions")
  })

  test("reports no warnings for a private file in a private directory", () => {
    if (!POSIX) return
    const dir = join(ROOT, "secure")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "prompts.ndjson")
    writeFileSync(file, "")
    chmodSync(dir, 0o700)
    chmodSync(file, 0o600)

    expect(inspectPath(file).warnings).toEqual([])
  })

  test("reports a missing file without warnings", () => {
    expect(inspectPath(join(ROOT, "nothing-here.ndjson"))).toEqual({
      exists: false,
      regular: false,
      symlink: false,
      mode: null,
      directoryMode: null,
      warnings: [],
    })
  })

  test("reports a symlink and a non-regular path", () => {
    if (!POSIX) return
    const dir = join(ROOT, "links")
    mkdirSync(dir, { recursive: true })
    const target = join(dir, "target.ndjson")
    writeFileSync(target, "")
    const link = join(dir, "link.ndjson")
    symlinkSync(target, link)

    const linked = inspectPath(link)
    expect(linked.symlink).toBe(true)
    expect(linked.regular).toBe(true)
    expect(linked.warnings).toContain("symlink")

    const folder = join(dir, "folder")
    mkdirSync(folder, { recursive: true })
    expect(inspectPath(folder).warnings).toContain("not-regular")
  })
})
