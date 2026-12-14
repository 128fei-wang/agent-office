#!/usr/bin/env bash
# S1–S9 release gate. Run by the developer, not by the user.
set -eu
cd "$(dirname "$0")/.."

ROUNDS=${ROUNDS:-3}
CHROME=${CHROME_BIN:-}
if [ -z "$CHROME" ]; then
  for candidate in \
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
    "/Applications/Chromium.app/Contents/MacOS/Chromium" \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; do
    if [ -x "$candidate" ]; then CHROME="$candidate"; break; fi
  done
fi
export CHROME_BIN="$CHROME"

echo "== S1 边界 / 文件完整性 =="
bash scripts/check.sh

echo "== S2–S4 功能、测试、评估 =="
python3 -m unittest discover -s tests

echo "== S2 最小可用路径（隔离 bridge） =="
bash scripts/basic-functional-check.sh

echo "== S5 安装包路径 =="
INSTALL=$(mktemp -d "${TMPDIR:-/tmp}/agent-office-install.XXXXXX")
scripts/sync-local.sh "$INSTALL" >/dev/null
(cd "$INSTALL" && bash scripts/basic-functional-check.sh)
rm -rf "$INSTALL"
echo "PASS  install copy boots and passes the basic flow"

echo "== S6 迭代 / 全量回归 =="
ROUNDS="$ROUNDS" JOBS=2 bash scripts/deep-check.sh

echo "== S7 安全边界 =="
python3 - <<'PY'
import subprocess
bad = subprocess.run(
    ["git", "grep", "-nEI", r"nvapi-|sk-[A-Za-z0-9]{16,}|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY",
     "--", ".", ":!docs", ":!README.md", ":!CHANGELOG.md",
     ":!scripts/release-gate.sh"],
    text=True, capture_output=True)
if bad.stdout.strip():
    raise SystemExit("secret-like string in tracked source:\n" + bad.stdout[:2000])
print("PASS  no secret-like strings in tracked source")
PY

echo "== S8 健康 / 可观测 =="
python3 - <<'PY'
import json, tempfile, subprocess, time, urllib.request
from pathlib import Path
state = Path(tempfile.mkdtemp(prefix="ao-gate-health-"))
proc = subprocess.Popen(["python3", "bridge.py", "--port", "8799"],
                        env={**__import__("os").environ, "BRIDGE_STATE_DIR": str(state)},
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(100):
        try:
            with urllib.request.urlopen("http://127.0.0.1:8799/health", timeout=0.5) as r:
                data = json.load(r)
            break
        except Exception:
            time.sleep(0.1)
    else:
        raise SystemExit("bridge health did not become ready")
    assert data.get("ok") is True and data.get("version")
    assert data.get("bootId")
    print("PASS  health ok version=%s bootId=%s" % (data["version"], data["bootId"][:8]))
finally:
    proc.terminate()
    try:
        proc.wait(timeout=3)
    except subprocess.TimeoutExpired:
        proc.kill()
PY

echo "== S9 交付验收 =="
echo "PASS  S1 边界、S2 最小可用、S3 架构/数据契约、S4 测试评估、"
echo "PASS  S5 安装部署、S6 迭代回归、S7 安全、S8 健康、S9 交付"
echo "RELEASE GATE: PASS ($(cat VERSION))"
