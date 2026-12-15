import { open } from "node:fs/promises";

const PNG_HEADER_BYTES = 24;
const WIDTH_OFFSET = 16;
const HEIGHT_OFFSET = 20;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

export async function pngSize(path: string): Promise<{ width: number; height: number } | undefined> {
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(PNG_HEADER_BYTES);
    const { bytesRead } = await file.read(header, 0, PNG_HEADER_BYTES, 0);
    if (bytesRead < PNG_HEADER_BYTES || !header.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      return undefined;
    }
    return { height: header.readUInt32BE(HEIGHT_OFFSET), width: header.readUInt32BE(WIDTH_OFFSET) };
  } finally {
    await file.close();
  }
}
