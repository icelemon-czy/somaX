/**
 * Read-only git sensing for the heartbeat.
 *
 * Looks only inside whitelisted roots (default /Users/zhiyongchen/Projects) and runs only
 * `git branch --show-current`, `git status --short` and `git log -1`. It extracts the project
 * name, branch, number of changed entries, and the last commit time + subject.
 * File names from `git status` are counted and then discarded; file contents, .env files and
 * credentials are never read. Nothing is written to any repository.
 */

import fs from "node:fs";
import path from "node:path";
import type { CommandRunner } from "./exec.js";

export interface GitRepoSnapshot {
  project: string;
  branch: string;
  changeCount: number;
  lastCommitAt: string | null;
  lastCommitSubject: string;
  /** Milliseconds of the most recent activity signal (last commit or .git/index mtime). */
  activityAt: number;
}

/** Repos the standalone Soma project must never look into. */
export const GIT_EXCLUDED_NAMES = new Set(["soma", "claudevoice"]);

export const DEFAULT_GIT_ROOTS = ["/Users/zhiyongchen/Projects"];

export function parseGitRoots(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [...DEFAULT_GIT_ROOTS];
  const roots = raw.split(/[,:]/).map((s) => s.trim()).filter(Boolean);
  return roots.length ? roots : [...DEFAULT_GIT_ROOTS];
}

function isExcluded(p: string): boolean {
  return p.split(path.sep).some((seg) => GIT_EXCLUDED_NAMES.has(seg.toLowerCase()));
}

function isInside(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Find git repositories at the root itself or up to `depth` levels below it. Does not follow symlinks. */
export function discoverRepos(roots: string[], depth = 2): string[] {
  const found = new Set<string>();
  const visit = (dir: string, level: number, root: string) => {
    if (isExcluded(dir)) return;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(dir);
    } catch {
      return;
    }
    if (!st.isDirectory()) return;
    if (fs.existsSync(path.join(dir, ".git"))) {
      found.add(dir);
      return;
    }
    if (level >= depth) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules") continue;
      const child = path.join(dir, e.name);
      if (!isInside(child, root)) continue;
      visit(child, level + 1, root);
    }
  };
  for (const r of roots) {
    const root = path.resolve(r);
    if (isExcluded(root)) continue;
    visit(root, 0, root);
  }
  return [...found].sort();
}

/** Count changed entries in `git status --short` output. The file names themselves are not kept. */
export function countStatusEntries(stdout: string): number {
  return stdout.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
}

/** Parse `git log -1 --format=%cI%x1f%s`. */
export function parseLastCommit(stdout: string): { at: string | null; subject: string } {
  const line = stdout.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
  if (!line) return { at: null, subject: "" };
  const idx = line.indexOf("\x1f");
  const at = (idx >= 0 ? line.slice(0, idx) : line).trim();
  const subject = (idx >= 0 ? line.slice(idx + 1) : "").replace(/\s+/g, " ").trim();
  const valid = !Number.isNaN(Date.parse(at));
  return { at: valid ? at : null, subject: Array.from(subject).slice(0, 60).join("") };
}

export function parseBranch(stdout: string): string {
  const b = stdout.trim();
  return b ? b : "(detached)";
}

function indexMtime(repo: string): number {
  try {
    const g = path.join(repo, ".git");
    const st = fs.statSync(g);
    const gitDir = st.isDirectory() ? g : null;
    if (!gitDir) return st.mtimeMs; // worktree/submodule .git file
    const idx = path.join(gitDir, "index");
    if (fs.existsSync(idx)) return fs.statSync(idx).mtimeMs;
    return st.mtimeMs;
  } catch {
    return 0;
  }
}

export async function readRepo(run: CommandRunner, repo: string): Promise<GitRepoSnapshot | null> {
  const base = ["--no-optional-locks", "-C", repo];
  const [branch, status, log] = await Promise.all([
    run("git", [...base, "branch", "--show-current"], { timeoutMs: 5000 }),
    run("git", [...base, "status", "--short"], { timeoutMs: 8000 }),
    run("git", [...base, "log", "-1", "--format=%cI%x1f%s"], { timeoutMs: 5000 })
  ]);
  if (!branch.ok && !status.ok && !log.ok) return null;
  const last = log.ok ? parseLastCommit(log.stdout) : { at: null, subject: "" };
  const commitMs = last.at ? Date.parse(last.at) : 0;
  return {
    project: path.basename(repo),
    branch: branch.ok ? parseBranch(branch.stdout) : "(unknown)",
    changeCount: status.ok ? countStatusEntries(status.stdout) : 0,
    lastCommitAt: last.at,
    lastCommitSubject: last.subject,
    activityAt: Math.max(commitMs || 0, indexMtime(repo))
  };
}

export interface GitSenseResult {
  repos: GitRepoSnapshot[];
  /** The repo that looks most current (mentioned in the foreground window title, else most recently active). */
  current: GitRepoSnapshot | null;
  summary: string;
}

function fmtTime(iso: string | null): string {
  if (!iso) return "无提交";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "无提交";
  const p = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

export function describeRepo(r: GitRepoSnapshot): string {
  return (
    r.project + "（分支 " + r.branch + "，未提交改动 " + r.changeCount + " 处，上次提交 " +
    fmtTime(r.lastCommitAt) + (r.lastCommitSubject ? "「" + r.lastCommitSubject + "」" : "") + "）"
  );
}

export async function senseGit(
  run: CommandRunner,
  roots: string[],
  hint?: { app?: string; title?: string }
): Promise<GitSenseResult> {
  const repos = discoverRepos(roots);
  const snaps: GitRepoSnapshot[] = [];
  for (const repo of repos) {
    const s = await readRepo(run, repo);
    if (s) snaps.push(s);
  }
  if (!snaps.length) return { repos: [], current: null, summary: "没有找到可读取的 Git 项目" };
  const hintText = ((hint?.title ?? "") + " " + (hint?.app ?? "")).toLowerCase();
  let current: GitRepoSnapshot | null = null;
  if (hintText.trim()) {
    const named = snaps.filter((s) => s.project.length >= 3 && hintText.includes(s.project.toLowerCase()));
    if (named.length) current = named.sort((a, b) => b.project.length - a.project.length)[0];
  }
  if (!current) {
    // The foreground window did not name a project, so do not claim one repo is "the" current one.
    const recent = [...snaps].sort((a, b) => b.activityAt - a.activityAt).slice(0, 3);
    const summary = "窗口没有指出正在做哪个项目。最近有动静的项目：" + recent.map(describeRepo).join("；");
    return { repos: snaps, current: null, summary };
  }
  const dirty = snaps.filter((s) => s.changeCount > 0 && s !== current).sort((a, b) => b.activityAt - a.activityAt).slice(0, 2);
  let summary = "前台窗口对应的项目：" + describeRepo(current);
  if (dirty.length) summary += "；其他有未提交改动的项目：" + dirty.map((d) => d.project + "(" + d.changeCount + " 处)").join("、");
  return { repos: snaps, current, summary };
}
