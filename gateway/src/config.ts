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

function parseIntOr(v: string | undefined, fallback: number): number {
  if (v === undefined || v === "") return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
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
    const fromProc = envInput[key];
    if (fromProc !== undefined && fromProc !== "") return fromProc;
    const fromFile = fileEnv[key];
    if (fromFile !== undefined && fromFile !== "") return fromFile;
    return fallback;
  };

  const state = loadPersistedState(statePath);
  let pairingToken = get("SOMAX_PAIRING_TOKEN", state.pairingToken ?? "");
  if (!pairingToken) {
    pairingToken = "somax_" + crypto.randomBytes(16).toString("hex");
    try {
      savePersistedState(statePath, { ...state, pairingToken });
    } catch {
      // non-fatal in restricted test dirs
    }
  }

  const rawMode = get("SOMAX_QWEN_MODE", "live").toLowerCase();
  const qwenMode: "live" | "mock" = rawMode === "mock" ? "mock" : "live";

  return {
    configDir,
    envPath,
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
    warnings
  };
}
