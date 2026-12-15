import type { AgentDeviceError } from "./agent-device-error.js";

export const JSON_RPC_VERSION = "2.0";
const SERVER_ERROR = -32000;
const METHOD_PREFIX = /^agent[_-]device\./;

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export function parseJsonRpc(text: string): JsonRpcRequest | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const body = parsed as Record<string, unknown>;
  if (typeof body["method"] !== "string") return undefined;
  const params = body["params"];
  const id = body["id"];
  return {
    id: typeof id === "string" || typeof id === "number" ? id : null,
    method: body["method"].replace(METHOD_PREFIX, ""),
    params:
      typeof params === "object" && params !== null && !Array.isArray(params)
        ? (params as Record<string, unknown>)
        : {},
  };
}

export function successReply(id: JsonRpcId, data: unknown): unknown {
  return { id, jsonrpc: JSON_RPC_VERSION, result: { data, ok: true } };
}

export function errorReply(id: JsonRpcId, error: AgentDeviceError): unknown {
  const { hint, retriable, ...details } = error.details;
  return {
    error: {
      code: SERVER_ERROR,
      data: {
        code: error.code,
        message: error.message,
        ...(hint === undefined ? {} : { hint }),
        ...(retriable === undefined ? {} : { retriable }),
        ...(Object.keys(details).length === 0 ? {} : { details }),
      },
      message: error.message,
    },
    id,
    jsonrpc: JSON_RPC_VERSION,
  };
}
