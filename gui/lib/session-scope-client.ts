import type { UpdateSessionScopeResponse } from "./contracts"
import type { SessionScope, SessionScopeChange } from "./session-scope"
import { isSelected } from "./session-scope"

/**
 * The small slice of the RPC client needed to arm or disarm a session. Kept
 * structural so the TUI client and the Desktop Psychoscript client can share
 * this logic without either host client becoming part of the pure kernel.
 */
export type SessionScopeApi = {
  status(): Promise<{ readonly sessionScope: SessionScope }>
  updateSessionScope(input: SessionScopeChange): Promise<UpdateSessionScopeResponse>
}

/**
 * Read the current scope, then arm or disarm exactly this session. The panel
 * switch already knows the desired state; the keybind and slash commands do
 * not, so they share this read-then-toggle path.
 */
export async function toggleSessionArmed(api: SessionScopeApi, sessionID: string): Promise<UpdateSessionScopeResponse> {
  const status = await api.status()
  return api.updateSessionScope(
    isSelected(status.sessionScope, sessionID)
      ? { action: "disarm", sessionID }
      : { action: "only", sessionID },
  )
}
