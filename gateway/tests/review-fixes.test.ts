import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import type { GatewayConfig } from "../src/config.js";
import { loadConfig } from "../src/config.js";
import { MemoryLlm } from "../src/memory/llm.js";
import { Heartbeat, type HeartbeatOutbound } from "../src/proactive/heartbeat.js";
import { VisionWatch, type VisionWatchDeps, type VisionWatchGates } from "../src/proactive/vision-watch.js";
import { Announcer, type AnnounceGates } from "../src/audio/announcer.js";
import { GatewayServer } from "../src/server/gateway-server.js";

function baseConfig(overrides: Partial<GatewayConfig> = {}): GatewayConfig {
  return {
    port: 0,
    host: "127.0.0.1",
    qwenMode: "mock",
    pairingToken: "tok",
    dashscopeApiKey: "",
    workerCwd: "/tmp",
    heartbeatEnabled: true,
    heartbeatIntervalMs: 15 * 60_000,
    heartbeatCooldownMs: 30 * 60_000,
    heartbeatQuietStartHour: 23,
    heartbeatQuietEndHour: 7,
    ...overrides
  } as GatewayConfig;
}

function mockLlm(replies: string[]): MemoryLlm {
  let i = 0;
  const llm = new MemoryLlm({ provider: "mock", url: "", model: "mock" });
  llm.complete = async () => ({ ok: true, text: replies[Math.min(i++, replies.length - 1)] ?? '{"action":"quiet"}' });
  return llm;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe("review fixes: return greeting", () => {
  it("does not greet right after a normal heartbeat bubble (shared bubble cooldown)", async () => {
    let cur = new Date("2026-12-31T10:00:00+08:00");
    const sent: HeartbeatOutbound[] = [];
    const hb = new Heartbeat({
      config: baseConfig(),
      hub: null,
      llm: mockLlm([
        '{"action":"bubble","text":"早呀，今天是跨年夜呢","mood":"happy"}',
        '{"action":"bubble","text":"欢迎回来，今天可是跨年夜呢。","mood":"happy"}'
      ]),
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false }),
      send: (m) => sent.push(m),
      now: () => cur,
      log: () => {}
    });
    assert.equal(await hb.tick(), "bubble");
    cur = new Date(cur.getTime() + 20_000);
    assert.equal(await hb.triggerReturnGreeting("csi_motion", 35), "skipped");
    assert.equal(hb.state.lastSkipReason, "cooldown");
    assert.equal(sent.filter((m) => m.type === "ui.notice").length, 1);
  });

  it("records lastBubbleAt when a return greeting fires, so the next heartbeat waits", async () => {
    let cur = new Date("2026-12-31T10:00:00+08:00");
    const hb = new Heartbeat({
      config: baseConfig(),
      hub: null,
      llm: mockLlm(['{"action":"bubble","text":"欢迎回来呀","mood":"happy"}']),
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false }),
      send: () => {},
      now: () => cur,
      log: () => {}
    });
    assert.equal(await hb.triggerReturnGreeting("mac_activity", 40), "bubble");
    assert.equal(hb.state.lastBubbleAt, cur.getTime());
    cur = new Date(cur.getTime() + 60_000);
    assert.ok(["quiet", "mood"].includes(await hb.tick()));
    assert.equal(hb.state.lastSkipReason, "cooldown");
  });

  it("raw CSI flicker (empty/moving) never marks away or triggers a return greeting", async () => {
    let cur = new Date("2026-12-31T10:00:00+08:00");
    const sent: HeartbeatOutbound[] = [];
    const hb = new Heartbeat({
      config: baseConfig(),
      hub: null,
      llm: mockLlm(['{"action":"bubble","text":"欢迎回来","mood":"happy"}']),
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false }),
      send: (m) => sent.push(m),
      now: () => cur,
      log: () => {}
    });
    for (let i = 0; i < 10; i++) {
      hb.noteRoomMotion("study", "empty", cur.getTime());
      cur = new Date(cur.getTime() + 5 * 60_000);
      hb.noteRoomMotion("study", "moving", cur.getTime());
      hb.noteRoomMotion("study", "likely_away", cur.getTime());
    }
    await sleep(10);
    assert.equal(hb.state.lastAwayAt, null);
    assert.equal(hb.state.lastReturnGreetingAt, null);
    assert.equal(sent.filter((m) => m.type === "ui.notice").length, 0);

    // A real Mac-idle away period (>= 30 min) followed by smoothed "present" may greet.
    hb.updateDeskActivity(40 * 60, cur.getTime());
    assert.notEqual(hb.state.lastAwayAt, null);
    hb.noteRoomMotion("study", "present", cur.getTime());
    await sleep(20);
    assert.equal(sent.filter((m) => m.type === "ui.notice").length, 1);
  });
});

describe("review fixes: follow-ups are consumed only on delivery", () => {
  it("keeps the follow-up when the announcer drops the line (cooldown/DND)", async () => {
    const pending = ["问问昨天调试的蓝牙音箱修好了没"];
    const consumed: string[] = [];
    const hb = new Heartbeat({
      config: baseConfig(),
      hub: null,
      llm: mockLlm(['{"action":"bubble","text":"昨天那个蓝牙音箱修好了吗？","followup_index":1}']),
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false }),
      send: () => {},
      now: () => new Date("2026-12-31T15:00:00+08:00"),
      log: () => {},
      getPendingFollowUps: () => pending.filter((p) => !consumed.includes(p)),
      consumeFollowUp: (p) => consumed.push(p),
      announce: {
        isEnabled: () => true,
        context: () => ({ lastSpokenAt: null, heartbeatSpokenToday: 0, blockReason: "spoken_cooldown" }),
        // Simulates Announcer dropping the line: onDelivered is never called.
        submit: () => {}
      }
    });
    assert.equal(await hb.tick(), "bubble");
    assert.deepEqual(consumed, []);
  });

  it("consumes the follow-up once the announcer reports delivery", async () => {
    const consumed: string[] = [];
    const hb = new Heartbeat({
      config: baseConfig(),
      hub: null,
      llm: mockLlm(['{"action":"bubble","text":"昨天那个蓝牙音箱修好了吗？","followup_index":1}']),
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false }),
      send: () => {},
      now: () => new Date("2026-12-31T15:00:00+08:00"),
      log: () => {},
      getPendingFollowUps: () => ["问问昨天调试的蓝牙音箱修好了没"],
      consumeFollowUp: (p) => consumed.push(p),
      announce: {
        isEnabled: () => true,
        context: () => ({ lastSpokenAt: null, heartbeatSpokenToday: 0, blockReason: null }),
        submit: (d) => d.onDelivered?.(true)
      }
    });
    assert.equal(await hb.tick(), "bubble");
    assert.deepEqual(consumed, ["问问昨天调试的蓝牙音箱修好了没"]);
  });

  it("Announcer calls onDelivered only for spoken lines or unblocked silent bubbles", async () => {
    const gates: AnnounceGates = { deviceConnected: true, devicePaired: true, dnd: false, inCall: false, speakerEnabled: true };
    const clock = { now: new Date(2026, 11, 31, 14, 0, 0) };
    const a = new Announcer({
      mode: "auto",
      synthesize: async () => ({ pcm24k: Buffer.alloc(960 * 2) }),
      getGates: () => ({ ...gates }),
      getPresence: async () => ({ verdict: "present", macIdleSeconds: null, csi: null, summary: "" }),
      sendJson: () => {},
      sendBinary: () => {},
      nextDownlinkSeq: () => 1,
      quietHours: () => false,
      now: () => clock.now,
      log: () => {}
    });
    try {
      const got: boolean[] = [];
      a.submit({ source: "heartbeat", text: "喝口水吧", speak: true, onDelivered: (s) => got.push(s) });
      for (let i = 0; i < 50 && got.length === 0; i++) await sleep(10);
      assert.deepEqual(got, [true]);

      // Within spoken cooldown -> dropped to screen, not delivered.
      const dropped: boolean[] = [];
      a.submit({ source: "vision", text: "刚伸了个懒腰呀", speak: true, onDelivered: (s) => dropped.push(s) });
      await sleep(30);
      assert.deepEqual(dropped, []);

      // Model chose silence -> shown as bubble -> delivered silently.
      const silent: boolean[] = [];
      a.submit({ source: "heartbeat", text: "下午光线真好", speak: false, onDelivered: (s) => silent.push(s) });
      assert.deepEqual(silent, [false]);

      // DND -> dropped.
      gates.dnd = true;
      const dnd: boolean[] = [];
      a.submit({ source: "heartbeat", text: "休息一下吧", speak: false, onDelivered: (s) => dnd.push(s) });
      assert.deepEqual(dnd, []);
    } finally {
      a.stop();
    }
  });
});

function frame(): Buffer {
  const px = [0xf800, 0x07e0, 0x001f, 0xffff];
  const b = Buffer.alloc(8);
  px.forEach((v, i) => {
    b[2 * i] = v >> 8;
    b[2 * i + 1] = v & 0xff;
  });
  return b;
}

describe("review fixes: vision watch", () => {
  function harness(over: Partial<VisionWatchDeps> = {}) {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "somax-vwfix-"));
    const config = loadConfig({ configDir: fs.mkdtempSync(path.join(os.tmpdir(), "somax-vwfix-cfg-")), env: { SOMAX_QWEN_MODE: "mock" } });
    const h = {
      gates: { deviceConnected: true, devicePaired: true, dnd: false, inCall: false, announcerActive: false } as VisionWatchGates,
      presence: { macIdleSeconds: 5 as number | null, studyActive: true },
      captures: 0,
      looks: 0,
      submitted: [] as Array<{ text: string; onDelivered?: (s: boolean) => void }>,
      sent: [] as unknown[],
      lookHook: null as null | (() => void),
      tempRoot
    };
    const vw = new VisionWatch({
      config,
      tempRoot,
      autoStart: false,
      now: () => new Date(2026, 11, 31, 14, 0, 0),
      capture: async () => {
        h.captures++;
        return { ok: true, data: frame(), width: 2, height: 2, format: "rgb565be" };
      },
      isCameraEnabled: () => false,
      getGates: () => h.gates,
      getPresence: async () => h.presence,
      announcer: {
        mode: () => "auto",
        context: () => ({ lastSpokenAt: null, heartbeatSpokenToday: 0, blockReason: null }),
        submit: (d) => {
          h.submitted.push({ text: d.text, onDelivered: d.onDelivered });
        }
      },
      decodeFrame: async () => new Uint8Array(32 * 24).fill(100),
      look: async () => {
        h.looks++;
        h.lookHook?.();
        return { ok: true, text: '{"action":"speak","text":"刚伸了个懒腰呀","mood":"sleepy","speak":true}' };
      },
      send: (m) => h.sent.push(m),
      log: () => {},
      ...over
    });
    return { vw, h };
  }

  it("skips when the Mac is idle even if study Wi-Fi sensing reports moving/present", async () => {
    const { vw, h } = harness();
    h.presence = { macIdleSeconds: 21 * 60, studyActive: true };
    assert.equal(await vw.tick(), "not_present");
    h.presence = { macIdleSeconds: null, studyActive: true };
    assert.equal(await vw.tick(), "not_present");
    assert.equal(h.captures, 0);
    h.presence = { macIdleSeconds: 60, studyActive: false };
    assert.equal(await vw.tick(), "speak");
  });

  it("re-checks gates after the vision model returns and sends no mood when DND/call starts", async () => {
    for (const close of [(g: VisionWatchGates) => { g.dnd = true; }, (g: VisionWatchGates) => { g.inCall = true; }]) {
      const { vw, h } = harness();
      h.lookHook = () => close(h.gates);
      const r = await vw.tick();
      assert.ok(r === "dnd" || r === "in_call", r);
      assert.equal(h.looks, 1);
      assert.equal(h.sent.length, 0);
      assert.equal(h.submitted.length, 0);
    }
  });

  it("counts spokenCount only when the announcer reports the line was spoken", async () => {
    const { vw, h } = harness();
    assert.equal(await vw.tick(), "speak");
    assert.equal(vw.health().spokenCount, 0);
    h.submitted[0]!.onDelivered?.(false);
    assert.equal(vw.health().spokenCount, 0);
    h.submitted[0]!.onDelivered?.(true);
    assert.equal(vw.health().spokenCount, 1);
  });
});

describe("review fixes: serialized snapshots", () => {
  it("queues an interactive snapshot behind an in-flight background snapshot", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-snapq-"));
    const server = new GatewayServer({
      host: "127.0.0.1",
      port: 0,
      pairingToken: "tok_snapq",
      autoPair: true,
      qwenMode: "mock",
      qwenUrl: "",
      qwenModel: "mock",
      dashscopeApiKey: "",
      workerDir: tmpDir,
      statePath: path.join(tmpDir, "state.json"),
      mdnsEnabled: false,
      configDir: tmpDir,
      memoryEnabled: false,
      proactiveEnabled: false,
      kwsEnabled: false
    } as unknown as GatewayConfig, { log: () => {} });
    await server.start();
    const port = server.actualPort;
    const ws = new WebSocket("ws://127.0.0.1:" + String(port) + "/ws");
    const captures: string[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      ws.on("message", (data, isBinary) => {
        if (isBinary) return;
        const m = JSON.parse(data.toString("utf8")) as Record<string, unknown>;
        if (m.type === "device.control" && m.action === "capture_photo") captures.push(String(m.request_id));
      });
      ws.send(JSON.stringify({ type: "hello", protocol_version: 1, firmware_version: "test", device_id: "korvo1-test", token: "tok_snapq" }));
      await sleep(100);

      const bg = server.requestDeviceSnapshot({ keepCameraOn: false, timeoutMs: 4000 });
      const fg = server.requestDeviceSnapshot({ keepCameraOn: true, timeoutMs: 4000 });
      await sleep(150);
      assert.equal(captures.length, 1, "second request must wait for the first");

      const upload = (id: string) =>
        fetch("http://127.0.0.1:" + port + "/device/snapshot?req_id=" + id + "&w=2&h=2&fmt=rgb565be", { method: "POST", body: frame() });
      assert.equal((await upload(captures[0]!)).status, 200);
      assert.equal((await bg).ok, true);
      await sleep(150);
      assert.equal(captures.length, 2, "interactive request is sent right after the first finishes");
      assert.notEqual(captures[1], captures[0]);
      assert.equal((await upload(captures[1]!)).status, 200);
      assert.equal((await fg).ok, true);
    } finally {
      ws.terminate();
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
