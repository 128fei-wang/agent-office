#!/usr/bin/env bash
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Node 24 目录需优先于 ~/.local/bin 中可能存在的其他 Node 版本。
for dir in "$HOME/.local/bin" "$HOME/.local/node-v24.22.3-darwin-arm64/bin"; do
  if [ -d "$dir" ]; then
    PATH="$dir:$PATH"
  fi
done
export PATH

if ! command -v node >/dev/null 2>&1 || ! command -v pnpm >/dev/null 2>&1; then
  echo "SKIP web checks：未找到 Node.js 或 pnpm。"
  echo "未运行：typecheck、test、lint、build、mock E2E、真实 bridge E2E、真实 bridge 写操作 E2E、真实 bridge 控制面 E2E、真实 bridge 黄金流程 E2E、真实 bridge 路由/群发 E2E、真实 bridge 新功能 E2E、真实 bridge 审阅闭环 E2E、真实 bridge 多仓 Task Folder E2E、真实 bridge 工作树 E2E、真实 bridge Needs You E2E、真实 bridge 批注与交付卡 E2E、真实 bridge 外部 Agent E2E、真实 bridge 返工 E2E、真实 bridge AI 同事 E2E。"
  echo "可先安装 Node 24 + pnpm，并确保 node/pnpm 在 PATH 中。"
  exit 0
fi

echo "Node $(node --version)，pnpm $(pnpm --version)"
echo "RUN web typecheck"
pnpm --dir web typecheck
echo "OK  typecheck"
echo "RUN web test"
pnpm --dir web test
echo "OK  test"
echo "RUN web lint"
pnpm --dir web lint
echo "OK  lint"
echo "RUN web format:check"
pnpm --dir web format:check
echo "OK  format:check"
echo "RUN web build"
pnpm --dir web build
echo "OK  build"

find_browser() {
  if [ -n "${CHROME_BIN:-}" ] && [ -x "${CHROME_BIN}" ]; then
    printf '%s\n' "$CHROME_BIN"
    return 0
  fi
  local candidate
  for candidate in \
    "$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" \
    "$HOME/.local/lib/chrome-headless-shell-mac-x64/chrome-headless-shell" \
    "/Applications/Chromium.app/Contents/MacOS/Chromium" \
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "$(command -v chromium 2>/dev/null || true)" \
    "$(command -v chromium-browser 2>/dev/null || true)" \
    "$(command -v google-chrome 2>/dev/null || true)" \
    "$(command -v google-chrome-stable 2>/dev/null || true)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

BROWSER="$(find_browser || true)"
skipped=()
if [ -n "$BROWSER" ]; then
  export CHROME_BIN="$BROWSER"
  export AO_SKIP_WEB_BUILD=1
  echo "使用浏览器：$CHROME_BIN"
  echo "RUN mock E2E"
  pnpm --dir web test:e2e
  echo "OK  mock E2E"
  echo "RUN 真实 bridge E2E"
  node web/tests/e2e/real-bridge.mjs
  echo "OK  真实 bridge E2E"
  echo "RUN 真实 bridge 写操作 E2E"
  node web/tests/e2e/real-bridge-writes.mjs
  echo "OK  真实 bridge 写操作 E2E"
  echo "RUN 真实 bridge 控制面 E2E"
  node web/tests/e2e/real-bridge-controls.mjs
  echo "OK  真实 bridge 控制面 E2E"
  echo "RUN 真实 bridge 黄金流程 E2E"
  node web/tests/e2e/real-bridge-golden.mjs
  echo "OK  真实 bridge 黄金流程 E2E"
  echo "RUN 真实 bridge 路由/群发 E2E"
  node web/tests/e2e/real-bridge-routing.mjs
  echo "OK  真实 bridge 路由/群发 E2E"
  echo "RUN 真实 bridge 审阅闭环 E2E"
  node web/tests/e2e/real-bridge-review.mjs
  echo "OK  真实 bridge 审阅闭环 E2E"
  echo "RUN 真实 bridge 新功能 E2E"
  node web/tests/e2e/real-bridge-newfeatures.mjs
  echo "OK  真实 bridge 新功能 E2E"
  echo "RUN 真实 bridge 多仓 Task Folder E2E"
  node web/tests/e2e/real-bridge-multirepo.mjs
  echo "OK  真实 bridge 多仓 Task Folder E2E"
  echo "RUN 真实 bridge 协作时间线 E2E"
  node web/tests/e2e/real-bridge-timeline.mjs
  echo "OK  真实 bridge 协作时间线 E2E"
  echo "RUN 真实 bridge 生态中心 E2E"
  node web/tests/e2e/real-bridge-ecosystem.mjs
  echo "OK  真实 bridge 生态中心 E2E"
  echo "RUN 真实 bridge 主会话 E2E"
  node web/tests/e2e/real-bridge-main-session.mjs
  echo "OK  真实 bridge 主会话 E2E"
  echo "RUN 真实 bridge 快问快答 E2E"
  node web/tests/e2e/real-bridge-quick-ask.mjs
  echo "OK  真实 bridge 快问快答 E2E"
  echo "RUN 真实 bridge 工作流 E2E"
  node web/tests/e2e/real-bridge-workflows.mjs
  echo "OK  真实 bridge 工作流 E2E"
  echo "RUN 真实 bridge 竞品雷达 E2E"
  node web/tests/e2e/real-bridge-radar.mjs
  echo "OK  真实 bridge 竞品雷达 E2E"
  echo "RUN 真实 bridge 工作树 E2E"
  node web/tests/e2e/real-bridge-worktrees.mjs
  echo "OK  真实 bridge 工作树 E2E"
  echo "RUN 真实 bridge Needs You E2E"
  node web/tests/e2e/real-bridge-needs-you.mjs
  echo "OK  真实 bridge Needs You E2E"
  echo "RUN 真实 bridge 批注与交付卡 E2E"
  node web/tests/e2e/real-bridge-review-card.mjs
  echo "OK  真实 bridge 批注与交付卡 E2E"
  echo "RUN 真实 bridge 外部 Agent E2E"
  node web/tests/e2e/real-bridge-external-agent.mjs
  echo "OK  真实 bridge 外部 Agent E2E"
  echo "RUN 真实 bridge 返工 E2E"
  node web/tests/e2e/real-bridge-rework.mjs
  echo "OK  真实 bridge 返工 E2E"
  echo "RUN 真实 bridge AI 同事 E2E"
  node web/tests/e2e/real-bridge-bots.mjs
  echo "OK  真实 bridge AI 同事 E2E"
else
  skipped+=("mock E2E（未找到 Chromium/chrome-headless-shell；可设置 CHROME_BIN）")
  skipped+=("真实 bridge E2E（同上）")
  skipped+=("真实 bridge 写操作 E2E（同上）")
  skipped+=("真实 bridge 控制面 E2E（同上）")
  skipped+=("真实 bridge 黄金流程 E2E（同上）")
  skipped+=("真实 bridge 路由/群发 E2E（同上）")
  skipped+=("真实 bridge 审阅闭环 E2E（同上）")
  skipped+=("真实 bridge 新功能 E2E（同上）")
  skipped+=("真实 bridge 多仓 Task Folder E2E（同上）")
  skipped+=("真实 bridge 协作时间线 E2E（同上）")
  skipped+=("真实 bridge 生态中心 E2E（同上）")
  skipped+=("真实 bridge 主会话 E2E（同上）")
  skipped+=("真实 bridge 快问快答 E2E（同上）")
  skipped+=("真实 bridge 工作流 E2E（同上）")
  skipped+=("真实 bridge 竞品雷达 E2E（同上）")
  skipped+=("真实 bridge 工作树 E2E（同上）")
  skipped+=("真实 bridge Needs You E2E（同上）")
  skipped+=("真实 bridge 批注与交付卡 E2E（同上）")
  skipped+=("真实 bridge 外部 Agent E2E（同上）")
  skipped+=("真实 bridge 返工 E2E（同上）")
  skipped+=("真实 bridge AI 同事 E2E（同上）")
  echo "SKIP mock E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 写操作 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 控制面 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 黄金流程 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 路由/群发 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 审阅闭环 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 新功能 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 多仓 Task Folder E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 协作时间线 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 生态中心 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 主会话 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 快问快答 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 工作流 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 竞品雷达 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 工作树 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge Needs You E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 批注与交付卡 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 外部 Agent E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge 返工 E2E：未找到可执行浏览器。"
  echo "SKIP 真实 bridge AI 同事 E2E：未找到可执行浏览器。"
fi

echo
echo "Web check summary:"
echo "  OK   typecheck"
echo "  OK   test"
echo "  OK   lint"
echo "  OK   format:check"
echo "  OK   build"
if [ -n "$BROWSER" ]; then
  echo "  OK   mock E2E"
  echo "  OK   真实 bridge E2E"
  echo "  OK   真实 bridge 写操作 E2E"
  echo "  OK   真实 bridge 控制面 E2E"
  echo "  OK   真实 bridge 黄金流程 E2E"
  echo "  OK   真实 bridge 路由/群发 E2E"
  echo "  OK   真实 bridge 审阅闭环 E2E"
  echo "  OK   真实 bridge 新功能 E2E"
  echo "  OK   真实 bridge 多仓 Task Folder E2E"
  echo "  OK   真实 bridge 协作时间线 E2E"
  echo "  OK   真实 bridge 生态中心 E2E"
  echo "  OK   真实 bridge 主会话 E2E"
  echo "  OK   真实 bridge 快问快答 E2E"
  echo "  OK   真实 bridge 工作流 E2E"
  echo "  OK   真实 bridge 竞品雷达 E2E"
  echo "  OK   真实 bridge 工作树 E2E"
  echo "  OK   真实 bridge Needs You E2E"
  echo "  OK   真实 bridge 批注与交付卡 E2E"
  echo "  OK   真实 bridge 外部 Agent E2E"
  echo "  OK   真实 bridge 返工 E2E"
  echo "  OK   真实 bridge AI 同事 E2E"
else
  for item in "${skipped[@]}"; do
    echo "  SKIP $item"
  done
fi
echo "Web checks complete."
