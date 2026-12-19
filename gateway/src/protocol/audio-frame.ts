export const AUDIO_FRAME_MAGIC = 0x5853; // wire bytes 'S' (0x53), 'X' (0x58)
export const AUDIO_FRAME_VERSION = 1;
export const AUDIO_FRAME_HEADER_BYTES = 14;

export const UPLINK_SAMPLE_RATE = 16000;
export const UPLINK_FRAME_MS = 20;
export const UPLINK_SAMPLES_PER_FRAME = 320;
export const UPLINK_FRAME_BYTES = 640;

export const DOWNLINK_SAMPLE_RATE = 24000;
export const DOWNLINK_FRAME_MS = 20;
export const DOWNLINK_SAMPLES_PER_FRAME = 480;
export const DOWNLINK_FRAME_BYTES = 960;

export enum AudioFrameKind {
  Uplink = 1,
  Downlink = 2,
  Cue = 3
}

export interface AudioFrame {
  ver: number;
  kind: AudioFrameKind;
  seq: number;
  responseIdHash: number;
  payload: Buffer;
}

/**
 * FNV-1a 32-bit hash for mapping string response_id into the 4-byte binary header field.
 */
export function hashResponseId(responseId: string | undefined | null): number {
  if (!responseId) return 0;
  let hash = 0x811c9dc5;
  for (let i = 0; i < responseId.length; i++) {
    hash ^= responseId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function encodeAudioFrame(input: {
  kind: AudioFrameKind;
  seq: number;
  responseIdHash?: number;
  payload: Buffer;
}): Buffer {
  const payload = input.payload;
  if (payload.length > 0xffff) {
    throw new RangeError(`Audio frame payload too large: ${payload.length}`);
  }
  const buf = Buffer.allocUnsafe(AUDIO_FRAME_HEADER_BYTES + payload.length);
  buf.writeUInt16LE(AUDIO_FRAME_MAGIC, 0);
  buf.writeUInt8(AUDIO_FRAME_VERSION, 2);
  buf.writeUInt8(input.kind, 3);
  buf.writeUInt32LE(input.seq >>> 0, 4);
  buf.writeUInt32LE((input.responseIdHash ?? 0) >>> 0, 8);
  buf.writeUInt16LE(payload.length, 12);
  payload.copy(buf, AUDIO_FRAME_HEADER_BYTES);
  return buf;
}

export function decodeAudioFrame(buf: Buffer): AudioFrame {
  if (buf.length < AUDIO_FRAME_HEADER_BYTES) {
    throw new Error(`Audio frame too short: ${buf.length} bytes`);
  }
  const magic = buf.readUInt16LE(0);
  if (magic !== AUDIO_FRAME_MAGIC) {
    throw new Error(`Invalid audio frame magic: 0x${magic.toString(16)}`);
  }
  const ver = buf.readUInt8(2);
  if (ver !== AUDIO_FRAME_VERSION) {
    throw new Error(`Unsupported audio frame version: ${ver}`);
  }
  const kind = buf.readUInt8(3);
  if (
    kind !== AudioFrameKind.Uplink &&
    kind !== AudioFrameKind.Downlink &&
    kind !== AudioFrameKind.Cue
  ) {
    throw new Error(`Invalid audio frame kind: ${kind}`);
  }
  const seq = buf.readUInt32LE(4);
  const responseIdHash = buf.readUInt32LE(8);
  const length = buf.readUInt16LE(12);
  if (buf.length !== AUDIO_FRAME_HEADER_BYTES + length) {
    throw new Error(
      `Audio frame length mismatch: header says ${length}, got ${buf.length - AUDIO_FRAME_HEADER_BYTES}`
    );
  }
  const payload = buf.subarray(AUDIO_FRAME_HEADER_BYTES);
  return { ver, kind, seq, responseIdHash, payload };
}

/**
 * Splits arbitrary PCM buffer into fixed-size 20ms frames (padding or slicing cleanly).
 */
export function chunkPcmFrames(pcm: Buffer, frameBytes: number): Buffer[] {
  const frames: Buffer[] = [];
  for (let offset = 0; offset < pcm.length; offset += frameBytes) {
    frames.push(pcm.subarray(offset, Math.min(offset + frameBytes, pcm.length)));
  }
  return frames;
}
