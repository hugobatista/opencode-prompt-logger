import { Rpc } from "@opencode/plugin/rpc"
import { PromptLoggerContract } from "../gui/lib/contracts"

export * from "../gui/lib/contracts"

/**
 * Host-bound binding for the pure contract in `gui/lib/contracts.ts`. That
 * contract defines the viewer methods, including `version: { input, output }`,
 * plus `status`, `list`, `read`, `search`, `truncate`, the settings/scope
 * methods and the `changed`/`settingsChanged` events. Keeping the schema and
 * types pure lets the Desktop GUI import them while `Rpc.define` stays here.
 */
export const PromptLogger = Rpc.define(PromptLoggerContract)
