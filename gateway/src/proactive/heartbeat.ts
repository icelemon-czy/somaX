/**
 * Soma heartbeat (心跳机制).
 *
 * A periodic, mostly-quiet "inner life" loop for the Mac gateway:
 * - keeps a small inner state (energy, mood, last interaction, recent thoughts);
 * - every tick first checks strict anti-disturbance guardrails;
 * - outside quiet hours, asks the lightweight text LLM (same client as the memory hub)
 *   whether Soma has a genuinely natural, contextual little thought right now;
 * - most ticks end "quiet". A thought is shown only as a silent screen bubble
 *   (ui.notice code "visual") plus an optional expression (ui.mood). Never spoken.
 * - read-only towards the memory hub; nothing is written to ~/.config/somax/memory/.
 */

import type { GatewayConfig } from "../config.js";
import type { MemoryHub } from "../memory/hub.js";
import { MemoryLlm, extractJsonObject } from "../memory/llm.js";
import { todayLocal } from "../memory/store.js";
import { inQuietHours } from "./engine.js";
import type { PresenceSensors, SensorsHealth, StructuredPresence } from "./sensors/index.js";
import type { AnnounceUrgency } from "../audio/announcer.js";

export type HeartbeatMood = "happy" | "curious" | "sleepy" | "calm";
export type BoardMood = "happy" | "curious" | "sleepy";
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
}

export interface HeartbeatGates {
  deviceConnected: boolean;
  devicePaired: boolean;
  dnd: boolean;
  inCall: boolean;
}

export type HeartbeatOutbound =
  | { type: "ui.notice"; code: "visual"; message: string }
  | { type: "ui.mood"; mood?: BoardMood; hour?: number };

export interface HeartbeatDeps {
  config: GatewayConfig;
  /** Read-only memory access. May be null when the memory hub failed to start. */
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
  /** Enabled only when heartbeat bubbles may be spoken aloud. */
  announce?: {
    context: () => { lastSpokenAt: number | null; heartbeatSpokenToday: number; blockReason: string | null };
    submit: (d: { text: string; speak: boolean; reason?: string; urgency?: AnnounceUrgency }) => void;
  };
}

export interface HeartbeatDecision {
  action: "quiet" | "bubble";
  text?: string;
  mood?: BoardMood;
  speak?: boolean;
  speak_reason?: string;
  urgency?: AnnounceUrgency;
}

export interface HeartbeatHealth {
  enabled: boolean;
  intervalMs: number;
  cooldownMs: number;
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
  bubbleCount: number;
  tickCount: number;
  llmCalls: number;
  sensors: SensorsHealth | null;
}

export const HEARTBEAT_MIN_INTERVAL_MS = 60_000;
export const HEARTBEAT_RECENT_INTERACTION_MS = 5 * 60_000;
export const HEARTBEAT_MAX_TEXT_CHARS = 28;
export const HEARTBEAT_RECENT_THOUGHTS_MAX = 8;
const RECENT_SUMMARY_MAX_CHARS = 400;

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export const HEARTBEAT_SPEAK_SYSTEM = [
  "你是 Soma，放在桌上的卡通小伙伴：温和、友善、有一点好奇，不是客服，不说套话，想法要短、自然、像自言自语。",
  "现在是一次「心跳」：你想一想此刻要不要冒一个小气泡，以及这个气泡适合说出声，还是只显示在屏幕上。",
  "大多数心跳都应该保持安静，返回 {\"action\":\"quiet\"}。",
  "只有当你确实有一个自然、温暖、贴合当下的小想法时，才返回 {\"action\":\"bubble\",\"text\":\"...\",\"mood\":\"happy|curious|sleepy\",\"speak\":true或false,\"speak_reason\":\"简短原因\",\"urgency\":\"low|normal|high\"}。",
  "text 只能是一句很短的中文，最多 28 个字，不用表情符号，不连环追问，不催促，不说教。",
  "只有在确定对方在场、此刻开口很自然且不会打扰对方时，speak 才为 true。对方不在、不确定在不在、正在专注工作、或只是无关紧要的自言自语时，speak 为 false。",
  "说出声的内容必须是通用、温和的话。绝对不要说出屏幕、窗口、项目、代码或记忆里的私人细节；涉及这些内容时 speak 必须为 false。",
  "text 中绝对不要出现唤醒词 Soma（也不要写索玛、索马等同音词）。",
  "不要重复「最近冒过的想法」里的内容，也不要每次都说同样的问候。",
  "不要编造记忆里没有的事情。",
  "只输出一个 JSON 对象，不要输出其他文字。"
].join("\n");

export const HEARTBEAT_SYSTEM = [
  "你是 Soma，放在桌上的卡通小伙伴：温和、友善、有一点好奇，不是客服，不说套话，想法要短、自然、像自言自语。名字写作 Soma。",
  "现在是一次「心跳」：你在心里想一想此刻要不要在屏幕上冒一个小气泡。这个气泡只显示在屏幕上，不会出声。",
  "大多数心跳都应该保持安静，返回 {\"action\":\"quiet\"}。",
  "只有当你确实有一个自然、温暖、贴合当下（时间、节日、最近聊过的事、记忆里对方在意的事）的小想法时，才返回 {\"action\":\"bubble\",\"text\":\"...\",\"mood\":\"happy|curious|sleepy\"}。",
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
  };
  if (o.action !== "bubble") return { action: "quiet" };
  const text = sanitizeThought(o.text);
  if (!text) return { action: "quiet" };
  const mood = o.mood === "happy" || o.mood === "curious" || o.mood === "sleepy" ? o.mood : undefined;
  const decision: HeartbeatDecision = { action: "bubble", text, speak: o.speak === true };
  if (mood) decision.mood = mood;
  if (typeof o.speak_reason === "string" && o.speak_reason.trim()) {
    decision.speak_reason = Array.from(o.speak_reason.replace(/\s+/g, " ").trim()).slice(0, 80).join("");
  }
  if (o.urgency === "low" || o.urgency === "normal" || o.urgency === "high") decision.urgency = o.urgency;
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
      recentSummary: ""
    };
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

  start(): void {
    if (this.started) return;
    if (!this.enabled) {
      this.log("disabled (SOMAX_HEARTBEAT_ENABLED=false); old hourly visual companion stays in charge");
      return;
    }
    this.started = true;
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
      (this.deps.announce ? " (smart speech enabled)" : " (visual only, never speaks)")
    );
  }

  stop(): void {
    if (this.firstTimer) clearTimeout(this.firstTimer);
    if (this.timer) clearInterval(this.timer);
    this.firstTimer = null;
    this.timer = null;
    this.started = false;
    this.state.nextTickAt = null;
  }

  /** Record a user interaction (voice session start/end, transcript, reply). In-memory only. */
  noteInteraction(kind: string, text?: string): void {
    const now = this.now().getTime();
    this.state.lastInteractionAt = now;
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
      const quiet = inQuietHours(now, cfg.heartbeatQuietStartHour ?? 23, cfg.heartbeatQuietEndHour ?? 7);
      if (quiet) {
        // Quiet hours: never bubble, never call the LLM. Only a silent sleepy expression.
        const sent = this.maybeSendMood(now);
        this.deps.sensors?.notePaused("quiet_hours");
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
        this.log("tick no bubble (" + bubbleBlock + ")" + (sent ? ", silent mood " + this.state.mood : "") + " energy=" + this.state.energy);
        return this.finish(sent ? "mood" : "quiet", bubbleBlock);
      }

      let senseContext = "";
      let presence: StructuredPresence | null = null;
      if (this.deps.sensors) {
        try {
          senseContext = await this.deps.sensors.collect({ ...g, quietHours: false });
        } catch (err) {
          this.log("sensors error (ignored): " + String(err));
        }
        if (this.deps.announce) {
          try {
            presence = await this.deps.sensors.readPresence();
          } catch {
            presence = null;
          }
        }
        const gs = this.deps.getGates();
        if (!gs.deviceConnected || !gs.devicePaired || gs.dnd || gs.inCall) {
          return this.skipSensors(!gs.deviceConnected ? "disconnected" : !gs.devicePaired ? "unpaired" : gs.dnd ? "dnd" : "in_call");
        }
      }
      const decision = await this.think(now, senseContext, presence);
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
        return this.finish(sent ? "mood" : "quiet", "recent_interaction");
      }

      if (decision.action === "bubble" && decision.text) {
        if (this.deps.announce) {
          this.deps.announce.submit({
            text: decision.text,
            speak: decision.speak === true,
            // Keep free-form model reasons out of logs; they may mention private context.
            reason: decision.speak === true ? "llm_speak" : "llm_silent",
            urgency: decision.urgency
          });
        } else {
          this.deps.send({ type: "ui.notice", code: "visual", message: decision.text });
        }
        const mood = decision.mood ?? this.boardMood();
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
        return this.finish("bubble", null);
      }

      const sent = this.maybeSendMood(after);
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
  private async think(now: Date, senseContext = "", presence: StructuredPresence | null = null): Promise<HeartbeatDecision> {
    try {
      this.llmCalls += 1;
      const system = this.deps.announce ? HEARTBEAT_SPEAK_SYSTEM : HEARTBEAT_SYSTEM;
      const res = await this.deps.llm.complete(system, this.buildPrompt(now, senseContext, presence));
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

  buildPrompt(now: Date, senseContext = "", presence: StructuredPresence | null = null): string {
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const sinceMin =
      this.state.lastInteractionAt === null
        ? "（启动后还没有互动）"
        : String(Math.round((now.getTime() - this.state.lastInteractionAt) / 60_000)) + " 分钟前";
    const holiday = holidayNote(now);
    return [
      "现在：" + todayLocal(now) + " " + WEEKDAYS[now.getDay()] + " " + hh + ":" + mm + (holiday ? "，" + holiday : ""),
      "Soma 内心状态：精力 " + this.state.energy + "/100，心情 " + this.state.mood + "，上次互动 " + sinceMin,
      "最近一次对话片段（仅内存）：\n" + (this.state.recentSummary || "（无）"),
      "最近冒过的想法（不要重复）：\n" + (this.state.recentThoughts.length ? this.state.recentThoughts.map((t) => "- " + t).join("\n") : "（无）"),
      "记忆（只读）：\n" + this.memorySnapshot(),
      ...(senseContext ? [senseContext] : []),
      ...(this.deps.announce ? [this.announceContext(now, presence)] : []),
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
      bubbleCount: this.bubbleCount,
      tickCount: this.tickCount,
      llmCalls: this.llmCalls,
      sensors: this.deps.sensors ? this.deps.sensors.health() : null
    };
  }
}
