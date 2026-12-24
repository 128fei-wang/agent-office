# T2132-2 · 清理预览空态：可清理数为 0 时显示「没有需要清理的旧工作树或分支」且不显示「确认清理」

## 背景（实机功能测试发现）
本机全部旧工作树/分支已清空后，点「清理旧工作树」预览仍显示「可清理 167 个已结束运行的工作树与分支」并给出「确认清理」按钮（后端 T2132-1 并行修复计数：新增 `eligible` 只算真正还有 worktree 目录或分支的 run，并新增 `alreadyClean`）。前端需配合空态：`eligible === 0` 时不要给「确认清理」。

## 目标
- `api/types.ts`：`WorktreeCleanupResponse` 增加可选 `alreadyClean?: number;`（放在 `keptRecent` 之后）。
- `WorktreeBoard.tsx` 预览面板（`worktree-cleanup-panel`）：
  - `cleanupPreview.eligible > 0`：文案与按钮保持现状。
  - `cleanupPreview.eligible === 0`：文案改为
    `扫描 {scanned} 个运行：没有需要清理的旧工作树或分支（进行中 {keptActive} 个、保留期内 {keptRecent} 个会跳过）。`
    且**不渲染** `worktree-cleanup-confirm`；保留 `worktree-cleanup-cancel` 按钮（文案显示「关闭」，点击仍走取消逻辑回 idle）。
  - 其余状态（previewing / running / done / error）不变。

## 现有基础（先读）
- `web/src/components/worktrees/WorktreeBoard.tsx`：`cleanupPhase === 'confirm' && cleanupPreview` 的 JSX（~496-525 行）；按钮 `worktree-cleanup-cancel` / `worktree-cleanup-confirm`；`handleCleanupCancel`。
- `web/src/api/types.ts`：`WorktreeCleanupResponse`（~2465-2484 行）。
- `WorktreeBoard.test.tsx`：v2.13.0 新增的 cleanup 用例（mock `cleanupWorktrees` prop）。

## 文件白名单
- 改 `web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx`
- 改 `web/src/api/types.ts`（仅加 `alreadyClean?: number;`）
- 不改其它文件

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 测试要求（`WorktreeBoard.test.tsx` 增补）
- 预览 `eligible: 0`（如 `{ok:true, dryRun:true, keepDays:0, scanned:172, eligible:0, keptActive:5, keptRecent:0, alreadyClean:167, released:0, alreadyReleased:0, retained:0, branchesDeleted:0, branchesRetained:0, branchesAbsent:0, errors:0}`）→ `worktree-cleanup-panel` 文本含「没有需要清理的旧工作树或分支」；`worktree-cleanup-confirm` 不存在（count 0）；`worktree-cleanup-cancel` 可见且点击后面板消失、未再调用 `cleanupWorktrees`。
- 预览 `eligible > 0` → 现有断言保持（confirm 存在、点击调用 `{dryRun:false}`）。
- 现有测试全部通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
