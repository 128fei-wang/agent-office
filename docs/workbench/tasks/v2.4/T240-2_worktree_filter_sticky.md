# T240-2 · 工作树看板筛选记忆：状态筛选 + 搜索词跨刷新持久化

## 背景
v2.2.0 工作树看板新增状态筛选 chips + 搜索框，但每次刷新/重开都重置为「全部」+ 空搜索（v2.2.0 验收「尚未完成」项：工作树筛选不跨刷新持久化）。Orca 式顺手：上次筛到哪，回来还在哪。

## 目标
在 `worktreeUtils.ts` 增加纯函数（校验/读写 localStorage），`WorktreeBoard` 初始状态从存储读取、变更时写回；无存储/存储损坏回退默认（全部 + 空搜索）。

## 现有基础（先读）
- `web/src/components/worktrees/WorktreeBoard.tsx`：`const [workspaceFilter, setWorkspaceFilter] = useState('');`、`const [statusFilter, setStatusFilter] = useState<WorktreeStatusFilter>('all');`、`const [searchQuery, setSearchQuery] = useState('');`、`hasActiveFilters`、清除筛选按钮、`data-testid`（`worktree-status-chip-<id>`、`worktree-search`、`worktree-clear-filters`）。
- `web/src/components/worktrees/worktreeUtils.ts`：`WorktreeStatusFilter = 'all' | 'review' | 'working' | 'failed' | 'done'`、`WORKTREE_STATUS_FILTERS`。
- `WorktreeBoard.test.tsx`、`worktreeUtils.test.ts` 现有测试。

## 文件白名单
- 改 `web/src/components/worktrees/worktreeUtils.ts`、`worktreeUtils.test.ts`
- 改 `web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx`
- 不改其它文件（不改 `App.tsx`、css 非必需）

## 接口契约（`worktreeUtils.ts`）
```ts
export const WORKTREE_FILTER_STORAGE_KEY = 'agent-office.worktrees.filters.v1';
export interface WorktreeFilterState { status: WorktreeStatusFilter; query: string; }
export const WORKTREE_FILTER_QUERY_MAX = 200;

export function defaultWorktreeFilterState(): WorktreeFilterState; // { status: 'all', query: '' }
export function normalizeWorktreeFilterState(raw: unknown): WorktreeFilterState;
// raw 为对象才解析；status 必须在 WORKTREE_STATUS_FILTERS 的 id 中，否则 'all'；query 非字符串 → ''；trim 后截断到 WORKTREE_FILTER_QUERY_MAX；其它 → 默认
export function loadWorktreeFilterState(storage?: Storage): WorktreeFilterState;
// 默认 storage = window.localStorage（typeof window === 'undefined' / 访问异常 / getItem 抛错 / JSON 非法 → 默认；读到的对象走 normalize）
export function saveWorktreeFilterState(state: WorktreeFilterState, storage?: Storage): void;
// 写 JSON { status, query }（先 normalize）；任何异常静默忽略
```
`WorktreeBoard.tsx`：
- 初始：`const [initialFilters] = useState(() => loadWorktreeFilterState());`，`statusFilter` 初值 `initialFilters.status`，`searchQuery` 初值 `initialFilters.query`。
- 变更写回：`useEffect(() => { saveWorktreeFilterState({ status: statusFilter, query: searchQuery }); }, [statusFilter, searchQuery]);`（用已有 React import，勿新增依赖）。
- 不改 `workspaceFilter`（不持久化）；清除筛选/空态清除后保存默认值；不改现有 DOM/testid/过滤逻辑。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 测试要求
- `worktreeUtils.test.ts`：`normalizeWorktreeFilterState`（合法 / 非法 status → all / 非字符串 query → '' / 超长截断 200 / null、数组、字符串 → 默认）；`loadWorktreeFilterState`（无数据 / 非法 JSON / 合法回读 / getItem 抛错的假 storage → 默认）；`saveWorktreeFilterState`（写入 JSON、归一化后写入、setItem 抛错不抛异常）。用内存假 storage（`{ getItem, setItem }` 或 jsdom localStorage），测试间清理。
- `WorktreeBoard.test.tsx`：预置 localStorage 为 `{status:'review', query:'feat'}` → 挂载后「待验收」chip active、搜索框值 `feat`、计数为过滤后结果；点击另一 chip → localStorage 更新；点「清除筛选」→ 存储为 `{status:'all', query:''}`；存储为非法 JSON → 正常以默认渲染不报错。现有测试保持通过（若现有测试因读取残留 localStorage 互相影响，在 beforeEach 清理 localStorage）；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
