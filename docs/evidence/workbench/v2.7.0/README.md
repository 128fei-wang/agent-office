# v2.7.0 工作台作业证据（2026-12-24）

- 工作台：本机 Agent Office 2.6.0 基线 → 顺手延续 4（工作树看板键盘导航 j/k、AI 同事筛选记忆）→ 同步部署 2.7.0；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.7/`；分支 `feature/v2.7-keyboard-memory`（从 `dev` v2.6.0 `1a9c940` 切出），主线程复测后 `accept`（`mergedToBase=true`），发布时 `--no-ff` 合入 `dev`（`4ffc093`）。
- 任务（Claude Code Worker，2 个前端任务并行）：
  - T270-1 工作树看板键盘导航（`WorktreeBoard.tsx` `handleBoardKeyDown` + `boardRef`、8 条键盘用例，2 文件 +325 -4）：`disp-517fdf8300da` → `cr-08c414a97b` → `33079de`。**主线程补丁 `0c05943`**：弹层打开时初始焦点在工作区下拉 `<select>`（`isEditableTarget(select)` 为 true），worker 版会吞掉 `j`/`k`；改为 select 上放行 `j`/`k`（方向键/Home/End 仍归 select），并补 2 条测试（worktrees 156 项）。
  - T270-2 AI 同事筛选记忆（`botsUtils.ts` 存储常量与 4 个纯函数、`BotsBoard.tsx` 打开恢复/写回，4 文件 +378 -3）：`disp-204cd7f9430e` → `cr-9e43a96765` → `ac1c4c9`。
- 独立复验（提交 `e94a720` 干净 worktree）：`python3 -m unittest discover -s tests` 1162 项 OK（463.333s）；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1583 项 Vitest、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.7.0)` **3/3 轮**一次通过（03:13–03:47 约 34 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 457.961s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 454.568s / 454.981s / 454.698s + 45/45 浏览器自检页 76.7s / 29.3s / 29.4s；S7 无密钥样式字符串；S8 health version=2.7.0 bootId=e61331cb；S9 通过）。
- 部署（2026-12-24）：`--no-ff` 合入 `dev`（`4ffc093`）；`scripts/sync-local.sh` 同步 2.7.0 到安装副本；重启 bridge（pid 64273）/ serve（pid 64276）；`/health` `version=2.7.0 bootId=65916c62662bde6e`，根页面 200。
- 真实入口走查（`wt/func/verify_270.cjs`，零控制台错误）：`g w` 打开工作树看板（50 张卡，初始 `activeElement=worktree-workspace-filter`）→ `j` 焦点落到 `worktree-card-open-cr-9e43a96765`、再 `j` 下一张、`k` 回上一张、`End` 末张、`Home` 首张；在 `worktree-search` 输入 `j` 焦点留在输入框且值为 `j`；AI 同事视图输入 `review` + 点「启用中」→ 存储 `{"query":"review","status":"enabled"}`（计数「共 1 位 · 启用 1 · 停用 0」）→ 关闭 → 刷新 → 重开 AI 同事 → 搜索框 `review`、`启用中` `aria-pressed=true`、计数一致。
- 发布证据：`docs/ACCEPTANCE.md` §2.7.0、`docs/GLOBAL_CHECK.md` §2.7.0；机器可读摘要 `workers.json`（脱敏）。
