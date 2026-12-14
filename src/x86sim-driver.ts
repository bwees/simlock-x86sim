import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";

import { deviceName, type X86simDeviceData } from "./device-data.js";
import { HubScreenCapture } from "./hub-screen-capture.js";
import { PASSTHROUGH_TOOLS, x86simPassthrough } from "./passthrough.js";
import { SimhidInputFactory } from "./simhid-input.js";
import {
  BootTimeoutError,
  ComponentNotOwnedError,
  DriverCrashError,
  RuntimeMissingError,
  UnknownModelError,
  type ComponentInstallResult,
  type ComponentRemoval,
  type DeviceClass,
  type Driver,
  type DriverCatalogEntry,
  type DriverComponent,
  type DriverDevice,
  type DriverEstimate,
  type DriverReality,
  type DriverSource,
  type DriverToolVersion,
  type EnrolledPhysical,
  type ExactDeviceRequest,
  type InstalledComponent,
  type ObservedDevice,
  type ObservedRunState,
  type PassthroughCommand,
  type PhysicalDriverDevice,
  type PhysicalInspection,
  type PresentPhysical,
  type ReclaimResult,
  type VirtualDriverDevice,
  type VirtualSpec,
} from "./simlock-internal.js";
import { X86simCli, type X86simDevice, type X86simModel } from "./x86sim-cli.js";

const PROVISION_ESTIMATE_MS = 5_000;
const BOOT_ESTIMATE_MS = 90_000;
const BOOT_TIMEOUT_MS = 6 * 60_000;
const DEVICE_SUFFIX_LENGTH = 8;
const X86SIM_STATE_RUNNING = "running";
const X86SIM_STATE_OFF = "off";
const X86SIM_INPUT_READY = "ready";
const VIRTUAL_RECLAIM_REFUSAL = "x86sim virtual devices are not reclaimed";

const MODEL_CLASS_PREFIXES: readonly (readonly [string, DeviceClass])[] = [
  ["iPhone", "phone"],
  ["iPad", "tablet"],
];

export interface X86simDriverOptions {
  readonly cli: X86simCli;
  readonly hubUrl: string;
  readonly devicePrefix: string;
  readonly defaultModels: Readonly<Partial<Record<DeviceClass, readonly string[]>>>;
}

function classOf(model: string): DeviceClass | undefined {
  return MODEL_CLASS_PREFIXES.find(([prefix]) => model.startsWith(prefix))?.[1];
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function runStateOf(device: X86simDevice): ObservedRunState {
  if (device.state === X86SIM_STATE_RUNNING) return "running";
  if (device.state === X86SIM_STATE_OFF) return "stopped";
  return "transitioning";
}

export class X86simDriver implements Driver {
  readonly platform = "ios" as const;
  readonly defaultModels: Readonly<Partial<Record<DeviceClass, readonly string[]>>>;
  readonly deviceRoot: string;
  readonly componentFootprint: { readonly path: string; readonly bytes: number };
  readonly screenCapture: HubScreenCapture;
  readonly input: SimhidInputFactory;
  readonly #cli: X86simCli;
  readonly #prefix: string;

  constructor(options: X86simDriverOptions) {
    this.#cli = options.cli;
    this.#prefix = options.devicePrefix;
    this.defaultModels = options.defaultModels;
    this.deviceRoot = options.cli.deviceDirectory;
    this.componentFootprint = { bytes: 0, path: options.cli.deviceDirectory };
    this.screenCapture = new HubScreenCapture({ cli: options.cli, hubUrl: options.hubUrl });
    this.input = new SimhidInputFactory(options.cli);
  }

  async revalidateRoot(): Promise<void> {
    const details = await stat(this.deviceRoot);
    if (!details.isDirectory()) {
      throw new DriverCrashError(`The x86sim device folder ${this.deviceRoot} is not a folder`);
    }
  }

  async resolveSpec(request: ExactDeviceRequest): Promise<VirtualSpec> {
    const models = await this.#iosModels();
    if (!models.some((model) => model.name === request.model)) {
      throw new UnknownModelError(this.platform, request.model);
    }
    const runtimes = await this.#runtimes();
    const osVersion = request.osVersion ?? runtimes.at(-1);
    if (osVersion === undefined || !runtimes.includes(osVersion)) {
      throw new RuntimeMissingError(this.platform, osVersion ?? "default", { downloadable: false });
    }
    return { model: request.model, osVersion, physical: false, platform: this.platform };
  }

  async findComponent(component: string): Promise<InstalledComponent | undefined> {
    return (await this.#runtimes()).includes(component)
      ? { receipt: { x86simRuntime: component }, version: component }
      : undefined;
  }

  installComponent(component: string): Promise<ComponentInstallResult> {
    return Promise.reject(
      new DriverCrashError(
        `Install iOS ${component} with \`x86sim runtime fetch\` on the worker; this driver does not download runtimes`,
      ),
    );
  }

  async listComponents(): Promise<readonly DriverComponent[]> {
    return [];
  }

  removeComponent(): Promise<ComponentRemoval> {
    return Promise.reject(
      new ComponentNotOwnedError(this.platform, "x86sim runtimes are not Simlock components"),
    );
  }

  async provision(spec: VirtualSpec): Promise<DriverDevice> {
    const name = `${this.#prefix}${randomUUID().slice(0, DEVICE_SUFFIX_LENGTH)}`;
    await this.#cli.createDevice(spec.model, name);
    return this.#driverDevice(name);
  }

  async listSources(): Promise<readonly DriverSource[]> {
    return [];
  }

  async destroySource(): Promise<void> {}

  saveSource(): Promise<{ sourceId: string }> {
    return Promise.reject(new DriverCrashError("x86sim devices cannot be saved as sources yet"));
  }

  async makeReady(
    device: VirtualDriverDevice,
    options: { readonly purpose: "prepare" | "recover" | "confirm" },
  ): Promise<DriverDevice> {
    const name = deviceName(device);
    if (options.purpose === "confirm") {
      if (!this.#ready(await this.#cli.findDevice(name))) {
        throw new BootTimeoutError(device.deviceId, "the x86sim device is not at its home screen");
      }
      return this.#driverDevice(name);
    }
    try {
      const listed = await this.#cli.findDevice(name);
      if (listed?.state !== X86SIM_STATE_RUNNING) await this.#cli.startDevice(name);
      await this.#cli.waitHome(name, BOOT_TIMEOUT_MS);
    } catch (error: unknown) {
      throw BootTimeoutError.from(device.deviceId, error);
    }
    return this.#driverDevice(name);
  }

  reclaim(device: VirtualDriverDevice | PhysicalDriverDevice): Promise<ReclaimResult> {
    return Promise.reject(new DriverCrashError(`${VIRTUAL_RECLAIM_REFUSAL}: ${device.deviceId}`));
  }

  reclaimStrategy(): ReclaimResult["strategy"] {
    throw new DriverCrashError(VIRTUAL_RECLAIM_REFUSAL);
  }

  async shutdown(device: VirtualDriverDevice): Promise<void> {
    await this.#cli.stopDevice(deviceName(device));
  }

  async destroy(device: VirtualDriverDevice): Promise<void> {
    await this.#cli.deleteDevice(deviceName(device));
  }

  async listManaged(): Promise<DriverReality> {
    const owned = (await this.#cli.listDevices()).filter((device) =>
      device.name.startsWith(this.#prefix),
    );
    const devices: ObservedDevice[] = await Promise.all(
      owned.map(async (device) => ({
        ...(await this.#driverDevice(device.name)),
        runState: runStateOf(device),
      })),
    );
    const processes = devices
      .filter((device) => device.runState === "running")
      .map(({ runState: _runState, ...device }) => device);
    return { devices, processes };
  }

  async inspectPhysical(): Promise<PhysicalInspection> {
    return {
      enrollable: false,
      message: "x86sim serves only simulators",
      reason: "unsupported-kind",
    };
  }

  async listPresentPhysical(
    enrolled: readonly EnrolledPhysical[],
  ): Promise<readonly PresentPhysical[]> {
    return enrolled.map(({ driverDeviceId }) => ({
      driverDeviceId,
      present: false,
      reason: "not-present",
    }));
  }

  async listAttachedPhysical(): Promise<readonly string[]> {
    return [];
  }

  async listCatalog(): Promise<DriverCatalogEntry> {
    const [models, runtimes] = await Promise.all([this.#iosModels(), this.#runtimes()]);
    const names = models.map((model) => model.name);
    return {
      defaultRuntime: runtimes.at(-1),
      modelAliases: {},
      modelClasses: Object.fromEntries(
        models.flatMap((model) => {
          const modelClass = classOf(model.name);
          return modelClass === undefined ? [] : [[model.name, modelClass]];
        }),
      ),
      modelDetails: Object.fromEntries(models.map((model) => [model.name, { id: model.productId }])),
      modelRuntimes: Object.fromEntries(names.map((name) => [name, runtimes])),
      models: names,
      runtimes,
    };
  }

  estimate(estimate: DriverEstimate): number {
    switch (estimate.operation) {
      case "provision":
        return PROVISION_ESTIMATE_MS;
      case "boot":
        return BOOT_ESTIMATE_MS;
      case "reclaim":
        return 0;
    }
  }

  leaseEnvironment(): Readonly<Record<string, string>> {
    return {};
  }

  virtualLeaseEnvironment(): Readonly<Record<string, string>> {
    return {};
  }

  readonly passthroughTools: readonly string[] = PASSTHROUGH_TOOLS;

  async passthrough(
    tool: string,
    device: VirtualDriverDevice | PhysicalDriverDevice | undefined,
    args: readonly string[],
  ): Promise<PassthroughCommand> {
    const name = device === undefined || device.physical ? undefined : deviceName(device);
    return x86simPassthrough(tool, this.#cli.binary, name, args);
  }

  async toolVersions(): Promise<readonly DriverToolVersion[]> {
    const firstLine = (await this.#cli.run(["--version"])).split("\n")[0] ?? "";
    return [{ name: "x86sim", version: firstLine.trim() }];
  }

  async #iosModels(): Promise<readonly X86simModel[]> {
    return (await this.#cli.listModels()).filter((model) => classOf(model.name) !== undefined);
  }

  async #runtimes(): Promise<readonly string[]> {
    return [...(await this.#cli.listIosRuntimes())].sort(compareVersions);
  }

  #ready(device: X86simDevice | undefined): boolean {
    return (
      device?.state === X86SIM_STATE_RUNNING &&
      device.home &&
      device.input === X86SIM_INPUT_READY &&
      !device.hung
    );
  }

  async #driverDevice(name: string): Promise<DriverDevice> {
    const { udid } = await this.#cli.screen(name);
    return {
      address: udid,
      deviceId: name,
      driverData: { name } satisfies X86simDeviceData,
    };
  }
}
