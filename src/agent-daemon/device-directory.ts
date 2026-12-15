import { AgentDeviceError, ERROR_CODE } from "./agent-device-error.js";
import type { X86simCli, X86simDevice } from "../x86sim-cli.js";

const RUNNING = "running";
const OS_PREFIX = /^iOS\s+/;
const PLATFORM = "ios";
const KIND = "simulator";
const TARGET = "mobile";

export interface DeviceEntry {
  readonly platform: typeof PLATFORM;
  readonly id: string;
  readonly name: string;
  readonly kind: typeof KIND;
  readonly target: typeof TARGET;
  readonly booted: boolean;
  readonly model: string;
  readonly osVersion: string;
}

export interface ResolvedDevice {
  readonly name: string;
  readonly udid: string;
  readonly entry: DeviceEntry;
  readonly pixelsPerPoint: number;
}

/** Finds x86sim devices by the UDID that Simlock and agent-device use. */
export class DeviceDirectory {
  readonly #cli: X86simCli;
  readonly #udids = new Map<string, string>();

  constructor(cli: X86simCli) {
    this.#cli = cli;
  }

  async list(): Promise<readonly ResolvedDevice[]> {
    const devices = await this.#cli.listDevices();
    const resolved = await Promise.all(devices.map((device) => this.#resolve(device).catch(() => undefined)));
    return resolved.filter((device): device is ResolvedDevice => device !== undefined);
  }

  async byUdid(udid: string): Promise<ResolvedDevice> {
    const known = this.#udids.get(udid);
    const devices = await this.#cli.listDevices();
    const cached = known === undefined ? undefined : devices.find((device) => device.name === known);
    if (cached !== undefined) return this.#resolve(cached);
    for (const device of devices) {
      const resolved = await this.#resolve(device).catch(() => undefined);
      if (resolved?.udid === udid) return resolved;
    }
    throw new AgentDeviceError(ERROR_CODE.deviceNotFound, `No x86sim device has UDID ${udid}`);
  }

  async firstBooted(): Promise<ResolvedDevice> {
    const booted = (await this.list()).find((device) => device.entry.booted);
    if (booted === undefined) {
      throw new AgentDeviceError(ERROR_CODE.deviceNotFound, "No x86sim device is running", {
        hint: "Lease a device through Simlock, or pass --udid.",
      });
    }
    return booted;
  }

  async #resolve(device: X86simDevice): Promise<ResolvedDevice> {
    const screen = await this.#cli.screen(device.name);
    this.#udids.set(screen.udid, device.name);
    return {
      entry: {
        booted: device.state === RUNNING,
        id: screen.udid,
        kind: KIND,
        model: device.model,
        name: device.model,
        osVersion: device.os.replace(OS_PREFIX, ""),
        platform: PLATFORM,
        target: TARGET,
      },
      name: device.name,
      pixelsPerPoint: screen.scale,
      udid: screen.udid,
    };
  }
}
