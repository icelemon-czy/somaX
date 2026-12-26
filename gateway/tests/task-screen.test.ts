import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkerRunner, screenDetail } from "../src/worker/runner.js";
import { spawn } from "node:child_process";

describe("task screen result text", () => {
  it("keeps a longer screen excerpt while stripping paths and code fences", () => {
    const raw = "结论：登录用例失败。\n\n```\nsecret\n```\n详见 /Users/me/project/log.txt 和 https://example.com/a";
    const detail = screenDetail(raw, "fallback");
    assert.ok(detail.includes("登录用例失败"));
    assert.ok(!detail.includes("/Users/"));
    assert.ok(!detail.includes("https://"));
    assert.ok(!detail.includes("```"));
    assert.equal(screenDetail("", "后台任务已经完成了。"), "后台任务已经完成了。");
  });

  it("stores detail on the finished task without changing the spoken summary contract", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lulu-task-screen-"));
    const runner = new WorkerRunner({
      workerDir: tmpDir,
      spawnFn: (cmd, args, opts) => {
        const child = spawn(process.execPath, ["-e", `
          console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s1" }));
          console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "s1", permission_denials: [], result: "第一行结论\\n第二行细节 /Users/me/a.txt" }));
        `], { cwd: opts.cwd, env: opts.env, stdio: ["ignore", "pipe", "pipe"] });
        return child;
      }
    });
    const rec = runner.enqueue("看看结果");
    const summary = await new Promise<string>((resolve) => {
      runner.on("result", (_r, s) => resolve(s));
    });
    const stored = runner.getTask(rec.taskId);
    assert.ok(stored);
    assert.equal(stored?.summary, summary);
    assert.ok(stored?.detail?.includes("第二行细节"));
    assert.ok(!stored?.detail?.includes("/Users/"));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
