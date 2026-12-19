#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
GW_DIR="$ROOT_DIR/gateway"

MODE="live"
AUTO_PAIR="false"

for arg in "$@"; do
  case "$arg" in
    --mock) MODE="mock" ;;
    --live) MODE="live" ;;
    --auto-pair) AUTO_PAIR="true" ;;
    -h|--help)
      echo "Usage: $0 [--live|--mock] [--auto-pair]"
      echo "  --live       Use Bailian Qwen Realtime (requires DASHSCOPE_API_KEY in ~/.config/somax/.env)"
      echo "  --mock       Use local mock Qwen client (no API key needed)"
      echo "  --auto-pair  Auto-accept first-time LAN pairing from Korvo-1"
      exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

cd "$GW_DIR"
if [ ! -d dist ]; then
  npm run build
fi

export SOMAX_QWEN_MODE="${SOMAX_QWEN_MODE:-$MODE}"
export SOMAX_AUTO_PAIR="${SOMAX_AUTO_PAIR:-$AUTO_PAIR}"

echo "[somax] Starting Mac Gateway (mode=$SOMAX_QWEN_MODE, autoPair=$SOMAX_AUTO_PAIR)"
exec node dist/index.js
