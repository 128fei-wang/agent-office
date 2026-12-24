# T2180-2 · 清理旧工作树跟随当前工作区筛选 + 清除预览「进行中」→「未结束」

## 背景
T2180-1 后端让 `POST /extensions/workbench/cleanup` 接受可选 `workspaceId`（只扫描该工作区的 run；summary 回显 `workspaceId`）。前端工作树看板在工作区筛选为某工作区时调用清理应带上它，预览/结果文案标明工作区。另：预览文案里「进行中 N 个」实际统计的是非终态 run（本机 5 个全是 `waiting_approval` 待审批/待验收），改称「未结束 N 个」更准确。

## 文件白名单
- `web/src/api/types.ts`
- `web/src/components/worktrees/WorktreeBoard.tsx`
- `web/src/components/worktrees/WorktreeBoard.test.tsx`

## 契约（后端 v2.18.0）
```ts
// WorktreeCleanupRequest 增加：
workspaceId?: string;
// WorktreeCleanupResponse 增加：
workspaceId?: string;
```

## 要求
1. 清理请求带当前工作区筛选（无筛选时请求体必须与现在完全一致，不带多余键）：
   - `handleCleanupOpen`：`const ws = filterRef.current; const preview = await cleanup(ws ? { dryRun: true, workspaceId: ws } : { dryRun: true });`
   - `handleCleanupConfirm`：`const ws = filterRef.current; const result = await cleanup(ws ? { dryRun: false, workspaceId: ws } : { dryRun: false });`
2. 预览文案标出工作区：`cleanupConfirmMessage(preview, workspaceName = '')` 增加第 2 参数；组件里
   `const cleanupWorkspaceName = workspaceFilter ? workspaces.find((w) => w.id === workspaceFilter)?.name || workspaceFilter : '';`
   并传给 `cleanupConfirmMessage(cleanupPreview, cleanupWorkspaceName)`。
   `workspaceName` 非空时文案最前面加 `工作区「${workspaceName}」：`（例如 `工作区「demo-clean」：扫描 6 个运行：可释放 1 个工作树…`）；空时与现状完全一致。
3. 「进行中」→「未结束」：`cleanupConfirmMessage` 所有分支（plan actionable / plan 空态 / 无 plan 可清理 / 无 plan 空态）里的 `进行中 {keptActive} 个` 改为 `未结束 {keptActive} 个`。
4. 其它不变（结果文案、按钮、错误态）。

## 现有基础（先读）
- `WorktreeBoard.tsx`：`cleanupConfirmMessage`（~74-110 行）、`handleCleanupOpen`（~312 行）、`handleCleanupConfirm`（~338 行）、`filterRef`、`workspaceFilter`、`workspaces` prop、`cleanupConfirm` 计算处（~460 行）。
- `WorktreeBoard.test.tsx`：v2.14.0/v2.15.0 plan 用例（断言 `可释放 …`、`进行中 N 个`）；旧文案断言里的 `进行中` 也要同步改为 `未结束`。

## 测试要求（`WorktreeBoard.test.tsx`）
- 现有用例中所有 `进行中` 断言改为 `未结束`，其余保持通过。
- 新增：
  1. `workspaces=[{id:'ws-a', name:'Alpha'}]`、select `worktree-workspace-filter` 选 `ws-a` 后点「清理旧工作树」→ `cleanupWorktrees` 以 `{ dryRun: true, workspaceId: 'ws-a' }` 调用；面板文本以 `工作区「Alpha」：扫描` 开头；点确认清理 → 以 `{ dryRun: false, workspaceId: 'ws-a' }` 调用。
  2. 无筛选（全部工作区）→ 仍为 `{ dryRun: true }` / `{ dryRun: false }`（**无** `workspaceId` 键）且面板文本不含 `工作区「`。
  3. 筛选的 id 不在 `workspaces` 列表里 → 文案用 id 本身 `工作区「ws-x」：`。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
