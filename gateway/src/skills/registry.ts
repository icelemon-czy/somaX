import { execFile } from "node:child_process";
import { ConfirmationManager } from "./confirm.js";
import { formatColdSkillsIndex, loadColdSkills } from "./loader.js";
import {
  DEFAULT_SKILLS_POLICY,
  isColdSkillEnabled,
  isSkillEnabled,
  loadSkillsPolicy,
  type SkillsPolicy
} from "./policy.js";
import type {
  ColdSkillDefinition,
  QwenToolDefinition,
  SkillCommandResult,
  SkillCommandRunner,
  SkillContext,
  SkillDefinition,
  SkillResult
} from "./types.js";
import { deviceCameraSkill } from "./builtin/device-camera.js";
import { deviceControlSkill } from "./builtin/device-control.js";
import { workerBridgeSkill } from "./builtin/worker-bridge.js";
import { sessionSkill } from "./builtin/session.js";
import { macAppSkill } from "./builtin/mac-app.js";
import { macMediaSkill } from "./builtin/mac-media.js";
import { macInfoSkill } from "./builtin/mac-info.js";
import { macScreenSkill } from "./builtin/mac-screen.js";

export const defaultCommandRunner: SkillCommandRunner = (cmd, args, opts) =>
  new Promise<SkillCommandResult>((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: opts?.timeoutMs ?? 5_000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
          resolve({
            ok: false,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? e.message ?? ""),
            code: typeof e.code === "number" ? e.code : null,
            timedOut: Boolean(e.killed)
          });
          return;
        }
        resolve({
          ok: true,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          code: 0,
          timedOut: false
        });
      }
    );
  });

export interface SkillRegistryOptions {
  skillsDir?: string;
  policyPath?: string;
  createPolicyIfMissing?: boolean;
  policy?: SkillsPolicy;
  now?: () => number;
  log?: (msg: string) => void;
}

export class SkillRegistry {
  private readonly skills = new Map<string, SkillDefinition>();
  private readonly toolOwners = new Map<string, SkillDefinition>();
  private coldSkills = new Map<string, ColdSkillDefinition>();
  private policy: SkillsPolicy;
  private readonly confirm: ConfirmationManager;
  private readonly skillsDir?: string;
  private readonly policyPath?: string;
  private readonly createPolicyIfMissing: boolean;
  private readonly log: (msg: string) => void;

  constructor(opts?: SkillRegistryOptions) {
    this.skillsDir = opts?.skillsDir;
    this.policyPath = opts?.policyPath;
    this.createPolicyIfMissing = opts?.createPolicyIfMissing ?? true;
    this.log = opts?.log ?? (() => {});
    this.policy =
      opts?.policy ??
      (this.policyPath
        ? loadSkillsPolicy(this.policyPath, {
            createIfMissing: this.createPolicyIfMissing,
            log: this.log
          })
        : { ...DEFAULT_SKILLS_POLICY });
    this.confirm = new ConfirmationManager({
      timeoutMs: this.policy.mac.confirmTimeoutMs,
      now: opts?.now
    });
    if (this.skillsDir) {
      this.loadColdFromDisk();
    }
  }

  register(skill: SkillDefinition): void {
    this.skills.set(skill.id, skill);
    for (const t of skill.tools) {
      this.toolOwners.set(t.name, skill);
    }
  }

  getPolicy(): SkillsPolicy {
    return this.policy;
  }

  getConfirmationManager(): ConfirmationManager {
    return this.confirm;
  }

  private loadColdFromDisk(): void {
    this.coldSkills.clear();
    if (!this.skillsDir) return;
    const loaded = loadColdSkills(this.skillsDir, this.log);
    for (const s of loaded) {
      this.coldSkills.set(s.id, s);
    }
  }

  reload(): ReturnType<SkillRegistry["status"]> {
    if (this.policyPath) {
      this.policy = loadSkillsPolicy(this.policyPath, {
        createIfMissing: this.createPolicyIfMissing,
        log: this.log
      });
      this.confirm.setTimeoutMs(this.policy.mac.confirmTimeoutMs);
    }
    this.loadColdFromDisk();
    return this.status();
  }

  getColdSkill(id: string): ColdSkillDefinition | undefined {
    return this.coldSkills.get(id);
  }

  listColdSkills(): ColdSkillDefinition[] {
    return Array.from(this.coldSkills.values());
  }

  getEnabledColdSkills(): ColdSkillDefinition[] {
    return this.listColdSkills().filter((s) => isColdSkillEnabled(this.policy, s.id));
  }

  getQwenTools(): QwenToolDefinition[] {
    const out: QwenToolDefinition[] = [];
    for (const skill of this.skills.values()) {
      if (!isSkillEnabled(this.policy, skill.id)) continue;
      for (const tool of skill.tools) {
        out.push(tool);
      }
    }
    return out;
  }

  getInstructionsExtra(): string {
    const parts: string[] = [];
    for (const skill of this.skills.values()) {
      if (!isSkillEnabled(this.policy, skill.id)) continue;
      if (skill.instruction) parts.push(skill.instruction);
    }
    const coldIdx = formatColdSkillsIndex(this.getEnabledColdSkills());
    if (coldIdx) parts.push(coldIdx);
    return parts.join("\n");
  }

  async dispatch(
    toolName: string,
    args: Record<string, unknown>,
    ctx: SkillContext
  ): Promise<SkillResult> {
    const owner = this.toolOwners.get(toolName);
    if (!owner) {
      return { ok: false, reason: "未知工具：" + toolName };
    }
    if (!isSkillEnabled(this.policy, owner.id)) {
      return { ok: false, reason: "技能已关闭：" + owner.id, spoken: "这个能力现在关着呢。" };
    }
    try {
      return await owner.execute(toolName, args, ctx);
    } catch (e) {
      this.log("Skill " + owner.id + "/" + toolName + " threw: " + (e as Error).message);
      return { ok: false, reason: (e as Error).message, spoken: "刚才执行的时候出了点小问题。" };
    }
  }

  status() {
    const builtins = Array.from(this.skills.values()).map((s) => ({
      id: s.id,
      tier: s.tier,
      risk: s.risk,
      enabled: isSkillEnabled(this.policy, s.id),
      description: s.description,
      tools: s.tools.map((t) => t.name)
    }));
    const cold = this.listColdSkills().map((c) => ({
      id: c.id,
      name: c.name,
      tier: "cold" as const,
      risk: c.risk,
      enabled: isColdSkillEnabled(this.policy, c.id),
      trigger: c.trigger,
      description: c.description,
      filePath: c.filePath
    }));
    const activeTools = this.getQwenTools().map((t) => t.name);
    return {
      ok: true,
      skillsDir: this.skillsDir ?? null,
      policyPath: this.policyPath ?? null,
      counts: {
        hot: builtins.filter((s) => s.tier === "hot" && s.enabled).length,
        mac: builtins.filter((s) => s.tier === "mac" && s.enabled).length,
        cold: cold.filter((c) => c.enabled).length,
        activeTools: activeTools.length
      },
      activeTools,
      builtins,
      cold
    };
  }
}

export function createDefaultSkillRegistry(opts?: SkillRegistryOptions): SkillRegistry {
  const reg = new SkillRegistry(opts);
  reg.register(workerBridgeSkill);
  reg.register(deviceCameraSkill);
  reg.register(deviceControlSkill);
  reg.register(sessionSkill);
  reg.register(macAppSkill);
  reg.register(macMediaSkill);
  reg.register(macInfoSkill);
  reg.register(macScreenSkill);
  return reg;
}
