# v2.19.0 工作台作业证据（2026-12-25）

- 工作台：本机 Agent Office 2.18.0 基线 → v2.18.0 尚未完成项打磨（清理预览「未结束」按状态细分 + 执行结果带工作区名 + 前缀分隔符 ` · `）→ 同步部署 2.19.0；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.19.0/`；分支 `feature/v2.19.0-cleanup-status-breakdown`（从 `dev` v2.18.0 `ade4a86` 切出），主线程复测后 2 个任务 `accept`（`mergedToBase=true`），发布时 `--no-ff` 合入 `dev`（`bf4cc6b`）。
- 任务（Claude Code Worker，2 个任务并行）：
  - T2190-1 后端 `code_cleanup.py`：`keptActiveByStatus` 计数（非终态 run 按 `status or "unknown"` 计数，main loop 内 `_bump`），summary 新增 `"keptActiveByStatus"`；测试 3 项（计数 / 全终态空 / workspace 过滤）（2 文件 +57 -0）：`disp-81af325ab5bb` → `5f97b7e`。
  - T2190-2 前端 `api/types.ts` / `WorktreeBoard.tsx` / `WorktreeBoard.test.tsx`：`cleanupActiveSummary(preview)` → `未结束 N 个：等待审批 5`（`statusLabel`，按数量降序、同数按 key）；前缀 `工作区「X」 · `（原 `：`）；结果 `cleanupResultWorkspaceName` → `工作区「{name}」 · 已释放 …`（无 `workspaceId` 不变）（3 文件 +154 -10）：`disp-86bd62914b57` → `55c8bb1`。
- 独立复验（提交 `5394e52` 干净 worktree）：`python3 -m unittest discover -s tests` 1239 项 OK（485.238s）；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1647 项 Vitest、lint 0 error / 1 既有 warning、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 ... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.19.0)` **3/3 轮**一次通过（02:15–02:56 约 41 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1239 项 OK 472.409s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1239 项 OK 481.318s / 476.603s / 480.082s + 45/45 浏览器自检页 30.9s / 31.0s / 30.9s；S7 无密钥样式字符串；S8 health version=2.19.0 bootId=460a2eed；S9 通过）。
- 部署（2026-12-25）：`--no-ff` 合入 `dev`（`bf4cc6b`）；`scripts/sync-local.sh` 同步 2.19.0 到安装副本；重启 bridge（pid 78436）/ serve（pid 78439）；`/health` `version=2.19.0 bootId=67927696322c2a99`，根页面 200。
- 真实入口走查（部署后）：
  - `wt/func/verify_2190.cjs`：`version_2_19_0=true`；全部工作区预览「扫描 192 个运行：可释放 1 个工作树（约 172 MB）、删除 1 个分支；另有 12 个含未提交/未合入改动会自动保留（未结束 5 个：等待审批 5、保留期内 0 个会跳过）。 取消 确认清理」（`all_has_breakdown=true`）；`demo-clean` 筛选预览「工作区「demo-clean」 · 扫描 6 个运行：没有可释放的工作树或可删除的分支（2 个含未提交/未合入改动会自动保留；未结束 0 个、保留期内 0 个会跳过）。 关闭」（`scoped_prefix_dot=true`）；零控制台错误。
  - 工作区 `agent-office` 筛选下 UI 执行清理：预览「工作区「agent-office」 · 扫描 180 个运行：可释放 1 个工作树（约 172 MB）、删除 1 个分支；另有 9 个含未提交/未合入改动会自动保留（未结束 4 个：等待审批 4、保留期内 0 个会跳过）。」→ 确认执行 2.3s → 结果「工作区「agent-office」 · 已释放 1 个工作树（原本已释放 9），保留 0 个；删除分支 1 个，保留分支 9 个；错误 0 个。」（结果工作区前缀 ✓）零控制台错误。
  - API dryRun（all）：`keptActiveByStatus {waiting_approval: 5}`；`workspaceId=ws-e056068fea` → `scanned 180, keptActive 4, keptActiveByStatus {waiting_approval: 4}, plan {releaseWorktrees 1, deleteBranches 1, retainBranches 9, reclaimableBytes 180115830}`。
- 发布证据：`docs/ACCEPTANCE.md` §2.19.0、`docs/GLOBAL_CHECK.md` §2.19.0；机器可读摘要 `workers.json`（脱敏）。
