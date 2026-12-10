#!/usr/bin/env bash
# Basic user-facing functional check.
#
# This is deliberately smaller than deep-check.sh: it exercises the paths a
# user touches first (Workbench, real group chat, customization, team
# confirmation) against an isolated bridge. Real ~/.agent-office state is not
# touched.
set -eu
cd "$(dirname "$0")/.."

BRIDGE_PORT=${BRIDGE_PORT:-8798}
APP_PORT=${APP_PORT:-5174}
CHROME=${CHROME_BIN:-}
if [ -z "$CHROME" ]; then
  for candidate in \
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
    "/Applications/Chromium.app/Contents/MacOS/Chromium" \
    "/Applications/AgentOffice.app/Contents/MacOS/chromium-bin" \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "$(command -v chromium 2>/dev/null || true)" \
    "$(command -v google-chrome 2>/dev/null || true)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then CHROME="$candidate"; break; fi
  done
fi
if [ -z "$CHROME" ]; then
  echo "BASIC FUNCTIONAL CHECK requires Chromium/Chrome. Set CHROME_BIN." >&2
  exit 1
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/agent-office-basic.XXXXXX")
STATE="$TMP/state"
mkdir -p "$STATE"
BRIDGE_PID=""
APP_PID=""
cleanup() {
  [ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null || true
  [ -n "$BRIDGE_PID" ] && kill "$BRIDGE_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

port_busy() {
  python3 - "$1" <<'PY' >/dev/null 2>&1
import socket, sys
s = socket.socket(); s.settimeout(0.4)
try:
    s.connect(("127.0.0.1", int(sys.argv[1]))); sys.exit(0)
except OSError:
    sys.exit(1)
finally:
    s.close()
PY
}

if port_busy "$BRIDGE_PORT" || port_busy "$APP_PORT"; then
  echo "Ports $BRIDGE_PORT/$APP_PORT are in use. Set BRIDGE_PORT/APP_PORT." >&2
  exit 1
fi

BRIDGE_STATE_DIR="$STATE" python3 bridge.py --port "$BRIDGE_PORT" \
  >"$TMP/bridge.log" 2>&1 &
BRIDGE_PID=$!
BRIDGE_STATE_DIR="$STATE" AGENT_OFFICE_DEV=1 \
  AGENT_OFFICE_BRIDGE_URL="http://127.0.0.1:$BRIDGE_PORT" \
  python3 serve.py "$APP_PORT" >"$TMP/serve.log" 2>&1 &
APP_PID=$!

python3 - "$BRIDGE_PORT" "$APP_PORT" <<'PY'
import sys, time, urllib.request
bridge, app = sys.argv[1], sys.argv[2]
deadline = time.time() + 20
while time.time() < deadline:
    try:
        with urllib.request.urlopen("http://127.0.0.1:%s/health" % bridge, timeout=0.5) as r:
            bridge_ok = r.status == 200
    except Exception:
        bridge_ok = False
    try:
        with urllib.request.urlopen("http://127.0.0.1:%s/workbench.html" % app, timeout=0.5) as r:
            app_ok = r.status == 200
    except Exception:
        app_ok = False
    if bridge_ok and app_ok:
        sys.exit(0)
    time.sleep(0.2)
sys.exit(1)
PY

echo "AGENT OFFICE BASIC FUNCTIONAL CHECK"
echo "root: $(pwd)"
echo "state: $STATE (temporary; real ~/.agent-office untouched)"
echo

python3 scripts/browser_suite.py --chrome "$CHROME" --base-url "http://127.0.0.1:$APP_PORT" \
  --pages dev-workbench.html,dev-merge-e2e.html,dev-team.html

python3 - "$BRIDGE_PORT" "$STATE" <<'PY'
import json, sys, urllib.request
port, state = sys.argv[1], sys.argv[2]
base = "http://127.0.0.1:%s" % port
with urllib.request.urlopen(base + "/health", timeout=5) as r:
    health = json.load(r)
assert health.get("ok") is True, health
assert health.get("version"), health
print("PASS  health version=%s agents=%s missions=%s" % (
    health.get("version"), health.get("agents"), health.get("missions")))

from pathlib import Path
token = (Path(state) / "browser-session.token").read_text().strip()
def get(path, auth):
    headers = {"Origin": "http://127.0.0.1:5173"}
    if auth:
        headers["X-Agent-Office-Session"] = token
    req = urllib.request.Request(base + path, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status
    except urllib.error.HTTPError as exc:
        return exc.code
for path in ("/people", "/bindings", "/handoffs"):
    assert get(path, True) == 200, (path, get(path, True))
    assert get(path, False) == 401, (path, get(path, False))
print("PASS  people/handoff reads require a browser session")
PY

echo
echo "BASIC FUNCTIONAL CHECK: PASS"
echo "logs: $TMP"
