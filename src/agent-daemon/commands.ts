import { setTimeout as sleep } from "node:timers/promises";

import { AgentDeviceError, ERROR_CODE } from "./agent-device-error.js";
import type { ArtifactStore } from "./artifact-store.js";
import type { DeviceDirectory, ResolvedDevice } from "./device-directory.js";
import { udidOfDeviceKey, type LeaseStore } from "./leases.js";
import { pngSize } from "./png-size.js";
import type { Session, SessionStore } from "./sessions.js";
import { diffSnapshots, sameScreen } from "./settle-diff.js";
import { issueNodes, nodeCenter, type IssuedNode, type SnapshotNode } from "./snapshot-nodes.js";
import { parseTarget, x86simSelector, type Target } from "./targets.js";
import type { X86simCli } from "../x86sim-cli.js";
import { X86simAgent, type Direction, type X86simApp } from "./x86sim-agent.js";

type Params = Readonly<Record<string, unknown>>;
type Reply = Record<string, unknown>;

const DEFAULT_SESSION = "default";
const PNG_EXTENSION = ".png";
const PNG_TYPE = "image/png";
const OPEN_WAIT_MS = 15_000;
const POLL_MS = 250;
const DEFAULT_WAIT_MS = 10_000;
const SETTLE_QUIET_MS = 300;
const SETTLE_TIMEOUT_MS = 8_000;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const DIRECTIONS: ReadonlySet<string> = new Set(["up", "down", "left", "right"]);
const MAX_SCREENS = 5;
const USER_APP_TYPE = "User";
const ALL_APPS = "all";
const KEYBOARD_DISMISS = "dismiss";
const APP_STATE = [
  ["suspended", "runningBackgroundSuspended"],
  ["foreground", "runningForeground"],
  ["background", "runningBackground"],
  ["not running", "notRunning"],
] as const;
const SUPPORTED = [
  "open", "close", "snapshot", "press", "click", "longpress", "fill", "type", "scroll", "swipe",
  "back", "home", "screenshot", "devices", "apps", "appstate", "wait", "get", "keyboard dismiss",
] as const;

export interface CommandDependencies {
  readonly cli: X86simCli;
  readonly leases: LeaseStore;
  readonly devices: DeviceDirectory;
  readonly sessions: SessionStore;
  readonly artifacts: ArtifactStore;
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringOf(source: Params, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function numberOf(source: Params, key: string): number | undefined {
  const value = source[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function pointOf(value: unknown): { x: number; y: number } | undefined {
  const point = record(value);
  const x = numberOf(point, "x");
  const y = numberOf(point, "y");
  return x === undefined || y === undefined ? undefined : { x, y };
}

function chars(text: string): number {
  return Array.from(text).length;
}

function unsupported(command: string): AgentDeviceError {
  return new AgentDeviceError(
    ERROR_CODE.unsupportedOperation,
    `The x86sim daemon does not support "${command}"`,
    {
      dispatched: "no",
      hint: `Supported: ${SUPPORTED.join(", ")}. Other x86sim tools run through \`simlock simctl --lease <id> ...\`.`,
    },
  );
}

/** Runs agent-device commands against x86sim devices. */
export class CommandRunner {
  readonly #deps: CommandDependencies;

  constructor(deps: CommandDependencies) {
    this.#deps = deps;
  }

  async run(params: Params, tenantId: string): Promise<Reply> {
    const command = (stringOf(params, "command") ?? "").toLowerCase();
    const positionals = stringsOf(params["positionals"]);
    const flags = record(params["flags"]);
    const meta = record(params["meta"]);
    const name = stringOf(params, "session") ?? stringOf(flags, "session") ?? DEFAULT_SESSION;
    const leaseId = stringOf(meta, "leaseId") ?? stringOf(flags, "leaseId");

    if (leaseId !== undefined && command !== "close") {
      this.#deps.leases.touch(this.#deps.leases.require(leaseId, tenantId));
    }

    switch (command) {
      case "devices":
        return this.#devicesCommand(leaseId, tenantId);
      case "open":
        return this.#open(positionals, flags, await this.#deviceFor(flags, leaseId, tenantId, name), tenantId, name, leaseId);
      case "close":
        return this.#close(tenantId, name, leaseId);
      default:
        break;
    }

    const session = this.#deps.sessions.require(tenantId, name);
    const agent = new X86simAgent(this.#deps.cli, session.device.name);
    const input = record(params["input"]);
    switch (command) {
      case "snapshot":
        return this.#snapshot(session, agent, flags["snapshotInteractiveOnly"] === true);
      case "press":
      case "click":
        return this.#settled(session, agent, flags, () => this.#press(session, agent, positionals));
      case "longpress":
        return this.#settled(session, agent, flags, () => this.#longPress(session, agent, positionals, flags));
      case "fill":
        return this.#settled(session, agent, flags, () => this.#fill(session, agent, positionals));
      case "type":
        return this.#type(agent, positionals);
      case "scroll":
        return this.#settled(session, agent, flags, () => this.#scroll(agent, positionals));
      case "swipe":
        return this.#settled(session, agent, flags, () => this.#swipe(session, agent, positionals, input, flags));
      case "back":
        return this.#settled(session, agent, flags, async () => {
          await agent.swipe("back");
          return { action: "back", message: "Back", mode: "in-app" };
        });
      case "home":
        await agent.home();
        return { action: "home", message: "Home" };
      case "screenshot":
        return this.#screenshot(agent, tenantId);
      case "apps":
        return this.#apps(agent, flags);
      case "appstate":
        return this.#appState(session, agent);
      case "wait":
        return this.#wait(session, agent, positionals, flags);
      case "get":
        return this.#get(session, positionals);
      case "keyboard":
        if (positionals[0] === KEYBOARD_DISMISS) {
          await agent.dismissKeyboard();
          return { message: "Keyboard dismissed" };
        }
        throw unsupported(`keyboard ${positionals.join(" ")}`);
      default:
        throw unsupported(command);
    }
  }

  async #deviceFor(flags: Params, leaseId: string | undefined, tenantId: string, name: string): Promise<ResolvedDevice> {
    const udid =
      stringOf(flags, "udid") ??
      (leaseId === undefined ? undefined : udidOfDeviceKey(this.#deps.leases.require(leaseId, tenantId).deviceKey));
    if (udid !== undefined) return this.#deps.devices.byUdid(udid);
    return this.#deps.sessions.find(tenantId, name)?.device ?? this.#deps.devices.firstBooted();
  }

  async #devicesCommand(leaseId: string | undefined, tenantId: string): Promise<Reply> {
    const devices = await this.#deps.devices.list();
    if (leaseId === undefined) return { devices: devices.map((device) => device.entry) };
    const udid = udidOfDeviceKey(this.#deps.leases.require(leaseId, tenantId).deviceKey);
    return { devices: devices.filter((device) => device.udid === udid).map((device) => device.entry) };
  }

  async #open(
    positionals: readonly string[],
    flags: Params,
    device: ResolvedDevice,
    tenantId: string,
    name: string,
    leaseId: string | undefined,
  ): Promise<Reply> {
    const { reused, session } = this.#deps.sessions.open(tenantId, name, device, leaseId);
    const agent = new X86simAgent(this.#deps.cli, device.name);
    const target = positionals[0];
    const relaunch = flags["relaunch"] === true;
    const deviceFields = {
      device: device.entry.name,
      device_udid: device.udid,
      id: device.udid,
      ios_simulator_device_set: null,
      kind: device.entry.kind,
      model: device.entry.model,
      osVersion: device.entry.osVersion,
      platform: device.entry.platform,
      target: device.entry.target,
    };
    if (target === undefined) {
      return { ...deviceFields, message: `Opened: ${name}`, session: name, sessionReused: reused, surface: "app" };
    }
    if (URL_SCHEME.test(target)) {
      await agent.openUrl(target);
    } else {
      const app = await this.#findApp(agent, target);
      session.appBundleId = app.bundleId;
      session.appName = app.name;
      await agent.launch(app.bundleId, relaunch);
      await this.#waitForFront(agent, app.bundleId);
    }
    const reply: Reply = {
      ...deviceFields,
      ...(session.appBundleId === undefined ? {} : { appBundleId: session.appBundleId }),
      ...(session.appName === undefined ? {} : { appName: session.appName }),
      message: `Opened: ${session.appName ?? target}`,
      session: name,
      sessionReused: reused,
      surface: "app",
    };
    if (flags["snapshot"] === false) return reply;
    try {
      return { ...reply, snapshot: await this.#snapshot(session, agent, true) };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ...reply,
        initialSnapshotError: { code: ERROR_CODE.commandFailed, message },
        warnings: [`The session is open, but the initial interactive snapshot failed (${message}). Run: agent-device snapshot -i`],
      };
    }
  }

  async #findApp(agent: X86simAgent, target: string): Promise<X86simApp> {
    const apps = await agent.listApps();
    const wanted = target.toLowerCase();
    return (
      apps.find((app) => app.bundleId === target) ??
      apps.find((app) => app.name.toLowerCase() === wanted) ??
      apps.find((app) => app.bundleId.toLowerCase() === wanted) ?? { bundleId: target, name: target, type: "" }
    );
  }

  async #waitForFront(agent: X86simAgent, bundleId: string): Promise<void> {
    const deadline = Date.now() + OPEN_WAIT_MS;
    while (Date.now() < deadline) {
      const snapshot = await agent.snapshot().catch(() => undefined);
      if (snapshot?.front.includes(bundleId) === true) return;
      await sleep(POLL_MS);
    }
  }

  #close(tenantId: string, name: string, leaseId: string | undefined): Reply {
    const session = this.#deps.sessions.find(tenantId, name);
    if (session !== undefined) this.#deps.sessions.close(session);
    const lease = leaseId ?? session?.leaseId;
    const retained = lease !== undefined && this.#deps.leases.all().some((item) => item.leaseId === lease && item.retainOnClose === true);
    const ended = lease !== undefined && !retained && this.#deps.leases.release(lease, tenantId);
    return {
      message: `Closed: ${name}`,
      session: name,
      ...(ended ? { endedLeases: [{ leaseId: lease, outcome: "released" }] } : {}),
    };
  }

  async #capture(agent: X86simAgent, interactiveOnly: boolean): Promise<{ issued: IssuedNode[]; viewport: { width: number; height: number }; front: string | undefined }> {
    const snapshot = await agent.snapshot();
    const [width, height] = snapshot.screen;
    return { front: snapshot.front[0], issued: issueNodes(snapshot, interactiveOnly), viewport: { height, width } };
  }

  #snapshotData(session: Session, issued: readonly IssuedNode[], generation: number, viewport: { width: number; height: number }, front: string | undefined): Reply {
    const nodes: SnapshotNode[] = issued.map((item) => item.node);
    const bundleId = front ?? session.appBundleId;
    return {
      ...(bundleId === undefined ? {} : { appBundleId: bundleId }),
      ...(session.appName === undefined || bundleId !== session.appBundleId ? {} : { appName: session.appName }),
      nodes,
      refsGeneration: generation,
      truncated: false,
      viewport,
      visibility: { partial: false, reasons: [], totalNodeCount: nodes.length, visibleNodeCount: nodes.length },
    };
  }

  async #snapshot(session: Session, agent: X86simAgent, interactiveOnly: boolean): Promise<Reply> {
    const { front, issued, viewport } = await this.#capture(agent, interactiveOnly);
    const generation = this.#deps.sessions.remember(session, issued);
    return this.#snapshotData(session, issued, generation, viewport, front);
  }

  async #settled(session: Session, agent: X86simAgent, flags: Params, action: () => Promise<Reply>): Promise<Reply> {
    if (flags["settle"] !== true) return action();
    const before = session.issued;
    const result = await action();
    const quietMs = numberOf(flags, "settleQuietMs") ?? SETTLE_QUIET_MS;
    const timeoutMs = numberOf(flags, "timeout") ?? SETTLE_TIMEOUT_MS;
    const started = Date.now();
    let previous: IssuedNode[] | undefined;
    let captures = 0;
    let settled = false;
    while (Date.now() - started < timeoutMs) {
      await sleep(quietMs);
      const { issued } = await this.#capture(agent, true);
      captures += 1;
      if (previous !== undefined && sameScreen(previous, issued)) {
        settled = true;
        previous = issued;
        break;
      }
      previous = issued;
    }
    const after = previous ?? (await this.#capture(agent, true)).issued;
    const generation = this.#deps.sessions.remember(session, after);
    const diff = diffSnapshots(before, after);
    const unchangedRefs = diff.summary.additions === 0 ? after.map(({ node }) => ({ label: node.label, ref: node.ref, role: node.kind })) : undefined;
    return {
      ...result,
      settle: {
        captures,
        diff,
        quietMs,
        refsGeneration: generation,
        settled,
        timeoutMs,
        waitedMs: Date.now() - started,
        ...(unchangedRefs === undefined ? {} : { tail: unchangedRefs }),
      },
    };
  }

  async #x86simTarget(session: Session, target: Target): Promise<{ x86sim: string; node?: SnapshotNode }> {
    switch (target.kind) {
      case "ref": {
        const issued = this.#deps.sessions.resolveRef(session, target.ref);
        return { node: issued.node, x86sim: issued.x86simRef };
      }
      case "selector":
        return { x86sim: x86simSelector(target.selector) };
      case "point":
        return { x86sim: `${target.x} ${target.y}` };
    }
  }

  async #press(session: Session, agent: X86simAgent, positionals: readonly string[]): Promise<Reply> {
    const { target } = parseTarget(positionals);
    if (target.kind === "point") {
      const scale = session.device.pixelsPerPoint;
      await agent.tapPixels(target.x * scale, target.y * scale);
      return { message: `Tapped (${target.x}, ${target.y})`, targetKind: "point", x: target.x, y: target.y };
    }
    const { node, x86sim } = await this.#x86simTarget(session, target);
    await agent.tap(x86sim);
    const center = node === undefined ? undefined : nodeCenter(node);
    if (target.kind === "ref" && node !== undefined && center !== undefined) {
      return { ...center, message: `Tapped @${node.ref} (${center.x}, ${center.y})`, ref: node.ref, targetKind: "ref" };
    }
    return { message: `Tapped ${target.kind === "selector" ? target.selector : x86sim}`, selector: x86sim, targetKind: target.kind };
  }

  async #longPress(session: Session, agent: X86simAgent, positionals: readonly string[], flags: Params): Promise<Reply> {
    const { target } = parseTarget(positionals);
    const holdMs = numberOf(flags, "holdMs") ?? numberOf(flags, "durationMs");
    if (target.kind === "point") {
      await agent.longPress(`${target.x},${target.y}`, holdMs);
      return { message: `Long pressed (${target.x}, ${target.y})`, targetKind: "point", x: target.x, y: target.y };
    }
    const { x86sim } = await this.#x86simTarget(session, target);
    await agent.longPress(x86sim, holdMs);
    return { message: `Long pressed ${positionals[0] ?? x86sim}`, targetKind: target.kind };
  }

  async #fill(session: Session, agent: X86simAgent, positionals: readonly string[]): Promise<Reply> {
    const { rest, target } = parseTarget(positionals);
    const text = rest.join(" ");
    const { node, x86sim } = await this.#x86simTarget(session, target);
    await agent.type(text, { clear: true, into: target.kind === "point" ? `${target.x},${target.y}` : x86sim });
    return {
      message: `Filled ${chars(text)} chars`,
      targetKind: target.kind,
      text,
      ...(node === undefined ? {} : { ref: node.ref, ...nodeCenter(node) }),
    };
  }

  async #type(agent: X86simAgent, positionals: readonly string[]): Promise<Reply> {
    const text = positionals.join(" ");
    await agent.type(text);
    return { delayMs: 0, message: `Typed ${chars(text)} chars`, text };
  }

  async #scroll(agent: X86simAgent, positionals: readonly string[]): Promise<Reply> {
    const [direction, amountText] = positionals;
    if (direction === undefined || !DIRECTIONS.has(direction)) {
      throw new AgentDeviceError(ERROR_CODE.invalidArgs, "scroll needs up, down, left, or right");
    }
    const amount = amountText === undefined ? undefined : Number(amountText);
    const screens = amount !== undefined && amount > 0 && amount <= MAX_SCREENS ? amount : undefined;
    await agent.scroll(direction as Direction, screens);
    return { direction, message: `Scrolled ${direction}` };
  }

  async #swipe(session: Session, agent: X86simAgent, positionals: readonly string[], input: Params, flags: Params): Promise<Reply> {
    const [gesture] = positionals;
    if (gesture !== undefined && DIRECTIONS.has(gesture)) {
      await agent.swipe(gesture as Direction);
      return { direction: gesture, message: `Swiped ${gesture}` };
    }
    const from = pointOf(input["from"]);
    const to = pointOf(input["to"]);
    if (from === undefined || to === undefined) {
      throw new AgentDeviceError(ERROR_CODE.invalidArgs, "swipe needs x1 y1 x2 y2 or a direction");
    }
    const scale = session.device.pixelsPerPoint;
    const durationMs = numberOf(flags, "durationMs");
    await agent.swipePixels([from.x * scale, from.y * scale], [to.x * scale, to.y * scale], durationMs);
    return { from, message: "Swiped", to, x1: from.x, x2: to.x, y1: from.y, y2: to.y };
  }

  async #screenshot(agent: X86simAgent, tenantId: string): Promise<Reply> {
    const artifact = await this.#deps.artifacts.reserve(PNG_EXTENSION, PNG_TYPE, tenantId);
    try {
      await agent.screenshot(artifact.path);
    } catch (error: unknown) {
      await this.#deps.artifacts.discard(artifact);
      throw error;
    }
    const size = await pngSize(artifact.path);
    return {
      artifacts: [{ artifactId: artifact.id, artifactType: "screenshot", field: "path", fileName: `screenshot${PNG_EXTENSION}` }],
      message: `Saved screenshot: ${artifact.path}`,
      path: artifact.path,
      ...(size ?? {}),
    };
  }

  async #apps(agent: X86simAgent, flags: Params): Promise<Reply> {
    const all = stringOf(flags, "appsFilter") === ALL_APPS;
    const apps = await agent.listApps();
    return { apps: apps.filter((app) => all || app.type === USER_APP_TYPE).map((app) => app.bundleId).sort() };
  }

  async #appState(session: Session, agent: X86simAgent): Promise<Reply> {
    const bundleId = session.appBundleId;
    const base = {
      device_udid: session.device.udid,
      ios_simulator_device_set: null,
      platform: "ios",
      source: "session",
      surface: "app",
    };
    if (bundleId === undefined) return base;
    const text = (await agent.appState(bundleId)).toLowerCase();
    const state = APP_STATE.find(([word]) => text.includes(word))?.[1] ?? "unknown";
    return { ...base, appBundleId: bundleId, appName: session.appName ?? bundleId, state };
  }

  async #wait(session: Session, agent: X86simAgent, positionals: readonly string[], flags: Params): Promise<Reply> {
    const started = Date.now();
    const timeoutMs = numberOf(flags, "timeoutMs") ?? numberOf(flags, "timeout") ?? DEFAULT_WAIT_MS;
    const [first, ...rest] = positionals;
    if (first === undefined) throw new AgentDeviceError(ERROR_CODE.invalidArgs, "wait needs a duration, text, or a target");
    if (rest.length === 0 && Number.isFinite(Number(first))) {
      await sleep(Number(first));
      return { message: `Waited ${first}ms`, waitedMs: Date.now() - started };
    }
    const gone = first === "absent";
    const words = first === "text" || gone ? rest : positionals;
    const text = words.join(" ");
    const { x86sim } = await this.#x86simTarget(session, parseTarget(words.length === 0 ? [text] : words).target);
    try {
      await agent.waitFor(first === "text" ? text : x86sim, timeoutMs, gone);
    } catch {
      throw new AgentDeviceError(ERROR_CODE.commandFailed, `wait timed out for ${first === "text" ? "text" : "target"}: ${text}`);
    }
    return { message: `Found ${JSON.stringify(text)}`, text, waitedMs: Date.now() - started };
  }

  #get(session: Session, positionals: readonly string[]): Reply {
    const [attribute, ...rest] = positionals;
    if (session.issued.length === 0) {
      throw new AgentDeviceError(ERROR_CODE.invalidArgs, "No snapshot in session. Run snapshot first.");
    }
    const { target } = parseTarget(rest);
    if (target.kind !== "ref") throw unsupported("get with a selector; use a @ref from snapshot -i");
    const { node } = this.#deps.sessions.resolveRef(session, target.ref);
    const text = node.label ?? node.value ?? "";
    return attribute === "attrs" ? { node, ref: node.ref } : { node, ref: node.ref, text };
  }
}
