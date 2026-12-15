import type { X86simCli } from "../x86sim-cli.js";

const PHONE_FLAG = "--phone";
const AFTER_NONE = ["--after", "none"] as const;
const AGENT_TIMEOUT_MS = 120_000;
const MS_PER_SECOND = 1000;

export type Direction = "up" | "down" | "left" | "right";
export type SwipeGesture = Direction | "home" | "back";

export interface X86simElement {
  readonly ref: string;
  readonly role: string;
  readonly label?: string;
  readonly value?: string;
  readonly id?: string;
  readonly hint?: string;
  readonly frame?: readonly [number, number, number, number];
  readonly app?: string;
  readonly layer?: string;
  readonly container?: string;
  readonly selected?: boolean;
  readonly enabled?: boolean;
  readonly focused?: boolean;
  readonly checked?: boolean;
}

export interface X86simSnapshot {
  readonly screen: readonly [number, number];
  readonly front: readonly string[];
  readonly elements: readonly X86simElement[];
}

export interface X86simApp {
  readonly bundleId: string;
  readonly name: string;
  readonly type: string;
}

interface ListedApp {
  readonly ApplicationType?: string;
  readonly CFBundleDisplayName?: string;
  readonly CFBundleName?: string;
}

export interface TypeOptions {
  readonly into?: string;
  readonly clear?: boolean;
  readonly submit?: boolean;
}

/** Runs x86sim's agent commands on one device. */
export class X86simAgent {
  readonly #cli: X86simCli;
  readonly #name: string;

  constructor(cli: X86simCli, name: string) {
    this.#cli = cli;
    this.#name = name;
  }

  get name(): string {
    return this.#name;
  }

  async snapshot(): Promise<X86simSnapshot> {
    return JSON.parse(await this.#run(["snapshot", "--json"])) as X86simSnapshot;
  }

  async tap(target: string): Promise<void> {
    await this.#run(["tap", target, ...AFTER_NONE]);
  }

  async tapPixels(x: number, y: number): Promise<void> {
    await this.#run(["tap", String(Math.round(x)), String(Math.round(y))]);
  }

  async longPress(target: string, durationMs?: number): Promise<void> {
    const duration = durationMs === undefined ? [] : ["--ms", String(Math.round(durationMs))];
    await this.#run(["long-press", target, ...duration, ...AFTER_NONE]);
  }

  async type(text: string, options: TypeOptions = {}): Promise<void> {
    await this.#run([
      "type",
      text,
      ...(options.into === undefined ? [] : ["--into", options.into]),
      ...(options.clear === true ? ["--clear"] : []),
      ...(options.submit === true ? ["--submit"] : []),
    ]);
  }

  async scroll(direction: Direction, screens?: number, at?: string): Promise<void> {
    await this.#run([
      "scroll",
      direction,
      ...(screens === undefined ? [] : [String(screens)]),
      ...(at === undefined ? [] : ["--at", at]),
    ]);
  }

  async scrollTo(target: string): Promise<void> {
    await this.#run(["scroll-to", target]);
  }

  async swipe(gesture: SwipeGesture): Promise<void> {
    await this.#run(["swipe", gesture]);
  }

  async swipePixels(from: readonly [number, number], to: readonly [number, number], durationMs?: number): Promise<void> {
    await this.#run([
      "swipe",
      ...[...from, ...to].map((value) => String(Math.round(value))),
      ...(durationMs === undefined ? [] : [String(Math.round(durationMs))]),
    ]);
  }

  async pressButton(button: string): Promise<void> {
    await this.#run(["press", button]);
  }

  async home(): Promise<void> {
    await this.#run(["home"]);
  }

  async key(name: string): Promise<void> {
    await this.#run(["key", name]);
  }

  async dismissKeyboard(): Promise<void> {
    await this.#run(["dismiss"]);
  }

  async openUrl(url: string): Promise<void> {
    await this.#run(["openurl", url]);
  }

  async launch(bundleId: string, relaunch: boolean): Promise<void> {
    await this.#run(["launch", ...(relaunch ? ["--terminate-running-process"] : []), bundleId]);
  }

  async terminate(bundleId: string): Promise<void> {
    await this.#run(["terminate", bundleId]);
  }

  async install(path: string): Promise<void> {
    await this.#run(["install", path]);
  }

  async uninstall(bundleId: string): Promise<void> {
    await this.#run(["uninstall", bundleId]);
  }

  async appState(bundleId: string): Promise<string> {
    return (await this.#run(["app-state", bundleId])).trim();
  }

  async listApps(): Promise<readonly X86simApp[]> {
    const parsed = JSON.parse(await this.#run(["listapps", "--json"])) as {
      readonly apps?: Readonly<Record<string, ListedApp>>;
    };
    return Object.entries(parsed.apps ?? {}).map(([bundleId, app]) => ({
      bundleId,
      name: app.CFBundleDisplayName ?? app.CFBundleName ?? bundleId,
      type: app.ApplicationType ?? "",
    }));
  }

  async waitFor(target: string, timeoutMs: number, gone: boolean): Promise<void> {
    const seconds = Math.max(1, Math.ceil(timeoutMs / MS_PER_SECOND));
    await this.#run(
      ["wait-for", target, "--timeout", String(seconds), ...(gone ? ["--gone"] : [])],
      timeoutMs + AGENT_TIMEOUT_MS,
    );
  }

  async screenshot(path: string): Promise<void> {
    await this.#run(["screenshot", path, "--fresh"]);
  }

  #run(args: readonly string[], timeoutMs = AGENT_TIMEOUT_MS): Promise<string> {
    return this.#cli.run([PHONE_FLAG, this.#name, ...args], timeoutMs);
  }
}
