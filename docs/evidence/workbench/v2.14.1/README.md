# v2.14.1 工作台作业证据（2026-12-24）

- 工作台：本机 Agent Office 2.14.0 基线 → 真机复测发现「预览可删 2 个分支 → 执行只删 1 个（`cr-b4a57d0c77` 目录缺失但仍登记为 prunable，被 `worktree_present` 保留）」→ 陈旧 worktree 登记自愈修复 → 同步部署 2.14.1；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.14.1/`；分支 `feature/v2.14.1-stale-worktree-prune`（从 `dev` v2.14.0 `6c688a3` 切出），主线程复测后 `accept`（`mergedToBase=true`），发布时 `--no-ff` 合入 `dev`（`35ff0e2`；`docs/GLOBAL_CHECK.md` 追加段冲突人工合并保留 2.14.0 + 2.14.1 两节）。
- 任务（Claude Code Worker，1 个任务）：
  - T2141-1 后端 `code_workspace.py`：`release_run_worktree` 在 `exists=False` 且 `registered=True`（非 folder 项目、repo 可用）时先 `git worktree remove <path>`（失败回退 `git worktree prune`）并重新 `_inspect_worktree_locked(run)`，再走原有 reasons 判断 → 走既有「已释放（already）」分支；`_inspect_worktree_locked` 的 `worktree_missing` 保留条件改为 `not exists and not already_released and registered`。新 `tests/test_stale_worktree_cleanup.py`（真实临时 git 仓库 + `CodeWorkspaceStore`，3 项：prunable 缺失 → 释放并删已合入分支 / 未注册缺失 → 标记已释放 / 未合入分支保留 `unmerged_commits` 且登记已清）（2 文件 +237 -1）：`disp-d311a08e98f1` → `d3566be`。
- 独立复验（提交 `581e055` 干净 worktree）：`python3 -m unittest discover -s tests` 1222 项 OK（482.099s）；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1623 项 Vitest、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.14.1)` **3/3 轮**一次通过（21:02–21:42 约 40 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1222 项 OK 474.871s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1222 项 OK 472.362s / 474.994s / 474.990s + 45/45 浏览器自检页 31.4s / 31.0s / 31.0s；S7 无密钥样式字符串；S8 health version=2.14.1 bootId=100052fa；S9 通过）。
- 部署（2026-12-24）：`--no-ff` 合入 `dev`（`35ff0e2`）；`scripts/sync-local.sh` 同步 2.14.1 到安装副本；重启 bridge（pid 55575）/ serve（pid 55578）；`/health` `version=2.14.1 bootId=9bb6f34f21b0856d`，根页面 200。
- 真实入口走查（部署后，`wt/func/verify_2140.cjs`，`AO_CLEANUP_EXECUTE=1`）：
  - 工作树看板：摘要「178 个工作树 · 5 个待验收」，chip「全部 178 待验收 5 进行中 1 失败 43 已完成 129」，卡片 178 张。
  - `dryRun` API：`eligible 8, keptActive 5, alreadyClean 165`，`plan {releaseWorktrees 0, alreadyReleasedWorktrees 8, deleteBranches 2, retainBranches 6, retainBranchReasons {unmerged_commits: 6}}`。
  - UI 预览：「扫描 178 个运行：可释放 0 个工作树、删除 2 个分支；另有 6 个含未提交/未合入改动会自动保留（进行中 5 个、保留期内 0 个会跳过）。」→ 确认执行 1.8s →「已释放 0 个工作树（原本已释放 8），保留 0 个；删除分支 2 个，保留分支 6 个；错误 0 个。」（**与预览一致**；`ao/cr-b4a57d0c77` 分支已删，demo 仓 `git worktree list` 不再列出其 prunable 项）→ 再次预览「扫描 178 个运行：没有可释放的工作树或可删除的分支（6 个含未提交/未合入改动会自动保留；进行中 5 个、保留期内 0 个会跳过）。」、无「确认清理」按钮、按钮文案「关闭」；零控制台错误。
  - 剩余：6 个未合入的 `ao/cr-*` 分支（按设计保留，`unmerged_commits`）；`cr-5d31ec89ab`（waiting_approval 活跃 run）跳过。
- 发布证据：`docs/ACCEPTANCE.md` §2.14.1、`docs/GLOBAL_CHECK.md` §2.14.1；机器可读摘要 `workers.json`（脱敏）。
