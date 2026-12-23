# T220-1 · 工作树看板：状态筛选 chips + 搜索标题/分支/Agent + 筛选空态

## 背景
真实数据下工作树看板有 50+ 卡片（大量历史失败卡片），目前只有「全部工作区」下拉，没有状态筛选与搜索，找「待验收」/某个分支/某个 Agent 的卡片很费劲（Orca 式顺手：一眼聚焦）。

## 目标
在 `WorktreeBoard` 头部下方增加：状态筛选 chips（全部 / 待验收 / 进行中 / 失败 / 已完成，带数量）；搜索框（按标题、分支、Agent 名/类型过滤，忽略大小写）；筛选结果为空时显示专门的空态与「清除筛选」；筛选与工作区下拉叠加生效。

## 现有基础（先读）
- `web/src/components/worktrees/WorktreeBoard.tsx`：`workspaceFilter` state、`cards`、`groups = groupCardsByWorkspace(cards, workspaces)`、`summary`、`showEmpty`、`showInitialLoading`、头部 `.ao-worktree-controls`、列表 `.ao-worktree-groups`（每 workspace 一组 `WorktreeCard`）、`data-testid` 现有：`worktree-board`/`worktree-summary`/`worktree-workspace-filter`/`worktree-race-open`/`worktree-refresh`/`worktree-close`/`worktree-empty`/`worktree-loading`/`worktree-retry`/`worktree-group-<ws>`。
- `web/src/components/worktrees/worktreeUtils.ts`（`groupCardsByWorkspace` 等）与 `worktreeUtils.test.ts`、`WorktreeBoard.test.tsx`（fake `loadCards`）。
- `WorktreeCardData.status` 取值：`working | blocked | review | done | failed | idle`（见 `worktree_board.py` derive_status）；卡片字段含 `title/branch/agentName/agentKind/status/...`。

## 文件白名单
- 改 `web/src/components/worktrees/WorktreeBoard.tsx`、`worktreeUtils.ts`、`worktreeUtils.test.ts`、`WorktreeBoard.test.tsx`、`worktrees.css`
- 不改其它文件

## 接口契约
### `worktreeUtils.ts` 新增导出
```ts
export type WorktreeStatusFilter = 'all' | 'review' | 'working' | 'failed' | 'done';
export const WORKTREE_STATUS_FILTERS: { id: WorktreeStatusFilter; label: string }[] = [
  { id: 'all', label: '全部' }, { id: 'review', label: '待验收' }, { id: 'working', label: '进行中' }, { id: 'failed', label: '失败' }, { id: 'done', label: '已完成' }
];
export function matchesWorktreeStatus(card: WorktreeCardData, filter: WorktreeStatusFilter): boolean;
// all→true；review→status==='review'；working→status 为 'working'|'blocked'|'idle'；failed→'failed'；done→'done'
export function countWorktreeStatuses(cards: WorktreeCardData[]): Record<WorktreeStatusFilter, number>;
export function filterWorktreeCards(cards: WorktreeCardData[], opts: { status: WorktreeStatusFilter; query: string }): WorktreeCardData[];
// status 不匹配排除；query.trim() 非空时对 title/branch/agentName/agentKind 做大小写不敏感 includes
```
### `WorktreeBoard.tsx`
- 新增 state：`statusFilter: WorktreeStatusFilter`（默认 `'all'`）、`searchQuery: string`（默认 `''`）。
- 计算：`statusCounts = countWorktreeStatuses(cards)`；`visibleCards = filterWorktreeCards(cards, { status: statusFilter, query: searchQuery })`；`groups = groupCardsByWorkspace(visibleCards, workspaces)`；`hasActiveFilters = statusFilter !== 'all' || searchQuery.trim() !== ''`。
- UI（放在 `.ao-worktree-controls` 之后、错误/loading 之前）：
  - 筛选工具条 `data-testid="worktree-filter-bar"`（flex-wrap）：
    - chips 容器 `data-testid="worktree-status-chips"`：每个 `WORKTREE_STATUS_FILTERS` 一个 `<button type="button" aria-pressed={active} data-testid={`worktree-status-chip-${id}`} className={active ? 'ao-worktree-chip is-active' : 'ao-worktree-chip'}>` 文本 `${label} ${statusCounts[id]}`；点击设 `statusFilter`。
    - 搜索 `<input type="search" data-testid="worktree-search" aria-label="搜索工作树" placeholder="搜索标题、分支或 Agent" value={searchQuery} onChange={…}>`。
    - 当 `hasActiveFilters` 时显示 `<button type="button" data-testid="worktree-clear-filters">清除筛选</button>`（点击重置 `statusFilter='all'` 与 `searchQuery=''`）。
  - 空态逻辑：
    - `showInitialLoading` / `error` 逻辑不变；`cards.length === 0` 保持现有 `worktree-empty`。
    - `cards.length > 0 && visibleCards.length === 0` → 渲染 `data-testid="worktree-filter-empty"`：「没有符合筛选条件的工作树」+ 按钮「清除筛选」（`data-testid="worktree-filter-empty-clear"`，重置筛选）。
  - `summary` 仍显示总卡片数；如 `hasActiveFilters && cards.length > visibleCards.length` 可在工具条内加一行 `data-testid="worktree-filter-count"`：`显示 ${visibleCards.length} / ${cards.length} 个`（可选，做了更好）。
- 样式加进 `worktrees.css`，只用 tokens 变量；chips 圆角胶囊、active 高亮；390px 可换行、无横向溢出。
- 不改筛选/加载/轮询逻辑（workspaceFilter、poll 等行为保持）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 测试要求
- worktreeUtils：`matchesWorktreeStatus` 每种状态；`countWorktreeStatuses`（含 blocked/idle 计入 working）；`filterWorktreeCards` 组合状态+query（标题/分支/agent 大小写不敏感、空白 query 不过滤、不匹配返回空）。
- WorktreeBoard：chips 渲染与数量、点击 chips 只显示对应状态卡片、输入搜索过滤、两者叠加、无结果时显示 `worktree-filter-empty` 且「清除筛选」恢复全部、`cards=[]` 仍是原 `worktree-empty`；原有测试全部保持通过。
- 不联网，不改白名单外文件。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
