/** Error and path-warning text shared by the TUI and the desktop viewer. */

export function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message !== "") return cause.message
  if (cause !== null && typeof cause === "object" && "message" in cause) {
    const message = (cause as { message?: unknown }).message
    if (message !== undefined && message !== null) {
      const text = String(message)
      if (text !== "") return text
    }
  }
  if (typeof cause === "string" && cause !== "") return cause
  return "the prompt logger rpc is unavailable"
}

export function warningLabel(warning: string): string {
  switch (warning) {
    case "directory-permissions":
      return "the store directory is writable by others"
    case "symlink":
      return "the store path is a symlink"
    case "not-regular":
      return "the store path is not a directory"
    default:
      return warning
  }
}
