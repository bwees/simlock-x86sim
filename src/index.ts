import { x86simDeviceDataTable } from "./device-data.js";
import { setting, x86simCli as cli } from "./settings.js";
import type { DeviceDataTable, Driver, Platform, PrerequisiteCheck } from "./simlock-internal.js";
import { X86simDriver } from "./x86sim-driver.js";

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
