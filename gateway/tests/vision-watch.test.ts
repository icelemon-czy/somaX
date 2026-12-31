import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import {
  VisionWatch,
  bmpToGray,
  meanAbsDiff,
  parseVisionWatchDecision,
  type VisionWatchDeps,
  type VisionWatchGates
} from "../src/proactive/vision-watch.js";
import { Announcer, HEARTBEAT_SPEAK_COOLDOWN_MS, HEARTBEAT_SPEAK_DAILY_MAX } from "../src/audio/announcer.js";
import { HEARTBEAT_SPEAK_SYSTEM } from "../src/proactive/heartbeat.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function senseDirs(root: string): string[] {
  return fs.readdirSync(root).filter((n) => n.startsWith("lulu-sense-"));
}

/** 2x2 RGB565 big-endian frame (non-black). */
function frame(): Buffer {
  const px = [0xf800, 0x07e0, 0x001f, 0xffff];
  const b = Buffer.alloc(8);
  px.forEach((v, i) => {
    b[2 * i] = v >> 8;
    b[2 * i + 1] = v & 0xff;
  });
  return b;
}

interface Harness {
  vw: VisionWatch;
  clock: { now: Date };
  gates: VisionWatchGates;
  presence: { macIdleSeconds: number | null; studyActive: boolean };
  ann: { mode: "off" | "results" | "auto"; blockReason: string | null };
  captures: Array<{ keepCameraOn: boolean }>;
  looks: string[];
  submitted: Array<{ text: string; speak: boolean }>;
  sent: unknown[];
  nextGray: Uint8Array;
  lookReply: string;
  tempRoot: string;
  decodeError: boolean;
}

function harness(env: Record<string, string> = {}, over: Partial<VisionWatchDeps> = {}): Harness {
  const tempRoot = tmp("somax-vw-");
  const config = loadConfig({ configDir: tmp("somax-vw-cfg-"), env: { SOMAX_QWEN_MODE: "mock", ...env } });
  const h: Harness = {
    vw: null as unknown as VisionWatch,
    clock: { now: new Date(2026, 11, 30, 14, 0, 0) },
    gates: { deviceConnected: true, devicePaired: true, dnd: false, inCall: false, announcerActive: false },
    presence: { macIdleSeconds: 5, studyActive: true },
    ann: { mode: "auto", blockReason: null },
    captures: [],
    looks: [],
    submitted: [],
    sent: [],
    nextGray: new Uint8Array(32 * 24).fill(100),
    lookReply: '{"action":"speak","text":"你回来啦，今天忙得怎么样？","mood":"happy","speak":true}',
    tempRoot,
    decodeError: false
  };
  h.vw = new VisionWatch({
    config,
    tempRoot,
    autoStart: false,
    now: () => h.clock.now,
    capture: async (o) => {
      h.captures.push(o);
      return { ok: true, data: frame(), width: 2, height: 2, format: "rgb565be" };
    },
    isCameraEnabled: () => false,
    getGates: () => h.gates,
    getPresence: async () => h.presence,
    announcer: {
      mode: () => h.ann.mode,
      context: () => ({ lastSpokenAt: null, heartbeatSpokenToday: 0, blockReason: h.ann.blockReason }),
      submit: (d) => {
        h.submitted.push({ text: d.text, speak: d.speak });
      }
    },
    decodeFrame: async () => {
      if (h.decodeError) throw new Error("decode boom");
      return h.nextGray;
    },
    look: async (_p, q) => {
      h.looks.push(q);
      return { ok: true, text: h.lookReply };
    },
    send: (m) => h.sent.push(m),
    ...over
  });
  return h;
}

function advance(h: Harness, ms: number): void {
  h.clock.now = new Date(h.clock.now.getTime() + ms);
}

describe("vision watch config", () => {
  it("has 30s / 0.08 / 3min defaults and clamps", () => {
    const c = loadConfig({ configDir: tmp("somax-vw-cfg-"), env: {} });
    assert.equal(c.visionWatchEnabled, true);
    assert.equal(c.visionWatchIntervalMs, 30_000);
    assert.equal(c.visionWatchDiffThreshold, 0.08);
    assert.equal(c.visionWatchFallbackMs, 180_000);
    assert.equal(c.announceCooldownMs, 300_000);
    assert.equal(c.announceDailyCap, 24);
    const c2 = loadConfig({
      configDir: tmp("somax-vw-cfg-"),
      env: {
        LULU_VISION_WATCH_INTERVAL_MS: "2000",
        SOMAX_VISION_WATCH_DIFF_THRESHOLD: "0.9",
        SOMAX_VISION_WATCH_ENABLED: "false",
        SOMAX_ANNOUNCE_COOLDOWN_MS: "180000"
      }
    });
    assert.equal(c2.visionWatchIntervalMs, 10_000);
    assert.equal(c2.visionWatchDiffThreshold, 0.5);
    assert.equal(c2.visionWatchEnabled, false);
    assert.equal(c2.announceCooldownMs, 180_000);
  });
});

describe("frame diff", () => {
  it("computes normalized mean absolute difference", () => {
    const a = new Uint8Array([0, 0, 0, 0]);
    assert.equal(meanAbsDiff(a, a), 0);
    assert.equal(meanAbsDiff(a, new Uint8Array([255, 255, 255, 255])), 1);
    assert.ok(Math.abs(meanAbsDiff(a, new Uint8Array([51, 0, 0, 0])) - 0.05) < 1e-9);
    assert.equal(meanAbsDiff(a, new Uint8Array([1])), 1);
  });

  it("parses a 24-bit BMP written like sips (top-down)", () => {
    const w = 2, h = 2;
    const stride = 8;
    const buf = Buffer.alloc(54 + stride * h);
    buf.write("BM", 0, "ascii");
    buf.writeUInt32LE(54, 10);
    buf.writeUInt32LE(40, 14);
    buf.writeInt32LE(w, 18);
    buf.writeInt32LE(-h, 22);
    buf.writeUInt16LE(1, 26);
    buf.writeUInt16LE(24, 28);
    buf.writeUInt32LE(0, 30);
    // pixel (0,0) white, others black
    buf[54 + 0] = 255; buf[54 + 1] = 255; buf[54 + 2] = 255;
    const r = bmpToGray(buf);
    assert.equal(r.width, 2);
    assert.equal(r.height, 2);
    assert.equal(r.gray[0], 255);
    assert.equal(r.gray[1], 0);
  });

  it("skips the vision model below threshold and calls it above threshold", async () => {
    const h = harness();
    assert.equal(await h.vw.tick(), "speak"); // first frame always looks
    assert.equal(h.looks.length, 1);
    advance(h, 30_000);
    h.nextGray = new Uint8Array(32 * 24).fill(105); // diff ~0.02
    h.lookReply = '{"action":"quiet"}';
    assert.equal(await h.vw.tick(), "diff_below_threshold");
    assert.equal(h.looks.length, 1);
    assert.equal(h.vw.health().diffSkippedCount, 1);
    advance(h, 30_000);
    h.nextGray = new Uint8Array(32 * 24).fill(160); // big change
    assert.equal(await h.vw.tick(), "quiet");
    assert.equal(h.looks.length, 2);
    assert.equal(h.captures.length, 3);
    assert.deepEqual(h.captures[0], { keepCameraOn: false });
    assert.equal(senseDirs(h.tempRoot).length, 0);
  });

  it("looks again after the fallback interval even without change", async () => {
    const h = harness();
    h.lookReply = '{"action":"quiet"}';
    await h.vw.tick();
    advance(h, 60_000);
    assert.equal(await h.vw.tick(), "diff_below_threshold");
    advance(h, 130_000); // 190s since last look
    assert.equal(await h.vw.tick(), "quiet");
    assert.equal(h.looks.length, 2);
  });
});

describe("vision watch guards", () => {
  const cases: Array<[string, (h: Harness) => void]> = [
    ["disconnected", (h) => { h.gates.deviceConnected = false; }],
    ["unpaired", (h) => { h.gates.devicePaired = false; }],
    ["dnd", (h) => { h.gates.dnd = true; }],
    ["in_call", (h) => { h.gates.inCall = true; }],
    ["announcer_active", (h) => { h.gates.announcerActive = true; }],
    ["quiet_hours", (h) => { h.clock.now = new Date(2026, 11, 30, 23, 30, 0); }],
    ["not_present", (h) => { h.presence = { macIdleSeconds: 1200, studyActive: false }; }]
  ];
  for (const [reason, setup] of cases) {
    it("skips capture when " + reason, async () => {
      const h = harness();
      setup(h);
      assert.equal(await h.vw.tick(), reason);
      assert.equal(h.captures.length, 0);
      assert.equal(h.vw.health().lastSkipReason, reason);
    });
  }

  it("does not count study Wi-Fi activity as presence when the Mac is idle", async () => {
    const h = harness();
    h.presence = { macIdleSeconds: 5000, studyActive: true };
    assert.equal(await h.vw.tick(), "not_present");
    assert.equal(h.captures.length, 0);
  });

  it("still captures but skips the vision model during spoken cooldown", async () => {
    const h = harness();
    h.ann.blockReason = "spoken_cooldown";
    assert.equal(await h.vw.tick(), "spoken_spoken_cooldown");
    assert.equal(h.captures.length, 1);
    assert.equal(h.looks.length, 0);
    h.ann.blockReason = null;
    advance(h, 30_000);
    assert.equal(await h.vw.tick(), "speak"); // first look happens right after cooldown
    assert.equal(h.looks.length, 1);
  });

  it("does not overlap ticks", async () => {
    let release: () => void = () => {};
    const h = harness({}, {
      capture: () => new Promise((resolve) => {
        release = () => resolve({ ok: true, data: frame(), width: 2, height: 2, format: "rgb565be" });
      })
    });
    const first = h.vw.tick();
    await new Promise((r) => setImmediate(r));
    assert.equal(await h.vw.tick(), "busy");
    release();
    await first;
  });
});

describe("vision watch output", () => {
  it("speaks by default, sends mood, and avoids repeating itself", async () => {
    const h = harness();
    h.lookReply = '{"action":"speak","text":"刚伸了个懒腰呀","mood":"sleepy"}';
    assert.equal(await h.vw.tick(), "speak");
    assert.deepEqual(h.submitted[0], { text: "刚伸了个懒腰呀", speak: true });
    assert.deepEqual(h.sent[0], { type: "ui.mood", mood: "sleepy", hour: 14 });
    advance(h, 200_000);
    assert.equal(await h.vw.tick(), "quiet");
    assert.equal(h.vw.health().lastSkipReason, "duplicate");
    assert.equal(h.submitted.length, 1);
  });

  it("drops lines containing the wake word", async () => {
    const h = harness();
    h.lookReply = '{"action":"speak","text":"我是 Soma"}';
    assert.equal(await h.vw.tick(), "quiet");
    assert.equal(h.submitted.length, 0);
  });

  it("parses decisions and caps text length", () => {
    assert.deepEqual(parseVisionWatchDecision("blah"), { action: "quiet", speak: false });
    assert.deepEqual(parseVisionWatchDecision('{"action":"quiet"}'), { action: "quiet", speak: false });
    const d = parseVisionWatchDecision('好的 {"action":"speak","text":"' + "字".repeat(40) + '","mood":"curious","speak":false}');
    assert.equal(d.action, "speak");
    assert.equal(Array.from(d.text ?? "").length, 28);
    assert.equal(d.speak, false);
    assert.equal(d.mood, "curious");
  });

  it("deletes temp files even when decoding fails", async () => {
    const h = harness();
    h.decodeError = true;
    assert.equal(await h.vw.tick(), "error");
    assert.equal(senseDirs(h.tempRoot).length, 0);
  });
});

describe("unlocked proactive speaking", () => {
  it("removes the silent-by-default rules from the heartbeat speak prompt", () => {
    assert.ok(!HEARTBEAT_SPEAK_SYSTEM.includes("正在专注工作"));
    assert.ok(!HEARTBEAT_SPEAK_SYSTEM.includes("私人细节"));
    assert.ok(!HEARTBEAT_SPEAK_SYSTEM.includes("大多数心跳都应该保持安静"));
    assert.ok(HEARTBEAT_SPEAK_SYSTEM.includes("默认 speak 为 true"));
  });

  it("uses a 5 minute cooldown and 24/day cap, shared by heartbeat and vision", async () => {
    assert.equal(HEARTBEAT_SPEAK_COOLDOWN_MS, 300_000);
    assert.equal(HEARTBEAT_SPEAK_DAILY_MAX, 24);
    const clock = { now: new Date(2026, 11, 30, 10, 0, 0) };
    const a = new Announcer({
      mode: "auto",
      synthesize: async () => ({ pcm24k: Buffer.alloc(24000) }),
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false, speakerEnabled: true }),
      getPresence: async () => ({ verdict: "present", macIdleSeconds: 1, csi: null, summary: "" }),
      sendJson: () => {},
      sendBinary: () => {},
      nextDownlinkSeq: () => 1,
      now: () => clock.now
    });
    a.submit({ source: "vision", text: "刚伸了个懒腰呀", speak: true });
    for (let i = 0; i < 10; i++) await new Promise<void>((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 900));
    assert.equal(a.health().dailySpokenCount, 1);
    assert.equal(a.blockReason("heartbeat"), "spoken_cooldown");
    clock.now = new Date(clock.now.getTime() + 4 * 60_000);
    assert.equal(a.blockReason("vision"), "spoken_cooldown");
    clock.now = new Date(clock.now.getTime() + 61_000);
    assert.equal(a.blockReason("vision"), null);
    a.stop();
  });
});
