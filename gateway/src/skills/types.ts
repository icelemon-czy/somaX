import type { AnnounceModeSetting, DeviceControlAction, DevicePageName } from "../protocol/types.js";
import type { SkillsPolicy } from "./policy.js";
import type { ConfirmationManager } from "./confirm.js";

export type SkillTier = "hot" | "mac" | "cold";
export type SkillRisk = "read" | "safe_act" | "confirm";

export interface QwenToolDefinition {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface SkillResult {
  ok: boolean;
  spoken?: string;
  hint?: string;
  reason?: string;
  needsConfirmation?: boolean;
  createResponse?: boolean;
  [key: string]: unknown;
}

export interface SkillCommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
  timedOut: boolean;
  refused?: boolean;
}

export type SkillCommandRunner = (
  cmd: string,
  args: string[],
  opts?: { timeoutMs?: number }
) => Promise<SkillCommandResult>;

export interface ColdSkillDefinition {
  id: string;
  name: string;
  trigger: string;
  description: string;
  risk: SkillRisk;
  body: string;
  filePath: string;
}

export interface SkillContext {
  sendDeviceControl(
    action: DeviceControlAction,
    opts?: {
      volume?: number;
      page?: DevicePageName;
      enabled?: boolean;
      announceMode?: AnnounceModeSetting;
      requestId?: string;
      keepCameraOn?: boolean;
    }
  ): void;
  getDeviceState(): {
    cameraEnabled: boolean;
    volumeLevel: number;
    speakerEnabled: boolean;
    dndEnabled: boolean;
    announceMode?: AnnounceModeSetting;
  };
  captureAndDescribe(question?: string, keepCameraOn?: boolean): Promise<Record<string, unknown>>;
  describeMacScreenshot(
    jpegPath: string,
    question?: string
  ): Promise<{ ok: boolean; description?: string; error?: string }>;
  enqueueWorkerTask(taskText: string): { taskId: string; status: string };
  getWorkerTask(taskId?: string): {
    taskId: string;
    status: string;
    progress?: string;
    summary?: string;
  } | undefined;
  cancelWorkerTask(taskId?: string): { ok: boolean; taskId?: string; reason?: string };
  endConversation(): void;
  runCommand: SkillCommandRunner;
  policy: SkillsPolicy;
  confirm: ConfirmationManager;
  getColdSkill(skillId: string): ColdSkillDefinition | undefined;
  listColdSkills(): ColdSkillDefinition[];
  log(msg: string): void;
}

export interface SkillDefinition {
  id: string;
  tier: "hot" | "mac";
  risk: SkillRisk;
  description: string;
  instruction?: string;
  tools: QwenToolDefinition[];
  execute(
    toolName: string,
    args: Record<string, unknown>,
    ctx: SkillContext
  ): Promise<SkillResult> | SkillResult;
}
