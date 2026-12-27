import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { GatewayConfig } from "../config.js";
import { describeImage, saveSnapshotJpeg, SNAPSHOT_DIR } from "../vision/snapshot.js";
import {
  PROTOCOL_VERSION,
  type CallState,
  type TaskStatus,
  type DeviceCapabilities,
  type DeviceToGatewayMessage,
  type GatewayToDeviceMessage,
  type UiSessionMessage,
  type UiStateMessage
} from "../protocol/types.js";
import type { DeviceControlAction, DevicePageName } from "../protocol/types.js";
import {
  AudioFrameKind,
  DOWNLINK_FRAME_BYTES,
  chunkPcmFrames,
  decodeAudioFrame,
  encodeAudioFrame,
  hashResponseId
} from "../protocol/audio-frame.js";
import { validateDeviceMessage } from "../protocol/validate.js";
import { HomeMap } from "../map/home-map.js";
import { moodFromTone } from "../protocol/mood.js";
import { MdnsAdvertiser } from "../mdns/advertiser.js";
import { WakeWordDetector } from "../kws/wake-word.js";
import { generateChimePcm24k } from "../audio/chime.js";
import { LiveQwenRealtimeClient, synthesizeOneShot, type IQwenRealtimeClient, type QwenToolCall } from "../qwen/client.js";
import { ANNOUNCE_KWS_TAIL_MS, Announcer, type AnnouncerDeps } from "../audio/announcer.js";
import type { StructuredPresence } from "../proactive/sensors/index.js";
import { MockQwenRealtimeClient } from "../qwen/mock-client.js";
import { WorkerRunner } from "../worker/runner.js";
import {
  DISPATCH_SPOKEN,
  PERSONA_SPEAK_HINT,
  humanizeMechanicsText,
  spokenTaskStatus
} from "../qwen/persona.js";
import { MemoryHub } from "../memory/hub.js";
import { MemoryLlm } from "../memory/llm.js";
import { inQuietHours, ProactiveEngine } from "../proactive/engine.js";
import { Heartbeat } from "../proactive/heartbeat.js";
import { cleanupSensorTemp, combinePresence, PresenceSensors } from "../proactive/sensors/index.js";
import { parsePresenceAnswer, PRESENCE_VISION_QUESTION } from "../proactive/presence.js";

export interface GatewayServerDeps {
  qwenClient?: IQwenRealtimeClient;
  workerRunner?: WorkerRunner;
  mdns?: MdnsAdvertiser;
  log?: (msg: string) => void;
  /** Test override for the memory LLM (e.g. a mock responder). */
  memoryLlm?: MemoryLlm;
  /** Test overrides for one-shot announcements. */
  announceSynthesize?: AnnouncerDeps["synthesize"];
  announcePresence?: () => Promise<StructuredPresence>;
  announceNow?: () => Date;
}

const BARGE_IN_COOLDOWN_MS = 1000;

export class GatewayServer {
  private readonly config: GatewayConfig;
  private readonly deps?: GatewayServerDeps;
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
  private deviceCapabilities: DeviceCapabilities | null = null;
  private moodClockTimer: NodeJS.Timeout | null = null;
  private sessionId = "sess_" + crypto.randomBytes(6).toString("hex");
  private pairingCode = String(crypto.randomInt(100000, 999999));

  // Call / UI state
  private callState: CallState = "idle";
  private phase = "ready";
  private reconnecting = false;
  private muted = false;
  private volumeLevel = 60;
  private cameraEnabled = false;
  private homeMap = new HomeMap();
  private lastCsiLogAt = 0;
  /** On-screen do-not-disturb reported by the device. */
  private dndEnabled = false;
  private pendingSnapshots = new Map<
    string,
    { resolve: (r: { ok: boolean; data?: Buffer; width: number; height: number; format: string; error?: string }) => void }
  >();
  lastSnapshotPath: string | null = null;
  private speakerEnabled = true;
  private callStartedAt = 0;
  private heardCount = 0;
  private callTaskCount = 0;

  // Downlink audio & barge-in state
  private downlinkSeq = 0;
  private uplinkFrames = 0;
  private uplinkBytes = 0;
  private lastUplinkRms = 0;
  private lastUplinkPeak = 0;
  private uplinkWinSumSq = 0;
  private uplinkWinSamples = 0;
  private uplinkWinPeak = 0;
  private uplinkForwarded = 0;
  private uplinkDroppedNoQwen = 0;
  private uplinkDump: fs.WriteStream | null = null;
  private qwenEnsureInFlight = false;
  private qwenLastEnsureAt = 0;
  private activeResponseId: string | null = null;
  private lastResponseId: string | null = null;
  private lastResponseDone = false;
  private lastBargeInAt = 0;
  private lastBargeInHash = 0;
  private flushedResponseIds = new Set<string>();
  private pendingResultAnnouncements: Array<{ taskId: string; summary: string }> = [];

  // Offline KWS & voice goodbye state
  private readonly kws: WakeWordDetector;
  private kwsWakeCount = 0;
  private memory: MemoryHub | null = null;
  private readonly recordedWorkerResults = new Set<string>();
  private proactive: ProactiveEngine | null = null;
  private heartbeat: Heartbeat | null = null;
  private readonly announcer: Announcer;
  private presenceSensors: PresenceSensors | null = null;
  private readonly announcedWorkerKeys = new Set<string>();
  private assistantCaptionBuf = new Map<string, string>();

  private pendingVoiceGoodbye = false;
  private goodbyeResponseBytes = 0;
  private goodbyeTimer: NodeJS.Timeout | null = null;

  // Downlink timing diagnostics
  private responseTiming = new Map<
    string,
    {
      createdAt: number;
      firstAudioAt?: number;
      lastAudioAt?: number;
      chunks: number;
      frames: number;
      bytes: number;
      maxGapMs: number;
    }
  >();

  // Timers & wake / liveness watch
  private idleTimer: NodeJS.Timeout | null = null;
  private disconnectGraceTimer: NodeJS.Timeout | null = null;
  private responseWatchdogTimer: NodeJS.Timeout | null = null;
  private wakeWatchTimer: NodeJS.Timeout | null = null;
  private lastWakeTickAt = 0;
  private lastDeviceRxAt = 0;

  constructor(config: GatewayConfig, deps?: GatewayServerDeps) {
    this.config = config;
    this.deps = deps;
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

    this.announcer = new Announcer({
      mode: config.announceMode ?? "auto",
      statePath: path.join(config.configDir, "announce-state.json"),
      synthesize:
        deps?.announceSynthesize ??
        (async (text, signal) => {
          if (config.qwenMode === "mock") throw new Error("synthesis_unavailable_in_mock");
          return synthesizeOneShot(text, {
            url: config.qwenUrl,
            apiKey: config.dashscopeApiKey,
            model: config.qwenModel,
            voice: config.qwenVoice,
            signal
          });
        }),
      getGates: () => ({
        deviceConnected: this.deviceWs !== null,
        devicePaired: this.devicePaired,
        dnd: this.dndEnabled,
        inCall: this.isCallActive(),
        speakerEnabled: this.speakerEnabled && this.volumeLevel > 0
      }),
      getPresence: async () => {
        if (this.deps?.announcePresence) return this.deps.announcePresence();
        if (this.presenceSensors) return this.presenceSensors.readPresence();
        return combinePresence(null, this.homeMap.presence(this.deviceWs !== null));
      },
      sendJson: (msg) => this.sendJson(msg),
      sendBinary: (frame) => this.sendBinary(frame),
      nextDownlinkSeq: () => ++this.downlinkSeq,
      onPlaybackStart: (durationMs) => this.kws.gateForAnnouncement(durationMs, ANNOUNCE_KWS_TAIL_MS),
      onPlaybackCancel: () => this.kws.endAnnouncementGate(ANNOUNCE_KWS_TAIL_MS),
      quietHours: (now) =>
        inQuietHours(now, config.heartbeatQuietStartHour ?? 23, config.heartbeatQuietEndHour ?? 7),
      log: (m) => this.log(m),
      now: deps?.announceNow
    });

    this.mdns =
      deps?.mdns ??
      new MdnsAdvertiser({
        enabled: config.mdnsEnabled,
        port: config.port
      });

    const dumpPath = process.env.SOMAX_UPLINK_DUMP;
    if (dumpPath) {
      try {
        this.uplinkDump = fs.createWriteStream(dumpPath, { flags: "w" });
        this.log("Uplink PCM dump enabled: " + dumpPath);
      } catch {
        this.uplinkDump = null;
      }
    }
    this.kws = new WakeWordDetector({
      enabled: config.qwenMode === "mock" && process.env.SOMAX_KWS_ENABLED === undefined ? false : undefined,
      log: (m) => this.log("KWS: " + m)
    });
    this.kws.on("wake", (keyword) => {
      if (this.kws.isAnnouncementGated()) {
        this.log("Ignoring wake word during announcement playback");
        return;
      }
      this.kwsWakeCount += 1;
      this.log("Wake word detected: " + keyword + " (call=" + this.callState + " paired=" + this.devicePaired + " muted=" + this.muted + ")");
      if (!this.isCallActive() && this.devicePaired && !this.muted) {
        void this.startCall();
      }
    });
    this.bindQwenEvents();
    this.bindWorkerEvents();
  }

  private async initMemoryHub(): Promise<void> {
    if (this.memory) return;
    try {
      this.memory = await MemoryHub.create({
        config: this.config,
        llm: this.deps?.memoryLlm,
        log: (m) => this.log("Memory: " + m)
      });
      this.qwen.setExtraInstructionsGetter?.(() => this.memory?.getInstructionsExtra() ?? "");
      this.worker.setMemoryPrefixFn((taskText) => this.memory?.getWorkerMemoryPrefix(taskText) ?? "");
      this.memory.start();

      this.proactive = new ProactiveEngine({
        config: this.config,
        hub: this.memory,
        llm: this.memory.getLlm(),
        getGates: () => ({
          deviceOnline: this.deviceWs !== null && this.devicePaired,
          inCall: this.isCallActive(),
          dndEnabled: this.dndEnabled
        }),
        checkPresence: () => this.checkDeskPresence(),
        onNudge: async (nudge) => {
          const code = nudge.kind === "visual" ? "visual" : nudge.kind;
          this.sendJson({ type: "ui.notice", code, message: nudge.text });
          if (!nudge.speak) return;
          if (this.dndEnabled) return;
          if (!this.config.proactiveSpeak) return;
          if (!this.isCallActive()) {
            try { await this.startCall(); } catch { return; }
          }
          if (this.qwen.isConnected()) this.qwen.injectBackgroundResult("proactive", nudge.text);
        },
        log: (m) => this.log("Proactive: " + m)
      });
      this.proactive.start();
    } catch (err) {
      this.log("Memory hub init failed: " + String(err));
    }
    this.initHeartbeat();
  }

  /** Heartbeat (心跳): gateway-only, visual bubbles + expressions, never speaks. */
  private initHeartbeat(): void {
    if (this.heartbeat) return;
    try {
      const llm =
        this.memory?.getLlm() ??
        this.deps?.memoryLlm ??
        new MemoryLlm({
          provider: this.config.qwenMode === "mock" ? "mock" : "bailian",
          url: this.config.memoryLlmUrl,
          model: this.config.memoryLlmModel,
          apiKey: this.config.dashscopeApiKey
        });
      // Read-only presence sensing. In mock mode the real Mac/camera sensors stay off so tests never observe the machine.
      let sensors: PresenceSensors | null = null;
      if (this.config.qwenMode !== "mock") {
        cleanupSensorTemp();
        sensors = new PresenceSensors({
          config: this.config,
          isCameraEnabled: () => this.cameraEnabled,
          captureCamera: async () => {
            // Only look when the user already turned the board camera on. Never enable it here.
            if (!this.cameraEnabled) return { ok: false, width: 0, height: 0, format: "", error: "camera_off" };
            return this.requestDeviceSnapshot({ keepCameraOn: true, timeoutMs: 6000 });
          },
          log: (m) => this.log("Heartbeat sensors: " + m),
          getCsiPresence: () => this.homeMap.presence(this.deviceWs !== null)
        });
        this.presenceSensors = sensors;
      }
      this.heartbeat = new Heartbeat({
        config: this.config,
        hub: this.memory,
        llm,
        sensors,
        getGates: () => ({
          deviceConnected: this.deviceWs !== null,
          devicePaired: this.devicePaired,
          dnd: this.dndEnabled,
          inCall: this.isCallActive() || this.announcer.busy
        }),
        send: (msg) => this.sendJson(msg),
        log: (m) => this.log("Heartbeat: " + m),
        announce:
          this.announcer.mode === "auto"
            ? {
                context: () => this.announcer.context(),
                submit: (d) => {
                  this.announcer.submit({ source: "heartbeat", ...d });
                }
              }
            : undefined
      });
      this.heartbeat.start();
    } catch (err) {
      this.log("Heartbeat init failed: " + String(err));
    }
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
    await this.initMemoryHub();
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
            deviceCapabilities: this.deviceCapabilities,
            aec: this.deviceCapabilities?.aec ?? null,
            uplinkFrames: this.uplinkFrames,
            uplinkBytes: this.uplinkBytes,
            downlinkSeq: this.downlinkSeq,
            pendingTasks: this.worker.getPendingCount(),
            qwenConnected: this.qwen.isConnected(),
            lastUplinkRms: Math.round(this.lastUplinkRms),
            lastUplinkPeak: this.lastUplinkPeak,
            uplinkForwarded: this.uplinkForwarded,
            uplinkDroppedNoQwen: this.uplinkDroppedNoQwen,
            kwsReady: this.kws.isReady(),
            kwsWakeCount: this.kwsWakeCount,
            cameraEnabled: this.cameraEnabled,
            lastSnapshotPath: this.lastSnapshotPath ?? null,
            map: this.homeMap.snapshot(this.deviceWs !== null),
            memory: (() => {
              const h = this.memory?.health();
              if (!h) return { enabled: false };
              return { ...h, proactiveEnabled: this.config.proactiveEnabled };
            })(),
            heartbeat: this.heartbeat
              ? this.heartbeat.health()
              : { enabled: this.config.heartbeatEnabled !== false, started: false },
            announce: { ...this.announcer.health(), kwsGated: this.kws.isAnnouncementGated() }
          })
        );
        return;
      }
      if (req.method === "GET" && urlPath === "/api/map") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, deviceConnected: this.deviceWs !== null, ...this.homeMap.snapshot(this.deviceWs !== null) }));
        return;
      }
      if (req.method === "POST" && urlPath === "/device/snapshot") {
        this.handleSnapshotUpload(req, res);
        return;
      }
      if ((this.config.qwenMode === "mock" || process.env.SOMAX_DEBUG_HTTP === "1") && req.method === "POST" && urlPath.startsWith("/debug/")) {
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
          if (urlPath === "/debug/cue" && typeof body.name === "string") {
            if (this.deviceWs && this.deviceWs.readyState === WebSocket.OPEN) {
              this.deviceWs.send(JSON.stringify({ type: "cue", name: body.name }));
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, cue: body.name }));
            return;
          }
          if (urlPath === "/debug/control" && typeof body.action === "string") {
            const action = body.action as DeviceControlAction;
            const vol = typeof body.volume === "number" ? Math.max(0, Math.min(100, Math.round(body.volume))) : undefined;
            const page = typeof body.page === "string" ? (body.page as DevicePageName) : undefined;
            this.sendDeviceControl(action, { volume: vol, page });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, action, volume: vol, page }));
            return;
          }
          if (urlPath === "/debug/call/say" && typeof body.text === "string") {
            this.resetIdleTimer();
            this.qwen.sendSimulatedUserText?.(body.text);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, text: body.text }));
            return;
          }
          if (urlPath === "/debug/play") {
            // Send N seconds of 24 kHz mono tone as fast as generated (bursty, like Qwen)
            const secs = typeof body.seconds === "number" ? body.seconds : 6;
            const total = Math.floor(24000 * secs);
            const freq = Number(process.env.SOMAX_TONE_HZ) || 440;
            const pcm = Buffer.alloc(total * 2);
            for (let i = 0; i < total; i++) {
              pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / 24000) * (Number(process.env.SOMAX_TONE_AMP) || 6000)), i * 2);
            }
            const hash = hashResponseId("debug_tone");
            let n = 0;
            for (const chunk of chunkPcmFrames(pcm, DOWNLINK_FRAME_BYTES)) {
              this.sendBinary(encodeAudioFrame({ kind: AudioFrameKind.Downlink, seq: ++this.downlinkSeq, responseIdHash: hash, payload: chunk }));
              n++;
            }
            this.log("Debug play sent frames=" + n + " downlinkSeq=" + this.downlinkSeq);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, frames: n }));
            return;
          }
          if (urlPath === "/debug/uplink_wav" && typeof body.path === "string") {
            // Debug: feed a 16 kHz mono PCM16 WAV into Qwen as if the device sent it
            const wav = fs.readFileSync(body.path);
            const pcm = wav.subarray(44);
            let n = 0;
            const timer = setInterval(() => {
              const off = n * 640;
              if (off >= pcm.length) {
                // trailing silence so server VAD ends the turn
                if (n * 640 < pcm.length + 640 * 75) { this.qwen.sendAudio16k(Buffer.alloc(640)); n++; return; }
                clearInterval(timer); return;
              }
              this.qwen.sendAudio16k(pcm.subarray(off, off + 640));
              n++;
            }, 20);
            this.log("Debug uplink wav fed: " + body.path);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, bytes: pcm.length }));
            return;
          }
          if (urlPath === "/debug/snapshot") {
            const q = typeof body.question === "string" ? body.question : undefined;
            const keep = body.keep_camera_on === true;
            void this.captureAndDescribe(q, keep).then((out) => {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify(out));
            });
            return;
          }
          if (urlPath === "/debug/call/end") {
            this.endCall("debug");
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, call: this.callState }));
            return;
          }
          if (urlPath === "/debug/memory/extract") {
            void this.memory?.ingestor.extractNow({ force: true }).then((ok) => {
              res.writeHead(200, { "Content-Type": "application/json" });
              const h = this.memory?.health();
              res.end(JSON.stringify({ ok, memory: h ? { ...h, proactiveEnabled: this.config.proactiveEnabled } : null }));
            });
            return;
          }
          if (urlPath === "/debug/memory/instructions") {
            const text = this.memory?.getInstructionsExtra() ?? "";
            const last = this.qwen.getLastInstructions?.() ?? "";
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, extra: text, lastInstructions: last, lastInstructionsHasMemory: last.includes("【Soma 本地记忆】") }));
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
        this.log(`mDNS _lulu._tcp advertising on port ${this.actualPort}`);
      }
    }

    this.startWakeWatch();
    this.kws.start();

    this.log(
      `Listening on ws://${this.config.host}:${this.actualPort}/ws (mode=${this.config.qwenMode}, pairingCode=${this.pairingCode})`
    );
  }

  async stop(): Promise<void> {
    this.announcer.stop();
    this.proactive?.stop();
    this.heartbeat?.stop();
    this.memory?.stop();
    this.stopWakeWatch();
    this.clearIdleTimer();
    this.clearDisconnectGraceTimer();
    this.clearGoodbyeTimer();
    this.clearResponseWatchdog();
    this.kws.stop();
    this.mdns.stop();
    this.stopMoodClock();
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
      worker: "Soma Worker",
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


  private handleSnapshotUpload(req: http.IncomingMessage, res: http.ServerResponse): void {
    const u = new URL(req.url ?? "/", "http://localhost");
    const reqId = (u.searchParams.get("req_id") ?? "").slice(0, 47);
    const width = Number(u.searchParams.get("w") ?? 0);
    const height = Number(u.searchParams.get("h") ?? 0);
    const format = u.searchParams.get("fmt") ?? "rgb565be";
    const devErr = u.searchParams.get("error");
    const pending = this.pendingSnapshots.get(reqId);
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= 4 * 1024 * 1024) chunks.push(c);
    });
    req.on("end", () => {
      const data = Buffer.concat(chunks);
      if (!pending) {
        this.log("Snapshot upload for unknown/expired req_id=" + reqId + " (" + data.length + " bytes)");
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unknown_request" }));
        return;
      }
      this.pendingSnapshots.delete(reqId);
      if (devErr) {
        pending.resolve({ ok: false, width, height, format, error: devErr });
      } else {
        pending.resolve({ ok: true, data, width, height, format });
      }
      this.log("Snapshot upload req_id=" + reqId + " " + width + "x" + height + " " + format + " bytes=" + data.length + (devErr ? " error=" + devErr : ""));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  }


  /**
   * Brief presence look for spoken companionship.
   * Takes one snapshot and asks the vision model whether someone is at the desk.
   * Restores the camera to the state it had before the look: a camera the user
   * already had open stays on, and a camera that was off ends off.
   */
  async checkDeskPresence(): Promise<boolean | null> {
    if (!this.config.proactivePresenceEnabled) return null;
    if (!this.deviceWs || !this.devicePaired) return null;
    const cameraWasOn = this.cameraEnabled;
    const restoreCamera = () => {
      if (cameraWasOn) {
        // Firmware leaves the camera on when it was already on; do not turn it off.
        this.cameraEnabled = true;
        return;
      }
      try {
        this.sendDeviceControl("camera_off");
      } catch {
        /* ignore */
      }
      this.cameraEnabled = false;
    };
    try {
      const snap = await this.requestDeviceSnapshot({ keepCameraOn: cameraWasOn, timeoutMs: 6000 });
      restoreCamera();
      if (!snap.ok || !snap.data) {
        this.log("Presence look failed: " + (snap.error ?? "no data"));
        return null;
      }
      let saved;
      try {
        saved = await saveSnapshotJpeg(snap.data, {
          width: snap.width,
          height: snap.height,
          format: snap.format
        });
      } catch (e) {
        this.log("Presence save failed: " + String(e));
        return null;
      }
      if (saved.nonBlackRatio < 0.02) return false;
      const vis = await describeImage(saved.path, PRESENCE_VISION_QUESTION, {
        apiKey: this.config.dashscopeApiKey
      });
      if (!vis.ok || !vis.description) {
        this.log("Presence vision fail: " + (vis.error ?? "empty"));
        return null;
      }
      const present = parsePresenceAnswer(vis.description);
      this.log("Presence look -> " + String(present) + " raw=" + vis.description.slice(0, 40));
      return present;
    } catch (err) {
      this.log("Presence look error: " + String(err));
      restoreCamera();
      return null;
    }
  }

  /** Ask Korvo-1 for a snapshot and wait for its HTTP upload. */
  requestDeviceSnapshot(opts?: { keepCameraOn?: boolean; timeoutMs?: number }): Promise<{
    ok: boolean; data?: Buffer; width: number; height: number; format: string; error?: string;
  }> {
    if (!this.deviceWs || this.deviceWs.readyState !== WebSocket.OPEN || !this.devicePaired) {
      return Promise.resolve({ ok: false, width: 0, height: 0, format: "", error: "设备未连接" });
    }
    const reqId = "snap_" + crypto.randomBytes(6).toString("hex");
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingSnapshots.delete(reqId)) {
          resolve({ ok: false, width: 0, height: 0, format: "", error: "等待设备拍照超时" });
        }
      }, opts?.timeoutMs ?? 6000);
      this.pendingSnapshots.set(reqId, {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        }
      });
      this.sendDeviceControl("capture_photo", { requestId: reqId, keepCameraOn: opts?.keepCameraOn });
    });
  }

  /** Snapshot -> save JPEG -> vision model. Used by the see_camera tool (and tests). */
  async captureAndDescribe(question?: string, keepCameraOn?: boolean): Promise<Record<string, unknown>> {
    const t0 = Date.now();
    const snap = await this.requestDeviceSnapshot({ keepCameraOn, timeoutMs: 6000 });
    if (!snap.ok || !snap.data) {
      return { ok: false, reason: snap.error ?? "拍照失败", spoken: "抱歉，这次没能从相机拍到照片。" };
    }
    if (keepCameraOn) this.cameraEnabled = true;
    let saved;
    try {
      saved = await saveSnapshotJpeg(snap.data, { width: snap.width, height: snap.height, format: snap.format });
    } catch (e) {
      return { ok: false, reason: "保存照片失败: " + (e as Error).message, spoken: "拍到了照片，但保存失败了。" };
    }
    this.lastSnapshotPath = saved.path;
    const snapMs = Date.now() - t0;
    this.log(
      "Snapshot saved: " + saved.path + " (" + saved.width + "x" + saved.height + ", " + saved.bytes +
        " bytes, nonBlack=" + Math.round(saved.nonBlackRatio * 100) + "%, capture " + snapMs + " ms)"
    );
    if (saved.nonBlackRatio < 0.02) {
      return { ok: false, saved_path: saved.path, reason: "画面几乎全黑", spoken: "我拍到了一张几乎全黑的照片，可能镜头被挡住了或者光线太暗。" };
    }
    const vis = await describeImage(saved.path, question, { apiKey: this.config.dashscopeApiKey });
    this.log("Vision " + vis.model + " -> " + (vis.ok ? "ok" : "fail") + " in " + vis.latencyMs + " ms" + (vis.ok ? "" : ": " + vis.error));
    if (!vis.ok) {
      return { ok: false, saved_path: saved.path, reason: vis.error, spoken: "照片拍好了，但我暂时看不清画面内容。" };
    }
    if (vis.description) {
      if (this.memory?.enabled) this.memory.ingestor.recordVisionEvent(vis.description);
    }
    return { ok: true, saved_path: saved.path, description: vis.description, model: vis.model };
  }

  private sendJson(msg: GatewayToDeviceMessage): void {
    if (!this.deviceWs || this.deviceWs.readyState !== WebSocket.OPEN) return;
    this.deviceWs.send(JSON.stringify(msg));
  }

  private sendBinary(frame: Buffer): void {
    if (!this.deviceWs || this.deviceWs.readyState !== WebSocket.OPEN) return;
    this.deviceWs.send(frame, { binary: true });
  }

  private startWakeWatch(): void {
    this.stopWakeWatch();
    this.lastWakeTickAt = Date.now();
    this.wakeWatchTimer = setInterval(() => {
      const now = Date.now();
      const gap = now - this.lastWakeTickAt;
      this.lastWakeTickAt = now;
      if (gap > 15_000) {
        this.log("System wake detected (timer jump " + gap + "ms); re-advertising mDNS and checking device socket");
        if (this.config.mdnsEnabled) {
          const ok = this.mdns.restart();
          this.log("mDNS re-advertise after wake: " + (ok ? "ok" : "skipped"));
        }
        if (this.deviceWs && this.deviceWs.readyState === WebSocket.OPEN && this.lastDeviceRxAt > 0 && now - this.lastDeviceRxAt > 10_000) {
          this.log("Dropping stale device socket after wake (silent " + (now - this.lastDeviceRxAt) + "ms)");
          try {
            this.deviceWs.terminate();
          } catch {
            // ignore
          }
        }
        return;
      }
      if (this.config.mdnsEnabled && !this.mdns.isRunning()) {
        if (this.mdns.start()) {
          this.log("mDNS _lulu._tcp advertiser restarted on port " + this.actualPort);
        }
      }
      if (this.deviceWs && this.deviceWs.readyState === WebSocket.OPEN && this.lastDeviceRxAt > 0 && now - this.lastDeviceRxAt > 20_000) {
        this.log("Dropping dead device socket (silent " + (now - this.lastDeviceRxAt) + "ms)");
        try {
          this.deviceWs.terminate();
        } catch {
          // ignore
        }
      }
    }, 5_000);
    this.wakeWatchTimer.unref?.();
  }

  private stopWakeWatch(): void {
    if (this.wakeWatchTimer) {
      clearInterval(this.wakeWatchTimer);
      this.wakeWatchTimer = null;
    }
  }

  private sendChime(name: "call_start" | "call_end"): void {
    this.sendJson({ type: "cue", name });
    const pcm = generateChimePcm24k(name);
    const chunks = chunkPcmFrames(pcm, DOWNLINK_FRAME_BYTES);
    const firstSeq = this.downlinkSeq + 1;
    for (const chunk of chunks) {
      this.sendBinary(
        encodeAudioFrame({
          kind: AudioFrameKind.Cue,
          seq: ++this.downlinkSeq,
          responseIdHash: 0,
          payload: chunk
        })
      );
    }
    this.log("Downlink chime=" + name + " frames=" + chunks.length + " bytes=" + pcm.length + " seq=" + firstSeq + ".." + this.downlinkSeq + " t=" + new Date().toISOString());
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
    this.lastDeviceRxAt = Date.now();
    this.clearDisconnectGraceTimer();

    ws.on("pong", () => {
      this.lastDeviceRxAt = Date.now();
    });

    ws.on("message", (data: RawData, isBinary: boolean) => {
      this.lastDeviceRxAt = Date.now();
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
      this.announcer.cancelCurrent("disconnected");
      this.stopMoodClock();
      this.cameraEnabled = false;
      this.dndEnabled = false;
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
    const pl = frame.payload;
    for (let i = 0; i + 1 < pl.length; i += 2) {
      const v = pl.readInt16LE(i);
      this.uplinkWinSumSq += v * v;
      const a = v < 0 ? -v : v;
      if (a > this.uplinkWinPeak) this.uplinkWinPeak = a;
      this.uplinkWinSamples += 1;
    }
    if (this.uplinkDump) this.uplinkDump.write(pl);
    if (this.uplinkFrames === 1 || this.uplinkFrames % 50 === 0) {
      this.lastUplinkRms = this.uplinkWinSamples ? Math.sqrt(this.uplinkWinSumSq / this.uplinkWinSamples) : 0;
      this.lastUplinkPeak = this.uplinkWinPeak;
      this.uplinkWinSumSq = 0;
      this.uplinkWinSamples = 0;
      this.uplinkWinPeak = 0;
      this.log(
        "Audio uplink rx: frames=" + this.uplinkFrames + " bytes=" + this.uplinkBytes + " seq=" + frame.seq +
        " payload=" + pl.length + "B rms=" + this.lastUplinkRms.toFixed(1) + " peak=" + this.lastUplinkPeak +
        " call=" + this.callState + " qwen=" + (this.qwen.isConnected() ? "connected" : "disconnected") +
        " fwd=" + this.uplinkForwarded + " dropNoQwen=" + this.uplinkDroppedNoQwen
      );
    }
    if (this.muted) return;
    if (!this.isCallActive()) {
      if (this.devicePaired && this.kws.isReady()) {
        this.kws.feedIdlePcm16k(frame.payload);
      }
      return;
    }
    if (!this.qwen.isConnected()) {
      this.uplinkDroppedNoQwen += 1;
      void this.ensureQwenConnected();
      return;
    }

    this.uplinkForwarded += 1;
    this.qwen.sendAudio16k(frame.payload);
  }

  /** Re-open the Qwen session if it dropped while a call is still active (e.g. server idle timeout). */
  private async ensureQwenConnected(): Promise<void> {
    // Never race the initial connect() inside startCall()
    if (this.qwenEnsureInFlight || !this.isCallActive() || this.callState === "connecting" || this.qwen.isConnected()) return;
    const now = Date.now();
    if (now - this.qwenLastEnsureAt < 5000) return;
    this.qwenLastEnsureAt = now;
    this.qwenEnsureInFlight = true;
    this.log("Qwen not connected during active call; reconnecting");
    try {
      await this.qwen.connect();
      this.log("Qwen reconnected");
    } catch (err) {
      this.log("Qwen reconnect failed: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      this.qwenEnsureInFlight = false;
    }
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
        this.deviceCapabilities = msg.capabilities ?? null;
        this.handleHello(msg.device_id, msg.token);
        return;
    }

    if (msg.type === "csi.status") {
      // Sensing telemetry is harmless; accept it from the connected board.
      this.homeMap.update(msg, "Korvo-1");
      const now = Date.now();
      if (now - this.lastCsiLogAt >= 30000) {
        this.lastCsiLogAt = now;
        this.log(`Device csi.status room=${msg.roomId} state=${msg.state} rssi=${msg.rssi} pktRate=${msg.pktRate} motion=${msg.motionScore} active=${msg.active ?? "-"}`);
      }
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
        this.log("Device barge_in source=" + (msg.source ?? "local_vad") + " call=" + this.callState + " downlinkSeq=" + this.downlinkSeq +
          (msg.response_hash !== undefined ? " response_hash=" + (msg.response_hash >>> 0).toString(16) : ""));
        this.handleBargeIn(msg.response_id, msg.source ?? "local_vad", msg.response_hash);
        break;
      case "camera.state":
        this.cameraEnabled = !!msg.enabled;
        this.log("Device camera.state enabled=" + this.cameraEnabled);
        break;
      case "ui.dnd":
        this.dndEnabled = !!msg.enabled;
        this.log("Device ui.dnd enabled=" + this.dndEnabled);
        if (this.dndEnabled) this.announcer.cancelCurrent("dnd");
        break;
      case "ui.audio": {
        this.speakerEnabled = !!msg.speaker_enabled;
        this.volumeLevel = msg.volume;
        this.announcer.setMode(msg.announce_mode);
        this.log(
          "Device ui.audio announce_mode=" + msg.announce_mode +
            " speaker=" + (this.speakerEnabled ? "on" : "off") +
            " volume=" + this.volumeLevel
        );
        if (!this.speakerEnabled || this.volumeLevel === 0) this.announcer.cancelCurrent("speaker_muted");
        break;
      }
      case "announce.stop":
        this.log("Device announce.stop reason=" + (msg.reason ?? "tap") + " busy=" + this.announcer.busy);
        if (this.announcer.busy) this.announcer.cancelCurrent("device_tap");
        break;
    }
  }

  private sendDeviceControl(
    action: DeviceControlAction,
    opts?: { volume?: number; page?: DevicePageName; requestId?: string; keepCameraOn?: boolean }
  ): void {
    if (action === "camera_on") this.cameraEnabled = true;
    else if (action === "camera_off") this.cameraEnabled = false;
    else if (action === "mute_speaker") this.speakerEnabled = false;
    else if (action === "unmute_speaker") this.speakerEnabled = true;
    else if (action === "set_volume" && typeof opts?.volume === "number") {
      this.volumeLevel = Math.max(0, Math.min(100, Math.round(opts.volume)));
    } else if (action === "volume_up") {
      this.volumeLevel = Math.min(100, this.volumeLevel + 10);
    } else if (action === "volume_down") {
      this.volumeLevel = Math.max(0, this.volumeLevel - 10);
    }
    const payload: {
      type: "device.control";
      action: DeviceControlAction;
      volume?: number;
      page?: DevicePageName;
      request_id?: string;
      keep_camera_on?: boolean;
    } = { type: "device.control", action };
    if (opts?.requestId) payload.request_id = opts.requestId;
    if (typeof opts?.keepCameraOn === "boolean") payload.keep_camera_on = opts.keepCameraOn;
    if (typeof opts?.volume === "number") payload.volume = Math.max(0, Math.min(100, Math.round(opts.volume)));
    if (opts?.page) payload.page = opts.page;
    this.log("Device control -> " + JSON.stringify(payload));
    this.sendJson(payload);
  }

  private clearResponseWatchdog(): void {
    if (this.responseWatchdogTimer) {
      clearTimeout(this.responseWatchdogTimer);
      this.responseWatchdogTimer = null;
    }
  }

  private resetResponseWatchdog(responseId: string): void {
    this.clearResponseWatchdog();
    this.responseWatchdogTimer = setTimeout(() => {
      this.responseWatchdogTimer = null;
      if (this.activeResponseId === responseId || this.callState === "responding") {
        this.log("Response watchdog expired for " + responseId + "; returning to listening");
        this.activeResponseId = null;
        if (this.isCallActive()) {
          this.setCallState("listening", { phase: "running" });
          this.flushPendingAnnouncements();
        }
      }
    }, 15_000);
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
    this.startMoodClock();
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
    this.resendTaskScreen();
    if (paired) this.startMoodClock();
  }

  /**
   * ui.mood with the local hour only: the board has no wall clock, and uses the hour
   * to pick late-night tap reactions. Sent after pairing and every 10 minutes.
   */
  private sendLocalHour(): void {
    if (!this.devicePaired) return;
    this.sendJson({ type: "ui.mood", hour: new Date().getHours() });
  }

  private startMoodClock(): void {
    this.sendLocalHour();
    if (this.moodClockTimer) return;
    this.moodClockTimer = setInterval(() => this.sendLocalHour(), 10 * 60 * 1000);
    this.moodClockTimer.unref?.();
  }

  private stopMoodClock(): void {
    if (this.moodClockTimer) {
      clearInterval(this.moodClockTimer);
      this.moodClockTimer = null;
    }
  }

  /** Tell the board which existing expression fits the tone of an utterance. */
  private sendMoodForTone(text: string): void {
    if (!this.devicePaired) return;
    const mood = moodFromTone(text);
    if (!mood) return;
    this.sendJson({ type: "ui.mood", mood, hour: new Date().getHours() });
  }

  /**
   * Replay recent background tasks (and their results) so the device task tab is
   * restored after a reconnect. Reuses ui.task / ui.result; no new message type.
   */
  private resendTaskScreen(): void {
    const recent = this.worker.listTasks().slice(-4);
    for (const rec of recent) {
      this.sendJson(this.worker.toUiTask(rec));
      if (rec.summary) {
        this.sendJson({
          type: "ui.result",
          task_id: rec.taskId,
          summary: rec.summary,
          detail: rec.detail ?? rec.summary
        });
      }
    }
  }

  private async startCall(): Promise<void> {
    if (this.isCallActive()) return;
    // A real conversation always takes priority over a one-shot announcement.
    this.announcer.cancelForCall();
    this.callStartedAt = Date.now();
    this.heardCount = 0;
    this.callTaskCount = 0;
    this.muted = false;
    this.clearGoodbyeTimer();
    this.pendingVoiceGoodbye = false;
    this.goodbyeResponseBytes = 0;
    this.flushedResponseIds.clear();
    this.setCallState("connecting", { phase: "connecting_qwen" });
    this.heartbeat?.noteInteraction("call_start");
    if (this.memory?.enabled) this.memory.ingestor.beginCall();
    this.qwen.refreshSessionInstructions?.();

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
    this.clearGoodbyeTimer();
    this.clearResponseWatchdog();
    this.pendingVoiceGoodbye = false;
    this.goodbyeResponseBytes = 0;
    this.activeResponseId = null;
    const unspokenResults = this.pendingResultAnnouncements;
    this.pendingResultAnnouncements = [];
    this.qwen.disconnect();
    if (this.memory?.enabled) this.memory.ingestor.endCall();
    this.heartbeat?.noteInteraction("call_end");
    this.announcer.noteCallEnded();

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
    // Per recommended default: in-flight Soma Worker tasks continue running after hangup!
    this.setCallState("ended", { phase: "ended", reason });
    for (const pending of unspokenResults) {
      this.announceIdleWorker(pending.taskId, pending.summary, "done");
    }
  }

  private handleBargeIn(responseId?: string, reason = "barge_in", responseHash?: number): void {
    const now = Date.now();
    const devHash = responseHash !== undefined ? responseHash >>> 0 : undefined;
    // Duplicate suppression: the device already debounces, but repeated barge_in messages
    // (retransmits, double detections) must not flush or cancel twice.
    if (now - this.lastBargeInAt < BARGE_IN_COOLDOWN_MS) {
      this.log("Ignoring duplicate barge_in within " + BARGE_IN_COOLDOWN_MS + "ms cooldown");
      return;
    }
    if (devHash !== undefined && devHash !== 0 && devHash === this.lastBargeInHash) {
      this.log("Ignoring barge_in for already interrupted response_hash=" + devHash.toString(16));
      return;
    }
    let target = responseId ?? this.activeResponseId ?? undefined;
    if (!target && devHash !== undefined && devHash !== 0 && this.lastResponseId &&
        hashResponseId(this.lastResponseId) === devHash) {
      // Generation already finished (responseDone) but the device is still playing it out.
      target = this.lastResponseId;
    }
    const targetHash = target ? hashResponseId(target) : (devHash ?? 0);
    if (!target && targetHash === 0) {
      // Nothing is being spoken: never send a hash-0 audio.flush / response.cancel while idle.
      this.log("Ignoring barge_in: no active response (call=" + this.callState + ")");
      return;
    }
    if (target && this.flushedResponseIds.has(target) && this.activeResponseId !== target) {
      this.log("Ignoring barge_in for already flushed response " + target);
      return;
    }
    this.lastBargeInAt = now;
    this.lastBargeInHash = targetHash;
    if (target) {
      this.flushedResponseIds.add(target);
    }
    if (this.activeResponseId === target || !target) {
      this.activeResponseId = null;
    }
    this.sendJson({
      type: "audio.flush",
      response_id: target,
      response_id_hash: targetHash,
      reason
    });
    if (!(target && this.lastResponseDone && target === this.lastResponseId)) {
      // Model already finished generating: only the device playout needed flushing.
      this.qwen.cancelResponse(target ?? undefined);
    }
    if (this.isCallActive()) {
      this.setCallState("user_speaking", { phase: "barge_in" });
      this.resetIdleTimer();
    }
  }

  private bindQwenEvents(): void {
    this.qwen.on("reconnecting", (attempt) => {
      this.log("Qwen reconnecting attempt=" + attempt);
      this.reconnecting = true;
      this.sendJson(this.getUiState());
    });

    this.qwen.on("connected", () => {
      this.log("Qwen connected");
      if (this.reconnecting) {
        this.reconnecting = false;
        this.sendJson(this.getUiState());
      }
    });

    this.qwen.on("disconnected", (reason) => {
      this.log("Qwen disconnected: " + reason + " call=" + this.callState);
      this.clearResponseWatchdog();
      if (this.activeResponseId || this.callState === "responding") {
        this.activeResponseId = null;
        if (this.isCallActive()) {
          this.setCallState("listening", { phase: "running" });
        }
      }
    });

    this.qwen.on("error", (code, message) => {
      this.log("Qwen error: " + code + " " + message);
      // Never show raw English API errors for recoverable internal races on the device screen.
      if (!/cannot create response while another response is in progress/i.test(message)) {
        this.sendJson({ type: "ui.error", code, message });
      }
      this.clearResponseWatchdog();
      if (this.activeResponseId || this.callState === "responding") {
        this.activeResponseId = null;
        if (this.isCallActive()) {
          this.setCallState("listening", { phase: "running" });
        }
      }
    });

    this.qwen.on("speechStarted", () => {
      this.log("Qwen speechStarted");
      if (!this.isCallActive()) return;
      this.resetIdleTimer();
      if (this.activeResponseId) {
        this.handleBargeIn(this.activeResponseId, "server_vad");
      } else {
        this.setCallState("user_speaking", { phase: "running" });
      }
    });

    this.qwen.on("speechStopped", () => {
      this.log("Qwen speechStopped");
      if (this.isCallActive()) this.qwen.noteResponseExpected?.();
      if (!this.isCallActive()) return;
      this.resetIdleTimer();
      if (this.callState === "user_speaking") {
        this.setCallState("listening", { phase: "thinking" });
      }
    });

    this.qwen.on("userTranscript", (itemId, text, ok) => {
      this.log("Qwen userTranscript ok=" + ok + " chars=" + text.length + " text=" + text);
      if (ok && text) this.heardCount += 1;
      if (ok && text) {
        if (this.memory?.enabled) this.memory.ingestor.recordVoiceTurn("user", text);
        this.proactive?.noteUserEngagement();
        this.heartbeat?.noteInteraction("user", text);
        this.sendMoodForTone(text);
      }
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
      this.lastResponseId = responseId;
      this.lastResponseDone = false;
      this.responseTiming.set(responseId, {
        createdAt: Date.now(),
        chunks: 0,
        frames: 0,
        bytes: 0,
        maxGapMs: 0
      });
      this.resetIdleTimer();
      this.resetResponseWatchdog(responseId);
      this.setCallState("responding", { phase: "running" });
    });

    this.qwen.on("audioDelta", (responseId, pcm24k) => {
      if (!this.isCallActive()) return;
      if (this.flushedResponseIds.has(responseId)) return;
      this.resetResponseWatchdog(responseId);
      if (this.pendingVoiceGoodbye) {
        this.goodbyeResponseBytes += pcm24k.length;
      }
      const now = Date.now();
      let timing = this.responseTiming.get(responseId);
      if (!timing) {
        timing = { createdAt: now, chunks: 0, frames: 0, bytes: 0, maxGapMs: 0 };
        this.responseTiming.set(responseId, timing);
      }
      const hash = hashResponseId(responseId);
      const chunks = chunkPcmFrames(pcm24k, DOWNLINK_FRAME_BYTES);
      const firstSeq = this.downlinkSeq + 1;
      for (const chunk of chunks) {
        this.sendBinary(
          encodeAudioFrame({
            kind: AudioFrameKind.Downlink,
            seq: ++this.downlinkSeq,
            responseIdHash: hash,
            payload: chunk
          })
        );
      }
      const isFirst = timing.chunks === 0;
      const gapMs = timing.lastAudioAt !== undefined ? now - timing.lastAudioAt : 0;
      if (gapMs > timing.maxGapMs) timing.maxGapMs = gapMs;
      if (isFirst) timing.firstAudioAt = now;
      timing.lastAudioAt = now;
      timing.chunks += 1;
      timing.frames += chunks.length;
      timing.bytes += pcm24k.length;
      if (isFirst) {
        this.log("Downlink first audio " + responseId + " after=" + (now - timing.createdAt) + "ms frames=" + chunks.length + " bytes=" + pcm24k.length + " seq=" + firstSeq + ".." + this.downlinkSeq + " t=" + new Date(now).toISOString());
      } else if (gapMs > 200) {
        this.log("Downlink audio gap " + responseId + " gap=" + gapMs + "ms chunk=" + timing.chunks + " frames=" + chunks.length + " seq=" + firstSeq + ".." + this.downlinkSeq);
      }
    });

    this.qwen.on("captionDelta", (responseId, delta, kind) => {
      if (!this.isCallActive()) return;
      if (this.flushedResponseIds.has(responseId)) return;
      this.assistantCaptionBuf.set(responseId, (this.assistantCaptionBuf.get(responseId) ?? "") + delta);
      this.resetResponseWatchdog(responseId);
      this.sendJson({
        type: "ui.assistant_caption",
        response_id: responseId,
        delta,
        done: false,
        kind
      });
    });

    this.qwen.on("responseDone", (responseId, kind) => {
      const timing = this.responseTiming.get(responseId);
      this.responseTiming.delete(responseId);
      const timingSummary = timing
        ? " audioChunks=" + timing.chunks + " audioFrames=" + timing.frames + " audioMs=" + Math.round((timing.bytes / 48000) * 1000) + " maxGapMs=" + timing.maxGapMs
        : "";
      this.log("Qwen responseDone " + responseId + " kind=" + kind + " downlinkSeq=" + this.downlinkSeq + timingSummary);
      if (this.lastResponseId === responseId) this.lastResponseDone = true;
      const spoken = (this.assistantCaptionBuf.get(responseId) ?? "").trim();
      this.assistantCaptionBuf.delete(responseId);
      if (spoken && this.memory?.enabled) this.memory.ingestor.recordVoiceTurn("assistant", spoken);
      if (spoken) this.heartbeat?.noteInteraction("assistant", spoken);
      if (spoken) this.sendMoodForTone(spoken);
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
        this.clearResponseWatchdog();
      }
      if (this.isCallActive()) {
        if (this.pendingVoiceGoodbye) {
          const estMs = Math.round((this.goodbyeResponseBytes / 48000) * 1000) + 800;
          const delayMs = Math.min(4000, Math.max(900, estMs));
          this.log("Voice goodbye responseDone; ending call in " + delayMs + "ms (bytes=" + this.goodbyeResponseBytes + ")");
          this.clearGoodbyeTimer();
          this.goodbyeTimer = setTimeout(() => {
            this.goodbyeTimer = null;
            this.pendingVoiceGoodbye = false;
            this.goodbyeResponseBytes = 0;
            if (this.isCallActive()) {
              this.endCall("voice_goodbye");
            }
          }, delayMs);
          return;
        }
        this.setCallState("listening", { phase: "running" });
        this.resetIdleTimer();
        this.flushPendingAnnouncements();
      }
    });

    this.qwen.on("toolCall", (call) => this.handleToolCall(call));
  }

  private handleToolCall(call: QwenToolCall): void {
    this.log("Qwen toolCall " + call.name + " args=" + call.argumentsJson.slice(0, 200));
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(call.argumentsJson || "{}") as Record<string, unknown>;
    } catch {
      args = {};
    }

    if (call.name === "dispatch_worker_task") {
      const taskText = String(args.task ?? "").trim();
      if (!taskText) {
        this.qwen.sendToolOutput(call.callId, { ok: false, reason: "任务内容为空", spoken: "嗯？你想让我想什么呀？", hint: PERSONA_SPEAK_HINT });
        return;
      }
      this.callTaskCount += 1;
      const rec = this.worker.enqueue(taskText);
      this.qwen.sendToolOutput(call.callId, {
        ok: true,
        task_id: rec.taskId,
        status: rec.status,
        spoken: DISPATCH_SPOKEN,
        hint: PERSONA_SPEAK_HINT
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
          spoken: "我现在没有在想什么事情呀。"
        });
        return;
      }
      this.qwen.sendToolOutput(call.callId, {
        ok: true,
        task_id: rec.taskId,
        status: rec.status,
        progress: humanizeMechanicsText(rec.progress ?? ""),
        summary: humanizeMechanicsText(rec.summary ?? ""),
        spoken: spokenTaskStatus(rec.status, rec.summary),
        hint: PERSONA_SPEAK_HINT
      });
      return;
    }

    if (call.name === "cancel_worker_task") {
      const id = typeof args.task_id === "string" && args.task_id ? args.task_id : undefined;
      const result = this.worker.cancel(id);
      this.qwen.sendToolOutput(call.callId, {
        ...result,
        spoken: result.ok ? "好，那我先不想了。" : "我现在没有在想什么事情呀。",
        hint: PERSONA_SPEAK_HINT
      });
      return;
    }

    if (call.name === "control_camera") {
      const action = String(args.action ?? "").trim().toLowerCase();
      if (action === "on") {
        this.sendDeviceControl("camera_on");
        this.qwen.sendToolOutput(call.callId, {
          ok: true,
          camera: "on",
          spoken: "好的，相机已经打开了。"
        });
        return;
      }
      if (action === "off") {
        this.sendDeviceControl("camera_off");
        this.qwen.sendToolOutput(call.callId, {
          ok: true,
          camera: "off",
          spoken: "好的，相机已经关掉了。"
        });
        return;
      }
      if (action === "status") {
        this.qwen.sendToolOutput(call.callId, {
          ok: true,
          camera: this.cameraEnabled ? "on" : "off",
          spoken: this.cameraEnabled ? "相机现在是开着的。" : "相机现在是关着的。",
          hint: "如果用户要你看画面、描述外貌或拍照，请立刻调用 see_camera，不要只根据 status 猜测；相机预览关闭时 see_camera 仍可临时拍照。"
        });
        return;
      }
      this.qwen.sendToolOutput(call.callId, { ok: false, reason: "不支持的相机动作" });
      return;
    }

    if (call.name === "see_camera") {
      const question = typeof args.question === "string" ? args.question : undefined;
      const keep = args.keep_camera_on === true || args.keep_camera_on === "true" || this.cameraEnabled;
      void this.captureAndDescribe(question, keep)
        .then((out) => this.qwen.sendToolOutput(call.callId, out))
        .catch((e: Error) =>
          this.qwen.sendToolOutput(call.callId, { ok: false, reason: e.message, spoken: "抱歉，看图的时候出了点问题。" })
        );
      return;
    }

    if (call.name === "control_device") {
      const action = String(args.action ?? "").trim().toLowerCase();
      if (action === "set_volume") {
        const raw = Number(args.volume);
        if (!Number.isFinite(raw)) {
          this.qwen.sendToolOutput(call.callId, { ok: false, reason: "缺少有效音量值" });
          return;
        }
        const level = Math.max(0, Math.min(100, Math.round(raw)));
        this.sendDeviceControl("set_volume", { volume: level });
        this.qwen.sendToolOutput(call.callId, {
          ok: true,
          volume: level,
          spoken: "好的，音量已经调到 " + String(level) + "。"
        });
        return;
      }
      if (action === "volume_up") {
        this.sendDeviceControl("volume_up");
        this.qwen.sendToolOutput(call.callId, {
          ok: true,
          volume: this.volumeLevel,
          spoken: "好的，声音调大到 " + String(this.volumeLevel) + " 了。"
        });
        return;
      }
      if (action === "volume_down") {
        this.sendDeviceControl("volume_down");
        this.qwen.sendToolOutput(call.callId, {
          ok: true,
          volume: this.volumeLevel,
          spoken: "好的，声音调小到 " + String(this.volumeLevel) + " 了。"
        });
        return;
      }
      if (action === "mute_speaker") {
        this.sendDeviceControl("mute_speaker");
        this.qwen.sendToolOutput(call.callId, {
          ok: true,
          speaker: "muted",
          spoken: "好的，扬声器已静音。"
        });
        return;
      }
      if (action === "unmute_speaker") {
        this.sendDeviceControl("unmute_speaker");
        this.qwen.sendToolOutput(call.callId, {
          ok: true,
          speaker: "on",
          spoken: "好的，扬声器已经打开了。"
        });
        return;
      }
      if (action === "open_page") {
        const page = String(args.page ?? "").trim().toLowerCase() as DevicePageName;
        if (!["companion", "history", "settings", "selftest"].includes(page)) {
          this.qwen.sendToolOutput(call.callId, { ok: false, reason: "不支持的页面名称" });
          return;
        }
        const labels: Record<DevicePageName, string> = {
          companion: "主界面",
          history: "聊天记录页",
          settings: "设置页",
          selftest: "硬件自测页"
        };
        this.sendDeviceControl("open_page", { page });
        this.qwen.sendToolOutput(call.callId, {
          ok: true,
          page,
          spoken: "好的，已切换到" + labels[page] + "。"
        });
        return;
      }
      this.qwen.sendToolOutput(call.callId, { ok: false, reason: "不支持的硬件控制动作" });
      return;
    }

    if (call.name === "end_conversation") {
      this.pendingVoiceGoodbye = true;
      this.goodbyeResponseBytes = 0;
      // The goodbye was already spoken in the response that called this tool; do not
      // start another response (this used to race and trigger "Cannot create response...").
      this.qwen.sendToolOutput(
        call.callId,
        { ok: true, spoken: "好的，有事再叫我。" },
        { createResponse: false }
      );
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
      if (!this.isCallActive()) {
        this.announceIdleWorker(rec.taskId, message, "needs_user");
      }
    });

    this.worker.on("result", (rec, summary) => {
      this.sendJson({
        type: "ui.result",
        task_id: rec.taskId,
        summary,
        detail: rec.detail ?? summary
      });

      // Record every worker result into the memory inbox exactly once, regardless of
      // call/playback state (queued announcements and results after call end included).
      // When the result is spoken is unchanged below.
      if (this.memory?.enabled) {
        const key = rec.taskId + "\u0000" + summary;
        if (!this.recordedWorkerResults.has(key)) {
          this.recordedWorkerResults.add(key);
          if (this.recordedWorkerResults.size > 500) {
            const first = this.recordedWorkerResults.values().next().value;
            if (first !== undefined) this.recordedWorkerResults.delete(first);
          }
          this.memory.ingestor.recordWorkerResult(rec.taskId, summary);
        }
      }

      if (!this.isCallActive() || !this.qwen.isConnected()) {
        this.announceIdleWorker(rec.taskId, summary, rec.status);
        return;
      }
      // The permission notice may already have queued this task before a call started.
      if (this.announcedWorkerKeys.has(rec.taskId)) return;

      if (this.callState === "listening" && !this.activeResponseId) {
        this.qwen.injectBackgroundResult(rec.taskId, summary);
      } else {
        this.pendingResultAnnouncements.push({ taskId: rec.taskId, summary });
      }
    });
  }

  /** Announce a requested worker result once, outside a conversation. */
  private announceIdleWorker(taskId: string, summary: string, status: TaskStatus): void {
    if (this.announcer.mode === "off") return;
    const key = "worker:" + taskId;
    const text = workerAnnouncementText(summary, status);
    if (this.announcedWorkerKeys.has(taskId)) {
      if (status === "needs_user") this.announcer.updatePending(key, text);
      return;
    }
    this.announcedWorkerKeys.add(taskId);
    this.announcer.submit({
      source: "worker",
      key,
      text,
      speak: true,
      reason: status === "needs_user" ? "worker_needs_user" : "worker_result",
      urgency: status === "needs_user" ? "high" : "normal"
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

  private clearGoodbyeTimer(): void {
    if (this.goodbyeTimer) {
      clearTimeout(this.goodbyeTimer);
      this.goodbyeTimer = null;
    }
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

/** Short first-person readout for a worker result; full text remains on the task screen. */
export function workerAnnouncementText(summary: string, status: TaskStatus): string {
  let clean = humanizeMechanicsText(summary ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[`*#_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (status === "needs_user") return "这件事需要你在电脑上处理一下。";
  if (!clean) clean = "我想好了。";
  const chars = Array.from(clean);
  if (chars.length > 45) {
    const head = chars.slice(0, 45).join("");
    const cut = Math.max(head.lastIndexOf("。"), head.lastIndexOf("！"), head.lastIndexOf("？"), head.lastIndexOf("；"));
    clean = cut >= 8 ? head.slice(0, cut + 1) : head.replace(/[，,、\s]+$/u, "") + "。";
  }
  if (status === "done" && !/^(我想好了|刚查到了|我琢磨出来了|已经查好了|查好了)/.test(clean)) {
    clean = "我想好了，" + clean;
  }
  return clean;
}
