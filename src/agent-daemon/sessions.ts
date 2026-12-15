import { AgentDeviceError, ERROR_CODE } from "./agent-device-error.js";
import type { ResolvedDevice } from "./device-directory.js";
import { refNumber, type IssuedNode } from "./snapshot-nodes.js";

export interface Session {
  readonly key: string;
  readonly name: string;
  readonly tenantId: string;
  device: ResolvedDevice;
  leaseId?: string;
  appBundleId?: string;
  appName?: string;
  issued: readonly IssuedNode[];
  generation: number;
}

export class SessionStore {
  readonly #sessions = new Map<string, Session>();

  static key(tenantId: string, name: string): string {
    return `${tenantId}:${name}`;
  }

  find(tenantId: string, name: string): Session | undefined {
    return this.#sessions.get(SessionStore.key(tenantId, name));
  }

  require(tenantId: string, name: string): Session {
    const session = this.find(tenantId, name);
    if (session === undefined) {
      throw new AgentDeviceError(
        ERROR_CODE.sessionNotFound,
        "No active session. Run agent-device open <app> first, then retry the command.",
        { dispatched: "no" },
      );
    }
    return session;
  }

  open(tenantId: string, name: string, device: ResolvedDevice, leaseId: string | undefined): { session: Session; reused: boolean } {
    const existing = this.find(tenantId, name);
    if (existing !== undefined && existing.device.udid === device.udid) {
      if (leaseId !== undefined) existing.leaseId = leaseId;
      return { reused: true, session: existing };
    }
    const session: Session = {
      device,
      generation: 0,
      issued: [],
      key: SessionStore.key(tenantId, name),
      name,
      tenantId,
      ...(leaseId === undefined ? {} : { leaseId }),
    };
    this.#sessions.set(session.key, session);
    return { reused: false, session };
  }

  close(session: Session): void {
    this.#sessions.delete(session.key);
  }

  closeLease(leaseId: string): void {
    for (const [key, session] of this.#sessions) {
      if (session.leaseId === leaseId) this.#sessions.delete(key);
    }
  }

  remember(session: Session, issued: readonly IssuedNode[]): number {
    session.issued = issued;
    session.generation += 1;
    return session.generation;
  }

  resolveRef(session: Session, ref: string): IssuedNode {
    const number = refNumber(ref);
    const issued = number === undefined ? undefined : session.issued[number - 1];
    if (issued === undefined) {
      throw new AgentDeviceError(
        ERROR_CODE.commandFailed,
        `Ref ${ref} was not issued by the current ref frame`,
        { hint: "Run agent-device snapshot -i and use a ref from it." },
      );
    }
    return issued;
  }
}
