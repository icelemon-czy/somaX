import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import WebSocket from "ws";
import { GatewayServer } from "../src/server/gateway-server.js";
import { MockQwenRealtimeClient } from "../src/qwen/mock-client.js";
import { LULU_QWEN_TOOLS, LULU_SYSTEM_INSTRUCTIONS } from "../src/qwen/client.js";
import { rgb565beToPpm } from "../src/vision/snapshot.js";

test("rgb565be -> PPM converts colors correctly", () => {
  // red 0xF800, green 0x07E0, blue 0x001F, white 0xFFFF
  const px = Buffer.from([0xf8, 0x00, 0x07, 0xe0, 0x00, 0x1f, 0xff, 0xff]);
  const ppm = rgb565beToPpm(px, 2, 2);
  const body = ppm.subarray(ppm.length - 12);
  assert.deepEqual([...body], [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
});

test("see_camera tool: snapshot request -> device upload -> JPEG saved -> vision description", async () => {
  assert.ok(LULU_QWEN_TOOLS.map((t) => t.name).includes("see_camera"));
  assert.ok(LULU_SYSTEM_INSTRUCTIONS.includes("see_camera"));
  assert.ok(LULU_SYSTEM_INSTRUCTIONS.includes("长什么样子") || LULU_SYSTEM_INSTRUCTIONS.includes("看看我"));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-vision-test-"));
  const snapDir = path.join(tmpDir, "snapshots");
  process.env.SOMAX_SNAPSHOT_DIR = snapDir;

  // Fake vision endpoint
  let visionSawImage = false;
  const vision = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const content = body.messages?.[1]?.content ?? [];
      visionSawImage = content.some((c: { type: string; image_url?: { url: string } }) =>
        c.type === "image_url" && (c.image_url?.url ?? "").startsWith("data:image/jpeg;base64,/9j/"));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "画面里有一个红色方块和一个蓝色圆形。" } }] }));
    });
  });
  await new Promise<void>((r) => vision.listen(0, "127.0.0.1", () => r()));
  const vport = (vision.address() as { port: number }).port;
  process.env.SOMAX_VISION_URL = "http://127.0.0.1:" + vport + "/v1/chat/completions";

  const mockQwen = new MockQwenRealtimeClient();
  const outputs: Array<Record<string, unknown>> = [];
  const origSend = mockQwen.sendToolOutput.bind(mockQwen);
  mockQwen.sendToolOutput = (callId: string, output: Record<string, unknown>) => {
    outputs.push(output);
    origSend(callId, output);
  };

  const server = new GatewayServer(
    {
      host: "127.0.0.1",
      port: 0,
      pairingToken: "tok_vis_test",
      autoPair: true,
      qwenMode: "mock",
      qwenUrl: "",
      qwenModel: "mock",
      qwenVoice: "Cherry",
      dashscopeApiKey: "test-key",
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
  const port = server.actualPort;
  const ws = new WebSocket("ws://127.0.0.1:" + String(port) + "/ws");
  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const gotCapture = new Promise<Record<string, unknown>>((resolve) => {
      ws.on("message", (data, isBinary) => {
        if (isBinary) return;
        const m = JSON.parse(data.toString("utf8")) as Record<string, unknown>;
        if (m.type === "device.control" && m.action === "capture_photo") resolve(m);
      });
    });
    ws.send(JSON.stringify({ type: "hello", protocol_version: 1, firmware_version: "test", device_id: "korvo1-test", token: "tok_vis_test" }));
    await new Promise((r) => setTimeout(r, 80));

    mockQwen.emit("toolCall", { callId: "v1", name: "see_camera", argumentsJson: JSON.stringify({ question: "你看到了什么" }) });
    const ctrl = await gotCapture;
    assert.equal(typeof ctrl.request_id, "string");

    // Device uploads a 64x48 RGB565BE frame with colored content
    const w = 64, h = 48;
    const frame = Buffer.alloc(w * h * 2);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = x < w / 2 ? 0xf800 : 0x001f;
      frame[(y * w + x) * 2] = v >> 8;
      frame[(y * w + x) * 2 + 1] = v & 0xff;
    }
    const up = await fetch("http://127.0.0.1:" + port + "/device/snapshot?req_id=" + String(ctrl.request_id) + "&w=" + w + "&h=" + h + "&fmt=rgb565be", {
      method: "POST", body: frame
    });
    assert.equal(up.status, 200);

    for (let i = 0; i < 100 && outputs.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(outputs.length, 1);
    const out = outputs[0];
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.description, "画面里有一个红色方块和一个蓝色圆形。");
    assert.ok(visionSawImage, "vision endpoint should receive a JPEG data URL");
    const saved = String(out.saved_path);
    assert.ok(saved.startsWith(snapDir) && saved.endsWith(".jpg"));
    const bytes = fs.readFileSync(saved);
    assert.equal(bytes[0], 0xff);
    assert.equal(bytes[1], 0xd8);

    // Unknown req_id is rejected
    const bad = await fetch("http://127.0.0.1:" + port + "/device/snapshot?req_id=nope&w=1&h=1", { method: "POST", body: frame });
    assert.equal(bad.status, 404);
  } finally {
    ws.terminate();
    mockQwen.disconnect();
    await server.stop();
    await new Promise<void>((r) => vision.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.SOMAX_VISION_URL;
    delete process.env.SOMAX_SNAPSHOT_DIR;
  }
});
