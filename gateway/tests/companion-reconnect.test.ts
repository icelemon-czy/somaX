import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import WebSocket from "ws";
import { GatewayServer } from "../src/server/gateway-server.js";
import { MockQwenRealtimeClient } from "../src/qwen/mock-client.js";

function makeConfig(tmpDir: string, token: string, extra: Record<string, unknown> = {}) {
  return {
    host: "127.0.0.1",
    port: 0,
    pairingToken: token,
    autoPair: true,
    qwenMode: "mock",
    qwenUrl: "",
    qwenModel: "mock",
    qwenVoice: "Cherry",
    dashscopeApiKey: "",
    workerDir: tmpDir,
    workerCommand: "echo ok",
    statePath: path.join(tmpDir, "state.json"),
    taskTimeoutMs: 5000,
    idleTimeoutMs: 60000,
    reconnectGraceMs: 5000,
    mdnsEnabled: false,
    configDir: tmpDir,
    envPath: "",
    memoryEnabled: false,
    memoryDir: path.join(tmpDir, "memory"),
    memoryLlmProvider: "mock" as const,
    memoryLlmUrl: "",
    memoryLlmModel: "mock",
    memoryOllamaUrl: "",
    memoryOllamaModel: "",
    memoryExtractSilenceMs: 90000,
    memoryConsolidateHour: 3,
    memoryConsolidateMinute: 30,
    proactiveEnabled: false,
    proactiveIntervalMs: 1800000,
    proactiveCooldownMs: 7200000,
    proactiveQuietStartHour: 23,
    proactiveQuietEndHour: 8,
    proactiveSpeak: false,
    kwsEnabled: false,
    kwsModelDir: "",
    kwsScriptPath: "",
    kwsPythonBin: "",
    ...extra
  } as ConstructorParameters<typeof GatewayServer>[0];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function connectDevice(port: number, token: string, id: string) {
  const ws = new WebSocket("ws://127.0.0.1:" + String(port) + "/ws");
  const received: Array<Record<string, unknown>> = [];
  ws.on("message", (data, isBinary) => {
    if (!isBinary) received.push(JSON.parse(data.toString("utf8")) as Record<string, unknown>);
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  ws.send(JSON.stringify({ type: "hello", protocol_version: 1, firmware_version: "test", device_id: id, token }));
  await sleep(80);
  return { ws, received };
}

async function closeDevice(ws: WebSocket) {
  await new Promise<void>((resolve) => {
    ws.once("close", () => resolve());
    ws.close();
  });
  await sleep(50);
}

test("do-not-disturb reported by device after reconnect is restored on the gateway", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-dnd-reconnect-"));
  const mockQwen = new MockQwenRealtimeClient();
  const server = new GatewayServer(makeConfig(tmpDir, "tok_dnd"), { qwenClient: mockQwen, log: () => {} });
  await server.start();
  const dnd = () => (server as unknown as { dndEnabled: boolean }).dndEnabled;
  let ws: WebSocket | null = null;
  try {
    const first = await connectDevice(server.actualPort, "tok_dnd", "korvo1-dnd");
    ws = first.ws;
    ws.send(JSON.stringify({ type: "ui.dnd", enabled: true }));
    await sleep(50);
    assert.equal(dnd(), true);

    await closeDevice(ws);
    assert.equal(dnd(), false, "gateway clears dnd when the link drops");

    // Reconnect: firmware resends ui.dnd with its current state after hello_ack.
    const second = await connectDevice(server.actualPort, "tok_dnd", "korvo1-dnd");
    ws = second.ws;
    assert.ok(second.received.some((m) => m.type === "hello_ack"), "hello_ack expected");
    assert.equal(dnd(), false);
    ws.send(JSON.stringify({ type: "ui.dnd", enabled: true }));
    await sleep(50);
    assert.equal(dnd(), true, "dnd restored from device report after reconnect");

    // Device that rebooted reports dnd off.
    await closeDevice(ws);
    const third = await connectDevice(server.actualPort, "tok_dnd", "korvo1-dnd");
    ws = third.ws;
    ws.send(JSON.stringify({ type: "ui.dnd", enabled: false }));
    await sleep(50);
    assert.equal(dnd(), false);
  } finally {
    ws?.terminate();
    mockQwen.disconnect();
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

async function presenceLook(cameraOnBefore: boolean) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-presence-cam-"));
  const prevSnap = process.env.SOMAX_SNAPSHOT_DIR;
  process.env.SOMAX_SNAPSHOT_DIR = path.join(tmpDir, "snapshots");
  const mockQwen = new MockQwenRealtimeClient();
  const server = new GatewayServer(
    makeConfig(tmpDir, "tok_presence", { proactivePresenceEnabled: true }),
    { qwenClient: mockQwen, log: () => {} }
  );
  await server.start();
  let ws: WebSocket | null = null;
  try {
    const dev = await connectDevice(server.actualPort, "tok_presence", "korvo1-presence");
    ws = dev.ws;
    if (cameraOnBefore) {
      ws.send(JSON.stringify({ type: "camera.state", enabled: true }));
      await sleep(50);
    }
    const health = async () =>
      (await fetch("http://127.0.0.1:" + String(server.actualPort) + "/health").then((r) => r.json())) as { cameraEnabled: boolean };
    assert.equal((await health()).cameraEnabled, cameraOnBefore);

    const look = server.checkDeskPresence();
    let capture: Record<string, unknown> | undefined;
    for (let i = 0; i < 100 && !capture; i++) {
      capture = dev.received.find((m) => m.type === "device.control" && m.action === "capture_photo");
      if (!capture) await sleep(20);
    }
    assert.ok(capture, "capture_photo expected");
    // Black frame: presence returns false before any vision call.
    const w = 32, h = 24;
    const up = await fetch(
      "http://127.0.0.1:" + String(server.actualPort) + "/device/snapshot?req_id=" + String(capture.request_id) +
        "&w=" + w + "&h=" + h + "&fmt=rgb565be",
      { method: "POST", body: Buffer.alloc(w * h * 2) }
    );
    assert.equal(up.status, 200);
    const result = await look;
    await sleep(80);
    const cameraOffs = dev.received.filter((m) => m.type === "device.control" && m.action === "camera_off");
    return {
      result,
      keepCameraOn: capture.keep_camera_on,
      cameraOffCount: cameraOffs.length,
      cameraEnabledAfter: (await health()).cameraEnabled
    };
  } finally {
    ws?.terminate();
    mockQwen.disconnect();
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevSnap === undefined) delete process.env.SOMAX_SNAPSHOT_DIR;
    else process.env.SOMAX_SNAPSHOT_DIR = prevSnap;
  }
}

test("presence look keeps a camera the user already had open", async () => {
  const r = await presenceLook(true);
  assert.equal(r.result, false);
  assert.equal(r.keepCameraOn, true);
  assert.equal(r.cameraOffCount, 0, "must not send camera_off when camera was on");
  assert.equal(r.cameraEnabledAfter, true);
});

test("presence look ends with the camera off when it was off before", async () => {
  const r = await presenceLook(false);
  assert.equal(r.result, false);
  assert.equal(r.keepCameraOn, false);
  assert.ok(r.cameraOffCount >= 1, "camera_off expected when camera was off");
  assert.equal(r.cameraEnabledAfter, false);
});
