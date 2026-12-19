import { spawn, type ChildProcess } from "node:child_process";
import { loadConfig } from "./config.js";
import { GatewayServer } from "./server/gateway-server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  for (const w of config.warnings) {
    console.warn(`[gateway] ${w}`);
  }

  if (config.qwenMode === "live" && !config.dashscopeApiKey) {
    console.warn(
      "[gateway] DASHSCOPE_API_KEY is not set in ~/.config/somax/.env or environment. " +
        "Set DASHSCOPE_API_KEY for live Bailian Qwen Realtime, or run with SOMAX_QWEN_MODE=mock."
    );
  }

  let caffeinateProc: ChildProcess | null = null;
  if (config.caffeinateEnabled && process.platform === "darwin") {
    try {
      caffeinateProc = spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], {
        stdio: "ignore"
      });
      caffeinateProc.on("error", () => {
        caffeinateProc = null;
      });
    } catch {
      caffeinateProc = null;
    }
  }

  const server = new GatewayServer(config);
  await server.start();

  const shutdown = async (sig: string) => {
    console.log(`\n[gateway] Received ${sig}, shutting down...`);
    if (caffeinateProc) {
      try {
        caffeinateProc.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    await server.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[gateway] Fatal startup error:", err);
  process.exit(1);
});
