# T2130-2 · 工作树看板「清理旧工作树」入口（dry-run 预览 → 确认 → 结果 + 刷新）

## 背景
后端（T2130-1 并行）新增 `POST /extensions/workbench/cleanup`（body `{dryRun?: boolean, keepDays?: number}`），返回清理/保留汇总（安全原语会自动保留含未提交改动/未合入提交/活动运行的工作树）。本任务在「工作树看板」头部加「清理旧工作树」按钮：点开先 `dryRun: true` 预览 → 确认后 `dryRun: false` 执行 → 显示结果并刷新卡片列表。

## 现有基础（先读）
- `web/src/components/worktrees/WorktreeBoard.tsx`：
  - `WorktreeBoardProps { open, onClose, active?, workspaces?, loadCards: (workspaceId: string) => Promise<WorktreeCardData[]>, onOpenCard?, onOpenDiff?, onOpenDelivery?, onOpenRace?, pollMs?, refreshKey? }`（~28-40 行）；
  - 头部 `.ao-worktree-controls`：`worktree-workspace-filter` select、`worktree-race-open` 按钮、`worktree-refresh` 按钮（`onClick={handleRefresh}`）、`worktree-close` 按钮（~340-390 行）；`handleRefresh`（~216 行）、`loadCardsRef`、`error`/`loading` state 的既有模式；
  - 错误文案：`errorMessage` 来自 `../../utils/format`（如未导入可按同模式 import）。
- `web/src/api/client.ts`：`listWorkbenchWorktrees`、`launchWorkbenchRace` 写法（`request<T>(path, { method: 'POST', body: JSON.stringify(...) })`）；`web/src/api/types.ts` 放响应类型。
- `web/src/App.tsx`：`<LazyWorktreeBoard open active workspaces loadCards onOpenCard onOpenDiff onOpenDelivery onOpenRace refreshKey onClose … />`（~1997-2020 行）。
- `WorktreeBoard.test.tsx`：现有 render/fixture 方式（沿用；`loadCards` 为 vi.fn().mockResolvedValue(cards)）。

## 文件白名单
- 改 `web/src/api/types.ts`、`web/src/api/client.ts`
- 改 `web/src/components/worktrees/WorktreeBoard.tsx`、`worktrees.css`
- 改 `web/src/components/worktrees/WorktreeBoard.test.tsx`
- 改 `web/src/App.tsx`（仅给 `<LazyWorktreeBoard>` 加 `cleanupWorktrees` prop）
- 不改其它文件

## 接口契约
### `api/types.ts`
```ts
export interface WorktreeCleanupRequest { dryRun?: boolean; keepDays?: number; }
export interface WorktreeCleanupResponse {
  ok: boolean;
  dryRun: boolean;
  keepDays: number;
  scanned: number;
  eligible: number;
  keptActive: number;
  keptRecent: number;
  byStatus?: Record<string, number>;
  released: number;
  alreadyReleased: number;
  retained: number;
  retainReasons?: Record<string, number>;
  branchesDeleted: number;
  branchesRetained: number;
  branchesAbsent: number;
  branchRetainReasons?: Record<string, number>;
  errors: number;
  errorSamples?: string[];
}
```
### `api/client.ts`
```ts
cleanupWorkbenchWorktrees: (body: WorktreeCleanupRequest = {}) =>
  request<WorktreeCleanupResponse>('/extensions/workbench/cleanup', {
    method: 'POST',
    body: JSON.stringify(body)
  }),
```
（按文件内既有对象风格追加到 api 对象；import 对应类型。）
### `WorktreeBoard.tsx`
- `WorktreeBoardProps` 新增可选：`cleanupWorktrees?: (body: WorktreeCleanupRequest) => Promise<WorktreeCleanupResponse>;`
- 头部 `.ao-worktree-controls` 里（`worktree-refresh` 附近）新增按钮：`data-testid="worktree-cleanup-open"`，文案「清理旧工作树」，`className="ao-worktree-button is-quiet"`，`title="清理已结束的旧工作树与分支（未提交/未合入的会自动保留）"`；仅当 `cleanupWorktrees` 存在时渲染；`disabled={cleanupBusy}`。
- 状态：`cleanupPhase: 'idle' | 'previewing' | 'confirm' | 'running' | 'done' | 'error'`、`cleanupPreview: WorktreeCleanupResponse | null`、`cleanupResult: WorktreeCleanupResponse | null`、`cleanupError: string`。
- 交互：
  1. 点 `worktree-cleanup-open` → `cleanupPhase='previewing'`，`await cleanupWorktrees({ dryRun: true })` → 成功 `cleanupPreview=res; cleanupPhase='confirm'`；失败 `cleanupError=errorMessage(err)`、`cleanupPhase='error'`。
  2. `confirm`：渲染 `data-testid="worktree-cleanup-panel"`，说明文本：「扫描 {scanned} 个运行：可清理 {eligible} 个已结束运行的工作树与分支（进行中 {keptActive} 个、保留期内 {keptRecent} 个会跳过）。含未提交改动或未合入提交的会被自动保留。」+ 按钮 `data-testid="worktree-cleanup-confirm"`（确认清理）与 `data-testid="worktree-cleanup-cancel"`（取消）。取消 → 回到 idle 并清空 preview。
  3. 确认 → `cleanupPhase='running'`，`await cleanupWorktrees({ dryRun: false })` → `cleanupResult=res; cleanupPhase='done'`，并触发卡片刷新（调用 `handleRefresh()` 或等效的 `loadCardsRef.current(currentWorkspace)`）；失败 → `cleanupPhase='error'` + `cleanupError`。
  4. `done`：渲染 `data-testid="worktree-cleanup-result"`：文本包含「已释放 {released} 个工作树（原本已释放 {alreadyReleased}），保留 {retained} 个；删除分支 {branchesDeleted} 个，保留分支 {branchesRetained} 个；错误 {errors} 个。」+ 按钮 `data-testid="worktree-cleanup-dismiss"`（知道了，回到 idle 并清空结果）。
  5. `error`：渲染 `data-testid="worktree-cleanup-error"`（`role="alert"`，`errorMessage` 文案，不出现英文网络错误原文）+ `data-testid="worktree-cleanup-dismiss"` 可关闭回 idle。
- 样式：`worktrees.css` 加极少样式（tokens-only），保证 390px 不溢出；不改现有可能被测试断言的结构（`worktree-filter-bar` / chips / 搜索 / 排序 / 关闭）。
### `App.tsx`
- `<LazyWorktreeBoard … cleanupWorktrees={(body) => api.cleanupWorkbenchWorktrees(body)} />`（其余不动）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 测试要求（`WorktreeBoard.test.tsx` 新增 describe，mock `cleanupWorktrees` prop）
- 不传 `cleanupWorktrees` → 无 `worktree-cleanup-open` 按钮。
- 点击打开 → 以 `{dryRun: true}` 调用；`worktree-cleanup-panel` 显示 scanned/eligible/keptActive/keptRecent 数字。
- 取消 → 面板消失、不再调用（未执行 dryRun:false）。
- 确认 → 以 `{dryRun: false}` 调用；`worktree-cleanup-result` 出现并包含 released/retained/branchesDeleted 数字；`loadCards` 再次被调用（刷新）。
- preview 失败或执行失败 → `worktree-cleanup-error` 出现（文本来自 errorMessage），点 dismiss 关闭。
- 现有测试全部通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
