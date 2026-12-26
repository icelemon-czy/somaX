import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  MemoryStore,
  applyTopicMutation,
  todayLocal,
  countChineseChars,
  capChineseChars
} from "../src/memory/store.js";
import { MemoryContextBuilder } from "../src/memory/context-builder.js";
import { inQuietHours, ProactiveEngine } from "../src/proactive/engine.js";
import { loadConfig } from "../src/config.js";
import { MemoryHub } from "../src/memory/hub.js";
import { MemoryLlm } from "../src/memory/llm.js";
import { sanitizeTopicName } from "../src/memory/store.js";

function tmpMemoryDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lulu-mem-"));
}

describe("MemoryStore", () => {
  it("inits dirs with restrictive perms and seed files", () => {
    const dir = tmpMemoryDir();
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    assert.ok(fs.existsSync(path.join(dir, "profile.md")));
    assert.ok(fs.existsSync(path.join(dir, "topics", "preferences.md")));
    assert.ok(fs.existsSync(path.join(dir, "inbox", "raw-events.jsonl")));
    assert.ok(fs.existsSync(path.join(dir, "proactive.md")));
    const mode = (f: string) => fs.statSync(f).mode & 0o777;
    for (const d of [dir, path.join(dir, "topics"), path.join(dir, "daily"), path.join(dir, "inbox")]) {
      assert.equal(mode(d), 0o700, "dir perm " + d);
    }
    for (const f of [
      path.join(dir, "profile.md"),
      path.join(dir, "proactive.md"),
      path.join(dir, "topics", "preferences.md"),
      path.join(dir, "topics", "projects.md"),
      path.join(dir, "topics", "life.md"),
      path.join(dir, "topics", "health.md"),
      path.join(dir, "inbox", "raw-events.jsonl")
    ]) {
      assert.equal(mode(f), 0o600, "file perm " + f);
    }
    store.writeProfile("# Soma 用户画像\n\n称呼：智用\n");
    assert.equal(mode(path.join(dir, "profile.md")), 0o600);
    store.appendDaily(todayLocal(), ["一条"]);
    assert.equal(mode(store.dailyPath(todayLocal())), 0o600);
  });

  it("atomic writes replace content safely", () => {
    const dir = tmpMemoryDir();
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    store.writeProfile("# Soma 用户画像\n\n称呼：智用\n");
    assert.match(store.readProfile(), /称呼：智用/);
    store.writeProfile("# Soma 用户画像\n\n称呼：Zhiyong\n");
    assert.match(store.readProfile(), /称呼：Zhiyong/);
    assert.equal(fs.existsSync(store.profilePath() + ".tmp." + process.pid), false);
  });

  it("archives conflicting Active bullets into History", () => {
    const dir = tmpMemoryDir();
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    let doc = store.parseTopic("preferences");
    doc = applyTopicMutation(doc, ["咖啡不加糖"], [], todayLocal());
    store.writeTopic(doc);
    doc = store.parseTopic("preferences");
    doc = applyTopicMutation(doc, ["咖啡要加糖"], [], todayLocal());
    store.writeTopic(doc);
    doc = store.parseTopic("preferences");
    assert.ok(doc.active.some((b) => b.text.includes("加糖")));
    assert.ok(doc.history.length >= 1);
    assert.ok(doc.history.some((b) => b.text.includes("不加糖") || b.text.includes("被更新")));
  });

  it("keeps raw events when marked pending and supports offline retry buffer", () => {
    const dir = tmpMemoryDir();
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    store.appendRawEvent({
      id: "ev_1",
      ts: new Date().toISOString(),
      kind: "voice_turn",
      role: "user",
      text: "记住我下周要交方案"
    });
    // allow async queue flush
    // enqueueWrite is sync-scheduled; give event loop a tick via Atomics wait not available — use busy file read retry
    const start = Date.now();
    let pending = store.readRawEvents({ onlyPending: true });
    while (pending.length === 0 && Date.now() - start < 500) {
      pending = store.readRawEvents({ onlyPending: true });
    }
    assert.equal(pending.length, 1);
    store.markEventsProcessed(new Set(["ev_1"]), new Date().toISOString());
    const start2 = Date.now();
    let left = store.readRawEvents({ onlyPending: true });
    while (left.length !== 0 && Date.now() - start2 < 500) {
      left = store.readRawEvents({ onlyPending: true });
    }
    assert.equal(left.length, 0);
  });
});

describe("MemoryContextBuilder budget", () => {
  it("caps injected memory block around 1200 chars", () => {
    const dir = tmpMemoryDir();
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    store.writeProfile("# 画像\n\n" + "测".repeat(500));
    store.appendDaily(todayLocal(), ["要点A", "要点B", "要点C"]);
    let doc = store.parseTopic("projects");
    doc = applyTopicMutation(
      doc,
      ["正在开发 Soma 本地记忆系统", "Gateway 使用 TypeScript", "Korvo-1 板端已配对"],
      [],
      todayLocal()
    );
    store.writeTopic(doc);
    const builder = new MemoryContextBuilder({ store, budgetChars: 1200 });
    const { chars, text } = builder.measure("记忆系统");
    assert.ok(chars <= 1200, "chars=" + chars);
    assert.match(text, /Soma 本地记忆/);
  });
});

describe("proactive quiet hours", () => {
  it("gates 23:00-08:00 wrapping midnight", () => {
    const night = new Date("2026-12-24T23:30:00+08:00");
    const morning = new Date("2026-12-25T07:00:00+08:00");
    const noon = new Date("2026-12-25T12:00:00+08:00");
    // Construct with local components to avoid TZ surprises in CI
    const mk = (h: number) => {
      const d = new Date();
      d.setHours(h, 0, 0, 0);
      return d;
    };
    assert.equal(inQuietHours(mk(23), 23, 8), true);
    assert.equal(inQuietHours(mk(7), 23, 8), true);
    assert.equal(inQuietHours(mk(12), 23, 8), false);
  });

  it("engine lengthens cooldown x3 once ignored streak reaches 2", async () => {
    const dir = tmpMemoryDir();
    const cfg = loadConfig({
      configDir: dir,
      env: {
        SOMAX_QWEN_MODE: "mock",
        SOMAX_MEMORY_ENABLED: "true",
        SOMAX_MEMORY_LLM_PROVIDER: "mock",
        SOMAX_PROACTIVE_ENABLED: "true",
        SOMAX_PROACTIVE_COOLDOWN_MS: "7200000"
      }
    });
    assert.equal(cfg.proactiveCooldownMs, 7_200_000);
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: () => JSON.stringify({ action: "speak", text: "喝口水吧", reason: "test" })
    });
    const hub = await MemoryHub.create({ config: cfg, llm, log: () => {} });
    let clock = new Date();
    clock.setHours(12, 0, 0, 0);
    const nudges: string[] = [];
    const engine = new ProactiveEngine({
      config: cfg,
      hub,
      llm,
      getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: false }),
      onNudge: (n) => {
        nudges.push(n.text);
      },
      now: () => clock,
      log: () => {}
    });

    assert.equal(await engine.tick(), "speak");
    let st = hub.store.readProactive();
    assert.equal(st.ignoredStreak, 1);
    assert.equal(Date.parse(st.cooldownUntil!) - clock.getTime(), 7_200_000, "first cooldown = base");

    // Still cooling down: gated
    clock = new Date(clock.getTime() + 60_000);
    assert.equal(await engine.tick(), "gated");

    // After base cooldown, second nudge ignored -> streak 2 -> cooldown x3
    clock = new Date(clock.getTime() + 7_200_000);
    assert.equal(await engine.tick(), "speak");
    st = hub.store.readProactive();
    assert.equal(st.ignoredStreak, 2);
    assert.equal(Date.parse(st.cooldownUntil!) - clock.getTime(), 7_200_000 * 3, "second cooldown = base x3");

    clock = new Date(clock.getTime() + 7_200_000 * 2);
    assert.equal(await engine.tick(), "gated", "still gated before tripled cooldown ends");
    assert.equal(nudges.length, 2);
    engine.stop();
    hub.stop();
  });

  it("proactive stays off by default in config", () => {
    const dir = tmpMemoryDir();
    const cfg = loadConfig({ configDir: dir, env: { SOMAX_QWEN_MODE: "mock" } });
    assert.equal(cfg.proactiveEnabled, false);
  });
});

describe("char helpers", () => {
  it("counts and caps non-whitespace chars", () => {
    assert.equal(countChineseChars("你好 世界"), 4);
    assert.equal(capChineseChars("abcdefghij", 5), "abcde");
  });
});

describe("topic name path sanitization", () => {
  it("keeps model-provided topic names inside topics/", () => {
    const dir = tmpMemoryDir();
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    const evil = ["../../profile", "../escape", "/etc/passwd", "..", "a/b", "x\\y"];
    for (const name of evil) {
      const safe = sanitizeTopicName(name);
      assert.ok(!safe.includes("/") && !safe.includes("\\") && !safe.includes(".."), name + " -> " + safe);
      const tp = store.topicPath(name);
      assert.equal(path.dirname(tp), path.resolve(dir, "topics"), name);
      store.writeTopic({ name, active: [{ date: "2026-12-01", text: "测试" }], history: [] });
    }
    assert.equal(sanitizeTopicName("preferences"), "preferences");
    assert.equal(sanitizeTopicName("健康"), "健康");
    // profile untouched
    assert.ok(!store.readProfile().includes("测试"));
    const outside = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
    assert.deepEqual(outside.sort(), ["proactive.md", "profile.md"]);
    assert.equal(fs.existsSync(path.join(path.dirname(dir), "escape.md")), false);
  });
});

describe("inbox rewrite safety", () => {
  it("markEventsProcessed does not drop events appended around it", () => {
    const dir = tmpMemoryDir();
    const store = new MemoryStore({ memoryDir: dir });
    store.init();
    const mk = (id: string) => ({ id, ts: new Date().toISOString(), kind: "voice_turn" as const, role: "user" as const, text: id });
    store.appendRawEvent(mk("ev_a"));
    store.markEventsProcessed(new Set(["ev_a"]), new Date().toISOString());
    store.appendRawEvent(mk("ev_b"));
    const all = store.readRawEvents();
    assert.deepEqual(all.map((e) => e.id), ["ev_a", "ev_b"]);
    assert.deepEqual(store.readRawEvents({ onlyPending: true }).map((e) => e.id), ["ev_b"]);
  });
});
