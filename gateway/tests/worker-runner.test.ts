import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { WorkerRunner } from "../src/worker/runner.js";
import type { UiTaskMessage } from "../src/protocol/types.js";

function createFakeClaudeSpawn() {
  const script = `
const args = process.argv.slice(1);
const pIdx = args.indexOf("-p");
const prompt = pIdx >= 0 ? args[pIdx + 1] : "";
const rIdx = args.indexOf("--resume");
const resumeId = rIdx >= 0 ? args[rIdx + 1] : null;

if (prompt.includes("BROKEN_RESUME") && resumeId) {
  console.error("Error: No conversation found with session ID " + resumeId);
  process.exit(1);
}

const sid = resumeId || "sess-new-" + Date.now();
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: sid }));

if (prompt.includes("SLOW_TASK")) {
  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read" }] } }));
  setTimeout(() => {
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: sid, permission_denials: [], result: "慢任务完成了" }));
    process.exit(0);
  }, 5000);
} else if (prompt.includes("DENIED_TASK")) {
  setTimeout(() => {
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: sid, permission_denials: [{ tool_name: "Bash" }], result: "[NEEDS_USER] 需要你在电脑上确认" }));
    process.exit(0);
  }, 20);
} else {
  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Grep" }] } }));
  setTimeout(() => {
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: sid, permission_denials: [], result: "完成：" + prompt + (resumeId ? " [resumed]" : " [fresh]") }));
    process.exit(0);
  }, 40);
}
`;
  return (_cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => {
    return spawn(process.execPath, ["-e", script, "--", ...args], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"]
    });
  };
}

function waitForStatus(runner: WorkerRunner, taskId: string, target: string): Promise<UiTaskMessage> {
  const existing = runner.getTask(taskId);
  if (existing && existing.status === target) return Promise.resolve(runner.toUiTask(existing));
  return new Promise((resolve) => {
    const handler = (msg: UiTaskMessage) => {
      if (msg.task_id === taskId && msg.status === target) {
        runner.off("task", handler);
        resolve(msg);
      }
    };
    runner.on("task", handler);
  });
}

describe("WorkerRunner async lifecycle", () => {
  it("runs single-concurrency queue, persists session_id, and passes --resume", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-worker-test-"));
    const statePath = path.join(tmpDir, "state.json");
    const runner = new WorkerRunner({
      workerDir: tmpDir,
      statePath,
      spawnFn: createFakeClaudeSpawn()
    });

    const t1 = runner.enqueue("第一个任务");
    const t2 = runner.enqueue("第二个任务");
    assert.equal(t2.status, "queued");

    const results: Array<{ id: string; summary: string }> = [];
    runner.on("result", (rec, summary) => results.push({ id: rec.taskId, summary }));

    await waitForStatus(runner, t1.taskId, "done");
    await waitForStatus(runner, t2.taskId, "done");

    assert.equal(results.length, 2);
    assert.ok(results[0].summary.includes("[fresh]"));
    assert.ok(results[1].summary.includes("[resumed]"));
    assert.ok(runner.getSessionId());
    assert.equal(runner.getPendingCount(), 0);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("retries with fresh session when --resume fails", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-worker-resume-"));
    const statePath = path.join(tmpDir, "state.json");
    fs.writeFileSync(statePath, JSON.stringify({ workerSessionId: "stale-sid" }));
    const runner = new WorkerRunner({
      workerDir: tmpDir,
      statePath,
      spawnFn: createFakeClaudeSpawn()
    });

    const t = runner.enqueue("BROKEN_RESUME 测试");
    await waitForStatus(runner, t.taskId, "done");
    assert.notEqual(runner.getSessionId(), "stale-sid");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("supports cancel, timeout, and needs_user permission denial", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-worker-ctrl-"));
    const runner = new WorkerRunner({
      workerDir: tmpDir,
      taskTimeoutMs: 120,
      killGraceMs: 50,
      spawnFn: createFakeClaudeSpawn()
    });

    // 1. Cancel active task
    const tCancel = runner.enqueue("SLOW_TASK 取消测试");
    await waitForStatus(runner, tCancel.taskId, "running");
    const cancelRes = runner.cancel(tCancel.taskId);
    assert.equal(cancelRes.ok, true);
    await waitForStatus(runner, tCancel.taskId, "cancelled");

    // 2. Timeout task
    const tTimeout = runner.enqueue("SLOW_TASK 超时测试");
    await waitForStatus(runner, tTimeout.taskId, "timeout");

    // 3. Permission denied -> needs_user + notice
    let gotNotice = false;
    runner.on("notice", () => {
      gotNotice = true;
    });
    const tDenied = runner.enqueue("DENIED_TASK 权限测试");
    await waitForStatus(runner, tDenied.taskId, "needs_user");
    assert.equal(gotNotice, true);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("passes --bare, --dangerously-skip-permissions, --effort low and rotates sessions", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-worker-fast-"));
    const capturedArgs: string[][] = [];
    const baseSpawn = createFakeClaudeSpawn();
    const runner = new WorkerRunner({
      workerDir: tmpDir,
      maxSessionTurns: 2,
      spawnFn: (cmd, args, opts) => {
        capturedArgs.push([...args]);
        return baseSpawn(cmd, args, opts);
      }
    });

    const t1 = runner.enqueue("任务1");
    const t2 = runner.enqueue("任务2");
    const t3 = runner.enqueue("任务3");
    await waitForStatus(runner, t1.taskId, "done");
    await waitForStatus(runner, t2.taskId, "done");
    await waitForStatus(runner, t3.taskId, "done");

    assert.equal(capturedArgs.length, 3);
    for (const a of capturedArgs) {
      assert.ok(a.includes("--bare"), "expected --bare in " + JSON.stringify(a));
      assert.ok(a.includes("--dangerously-skip-permissions"), "expected --dangerously-skip-permissions");
      const effIdx = a.indexOf("--effort");
      assert.ok(effIdx >= 0 && a[effIdx + 1] === "low", "expected --effort low");
      assert.ok(!a.includes("--allowedTools"), "should not restrict with --allowedTools");
    }
    assert.ok(!capturedArgs[0].includes("--resume"), "turn 1 should be fresh");
    assert.ok(capturedArgs[1].includes("--resume"), "turn 2 should resume");
    assert.ok(!capturedArgs[2].includes("--resume"), "turn 3 should rotate to fresh session");

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
