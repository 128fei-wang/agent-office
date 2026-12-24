# T2190-2 · 清理预览「未结束」按状态细分 + 执行结果带工作区名 + 前缀分隔符 ` · `

## 契约（后端 v2.19.0，T2190-1）
`WorktreeCleanupResponse` 增加 `keptActiveByStatus?: Record<string, number>;`（非终态 run 按原始状态小写计数，如 `{"waiting_approval": 5}`、`{"running": 1, "waiting_approval": 2}`；无则 `{}`）。

## 文件白名单
- `web/src/api/types.ts`
- `web/src/components/worktrees/WorktreeBoard.tsx`
- `web/src/components/worktrees/WorktreeBoard.test.tsx`

## 要求
1. `types.ts`：`WorktreeCleanupResponse` 增加 `keptActiveByStatus?: Record<string, number>;`。
2. `WorktreeBoard.tsx` `cleanupConfirmMessage`：所有出现 `未结束 ${preview.keptActive} 个` 的位置——若 `preview.keptActiveByStatus` 有正数项，改为
   `未结束 ${preview.keptActive} 个：${parts}`
   其中 `parts` = 把 `keptActiveByStatus` 里的正数项按 `count` 降序（相同按 key 字典序）排序，映射为 `${statusLabel(key)} ${count}`，用 `、` 连接。`statusLabel` 从 `../../utils/format` 导入（既有映射：`waiting_approval → 等待审批`、`running → 运行中`、`queued → 排队中`、`starting → 启动中` 等；未知 key 原样返回）。
   - 无 `keptActiveByStatus` / 空对象 / 全 0 → 保持 `未结束 ${keptActive} 个`。
   - 例：`（未结束 5 个：等待审批 5、保留期内 0 个会跳过）`。
3. 工作区前缀分隔符：`prefix = workspaceName ? `工作区「${workspaceName}」 · ` : ''`（原 `：` → ` · `）。
4. 执行结果（`data-testid="worktree-cleanup-result"` 的文本）：若 `cleanupResult.workspaceId` 非空，结果句前加 `工作区「${name}」 · `，`name = workspaces.find((w) => w.id === cleanupResult.workspaceId)?.name || cleanupResult.workspaceId`；`workspaceId` 为空/未提供 → 结果文本不变（仍以 `已释放` 开头）。
5. 其它不变。

## 现有基础（先读）
- `WorktreeBoard.tsx`：`cleanupConfirmMessage(preview, workspaceName)`（~73-114 行）、`cleanupConfirm` 计算（~465 行）、结果渲染（~603-612 行）。
- `WorktreeBoard.test.tsx`：v2.18.0 的 workspaceId 用例（断言 `工作区「Alpha」：扫描` 等）→ 要同步改 `工作区「Alpha」 · 扫描`；无 breakdown 的 `未结束 N 个` 断言保持。

## 测试要求（`WorktreeBoard.test.tsx`）
- 现有断言里 `工作区「Alpha」：` / `工作区「ws-x」：` 等改为 ` · ` 分隔；其余通过。
- 新增：
  1. plan actionable + `keptActiveByStatus: {waiting_approval: 5}` → 文案含 `未结束 5 个：等待审批 5`、`保留期内`。
  2. `keptActiveByStatus: {running: 1, waiting_approval: 2}`（keptActive 3）→ `未结束 3 个：等待审批 2、运行中 1`；`keptActiveByStatus: {}` → `未结束 3 个、` 原样不含 `：`。
  3. 执行结果带 `workspaceId: 'ws-a'`（workspaces 有 `{id:'ws-a', name:'Alpha'}`）→ `worktree-cleanup-result` 文本以 `工作区「Alpha」 · 已释放` 开头；无 `workspaceId` 的结果仍以 `已释放` 开头（现有结果用例保持）。
  4. id 不在 workspaces → `工作区「ws-x」 · 已释放`。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
