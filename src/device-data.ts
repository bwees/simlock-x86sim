import type { DeviceDataTable, DriverDevice } from "./simlock-internal.js";

export interface X86simDeviceData {
  readonly name: string;
}

export function isX86simDeviceData(value: unknown): value is X86simDeviceData {
  const data = value as Partial<X86simDeviceData> | null | undefined;
  return (
    typeof data === "object" &&
    data !== null &&
    typeof data.name === "string" &&
    Object.keys(data).length === 1
  );
}

export function deviceName(device: Pick<DriverDevice, "deviceId" | "driverData">): string {
  if (!isX86simDeviceData(device.driverData)) {
    throw new Error(`Device ${device.deviceId} has no x86sim device name`);
  }
  return device.driverData.name;
}

export const x86simDeviceDataTable: DeviceDataTable = {
  migrations: [
    "CREATE TABLE x86sim_device_data (device_id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT",
  ],
  name: "x86sim-device-data",
  read(database, deviceId) {
    const row = database
      .prepare("SELECT name FROM x86sim_device_data WHERE device_id = ?")
      .get(deviceId);
    if (row === undefined) throw new Error(`No x86sim driver data for device ${deviceId}`);
    return { name: row["name"] } satisfies Record<keyof X86simDeviceData, unknown>;
  },
  version: 1,
  write(database, deviceId, driverData) {
    if (!isX86simDeviceData(driverData)) {
      throw new Error(`Invalid x86sim driver data for device ${deviceId}`);
    }
    database
      .prepare(
        `INSERT INTO x86sim_device_data (device_id, name) VALUES (?, ?)
         ON CONFLICT (device_id) DO UPDATE SET name = excluded.name`,
      )
      .run(deviceId, driverData.name);
  },
};
