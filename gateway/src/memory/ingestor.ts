import crypto from "node:crypto";
import { MemoryLlm, extractJsonObject } from "./llm.js";
import { EXTRACTION_SYSTEM } from "./prompts.js";
import {
  MemoryStore,
  applyTopicMutation,
  todayLocal
} from "./store.js";
import type { ExtractedChange, MemoryEventKind, MemoryRawEvent } from "./types.js";

export interface MemoryIngestorOptions {
  store: MemoryStore;
  llm: MemoryLlm;
  /** Silence after last event before auto-extract (ms). Default 90000. */
  silenceMs?: number;
  /** Backoff delays for retrying a failed extraction (ms). Default 30s, 2m, 5m, 15m, 30m. */
  retryDelaysMs?: number[];
  /** Delay before processing leftover pending events found at startup (ms). Default 5000. */
  startupDelayMs?: number;
  log?: (msg: string) => void;
}

const DEFAULT_RETRY_DELAYS_MS = [30_000, 120_000, 300_000, 900_000, 1_800_000];
const EXPLICIT_RE = /记住|忘掉|别记|不要记/;

/**
 * Multi-source event collector. Never blocks the voice path.
 * After call end or silence, asynchronously extracts memories via lightweight LLM.
 */
export class MemoryIngestor {
  private readonly store: MemoryStore;
  private readonly llm: MemoryLlm;
  private readonly silenceMs: number;
  private readonly log: (msg: string) => void;
  private silenceTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private readonly retryDelaysMs: number[];
  private readonly startupDelayMs: number;
  private retryAttempt = 0;
  private extracting = false;
  /** Set when an extraction is requested while one is already running; rerun afterwards. */
  private rerunRequested = false;
  private rerunExplicit = false;
  private stopped = false;
  private currentCallId: string | null = null;
  lastExtractionAt: string | null = null;
  lastExtractionOk: boolean | null = null;

  constructor(opts: MemoryIngestorOptions) {
    this.store = opts.store;
    this.llm = opts.llm;
    this.silenceMs = opts.silenceMs ?? 90_000;
    this.retryDelaysMs =
      opts.retryDelaysMs && opts.retryDelaysMs.length > 0 ? opts.retryDelaysMs : DEFAULT_RETRY_DELAYS_MS;
    this.startupDelayMs = opts.startupDelayMs ?? 5_000;
    this.log = opts.log ?? ((m) => console.log("[memory] " + m));
  }

  /** Process raw events left pending by a previous run (e.g. LLM was unavailable). Non-blocking. */
  start(): void {
    this.stopped = false;
    let pending = 0;
    try {
      pending = this.store.readRawEvents({ onlyPending: true }).length;
    } catch {
      pending = 0;
    }
    if (pending > 0) {
      this.log("startup: " + pending + " pending inbox event(s), scheduling extraction");
      this.scheduleExtract(this.startupDelayMs);
    }
  }

  beginCall(callId?: string): void {
    this.currentCallId = callId ?? "call_" + Date.now().toString(36);
  }

  endCall(): void {
    this.scheduleExtract(500);
  }

  recordVoiceTurn(role: "user" | "assistant", text: string): void {
    const t = text.trim();
    if (!t) return;
    this.pushEvent("voice_turn", t, role);
    // Fast-path explicit remember/forget without waiting for silence
    if (role === "user" && EXPLICIT_RE.test(t)) {
      // If an extraction is already running, extractNow queues a rerun after it finishes.
      void this.extractNow({ force: true, preferExplicit: true });
    } else {
      this.scheduleExtract(this.silenceMs);
    }
  }

  recordWorkerResult(taskId: string, summary: string): void {
    const t = summary.trim();
    if (!t) return;
    this.pushEvent("worker_result", t, "system", { taskId });
    this.scheduleExtract(this.silenceMs);
  }

  recordVisionEvent(description: string): void {
    const t = description.trim();
    if (!t) return;
    this.pushEvent("vision_event", t, "system");
    this.scheduleExtract(this.silenceMs);
  }

  private pushEvent(
    kind: MemoryEventKind,
    text: string,
    role?: "user" | "assistant" | "system",
    meta?: Record<string, string>
  ): void {
    const ev: MemoryRawEvent = {
      id: "ev_" + crypto.randomBytes(6).toString("hex"),
      ts: new Date().toISOString(),
      kind,
      callId: this.currentCallId ?? undefined,
      role,
      text,
      meta
    };
    this.store.appendRawEvent(ev);
  }

  private scheduleExtract(delayMs: number): void {
    if (this.stopped) return;
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      this.silenceTimer = null;
      void this.extractNow();
    }, delayMs);
    this.silenceTimer.unref?.();
  }

  /** Bounded backoff retry after a failed extraction, while pending events remain. */
  private scheduleRetry(): void {
    if (this.stopped) return;
    if (this.retryAttempt >= this.retryDelaysMs.length) {
      this.log("extract retry limit reached (" + this.retryAttempt + "); pending events kept for next event, call end, or restart");
      return;
    }
    const delay = this.retryDelaysMs[this.retryAttempt]!;
    this.retryAttempt += 1;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.extractNow();
    }, delay);
    this.retryTimer.unref?.();
    this.log("extract retry #" + this.retryAttempt + " in " + delay + "ms");
  }

  private clearRetry(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /**
   * Extract pending events. If an extraction is already running, a follow-up run is
   * queued so events that arrived meanwhile (e.g. explicit 记住/忘掉) are not deferred.
   * force: a manual/explicit request also resets the retry backoff budget.
   * preferExplicit: tell the memory LLM that explicit remember/forget commands must be applied.
   */
  async extractNow(opts?: { force?: boolean; preferExplicit?: boolean }): Promise<boolean> {
    if (opts?.force) {
      this.retryAttempt = 0;
    }
    if (this.extracting) {
      this.rerunRequested = true;
      if (opts?.preferExplicit) this.rerunExplicit = true;
      return false;
    }
    this.clearRetry();
    await this.store.flush();
    const pending = this.store.readRawEvents({ onlyPending: true });
    if (pending.length === 0) return false;
    this.extracting = true;
    let failed = false;
    let succeeded = false;
    const preferExplicit =
      Boolean(opts?.preferExplicit) ||
      pending.some((e) => e.role === "user" && EXPLICIT_RE.test(e.text));
    try {
      const day = todayLocal();
      const transcript = pending
        .map((e) => {
          const who = e.role === "user" ? "用户" : e.role === "assistant" ? "Soma" : e.kind;
          return "[" + e.ts + "] " + who + ": " + e.text;
        })
        .join("\n");

      const topicsSnap = this.store
        .listTopicNames()
        .map((n) => "### " + n + "\n" + this.store.readTopicRaw(n))
        .join("\n\n");

      const userPrompt = [
        "日期: " + day,
        "现有画像:\n" + this.store.readProfile(),
        "现有主题:\n" + topicsSnap.slice(0, 4000),
        "待处理事件:\n" + transcript.slice(0, 8000)
      ].join("\n\n") +
      (preferExplicit
        ? "\n\n注意：待处理事件中包含用户明确的「记住/忘掉」指令，必须按指令写入或归档对应事实，不得忽略。"
        : "");

      const result = await this.llm.complete(EXTRACTION_SYSTEM, userPrompt);
      this.lastExtractionAt = new Date().toISOString();
      if (!result.ok) {
        this.lastExtractionOk = false;
        failed = true;
        this.log("extract deferred (llm unavailable): " + (result.error ?? "unknown"));
        // Keep raw events for retry
        return false;
      }

      const parsed = extractJsonObject(result.text) as ExtractedChange | null;
      if (!parsed || typeof parsed !== "object") {
        this.lastExtractionOk = false;
        failed = true;
        this.log("extract parse failed");
        return false;
      }

      this.applyChange(day, parsed);
      // Only the events included in this successful extraction are marked processed.
      // Events appended while the LLM was running stay pending for the follow-up run.
      const ids = new Set(pending.map((e) => e.id));
      this.store.markEventsProcessed(ids, this.lastExtractionAt);
      this.store.writeMeta({ lastExtractionAt: this.lastExtractionAt, lastExtractionOk: true });
      this.lastExtractionOk = true;
      this.retryAttempt = 0;
      succeeded = true;
      this.log("extract ok daily=" + (parsed.dailyPoints?.length ?? 0));
      return true;
    } catch (err) {
      this.lastExtractionOk = false;
      failed = true;
      this.log("extract error: " + String(err));
      return false;
    } finally {
      this.extracting = false;
      const rerun = this.rerunRequested;
      const rerunExplicit = this.rerunExplicit;
      this.rerunRequested = false;
      this.rerunExplicit = false;
      if (!this.stopped) {
        let leftover = 0;
        try {
          leftover = this.store.readRawEvents({ onlyPending: true }).length;
        } catch {
          leftover = 0;
        }
        if (failed) {
          this.scheduleRetry();
        } else if (leftover > 0 && (rerun || succeeded)) {
          // Events arrived during this run (possibly an explicit remember/forget): process soon.
          this.scheduleExtract(rerun ? 50 : Math.min(this.silenceMs, 5_000));
          if (rerunExplicit) this.log("explicit remember/forget queued during extraction; rerunning");
        }
      }
    }
  }

  /** Apply structured change without LLM (tests / offline heuristics). */
  applyChange(day: string, change: ExtractedChange): void {
    if (change.dailyPoints?.length) this.store.appendDaily(day, change.dailyPoints.slice(0, 3));

    const topicNames = new Set([
      ...Object.keys(change.topicUpdates ?? {}),
      ...Object.keys(change.topicForget ?? {})
    ]);
    for (const name of topicNames) {
      const doc = this.store.parseTopic(name);
      const next = applyTopicMutation(
        doc,
        change.topicUpdates?.[name] ?? [],
        change.topicForget?.[name] ?? [],
        day
      );
      this.store.writeTopic(next);
    }

    if (typeof change.profilePatch === "string" && change.profilePatch.trim()) {
      this.store.writeProfile(change.profilePatch);
    }

    if (change.proactiveFollowUps?.length) {
      const st = this.store.readProactive();
      for (const f of change.proactiveFollowUps) {
        if (!st.pendingFollowUps.includes(f)) st.pendingFollowUps.push(f);
      }
      this.store.writeProactive(st);
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    this.clearRetry();
  }
}
