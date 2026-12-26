import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { MemoryHub } from "../src/memory/hub.js";
import { MemoryLlm } from "../src/memory/llm.js";
import {
  ProactiveEngine,
  formatFollowUp,
  pickPresenceReminder,
  inQuietHours,
  type CompanionNudge
} from "../src/proactive/engine.js";
import { pickVisualLine } from "../src/proactive/visual-lines.js";
import { parsePresenceAnswer } from "../src/proactive/presence.js";

function tmpMemoryDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lulu-companion-"));
}

function mkClock(h: number, min = 0): Date {
  const d = new Date();
  d.setHours(h, min, 0, 0);
  return d;
}

async function makeHub(env: Record<string, string>) {
  const dir = tmpMemoryDir();
  const cfg = loadConfig({
    configDir: dir,
    env: {
      SOMAX_QWEN_MODE: "mock",
      SOMAX_MEMORY_ENABLED: "true",
      SOMAX_MEMORY_LLM_PROVIDER: "mock",
      SOMAX_PROACTIVE_ENABLED: "false",
      SOMAX_VISUAL_COMPANION: "true",
      SOMAX_VISUAL_INTERVAL_MS: "60000",
      ...env
    }
  });
  const llm = new MemoryLlm({
    provider: "mock",
    url: "mock://",
    model: "mock",
    apiKey: "",
    mockResponder: () => JSON.stringify({ action: "skip", text: "", reason: "test-default" })
  });
  const hub = await MemoryHub.create({ config: cfg, llm, log: () => {} });
  return { dir, cfg, llm, hub };
}

describe("visual companionship (silent)", () => {
  it("pickVisualLine returns lunch / evening / christmas lines", () => {
    const lunch = new Date(2026, 5, 10, 12, 0, 0);
    const evening = new Date(2026, 5, 10, 22, 0, 0);
    const xmas = new Date(2026, 11, 25, 10, 0, 0);
    assert.equal(pickVisualLine(lunch)?.id, "lunch-sleepy");
    assert.equal(pickVisualLine(evening)?.id, "evening-tuck");
    assert.equal(pickVisualLine(xmas)?.id, "festival-christmas");
    assert.match(pickVisualLine(xmas)!.text, /Soma/);
    assert.doesNotMatch(pickVisualLine(xmas)!.text, /噜噜/);
  });

  it("tickVisual shows a bubble and never sets speak=true", async () => {
    const { cfg, llm, hub } = await makeHub({});
    const nudges: CompanionNudge[] = [];
    let clock = mkClock(12);
    const engine = new ProactiveEngine({
      config: cfg,
      hub,
      llm,
      getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: false }),
      onNudge: (n) => { nudges.push(n); },
      now: () => clock,
      log: () => {}
    });
    assert.equal(await engine.tickVisual(), "show");
    assert.equal(nudges.length, 1);
    assert.equal(nudges[0]!.speak, false);
    assert.equal(nudges[0]!.kind, "visual");
    assert.ok(nudges[0]!.text.length > 0);
    // spoken tick stays gated when proactive off
    assert.equal(await engine.tick(), "gated");
    engine.stop();
    hub.stop();
  });

  it("do-not-disturb suppresses visual prompts", async () => {
    const { cfg, llm, hub } = await makeHub({});
    const nudges: CompanionNudge[] = [];
    const engine = new ProactiveEngine({
      config: cfg,
      hub,
      llm,
      getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: true }),
      onNudge: (n) => { nudges.push(n); },
      now: () => mkClock(12),
      log: () => {}
    });
    assert.equal(await engine.tickVisual(), "gated");
    assert.equal(nudges.length, 0);
    engine.stop();
    hub.stop();
  });
});

describe("presence-aware spoken reminders", () => {
  it("stays silent when proactive is off", async () => {
    const { cfg, llm, hub } = await makeHub({ SOMAX_PROACTIVE_ENABLED: "false" });
    const nudges: CompanionNudge[] = [];
    const engine = new ProactiveEngine({
      config: { ...cfg, proactivePresenceEnabled: true },
      hub,
      llm,
      getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: false }),
      checkPresence: async () => true,
      onNudge: (n) => { nudges.push(n); },
      now: () => mkClock(15),
      log: () => {}
    });
    assert.equal(await engine.tick(), "gated");
    assert.equal(nudges.length, 0);
    engine.stop();
    hub.stop();
  });

  it("stays silent when presence check says nobody", async () => {
    const { cfg, llm, hub } = await makeHub({
      SOMAX_PROACTIVE_ENABLED: "true",
      SOMAX_PROACTIVE_PRESENCE: "true"
    });
    assert.equal(cfg.proactivePresenceEnabled, true);
    const nudges: CompanionNudge[] = [];
    let presenceCalls = 0;
    const engine = new ProactiveEngine({
      config: cfg,
      hub,
      llm,
      getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: false }),
      checkPresence: async () => { presenceCalls += 1; return false; },
      onNudge: (n) => { nudges.push(n); },
      now: () => mkClock(15),
      log: () => {}
    });
    assert.equal(await engine.tick(), "gated");
    assert.equal(presenceCalls, 1);
    assert.equal(nudges.length, 0);
    engine.stop();
    hub.stop();
  });

  it("stays silent when presence check is not allowed / missing", async () => {
    const { cfg, llm, hub } = await makeHub({
      SOMAX_PROACTIVE_ENABLED: "true",
      SOMAX_PROACTIVE_PRESENCE: "true"
    });
    const nudges: CompanionNudge[] = [];
    const engine = new ProactiveEngine({
      config: cfg,
      hub,
      llm,
      getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: false }),
      // no checkPresence
      onNudge: (n) => { nudges.push(n); },
      now: () => mkClock(15),
      log: () => {}
    });
    assert.equal(await engine.tick(), "gated");
    assert.equal(nudges.length, 0);
    engine.stop();
    hub.stop();
  });

  it("speaks a gentle reminder when present and proactive on", async () => {
    const { cfg, llm, hub } = await makeHub({
      SOMAX_PROACTIVE_ENABLED: "true",
      SOMAX_PROACTIVE_PRESENCE: "true"
    });
    const nudges: CompanionNudge[] = [];
    const engine = new ProactiveEngine({
      config: cfg,
      hub,
      llm,
      getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: false }),
      checkPresence: async () => true,
      onNudge: (n) => { nudges.push(n); },
      now: () => mkClock(15),
      log: () => {}
    });
    assert.equal(await engine.tick(), "speak");
    assert.equal(nudges.length, 1);
    assert.equal(nudges[0]!.kind, "presence");
    assert.equal(nudges[0]!.speak, true);
    assert.match(nudges[0]!.text, /水|懒腰|休息|活动/);
    engine.stop();
    hub.stop();
  });

  it("DND suppresses spoken proactive even when present", async () => {
    const { cfg, llm, hub } = await makeHub({
      SOMAX_PROACTIVE_ENABLED: "true",
      SOMAX_PROACTIVE_PRESENCE: "true"
    });
    const nudges: CompanionNudge[] = [];
    const engine = new ProactiveEngine({
      config: cfg,
      hub,
      llm,
      getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: true }),
      checkPresence: async () => true,
      onNudge: (n) => { nudges.push(n); },
      now: () => mkClock(15),
      log: () => {}
    });
    assert.equal(await engine.tick(), "gated");
    assert.equal(nudges.length, 0);
    engine.stop();
    hub.stop();
  });

  it("parsePresenceAnswer understands 有/没有", () => {
    assert.equal(parsePresenceAnswer("有"), true);
    assert.equal(parsePresenceAnswer("有人"), true);
    assert.equal(parsePresenceAnswer("没有"), false);
    assert.equal(parsePresenceAnswer("没有人"), false);
    assert.equal(parsePresenceAnswer("看不清"), null);
  });

  it("pickPresenceReminder covers afternoon and late evening", () => {
    assert.ok(pickPresenceReminder(mkClock(15)));
    assert.ok(pickPresenceReminder(mkClock(22)));
    assert.equal(pickPresenceReminder(mkClock(3)), null);
  });
});

describe("memory follow-ups (fixture)", () => {
  it("brings up real pendingFollowUps content", async () => {
    const { cfg, llm, hub } = await makeHub({ SOMAX_PROACTIVE_ENABLED: "true" });
    const st = hub.store.readProactive();
    st.pendingFollowUps = ["下周要交 Soma 方案"];
    hub.store.writeProactive(st);
    const nudges: CompanionNudge[] = [];
    const engine = new ProactiveEngine({
      config: cfg,
      hub,
      llm,
      getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: false }),
      onNudge: (n) => { nudges.push(n); },
      now: () => mkClock(14),
      log: () => {}
    });
    assert.equal(await engine.tick(), "speak");
    assert.equal(nudges.length, 1);
    assert.equal(nudges[0]!.kind, "followup");
    assert.equal(nudges[0]!.speak, true);
    assert.match(nudges[0]!.text, /下周要交 Soma 方案/);
    assert.doesNotMatch(nudges[0]!.text, /噜噜/);
    const after = hub.store.readProactive();
    assert.equal(after.pendingFollowUps.length, 0);
    engine.stop();
    hub.stop();
  });

  it("stays quiet when pendingFollowUps is empty (does not fabricate)", async () => {
    const { cfg, hub } = await makeHub({ SOMAX_PROACTIVE_ENABLED: "true" });
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      // If engine wrongly asked LLM to invent a follow-up, this would speak — we assert skip path
      mockResponder: () => JSON.stringify({ action: "skip", text: "", reason: "empty" })
    });
    const nudges: CompanionNudge[] = [];
    const engine = new ProactiveEngine({
      config: cfg,
      hub,
      llm,
      getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: false }),
      onNudge: (n) => { nudges.push(n); },
      now: () => mkClock(14),
      log: () => {}
    });
    assert.equal(hub.store.readProactive().pendingFollowUps.length, 0);
    assert.equal(await engine.tick(), "skip");
    assert.equal(nudges.length, 0);
    engine.stop();
    hub.stop();
  });

  it("formatFollowUp keeps real content and Soma spelling", () => {
    const t = formatFollowUp("记得问方案进度");
    assert.match(t, /记得问方案进度/);
    assert.doesNotMatch(t, /噜噜/);
  });
});

describe("shared gates", () => {
  it("quiet hours still wrap midnight", () => {
    assert.equal(inQuietHours(mkClock(23), 23, 8), true);
    assert.equal(inQuietHours(mkClock(7), 23, 8), true);
    assert.equal(inQuietHours(mkClock(12), 23, 8), false);
  });
});
