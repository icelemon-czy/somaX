import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { MemoryStore, todayLocal } from "../src/memory/store.js";
import { MemoryIngestor } from "../src/memory/ingestor.js";
import { MemoryLlm } from "../src/memory/llm.js";
import { MemoryContextBuilder } from "../src/memory/context-builder.js";
import { extractJsonObject } from "../src/memory/llm.js";

describe("MemoryIngestor", () => {
  it("applies explicit remember via mock LLM into daily/topics", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-ing-"));
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: () =>
        JSON.stringify({
          dailyPoints: ["用户说下周要交方案"],
          topicUpdates: { projects: ["下周要交方案"] },
          topicForget: {},
          profilePatch: null,
          proactiveFollowUps: [],
          notes: ""
        })
    });
    const ingestor = new MemoryIngestor({ store, llm, silenceMs: 10_000, log: () => {} });
    ingestor.beginCall("call_test");
    ingestor.recordVoiceTurn("user", "记住我下周要交方案");
    // explicit remember triggers extractNow asynchronously; wait for daily/topics
    let ok = false;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 25));
      if (store.readDaily(todayLocal()).includes("方案")) {
        ok = true;
        break;
      }
      if (store.readRawEvents({ onlyPending: true }).length) {
        ok = await ingestor.extractNow({ force: true });
        if (ok) break;
      }
    }
    assert.equal(ok, true);
    const daily = store.readDaily(todayLocal());
    assert.match(daily, /下周要交方案/);
    const topic = store.parseTopic("projects");
    assert.ok(topic.active.some((b) => b.text.includes("方案")));
    const builder = new MemoryContextBuilder({ store });
    const block = builder.build("方案");
    assert.match(block, /方案/);
    ingestor.stop();
  });

  it("keeps inbox pending when LLM unavailable (offline fallback)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-off-"));
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: () => {
        throw new Error("offline");
      }
    });
    // Force bailian path that returns error without throwing — use provider bailian with empty key
    const llm2 = new MemoryLlm({
      provider: "bailian",
      url: "http://127.0.0.1:9/v1",
      model: "x",
      apiKey: ""
    });
    const ingestor = new MemoryIngestor({ store, llm: llm2, log: () => {} });
    store.appendRawEvent({ id: "ev_x", ts: new Date().toISOString(), kind: "voice_turn", role: "user", text: "hello fact" });
    await new Promise((r) => setTimeout(r, 30));
    const ok = await ingestor.extractNow();
    assert.equal(ok, false);
    assert.equal(store.readRawEvents({ onlyPending: true }).length >= 1, true);
    ingestor.stop();
  });
});

describe("extractJsonObject", () => {
  it("parses fenced and raw JSON", () => {
    const fence = String.fromCharCode(96, 96, 96);
    const raw = fence + "json\n{\"a\":1}\n" + fence;
    assert.deepEqual(extractJsonObject(raw), { a: 1 });
    assert.deepEqual(extractJsonObject("prefix {\"b\":2} suffix"), { b: 2 });
  });
});

import { MemoryConsolidator } from "../src/memory/consolidator.js";
import { MemoryHub } from "../src/memory/hub.js";
import { loadConfig } from "../src/config.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return true;
    await sleep(15);
  }
  return pred();
}

function extractionJson(point: string, topic = "projects"): string {
  return JSON.stringify({
    dailyPoints: [point],
    topicUpdates: { [topic]: [point] },
    topicForget: {},
    profilePatch: null,
    proactiveFollowUps: [],
    notes: ""
  });
}

describe("MemoryIngestor retry", () => {
  it("retries automatically after LLM failure and keeps events pending until success", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-retry-"));
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    let calls = 0;
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: () => {
        calls += 1;
        if (calls === 1) throw new Error("llm down");
        return extractionJson("用户喜欢喝茶");
      }
    });
    const ingestor = new MemoryIngestor({
      store,
      llm,
      silenceMs: 20,
      retryDelaysMs: [40, 80],
      log: () => {}
    });
    ingestor.recordVoiceTurn("user", "我喜欢喝茶");
    assert.equal(await waitFor(() => calls >= 1), true);
    await sleep(10);
    assert.equal(store.readRawEvents({ onlyPending: true }).length, 1, "kept pending after failure");
    // No new event: retry timer alone must re-run extraction
    assert.equal(await waitFor(() => store.readDaily(todayLocal()).includes("喝茶")), true, "retry did not succeed");
    assert.equal(calls, 2);
    assert.equal(store.readRawEvents({ onlyPending: true }).length, 0);
    ingestor.stop();
  });

  it("retry is bounded", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-retry-bound-"));
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    let calls = 0;
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: () => {
        calls += 1;
        throw new Error("llm down");
      }
    });
    const ingestor = new MemoryIngestor({ store, llm, silenceMs: 10, retryDelaysMs: [20, 20], log: () => {} });
    ingestor.recordVoiceTurn("user", "我喜欢喝茶");
    await sleep(400);
    assert.equal(calls, 3, "initial + 2 retries, then stop");
    assert.equal(store.readRawEvents({ onlyPending: true }).length, 1);
    ingestor.stop();
  });

  it("processes leftover pending inbox events on startup", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-startup-"));
    const cfg = loadConfig({
      configDir: dir,
      env: { SOMAX_QWEN_MODE: "mock", SOMAX_MEMORY_ENABLED: "true", SOMAX_MEMORY_LLM_PROVIDER: "mock" }
    });
    const seed = new MemoryStore({ memoryDir: cfg.memoryDir });
    seed.init();
    seed.appendRawEvent({ id: "ev_left", ts: new Date().toISOString(), kind: "voice_turn", role: "user", text: "记住我喜欢爵士乐" });
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: () => extractionJson("用户喜欢爵士乐", "preferences")
    });
    const hub = await MemoryHub.create({ config: cfg, llm, startupDelayMs: 20, log: () => {} });
    hub.start();
    assert.equal(await waitFor(() => seed.readDaily(todayLocal()).includes("爵士乐")), true);
    assert.equal(seed.readRawEvents({ onlyPending: true }).length, 0);
    hub.stop();
  });
});

describe("MemoryIngestor explicit remember during in-flight extraction", () => {
  it("queues a follow-up extraction and does not mark the explicit event processed early", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-explicit-"));
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    const prompts: string[] = [];
    let release: (() => void) | null = null;
    let calls = 0;
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: (_sys, user) => {
        calls += 1;
        prompts.push(user);
        if (calls === 1) {
          // Slow first extraction
          return new Promise<string>((resolve) => {
            release = () => resolve(extractionJson("用户聊了天气"));
          });
        }
        return extractionJson("用户的猫叫团子");
      }
    });
    const ingestor = new MemoryIngestor({ store, llm, silenceMs: 60_000, log: () => {} });
    ingestor.recordVoiceTurn("user", "今天天气不错");
    const first = ingestor.extractNow();
    assert.equal(await waitFor(() => release !== null), true);

    // Explicit remember arrives while the first extraction is in flight
    ingestor.recordVoiceTurn("user", "记住我的猫叫团子");
    await sleep(20);
    const explicitEv = store.readRawEvents().find((e) => e.text.includes("团子"));
    assert.ok(explicitEv, "explicit event recorded");
    assert.equal(explicitEv!.processedAt, undefined);

    release!();
    assert.equal(await first, true);
    const afterFirst = store.readRawEvents().find((e) => e.text.includes("团子"));
    assert.equal(afterFirst!.processedAt, undefined, "explicit event must not be marked by an extraction that did not include it");

    assert.equal(await waitFor(() => calls >= 2), true, "follow-up extraction not queued");
    assert.equal(await waitFor(() => store.readDaily(todayLocal()).includes("团子")), true);
    assert.match(prompts[1]!, /团子/);
    assert.match(prompts[1]!, /记住\/忘掉/);
    assert.equal(await waitFor(() => store.readRawEvents({ onlyPending: true }).length === 0), true);
    ingestor.stop();
  });
});

describe("MemoryConsolidator", () => {
  it("moves omitted previous Active facts to History and keeps original dates", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-consol-"));
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    store.writeTopic({
      name: "preferences",
      active: [
        { date: "2026-12-01", text: "咖啡不加糖" },
        { date: "2026-12-02", text: "喜欢爵士乐" },
        { date: "2026-12-03", text: "喜欢猫" }
      ],
      history: [{ date: "2026-11-20", text: "(被更新 2026-11-20) 咖啡加糖" }]
    });
    store.appendDaily(todayLocal(), ["用户说以后咖啡要加糖"]);
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: () =>
        JSON.stringify({
          profile: "",
          topics: {
            preferences: {
              active: ["[2026-12-01] 咖啡不加糖", "咖啡要加糖"],
              history: []
            }
          },
          proactiveFollowUps: [],
          notes: ""
        })
    });
    const c = new MemoryConsolidator({ store, llm, log: () => {} });
    assert.equal(await c.runNow("test"), true);
    const doc = store.parseTopic("preferences");
    const today = todayLocal();
    const sugar = doc.active.find((b) => b.text === "咖啡不加糖");
    assert.ok(sugar, "kept active preserved");
    assert.equal(sugar!.date, "2026-12-01", "existing bullet keeps its date");
    const fresh = doc.active.find((b) => b.text === "咖啡要加糖");
    assert.ok(fresh, "new bullet added");
    assert.equal(fresh!.date, today);
    // Omitted active facts archived, not dropped, with original dates
    const jazz = doc.history.find((b) => b.text.includes("喜欢爵士乐"));
    const cat = doc.history.find((b) => b.text.includes("喜欢猫"));
    assert.ok(jazz, "omitted 爵士乐 moved to history");
    assert.ok(cat, "omitted 猫 moved to history");
    assert.equal(jazz!.date, "2026-12-02");
    assert.equal(cat!.date, "2026-12-03");
    assert.equal(doc.active.some((b) => b.text.includes("爵士乐")), false);
    // Old history preserved with its original date
    const old = doc.history.find((b) => b.text.includes("咖啡加糖"));
    assert.ok(old);
    assert.equal(old!.date, "2026-11-20");
    c.stop();
  });

  it("sanitizes model topic names so they cannot escape topics/", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-consol-evil-"));
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    store.appendDaily(todayLocal(), ["一条真实记录"]);
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: () =>
        JSON.stringify({ topics: { "../../pwned": { active: ["坏主题"], history: [] } } })
    });
    const c = new MemoryConsolidator({ store, llm, log: () => {} });
    assert.equal(await c.runNow("test"), true);
    assert.equal(fs.existsSync(path.join(path.dirname(dir), "pwned.md")), false);
    assert.equal(fs.existsSync(path.join(dir, "pwned.md")), false);
    c.stop();
  });

  it("skips when memory holds only seed placeholders", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-consol-seed-"));
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    let calls = 0;
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: () => {
        calls += 1;
        return JSON.stringify({ topics: {} });
      }
    });
    const c = new MemoryConsolidator({ store, llm, log: () => {} });
    assert.equal(store.isSeedOnly(), true);
    assert.equal(await c.runNow("test"), false);
    assert.equal(calls, 0, "LLM must not be called for seed-only memory");
    assert.equal(store.readMeta().lastConsolidationAt, undefined);
    // Real memory: consolidation runs
    store.appendDaily(todayLocal(), ["真实记录"]);
    assert.equal(store.isSeedOnly(), false);
    assert.equal(await c.runNow("test"), true);
    assert.equal(calls, 1);
    c.stop();
  });
});
