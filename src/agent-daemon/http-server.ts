import { timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { AgentDeviceError, asAgentDeviceError, ERROR_CODE } from "./agent-device-error.js";
import { errorReply, parseJsonRpc, successReply, type JsonRpcRequest } from "./json-rpc.js";

const LOOPBACK = "127.0.0.1";
const HEALTH_PATH = "/health";
const RPC_PATH = "/rpc";
const ARTIFACTS_PREFIX = "/artifacts/";
const BEARER = /^Bearer\s+(.+)$/i;
const TOKEN_HEADER = "x-agent-device-token";
const TENANT_HEADER = "x-agent-device-tenant";
const MAX_BODY_BYTES = 1024 * 1024;
const HTTP_STATUS = {
  ok: 200,
  badRequest: 400,
  unauthorized: 401,
  notFound: 404,
  tooLarge: 413,
  serverError: 500,
} as const;
const JSON_TYPE = "application/json";

export interface HealthInfo {
  readonly version: string;
  readonly instanceId: string;
  readonly capabilities: readonly string[];
  readonly leaseBackends: readonly string[];
  readonly rpcProtocolVersion: number;
}

export interface RpcContext {
  readonly tenantHeader: string | undefined;
}

export interface Artifact {
  readonly path: string;
  readonly contentType: string;
  served(): Promise<void>;
}

export interface DaemonHandlers {
  readonly health: HealthInfo;
  call(request: JsonRpcRequest, context: RpcContext): Promise<unknown>;
  artifact(id: string, context: RpcContext): Artifact | undefined;
}

function tokenMatches(expected: Buffer, given: string | undefined): boolean {
  if (given === undefined) return false;
  const actual = Buffer.from(given.trim());
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function headerToken(request: IncomingMessage): string | undefined {
  const bearer = BEARER.exec(request.headers.authorization ?? "")?.[1];
  const header = request.headers[TOKEN_HEADER];
  return bearer ?? (typeof header === "string" ? header : undefined);
}

function readBody(request: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        request.destroy();
        resolve(undefined);
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": JSON_TYPE });
  response.end(JSON.stringify(body));
}

export function startDaemonServer(token: string, handlers: DaemonHandlers): Promise<Server> {
  const expected = Buffer.from(token);

  async function rpc(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const text = await readBody(request);
    if (text === undefined) {
      sendJson(response, HTTP_STATUS.tooLarge, { error: "request body too large", ok: false });
      return;
    }
    const call = parseJsonRpc(text);
    if (call === undefined) {
      sendJson(response, HTTP_STATUS.badRequest, { error: "send one JSON-RPC request", ok: false });
      return;
    }
    const bodyToken = call.params["token"];
    if (!tokenMatches(expected, headerToken(request)) && !tokenMatches(expected, typeof bodyToken === "string" ? bodyToken : undefined)) {
      const refused = new AgentDeviceError(ERROR_CODE.unauthorized, "Invalid daemon token");
      sendJson(response, HTTP_STATUS.unauthorized, errorReply(call.id, refused));
      return;
    }
    const tenant = request.headers[TENANT_HEADER];
    try {
      const data = await handlers.call(call, { tenantHeader: typeof tenant === "string" ? tenant : undefined });
      sendJson(response, HTTP_STATUS.ok, successReply(call.id, data));
    } catch (error: unknown) {
      sendJson(response, HTTP_STATUS.serverError, errorReply(call.id, asAgentDeviceError(error)));
    }
  }

  async function artifact(id: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!tokenMatches(expected, headerToken(request))) {
      sendJson(response, HTTP_STATUS.unauthorized, { error: "Invalid daemon token", ok: false });
      return;
    }
    const tenant = request.headers[TENANT_HEADER];
    const found = handlers.artifact(id, { tenantHeader: typeof tenant === "string" ? tenant : undefined });
    if (found === undefined) {
      sendJson(response, HTTP_STATUS.notFound, { error: "Artifact not found", ok: false });
      return;
    }
    const { size } = await stat(found.path);
    response.writeHead(HTTP_STATUS.ok, { "content-length": size, "content-type": found.contentType });
    response.once("close", () => void found.served());
    createReadStream(found.path).pipe(response);
  }

  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://daemon").pathname;
    const work =
      request.method === "GET" && path === HEALTH_PATH
        ? Promise.resolve(
            sendJson(response, HTTP_STATUS.ok, {
              ...handlers.health,
              ok: true,
              service: "agent-device-daemon",
            }),
          )
        : request.method === "POST" && path === RPC_PATH
          ? rpc(request, response)
          : request.method === "GET" && path.startsWith(ARTIFACTS_PREFIX)
            ? artifact(decodeURIComponent(path.slice(ARTIFACTS_PREFIX.length)), request, response)
            : Promise.resolve(sendJson(response, HTTP_STATUS.notFound, { error: "Not found", ok: false }));
    work.catch((error: unknown) => {
      if (!response.headersSent) {
        sendJson(response, HTTP_STATUS.serverError, { error: String(error), ok: false });
      } else {
        response.destroy();
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, LOOPBACK, () => resolve(server));
  });
}
