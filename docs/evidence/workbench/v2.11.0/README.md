# v2.11.0 工作台作业证据（2026-12-24）

- 工作台：本机 Agent Office 2.10.0 基线 → 搜得更准（命令面板运行中文状态搜索、工作树搜索中文状态标签与模型）+ 1 处门禁抖动测试修复 → 同步部署 2.11.0；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.11/`；分支 `feature/v2.11-search-zh-status`（从 `dev` v2.10.0 `0110132` 切出），主线程复测后 `accept`（`mergedToBase=true`），发布时 `--no-ff` 合入 `dev`（`5b56373`）。
- 任务（Claude Code Worker，2 个前端任务并行）：
  - T2110-1 命令面板运行中文状态（`commandItems.ts` `buildRunItem` keywords 加 `statusLabel(run.status)`（status 非空时），2 文件 +66 -2）：`disp-e83cf35b77d3` → `cr-a96b07417b` → `ae0580c`。
  - T2110-2 工作树搜索扩展（`worktreeUtils.ts` `filterWorktreeCards` 字段加 `card.model` 与 `STATUS_LABELS[card.status]`，2 文件 +60 -1）：`disp-69a43ca09296` → `cr-0bb023e26b` → `a18cbe3`。
- 独立复验（提交 `ff4f977` 干净 worktree）：`python3 -m unittest discover -s tests` 1162 项 OK（473.790s）；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1602 项 Vitest、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。首次复验命中 `test_pr_watch.PrWatchAutopollTest.test_autopoll_triggers_without_manual_check_and_stops_cleanly` 抖动（1s 自动轮询间隔下第二轮 `duplicate` 轮询在状态读取前覆盖 `lastActionInfo.reason`）→ 测试改 `AO_PR_WATCH_INTERVAL` 为 60s（首次到期检查仍 ~1s 内发生，`ff4f977`，仅测试；连跑 3 次 OK）。
- 发布门禁（2 次）：第 1 次（`e8c32c6`）round 2 命中上述 `test_pr_watch` 抖动；修复后第 2 次（`6323742`）`RELEASE GATE: PASS (2.11.0)` **3/3 轮**（07:08–07:43 约 35 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 456.559s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 458.534s / 463.350s / 461.948s + 45/45 浏览器自检页 29.7s / 29.7s / 182.1s；S7 无密钥样式字符串；S8 health version=2.11.0 bootId=5e3c1712；S9 通过）。
- 部署（2026-12-24）：`--no-ff` 合入 `dev`（`5b56373`）；`scripts/sync-local.sh` 同步 2.11.0 到安装副本；重启 bridge（pid 55004）/ serve（pid 55007）；`/health` `version=2.11.0 bootId=cdd537d8fce522ab`，根页面 200。
- 真实入口走查（`wt/func/verify_2110.cjs`，零控制台错误）：页面 2.11.0；⌘K 搜「已完成」→ 24 条运行命中（均为 `run:*`），搜「失败」→ 1 条运行命中；`g w` 工作树看板搜「待验收」→「显示 5 / 50 个」且状态全为「待验收」，搜「失败」→「显示 39 / 50 个」状态全为「失败」，搜模型 `claude` → 命中 18 张卡。
- 发布证据：`docs/ACCEPTANCE.md` §2.11.0、`docs/GLOBAL_CHECK.md` §2.11.0；机器可读摘要 `workers.json`（脱敏）。
