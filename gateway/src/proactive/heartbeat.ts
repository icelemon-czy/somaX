/**
 * Soma heartbeat (心跳机制).
 *
 * A periodic, mostly-quiet "inner life" loop for the Mac gateway:
 * - keeps a small inner state (energy, mood, last interaction, recent thoughts,
 *   continuous desk activity, away/return tracking) persisted atomically to disk;
 * - surfaces pending memory follow-ups naturally and marks them consumed once mentioned;
 * - every tick first checks strict anti-disturbance guardrails;
 * - outside quiet hours, asks the lightweight text LLM (same client as the memory hub)
 *   whether Soma has a genuinely natural, contextual little thought right now;
 * - supports guarded study-return greetings when the user returns after >= 30 min away;
 * - most ticks end "quiet". A thought is shown as a silent screen bubble or routed
 *   through the smart-speak Announcer when auto mode is active.
 */

import fs from "node:fs";
import path from "node:path";
import type { GatewayConfig } from "../config.js";
import type { MemoryHub } from "../memory/hub.js";
import { MemoryLlm, extractJsonObject } from "../memory/llm.js";
import { todayLocal } from "../memory/store.js";
import { inQuietHours } from "./engine.js";
import { ACTIVITY_AWAY_IDLE_SEC } from "./sensors/activity.js";
import type { PresenceSensors, SensorsHealth, StructuredPresence } from "./sensors/index.js";
import type { AnnounceUrgency } from "../audio/announcer.js";

export type HeartbeatMood = "happy" | "curious" | "sleepy" | "calm";
export type BoardMood = "happy" | "curious" | "sleepy" | "comfort" | "pleased";
export type HeartbeatAction = "quiet" | "mood" | "bubble" | "skipped";

export interface HeartbeatState {
  /** 0-100. Follows the time of day, dips late at night, gets a gentle boost on interaction. */
  energy: number;
  mood: HeartbeatMood;
  lastInteractionAt: number | null;
  lastBubbleAt: number | null;
  lastTickAt: number | null;
  nextTickAt: number | null;
  lastAction: HeartbeatAction | null;
  lastSkipReason: string | null;
  lastThought: string | null;
  /** Last emitted bubbles (ring buffer), passed to the LLM to avoid repetition. */
  recentThoughts: string[];
  /** Rolling in-memory snippet of the latest conversation turns. Never persisted. */
  recentSummary: string;
  /** Whole minutes of continuous desk activity (reset after away >= 300s). */
  continuousActiveMinutes: number;
  /** Timestamp when current continuous desk session started (null when away). */
  deskSessionStartedAt: number | null;
  /** Timestamp when user was first observed away (null when currently active). */
  lastAwayAt: number | null;
  /** Timestamp of the last study-return greeting (for long cooldown). */
  lastReturnGreetingAt: number | null;
}

export interface HeartbeatGates {
  deviceConnected: boolean;
  devicePaired: boolean;
  dnd: boolean;
  inCall: boolean;
}

export type HeartbeatOutbound =
  | { type: "ui.notice"; code: "visual"; message: string }
  | { type: "ui.mood"; mood?: BoardMood | "calm"; hour?: number };

export interface HeartbeatDeps {
  config: GatewayConfig;
  /** Memory hub access (read snapshot + pending follow-ups). May be null. */
  hub: MemoryHub | null;
  llm: MemoryLlm;
  getGates: () => HeartbeatGates;
  send: (msg: HeartbeatOutbound) => void;
  log?: (msg: string) => void;
  now?: () => Date;
  /** Test hook: allow intervals below the production minimum (60 s). */
  allowShortInterval?: boolean;
  /** Delay before the first tick after start (default 60 s). */
  firstTickDelayMs?: number;
  /** Optional read-only presence sensors; their one-line summaries go into the prompt. */
  sensors?: PresenceSensors | null;
  /** Optional path to persist inner state across restarts (e.g. ~/.config/somax/heartbeat-state.json). */
  statePath?: string | null;
  /** Optional override for reading pending follow-ups (defaults to hub.getPendingFollowUps()). */
  getPendingFollowUps?: () => string[];
  /** Optional override for marking a follow-up consumed (defaults to hub.consumePendingFollowUp()). */
  consumeFollowUp?: (item: string) => void;
  /** Optional override for whether quiet hours (23:00-07:00) are enabled (default true). */
  isQuietHoursEnabled?: () => boolean;
  /** Smart-speak announcer bridge for heartbeat bubbles. */
  announce?: {
    isEnabled?: () => boolean;
    context: () => { lastSpokenAt: number | null; heartbeatSpokenToday: number; blockReason: string | null };
    submit: (d: {
      text: string;
      speak: boolean;
      reason?: string;
      urgency?: AnnounceUrgency;
      /** Called once if the line is actually spoken or shown as an unblocked bubble. */
      onDelivered?: (spoken: boolean) => void;
    }) => void;
  };
}

/** Smoothed study-room presence verdict (from home-map.ts), not a raw CSI packet state. */
export type RoomPresenceVerdict = "present" | "likely_away" | "unknown";

export interface HeartbeatDecision {
  action: "quiet" | "bubble";
  text?: string;
  mood?: BoardMood;
  speak?: boolean;
  speak_reason?: string;
  urgency?: AnnounceUrgency;
  followupIndex?: number;
  followup?: string;
}

export interface HeartbeatHealth {
  enabled: boolean;
  intervalMs: number;
  cooldownMs: number;
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
  energy: number;
  mood: HeartbeatMood;
  lastInteractionAt: string | null;
  lastBubbleAt: string | null;
  lastTickAt: string | null;
  nextTickAt: string | null;
  lastAction: HeartbeatAction | null;
  lastSkipReason: string | null;
  lastThought: string | null;
  continuousActiveMinutes: number;
  deskSessionStartedAt: string | null;
  lastAwayAt: string | null;
  lastReturnGreetingAt: string | null;
  pendingFollowUpsCount: number;
  statePath: string | null;
  bubbleCount: number;
  tickCount: number;
  llmCalls: number;
  sensors: SensorsHealth | null;
}

interface PersistedHeartbeatState {
  energy?: unknown;
  mood?: unknown;
  lastInteractionAt?: unknown;
  lastBubbleAt?: unknown;
  recentThoughts?: unknown;
  continuousActiveMinutes?: unknown;
  deskSessionStartedAt?: unknown;
  lastAwayAt?: unknown;
  lastReturnGreetingAt?: unknown;
}

export interface ThinkExtras {
  pendingFollowUps?: string[];
  returnToStudy?: boolean;
  awayMinutes?: number;
}

export const HEARTBEAT_MIN_INTERVAL_MS = 60_000;
export const HEARTBEAT_RECENT_INTERACTION_MS = 5 * 60_000;
export const HEARTBEAT_MAX_TEXT_CHARS = 28;
export const HEARTBEAT_RECENT_THOUGHTS_MAX = 8;
export const HEARTBEAT_RETURN_AWAY_MIN_MS = 30 * 60_000;
export const HEARTBEAT_RETURN_COOLDOWN_MS = 2 * 60 * 60_000;
const RECENT_SUMMARY_MAX_CHARS = 400;

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export const HEARTBEAT_SPEAK_SYSTEM = [
  "你是 Soma，放在桌上的卡通小伙伴：温和、友善、有一点好奇，不是客服，不说套话，想法要短、自然、像自言自语。",
  "现在是一次「心跳」：你想一想此刻要不要冒一个小气泡，以及这个气泡适合说出声，还是只显示在屏幕上。",
  "如果此刻没有自然、值得说的想法，返回 {\"action\":\"quiet\"}；有的话就大方地说出来，不必刻意保持安静。",
  "只有当你确实有一个自然、温暖、贴合当下的小想法时，才返回 {\"action\":\"bubble\",\"text\":\"...\",\"mood\":\"happy|curious|sleepy\",\"speak\":true或false,\"speak_reason\":\"简短原因\",\"urgency\":\"low|normal|high\"}。",
  "如果这次气泡自然提到了「待跟进的小事」里的某一条，请在 JSON 中附上 \"followup_index\": 对应序号（从 1 开始），提过一次就会消掉，不要重复追问。",
  "text 只能是一句很短的中文，最多 28 个字，不用表情符号，不连环追问，不催促，不说教。",
  "只要对方在场、此刻允许开口，并且你有一句自然、温暖、具体的话（关于对方正在做的项目或手头的事、坐姿或休息、记忆里待跟进的小事，或你刚注意到的情况），默认 speak 为 true，把这句话说出声。只有当前不允许开口、或确实没有值得说的内容时，才设 speak 为 false。",
  "这是对方自己书房桌上的 Soma，可以聊对方正在做的项目或事情；但不要说出密码、密钥、账号等敏感内容，也不要提敏感应用里的细节。",
  "text 中绝对不要出现唤醒词 Soma（也不要写索玛、索马等同音词）。",
  "不要重复「最近冒过的想法」里的内容，也不要每次都说同样的问候。",
  "不要编造记忆里没有的事情。",
  "只输出一个 JSON 对象，不要输出其他文字。"
].join("\n");

export const HEARTBEAT_SYSTEM = [
  "你是 Soma，放在桌上的卡通小伙伴：温和、友善、有一点好奇，不是客服，不说套话，想法要短、自然、像自言自语。名字写作 Soma。",
  "现在是一次「心跳」：你在心里想一想此刻要不要在屏幕上冒一个小气泡。这个气泡只显示在屏幕上，不会出声。",
  "大多数心跳都应该保持安静，返回 {\"action\":\"quiet\"}。",
  "只有当你确实有一个自然、温暖、贴合当下（时间、节日、最近聊过的事、记忆里对方在意的事、待跟进的小事或久坐/夜深关心）的小想法时，才返回 {\"action\":\"bubble\",\"text\":\"...\",\"mood\":\"happy|curious|sleepy\"}。",
  "如果这次气泡自然提到了「待跟进的小事」里的某一条，请在 JSON 中附上 \"followup_index\": 对应序号（从 1 开始），提过一次就会消掉，不要重复追问。",
  "text 只能是一句很短的中文，最多 28 个字，不用表情符号，不连环追问，不催促，不说教。",
  "不要重复「最近冒过的想法」里的内容，也不要每次都说同样的问候。",
  "不要编造记忆里没有的事情。",
  "只输出一个 JSON 对象，不要输出其他文字。"
].join("\n");

export function energyTargetForHour(hour: number): number {
  if (hour >= 7 && hour < 9) return 70;
  if (hour >= 9 && hour < 12) return 85;
  if (hour >= 12 && hour < 14) return 72;
  if (hour >= 14 && hour < 18) return 80;
  if (hour >= 18 && hour < 21) return 70;
  if (hour >= 21 && hour < 22) return 58;
  if (hour >= 22 || hour < 1) return 42;
  if (hour >= 1 && hour < 6) return 30;
  return 45; // 06:00-06:59 waking up
}

export function isLateNightHour(hour: number): boolean {
  return hour >= 22 || hour < 7;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function iso(ts: number | null): string | null {
  return ts === null ? null : new Date(ts).toISOString();
}

function charLen(s: string): number {
  return Array.from(s).length;
}

function validTimestamp(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/** Strip wrapping quotes, emoji and excess whitespace; trim to the max length. "" when unusable. */
export function sanitizeThought(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let t = raw.replace(/\s+/g, " ").trim();
  t = t.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").trim();
  t = t.replace(/^["“”'「『]+|["“”'」』]+$/g, "").trim();
  if (!t) return "";
  if (charLen(t) > HEARTBEAT_MAX_TEXT_CHARS) {
    t = Array.from(t).slice(0, HEARTBEAT_MAX_TEXT_CHARS).join("").trim();
  }
  return t;
}

function normalizeForCompare(s: string): string {
  return s.replace(/[\s，。！？、,.!?~～…]/g, "");
}

/** Parse the LLM reply defensively. Anything unexpected becomes "quiet". */
export function parseHeartbeatDecision(reply: string): HeartbeatDecision {
  const obj = extractJsonObject(reply ?? "");
  if (!obj || typeof obj !== "object") return { action: "quiet" };
  const o = obj as {
    action?: unknown;
    text?: unknown;
    mood?: unknown;
    speak?: unknown;
    speak_reason?: unknown;
    urgency?: unknown;
    followup_index?: unknown;
    followup?: unknown;
  };
  if (o.action !== "bubble") return { action: "quiet" };
  const text = sanitizeThought(o.text);
  if (!text) return { action: "quiet" };
  const mood = o.mood === "happy" || o.mood === "curious" || o.mood === "sleepy" || o.mood === "comfort" || o.mood === "pleased" ? o.mood : undefined;
  const decision: HeartbeatDecision = { action: "bubble", text, speak: o.speak === true };
  if (mood) decision.mood = mood;
  if (typeof o.speak_reason === "string" && o.speak_reason.trim()) {
    decision.speak_reason = Array.from(o.speak_reason.replace(/\s+/g, " ").trim()).slice(0, 80).join("");
  }
  if (o.urgency === "low" || o.urgency === "normal" || o.urgency === "high") decision.urgency = o.urgency;
  if (typeof o.followup_index === "number" && Number.isInteger(o.followup_index) && o.followup_index >= 1) {
    decision.followupIndex = o.followup_index;
  }
  if (typeof o.followup === "string" && o.followup.trim()) {
    decision.followup = o.followup.trim();
  }
  return decision;
}

function holidayNote(now: Date): string {
  const m = now.getMonth() + 1;
  const d = now.getDate();
  if (m === 12 && d === 24) return "今天是平安夜";
  if (m === 12 && d === 25) return "今天是圣诞节";
  if (m === 1 && d === 1) return "今天是元旦";
  if (m === 12 && d === 31) return "今天是跨年夜";
  if ((m === 1 && d >= 20) || (m === 2 && d <= 15)) return "临近或正值春节前后";
  return "";
}

export class Heartbeat {
  private readonly deps: HeartbeatDeps;
  private readonly log: (msg: string) => void;
  private readonly statePath: string | null;
  private timer: NodeJS.Timeout | null = null;
  private firstTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  private started = false;
  private bubbleCount = 0;
  private tickCount = 0;
  private llmCalls = 0;
  private lastSentMood: BoardMood | null = null;
  private lastSentMoodAt = 0;
  private summaryParts: string[] = [];

  readonly state: HeartbeatState;

  constructor(deps: HeartbeatDeps) {
    this.deps = deps;
    this.log = deps.log ?? ((m) => console.log("[gateway] Heartbeat: " + m));
    this.statePath = deps.statePath ?? null;
    const hour = this.now().getHours();
    this.state = {
      energy: energyTargetForHour(hour),
      mood: isLateNightHour(hour) ? "sleepy" : "calm",
      lastInteractionAt: null,
      lastBubbleAt: null,
      lastTickAt: null,
      nextTickAt: null,
      lastAction: null,
      lastSkipReason: null,
      lastThought: null,
      recentThoughts: [],
      recentSummary: "",
      continuousActiveMinutes: 0,
      deskSessionStartedAt: null,
      lastAwayAt: null,
      lastReturnGreetingAt: null
    };
    this.loadPersistedState();
  }

  get enabled(): boolean {
    return this.deps.config.heartbeatEnabled !== false;
  }

  get intervalMs(): number {
    const raw = this.deps.config.heartbeatIntervalMs ?? 15 * 60_000;
    if (this.deps.allowShortInterval) return Math.max(1, raw);
    return Math.max(HEARTBEAT_MIN_INTERVAL_MS, raw);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private announceEnabled(): boolean {
    if (!this.deps.announce) return false;
    return this.deps.announce.isEnabled ? this.deps.announce.isEnabled() : true;
  }

  private getPendingFollowUps(): string[] {
    if (this.deps.getPendingFollowUps) {
      try {
        return this.deps.getPendingFollowUps().filter((s) => typeof s === "string" && s.trim().length > 0);
      } catch {
        return [];
      }
    }
    return this.deps.hub?.getPendingFollowUps() ?? [];
  }

  private consumeFollowUp(item: string): void {
    try {
      if (this.deps.consumeFollowUp) {
        this.deps.consumeFollowUp(item);
      } else {
        this.deps.hub?.consumePendingFollowUp(item, this.now());
      }
      this.log("consumed follow-up: " + item);
    } catch (err) {
      this.log("consumeFollowUp error (ignored): " + String(err));
    }
  }

  private loadPersistedState(): void {
    if (!this.statePath) return;
    try {
      if (!fs.existsSync(this.statePath)) return;
      const raw = fs.readFileSync(this.statePath, "utf8");
      const parsed = JSON.parse(raw) as PersistedHeartbeatState;
      if (!parsed || typeof parsed !== "object") return;
      if (typeof parsed.energy === "number" && Number.isFinite(parsed.energy)) {
        this.state.energy = Math.round(clamp(parsed.energy, 0, 100));
      }
      if (
        parsed.mood === "happy" ||
        parsed.mood === "curious" ||
        parsed.mood === "sleepy" ||
        parsed.mood === "calm"
      ) {
        this.state.mood = parsed.mood;
      }
      this.state.lastInteractionAt = validTimestamp(parsed.lastInteractionAt);
      this.state.lastBubbleAt = validTimestamp(parsed.lastBubbleAt);
      if (Array.isArray(parsed.recentThoughts)) {
        this.state.recentThoughts = parsed.recentThoughts
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .slice(-HEARTBEAT_RECENT_THOUGHTS_MAX);
      }
      if (
        typeof parsed.continuousActiveMinutes === "number" &&
        Number.isFinite(parsed.continuousActiveMinutes) &&
        parsed.continuousActiveMinutes >= 0
      ) {
        this.state.continuousActiveMinutes = Math.floor(parsed.continuousActiveMinutes);
      }
      this.state.deskSessionStartedAt = validTimestamp(parsed.deskSessionStartedAt);
      this.state.lastAwayAt = validTimestamp(parsed.lastAwayAt);
      this.state.lastReturnGreetingAt = validTimestamp(parsed.lastReturnGreetingAt);
      this.log(
        "restored state energy=" + this.state.energy +
          " mood=" + this.state.mood +
          " thoughts=" + this.state.recentThoughts.length
      );
    } catch (err) {
      this.log("ignore corrupt/unreadable state file: " + String(err));
    }
  }

  savePersistedState(): void {
    if (!this.statePath) return;
    try {
      const dir = path.dirname(this.statePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const payload = {
        energy: this.state.energy,
        mood: this.state.mood,
        lastInteractionAt: this.state.lastInteractionAt,
        lastBubbleAt: this.state.lastBubbleAt,
        recentThoughts: this.state.recentThoughts.slice(-HEARTBEAT_RECENT_THOUGHTS_MAX),
        continuousActiveMinutes: this.state.continuousActiveMinutes,
        deskSessionStartedAt: this.state.deskSessionStartedAt,
        lastAwayAt: this.state.lastAwayAt,
        lastReturnGreetingAt: this.state.lastReturnGreetingAt
      };
      const tmp = this.statePath + ".tmp-" + process.pid + "-" + Date.now();
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, this.statePath);
    } catch (err) {
      this.log("save state failed (ignored): " + String(err));
    }
  }

  start(): void {
    if (this.started) return;
    if (!this.enabled) {
      this.log("disabled (SOMAX_HEARTBEAT_ENABLED=false); old hourly visual companion stays in charge");
      return;
    }
    this.started = true;
    this.savePersistedState();
    const interval = this.intervalMs;
    const first = this.deps.firstTickDelayMs ?? Math.min(60_000, interval);
    this.state.nextTickAt = this.now().getTime() + first;
    this.firstTimer = setTimeout(() => {
      this.firstTimer = null;
      void this.tick();
      this.timer = setInterval(() => void this.tick(), interval);
      this.timer.unref?.();
    }, first);
    this.firstTimer.unref?.();
    this.log(
      "started intervalMs=" + interval +
      " cooldownMs=" + (this.deps.config.heartbeatCooldownMs ?? 30 * 60_000) +
      " quiet=" + (this.deps.config.heartbeatQuietStartHour ?? 23) + "-" + (this.deps.config.heartbeatQuietEndHour ?? 7) +
      (this.announceEnabled() ? " (smart speech enabled)" : " (visual only)")
    );
  }

  stop(): void {
    if (this.firstTimer) clearTimeout(this.firstTimer);
    if (this.timer) clearInterval(this.timer);
    this.firstTimer = null;
    this.timer = null;
    this.started = false;
    this.state.nextTickAt = null;
    this.savePersistedState();
  }

  /** Record a user interaction (voice session start/end, transcript, reply). */
  noteInteraction(kind: string, text?: string): void {
    const now = this.now().getTime();
    this.state.lastInteractionAt = now;
    this.state.lastAwayAt = null;
    if (this.state.deskSessionStartedAt === null) {
      this.state.deskSessionStartedAt = now;
    }
    this.state.energy = clamp(this.state.energy + 8, 0, 100);
    const t = (text ?? "").replace(/\s+/g, " ").trim();
    if (t) {
      const label = kind === "user" ? "对方" : kind === "assistant" ? "Soma" : kind;
      this.summaryParts.push(label + "：" + Array.from(t).slice(0, 80).join(""));
      while (this.summaryParts.length > 6) this.summaryParts.shift();
      let joined = this.summaryParts.join("\n");
      while (joined.length > RECENT_SUMMARY_MAX_CHARS && this.summaryParts.length > 1) {
        this.summaryParts.shift();
        joined = this.summaryParts.join("\n");
      }
      this.state.recentSummary = joined.slice(-RECENT_SUMMARY_MAX_CHARS);
    }
    this.savePersistedState();
  }

  /**
   * Update continuous desk active duration and away/return state from Mac HID idle seconds.
   * Returns whether the user just returned after being away >= 30 minutes.
   */
  updateDeskActivity(idleSec: number | null, nowMs: number): { returnedAfterAway: boolean; awayMinutes: number } {
    if (idleSec === null || !Number.isFinite(idleSec) || idleSec < 0) {
      return { returnedAfterAway: false, awayMinutes: 0 };
    }
    if (idleSec >= ACTIVITY_AWAY_IDLE_SEC) {
      this.state.deskSessionStartedAt = null;
      this.state.continuousActiveMinutes = 0;
      if (this.state.lastAwayAt === null) {
        this.state.lastAwayAt = Math.max(0, nowMs - Math.round(idleSec * 1000));
      }
      return { returnedAfterAway: false, awayMinutes: 0 };
    }
    let returnedAfterAway = false;
    let awayMinutes = 0;
    if (this.state.lastAwayAt !== null) {
      const awayMs = nowMs - this.state.lastAwayAt;
      if (awayMs >= HEARTBEAT_RETURN_AWAY_MIN_MS) {
        returnedAfterAway = true;
        awayMinutes = Math.round(awayMs / 60_000);
      }
      this.state.lastAwayAt = null;
    }
    if (this.state.deskSessionStartedAt === null) {
      this.state.deskSessionStartedAt = nowMs;
    }
    this.state.continuousActiveMinutes = Math.max(0, Math.floor((nowMs - this.state.deskSessionStartedAt) / 60_000));
    return { returnedAfterAway, awayMinutes };
  }

  /**
   * Observe the SMOOTHED study-room presence verdict (home-map.ts presence()).
   * Raw CSI packet states ("empty" / "moving" / "still") are ignored: single-packet
   * flicker must never mark the user away or trigger a return greeting.
   * CSI never sets lastAwayAt by itself; away is tracked from Mac idle time
   * (updateDeskActivity). A smoothed "present" verdict only greets when the Mac
   * already recorded an away period of >= 30 minutes.
   */
  noteRoomMotion(roomId: string, verdict: string, nowMs = this.now().getTime()): void {
    if (roomId !== "study") return;
    if (verdict !== "present") return;
    if (this.state.lastAwayAt === null) return;
    const awayMs = nowMs - this.state.lastAwayAt;
    if (awayMs >= HEARTBEAT_RETURN_AWAY_MIN_MS) {
      void this.triggerReturnGreeting("csi_motion", Math.round(awayMs / 60_000));
    }
  }

  /**
   * Emit a guarded study-return greeting when the user returns after >= 30 min away.
   * Enforces: enabled, connected, paired, !dnd, !inCall, not quiet hours,
   * 2-hour return-greeting cooldown, and 5-minute recent-interaction window.
   */
  async triggerReturnGreeting(
    source: "mac_activity" | "csi_motion",
    awayMinutes = 30
  ): Promise<HeartbeatAction> {
    if (this.ticking) return "skipped";
    const now = this.now();
    const t = now.getTime();
    if (!this.enabled) return this.finish("skipped", "disabled");
    const g = this.deps.getGates();
    if (!g.deviceConnected || !g.devicePaired || g.dnd || g.inCall) {
      return this.finish("skipped", !g.deviceConnected ? "disconnected" : !g.devicePaired ? "unpaired" : g.dnd ? "dnd" : "in_call");
    }
    const cfg = this.deps.config;
    const quietEnabled = this.deps.isQuietHoursEnabled ? this.deps.isQuietHoursEnabled() : true;
    if (quietEnabled && inQuietHours(now, cfg.heartbeatQuietStartHour ?? 23, cfg.heartbeatQuietEndHour ?? 7)) {
      this.state.lastAwayAt = null;
      this.savePersistedState();
      return this.finish("skipped", "quiet_hours");
    }
    if (
      this.state.lastReturnGreetingAt !== null &&
      t - this.state.lastReturnGreetingAt < HEARTBEAT_RETURN_COOLDOWN_MS
    ) {
      this.state.lastAwayAt = null;
      this.savePersistedState();
      return this.finish("skipped", "return_cooldown");
    }
    if (
      this.state.lastInteractionAt !== null &&
      t - this.state.lastInteractionAt < HEARTBEAT_RECENT_INTERACTION_MS
    ) {
      this.state.lastAwayAt = null;
      this.savePersistedState();
      return this.finish("skipped", "recent_interaction");
    }
    // Same bubble cooldown as a normal heartbeat tick: never greet seconds after a bubble.
    const bubbleCooldown = cfg.heartbeatCooldownMs ?? 30 * 60_000;
    if (this.state.lastBubbleAt !== null && t - this.state.lastBubbleAt < bubbleCooldown) {
      return this.finish("skipped", "cooldown");
    }
    // If the announcer recently spoke (heartbeat or vision watch), don't pile on a greeting.
    if (this.announceEnabled()) {
      const spokenAt = this.deps.announce!.context().lastSpokenAt;
      if (spokenAt !== null && t - spokenAt < bubbleCooldown) {
        return this.finish("skipped", "recent_speech");
      }
    }

    this.ticking = true;
    try {
      this.evolveState(now);
      this.state.lastAwayAt = null;
      if (this.state.deskSessionStartedAt === null) this.state.deskSessionStartedAt = t;

      let presence: StructuredPresence | null = null;
      if (this.deps.sensors && this.announceEnabled()) {
        try {
          presence = await this.deps.sensors.readPresence();
        } catch {
          presence = null;
        }
      }
      const pending = this.getPendingFollowUps().slice(0, 5);
      const decision = await this.think(now, "", presence, {
        pendingFollowUps: pending,
        returnToStudy: true,
        awayMinutes
      });
      const g2 = this.deps.getGates();
      if (!g2.deviceConnected || !g2.devicePaired || g2.dnd || g2.inCall) {
        return this.skipLog(!g2.deviceConnected ? "disconnected" : !g2.devicePaired ? "unpaired" : g2.dnd ? "dnd" : "in_call");
      }
      const after = this.now();
      if (
        this.state.lastInteractionAt !== null &&
        after.getTime() - this.state.lastInteractionAt < HEARTBEAT_RECENT_INTERACTION_MS
      ) {
        return this.finish("skipped", "recent_interaction");
      }
      if (this.state.lastBubbleAt !== null && after.getTime() - this.state.lastBubbleAt < bubbleCooldown) {
        return this.finish("skipped", "cooldown");
      }
      if (decision.action === "bubble" && decision.text) {
        this.emitBubble(decision, after, pending, decision.mood ?? "curious");
        this.state.lastReturnGreetingAt = after.getTime();
        // emitBubble records lastBubbleAt, so a normal heartbeat respects the cooldown afterwards.
        this.state.lastBubbleAt = after.getTime();
        this.state.lastAwayAt = null;
        this.savePersistedState();
        this.log("return greeting (" + source + ", away=" + awayMinutes + "m): " + decision.text);
        return this.finish("bubble", null);
      }
      this.savePersistedState();
      return this.finish("quiet", null);
    } catch (err) {
      this.log("return greeting error (kept quiet): " + String(err));
      return this.finish("quiet", "error");
    } finally {
      this.ticking = false;
    }
  }

  /** Evolve energy toward the time-of-day target; derive mood. */
  evolveState(now: Date): void {
    const hour = now.getHours();
    const target = energyTargetForHour(hour);
    let e = this.state.energy + (target - this.state.energy) * 0.34;
    const since = this.state.lastInteractionAt === null ? Infinity : now.getTime() - this.state.lastInteractionAt;
    if (since < 15 * 60_000) e += 3;
    this.state.energy = Math.round(clamp(e, 0, 100));

    let mood: HeartbeatMood;
    if (isLateNightHour(hour)) mood = "sleepy";
    else if (since < 10 * 60_000) mood = "happy";
    else if (since > 45 * 60_000) mood = "curious";
    else mood = "calm";
    this.state.mood = mood;
  }

  private boardMood(): BoardMood | null {
    return this.state.mood === "calm" ? null : this.state.mood;
  }

  /** Send ui.mood silently when the inner mood maps to a board expression and changed (or an hour passed). */
  private maybeSendMood(now: Date): boolean {
    const m = this.boardMood();
    if (!m) return false;
    const t = now.getTime();
    if (m === this.lastSentMood && t - this.lastSentMoodAt < 60 * 60_000) return false;
    this.deps.send({ type: "ui.mood", mood: m, hour: now.getHours() });
    this.lastSentMood = m;
    this.lastSentMoodAt = t;
    return true;
  }

  private finish(action: HeartbeatAction, reason: string | null): HeartbeatAction {
    this.state.lastAction = action;
    this.state.lastSkipReason = reason;
    return action;
  }

  private emitBubble(
    decision: HeartbeatDecision,
    after: Date,
    pendingFollowUps: string[],
    overrideMood?: BoardMood | null
  ): void {
    if (!decision.text) return;
    const followUp = this.pickFollowUp(decision, pendingFollowUps);
    if (this.announceEnabled()) {
      this.deps.announce!.submit({
        text: decision.text,
        speak: decision.speak === true,
        // Keep free-form model reasons out of logs; they may mention private context.
        reason: decision.speak === true ? "llm_speak" : "llm_silent",
        urgency: decision.urgency,
        // Only consume the follow-up once the line was really delivered.
        onDelivered: followUp ? () => this.consumeFollowUp(followUp) : undefined
      });
    } else {
      this.deps.send({ type: "ui.notice", code: "visual", message: decision.text });
      if (followUp) this.consumeFollowUp(followUp);
    }
    const mood = overrideMood ?? decision.mood ?? this.boardMood();
    if (mood) {
      this.deps.send({ type: "ui.mood", mood, hour: after.getHours() });
      this.lastSentMood = mood;
      this.lastSentMoodAt = after.getTime();
    }
    this.state.lastBubbleAt = after.getTime();
    this.state.lastThought = decision.text;
    this.state.recentThoughts.push(decision.text);
    while (this.state.recentThoughts.length > HEARTBEAT_RECENT_THOUGHTS_MAX) this.state.recentThoughts.shift();
    this.bubbleCount += 1;

    this.log("bubble: " + decision.text + (mood ? " mood=" + mood : ""));
  }

  private pickFollowUp(decision: HeartbeatDecision, pendingFollowUps: string[]): string | null {
    if (pendingFollowUps.length === 0) return null;
    if (decision.followupIndex && decision.followupIndex >= 1 && decision.followupIndex <= pendingFollowUps.length) {
      return pendingFollowUps[decision.followupIndex - 1]!;
    }
    if (decision.followup) {
      const f = decision.followup.trim();
      return pendingFollowUps.find((p) => p.trim() === f || p.includes(f)) ?? null;
    }
    return null;
  }

  async tick(): Promise<HeartbeatAction> {
    if (this.ticking) return "skipped";
    this.ticking = true;
    const now = this.now();
    try {
      this.tickCount += 1;
      this.state.lastTickAt = now.getTime();
      if (this.started) this.state.nextTickAt = now.getTime() + this.intervalMs;
      this.evolveState(now);

      if (!this.enabled) return this.finish("skipped", "disabled");
      const g = this.deps.getGates();
      if (!g.deviceConnected) return this.skipSensors("disconnected");
      if (!g.devicePaired) return this.skipSensors("unpaired");
      if (g.dnd) return this.skipSensors("dnd");
      if (g.inCall) return this.skipSensors("in_call");

      const cfg = this.deps.config;
      const quietEnabled = this.deps.isQuietHoursEnabled ? this.deps.isQuietHoursEnabled() : true;
      const quiet = quietEnabled && inQuietHours(now, cfg.heartbeatQuietStartHour ?? 23, cfg.heartbeatQuietEndHour ?? 7);
      if (quiet) {
        // Quiet hours: never bubble, never call the LLM. Only a silent sleepy expression.
        const sent = this.maybeSendMood(now);
        this.deps.sensors?.notePaused("quiet_hours");
        this.savePersistedState();
        this.log("tick quiet-hours -> " + (sent ? "silent sleepy mood" : "no change") + " energy=" + this.state.energy);
        return this.finish(sent ? "mood" : "quiet", "quiet_hours");
      }

      const t = now.getTime();
      let bubbleBlock: string | null = null;
      const cooldown = cfg.heartbeatCooldownMs ?? 30 * 60_000;
      if (this.state.lastBubbleAt !== null && t - this.state.lastBubbleAt < cooldown) bubbleBlock = "cooldown";
      else if (this.state.lastInteractionAt !== null && t - this.state.lastInteractionAt < HEARTBEAT_RECENT_INTERACTION_MS) {
        bubbleBlock = "recent_interaction";
      }
      if (bubbleBlock) {
        // No thinking this tick, so no sensing either (fewer captures).
        this.deps.sensors?.notePaused(bubbleBlock);
        const sent = this.maybeSendMood(now);
        this.savePersistedState();
        this.log("tick no bubble (" + bubbleBlock + ")" + (sent ? ", silent mood " + this.state.mood : "") + " energy=" + this.state.energy);
        return this.finish(sent ? "mood" : "quiet", bubbleBlock);
      }

      let senseContext = "";
      let presence: StructuredPresence | null = null;
      let returnInfo = { returnedAfterAway: false, awayMinutes: 0 };
      if (this.deps.sensors) {
        try {
          senseContext = await this.deps.sensors.collect({ ...g, quietHours: false });
        } catch (err) {
          this.log("sensors error (ignored): " + String(err));
        }
        try {
          presence = await this.deps.sensors.readPresence();
        } catch {
          presence = null;
        }
        if (presence) {
          returnInfo = this.updateDeskActivity(presence.macIdleSeconds, now.getTime());
        }
        const gs = this.deps.getGates();
        if (!gs.deviceConnected || !gs.devicePaired || gs.dnd || gs.inCall) {
          return this.skipSensors(!gs.deviceConnected ? "disconnected" : !gs.devicePaired ? "unpaired" : gs.dnd ? "dnd" : "in_call");
        }
      }
      const canReturnGreet =
        returnInfo.returnedAfterAway &&
        (this.state.lastReturnGreetingAt === null ||
          t - this.state.lastReturnGreetingAt >= HEARTBEAT_RETURN_COOLDOWN_MS);
      const pending = this.getPendingFollowUps().slice(0, 5);
      const decision = await this.think(now, senseContext, this.announceEnabled() ? presence : null, {
        pendingFollowUps: pending,
        returnToStudy: canReturnGreet,
        awayMinutes: returnInfo.awayMinutes
      });
      // Re-check gates: the user may have started talking or enabled DND while the LLM was thinking.
      const g2 = this.deps.getGates();
      if (!g2.deviceConnected || !g2.devicePaired || g2.dnd || g2.inCall) {
        return this.skipLog(!g2.deviceConnected ? "disconnected" : !g2.devicePaired ? "unpaired" : g2.dnd ? "dnd" : "in_call");
      }
      const after = this.now();
      if (
        decision.action === "bubble" &&
        this.state.lastInteractionAt !== null &&
        after.getTime() - this.state.lastInteractionAt < HEARTBEAT_RECENT_INTERACTION_MS
      ) {
        const sent = this.maybeSendMood(after);
        this.savePersistedState();
        return this.finish(sent ? "mood" : "quiet", "recent_interaction");
      }

      if (decision.action === "bubble" && decision.text) {
        const overrideMood = canReturnGreet ? (decision.mood ?? "curious") : undefined;
        this.emitBubble(decision, after, pending, overrideMood);
        if (canReturnGreet) this.state.lastReturnGreetingAt = after.getTime();
        this.savePersistedState();
        return this.finish("bubble", null);
      }

      const sent = this.maybeSendMood(after);
      this.savePersistedState();
      this.log("tick quiet" + (sent ? ", silent mood " + this.state.mood : "") + " energy=" + this.state.energy + " mood=" + this.state.mood);
      return this.finish(sent ? "mood" : "quiet", null);
    } catch (err) {
      this.log("tick error (kept quiet): " + String(err));
      return this.finish("quiet", "error");
    } finally {
      this.ticking = false;
    }
  }

  private skipSensors(reason: string): HeartbeatAction {
    this.deps.sensors?.notePaused(reason);
    return this.skipLog(reason);
  }

  private skipLog(reason: string): HeartbeatAction {
    this.log("tick skipped: " + reason);
    return this.finish("skipped", reason);
  }

  /** Ask the LLM. Any failure -> quiet. */
  private async think(
    now: Date,
    senseContext = "",
    presence: StructuredPresence | null = null,
    extras: ThinkExtras = {}
  ): Promise<HeartbeatDecision> {
    try {
      this.llmCalls += 1;
      const system = this.announceEnabled() ? HEARTBEAT_SPEAK_SYSTEM : HEARTBEAT_SYSTEM;
      const res = await this.deps.llm.complete(system, this.buildPrompt(now, senseContext, presence, extras));
      if (!res.ok) {
        this.log("llm unavailable -> quiet (" + (res.error ?? "unknown") + ")");
        return { action: "quiet" };
      }
      const d = parseHeartbeatDecision(res.text);
      if (d.action === "bubble" && d.text) {
        const norm = normalizeForCompare(d.text);
        if (this.state.recentThoughts.some((r) => normalizeForCompare(r) === norm)) {
          this.log("llm repeated a recent thought -> quiet");
          return { action: "quiet" };
        }
      }
      return d;
    } catch (err) {
      this.log("llm error -> quiet: " + String(err));
      return { action: "quiet" };
    }
  }

  private memorySnapshot(): string {
    const hub = this.deps.hub;
    if (!hub || !hub.enabled) return "（记忆未开启）";
    try {
      const parts: string[] = [];
      const profile = hub.store.readProfile().trim();
      if (profile && !profile.includes("尚无稳定画像")) parts.push("画像：\n" + profile.slice(0, 600));
      const days = hub.store.listDailyDates().slice(-2);
      for (const d of days) {
        const body = hub.store.readDaily(d).trim();
        if (body) parts.push("日记 " + d + "：\n" + body.slice(0, 500));
      }
      const topics: string[] = [];
      for (const name of hub.store.listTopicNames().slice(0, 6)) {
        const doc = hub.store.parseTopic(name);
        for (const b of doc.active.slice(0, 2)) topics.push("(" + name + ") " + b.text);
      }
      if (topics.length) parts.push("主题：\n" + topics.slice(0, 6).join("\n"));
      return parts.length ? parts.join("\n").slice(0, 1800) : "（记忆还是空的）";
    } catch {
      return "（记忆读取失败）";
    }
  }

  buildPrompt(
    now: Date,
    senseContext = "",
    presence: StructuredPresence | null = null,
    extras: ThinkExtras = {}
  ): string {
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const sinceMin =
      this.state.lastInteractionAt === null
        ? "（启动后还没有互动）"
        : String(Math.round((now.getTime() - this.state.lastInteractionAt) / 60_000)) + " 分钟前";
    const holiday = holidayNote(now);
    const pending = extras.pendingFollowUps ?? this.getPendingFollowUps().slice(0, 5);

    const rhythmNotes: string[] = [];
    if (this.state.continuousActiveMinutes >= 45) {
      rhythmNotes.push(
        "- 已经在电脑前连续工作约 " +
          this.state.continuousActiveMinutes +
          " 分钟（若合适可温和提醒活动一下或喝口水，不要说教）"
      );
    }
    if (isLateNightHour(now.getHours())) {
      rhythmNotes.push("- 现在已经比较晚了（" + hh + ":" + mm + "），语气放轻、偏关心作息");
    }
    if (extras.returnToStudy) {
      const awayStr = extras.awayMinutes ? "约 " + extras.awayMinutes + " 分钟" : "超过 30 分钟";
      rhythmNotes.push(
        "- 对方离开书房" + awayStr + "后刚回来，可以自然轻声打个招呼（如欢迎回来）；不合适仍可 quiet"
      );
    }

    return [
      "现在：" + todayLocal(now) + " " + WEEKDAYS[now.getDay()] + " " + hh + ":" + mm + (holiday ? "，" + holiday : ""),
      "Soma 内心状态：精力 " + this.state.energy + "/100，心情 " + this.state.mood + "，上次互动 " + sinceMin,
      ...(rhythmNotes.length ? ["作息与节奏参考：\n" + rhythmNotes.join("\n")] : []),
      ...(pending.length
        ? [
            "待跟进的小事（来自记忆，如自然提到其中一条请返回 followup_index 序号，提过一次即消掉）：\n" +
              pending.map((p, i) => String(i + 1) + ". " + p).join("\n")
          ]
        : []),
      "最近一次对话片段（仅内存）：\n" + (this.state.recentSummary || "（无）"),
      "最近冒过的想法（不要重复）：\n" + (this.state.recentThoughts.length ? this.state.recentThoughts.map((t) => "- " + t).join("\n") : "（无）"),
      "记忆（只读）：\n" + this.memorySnapshot(),
      ...(senseContext ? [senseContext] : []),
      ...(this.announceEnabled() ? [this.announceContext(now, presence)] : []),
      "请输出 JSON：{\"action\":\"quiet\"} 或 {\"action\":\"bubble\",\"text\":\"...\",\"mood\":\"happy|curious|sleepy\"}"
    ].join("\n\n");
  }

  private announceContext(now: Date, presence: StructuredPresence | null): string {
    const c = this.deps.announce!.context();
    const last =
      c.lastSpokenAt === null
        ? "还没有主动说过话"
        : Math.max(0, Math.round((now.getTime() - c.lastSpokenAt) / 60_000)) + " 分钟前";
    return [
      "开口判断参考（只读）：",
      "- " + (presence?.summary ?? "在场判断=unknown"),
      "- 上次主动开口：" + last,
      "- 今天已主动开口次数：" + c.heartbeatSpokenToday,
      "- 当前是否允许开口：" + (c.blockReason ? "不允许（" + c.blockReason + "），请设 speak=false" : "允许，由你判断")
    ].join("\n");
  }

  health(): HeartbeatHealth {
    const cfg = this.deps.config;
    return {
      enabled: this.enabled,
      intervalMs: this.intervalMs,
      cooldownMs: cfg.heartbeatCooldownMs ?? 30 * 60_000,
      quietHoursEnabled: this.deps.isQuietHoursEnabled ? this.deps.isQuietHoursEnabled() : true,
      quietStartHour: cfg.heartbeatQuietStartHour ?? 23,
      quietEndHour: cfg.heartbeatQuietEndHour ?? 7,
      energy: this.state.energy,
      mood: this.state.mood,
      lastInteractionAt: iso(this.state.lastInteractionAt),
      lastBubbleAt: iso(this.state.lastBubbleAt),
      lastTickAt: iso(this.state.lastTickAt),
      nextTickAt: iso(this.state.nextTickAt),
      lastAction: this.state.lastAction,
      lastSkipReason: this.state.lastSkipReason,
      lastThought: this.state.lastThought,
      continuousActiveMinutes: this.state.continuousActiveMinutes,
      deskSessionStartedAt: iso(this.state.deskSessionStartedAt),
      lastAwayAt: iso(this.state.lastAwayAt),
      lastReturnGreetingAt: iso(this.state.lastReturnGreetingAt),
      pendingFollowUpsCount: this.getPendingFollowUps().length,
      statePath: this.statePath,
      bubbleCount: this.bubbleCount,
      tickCount: this.tickCount,
      llmCalls: this.llmCalls,
      sensors: this.deps.sensors ? this.deps.sensors.health() : null
    };
  }
}
