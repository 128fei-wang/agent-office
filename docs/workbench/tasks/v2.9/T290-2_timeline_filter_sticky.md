# T290-2 · 协作时间线筛选记忆：类型筛选 + 搜索词 + Agent 聚焦跨打开/刷新持久化

## 背景
工作树看板、Needs You、AI 同事都已「记住筛选」（v2.4.0 / v2.7.0），只有协作时间线的筛选（`filter` 类型 + `query` 搜索 + `agentFocus` Agent 聚焦）每次打开都被 open effect 重置为默认（`setFilter('all'); setQuery(''); setAgentFocus('')`）。Orca 式顺手：上次筛到哪，回来还在。

## 目标
`timelineUtils.ts` 新增纯函数（校验 + localStorage 读写）；`TimelinePanel` 初始状态与每次打开时从存储恢复 `filter`/`query`/`agentFocus`（而不是重置为默认），三者变更时写回；损坏/非法存储回退默认（`all` + 空串 + 空串）。

## 现有基础（先读）
- `web/src/components/timeline/timelineUtils.ts`：`export type TimelineFilter = 'all' | 'replied' | 'failed' | 'active' | 'in'`（~9）；`filterTimelineNodes(nodes, filter, { query, agentFocus })`。
- `web/src/components/timeline/TimelinePanel.tsx`：`const [filter, setFilter] = useState<TimelineFilter>('all');`、`const [query, setQuery] = useState('');`、`const [agentFocus, setAgentFocus] = useState('');`（~354-356）；open effect（~542 起，依赖 `[open, runId]`）里 `setFilter('all'); setQuery(''); setAgentFocus('')`（~570 一带）；`loadSource('__demo__')` 分支（~498-504）也会重置三者（**保留**：切换来源时的显式重置不变）；打开时的默认 `source` 逻辑不要改。
- `TimelinePanel.test.tsx`、`timelineUtils.test.ts` 现有测试（注意可能有断言「重新打开后筛选重置」的用例，需要按新行为更新）。

## 文件白名单
- 改 `web/src/components/timeline/timelineUtils.ts`、`timelineUtils.test.ts`
- 改 `web/src/components/timeline/TimelinePanel.tsx`、`TimelinePanel.test.tsx`
- 不改其它文件

## 接口契约（`timelineUtils.ts`）
```ts
export const TIMELINE_FILTER_STORAGE_KEY = 'agent-office.timeline.filters.v1';
export interface TimelineFilterState { filter: TimelineFilter; query: string; agentFocus: string; }
export const TIMELINE_FILTER_QUERY_MAX = 200;
export const TIMELINE_FILTER_AGENT_MAX = 120;

export function defaultTimelineFilterState(): TimelineFilterState; // { filter: 'all', query: '', agentFocus: '' }
export function normalizeTimelineFilterState(raw: unknown): TimelineFilterState;
// raw 为对象才解析；filter 必须是 TimelineFilter 五个值之一，否则 'all'；query / agentFocus 非字符串 → ''；trim 后分别截断到 200 / 120；其它 → 默认
export function loadTimelineFilterState(storage?: Storage): TimelineFilterState;
// 默认 window.localStorage（无 window / 访问异常 / getItem 抛错 / JSON 非法 → 默认；对象走 normalize）
export function saveTimelineFilterState(state: TimelineFilterState, storage?: Storage): void;
// 先 normalize 再 JSON 写回；任何异常静默忽略
```
`TimelinePanel.tsx`：
- 初始：`const [initialTimelineFilters] = useState(() => loadTimelineFilterState());`；`filter`/`query`/`agentFocus` 初值取 `initialTimelineFilters.*`。
- open effect 中把 `setFilter('all'); setQuery(''); setAgentFocus('');` 改为从存储恢复：
```ts
const savedFilters = loadTimelineFilterState();
setFilter(savedFilters.filter);
setQuery(savedFilters.query);
setAgentFocus(savedFilters.agentFocus);
```
- 写回 effect：`useEffect(() => { if (!open) return; saveTimelineFilterState({ filter, query, agentFocus }); }, [open, filter, query, agentFocus]);`
- `loadSource('__demo__')` 处的重置保留；不改 DOM/testid/过滤/节点渲染。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/timeline`
- `bash scripts/check.sh`

## 测试要求
- `timelineUtils.test.ts`：`normalizeTimelineFilterState`（合法 / 非法 filter → all / 非字符串 query/agentFocus → '' / 超长截断 200 与 120 / null、数组、字符串 → 默认）；`loadTimelineFilterState`（无数据 / 非法 JSON / 合法回读 / getItem 抛错假 storage → 默认）；`saveTimelineFilterState`（写入 JSON、归一化后写入、setItem 抛错不抛异常）。测试间清理 localStorage。
- `TimelinePanel.test.tsx`：预置 localStorage `{"filter":"failed","query":"abc","agentFocus":"claude"}` → 打开后对应筛选 chip active、搜索框 `abc`、Agent 聚焦值生效（沿用现有测试对这三个控件的断言方式）；变更筛选/输入 → localStorage 更新；关闭再打开（open false→true 或重新 render）→ 仍恢复上次值；非法 JSON → 默认渲染不报错；现有断言若写「重开重置」需更新。现有测试保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
