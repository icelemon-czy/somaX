/**
 * Read-only Mac screen sensing, two layers:
 * 1. Lightweight: foreground app name (lsappinfo) and, when macOS exposes it, the
 *    front window title (CGWindowListCopyWindowInfo via a fixed swift query).
 * 2. Screenshot summary: a temporary screenshot, downscaled, summarized to one
 *    sentence by the vision model, then deleted immediately (also on error).
 *
 * Screenshots are skipped for sensitive apps (password managers, banking/payment,
 * system password settings, private/incognito windows) and when Screen Recording
 * permission is missing (CGPreflightScreenCaptureAccess, which never prompts).
 * Nothing here clicks, types, opens, or changes anything.
 */

import fs from "node:fs";
import path from "node:path";
import { registerSwiftScript, type CommandRunner } from "./exec.js";

export type PermissionState = "granted" | "denied" | "unknown" | "not_checked";

/** Fixed query: screen-recording preflight + front window owner and title. Prints JSON. */
export const SCREEN_INFO_SCRIPT = registerSwiftScript(
  [
    "import AppKit",
    "import CoreGraphics",
    "let pre = CGPreflightScreenCaptureAccess()",
    "let front = NSWorkspace.shared.frontmostApplication",
    "let name = front?.localizedName ?? \"\"",
    "let pid = front?.processIdentifier ?? -1",
    "var title = \"\"",
    "if let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] {",
    "  for w in list {",
    "    let layer = w[kCGWindowLayer as String] as? Int ?? -1",
    "    if layer != 0 { continue }",
    "    let ownerPid = w[kCGWindowOwnerPID as String] as? Int32 ?? -2",
    "    if ownerPid == pid { title = (w[kCGWindowName as String] as? String) ?? \"\"; break }",
    "  }",
    "}",
    "let obj: [String: Any] = [\"screenRecording\": pre, \"app\": name, \"title\": title]",
    "if let d = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: d, encoding: .utf8) { print(s) }"
  ].join("\n")
);

export interface ForegroundInfo {
  app: string;
  title: string;
  permission: PermissionState;
}

const SENSITIVE_APP_PATTERNS: RegExp[] = [
  /1password/i, /bitwarden/i, /keepass/i, /lastpass/i, /dashlane/i, /enpass/i, /keeper/i, /nordpass/i,
  /keychain/i, /钥匙串/, /^passwords$/i, /^密码$/, /proton ?pass/i,
  /alipay/i, /支付宝/, /paypal/i, /\bbank/i, /银行/, /云闪付/, /unionpay/i, /wallet/i, /钱包/,
  /loginwindow/i, /screensaver/i
];

const SYSTEM_SETTINGS_APP = /system settings|system preferences|系统设置|系统偏好设置/i;
const PASSWORD_WORDS = /password|passcode|密码|锁屏|lock screen|privacy|隐私|security|安全|touch id|face id|账户|account/i;
const PRIVATE_WINDOW = /incognito|inprivate|private browsing|private window|无痕|隐私浏览|隐私窗口|隐身/i;

/**
 * Decide whether a screenshot must be skipped.
 * Returns a reason string, or null when a screenshot is allowed.
 */
export function sensitiveSkipReason(app: string, title: string): string | null {
  const a = (app ?? "").trim();
  const t = (title ?? "").trim();
  if (!a) return "foreground_unknown";
  if (SENSITIVE_APP_PATTERNS.some((re) => re.test(a))) return "sensitive_app";
  if (SYSTEM_SETTINGS_APP.test(a)) {
    // Without a visible title we cannot tell whether this is the password pane.
    if (!t || PASSWORD_WORDS.test(t)) return "sensitive_app";
  }
  if (t && (PRIVATE_WINDOW.test(t) || /password|密码/i.test(t))) return "sensitive_window";
  return null;
}

export function parseLsappinfoName(stdout: string): string {
  const m = /"LSDisplayName"\s*=\s*"([^"]*)"/.exec(stdout);
  return m ? m[1].trim() : "";
}

export async function readForeground(run: CommandRunner): Promise<ForegroundInfo> {
  let app = "";
  let title = "";
  let permission: PermissionState = "unknown";
  const front = await run("lsappinfo", ["front"], { timeoutMs: 4000 });
  const asn = front.ok ? (front.stdout.match(/ASN:[^\s"]+/)?.[0] ?? "") : "";
  if (asn) {
    const info = await run("lsappinfo", ["info", "-only", "name", asn], { timeoutMs: 4000 });
    if (info.ok) app = parseLsappinfoName(info.stdout);
  }
  const sw = await run("swift", ["-e", SCREEN_INFO_SCRIPT], { timeoutMs: 20_000 });
  if (sw.ok) {
    try {
      const j = JSON.parse(sw.stdout.trim().split(/\r?\n/).pop() ?? "{}") as {
        screenRecording?: boolean; app?: string; title?: string;
      };
      if (typeof j.screenRecording === "boolean") permission = j.screenRecording ? "granted" : "denied";
      if (!app && j.app) app = String(j.app).trim();
      if (j.title) title = String(j.title).replace(/\s+/g, " ").trim();
    } catch {
      /* keep unknown */
    }
  }
  return { app, title: Array.from(title).slice(0, 80).join(""), permission };
}

export const SCREENSHOT_MAX_EDGE = 768;

/**
 * Take a temporary screenshot into `dir` (which must be inside the sensor temp root),
 * downscale it, and return the path. Caller must delete `dir` in a finally block.
 */
export async function captureTempScreenshot(
  run: CommandRunner,
  dir: string
): Promise<{ ok: boolean; path?: string; error?: string }> {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const raw = path.join(dir, "screen.jpg");
  const small = path.join(dir, "screen-small.jpg");
  const shot = await run("screencapture", ["-x", "-t", "jpg", raw], { timeoutMs: 10_000 });
  if (!shot.ok || !fs.existsSync(raw)) {
    return { ok: false, error: shot.refused ? "refused" : "screencapture_failed" };
  }
  const rs = await run("sips", ["-Z", String(SCREENSHOT_MAX_EDGE), raw, "--out", small], { timeoutMs: 10_000 });
  if (rs.ok && fs.existsSync(small)) {
    fs.rmSync(raw, { force: true });
    return { ok: true, path: small };
  }
  return { ok: true, path: raw };
}
