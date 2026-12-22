# v1.94.0 工作台作业证据（2026-12-22）

- 工作台：本机 Agent Office 1.93.0 基线（已部署）→ 开发 v1.94.0 → 同步部署 1.94.0（`/health` `version=1.94.0 bootId=9eca299f29b42a72`）；开发主会话 `ags-6aca9e97759b`（workspace `ws-e056068fea` = agent-office 仓库）。
- 作业方式：主线程 `scripts/workbench_dev.py dispatch` 从任务单 `docs/workbench/tasks/v1.94/` 派工；Worker 由工作台在独立 worktree 启动（真实 Claude Code CLI）；验收后合入 `feature/v1.94-worktree-board`。
- 任务：
  - T94-0 狗粮修复（orca.yaml setup 继承 + allowEmptyDiff）：`disp-8bf27a32614c` → `cr-2fae9a3b9d` → merge `046852f`。
  - T94-1 工作树聚合与竞速后端：`disp-2a95a95c3d2c` → `cr-eceec5ca90` → merge `dc87ed4`。
  - T94-2 工作树看板前端：`disp-ec0d5d114e2b` → `cr-ef69249437` → merge `b528a49`。
  - T94-3 竞速启动器前端：`disp-9c64423a34ae` → `cr-16e771f83d` → fast-forward `a3c06af`。
  - T94-4 接线 + 真实 bridge E2E：`disp-d98d98da11fd` 完成全部 14 个文件改动但触发 2400s Worker 超时（`failed: timeout`），主线程在 Worker worktree 复跑验收命令（Python 7+44 项、typecheck/lint/format、Vitest 112 文件/1210 项、build、真实 bridge E2E）通过后收口提交 `ec1c41d` 并合入 `54a224f`。后续重试（`t94_4_attempts`）有一次因 `orca.yaml` setup hook `pnpm: command not found` 启动失败（DOGFOOD_LOG P1，v1.95 修复 `local_agents.path_env`）。
- 验收时主仓库工作树被并行主会话占用，`accept` 返回 `mergedToBase=false`（409 `worktree_dirty`），主线程降级用干净临时 worktree `git merge --no-ff` 手动合入（见 `docs/DOGFOOD_LOG.md`）。
- v1.94.0 同时合入 v1.93 修复：Bash 工具级 allow 规则（权限审批）、Trace Viewer 时间线 + Worker 活动步骤、主会话流式输出（`assistant_delta`）、Worker 实时动态（stream-json 日志）。
- 发布证据：`docs/ACCEPTANCE.md` §1.94.0、`docs/GLOBAL_CHECK.md` §1.94.0、`docs/WORKTREE_BOARD.md`；机器可读摘要 `workers.json`（脱敏：无 token/密钥）。
