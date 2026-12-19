import type { TaskStatus } from "../protocol/types.js";

export interface TaskRecord {
  taskId: string;
  text: string;
  status: TaskStatus;
  progress?: string;
  summary?: string;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  sessionId?: string;
}

export type WorkerSpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv }
) => import("node:child_process").ChildProcess;
