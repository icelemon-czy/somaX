import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import WebSocket from "ws";
import { GatewayServer } from "../src/server/gateway-server.js";
import { MockQwenRealtimeClient } from "../src/qwen/mock-client.js";
import { LULU_QWEN_TOOLS, LULU_SYSTEM_INSTRUCTIONS } from "../src/qwen/client.js";

test("Qwen tools include control_camera and control_device, persona is Soma", () => {
  assert.ok(LULU_SYSTEM_INSTRUCTIONS.includes("「Soma」"));
  assert.ok(!LULU_SYSTEM_INSTRUCTIONS.includes("somaX"));
  const names = LULU_QWEN_TOOLS.map((t) => t.name);
  assert.ok(names.includes("control_camera"));
  assert.ok(names.includes("control_device"));
});

test("control_camera and control_device tool calls emit device.control and Qwen disconnect recovers responding state", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-hw-test-"));
  const mockQwen = new MockQwenRealtimeClient();
  const server = new GatewayServer(
    {
      host: "127.0.0.1",
      port: 0,
      pairingToken: "tok_hw_test",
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
      kwsPythonBin: ""
    },
    { qwenClient: mockQwen, log: () => {} }
  );

  await server.start();
  const received: Array<Record<string, unknown>> = [];
  const ws = new WebSocket("ws://127.0.0.1:" + String(server.actualPort) + "/ws");
  try {
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  ws.on("message", (data, isBinary) => {
    if (!isBinary) {
      received.push(JSON.parse(data.toString("utf8")) as Record<string, unknown>);
    }
  });

  ws.send(
    JSON.stringify({
      type: "hello",
      protocol_version: 1,
      firmware_version: "test",
      device_id: "korvo1-test",
      token: "tok_hw_test"
    })
  );
  await new Promise((r) => setTimeout(r, 80));

  ws.send(JSON.stringify({ type: "call.start", source: "touch" }));
  await new Promise((r) => setTimeout(r, 120));

  mockQwen.emit("toolCall", {
    callId: "c1",
    name: "control_camera",
    argumentsJson: JSON.stringify({ action: "on" })
  });
  mockQwen.emit("toolCall", {
    callId: "c2",
    name: "control_device",
    argumentsJson: JSON.stringify({ action: "set_volume", volume: 85 })
  });
  mockQwen.emit("toolCall", {
    callId: "c3",
    name: "control_device",
    argumentsJson: JSON.stringify({ action: "open_page", page: "settings" })
  });
  await new Promise((r) => setTimeout(r, 80));

  const ctrls = received.filter((m) => m.type === "device.control");
  assert.equal(ctrls.length, 3);
  assert.equal(ctrls[0].action, "camera_on");
  assert.equal(ctrls[1].action, "set_volume");
  assert.equal(ctrls[1].volume, 85);
  assert.equal(ctrls[2].action, "open_page");
  assert.equal(ctrls[2].page, "settings");

  mockQwen.emit("responseCreated", "resp_stuck_1", "chat");
  await new Promise((r) => setTimeout(r, 30));
  mockQwen.emit("disconnected", "unexpected_drop");
  await new Promise((r) => setTimeout(r, 60));

  const states = received.filter((m) => m.type === "ui.state").map((m) => m.call);
  assert.equal(states.at(-1), "listening", "received states: " + JSON.stringify(states));
  } finally {
    ws.terminate();
    mockQwen.disconnect();
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test("camera.state updates health.cameraEnabled and control_camera status", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-camstate-"));
  const mockQwen = new MockQwenRealtimeClient();
  const server = new GatewayServer(
    {
      host: "127.0.0.1",
      port: 0,
      pairingToken: "tok_cam_state",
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
      kwsPythonBin: ""
    },
    { qwenClient: mockQwen, log: () => {} }
  );
  await server.start();
  const ws = new WebSocket("ws://127.0.0.1:" + String(server.actualPort) + "/ws");
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({
      type: "hello",
      protocol_version: 1,
      firmware_version: "test",
      device_id: "korvo1-camstate",
      token: "tok_cam_state"
    }));
    await new Promise((r) => setTimeout(r, 80));
    ws.send(JSON.stringify({ type: "call.start", source: "touch" }));
    await new Promise((r) => setTimeout(r, 80));

    let health = await fetch("http://127.0.0.1:" + String(server.actualPort) + "/health").then((r) => r.json());
    assert.equal(health.cameraEnabled, false);

    ws.send(JSON.stringify({ type: "camera.state", enabled: true }));
    await new Promise((r) => setTimeout(r, 50));
    health = await fetch("http://127.0.0.1:" + String(server.actualPort) + "/health").then((r) => r.json());
    assert.equal(health.cameraEnabled, true);

    const outputs: Array<Record<string, unknown>> = [];
    const origSend = mockQwen.sendToolOutput.bind(mockQwen);
    mockQwen.sendToolOutput = (callId: string, output: Record<string, unknown>) => {
      outputs.push(output);
      return origSend(callId, output);
    };
    mockQwen.emit("toolCall", {
      callId: "st1",
      name: "control_camera",
      argumentsJson: JSON.stringify({ action: "status" })
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(outputs[0]?.camera, "on");
  } finally {
    ws.terminate();
    mockQwen.disconnect();
    await server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

