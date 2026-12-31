import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import WebSocket from "ws";
import { loadConfig } from "../src/config.js";
import { validateDeviceMessage } from "../src/protocol/validate.js";
import { Announcer } from "../src/audio/announcer.js";
import { Heartbeat } from "../src/proactive/heartbeat.js";
import { VisionWatch } from "../src/proactive/vision-watch.js";
import { MemoryHub } from "../src/memory/hub.js";
import { MemoryLlm } from "../src/memory/llm.js";
import { GatewayServer } from "../src/server/gateway-server.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function nightDate(): Date {
  // 23:30 local time (inside default 23:00-07:00 quiet hours)
  return new Date(2026, 11, 30, 23, 30, 0, 0);
}

describe("ui.audio quiet_hours_enabled control", () => {
  it("validates optional quiet_hours_enabled on ui.audio", () => {
    const ok1 = validateDeviceMessage({
      type: "ui.audio",
      announce_mode: "auto",
      speaker_enabled: true,
      volume: 60
    });
    assert.equal(ok1.ok, true);

    const ok2 = validateDeviceMessage({
      type: "ui.audio",
      announce_mode: "auto",
      speaker_enabled: true,
      volume: 60,
      quiet_hours_enabled: false
    });
    assert.equal(ok2.ok, true);

    const bad = validateDeviceMessage({
      type: "ui.audio",
      announce_mode: "auto",
      speaker_enabled: true,
      volume: 60,
      quiet_hours_enabled: "no"
    });
    assert.equal(bad.ok, false);
  });

  it("Announcer respects quietHours override when quiet hours are disabled at night", () => {
    let quietEnabled = true;
    const ann = new Announcer({
      mode: "auto",
      statePath: path.join(tmp("ann-qh-"), "announce.json"),
      synthesize: async () => Buffer.alloc(4800),
      getGates: () => ({
        deviceConnected: true,
        devicePaired: true,
        dnd: false,
        inCall: false,
        speakerEnabled: true
      }),
      getPresence: async () => ({
        verdict: "present",
        macIdleSeconds: 10,
        studyActive: true,
        reason: "active"
      }),
      sendJson: () => {},
      sendBinary: () => {},
      nextDownlinkSeq: () => 1,
      quietHours: (now) => quietEnabled && (now.getHours() >= 23 || now.getHours() < 7),
      now: nightDate
    });

    assert.equal(ann.blockReason("heartbeat"), "quiet_hours");
    quietEnabled = false;
    assert.equal(ann.blockReason("heartbeat"), null);
    assert.equal(ann.blockReason("vision"), null);
    quietEnabled = true;
    assert.equal(ann.blockReason("vision"), "quiet_hours");
  });

  it("Heartbeat bypasses 23:00-07:00 quiet hours when isQuietHoursEnabled returns false", async () => {
    const dir = tmp("hb-qh-");
    const config = loadConfig({
      configDir: dir,
      env: {
        SOMAX_QWEN_MODE: "mock",
        SOMAX_MEMORY_ENABLED: "true",
        SOMAX_MEMORY_LLM_PROVIDER: "mock",
        SOMAX_PROACTIVE_ENABLED: "false",
        SOMAX_KWS_ENABLED: "false",
        SOMAX_VISION_WATCH_ENABLED: "false"
      }
    });
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: async () =>
        JSON.stringify({ action: "bubble", text: "夜深了还在写代码呀", mood: "happy", speak: true })
    });
    const hub = await MemoryHub.create({ config, llm, log: () => {} });
    let quietEnabled = true;
    const hb = new Heartbeat({
      config,
      hub,
      llm,
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false }),
      send: () => {},
      log: () => {},
      now: nightDate,
      allowShortInterval: true,
      isQuietHoursEnabled: () => quietEnabled
    });

    assert.equal(hb.health().quietHoursEnabled, true);
    const r1 = await hb.tick();
    assert.equal(hb.health().lastSkipReason, "quiet_hours");
    assert.notEqual(r1, "bubble");

    quietEnabled = false;
    assert.equal(hb.health().quietHoursEnabled, false);
    const r2 = await hb.tick();
    assert.equal(r2, "bubble");
  });

  it("VisionWatch bypasses 23:00-07:00 quiet hours when isQuietHoursEnabled returns false", async () => {
    const dir = tmp("vw-qh-");
    const config = loadConfig({
      configDir: dir,
      env: { SOMAX_QWEN_MODE: "mock" }
    });
    let quietEnabled = true;
    const vw = new VisionWatch({
      config,
      capture: async () => ({ ok: true, width: 2, height: 2, rgb565: Buffer.alloc(8) }),
      isCameraEnabled: () => false,
      getGates: () => ({
        deviceConnected: true,
        devicePaired: true,
        dnd: false,
        inCall: false,
        announcerActive: false
      }),
      getPresence: async () => ({ macIdleSeconds: 5, studyActive: true }),
      announcer: {
        mode: () => "auto",
        context: () => ({ lastSpokenAt: null, heartbeatSpokenToday: 0, blockReason: null }),
        submit: () => {}
      },
      now: nightDate,
      autoStart: false,
      isQuietHoursEnabled: () => quietEnabled
    });

    assert.equal(vw.health().quietHoursEnabled, true);
    assert.equal(await vw.guardReason(), "quiet_hours");

    quietEnabled = false;
    assert.equal(vw.health().quietHoursEnabled, false);
    assert.equal(await vw.guardReason(), null);
  });

  it("GatewayServer updates quietHoursEnabled from ui.audio and exposes it on /health", async () => {
    const dir = tmp("gw-qh-");
    const config = loadConfig({
      configDir: dir,
      env: {
        SOMAX_QWEN_MODE: "mock",
        SOMAX_HOST: "127.0.0.1",
        SOMAX_PORT: "0",
        SOMAX_MDNS_ENABLED: "false",
        SOMAX_MEMORY_ENABLED: "false",
        SOMAX_HEARTBEAT_ENABLED: "false",
        SOMAX_PROACTIVE_ENABLED: "false"
      }
    });
    const gw = new GatewayServer(config);
    await gw.start();
    const port = gw.getPort();
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      ws.send(JSON.stringify({ type: "hello", protocol_version: 1, firmware_version: "0.1.0", device_id: "korvo-qh-1" }));
      await new Promise((r) => setTimeout(r, 40));
      ws.send(JSON.stringify({ type: "pair.request", code: gw.getPairingCode(), device_id: "korvo-qh-1" }));
      await new Promise((r) => setTimeout(r, 40));
      ws.send(
        JSON.stringify({
          type: "ui.audio",
          announce_mode: "auto",
          speaker_enabled: true,
          volume: 65,
          quiet_hours_enabled: false
        })
      );
      await new Promise((r) => setTimeout(r, 80));

      const res = await fetch(`http://127.0.0.1:${port}/health`);
      const health = (await res.json()) as {
        announce: { quietHoursEnabled: boolean };
        heartbeat: { quietHoursEnabled: boolean };
        visionWatch: { quietHoursEnabled: boolean };
      };
      assert.equal(health.announce.quietHoursEnabled, false);
      assert.equal(health.heartbeat.quietHoursEnabled, false);
      assert.equal(health.visionWatch.quietHoursEnabled, false);

      ws.send(
        JSON.stringify({
          type: "ui.audio",
          announce_mode: "auto",
          speaker_enabled: true,
          volume: 65,
          quiet_hours_enabled: true
        })
      );
      await new Promise((r) => setTimeout(r, 80));
      const res2 = await fetch(`http://127.0.0.1:${port}/health`);
      const health2 = (await res2.json()) as {
        announce: { quietHoursEnabled: boolean };
      };
      assert.equal(health2.announce.quietHoursEnabled, true);
      ws.terminate();
    } finally {
      await gw.stop();
    }
  });
});
