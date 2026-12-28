import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { captureTempScreenshot } from "../../proactive/sensors/screen.js";
import type { SkillDefinition } from "../types.js";

export const macScreenSkill: SkillDefinition = {
  id: "mac-screen",
  tier: "mac",
  risk: "read",
  description: "截取 Mac 当前屏幕并用视觉模型描述回答（缺权限时口头提示）",
  instruction:
    "看电脑屏幕：用户让你看看电脑屏幕上有什么、帮忙读一下屏幕内容或报错时调用 mac_screen（看真实桌面/看你面前用 see_camera，看电脑屏幕用 mac_screen）。",
  tools: [
    {
      type: "function",
      name: "mac_screen",
      description:
        "截取 Mac 电脑当前屏幕画面并分析回答用户问题（例如「看看我电脑屏幕上有什么」「帮我看下这个报错」）。注意：看摄像头真实画面请用 see_camera。",
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description: "用户想从电脑屏幕上了解什么；不填则简要描述屏幕内容"
          }
        }
      }
    }
  ],
  async execute(_toolName, args, ctx) {
    const question = typeof args.question === "string" && args.question.trim() ? args.question.trim() : undefined;
    const tmpDir = path.join(os.tmpdir(), "somax-mac-screen-" + crypto.randomBytes(6).toString("hex"));
    try {
      const shot = await captureTempScreenshot(
        async (cmd, cmdArgs, opts) => {
          const r = await ctx.runCommand(cmd, cmdArgs, opts);
          return {
            ok: r.ok,
            stdout: r.stdout,
            stderr: r.stderr,
            code: r.code,
            timedOut: r.timedOut,
            refused: Boolean(r.refused)
          };
        },
        tmpDir
      );
      if (!shot.ok || !shot.path) {
        return {
          ok: false,
          permissionDenied: true,
          reason: shot.error ?? "screencapture_failed",
          spoken: "电脑暂时截不到屏幕，可能还没有开启屏幕录制权限，可以去系统设置的隐私与安全性里打开。"
        };
      }
      const vision = await ctx.describeMacScreenshot(shot.path, question);
      if (!vision.ok || !vision.description) {
        return {
          ok: false,
          reason: vision.error ?? "vision_failed",
          spoken: "屏幕截到了，不过看图的时候出了点小问题。"
        };
      }
      return {
        ok: true,
        description: vision.description,
        spoken: vision.description
      };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
};
