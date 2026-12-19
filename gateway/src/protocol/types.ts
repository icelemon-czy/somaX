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

export type DeviceToGatewayMessage =
  | HelloMessage
  | PairRequestMessage
  | CallStartMessage
  | CallHangupMessage
  | AudioMuteMessage
  | VolumeMessage
  | BargeInMessage
  | PingMessage
  | PongMessage;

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
  summary: string;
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

export interface UiNoticeMessage {
  type: "ui.notice";
  code?: string;
  task_id?: string;
  message: string;
}

export type GatewayToDeviceMessage =
  | HelloAckMessage
  | PairAckMessage
  | AudioFlushMessage
  | CueMessage
  | UiStateMessage
  | UiUserTranscriptMessage
  | UiAssistantCaptionMessage
  | UiTaskMessage
  | UiResultMessage
  | UiStatsMessage
  | UiErrorMessage
  | UiNoticeMessage
  | UiSessionMessage
  | PingMessage
  | PongMessage;

export type AnyProtocolMessage = DeviceToGatewayMessage | GatewayToDeviceMessage;
