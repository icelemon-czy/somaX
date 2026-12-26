import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { GatewayServer } from "../src/server/gateway-server.js";
import { MemoryLlm } from "../src/memory/llm.js";
import { todayLocal } from "../src/memory/store.js";
import { WorkerRunner } from "../src/worker/runner.js";
import type { TaskRecord } from "../src/worker/runner.js";

function postJson(port: number, urlPath: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request(
      { host: "127.0.0.1", port, path: urlPath, method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

function getJson(port: number, urlPath: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: urlPath }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
        } catch (e) {
          reject(e);
        }
      });
    }).on("error", reject);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred: () => boolean, timeoutMs = 4000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return true;
    await sleep(20);
  }
  return pred();
}

function readInbox(memDir: string): Array<{ kind: string; text: string; processedAt?: string }> {
  const f = path.join(memDir, "inbox", "raw-events.jsonl");
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

function extractionFor(point: string): string {
  return JSON.stringify({
    dailyPoints: [point],
    topicUpdates: { projects: [point] },
    topicForget: {},
    profilePatch: null,
    proactiveFollowUps: [],
    notes: ""
  });
}

describe("Memory hub gateway E2E (mock)", () => {
  it("server records the utterance, extracts it, and the next Qwen session gets the memory", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-mem-e2e-"));
    const memDir = path.join(tmpDir, "memory");
    const cfg = loadConfig({
      configDir: tmpDir,
      env: {
        SOMAX_QWEN_MODE: "mock",
        SOMAX_HOST: "127.0.0.1",
        SOMAX_PORT: "0",
        SOMAX_MDNS_ENABLED: "false",
        SOMAX_CAFFEINATE: "false",
        SOMAX_IDLE_TIMEOUT_MS: "0",
        SOMAX_MEMORY_ENABLED: "true",
        SOMAX_MEMORY_LLM_PROVIDER: "mock",
        SOMAX_PROACTIVE_ENABLED: "false",
        SOMAX_DEBUG_HTTP: "1"
      }
    });
    assert.equal(cfg.memoryDir, memDir);

    const prompts: string[] = [];
    const llm = new MemoryLlm({
      provider: "mock",
      url: "mock://",
      model: "mock",
      apiKey: "",
      mockResponder: (_s, user) => {
        prompts.push(user);
        return extractionFor("用户下周要交 Soma 方案");
      }
    });
    const server = new GatewayServer(cfg, { log: () => {}, memoryLlm: llm });
    await server.start();
    const port = server.getPort();
    try {
      const health1 = await getJson(port, "/health");
      assert.equal((health1.memory as { enabled?: boolean })?.enabled, true);
      assert.equal((health1.memory as { proactiveEnabled?: boolean })?.proactiveEnabled, false);

      await postJson(port, "/debug/call/start");
      await sleep(60);
      // First session: nothing remembered yet
      const before = await postJson(port, "/debug/memory/instructions");
      assert.equal(String(before.extra ?? "").includes("Soma 方案"), false);

      await postJson(port, "/debug/call/say", { text: "记住我下周要交 Soma 方案" });
      // The gateway itself must have recorded the utterance; the test never inserts events.
      assert.equal(
        await waitFor(() => readInbox(memDir).some((e) => e.text.includes("记住我下周要交 Soma 方案"))),
        true,
        "gateway did not record the user utterance into the inbox"
      );

      await postJson(port, "/debug/call/end");
      const dailyPath = path.join(memDir, "daily", todayLocal() + ".md");
      assert.equal(
        await waitFor(() => fs.existsSync(dailyPath) && fs.readFileSync(dailyPath, "utf8").includes("Soma 方案")),
        true,
        "extraction after call end did not write daily/"
      );
      assert.ok(prompts.some((p) => p.includes("记住我下周要交 Soma 方案")), "extraction prompt must contain the recorded utterance");
      assert.match(fs.readFileSync(path.join(memDir, "topics", "projects.md"), "utf8"), /Soma 方案/);

      // Next session: the instructions the gateway sends to Qwen must carry the memory.
      await postJson(port, "/debug/call/start");
      await sleep(80);
      const after = await postJson(port, "/debug/memory/instructions");
      assert.equal(after.lastInstructionsHasMemory, true, "Qwen session instructions lack memory block");
      assert.match(String(after.lastInstructions ?? ""), /【Soma 本地记忆】/);
      assert.match(String(after.lastInstructions ?? ""), /Soma 方案/, "instructions sent to Qwen lack the remembered fact");
      assert.match(String(after.extra ?? ""), /Soma 方案/);
      await postJson(port, "/debug/call/end");
    } finally {
      await server.stop();
    }
  });

  it("records worker results while a response is playing, while queued, and after the call ended, exactly once", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-mem-worker-"));
    const memDir = path.join(tmpDir, "memory");
    const cfg = loadConfig({
      configDir: tmpDir,
      env: {
        SOMAX_QWEN_MODE: "mock",
        SOMAX_HOST: "127.0.0.1",
        SOMAX_PORT: "0",
        SOMAX_MDNS_ENABLED: "false",
        SOMAX_CAFFEINATE: "false",
        SOMAX_IDLE_TIMEOUT_MS: "0",
        SOMAX_MEMORY_ENABLED: "true",
        SOMAX_MEMORY_LLM_PROVIDER: "mock",
        SOMAX_MEMORY_EXTRACT_SILENCE_MS: "600000",
        SOMAX_PROACTIVE_ENABLED: "false"
      }
    });
    const worker = new WorkerRunner({
      workerDir: tmpDir,
      statePath: path.join(tmpDir, "state.json"),
      command: "echo ok",
      taskTimeoutMs: 5000
    });
    const llm = new MemoryLlm({ provider: "mock", url: "mock://", model: "mock", apiKey: "", mockResponder: () => "{}" });
    const server = new GatewayServer(cfg, { log: () => {}, workerRunner: worker, memoryLlm: llm });
    await server.start();
    const port = server.getPort();
    const emitResult = (taskId: string, summary: string) =>
      worker.emit("result", { taskId } as unknown as TaskRecord, summary);
    const count = (needle: string) => readInbox(memDir).filter((e) => e.kind === "worker_result" && e.text.includes(needle)).length;
    try {
      await postJson(port, "/debug/call/start");
      await sleep(60);
      // Start a reply so the gateway is in responding state
      await postJson(port, "/debug/call/say", { text: "你好" });
      await sleep(30);
      const h = await getJson(port, "/health");
      assert.equal(h.call, "responding", "expected a response to be playing");

      emitResult("task_playing", "播放中完成的任务结果");
      emitResult("task_queued", "排队播报的任务结果");
      await sleep(30);
      assert.equal(count("播放中完成的任务结果"), 1);
      assert.equal(count("排队播报的任务结果"), 1);

      // Let playback finish and queued announcements flush; must not record again
      await sleep(600);
      assert.equal(count("播放中完成的任务结果"), 1);
      assert.equal(count("排队播报的任务结果"), 1);

      // Duplicate emission of the same result is recorded once
      emitResult("task_playing", "播放中完成的任务结果");
      await sleep(20);
      assert.equal(count("播放中完成的任务结果"), 1);

      await postJson(port, "/debug/call/end");
      await sleep(30);
      emitResult("task_after_end", "通话结束后返回的任务结果");
      await sleep(30);
      assert.equal(count("通话结束后返回的任务结果"), 1, "result after call end not recorded");
    } finally {
      await server.stop();
      worker.shutdown();
    }
  });
});

