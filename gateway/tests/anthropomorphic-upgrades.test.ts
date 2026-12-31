import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GatewayConfig } from "../src/config.js";
import { MemoryHub } from "../src/memory/hub.js";
import { MemoryLlm } from "../src/memory/llm.js";
import {
  Heartbeat,
  HEARTBEAT_RETURN_AWAY_MIN_MS,
  HEARTBEAT_RETURN_COOLDOWN_MS,
  parseHeartbeatDecision,
  type HeartbeatOutbound
} from "../src/proactive/heartbeat.js";
import { classifyActivity, continuousActiveMinutes } from "../src/proactive/sensors/activity.js";
import { moodFromTone } from "../src/protocol/mood.js";
import { deviceControlSkill } from "../src/skills/builtin/device-control.js";
import type { SkillContext } from "../src/skills/types.js";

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

function mockLlm(replies: string[]): { llm: MemoryLlm; prompts: string[] } {
  const prompts: string[] = [];
  let i = 0;
  const llm = new MemoryLlm({
    provider: "mock",
    url: "",
    model: "mock"
  });
  llm.complete = async (_sys: string, user: string) => {
    prompts.push(user);
    const text = replies[Math.min(i++, replies.length - 1)] ?? '{"action":"quiet"}';
    return { ok: true, text };
  };
  return { llm, prompts };
}

describe("Phase 1 & 2 anthropomorphic upgrades", () => {
  it("moodFromTone avoids false curious on neutral 吗/呢/？ questions", () => {
    assert.equal(moodFromTone("需要我帮你做什么吗？"), null);
    assert.equal(moodFromTone("要我帮你打开地图吗？"), null);
    assert.equal(moodFromTone("现在几点了？"), null);
    assert.equal(moodFromTone("外面好像下雨了呢"), null);
    assert.equal(moodFromTone("你今天过得怎么样？"), "curious");
    assert.equal(moodFromTone("咦，居然这么快就跑通了"), "curious");
    assert.equal(moodFromTone("已经很晚了，早点睡吧"), "sleepy");
    assert.equal(moodFromTone("欢迎回来！"), "happy");
  });

  it("persists HeartbeatState atomically to disk and restores after restart", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-hb-state-"));
    const statePath = path.join(dir, "heartbeat-state.json");
    const fixedNow = new Date("2026-12-30T14:30:00+08:00");
    const { llm } = mockLlm([]);

    const hb1 = new Heartbeat({
      config: baseConfig(),
      hub: null,
      llm,
      statePath,
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false }),
      send: () => {},
      now: () => fixedNow,
      log: () => {}
    });
    hb1.noteInteraction("user", "你好呀");
    hb1.state.recentThoughts.push("下午阳光不错");
    hb1.state.continuousActiveMinutes = 52;
    hb1.savePersistedState();

    assert.ok(fs.existsSync(statePath));
    const mode = fs.statSync(statePath).mode & 0o777;
    assert.equal(mode, 0o600);

    const hb2 = new Heartbeat({
      config: baseConfig(),
      hub: null,
      llm,
      statePath,
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false }),
      send: () => {},
      now: () => fixedNow,
      log: () => {}
    });
    assert.equal(hb2.state.energy, hb1.state.energy);
    assert.equal(hb2.state.lastInteractionAt, fixedNow.getTime());
    assert.deepEqual(hb2.state.recentThoughts, ["下午阳光不错"]);
    assert.equal(hb2.state.continuousActiveMinutes, 52);

    // Corrupt file should not crash startup
    fs.writeFileSync(statePath, "{not-json", "utf8");
    const hb3 = new Heartbeat({
      config: baseConfig(),
      hub: null,
      llm,
      statePath,
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false }),
      send: () => {},
      now: () => fixedNow,
      log: () => {}
    });
    assert.ok(hb3.state.energy > 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("tracks continuous desk active duration and resets when away >= 300s", () => {
    const t0 = 1_700_000_000_000;
    const r1 = classifyActivity(10, { lastClass: null, returnedAt: null }, t0);
    assert.equal(continuousActiveMinutes(r1.next, t0), 0);
    const r2 = classifyActivity(15, r1.next, t0 + 65 * 60_000);
    assert.equal(continuousActiveMinutes(r2.next, t0 + 65 * 60_000), 65);
    const r3 = classifyActivity(320, r2.next, t0 + 75 * 60_000);
    assert.equal(r3.cls, "away");
    assert.equal(continuousActiveMinutes(r3.next, t0 + 75 * 60_000), 0);
  });

  it("surfaces pending memory follow-ups in Heartbeat prompt and marks them consumed", async () => {
    const memDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-mem-fu-"));
    const hub = await MemoryHub.create({
      config: baseConfig({ memoryEnabled: true, memoryDir: memDir }),
      log: () => {}
    });
    const st = hub.store.readProactive();
    st.pendingFollowUps.push("问问昨天调试的蓝牙音箱修好了没");
    st.pendingFollowUps.push("周末去公园散步计划");
    hub.store.writeProactive(st);

    const { llm, prompts } = mockLlm([
      '{"action":"bubble","text":"对了，昨天那个蓝牙音箱修好了吗？","mood":"curious","followup_index":1}'
    ]);
    const sent: HeartbeatOutbound[] = [];
    const now = new Date("2026-12-30T15:00:00+08:00");
    const hb = new Heartbeat({
      config: baseConfig(),
      hub,
      llm,
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: false, inCall: false }),
      send: (m) => sent.push(m),
      now: () => now,
      log: () => {}
    });

    const parsed = parseHeartbeatDecision('{"action":"bubble","text":"测试","followup_index":2}');
    assert.equal(parsed.followupIndex, 2);

    const action = await hb.tick();
    assert.equal(action, "bubble");
    assert.ok(prompts[0]?.includes("待跟进的小事"));
    assert.ok(prompts[0]?.includes("1. 问问昨天调试的蓝牙音箱修好了没"));
    assert.deepEqual(hub.getPendingFollowUps(), ["周末去公园散步计划"]);
    assert.equal(hub.store.readProactive().history.length, 1);

    fs.rmSync(memDir, { recursive: true, force: true });
  });

  it("triggers study return greeting after >= 30 min away and enforces cooldown/DND/quiet guards", async () => {
    let cur = new Date("2026-12-30T16:00:00+08:00");
    let dnd = false;
    const sent: HeartbeatOutbound[] = [];
    const { llm, prompts } = mockLlm([
      '{"action":"bubble","text":"欢迎回来呀，先喝口水歇会儿。","mood":"happy"}',
      '{"action":"bubble","text":"又回来啦","mood":"happy"}'
    ]);
    const hb = new Heartbeat({
      config: baseConfig(),
      hub: null,
      llm,
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd, inCall: false }),
      send: (m) => sent.push(m),
      now: () => cur,
      log: () => {}
    });

    // Away for 35 minutes
    hb.noteRoomMotion("study", "empty", cur.getTime());
    cur = new Date(cur.getTime() + HEARTBEAT_RETURN_AWAY_MIN_MS + 5 * 60_000);

    // DND blocks greeting
    dnd = true;
    assert.equal(await hb.triggerReturnGreeting("csi_motion", 35), "skipped");
    assert.equal(hb.state.lastSkipReason, "dnd");
    assert.equal(sent.length, 0);

    // Clear DND -> greets once
    dnd = false;
    assert.equal(await hb.triggerReturnGreeting("csi_motion", 35), "bubble");
    assert.ok(prompts[0]?.includes("离开书房约 35 分钟后刚回来"));
    assert.ok(sent.some((m) => m.type === "ui.notice" && m.message.includes("欢迎回来")));

    // Within 2h cooldown -> blocked
    cur = new Date(cur.getTime() + 45 * 60_000);
    assert.equal(await hb.triggerReturnGreeting("csi_motion", 40), "skipped");
    assert.equal(hb.state.lastSkipReason, "return_cooldown");

    // Quiet hours (23:30) after cooldown -> blocked
    cur = new Date("2026-12-30T23:30:00+08:00");
    assert.ok(cur.getTime() - (hb.state.lastReturnGreetingAt ?? 0) >= HEARTBEAT_RETURN_COOLDOWN_MS);
    assert.equal(await hb.triggerReturnGreeting("csi_motion", 40), "skipped");
    assert.equal(hb.state.lastSkipReason, "quiet_hours");
  });

  it("control_device supports set_dnd and set_announce_mode", () => {
    const calls: Array<{ action: string; opts: unknown }> = [];
    const ctx = {
      sendDeviceControl: (action: string, opts?: unknown) => calls.push({ action, opts }),
      getDeviceState: () => ({
        cameraEnabled: false,
        volumeLevel: 70,
        speakerEnabled: true,
        dndEnabled: false,
        announceMode: "auto" as const
      })
    } as unknown as SkillContext;

    const r1 = deviceControlSkill.execute("control_device", { action: "set_dnd", enabled: true }, ctx);
    assert.equal((r1 as { ok: boolean }).ok, true);
    assert.deepEqual(calls[0], { action: "set_dnd", opts: { enabled: true } });

    const r2 = deviceControlSkill.execute("control_device", { action: "set_dnd", enabled: false }, ctx);
    assert.equal((r2 as { ok: boolean }).ok, true);

    const r3 = deviceControlSkill.execute("control_device", { action: "set_dnd" }, ctx);
    assert.equal((r3 as { ok: boolean }).ok, false);

    const r4 = deviceControlSkill.execute("control_device", { action: "set_announce_mode", announce_mode: "results" }, ctx);
    assert.equal((r4 as { ok: boolean }).ok, true);
    assert.deepEqual(calls[2], { action: "set_announce_mode", opts: { announceMode: "results" } });

    const r5 = deviceControlSkill.execute("control_device", { action: "set_announce_mode", announce_mode: "invalid" }, ctx);
    assert.equal((r5 as { ok: boolean }).ok, false);
  });
});
