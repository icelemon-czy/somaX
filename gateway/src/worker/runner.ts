import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import type { TaskStatus, UiTaskMessage } from "../protocol/types.js";
import { loadPersistedState, savePersistedState } from "../config.js";
import { parseStreamJsonLine, sanitizeSpokenText } from "./stream-parser.js";
import { humanizeMechanicsText } from "../qwen/persona.js";
import type { TaskRecord, WorkerSpawnFn } from "./types.js";

/**
 * Screen text for the device task tab: same sanitizing as speech (no code fences,
 * URLs or file paths) but keeps line breaks and allows a longer excerpt.
 */
export function screenDetail(raw: string, fallback: string, maxLen = 420): string {
  raw = humanizeMechanicsText(raw || "");
  let s = (raw || "")
    .replace(/\r/g, "")
    .replace(/\`\`\`[\s\S]*?\`\`\`/g, " ")
    .replace(/\`([^\`]+)\`/g, "$1")
    .replace(/https?:\/\/\S+/g, "网页")
    .replace(/(?:~|\/Users|\/tmp|\/var|\/opt|\/etc)\/[\w./-]+/g, "文件")
    .replace(/\[NEEDS_USER\]\s*/gi, "")
    .replace(/[*#]+/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!s) return fallback;
  if (s.length > maxLen) s = s.slice(0, maxLen - 1) + "…";
  return s;
}

export interface WorkerRunnerOptions {
  workerDir: string;
  statePath?: string;
  command?: string;
  taskTimeoutMs?: number;
  killGraceMs?: number;
  maxSessionTurns?: number;
  spawnFn?: WorkerSpawnFn;
  memoryPrefixFn?: (taskText: string) => string;
}

export interface WorkerRunnerEvents {
  task: [msg: UiTaskMessage, record: TaskRecord];
  result: [record: TaskRecord, summary: string];
  notice: [record: TaskRecord, message: string];
}

export class WorkerRunner extends EventEmitter<WorkerRunnerEvents> {
  private readonly workerDir: string;
  private readonly statePath?: string;
  private readonly command: string;
  private readonly taskTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly maxSessionTurns: number;
  private readonly spawnFn: WorkerSpawnFn;
  private memoryPrefixFn?: (taskText: string) => string;

  private sessionId?: string;
  private sessionTurns = 0;
  private taskSeq = 0;
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly queue: TaskRecord[] = [];
  private activeTask: TaskRecord | null = null;
  private activeProc: ChildProcess | null = null;
  private activeTimer: NodeJS.Timeout | null = null;
  private activeKillTimer: NodeJS.Timeout | null = null;
  private activeOutcomeOverride: TaskStatus | null = null;

  constructor(opts: WorkerRunnerOptions) {
    super();
    this.workerDir = opts.workerDir;
    this.statePath = opts.statePath;
    this.command = opts.command ?? "claude";
    this.taskTimeoutMs = opts.taskTimeoutMs ?? 900_000;
    this.killGraceMs = opts.killGraceMs ?? 3_000;
    this.maxSessionTurns = opts.maxSessionTurns ?? 8;
    this.spawnFn = opts.spawnFn ?? ((cmd, args, o) => spawn(cmd, args, { ...o, stdio: ["ignore", "pipe", "pipe"] }));
    this.memoryPrefixFn = opts.memoryPrefixFn;

    if (this.statePath) {
      const st = loadPersistedState(this.statePath);
      if (st.workerSessionId) {
        this.sessionId = st.workerSessionId;
      }
    }
  }

  getSessionId(): string | undefined {
    return this.sessionId;
  }

  getTask(taskId: string): TaskRecord | undefined {
    return this.tasks.get(taskId);
  }

  listTasks(): TaskRecord[] {
    return Array.from(this.tasks.values());
  }

  getPendingCount(): number {
    return (this.activeTask ? 1 : 0) + this.queue.length;
  }

  getTaskCount(): number {
    return this.tasks.size;
  }

  toUiTask(record: TaskRecord): UiTaskMessage {
    const msg: UiTaskMessage = {
      type: "ui.task",
      task_id: record.taskId,
      text: record.text,
      status: record.status,
      started_at: record.startedAt,
      pending: this.getPendingCount(),
      task_count: this.getTaskCount()
    };
    if (record.progress) {
      msg.progress = record.progress;
    }
    return msg;
  }

  getSnapshotTasks(): UiTaskMessage[] {
    return this.listTasks().map((r) => this.toUiTask(r));
  }

  setMemoryPrefixFn(fn: ((taskText: string) => string) | undefined): void {
    this.memoryPrefixFn = fn;
  }

  enqueue(text: string): TaskRecord {
    const taskId = `t#${++this.taskSeq}`;
    const record: TaskRecord = {
      taskId,
      text: text.trim(),
      status: "queued",
      progress: "稍等，我想一下",
      startedAt: Date.now()
    };
    this.tasks.set(taskId, record);
    this.queue.push(record);
    this.emit("task", this.toUiTask(record), record);
    this.pump();
    return record;
  }

  cancel(taskId?: string): { ok: boolean; taskId?: string; reason?: string } {
    if (taskId) {
      // Check queued tasks first
      const qIdx = this.queue.findIndex((t) => t.taskId === taskId);
      if (qIdx >= 0) {
        const [rec] = this.queue.splice(qIdx, 1);
        rec.status = "cancelled";
        rec.progress = "已取消";
        rec.finishedAt = Date.now();
        this.emit("task", this.toUiTask(rec), rec);
        return { ok: true, taskId: rec.taskId };
      }
      if (this.activeTask && this.activeTask.taskId === taskId) {
        this.terminateActive("cancelled");
        return { ok: true, taskId };
      }
      return { ok: false, reason: "未找到进行中或排队中的任务" };
    }

    // Cancel active task if no id specified, else last queued
    if (this.activeTask) {
      const id = this.activeTask.taskId;
      this.terminateActive("cancelled");
      return { ok: true, taskId: id };
    }
    const lastQueued = this.queue.pop();
    if (lastQueued) {
      lastQueued.status = "cancelled";
      lastQueued.progress = "已取消";
      lastQueued.finishedAt = Date.now();
      this.emit("task", this.toUiTask(lastQueued), lastQueued);
      return { ok: true, taskId: lastQueued.taskId };
    }
    return { ok: false, reason: "当前没有可取消的任务" };
  }

  shutdown(): void {
    for (const q of this.queue.splice(0)) {
      q.status = "cancelled";
      q.finishedAt = Date.now();
    }
    if (this.activeTask) {
      this.terminateActive("cancelled");
    }
  }

  private persistSessionId(sid: string): void {
    this.sessionId = sid;
    if (!this.statePath) return;
    try {
      const prev = loadPersistedState(this.statePath);
      savePersistedState(this.statePath, { ...prev, workerSessionId: sid });
    } catch {
      // non-fatal
    }
  }

  private pump(): void {
    if (this.activeTask || this.queue.length === 0) return;
    const next = this.queue.shift()!;
    const shouldResume = Boolean(this.sessionId) && this.sessionTurns < this.maxSessionTurns;
    if (!shouldResume && this.sessionTurns >= this.maxSessionTurns) {
      this.sessionId = undefined;
      this.sessionTurns = 0;
    }
    this.runTask(next, shouldResume, false);
  }

  private buildArgs(prompt: string, useResume: boolean): string[] {
    const args = [
      "-p",
      prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--bare",
      "--dangerously-skip-permissions",
      "--effort",
      "low"
    ];
    const userSettings = path.join(os.homedir(), ".claude", "settings.json");
    if (fs.existsSync(userSettings)) {
      args.push("--settings", userSettings);
    }
    const claudeMd = path.join(this.workerDir, "CLAUDE.md");
    if (fs.existsSync(claudeMd)) {
      args.push("--append-system-prompt-file", claudeMd);
    }
    if (useResume && this.sessionId) {
      args.push("--resume", this.sessionId);
    }
    return args;
  }

  private runTask(record: TaskRecord, useResume: boolean, isRetryWithoutResume: boolean): void {
    this.activeTask = record;
    this.activeOutcomeOverride = null;
    record.status = "running";
    record.progress = "正在想…";
    this.emit("task", this.toUiTask(record), record);

    const prefix = this.memoryPrefixFn?.(record.text)?.trim() ?? "";
    const prompt = prefix ? prefix + "\n\n---\n用户任务：" + record.text : record.text;
    const args = this.buildArgs(prompt, useResume);
    let proc: ChildProcess;
    try {
      proc = this.spawnFn(this.command, args, {
        cwd: this.workerDir,
        env: { ...process.env, CLAUDE_CODE_EFFORT_LEVEL: "low" }
      });
    } catch (err) {
      record.status = "failed";
      record.error = String(err);
      record.progress = "这次没想出来";
      record.finishedAt = Date.now();
      this.activeTask = null;
      this.emit("task", this.toUiTask(record), record);
      this.pump();
      return;
    }

    this.activeProc = proc;
    let stdoutBuf = "";
    let stderrBuf = "";
    let sawPermissionDenied = false;
    let lastAssistantText = "";
    let finalResultText = "";
    let finalResultOk: boolean | null = null;

    this.activeTimer = setTimeout(() => {
      this.terminateActive("timeout");
    }, this.taskTimeoutMs);

    const handleLine = (line: string) => {
      const parsed = parseStreamJsonLine(line);
      for (const ev of parsed) {
        if (ev.kind === "init") {
          record.sessionId = ev.sessionId;
          this.persistSessionId(ev.sessionId);
        } else if (ev.kind === "progress") {
          lastAssistantText = ev.text;
          record.progress = humanizeMechanicsText(ev.text);
          this.emit("task", this.toUiTask(record), record);
        } else if (ev.kind === "permission_denied") {
          sawPermissionDenied = true;
          record.progress = "需要在电脑上确认权限";
          this.emit("task", this.toUiTask(record), record);
        } else if (ev.kind === "result") {
          if (ev.sessionId) {
            record.sessionId = ev.sessionId;
            this.persistSessionId(ev.sessionId);
          }
          if (ev.permissionDenied) {
            sawPermissionDenied = true;
          }
          finalResultOk = ev.ok;
          finalResultText = ev.text;
        }
      }
    };

    proc.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      let nl = stdoutBuf.indexOf("\n");
      while (nl >= 0) {
        const line = stdoutBuf.slice(0, nl);
        stdoutBuf = stdoutBuf.slice(nl + 1);
        handleLine(line);
        nl = stdoutBuf.indexOf("\n");
      }
    });

    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
      if (stderrBuf.length > 4096) {
        stderrBuf = stderrBuf.slice(-4096);
      }
    });

    const finalize = (code: number | null, errObj?: Error) => {
      if (this.activeProc !== proc) return;
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      this.clearTimers();
      this.activeProc = null;

      // If --resume failed due to missing/corrupt session, retry once with a fresh session
      if (
        useResume &&
        !isRetryWithoutResume &&
        this.activeOutcomeOverride === null &&
        code !== 0 &&
        /no conversation found|session.*not found|invalid session|resume/i.test(
          stderrBuf + " " + finalResultText
        )
      ) {
        this.sessionId = undefined;
        this.runTask(record, false, true);
        return;
      }

      const override = this.activeOutcomeOverride;
      this.activeTask = null;
      this.activeOutcomeOverride = null;
      record.finishedAt = Date.now();

      if (override === "cancelled") {
        record.status = "cancelled";
        record.progress = "已取消";
        this.emit("task", this.toUiTask(record), record);
      } else if (override === "timeout") {
        record.status = "timeout";
        record.progress = "任务超时已中止";
        record.summary = "我想了挺久还没想出来，先停一下，你可以稍后再问我。";
        record.detail = record.summary;
        this.emit("task", this.toUiTask(record), record);
        this.emit("result", record, record.summary);
      } else if (sawPermissionDenied) {
        record.status = "needs_user";
        record.progress = "需要在电脑上处理";
        const spoken =
          humanizeMechanicsText(sanitizeSpokenText(finalResultText || lastAssistantText, 120)) ||
          "这件事超出了自动权限，需要你在电脑上处理。";
        record.summary = spoken;
        record.detail = screenDetail(finalResultText || lastAssistantText, spoken);
        this.emit("task", this.toUiTask(record), record);
        this.emit("notice", record, "这件事需要你在电脑上处理");
        this.emit("result", record, spoken);
      } else if (errObj || (code !== 0 && finalResultOk !== true) || finalResultOk === false) {
        record.status = "failed";
        record.error = errObj ? errObj.message : stderrBuf.trim() || `exit code ${code}`;
        record.progress = "处理失败";
        const summary =
          humanizeMechanicsText(sanitizeSpokenText(finalResultText, 120)) || "这个我刚才没想出来，你可以稍后再问我。";
        record.summary = summary;
        record.detail = screenDetail(finalResultText || lastAssistantText, summary);
        this.emit("task", this.toUiTask(record), record);
        this.emit("result", record, summary);
      } else {
        this.sessionTurns += 1;
        record.status = "done";
        record.progress = undefined;
        const summary =
          humanizeMechanicsText(sanitizeSpokenText(finalResultText || lastAssistantText, 160)) || "我想好了。";
        record.summary = summary;
        record.detail = screenDetail(finalResultText || lastAssistantText, summary);
        this.emit("task", this.toUiTask(record), record);
        this.emit("result", record, summary);
      }

      this.pump();
    };

    proc.on("error", (err) => finalize(1, err));
    proc.on("close", (code) => finalize(code));
  }

  private terminateActive(reason: "cancelled" | "timeout"): void {
    if (!this.activeProc) return;
    this.activeOutcomeOverride = reason;
    const proc = this.activeProc;
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    this.activeKillTimer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, this.killGraceMs);
  }

  private clearTimers(): void {
    if (this.activeTimer) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
    if (this.activeKillTimer) {
      clearTimeout(this.activeKillTimer);
      this.activeKillTimer = null;
    }
  }
}
