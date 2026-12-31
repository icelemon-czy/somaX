import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export interface GatewayConfig {
  configDir: string;
  envPath: string;
  statePath: string;
  dashscopeApiKey: string;
  qwenUrl: string;
  qwenModel: string;
  qwenVoice: string;
  qwenMode: "live" | "mock";
  host: string;
  port: number;
  pairingToken: string;
  autoPair?: boolean;
  workerDir: string;
  workerCommand: string;
  taskTimeoutMs: number;
  idleTimeoutMs: number;
  reconnectGraceMs: number;
  mdnsEnabled: boolean;
  caffeinateEnabled: boolean;
  warnings: string[];
  memoryEnabled: boolean;
  memoryDir: string;
  memoryLlmProvider: "auto" | "bailian" | "ollama" | "mock";
  memoryLlmUrl: string;
  memoryLlmModel: string;
  memoryOllamaUrl: string;
  memoryOllamaModel: string;
  memoryExtractSilenceMs: number;
  memoryConsolidateHour: number;
  memoryConsolidateMinute: number;
  proactiveEnabled: boolean;
  proactiveIntervalMs: number;
  proactiveCooldownMs: number;
  proactiveQuietStartHour: number;
  proactiveQuietEndHour: number;
  proactiveSpeak: boolean;
  /** Silent on-screen companionship (bubble/state). Default on. */
  visualCompanionEnabled: boolean;
  visualIntervalMs: number;
  /** Allow brief camera presence looks for spoken reminders. Default off. */
  proactivePresenceEnabled: boolean;
  /** One-shot spoken announcements while idle: off | results | auto. Default auto. */
  announceMode?: "off" | "results" | "auto";
  /** Heartbeat (心跳): periodic mostly-quiet inner-life loop. Default on. */
  heartbeatEnabled: boolean;
  heartbeatIntervalMs: number;
  heartbeatCooldownMs: number;
  heartbeatQuietStartHour: number;
  heartbeatQuietEndHour: number;
  /** Read-only presence sensing for the heartbeat (master switch). Default on. */
  heartbeatSenseEnabled: boolean;
  heartbeatSenseGit: boolean;
  heartbeatSenseActivity: boolean;
  heartbeatSenseCamera: boolean;
  heartbeatSenseScreen: boolean;
  heartbeatSenseScreenshot: boolean;
  /** Comma-separated whitelist roots for git sensing. */
  heartbeatGitRoots: string;
  /** 30-second single-frame vision watch while idle. Default on. */
  visionWatchEnabled: boolean;
  visionWatchIntervalMs: number;
  visionWatchDiffThreshold: number;
  visionWatchFallbackMs: number;
  /** Minimum gap between proactive spoken lines (heartbeat + vision). Default 5 min. */
  announceCooldownMs: number;
  /** Max proactive spoken lines per day. Default 24. */
  announceDailyCap: number;
}

export interface PersistedState {
  pairingToken?: string;
  workerSessionId?: string;
  pairedDevices?: string[];
}

export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

export function loadPersistedState(statePath: string): PersistedState {
  try {
    if (!fs.existsSync(statePath)) return {};
    const raw = fs.readFileSync(statePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return parsed as PersistedState;
    }
  } catch {
    // ignore corrupt state file and regenerate
  }
  return {};
}

export function savePersistedState(statePath: string, state: PersistedState): void {
  const dir = path.dirname(statePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600
  });
}

function parseBool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === "") return fallback;
  return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

function parseMemoryProvider(v: string): "auto" | "bailian" | "ollama" | "mock" {
  const x = (v || "auto").toLowerCase();
  if (x === "bailian" || x === "ollama" || x === "mock" || x === "auto") return x;
  return "auto";
}

function parseIntOr(v: string | undefined, fallback: number): number {
  if (v === undefined || v === "") return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function clampFloat(v: string | undefined, fallback: number, lo: number, hi: number): number {
  const n = v === undefined || v === "" ? NaN : Number.parseFloat(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

export function loadConfig(opts?: {
  configDir?: string;
  env?: Record<string, string | undefined>;
}): GatewayConfig {
  const envInput = opts?.env ?? process.env;
  const configDir = opts?.configDir ?? envInput.SOMAX_CONFIG_DIR ?? path.join(os.homedir(), ".config", "somax");
  const envPath = path.join(configDir, ".env");
  const statePath = path.join(configDir, "state.json");
  const warnings: string[] = [];

  let fileEnv: Record<string, string> = {};
  if (fs.existsSync(envPath)) {
    try {
      const stat = fs.statSync(envPath);
      const mode = stat.mode & 0o777;
      if ((mode & 0o077) !== 0) {
        warnings.push(
          `Security warning: ${envPath} has permissions 0${mode.toString(8)}; recommended chmod 600 ${envPath}`
        );
      }
      fileEnv = parseDotEnv(fs.readFileSync(envPath, "utf8"));
    } catch (err) {
      warnings.push(`Failed to read ${envPath}: ${String(err)}`);
    }
  }

  const get = (key: string, fallback = ""): string => {
    // Prefer LULU_* when a SOMAX_* key is requested (rename-friendly); keep SOMAX_* as fallback
    // so ~/.config/somax/.env continues to work without changes.
    const aliases: string[] = [];
    if (key.startsWith("SOMAX_")) aliases.push("LULU_" + key.slice(6));
    if (key.startsWith("LULU_")) aliases.push("SOMAX_" + key.slice(5));
    for (const k of [key, ...aliases]) {
      const fromProc = envInput[k];
      if (fromProc !== undefined && fromProc !== "") return fromProc;
      const fromFile = fileEnv[k];
      if (fromFile !== undefined && fromFile !== "") return fromFile;
    }
    return fallback;
  };

  const state = loadPersistedState(statePath);
  let pairingToken = get("SOMAX_PAIRING_TOKEN", state.pairingToken ?? "");
  if (!pairingToken) {
    pairingToken = "lulu_" + crypto.randomBytes(16).toString("hex");
    try {
      savePersistedState(statePath, { ...state, pairingToken });
    } catch {
      // non-fatal in restricted test dirs
    }
  }

  const rawMode = get("SOMAX_QWEN_MODE", "live").toLowerCase();
  const qwenMode: "live" | "mock" = rawMode === "mock" ? "mock" : "live";

  const rawAnnounce = get("SOMAX_ANNOUNCE_MODE", "auto").trim().toLowerCase();
  let announceMode: "off" | "results" | "auto" = "auto";
  if (rawAnnounce === "off" || rawAnnounce === "results" || rawAnnounce === "auto") {
    announceMode = rawAnnounce;
  } else {
    announceMode = "off";
    warnings.push("Invalid SOMAX_ANNOUNCE_MODE; expected off, results or auto. Announcements disabled.");
  }

  return {
    configDir,
    envPath,
    announceMode,
    statePath,
    dashscopeApiKey: get("DASHSCOPE_API_KEY", get("TOKEN_PLAN_API_KEY", "")),
    qwenUrl: get(
      "SOMAX_QWEN_URL",
      "wss://token-plan.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime"
    ),
    qwenModel: get("SOMAX_QWEN_MODEL", "qwen-audio-3.0-realtime-plus"),
    qwenVoice: get("SOMAX_QWEN_VOICE", "longanqian"),
    qwenMode,
    host: get("SOMAX_HOST", "0.0.0.0"),
    port: parseIntOr(get("SOMAX_PORT", "8765"), 8765),
    pairingToken,
    autoPair: parseBool(get("SOMAX_AUTO_PAIR", "false"), false),
    workerDir: get("SOMAX_WORKER_DIR", path.join(os.homedir(), "Projects", "somaxWorker")),
    workerCommand: get("SOMAX_WORKER_CMD", "claude"),
    taskTimeoutMs: parseIntOr(get("SOMAX_TASK_TIMEOUT_MS", "900000"), 900_000),
    idleTimeoutMs: parseIntOr(get("SOMAX_IDLE_TIMEOUT_MS", "600000"), 600_000),
    reconnectGraceMs: parseIntOr(get("SOMAX_RECONNECT_GRACE_MS", "30000"), 30_000),
    mdnsEnabled: parseBool(get("SOMAX_MDNS_ENABLED", "true"), true),
    caffeinateEnabled: parseBool(get("SOMAX_CAFFEINATE", "true"), true),
    memoryEnabled: parseBool(get("SOMAX_MEMORY_ENABLED", "true"), true),
    memoryDir: get("SOMAX_MEMORY_DIR", path.join(configDir, "memory")),
    memoryLlmProvider: parseMemoryProvider(get("SOMAX_MEMORY_LLM_PROVIDER", "auto")),
    memoryLlmUrl: get(
      "SOMAX_MEMORY_LLM_URL",
      "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions"
    ),
    memoryLlmModel: get("SOMAX_MEMORY_LLM_MODEL", "qwen3.7-plus"),
    memoryOllamaUrl: get("SOMAX_MEMORY_OLLAMA_URL", "http://127.0.0.1:11434/api/chat"),
    memoryOllamaModel: get("SOMAX_MEMORY_OLLAMA_MODEL", "qwen2.5:7b"),
    memoryExtractSilenceMs: parseIntOr(get("SOMAX_MEMORY_EXTRACT_SILENCE_MS", "90000"), 90_000),
    memoryConsolidateHour: parseIntOr(get("SOMAX_MEMORY_CONSOLIDATE_HOUR", "3"), 3),
    memoryConsolidateMinute: parseIntOr(get("SOMAX_MEMORY_CONSOLIDATE_MINUTE", "30"), 30),
    proactiveEnabled: parseBool(get("SOMAX_PROACTIVE_ENABLED", "false"), false),
    proactiveIntervalMs: parseIntOr(get("SOMAX_PROACTIVE_INTERVAL_MS", "1800000"), 1_800_000),
    proactiveCooldownMs: parseIntOr(get("SOMAX_PROACTIVE_COOLDOWN_MS", "7200000"), 7_200_000),
    proactiveQuietStartHour: parseIntOr(get("SOMAX_PROACTIVE_QUIET_START", "23"), 23),
    proactiveQuietEndHour: parseIntOr(get("SOMAX_PROACTIVE_QUIET_END", "8"), 8),
    proactiveSpeak: parseBool(get("SOMAX_PROACTIVE_SPEAK", "true"), true),
    visualCompanionEnabled: parseBool(get("SOMAX_VISUAL_COMPANION", "true"), true),
    visualIntervalMs: parseIntOr(get("SOMAX_VISUAL_INTERVAL_MS", "3600000"), 3_600_000),
    proactivePresenceEnabled: parseBool(get("SOMAX_PROACTIVE_PRESENCE", "false"), false),
    heartbeatEnabled: parseBool(get("SOMAX_HEARTBEAT_ENABLED", "true"), true),
    heartbeatIntervalMs: Math.max(60_000, parseIntOr(get("SOMAX_HEARTBEAT_INTERVAL_MS", "900000"), 900_000)),
    heartbeatCooldownMs: parseIntOr(get("SOMAX_HEARTBEAT_COOLDOWN_MS", "1800000"), 1_800_000),
    heartbeatQuietStartHour: Math.min(23, parseIntOr(get("SOMAX_HEARTBEAT_QUIET_START", "23"), 23)),
    heartbeatQuietEndHour: Math.min(23, parseIntOr(get("SOMAX_HEARTBEAT_QUIET_END", "7"), 7)),
    heartbeatSenseEnabled: parseBool(get("SOMAX_HEARTBEAT_SENSE", "true"), true),
    heartbeatSenseGit: parseBool(get("SOMAX_HEARTBEAT_SENSE_GIT", "true"), true),
    heartbeatSenseActivity: parseBool(get("SOMAX_HEARTBEAT_SENSE_ACTIVITY", "true"), true),
    heartbeatSenseCamera: parseBool(get("SOMAX_HEARTBEAT_SENSE_CAMERA", "true"), true),
    heartbeatSenseScreen: parseBool(get("SOMAX_HEARTBEAT_SENSE_SCREEN", "true"), true),
    heartbeatSenseScreenshot: parseBool(get("SOMAX_HEARTBEAT_SENSE_SCREENSHOT", "true"), true),
    heartbeatGitRoots: get("SOMAX_HEARTBEAT_GIT_ROOTS", "/Users/zhiyongchen/Projects"),
    visionWatchEnabled: parseBool(get("SOMAX_VISION_WATCH_ENABLED", "true"), true),
    visionWatchIntervalMs: Math.max(10_000, parseIntOr(get("SOMAX_VISION_WATCH_INTERVAL_MS", "30000"), 30_000)),
    visionWatchDiffThreshold: clampFloat(get("SOMAX_VISION_WATCH_DIFF_THRESHOLD", "0.08"), 0.08, 0.01, 0.5),
    visionWatchFallbackMs: Math.max(30_000, parseIntOr(get("SOMAX_VISION_WATCH_FALLBACK_MS", "180000"), 180_000)),
    announceCooldownMs: parseIntOr(get("SOMAX_ANNOUNCE_COOLDOWN_MS", "300000"), 300_000),
    announceDailyCap: Math.max(1, parseIntOr(get("SOMAX_ANNOUNCE_DAILY_CAP", "24"), 24)),
    warnings
  };
}
