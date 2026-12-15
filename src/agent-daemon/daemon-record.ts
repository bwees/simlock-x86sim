import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const RECORD_FILE = "daemon.json";
const TRANSPORT = "http";
const PRIVATE_FILE_MODE = 0o600;

export interface DaemonRecord {
  readonly pid: number;
  readonly httpPort: number;
  readonly token: string;
  readonly version: string;
  readonly stateDir: string;
}

export async function writeDaemonRecord(record: DaemonRecord): Promise<void> {
  const path = join(record.stateDir, RECORD_FILE);
  const temporary = `${path}.${record.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ ...record, transport: TRANSPORT }, null, 2), {
    mode: PRIVATE_FILE_MODE,
  });
  await rename(temporary, path);
}
