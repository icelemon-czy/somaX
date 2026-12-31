import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { Announcer, type AnnounceGates, type AnnouncerDeps } from "../src/audio/announcer.js";
import { HomeMap, type CsiState } from "../src/map/home-map.js";
import { combinePresence } from "../src/proactive/sensors/index.js";
import { parseHeartbeatDecision } from "../src/proactive/heartbeat.js";
import { WakeWordDetector } from "../src/kws/wake-word.js";
import { AudioFrameKind, decodeAudioFrame } from "../src/protocol/audio-frame.js";
import type { GatewayToDeviceMessage } from "../src/protocol/types.js";
import type { PresenceVerdict } from "../src/map/home-map.js";
import { GatewayServer } from "../src/server/gateway-server.js";
import { WorkerRunner } from "../src/worker/runner.js";
import type { TaskRecord } from "../src/worker/types.js";

const dirs: string[] = [];
const cleanups: Array<() => void | Promise<void>> = [];

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "somax-announce-"));
  dirs.push(d);
  return d;
}

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const tick = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function presence(verdict: PresenceVerdict) {
  return { verdict, macIdleSeconds: null, csi: null, summary: verdict };
}

function harness(over: Partial<AnnouncerDeps> = {}) {
  const clock = { now: new Date(2026, 11, 27, 14, 0, 0) };
  const gates: AnnounceGates = {
    deviceConnected: true,
    devicePaired: true,
    dnd: false,
    inCall: false,
    speakerEnabled: true
  };
  const p = { verdict: "present" as PresenceVerdict };
  const json: GatewayToDeviceMessage[] = [];
  const audio: Buffer[] = [];
  const logs: string[] = [];
  const synthesized: string[] = [];
  let seq = 0;
  const statePath = path.join(tmp(), "announce-state.json");
  const deps: AnnouncerDeps = {
    mode: "auto",
    statePath,
    synthesize: async (text) => {
      synthesized.push(text);
      return { pcm24k: Buffer.alloc(960 * 2) };
    },
    getGates: () => ({ ...gates }),
    getPresence: async () => presence(p.verdict),
    sendJson: (m) => json.push(m),
    sendBinary: (b) => audio.push(b),
    nextDownlinkSeq: () => ++seq,
    log: (m) => logs.push(m),
    now: () => clock.now,
    ...over
  };
  const a = new Announcer(deps);
  cleanups.push(() => a.stop());
  return { a, deps, clock, gates, p, json, audio, logs, synthesized, statePath };
}

describe("announcement config and heartbeat parsing", () => {
  it("defaults to auto while legacy spoken proactive stays off", () => {
    const load = (env: Record<string, string> = {}) => loadConfig({ configDir: tmp(), env });
    assert.equal(load().announceMode, "auto");
    assert.equal(load().proactiveEnabled, false);
    assert.equal(load({ SOMAX_ANNOUNCE_MODE: "off" }).announceMode, "off");
    assert.equal(load({ SOMAX_ANNOUNCE_MODE: "results" }).announceMode, "results");
    assert.equal(load({ SOMAX_ANNOUNCE_MODE: "invalid" }).announceMode, "off");
  });

  it("speaks only when the LLM explicitly returns speak=true", () => {
    const parse = (o: Record<string, unknown>) =>
      parseHeartbeatDecision(JSON.stringify({ action: "bubble", text: "喝口水吧", ...o }));
    assert.equal(parse({}).speak, false);
    assert.equal(parse({ speak: "true" }).speak, false);
    assert.equal(parse({ speak: false }).speak, false);
    assert.deepEqual(parse({ speak: true, speak_reason: "对方刚回来", urgency: "low", mood: "happy" }), {
      action: "bubble",
      text: "喝口水吧",
      mood: "happy",
      speak: true,
      speak_reason: "对方刚回来",
      urgency: "low"
    });
    assert.equal(parse({ speak: true, urgency: "urgent" }).urgency, undefined);
  });
});

describe("CSI presence smoothing", () => {
  it("ignores single-frame flicker and stale data", () => {
    const m = new HomeMap();
    const t = 1_000_000;
    const add = (state: CsiState, i: number) =>
      m.update({ type: "csi.status", roomId: "study", rssi: -50, pktRate: 2, motionScore: 10, state }, "Korvo-1", t + i * 2000);
    add("still", 0);
    assert.equal(m.presence(true, t).verdict, "unknown");
    add("still", 1);
    add("empty", 2);
    add("moving", 3);
    add("still", 4);
    assert.equal(m.presence(true, t + 8000).verdict, "present");
    assert.equal(m.presence(false, t + 8000).verdict, "unknown");
    assert.equal(m.presence(true, t + 30000).verdict, "unknown");

    const away = new HomeMap();
    (["empty", "empty", "moving", "empty", "empty"] as CsiState[]).forEach((s, i) =>
      away.update({ type: "csi.status", roomId: "study", rssi: -50, pktRate: 2, motionScore: 0, state: s }, "Korvo-1", t + i * 2000)
    );
    const csi = away.presence(true, t + 8000);
    assert.equal(csi.verdict, "likely_away");
    assert.equal(combinePresence(600, csi).verdict, "likely_away");
    assert.equal(combinePresence(10, csi).verdict, "present");
    assert.equal(combinePresence(null, null).verdict, "unknown");
    assert.equal(combinePresence(600, m.presence(true, t + 8000)).verdict, "present");
  });
});

describe("announcement guardrails and delivery", () => {
  it("sends caption and unique nonzero downlink audio", async () => {
    const h = harness();
    h.a.submit({ source: "heartbeat", text: "喝口水吧", speak: true });
    await tick();
    assert.equal(h.json[0]?.type, "ui.notice");
    assert.equal(h.audio.length, 2);
    const first = decodeAudioFrame(h.audio[0]!);
    assert.equal(first.kind, AudioFrameKind.Downlink);
    assert.notEqual(first.responseIdHash, 0);
    await sleep(60);
    h.a.submit({ source: "worker", text: "我想好了，明天晴天。", speak: true });
    await tick();
    const second = decodeAudioFrame(h.audio[2]!);
    assert.notEqual(second.responseIdHash, 0);
    assert.notEqual(second.responseIdHash, first.responseIdHash);
    assert.ok(h.json.some((m) => m.type === "ui.assistant_caption"));
    assert.ok(!h.json.some((m) => m.type === "cue" || m.type === "ui.state"));
    assert.match(h.logs[0]!, /\[announce\] id=.*source=heartbeat decision=speak/);
  });

  it("falls back to screen for every hard guardrail", async () => {
    const cases: Array<[string, (h: ReturnType<typeof harness>) => void]> = [
      ["disconnected", (h) => { h.gates.deviceConnected = false; }],
      ["unpaired", (h) => { h.gates.devicePaired = false; }],
      ["dnd", (h) => { h.gates.dnd = true; }],
      ["in_call", (h) => { h.gates.inCall = true; }],
      ["speaker_muted", (h) => { h.gates.speakerEnabled = false; }],
      ["quiet_hours", (h) => { h.clock.now = new Date(2026, 11, 27, 23, 0); }],
      ["quiet_hours", (h) => { h.clock.now = new Date(2026, 11, 27, 6, 59); }],
      ["presence_likely_away", (h) => { h.p.verdict = "likely_away"; }],
      ["presence_unknown", (h) => { h.p.verdict = "unknown"; }],
      ["post_call_quiet", (h) => { h.a.noteCallEnded(); h.clock.now = new Date(h.clock.now.getTime() + 9 * 60_000); }]
    ];
    for (const [reason, setup] of cases) {
      const h = harness();
      setup(h);
      h.a.submit({ source: "heartbeat", text: "喝口水吧", speak: true });
      await tick();
      assert.equal(h.audio.length, 0, reason);
      assert.equal(h.a.health().lastDecision?.reason, reason);
    }
    const h = harness();
    h.a.submit({ source: "heartbeat", text: "我是 Soma", speak: true });
    await tick();
    assert.equal(h.audio.length, 0);
    assert.equal(h.json[0]?.type, "ui.notice");
  });

  it("persists cooldown and the daily limit across restarts", async () => {
    const h = harness();
    h.clock.now = new Date(2026, 11, 27, 8, 0);
    for (let i = 0; i < 24; i++) {
      h.a.submit({ source: "heartbeat", text: "喝口水吧", speak: true });
      await tick();
      await sleep(50);
      assert.equal(h.a.health().dailySpokenCount, i + 1);
      h.a.submit({ source: "heartbeat", text: "再喝一口", speak: true });
      await tick();
      assert.equal(h.a.health().lastDecision?.reason, "spoken_cooldown");
      h.clock.now = new Date(h.clock.now.getTime() + 6 * 60_000);
    }
    const restored = new Announcer(h.deps);
    cleanups.push(() => restored.stop());
    assert.equal(restored.health().dailySpokenCount, 24);
    assert.equal(restored.blockReason("heartbeat"), "daily_limit");
    assert.equal(restored.blockReason("worker"), null);
    h.clock.now = new Date(2026, 11, 28, 8, 0);
    assert.equal(restored.blockReason("heartbeat"), null);
    assert.equal(restored.health().dailySpokenCount, 0);
  });

  it("falls back on synthesis failure, timeout, and oversized audio", async () => {
    const fail = harness({ synthesize: async () => { throw new Error("boom"); } });
    fail.a.submit({ source: "heartbeat", text: "喝口水吧", speak: true });
    await tick();
    assert.equal(fail.json[0]?.type, "ui.notice");
    assert.equal(fail.audio.length, 0);

    const slow = harness({ synthesize: () => new Promise(() => {}), synthTimeoutMs: 20 });
    slow.a.submit({ source: "heartbeat", text: "喝口水吧", speak: true });
    await sleep(50);
    assert.equal(slow.a.health().lastDecision?.reason, "synthesis_timeout");
    assert.equal(slow.json[0]?.type, "ui.notice");

    const long = harness({ synthesize: async () => ({ pcm24k: Buffer.alloc(48000 * 13) }) });
    long.a.submit({ source: "heartbeat", text: "喝口水吧", speak: true });
    await tick();
    assert.equal(long.audio.length, 0);
    assert.equal(long.a.health().lastDecision?.reason, "audio_too_long");
  });

  it("holds worker results while away, gives them priority, and expires after 30 minutes", async () => {
    const h = harness({ mode: "results" });
    h.p.verdict = "likely_away";
    h.a.submit({ source: "worker", key: "w1", text: "我想好了。", speak: true });
    await tick();
    assert.equal(h.a.health().queued, 1);
    assert.equal(h.audio.length, 0);
    h.p.verdict = "present";
    h.gates.dnd = true;
    await h.a.pump();
    assert.equal(h.audio.length, 0);
    h.gates.dnd = false;
    await h.a.pump();
    await tick();
    assert.equal(h.audio.length, 2);
    assert.equal(h.a.health().dailySpokenCount, 0);

    const e = harness();
    e.gates.dnd = true;
    e.a.submit({ source: "worker", text: "我想好了。", speak: true });
    await tick();
    e.clock.now = new Date(e.clock.now.getTime() + 30 * 60_000);
    e.gates.dnd = false;
    await e.a.pump();
    assert.equal(e.a.health().queued, 0);
    assert.equal(e.a.health().lastDecision?.reason, "expired");
    assert.equal(e.audio.length, 0);

    const pr = harness();
    pr.a.submit({ source: "heartbeat", text: "喝口水吧", speak: true });
    await tick();
    // The heartbeat may already be playing; a worker arriving during synthesis preempts it.
    const p2 = harness({
      synthesize: (text) =>
        text === "喝口水吧" ? new Promise(() => {}) : Promise.resolve({ pcm24k: Buffer.alloc(960) })
    });
    p2.a.submit({ source: "heartbeat", text: "喝口水吧", speak: true });
    await tick();
    p2.a.submit({ source: "worker", text: "我想好了。", speak: true });
    await tick();
    assert.equal(p2.audio.length, 1);
    assert.ok(p2.json.some((m) => m.type === "ui.assistant_caption" && m.delta === "我想好了。"));
  });
});

describe("KWS announcement gating", () => {
  it("drops idle audio and delayed wakes, then flushes with silence", async () => {
    const k = new WakeWordDetector({ enabled: false, log: () => {} });
    const fed: Buffer[] = [];
    k.feedPcm16k = (pcm: Buffer) => { fed.push(pcm); };
    let wakes = 0;
    k.on("wake", () => { wakes++; });
    const internal = k as unknown as { handleLine(line: string): void };

    k.gateForAnnouncement(30, 30);
    const voice = Buffer.alloc(640, 1);
    k.feedIdlePcm16k(voice);
    internal.handleLine(JSON.stringify({ wake: true, keyword: "Soma" }));
    assert.equal(fed.length, 0);
    assert.equal(wakes, 0);

    await sleep(80);
    k.feedIdlePcm16k(voice);
    assert.equal(fed.length, 2);
    assert.equal(fed[0]!.length, 32000);
    assert.ok(fed[0]!.every((b) => b === 0));
    assert.equal(fed[1], voice);

    k.feedIdlePcm16k(voice);
    assert.equal(fed.length, 3);
    internal.handleLine(JSON.stringify({ wake: true, keyword: "Soma" }));
    assert.equal(wakes, 1);
  });
});

describe("gateway idle worker announcements", () => {
  async function gateway() {
    const dir = tmp();
    const cfg = loadConfig({
      configDir: dir,
      env: {
        SOMAX_QWEN_MODE: "mock",
        SOMAX_MEMORY_ENABLED: "false",
        SOMAX_MDNS_ENABLED: "false",
        SOMAX_CAFFEINATE: "false",
        SOMAX_WORKER_DIR: dir
      }
    });
    const worker = new WorkerRunner({ workerDir: dir });
    const p = { verdict: "likely_away" as PresenceVerdict };
    const synthesized: string[] = [];
    const server = new GatewayServer(cfg, {
      workerRunner: worker,
      log: () => {},
      announceSynthesize: async (text) => {
        synthesized.push(text);
        return { pcm24k: Buffer.alloc(48000) };
      },
      announcePresence: async () => presence(p.verdict),
      announceNow: () => new Date(2026, 11, 27, 14, 0)
    });
    const sent: Array<Record<string, unknown>> = [];
    const binary: Buffer[] = [];
    const s = server as any;
    s.deviceWs = {
      readyState: 1,
      send: (data: unknown, opts?: { binary?: boolean }) => {
        if (opts?.binary) binary.push(data as Buffer);
        else sent.push(JSON.parse(String(data)));
      },
      close: () => {}
    };
    s.devicePaired = true;
    cleanups.push(async () => {
      s.deviceWs = null;
      await server.stop();
    });
    return { server, s, worker, p, synthesized, sent, binary };
  }

  const rec = (taskId: string, status: TaskRecord["status"] = "done"): TaskRecord => ({
    taskId,
    text: "查天气",
    status,
    startedAt: Date.now()
  });

  it("queues idle results, announces once on return, and keeps progress and replays silent", async () => {
    const g = await gateway();
    g.worker.emit("task", g.worker.toUiTask(rec("t1", "running")), rec("t1", "running"));
    await tick();
    assert.equal(g.s.announcer.health().queued, 0);

    g.worker.emit("result", rec("t1"), "明天是晴天。");
    await tick();
    assert.equal(g.s.announcer.health().queued, 1);
    assert.equal(g.synthesized.length, 0);
    assert.ok(g.sent.some((m) => m.type === "ui.result"));

    g.p.verdict = "present";
    await g.s.announcer.pump();
    await tick();
    assert.deepEqual(g.synthesized, ["我想好了，明天是晴天。"]);
    assert.ok(g.binary.length > 0);
    assert.equal(g.s.callState, "idle");

    g.worker.emit("result", rec("t1"), "明天是晴天。");
    g.s.resendTaskScreen();
    await tick();
    assert.equal(g.synthesized.length, 1);

    // Starting a real conversation flushes the announcement before connecting.
    g.s.qwen.connect = async () => {
      assert.ok(g.sent.some((m) => m.type === "audio.flush"));
    };
    await g.s.startCall();
    const flush = g.sent.find((m) => m.type === "audio.flush");
    assert.ok(flush);
    assert.notEqual(flush!.response_id_hash, 0);
    assert.equal(g.s.announcer.busy, false);
  });

  it("merges a permission notice and its result into one announcement", async () => {
    const g = await gateway();
    g.p.verdict = "present";
    const r = rec("t2", "needs_user");
    g.worker.emit("notice", r, "这件事需要你在电脑上处理");
    g.worker.emit("result", r, "需要你在电脑上确认。");
    await tick();
    assert.deepEqual(g.synthesized, ["这件事需要你在电脑上处理一下。"]);
    assert.equal(g.s.announcer.health().queued, 0);
  });


  it("validates ui.audio and announce.stop", async () => {
    const { validateDeviceMessage } = await import("../src/protocol/validate.js");
    assert.equal(validateDeviceMessage({ type: "ui.audio", announce_mode: "results", speaker_enabled: false, volume: 40 }).ok, true);
    assert.equal(validateDeviceMessage({ type: "ui.audio", announce_mode: "loud", speaker_enabled: true, volume: 40 }).ok, false);
    assert.equal(validateDeviceMessage({ type: "ui.audio", announce_mode: "auto", speaker_enabled: "yes", volume: 40 }).ok, false);
    assert.equal(validateDeviceMessage({ type: "ui.audio", announce_mode: "auto", speaker_enabled: true, volume: 140 }).ok, false);
    assert.equal(validateDeviceMessage({ type: "announce.stop", reason: "tap" }).ok, true);
    assert.equal(validateDeviceMessage({ type: "announce.stop", reason: 3 }).ok, false);
  });

  it("applies device ui.audio to announcer mode, speaker and volume, and honours announce.stop", async () => {
    const g = await gateway();
    const send = (m: Record<string, unknown>) => g.s.handleDeviceText(JSON.stringify(m));
    send({ type: "ui.audio", announce_mode: "off", speaker_enabled: true, volume: 55 });
    assert.equal(g.s.announcer.mode, "off");
    assert.equal(g.s.volumeLevel, 55);
    g.p.verdict = "present";
    g.worker.emit("result", rec("p2a"), "明天是晴天。");
    await tick();
    assert.equal(g.synthesized.length, 0, "mode off keeps results silent");

    send({ type: "ui.audio", announce_mode: "results", speaker_enabled: false, volume: 55 });
    assert.equal(g.s.announcer.mode, "results");
    assert.equal(g.s.speakerEnabled, false);
    g.worker.emit("result", rec("p2b"), "明天有雨。");
    await tick();
    await g.s.announcer.pump();
    await tick();
    assert.equal(g.synthesized.length, 0, "muted speaker keeps results silent");

    send({ type: "ui.audio", announce_mode: "auto", speaker_enabled: true, volume: 0 });
    assert.equal(g.s.announcer.mode, "auto");
    assert.equal(g.s.volumeLevel, 0);

    send({ type: "ui.audio", announce_mode: "auto", speaker_enabled: true, volume: 60 });
    g.worker.emit("result", rec("p2c"), "任务完成了。");
    await tick();
    await g.s.announcer.pump();
    await tick();
    assert.equal(g.synthesized.length, 1);
    assert.equal(g.s.announcer.busy, true);
    send({ type: "announce.stop", reason: "tap" });
    assert.equal(g.s.announcer.busy, false);
    assert.ok(g.sent.some((m) => m.type === "audio.flush"));
    assert.equal(g.s.callState, "idle", "tap-to-stop never opens a call");
  });
});
