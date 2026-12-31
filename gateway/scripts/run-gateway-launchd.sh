#!/usr/bin/env bash
# launchd entrypoint for SomaX gateway. Avoids binding :8765 twice.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
GW_DIR="$ROOT_DIR/gateway"
LOG_DIR="$HOME/.config/somax/logs"
mkdir -p "$LOG_DIR"
LIVE_LOG="/tmp/somax-gateway-live.log"
LOCK="$HOME/.config/somax/gateway-launchd.lock"

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$HOME/.config/somax/kws-venv/bin:${PATH:-}"
export SOMAX_QWEN_MODE="${SOMAX_QWEN_MODE:-live}"
export SOMAX_AUTO_PAIR="${SOMAX_AUTO_PAIR:-1}"

# Serialize starts so two launchd runs cannot both pass the port check.
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "[somax-launchd] another start holds the lock; exiting 0" | tee -a "$LIVE_LOG"
  exit 0
fi

if lsof -nP -iTCP:8765 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "[somax-launchd] :8765 already in use; exiting 0 so KeepAlive (SuccessfulExit=false) does not loop." | tee -a "$LIVE_LOG"
  exit 0
fi

cd "$GW_DIR"
if [[ ! -f dist/index.js ]]; then
  echo "[somax-launchd] dist/ missing; running npm run build" | tee -a "$LIVE_LOG"
  npm run build
fi

echo "[somax-launchd] starting node dist/index.js (mode=$SOMAX_QWEN_MODE autoPair=$SOMAX_AUTO_PAIR)" | tee -a "$LIVE_LOG"
# Keep FD 9 locked for the lifetime of the gateway process.
exec node dist/index.js
