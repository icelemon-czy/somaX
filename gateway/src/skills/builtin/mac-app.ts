import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandHomeDir, isAppAllowed, type SkillsPolicy } from "../policy.js";
import type { SkillDefinition } from "../types.js";

const SAFE_APP_NAME_RE = /^[a-zA-Z0-9\u4e00-\u9fff ._\-+()]{1,64}$/;

export function validateAppName(raw: unknown, policy: SkillsPolicy): { ok: true; app: string } | { ok: false; reason: string; spoken: string } {
  const app = String(raw ?? "").trim();
  if (!app || !SAFE_APP_NAME_RE.test(app)) {
    return { ok: false, reason: "无效的应用名称", spoken: "应用名字看起来不太对，能再说一遍吗？" };
  }
  const check = isAppAllowed(policy, app);
  if (!check.ok) {
    return { ok: false, reason: check.reason ?? "不允许操作该应用", spoken: "出于安全考虑，我不能直接操作这个应用。" };
  }
  return { ok: true, app };
}

export function validateUrl(raw: unknown, policy: SkillsPolicy): { ok: true; url: string } | { ok: false; reason: string; spoken: string } {
  const text = String(raw ?? "").trim();
  if (!text) {
    return { ok: false, reason: "缺少网址", spoken: "你想打开哪个网址呀？" };
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, reason: "无效网址", spoken: "这个网址格式不太对，麻烦说清楚一点。" };
  }
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (!policy.mac.allowedUrlSchemes.includes(scheme)) {
    return { ok: false, reason: "不支持的网址协议：" + scheme, spoken: "我只能打开普通的 http 或 https 网页链接。" };
  }
  return { ok: true, url: parsed.toString() };
}

export function resolveProjectPath(
  rawProject: unknown,
  policy: SkillsPolicy,
  homeDir = os.homedir()
): { ok: true; targetPath: string; name: string } | { ok: false; reason: string; spoken: string } {
  const rel = String(rawProject ?? "").trim();
  if (!rel || rel.includes("\0") || path.isAbsolute(rel)) {
    return { ok: false, reason: "无效的项目名称", spoken: "请告诉我 ~/Projects 下面的项目名字。" };
  }
  const root = path.resolve(expandHomeDir(policy.mac.projectsRoot, homeDir));
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(root + path.sep)) {
    return { ok: false, reason: "项目路径越界", spoken: "我只能打开你 Projects 目录里面的项目。" };
  }
  if (!fs.existsSync(target)) {
    return { ok: false, reason: "项目不存在：" + rel, spoken: "我在 Projects 里没找到叫 " + rel + " 的项目。" };
  }
  try {
    const realRoot = fs.realpathSync(root);
    const realTarget = fs.realpathSync(target);
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
      return { ok: false, reason: "项目软链接越界", spoken: "我只能打开你 Projects 目录里面的项目。" };
    }
  } catch {
    return { ok: false, reason: "无法访问项目路径", spoken: "我暂时打不开这个项目目录。" };
  }
  return { ok: true, targetPath: target, name: path.basename(target) };
}

export const macAppSkill: SkillDefinition = {
  id: "mac-app",
  tier: "mac",
  risk: "safe_act",
  description: "在 Mac 上打开/切换/隐藏/退出应用、打开网页、用 Cursor 或 Finder 打开 ~/Projects 下的项目",
  instruction:
    "电脑应用操作：用户让你打开/切换/隐藏应用、打开网页，或用 Cursor/Finder 打开项目时调用 mac_app；退出应用前必须先口头向用户确认，用户同意后再带 confirmed=true 调用。",
  tools: [
    {
      type: "function",
      name: "mac_app",
      description:
        "直接操作 Mac 电脑上的应用、网页或 ~/Projects 项目：打开/切换应用、隐藏应用、退出应用（需先确认）、打开 http/https 网页、用 Cursor 或 Finder 打开项目目录。",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["open_app", "switch_app", "hide_app", "quit_app", "open_url", "open_project"],
            description: "要执行的电脑应用动作"
          },
          app: { type: "string", description: "应用名称，例如 Cursor、Safari、WeChat、Music" },
          url: { type: "string", description: "要打开的 http 或 https 网址" },
          project: { type: "string", description: "~/Projects 下的项目名，例如 somaX" },
          editor: {
            type: "string",
            enum: ["cursor", "finder"],
            description: "open_project 时用 Cursor 还是 Finder 打开，默认 cursor"
          },
          confirmed: {
            type: "boolean",
            description: "仅在 quit_app 已口头询问且用户在 15 秒内明确确认后才传 true"
          }
        },
        required: ["action"]
      }
    }
  ],
  async execute(_toolName, args, ctx) {
    const action = String(args.action ?? "").trim().toLowerCase();

    if (action === "open_app" || action === "switch_app") {
      const v = validateAppName(args.app, ctx.policy);
      if (!v.ok) return { ok: false, reason: v.reason, spoken: v.spoken };
      const r = await ctx.runCommand("open", ["-a", v.app], { timeoutMs: 5_000 });
      if (!r.ok) {
        return { ok: false, reason: r.stderr || "open_failed", spoken: "没能打开 " + v.app + "，可能电脑上没装这个应用。" };
      }
      return {
        ok: true,
        app: v.app,
        spoken: action === "switch_app" ? "好的，已经切到 " + v.app + " 了。" : "好的，已经帮你打开 " + v.app + " 了。"
      };
    }

    if (action === "hide_app") {
      const v = validateAppName(args.app, ctx.policy);
      if (!v.ok) return { ok: false, reason: v.reason, spoken: v.spoken };
      const script = 'tell application "System Events" to set visible of process "' + v.app + '" to false';
      const r = await ctx.runCommand("osascript", ["-e", script], { timeoutMs: 5_000 });
      if (!r.ok) {
        return { ok: false, reason: r.stderr || "hide_failed", spoken: "没能隐藏 " + v.app + "，可能它现在没在运行。" };
      }
      return { ok: true, app: v.app, spoken: "好的，已经把 " + v.app + " 隐藏起来了。" };
    }

    if (action === "quit_app") {
      const v = validateAppName(args.app, ctx.policy);
      if (!v.ok) return { ok: false, reason: v.reason, spoken: v.spoken };
      const confirmed = args.confirmed === true || args.confirmed === "true";
      const gate = ctx.confirm.check("mac_app:quit:" + v.app.toLowerCase(), "退出 " + v.app, confirmed);
      if (gate.status !== "approved") {
        return {
          ok: false,
          needsConfirmation: gate.status === "prompt",
          expired: gate.status === "expired",
          spoken: gate.spoken
        };
      }
      const script = 'tell application "' + v.app + '" to quit';
      const r = await ctx.runCommand("osascript", ["-e", script], { timeoutMs: 5_000 });
      if (!r.ok) {
        return { ok: false, reason: r.stderr || "quit_failed", spoken: "退出 " + v.app + " 时出了点问题。" };
      }
      return { ok: true, app: v.app, spoken: "好的，已经退出 " + v.app + " 了。" };
    }

    if (action === "open_url") {
      const v = validateUrl(args.url, ctx.policy);
      if (!v.ok) return { ok: false, reason: v.reason, spoken: v.spoken };
      const r = await ctx.runCommand("open", [v.url], { timeoutMs: 5_000 });
      if (!r.ok) {
        return { ok: false, reason: r.stderr || "open_url_failed", spoken: "这个网页暂时没打开。" };
      }
      return { ok: true, url: v.url, spoken: "好的，已经在电脑上打开这个网页了。" };
    }

    if (action === "open_project") {
      const v = resolveProjectPath(args.project, ctx.policy);
      if (!v.ok) return { ok: false, reason: v.reason, spoken: v.spoken };
      const editor = String(args.editor ?? "cursor").trim().toLowerCase() === "finder" ? "finder" : "cursor";
      const cmdArgs = editor === "finder" ? [v.targetPath] : ["-a", "Cursor", v.targetPath];
      const r = await ctx.runCommand("open", cmdArgs, { timeoutMs: 5_000 });
      if (!r.ok) {
        return { ok: false, reason: r.stderr || "open_project_failed", spoken: "没能打开项目 " + v.name + "。" };
      }
      return {
        ok: true,
        project: v.name,
        editor,
        spoken: editor === "finder" ? "好的，已经在访达里打开 " + v.name + " 了。" : "好的，已经在 Cursor 里打开 " + v.name + " 了。"
      };
    }

    return { ok: false, reason: "不支持的电脑应用动作", spoken: "这个电脑操作我现在还不支持。" };
  }
};
