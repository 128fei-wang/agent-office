# T240-1 · 命令面板「最近使用」：执行过的命令置顶（MRU，localStorage 持久化）

## 背景
⌘K 命令面板每次打开都是一样的长列表（运行 + 10 条导航命令），常用命令（如「工作树」「切换主题」）每次都要重新输入搜索。Orca 式顺手：最近执行过的命令在面板顶部「最近使用」分组里，一眼可达。

## 目标
新增纯函数模块 `recentCommands.ts`（本地存储读写 + MRU 记录 + 列表重排），并在 `CommandPalette` 中：空查询时把最近执行过的 action 项以 `group: '最近使用'` 置顶（从原分组移除避免重复）；执行 action 时记录并持久化。

## 现有基础（先读）
- `web/src/components/commandpalette/CommandPalette.tsx`：`CommandPalette({open, onClose, runs, selectedRunId, onSelectRun, actions, placeholder})`；`allItems = buildCommandItems(runs, actions, selectedRunId)`、`filteredItems = filterCommandItems(allItems, query)`、`groups = groupCommandItems(filteredItems)`；执行项的位置（`executedRef` / 调用 `item.runId` / `item.action.run()` 处）。
- `web/src/components/commandpalette/commandItems.ts`：`CommandPaletteItem { id, label, keywords, hint?, group, kind: 'run' | 'action', runId?, action?, disabled }`、`filterCommandItems(items, query, limit)`。

## 文件白名单
- 新增 `web/src/components/commandpalette/recentCommands.ts`、`recentCommands.test.ts`
- 改 `web/src/components/commandpalette/CommandPalette.tsx`、`CommandPalette.test.tsx`
- 不改其它文件（不改 `commandItems.ts`、`navigationCommands.ts`、`App.tsx`）

## 接口契约（`recentCommands.ts`）
```ts
import type { CommandPaletteItem } from './commandItems';

export const RECENT_COMMANDS_KEY = 'agent-office.palette.recent.v1';
export const MAX_RECENT_COMMANDS = 5;
export const RECENT_COMMANDS_GROUP = '最近使用';

export function loadRecentCommandIds(): string[];   // localStorage（typeof window === 'undefined' 或异常 → []）；JSON 解析须为字符串数组；trim、去空、去重、截断 MAX
export function saveRecentCommandIds(ids: readonly string[]): void; // try/catch 静默失败（隐私模式）
export function recordRecentCommandId(current: readonly string[], id: string): string[]; // trim；空 → 原样拷贝；移除旧位置后 unshift；截断 MAX
export function applyRecentCommands(items: CommandPaletteItem[], recentIds: readonly string[]): CommandPaletteItem[];
```
`applyRecentCommands` 规则：
- `recentIds` 为空或 `items` 为空 → 返回 `items`（新数组，内容不变）。
- 按 `recentIds` 顺序，在 `items` 中找 `id` 相同且 `kind === 'action'` 且 `!disabled` 的项 → 以 `{ ...item, group: RECENT_COMMANDS_GROUP }` 放到结果最前；找不到/disabled/run 项跳过。
- 其余项按原相对顺序、原 group 跟在后面（已在前面出现的 id 不再重复出现）。
- 不修改入参数组/对象。

## CommandPalette 接线
- `const [recentIds, setRecentIds] = useState<string[]>(() => loadRecentCommandIds());`；每次 `open` 变为 true 时重新 `setRecentIds(loadRecentCommandIds())`（放现有 open 相关 effect 内）。
- 空查询（`query.trim() === ''`）时用 `applyRecentCommands(allItems, recentIds)` 作为 `filteredItems` 的输入；有查询时直接用 `allItems`（保持原搜索顺序，不做「最近使用」重排）。
- 当用户执行一个 `kind === 'action'` 的项（点击或键盘 Enter 的同一执行路径，且 `item.action` 存在、非 disabled）：`setRecentIds(prev => { const next = recordRecentCommandId(prev, item.action!.id); saveRecentCommandIds(next); return next; })`。运行项（run）不记录。
- 分组仍由现有 `groupCommandItems` 渲染，「最近使用」分组自然出现在最前（`data-testid="command-palette-group"` 不变）。
- 不改变键盘导航/搜索/空态/关闭行为。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/commandpalette`
- `bash scripts/check.sh`

## 测试要求
- `recentCommands.test.ts`：`recordRecentCommandId`（新增置顶 / 重复移到最前 / 超过 5 截断 / 空 id 不变 / 不改入参）；`applyRecentCommands`（MRU 顺序、原位置移除不重复、disabled 跳过、run 项同名 id 不匹配 action、未知 id 忽略、空 recent 返回等价数组、不改入参）；`loadRecentCommandIds`（无存储 / 非法 JSON / 非数组 / 过滤非字符串 / 去重截断）；`saveRecentCommandIds`（写入 JSON；setItem 抛错不抛异常）。测试前后清理 `localStorage`。
- `CommandPalette.test.tsx`：执行一个 action（如 `view-worktrees`）后关闭再打开 → 首组为「最近使用」且首项为该 action；`localStorage.getItem(RECENT_COMMANDS_KEY)` 含该 id；多次执行 MRU 顺序正确；输入查询时结果按普通过滤展示（不出现重复项）；disabled 项不记录；清理 localStorage。现有测试保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
