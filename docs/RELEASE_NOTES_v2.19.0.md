## Agent Office v2.19.0

**看见 AI 团队，把事做完。** 本地优先的多 Agent 编排工作台。

### 本次更新（自 v2.18.0 → v2.19.0）

- **清理预览「未结束」按状态细分**：`code_cleanup.cleanup_worktrees` summary 新增 `keptActiveByStatus`（非终态 run 按原始状态计数）；预览显示「未结束 5 个：等待审批 5」（`statusLabel` 中文映射，按数量降序、同数按 key 字典序）；无 breakdown 时保持「未结束 N 个」。
- **工作区前缀与结果**：预览/空态前缀 `工作区「X」 · `（原 `：`）；执行结果（`worktree-cleanup-result`）在 `workspaceId` 非空时带 `工作区「{name}」 · ` 前缀（按 `workspaces` 解析，缺省回退 id）。
- **验证**：`python3 -m unittest discover -s tests` 1239 项 OK；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1647 项 Vitest、lint 0 error / 1 既有 warning、20 套真实 bridge E2E）；`release-gate` 3/3 PASS；真机走查 + 全量回归 `final_sweep.sh` 全绿。证据：`docs/evidence/workbench/v2.19.0/`。
