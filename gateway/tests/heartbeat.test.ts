import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { MemoryHub } from "../src/memory/hub.js";
import { MemoryLlm } from "../src/memory/llm.js";
import { ProactiveEngine } from "../src/proactive/engine.js";
import {
  Heartbeat,
  energyTargetForHour,
  parseHeartbeatDecision,
  sanitizeThought,
  type HeartbeatGates,
  type HeartbeatOutbound
} from "../src/proactive/heartbeat.js";
import { GatewayServer } from "../src/server/gateway-server.js";

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lulu-heartbeat-"));
}

function at(h: number, m = 0): Date {
  return new Date(2026, 11, 25, h, m, 0, 0);
}

function cfgWith(env: Record<string, string> = {}) {
  return loadConfig({
    configDir: tmpDir(),
    env: {
      SOMAX_QWEN_MODE: "mock",
      SOMAX_MEMORY_ENABLED: "true",
      SOMAX_MEMORY_LLM_PROVIDER: "mock",
      SOMAX_PROACTIVE_ENABLED: "false",
      ...env
    }
  });
}

interface Harness {
  hb: Heartbeat;
  sent: HeartbeatOutbound[];
  gates: HeartbeatGates;
  calls: { system: string; user: string }[];
  setClock: (d: Date) => void;
  hub: MemoryHub;
}

async function harness(opts: {
  reply?: string | (() => string | Promise<string>);
  throwLlm?: boolean;
  env?: Record<string, string>;
  clock?: Date;
  provider?: "mock" | "bailian";
} = {}): Promise<Harness> {
  const cfg = cfgWith(opts.env);
  const calls: { system: string; user: string }[] = [];
  const llm = new MemoryLlm({
    provider: opts.provider ?? "mock",
    url: "mock://",
    model: "mock",
    apiKey: "",
    mockResponder: async (system, user) => {
      calls.push({ system, user });
      if (opts.throwLlm) throw new Error("boom");
      const r = opts.reply ?? JSON.stringify({ action: "quiet" });
      return typeof r === "function" ? await r() : r;
    }
  });
  const hub = await MemoryHub.create({ config: cfg, llm, log: () => {} });
  const sent: HeartbeatOutbound[] = [];
  const gates: HeartbeatGates = { deviceConnected: true, devicePaired: true, dnd: false, inCall: false };
  let clock = opts.clock ?? at(10);
  const hb = new Heartbeat({
    config: cfg,
    hub,
    llm,
    getGates: () => ({ ...gates }),
    send: (m) => sent.push(m),
    log: () => {},
    now: () => clock,
    allowShortInterval: true
  });
  return { hb, sent, gates, calls, setClock: (d) => { clock = d; }, hub };
}

const bubbles = (sent: HeartbeatOutbound[]) => sent.filter((m) => m.type === "ui.notice");
const moods = (sent: HeartbeatOutbound[]) => sent.filter((m) => m.type === "ui.mood");
const FENCE = String.fromCharCode(96, 96, 96);

describe("heartbeat config", () => {
  it("defaults: enabled, 15 min interval, 30 min cooldown, quiet 23-7, spoken proactive stays off", () => {
    const cfg = cfgWith();
    assert.equal(cfg.heartbeatEnabled, true);
    assert.equal(cfg.heartbeatIntervalMs, 900_000);
    assert.equal(cfg.heartbeatCooldownMs, 1_800_000);
    assert.equal(cfg.heartbeatQuietStartHour, 23);
    assert.equal(cfg.heartbeatQuietEndHour, 7);
    assert.equal(cfg.proactiveEnabled, false);
  });

  it("can be disabled with false/0 and interval is clamped to >= 60 s", () => {
    assert.equal(cfgWith({ SOMAX_HEARTBEAT_ENABLED: "false" }).heartbeatEnabled, false);
    assert.equal(cfgWith({ SOMAX_HEARTBEAT_ENABLED: "0" }).heartbeatEnabled, false);
    assert.equal(cfgWith({ SOMAX_HEARTBEAT_INTERVAL_MS: "5000" }).heartbeatIntervalMs, 60_000);
    assert.equal(cfgWith({ LULU_HEARTBEAT_COOLDOWN_MS: "600000" }).heartbeatCooldownMs, 600_000);
  });

  it("heartbeat enabled takes over the old hourly canned visual timer; disabling restores it", async () => {
    for (const [env, expectTimer] of [[{}, false], [{ SOMAX_HEARTBEAT_ENABLED: "false" }, true]] as const) {
      const cfg = cfgWith(env as Record<string, string>);
      const llm = new MemoryLlm({ provider: "mock", url: "", model: "", apiKey: "" });
      const hub = await MemoryHub.create({ config: cfg, llm, log: () => {} });
      const engine = new ProactiveEngine({
        config: cfg, hub, llm,
        getGates: () => ({ deviceOnline: true, inCall: false, dndEnabled: false }),
        onNudge: () => {},
        log: () => {}
      });
      engine.start();
      const hasTimer = (engine as unknown as { visualTimer: unknown }).visualTimer !== null;
      assert.equal(hasTimer, expectTimer);
      engine.stop();
      hub.stop();
    }
  });
});

describe("heartbeat guardrails", () => {
  const bubbleReply = JSON.stringify({ action: "bubble", text: "窗外好像有点冷，记得添件衣服～", mood: "curious" });

  it("skips when disconnected, unpaired, DND or in call, without calling the LLM", async () => {
    const cases: Array<[Partial<HeartbeatGates>, string]> = [
      [{ deviceConnected: false }, "disconnected"],
      [{ devicePaired: false }, "unpaired"],
      [{ dnd: true }, "dnd"],
      [{ inCall: true }, "in_call"]
    ];
    for (const [patch, reason] of cases) {
      const h = await harness({ reply: bubbleReply });
      Object.assign(h.gates, patch);
      assert.equal(await h.hb.tick(), "skipped", reason);
      assert.equal(h.hb.state.lastSkipReason, reason);
      assert.equal(h.calls.length, 0);
      assert.equal(h.sent.length, 0);
      h.hub.stop();
    }
  });

  it("quiet hours: no bubble, no LLM call, only a silent sleepy mood", async () => {
    for (const hour of [23, 2, 6]) {
      const h = await harness({ reply: bubbleReply, clock: at(hour) });
      const r = await h.hb.tick();
      assert.equal(h.calls.length, 0, "no LLM at " + hour);
      assert.equal(bubbles(h.sent).length, 0);
      assert.equal(h.hb.state.mood, "sleepy");
      assert.equal(r, "mood");
      assert.deepEqual(moods(h.sent)[0], { type: "ui.mood", mood: "sleepy", hour });
      assert.equal(h.hb.state.lastSkipReason, "quiet_hours");
      h.hub.stop();
    }
    // 07:00 is outside quiet hours again
    const h = await harness({ reply: bubbleReply, clock: at(7) });
    assert.equal(await h.hb.tick(), "bubble");
    h.hub.stop();
  });

  it("cooldown: no second bubble within heartbeatCooldownMs, bubble allowed after", async () => {
    let n = 0;
    const h = await harness({ reply: () => JSON.stringify({ action: "bubble", text: "想法" + (++n) }) });
    assert.equal(await h.hb.tick(), "bubble");
    h.setClock(at(10, 20));
    const r = await h.hb.tick();
    assert.notEqual(r, "bubble");
    assert.equal(h.hb.state.lastSkipReason, "cooldown");
    assert.equal(bubbles(h.sent).length, 1);
    assert.equal(h.calls.length, 1, "cooldown skips the LLM call");
    h.setClock(at(10, 31));
    assert.equal(await h.hb.tick(), "bubble");
    assert.equal(bubbles(h.sent).length, 2);
    h.hub.stop();
  });

  it("recent interaction (<5 min): no bubble, may update mood silently", async () => {
    const h = await harness({ reply: bubbleReply, clock: at(10) });
    h.hb.noteInteraction("user", "今天有点忙");
    h.setClock(at(10, 3));
    const r = await h.hb.tick();
    assert.notEqual(r, "bubble");
    assert.equal(h.hb.state.lastSkipReason, "recent_interaction");
    assert.equal(bubbles(h.sent).length, 0);
    assert.equal(h.calls.length, 0);
    h.setClock(at(10, 9));
    assert.equal(await h.hb.tick(), "bubble");
    h.hub.stop();
  });

  it("does not bubble if the user starts a call while the LLM is thinking", async () => {
    let h: Harness;
    h = await harness({
      reply: () => {
        h.gates.inCall = true;
        return bubbleReply;
      }
    });
    assert.equal(await h.hb.tick(), "skipped");
    assert.equal(bubbles(h.sent).length, 0);
    h.hub.stop();
  });
});

describe("heartbeat LLM decision", () => {
  it("quiet does not emit a bubble", async () => {
    const h = await harness({ reply: '{"action":"quiet"}' });
    const r = await h.hb.tick();
    assert.notEqual(r, "bubble");
    assert.equal(bubbles(h.sent).length, 0);
    assert.equal(h.calls.length, 1);
    assert.equal(h.hb.health().bubbleCount, 0);
    h.hub.stop();
  });

  it("bubble emits ui.notice code visual + ui.mood, updates lastBubbleAt and recentThoughts", async () => {
    const reply =
      FENCE + "json\n" + '{"action":"bubble","text":"  \\"圣诞快乐呀，今天也慢慢来～\\" 🎄 ","mood":"happy"}' + "\n" + FENCE;
    const h = await harness({ reply });
    assert.equal(await h.hb.tick(), "bubble");
    assert.deepEqual(bubbles(h.sent), [{ type: "ui.notice", code: "visual", message: "圣诞快乐呀，今天也慢慢来～" }]);
    assert.deepEqual(moods(h.sent), [{ type: "ui.mood", mood: "happy", hour: 10 }]);
    assert.equal(h.hb.state.lastBubbleAt, at(10).getTime());
    assert.deepEqual(h.hb.state.recentThoughts, ["圣诞快乐呀，今天也慢慢来～"]);
    assert.equal(h.hb.state.lastThought, "圣诞快乐呀，今天也慢慢来～");
    assert.equal(h.hb.health().bubbleCount, 1);
    assert.match(h.calls[0]!.system, /Soma/);
    assert.match(h.calls[0]!.system, /quiet/);
    assert.match(h.calls[0]!.user, /圣诞节/);
    assert.match(h.calls[0]!.user, /精力/);
    h.hub.stop();
  });

  it("never speaks: outbound messages are only ui.notice / ui.mood", async () => {
    const h = await harness({ reply: '{"action":"bubble","text":"喝口水吧"}' });
    await h.hb.tick();
    assert.ok(h.sent.length > 0);
    for (const m of h.sent) assert.ok(m.type === "ui.notice" || m.type === "ui.mood");
    h.hub.stop();
  });

  it("trims long text to 28 chars and drops repeats of recent thoughts", async () => {
    const long = "这是一句特别特别长的想法".repeat(5);
    assert.equal(Array.from(sanitizeThought(long)).length, 28);
    let n = 0;
    const h = await harness({
      reply: () => JSON.stringify({ action: "bubble", text: n++ === 0 ? "下午啦，伸个懒腰吧" : "下午啦，伸个懒腰吧！" }),
      env: { SOMAX_HEARTBEAT_COOLDOWN_MS: "0" }
    });
    assert.equal(await h.hb.tick(), "bubble");
    h.setClock(at(10, 15));
    assert.notEqual(await h.hb.tick(), "bubble");
    assert.equal(bubbles(h.sent).length, 1);
    h.hub.stop();
  });

  it("recentThoughts keeps only the last 8", async () => {
    let n = 0;
    const h = await harness({
      reply: () => JSON.stringify({ action: "bubble", text: "小想法编号" + (++n) }),
      env: { SOMAX_HEARTBEAT_COOLDOWN_MS: "0" }
    });
    for (let i = 0; i < 10; i++) {
      h.setClock(new Date(at(9).getTime() + i * 20 * 60_000));
      await h.hb.tick();
    }
    assert.equal(h.hb.state.recentThoughts.length, 8);
    assert.equal(h.hb.state.recentThoughts.at(-1), "小想法编号10");
    assert.equal(h.hb.state.recentThoughts[0], "小想法编号3");
    h.hub.stop();
  });

  it("parses defensively", () => {
    assert.deepEqual(parseHeartbeatDecision("not json"), { action: "quiet" });
    assert.deepEqual(parseHeartbeatDecision('{"action":"bubble"}'), { action: "quiet" });
    assert.deepEqual(parseHeartbeatDecision('{"action":"speak","text":"hi"}'), { action: "quiet" });
    assert.deepEqual(parseHeartbeatDecision('{"action":"bubble","text":"你好","mood":"angry"}'), { action: "bubble", text: "你好", speak: false });
  });
});

describe("heartbeat graceful fallback", () => {
  it("invalid JSON -> quiet, no throw", async () => {
    const h = await harness({ reply: "我觉得今天不错" });
    assert.notEqual(await h.hb.tick(), "bubble");
    assert.equal(bubbles(h.sent).length, 0);
    h.hub.stop();
  });

  it("LLM throws -> quiet, no throw", async () => {
    const h = await harness({ throwLlm: true });
    const r = await h.hb.tick();
    assert.notEqual(r, "bubble");
    assert.equal(bubbles(h.sent).length, 0);
    h.hub.stop();
  });

  it("missing API key (bailian) -> quiet, no throw", async () => {
    const h = await harness({ provider: "bailian" });
    assert.notEqual(await h.hb.tick(), "bubble");
    assert.equal(bubbles(h.sent).length, 0);
    h.hub.stop();
  });
});

describe("heartbeat inner state", () => {
  it("energy target is lower late at night than in daytime", () => {
    assert.ok(energyTargetForHour(3) < energyTargetForHour(10));
    assert.ok(energyTargetForHour(23) < energyTargetForHour(15));
  });

  it("energy dips overnight and boosts on interaction", async () => {
    const h = await harness({ clock: at(14) });
    h.hb.state.energy = 85;
    for (let i = 0; i < 6; i++) h.hb.evolveState(at(3));
    const night = h.hb.state.energy;
    assert.ok(night < 50, "night energy " + night);
    assert.equal(h.hb.state.mood, "sleepy");
    h.setClock(at(3, 5));
    h.hb.noteInteraction("user", "还没睡");
    assert.ok(h.hb.state.energy > night);
    assert.match(h.hb.state.recentSummary, /对方：还没睡/);
    h.hub.stop();
  });

  it("mood: happy soon after interaction, curious after long silence", async () => {
    const h = await harness({ clock: at(10) });
    h.hb.noteInteraction("call_start");
    h.setClock(at(10, 6));
    h.hb.evolveState(at(10, 6));
    assert.equal(h.hb.state.mood, "happy");
    h.hb.evolveState(at(12));
    assert.equal(h.hb.state.mood, "curious");
    h.hub.stop();
  });
});

describe("heartbeat /health", () => {
  it("GET /health exposes heartbeat status", async () => {
    const dir = tmpDir();
    const cfg = {
      ...cfgWith(),
      host: "127.0.0.1",
      port: 0,
      mdnsEnabled: false,
      workerDir: dir,
      memoryDir: path.join(dir, "memory")
    };
    const server = new GatewayServer(cfg, { log: () => {} });
    await server.start();
    try {
      const res = await fetch("http://127.0.0.1:" + server.getPort() + "/health");
      const body = (await res.json()) as { heartbeat?: Record<string, unknown>; memory?: { proactiveEnabled?: boolean } };
      assert.ok(body.heartbeat, "heartbeat present");
      for (const k of ["enabled", "intervalMs", "cooldownMs", "energy", "mood", "lastTickAt", "nextTickAt", "lastAction", "lastSkipReason", "lastThought", "bubbleCount"]) {
        assert.ok(k in body.heartbeat!, "missing " + k);
      }
      assert.equal(body.heartbeat!.enabled, true);
      assert.equal(body.memory?.proactiveEnabled, false);
    } finally {
      await server.stop();
    }
  });
});
