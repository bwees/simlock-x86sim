import { AgentDeviceError, ERROR_CODE } from "./agent-device-error.js";

const DEFAULT_TTL_MS = 5 * 60_000;
const LEASE_ID = /^[0-9a-f]{16,128}$/;
const SCOPE_VALUE = /^[A-Za-z0-9._-]{1,128}$/;
const DEVICE_KEY_PREFIX = "ios:mobile:";
const DEFAULT_BACKEND = "ios-instance";
const DEFAULT_TENANT = "local";
const DEFAULT_RUN = "local";

export const LEASE_REASON = {
  expired: "LEASE_EXPIRED",
  idInUse: "LEASE_ID_IN_USE",
  notFound: "LEASE_NOT_FOUND",
} as const;

export interface Lease {
  readonly leaseId: string;
  readonly tenantId: string;
  readonly runId: string;
  readonly backend: string;
  readonly leaseProvider?: string;
  readonly clientId?: string;
  readonly deviceKey: string;
  readonly retainOnClose?: true;
  readonly createdAt: number;
  heartbeatAt: number;
  expiresAt: number;
  readonly ttlMs: number;
}

export interface LeaseReply {
  readonly lease: Readonly<Omit<Lease, "ttlMs">>;
}

function text(params: Readonly<Record<string, unknown>>, ...keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return undefined;
}

function leaseGone(reason: string): AgentDeviceError {
  return new AgentDeviceError(ERROR_CODE.unauthorized, "Lease is not active", {
    hint: "Refresh daemon metadata and retry the command.",
    reason,
  });
}

export function needsFallbackDevice(params: Readonly<Record<string, unknown>>): boolean {
  return text(params, "udid") === undefined && text(params, "deviceKey") === undefined;
}

export function udidOfDeviceKey(deviceKey: string): string | undefined {
  return deviceKey.startsWith(DEVICE_KEY_PREFIX) ? deviceKey.slice(DEVICE_KEY_PREFIX.length) : undefined;
}

export function tenantOf(params: Readonly<Record<string, unknown>>, header?: string): string {
  const meta = params["meta"];
  const metaTenant =
    typeof meta === "object" && meta !== null ? (meta as Record<string, unknown>)["tenantId"] : undefined;
  return text(params, "tenantId", "tenant") ?? (typeof metaTenant === "string" ? metaTenant : undefined) ?? header ?? DEFAULT_TENANT;
}

export function reply(lease: Lease): LeaseReply {
  const { ttlMs: _ttlMs, ...rest } = lease;
  return { lease: rest };
}

export class LeaseStore {
  readonly #leases = new Map<string, Lease>();
  readonly #maxTtlMs: number;
  readonly #now: () => number;

  constructor(maxTtlMs: number, now: () => number = Date.now) {
    this.#maxTtlMs = maxTtlMs;
    this.#now = now;
  }

  allocate(params: Readonly<Record<string, unknown>>, tenantId: string, fallbackUdid: string | undefined): { lease: Lease; reused: boolean } {
    const leaseId = text(params, "leaseId");
    if (leaseId === undefined || !LEASE_ID.test(leaseId)) {
      throw new AgentDeviceError(ERROR_CODE.invalidArgs, "lease.allocate needs a leaseId of 16-128 hex digits");
    }
    const runId = text(params, "runId") ?? DEFAULT_RUN;
    for (const value of [tenantId, runId]) {
      if (!SCOPE_VALUE.test(value)) {
        throw new AgentDeviceError(ERROR_CODE.invalidArgs, `Lease scope value ${value} is not valid`);
      }
    }
    const udid = text(params, "udid") ?? (text(params, "deviceKey") === undefined ? fallbackUdid : undefined);
    const deviceKey = udid === undefined ? text(params, "deviceKey") : `${DEVICE_KEY_PREFIX}${udid}`;
    if (deviceKey === undefined) {
      throw new AgentDeviceError(ERROR_CODE.deviceNotFound, "lease.allocate names no device and no x86sim device is running");
    }
    const now = this.#now();
    const ttlMs = this.#ttl(params);
    const existing = this.#live(leaseId);
    if (existing !== undefined) {
      if (existing.tenantId !== tenantId || existing.deviceKey !== deviceKey) throw leaseGone(LEASE_REASON.idInUse);
      existing.heartbeatAt = now;
      existing.expiresAt = now + existing.ttlMs;
      return { lease: existing, reused: true };
    }
    const leaseProvider = text(params, "leaseProvider", "provider");
    const clientId = text(params, "clientId");
    const lease: Lease = {
      backend: text(params, "backend", "leaseBackend") ?? DEFAULT_BACKEND,
      createdAt: now,
      deviceKey,
      expiresAt: now + ttlMs,
      heartbeatAt: now,
      leaseId,
      runId,
      tenantId,
      ttlMs,
      ...(leaseProvider === undefined ? {} : { leaseProvider }),
      ...(clientId === undefined ? {} : { clientId }),
      ...(params["retainOnClose"] === true ? { retainOnClose: true as const } : {}),
    };
    this.#leases.set(leaseId, lease);
    return { lease, reused: false };
  }

  heartbeat(params: Readonly<Record<string, unknown>>, tenantId: string): Lease {
    const lease = this.require(text(params, "leaseId"), tenantId);
    const now = this.#now();
    lease.heartbeatAt = now;
    lease.expiresAt = now + this.#ttl(params, lease.ttlMs);
    return lease;
  }

  release(leaseId: string | undefined, tenantId: string): boolean {
    const lease = leaseId === undefined ? undefined : this.#live(leaseId);
    if (lease === undefined || lease.tenantId !== tenantId) return false;
    this.#leases.delete(lease.leaseId);
    return true;
  }

  require(leaseId: string | undefined, tenantId: string): Lease {
    const lease = leaseId === undefined ? undefined : this.#leases.get(leaseId);
    if (lease === undefined || lease.tenantId !== tenantId) throw leaseGone(LEASE_REASON.notFound);
    if (lease.expiresAt <= this.#now()) {
      this.#leases.delete(lease.leaseId);
      throw leaseGone(LEASE_REASON.expired);
    }
    return lease;
  }

  touch(lease: Lease): void {
    const now = this.#now();
    lease.heartbeatAt = now;
    lease.expiresAt = Math.max(lease.expiresAt, now + lease.ttlMs);
  }

  all(): readonly Lease[] {
    return [...this.#leases.values()].filter((lease) => lease.expiresAt > this.#now());
  }

  #live(leaseId: string): Lease | undefined {
    const lease = this.#leases.get(leaseId);
    if (lease !== undefined && lease.expiresAt <= this.#now()) {
      this.#leases.delete(leaseId);
      return undefined;
    }
    return lease;
  }

  #ttl(params: Readonly<Record<string, unknown>>, fallback = DEFAULT_TTL_MS): number {
    const requested = params["ttlMs"];
    const ttl = typeof requested === "number" && Number.isFinite(requested) && requested > 0 ? requested : fallback;
    return Math.min(ttl, this.#maxTtlMs);
  }
}
