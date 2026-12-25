## Agent Office v2.20.0

**看见 AI 团队，把事做完。** 本地优先的多 Agent 编排工作台。

### 本次更新（自 v2.19.0 → v2.20.0）

- **命令面板命令优先**：查询同时命中命令与运行时，`filterCommandItems` 按排序分（精确 0 / 前缀 1 / 包含 2 / 全 token 命中 label 3 / 仅 keyword 4 / 运行 5）稳定排序后再按 50 条上限截断——输入 `T` 不再把「多仓 Task Folder」挤出，`新建` / `清除最近使用` / `工作树` / `同事` / `时间线` 等命令排到运行之前；空 query 与「最近使用」行为不变。
- **清理预览保留原因细分**：使用后端 `plan.retainWorktreeReasons` / `plan.retainBranchReasons` 合并计数并映射中文标签（含未提交改动 / 含未合入提交 / 共享工作树 / 文件夹项目 / 工作区缺失 / 释放失败 / 分支保留；未知归「其他原因」），预览显示「另有 15 个会自动保留：含未合入提交 14、含未提交改动 1」；原因表为空/缺失保持旧文案。
- **目录遍历上限**：`code_cleanup._directory_size(path, max_files=50000)`，到达上限停止遍历并返回已统计下界（`max_files=None/≤0` 不限制），避免超大工作树拖慢清理预演；预算「约 X MB」为下限。
- **主会话 lint warning 修复**：`MainSessionView` 改为 `useMainSessionActivityStore.subscribe` + `getState()` 同步 activity store 的选择、`selectSession` 改 `useCallback([selectedSessionId])`，消除既有 `exhaustive-deps` 警告（`pnpm lint` 0 error / 0 warning）；新增「外部切换不循环」「用户点击不回弹」回归用例。
- **验证**：`python3 -m unittest discover -s tests` 1240 项 OK；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1661 项 Vitest、lint 0 error / 0 warning、20 套真实 bridge E2E）；`release-gate` 3/3 PASS；真机走查 + 全量回归 `final_sweep.sh` 全绿。证据：`docs/evidence/workbench/v2.20.0/`。
