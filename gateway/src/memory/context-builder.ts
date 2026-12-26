import { MemoryStore, capChineseChars, countChineseChars, todayLocal } from "./store.js";

export interface ContextBuilderOptions {
  store: MemoryStore;
  /** Max non-whitespace chars for the injected memory block (default 1200). */
  budgetChars?: number;
}

/**
 * Build the Anthropic-style memory block injected into Qwen Realtime instructions
 * and into somaxWorker task prompts. Voice model never calls a memory tool.
 */
export class MemoryContextBuilder {
  private readonly store: MemoryStore;
  private readonly budget: number;

  constructor(opts: ContextBuilderOptions) {
    this.store = opts.store;
    this.budget = opts.budgetChars ?? 1200;
  }

  build(hint?: string): string {
    const parts: string[] = [];
    parts.push("【Soma 本地记忆】");

    const profile = this.store.readProfile().trim();
    if (profile) {
      parts.push("## 画像");
      parts.push(profile);
    }

    const days = this.store.listDailyDates().slice(-2);
    if (days.length) {
      parts.push("## 近两日摘要");
      for (const d of days) {
        const body = this.store.readDaily(d).trim();
        if (body) parts.push(body);
      }
    }

    const q = (hint ?? "").trim() || recentHintFromDaily(this.store);
    const hits = this.store.searchTopics(q, 3);
    if (hits.length) {
      parts.push("## 相关主题");
      for (const h of hits) {
        parts.push("(" + h.topic + ") " + h.text);
      }
    } else {
      // Fallback: first Active bullet from preferences / projects
      const fallbackTopics = ["preferences", "projects", "life"];
      const extras: string[] = [];
      for (const name of fallbackTopics) {
        const doc = this.store.parseTopic(name);
        for (const b of doc.active.slice(0, 1)) {
          extras.push("(" + name + ") - [" + b.date + "] " + b.text);
        }
      }
      if (extras.length) {
        parts.push("## 相关主题");
        parts.push(...extras.slice(0, 3));
      }
    }

    const joined = parts.join("\n").trim();
    const capped = capChineseChars(joined, this.budget);
    return capped;
  }

  /** Same memory block, wrapped as a short system note for Worker prompts. */
  buildForWorker(hint?: string): string {
    const block = this.build(hint);
    if (!block.trim()) return "";
    return (
      "以下是 Soma 本地记忆中枢提供的上下文（只读；除非用户明确要求「记住/忘掉」，不要改 ~/.config/somax/memory 下的文件）：\n" +
      block
    );
  }

  measure(hint?: string): { chars: number; text: string } {
    const text = this.build(hint);
    return { chars: countChineseChars(text), text };
  }
}

function recentHintFromDaily(store: MemoryStore): string {
  const days = store.listDailyDates().slice(-1);
  if (!days.length) return todayLocal();
  return store.readDaily(days[0]!).slice(0, 200);
}
