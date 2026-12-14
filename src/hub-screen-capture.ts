import WebSocket from "ws";

import { HubVideoMapper, parseHubPacket } from "./hub-video.js";
import {
  ScreenNotSupportedError,
  ScreenUnavailableError,
  type PhysicalDriverDevice,
  type ScreenCapture,
  type ScreenFeed,
  type ScreenSettings,
  type VirtualDriverDevice,
} from "./simlock-internal.js";
import { deviceName } from "./device-data.js";
import type { X86simCli } from "./x86sim-cli.js";

const HUB_STATUS_PATH = "/api/status";
const HUB_STATUS_TIMEOUT_MS = 3_000;
const HUB_MIN_WIDTH = 160;
const HUB_MAX_WIDTH = 2048;
const HUB_QUALITY_MEDIUM = 1;
const CLOSE_TIMEOUT_MS = 2_000;

export function hubDeviceId(name: string): string {
  return `device-a64-${name}`;
}

export function streamWidth(
  screen: { readonly width: number; readonly height: number },
  settings: ScreenSettings,
): number {
  const longest = Math.max(screen.width, screen.height);
  const scale = Math.min(1, settings.maxDimension / longest);
  return Math.min(HUB_MAX_WIDTH, Math.max(HUB_MIN_WIDTH, Math.floor(screen.width * scale)));
}

export class HubScreenCapture implements ScreenCapture {
  readonly #hubUrl: URL;
  readonly #cli: X86simCli;

  constructor(options: { readonly hubUrl: string; readonly cli: X86simCli }) {
    this.#hubUrl = new URL(options.hubUrl);
    this.#cli = options.cli;
  }

  async unavailable(): Promise<string | undefined> {
    try {
      const response = await fetch(new URL(HUB_STATUS_PATH, this.#hubUrl), {
        signal: AbortSignal.timeout(HUB_STATUS_TIMEOUT_MS),
      });
      return response.ok ? undefined : `The x86sim hub answered ${String(response.status)}`;
    } catch (error: unknown) {
      return `The x86sim hub at ${this.#hubUrl.href} is not reachable: ${String(error)}`;
    }
  }

  async open(
    device: VirtualDriverDevice | PhysicalDriverDevice,
    settings: ScreenSettings,
    signal: AbortSignal,
  ): Promise<ScreenFeed> {
    if (device.physical) throw new ScreenNotSupportedError("x86sim has no physical devices");
    const name = deviceName(device);
    const screen = await this.#cli.screen(name);
    const url = new URL(`/ws/${hubDeviceId(name)}`, this.#hubUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("codec", "h264");
    url.searchParams.set("w", String(streamWidth(screen, settings)));
    url.searchParams.set("fps", String(settings.fps));
    url.searchParams.set("q", String(HUB_QUALITY_MEDIUM));
    const socket = await connect(url, signal);
    const mapper = new HubVideoMapper(settings.fps);
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> =>
      (closing ??= new Promise<void>((resolve) => {
        if (socket.readyState === WebSocket.CLOSED) return resolve();
        const timer = setTimeout(() => {
          socket.terminate();
          resolve();
        }, CLOSE_TIMEOUT_MS);
        socket.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.close();
      }));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        socket.on("message", (data, isBinary) => {
          if (!isBinary) return;
          const packet = parseHubPacket(new Uint8Array(data as Buffer));
          if (packet === undefined) return;
          try {
            for (const frame of mapper.map(packet)) controller.enqueue(frame);
          } catch (error: unknown) {
            controller.error(error);
            void close();
          }
        });
        socket.once("close", () => {
          try {
            controller.close();
          } catch {
            // The stream was already closed or errored.
          }
        });
        socket.once("error", (error) => controller.error(error));
      },
      cancel: () => close(),
    });
    return { body, close };
  }
}

function connect(url: URL, signal: AbortSignal): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const abort = () => {
      socket.terminate();
      reject(new ScreenUnavailableError("The screen open was cancelled"));
    };
    signal.addEventListener("abort", abort, { once: true });
    socket.once("open", () => {
      signal.removeEventListener("abort", abort);
      resolve(socket);
    });
    socket.once("error", (error) => {
      signal.removeEventListener("abort", abort);
      reject(new ScreenUnavailableError(`The x86sim hub refused the stream: ${error.message}`));
    });
  });
}
