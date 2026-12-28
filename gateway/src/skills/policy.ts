import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface MacSkillsPolicy {
  projectsRoot: string;
  allowedApps: string[];
  blockedApps: string[];
  allowedUrlSchemes: string[];
  confirmTimeoutMs: number;
}

export interface ColdSkillsPolicy {
  enabled: boolean;
  disabledSkills: string[];
}

export interface SkillsPolicy {
  version: number;
  enabled: Record<string, boolean>;
  mac: MacSkillsPolicy;
  cold: ColdSkillsPolicy;
}

export const DEFAULT_SKILLS_POLICY: SkillsPolicy = {
  version: 1,
  enabled: {
    "device-camera": true,
    "device-control": true,
    "worker-bridge": true,
    session: true,
    "mac-app": true,
    "mac-media": true,
    "mac-info": true,
    "mac-screen": true
  },
  mac: {
    projectsRoot: "~/Projects",
    allowedApps: [],
    blockedApps: ["Terminal", "iTerm", "iTerm2", "Disk Utility"],
    allowedUrlSchemes: ["http", "https"],
    confirmTimeoutMs: 15_000
  },
  cold: {
    enabled: true,
    disabledSkills: []
  }
};

export function expandHomeDir(p: string, homeDir = os.homedir()): string {
  if (p === "~") return homeDir;
  if (p.startsWith("~/")) return path.join(homeDir, p.slice(2));
  return p;
}

function asStringArray(v: unknown, fallback: string[]): string[] {
  if (!Array.isArray(v)) return [...fallback];
  return v
    .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .map((s) => s.trim());
}

export function mergeSkillsPolicy(raw: unknown): SkillsPolicy {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawEnabled =
    obj.enabled && typeof obj.enabled === "object" ? (obj.enabled as Record<string, unknown>) : {};
  const enabled: Record<string, boolean> = { ...DEFAULT_SKILLS_POLICY.enabled };
  for (const [k, v] of Object.entries(rawEnabled)) {
    if (typeof v === "boolean") enabled[k] = v;
  }

  const rawMac = obj.mac && typeof obj.mac === "object" ? (obj.mac as Record<string, unknown>) : {};
  const timeoutRaw = Number(rawMac.confirmTimeoutMs);
  const confirmTimeoutMs =
    Number.isFinite(timeoutRaw) && timeoutRaw >= 3_000 && timeoutRaw <= 60_000
      ? Math.round(timeoutRaw)
      : DEFAULT_SKILLS_POLICY.mac.confirmTimeoutMs;

  const rawCold =
    obj.cold && typeof obj.cold === "object" ? (obj.cold as Record<string, unknown>) : {};

  return {
    version: 1,
    enabled,
    mac: {
      projectsRoot:
        typeof rawMac.projectsRoot === "string" && rawMac.projectsRoot.trim()
          ? rawMac.projectsRoot.trim()
          : DEFAULT_SKILLS_POLICY.mac.projectsRoot,
      allowedApps: asStringArray(rawMac.allowedApps, DEFAULT_SKILLS_POLICY.mac.allowedApps),
      blockedApps: asStringArray(rawMac.blockedApps, DEFAULT_SKILLS_POLICY.mac.blockedApps),
      allowedUrlSchemes: asStringArray(
        rawMac.allowedUrlSchemes,
        DEFAULT_SKILLS_POLICY.mac.allowedUrlSchemes
      ).map((s) => s.toLowerCase()),
      confirmTimeoutMs
    },
    cold: {
      enabled: typeof rawCold.enabled === "boolean" ? rawCold.enabled : DEFAULT_SKILLS_POLICY.cold.enabled,
      disabledSkills: asStringArray(rawCold.disabledSkills, DEFAULT_SKILLS_POLICY.cold.disabledSkills)
    }
  };
}

export function loadSkillsPolicy(
  policyPath: string,
  opts?: { createIfMissing?: boolean; log?: (msg: string) => void }
): SkillsPolicy {
  const createIfMissing = opts?.createIfMissing ?? true;
  try {
    if (!fs.existsSync(policyPath)) {
      if (createIfMissing) {
        fs.mkdirSync(path.dirname(policyPath), { recursive: true, mode: 0o700 });
        fs.writeFileSync(policyPath, JSON.stringify(DEFAULT_SKILLS_POLICY, null, 2) + "\n", {
          encoding: "utf8",
          mode: 0o600
        });
      }
      return mergeSkillsPolicy(DEFAULT_SKILLS_POLICY);
    }
    const raw = fs.readFileSync(policyPath, "utf8");
    return mergeSkillsPolicy(JSON.parse(raw));
  } catch (e) {
    opts?.log?.("Failed to load skills policy, using defaults: " + (e as Error).message);
    return mergeSkillsPolicy(DEFAULT_SKILLS_POLICY);
  }
}

export function isSkillEnabled(policy: SkillsPolicy, skillId: string): boolean {
  return policy.enabled[skillId] !== false;
}

export function isColdSkillEnabled(policy: SkillsPolicy, skillId: string): boolean {
  if (!policy.cold.enabled) return false;
  return !policy.cold.disabledSkills.includes(skillId);
}

export function isAppAllowed(policy: SkillsPolicy, appName: string): { ok: boolean; reason?: string } {
  const lower = appName.trim().toLowerCase();
  if (!lower) return { ok: false, reason: "应用名称为空" };
  if (policy.mac.blockedApps.some((b) => b.toLowerCase() === lower)) {
    return { ok: false, reason: "该应用在安全禁止列表中" };
  }
  if (
    policy.mac.allowedApps.length > 0 &&
    !policy.mac.allowedApps.some((a) => a.toLowerCase() === lower)
  ) {
    return { ok: false, reason: "该应用不在允许列表中" };
  }
  return { ok: true };
}
