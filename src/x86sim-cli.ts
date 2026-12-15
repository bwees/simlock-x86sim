import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const DEVICE_FOLDER_PREFIX = "device-a64-";
const SIM_ENV_FILE = "sim.env";
const DEFAULT_SCREEN_SCALE = 1;
const IOS_RUNTIME_FOLDER = /^ios-(\d+(?:\.\d+)*)-[^-]+-arm64$/;
const MODEL_LINE = /^(.+?)\s{2,}(\S+)\s+(\d+)x(\d+)\s+@(\d+)x\s*$/;

export type X86simRunState = "running" | "off" | "starting" | "stopping";

export interface X86simDevice {
  readonly id: string;
  readonly name: string;
  readonly model: string;
  readonly os: string;
  readonly state: X86simRunState | string;
  readonly home: boolean;
  readonly path: string;
  readonly input?: string;
  readonly hung: boolean;
}

export interface X86simModel {
  readonly name: string;
  readonly productId: string;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

export interface X86simScreen {
  readonly udid: string;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
}

export class X86simCommandError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly stderr: string,
    cause: unknown,
  ) {
    super(`x86sim ${args.join(" ")} failed: ${stderr.trim() || String(cause)}`);
    this.name = "X86simCommandError";
  }
}

export interface X86simCliOptions {
  readonly binary: string;
  readonly dataDirectory: string;
}

export class X86simCli {
  readonly #binary: string;
  readonly #dataDirectory: string;

  constructor(options: X86simCliOptions) {
    this.#binary = options.binary;
    this.#dataDirectory = options.dataDirectory;
  }

  get binary(): string {
    return this.#binary;
  }

  get deviceDirectory(): string {
    return join(this.#dataDirectory, "var");
  }

  run(args: readonly string[], timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(
        this.#binary,
        args,
        { maxBuffer: MAX_OUTPUT_BYTES, timeout: timeoutMs },
        (error, stdout, stderr) => {
          if (error) reject(new X86simCommandError(args, stderr, error));
          else resolve(stdout);
        },
      );
    });
  }

  async listDevices(): Promise<readonly X86simDevice[]> {
    const parsed = JSON.parse(await this.run(["device", "list", "--json"])) as {
      readonly phones?: readonly X86simDevice[];
    };
    return parsed.phones ?? [];
  }

  async findDevice(name: string): Promise<X86simDevice | undefined> {
    return (await this.listDevices()).find((device) => device.name === name);
  }

  async listModels(): Promise<readonly X86simModel[]> {
    const output = await this.run(["device", "models"]);
    return output.split("\n").flatMap((line): X86simModel[] => {
      const match = MODEL_LINE.exec(line);
      if (match === null) return [];
      const [, name, productId, width, height, scale] = match;
      if (name === undefined || productId === undefined) return [];
      return [
        {
          height: Number(height),
          name: name.trim(),
          productId,
          scale: Number(scale),
          width: Number(width),
        },
      ];
    });
  }

  async listIosRuntimes(): Promise<readonly string[]> {
    const folders = await readdir(join(this.#dataDirectory, "runtimes")).catch(() => []);
    return folders.flatMap((folder) => {
      const version = IOS_RUNTIME_FOLDER.exec(folder)?.[1];
      return version === undefined ? [] : [version];
    });
  }

  async createDevice(model: string, name: string): Promise<void> {
    await this.run(["device", "create", "--model", model, name]);
  }

  async startDevice(name: string): Promise<void> {
    await this.run(["aot", "--device", name, "sim", "start"]);
  }

  async waitHome(name: string, timeoutMs: number): Promise<void> {
    const seconds = Math.ceil(timeoutMs / 1000);
    await this.run(["--phone", name, "wait", "home", String(seconds)], timeoutMs + DEFAULT_TIMEOUT_MS);
  }

  async stopDevice(name: string): Promise<void> {
    await this.run(["aot", "--device", name, "sim", "stop"]);
  }

  async deleteDevice(name: string): Promise<void> {
    await this.run(["device", "delete", name, "--stop"]);
  }

  async screen(name: string): Promise<X86simScreen> {
    const text = await readFile(join(this.devicePath(name), SIM_ENV_FILE), "utf8");
    const values = new Map(
      text.split("\n").flatMap((line): [string, string][] => {
        const at = line.indexOf("=");
        return at < 0 ? [] : [[line.slice(0, at), line.slice(at + 1)]];
      }),
    );
    const udid = values.get("SIMULATOR_UDID");
    const width = Number(values.get("SIMULATOR_MAINSCREEN_WIDTH"));
    const height = Number(values.get("SIMULATOR_MAINSCREEN_HEIGHT"));
    const scale = Number(values.get("SIMULATOR_MAINSCREEN_SCALE") ?? DEFAULT_SCREEN_SCALE);
    if (udid === undefined || !(width > 0) || !(height > 0)) {
      throw new Error(`The ${SIM_ENV_FILE} of x86sim device ${name} has no UDID or screen size`);
    }
    return { height, scale: scale > 0 ? scale : DEFAULT_SCREEN_SCALE, udid, width };
  }

  devicePath(name: string): string {
    return join(this.deviceDirectory, `${DEVICE_FOLDER_PREFIX}${name}`);
  }

  hidSocketPath(name: string): string {
    return join(this.devicePath(name), "data", "simhid.sock");
  }
}
