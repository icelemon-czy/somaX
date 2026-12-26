#!/usr/bin/env tsx
/** Manual memory consolidation trigger for debugging. */
import { loadConfig } from "../src/config.js";
import { MemoryHub } from "../src/memory/hub.js";

async function main(): Promise<void> {
  const config = loadConfig();
  // Prefer configured provider; allow forcing via env already loaded
  const hub = await MemoryHub.create({
    config: { ...config, memoryEnabled: true },
    log: (m) => console.log("[memory-consolidate] " + m)
  });
  const ok = await hub.consolidator.runNow("manual");
  console.log(JSON.stringify({ ok, health: hub.health() }, null, 2));
  hub.stop();
  process.exit(ok ? 0 : 2);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
