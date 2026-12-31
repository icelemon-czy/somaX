/**
 * Soma presence sensors (只读感知) for the heartbeat.
 *
 * Three read-only sources feed one short context string into the heartbeat prompt:
 * - Git activity in whitelisted project folders + Mac keyboard/mouse idle time;
 * - the board camera, only when the user already turned it on (never enabled from here);
 * - the Mac screen: foreground app / window title, plus a temporary low-res screenshot.
 *
 * Hard boundaries:
 * - observation only: no writes to repos, no app control, no settings changes;
 * - images exist only in a private temp folder and are deleted right after summarising,
 *   including on errors; only one-line text summaries are kept, in memory;
 * - all sensors pause during DND, an active call, disconnected/unpaired, and quiet hours.
 * The only outputs of the heartbeat remain the visual bubble and the expression.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GatewayConfig } from "../../config.js";
import { describeImage, saveSnapshotJpeg } from "../../vision/snapshot.js";
import { ACTIVITY_AWAY_IDLE_SEC, ACTIVITY_WORKING_IDLE_SEC, activityLabel, classifyActivity, continuousActiveMinutes, readIdleSeconds, type ActivityClass, type ActivityTrackerState } from "./activity.js";
import { createReadOnlyRunner, type CommandRunner } from "./exec.js";
import { parseGitRoots, senseGit } from "./git.js";
import type { CsiPresence, PresenceVerdict } from "../../map/home-map.js";
import { captureTempScreenshot, readForeground, sensitiveSkipReason, type PermissionState } from "./screen.js";

export type SensorName = "git" | "activity" | "camera" | "screen" | "screenshot";

export interface SensorStatus {
  enabled: boolean;
  lastSampleAt: string | null;
  lastSummary: string | null;
  skipReason: string | null;
  permission: PermissionState | "not_required" | "camera_on" | "camera_off";
}

export interface SensorsHealth {
  enabled: boolean;
  paused: boolean;
  pauseReason: string | null;
  visionAvailable: boolean;
  visionModel: string;
  git: SensorStatus;
  activity: SensorStatus;
  camera: SensorStatus;
  screen: SensorStatus;
  screenshot: SensorStatus;
}

export interface SensorGates {
  deviceConnected: boolean;
  devicePaired: boolean;
  dnd: boolean;
  inCall: boolean;
  quietHours: boolean;
}

export interface CameraSnapshot {
  ok: boolean;
  data?: Buffer;
  width: number;
  height: number;
  format: string;
  error?: string;
}

export interface VisionSummary {
  ok: boolean;
  description?: string;
  error?: string;
}

export interface SensorDeps {
  config: GatewayConfig;
  run?: CommandRunner;
  /** Board camera toggle as reported by the device. */
  isCameraEnabled: () => boolean;
  /** Request one snapshot. Must not turn the camera on when it is off. */
  captureCamera?: () => Promise<CameraSnapshot>;
  describe?: (jpegPath: string, question: string) => Promise<VisionSummary>;
  tempRoot?: string;
  log?: (msg: string) => void;
  now?: () => Date;
  /** Cached CSI presence; reading it does not trigger any capture. */
  getCsiPresence?: () => CsiPresence;
}

export const SENSOR_TEMP_PREFIX = "lulu-sense-";

export const CAMERA_QUESTION =
  "这是桌上陪伴设备的摄像头画面。请用一句不超过 30 个字的中文，只概括桌前的情况，例如有没有人、大概在做什么、看起来是否疲惫。不要描述身份、外貌细节或文字内容。看不清就回答：看不清。";
export const SCREEN_QUESTION =
  "请用一句不超过 30 个字的中文，概括这个 Mac 屏幕上的人大概在做什么类型的事情（例如写代码、看文档、浏览网页、开会）。不要抄写屏幕上的任何文字、代码、账号、密码或私人内容。看不清就回答：看不清。";

function iso(ts: number | null): string | null {
  return ts === null ? null : new Date(ts).toISOString();
}

function blank(permission: SensorStatus["permission"]): SensorStatus {
  return { enabled: true, lastSampleAt: null, lastSummary: null, skipReason: null, permission };
}

/** Keep a model sentence short, single-line, and drop "cannot tell" answers. */
export function cleanVisionSentence(raw: string | undefined): string {
  let t = (raw ?? "").replace(/\s+/g, " ").trim();
  t = t.replace(/^["“”'「]+|["“”'」]+$/g, "").trim();
  if (!t) return "";
  if (/^(看不清|无法判断|无法确定)/.test(t)) return "";
  const first = t.split(/(?<=[。！？!?])/)[0] ?? t;
  return Array.from(first).slice(0, 40).join("").trim();
}

export function pauseReasonFor(g: SensorGates): string | null {
  if (!g.deviceConnected) return "disconnected";
  if (!g.devicePaired) return "unpaired";
  if (g.dnd) return "dnd";
  if (g.inCall) return "in_call";
  if (g.quietHours) return "quiet_hours";
  return null;
}

export interface StructuredPresence {
  verdict: PresenceVerdict;
  macIdleSeconds: number | null;
  csi: CsiPresence | null;
  summary: string;
}

/** Combine read-only Mac activity and smoothed CSI. Never captures camera images. */
export function combinePresence(macIdleSeconds: number | null, csi: CsiPresence | null): StructuredPresence {
  let verdict: PresenceVerdict = "unknown";
  if (macIdleSeconds !== null && macIdleSeconds < ACTIVITY_WORKING_IDLE_SEC) {
    verdict = "present";
  } else if (csi?.verdict === "present") {
    verdict = "present";
  } else if (macIdleSeconds !== null && macIdleSeconds >= ACTIVITY_AWAY_IDLE_SEC) {
    verdict = "likely_away";
  } else if (csi?.verdict === "likely_away") {
    verdict = "likely_away";
  } else if (macIdleSeconds !== null && macIdleSeconds < ACTIVITY_AWAY_IDLE_SEC) {
    // Mac used within the last five minutes and CSI does not contradict it.
    verdict = "present";
  }
  const mac = macIdleSeconds === null ? "Mac 活动未知" : `Mac 键鼠空闲 ${Math.round(macIdleSeconds)} 秒`;
  return {
    verdict,
    macIdleSeconds,
    csi,
    summary: `在场判断=${verdict}；${mac}；${csi?.summary ?? "CSI：暂无有效数据"}`
  };
}

export class PresenceSensors {
  private readonly deps: SensorDeps;
  private readonly run: CommandRunner;
  private readonly tempRoot: string;
  private readonly log: (msg: string) => void;
  private activity: ActivityTrackerState = { lastClass: null, returnedAt: null };
  private paused = false;
  private pauseReason: string | null = null;
  private readonly status: Record<SensorName, SensorStatus>;

  constructor(deps: SensorDeps) {
    this.deps = deps;
    this.tempRoot = deps.tempRoot ?? os.tmpdir();
    this.run = deps.run ?? createReadOnlyRunner(path.join(this.tempRoot, SENSOR_TEMP_PREFIX));
    this.log = deps.log ?? (() => {});
    const c = deps.config;
    this.status = {
      git: { ...blank("not_required"), enabled: c.heartbeatSenseGit !== false },
      activity: { ...blank("not_required"), enabled: c.heartbeatSenseActivity !== false },
      camera: { ...blank("camera_off"), enabled: c.heartbeatSenseCamera !== false },
      screen: { ...blank("not_required"), enabled: c.heartbeatSenseScreen !== false },
      screenshot: { ...blank("not_checked"), enabled: c.heartbeatSenseScreenshot !== false }
    };
  }

  get enabled(): boolean {
    return this.deps.config.heartbeatSenseEnabled !== false;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** Lightweight presence check for deciding whether to speak aloud. */
  async readPresence(): Promise<StructuredPresence> {
    if (!this.enabled) return combinePresence(null, null);
    let idle: number | null = null;
    if (this.status.activity.enabled) {
      try {
        idle = await readIdleSeconds(this.run);
      } catch {
        idle = null;
      }
    }
    let csi: CsiPresence | null = null;
    try {
      csi = this.deps.getCsiPresence?.() ?? null;
    } catch {
      csi = null;
    }
    return combinePresence(idle, csi);
  }

  visionAvailable(): boolean {
    if (this.deps.describe) return true;
    return !!this.deps.config.dashscopeApiKey && this.deps.config.qwenMode !== "mock";
  }

  private visionModel(): string {
    return process.env.SOMAX_VISION_MODEL ?? "qwen3.7-plus";
  }

  private async describe(jpegPath: string, question: string): Promise<VisionSummary> {
    if (this.deps.describe) return this.deps.describe(jpegPath, question);
    const r = await describeImage(jpegPath, question, {
      apiKey: this.deps.config.dashscopeApiKey,
      timeoutMs: 20_000
    });
    return { ok: r.ok, description: r.description, error: r.error };
  }

  private mark(name: SensorName, patch: Partial<SensorStatus>): void {
    Object.assign(this.status[name], patch);
  }

  private skipAll(reason: string): void {
    for (const k of Object.keys(this.status) as SensorName[]) this.mark(k, { skipReason: reason });
  }

  /** Record that sensing is paused (e.g. heartbeat skipped before sensing). */
  notePaused(reason: string): void {
    this.paused = true;
    this.pauseReason = reason;
    this.skipAll(reason);
  }

  private makeTempDir(): string {
    return fs.mkdtempSync(path.join(this.tempRoot, SENSOR_TEMP_PREFIX));
  }

  /**
   * Sample enabled sensors and return a short context block for the heartbeat prompt.
   * Returns "" when sensing is disabled or paused. Never throws.
   */
  async collect(gates: SensorGates): Promise<string> {
    if (!this.enabled) {
      this.notePaused("sensors_disabled");
      return "";
    }
    const pause = pauseReasonFor(gates);
    if (pause) {
      this.notePaused(pause);
      return "";
    }
    this.paused = false;
    this.pauseReason = null;
    const lines: string[] = [];
    const at = this.now().getTime();

    // --- Mac activity (first, because screenshots depend on the user being active)
    let cls: ActivityClass | null = null;
    if (this.status.activity.enabled) {
      try {
        const idle = await readIdleSeconds(this.run);
        if (idle === null) {
          this.mark("activity", { skipReason: "idle_unavailable" });
        } else {
          const r = classifyActivity(idle, this.activity, at);
          this.activity = r.next;
          cls = r.cls;
          const activeMins = continuousActiveMinutes(this.activity, at);
          const activeNote = activeMins >= 45 ? "，已连续在桌前约 " + activeMins + " 分钟" : "";
          const summary = activityLabel(cls) + "（键鼠空闲 " + Math.round(idle) + " 秒" + activeNote + "）";
          this.mark("activity", { lastSampleAt: iso(at), lastSummary: summary, skipReason: null });
          lines.push("Mac 活动：" + summary);
        }
      } catch (e) {
        this.mark("activity", { skipReason: "error" });
        this.log("activity sensor error: " + String(e));
      }
    } else {
      this.mark("activity", { skipReason: "disabled" });
    }

    // --- Foreground app / window title (needed for git hint and screenshot blacklist)
    let fg: { app: string; title: string; permission: PermissionState } | null = null;
    const needForeground = this.status.screen.enabled || this.status.screenshot.enabled;
    if (needForeground) {
      try {
        fg = await readForeground(this.run);
        this.mark("screenshot", { permission: fg.permission });
      } catch (e) {
        this.log("foreground read error: " + String(e));
      }
    }
    if (this.status.screen.enabled) {
      if (fg && fg.app) {
        const sensitive = sensitiveSkipReason(fg.app, fg.title);
        const summary = sensitive === "sensitive_app" || sensitive === "sensitive_window"
          ? "前台是敏感应用，不记录窗口内容"
          : "前台应用 " + fg.app + (fg.title ? "，窗口「" + fg.title + "」" : "");
        this.mark("screen", { lastSampleAt: iso(at), lastSummary: summary, skipReason: null });
        lines.push("Mac 屏幕：" + summary);
      } else {
        this.mark("screen", { skipReason: "foreground_unavailable" });
      }
    } else {
      this.mark("screen", { skipReason: "disabled" });
    }

    // --- Git
    if (this.status.git.enabled) {
      try {
        const roots = parseGitRoots(this.deps.config.heartbeatGitRoots);
        const g = await senseGit(this.run, roots, fg && !sensitiveSkipReason(fg.app, fg.title) ? fg : undefined);
        this.mark("git", {
          lastSampleAt: iso(at),
          lastSummary: g.summary,
          skipReason: g.repos.length ? null : "no_repos"
        });
        if (g.repos.length) lines.push("Git：" + g.summary);
      } catch (e) {
        this.mark("git", { skipReason: "error" });
        this.log("git sensor error: " + String(e));
      }
    } else {
      this.mark("git", { skipReason: "disabled" });
    }

    // --- Screenshot summary
    if (this.status.screenshot.enabled) {
      const reason = await this.screenshotSummary(fg, cls, lines);
      if (reason) this.mark("screenshot", { skipReason: reason });
    } else {
      this.mark("screenshot", { skipReason: "disabled" });
    }

    // --- Board camera
    if (this.status.camera.enabled) {
      const reason = await this.cameraSummary(lines);
      if (reason) this.mark("camera", { skipReason: reason });
    } else {
      this.mark("camera", { skipReason: "disabled" });
    }

    if (!lines.length) return "";
    return (
      "桌前感知（只读观察，可能不完整，不要逐字复述，也不要提到摄像头或截屏）：\n" + lines.map((l) => "- " + l).join("\n")
    );
  }

  /** Returns skip reason or null on success. Temp files are always removed. */
  private async screenshotSummary(
    fg: { app: string; title: string; permission: PermissionState } | null,
    cls: ActivityClass | null,
    lines: string[]
  ): Promise<string | null> {
    if (cls === "away") return "user_away";
    if (!fg) return "foreground_unavailable";
    const sensitive = sensitiveSkipReason(fg.app, fg.title);
    if (sensitive) return sensitive;
    if (fg.permission !== "granted") return fg.permission === "denied" ? "screen_recording_denied" : "screen_recording_unknown";
    if (!this.visionAvailable()) return "vision_unavailable";
    let dir: string | null = null;
    try {
      dir = this.makeTempDir();
      const shot = await captureTempScreenshot(this.run, dir);
      if (!shot.ok || !shot.path) return shot.error ?? "screencapture_failed";
      const vis = await this.describe(shot.path, SCREEN_QUESTION);
      const sentence = vis.ok ? cleanVisionSentence(vis.description) : "";
      if (!sentence) return "vision_failed";
      this.mark("screenshot", { lastSampleAt: iso(this.now().getTime()), lastSummary: sentence, skipReason: null });
      lines.push("Mac 屏幕内容概括：" + sentence);
      return null;
    } catch (e) {
      this.log("screenshot sensor error: " + String(e));
      return "error";
    } finally {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  private async cameraSummary(lines: string[]): Promise<string | null> {
    const on = this.deps.isCameraEnabled();
    this.mark("camera", { permission: on ? "camera_on" : "camera_off" });
    if (!on) return "camera_off";
    if (!this.deps.captureCamera) return "capture_unavailable";
    if (!this.visionAvailable()) return "vision_unavailable";
    let dir: string | null = null;
    try {
      const snap = await this.deps.captureCamera();
      // The user may have switched the camera off meanwhile; never re-enable it.
      if (!snap.ok || !snap.data) return "capture_failed";
      dir = this.makeTempDir();
      const saved = await saveSnapshotJpeg(snap.data, {
        width: snap.width,
        height: snap.height,
        format: snap.format,
        dir
      });
      if (saved.nonBlackRatio < 0.02) return "frame_black";
      const vis = await this.describe(saved.path, CAMERA_QUESTION);
      const sentence = vis.ok ? cleanVisionSentence(vis.description) : "";
      if (!sentence) return "vision_failed";
      this.mark("camera", { lastSampleAt: iso(this.now().getTime()), lastSummary: sentence, skipReason: null });
      lines.push("摄像头看到：" + sentence);
      return null;
    } catch (e) {
      this.log("camera sensor error: " + String(e));
      return "error";
    } finally {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  health(): SensorsHealth {
    const copy = (s: SensorStatus): SensorStatus => ({ ...s, enabled: this.enabled && s.enabled });
    return {
      enabled: this.enabled,
      paused: this.paused,
      pauseReason: this.pauseReason,
      visionAvailable: this.visionAvailable(),
      visionModel: this.visionModel(),
      git: copy(this.status.git),
      activity: copy(this.status.activity),
      camera: copy(this.status.camera),
      screen: copy(this.status.screen),
      screenshot: copy(this.status.screenshot)
    };
  }
}

/** Remove leftover sensor temp folders (e.g. after a crash). Only touches lulu-sense-* dirs in the temp root. */
export function cleanupSensorTemp(tempRoot = os.tmpdir()): void {
  try {
    for (const name of fs.readdirSync(tempRoot)) {
      if (name.startsWith(SENSOR_TEMP_PREFIX)) fs.rmSync(path.join(tempRoot, name), { recursive: true, force: true });
    }
  } catch {
    /* ignore */
  }
}
