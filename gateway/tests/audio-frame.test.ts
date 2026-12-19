import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AUDIO_FRAME_HEADER_BYTES,
  AUDIO_FRAME_MAGIC,
  AudioFrameKind,
  DOWNLINK_FRAME_BYTES,
  UPLINK_FRAME_BYTES,
  chunkPcmFrames,
  decodeAudioFrame,
  encodeAudioFrame,
  hashResponseId
} from "../src/protocol/audio-frame.js";

describe("audio-frame binary protocol", () => {
  it("encodes and decodes 16kHz 20ms uplink frame (640B)", () => {
    const payload = Buffer.alloc(UPLINK_FRAME_BYTES, 0x2a);
    const encoded = encodeAudioFrame({
      kind: AudioFrameKind.Uplink,
      seq: 42,
      responseIdHash: 0,
      payload
    });

    assert.equal(encoded.length, AUDIO_FRAME_HEADER_BYTES + 640);
    assert.equal(encoded.readUInt16LE(0), AUDIO_FRAME_MAGIC);
    assert.equal(encoded.subarray(0, 2).toString("ascii"), "SX");

    const decoded = decodeAudioFrame(encoded);
    assert.equal(decoded.ver, 1);
    assert.equal(decoded.kind, AudioFrameKind.Uplink);
    assert.equal(decoded.seq, 42);
    assert.equal(decoded.responseIdHash, 0);
    assert.equal(decoded.payload.length, 640);
    assert.deepEqual(decoded.payload, payload);
  });

  it("encodes and decodes 24kHz 20ms downlink frame (960B) with FNV-1a response_id hash", () => {
    const hash = hashResponseId("resp_07");
    assert.ok(hash > 0);
    assert.equal(hash, hashResponseId("resp_07"));
    assert.notEqual(hash, hashResponseId("resp_08"));
    assert.equal(hashResponseId(undefined), 0);

    const payload = Buffer.alloc(DOWNLINK_FRAME_BYTES, 0x11);
    const encoded = encodeAudioFrame({
      kind: AudioFrameKind.Downlink,
      seq: 1001,
      responseIdHash: hash,
      payload
    });
    const decoded = decodeAudioFrame(encoded);
    assert.equal(decoded.kind, AudioFrameKind.Downlink);
    assert.equal(decoded.responseIdHash, hash);
    assert.equal(decoded.payload.length, 960);
  });

  it("rejects malformed frames", () => {
    assert.throws(() => decodeAudioFrame(Buffer.alloc(5)), /too short/);
    const badMagic = Buffer.alloc(20);
    badMagic.writeUInt16LE(0x1234, 0);
    assert.throws(() => decodeAudioFrame(badMagic), /Invalid audio frame magic/);

    const good = encodeAudioFrame({
      kind: AudioFrameKind.Uplink,
      seq: 1,
      payload: Buffer.alloc(10)
    });
    // Corrupt length header
    good.writeUInt16LE(20, 12);
    assert.throws(() => decodeAudioFrame(good), /length mismatch/);
  });

  it("chunks PCM into 20ms frames", () => {
    const pcm = Buffer.alloc(DOWNLINK_FRAME_BYTES * 2 + 120);
    const chunks = chunkPcmFrames(pcm, DOWNLINK_FRAME_BYTES);
    assert.equal(chunks.length, 3);
    assert.equal(chunks[0].length, 960);
    assert.equal(chunks[1].length, 960);
    assert.equal(chunks[2].length, 120);
  });
});
