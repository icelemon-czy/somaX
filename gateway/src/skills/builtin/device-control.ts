import type { AnnounceModeSetting, DevicePageName } from "../../protocol/types.js";
import type { SkillDefinition } from "../types.js";

export const VALID_DEVICE_PAGES: readonly DevicePageName[] = [
  "companion",
  "history",
  "settings",
  "selftest",
  "map"
];

export const VALID_ANNOUNCE_MODES: readonly AnnounceModeSetting[] = [
  "off",
  "results",
  "auto"
];

const PAGE_LABELS: Record<DevicePageName, string> = {
  companion: "主界面",
  history: "聊天记录页",
  settings: "设置页",
  selftest: "硬件自测页",
  map: "地图页"
};

const ANNOUNCE_SPOKEN: Record<AnnounceModeSetting, string> = {
  off: "好的，以后我都安静待着，不自己开口。",
  results: "好的，以后只在有结果的时候念给你听。",
  auto: "好的，以后有合适的事我会轻声告诉你。"
};

export const deviceControlSkill: SkillDefinition = {
  id: "device-control",
  tier: "hot",
  risk: "safe_act",
  description: "控制 Korvo-1 音量、扬声器静音、屏幕页面切换（含地图页）、勿扰模式和主动开口模式",
  tools: [
    {
      type: "function",
      name: "control_device",
      description:
        "直接控制 Korvo-1 开发板硬件功能与相处模式：设置或增减音量、静音/开启扬声器、切换屏幕页面（主界面、地图、聊天记录、设置、硬件自测）、开关勿扰模式（如「先别打扰我」「开启勿扰」「取消勿扰」）、切换主动开口模式（如「别自己开口」->off、「以后只念结果」->results、「可以自己开口」->auto）。",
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
              "open_page",
              "set_dnd",
              "set_announce_mode"
            ],
            description: "要执行的硬件或模式控制动作"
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
          },
          enabled: {
            type: "boolean",
            description: "当 action 为 set_dnd 时是否开启勿扰模式（true=开启勿扰，false=关闭勿扰）"
          },
          announce_mode: {
            type: "string",
            enum: ["off", "results", "auto"],
            description:
              "当 action 为 set_announce_mode 时的主动开口模式：off=不主动开口，results=仅念结果，auto=自动判断开口"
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
    if (action === "set_dnd") {
      if (typeof args.enabled !== "boolean") {
        return { ok: false, reason: "缺少有效的勿扰开关值（enabled）" };
      }
      const enabled = args.enabled;
      ctx.sendDeviceControl("set_dnd", { enabled });
      return {
        ok: true,
        dnd: enabled,
        spoken: enabled ? "好的，先不打扰你了，有事随时叫我。" : "好的，已经取消勿扰啦。"
      };
    }
    if (action === "set_announce_mode") {
      const mode = String(args.announce_mode ?? args.mode ?? "").trim().toLowerCase() as AnnounceModeSetting;
      if (!VALID_ANNOUNCE_MODES.includes(mode)) {
        return { ok: false, reason: "不支持的主动开口模式，可选 off / results / auto" };
      }
      ctx.sendDeviceControl("set_announce_mode", { announceMode: mode });
      return {
        ok: true,
        announce_mode: mode,
        spoken: ANNOUNCE_SPOKEN[mode]
      };
    }
    return { ok: false, reason: "不支持的硬件控制动作" };
  }
};
