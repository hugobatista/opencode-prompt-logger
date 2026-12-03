import type { UpdateSessionScopeResponse } from "./rpc"
import type { PromptLogApi } from "./rpc-client"
import { isSelected } from "./session-scope"

/**
 * Read the current scope, then arm or disarm exactly this session. The panel
 * switch already knows the desired state; the keybind and slash commands do
 * not, so they share this read-then-toggle path.
 */
export async function toggleSessionArmed(api: PromptLogApi, sessionID: string): Promise<UpdateSessionScopeResponse> {
  const status = await api.status()
  return api.updateSessionScope(
    isSelected(status.sessionScope, sessionID)
      ? { action: "disarm", sessionID }
      : { action: "only", sessionID },
  )
}
