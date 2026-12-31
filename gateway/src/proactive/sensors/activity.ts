/**
 * Read-only Mac activity sensing: keyboard/mouse idle time from
 * `ioreg -c IOHIDSystem` (HIDIdleTime, nanoseconds). Classifies the user as
 * present and working, just returned, or away, and tracks continuous active duration.
 */

import type { CommandRunner } from "./exec.js";

export type ActivityClass = "present_working" | "just_returned" | "away";

export const ACTIVITY_WORKING_IDLE_SEC = 120;
export const ACTIVITY_AWAY_IDLE_SEC = 300;
/** After returning from "away", keep "just_returned" for this long. */
export const ACTIVITY_JUST_RETURNED_WINDOW_MS = 10 * 60_000;

/** Parse HIDIdleTime (nanoseconds) from ioreg output into seconds. */
export function parseHidIdleSeconds(ioregOutput: string): number | null {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioregOutput);
  if (!m) return null;
  const ns = Number(m[1]);
  if (!Number.isFinite(ns) || ns < 0) return null;
  return ns / 1e9;
}

export interface ActivityTrackerState {
  lastClass: ActivityClass | null;
  returnedAt: number | null;
  /** Timestamp when the current continuous desk session started (null when away). */
  activeSince?: number | null;
  /** Timestamp when the user went away (null when currently active). */
  awaySince?: number | null;
}

/**
 * Classify idle seconds.
 * - idle >= 300 s: away
 * - previously away and now active again: just_returned (held for 10 minutes)
 * - otherwise: present_working (idle below 300 s means someone is at the desk)
 */
export function classifyActivity(
  idleSec: number,
  prev: ActivityTrackerState,
  nowMs: number
): { cls: ActivityClass; next: ActivityTrackerState } {
  if (idleSec >= ACTIVITY_AWAY_IDLE_SEC) {
    const awaySince = prev.awaySince ?? Math.max(0, nowMs - Math.round(idleSec * 1000));
    return {
      cls: "away",
      next: { lastClass: "away", returnedAt: null, activeSince: null, awaySince }
    };
  }
  const activeSince = prev.activeSince ?? nowMs;
  if (prev.lastClass === "away") {
    return {
      cls: "just_returned",
      next: { lastClass: "just_returned", returnedAt: nowMs, activeSince: nowMs, awaySince: null }
    };
  }
  if (
    prev.lastClass === "just_returned" &&
    prev.returnedAt !== null &&
    nowMs - prev.returnedAt < ACTIVITY_JUST_RETURNED_WINDOW_MS
  ) {
    return {
      cls: "just_returned",
      next: { ...prev, activeSince, awaySince: null }
    };
  }
  return {
    cls: "present_working",
    next: { lastClass: "present_working", returnedAt: null, activeSince, awaySince: null }
  };
}

/** Continuous desk active duration in whole minutes (0 when away or unknown). */
export function continuousActiveMinutes(state: ActivityTrackerState, nowMs: number): number {
  if (!state.activeSince || state.lastClass === "away") return 0;
  return Math.max(0, Math.floor((nowMs - state.activeSince) / 60_000));
}

export function activityLabel(cls: ActivityClass): string {
  return cls === "away" ? "已经离开一会儿了" : cls === "just_returned" ? "刚回到桌前" : "在桌前使用 Mac";
}

export async function readIdleSeconds(run: CommandRunner): Promise<number | null> {
  const r = await run("ioreg", ["-c", "IOHIDSystem"], { timeoutMs: 5000 });
  if (!r.ok) return null;
  return parseHidIdleSeconds(r.stdout);
}
