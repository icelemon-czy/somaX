import type { DevicePageName } from "../../protocol/types.js";
import type { SkillDefinition } from "../types.js";

export const VALID_DEVICE_PAGES: readonly DevicePageName[] = [
  "companion",
  "history",
  "settings",
  "selftest",
  "map"
];

const PAGE_LABELS: Record<DevicePageName, string> = {
  companion: "主界面",
  history: "聊天记录页",
  settings: "设置页",
  selftest: "硬件自测页",
  map: "地图页"
};

export const deviceControlSkill: SkillDefinition = {
  id: "device-control",
  tier: "hot",
  risk: "safe_act",
  description: "控制 Korvo-1 音量、扬声器静音和屏幕页面切换（含地图页）",
  tools: [
    {
      type: "function",
      name: "control_device",
      description:
        "直接控制 Korvo-1 开发板硬件功能：设置或增减音量、静音/开启扬声器、切换屏幕页面（主界面、地图、聊天记录、设置、硬件自测）。",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "set_volume",
              "volume_up",
              "volume_down",
              "mute_speaker",
              "unmute_speaker",
              "open_page"
            ],
            description: "要执行的硬件控制动作"
          },
          volume: {
            type: "integer",
            minimum: 0,
            maximum: 100,
            description: "当 action 为 set_volume 时的目标音量（0-100）"
          },
          page: {
            type: "string",
            enum: ["companion", "history", "settings", "selftest", "map"],
            description:
              "当 action 为 open_page 时的目标页面：companion=主界面，map=地图页，history=聊天记录，settings=设置，selftest=硬件自测"
          }
        },
        required: ["action"]
      }
    }
  ],
  execute(_toolName, args, ctx) {
    const action = String(args.action ?? "").trim().toLowerCase();
    if (action === "set_volume") {
      const raw = Number(args.volume);
      if (!Number.isFinite(raw)) {
        return { ok: false, reason: "缺少有效音量值" };
      }
      const level = Math.max(0, Math.min(100, Math.round(raw)));
      ctx.sendDeviceControl("set_volume", { volume: level });
      return {
        ok: true,
        volume: level,
        spoken: "好的，音量已经调到 " + String(level) + "。"
      };
    }
    if (action === "volume_up") {
      ctx.sendDeviceControl("volume_up");
      const vol = ctx.getDeviceState().volumeLevel;
      return {
        ok: true,
        volume: vol,
        spoken: "好的，声音调大到 " + String(vol) + " 了。"
      };
    }
    if (action === "volume_down") {
      ctx.sendDeviceControl("volume_down");
      const vol = ctx.getDeviceState().volumeLevel;
      return {
        ok: true,
        volume: vol,
        spoken: "好的，声音调小到 " + String(vol) + " 了。"
      };
    }
    if (action === "mute_speaker") {
      ctx.sendDeviceControl("mute_speaker");
      return {
        ok: true,
        speaker: "muted",
        spoken: "好的，扬声器已静音。"
      };
    }
    if (action === "unmute_speaker") {
      ctx.sendDeviceControl("unmute_speaker");
      return {
        ok: true,
        speaker: "on",
        spoken: "好的，扬声器已经打开了。"
      };
    }
    if (action === "open_page") {
      const page = String(args.page ?? "").trim().toLowerCase() as DevicePageName;
      if (!VALID_DEVICE_PAGES.includes(page)) {
        return { ok: false, reason: "不支持的页面名称" };
      }
      ctx.sendDeviceControl("open_page", { page });
      return {
        ok: true,
        page,
        spoken: "好的，已切换到" + PAGE_LABELS[page] + "。"
      };
    }
    return { ok: false, reason: "不支持的硬件控制动作" };
  }
};
