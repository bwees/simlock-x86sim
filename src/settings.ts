import { homedir } from "node:os";
import { join } from "node:path";

import { X86simCli } from "./x86sim-cli.js";

const ENV = {
  binary: "X86SIM_BINARY",
  dataDirectory: "X86SIM_DATA",
  defaultPhone: "SIMLOCK_X86SIM_DEFAULT_PHONE",
  devicePrefix: "SIMLOCK_X86SIM_DEVICE_PREFIX",
  hubUrl: "SIMLOCK_X86SIM_HUB_URL",
} as const;

const DEFAULTS = {
  binary: "x86sim",
  dataDirectory: join(homedir(), ".local", "share", "x86sim"),
  defaultPhone: "iPhone 17 Pro",
  devicePrefix: "slk-",
  hubUrl: "http://127.0.0.1:7380",
} as const;

export function setting(key: keyof typeof ENV): string {
  return process.env[ENV[key]] ?? DEFAULTS[key];
}

export function x86simCli(): X86simCli {
  return new X86simCli({ binary: setting("binary"), dataDirectory: setting("dataDirectory") });
}
