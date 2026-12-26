import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { MemoryLlm } from "../src/memory/llm.js";
import { Heartbeat, type HeartbeatGates } from "../src/proactive/heartbeat.js";
import { classifyActivity, parseHidIdleSeconds } from "../src/proactive/sensors/activity.js";
import { isReadOnlyCommand } from "../src/proactive/sensors/exec.js";
import { countStatusEntries, discoverRepos, parseBranch, parseLastCommit } from "../src/proactive/sensors/git.js";
import { PresenceSensors, SENSOR_TEMP_PREFIX, type SensorGates } from "../src/proactive/sensors/index.js";
import { SCREEN_INFO_SCRIPT, sensitiveSkipReason } from "../src/proactive/sensors/screen.js";
import type { CommandRunner } from "../src/proactive/sensors/exec.js";


function tmp(prefix = "lulu-sensors-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cfg(env: Record<string, string> = {}) {
  return loadConfig({
    configDir: tmp(),
    env: { SOMAX_QWEN_MODE: "live", SOMAX_MEMORY_ENABLED: "false", DASHSCOPE_API_KEY: "test-key", ...env }
  });
}

interface FakeOpts {
  idleNs?: number;
  app?: string;
  title?: string;
  permission?: boolean;
  repos?: Record<string, { branch: string; status: string; log: string }>;
  shotFails?: boolean;
}

function fakeRunner(tempRoot: string, o: FakeOpts, calls: string[][]): CommandRunner {
  return async (cmd, args) => {
    calls.push([cmd, ...args]);
    const ok = (stdout: string) => ({ ok: true, stdout, stderr: "", code: 0 });
    if (cmd === "ioreg") return ok('  | |   "HIDIdleTime" = ' + (o.idleNs ?? 5_000_000_000) + "\n");
    if (cmd === "lsappinfo" && args[0] === "front") return ok("ASN:0x0-0x123:\n");
    if (cmd === "lsappinfo") return ok('"LSDisplayName"="' + (o.app ?? "Cursor") + '"\n');
    if (cmd === "swift") {
      return ok(JSON.stringify({ screenRecording: o.permission ?? true, app: o.app ?? "Cursor", title: o.title ?? "" }));
    }
    if (cmd === "git") {
      const repo = path.basename(args[2]);
      const r = o.repos?.[repo] ?? { branch: "main", status: "", log: "2026-12-20T10:00:00+08:00\x1fInitial" };
      if (args[3] === "branch") return ok(r.branch + "\n");
      if (args[3] === "status") return ok(r.status);
      if (args[3] === "log") return ok(r.log + "\n");
    }
    if (cmd === "screencapture") {
      if (o.shotFails) return { ok: false, stdout: "", stderr: "fail", code: 1 };
      fs.writeFileSync(args[3], Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return ok("");
    }
    if (cmd === "sips") {
      fs.writeFileSync(args[4], Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return ok("");
    }
    void tempRoot;
    return { ok: false, stdout: "", stderr: "unexpected", code: 1 };
  };
}

function makeRepo(root: string, name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  return dir;
}

const openGates: SensorGates = { deviceConnected: true, devicePaired: true, dnd: false, inCall: false, quietHours: false };

function senseDirs(root: string): string[] {
  return fs.readdirSync(root).filter((n) => n.startsWith(SENSOR_TEMP_PREFIX));
}

describe("sensor config", () => {
  it("defaults all sensors on", () => {
    const c = cfg();
    assert.equal(c.heartbeatSenseEnabled, true);
    assert.equal(c.heartbeatSenseGit, true);
    assert.equal(c.heartbeatSenseActivity, true);
    assert.equal(c.heartbeatSenseCamera, true);
    assert.equal(c.heartbeatSenseScreen, true);
    assert.equal(c.heartbeatSenseScreenshot, true);
    assert.equal(c.heartbeatGitRoots, "/Users/zhiyongchen/Projects");
  });
  it("can disable sensors independently", () => {
    const c = cfg({ SOMAX_HEARTBEAT_SENSE_SCREENSHOT: "false", LULU_HEARTBEAT_SENSE_CAMERA: "0" });
    assert.equal(c.heartbeatSenseScreenshot, false);
    assert.equal(c.heartbeatSenseCamera, false);
    assert.equal(c.heartbeatSenseGit, true);
  });
});

describe("read-only command allow-list", () => {
  const prefix = "/tmp/lulu-sense-";
  it("allows only observation commands", () => {
    assert.equal(isReadOnlyCommand("git", ["--no-optional-locks", "-C", "/r", "status", "--short"], prefix), true);
    assert.equal(isReadOnlyCommand("git", ["--no-optional-locks", "-C", "/r", "branch", "--show-current"], prefix), true);
    assert.equal(isReadOnlyCommand("git", ["--no-optional-locks", "-C", "/r", "log", "-1", "--format=%cI"], prefix), true);
    assert.equal(isReadOnlyCommand("ioreg", ["-c", "IOHIDSystem"], prefix), true);
    assert.equal(isReadOnlyCommand("screencapture", ["-x", "-t", "jpg", "/tmp/lulu-sense-a/screen.jpg"], prefix), true);
  });
  it("refuses writes and control", () => {
    for (const sub of ["add", "commit", "checkout", "reset", "stash", "push", "pull", "fetch", "clean"]) {
      assert.equal(isReadOnlyCommand("git", ["--no-optional-locks", "-C", "/r", sub], prefix), false, sub);
    }
    assert.equal(isReadOnlyCommand("git", ["--no-optional-locks", "-C", "/r", "branch", "new"], prefix), false);
    assert.equal(isReadOnlyCommand("git", ["-C", "/r", "status", "--short"], prefix), false);
    assert.equal(isReadOnlyCommand("osascript", ["-e", "tell application \"Finder\" to quit"], prefix), false);
    assert.equal(isReadOnlyCommand("swift", ["-e", "print(1)"], prefix), false);
    assert.equal(isReadOnlyCommand("swift", ["-e", SCREEN_INFO_SCRIPT], prefix), true);
    assert.equal(isReadOnlyCommand("screencapture", ["-x", "-t", "jpg", "/Users/zhiyongchen/Desktop/x.jpg"], prefix), false);
    assert.equal(isReadOnlyCommand("rm", ["-rf", "/"], prefix), false);
  });
});

describe("git parsing", () => {
  it("counts status entries without keeping names", () => {
    assert.equal(countStatusEntries(" M a.ts\n?? b.ts\n\nA  c.ts\n"), 3);
    assert.equal(countStatusEntries(""), 0);
  });
  it("parses last commit and branch", () => {
    assert.deepEqual(parseLastCommit("2026-12-19T10:31:30+08:00\x1fImplement somaX\n"), {
      at: "2026-12-19T10:31:30+08:00",
      subject: "Implement somaX"
    });
    assert.equal(parseBranch(""), "(detached)");
    assert.equal(parseBranch("main\n"), "main");
  });
  it("discovers repos under roots and skips soma and claudeVoice", () => {
    const root = tmp();
    makeRepo(root, "somaX");
    makeRepo(root, "soma");
    makeRepo(root, "claudeVoice");
    makeRepo(root, "nested/inner");
    const found = discoverRepos([root]).map((p) => path.basename(p));
    assert.deepEqual(found, ["inner", "somaX"]);
  });
});

describe("idle classification", () => {
  it("parses HIDIdleTime nanoseconds", () => {
    assert.equal(parseHidIdleSeconds('"HIDIdleTime" = 2500000000'), 2.5);
    assert.equal(parseHidIdleSeconds("nothing"), null);
  });
  it("classifies working, away and just returned", () => {
    let st = { lastClass: null, returnedAt: null } as { lastClass: null | "present_working" | "just_returned" | "away"; returnedAt: number | null };
    let r = classifyActivity(10, st, 1000);
    assert.equal(r.cls, "present_working");
    r = classifyActivity(400, r.next, 2000);
    assert.equal(r.cls, "away");
    r = classifyActivity(3, r.next, 3000);
    assert.equal(r.cls, "just_returned");
    r = classifyActivity(5, r.next, 3000 + 60_000);
    assert.equal(r.cls, "just_returned");
    r = classifyActivity(5, r.next, 3000 + 11 * 60_000);
    assert.equal(r.cls, "present_working");
    st = r.next as typeof st;
    assert.equal(st.lastClass, "present_working");
  });
});

describe("sensitive app blacklist", () => {
  it("skips password managers, banking, system password settings and private windows", () => {
    assert.equal(sensitiveSkipReason("1Password", ""), "sensitive_app");
    assert.equal(sensitiveSkipReason("Bitwarden", "vault"), "sensitive_app");
    assert.equal(sensitiveSkipReason("钥匙串访问", ""), "sensitive_app");
    assert.equal(sensitiveSkipReason("支付宝", ""), "sensitive_app");
    assert.equal(sensitiveSkipReason("System Settings", ""), "sensitive_app");
    assert.equal(sensitiveSkipReason("系统设置", "密码"), "sensitive_app");
    assert.equal(sensitiveSkipReason("Google Chrome", "Gmail - 无痕模式"), "sensitive_window");
    assert.equal(sensitiveSkipReason("Safari", "Private Browsing"), "sensitive_window");
    assert.equal(sensitiveSkipReason("", ""), "foreground_unknown");
    assert.equal(sensitiveSkipReason("Cursor", "heartbeat.ts — somaX"), null);
    assert.equal(sensitiveSkipReason("System Settings", "Displays"), null);
  });
});

describe("presence sensors", () => {
  it("builds context from git, activity and screen, and deletes screenshots", async () => {
    const root = tmp();
    const projects = tmp();
    makeRepo(projects, "somaX");
    makeRepo(projects, "soma");
    const calls: string[][] = [];
    const described: string[] = [];
    const sensors = new PresenceSensors({
      config: cfg({ SOMAX_HEARTBEAT_GIT_ROOTS: projects }),
      tempRoot: root,
      run: fakeRunner(root, {
        idleNs: 4e9,
        app: "Cursor",
        title: "somaX",
        repos: { somaX: { branch: "main", status: " M a.ts\n?? b.ts\n", log: "2026-12-19T10:31:30+08:00\x1fImplement somaX" } }
      }, calls),
      isCameraEnabled: () => false,
      describe: async (p) => {
        described.push(p);
        assert.ok(fs.existsSync(p), "image exists while describing");
        return { ok: true, description: "正在编辑代码。" };
      }
    });
    const ctx = await sensors.collect(openGates);
    assert.match(ctx, /Mac 活动：在桌前使用 Mac/);
    assert.match(ctx, /前台应用 Cursor/);
    assert.match(ctx, /somaX（分支 main，未提交改动 2 处/);
    assert.doesNotMatch(ctx, /a\.ts/);
    assert.match(ctx, /Mac 屏幕内容概括：正在编辑代码。/);
    assert.match(ctx, /摄像头|不要提到/);
    assert.equal(described.length, 1);
    assert.deepEqual(senseDirs(root), []);
    assert.ok(calls.every((c) => c[0] !== "git" || c[2] !== path.join(projects, "soma")));
    const h = sensors.health();
    assert.equal(h.camera.skipReason, "camera_off");
    assert.equal(h.screenshot.permission, "granted");
    assert.equal(h.screenshot.lastSummary, "正在编辑代码。");
  });

  it("deletes the screenshot when vision fails and does not invent a description", async () => {
    const root = tmp();
    const sensors = new PresenceSensors({
      config: cfg({ SOMAX_HEARTBEAT_SENSE_GIT: "false" }),
      tempRoot: root,
      run: fakeRunner(root, { app: "Cursor" }, []),
      isCameraEnabled: () => false,
      describe: async () => {
        throw new Error("vision down");
      }
    });
    const ctx = await sensors.collect(openGates);
    assert.doesNotMatch(ctx, /屏幕内容概括/);
    assert.equal(sensors.health().screenshot.skipReason, "error");
    assert.deepEqual(senseDirs(root), []);
  });

  it("deletes temp files when screencapture fails", async () => {
    const root = tmp();
    const sensors = new PresenceSensors({
      config: cfg({ SOMAX_HEARTBEAT_SENSE_GIT: "false" }),
      tempRoot: root,
      run: fakeRunner(root, { shotFails: true }, []),
      isCameraEnabled: () => false,
      describe: async () => ({ ok: true, description: "不应出现" })
    });
    await sensors.collect(openGates);
    assert.equal(sensors.health().screenshot.skipReason, "screencapture_failed");
    assert.deepEqual(senseDirs(root), []);
  });

  it("skips screenshots for sensitive apps, missing permission, and when away", async () => {
    for (const [opts, reason] of [
      [{ app: "1Password" }, "sensitive_app"],
      [{ app: "Safari", title: "无痕浏览" }, "sensitive_window"],
      [{ app: "Cursor", permission: false }, "screen_recording_denied"],
      [{ app: "Cursor", idleNs: 900e9 }, "user_away"]
    ] as [FakeOpts, string][]) {
      const root = tmp();
      const calls: string[][] = [];
      const sensors = new PresenceSensors({
        config: cfg({ SOMAX_HEARTBEAT_SENSE_GIT: "false" }),
        tempRoot: root,
        run: fakeRunner(root, opts, calls),
        isCameraEnabled: () => false,
        describe: async () => ({ ok: true, description: "x" })
      });
      await sensors.collect(openGates);
      assert.equal(sensors.health().screenshot.skipReason, reason);
      assert.equal(calls.some((c) => c[0] === "screencapture"), false);
    }
  });

  it("pauses every sensor during DND, calls, disconnect, unpaired and quiet hours", async () => {
    const cases: [Partial<SensorGates>, string][] = [
      [{ dnd: true }, "dnd"],
      [{ inCall: true }, "in_call"],
      [{ deviceConnected: false }, "disconnected"],
      [{ devicePaired: false }, "unpaired"],
      [{ quietHours: true }, "quiet_hours"]
    ];
    for (const [patch, reason] of cases) {
      const root = tmp();
      const calls: string[][] = [];
      let captures = 0;
      const sensors = new PresenceSensors({
        config: cfg(),
        tempRoot: root,
        run: fakeRunner(root, {}, calls),
        isCameraEnabled: () => true,
        captureCamera: async () => {
          captures++;
          return { ok: false, width: 0, height: 0, format: "" };
        },
        describe: async () => ({ ok: true, description: "x" })
      });
      const ctx = await sensors.collect({ ...openGates, ...patch });
      assert.equal(ctx, "");
      assert.equal(calls.length, 0);
      assert.equal(captures, 0);
      const h = sensors.health();
      assert.equal(h.paused, true);
      assert.equal(h.pauseReason, reason);
      for (const k of ["git", "activity", "camera", "screen", "screenshot"] as const) assert.equal(h[k].skipReason, reason);
    }
  });

  it("captures the board camera only when it is already on, and deletes the frame", async () => {
    const root = tmp();
    let captures = 0;
    // 2x2 RGB565 big-endian, non-black
    const frame = Buffer.alloc(8, 0x7f);
    const sensors = new PresenceSensors({
      config: cfg({ SOMAX_HEARTBEAT_SENSE_GIT: "false", SOMAX_HEARTBEAT_SENSE_SCREENSHOT: "false" }),
      tempRoot: root,
      run: fakeRunner(root, {}, []),
      isCameraEnabled: () => true,
      captureCamera: async () => {
        captures++;
        return { ok: true, data: frame, width: 2, height: 2, format: "rgb565be" };
      },
      describe: async (p) => {
        assert.ok(p.startsWith(root));
        return { ok: true, description: "桌前有人在看屏幕" };
      }
    });
    const ctx = await sensors.collect(openGates);
    assert.equal(captures, 1);
    if (process.platform === "darwin") {
      assert.match(ctx, /摄像头看到：桌前有人在看屏幕/);
    }
    assert.deepEqual(senseDirs(root), []);

    let offCaptures = 0;
    const off = new PresenceSensors({
      config: cfg({ SOMAX_HEARTBEAT_SENSE_GIT: "false", SOMAX_HEARTBEAT_SENSE_SCREENSHOT: "false" }),
      tempRoot: root,
      run: fakeRunner(root, {}, []),
      isCameraEnabled: () => false,
      captureCamera: async () => {
        offCaptures++;
        return { ok: true, data: frame, width: 2, height: 2, format: "rgb565be" };
      }
    });
    await off.collect(openGates);
    assert.equal(offCaptures, 0);
    assert.equal(off.health().camera.skipReason, "camera_off");
  });

  it("deletes the camera frame when description fails", async () => {
    const root = tmp();
    const frame = Buffer.alloc(8, 0x7f);
    const sensors = new PresenceSensors({
      config: cfg({ SOMAX_HEARTBEAT_SENSE_GIT: "false", SOMAX_HEARTBEAT_SENSE_SCREENSHOT: "false" }),
      tempRoot: root,
      run: fakeRunner(root, {}, []),
      isCameraEnabled: () => true,
      captureCamera: async () => ({ ok: true, data: frame, width: 2, height: 2, format: "rgb565be" }),
      describe: async () => ({ ok: false, error: "nope" })
    });
    await sensors.collect(openGates);
    assert.deepEqual(senseDirs(root), []);
  });
});

describe("heartbeat prompt includes sensing", () => {
  it("passes sensor context to the LLM and exposes sensors in health", async () => {
    const root = tmp();
    const projects = tmp();
    makeRepo(projects, "somaX");
    const sensors = new PresenceSensors({
      config: cfg({ SOMAX_HEARTBEAT_GIT_ROOTS: projects, SOMAX_HEARTBEAT_SENSE_SCREENSHOT: "false" }),
      tempRoot: root,
      run: fakeRunner(root, { app: "Cursor", title: "somaX" }, []),
      isCameraEnabled: () => false
    });
    const calls: string[] = [];
    const llm = new MemoryLlm({
      provider: "mock",
      url: "",
      model: "mock",
      apiKey: "",
      mockResponder: (_s, user) => {
        calls.push(user);
        return '{"action":"quiet"}';
      }
    });
    const gates: HeartbeatGates = { deviceConnected: true, devicePaired: true, dnd: false, inCall: false };
    const hb = new Heartbeat({
      config: cfg(),
      hub: null,
      llm,
      sensors,
      getGates: () => gates,
      send: () => {},
      now: () => new Date(2026, 11, 25, 14, 0, 0),
      log: () => {}
    });
    assert.match(hb.buildPrompt(new Date(2026, 11, 25, 14, 0, 0), "桌前感知：测试"), /桌前感知：测试/);
    const action = await hb.tick();
    assert.ok(action === "quiet" || action === "mood", action);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /桌前感知/);
    assert.match(calls[0], /somaX/);
    assert.ok(hb.health().sensors);
    assert.equal(hb.health().sensors!.git.enabled, true);
  });

  it("does not sense when DND is on", async () => {
    const root = tmp();
    const calls: string[][] = [];
    const sensors = new PresenceSensors({
      config: cfg(),
      tempRoot: root,
      run: fakeRunner(root, {}, calls),
      isCameraEnabled: () => true
    });
    const llm = new MemoryLlm({ provider: "mock", url: "", model: "mock", apiKey: "", mockResponder: () => '{"action":"quiet"}' });
    const hb = new Heartbeat({
      config: cfg(),
      hub: null,
      llm,
      sensors,
      getGates: () => ({ deviceConnected: true, devicePaired: true, dnd: true, inCall: false }),
      send: () => {},
      now: () => new Date(2026, 11, 25, 14, 0, 0),
      log: () => {}
    });
    assert.equal(await hb.tick(), "skipped");
    assert.equal(calls.length, 0);
    assert.equal(hb.health().sensors!.pauseReason, "dnd");
  });
});
