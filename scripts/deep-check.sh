#!/usr/bin/env bash
# Full, repeatable product check: every Python test and every self-check page,
# repeated N times against a clean isolated bridge state. Does not touch
# ~/.agent-office, real missions, providers or uploads.
set -eu
cd "$(dirname "$0")/.."

ROUNDS=${ROUNDS:-3}
JOBS=${JOBS:-2}
# 8788 keeps the full check off the installed bridge's 8787, so the user's app
# can keep running. serve.py injects this URL into the test pages.
BRIDGE_PORT=${BRIDGE_PORT:-8788}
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
  echo "FULL CHECK requires Chromium/Chrome. Set CHROME_BIN." >&2
  exit 1
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/agent-office-deep.XXXXXX")
STATE="$TMP/state"
LOGS="$TMP/logs"
mkdir -p "$STATE" "$LOGS"
BRIDGE_PID=""
APP_PID=""

port_busy() {
  python3 - "$1" <<'PY' >/dev/null 2>&1
import socket, sys
s = socket.socket()
s.settimeout(0.4)
try:
    s.connect(("127.0.0.1", int(sys.argv[1])))
    sys.exit(0)
except OSError:
    sys.exit(1)
finally:
    s.close()
PY
}

stop_services() {
  if [ -n "$APP_PID" ]; then kill "$APP_PID" 2>/dev/null || true; fi
  if [ -n "$BRIDGE_PID" ]; then kill "$BRIDGE_PID" 2>/dev/null || true; fi
  APP_PID=""
  BRIDGE_PID=""
  sleep 0.4
}

start_services() {
  rm -rf "$STATE"
  mkdir -p "$STATE"
  if port_busy "$BRIDGE_PORT" || port_busy "$APP_PORT"; then
    echo "Ports $BRIDGE_PORT/$APP_PORT are already in use. Stop the app or set BRIDGE_PORT/APP_PORT." >&2
    exit 1
  fi
  BRIDGE_STATE_DIR="$STATE" python3 bridge.py --port "$BRIDGE_PORT" \
    >"$LOGS/bridge-$1.log" 2>&1 &
  BRIDGE_PID=$!
  BRIDGE_STATE_DIR="$STATE" AGENT_OFFICE_DEV=1 \
    AGENT_OFFICE_BRIDGE_URL="http://127.0.0.1:$BRIDGE_PORT" \
    python3 serve.py "$APP_PORT" >"$LOGS/serve-$1.log" 2>&1 &
  APP_PID=$!
  python3 - "$BRIDGE_PORT" "$APP_PORT" <<'PY'
import sys, time, urllib.request
bridge, app = sys.argv[1], sys.argv[2]
deadline = time.time() + 20
while time.time() < deadline:
    try:
        with urllib.request.urlopen("http://127.0.0.1:" + bridge + "/health", timeout=0.5) as r:
            bridge_ok = r.status == 200
    except Exception:
        bridge_ok = False
    try:
        with urllib.request.urlopen("http://127.0.0.1:" + app + "/dev-check.html", timeout=0.5) as r:
            app_ok = r.status == 200
    except Exception:
        app_ok = False
    if bridge_ok and app_ok:
        sys.exit(0)
    time.sleep(0.2)
sys.exit(1)
PY
}

cleanup() {
  stop_services
}
trap cleanup EXIT INT TERM

echo "AGENT OFFICE FULL CHECK"
echo "root: $(pwd)"
echo "rounds: $ROUNDS · jobs: $JOBS · chrome: $CHROME"
echo "state: $STATE (temporary; real ~/.agent-office is untouched)"
echo

bash scripts/check.sh >"$LOGS/check.log" 2>&1
echo "PASS  repository and syntax checks"

for round in $(seq 1 "$ROUNDS"); do
  start_services "$round"
  echo "== round $round/$ROUNDS =="

  if python3 -m unittest discover -s tests >"$LOGS/python-$round.log" 2>&1; then
    tail -3 "$LOGS/python-$round.log" | sed 's/^/      /'
    echo "PASS  python suite (round $round)"
  else
    tail -40 "$LOGS/python-$round.log" | sed 's/^/      /'
    echo "FAIL  python suite (round $round)" >&2
    exit 1
  fi

  if python3 scripts/browser_suite.py --chrome "$CHROME" \
      --base-url "http://127.0.0.1:$APP_PORT" --jobs "$JOBS" \
      >"$LOGS/browser-$round.log" 2>&1; then
    tail -3 "$LOGS/browser-$round.log" | sed 's/^/      /'
    echo "PASS  browser suite (round $round)"
  else
    tail -60 "$LOGS/browser-$round.log" | sed 's/^/      /'
    echo "FAIL  browser suite (round $round)" >&2
    exit 1
  fi
  stop_services
done

echo
echo "FULL CHECK: $ROUNDS/$ROUNDS rounds passed · logs: $LOGS"
