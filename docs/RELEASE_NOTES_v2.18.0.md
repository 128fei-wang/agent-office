## Agent Office v2.18.0

**看见 AI 团队，把事做完。** 本地优先的多 Agent 编排工作台：协调者拆解与验收、Worker 在隔离 worktree 中执行真实改动，支持审批、队列、重试/Handoff、审阅合入、外部 Agent 协作（公网隧道 + A2A）与 AI 同事。

### 本次更新（自 v2.13.1 → v2.18.0）

- **工作树看板加载全部工作树（v2.14.0）**：`limit: 200` + 后端 `total`/`hasMore`；截断时摘要显示「N / total 个工作树…（仅显示前 N 个）」；状态筛选 chips 统计全部已加载卡片（本机 174 个 run 全部可见，此前只显示 50 个）。
- **清理预演如实（v2.14.0 / v2.15.0）**：dryRun 对每个候选 run 做只读模拟（`_simulate_run`）返回 `plan`；预览显示「可释放 X 个工作树（约 Y MB）、删除 Z 个分支；另有 N 个含未提交/未合入改动会自动保留」，无真正可操作项时空态且不出现「确认清理」；`_directory_size` 估算可释放字节（B/KB/MB/GB/TB）。
- **陈旧 worktree 登记自愈（v2.14.1）**：目录已缺失但 Git 仍登记为 prunable 时 `release_run_worktree` 先 `git worktree remove`（失败回退 `git worktree prune`）再重新 inspect；`worktree_missing` 仅在仍登记时保留 → 已合入分支可正常删除、预览与执行一致。
- **Diff 行号槽修复（v2.15.0）**：`--ao-diff-num-width` 按文件最大行号位数自适应（3.2ch / 4.2ch / 5.2ch）+ `white-space: nowrap`，修复 1000 行以上文件行号逐位竖排、行高被撑到 4 倍。
- **默认基准 = 仓库当前 HEAD（v2.16.0）**：新建 code run 无显式 `baseBranch` 时以仓库当前分支 HEAD 建 worktree（不再用工作区创建时的旧快照 `workspace.base`，修复 setup `pnpm --dir web install` 失败）；「派 Worker」Base 分支提示同步为「留空使用仓库当前分支，如 dev」。
- **提示中文化 + 命令面板（v2.17.0）**：「查看改动」失败提示改用 `codeRunErrorMessage`（`worktree_missing` → 工作区已不存在，无法执行 Git 操作）；命令面板新增「清除最近使用命令」（清空 `localStorage['agent-office.palette.recent.v1']`）。
- **清理跟随工作区筛选 + 文案（v2.18.0）**：`POST /extensions/workbench/cleanup` 支持可选 `workspaceId`；看板选了工作区时清理只扫该工作区并在预览前缀「工作区「名称」：」；预览打开时切换筛选自动重置面板；「进行中 N 个」改为「未结束 N 个」；`formatReclaimableBytes` 移至 `worktreeUtils.ts`（消除 lint warning）。

### 质量与验证

- 每版独立复验：`python3 -m unittest discover -s tests` **1236 项 OK**；`bash scripts/check-web.sh` 全绿（**131 个测试文件 / 1643 项 Vitest**、lint 0 error / 1 既有 warning、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 bash scripts/release-gate.sh` → 每版 `RELEASE GATE: PASS (<version>)` 3/3 轮（S1–S9）。
- 证据：`docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md`、`docs/evidence/workbench/<version>/`、`CHANGELOG.md`；每个 tag（v2.14.0 … v2.18.0）均已推送。

### 已知边界

- 早期开源原型，不是生产级可观测平台或硬化沙箱；本地优先，公网访问依赖隧道（cloudflared / localhost.run）。
- 清理按工作区筛选依赖 `run.workspaceId` 精确匹配；未合入的 `ao/cr-*` 分支按设计保留。
- 工作树体积估算为逐文件遍历（无上限）；worker worktree 完成后默认自动释放，体积提示主要在 `autoReleasePolicy=retain` / 释放失败 / 旧 run 时出现。
