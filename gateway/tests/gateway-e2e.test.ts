import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import WebSocket from "ws";
import { loadConfig } from "../src/config.js";
import { GatewayServer } from "../src/server/gateway-server.js";
import { WorkerRunner } from "../src/worker/runner.js";
import {
  AudioFrameKind,
  UPLINK_FRAME_BYTES,
  decodeAudioFrame,
  encodeAudioFrame
} from "../src/protocol/audio-frame.js";

function makeFakeWorkerSpawn() {
  const script = `
const args = process.argv.slice(1);
const pIdx = args.indexOf("-p");
const prompt = pIdx >= 0 ? args[pIdx + 1] : "";
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "e2e-sid-1" }));
console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read" }] } }));
const delay = prompt.includes("HANGUP_SURVIVE") ? 220 : 60;
setTimeout(() => {
  if (prompt.includes("PERMISSION_FAIL")) {
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "e2e-sid-1", permission_denials: [{ tool_name: "Bash" }], result: "[NEEDS_USER] 需要你在电脑上确认" }));
  } else {
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "e2e-sid-1", permission_denials: [], result: "已经查好了，一切正常。" }));
  }
  process.exit(0);
}, delay);
`;
  return (_cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) =>
    spawn(process.execPath, ["-e", script, "--", ...args], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"]
    });
}

function connectDevice(url: string) {
  const ws = new WebSocket(url);
  const jsonMsgs: Array<Record<string, unknown>> = [];
  const audioFrames: Array<ReturnType<typeof decodeAudioFrame>> = [];
  const waiters: Array<() => void> = [];

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      audioFrames.push(decodeAudioFrame(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)));
    } else {
      jsonMsgs.push(JSON.parse(data.toString("utf8")) as Record<string, unknown>);
    }
    for (const w of waiters.splice(0)) w();
  });

  const waitUntil = (pred: () => boolean, timeoutMs = 3000): Promise<void> =>
    new Promise((resolve, reject) => {
      if (pred()) return resolve();
      const timer = setTimeout(() => reject(new Error("Timed out waiting for condition")), timeoutMs);
      const check = () => {
        if (pred()) {
          clearTimeout(timer);
          resolve();
        } else {
          waiters.push(check);
        }
      };
      waiters.push(check);
    });

  const ready = new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

  return {
    ws,
    ready,
    jsonMsgs,
    audioFrames,
    waitUntil,
    sendJson: (m: Record<string, unknown>) => ws.send(JSON.stringify(m))
  };
}

describe("GatewayServer full E2E", () => {
  it("runs pairing, audio streaming, barge-in flush, async worker task + result, reconnect, and hangup survival", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-e2e-"));
    const cfg = loadConfig({
      configDir: tmpDir,
      env: {
        SOMAX_QWEN_MODE: "mock",
        SOMAX_HOST: "127.0.0.1",
        SOMAX_PORT: "0",
        SOMAX_MDNS_ENABLED: "false",
        SOMAX_CAFFEINATE: "false",
        SOMAX_IDLE_TIMEOUT_MS: "0",
        SOMAX_RECONNECT_GRACE_MS: "5000",
        SOMAX_WORKER_DIR: tmpDir
      }
    });

    const worker = new WorkerRunner({
      workerDir: tmpDir,
      statePath: cfg.statePath,
      spawnFn: makeFakeWorkerSpawn()
    });

    const server = new GatewayServer(cfg, {
      workerRunner: worker,
      log: () => {}
    });
    await server.start();

    try {
      const wsUrl = `ws://127.0.0.1:${server.getPort()}/ws`;
      const dev = connectDevice(wsUrl);
      await dev.ready;

      // 1. Unpaired hello -> pair.request -> pair.ack
      dev.sendJson({
        type: "hello",
        protocol_version: 1,
        firmware_version: "0.1.0",
        device_id: "korvo-test-1"
      });
      await dev.waitUntil(() => dev.jsonMsgs.some((m) => m.type === "hello_ack" && m.paired === false));

      dev.sendJson({
        type: "pair.request",
        code: server.getPairingCode(),
        device_id: "korvo-test-1"
      });
      await dev.waitUntil(() => dev.jsonMsgs.some((m) => m.type === "pair.ack" && m.ok === true));
      const pairAck = dev.jsonMsgs.find((m) => m.type === "pair.ack")!;
      const token = String(pairAck.token);
      assert.equal(token, server.getPairingToken());

      // 2. call.start -> cue + listening
      dev.sendJson({ type: "call.start", source: "touch" });
      await dev.waitUntil(() =>
        dev.jsonMsgs.some((m) => m.type === "ui.state" && m.call === "listening")
      );
      assert.ok(dev.audioFrames.some((f) => f.kind === AudioFrameKind.Cue));

      // 3. Send 16kHz PCM16 uplink audio -> receive 24kHz downlink audio + transcript + caption
      const tone = Buffer.alloc(UPLINK_FRAME_BYTES);
      for (let i = 0; i < tone.length / 2; i++) tone.writeInt16LE(5000, i * 2);
      for (let s = 1; s <= 4; s++) {
        dev.ws.send(encodeAudioFrame({ kind: AudioFrameKind.Uplink, seq: s, payload: tone }), {
          binary: true
        });
      }
      dev.ws.send(
        encodeAudioFrame({
          kind: AudioFrameKind.Uplink,
          seq: 5,
          payload: Buffer.alloc(UPLINK_FRAME_BYTES)
        }),
        { binary: true }
      );

      await dev.waitUntil(() => dev.audioFrames.some((f) => f.kind === AudioFrameKind.Downlink));
      assert.ok(dev.jsonMsgs.some((m) => m.type === "ui.user_transcript" && m.ok === true));
      assert.ok(dev.jsonMsgs.some((m) => m.type === "ui.assistant_caption"));

      // 4. Barge-in -> audio.flush
      dev.sendJson({ type: "barge_in", source: "local_vad" });
      await dev.waitUntil(() => dev.jsonMsgs.some((m) => m.type === "audio.flush"));

      // 5. Trigger async worker task -> queued/running/done + ui.result + spoken result caption
      dev.sendJson({ type: "debug.say", text: "帮我查一下今天的日志" });
      await dev.waitUntil(() => dev.jsonMsgs.some((m) => m.type === "ui.task" && m.status === "done"));
      await dev.waitUntil(() => dev.jsonMsgs.some((m) => m.type === "ui.result"));
      await dev.waitUntil(() =>
        dev.jsonMsgs.some((m) => m.type === "ui.assistant_caption" && m.kind === "result")
      );

      // 6. Trigger permission-denied worker task -> needs_user + ui.notice
      dev.sendJson({ type: "debug.say", text: "帮我查一下 PERMISSION_FAIL" });
      await dev.waitUntil(() =>
        dev.jsonMsgs.some((m) => m.type === "ui.task" && m.status === "needs_user")
      );
      await dev.waitUntil(() => dev.jsonMsgs.some((m) => m.type === "ui.notice"));

      // 7. Brief disconnect & reconnect preserves active call and returns snapshot
      dev.ws.close();
      await new Promise((r) => setTimeout(r, 40));
      const dev2 = connectDevice(wsUrl);
      await dev2.ready;
      dev2.sendJson({
        type: "hello",
        protocol_version: 1,
        firmware_version: "0.1.0",
        device_id: "korvo-test-1",
        token
      });
      await dev2.waitUntil(() => dev2.jsonMsgs.some((m) => m.type === "hello_ack" && m.paired === true));
      const ack2 = dev2.jsonMsgs.find((m) => m.type === "hello_ack") as {
        snapshot: { state: { call: string }; tasks: unknown[] };
      };
      assert.ok(["listening", "responding"].includes(ack2.snapshot.state.call), `Unexpected call state: ${ack2.snapshot.state.call}`);
      assert.equal(ack2.snapshot.tasks.length, 2);

      // 8. Start a task and hang up immediately: in-flight task survives hangup
      dev2.sendJson({ type: "debug.say", text: "帮我查一下 HANGUP_SURVIVE" });
      await dev2.waitUntil(() =>
        dev2.jsonMsgs.some((m) => m.type === "ui.task" && m.task_id === "t#3")
      );
      dev2.sendJson({ type: "call.hangup", reason: "user" });
      await dev2.waitUntil(() => dev2.jsonMsgs.some((m) => m.type === "ui.stats"));
      await dev2.waitUntil(() =>
        dev2.jsonMsgs.some((m) => m.type === "ui.state" && m.call === "ended")
      );
      await dev2.waitUntil(() =>
        dev2.jsonMsgs.some((m) => m.type === "ui.task" && m.task_id === "t#3" && m.status === "done")
      );

      dev2.ws.close();
    } finally {
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
