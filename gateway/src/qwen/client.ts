import { EventEmitter } from "node:events";
import WebSocket from "ws";
import type { CaptionKind } from "../protocol/types.js";

export interface QwenToolCall {
  callId: string;
  name: string;
  argumentsJson: string;
}

export interface QwenClientEvents {
  connected: [];
  disconnected: [reason: string];
  reconnecting: [attempt: number];
  error: [code: string, message: string];
  speechStarted: [];
  speechStopped: [];
  userTranscript: [itemId: string, text: string, ok: boolean];
  responseCreated: [responseId: string, kind: CaptionKind];
  audioDelta: [responseId: string, pcm24k: Buffer];
  captionDelta: [responseId: string, delta: string, kind: CaptionKind];
  responseDone: [responseId: string, kind: CaptionKind];
  toolCall: [call: QwenToolCall];
}

export interface IQwenRealtimeClient extends EventEmitter<QwenClientEvents> {
  connect(): Promise<void>;
  disconnect(): void;
  isConnected(): boolean;
  sendAudio16k(pcm16k: Buffer): void;
  cancelResponse(responseId?: string): void;
  sendToolOutput(callId: string, output: Record<string, unknown>): void;
  injectBackgroundResult(taskId: string, summary: string): void;
  sendSimulatedUserText?(text: string): void;
}

export interface LiveQwenClientOptions {
  url: string;
  apiKey: string;
  model: string;
  voice: string;
  maxReconnectAttempts?: number;
  reconnectBaseDelayMs?: number;
}

export const SOMAX_SYSTEM_INSTRUCTIONS = [
  "你是桌面语音陪伴助手「小伴」。说话用自然简短的口语中文，不要念代码、表格、diff 或文件路径。",
  "日常闲聊直接回答；当用户让你查资料、读文件、分析日志、整理内容或执行需要动手的后台工作时，调用 dispatch_worker_task 工具异步派发，并简短告诉用户已经交给后台处理。",
  "当用户问任务进度时调用 get_task_status；当用户说取消或别做了时调用 cancel_worker_task。",
  "语音永远不批准任何敏感权限；若后台任务返回需要用户在电脑上处理，请口头提示用户去电脑上确认。"
].join("\n");

export const SOMAX_QWEN_TOOLS = [
  {
    type: "function",
    name: "dispatch_worker_task",
    description: "将需要动手的后台任务异步派发给 Mac 上的 somaxWorker 执行（立即返回，不阻塞语音对话）。",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", description: "清晰的任务描述（包含用户原话要点）" }
      },
      required: ["task"]
    }
  },
  {
    type: "function",
    name: "get_task_status",
    description: "查询当前 somaxWorker 后台任务的运行状态和进度。",
    parameters: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "可选任务编号，不填则返回最新任务" }
      }
    }
  },
  {
    type: "function",
    name: "cancel_worker_task",
    description: "取消正在进行或排队中的 somaxWorker 后台任务。",
    parameters: {
      type: "object",
      properties: {
        task_id: { type: "string", description: "可选任务编号，不填则取消当前正在进行的任务" }
      }
    }
  }
];

export class LiveQwenRealtimeClient
  extends EventEmitter<QwenClientEvents>
  implements IQwenRealtimeClient
{
  private readonly url: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly voice: string;
  private readonly maxReconnectAttempts: number;
  private readonly reconnectBaseDelayMs: number;

  private ws: WebSocket | null = null;
  private intentionalClose = false;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private currentResponseId: string | null = null;
  private currentKind: CaptionKind = "chat";
  private pendingResultResponse = false;
  private recentContext: Array<{ role: "user" | "assistant"; text: string }> = [];

  constructor(opts: LiveQwenClientOptions) {
    super();
    this.url = opts.url;
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.voice = opts.voice;
    this.maxReconnectAttempts = opts.maxReconnectAttempts ?? 3;
    this.reconnectBaseDelayMs = opts.reconnectBaseDelayMs ?? 1000;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  async connect(): Promise<void> {
    if (!this.apiKey) {
      throw new Error("DASHSCOPE_API_KEY is not configured");
    }
    this.intentionalClose = false;
    this.reconnectAttempts = 0;
    await this.openSocket(false);
  }

  disconnect(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000, "client_disconnect");
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  sendAudio16k(pcm16k: Buffer): void {
    if (!this.isConnected()) return;
    this.sendJson({
      type: "input_audio_buffer.append",
      audio: pcm16k.toString("base64")
    });
  }

  cancelResponse(_responseId?: string): void {
    if (!this.isConnected()) return;
    this.sendJson({ type: "response.cancel" });
    this.currentResponseId = null;
  }

  sendToolOutput(callId: string, output: Record<string, unknown>): void {
    if (!this.isConnected()) return;
    this.sendJson({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: callId,
        output: JSON.stringify(output)
      }
    });
    this.sendJson({ type: "response.create" });
  }

  injectBackgroundResult(taskId: string, summary: string): void {
    if (!this.isConnected()) return;
    this.pendingResultResponse = true;
    this.sendJson({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text: `[后台任务 ${taskId} 结果通知，请用简短口语中文向用户播报，不要念代码和路径] ${summary}`
          }
        ]
      }
    });
    this.sendJson({ type: "response.create" });
  }

  private buildEndpointUrl(): string {
    const u = new URL(this.url);
    if (!u.searchParams.has("model")) {
      u.searchParams.set("model", this.model);
    }
    return u.toString();
  }

  private openSocket(isReconnect: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const endpoint = this.buildEndpointUrl();
      const ws = new WebSocket(endpoint, {
        headers: {
          Authorization: `Bearer ${this.apiKey}`
        }
      });
      this.ws = ws;
      let settled = false;

      ws.on("open", () => {
        settled = true;
        this.reconnectAttempts = 0;
        this.sendSessionUpdate();
        if (isReconnect && this.recentContext.length > 0) {
          this.replayRecentContext();
        }
        this.emit("connected");
        resolve();
      });

      ws.on("message", (data) => {
        try {
          const text = typeof data === "string" ? data : data.toString("utf8");
          const ev = JSON.parse(text) as Record<string, unknown>;
          this.handleServerEvent(ev);
        } catch {
          // ignore malformed event
        }
      });

      ws.on("error", (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          this.emit("error", "qwen_ws_error", err.message);
        }
      });

      ws.on("close", (_code, reasonBuf) => {
        const reason = reasonBuf.toString("utf8") || "closed";
        if (this.ws === ws) this.ws = null;
        if (!settled) {
          settled = true;
          reject(new Error(`Qwen WSS closed before open: ${reason}`));
          return;
        }
        if (this.intentionalClose) {
          this.emit("disconnected", reason);
          return;
        }
        this.scheduleReconnect(reason);
      });
    });
  }

  private scheduleReconnect(reason: string): void {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.emit("error", "qwen_disconnected", "语音服务连接失败");
      this.emit("disconnected", reason);
      return;
    }
    this.reconnectAttempts += 1;
    const attempt = this.reconnectAttempts;
    const delay = this.reconnectBaseDelayMs * Math.pow(2, attempt - 1);
    this.emit("reconnecting", attempt);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket(true).catch(() => {
        this.scheduleReconnect("reconnect_failed");
      });
    }, delay);
  }

  private sendSessionUpdate(): void {
    this.sendJson({
      type: "session.update",
      session: {
        modalities: ["text", "audio"],
        voice: this.voice,
        instructions: SOMAX_SYSTEM_INSTRUCTIONS,
        input_audio_format: "pcm16",
        output_audio_format: "pcm16",
        turn_detection: {
          type: "server_vad",
          threshold: 0.5,
          silence_duration_ms: 600
        },
        tools: SOMAX_QWEN_TOOLS,
        tool_choice: "auto"
      }
    });
  }

  private replayRecentContext(): void {
    const summary = this.recentContext
      .slice(-6)
      .map((m) => `${m.role === "user" ? "用户" : "小伴"}：${m.text}`)
      .join("\n");
    this.sendJson({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text: `[断线重连上下文摘要，请自然衔接对话]\n${summary}`
          }
        ]
      }
    });
  }

  private pushContext(role: "user" | "assistant", text: string): void {
    if (!text.trim()) return;
    this.recentContext.push({ role, text: text.trim() });
    if (this.recentContext.length > 10) {
      this.recentContext.shift();
    }
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(payload));
  }

  private handleServerEvent(ev: Record<string, unknown>): void {
    const type = String(ev.type ?? "");
    switch (type) {
      case "input_audio_buffer.speech_started":
        this.emit("speechStarted");
        break;
      case "input_audio_buffer.speech_stopped":
        this.emit("speechStopped");
        break;
      case "conversation.item.input_audio_transcription.completed": {
        const itemId = String(ev.item_id ?? `item_${Date.now()}`);
        const text = String(ev.transcript ?? "").trim();
        this.pushContext("user", text);
        this.emit("userTranscript", itemId, text, true);
        break;
      }
      case "conversation.item.input_audio_transcription.failed": {
        const itemId = String(ev.item_id ?? `item_${Date.now()}`);
        this.emit("userTranscript", itemId, "", false);
        break;
      }
      case "response.created": {
        const resp = (ev.response as Record<string, unknown> | undefined) ?? {};
        const respId = String(resp.id ?? ev.response_id ?? `resp_${Date.now()}`);
        this.currentResponseId = respId;
        this.currentKind = this.pendingResultResponse ? "result" : "chat";
        this.pendingResultResponse = false;
        this.emit("responseCreated", respId, this.currentKind);
        break;
      }
      case "response.audio.delta": {
        const respId = String(ev.response_id ?? this.currentResponseId ?? "resp_unknown");
        const delta = typeof ev.delta === "string" ? ev.delta : "";
        if (delta) {
          this.emit("audioDelta", respId, Buffer.from(delta, "base64"));
        }
        break;
      }
      case "response.audio_transcript.delta":
      case "response.text.delta": {
        const respId = String(ev.response_id ?? this.currentResponseId ?? "resp_unknown");
        const delta = typeof ev.delta === "string" ? ev.delta : "";
        if (delta) {
          this.emit("captionDelta", respId, delta, this.currentKind);
        }
        break;
      }
      case "response.audio_transcript.done":
      case "response.text.done": {
        const transcript = String(ev.transcript ?? ev.text ?? "").trim();
        if (transcript) this.pushContext("assistant", transcript);
        break;
      }
      case "response.function_call_arguments.done": {
        const callId = String(ev.call_id ?? `call_${Date.now()}`);
        const name = String(ev.name ?? "");
        const args = String(ev.arguments ?? "{}");
        if (name) {
          this.emit("toolCall", { callId, name, argumentsJson: args });
        }
        break;
      }
      case "response.done": {
        const resp = (ev.response as Record<string, unknown> | undefined) ?? {};
        const respId = String(resp.id ?? ev.response_id ?? this.currentResponseId ?? "resp_unknown");
        this.emit("responseDone", respId, this.currentKind);
        if (this.currentResponseId === respId) {
          this.currentResponseId = null;
        }
        break;
      }
      case "error": {
        const errObj = (ev.error as Record<string, unknown> | undefined) ?? {};
        this.emit(
          "error",
          String(errObj.code ?? "qwen_error"),
          String(errObj.message ?? "语音服务返回错误")
        );
        break;
      }
    }
  }
}
