#!/usr/bin/env bash
# One-command ClawChat -> Agent Office migration.
#
#   bash migrate-clawchat.sh
#
# Optional environment variables:
#   BRIDGE_URL=http://127.0.0.1:8787   Agent Office bridge
#   CLAWCHAT_DB=/path/messages.sqlite  explicit ClawChat mirror
#   OUT_DIR=/path/export               manifest/report/transcripts directory
#   INCLUDE_EMPTY=1                    also import empty chats
#   DRY_RUN=1                          export only, do not write Agent Office
#
# Safe to re-run: existing conversations and messages are skipped by stable id.
set -euo pipefail

cd "$(dirname "$0")"

BRIDGE_URL="${BRIDGE_URL:-http://127.0.0.1:8787}"
BRIDGE_PORT="${BRIDGE_PORT:-8787}"
STATE_DIR="${BRIDGE_STATE_DIR:-$HOME/.agent-office}"
LOG="${TMPDIR:-/tmp}/agent-office-bridge.log"
ARGS=()
if [ -n "${CLAWCHAT_DB:-}" ]; then ARGS+=(--db "$CLAWCHAT_DB"); fi
if [ -n "${OUT_DIR:-}" ]; then ARGS+=(--out "$OUT_DIR"); fi
if [ "${INCLUDE_EMPTY:-0}" = "1" ]; then ARGS+=(--include-empty); fi

bridge_ok() {
  python3 - "$BRIDGE_URL" <<'PY' >/dev/null 2>&1
import sys, urllib.request
with urllib.request.urlopen(sys.argv[1].rstrip("/") + "/health", timeout=1.0) as res:
    assert res.status == 200
PY
}

if ! bridge_ok; then
  if lsof -ti "tcp:$BRIDGE_PORT" >/dev/null 2>&1; then
    echo "Port $BRIDGE_PORT is already in use by another process." >&2
    echo "Set BRIDGE_URL to that bridge, or stop the process first." >&2
    exit 1
  fi
  echo "Starting Agent Office bridge on $BRIDGE_PORT ..."
  BRIDGE_STATE_DIR="$STATE_DIR" nohup python3 bridge.py --port "$BRIDGE_PORT" >"$LOG" 2>&1 &
  for _ in $(seq 1 40); do
    if bridge_ok; then break; fi
    sleep 0.25
  done
  if ! bridge_ok; then
    echo "Bridge did not become healthy; see $LOG" >&2
    exit 1
  fi
fi

TOKEN="${AGENT_OFFICE_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -f "$STATE_DIR/browser-session.token" ]; then
  TOKEN="$(cat "$STATE_DIR/browser-session.token")"
fi
if [ -n "$TOKEN" ]; then ARGS+=(--token "$TOKEN"); fi

echo "Bridge: $BRIDGE_URL"
python3 clawchat_migrate.py inspect "${ARGS[@]}"

if [ "${DRY_RUN:-0}" = "1" ]; then
  python3 clawchat_migrate.py import --dry-run "${ARGS[@]}"
  echo "Dry run complete."
  exit 0
fi

python3 clawchat_migrate.py import --bridge "$BRIDGE_URL" "${ARGS[@]}"
python3 clawchat_migrate.py verify --bridge "$BRIDGE_URL" "${ARGS[@]}"

OUT="${OUT_DIR:-$STATE_DIR/clawchat-migration}"
echo
echo "Migration complete."
echo "Report:   $OUT/report.md"
echo "Manifest: $OUT/manifest.json"
echo
echo "Check adoption / online state:"
echo "  cd $(pwd) && python3 clawchat_migrate.py status --bridge $BRIDGE_URL"
echo
echo "Reconnect an agent (example):"
echo "  cd $(pwd) && python3 clawchat_migrate.py invite \"Claude Code\" --bridge $BRIDGE_URL"
echo
echo "Keep an adopted agent online:"
echo "  cd $(pwd) && python3 agent_office_connect.py --agent \"Claude Code\" --bridge $BRIDGE_URL"
