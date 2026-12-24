# T2140-3 · 工作树看板显示全部工作树（limit 200 + 总数提示）+ 清理预览用后端 `plan` 如实显示可释放/可删除/自动保留

## 背景（2026-12-24 晚间功能测试发现）
1. 看板只显示 50 / 174 个 code run：`App.tsx` 的 `loadCards` 调 `listWorkbenchWorktrees({ workspaceId })` 不带 limit（后端默认 50）；摘要却写「50 个工作树 · 5 个待验收」，状态筛选只统计已加载的 50 个（125 个已完成里只看到 2 个）。
2. 清理预览（v2.13.2）只说「可清理 N 个已结束运行的工作树与分支」，但这 N 个里很多会被安全保留（本机真实：预览「可清理 5 个」→ 执行「已释放 0、保留 3；删除分支 0、保留 2」）。后端 v2.14.0 在 dryRun 响应新增 `plan` 字段给出只读模拟结果；前端据此如实展示，并在「没有真正可释放/可删」时显示空态且不出现「确认清理」。

## 文件白名单
- `web/src/api/types.ts`
- `web/src/components/worktrees/WorktreeBoard.tsx`
- `web/src/components/worktrees/WorktreeBoard.test.tsx`
- `web/src/App.tsx`（只改 `LazyWorktreeBoard` 的 `loadCards` 那一处）
- 不改其它文件（不改 `worktreeUtils.ts`、`worktrees.css`、`client.ts`、`worktree_board.py`、`code_cleanup.py`）。

## 契约（后端 v2.14.0 已定）
`web/src/api/types.ts`：
```ts
export interface WorktreeCleanupPlan {
  inspected: number;
  unknown: number;
  releaseWorktrees: number;
  alreadyReleasedWorktrees: number;
  retainWorktrees: number;
  retainWorktreeReasons: Record<string, number>;
  deleteBranches: number;
  retainBranches: number;
  retainBranchReasons: Record<string, number>;
  absentBranches: number;
}
// WorktreeCleanupResponse 增加可选字段：
//   plan?: WorktreeCleanupPlan;
// WorkbenchWorktreesResponse 增加可选字段：
//   total?: number;
//   hasMore?: boolean;
```

## 要求

### A. 看板加载 200 + 总数
- `App.tsx`：`listWorkbenchWorktrees({ workspaceId: workspaceId || undefined, limit: 200 })`；`loadCards` 返回 `{ cards: response.cards || [], total: typeof response.total === 'number' ? response.total : undefined }`。
- `WorktreeBoard.tsx`：导出
  `export type WorktreeCardsResult = WorktreeCardData[] | { cards: WorktreeCardData[]; total?: number };`
  `WorktreeBoardProps.loadCards` 改为 `(workspaceId: string) => Promise<WorktreeCardsResult>`（现有测试 mock 返回数组仍合法）。
- 新增 state `total`（`number | null`，初始 `null`）。`runLoad` 归一化：数组 → `setCards(result); setTotal(null)`；对象且 `Array.isArray(result.cards)` → `setCards(result.cards)`，`total` 为有限数字用 `result.total` 否则 `null`；否则 `setCards([]); setTotal(null)`。`handleFilterChange` 里清空状态时也 `setTotal(null)`。
- 摘要（`data-testid="worktree-summary"`）：
  - 未截断（`total === null || total <= cards.length`）：保持 `${cards.length} 个工作树${reviewCount > 0 ? ` · ${reviewCount} 个待验收` : ''}`。
  - 截断（`total > cards.length`）：`${cards.length} / ${total} 个工作树${reviewCount > 0 ? ` · ${reviewCount} 个待验收` : ''}（仅显示前 ${cards.length} 个）`。

### B. 清理预览使用 `plan`
在 `cleanupPhase === 'confirm' && cleanupPreview` 处：
- 若 `cleanupPreview.plan` 存在：取（缺省按 0）`release = plan.releaseWorktrees`，`del = plan.deleteBranches`，`retain = plan.retainWorktrees + plan.retainBranches`，`unknown = plan.unknown`，`actionable = release + del + unknown > 0`。
  - `actionable`：文案
    `扫描 {scanned} 个运行：可释放 {release} 个工作树、删除 {del} 个分支` +（`unknown > 0` 时 `、{unknown} 个待检查`）+（`retain > 0` 时 `；另有 {retain} 个含未提交/未合入改动会自动保留`）+ `（进行中 {keptActive} 个、保留期内 {keptRecent} 个会跳过）。`
    → 渲染 `worktree-cleanup-confirm`（「确认清理」）与 `worktree-cleanup-cancel`（「取消」）。
  - `!actionable`：文案
    `扫描 {scanned} 个运行：没有可释放的工作树或可删除的分支` +（`retain > 0` 时 `（{retain} 个含未提交/未合入改动会自动保留；进行中 {keptActive} 个、保留期内 {keptRecent} 个会跳过）。`，否则 `（进行中 {keptActive} 个、保留期内 {keptRecent} 个会跳过）。`）
    → **不渲染** `worktree-cleanup-confirm`；`worktree-cleanup-cancel` 文案「关闭」（点击仍走 `handleCleanupCancel` 回 idle）。
- 若 `cleanupPreview.plan` 不存在：完全保持 v2.13.2 现有行为（`eligible > 0` 旧文案 + 确认清理/取消；`eligible === 0` 旧空态文案「没有需要清理的旧工作树或分支」+ 关闭）→ 现有测试不用改、必须仍过。
- 其余状态（previewing / running / done / error）和结果文案不变。

## 测试要求（`WorktreeBoard.test.tsx` 新增）
1. `loadCards` 返回 `{ cards: [3 个], total: 174 }` → summary 文案 `3 / 174 个工作树（仅显示前 3 个）`；返回数组（3 个）→ `3 个工作树`（不出现「/」和「仅显示前」）。
2. 返回 `{ cards: [3 个], total: 3 }`（未截断）→ `3 个工作树`，不出现「仅显示前」。
3. plan 且 actionable（如 `scanned 174, eligible 5, keptActive 5, keptRecent 0, plan {inspected 5, unknown 0, releaseWorktrees 1, deleteBranches 2, retainWorktrees 1, retainBranches 4, ...}`）→ 面板含 `可释放 1 个工作树、删除 2 个分支`、`另有 5 个含未提交/未合入改动会自动保留`、`进行中 5 个`；有「确认清理」与「取消」；点确认调用 `{ dryRun: false }`。
4. plan 且 actionable 为 0（`releaseWorktrees 0, deleteBranches 0, unknown 0, retainWorktrees 0, retainBranches 4, keptActive 5`）→ 面板含 `没有可释放的工作树或可删除的分支`、`4 个含未提交/未合入改动会自动保留`；**无** `worktree-cleanup-confirm`；按钮文案「关闭」；点关闭回 idle 且不调用 `{ dryRun: false }`。
5. plan 且 `unknown > 0`（release 0, delete 0, unknown 2）→ 仍显示「确认清理」，文案含 `2 个待检查`。
6. plan 且 actionable 且 `retain === 0` → 文案不出现「会自动保留」。
7. 其余现有全部测试保持通过（包括旧的 `eligible` 文案用例：无 plan 时）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
