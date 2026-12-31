import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { GatewayToDeviceMessage } from "../protocol/types.js";
import {
  AudioFrameKind,
  DOWNLINK_FRAME_BYTES,
  chunkPcmFrames,
  encodeAudioFrame,
  hashResponseId
} from "../protocol/audio-frame.js";
import type { StructuredPresence } from "../proactive/sensors/index.js";

export type AnnounceMode = "off" | "results" | "auto";
export type AnnounceSource = "heartbeat" | "vision" | "worker";
export type AnnounceUrgency = "low" | "normal" | "high";

export const ANNOUNCE_MAX_AUDIO_MS = 12_000;
export const ANNOUNCE_SYNTH_TIMEOUT_MS = 10_000;
export const ANNOUNCE_KWS_TAIL_MS = 1500;
export const WORKER_ANNOUNCE_TTL_MS = 30 * 60_000;
/** Default proactive spoken cooldown: 5 minutes (override with SOMAX_ANNOUNCE_COOLDOWN_MS). */
export const HEARTBEAT_SPEAK_COOLDOWN_MS = 5 * 60_000;
/** Default proactive spoken daily cap (override with SOMAX_ANNOUNCE_DAILY_CAP). */
export const HEARTBEAT_SPEAK_DAILY_MAX = 24;
export const ANNOUNCE_POST_CALL_MS = 10 * 60_000;

export interface AnnounceGates {
  deviceConnected: boolean;
  devicePaired: boolean;
  dnd: boolean;
  inCall: boolean;
  speakerEnabled: boolean;
}

export interface AnnounceRequest {
  source: AnnounceSource;
  text: string;
  /** Deduplication key, e.g. worker task id. */
  key?: string;
  speak: boolean;
  reason?: string;
  urgency?: AnnounceUrgency;
  /**
   * Called at most once when the line is actually delivered: spoken aloud (spoken=true)
   * or shown as an unblocked on-screen bubble (spoken=false, e.g. the model chose silence
   * or synthesis failed). Never called when the line was dropped by DND, a call, cooldown,
   * quiet hours, mode, presence or any other block.
   */
  onDelivered?: (spoken: boolean) => void;
}

export interface AnnounceDecisionLog {
  id: string;
  at: string;
  source: AnnounceSource;
  decision: "speak" | "screen";
  reason: string;
  urgency: AnnounceUrgency;
  audioMs: number;
  outcome: "played" | "fallback" | "cancelled" | "deferred";
}

export interface AnnouncerDeps {
  mode: AnnounceMode;
  statePath?: string;
  synthesize: (text: string, signal: AbortSignal) => Promise<{ pcm24k: Buffer }>;
  getGates: () => AnnounceGates;
  getPresence: () => Promise<StructuredPresence>;
  sendJson: (msg: GatewayToDeviceMessage) => void;
  sendBinary: (frame: Buffer) => void;
  nextDownlinkSeq: () => number;
  onPlaybackStart?: (durationMs: number) => void;
  onPlaybackCancel?: () => void;
  quietHours?: (now: Date) => boolean;
  /** Proactive (heartbeat/vision) spoken cooldown. Default 5 minutes. */
  proactiveCooldownMs?: number;
  /** Proactive (heartbeat/vision) daily spoken cap. Default 24. */
  proactiveDailyCap?: number;
  log?: (msg: string) => void;
  now?: () => Date;
  synthTimeoutMs?: number;
  pollMs?: number;
}

interface Item extends AnnounceRequest {
  id: string;
  createdAt: number;
  displayed: boolean;
  deferredLogged: boolean;
  abort?: AbortController;
  audioSent: boolean;
  hash: number;
  audioMs: number;
  playbackTimer?: NodeJS.Timeout;
  settled?: boolean;
}

/** Fallback reasons where the bubble was still a genuine delivery of the line. */
const DELIVERED_FALLBACK_REASONS = new Set(["llm_silent"]);

function isDeliveredFallback(reason: string): boolean {
  return DELIVERED_FALLBACK_REASONS.has(reason) || reason.startsWith("synthesis_") || reason === "audio_too_long" || reason === "send_failed";
}

interface Persisted {
  day: string;
  heartbeatCount: number;
  lastHeartbeatSpokenAt: number | null;
  lastSpokenAt: number | null;
  lastCallEndedAt: number | null;
}

function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

/** Heartbeat and vision-watch lines are casual proactive remarks sharing the same limits. */
export function isProactiveSource(source: AnnounceSource): boolean {
  return source === "heartbeat" || source === "vision";
}

export function containsWakeWord(text: string): boolean {
  return /soma|索玛|索马|嗦嘛/i.test(text);
}

export function isAnnounceQuietTime(now: Date): boolean {
  const h = now.getHours();
  return h >= 23 || h < 7;
}

/** One serialized queue of one-shot announcements. Never opens a conversation. */
export class Announcer {
  private readonly deps: AnnouncerDeps;
  private queue: Item[] = [];
  private active: Item | null = null;
  private state: Persisted;
  private lastDecision: AnnounceDecisionLog | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private pumping = false;
  private pumpAgain = false;
  private stopped = false;
  private readonly usedHashes = new Set<number>();

  constructor(deps: AnnouncerDeps) {
    this.deps = deps;
    this.state = this.load();
  }

  get mode(): AnnounceMode {
    return this.deps.mode;
  }

  /** Live mode change (device Settings > 音频 > 主动开口). */
  setMode(mode: AnnounceMode): void {
    if (this.deps.mode === mode) return;
    this.deps.mode = mode;
    this.deps.log?.("[announce] mode=" + mode);
    if (mode === "off") {
      this.cancelCurrent("mode_off");
      for (const q of [...this.queue]) {
        this.queue = this.queue.filter((i) => i !== q);
        this.fallback(q, "mode_off");
      }
    } else if (mode === "results") {
      if (this.active && isProactiveSource(this.active.source)) this.cancelActive("mode_results_only", false);
      for (const q of [...this.queue]) {
        if (isProactiveSource(q.source)) {
          this.queue = this.queue.filter((i) => i !== q);
          this.fallback(q, "mode_results_only");
        }
      }
    }
    this.ensurePoll();
    void this.pump();
  }

  get busy(): boolean {
    return this.active !== null;
  }

  private get proactiveCooldownMs(): number {
    return this.deps.proactiveCooldownMs ?? HEARTBEAT_SPEAK_COOLDOWN_MS;
  }

  private get proactiveDailyCap(): number {
    return this.deps.proactiveDailyCap ?? HEARTBEAT_SPEAK_DAILY_MAX;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private load(): Persisted {
    const empty: Persisted = {
      day: localDay(this.now()),
      heartbeatCount: 0,
      lastHeartbeatSpokenAt: null,
      lastSpokenAt: null,
      lastCallEndedAt: null
    };
    if (!this.deps.statePath) return empty;
    try {
      const raw = JSON.parse(fs.readFileSync(this.deps.statePath, "utf8")) as Partial<Persisted>;
      const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
      return {
        day: typeof raw.day === "string" ? raw.day : empty.day,
        heartbeatCount: Math.max(0, num(raw.heartbeatCount) ?? 0),
        lastHeartbeatSpokenAt: num(raw.lastHeartbeatSpokenAt),
        lastSpokenAt: num(raw.lastSpokenAt),
        lastCallEndedAt: num(raw.lastCallEndedAt)
      };
    } catch {
      return empty;
    }
  }

  private save(): void {
    if (!this.deps.statePath) return;
    try {
      const p = this.deps.statePath;
      fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
      const tmp = p + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, p);
    } catch (err) {
      this.deps.log?.("[announce] failed to persist state: " + String(err));
    }
  }

  private rollDay(): void {
    const day = localDay(this.now());
    if (this.state.day !== day) {
      this.state.day = day;
      this.state.heartbeatCount = 0;
      this.save();
    }
  }

  noteCallEnded(): void {
    this.state.lastCallEndedAt = this.now().getTime();
    this.save();
  }

  /** Synchronous hard guardrails. Returns null when speaking is allowed. */
  blockReason(source: AnnounceSource, exclude?: Item | null): string | null {
    const mode = this.deps.mode;
    if (this.stopped) return "stopped";
    if (mode === "off") return "mode_off";
    if (isProactiveSource(source) && mode !== "auto") return "mode_results_only";
    const g = this.deps.getGates();
    if (!g.deviceConnected) return "disconnected";
    if (!g.devicePaired) return "unpaired";
    if (g.dnd) return "dnd";
    if (g.inCall) return "in_call";
    if (!g.speakerEnabled) return "speaker_muted";
    if (this.active && this.active !== exclude) return "announcement_active";
    const now = this.now();
    const inQuiet = this.deps.quietHours ? this.deps.quietHours(now) : isAnnounceQuietTime(now);
    if (inQuiet) return "quiet_hours";
    if (isProactiveSource(source)) {
      this.rollDay();
      const t = now.getTime();
      if (this.state.lastCallEndedAt !== null && t - this.state.lastCallEndedAt < ANNOUNCE_POST_CALL_MS) {
        return "post_call_quiet";
      }
      if (
        this.state.lastHeartbeatSpokenAt !== null &&
        t - this.state.lastHeartbeatSpokenAt < this.proactiveCooldownMs
      ) {
        return "spoken_cooldown";
      }
      if (this.state.heartbeatCount >= this.proactiveDailyCap) return "daily_limit";
    }
    return null;
  }

  context(): { lastSpokenAt: number | null; heartbeatSpokenToday: number; blockReason: string | null } {
    this.rollDay();
    return {
      lastSpokenAt: this.state.lastSpokenAt,
      heartbeatSpokenToday: this.state.heartbeatCount,
      blockReason: this.blockReason("heartbeat")
    };
  }

  hasPending(key: string): boolean {
    return this.active?.key === key || this.queue.some((i) => i.key === key);
  }

  /** Merge a following worker result into a permission notice for the same task. */
  updatePending(key: string, text: string): boolean {
    const item = this.queue.find((i) => i.key === key);
    if (item) {
      item.text = text;
      return true;
    }
    return this.active?.key === key;
  }

  submit(req: AnnounceRequest): string {
    const text = req.text.trim();
    let id = "";
    let hash = 0;
    do {
      id = "ann_" + crypto.randomBytes(8).toString("hex");
      hash = hashResponseId(id);
    } while (hash === 0 || this.usedHashes.has(hash));
    this.usedHashes.add(hash);

    const item: Item = {
      ...req,
      text,
      id,
      urgency: req.urgency ?? "normal",
      createdAt: this.now().getTime(),
      displayed: req.source === "worker",
      deferredLogged: false,
      audioSent: false,
      hash,
      audioMs: 0
    };
    if (!text) return id;

    if (!req.speak) {
      this.fallback(item, req.reason || "llm_silent");
      return id;
    }
    if (containsWakeWord(text) && isProactiveSource(req.source)) {
      this.fallback(item, "contains_wake_word");
      return id;
    }

    const blocked = this.blockReason(item.source);
    if (isProactiveSource(item.source)) {
      if (blocked) {
        this.fallback(item, blocked);
        return id;
      }
      if (this.queue.some((q) => q.source === "worker")) {
        // A worker result has priority; keep the casual thought visual.
        this.fallback(item, "worker_priority");
        return id;
      }
    } else {
      if (blocked === "mode_off" || blocked === "stopped") {
        this.fallback(item, blocked);
        return id;
      }
      // A worker result preempts a heartbeat announcement that has not started playing.
      const a = this.active;
      if (a && isProactiveSource(a.source) && !a.audioSent) {
        this.cancelActive("worker_priority", false);
      }
    }

    this.queue.push(item);
    this.ensurePoll();
    void this.pump();
    return id;
  }

  /** Cancel the current announcement. Used before a real conversation starts. */
  cancelForCall(): void {
    const a = this.active;
    if (a) {
      if (a.source === "worker" && !a.audioSent) {
        // Not spoken yet: keep the requested result for later.
        a.abort?.abort();
        this.active = null;
        a.abort = undefined;
        this.queue.unshift(a);
        this.defer(a, "in_call");
      } else {
        this.cancelActive("call_started", true);
      }
    }
    for (const q of [...this.queue]) {
      if (isProactiveSource(q.source)) {
        this.queue = this.queue.filter((i) => i !== q);
        this.fallback(q, "in_call");
      }
    }
    this.ensurePoll();
  }

  /** Stop an announcement when the device disconnects or the user enables DND. */
  cancelCurrent(reason: string): void {
    if (this.active) {
      const a = this.active;
      if (a.source === "worker" && !a.audioSent) {
        a.abort?.abort();
        this.active = null;
        a.abort = undefined;
        this.queue.unshift(a);
        this.defer(a, reason);
      } else {
        this.cancelActive(reason, true);
      }
    }
    this.ensurePoll();
  }

  stop(): void {
    this.stopped = true;
    if (this.active) this.cancelActive("stopped", false);
    this.queue = [];
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  health(): {
    mode: AnnounceMode;
    active: boolean;
    queued: number;
    dailySpokenCount: number;
    lastSpokenAt: string | null;
    lastDecision: AnnounceDecisionLog | null;
  } {
    this.rollDay();
    return {
      mode: this.deps.mode,
      active: this.active !== null,
      queued: this.queue.length,
      dailySpokenCount: this.state.heartbeatCount,
      lastSpokenAt: this.state.lastSpokenAt ? new Date(this.state.lastSpokenAt).toISOString() : null,
      lastDecision: this.lastDecision
    };
  }

  private record(item: Item, decision: "speak" | "screen", reason: string, outcome: AnnounceDecisionLog["outcome"]): void {
    const entry: AnnounceDecisionLog = {
      id: item.id,
      at: this.now().toISOString(),
      source: item.source,
      decision,
      reason,
      urgency: item.urgency ?? "normal",
      audioMs: item.audioMs,
      outcome
    };
    this.lastDecision = entry;
    const safeReason = reason.replace(/\s+/g, "_").slice(0, 80);
    this.deps.log?.(
      `[announce] id=${entry.id} source=${entry.source} decision=${entry.decision} reason=${safeReason} urgency=${entry.urgency} audioMs=${entry.audioMs} outcome=${entry.outcome}`
    );
  }

  private defer(item: Item, reason: string): void {
    if (item.deferredLogged) return;
    item.deferredLogged = true;
    this.record(item, "screen", reason, "deferred");
  }

  /** Returns true when the bubble was actually sent to the board. */
  private show(item: Item): boolean {
    if (item.displayed) return false;
    item.displayed = true;
    const g = this.deps.getGates();
    if (!g.deviceConnected || !g.devicePaired || g.dnd || g.inCall) return false;
    this.deps.sendJson({ type: "ui.notice", code: "visual", message: item.text });
    return true;
  }

  private settle(item: Item, delivered: boolean, spoken: boolean): void {
    if (item.settled) return;
    item.settled = true;
    if (!delivered || !item.onDelivered) return;
    try {
      item.onDelivered(spoken);
    } catch (err) {
      this.deps.log?.("[announce] onDelivered error (ignored): " + String(err));
    }
  }

  private fallback(item: Item, reason: string): void {
    if (this.active === item) this.active = null;
    const shown = this.show(item);
    this.record(item, "screen", reason, "fallback");
    this.settle(item, shown && isDeliveredFallback(reason), false);
  }

  private cancelActive(reason: string, redisplay: boolean): void {
    const a = this.active;
    if (!a) return;
    this.active = null;
    a.abort?.abort();
    if (a.playbackTimer) clearTimeout(a.playbackTimer);
    if (a.audioSent) {
      this.deps.sendJson({
        type: "audio.flush",
        response_id: a.id,
        response_id_hash: a.hash,
        reason
      });
      this.deps.onPlaybackCancel?.();
    } else if (redisplay || isProactiveSource(a.source)) {
      this.show(a);
    }
    this.record(a, a.audioSent ? "speak" : "screen", reason, "cancelled");
    // Spoken audio already settled as delivered; anything cancelled before audio is dropped.
    this.settle(a, false, false);
  }

  private ensurePoll(): void {
    if (this.stopped) return;
    if (this.queue.length === 0) {
      if (this.pollTimer) clearInterval(this.pollTimer);
      this.pollTimer = null;
      return;
    }
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => void this.pump(), this.deps.pollMs ?? 5000);
      this.pollTimer.unref?.();
    }
  }

  private expire(): void {
    const t = this.now().getTime();
    for (const item of [...this.queue]) {
      const ttl = item.source === "worker" ? WORKER_ANNOUNCE_TTL_MS : 60_000;
      if (t - item.createdAt >= ttl) {
        this.queue = this.queue.filter((i) => i !== item);
        this.fallback(item, "expired");
      }
    }
  }

  /** Try to start the next eligible announcement. Safe to call repeatedly. */
  async pump(): Promise<void> {
    if (this.stopped) return;
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.pumpAgain = false;
        this.expire();
        if (this.active || this.queue.length === 0) break;

        const ordered = [
          ...this.queue.filter((i) => i.source === "worker"),
          ...this.queue.filter((i) => isProactiveSource(i.source))
        ];
        let presence: StructuredPresence | null = null;
        for (const item of ordered) {
          if (!this.queue.includes(item)) continue;
          let blocked = this.blockReason(item.source);
          if (!blocked) {
            if (!presence) {
              try {
                presence = await this.deps.getPresence();
              } catch {
                presence = { verdict: "unknown", macIdleSeconds: null, csi: null, summary: "" };
              }
            }
            if (this.stopped) return;
            if (!this.queue.includes(item)) continue;
            blocked = this.blockReason(item.source);
            if (!blocked && presence.verdict !== "present") blocked = "presence_" + presence.verdict;
          }
          if (blocked) {
            if (item.source === "worker" && blocked !== "mode_off") {
              this.defer(item, blocked);
            } else {
              this.queue = this.queue.filter((i) => i !== item);
              this.fallback(item, blocked);
            }
            continue;
          }
          this.queue = this.queue.filter((i) => i !== item);
          this.active = item;
          void this.run(item);
          break;
        }
      } while (this.pumpAgain && !this.active);
    } finally {
      this.pumping = false;
      this.ensurePoll();
    }
  }

  private async synthesize(item: Item, signal: AbortSignal): Promise<Buffer> {
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        this.deps.synthesize(item.text, signal).then((r) => r.pcm24k),
        new Promise<Buffer>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("synthesis_timeout"));
            item.abort?.abort();
          }, this.deps.synthTimeoutMs ?? ANNOUNCE_SYNTH_TIMEOUT_MS);
          onAbort = () => reject(new Error("synthesis_cancelled"));
          signal.addEventListener("abort", onAbort, { once: true });
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  private async run(item: Item): Promise<void> {
    const abort = new AbortController();
    item.abort = abort;
    let pcm: Buffer;
    try {
      pcm = await this.synthesize(item, abort.signal);
    } catch (err) {
      if (this.active !== item) return;
      const msg = err instanceof Error ? err.message : "synthesis_failed";
      this.fallback(item, /^synthesis_[a-z_]+(:[A-Za-z0-9_.-]+)?$/.test(msg) ? msg : "synthesis_failed");
      void this.pump();
      return;
    }
    if (this.active !== item || abort.signal.aborted) return;

    if (!pcm || pcm.length < 2) {
      this.fallback(item, "synthesis_no_audio");
      void this.pump();
      return;
    }
    pcm = pcm.subarray(0, pcm.length - (pcm.length % 2));
    const audioMs = Math.round(pcm.length / 48);
    if (audioMs > ANNOUNCE_MAX_AUDIO_MS) {
      this.fallback(item, "audio_too_long");
      void this.pump();
      return;
    }

    // Recheck everything after the network delay.
    let presence: StructuredPresence | null = null;
    try {
      presence = await this.deps.getPresence();
    } catch {
      presence = null;
    }
    if (this.active !== item || abort.signal.aborted) return;
    let blocked = this.blockReason(item.source, item);
    if (!blocked && presence?.verdict !== "present") blocked = "presence_" + (presence?.verdict ?? "unknown");
    if (!blocked && item.source === "worker" && this.now().getTime() - item.createdAt >= WORKER_ANNOUNCE_TTL_MS) {
      blocked = "expired";
    }
    if (blocked) {
      if (item.source === "worker" && blocked !== "expired" && blocked !== "mode_off") {
        this.active = null;
        item.abort = undefined;
        this.queue.unshift(item);
        this.defer(item, blocked);
      } else {
        this.fallback(item, blocked);
      }
      this.ensurePoll();
      void this.pump();
      return;
    }

    try {
      // Gate wake detection before the first audible frame.
      this.deps.onPlaybackStart?.(audioMs);
      if (isProactiveSource(item.source)) {
        item.displayed = true;
        this.deps.sendJson({ type: "ui.notice", code: "visual", message: item.text });
      } else {
        this.deps.sendJson({
          type: "ui.assistant_caption",
          response_id: item.id,
          delta: item.text,
          done: true,
          kind: "result"
        });
      }
      item.audioSent = true;
      item.audioMs = audioMs;
      for (const chunk of chunkPcmFrames(pcm, DOWNLINK_FRAME_BYTES)) {
        this.deps.sendBinary(
          encodeAudioFrame({
            kind: AudioFrameKind.Downlink,
            seq: this.deps.nextDownlinkSeq(),
            responseIdHash: item.hash,
            payload: chunk
          })
        );
      }
    } catch {
      if (item.audioSent) {
        this.cancelActive("send_failed", false);
      } else {
        this.fallback(item, "send_failed");
      }
      void this.pump();
      return;
    }

    const t = this.now().getTime();
    this.state.lastSpokenAt = t;
    if (isProactiveSource(item.source)) {
      this.rollDay();
      this.state.lastHeartbeatSpokenAt = t;
      this.state.heartbeatCount += 1;
    }
    this.save();
    this.record(item, "speak", item.reason || "ok", "played");
    this.settle(item, true, true);

    item.playbackTimer = setTimeout(() => {
      if (this.active === item) this.active = null;
      void this.pump();
    }, audioMs);
    item.playbackTimer.unref?.();
  }
}
