import { expect, test } from "bun:test"
import pkg from "../package.json"
import { PLUGIN_VERSION } from "../protocol/version"

test("the settings version matches the package", () => {
  expect(PLUGIN_VERSION).toBe(pkg.version)
})
