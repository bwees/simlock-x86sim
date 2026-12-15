import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";

import { AgentDeviceError, ERROR_CODE } from "./agent-device-error.js";
import { ArtifactStore } from "./artifact-store.js";
import { CommandRunner } from "./commands.js";
import { writeDaemonRecord } from "./daemon-record.js";
import { DeviceDirectory } from "./device-directory.js";
import { startDaemonServer, type DaemonHandlers } from "./http-server.js";
import { LeaseStore, needsFallbackDevice, reply, tenantOf } from "./leases.js";
import { SessionStore } from "./sessions.js";
import { x86simCli } from "../settings.js";

const STATE_DIR_ENV = "AGENT_DEVICE_STATE_DIR";
const MAX_TTL_ENV = "AGENT_DEVICE_LEASE_MAX_TTL_MS";
const DEFAULT_MAX_TTL_MS = 24 * 60 * 60_000;
const RPC_PROTOCOL_VERSION = 3;
const LEASE_BACKENDS = ["ios-instance", "ios-simulator"] as const;
const TOKEN_BYTES = 24;
const PRIVATE_FOLDER_MODE = 0o700;
const SHIM_PACKAGE = new URL("../../agent-device-shim/package.json", import.meta.url);
const STOP_SIGNALS = ["SIGINT", "SIGTERM"] as const;

async function daemonVersion(): Promise<string> {
  const { version } = JSON.parse(await readFile(SHIM_PACKAGE, "utf8")) as { version: string };
  return version;
}

async function main(): Promise<void> {
  const stateDir = process.env[STATE_DIR_ENV];
  if (stateDir === undefined || stateDir === "") throw new Error(`Set ${STATE_DIR_ENV}`);
  await mkdir(stateDir, { mode: PRIVATE_FOLDER_MODE, recursive: true });
  const maxTtl = Number(process.env[MAX_TTL_ENV]);
  const version = await daemonVersion();
  const cli = x86simCli();
  const leases = new LeaseStore(maxTtl > 0 ? maxTtl : DEFAULT_MAX_TTL_MS);
  const devices = new DeviceDirectory(cli);
  const sessions = new SessionStore();
  const artifacts = new ArtifactStore(stateDir);
  await artifacts.clear();
  const commands = new CommandRunner({ artifacts, cli, devices, leases, sessions });

  const handlers: DaemonHandlers = {
    artifact(id, context) {
      const found = artifacts.take(id, context.tenantHeader);
      return found === undefined ? undefined : { ...found, served: () => artifacts.discard(found) };
    },
    async call(request, context) {
      const tenantId = tenantOf(request.params, context.tenantHeader);
      switch (request.method) {
        case "lease.allocate": {
          const fallback = needsFallbackDevice(request.params) ? (await devices.firstBooted()).udid : undefined;
          const { lease, reused } = leases.allocate(request.params, tenantId, fallback);
          return { ...reply(lease), reused };
        }
        case "lease.heartbeat":
          return reply(leases.heartbeat(request.params, tenantId));
        case "lease.release": {
          const leaseId = request.params["leaseId"];
          const released = leases.release(typeof leaseId === "string" ? leaseId : undefined, tenantId);
          if (released && typeof leaseId === "string") sessions.closeLease(leaseId);
          return released ? { released } : { absent: true, released };
        }
        case "command":
          return commands.run(request.params, tenantId);
        default:
          throw new AgentDeviceError(ERROR_CODE.invalidArgs, `Unknown method ${request.method}`);
      }
    },
    health: {
      capabilities: [],
      instanceId: randomUUID(),
      leaseBackends: LEASE_BACKENDS,
      rpcProtocolVersion: RPC_PROTOCOL_VERSION,
      version,
    },
  };

  const token = randomBytes(TOKEN_BYTES).toString("hex");
  const server = await startDaemonServer(token, handlers);
  const { port } = server.address() as AddressInfo;
  await writeDaemonRecord({ httpPort: port, pid: process.pid, stateDir, token, version });

  for (const signal of STOP_SIGNALS) {
    process.once(signal, () => {
      server.close();
      void artifacts.clear().finally(() => process.exit(0));
    });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
