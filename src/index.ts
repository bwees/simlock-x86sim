import { homedir } from "node:os";
import { join } from "node:path";

import { x86simDeviceDataTable } from "./device-data.js";
import type { DeviceDataTable, Driver, Platform, PrerequisiteCheck } from "./simlock-internal.js";
import { X86simCli } from "./x86sim-cli.js";
import { X86simDriver } from "./x86sim-driver.js";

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

function setting(key: keyof typeof ENV): string {
  return process.env[ENV[key]] ?? DEFAULTS[key];
}

function cli(): X86simCli {
  return new X86simCli({ binary: setting("binary"), dataDirectory: setting("dataDirectory") });
}

export function createDrivers(): Driver[] {
  return [
    new X86simDriver({
      cli: cli(),
      defaultModels: { phone: [setting("defaultPhone")] },
      devicePrefix: setting("devicePrefix"),
      hubUrl: setting("hubUrl"),
    }),
  ];
}

export const prerequisiteChecks: readonly PrerequisiteCheck[] = [
  {
    platform: "ios",
    async check() {
      const runtimes = await cli().listIosRuntimes();
      return runtimes.length > 0
        ? []
        : [
            {
              message: "x86sim has no iOS runtime",
              prerequisite: "x86sim iOS runtime",
              remedy: "Run `x86sim runtime list ios`, then `x86sim runtime fetch <build>`",
            },
          ];
    },
  },
];

export const deviceDataTables: ReadonlyMap<Platform, DeviceDataTable> = new Map([
  ["ios", x86simDeviceDataTable],
]);
