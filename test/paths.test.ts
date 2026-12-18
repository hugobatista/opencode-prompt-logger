import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  defaultDir,
  expandHome,
  hardenDirectory,
  hardenFile,
  inspectPath,
  resolveLogDirectory,
} from "../server/log/paths"

const ROOT = mkdtempSync(join(tmpdir(), "prompt-logger-paths-"))
const POSIX = process.platform !== "win32"

afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true })
})

describe("default paths", () => {
  test("uses a plugin-owned directory on every OS", () => {
    expect(defaultDir({}, "linux")).toBe(
      join(homedir(), ".local", "state", "opencode", "prompt-logger"),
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
    expect(expandHome("~/store", "/home/me")).toBe("/home/me/store")
    expect(expandHome("~/store")).toBe(join(homedir(), "store"))
    expect(expandHome("/var/lib/store", "/home/me")).toBe("/var/lib/store")
  })

  test("resolves the configured store against the project location", () => {
    expect(resolveLogDirectory(undefined, "/project")).toBe(resolve(defaultDir()))
    expect(resolveLogDirectory("store", "/project")).toBe("/project/store")
    expect(resolveLogDirectory("/var/lib/store", "/project")).toBe("/var/lib/store")
    expect(resolveLogDirectory("~/store", "/project")).toBe(join(homedir(), "store"))
  })
})

describe("permissions", () => {
  test("hardens a directory and a file", () => {
    if (!POSIX) return
    const dir = join(ROOT, "modes")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "requests.ndjson")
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
    const file = join(dir, "requests.ndjson")
    writeFileSync(file, "")
    chmodSync(dir, 0o775)
    chmodSync(file, 0o644)

    const state = inspectPath(file)
    expect(state.exists).toBe(true)
    expect(state.regular).toBe(true)
    expect((state.mode ?? 0) & 0o077).not.toBe(0)
    expect((state.directoryMode ?? 0) & 0o022).not.toBe(0)
  })

  test("reports no warnings for a private file in a private directory", () => {
    if (!POSIX) return
    const dir = join(ROOT, "secure")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "requests.ndjson")
    writeFileSync(file, "")
    chmodSync(dir, 0o700)
    chmodSync(file, 0o600)

    const state = inspectPath(file)
    expect(state.mode).toBe(0o600)
    expect(state.directoryMode).toBe(0o700)
  })

  test("reports a missing path without warnings", () => {
    expect(inspectPath(join(ROOT, "nothing-here"))).toEqual({
      exists: false,
      regular: false,
      symlink: false,
      mode: null,
      directoryMode: null,
    })
  })

  test("reports a symlink and a non-regular path", () => {
    if (!POSIX) return
    const dir = join(ROOT, "links")
    mkdirSync(dir, { recursive: true })
    const target = join(dir, "requests.ndjson")
    writeFileSync(target, "")
    const link = join(dir, "link.ndjson")
    symlinkSync(target, link)

    const linked = inspectPath(link)
    expect(linked.symlink).toBe(true)
    expect(linked.regular).toBe(true)

    const folder = join(dir, "folder")
    mkdirSync(folder, { recursive: true })
    expect(inspectPath(folder).regular).toBe(false)
  })
})
