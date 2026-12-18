import { expect, test } from "bun:test"
import { join } from "node:path"
import { debugPath } from "../server/debug"

test("the debug path follows the per-OS state directory", () => {
  expect(debugPath({ XDG_STATE_HOME: "/state" }, "linux")).toBe(join("/state", "opencode", "prompt-logger", "debug.log"))
  expect(debugPath({ HOME: "/home/test" }, "darwin")).toBe(
    join("/home/test", "Library", "Application Support", "opencode", "prompt-logger", "debug.log"),
  )
  expect(debugPath({ LOCALAPPDATA: "C:\\Data" }, "win32")).toBe(
    join("C:\\Data", "opencode", "prompt-logger", "debug.log"),
  )
})
