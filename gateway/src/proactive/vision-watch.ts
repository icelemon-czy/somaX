import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import type { GatewayConfig } from "../config.js";
import type { GatewayToDeviceMessage } from "../protocol/types.js";
import type { AnnounceUrgency } from "../audio/announcer.js";
import { containsWakeWord } from "../audio/announcer.js";
import { inQuietHours } from "./engine.js";
import { saveSnapshotJpeg, describeImage } from "../vision/snapshot.js";
import { SENSOR_TEMP_PREFIX } from "./sensors/index.js";

export const VISION_WATCH_MAX_TEXT_CHARS = 28;
/** Vision watch only runs while the Mac was used within the last 5 minutes. */
export const VISION_WATCH_PRESENT_IDLE_SEC = 300;
export const VISION_WATCH_FRAME_W = 32;
export const VISION_WATCH_FRAME_H = 24;
const RECENT_THOUGHTS_MAX = 8;

export type VisionWatchMood = "happy" | "curious" | "sleepy" | "comfort" | "pleased";

export interface VisionWatchGates {
  deviceConnected: boolean;
  devicePaired: boolean;
  dnd: boolean;
  inCall: boolean;
  announcerActive: boolean;
}

export interface VisionWatchPresence {
  macIdleSeconds: number | null;
  /** Study-room Wi-Fi sensing says someone is there (still or moving) within the recent window. */
  studyActive: boolean;
}

export interface DeviceSnapshotResult {
  ok: boolean;
  data?: Buffer;
  width: number;
  height: number;
  format: string;
  error?: string;
}

export interface VisionWatchDecision {
  action: "quiet" | "speak";
  text?: string;
  mood?: VisionWatchMood;
  speak: boolean;
  urgency?: AnnounceUrgency;
  followupIndex?: number;
}

export interface VisionWatchDeps {
  config: GatewayConfig;
  capture: (opts: { keepCameraOn: boolean }) => Promise<DeviceSnapshotResult>;
  isCameraEnabled: () => boolean;
  getGates: () => VisionWatchGates;
  getPresence: () => Promise<VisionWatchPresence>;
  announcer: {
    mode: () => "off" | "results" | "auto";
    context: () => { lastSpokenAt: number | null; heartbeatSpokenToday: number; blockReason: string | null };
    submit: (d: {
      text: string;
      speak: boolean;
      reason?: string;
      urgency?: AnnounceUrgency;
      onDelivered?: (spoken: boolean) => void;
    }) => string | void;
  };
  /** Vision model call: JPEG path + question -> raw model text. */
  look?: (jpegPath: string, question: string) => Promise<{ ok: boolean; text?: string; error?: string }>;
  /** Decode a JPEG into a tiny grayscale frame (injectable for tests). */
  decodeFrame?: (jpegPath: string) => Promise<Uint8Array>;
  getFollowUps?: () => string[];
  consumeFollowUp?: (item: string) => void;
  getContinuousActiveMinutes?: () => number;
  send?: (msg: GatewayToDeviceMessage) => void;
  log?: (msg: string) => void;
  now?: () => Date;
  tempRoot?: string;
  /** Optional override for whether quiet hours (23:00-07:00) are enabled (default true). */
  isQuietHoursEnabled?: () => boolean;
  /** Disable the interval timer (tests call tick() directly). */
  autoStart?: boolean;
}

export interface VisionWatchHealth {
  enabled: boolean;
  quietHoursEnabled: boolean;
  intervalMs: number;
  diffThreshold: number;
  fallbackMs: number;
  captureCount: number;
  diffSkippedCount: number;
  visionLlmCalls: number;
  spokenCount: number;
  lastCaptureAt: string | null;
  lastDiff: number | null;
  lastAction: string | null;
  lastSkipReason: string | null;
  lastThought: string | null;
  lastVisionLlmAt: string | null;
}

export const VISION_WATCH_SYSTEM = [
  "你是 Soma，放在桌上的卡通小伙伴：温和、友善、有一点好奇，不是客服，不说套话。",
  "你刚刚悄悄看了一眼面前的画面。请看看此刻的对方，判断要不要自然地开口搭一句话。",
  "这次看一眼是因为画面和之前相比有了变化，或者已经有几分钟没看过了。",
  "如果画面里没有人，返回 {\"action\":\"quiet\"}。",
  "如果对方在画面里，并且看起来和平时一样专注地对着屏幕、姿态没有明显变化，也返回 {\"action\":\"quiet\"}，不要打扰。",
  "如果对方在画面里，并且你注意到一个具体的小变化或状态，比如刚坐下或刚回到桌前、往后靠或换了姿势、伸懒腰、打哈欠、揉眼睛、喝水、抬头或转头看向你这边、看起来累了或趴在桌上，就主动开口说一句，返回 {\"action\":\"speak\",\"text\":\"...\",\"mood\":\"happy|curious|sleepy\",\"speak\":true,\"urgency\":\"normal\"}。看到这样的变化时，倾向于开口，而不是默认保持安静。",
  "也可以结合对方已经在电脑前忙了较久、或者记忆里待跟进的小事，自然地关心一句。",
  "在允许开口的情况下，默认 speak 为 true，把这句话说出声；只有当前不允许开口时才设 speak 为 false。",
  "如果这句话自然提到了「待跟进的小事」里的某一条，请附上 \"followup_index\": 对应序号（从 1 开始）。",
  "text 只能是一句很短的中文，最多 28 个字，口语、温暖、像身边的小伙伴随口说的；不用表情符号，不连环追问，不催促，不说教。",
  "不要描述或说出画面里的隐私细节，不要提密码、密钥或敏感内容。",
  "text 中绝对不要出现唤醒词 Soma（也不要写索玛、索马等同音词）。",
  "不要重复「最近说过的话」里的内容。",
  "只输出一个 JSON 对象，不要输出其他文字。"
].join("\n");

/** Parse a 24/32-bit uncompressed BMP into a grayscale buffer. */
export function bmpToGray(bmp: Buffer): { gray: Uint8Array; width: number; height: number } {
  if (bmp.length < 54 || bmp.toString("ascii", 0, 2) !== "BM") throw new Error("not a BMP");
  const offset = bmp.readUInt32LE(10);
  const width = bmp.readInt32LE(18);
  const rawH = bmp.readInt32LE(22);
  const height = Math.abs(rawH);
  const topDown = rawH < 0;
  const bpp = bmp.readUInt16LE(28);
  const compression = bmp.readUInt32LE(30);
  if (compression !== 0 && compression !== 3) throw new Error("unsupported BMP compression " + compression);
  if (bpp !== 24 && bpp !== 32) throw new Error("unsupported BMP bpp " + bpp);
  const bytes = bpp / 8;
  const stride = Math.floor((bpp * width + 31) / 32) * 4;
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y;
    for (let x = 0; x < width; x++) {
      const p = offset + srcRow * stride + x * bytes;
      const b = bmp[p] ?? 0;
      const g = bmp[p + 1] ?? 0;
      const r = bmp[p + 2] ?? 0;
      gray[y * width + x] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }
  return { gray, width, height };
}

/** Mean absolute difference between two equal-size grayscale frames, normalized to 0..1. */
export function meanAbsDiff(a: Uint8Array, b: Uint8Array): number {
  if (a.length === 0 || a.length !== b.length) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length / 255;
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 10_000 }, (err) => (err ? reject(err) : resolve()));
  });
}

/** Local zero-token decode: shrink the JPEG to 32x24 BMP with macOS sips and read grayscale. */
export async function decodeJpegToTinyGray(jpegPath: string): Promise<Uint8Array> {
  const bmpPath = jpegPath.replace(/\.jpg$/i, "") + "-tiny.bmp";
  try {
    await run("/usr/bin/sips", [
      "-z", String(VISION_WATCH_FRAME_H), String(VISION_WATCH_FRAME_W),
      "-s", "format", "bmp", jpegPath, "--out", bmpPath
    ]);
    return bmpToGray(fs.readFileSync(bmpPath)).gray;
  } finally {
    fs.rmSync(bmpPath, { force: true });
  }
}

export function parseVisionWatchDecision(raw: string): VisionWatchDecision {
  const quiet: VisionWatchDecision = { action: "quiet", speak: false };
  const m = /\{[\s\S]*\}/.exec(raw ?? "");
  if (!m) return quiet;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(m[0]) as Record<string, unknown>;
  } catch {
    return quiet;
  }
  const action = typeof o.action === "string" ? o.action.toLowerCase() : "";
  if (action !== "speak" && action !== "bubble") return quiet;
  let text = typeof o.text === "string" ? o.text.replace(/\s+/g, " ").trim() : "";
  text = Array.from(text).slice(0, VISION_WATCH_MAX_TEXT_CHARS).join("");
  if (!text) return quiet;
  const d: VisionWatchDecision = { action: "speak", text, speak: o.speak !== false };
  if (o.mood === "happy" || o.mood === "curious" || o.mood === "sleepy" || o.mood === "comfort" || o.mood === "pleased") d.mood = o.mood;
  if (o.urgency === "low" || o.urgency === "normal" || o.urgency === "high") d.urgency = o.urgency;
  if (typeof o.followup_index === "number" && Number.isInteger(o.followup_index) && o.followup_index >= 1) {
    d.followupIndex = o.followup_index;
  }
  return d;
}

function normalizeForCompare(s: string): string {
  return s.replace(/[\s，。！？、,.!?~～…]/g, "");
}

function iso(t: number | null): string | null {
  return t === null ? null : new Date(t).toISOString();
}

export class VisionWatch {
  private readonly deps: VisionWatchDeps;
  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  private stopped = false;
  private prevFrame: Uint8Array | null = null;
  private lastVisionLlmAt: number | null = null;
  private recentThoughts: string[] = [];

  private captureCount = 0;
  private diffSkippedCount = 0;
  private visionLlmCalls = 0;
  private spokenCount = 0;
  private lastCaptureAt: number | null = null;
  private lastDiff: number | null = null;
  private lastAction: string | null = null;
  private lastSkipReason: string | null = null;
  private lastThought: string | null = null;

  constructor(deps: VisionWatchDeps) {
    this.deps = deps;
  }

  get enabled(): boolean {
    return this.deps.config.visionWatchEnabled !== false;
  }

  get intervalMs(): number {
    return Math.max(10_000, this.deps.config.visionWatchIntervalMs ?? 30_000);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private log(m: string): void {
    this.deps.log?.(m);
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref?.();
    this.log("vision watch started: every " + Math.round(this.intervalMs / 1000) + "s");
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Synchronous gate check (no presence), used after the vision model returns. */
  private gateClosedReason(): string | null {
    if (this.stopped) return "stopped";
    const g = this.deps.getGates();
    if (!g.deviceConnected) return "disconnected";
    if (!g.devicePaired) return "unpaired";
    if (g.dnd) return "dnd";
    if (g.inCall) return "in_call";
    if (g.announcerActive) return "announcer_active";
    const cfg = this.deps.config;
    const quietEnabled = this.deps.isQuietHoursEnabled ? this.deps.isQuietHoursEnabled() : true;
    if (quietEnabled && inQuietHours(this.now(), cfg.heartbeatQuietStartHour ?? 23, cfg.heartbeatQuietEndHour ?? 7)) {
      return "quiet_hours";
    }
    return null;
  }

  private skip(reason: string): string {
    this.lastAction = "skipped";
    this.lastSkipReason = reason;
    return reason;
  }

  /** Hard guards evaluated before any capture. Returns a skip reason or null. */
  async guardReason(): Promise<string | null> {
    if (!this.enabled) return "disabled";
    const g = this.deps.getGates();
    if (!g.deviceConnected) return "disconnected";
    if (!g.devicePaired) return "unpaired";
    if (g.dnd) return "dnd";
    if (g.inCall) return "in_call";
    if (g.announcerActive) return "announcer_active";
    const cfg = this.deps.config;
    const quietEnabled = this.deps.isQuietHoursEnabled ? this.deps.isQuietHoursEnabled() : true;
    if (quietEnabled && inQuietHours(this.now(), cfg.heartbeatQuietStartHour ?? 23, cfg.heartbeatQuietEndHour ?? 7)) {
      return "quiet_hours";
    }
    let p: VisionWatchPresence;
    try {
      p = await this.deps.getPresence();
    } catch {
      p = { macIdleSeconds: null, studyActive: false };
    }
    // Mac activity is the reliable presence signal. Noisy study Wi-Fi sensing (studyActive)
    // alone must not keep the camera snapping while nobody is using the Mac.
    const macPresent = p.macIdleSeconds !== null && p.macIdleSeconds < VISION_WATCH_PRESENT_IDLE_SEC;
    if (!macPresent) return "not_present";
    return null;
  }

  async tick(): Promise<string> {
    if (this.inFlight) return "busy";
    if (this.stopped && this.timer === null && this.deps.autoStart !== false) {
      // allow manual ticks in tests even when stopped
    }
    this.inFlight = true;
    let dir: string | null = null;
    try {
      const guard = await this.guardReason();
      if (guard) return this.skip(guard);

      const keepCameraOn = this.deps.isCameraEnabled();
      const snap = await this.deps.capture({ keepCameraOn });
      if (!snap.ok || !snap.data) return this.skip("capture_failed");
      this.captureCount += 1;
      this.lastCaptureAt = this.now().getTime();

      dir = fs.mkdtempSync(path.join(this.deps.tempRoot ?? os.tmpdir(), SENSOR_TEMP_PREFIX));
      const saved = await saveSnapshotJpeg(snap.data, {
        width: snap.width,
        height: snap.height,
        format: snap.format,
        dir
      });
      if (saved.nonBlackRatio < 0.02) return this.skip("frame_black");

      const decode = this.deps.decodeFrame ?? decodeJpegToTinyGray;
      const frame = await decode(saved.path);
      const cfg = this.deps.config;
      const threshold = cfg.visionWatchDiffThreshold ?? 0.08;
      const fallbackMs = cfg.visionWatchFallbackMs ?? 180_000;
      const nowMs = this.now().getTime();
      const diff = this.prevFrame ? meanAbsDiff(this.prevFrame, frame) : null;
      this.lastDiff = diff;
      this.prevFrame = frame;

      // While Soma cannot speak anyway (cooldown, daily cap, mode...), don't spend vision tokens.
      const ctx = this.deps.announcer.context();
      const mode = this.deps.announcer.mode();
      if (mode !== "auto") return this.skip("announce_mode_" + mode);
      if (ctx.blockReason) return this.skip("spoken_" + ctx.blockReason);

      const changed = diff === null || diff >= threshold;
      const fallbackDue = this.lastVisionLlmAt === null || nowMs - this.lastVisionLlmAt >= fallbackMs;
      if (!changed && !fallbackDue) {
        this.diffSkippedCount += 1;
        return this.skip("diff_below_threshold");
      }

      const followUps = (this.deps.getFollowUps?.() ?? []).slice(0, 5);
      const question = this.buildQuestion(followUps, ctx.blockReason);
      this.visionLlmCalls += 1;
      this.lastVisionLlmAt = nowMs;
      const look =
        this.deps.look ??
        (async (jpegPath: string, q: string) => {
          const r = await describeImage(jpegPath, q, {
            apiKey: cfg.dashscopeApiKey,
            system: VISION_WATCH_SYSTEM,
            maxTokens: 160
          });
          return { ok: r.ok, text: r.description, error: r.error };
        });
      const res = await look(saved.path, question);
      if (!res.ok || !res.text) {
        this.lastAction = "error";
        this.lastSkipReason = "vision_failed";
        this.log("vision look failed: " + (res.error ?? "empty"));
        return "vision_failed";
      }
      // Re-check gates: a call, DND, quiet hours or disconnect may have started while the model was thinking.
      const closed = this.gateClosedReason();
      if (closed) {
        this.log("look discarded: " + closed);
        return this.skip(closed);
      }
      const decision = parseVisionWatchDecision(res.text);
      if (decision.action !== "speak" || !decision.text) {
        this.lastAction = "quiet";
        this.lastSkipReason = null;
        this.log("look -> quiet" + (diff !== null ? " diff=" + diff.toFixed(3) : " first"));
        return "quiet";
      }
      const text = decision.text;
      if (containsWakeWord(text)) {
        this.lastAction = "quiet";
        this.lastSkipReason = "contains_wake_word";
        return "quiet";
      }
      const norm = normalizeForCompare(text);
      if (this.recentThoughts.some((t) => normalizeForCompare(t) === norm)) {
        this.lastAction = "quiet";
        this.lastSkipReason = "duplicate";
        return "quiet";
      }
      if (decision.mood && this.deps.send) {
        this.deps.send({ type: "ui.mood", mood: decision.mood, hour: this.now().getHours() } as GatewayToDeviceMessage);
      }
      const followUp =
        decision.followupIndex && decision.followupIndex <= followUps.length
          ? followUps[decision.followupIndex - 1]!
          : null;
      this.deps.announcer.submit({
        text,
        speak: decision.speak !== false,
        reason: decision.speak !== false ? "vision_speak" : "llm_silent",
        urgency: decision.urgency ?? "normal",
        onDelivered: (spoken) => {
          // Count only lines the Announcer actually spoke aloud.
          if (spoken) this.spokenCount += 1;
          if (followUp) {
            try {
              this.deps.consumeFollowUp?.(followUp);
            } catch {
              /* ignore */
            }
          }
        }
      });
      this.recentThoughts.push(text);
      while (this.recentThoughts.length > RECENT_THOUGHTS_MAX) this.recentThoughts.shift();
      this.lastThought = text;
      this.lastAction = decision.speak !== false ? "speak" : "bubble";
      this.lastSkipReason = null;
      this.log("look -> " + this.lastAction + ": " + text + (decision.mood ? " mood=" + decision.mood : ""));
      return this.lastAction;
    } catch (err) {
      this.lastAction = "error";
      this.lastSkipReason = "error";
      this.log("vision watch error: " + String(err));
      return "error";
    } finally {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
      this.inFlight = false;
    }
  }

  private buildQuestion(
    followUps: string[],
    blockReason: string | null
  ): string {
    const now = this.now();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const active = this.deps.getContinuousActiveMinutes?.() ?? 0;
    const lines = [
      "现在是 " + hh + ":" + mm + "。",
      active >= 45 ? "对方已经在电脑前连续忙了大约 " + active + " 分钟。" : "",
      followUps.length
        ? "待跟进的小事：\n" + followUps.map((f, i) => String(i + 1) + ". " + f).join("\n")
        : "",
      "最近说过的话（不要重复）：\n" +
        (this.recentThoughts.length ? this.recentThoughts.map((t) => "- " + t).join("\n") : "（无）"),
      "当前是否允许开口：" + (blockReason ? "不允许（" + blockReason + "）" : "允许"),
      "请输出 JSON。"
    ];
    return lines.filter(Boolean).join("\n");
  }

  health(): VisionWatchHealth {
    const cfg = this.deps.config;
    return {
      enabled: this.enabled,
      quietHoursEnabled: this.deps.isQuietHoursEnabled ? this.deps.isQuietHoursEnabled() : true,
      intervalMs: this.intervalMs,
      diffThreshold: cfg.visionWatchDiffThreshold ?? 0.08,
      fallbackMs: cfg.visionWatchFallbackMs ?? 180_000,
      captureCount: this.captureCount,
      diffSkippedCount: this.diffSkippedCount,
      visionLlmCalls: this.visionLlmCalls,
      spokenCount: this.spokenCount,
      lastCaptureAt: iso(this.lastCaptureAt),
      lastDiff: this.lastDiff === null ? null : Math.round(this.lastDiff * 1000) / 1000,
      lastAction: this.lastAction,
      lastSkipReason: this.lastSkipReason,
      lastThought: this.lastThought,
      lastVisionLlmAt: iso(this.lastVisionLlmAt)
    };
  }
}
