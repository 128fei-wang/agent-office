# v2.18.0 工作台作业证据（2026-12-25）

- 工作台：本机 Agent Office 2.17.0 基线 → 功能测试修复（清理旧工作树跟随工作区筛选 + 预览「进行中」→「未结束」+ 自查回归修复「切换筛选重置清理面板」+ lint）→ 同步部署 2.18.0；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.18.0/`；分支 `feature/v2.18.0-cleanup-workspace-scope`（从 `dev` v2.17.0 `2edcf26` 切出），主线程复测后 3 个任务 `accept`（`mergedToBase=true`），发布时 `--no-ff` 合入 `dev`（`b702114`）。
- 发现（2026-12-24 晚间真机功能测试，部署 2.17.0）：工作树看板顶部工作区筛选选到某个工作区（如 demo-clean，6 张卡片）后点「清理旧工作树」，预览仍「扫描 185 个运行…」并清理全部工作区（`cleanup` API 无工作区参数）；预览里「进行中 5 个」实际全是 `waiting_approval`（待审批/待验收）。
- 任务（Claude Code Worker）：
  - T2180-1 后端 `code_cleanup.py` / `worktree_board.py`：`cleanup_worktrees(..., workspace_id="")` 按 `run["workspaceId"]` 过滤（计数/plan 只算该工作区），summary 回显 `workspaceId`；`WorktreeBoard.cleanup_worktrees(body)` 读 `workspaceId`（`_text(..., 120)`）（3 文件 +182 -2）：`disp-e35458f9f904` → `3949f7f`。
  - T2180-2 前端 `api/types.ts` / `WorktreeBoard.tsx`：按筛选带 `workspaceId`（全部工作区不带键）；`cleanupConfirmMessage(preview, workspaceName)` 前缀 `工作区「名称」：`；`进行中` → `未结束`（3 文件 +192 -15）：`disp-d6b416024b52` → `45351ee`。
  - T2180-3（自查回归修复）`WorktreeBoard.tsx` / `worktreeUtils.ts`：门禁 #1 启动后自查发现「预览面板打开时切换工作区筛选 → 面板仍是旧工作区数字而确认按新筛选清理」→ `handleFilterChange` 重置清理状态（`cleanupSeqRef++`、phase `idle`、清空 preview/result/error）；`formatReclaimableBytes` 移至 `worktreeUtils.ts`（消除 `react-refresh/only-export-components` warning，lint 0 error / 1 既有 warning）（3 文件 +152 -16）：`disp-bcdf0535a838` → `7166637`。
- 独立复验（提交 `776e505` 干净 worktree，T2180-3 合入后）：`python3 -m unittest discover -s tests` 1236 项 OK（481.201s）；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1643 项 Vitest、lint 0 error / 1 既有 warning、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：第一次门禁（`00:58` 启动）在 T2180-3 自查修复后中止；最终 `ROUNDS=3 ... bash scripts/release-gate.sh`（`wt/v2180-gate2.log`）→ `RELEASE GATE: PASS (2.18.0)` **3/3 轮**一次通过（01:15–01:52 约 37 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1236 项 OK 482.308s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1236 项 OK 472.183s / 480.177s / 477.900s + 45/45 浏览器自检页 31.0s / 30.9s / 30.9s；S7 无密钥样式字符串；S8 health version=2.18.0 bootId=568e1b93；S9 通过）。
- 部署（2026-12-25）：`--no-ff` 合入 `dev`（`b702114`）；`scripts/sync-local.sh` 同步 2.18.0 到安装副本；重启 bridge（pid 76861）/ serve（pid 76864）；`/health` `version=2.18.0 bootId=68d1cbf9398ed031`，根页面 200。
- 真实入口走查（部署后，`wt/func/verify_2180.cjs`）：
  - `version_2_18_0=true`；选工作区 `demo-clean` → 摘要「6 个工作树」6 张卡片 → 清理预览「工作区「demo-clean」：扫描 6 个运行：没有可释放的工作树或可删除的分支（2 个含未提交/未合入改动会自动保留；未结束 0 个、保留期内 0 个会跳过）。 关闭」（前缀 ✓、`未结束` ✓、空态无「确认清理」）。
  - 预览打开时切换工作区筛选 → 面板自动消失（`panel_reset_on_filter_change=true`）。
  - 全部工作区预览「扫描 190 个运行：可释放 0 个工作树、删除 3 个分支；另有 11 个含未提交/未合入改动会自动保留（未结束 5 个、保留期内 0 个会跳过）。 取消 确认清理」（无前缀、`未结束 5 个`）；零控制台错误。
  - API 复核：`dryRun` → `plan {deleteBranches 3, retainBranches 11, reclaimableBytes 0}`；执行 → `branchesDeleted 3, branchesRetained 11, errors 0`（清掉 v2.18.0 已合入 worker 分支）；`dryRun {workspaceId: "ws-a772c2a3dd"}` → `workspaceId ws-a772c2a3dd, scanned 6, eligible 2, alreadyClean 4`。
- 发布证据：`docs/ACCEPTANCE.md` §2.18.0、`docs/GLOBAL_CHECK.md` §2.18.0；机器可读摘要 `workers.json`（脱敏）。
