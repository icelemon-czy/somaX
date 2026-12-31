import path from "node:path";
import type { GatewayConfig } from "../config.js";
import { MemoryContextBuilder } from "./context-builder.js";
import { MemoryConsolidator } from "./consolidator.js";
import { MemoryIngestor } from "./ingestor.js";
import {
  DEFAULT_BAILIAN_CHAT_MODEL,
  DEFAULT_BAILIAN_CHAT_URL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OLLAMA_URL,
  MemoryLlm,
  resolveMemoryLlmProvider,
  type MemoryLlmProvider
} from "./llm.js";
import { MemoryStore } from "./store.js";
import type { MemoryHealthStatus } from "./types.js";

export interface MemoryHubOptions {
  config: GatewayConfig;
  log?: (msg: string) => void;
  /** Override provider resolution (tests). */
  llm?: MemoryLlm;
  fetchImpl?: typeof fetch;
  /** Test overrides for extraction retry/startup timing. */
  retryDelaysMs?: number[];
  startupDelayMs?: number;
}

/** Single source of truth for Soma memory inside the gateway. */
export class MemoryHub {
  readonly enabled: boolean;
  readonly store: MemoryStore;
  readonly context: MemoryContextBuilder;
  readonly ingestor: MemoryIngestor;
  readonly consolidator: MemoryConsolidator;
  private readonly llm: MemoryLlm;
  private readonly log: (msg: string) => void;
  private provider: MemoryLlmProvider;

  private constructor(
    enabled: boolean,
    store: MemoryStore,
    llm: MemoryLlm,
    provider: MemoryLlmProvider,
    context: MemoryContextBuilder,
    ingestor: MemoryIngestor,
    consolidator: MemoryConsolidator,
    log: (msg: string) => void
  ) {
    this.enabled = enabled;
    this.store = store;
    this.llm = llm;
    this.provider = provider;
    this.context = context;
    this.ingestor = ingestor;
    this.consolidator = consolidator;
    this.log = log;
  }

  static async create(opts: MemoryHubOptions): Promise<MemoryHub> {
    const cfg = opts.config;
    const log = opts.log ?? ((m) => console.log("[memory] " + m));
    const memoryDir =
      cfg.memoryDir ||
      (cfg.configDir ? path.join(cfg.configDir, "memory") : "");
    const enabled = cfg.memoryEnabled !== false && Boolean(memoryDir);
    const store = new MemoryStore({ memoryDir: memoryDir || path.join("/tmp", "lulu-memory-disabled") });
    if (enabled) store.init();

    let provider: MemoryLlmProvider = "bailian";
    let llm = opts.llm;
    if (!llm) {
      provider = await resolveMemoryLlmProvider({
        preferred: cfg.memoryLlmProvider,
        ollamaUrl: cfg.memoryOllamaUrl,
        apiKey: cfg.dashscopeApiKey,
        fetchImpl: opts.fetchImpl
      });
      if (cfg.qwenMode === "mock" && cfg.memoryLlmProvider === "auto") {
        // Keep unit tests offline unless explicitly configured
        provider = "mock";
      }
      const url =
        provider === "ollama"
          ? cfg.memoryOllamaUrl || DEFAULT_OLLAMA_URL
          : cfg.memoryLlmUrl || DEFAULT_BAILIAN_CHAT_URL;
      const model =
        provider === "ollama"
          ? cfg.memoryOllamaModel || DEFAULT_OLLAMA_MODEL
          : cfg.memoryLlmModel || DEFAULT_BAILIAN_CHAT_MODEL;
      llm = new MemoryLlm({
        provider,
        url,
        model,
        apiKey: cfg.dashscopeApiKey,
        fetchImpl: opts.fetchImpl
      });
    } else {
      provider = llm.provider;
    }

    const context = new MemoryContextBuilder({ store });
    const ingestor = new MemoryIngestor({
      store,
      llm,
      silenceMs: cfg.memoryExtractSilenceMs,
      retryDelaysMs: opts.retryDelaysMs,
      startupDelayMs: opts.startupDelayMs,
      log
    });
    const consolidator = new MemoryConsolidator({
      store,
      llm,
      hour: cfg.memoryConsolidateHour,
      minute: cfg.memoryConsolidateMinute,
      log
    });

    const hub = new MemoryHub(
      enabled,
      store,
      llm,
      provider,
      context,
      ingestor,
      consolidator,
      log
    );
    log("hub ready enabled=" + hub.enabled + " provider=" + provider + " model=" + llm.model + " dir=" + cfg.memoryDir);
    return hub;
  }

  start(): void {
    if (!this.enabled) return;
    this.consolidator.start();
    this.ingestor.start();
  }

  stop(): void {
    this.ingestor.stop();
    this.consolidator.stop();
  }

  getLlm(): MemoryLlm {
    return this.llm;
  }

  /** Read pending follow-up items stored in proactive.md. */
  getPendingFollowUps(): string[] {
    if (!this.enabled) return [];
    try {
      return this.store.readProactive().pendingFollowUps.slice();
    } catch {
      return [];
    }
  }

  /** Mark a pending follow-up as surfaced so Soma does not nag about it again. */
  consumePendingFollowUp(item: string, now = new Date()): boolean {
    if (!this.enabled) return false;
    const target = item.trim();
    if (!target) return false;
    try {
      const st = this.store.readProactive();
      const idx = st.pendingFollowUps.findIndex((f) => f.trim() === target);
      if (idx < 0) return false;
      const [removed] = st.pendingFollowUps.splice(idx, 1);
      st.history.push({
        at: now.toISOString(),
        text: removed ?? target,
        outcome: "spoken"
      });
      if (st.history.length > 50) st.history = st.history.slice(-50);
      this.store.writeProactive(st);
      return true;
    } catch (err) {
      this.log("consumePendingFollowUp failed: " + String(err));
      return false;
    }
  }

  getInstructionsExtra(hint?: string): string {
    if (!this.enabled) return "";
    return this.context.build(hint);
  }

  getWorkerMemoryPrefix(hint?: string): string {
    if (!this.enabled) return "";
    return this.context.buildForWorker(hint);
  }

  health(): MemoryHealthStatus {
    const c = this.enabled
      ? this.store.counts()
      : { profileChars: 0, topicCount: 0, dailyCount: 0, inboxPending: 0 };
    const meta = this.enabled ? this.store.readMeta() : {};
    return {
      enabled: this.enabled,
      dir: this.store.memoryDir,
      profileChars: c.profileChars,
      topicCount: c.topicCount,
      dailyCount: c.dailyCount,
      inboxPending: c.inboxPending,
      lastExtractionAt:
        this.ingestor.lastExtractionAt ??
        (typeof meta.lastExtractionAt === "string" ? meta.lastExtractionAt : null),
      lastConsolidationAt:
        this.consolidator.lastConsolidationAt ??
        (typeof meta.lastConsolidationAt === "string" ? meta.lastConsolidationAt : null),
      lastExtractionOk: this.ingestor.lastExtractionOk,
      llmProvider: this.provider,
      llmModel: this.llm.model,
      proactiveEnabled: false // filled by gateway with config
    };
  }
}
