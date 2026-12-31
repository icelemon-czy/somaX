export const PROTOCOL_VERSION = 1 as const;

export type CallState =
  | "idle"
  | "connecting"
  | "listening"
  | "user_speaking"
  | "responding"
  | "ended";

export type TaskStatus =
  | "queued"
  | "running"
  | "done"
  | "failed"
  | "cancelled"
  | "timeout"
  | "needs_user";

export type CaptionKind = "chat" | "result" | "farewell";
export type CueName = "call_start" | "call_end" | "task_done" | "notice";
export type DeviceControlAction =
  | "camera_on"
  | "camera_off"
  | "capture_photo"
  | "set_volume"
  | "volume_up"
  | "volume_down"
  | "mute_speaker"
  | "unmute_speaker"
  | "open_page"
  | "set_dnd"
  | "set_announce_mode";
export type DevicePageName = "companion" | "history" | "settings" | "selftest" | "map";

export interface DeviceCapabilities {
  screen_width?: number;
  screen_height?: number;
  aec?: boolean;
  local_vad?: boolean;
  speaker?: boolean;
}

// Device -> Gateway
export interface HelloMessage {
  type: "hello";
  protocol_version: 1;
  firmware_version: string;
  device_id: string;
  token?: string;
  capabilities?: DeviceCapabilities;
}

export interface PairRequestMessage {
  type: "pair.request";
  code: string;
  device_id: string;
}

export interface CallStartMessage {
  type: "call.start";
  source?: "touch" | "button" | "cli" | "wake";
}

export interface CallHangupMessage {
  type: "call.hangup";
  reason?: string;
}

export interface AudioMuteMessage {
  type: "audio.mute";
  muted: boolean;
}

export interface VolumeMessage {
  type: "volume";
  level: number;
}

export interface BargeInMessage {
  type: "barge_in";
  response_id?: string;
  /** FNV-1a hash of the response the device interrupted (same value as the audio frame header). */
  response_hash?: number;
  source?: "local_vad" | "server_vad" | "manual";
}

export interface PingMessage {
  type: "ping";
  ts: number;
}

export interface PongMessage {
  type: "pong";
  ts: number;
}

export interface CameraStateMessage {
  type: "camera.state";
  enabled: boolean;
}

/** On-screen do-not-disturb: animation only, no sound; suppresses visual + spoken companionship. */
export interface UiDndMessage {
  type: "ui.dnd";
  enabled: boolean;
}

export type AnnounceModeSetting = "off" | "results" | "auto";

/** Settings > 音频 state reported by the device (on connect/reconnect and on change). */
export interface UiAudioMessage {
  type: "ui.audio";
  announce_mode: AnnounceModeSetting;
  speaker_enabled: boolean;
  volume: number;
  quiet_hours_enabled?: boolean;
}

/** The user tapped the screen to stop an idle announcement. */
export interface AnnounceStopMessage {
  type: "announce.stop";
  reason?: string;
}

export type { CsiStatusMessage } from "../map/home-map.js";
import type { CsiStatusMessage } from "../map/home-map.js";

export type DeviceToGatewayMessage =
  | HelloMessage
  | PairRequestMessage
  | CallStartMessage
  | CallHangupMessage
  | AudioMuteMessage
  | VolumeMessage
  | BargeInMessage
  | PingMessage
  | PongMessage
  | CameraStateMessage
  | UiDndMessage
  | UiAudioMessage
  | AnnounceStopMessage
  | CsiStatusMessage;

// Gateway -> Device
export interface UiStateMessage {
  type: "ui.state";
  call: CallState;
  phase?: string;
  reconnecting?: boolean;
  muted?: boolean;
  reason?: string;
}

export interface UiSessionMessage {
  type: "ui.session";
  worker: string;
  model: string;
  voice: string;
}

export interface UiTaskMessage {
  type: "ui.task";
  task_id: string;
  text: string;
  status: TaskStatus;
  progress?: string;
  started_at?: number;
  pending: number;
  task_count: number;
}

export interface HelloAckMessage {
  type: "hello_ack";
  protocol_version: 1;
  session_id: string;
  paired: boolean;
  snapshot: {
    state: UiStateMessage;
    session: UiSessionMessage;
    tasks: UiTaskMessage[];
  };
}

export interface PairAckMessage {
  type: "pair.ack";
  ok: boolean;
  token?: string;
  reason?: string;
}

export interface AudioFlushMessage {
  type: "audio.flush";
  response_id?: string;
  response_id_hash?: number;
  reason?: string;
}

export interface CueMessage {
  type: "cue";
  name: CueName;
}

export interface DeviceControlMessage {
  type: "device.control";
  action: DeviceControlAction;
  volume?: number;
  page?: DevicePageName;
  enabled?: boolean;
  announce_mode?: AnnounceModeSetting;
  request_id?: string;
  keep_camera_on?: boolean;
}

export interface UiUserTranscriptMessage {
  type: "ui.user_transcript";
  item_id: string;
  text: string;
  ok: boolean;
}

export interface UiAssistantCaptionMessage {
  type: "ui.assistant_caption";
  response_id: string;
  delta: string;
  done: boolean;
  kind?: CaptionKind;
}

export interface UiResultMessage {
  type: "ui.result";
  task_id: string;
  /** Short spoken summary (also what Soma says). */
  summary: string;
  /** Optional longer result text for the device task tab. */
  detail?: string;
}

export interface UiStatsMessage {
  type: "ui.stats";
  heard_count: number;
  task_count: number;
  duration: number;
}

export interface UiErrorMessage {
  type: "ui.error";
  code: string;
  message: string;
}

/** code: proactive | visual | presence | followup | (other notices) */
export interface UiNoticeMessage {
  type: "ui.notice";
  code?: string;
  task_id?: string;
  message: string;
}

/**
 * Expression hint (gateway -> board). mood comes from the tone of what was said;
 * hour is the gateway's local hour (0-23) so the board, which has no clock, knows when it is late.
 * At least one of mood / hour is present. Older firmware ignores unknown message types.
 */
export interface UiMoodMessage {
  type: "ui.mood";
  mood?: "happy" | "curious" | "sleepy" | "comfort" | "pleased" | "calm";
  hour?: number;
}

export type GatewayToDeviceMessage =
  | HelloAckMessage
  | PairAckMessage
  | AudioFlushMessage
  | CueMessage
  | DeviceControlMessage
  | UiStateMessage
  | UiUserTranscriptMessage
  | UiAssistantCaptionMessage
  | UiTaskMessage
  | UiResultMessage
  | UiStatsMessage
  | UiErrorMessage
  | UiNoticeMessage
  | UiSessionMessage
  | UiMoodMessage
  | PingMessage
  | PongMessage;

export type AnyProtocolMessage = DeviceToGatewayMessage | GatewayToDeviceMessage;
