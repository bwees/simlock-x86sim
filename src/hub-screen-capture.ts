import WebSocket from "ws";

import { HubVideoMapper, parseHubPacket } from "./hub-video.js";
import {
  encodeScreenFrame,
  SCREEN_FRAME_TAG,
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
const TICK_MS = 500;
const ALIVE_AFTER_MS = 4_000;
const KEYFRAME_REFRESH_MS = 4_000;
const REFRESH_GIVE_UP_MS = 5_000;
const ALIVE_FRAME = encodeScreenFrame(SCREEN_FRAME_TAG.alive, new Uint8Array(0));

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
    const stream = new HubStream(url, new HubVideoMapper(settings.fps));
    await stream.start(signal);
    return { body: stream.body, close: () => stream.close() };
  }
}

function closeSocket(socket: WebSocket): Promise<void> {
  return new Promise<void>((resolve) => {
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
  });
}

/**
 * One viewer stream from the hub. The hub sends a keyframe only when a connection starts and sends
 * nothing while the screen is still, but Simlock needs a keyframe at least every few seconds for
 * viewers that join later, and a frame of some kind before its silence bound. So this stream sends
 * an `alive` frame on a still screen, and it opens a new hub connection when the last keyframe is
 * old, then moves to that connection at its first keyframe.
 */
class HubStream {
  readonly body: ReadableStream<Uint8Array>;
  readonly #url: URL;
  readonly #mapper: HubVideoMapper;
  #controller!: ReadableStreamDefaultController<Uint8Array>;
  #current: WebSocket | undefined;
  #pending: WebSocket | undefined;
  #pendingSince = 0;
  #lastKeyframeAt = 0;
  #lastFrameAt = 0;
  #timer: NodeJS.Timeout | undefined;
  #closing: Promise<void> | undefined;

  constructor(url: URL, mapper: HubVideoMapper) {
    this.#url = url;
    this.#mapper = mapper;
    this.body = new ReadableStream<Uint8Array>({
      cancel: () => this.close(),
      start: (controller) => {
        this.#controller = controller;
      },
    });
  }

  async start(signal: AbortSignal): Promise<void> {
    this.#current = this.#watch(await connect(this.#url, signal));
    this.#timer = setInterval(() => this.#tick(), TICK_MS);
  }

  close(): Promise<void> {
    this.#closing ??= (async () => {
      clearInterval(this.#timer);
      const sockets = [this.#current, this.#pending].filter((socket) => socket !== undefined);
      this.#current = undefined;
      this.#pending = undefined;
      await Promise.all(sockets.map(closeSocket));
      this.#end();
    })();
    return this.#closing;
  }

  #watch(socket: WebSocket): WebSocket {
    socket.on("message", (data, isBinary) => {
      if (isBinary) this.#receive(socket, new Uint8Array(data as Buffer));
    });
    socket.once("close", () => {
      if (socket === this.#pending) this.#pending = undefined;
      if (socket === this.#current) void this.close();
    });
    socket.once("error", (error) => {
      if (socket === this.#current) this.#fail(error);
    });
    return socket;
  }

  #receive(socket: WebSocket, bytes: Uint8Array): void {
    const packet = parseHubPacket(bytes);
    if (packet === undefined) return;
    if (socket === this.#pending) {
      if (!packet.keyframe) return;
      const previous = this.#current;
      this.#current = socket;
      this.#pending = undefined;
      if (previous !== undefined) void closeSocket(previous);
    } else if (socket !== this.#current) {
      return;
    }
    try {
      const frames = this.#mapper.map(packet);
      for (const frame of frames) this.#controller.enqueue(frame);
      if (frames.length === 0) return;
      this.#lastFrameAt = Date.now();
      if (packet.keyframe) this.#lastKeyframeAt = this.#lastFrameAt;
    } catch (error: unknown) {
      this.#fail(error);
    }
  }

  #tick(): void {
    if (this.#lastKeyframeAt === 0 || this.#closing !== undefined) return;
    const now = Date.now();
    if (now - this.#lastFrameAt >= ALIVE_AFTER_MS) {
      this.#controller.enqueue(ALIVE_FRAME);
      this.#lastFrameAt = now;
    }
    if (this.#pending !== undefined && now - this.#pendingSince >= REFRESH_GIVE_UP_MS) {
      this.#pending.terminate();
      this.#pending = undefined;
    }
    if (this.#pending === undefined && now - this.#lastKeyframeAt >= KEYFRAME_REFRESH_MS) {
      this.#pendingSince = now;
      const refresh = new WebSocket(this.#url);
      this.#pending = this.#watch(refresh);
      refresh.once("error", () => refresh.terminate());
    }
  }

  #fail(error: unknown): void {
    try {
      this.#controller.error(error);
    } catch {
      // The stream already ended.
    }
    void this.close();
  }

  #end(): void {
    try {
      this.#controller.close();
    } catch {
      // The stream already ended or failed.
    }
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
