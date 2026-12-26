import fs from "node:fs";
import path from "node:path";
import type { MemoryRawEvent, ProactiveState, TopicBullet, TopicDoc } from "./types.js";

const DEFAULT_TOPICS = ["projects", "preferences", "life", "health"] as const;

const PROFILE_SEED =
  "# Soma 用户画像\n\n" +
  "（尚无稳定画像。对话中确认的长期偏好与称呼会写在这里，控制在约 800 字以内。）\n";

function topicSeed(name: string): string {
  return "# " + name + "\n\n## Active\n\n## History\n";
}

const PROACTIVE_SEED =
  "# Soma 主动陪伴账本\n\n## State\n- lastNudgeAt:\n- ignoredStreak: 0\n- cooldownUntil:\n\n## Pending Follow-ups\n\n## History\n";

export interface MemoryStoreOptions {
  memoryDir: string;
}

type CacheEntry = { mtimeMs: number; content: string };

/** Local Markdown memory store: atomic writes, serialized queue, mtime cache. */
export class MemoryStore {
  readonly memoryDir: string;
  private readonly writeQueue: Array<() => void> = [];
  private writing = false;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(opts: MemoryStoreOptions) {
    this.memoryDir = opts.memoryDir;
  }

  init(): void {
    const dirs = [
      this.memoryDir,
      path.join(this.memoryDir, "topics"),
      path.join(this.memoryDir, "daily"),
      path.join(this.memoryDir, "inbox")
    ];
    for (const d of dirs) {
      if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(d, 0o700);
      } catch {
        /* ignore */
      }
    }

    this.ensureFile(path.join(this.memoryDir, "profile.md"), PROFILE_SEED);
    for (const t of DEFAULT_TOPICS) {
      this.ensureFile(path.join(this.memoryDir, "topics", t + ".md"), topicSeed(t));
    }
    this.ensureFile(path.join(this.memoryDir, "proactive.md"), PROACTIVE_SEED);
    const inbox = path.join(this.memoryDir, "inbox", "raw-events.jsonl");
    if (!fs.existsSync(inbox)) this.atomicWrite(inbox, "");
  }

  private ensureFile(filePath: string, seed: string): void {
    if (!fs.existsSync(filePath)) {
      this.atomicWrite(filePath, seed.endsWith("\n") ? seed : seed + "\n");
    } else {
      try {
        fs.chmodSync(filePath, 0o600);
      } catch {
        /* ignore */
      }
    }
  }

  private enqueueWrite(fn: () => void): void {
    this.writeQueue.push(fn);
    void this.pumpWrites();
  }

  private async pumpWrites(): Promise<void> {
    if (this.writing) return;
    this.writing = true;
    try {
      while (this.writeQueue.length > 0) {
        const job = this.writeQueue.shift()!;
        try {
          job();
        } catch (err) {
          console.error("[memory] write failed:", err);
        }
      }
    } finally {
      this.writing = false;
      if (this.writeQueue.length > 0) void this.pumpWrites();
    }
  }

  atomicWrite(filePath: string, content: string): void {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = filePath + ".tmp." + process.pid + "." + Date.now();
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      /* ignore */
    }
    this.cache.set(filePath, { mtimeMs: fs.statSync(filePath).mtimeMs, content });
  }

  writeAsync(filePath: string, content: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.enqueueWrite(() => {
        try {
          this.atomicWrite(filePath, content);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  readCached(filePath: string): string {
    try {
      if (!fs.existsSync(filePath)) return "";
      const st = fs.statSync(filePath);
      const hit = this.cache.get(filePath);
      if (hit && hit.mtimeMs === st.mtimeMs) return hit.content;
      const content = fs.readFileSync(filePath, "utf8");
      this.cache.set(filePath, { mtimeMs: st.mtimeMs, content });
      return content;
    } catch {
      return "";
    }
  }

  invalidate(filePath?: string): void {
    if (filePath) this.cache.delete(filePath);
    else this.cache.clear();
  }

  profilePath(): string {
    return path.join(this.memoryDir, "profile.md");
  }
  topicPath(name: string): string {
    if (!name) throw new Error("topicPath: name required");
    const safe = sanitizeTopicName(name);
    const topicsDir = path.resolve(this.memoryDir, "topics");
    const resolved = path.resolve(topicsDir, safe + ".md");
    if (path.dirname(resolved) !== topicsDir) {
      throw new Error("topicPath: topic name escapes topics/");
    }
    return resolved;
  }
  dailyPath(day: string): string {
    return path.join(this.memoryDir, "daily", day + ".md");
  }
  proactivePath(): string {
    return path.join(this.memoryDir, "proactive.md");
  }
  inboxPath(): string {
    return path.join(this.memoryDir, "inbox", "raw-events.jsonl");
  }
  metaPath(): string {
    return path.join(this.memoryDir, "meta.json");
  }

  readProfile(): string {
    return this.readCached(this.profilePath());
  }

  writeProfile(content: string): void {
    const capped = capChineseChars(content.trim() + "\n", 800);
    this.atomicWrite(this.profilePath(), capped.endsWith("\n") ? capped : capped + "\n");
  }

  listTopicNames(): string[] {
    const dir = path.join(this.memoryDir, "topics");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.replace(/\.md$/, ""))
      .sort();
  }

  readTopicRaw(name: string): string {
    return this.readCached(this.topicPath(name));
  }

  parseTopic(name: string): TopicDoc {
    const safe = sanitizeTopicName(name);
    return parseTopicMarkdown(safe, this.readTopicRaw(safe));
  }

  writeTopic(doc: TopicDoc): void {
    const safe = sanitizeTopicName(doc.name);
    this.atomicWrite(this.topicPath(safe), serializeTopic({ ...doc, name: safe }));
  }

  listDailyDates(): string[] {
    const dir = path.join(this.memoryDir, "daily");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .map((f) => f.replace(/\.md$/, ""))
      .sort();
  }

  readDaily(day: string): string {
    return this.readCached(this.dailyPath(day));
  }

  appendDaily(day: string, points: string[]): void {
    if (points.length === 0) return;
    const file = this.dailyPath(day);
    let existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "# " + day + "\n\n";
    if (!existing.trim()) existing = "# " + day + "\n\n";
    const lines = points.map((p) => "- " + p.trim()).join("\n") + "\n";
    this.atomicWrite(file, existing.replace(/\s*$/, "\n") + lines);
  }

  appendRawEvent(event: MemoryRawEvent): void {
    const line = JSON.stringify(event) + "\n";
    // Synchronous append so extractNow can see the event immediately.
    // Inbox mutations are serialized; markEventsProcessed rewrites synchronously too,
    // so an append can never land between that rewrite's read and write.
    this.withInboxLock(() => {
      fs.appendFileSync(this.inboxPath(), line, { encoding: "utf8", mode: 0o600 });
    });
    try {
      fs.chmodSync(this.inboxPath(), 0o600);
    } catch {
      /* ignore */
    }
    this.cache.delete(this.inboxPath());
  }

  /** Wait until the serialized write queue is idle. */
  async flush(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      if (!this.writing && this.writeQueue.length === 0) return;
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  readRawEvents(opts?: { onlyPending?: boolean }): MemoryRawEvent[] {
    let raw = "";
    try {
      raw = fs.readFileSync(this.inboxPath(), "utf8");
    } catch {
      raw = "";
    }
    const events: MemoryRawEvent[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line) as MemoryRawEvent;
        if (opts?.onlyPending && ev.processedAt) continue;
        events.push(ev);
      } catch {
        /* skip */
      }
    }
    return events;
  }

  private inboxLocked = false;

  /** Run an inbox mutation exclusively (synchronous, so no interleaving is possible). */
  private withInboxLock(fn: () => void): void {
    if (this.inboxLocked) throw new Error("inbox mutation re-entered");
    this.inboxLocked = true;
    try {
      fn();
    } finally {
      this.inboxLocked = false;
    }
  }

  markEventsProcessed(ids: Set<string>, processedAt: string): void {
    // Synchronous read-modify-write under the inbox lock: appendRawEvent cannot
    // slip an event in between the read and the rewrite.
    this.withInboxLock(() => {
      const all = this.readRawEvents();
      const cutoff = Date.now() - 14 * 24 * 3600 * 1000;
      const next: MemoryRawEvent[] = [];
      for (const ev of all) {
        if (ids.has(ev.id)) ev.processedAt = processedAt;
        const ts = Date.parse(ev.ts);
        if (ev.processedAt && Number.isFinite(ts) && ts < cutoff) continue;
        next.push(ev);
      }
      const body = next.map((e) => JSON.stringify(e)).join("\n") + (next.length ? "\n" : "");
      this.atomicWrite(this.inboxPath(), body);
    });
  }

  /** True when the store holds only seed placeholders (no daily, no topic bullets, seed profile). */
  isSeedOnly(): boolean {
    if (this.readProfile().trim() !== PROFILE_SEED.trim()) return false;
    if (this.listDailyDates().some((d) => this.readDaily(d).split("\n").some((l) => /^\s*-\s+\S/.test(l)))) return false;
    for (const n of this.listTopicNames()) {
      const doc = this.parseTopic(n);
      if (doc.active.length > 0 || doc.history.length > 0) return false;
    }
    const pro = this.readProactive();
    if (pro.pendingFollowUps.length > 0 || pro.history.length > 0) return false;
    return true;
  }

  readMeta(): Record<string, unknown> {
    try {
      if (!fs.existsSync(this.metaPath())) return {};
      return JSON.parse(fs.readFileSync(this.metaPath(), "utf8")) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  writeMeta(patch: Record<string, unknown>): void {
    const prev = this.readMeta();
    this.atomicWrite(this.metaPath(), JSON.stringify({ ...prev, ...patch }, null, 2) + "\n");
  }

  readProactive(): ProactiveState {
    return parseProactive(this.readCached(this.proactivePath()));
  }

  writeProactive(state: ProactiveState): void {
    this.atomicWrite(this.proactivePath(), serializeProactive(state));
  }

  searchTopics(query: string, limit = 3): Array<{ topic: string; text: string; score: number }> {
    const tokens = tokenizeChinese(query);
    if (tokens.size === 0) return [];
    const scored: Array<{ topic: string; text: string; score: number }> = [];
    for (const name of this.listTopicNames()) {
      const doc = this.parseTopic(name);
      for (const b of doc.active) {
        const bt = tokenizeChinese(b.text);
        let score = 0;
        for (const t of tokens) {
          if (bt.has(t)) score += t.length >= 2 ? 2 : 1;
        }
        if ([...tokenizeChinese(name)].some((t) => tokens.has(t))) score += 1;
        if (score > 0) scored.push({ topic: name, text: "- [" + b.date + "] " + b.text, score });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.topic.localeCompare(b.topic));
    return scored.slice(0, limit);
  }

  counts(): { profileChars: number; topicCount: number; dailyCount: number; inboxPending: number } {
    return {
      profileChars: countChineseChars(this.readProfile()),
      topicCount: this.listTopicNames().length,
      dailyCount: this.listDailyDates().length,
      inboxPending: this.readRawEvents({ onlyPending: true }).length
    };
  }
}

export function todayLocal(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

export function countChineseChars(text: string): number {
  let n = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    n += 1;
  }
  return n;
}

export function capChineseChars(text: string, max: number): string {
  let n = 0;
  let out = "";
  for (const ch of text) {
    if (!/\s/.test(ch)) n += 1;
    if (n > max) break;
    out += ch;
  }
  return out;
}

export function tokenizeChinese(text: string): Set<string> {
  const cleaned = text.toLowerCase().replace(/[^\u4e00-\u9fff\w]+/g, " ");
  const out = new Set<string>();
  for (const part of cleaned.split(/\s+/)) {
    if (!part) continue;
    if (/^[\u4e00-\u9fff]+$/.test(part)) {
      for (let i = 0; i < part.length; i++) {
        out.add(part[i]!);
        if (i + 1 < part.length) out.add(part.slice(i, i + 2));
        if (i + 2 < part.length) out.add(part.slice(i, i + 3));
      }
    } else if (part.length >= 2) {
      out.add(part);
    }
  }
  return out;
}

export function parseTopicMarkdown(name: string, raw: string): TopicDoc {
  const active: TopicBullet[] = [];
  const history: TopicBullet[] = [];
  let section: "active" | "history" | "none" = "none";
  for (const line of raw.split("\n")) {
    const h = line.trim().toLowerCase();
    if (/^##\s*active\b/.test(h)) {
      section = "active";
      continue;
    }
    if (/^##\s*history\b/.test(h)) {
      section = "history";
      continue;
    }
    if (section === "none") continue;
    const m = line.match(/^\s*-\s*(?:\[(\d{4}-\d{2}-\d{2})\]\s*)?(.+)$/);
    if (!m) continue;
    const bullet: TopicBullet = { date: m[1] ?? todayLocal(), text: m[2]!.trim() };
    if (section === "active") active.push(bullet);
    else history.push(bullet);
  }
  return { name, active, history };
}

export function serializeTopic(doc: TopicDoc): string {
  const lines: string[] = ["# " + doc.name, "", "## Active", ""];
  for (const b of doc.active) lines.push("- [" + b.date + "] " + b.text);
  if (doc.active.length === 0) lines.push("");
  lines.push("", "## History", "");
  for (const b of doc.history) lines.push("- [" + b.date + "] " + b.text);
  lines.push("");
  return lines.join("\n");
}

export function parseProactive(raw: string): ProactiveState {
  const state: ProactiveState = {
    lastNudgeAt: null,
    ignoredStreak: 0,
    cooldownUntil: null,
    pendingFollowUps: [],
    history: []
  };
  let section: "state" | "pending" | "history" | "none" = "none";
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (/^##\s*State\b/i.test(t)) {
      section = "state";
      continue;
    }
    if (/^##\s*Pending/i.test(t)) {
      section = "pending";
      continue;
    }
    if (/^##\s*History\b/i.test(t)) {
      section = "history";
      continue;
    }
    if (section === "state") {
      const m = t.match(/^-\s*(\w+)\s*:\s*(.*)$/);
      if (!m) continue;
      const key = m[1]!;
      const val = m[2]!.trim();
      if (key === "lastNudgeAt") state.lastNudgeAt = val || null;
      if (key === "ignoredStreak") state.ignoredStreak = Number.parseInt(val || "0", 10) || 0;
      if (key === "cooldownUntil") state.cooldownUntil = val || null;
    } else if (section === "pending") {
      const m = t.match(/^\s*-\s+(.+)$/);
      if (m) state.pendingFollowUps.push(m[1]!.trim());
    } else if (section === "history") {
      const m = t.match(/^\s*-\s*\[([^\]]+)\]\s*\((\w+)\)\s*(.+)$/);
      if (m) {
        state.history.push({
          at: m[1]!,
          outcome: m[2] as ProactiveState["history"][number]["outcome"],
          text: m[3]!.trim()
        });
      }
    }
  }
  return state;
}

export function serializeProactive(state: ProactiveState): string {
  const lines = [
    "# Soma 主动陪伴账本",
    "",
    "## State",
    "- lastNudgeAt: " + (state.lastNudgeAt ?? ""),
    "- ignoredStreak: " + state.ignoredStreak,
    "- cooldownUntil: " + (state.cooldownUntil ?? ""),
    "",
    "## Pending Follow-ups",
    ""
  ];
  for (const f of state.pendingFollowUps) lines.push("- " + f);
  lines.push("", "## History", "");
  for (const h of state.history.slice(-30)) {
    lines.push("- [" + h.at + "] (" + h.outcome + ") " + h.text);
  }
  lines.push("");
  return lines.join("\n");
}

export function applyTopicMutation(
  doc: TopicDoc,
  add: string[],
  forget: string[],
  day: string
): TopicDoc {
  const active = [...doc.active];
  const history = [...doc.history];

  for (const f of forget) {
    const needle = f.trim().toLowerCase();
    if (!needle) continue;
    for (let i = active.length - 1; i >= 0; i--) {
      const cur = active[i]!;
      if (cur.text.toLowerCase().includes(needle) || needle.includes(cur.text.toLowerCase())) {
        history.unshift({ date: day, text: "(已归档 " + day + ") " + cur.text });
        active.splice(i, 1);
      }
    }
  }

  for (const a of add) {
    const text = a.trim();
    if (!text) continue;
    for (let i = active.length - 1; i >= 0; i--) {
      const cur = active[i]!;
      if (similarFact(cur.text, text)) {
        history.unshift({ date: day, text: "(被更新 " + day + ") " + cur.text });
        active.splice(i, 1);
      }
    }
    active.unshift({ date: day, text });
  }

  return { name: doc.name, active, history };
}

function similarFact(a: string, b: string): boolean {
  const ta = tokenizeChinese(a);
  const tb = tokenizeChinese(b);
  if (ta.size === 0 || tb.size === 0) return false;
  let inter = 0;
  for (const t of ta) if (tb.has(t) && t.length >= 2) inter += 1;
  const ratio = inter / Math.min(ta.size, tb.size);
  if (ratio >= 0.35) return true;
  const ca = a.replace(/\s/g, "");
  const cb = b.replace(/\s/g, "");
  if (ca.length >= 2 && cb.length >= 2 && ca.slice(0, 2) === cb.slice(0, 2) && inter >= 1) return true;
  return false;
}

/**
 * Turn a model-provided topic name into a safe single path segment inside topics/.
 * Strips directory separators, "..", NUL and other characters unsafe in file names.
 */
export function sanitizeTopicName(name: string): string {
  let s = String(name ?? "").normalize("NFC").trim();
  s = s.replace(/\.md$/i, "");
  s = s.replace(/[\/\\]+/g, "_");
  s = s.replace(/\.\.+/g, "_");
  s = s.replace(/[\0-\x1f\x7f<>:"|?*]/g, "_");
  s = s.replace(/^[.\s_]+/, "").replace(/[\s.]+$/, "");
  s = s.replace(/\s+/g, "_");
  if (!s) s = "misc";
  if (s.length > 64) s = s.slice(0, 64);
  return s;
}
