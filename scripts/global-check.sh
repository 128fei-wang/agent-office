#!/usr/bin/env bash
# Agent Office 全局功能测试入口。
#
# 目标：任何 agent / CI 在仓库根目录执行这一条命令，就能验证：
#   1. Python 语法与仓库必需文件
#   2. 全部单元/集成测试（mission store、bridge、工作流、交付、验证、更新器）
#   3. 前端 JS 语法（有 Node 时）
#   4. 真实浏览器自检（有 Chromium/Chrome 时；含星环 E2E）
#
# 用法：
#   bash scripts/global-check.sh
#   bash scripts/global-check.sh --no-browser
#   REQUIRE_BROWSER=1 bash scripts/global-check.sh
#
# 退出码：0 = 全部通过（跳过项会明确打印），1 = 至少一项失败。
set -uo pipefail

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$ROOT"

PASS=0
FAIL=0
SKIP=0
STARTED=$(date +%s)
LOG_DIR=${TMPDIR:-/tmp}/agent-office-global-check
mkdir -p "$LOG_DIR"

run_step() {
  local name="$1"; shift
  echo ""
  echo "== $name =="
  local log="$LOG_DIR/$(echo "$name" | tr ' /' '__').log"
  if "$@" >"$log" 2>&1; then
    echo "PASS  $name"
    PASS=$((PASS + 1))
    tail -n 2 "$log" | sed 's/^/      /'
  else
    echo "FAIL  $name"
    FAIL=$((FAIL + 1))
    echo "      log: $log"
    tail -n 60 "$log" | sed 's/^/      /'
  fi
}

skip_step() {
  echo ""
  echo "SKIP  $1"
  SKIP=$((SKIP + 1))
}

NO_BROWSER=0
for arg in "$@"; do
  case "$arg" in
    --no-browser) NO_BROWSER=1 ;;
    -h|--help)
      sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

echo "AGENT OFFICE GLOBAL CHECK"
echo "root: $ROOT"
echo "python: $(python3 -V 2>&1 || echo missing)"
echo "time: $(date '+%Y-%m-%d %H:%M:%S')"

if ! command -v python3 >/dev/null 2>&1; then
  echo "FAIL  python3 not found" >&2
  exit 2
fi

run_step "repository and syntax checks" bash scripts/check.sh

# Full suite is intentionally run serially: bridge tests bind ports and use
# temporary state files; parallelizing them hides real ordering bugs.
run_step "python unit and integration tests" python3 -m unittest discover -s tests

NODE=""
if command -v node >/dev/null 2>&1; then
  NODE=$(command -v node)
elif [ -x "$HOME/.local/bin/node" ]; then
  # User-local installs (no Homebrew/sudo) are common on this machine.
  NODE="$HOME/.local/bin/node"
  export PATH="$HOME/.local/bin:$PATH"
fi
if [ -n "$NODE" ]; then
  js_fail=0
  for f in src/*.js; do
    if ! "$NODE" --check "$f" >/dev/null 2>&1; then
      echo "FAIL js syntax: $f" >&2
      js_fail=1
    fi
  done
  if [ "$js_fail" -eq 0 ]; then
    echo ""
    echo "PASS  javascript syntax (src/*.js, $($NODE --version))"
    PASS=$((PASS + 1))
  else
    echo ""
    echo "FAIL  javascript syntax (src/*.js)"
    FAIL=$((FAIL + 1))
  fi
else
  skip_step "javascript syntax (Node.js not installed; browser test still covers runtime)"
fi

CHROME=""
for candidate in \
  "${CHROME_BIN:-}" \
  "/Applications/AgentOffice.app/Contents/MacOS/chromium-bin" \
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  "/Applications/Chromium.app/Contents/MacOS/Chromium" \
  "$(command -v google-chrome 2>/dev/null || true)" \
  "$(command -v chromium 2>/dev/null || true)" \
  "$(command -v chromium-browser 2>/dev/null || true)"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then CHROME="$candidate"; break; fi
done

if [ "$NO_BROWSER" -eq 1 ]; then
  skip_step "browser self-test (--no-browser)"
elif [ -z "$CHROME" ]; then
  if [ "${REQUIRE_BROWSER:-0}" = "1" ]; then
    echo ""
    echo "FAIL  browser self-test (Chromium/Chrome not found and REQUIRE_BROWSER=1)"
    FAIL=$((FAIL + 1))
  else
    skip_step "browser self-test (Chromium/Chrome not found; set CHROME_BIN or REQUIRE_BROWSER=1)"
  fi
else
  run_step "browser self-test (smoke + starring.html)" \
    python3 scripts/browser_suite.py --chrome "$CHROME" --smoke --jobs 2
fi

# The delivery package and generated test harness are covered by the unit
# suite. This extra check catches accidental syntax breakage in the entrypoint
# scripts themselves.
run_step "shell entrypoints" bash -c 'for f in start.sh update.sh migrate-clawchat.sh scripts/global-check.sh scripts/deep-check.sh scripts/sync-local.sh; do bash -n "$f" || exit 1; done'

ELAPSED=$(( $(date +%s) - STARTED ))
echo ""
echo "------------------------------------------------------------"
echo "GLOBAL CHECK: $PASS passed, $FAIL failed, $SKIP skipped · ${ELAPSED}s"
echo "logs: $LOG_DIR"
echo "------------------------------------------------------------"
if [ "$FAIL" -ne 0 ]; then
  exit 1
fi
echo "RESULT: PASS"
