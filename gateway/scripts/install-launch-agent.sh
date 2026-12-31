#!/usr/bin/env bash
# Install SomaX Mac gateway LaunchAgent (io.somax.gateway).
# Does NOT touch io.soma.gateway or the soma / claudeVoice trees.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
GW_DIR="$ROOT_DIR/gateway"
LABEL="io.somax.gateway"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
WRAPPER="$GW_DIR/scripts/run-gateway-launchd.sh"
LOG_DIR="$HOME/.config/somax/logs"
LOG_OUT="$LOG_DIR/gateway-launchd.log"

if [[ ! -x /opt/homebrew/bin/node && ! -x /usr/local/bin/node ]] && ! command -v node >/dev/null 2>&1; then
  echo "error: node not found" >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"
chmod +x "$WRAPPER" \
  "$GW_DIR/scripts/install-launch-agent.sh" \
  "$GW_DIR/scripts/uninstall-launch-agent.sh"

PATH_VALUE="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${HOME}/.config/somax/kws-venv/bin"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${WRAPPER}</string>
    <string>--live</string>
    <string>--auto-pair</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${GW_DIR}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${PATH_VALUE}</string>
    <key>HOME</key>
    <string>${HOME}</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${LOG_OUT}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_OUT}</string>
</dict>
</plist>
EOF

echo "Wrote $PLIST"
echo "Wrapper: $WRAPPER"
echo "Logs: $LOG_OUT (and /tmp/somax-gateway-live.log)"

uid="$(id -u)"
domain="gui/${uid}"
if launchctl print "${domain}/${LABEL}" >/dev/null 2>&1; then
  echo "LaunchAgent ${LABEL} already loaded — reloading plist definition."
  launchctl bootout "${domain}/${LABEL}" >/dev/null 2>&1 || true
fi
launchctl bootstrap "${domain}" "$PLIST"
launchctl enable "${domain}/${LABEL}" >/dev/null 2>&1 || true
echo "Loaded ${LABEL}."

if lsof -nP -iTCP:8765 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port 8765 is already listening — wrapper exits 0 until next login/reboot (no duplicate bind)."
else
  echo "Port 8765 is free — kickstarting agent once."
  launchctl kickstart -k "${domain}/${LABEL}" >/dev/null 2>&1 || true
fi

echo "Done. Uninstall with: $GW_DIR/scripts/uninstall-launch-agent.sh"
