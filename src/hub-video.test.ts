import { describe, expect, it } from "vitest";

import { HUB_PACKET_HEADER_BYTES, HUB_PACKET_KIND, HubVideoMapper, parseHubPacket } from "./hub-video.js";
import { SCREEN_FRAME_HEADER_BYTES, SCREEN_FRAME_TAG } from "./simlock-internal.js";

const START_CODE = [0, 0, 0, 1];
const SPS = [0x67, 0x42, 0xc0, 0x1f, 0xaa];
const PPS = [0x68, 0xce, 0x3c, 0x80];
const IDR = [0x65, 0x88, 0x84];
const SLICE = [0x41, 0x9a, 0x02];
const FPS = 30;

function packet(keyframe: boolean, width: number, height: number, nals: number[][]): Uint8Array {
  const payload = nals.flatMap((nal) => [...START_CODE, ...nal]);
  const bytes = new Uint8Array(HUB_PACKET_HEADER_BYTES + payload.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = HUB_PACKET_KIND.h264;
  bytes[1] = keyframe ? 1 : 0;
  view.setUint16(2, width, true);
  view.setUint16(4, height, true);
  bytes.set(payload, HUB_PACKET_HEADER_BYTES);
  return bytes;
}

function tags(frames: Uint8Array[]): number[] {
  return frames.map((frame) => frame[SCREEN_FRAME_HEADER_BYTES - 1] ?? -1);
}

function map(mapper: HubVideoMapper, bytes: Uint8Array): Uint8Array[] {
  const parsed = parseHubPacket(bytes);
  if (parsed === undefined) throw new Error("packet did not parse");
  return mapper.map(parsed);
}

describe("HubVideoMapper", () => {
  it("drops pictures before the first keyframe", () => {
    expect(map(new HubVideoMapper(FPS), packet(false, 720, 1568, [SLICE]))).toEqual([]);
  });

  it("starts with meta, description and keyframe", () => {
    const frames = map(new HubVideoMapper(FPS), packet(true, 720, 1568, [SPS, PPS, IDR]));
    expect(tags(frames)).toEqual([
      SCREEN_FRAME_TAG.meta,
      SCREEN_FRAME_TAG.description,
      SCREEN_FRAME_TAG.keyframe,
    ]);
    const meta = JSON.parse(new TextDecoder().decode(frames[0]?.subarray(SCREEN_FRAME_HEADER_BYTES)));
    expect(meta).toEqual({ codec: "h264", fps: FPS, height: 1568, width: 720 });
  });

  it("writes the picture as length-prefixed NAL units without parameter sets", () => {
    const frames = map(new HubVideoMapper(FPS), packet(true, 720, 1568, [SPS, PPS, IDR]));
    const picture = frames[2]?.subarray(SCREEN_FRAME_HEADER_BYTES);
    expect([...(picture ?? [])]).toEqual([0, 0, 0, IDR.length, ...IDR]);
  });

  it("sends only a keyframe when the parameter sets do not change", () => {
    const mapper = new HubVideoMapper(FPS);
    map(mapper, packet(true, 720, 1568, [SPS, PPS, IDR]));
    expect(tags(map(mapper, packet(false, 720, 1568, [SLICE])))).toEqual([SCREEN_FRAME_TAG.delta]);
    expect(tags(map(mapper, packet(true, 720, 1568, [SPS, PPS, IDR])))).toEqual([
      SCREEN_FRAME_TAG.keyframe,
    ]);
  });

  it("sends new meta and description when the picture size changes", () => {
    const mapper = new HubVideoMapper(FPS);
    map(mapper, packet(true, 720, 1568, [SPS, PPS, IDR]));
    expect(tags(map(mapper, packet(true, 1568, 720, [SPS, PPS, IDR])))).toEqual([
      SCREEN_FRAME_TAG.meta,
      SCREEN_FRAME_TAG.description,
      SCREEN_FRAME_TAG.keyframe,
    ]);
  });

  it("ignores packets that are not H.264", () => {
    const bytes = packet(true, 720, 1568, [SPS, PPS, IDR]);
    bytes[0] = HUB_PACKET_KIND.opus;
    expect(map(new HubVideoMapper(FPS), bytes)).toEqual([]);
  });
});
