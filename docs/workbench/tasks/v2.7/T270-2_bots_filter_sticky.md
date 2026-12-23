# T270-2 · AI 同事视图筛选记忆：搜索词 + 状态筛选（全部 / 启用中 / 已停用）跨打开/刷新持久化

## 背景
工作树看板（v2.4.0）与 Needs You（v2.4.0）都会记住上次筛选，但 AI 同事视图每次打开都被 `BotsBoard` 的 open effect 重置（`setQuery(''); setStatusFilter('all')`）。Orca 式顺手：上次搜到哪、筛到哪，回来还在。

## 目标
`botsUtils.ts` 新增纯函数（校验 + localStorage 读写）；`BotsBoard` 在打开时从存储恢复 `query` 与 `statusFilter`（而不是重置为默认），变更时写回存储；损坏/非法存储回退默认（空搜索 + `all`）。其余状态（selectedId/runs/editor 等）保持现有每次打开重置的行为。

## 现有基础（先读）
- `web/src/components/bots/botsUtils.ts`：`export type BotStatusFilter = 'all' | 'enabled' | 'disabled';`（~216）、`BOT_STATUS_FILTERS`（~102）、`filterBots(bots, query, status)`。
- `web/src/components/bots/BotsBoard.tsx`：`const [query, setQuery] = useState('');`、`const [statusFilter, setStatusFilter] = useState<BotStatusFilter>('all');`（~75-76）；open effect（~173-185 `if (!open) return; setQuery(''); setStatusFilter('all'); setSelectedId(''); … void loadAll();`）；渲染 `bots-search` 输入框与状态 chips（`aria-pressed={statusFilter === filter.id}`）。
- `BotsBoard.test.tsx`、`botsUtils.test.ts` 现有测试（注意可能有断言「重新打开后筛选重置」的用例，需要按新行为更新）。

## 文件白名单
- 改 `web/src/components/bots/botsUtils.ts`、`botsUtils.test.ts`
- 改 `web/src/components/bots/BotsBoard.tsx`、`BotsBoard.test.tsx`
- 不改其它文件

## 接口契约（`botsUtils.ts`）
```ts
export const BOTS_FILTER_STORAGE_KEY = 'agent-office.bots.filters.v1';
export interface BotsFilterState { query: string; status: BotStatusFilter; }
export const BOTS_FILTER_QUERY_MAX = 200;

export function defaultBotsFilterState(): BotsFilterState; // { query: '', status: 'all' }
export function normalizeBotsFilterState(raw: unknown): BotsFilterState;
// raw 为对象才解析；status 必须在 BOT_STATUS_FILTERS 的 id 中，否则 'all'；query 非字符串 → ''；trim 后截断 BOTS_FILTER_QUERY_MAX；其它 → 默认
export function loadBotsFilterState(storage?: Storage): BotsFilterState;
// 默认 window.localStorage（typeof window === 'undefined' / 访问异常 / getItem 抛错 / JSON 非法 → 默认；读到对象走 normalize）
export function saveBotsFilterState(state: BotsFilterState, storage?: Storage): void;
// 先 normalize 再 JSON 写入；任何异常静默忽略
```
`BotsBoard.tsx`：
- open effect 中把 `setQuery(''); setStatusFilter('all');` 改为：
```ts
const savedFilters = loadBotsFilterState();
setQuery(savedFilters.query);
setStatusFilter(savedFilters.status);
```
（其余 `setSelectedId('')` 等重置保留不变。）
- 新增写回 effect：`useEffect(() => { saveBotsFilterState({ query, status: statusFilter }); }, [query, statusFilter]);`
- 不改 DOM/testid/过滤逻辑（`visibleBots = filterBots(bots, query, statusFilter)` 不变）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/bots`
- `bash scripts/check.sh`

## 测试要求
- `botsUtils.test.ts`：`normalizeBotsFilterState`（合法 / 非法 status → all / 非字符串 query → '' / 超长截断 200 / null、数组、字符串 → 默认）；`loadBotsFilterState`（无数据 / 非法 JSON / 合法回读 / getItem 抛错假 storage → 默认）；`saveBotsFilterState`（写入 JSON、归一化后写入、setItem 抛错不抛异常）。测试间清理 localStorage。
- `BotsBoard.test.tsx`：预置 localStorage `{"query":"review","status":"enabled"}` → 打开后搜索框值 `review`、`启用中` chip `aria-pressed=true`、列表为过滤结果；输入搜索/点 chip → localStorage 更新；重新卸载再挂载（或 open 从 false→true）→ 仍恢复上次值；非法 JSON → 默认渲染不报错；现有断言若写「重开重置」需更新为新行为。现有测试保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
