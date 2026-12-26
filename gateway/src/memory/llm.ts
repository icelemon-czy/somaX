/** Lightweight text LLM for memory extraction / consolidation / proactive. */

export type MemoryLlmProvider = "bailian" | "ollama" | "mock";

export interface MemoryLlmOptions {
  provider: MemoryLlmProvider;
  url: string;
  model: string;
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  mockResponder?: (system: string, user: string) => string | Promise<string>;
}

export interface MemoryLlmResult {
  ok: boolean;
  text: string;
  provider: MemoryLlmProvider;
  model: string;
  latencyMs: number;
  error?: string;
}

export const DEFAULT_BAILIAN_CHAT_URL =
  "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions";
export const DEFAULT_BAILIAN_CHAT_MODEL = "qwen3.7-plus";
export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434/api/chat";
export const DEFAULT_OLLAMA_MODEL = "qwen2.5:7b";

export class MemoryLlm {
  private readonly opts: MemoryLlmOptions;

  constructor(opts: MemoryLlmOptions) {
    this.opts = opts;
  }

  get provider(): MemoryLlmProvider {
    return this.opts.provider;
  }

  get model(): string {
    return this.opts.model;
  }

  async complete(system: string, user: string): Promise<MemoryLlmResult> {
    const t0 = Date.now();
    if (this.opts.provider === "mock") {
      const text = (await this.opts.mockResponder?.(system, user)) ?? "";
      return { ok: true, text, provider: "mock", model: this.opts.model, latencyMs: Date.now() - t0 };
    }
    try {
      if (this.opts.provider === "ollama") return await this.completeOllama(system, user, t0);
      return await this.completeBailian(system, user, t0);
    } catch (err) {
      return {
        ok: false,
        text: "",
        provider: this.opts.provider,
        model: this.opts.model,
        latencyMs: Date.now() - t0,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  private async completeBailian(system: string, user: string, t0: number): Promise<MemoryLlmResult> {
    if (!this.opts.apiKey) {
      return { ok: false, text: "", provider: "bailian", model: this.opts.model, latencyMs: 0, error: "缺少 API Key" };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 45_000);
    try {
      const res = await (this.opts.fetchImpl ?? fetch)(this.opts.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + this.opts.apiKey },
        body: JSON.stringify({
          model: this.opts.model,
          temperature: 0.2,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user }
          ]
        }),
        signal: ctrl.signal
      });
      const bodyText = await res.text();
      if (!res.ok) {
        return {
          ok: false, text: "", provider: "bailian", model: this.opts.model,
          latencyMs: Date.now() - t0,
          error: "HTTP " + res.status + ": " + bodyText.slice(0, 200)
        };
      }
      const json = JSON.parse(bodyText) as { choices?: Array<{ message?: { content?: string } }> };
      const text = String(json.choices?.[0]?.message?.content ?? "").trim();
      return {
        ok: Boolean(text), text, provider: "bailian", model: this.opts.model,
        latencyMs: Date.now() - t0, error: text ? undefined : "空响应"
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async completeOllama(system: string, user: string, t0: number): Promise<MemoryLlmResult> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 60_000);
    try {
      const res = await (this.opts.fetchImpl ?? fetch)(this.opts.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.opts.model,
          stream: false,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user }
          ],
          options: { temperature: 0.2 }
        }),
        signal: ctrl.signal
      });
      const bodyText = await res.text();
      if (!res.ok) {
        return {
          ok: false, text: "", provider: "ollama", model: this.opts.model,
          latencyMs: Date.now() - t0,
          error: "HTTP " + res.status + ": " + bodyText.slice(0, 200)
        };
      }
      const json = JSON.parse(bodyText) as { message?: { content?: string } };
      const text = String(json.message?.content ?? "").trim();
      return {
        ok: Boolean(text), text, provider: "ollama", model: this.opts.model,
        latencyMs: Date.now() - t0, error: text ? undefined : "空响应"
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

export async function resolveMemoryLlmProvider(opts: {
  preferred: MemoryLlmProvider | "auto";
  ollamaUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}): Promise<MemoryLlmProvider> {
  if (opts.preferred === "mock") return "mock";
  if (opts.preferred === "bailian") return "bailian";
  if (opts.preferred === "ollama") return "ollama";
  try {
    const base = opts.ollamaUrl.replace(/\/api\/chat\/?$/, "");
    const tagsUrl = base.endsWith("/") ? base + "api/tags" : base + "/api/tags";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    const res = await (opts.fetchImpl ?? fetch)(tagsUrl, { signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) return "ollama";
  } catch {
    /* fall through */
  }
  return "bailian";
}

/** Extract the first JSON object from a model reply (tolerates markdown fences). */
export function extractJsonObject(text: string): unknown | null {
  const fence = String.fromCharCode(96, 96, 96);
  let candidate = text.trim();
  const idx = candidate.indexOf(fence);
  if (idx >= 0) {
    const after = candidate.slice(idx + 3).replace(/^json\s*/i, "");
    const end = after.indexOf(fence);
    if (end >= 0) candidate = after.slice(0, end).trim();
  }
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}
