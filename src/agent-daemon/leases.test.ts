import { describe, expect, it } from "vitest";

import { LeaseStore, reply } from "./leases.js";

const LEASE_ID = "0123456789abcdef0123456789abcdef";
const UDID = "20F91523-1165-5BB4-B40F-42BA8788EA7A";
const TENANT = "tenant1";
const TTL_MS = 1000;
const MAX_TTL_MS = 10_000;

function store(clock: { now: number }): LeaseStore {
  return new LeaseStore(MAX_TTL_MS, () => clock.now);
}

const allocate = { backend: "ios-instance", clientId: "c1", leaseId: LEASE_ID, leaseProvider: "proxy", runId: "run-1", ttlMs: TTL_MS, udid: UDID };

describe("LeaseStore", () => {
  it("echoes the scope and builds the device key from the udid", () => {
    const { lease, reused } = store({ now: 5 }).allocate(allocate, TENANT, undefined);
    expect(reused).toBe(false);
    expect(reply(lease).lease).toEqual({
      backend: "ios-instance",
      clientId: "c1",
      createdAt: 5,
      deviceKey: `ios:mobile:${UDID}`,
      expiresAt: 5 + TTL_MS,
      heartbeatAt: 5,
      leaseId: LEASE_ID,
      leaseProvider: "proxy",
      runId: "run-1",
      tenantId: TENANT,
    });
  });

  it("reuses a live lease that is allocated again with the same id", () => {
    const clock = { now: 0 };
    const leases = store(clock);
    leases.allocate(allocate, TENANT, undefined);
    clock.now = 500;
    const again = leases.allocate(allocate, TENANT, undefined);
    expect(again.reused).toBe(true);
    expect(again.lease.expiresAt).toBe(500 + TTL_MS);
  });

  it("caps the time to live", () => {
    const { lease } = store({ now: 0 }).allocate({ ...allocate, ttlMs: MAX_TTL_MS * 2 }, TENANT, undefined);
    expect(lease.expiresAt).toBe(MAX_TTL_MS);
  });

  it("reports an expired lease as gone", () => {
    const clock = { now: 0 };
    const leases = store(clock);
    leases.allocate(allocate, TENANT, undefined);
    clock.now = TTL_MS + 1;
    expect(() => leases.heartbeat({ leaseId: LEASE_ID }, TENANT)).toThrow(
      expect.objectContaining({ code: "UNAUTHORIZED", details: expect.objectContaining({ reason: "LEASE_EXPIRED" }) }),
    );
  });

  it("hides a lease from another tenant", () => {
    const leases = store({ now: 0 });
    leases.allocate(allocate, TENANT, undefined);
    expect(() => leases.require(LEASE_ID, "other")).toThrow(/Lease is not active/);
    expect(leases.release(LEASE_ID, "other")).toBe(false);
    expect(leases.release(LEASE_ID, TENANT)).toBe(true);
  });

  it("uses the fallback device when the request names none", () => {
    const { udid: _udid, ...withoutUdid } = allocate;
    const { lease } = store({ now: 0 }).allocate(withoutUdid, TENANT, "AAAA");
    expect(lease.deviceKey).toBe("ios:mobile:AAAA");
  });
});
