import { Rpc } from "@opencode/plugin/rpc"
import { PromptLoggerDebugContract } from "../gui/lib/debug-contracts"

export * from "../gui/lib/debug-contracts"
export const PromptLoggerDebugRpc = Rpc.define(PromptLoggerDebugContract)
