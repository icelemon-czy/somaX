#!/usr/bin/env bash
# Uninstall SomaX Mac gateway LaunchAgent (io.somax.gateway only).
set -euo pipefail
LABEL="io.somax.gateway"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
uid="$(id -u)"
domain="gui/${uid}"
launchctl bootout "${domain}/${LABEL}" >/dev/null 2>&1 || true
rm -f "$PLIST"
echo "Removed ${LABEL} (plist and launchd job). Running gateway processes were not killed."
echo "Note: io.soma.gateway was not touched."
