import { parseLsappinfoName } from "../../proactive/sensors/screen.js";
import type { SkillDefinition } from "../types.js";

export function parseBatteryOutput(stdout: string): { percent?: number; status: string; remaining?: string } {
  const pctMatch = stdout.match(/(\d+)%/);
  const percent = pctMatch ? Number.parseInt(pctMatch[1], 10) : undefined;
  let status = "未知";
  if (/charged/i.test(stdout)) status = "已充满";
  else if (/charging/i.test(stdout) && !/discharging/i.test(stdout)) status = "充电中";
  else if (/discharging/i.test(stdout)) status = "使用电池";
  else if (/AC Power/i.test(stdout)) status = "已接电源";
  const remMatch = stdout.match(/(\d+:\d+)\s+remaining/i);
  return { percent, status, remaining: remMatch?.[1] };
}

const CALENDAR_TODAY_SCRIPT = [
  'set startDate to current date',
  'set time of startDate to 0',
  'set endDate to startDate + (1 * days)',
  'set outLines to {}',
  'tell application "Calendar"',
  '  repeat with cal in calendars',
  '    set evts to (every event of cal whose start date >= startDate and start date < endDate)',
  '    repeat with e in evts',
  '      set end of outLines to (summary of e as text) & " (" & (time string of (start date of e)) & ")"',
  '    end repeat',
  '  end repeat',
  'end tell',
  'set AppleScript\'s text item delimiters to "\n"',
  'return outLines as text'
].join("\n");

const REMINDERS_TODAY_SCRIPT = [
  'set outLines to {}',
  'tell application "Reminders"',
  '  set itemsList to (every reminder whose completed is false)',
  '  set n to 0',
  '  repeat with r in itemsList',
  '    set n to n + 1',
  '    if n > 6 then exit repeat',
  '    set end of outLines to (name of r as text)',
  '  end repeat',
  'end tell',
  'set AppleScript\'s text item delimiters to "\n"',
  'return outLines as text'
].join("\n");

export const macInfoSkill: SkillDefinition = {
  id: "mac-info",
  tier: "mac",
  risk: "read",
  description: "只读查询 Mac 前台应用、电池、网络、剪贴板、今天日历或提醒事项",
  instruction:
    "电脑状态查询：用户问电脑电量、连的什么 Wi-Fi、当前前台是什么应用、剪贴板里有什么、今天有什么日程或提醒时，调用 mac_info。",
  tools: [
    {
      type: "function",
      name: "mac_info",
      description:
        "只读查询 Mac 电脑当前状态：前台应用、电池电量、Wi-Fi 网络、剪贴板内容、今天的日历日程或未完成的提醒事项。",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            enum: ["frontmost_app", "battery", "network", "clipboard", "calendar_today", "reminders_today"],
            description: "要查询的电脑信息类型"
          }
        },
        required: ["query"]
      }
    }
  ],
  async execute(_toolName, args, ctx) {
    const query = String(args.query ?? "").trim().toLowerCase();

    if (query === "frontmost_app") {
      const front = await ctx.runCommand("lsappinfo", ["front"], { timeoutMs: 3_000 });
      const asn = front.ok ? (front.stdout.match(/ASN:[^\s"]+/)?.[0] ?? "") : "";
      if (!asn) {
        return { ok: false, reason: "frontmost_unavailable", spoken: "我暂时没读到电脑当前的前台应用。" };
      }
      const info = await ctx.runCommand("lsappinfo", ["info", "-only", "name", asn], { timeoutMs: 3_000 });
      const app = info.ok ? parseLsappinfoName(info.stdout) : "";
      if (!app) {
        return { ok: false, reason: "frontmost_parse_failed", spoken: "我暂时没读到电脑当前的前台应用。" };
      }
      return { ok: true, app, spoken: "电脑现在前台打开的是 " + app + "。" };
    }

    if (query === "battery") {
      const r = await ctx.runCommand("pmset", ["-g", "batt"], { timeoutMs: 3_000 });
      if (!r.ok) return { ok: false, reason: r.stderr || "battery_failed", spoken: "我暂时没读到电脑电量。" };
      const b = parseBatteryOutput(r.stdout);
      const pctText = b.percent !== undefined ? String(b.percent) + "%" : "未知";
      const remText = b.remaining ? "，大约还能用 " + b.remaining : "";
      return {
        ok: true,
        ...b,
        spoken: "电脑现在电量是 " + pctText + "，" + b.status + remText + "。"
      };
    }

    if (query === "network") {
      const wifi = await ctx.runCommand("networksetup", ["-getairportnetwork", "en0"], { timeoutMs: 3_000 });
      const line = wifi.stdout.trim();
      const match = line.match(/Current Wi-Fi Network:\s*(.+)$/i);
      if (wifi.ok && match && match[1]) {
        const ssid = match[1].trim();
        return { ok: true, connected: true, ssid, spoken: "电脑现在连着 Wi-Fi " + ssid + "。" };
      }
      const nwi = await ctx.runCommand("scutil", ["--nwi"], { timeoutMs: 3_000 });
      const online = nwi.ok && /IPv4 network interface information/i.test(nwi.stdout) && !/No network/i.test(nwi.stdout);
      return {
        ok: true,
        connected: online,
        spoken: online ? "电脑现在是联网的，不过没读到具体的 Wi-Fi 名称。" : "电脑好像还没连上网络。"
      };
    }

    if (query === "clipboard") {
      const r = await ctx.runCommand("pbpaste", [], { timeoutMs: 2_000 });
      if (!r.ok) return { ok: false, reason: r.stderr || "clipboard_failed", spoken: "我暂时读不到剪贴板。" };
      const text = r.stdout.trim();
      if (!text) return { ok: true, empty: true, spoken: "剪贴板现在是空的。" };
      const clipped = text.length > 200 ? text.slice(0, 200) + "……" : text;
      return {
        ok: true,
        text: clipped,
        truncated: text.length > 200,
        spoken: "剪贴板里现在是：" + clipped
      };
    }

    if (query === "calendar_today") {
      const r = await ctx.runCommand("osascript", ["-e", CALENDAR_TODAY_SCRIPT], { timeoutMs: 3_500 });
      if (!r.ok) {
        return {
          ok: false,
          reason: r.timedOut ? "timeout" : r.stderr || "calendar_unavailable",
          spoken: "电脑暂时读不到日历，可能还没给权限或者响应太慢了。"
        };
      }
      const lines = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (lines.length === 0) return { ok: true, events: [], spoken: "今天日历上没有安排日程。" };
      return {
        ok: true,
        events: lines,
        spoken: "今天一共有 " + String(lines.length) + " 个日程：" + lines.slice(0, 4).join("；") + "。"
      };
    }

    if (query === "reminders_today") {
      const r = await ctx.runCommand("osascript", ["-e", REMINDERS_TODAY_SCRIPT], { timeoutMs: 3_500 });
      if (!r.ok) {
        return {
          ok: false,
          reason: r.timedOut ? "timeout" : r.stderr || "reminders_unavailable",
          spoken: "电脑暂时读不到提醒事项，可能还没给权限或者响应太慢了。"
        };
      }
      const lines = r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (lines.length === 0) return { ok: true, reminders: [], spoken: "现在没有未完成的提醒事项。" };
      return {
        ok: true,
        reminders: lines,
        spoken: "未完成的提醒有：" + lines.slice(0, 5).join("、") + "。"
      };
    }

    return { ok: false, reason: "不支持的查询类型", spoken: "这个电脑信息我现在还查不了。" };
  }
};
