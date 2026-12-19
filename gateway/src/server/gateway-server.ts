import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { GatewayConfig } from "../config.js";
import {
  PROTOCOL_VERSION,
  type CallState,
  type DeviceToGatewayMessage,
  type GatewayToDeviceMessage,
  type UiSessionMessage,
  type UiStateMessage
} from "../protocol/types.js";
import {
  AudioFrameKind,
  DOWNLINK_FRAME_BYTES,
  chunkPcmFrames,
  decodeAudioFrame,
  encodeAudioFrame,
  hashResponseId
} from "../protocol/audio-frame.js";
import { validateDeviceMessage } from "../protocol/validate.js";
import { MdnsAdvertiser } from "../mdns/advertiser.js";
import { generateChimePcm24k } from "../audio/chime.js";
import { LiveQwenRealtimeClient, type IQwenRealtimeClient, type QwenToolCall } from "../qwen/client.js";
import { MockQwenRealtimeClient } from "../qwen/mock-client.js";
import { WorkerRunner } from "../worker/runner.js";

export interface GatewayServerDeps {
  qwenClient?: IQwenRealtimeClient;
  workerRunner?: WorkerRunner;
  mdns?: MdnsAdvertiser;
  log?: (msg: string) => void;
}

export class GatewayServer {
  private readonly config: GatewayConfig;
  private readonly log: (msg: string) => void;
  private readonly worker: WorkerRunner;
  private readonly qwen: IQwenRealtimeClient;
  private readonly mdns: MdnsAdvertiser;

  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private actualPort = 0;

  // Device connection state (single active board)
  private deviceWs: WebSocket | null = null;
  private deviceId: string | null = null;
  private devicePaired = false;
  private sessionId = "sess_" + crypto.randomBytes(6).toString("hex");
  private pairingCode = String(crypto.randomInt(100000, 999999));

  // Call / UI state
  private callState: CallState = "idle";
  private phase = "ready";
  private reconnecting = false;
  private muted = false;
  private volumeLevel = 60;
  private callStartedAt = 0;
  private heardCount = 0;
  private callTaskCount = 0;

  // Downlink audio & barge-in state
  private downlinkSeq = 0;
  private uplinkFrames = 0;
  private uplinkBytes = 0;
  private activeResponseId: string | null = null;
  private flushedResponseIds = new Set<string>();
  private pendingResultAnnouncements: Array<{ taskId: string; summary: string }> = [];

  // Timers
  private idleTimer: NodeJS.Timeout | null = null;
  private disconnectGraceTimer: NodeJS.Timeout | null = null;

  constructor(config: GatewayConfig, deps?: GatewayServerDeps) {
    this.config = config;
    this.log = deps?.log ?? ((m) => console.log(`[gateway] ${m}`));

    this.worker =
      deps?.workerRunner ??
      new WorkerRunner({
        workerDir: config.workerDir,
        statePath: config.statePath,
        command: config.workerCommand,
        taskTimeoutMs: config.taskTimeoutMs
      });

    this.qwen =
      deps?.qwenClient ??
      (config.qwenMode === "mock"
        ? new MockQwenRealtimeClient()
        : new LiveQwenRealtimeClient({
            url: config.qwenUrl,
            apiKey: config.dashscopeApiKey,
            model: config.qwenModel,
            voice: config.qwenVoice
          }));

    this.mdns =
      deps?.mdns ??
      new MdnsAdvertiser({
        enabled: config.mdnsEnabled,
        port: config.port
      });

    this.bindQwenEvents();
    this.bindWorkerEvents();
  }

  getPort(): number {
    return this.actualPort;
  }

  getPairingCode(): string {
    return this.pairingCode;
  }

  getPairingToken(): string {
    return this.config.pairingToken;
  }

  getWorkerRunner(): WorkerRunner {
    return this.worker;
  }

  getQwenClient(): IQwenRealtimeClient {
    return this.qwen;
  }

  async start(): Promise<void> {
    this.httpServer = http.createServer((req, res) => {
      const urlPath = (req.url ?? "/").split("?")[0];
      if (req.method === "GET" && urlPath === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            mode: this.config.qwenMode,
            call: this.callState,
            deviceConnected: this.deviceWs !== null,
            devicePaired: this.devicePaired,
            deviceId: this.deviceId,
            uplinkFrames: this.uplinkFrames,
            uplinkBytes: this.uplinkBytes,
            downlinkSeq: this.downlinkSeq,
            pendingTasks: this.worker.getPendingCount()
          })
        );
        return;
      }
      if (this.config.qwenMode === "mock" && req.method === "POST" && urlPath.startsWith("/debug/")) {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const bodyStr = Buffer.concat(chunks).toString("utf8");
          let body: Record<string, unknown> = {};
          if (bodyStr.trim()) {
            try { body = JSON.parse(bodyStr) as Record<string, unknown>; } catch { /* ignore */ }
          }
          if (urlPath === "/debug/call/start") {
            void this.startCall();
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, call: this.callState }));
            return;
          }
          if (urlPath === "/debug/call/say" && typeof body.text === "string") {
            this.resetIdleTimer();
            this.qwen.sendSimulatedUserText?.(body.text);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, text: body.text }));
            return;
          }
          if (urlPath === "/debug/call/end") {
            this.endCall("debug");
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, call: this.callState }));
            return;
          }
          res.writeHead(404);
          res.end("Not Found");
        });
        return;
      }
      res.writeHead(404);
      res.end("Not Found");
    });

    this.wss = new WebSocketServer({ noServer: true });

    this.httpServer.on("upgrade", (req, socket, head) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      if (pathname !== "/ws" && pathname !== "/") {
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.wss!.emit("connection", ws, req);
      });
    });

    this.wss.on("connection", (ws) => this.handleDeviceConnection(ws));

    await new Promise<void>((resolve, reject) => {
      this.httpServer!.once("error", reject);
      this.httpServer!.listen(this.config.port, this.config.host, () => {
        const addr = this.httpServer!.address();
        this.actualPort = typeof addr === "object" && addr ? addr.port : this.config.port;
        resolve();
      });
    });

    if (this.config.mdnsEnabled) {
      const started = this.mdns.start();
      if (started) {
        this.log(`mDNS _somax._tcp advertising on port ${this.actualPort}`);
      }
    }

    this.log(
      `Listening on ws://${this.config.host}:${this.actualPort}/ws (mode=${this.config.qwenMode}, pairingCode=${this.pairingCode})`
    );
  }

  async stop(): Promise<void> {
    this.clearIdleTimer();
    this.clearDisconnectGraceTimer();
    this.mdns.stop();
    this.qwen.disconnect();
    this.worker.shutdown();

    if (this.deviceWs) {
      try {
        this.deviceWs.close(1001, "gateway_shutdown");
      } catch {
        // ignore
      }
      this.deviceWs = null;
    }

    if (this.wss) {
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
      this.wss = null;
    }
    if (this.httpServer) {
      await new Promise<void>((resolve) => this.httpServer!.close(() => resolve()));
      this.httpServer = null;
    }
  }

  private getSessionInfo(): UiSessionMessage {
    return {
      type: "ui.session",
      worker: path.basename(this.config.workerDir) || "somaxWorker",
      model: this.config.qwenModel,
      voice: this.config.qwenVoice
    };
  }

  private getUiState(reason?: string): UiStateMessage {
    const msg: UiStateMessage = {
      type: "ui.state",
      call: this.callState,
      phase: this.phase,
      reconnecting: this.reconnecting,
      muted: this.muted
    };
    if (reason) msg.reason = reason;
    return msg;
  }

  private setCallState(next: CallState, opts?: { phase?: string; reason?: string }): void {
    this.callState = next;
    if (opts?.phase !== undefined) this.phase = opts.phase;
    this.sendJson(this.getUiState(opts?.reason));
  }

  private sendJson(msg: GatewayToDeviceMessage): void {
    if (!this.deviceWs || this.deviceWs.readyState !== WebSocket.OPEN) return;
    this.deviceWs.send(JSON.stringify(msg));
  }

  private sendBinary(frame: Buffer): void {
    if (!this.deviceWs || this.deviceWs.readyState !== WebSocket.OPEN) return;
    this.deviceWs.send(frame, { binary: true });
  }

  private sendChime(name: "call_start" | "call_end"): void {
    this.sendJson({ type: "cue", name });
    const pcm = generateChimePcm24k(name);
    for (const chunk of chunkPcmFrames(pcm, DOWNLINK_FRAME_BYTES)) {
      this.sendBinary(
        encodeAudioFrame({
          kind: AudioFrameKind.Cue,
          seq: ++this.downlinkSeq,
          responseIdHash: 0,
          payload: chunk
        })
      );
    }
  }

  private handleDeviceConnection(ws: WebSocket): void {
    // Replace stale device socket if a single board reconnects
    if (this.deviceWs && this.deviceWs !== ws) {
      try {
        this.deviceWs.close(1000, "replaced_by_reconnect");
      } catch {
        // ignore
      }
    }
    this.deviceWs = ws;
    this.devicePaired = false;
    this.clearDisconnectGraceTimer();

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        this.handleDeviceBinary(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      } else {
        this.handleDeviceText(data.toString("utf8"));
      }
    });

    ws.on("close", () => {
      if (this.deviceWs !== ws) return;
      this.deviceWs = null;
      this.devicePaired = false;
      if (this.isCallActive()) {
        this.startDisconnectGraceTimer();
      }
    });

    ws.on("error", () => {
      // handled by close
    });
  }

  private isCallActive(): boolean {
    return (
      this.callState === "connecting" ||
      this.callState === "listening" ||
      this.callState === "user_speaking" ||
      this.callState === "responding"
    );
  }

  private handleDeviceBinary(buf: Buffer): void {
    if (!this.devicePaired) return;
    let frame;
    try {
      frame = decodeAudioFrame(buf);
    } catch (err) {
      this.sendJson({
        type: "ui.error",
        code: "invalid_audio_frame",
        message: err instanceof Error ? err.message : "音频帧格式错误"
      });
      return;
    }

    if (frame.kind !== AudioFrameKind.Uplink) return;
    this.uplinkFrames += 1;
    this.uplinkBytes += frame.payload.length;
    if (this.uplinkFrames === 1 || this.uplinkFrames % 50 === 0) {
      this.log("Audio uplink rx: frames=" + this.uplinkFrames + " bytes=" + this.uplinkBytes + " seq=" + frame.seq + " payload=" + frame.payload.length + "B");
    }
    if (this.muted || !this.isCallActive()) return;
    if (!this.qwen.isConnected()) return;

    this.qwen.sendAudio16k(frame.payload);
  }

  private handleDeviceText(rawText: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      this.sendJson({ type: "ui.error", code: "invalid_json", message: "消息不是合法 JSON" });
      return;
    }

    // Mock-only helper message for local CLI testing without real microphone
    if (
      this.config.qwenMode === "mock" &&
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as Record<string, unknown>).type === "debug.say" &&
      typeof (parsed as Record<string, unknown>).text === "string"
    ) {
      if (!this.devicePaired || !this.isCallActive()) return;
      this.resetIdleTimer();
      this.qwen.sendSimulatedUserText?.(String((parsed as Record<string, unknown>).text));
      return;
    }

    const res = validateDeviceMessage(parsed);
    if (!res.ok) {
      this.sendJson({ type: "ui.error", code: "invalid_message", message: res.error });
      return;
    }

    const msg: DeviceToGatewayMessage = res.message;
    switch (msg.type) {
      case "ping":
        this.sendJson({ type: "pong", ts: msg.ts });
        return;
      case "pong":
        return;
      case "pair.request":
        this.handlePairRequest(msg.code, msg.device_id);
        return;
      case "hello":
        this.handleHello(msg.device_id, msg.token);
        return;
    }

    if (!this.devicePaired) {
      this.sendJson({ type: "ui.error", code: "unpaired", message: "设备尚未完成配对认证" });
      return;
    }

    switch (msg.type) {
      case "call.start":
        void this.startCall();
        break;
      case "call.hangup":
        this.endCall(msg.reason ?? "user");
        break;
      case "audio.mute":
        this.muted = msg.muted;
        this.sendJson(this.getUiState());
        break;
      case "volume":
        this.volumeLevel = msg.level;
        break;
      case "barge_in":
        this.handleBargeIn(msg.response_id, msg.source ?? "local_vad");
        break;
    }
  }

  private handlePairRequest(code: string, deviceId: string): void {
    const autoAccepted = Boolean(this.config.autoPair) && /^\d{6}$/.test(code);
    if (code !== this.pairingCode && !autoAccepted) {
      this.log("Pair rejected for " + deviceId + " (code mismatch)");
      this.sendJson({ type: "pair.ack", ok: false, reason: "配对码不正确" });
      return;
    }
    this.deviceId = deviceId;
    this.devicePaired = true;
    // Rotate pairing code after successful pairing (one-time)
    this.pairingCode = String(crypto.randomInt(100000, 999999));
    this.log("Device " + deviceId + " paired (autoPair=" + String(autoAccepted) + ")");
    this.sendJson({ type: "pair.ack", ok: true, token: this.config.pairingToken });
  }

  private handleHello(deviceId: string, token?: string): void {
    this.deviceId = deviceId;
    const paired = Boolean(token && token === this.config.pairingToken);
    this.devicePaired = paired;
    this.log("Device " + deviceId + " hello (paired=" + String(paired) + ")");
    this.sendJson({
      type: "hello_ack",
      protocol_version: PROTOCOL_VERSION,
      session_id: this.sessionId,
      paired,
      snapshot: {
        state: this.getUiState(),
        session: this.getSessionInfo(),
        tasks: this.worker.getSnapshotTasks()
      }
    });
  }

  private async startCall(): Promise<void> {
    if (this.isCallActive()) return;
    this.callStartedAt = Date.now();
    this.heardCount = 0;
    this.callTaskCount = 0;
    this.muted = false;
    this.flushedResponseIds.clear();
    this.setCallState("connecting", { phase: "connecting_qwen" });

    try {
      await this.qwen.connect();
      this.sendChime("call_start");
      this.setCallState("listening", { phase: "running" });
      this.resetIdleTimer();
    } catch (err) {
      this.setCallState("idle", { phase: "ready" });
      this.sendJson({
        type: "ui.error",
        code: "qwen_connect_failed",
        message: err instanceof Error ? err.message : "语音服务连接失败"
      });
    }
  }

  private endCall(reason: string): void {
    if (!this.isCallActive() && this.callState !== "ended") return;
    this.clearIdleTimer();
    this.clearDisconnectGraceTimer();
    this.activeResponseId = null;
    this.pendingResultAnnouncements = [];
    this.qwen.disconnect();

    const durationSec = this.callStartedAt
      ? Math.max(0, Math.round((Date.now() - this.callStartedAt) / 1000))
      : 0;
    this.sendChime("call_end");
    this.sendJson({
      type: "ui.stats",
      heard_count: this.heardCount,
      task_count: this.callTaskCount,
      duration: durationSec
    });
    // Per recommended default: in-flight somaxWorker tasks continue running after hangup!
    this.setCallState("ended", { phase: "ended", reason });
  }

  private handleBargeIn(responseId?: string, reason = "barge_in"): void {
    const target = responseId ?? this.activeResponseId ?? undefined;
    if (target) {
      this.flushedResponseIds.add(target);
    }
    this.activeResponseId = null;
    this.sendJson({
      type: "audio.flush",
      response_id: target,
      response_id_hash: hashResponseId(target),
      reason
    });
    this.qwen.cancelResponse(target);
    if (this.isCallActive()) {
      this.setCallState("user_speaking", { phase: "barge_in" });
      this.resetIdleTimer();
    }
  }

  private bindQwenEvents(): void {
    this.qwen.on("reconnecting", () => {
      this.reconnecting = true;
      this.sendJson(this.getUiState());
    });

    this.qwen.on("connected", () => {
      if (this.reconnecting) {
        this.reconnecting = false;
        this.sendJson(this.getUiState());
      }
    });

    this.qwen.on("error", (code, message) => {
      this.sendJson({ type: "ui.error", code, message });
    });

    this.qwen.on("speechStarted", () => {
      if (!this.isCallActive()) return;
      this.resetIdleTimer();
      if (this.activeResponseId) {
        this.handleBargeIn(this.activeResponseId, "server_vad");
      } else {
        this.setCallState("user_speaking", { phase: "running" });
      }
    });

    this.qwen.on("speechStopped", () => {
      if (!this.isCallActive()) return;
      this.resetIdleTimer();
      if (this.callState === "user_speaking") {
        this.setCallState("listening", { phase: "thinking" });
      }
    });

    this.qwen.on("userTranscript", (itemId, text, ok) => {
      if (ok && text) this.heardCount += 1;
      this.sendJson({
        type: "ui.user_transcript",
        item_id: itemId,
        text,
        ok
      });
    });

    this.qwen.on("responseCreated", (responseId) => {
      if (!this.isCallActive()) return;
      this.activeResponseId = responseId;
      this.resetIdleTimer();
      this.setCallState("responding", { phase: "running" });
    });

    this.qwen.on("audioDelta", (responseId, pcm24k) => {
      if (!this.isCallActive()) return;
      if (this.flushedResponseIds.has(responseId)) return;
      const hash = hashResponseId(responseId);
      for (const chunk of chunkPcmFrames(pcm24k, DOWNLINK_FRAME_BYTES)) {
        this.sendBinary(
          encodeAudioFrame({
            kind: AudioFrameKind.Downlink,
            seq: ++this.downlinkSeq,
            responseIdHash: hash,
            payload: chunk
          })
        );
      }
    });

    this.qwen.on("captionDelta", (responseId, delta, kind) => {
      if (!this.isCallActive()) return;
      if (this.flushedResponseIds.has(responseId)) return;
      this.sendJson({
        type: "ui.assistant_caption",
        response_id: responseId,
        delta,
        done: false,
        kind
      });
    });

    this.qwen.on("responseDone", (responseId, kind) => {
      if (!this.flushedResponseIds.has(responseId)) {
        this.sendJson({
          type: "ui.assistant_caption",
          response_id: responseId,
          delta: "",
          done: true,
          kind
        });
      }
      if (this.activeResponseId === responseId) {
        this.activeResponseId = null;
      }
      if (this.isCallActive()) {
        this.setCallState("listening", { phase: "running" });
        this.resetIdleTimer();
        this.flushPendingAnnouncements();
      }
    });

    this.qwen.on("toolCall", (call) => this.handleToolCall(call));
  }

  private handleToolCall(call: QwenToolCall): void {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(call.argumentsJson || "{}") as Record<string, unknown>;
    } catch {
      args = {};
    }

    if (call.name === "dispatch_worker_task") {
      const taskText = String(args.task ?? "").trim();
      if (!taskText) {
        this.qwen.sendToolOutput(call.callId, { ok: false, reason: "任务内容为空" });
        return;
      }
      this.callTaskCount += 1;
      const rec = this.worker.enqueue(taskText);
      this.qwen.sendToolOutput(call.callId, {
        ok: true,
        task_id: rec.taskId,
        status: rec.status,
        spoken: "好的，我已经交给后台去处理了，有结果立刻告诉你。"
      });
      return;
    }

    if (call.name === "get_task_status") {
      const id = typeof args.task_id === "string" && args.task_id ? args.task_id : undefined;
      const rec = id ? this.worker.getTask(id) : this.worker.listTasks().at(-1);
      if (!rec) {
        this.qwen.sendToolOutput(call.callId, {
          ok: true,
          has_task: false,
          spoken: "目前没有正在进行的后台任务。"
        });
        return;
      }
      this.qwen.sendToolOutput(call.callId, {
        ok: true,
        task_id: rec.taskId,
        status: rec.status,
        progress: rec.progress ?? "",
        summary: rec.summary ?? "",
        spoken: `任务 ${rec.taskId} 当前状态是 ${rec.status}${rec.progress ? "，" + rec.progress : ""}。`
      });
      return;
    }

    if (call.name === "cancel_worker_task") {
      const id = typeof args.task_id === "string" && args.task_id ? args.task_id : undefined;
      const result = this.worker.cancel(id);
      this.qwen.sendToolOutput(call.callId, {
        ...result,
        spoken: result.ok ? `好的，已经取消任务 ${result.taskId}。` : (result.reason ?? "没有可取消的任务。")
      });
      return;
    }

    this.qwen.sendToolOutput(call.callId, { ok: false, reason: `未知工具：${call.name}` });
  }

  private bindWorkerEvents(): void {
    this.worker.on("task", (uiTask) => {
      this.sendJson(uiTask);
    });

    this.worker.on("notice", (rec, message) => {
      this.sendJson({
        type: "ui.notice",
        code: "permission_denied",
        task_id: rec.taskId,
        message
      });
    });

    this.worker.on("result", (rec, summary) => {
      this.sendJson({
        type: "ui.result",
        task_id: rec.taskId,
        summary
      });

      if (!this.isCallActive() || !this.qwen.isConnected()) return;

      if (this.callState === "listening" && !this.activeResponseId) {
        this.qwen.injectBackgroundResult(rec.taskId, summary);
      } else {
        this.pendingResultAnnouncements.push({ taskId: rec.taskId, summary });
      }
    });
  }

  private flushPendingAnnouncements(): void {
    if (!this.isCallActive() || !this.qwen.isConnected()) return;
    if (this.activeResponseId || this.callState !== "listening") return;
    const next = this.pendingResultAnnouncements.shift();
    if (next) {
      this.qwen.injectBackgroundResult(next.taskId, next.summary);
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    if (this.config.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      if (!this.isCallActive()) return;
      // Extend one window if a response or worker task is still in progress
      if (this.activeResponseId || this.worker.getPendingCount() > 0) {
        this.resetIdleTimer();
        return;
      }
      this.endCall("idle");
    }, this.config.idleTimeoutMs);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private startDisconnectGraceTimer(): void {
    this.clearDisconnectGraceTimer();
    this.disconnectGraceTimer = setTimeout(() => {
      if (!this.deviceWs && this.isCallActive()) {
        this.endCall("device_offline");
      }
    }, this.config.reconnectGraceMs);
  }

  private clearDisconnectGraceTimer(): void {
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
  }
}
