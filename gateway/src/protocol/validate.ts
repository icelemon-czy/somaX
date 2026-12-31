import type { DeviceToGatewayMessage } from "./types.js";

export type ValidationResult =
  | { ok: true; message: DeviceToGatewayMessage }
  | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function validateDeviceMessage(raw: unknown): ValidationResult {
  if (!isRecord(raw)) {
    return { ok: false, error: "Message must be a JSON object" };
  }
  const type = raw.type;
  if (typeof type !== "string") {
    return { ok: false, error: "Missing string field 'type'" };
  }

  switch (type) {
    case "hello": {
      if (raw.protocol_version !== 1) {
        return { ok: false, error: "hello.protocol_version must be 1" };
      }
      if (typeof raw.firmware_version !== "string" || !raw.firmware_version) {
        return { ok: false, error: "hello.firmware_version must be a non-empty string" };
      }
      if (typeof raw.device_id !== "string" || !raw.device_id) {
        return { ok: false, error: "hello.device_id must be a non-empty string" };
      }
      if (raw.token !== undefined && typeof raw.token !== "string") {
        return { ok: false, error: "hello.token must be a string" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "pair.request": {
      if (typeof raw.code !== "string" || !/^[0-9]{6}$/.test(raw.code)) {
        return { ok: false, error: "pair.request.code must be a 6-digit string" };
      }
      if (typeof raw.device_id !== "string" || !raw.device_id) {
        return { ok: false, error: "pair.request.device_id must be a non-empty string" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "call.start": {
      if (
        raw.source !== undefined &&
        !["touch", "button", "cli", "wake"].includes(String(raw.source))
      ) {
        return { ok: false, error: "call.start.source invalid" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "call.hangup": {
      if (raw.reason !== undefined && typeof raw.reason !== "string") {
        return { ok: false, error: "call.hangup.reason must be a string" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "audio.mute": {
      if (typeof raw.muted !== "boolean") {
        return { ok: false, error: "audio.mute.muted must be a boolean" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "volume": {
      if (
        typeof raw.level !== "number" ||
        !Number.isInteger(raw.level) ||
        raw.level < 0 ||
        raw.level > 100
      ) {
        return { ok: false, error: "volume.level must be an integer in [0, 100]" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "barge_in": {
      if (raw.response_id !== undefined && typeof raw.response_id !== "string") {
        return { ok: false, error: "barge_in.response_id must be a string" };
      }
      if (
        raw.response_hash !== undefined &&
        (typeof raw.response_hash !== "number" || !Number.isInteger(raw.response_hash) ||
          raw.response_hash < 0 || raw.response_hash > 0xffffffff)
      ) {
        return { ok: false, error: "barge_in.response_hash must be a uint32" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "ping":
    case "pong": {
      if (typeof raw.ts !== "number" || !Number.isFinite(raw.ts) || raw.ts < 0) {
        return { ok: false, error: `${type}.ts must be a non-negative number` };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "camera.state": {
      if (typeof raw.enabled !== "boolean") {
        return { ok: false, error: "camera.state.enabled must be a boolean" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "ui.dnd": {
      if (typeof raw.enabled !== "boolean") {
        return { ok: false, error: "ui.dnd.enabled must be a boolean" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "ui.audio": {
      if (!["off", "results", "auto"].includes(String(raw.announce_mode))) {
        return { ok: false, error: "ui.audio.announce_mode must be off|results|auto" };
      }
      if (typeof raw.speaker_enabled !== "boolean") {
        return { ok: false, error: "ui.audio.speaker_enabled must be a boolean" };
      }
      if (
        typeof raw.volume !== "number" ||
        !Number.isInteger(raw.volume) ||
        raw.volume < 0 ||
        raw.volume > 100
      ) {
        return { ok: false, error: "ui.audio.volume must be an integer in [0, 100]" };
      }
      if (raw.quiet_hours_enabled !== undefined && typeof raw.quiet_hours_enabled !== "boolean") {
        return { ok: false, error: "ui.audio.quiet_hours_enabled must be a boolean" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "announce.stop": {
      if (raw.reason !== undefined && typeof raw.reason !== "string") {
        return { ok: false, error: "announce.stop.reason must be a string" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    case "csi.status": {
      const states = ["calibrating", "empty", "still", "moving"];
      if (typeof raw.roomId !== "string" || !raw.roomId || raw.roomId.length > 48) {
        return { ok: false, error: "csi.status.roomId must be a non-empty string" };
      }
      for (const k of ["rssi", "pktRate", "motionScore"] as const) {
        if (typeof raw[k] !== "number" || !Number.isFinite(raw[k] as number)) {
          return { ok: false, error: `csi.status.${k} must be a finite number` };
        }
      }
      if (typeof raw.state !== "string" || !states.includes(raw.state)) {
        return { ok: false, error: "csi.status.state must be calibrating|empty|still|moving" };
      }
      if (raw.active !== undefined && typeof raw.active !== "boolean") {
        return { ok: false, error: "csi.status.active must be a boolean" };
      }
      return { ok: true, message: raw as unknown as DeviceToGatewayMessage };
    }
    default:
      return { ok: false, error: `Unsupported device message type: ${type}` };
  }
}
