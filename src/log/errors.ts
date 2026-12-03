export type LogErrorCode = "bad_request" | "not_found" | "io"

export class LogError extends Error {
  readonly code: LogErrorCode

  constructor(code: LogErrorCode, message: string) {
    super(message)
    this.name = "LogError"
    this.code = code
  }
}
