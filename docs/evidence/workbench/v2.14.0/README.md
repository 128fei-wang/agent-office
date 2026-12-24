# v2.14.0 工作台作业证据（2026-12-24）

- 工作台：本机 Agent Office 2.13.2 基线 → 功能测试修复（工作树看板显示全部工作树 + 清理预演按只读模拟 `plan` 如实显示 + `worktree_missing` 走分支清理）→ 同步部署 2.14.0；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.14/`；分支 `feature/v2.14-worktree-board-accuracy`（从 `dev` v2.13.2 `fb0112c` 切出），主线程复测后 3 个任务 `accept`（`mergedToBase=true`），发布时 `--no-ff` 合入 `dev`（`6c688a3`）。
- 发现（2026-12-24 晚间功能测试，部署 2.13.2）：
  1. 工作树看板只显示 50 / 174 个 code run：`App.tsx` 的 `loadCards` 调 `listWorkbenchWorktrees` 未传 limit（后端默认 50），摘要写「50 个工作树 · 5 个待验收」，chip「全部 50 / 已完成 2」（125 个已完成只见 2 个）。
  2. 清理预览「可清理 5 个」→ 确认执行：`released 0 / retained 3 / branchesDeleted 0 / branchesRetained 2`。`eligible` 只按「终态 + 有本地对象」计数，未判断安全原语结果。
  3. 3 个 run 目录已缺失但状态 `worktreeState=retained`：`release_run_worktree` 返回 retained(`worktree_missing`) → cleanup 跳过 `delete_run_branch`；其中 `ao/cr-b4a57d0c77` 已合入 demo main 本可删除，永久卡在 eligible。
- 任务（Claude Code Worker，3 个任务并行）：
  - T2140-1 后端 `code_cleanup.py`：新增 `_simulate_run(store, run)`（只读：`_find_run` 取 live run + 锁内 `_inspect_worktree_locked`），dryRun 时汇总 `plan`（`inspected`/`unknown`/`releaseWorktrees`/`alreadyReleasedWorktrees`/`retainWorktrees`/`deleteBranches`/`retainBranches`/`absentBranches` + 原因计数；仅 `dry_run and inspected>0` 时出现）；执行路径 `retained` 且 reasons 仅 `["worktree_missing"]` → 计入 `alreadyReleased` 并尝试 `delete_run_branch`（2 文件 +653 -4）：`disp-0eaff3b25628` → `3557f22`。
  - T2140-2 后端 `worktree_board.py`：`list_cards` 返回 `total`（切片前总数）与 `hasMore`（早退分支 `total 0 / hasMore False`）（2 文件 +32 -2）：`disp-58b93a169a20` → `0359a74`。
  - T2140-3 前端 `WorktreeBoard.tsx` / `api/types.ts` / `App.tsx`：`limit: 200` + `loadCards` 返回 `{cards, total}`（`WorktreeCardsResult` 兼容数组）；摘要截断提示「N / total 个工作树…（仅显示前 N 个）」；清理预览按 `plan` 显示「可释放 X 个工作树、删除 Y 个分支；另有 N 个含未提交/未合入改动会自动保留」，无可操作项时空态 + 无「确认清理」；无 `plan` 回退 v2.13.2 旧文案（4 文件 +334 -21）：`disp-9444dfdd7c1f` → `2db036e`。
- 独立复验（提交 `ffadab5` 干净 worktree）：`python3 -m unittest discover -s tests` 1219 项 OK（482.278s）；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1623 项 Vitest、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.14.0)` **3/3 轮**一次通过（20:00–20:42 约 42 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1219 项 OK 477.081s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.2s；S6 三轮 1219 项 OK 472.233s / 479.133s / 478.508s + 45/45 浏览器自检页 31.0s / 31.1s / 30.9s；S7 无密钥样式字符串；S8 health version=2.14.0 bootId=be524649；S9 通过）。
- 部署（2026-12-24）：`--no-ff` 合入 `dev`（`6c688a3`）；`scripts/sync-local.sh` 同步 2.14.0 到安装副本；重启 bridge（pid 54469）/ serve（pid 54472）；`/health` `version=2.14.0 bootId=b3a73d5011901bb9`，根页面 200。
- 真实入口走查（部署后，`wt/func/verify_2140.cjs`，`AO_CLEANUP_EXECUTE=1`）：
  - 工作树看板：摘要「177 个工作树 · 5 个待验收」，chip「全部 177 待验收 5 进行中 1 失败 43 已完成 128」，卡片 177 张（此前 50 张）。
  - 清理预览：「扫描 177 个运行：可释放 0 个工作树、删除 2 个分支；另有 6 个含未提交/未合入改动会自动保留（进行中 5 个、保留期内 0 个会跳过）。」→ 确认执行 1.3s →「已释放 0 个工作树（原本已释放 8），保留 0 个；删除分支 1 个，保留分支 7 个；错误 0 个。」→ 再次预览「可释放 0 个工作树、删除 1 个分支；另有 6 个…」；零控制台错误；`full_walk.cjs` 17/17 步、0 控制台错误。
  - 走查发现 1 个残差：预览多算了 1 个可删分支——`cr-b4a57d0c77` 的目录已缺失但 Git 仍登记为 prunable（`registered=True`），`delete_run_branch` 返回 retained `worktree_present` → 由 **v2.14.1**（T2141-1 陈旧登记 prune 自愈）修复。
- 发布证据：`docs/ACCEPTANCE.md` §2.14.0、`docs/GLOBAL_CHECK.md` §2.14.0；机器可读摘要 `workers.json`（脱敏）。
