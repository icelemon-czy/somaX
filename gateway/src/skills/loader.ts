import fs from "node:fs";
import path from "node:path";
import type { ColdSkillDefinition, SkillRisk } from "./types.js";

const SLUG_RE = /^[a-zA-Z0-9_-]{1,64}$/;

function stripQuotes(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function parseRisk(v: string | undefined): SkillRisk {
  const lower = (v ?? "").trim().toLowerCase();
  if (lower === "safe_act" || lower === "confirm" || lower === "read") return lower;
  return "read";
}

export function parseSkillMarkdown(
  slug: string,
  content: string,
  filePath: string
): ColdSkillDefinition | null {
  const normalized = content.replace(/\r\n/g, "\n");
  const meta: Record<string, string> = {};
  let body = normalized.trim();

  if (normalized.startsWith("---\n")) {
    const endIdx = normalized.indexOf("\n---", 4);
    if (endIdx > 0) {
      const fm = normalized.slice(4, endIdx);
      body = normalized.slice(endIdx + 4).replace(/^\n+/, "").trim();
      for (const line of fm.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const colon = trimmed.indexOf(":");
        if (colon <= 0) continue;
        const key = trimmed.slice(0, colon).trim().toLowerCase();
        const val = stripQuotes(trimmed.slice(colon + 1));
        meta[key] = val;
      }
    }
  }

  if (!body) return null;

  const name = meta.name || slug;
  const description = meta.description || meta.trigger || name;
  const trigger = meta.trigger || description;
  const risk = parseRisk(meta.risk);

  return {
    id: slug,
    name,
    trigger,
    description,
    risk,
    body,
    filePath
  };
}

export function loadColdSkills(
  skillsDir: string,
  log?: (msg: string) => void
): ColdSkillDefinition[] {
  const result: ColdSkillDefinition[] = [];
  if (!fs.existsSync(skillsDir)) return result;

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch (e) {
    log?.("Failed to read skills dir " + skillsDir + ": " + (e as Error).message);
    return result;
  }

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    if (!SLUG_RE.test(slug)) {
      log?.("Skipping skill directory with invalid slug: " + slug);
      continue;
    }
    const mdPath = path.join(skillsDir, slug, "SKILL.md");
    if (!fs.existsSync(mdPath)) continue;
    try {
      const raw = fs.readFileSync(mdPath, "utf8");
      const parsed = parseSkillMarkdown(slug, raw, mdPath);
      if (parsed) {
        result.push(parsed);
      } else {
        log?.("Skipping empty SKILL.md: " + mdPath);
      }
    } catch (e) {
      log?.("Failed to parse " + mdPath + ": " + (e as Error).message);
    }
  }

  return result;
}

export function formatColdSkillsIndex(skills: ColdSkillDefinition[]): string {
  if (skills.length === 0) return "";
  const lines = [
    "【可用思考技能（按需调用 run_skill）】",
    "当用户请求匹配下面某个技能时，调用 run_skill(skill_id, input)，先像自己要查一查那样用第一人称说「让我想想」「我帮你查一下」，绝对不要提后台、异步或 worker："
  ];
  for (const s of skills) {
    const desc =
      s.trigger && s.trigger !== s.description
        ? s.description + "（触发：" + s.trigger + "）"
        : s.description;
    lines.push("- " + s.id + "（" + s.name + "）：" + desc);
  }
  return lines.join("\n");
}
