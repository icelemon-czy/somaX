import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { LiveQwenRealtimeClient, LULU_QWEN_TOOLS, LULU_SYSTEM_INSTRUCTIONS } from "../src/qwen/client.js";
import { ConfirmationManager } from "../src/skills/confirm.js";
import { loadColdSkills, parseSkillMarkdown, formatColdSkillsIndex } from "../src/skills/loader.js";
import { DEFAULT_SKILLS_POLICY, loadSkillsPolicy, mergeSkillsPolicy } from "../src/skills/policy.js";
import { createDefaultSkillRegistry } from "../src/skills/registry.js";
import { parseBatteryOutput } from "../src/skills/builtin/mac-info.js";
import { resolveProjectPath, validateUrl } from "../src/skills/builtin/mac-app.js";
import type { SkillCommandResult, SkillCommandRunner, SkillContext } from "../src/skills/types.js";
import { loadConfig } from "../src/config.js";
import { GatewayServer } from "../src/server/gateway-server.js";

const FORBIDDEN_PERSONA = /后台|异步|worker|工具|Soma Worker/i;

function makeMockContext(
  reg: ReturnType<typeof createDefaultSkillRegistry>,
  overrides?: Partial<SkillContext>
): { ctx: SkillContext; deviceControls: Array<{ action: string; opts: unknown }>; workerTasks: string[]; commands: Array<{ cmd: string; args: string[] }> } {
  const deviceControls: Array<{ action: string; opts: unknown }> = [];
  const workerTasks: string[] = [];
  const commands: Array<{ cmd: string; args: string[] }> = [];
  const defaultRun: SkillCommandRunner = async (cmd, args) => {
    commands.push({ cmd, args });
    return { ok: true, stdout: "", stderr: "", code: 0, timedOut: false };
  };
  const ctx: SkillContext = {
    sendDeviceControl: (action, opts) => deviceControls.push({ action, opts }),
    getDeviceState: () => ({ cameraEnabled: false, volumeLevel: 70, speakerEnabled: true, dndEnabled: false }),
    captureAndDescribe: async () => ({ ok: true, description: "桌上有一只柴犬" }),
    describeMacScreenshot: async () => ({ ok: true, description: "屏幕上开着代码编辑器" }),
    enqueueWorkerTask: (taskText) => {
      workerTasks.push(taskText);
      return { taskId: "t#" + String(workerTasks.length), status: "queued" };
    },
    getWorkerTask: () => undefined,
    cancelWorkerTask: () => ({ ok: false, reason: "none" }),
    endConversation: () => {},
    runCommand: defaultRun,
    policy: reg.getPolicy(),
    confirm: reg.getConfirmationManager(),
    getColdSkill: (id) => reg.getColdSkill(id),
    listColdSkills: () => reg.listColdSkills(),
    log: () => {},
    ...overrides
  };
  return { ctx, deviceControls, workerTasks, commands };
}

describe("Phase 1: SkillRegistry & hardware hot skills (including map)", () => {
  it("includes map in control_device schema and system instructions", () => {
    assert.ok(LULU_SYSTEM_INSTRUCTIONS.includes("地图"));
    const ctrl = LULU_QWEN_TOOLS.find((t) => t.name === "control_device");
    assert.ok(ctrl, "control_device tool missing");
    const props = (ctrl.parameters as { properties: Record<string, { enum?: string[] }> }).properties;
    assert.ok(props.page?.enum?.includes("map"), "map missing from control_device page enum");
  });

  it("dispatches open_page map and rejects unknown pages", async () => {
    const reg = createDefaultSkillRegistry({ createPolicyIfMissing: false });
    const { ctx, deviceControls } = makeMockContext(reg);

    const okRes = await reg.dispatch("control_device", { action: "open_page", page: "map" }, ctx);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.page, "map");
    assert.ok(String(okRes.spoken).includes("地图页"));
    assert.deepEqual(deviceControls, [{ action: "open_page", opts: { page: "map" } }]);

    const badRes = await reg.dispatch("control_device", { action: "open_page", page: "unknown_page" }, ctx);
    assert.equal(badRes.ok, false);
  });
});

describe("Phase 2: Confirmation state machine, policy, and Mac instant skills", () => {
  it("gates lock_screen behind 15s verbal confirmation and cancels on timeout", async () => {
    let fakeNow = 100_000;
    const reg = createDefaultSkillRegistry({ createPolicyIfMissing: false, now: () => fakeNow });
    const { ctx, commands } = makeMockContext(reg);

    // Cannot bypass by passing confirmed=true on first call
    const bypass = await reg.dispatch("mac_media", { action: "lock_screen", confirmed: true }, ctx);
    assert.equal(bypass.ok, false);
    assert.equal(bypass.needsConfirmation, true);
    assert.equal(commands.length, 0);

    // Confirm within 15s succeeds
    fakeNow += 5_000;
    const accepted = await reg.dispatch("mac_media", { action: "lock_screen", confirmed: true }, ctx);
    assert.equal(accepted.ok, true);
    assert.equal(commands.length, 1);
    assert.equal(commands[0].cmd, "pmset");
    assert.deepEqual(commands[0].args, ["displaysleepnow"]);

    // New request that expires after 15s does not execute
    const prompt2 = await reg.dispatch("mac_media", { action: "lock_screen" }, ctx);
    assert.equal(prompt2.needsConfirmation, true);
    fakeNow += 16_000;
    const expired = await reg.dispatch("mac_media", { action: "lock_screen", confirmed: true }, ctx);
    assert.equal(expired.ok, false);
    assert.equal(expired.expired, true);
    assert.equal(commands.length, 1);
  });

  it("gates quit_app behind verbal confirmation", async () => {
    let fakeNow = 50_000;
    const reg = createDefaultSkillRegistry({ createPolicyIfMissing: false, now: () => fakeNow });
    const { ctx, commands } = makeMockContext(reg);

    const ask = await reg.dispatch("mac_app", { action: "quit_app", app: "Safari" }, ctx);
    assert.equal(ask.ok, false);
    assert.equal(ask.needsConfirmation, true);
    assert.equal(commands.length, 0);

    fakeNow += 3_000;
    const ok = await reg.dispatch("mac_app", { action: "quit_app", app: "Safari", confirmed: true }, ctx);
    assert.equal(ok.ok, true);
    assert.equal(commands.length, 1);
    assert.equal(commands[0].cmd, "osascript");
  });

  it("validates apps, URLs, and ~/Projects traversal", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "somax-mac-app-"));
    const projDir = path.join(tmpHome, "Projects", "somaX");
    fs.mkdirSync(projDir, { recursive: true });

    const policy = mergeSkillsPolicy({ mac: { projectsRoot: path.join(tmpHome, "Projects") } });
    const reg = createDefaultSkillRegistry({ createPolicyIfMissing: false, policy });
    const { ctx, commands } = makeMockContext(reg);

    // Blocked app (Terminal) is refused
    const blocked = await reg.dispatch("mac_app", { action: "open_app", app: "Terminal" }, ctx);
    assert.equal(blocked.ok, false);
    assert.equal(commands.length, 0);

    // URL scheme validation
    assert.equal(validateUrl("https://example.com/a", policy).ok, true);
    assert.equal(validateUrl("file:///etc/passwd", policy).ok, false);
    assert.equal(validateUrl("javascript:alert(1)", policy).ok, false);

    // Project traversal rejected, valid project accepted
    assert.equal(resolveProjectPath("../outside", policy, tmpHome).ok, false);
    assert.equal(resolveProjectPath("/etc", policy, tmpHome).ok, false);
    const validProj = resolveProjectPath("somaX", policy, tmpHome);
    assert.equal(validProj.ok, true);

    const openProj = await reg.dispatch("mac_app", { action: "open_project", project: "somaX", editor: "cursor" }, ctx);
    assert.equal(openProj.ok, true);
    assert.equal(commands[0].cmd, "open");
    assert.deepEqual(commands[0].args, ["-a", "Cursor", projDir]);

    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it("auto-creates skills-policy.json and enforces disabled skills and allowedApps", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-policy-"));
    const policyPath = path.join(tmpDir, "skills-policy.json");
    const created = loadSkillsPolicy(policyPath, { createIfMissing: true });
    assert.equal(fs.existsSync(policyPath), true);
    assert.equal(created.mac.confirmTimeoutMs, DEFAULT_SKILLS_POLICY.mac.confirmTimeoutMs);

    fs.writeFileSync(
      policyPath,
      JSON.stringify({ enabled: { "mac-screen": false }, mac: { allowedApps: ["Safari"] } }),
      "utf8"
    );
    const reg = createDefaultSkillRegistry({ policyPath });
    assert.ok(!reg.getQwenTools().some((t) => t.name === "mac_screen"));

    const { ctx } = makeMockContext(reg);
    const disabledRes = await reg.dispatch("mac_screen", {}, ctx);
    assert.equal(disabledRes.ok, false);

    const deniedApp = await reg.dispatch("mac_app", { action: "open_app", app: "Cursor" }, ctx);
    assert.equal(deniedApp.ok, false);
    const allowedApp = await reg.dispatch("mac_app", { action: "open_app", app: "Safari" }, ctx);
    assert.equal(allowedApp.ok, true);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("parses battery output and handles mac_screen permission failure gracefully", async () => {
    const b = parseBatteryOutput("Now drawing from 'Battery Power'\n -InternalBattery-0\t84%; discharging; 5:12 remaining");
    assert.equal(b.percent, 84);
    assert.equal(b.status, "使用电池");
    assert.equal(b.remaining, "5:12");

    const reg = createDefaultSkillRegistry({ createPolicyIfMissing: false });
    const failRunner: SkillCommandRunner = async () => ({
      ok: false,
      stdout: "",
      stderr: "could not create image from display",
      code: 1,
      timedOut: false
    });
    const { ctx } = makeMockContext(reg, { runCommand: failRunner });
    const res = await reg.dispatch("mac_screen", { question: "屏幕上是什么" }, ctx);
    assert.equal(res.ok, false);
    assert.equal(res.permissionDenied, true);
    assert.ok(String(res.spoken).includes("屏幕录制权限"));
    assert.ok(!FORBIDDEN_PERSONA.test(String(res.spoken)));
  });
});

describe("Phase 3: Cold skills loader, index injection, run_skill, and hot reload", () => {
  it("loads SKILL.md files, injects compact index without adding cold tools, and runs via WorkerRunner", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-cold-"));
    const weatherDir = path.join(tmpDir, "weather");
    fs.mkdirSync(weatherDir, { recursive: true });
    fs.writeFileSync(
      path.join(weatherDir, "SKILL.md"),
      "---\nname: 查天气\ntrigger: 用户问天气或气温\ndescription: 查询实时天气\nrisk: read\n---\n查上海天气并用一句中文口语回答。\n",
      "utf8"
    );

    const reg = createDefaultSkillRegistry({ skillsDir: tmpDir, createPolicyIfMissing: false });
    const tools = reg.getQwenTools();
    assert.ok(tools.some((t) => t.name === "run_skill"));
    assert.ok(!tools.some((t) => t.name === "weather"), "cold skill must not be added to tools list");

    const extra = reg.getInstructionsExtra();
    assert.ok(extra.includes("weather（查天气）"));

    const { ctx, workerTasks } = makeMockContext(reg);
    const res = await reg.dispatch("run_skill", { skill_id: "weather", input: "今天上海冷不冷" }, ctx);
    assert.equal(res.ok, true);
    assert.equal(workerTasks.length, 1);
    assert.ok(workerTasks[0].includes("查上海天气并用一句中文口语回答"));
    assert.ok(workerTasks[0].includes("今天上海冷不冷"));
    assert.ok(String(res.spoken).includes("让我想想"));
    assert.ok(!FORBIDDEN_PERSONA.test(String(res.spoken)));

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("sends dynamic tools (with map) and cold skill index in LiveQwenRealtimeClient session.update", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "somax-session-"));
    fs.mkdirSync(path.join(tmpDir, "weather"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "weather", "SKILL.md"),
      "---\nname: 查天气\ndescription: 查实时天气\n---\n查天气步骤\n",
      "utf8"
    );
    const reg = createDefaultSkillRegistry({ skillsDir: tmpDir, createPolicyIfMissing: false });

    let sessionUpdate: Record<string, unknown> | null = null;
    const wss = new WebSocketServer({ port: 0 });
    const addr = wss.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    wss.on("connection", (ws: WebSocket) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        if (msg.type === "session.update") sessionUpdate = msg;
      });
    });

    const client = new LiveQwenRealtimeClient({
      url: `ws://127.0.0.1:${port}/api-ws/v1/realtime`,
      apiKey: "test-key",
      model: "qwen-audio-3.0-realtime-plus",
      voice: "longanqian",
      getTools: () => reg.getQwenTools(),
      getExtraInstructions: () => reg.getInstructionsExtra()
    });
    await client.connect();
    await new Promise((r) => setTimeout(r, 60));

    assert.ok(sessionUpdate, "session.update was not sent");
    const session = (sessionUpdate as { session: { tools: Array<{ name: string; parameters?: { properties?: { page?: { enum?: string[] } } } }>; instructions: string } }).session;
    const names = session.tools.map((t) => t.name);
    assert.ok(names.includes("control_device"));
    assert.ok(names.includes("mac_app"));
    assert.ok(names.includes("run_skill"));
    assert.ok(!names.includes("weather"));
    const ctrl = session.tools.find((t) => t.name === "control_device");
    assert.ok(ctrl?.parameters?.properties?.page?.enum?.includes("map"));
    assert.ok(session.instructions.includes("weather（查天气）"));

    client.disconnect();
    await new Promise<void>((r) => wss.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("serves GET /api/skills and hot-reloads new SKILL.md via POST /api/skills/reload", async () => {
    const tmpCfg = fs.mkdtempSync(path.join(os.tmpdir(), "somax-http-skills-"));
    const skillsDir = path.join(tmpCfg, "skills");
    fs.mkdirSync(skillsDir, { recursive: true });

    const cfg = loadConfig({
      configDir: tmpCfg,
      env: {
        SOMAX_QWEN_MODE: "mock",
        SOMAX_HOST: "127.0.0.1",
        SOMAX_PORT: "0",
        SOMAX_MDNS_ENABLED: "false",
        SOMAX_CAFFEINATE: "false",
        SOMAX_MEMORY_ENABLED: "false",
        SOMAX_HEARTBEAT_ENABLED: "false",
        SOMAX_WORKER_DIR: tmpCfg
      }
    });
    const srv = new GatewayServer(cfg, {
      skillsDir,
      skillsPolicyPath: path.join(tmpCfg, "skills-policy.json"),
      log: () => {}
    });
    await srv.start();
    const port = srv.getPort();

    try {
      const r1 = await fetch(`http://127.0.0.1:${port}/api/skills`);
      assert.equal(r1.status, 200);
      const j1 = (await r1.json()) as { ok: boolean; counts: { cold: number }; activeTools: string[] };
      assert.equal(j1.ok, true);
      assert.equal(j1.counts.cold, 0);
      assert.ok(j1.activeTools.includes("mac_app"));

      // Drop a new SKILL.md and hit POST /api/skills/reload
      fs.mkdirSync(path.join(skillsDir, "notes-lookup"), { recursive: true });
      fs.writeFileSync(
        path.join(skillsDir, "notes-lookup", "SKILL.md"),
        "---\nname: 查笔记\ntrigger: 用户问笔记\ndescription: 搜索本地笔记\n---\n搜索并总结笔记。\n",
        "utf8"
      );
      const r2 = await fetch(`http://127.0.0.1:${port}/api/skills/reload`, { method: "POST" });
      assert.equal(r2.status, 200);
      const j2 = (await r2.json()) as { ok: boolean; counts: { cold: number }; cold: Array<{ id: string }> };
      assert.equal(j2.ok, true);
      assert.equal(j2.counts.cold, 1);
      assert.equal(j2.cold[0].id, "notes-lookup");
    } finally {
      await srv.stop();
      fs.rmSync(tmpCfg, { recursive: true, force: true });
    }
  });
});
