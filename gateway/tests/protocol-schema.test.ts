import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateDeviceMessage } from "../src/protocol/validate.js";
import {
  AUDIO_FRAME_HEADER_BYTES,
  DOWNLINK_FRAME_BYTES,
  UPLINK_FRAME_BYTES
} from "../src/protocol/audio-frame.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const protoDir = path.resolve(__dirname, "../../protocol");

describe("protocol/ specification & validator", () => {
  it("matches audio-frame.json constants", () => {
    const spec = JSON.parse(fs.readFileSync(path.join(protoDir, "schema/audio-frame.json"), "utf8"));
    assert.equal(spec.headerBytes, AUDIO_FRAME_HEADER_BYTES);
    assert.equal(spec.formats.uplink.bytesPerFrame, UPLINK_FRAME_BYTES);
    assert.equal(spec.formats.downlink.bytesPerFrame, DOWNLINK_FRAME_BYTES);
    assert.equal(spec.mdns.serviceType, "_lulu._tcp");
  });

  it("parses messages.schema.json and validates all device examples in examples/messages.jsonl", () => {
    const schema = JSON.parse(
      fs.readFileSync(path.join(protoDir, "schema/messages.schema.json"), "utf8")
    );
    const definedTypes = new Set(Object.keys(schema.$defs));
    assert.ok(definedTypes.has("ui.task"));
    assert.deepEqual(schema.$defs.taskStatus.enum, [
      "queued",
      "running",
      "done",
      "failed",
      "cancelled",
      "timeout",
      "needs_user"
    ]);

    const lines = fs
      .readFileSync(path.join(protoDir, "examples/messages.jsonl"), "utf8")
      .trim()
      .split("\n");
    assert.ok(lines.length >= 20);

    const deviceTypes = new Set([
      "hello",
      "pair.request",
      "call.start",
      "call.hangup",
      "audio.mute",
      "volume",
      "barge_in",
      "ping",
      "pong"
    ]);

    for (const line of lines) {
      const obj = JSON.parse(line) as { type: string };
      assert.ok(definedTypes.has(obj.type), `Missing schema def for ${obj.type}`);
      if (deviceTypes.has(obj.type)) {
        const res = validateDeviceMessage(obj);
        assert.equal(res.ok, true, `Example failed validation: ${line}`);
      }
    }
  });

  it("includes device.control in protocol schema $defs", () => {
    const schema = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../../protocol/schema/messages.schema.json"), "utf8"));
    assert.ok(schema.$defs["device.control"], "Missing $defs[device.control]");
    assert.ok(schema.$defs["device.control"].properties.action.enum.includes("camera_on"));
    assert.ok(schema.$defs["device.control"].properties.action.enum.includes("camera_off"));
  });

  it("rejects invalid device messages", () => {
    assert.equal(validateDeviceMessage(null).ok, false);
    assert.equal(validateDeviceMessage({ type: "hello", protocol_version: 2 }).ok, false);
    assert.equal(validateDeviceMessage({ type: "pair.request", code: "abc", device_id: "d1" }).ok, false);
    assert.equal(validateDeviceMessage({ type: "volume", level: 120 }).ok, false);
    assert.equal(validateDeviceMessage({ type: "unknown_type" }).ok, false);
  });
});

