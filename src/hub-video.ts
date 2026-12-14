import {
  avcDecoderConfiguration,
  encodeScreenFrame,
  encodeScreenMeta,
  NAL_TYPE_PPS,
  NAL_TYPE_SPS,
  nalType,
  SCREEN_FRAME_TAG,
  splitAnnexB,
  toAvcc,
} from "./simlock-internal.js";

export const HUB_PACKET_HEADER_BYTES = 14;
export const HUB_PACKET_KIND = { h264: 1, jpeg: 2, opus: 3, pcm: 4 } as const;
const HUB_FLAG_KEYFRAME = 0x01;
const NAL_TYPE_ACCESS_UNIT_DELIMITER = 9;

export interface HubVideoPacket {
  readonly kind: number;
  readonly keyframe: boolean;
  readonly width: number;
  readonly height: number;
  readonly payload: Uint8Array;
}

export function parseHubPacket(bytes: Uint8Array): HubVideoPacket | undefined {
  if (bytes.length < HUB_PACKET_HEADER_BYTES) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    height: view.getUint16(4, true),
    keyframe: ((bytes[1] ?? 0) & HUB_FLAG_KEYFRAME) !== 0,
    kind: bytes[0] ?? 0,
    payload: bytes.subarray(HUB_PACKET_HEADER_BYTES),
    width: view.getUint16(2, true),
  };
}

function sameBytes(left: readonly Uint8Array[], right: readonly Uint8Array[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (nal, index) =>
        nal.length === right[index]?.length && nal.every((byte, at) => byte === right[index]?.[at]),
    )
  );
}

// Turns the x86sim hub's H.264 access units into Simlock screen frames.
// A viewer can start only at a keyframe, so pictures before the first one are dropped.
export class HubVideoMapper {
  readonly #fps: number;
  #width = 0;
  #height = 0;
  #sps: Uint8Array[] = [];
  #pps: Uint8Array[] = [];

  constructor(fps: number) {
    this.#fps = fps;
  }

  map(packet: HubVideoPacket): Uint8Array[] {
    if (packet.kind !== HUB_PACKET_KIND.h264) return [];
    const nals = splitAnnexB(packet.payload);
    const sps = nals.filter((nal) => nalType(nal) === NAL_TYPE_SPS);
    const pps = nals.filter((nal) => nalType(nal) === NAL_TYPE_PPS);
    const picture = nals.filter(
      (nal) =>
        ![NAL_TYPE_SPS, NAL_TYPE_PPS, NAL_TYPE_ACCESS_UNIT_DELIMITER].includes(nalType(nal)),
    );
    const frames: Uint8Array[] = [];
    if (packet.keyframe) {
      const resized = packet.width !== this.#width || packet.height !== this.#height;
      if (resized) {
        this.#width = packet.width;
        this.#height = packet.height;
        frames.push(
          encodeScreenMeta({
            codec: "h264",
            fps: this.#fps,
            height: packet.height,
            width: packet.width,
          }),
        );
      }
      const newSps = sps.length > 0 ? sps : this.#sps;
      const newPps = pps.length > 0 ? pps : this.#pps;
      if (resized || !sameBytes(newSps, this.#sps) || !sameBytes(newPps, this.#pps)) {
        this.#sps = newSps;
        this.#pps = newPps;
        frames.push(
          encodeScreenFrame(
            SCREEN_FRAME_TAG.description,
            avcDecoderConfiguration(this.#sps, this.#pps),
          ),
        );
      }
    } else if (this.#sps.length === 0) {
      return [];
    }
    if (picture.length === 0) return frames;
    frames.push(
      encodeScreenFrame(
        packet.keyframe ? SCREEN_FRAME_TAG.keyframe : SCREEN_FRAME_TAG.delta,
        toAvcc(picture),
      ),
    );
    return frames;
  }
}
