# T250-1 · 工作树看板排序：最近更新 / 状态优先 / 名称（随筛选一起持久化）

## 背景
v2.2.0 给工作树看板加了状态 chips + 搜索、v2.4.0 记住筛选，但 50 张卡只能按接口默认顺序看。Orca 式顺手：能按「最近更新 / 状态优先 / 名称」排序，且刷新后记住选择。

## 目标
`worktreeUtils.ts` 新增排序选项与纯函数 `sortWorktreeCards`，扩展 v2.4.0 的筛选存储状态加入 `sort` 字段（向后兼容旧存储）；`WorktreeBoard` 筛选栏新增排序下拉 `worktree-sort`，对已过滤结果排序后分组渲染。

## 现有基础（先读）
- `web/src/components/worktrees/worktreeUtils.ts`：`WorktreeCardData { id, title, branch?, agentName?, status: WorktreeStatus, createdAt?, updatedAt?, endedAt?, ... }`、`WORKTREE_STATUS_FILTERS`、v2.4.0 的 `WORKTREE_FILTER_STORAGE_KEY` / `WorktreeFilterState { status, query }` / `defaultWorktreeFilterState` / `normalizeWorktreeFilterState` / `loadWorktreeFilterState` / `saveWorktreeFilterState`、`filterWorktreeCards`、`groupCardsByWorkspace`、`countWorktreeStatuses`。
- `web/src/components/worktrees/WorktreeBoard.tsx`：`initialFilters = useState(() => loadWorktreeFilterState())`、`statusFilter` / `searchQuery` state、`useEffect` 写回存储、`filteredCards = useMemo(() => filterWorktreeCards(cards, { status: statusFilter, query: searchQuery }), …)`、`grouped = groupCardsByWorkspace(filteredCards, …)`、筛选栏 JSX（`worktree-filter-bar` 内 chips + 搜索 + 清除 + 计数）。
- `WorktreeBoard.test.tsx` / `worktreeUtils.test.ts` 现有测试。

## 文件白名单
- 改 `web/src/components/worktrees/worktreeUtils.ts`、`worktreeUtils.test.ts`
- 改 `web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx`
- 改 `web/src/components/worktrees/worktrees.css`（如需要样式）
- 不改其它文件

## 接口契约（`worktreeUtils.ts`）
```ts
export type WorktreeSortMode = 'recent' | 'status' | 'title';
export const WORKTREE_SORT_OPTIONS: { id: WorktreeSortMode; label: string }[] = [
  { id: 'recent', label: '最近更新' },
  { id: 'status', label: '状态优先' },
  { id: 'title', label: '名称' }
];
export const WORKTREE_STATUS_PRIORITY: Record<WorktreeStatus, number>; // review: 0, blocked: 1, failed: 2, working: 3, idle: 4, done: 5

export interface WorktreeFilterState { status: WorktreeStatusFilter; query: string; sort: WorktreeSortMode; }
// defaultWorktreeFilterState() → { status: 'all', query: '', sort: 'recent' }
// normalizeWorktreeFilterState：旧存储缺 sort / 非法 sort → 'recent'（保持 status/query 原校验）

export function sortWorktreeCards(cards: readonly WorktreeCardData[], sort: WorktreeSortMode): WorktreeCardData[];
```
排序规则（不修改入参，返回新数组）：
- `recent`：取 `updatedAt || endedAt || createdAt` 解析为时间戳（无效/缺失 → 0），降序；相同按原数组相对顺序（稳定）。
- `status`：按 `WORKTREE_STATUS_PRIORITY` 升序；同优先级按 `recent` 规则降序；再相同按原顺序。
- `title`：`a.title.localeCompare(b.title, 'zh-Hans-CN', { numeric: true })`；空标题排最后；相同按原顺序。
- 未知 sort → 按数组浅拷贝原样返回。

`WorktreeBoard.tsx`：
- `const [sortMode, setSortMode] = useState<WorktreeSortMode>(initialFilters.sort);`
- 写回 effect 改为 `saveWorktreeFilterState({ status: statusFilter, query: searchQuery, sort: sortMode })`（依赖数组加 `sortMode`）。
- `visibleCards = useMemo(() => sortWorktreeCards(filterWorktreeCards(cards, { status: statusFilter, query: searchQuery }), sortMode), [cards, statusFilter, searchQuery, sortMode])`；`grouped` 基于 `visibleCards`（分组顺序不变，组内按排序结果）。
- 筛选栏在 `worktree-search` 右侧（或 chips 与搜索之间，保持布局不破 390px）新增 `<label>` + `<select data-testid="worktree-sort" aria-label="排序方式" value={sortMode} onChange=…>`，options 来自 `WORKTREE_SORT_OPTIONS`。
- 「清除筛选」只重置 status + query（保留 sort，至少在文案上不声称清除排序；如现状重置所有，可保留 sort 不变）。
- 计数 `worktree-filter-count`、空态、chips 计数不变。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 测试要求
- `worktreeUtils.test.ts`：`sortWorktreeCards` 三种模式（recent：updatedAt 缺失回退 endedAt/createdAt、无效日期 0、稳定；status：五档优先级 + 同档按 updatedAt；title：中文/数字排序、空标题最后；未知 mode 拷贝原样；不改入参）；`normalizeWorktreeFilterState` 兼容旧 JSON `{status:'review',query:'x'}` → sort 'recent'、非法 sort → 'recent'。
- `WorktreeBoard.test.tsx`：渲染带不同 updatedAt/status/title 的卡，切换 `worktree-sort` → 卡片顺序变化；localStorage 写入含 sort；预置 `{sort:'title'}` → 初始即为名称序且 select 值 title；旧存储无 sort → recent。现有测试保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
