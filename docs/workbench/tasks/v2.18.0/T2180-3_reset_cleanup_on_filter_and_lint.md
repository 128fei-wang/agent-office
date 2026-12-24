# T2180-3 · 切换工作区筛选时重置清理预览/结果（防「旧预览 + 新筛选」错配）+ `formatReclaimableBytes` 移至 `worktreeUtils.ts`

## 背景（v2.18.0 自查发现）
1. v2.18.0 让清理请求跟随当前工作区筛选（`filterRef.current`）。但 `WorktreeBoard.handleFilterChange` 不重置清理状态：预览面板打开（显示工作区 A 的数字）时切换工作区筛选到 B → 面板仍是 A 的预览文案 → 点「确认清理」时 `handleCleanupConfirm` 读到新的 `filterRef.current`（B）→ 按 B 清理，**预览与执行对象不一致**。
2. v2.15.0 把 `formatReclaimableBytes` 从 `WorktreeBoard.tsx` 导出，触发 `react-refresh/only-export-components` lint warning（lint 从 1 warning 变 2，0 error）。移到 `worktreeUtils.ts` 并保留导出即可消除。

## 文件白名单
- `web/src/components/worktrees/WorktreeBoard.tsx`
- `web/src/components/worktrees/worktreeUtils.ts`
- `web/src/components/worktrees/worktreeUtils.test.ts`
- `web/src/components/worktrees/WorktreeBoard.test.tsx`

## 要求
1. `WorktreeBoard.tsx` `handleFilterChange`（~293 行）：在 `filterRef.current = next;` 之后重置清理状态：
   ```ts
   cleanupSeqRef.current += 1;
   setCleanupPhase('idle');
   setCleanupPreview(null);
   setCleanupResult(null);
   setCleanupError('');
   ```
2. 把 `formatReclaimableBytes`（~59-71 行）从 `WorktreeBoard.tsx` 移到 `worktreeUtils.ts` 并 `export`；`WorktreeBoard.tsx` 从 `./worktreeUtils` 导入它（组件文件不再导出该函数）。
3. `WorktreeBoard.test.tsx` 里 `formatReclaimableBytes` 的导入改从 `./worktreeUtils`（原单测可留原处或移到 `worktreeUtils.test.ts`，二选一）。
4. 其它行为/文案不变。

## 测试要求
- 新增（WorktreeBoard.test.tsx）：
  1. mock `cleanupWorktrees` 返回 actionable preview → 点「清理旧工作树」进入确认态（`worktree-cleanup-panel` 可见）→ 改变 `worktree-workspace-filter` 选择（如选 `ws-a`，workspaces 含 `{id:'ws-a', name:'Alpha'}`）→ `worktree-cleanup-panel` 消失（回到 idle）→ 再点「清理旧工作树」→ `cleanupWorktrees` 以 `{ dryRun: true, workspaceId: 'ws-a' }` 调用。
  2. 结果态（`worktree-cleanup-result` 可见）或错误态（`worktree-cleanup-error` 可见）下切换筛选 → result/error 不再显示。
- 现有全部用例（含 v2.18.0 workspaceId 用例与 formatReclaimableBytes 单测）通过。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`（lint：0 error、1 warning（既有 MainSessionView））
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
