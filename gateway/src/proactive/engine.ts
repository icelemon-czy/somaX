import type { GatewayConfig } from "../config.js";
import type { MemoryHub } from "../memory/hub.js";
import type { ProactiveState } from "../memory/types.js";
import { MemoryLlm, extractJsonObject } from "../memory/llm.js";
import { PROACTIVE_SYSTEM } from "../memory/prompts.js";
import { todayLocal } from "../memory/store.js";
import { pickVisualLine } from "./visual-lines.js";

export type NudgeKind = "visual" | "presence" | "followup" | "proactive";

export interface CompanionNudge {
  text: string;
  kind: NudgeKind;
  /** false => screen/bubble only, never speak */
  speak: boolean;
}

export interface ProactiveGates {
  deviceOnline: boolean;
  inCall: boolean;
  /** On-screen do-not-disturb: suppress visual + spoken companionship */
  dndEnabled: boolean;
}

export interface ProactiveEngineDeps {
  config: GatewayConfig;
  hub: MemoryHub;
  llm: MemoryLlm;
  getGates: () => ProactiveGates;
  /** Fire a companion nudge (visual and/or spoken). */
  onNudge: (nudge: CompanionNudge) => void | Promise<void>;
  /**
   * Optional brief presence look. Must not leave the camera always on.
   * true = someone at the desk; false = nobody; null = check unavailable.
   */
  checkPresence?: () => Promise<boolean | null>;
  log?: (msg: string) => void;
  /** Inject clock for tests */
  now?: () => Date;
}

export type TickResult = "skip" | "speak" | "show" | "gated";

/**
 * Heartbeat companion engine.
 * - Silent visual companionship can run even when spoken proactive is OFF.
 * - Spoken proactive (presence reminders / follow-ups / LLM) stays OFF unless
 *   config.proactiveEnabled.
 * Hard gates for spoken: device online, not in call, not DND, outside quiet hours, past cooldown.
 * Presence reminders additionally require a successful brief presence look.
 */
export class ProactiveEngine {
  private readonly deps: ProactiveEngineDeps;
  private readonly log: (msg: string) => void;
  private visualTimer: NodeJS.Timeout | null = null;
  private proactiveTimer: NodeJS.Timeout | null = null;
  private visualTicking = false;
  private proactiveTicking = false;
  private lastVisualAt: number | null = null;
  private lastVisualId: string | null = null;

  constructor(deps: ProactiveEngineDeps) {
    this.deps = deps;
    this.log = deps.log ?? ((m) => console.log("[proactive] " + m));
  }

  start(): void {
    const visualOn = this.deps.config.visualCompanionEnabled !== false;
    if (visualOn && this.deps.config.heartbeatEnabled !== false) {
      // Heartbeat owns the periodic visual companionship while enabled, so the old
      // hourly canned bubbles do not overlap with heartbeat thoughts.
      this.log("visual companion periodic timer skipped (heartbeat enabled)");
    } else if (visualOn) {
      const vInterval = this.deps.config.visualIntervalMs;
      this.visualTimer = setInterval(() => void this.tickVisual(), vInterval);
      setTimeout(() => void this.tickVisual(), 20_000);
      this.log("visual companion started intervalMs=" + vInterval);
    } else {
      this.log("visual companion disabled");
    }

    if (!this.deps.config.proactiveEnabled) {
      this.log("spoken proactive disabled (set SOMAX_PROACTIVE_ENABLED=true to enable)");
      return;
    }
    const interval = this.deps.config.proactiveIntervalMs;
    this.proactiveTimer = setInterval(() => void this.tick(), interval);
    setTimeout(() => void this.tick(), 15_000);
    this.log("spoken proactive started intervalMs=" + interval);
  }

  stop(): void {
    if (this.visualTimer) {
      clearInterval(this.visualTimer);
      this.visualTimer = null;
    }
    if (this.proactiveTimer) {
      clearInterval(this.proactiveTimer);
      this.proactiveTimer = null;
    }
  }

  /** Record that the user engaged after a nudge (shortens ignored streak). */
  noteUserEngagement(): void {
    if (!this.deps.hub.enabled) return;
    const st = this.deps.hub.store.readProactive();
    if (st.ignoredStreak > 0 || (st.history.length && st.history[st.history.length - 1]?.outcome === "spoken")) {
      st.ignoredStreak = 0;
      if (st.history.length) {
        const last = st.history[st.history.length - 1]!;
        if (last.outcome === "spoken") last.outcome = "acked";
      }
      this.deps.hub.store.writeProactive(st);
    }
  }

  /**
   * Silent visual companionship tick. Never speaks.
   * Respects DND, device online, not in call. Independent of proactiveEnabled.
   */
  async tickVisual(): Promise<TickResult> {
    if (this.visualTicking) return "gated";
    if (this.deps.config.visualCompanionEnabled === false) return "gated";
    this.visualTicking = true;
    try {
      const now = this.deps.now?.() ?? new Date();
      const gates = this.deps.getGates();
      if (!gates.deviceOnline || gates.inCall || gates.dndEnabled) return "gated";

      // Overnight: no visual either (0..7), keep screen calm
      const h = now.getHours();
      if (h >= 0 && h < 8) return "gated";

      const line = pickVisualLine(now);
      if (!line) return "skip";

      const interval = this.deps.config.visualIntervalMs;
      if (
        this.lastVisualAt !== null &&
        now.getTime() - this.lastVisualAt < interval &&
        this.lastVisualId === line.id
      ) {
        return "gated";
      }

      await this.deps.onNudge({ text: line.text, kind: "visual", speak: false });
      this.lastVisualAt = now.getTime();
      this.lastVisualId = line.id;
      this.log("visual: " + line.id + " " + line.text);
      return "show";
    } catch (err) {
      this.log("tickVisual error: " + String(err));
      return "skip";
    } finally {
      this.visualTicking = false;
    }
  }

  /**
   * Spoken proactive tick (follow-ups, presence reminders, LLM).
   * OFF unless proactiveEnabled. Never fabricates follow-ups when memory is empty.
   */
  async tick(): Promise<TickResult> {
    if (this.proactiveTicking) return "gated";
    if (!this.deps.config.proactiveEnabled || !this.deps.hub.enabled) return "gated";
    this.proactiveTicking = true;
    try {
      const now = this.deps.now?.() ?? new Date();
      const gates = this.deps.getGates();
      if (!gates.deviceOnline || gates.inCall || gates.dndEnabled) return "gated";
      if (inQuietHours(now, this.deps.config.proactiveQuietStartHour, this.deps.config.proactiveQuietEndHour)) {
        return "gated";
      }

      const st = this.deps.hub.store.readProactive();
      if (st.cooldownUntil && Date.parse(st.cooldownUntil) > now.getTime()) return "gated";

      // Presence gate: when enabled, only speak if someone is at the desk.
      let present: boolean | null = null;
      if (this.deps.config.proactivePresenceEnabled) {
        if (!this.deps.checkPresence) {
          this.log("presence enabled but checkPresence missing -> gated");
          return "gated";
        }
        present = await this.deps.checkPresence();
        if (present !== true) {
          this.log("presence not confirmed (" + String(present) + ") -> stay silent");
          return "gated";
        }
      }

      // Stage 4: real pending follow-ups first (no fabrication when empty)
      if (st.pendingFollowUps.length > 0) {
        const item = st.pendingFollowUps[0]!.trim();
        if (item) {
          const text = formatFollowUp(item).slice(0, 60);
          await this.deps.onNudge({ text, kind: "followup", speak: true });
          st.pendingFollowUps = st.pendingFollowUps.slice(1);
          this.applySpokenOutcome(st, now, text);
          this.deps.hub.store.writeProactive(st);
          this.log("followup: " + text);
          return "speak";
        }
      }

      // Stage 3: presence-aware gentle reminders (only when presence confirmed)
      if (this.deps.config.proactivePresenceEnabled && present === true) {
        const reminder = pickPresenceReminder(now);
        if (reminder) {
          const text = reminder.slice(0, 60);
          await this.deps.onNudge({ text, kind: "presence", speak: true });
          this.applySpokenOutcome(st, now, text);
          this.deps.hub.store.writeProactive(st);
          this.log("presence: " + text);
          return "speak";
        }
      }

      // LLM fallback — must not invent follow-ups; prompt says skip by default
      const recentDaily = this.deps.hub.store
        .listDailyDates()
        .slice(-2)
        .map((d) => this.deps.hub.store.readDaily(d))
        .join("\n");

      const userPrompt = [
        "现在: " + now.toISOString() + " 本地日=" + todayLocal(now),
        "ignoredStreak: " + st.ignoredStreak,
        "pending: []",
        "说明: pending 已空，禁止编造待跟进事项；没有自然切入点就 skip。",
        "近期记忆:\n" + recentDaily.slice(0, 2000)
      ].join("\n\n");

      const result = await this.deps.llm.complete(PROACTIVE_SYSTEM, userPrompt);
      if (!result.ok) {
        this.log("tick llm fail: " + (result.error ?? ""));
        return "skip";
      }
      const parsed = extractJsonObject(result.text) as { action?: string; text?: string } | null;
      if (!parsed || parsed.action !== "speak" || !String(parsed.text ?? "").trim()) {
        return "skip";
      }

      const text = String(parsed.text).trim().slice(0, 60);
      await this.deps.onNudge({ text, kind: "proactive", speak: true });
      this.applySpokenOutcome(st, now, text);
      this.deps.hub.store.writeProactive(st);
      this.log("nudge: " + text);
      return "speak";
    } catch (err) {
      this.log("tick error: " + String(err));
      return "skip";
    } finally {
      this.proactiveTicking = false;
    }
  }

  private applySpokenOutcome(st: ProactiveState, now: Date, text: string): void {
    st.lastNudgeAt = now.toISOString();
    st.history.push({ at: st.lastNudgeAt, text, outcome: "spoken" });
    st.ignoredStreak += 1;
    const baseCd = this.deps.config.proactiveCooldownMs;
    const cd = st.ignoredStreak >= 2 ? baseCd * 3 : baseCd;
    st.cooldownUntil = new Date(now.getTime() + cd).toISOString();
  }
}

export function inQuietHours(now: Date, startHour: number, endHour: number): boolean {
  const h = now.getHours();
  if (startHour === endHour) return false;
  if (startHour < endHour) {
    return h >= startHour && h < endHour;
  }
  return h >= startHour || h < endHour;
}

export function formatFollowUp(item: string): string {
  const cleaned = item.replace(/^[-*\d\.\)\s]+/, "").trim();
  return "对了，你之前说起过：" + cleaned + "，后来怎么样了？";
}

export function pickPresenceReminder(now: Date): string | null {
  const h = now.getHours();
  if (h >= 21 && h < 23) {
    return "夜深了，要不要站起来活动一下再休息？";
  }
  if (h >= 10 && h < 21) {
    return "坐了挺久了，起来喝口水、伸个懒腰吧～";
  }
  return null;
}
