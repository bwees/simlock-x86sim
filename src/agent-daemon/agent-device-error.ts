export const ERROR_CODE = {
  commandFailed: "COMMAND_FAILED",
  deviceNotFound: "DEVICE_NOT_FOUND",
  invalidArgs: "INVALID_ARGS",
  sessionNotFound: "SESSION_NOT_FOUND",
  unauthorized: "UNAUTHORIZED",
  unsupportedOperation: "UNSUPPORTED_OPERATION",
} as const;

export type ErrorCode = (typeof ERROR_CODE)[keyof typeof ERROR_CODE];

export interface ErrorDetails {
  readonly hint?: string;
  readonly retriable?: boolean;
  readonly reason?: string;
  readonly [key: string]: unknown;
}

export class AgentDeviceError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: ErrorDetails = {},
  ) {
    super(message);
    this.name = "AgentDeviceError";
  }
}

export function asAgentDeviceError(error: unknown): AgentDeviceError {
  if (error instanceof AgentDeviceError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new AgentDeviceError(ERROR_CODE.commandFailed, message);
}
