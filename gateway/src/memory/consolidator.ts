import { MemoryLlm, extractJsonObject } from "./llm.js";
import { CONSOLIDATION_SYSTEM } from "./prompts.js";
import { MemoryStore, sanitizeTopicName, todayLocal } from "./store.js";
import type { TopicBullet, TopicDoc } from "./types.js";

export interface MemoryConsolidatorOptions {
  store: MemoryStore;
  llm: MemoryLlm;
  /** Local hour for nightly run (default 3). */
  hour?: number;
  minute?: number;
  log?: (msg: string) => void;
}

/** Nightly review: merge daily into topics, archive conflicts to History, compress profile. */
export class MemoryConsolidator {
  private readonly store: MemoryStore;
  private readonly llm: MemoryLlm;
  private readonly hour: number;
  private readonly minute: number;
  private readonly log: (msg: string) => void;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  lastConsolidationAt: string | null = null;

  constructor(opts: MemoryConsolidatorOptions) {
    this.store = opts.store;
    this.llm = opts.llm;
    this.hour = opts.hour ?? 3;
    this.minute = opts.minute ?? 30;
    this.log = opts.log ?? ((m) => console.log("[memory] " + m));
    const meta = this.store.readMeta();
    if (typeof meta.lastConsolidationAt === "string") {
      this.lastConsolidationAt = meta.lastConsolidationAt;
    }
  }

  start(): void {
    this.scheduleNext();
    // On startup, run if >24h since last
    const last = this.lastConsolidationAt ? Date.parse(this.lastConsolidationAt) : 0;
    if (!last || Date.now() - last > 24 * 3600 * 1000) {
      void this.runNow("startup");
    }
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleNext(): void {
    if (this.timer) clearTimeout(this.timer);
    const delay = msUntilLocalTime(this.hour, this.minute);
    this.timer = setTimeout(() => {
      void this.runNow("nightly").finally(() => this.scheduleNext());
    }, delay);
  }

  async runNow(reason = "manual"): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    try {
      this.log("consolidate start reason=" + reason);
      const days = this.store.listDailyDates().slice(-3);
      if (this.store.isSeedOnly()) {
        this.log("consolidate skip: only seed placeholders, nothing to consolidate");
        return false;
      }

      const dailyBlob = days
        .map((d) => this.store.readDaily(d))
        .join("\n\n");
      const topicsBlob = this.store
        .listTopicNames()
        .map((n) => "### " + n + "\n" + this.store.readTopicRaw(n))
        .join("\n\n");
      const proactive = this.store.readProactive();

      const userPrompt = [
        "今日: " + todayLocal(),
        "画像:\n" + this.store.readProfile(),
        "主题:\n" + topicsBlob.slice(0, 6000),
        "近三日 daily:\n" + dailyBlob.slice(0, 6000),
        "待跟进: " + JSON.stringify(proactive.pendingFollowUps)
      ].join("\n\n");

      const result = await this.llm.complete(CONSOLIDATION_SYSTEM, userPrompt);
      if (!result.ok) {
        this.log("consolidate deferred: " + (result.error ?? "llm fail"));
        return false;
      }

      const parsed = extractJsonObject(result.text) as {
        profile?: string;
        topics?: Record<string, { active?: string[]; history?: string[] }>;
        proactiveFollowUps?: string[];
      } | null;

      if (!parsed) {
        this.log("consolidate parse failed");
        return false;
      }

      if (typeof parsed.profile === "string" && parsed.profile.trim()) {
        this.store.writeProfile(parsed.profile);
      }

      const day = todayLocal();
      if (parsed.topics && typeof parsed.topics === "object") {
        for (const [rawName, body] of Object.entries(parsed.topics)) {
          if (!body || typeof body !== "object") continue;
          const name = sanitizeTopicName(rawName);
          const prev = this.store.parseTopic(name);
          const doc = mergeConsolidatedTopic(name, prev, body, day);
          this.store.writeTopic(doc);
        }
      }

      if (Array.isArray(parsed.proactiveFollowUps)) {
        const st = this.store.readProactive();
        st.pendingFollowUps = parsed.proactiveFollowUps.map(String).filter(Boolean);
        this.store.writeProactive(st);
      }

      this.lastConsolidationAt = new Date().toISOString();
      this.store.writeMeta({ lastConsolidationAt: this.lastConsolidationAt });
      this.log("consolidate ok");
      return true;
    } catch (err) {
      this.log("consolidate error: " + String(err));
      return false;
    } finally {
      this.running = false;
    }
  }
}

export function msUntilLocalTime(hour: number, minute: number, now = new Date()): number {
  const target = new Date(now.getTime());
  target.setHours(hour, minute, 0, 0);
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
  return target.getTime() - now.getTime();
}

/** Strip a leading "[YYYY-MM-DD]" the model may echo back, returning the date if present. */
function splitBulletDate(raw: string): { date: string | null; text: string } {
  const m = String(raw ?? "").trim().match(/^-?\s*\[(\d{4}-\d{2}-\d{2})\]\s*(.+)$/);
  if (m) return { date: m[1]!, text: m[2]!.trim() };
  return { date: null, text: String(raw ?? "").trim().replace(/^-\s*/, "") };
}

function normKey(text: string): string {
  return text
    .replace(/^\((?:已归档|被更新|审校归档)[^)]*\)\s*/, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

/**
 * Merge the model's consolidated topic with the previous file without losing facts:
 * - bullets that already existed keep their original date; only new bullets get today
 * - previous History entries the model omitted are kept
 * - previous Active facts the model omitted (not kept in active, not moved to history)
 *   are moved to History instead of being dropped
 * - if the model did not return an active list at all, previous Active is kept as is
 */
export function mergeConsolidatedTopic(
  name: string,
  prev: TopicDoc,
  body: { active?: unknown; history?: unknown },
  day: string
): TopicDoc {
  const prevAll = [...prev.active, ...prev.history];
  const findPrev = (text: string): TopicBullet | undefined => {
    const k = normKey(text);
    return prevAll.find((b) => normKey(b.text) === k);
  };
  const toBullet = (raw: unknown): TopicBullet | null => {
    const { date, text } = splitBulletDate(String(raw ?? ""));
    if (!text) return null;
    const existing = findPrev(text);
    return { date: existing?.date ?? date ?? day, text };
  };
  const toList = (v: unknown): TopicBullet[] =>
    Array.isArray(v) ? v.map(toBullet).filter((b): b is TopicBullet => b !== null) : [];

  const modelGaveActive = Array.isArray(body.active);
  const active: TopicBullet[] = modelGaveActive ? toList(body.active) : [...prev.active];
  const modelHistory = toList(body.history);

  const history: TopicBullet[] = [...modelHistory];
  const inActive = (b: TopicBullet) => active.some((x) => normKey(x.text) === normKey(b.text));
  const inHistory = (b: TopicBullet) => history.some((x) => normKey(x.text) === normKey(b.text));

  // Previous Active omitted by the model: archive, never delete.
  for (const a of prev.active) {
    if (!inActive(a) && !inHistory(a)) {
      history.push({ date: a.date, text: "(审校归档 " + day + ") " + a.text });
    }
  }
  // Previous History omitted by the model: keep.
  for (const h of prev.history) {
    if (!inActive(h) && !inHistory(h)) history.push(h);
  }

  // De-duplicate history by normalized text, keep first occurrence.
  const seen = new Set<string>();
  const dedupHistory = history.filter((h) => {
    const k = normKey(h.text);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return { name, active, history: dedupHistory.slice(0, 60) };
}
