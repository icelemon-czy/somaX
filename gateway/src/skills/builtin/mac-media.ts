import type { SkillDefinition } from "../types.js";

function mediaScript(cmd: "playpause" | "next track" | "previous track"): string {
  return [
    'tell application "System Events"',
    '  set musicOn to (name of processes) contains "Music"',
    '  set spotifyOn to (name of processes) contains "Spotify"',
    'end tell',
    'if spotifyOn then',
    '  tell application "Spotify" to ' + cmd,
    '  return "Spotify"',
    'else if musicOn then',
    '  tell application "Music" to ' + cmd,
    '  return "Music"',
    'else',
    '  return "NONE"',
    'end if'
  ].join("\n");
}

export const macMediaSkill: SkillDefinition = {
  id: "mac-media",
  tier: "mac",
  risk: "safe_act",
  description: "控制 Mac 媒体播放/暂停、切歌、电脑系统音量/静音，以及锁屏（需确认）",
  instruction:
    "电脑媒体与音量：用户让你暂停/继续播放电脑音乐、上一首/下一首、调电脑系统音量或静音时调用 mac_media；锁屏属于敏感操作，必须先口头确认后再带 confirmed=true 调用。",
  tools: [
    {
      type: "function",
      name: "mac_media",
      description:
        "控制 Mac 电脑的音乐播放（播放/暂停、下一首、上一首）、电脑系统音量/静音，或锁定电脑屏幕（锁屏需先口头确认）。注意：调 Soma 自身音量请用 control_device。",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "play_pause",
              "next_track",
              "prev_track",
              "set_volume",
              "volume_up",
              "volume_down",
              "mute",
              "unmute",
              "lock_screen"
            ],
            description: "要执行的 Mac 媒体或音量动作"
          },
          volume: {
            type: "integer",
            minimum: 0,
            maximum: 100,
            description: "set_volume 时的目标电脑音量（0-100）"
          },
          confirmed: {
            type: "boolean",
            description: "仅在 lock_screen 已口头询问且用户在 15 秒内明确确认后才传 true"
          }
        },
        required: ["action"]
      }
    }
  ],
  async execute(_toolName, args, ctx) {
    const action = String(args.action ?? "").trim().toLowerCase();

    if (action === "play_pause" || action === "next_track" || action === "prev_track") {
      const map = {
        play_pause: { cmd: "playpause" as const, spoken: "好的，已经切换电脑音乐播放状态了。" },
        next_track: { cmd: "next track" as const, spoken: "好的，已经切到下一首了。" },
        prev_track: { cmd: "previous track" as const, spoken: "好的，已经切回上一首了。" }
      }[action];
      const r = await ctx.runCommand("osascript", ["-e", mediaScript(map.cmd)], { timeoutMs: 4_000 });
      if (!r.ok) {
        return { ok: false, reason: r.stderr || "media_failed", spoken: "控制电脑音乐时出了点问题。" };
      }
      const player = r.stdout.trim();
      if (player === "NONE") {
        return { ok: false, reason: "no_player_running", spoken: "电脑上现在没有打开音乐或 Spotify。" };
      }
      return { ok: true, player, spoken: map.spoken };
    }

    if (action === "set_volume") {
      const raw = Number(args.volume);
      if (!Number.isFinite(raw)) {
        return { ok: false, reason: "缺少有效音量值", spoken: "你想把电脑音量调到多少呀？" };
      }
      const level = Math.max(0, Math.min(100, Math.round(raw)));
      const r = await ctx.runCommand("osascript", ["-e", "set volume output volume " + String(level)], {
        timeoutMs: 3_000
      });
      if (!r.ok) return { ok: false, reason: r.stderr || "volume_failed", spoken: "调节电脑音量失败了。" };
      return { ok: true, volume: level, spoken: "好的，电脑音量已经调到 " + String(level) + " 了。" };
    }

    if (action === "volume_up" || action === "volume_down") {
      const curRes = await ctx.runCommand("osascript", ["-e", "output volume of (get volume settings)"], {
        timeoutMs: 3_000
      });
      const cur = Number.parseInt(curRes.stdout.trim(), 10);
      const base = Number.isFinite(cur) ? cur : 50;
      const next = Math.max(0, Math.min(100, base + (action === "volume_up" ? 10 : -10)));
      const r = await ctx.runCommand("osascript", ["-e", "set volume output volume " + String(next)], {
        timeoutMs: 3_000
      });
      if (!r.ok) return { ok: false, reason: r.stderr || "volume_failed", spoken: "调节电脑音量失败了。" };
      return {
        ok: true,
        volume: next,
        spoken:
          action === "volume_up"
            ? "好的，电脑音量调大到 " + String(next) + " 了。"
            : "好的，电脑音量调小到 " + String(next) + " 了。"
      };
    }

    if (action === "mute") {
      const r = await ctx.runCommand("osascript", ["-e", "set volume with output muted"], { timeoutMs: 3_000 });
      if (!r.ok) return { ok: false, reason: r.stderr || "mute_failed", spoken: "电脑静音失败了。" };
      return { ok: true, muted: true, spoken: "好的，电脑已经静音了。" };
    }

    if (action === "unmute") {
      const r = await ctx.runCommand("osascript", ["-e", "set volume without output muted"], { timeoutMs: 3_000 });
      if (!r.ok) return { ok: false, reason: r.stderr || "unmute_failed", spoken: "取消电脑静音失败了。" };
      return { ok: true, muted: false, spoken: "好的，电脑声音已经打开了。" };
    }

    if (action === "lock_screen") {
      const confirmed = args.confirmed === true || args.confirmed === "true";
      const gate = ctx.confirm.check("mac_media:lock_screen", "锁定电脑屏幕", confirmed);
      if (gate.status !== "approved") {
        return {
          ok: false,
          needsConfirmation: gate.status === "prompt",
          expired: gate.status === "expired",
          spoken: gate.spoken
        };
      }
      const r = await ctx.runCommand("pmset", ["displaysleepnow"], { timeoutMs: 3_000 });
      if (!r.ok) return { ok: false, reason: r.stderr || "lock_failed", spoken: "锁屏的时候出了点问题。" };
      return { ok: true, locked: true, spoken: "好的，已经帮你锁屏了。" };
    }

    return { ok: false, reason: "不支持的媒体控制动作", spoken: "这个媒体操作我现在还不支持。" };
  }
};
