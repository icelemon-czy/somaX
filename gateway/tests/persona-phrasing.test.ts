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
import { LULU_QWEN_TOOLS, LULU_SYSTEM_INSTRUCTIONS } from "../src/qwen/client.js";
import {
  DISPATCH_SPOKEN,
  PERSONA_RESULT_HINT,
  PERSONA_SPEAK_HINT,
  humanizeMechanicsText,
  mentionsMechanics,
  spokenTaskStatus
} from "../src/qwen/persona.js";

const LEAK = /后台|交给|转交|派发|异步|worker|background/i;

describe("human-like phrasing for background worker tasks", () => {
  it("system prompt tells Soma to speak as one person thinking, never exposing background mechanics", () => {
    assert.match(LULU_SYSTEM_INSTRUCTIONS, /拟人化规则/);
    for (const phrase of ["让我想想", "我想一下", "我琢磨一下", "我想好了", "刚查到了"]) {
      assert.ok(LULU_SYSTEM_INSTRUCTIONS.includes(phrase), phrase);
    }
    assert.match(LULU_SYSTEM_INSTRUCTIONS, /绝对不要提到「后台」/);
    assert.ok(!LULU_SYSTEM_INSTRUCTIONS.includes("已经交给后台处理"));
    assert.ok(!LULU_SYSTEM_INSTRUCTIONS.includes("后台助手（Soma Worker）"));
    assert.ok(!LULU_SYSTEM_INSTRUCTIONS.includes("异步派发"));
    // Tool names stay callable.
    for (const tool of ["dispatch_worker_task", "get_task_status", "cancel_worker_task"]) {
      assert.ok(LULU_SYSTEM_INSTRUCTIONS.includes(tool), tool);
    }
  });

  it("worker tool descriptions guide natural first-person replies", () => {
    const byName = new Map(LULU_QWEN_TOOLS.map((t) => [t.name, t.description]));
    const dispatch = byName.get("dispatch_worker_task") ?? "";
    assert.ok(dispatch.includes("让我想想"));
    assert.ok(!/异步派发|后台助手|Soma Worker/.test(dispatch));
    for (const name of ["get_task_status", "cancel_worker_task"]) {
      const d = byName.get(name) ?? "";
      assert.ok(!/Soma Worker 后台任务|后台任务/.test(d), name);
    }
  });

  it("hints and canned spoken lines never mention background mechanics", () => {
    for (const s of [DISPATCH_SPOKEN, PERSONA_SPEAK_HINT.replace(/不要[^。]*。?/g, "")]) {
      assert.ok(!LEAK.test(s), s);
    }
    assert.ok(DISPATCH_SPOKEN.includes("让我想想"));
    assert.ok(PERSONA_SPEAK_HINT.includes("让我想想"));
    assert.ok(PERSONA_RESULT_HINT.includes("我想好了"));
    for (const st of ["queued", "running", "done", "failed", "timeout", "cancelled", "needs_user"]) {
      const spoken = spokenTaskStatus(st, st === "done" ? "今天晴，12 度。" : undefined);
      assert.ok(!LEAK.test(spoken), st + ": " + spoken);
      assert.ok(!/t#\d/.test(spoken), spoken);
    }
    assert.equal(spokenTaskStatus("done", "今天晴，12 度。"), "我想好了：今天晴，12 度。");
    assert.equal(spokenTaskStatus("running"), "我还在想呢，想好了马上告诉你。");
  });

  it("rewrites worker-mechanics wording but keeps ordinary 后台 (backend) content", () => {
    assert.equal(humanizeMechanicsText("已经交给后台处理了"), "我来想想");
    assert.equal(humanizeMechanicsText("后台任务已经完成了。"), "这件事已经完成了。");
    assert.ok(!mentionsMechanics(humanizeMechanicsText("Soma Worker 查到今天晴")));
    assert.ok(!/background worker/i.test(humanizeMechanicsText("The background worker finished")));
    assert.equal(humanizeMechanicsText("后台服务运行正常"), "后台服务运行正常");
    assert.equal(humanizeMechanicsText("已经查好了，一切正常。"), "已经查好了，一切正常。");
  });

  it("worker progress and fallback summaries shown on the device are first-person", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-persona-worker-"));
    const runner = new WorkerRunner({
      workerDir: tmpDir,
      spawnFn: (_cmd, _args, opts) =>
        spawn(
          process.execPath,
          [
            "-e",
            `
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s1" }));
console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "已交给后台处理，稍等" }] } }));
setTimeout(() => {
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "s1", permission_denials: [], result: "" }));
  process.exit(0);
}, 40);
`
          ],
          { cwd: opts.cwd, env: opts.env, stdio: ["ignore", "pipe", "pipe"] }
        )
    });
    const progress: string[] = [];
    runner.on("task", (m) => {
      if (m.progress) progress.push(m.progress);
    });
    runner.enqueue("查一下");
    const summary = await new Promise<string>((resolve) => runner.on("result", (_r, s) => resolve(s)));
    // Empty result falls back to the last progress note, rewritten to first person.
    assert.equal(summary, "我来想想，稍等");
    assert.ok(!LEAK.test(summary));
    assert.ok(progress.length > 0);
    for (const p of progress) assert.ok(!LEAK.test(p), p);
    assert.ok(progress.includes("稍等，我想一下"));
    runner.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("mock gateway speaks 让我想想 on dispatch and 我想好了 on the result", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-persona-e2e-"));
    const cfg = loadConfig({
      configDir: tmpDir,
      env: {
        SOMAX_QWEN_MODE: "mock",
        SOMAX_HOST: "127.0.0.1",
        SOMAX_PORT: "0",
        SOMAX_MDNS_ENABLED: "false",
        SOMAX_CAFFEINATE: "false",
        SOMAX_IDLE_TIMEOUT_MS: "0",
        SOMAX_WORKER_DIR: tmpDir
      }
    });
    const worker = new WorkerRunner({
      workerDir: tmpDir,
      statePath: cfg.statePath,
      spawnFn: (_cmd, _args, opts) =>
        spawn(
          process.execPath,
          [
            "-e",
            `setTimeout(() => { console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "s", permission_denials: [], result: "后台任务完成：今天晴。" })); process.exit(0); }, 60);`
          ],
          { cwd: opts.cwd, env: opts.env, stdio: ["ignore", "pipe", "pipe"] }
        )
    });
    const server = new GatewayServer(cfg, { workerRunner: worker, log: () => {} });
    await server.start();
    const ws = new WebSocket(`ws://127.0.0.1:${server.getPort()}/ws`);
    const msgs: Array<Record<string, unknown>> = [];
    const waiters: Array<() => void> = [];
    ws.on("message", (data, isBinary) => {
      if (!isBinary) msgs.push(JSON.parse(data.toString("utf8")) as Record<string, unknown>);
      for (const w of waiters.splice(0)) w();
    });
    const waitUntil = (pred: () => boolean, timeoutMs = 4000) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
        const check = () => {
          if (pred()) {
            clearTimeout(timer);
            resolve();
          } else waiters.push(check);
        };
        check();
      });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      ws.send(JSON.stringify({ type: "hello", protocol_version: 1, firmware_version: "0.1.0", device_id: "korvo-persona" }));
      await waitUntil(() => msgs.some((m) => m.type === "hello_ack"));
      ws.send(JSON.stringify({ type: "pair.request", code: server.getPairingCode(), device_id: "korvo-persona" }));
      await waitUntil(() => msgs.some((m) => m.type === "pair.ack" && m.ok === true));
      ws.send(JSON.stringify({ type: "call.start", source: "touch" }));
      await waitUntil(() => msgs.some((m) => m.type === "ui.state" && m.call === "listening"));

      ws.send(JSON.stringify({ type: "debug.say", text: "帮我查一下今天天气" }));
      await waitUntil(() => msgs.some((m) => m.type === "ui.task" && m.status === "done"));
      await waitUntil(() => msgs.some((m) => m.type === "ui.assistant_caption" && m.kind === "result"));
      await new Promise((r) => setTimeout(r, 300));

      // The task really went to the worker.
      assert.ok(msgs.some((m) => m.type === "ui.result"));

      const captions = new Map<string, string>();
      for (const m of msgs) {
        if (m.type !== "ui.assistant_caption") continue;
        const id = String(m.response_id ?? m.kind);
        captions.set(id, (captions.get(id) ?? "") + String(m.text ?? m.delta ?? ""));
      }
      const all = [...captions.values()];
      assert.ok(all.some((c) => c.includes("让我想想")), "dispatch reply: " + JSON.stringify(all));
      assert.ok(all.some((c) => c.includes("我想好了")), "result reply: " + JSON.stringify(all));
      for (const c of all) assert.ok(!LEAK.test(c), "caption leaks mechanics: " + c);
      for (const m of msgs) {
        if (m.type === "ui.task" && typeof m.progress === "string") assert.ok(!LEAK.test(m.progress), m.progress);
        if (m.type === "ui.result") {
          assert.ok(!LEAK.test(String(m.summary ?? "")), String(m.summary));
          assert.ok(!LEAK.test(String(m.detail ?? "")), String(m.detail));
        }
      }
    } finally {
      ws.close();
      await server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
