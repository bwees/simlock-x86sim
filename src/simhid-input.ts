import { createConnection, type Socket } from "node:net";

import { deviceName } from "./device-data.js";
import type {
  DeviceInput,
  DeviceInputFactory,
  InputMessage,
  InputScreenConfig,
  PhysicalDriverDevice,
  UnavailableDeviceInput,
  VirtualDriverDevice,
} from "./simlock-internal.js";
import type { X86simCli } from "./x86sim-cli.js";

const TOUCH_PHASE = { begin: "down", end: "up", move: "move" } as const;
const KEY_PHASE = { down: "down", up: "up" } as const;
const ORIENTATION = {
  landscape_left: "landscapeLeft",
  landscape_right: "landscapeRight",
  portrait: "portrait",
  portrait_upside_down: "portraitUpsideDown",
} as const;
const SCREEN_CENTER = 0.5;
const WHEEL_IDLE_MS = 150;

type ButtonName = Extract<InputMessage, { kind: "button" }>["button"];

function pressButton(name: string): readonly string[] {
  return [`button ${name} down`, `button ${name} up`];
}

const BUTTON_LINES: Readonly<Record<ButtonName, readonly string[]>> = {
  app_switcher: ["appswitcher"],
  back: [],
  home: pressButton("home"),
  lock: pressButton("lock"),
};

export function simhidLines(
  message: InputMessage,
  screen: { readonly width: number; readonly height: number },
): readonly string[] {
  switch (message.kind) {
    case "touch":
      return [`touch ${TOUCH_PHASE[message.type]} ${String(message.x)} ${String(message.y)}`];
    case "button":
      return BUTTON_LINES[message.button];
    case "key":
      return [`key ${KEY_PHASE[message.type]} ${String(message.usage)}`];
    case "orientation":
      return [`orientation ${ORIENTATION[message.orientation]}`];
    case "scroll": {
      const x = message.x ?? SCREEN_CENTER;
      const y = message.y ?? SCREEN_CENTER;
      const dx = Math.round(message.dx * screen.width);
      const dy = Math.round(message.dy * screen.height);
      return [
        `wheel px ${String(dx)} ${String(dy)} ${String(x)} ${String(y)} ${String(screen.width)} ${String(screen.height)}`,
      ];
    }
  }
}

class SimhidInput implements DeviceInput {
  readonly #socket: Socket;
  readonly #config: InputScreenConfig;
  readonly #failed = new Set<(error: Error) => void>();
  #wheelEnd: NodeJS.Timeout | undefined;

  constructor(socket: Socket, config: InputScreenConfig) {
    this.#socket = socket;
    this.#config = config;
    socket.resume();
    socket.on("error", (error) => {
      for (const listener of this.#failed) listener(error);
    });
  }

  async send(message: InputMessage): Promise<void> {
    const lines = simhidLines(message, this.#config);
    if (message.kind === "scroll") this.#scheduleWheelEnd();
    if (lines.length > 0) await this.#write(lines);
  }

  onConfig(listener: (config: InputScreenConfig) => void): () => void {
    listener(this.#config);
    return () => undefined;
  }

  onFailed(listener: (error: Error) => void): () => void {
    this.#failed.add(listener);
    return () => this.#failed.delete(listener);
  }

  async close(): Promise<void> {
    clearTimeout(this.#wheelEnd);
    await new Promise<void>((resolve) => this.#socket.end(resolve));
  }

  #scheduleWheelEnd(): void {
    clearTimeout(this.#wheelEnd);
    this.#wheelEnd = setTimeout(() => void this.#write(["wheel end"]), WHEEL_IDLE_MS);
  }

  #write(lines: readonly string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#socket.write(`${lines.join("\n")}\n`, (error) => (error ? reject(error) : resolve()));
    });
  }
}

export class SimhidInputFactory implements DeviceInputFactory {
  readonly #cli: X86simCli;

  constructor(cli: X86simCli) {
    this.#cli = cli;
  }

  async open(
    device: VirtualDriverDevice | PhysicalDriverDevice,
    signal: AbortSignal,
  ): Promise<DeviceInput | UnavailableDeviceInput> {
    if (device.physical) return { unavailable: "x86sim has no physical devices" };
    const name = deviceName(device);
    const screen = await this.#cli.screen(name);
    const socket = await new Promise<Socket>((resolve, reject) => {
      const connection = createConnection(this.#cli.hidSocketPath(name));
      const abort = () => {
        connection.destroy();
        reject(new Error("The input open was cancelled"));
      };
      signal.addEventListener("abort", abort, { once: true });
      connection.once("connect", () => {
        signal.removeEventListener("abort", abort);
        resolve(connection);
      });
      connection.once("error", (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      });
    });
    return new SimhidInput(socket, {
      height: screen.height,
      orientation: "portrait",
      width: screen.width,
    });
  }
}
