# T2200-2 · 清理预览：自动保留原因细分（使用后端已返回的 retain*Reasons）

## 背景
清理预演（dryRun）后端已返回 `plan.retainWorktreeReasons` 与 `plan.retainBranchReasons`（类型见 `web/src/api/types.ts` 的 `WorktreeCleanupPlan`，已是必填 `Record<string, number>`；实际数据：当前 `{"unmerged_commits": 12}`）。前端目前把 `retainWorktrees + retainBranches` 合并成一句「含未提交/未合入改动会自动保留」，未展示细分。晨报「建议的下一步」#3。

## 文件白名单
- `web/src/components/worktrees/WorktreeBoard.tsx`
- `web/src/components/worktrees/WorktreeBoard.test.tsx`

不改其它文件（`types.ts` 字段已存在）；不改 `cleanupActiveSummary`、`keptActiveByStatus`、工作区前缀 ` · `、执行结果文案、无 plan 的回退文案。

## 要求
1. 在 `WorktreeBoard.tsx` 新增原因标签映射与辅助函数（内部函数即可，导出与否自定）：
   ```ts
   const RETAIN_REASON_LABELS: Record<string, string> = {
     uncommitted_changes: '含未提交改动',
     unmerged_changes: '含未合入提交',
     unmerged_commits: '含未合入提交',
     shared_worktree: '共享工作树',
     folder_project: '文件夹项目',
     worktree_missing: '工作区缺失',
     release_failed: '释放失败',
     branch_retained: '分支保留'
   };
   ```
   - 输入 `preview.plan.retainWorktreeReasons` 与 `preview.plan.retainBranchReasons`：只取值为正有限数的项；两表合并计数（同标签合并，如 `unmerged_changes` + `unmerged_commits` 都映射「含未合入提交」）；未知 key 统一归入「其他原因」并累加。
   - 排序：count 降序，相同按标签字典序升序；格式 `${label} ${count}`，用 `、` 连接。
   - 两表缺失 / 为空 / 全为 0 → 返回空数组（走旧文案）。
2. `cleanupConfirmMessage(preview, workspaceName)` 中 `retain = plan.retainWorktrees + plan.retainBranches`：
   - `retain > 0` 且细分 parts 非空：
     - 可执行分支：`；另有 ${retain} 个会自动保留：${parts.join('、')}`（原「；另有 N 个含未提交/未合入改动会自动保留」）
     - 不可执行分支：`（${retain} 个会自动保留：${parts.join('、')}；${activePart}、保留期内 ${preview.keptRecent} 个会跳过）。`（原 `${retain} 个含未提交/未合入改动会自动保留；${activePart}…`）
   - `retain > 0` 且 parts 为空：保持现有旧文案（`含未提交/未合入改动会自动保留`）不变。
   - 例（当前真机）：`扫描 192 个运行：没有可释放的工作树或可删除的分支（12 个会自动保留：含未合入提交 12；未结束 5 个：等待审批 5、保留期内 0 个会跳过）。`
3. 测试（`WorktreeBoard.test.tsx`）：
   - 可执行 + 两表原因：`retainWorktrees:1, retainWorktreeReasons:{uncommitted_changes:1}, retainBranches:2, retainBranchReasons:{unmerged_commits:2}` → 含 `另有 3 个会自动保留：含未合入提交 2、含未提交改动 1`。
   - 不可执行 + 单表原因：`retainBranches:12, retainBranchReasons:{unmerged_commits:12}`（retainWorktrees 0）→ 含 `12 个会自动保留：含未合入提交 12`。
   - 未知 key：`{weird_reason:2}` → 含 `其他原因 2`。
   - 空/缺失原因表 → 旧文案保留；现有相关用例（v2.19.0 / v2.18.0 断言）全部通过，必要时只更新因新文案改变的断言并在交付说明列出。

## 验收命令
- `pnpm --dir web typecheck`
- `pnpm --dir web lint`
- `pnpm --dir web format:check`（必要时先 `pnpm --dir web format` 只格式化白名单文件）
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 文案示例 / 未完成与风险 / 需主线程接线事项。
