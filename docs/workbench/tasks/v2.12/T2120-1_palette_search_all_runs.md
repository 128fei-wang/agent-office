# T2120-1 · 命令面板搜索覆盖全部运行（不再被 50 条上限截断）

## 背景（部署走查发现）
本机有 80 条运行。`buildCommandItems` 先按 `MAX_COMMAND_ITEMS(50) - actionItems.length`（约 23 条）截断 `runs` 再返回，`filterCommandItems` 只在这 ~23 条里过滤——旧运行（如 `T200-5`）在 ⌘K 里搜索永远无结果。空查询时的展示（50 条上限、动作/导航不被挤掉）必须保持。

## 目标
- `buildCommandItems` 增加可选 `options`：传入 `runLimit`（数字）时按该数量生成运行条目、**不做 50 条总上限截断**（供"搜索集"用）；不传时行为与现在完全一致（默认运行容量 = `MAX_COMMAND_ITEMS - actionItems.length`，返回 `[...runItems, ...actionItems].slice(0, MAX_COMMAND_ITEMS)`）。
- `CommandPalette`：空查询仍用默认 `allItems`（+ `applyRecentCommands`）；**非空查询**时改用"全量搜索集" `buildCommandItems(runs, actions, selectedRunId, { runLimit: runs.length })` 再 `filterCommandItems(..., query)`（`filterCommandItems` 仍按 `MAX_COMMAND_ITEMS` 截断结果）。`handleQueryChange` 与 `filteredItems` useMemo 两处都要用同一逻辑。

## 现有基础（先读）
- `web/src/components/commandpalette/commandItems.ts`：`buildCommandItems(runs, actions = [], selectedRunId?)`（actionItems 截 `MAX_COMMAND_ITEMS`；`runCapacity = Math.max(0, MAX_COMMAND_ITEMS - actionItems.length)`；末尾 `slice(0, MAX_COMMAND_ITEMS)`）；`filterCommandItems(items, query, limit = MAX_COMMAND_ITEMS)`（空 query 也截断到 limit）。
- `web/src/components/commandpalette/CommandPalette.tsx`：`allItems = useMemo(() => buildCommandItems(runs, actions, selectedRunId), …)`；`filteredItems` useMemo（v2.4.0：空 query 用 `applyRecentCommands(allItems, recentIds)` 后 `filterCommandItems`，非空 query 直接用 `allItems`）；`handleQueryChange` 内同样计算 `nextItems`。
- `commandItems.test.ts`、`CommandPalette.test.tsx`。

## 文件白名单
- 改 `web/src/components/commandpalette/commandItems.ts`、`commandItems.test.ts`
- 改 `web/src/components/commandpalette/CommandPalette.tsx`、`CommandPalette.test.tsx`
- 不改其它文件

## 接口契约
```ts
export interface BuildCommandItemsOptions { runLimit?: number; }
export function buildCommandItems(
  runs: RunSummary[],
  actions: CommandAction[] = [],
  selectedRunId?: string,
  options: BuildCommandItemsOptions = {}
): CommandPaletteItem[];
```
- 无 `runLimit`（undefined / 非有限数）→ 与现行为逐字节一致（含 `slice(0, MAX_COMMAND_ITEMS)` 与 `MAX_COMMAND_ITEMS` 上限）。
- 有 `runLimit`（有限数，向下取整、负数→0）→ 运行条目数量上限 = `runLimit`（**不受** `50 - actionItems.length` 限制），返回 `[...runItems, ...actionItems]` 不做 50 条总截断。
- `CommandPalette`：新增 `const searchItems = useMemo(() => buildCommandItems(runs, actions, selectedRunId, { runLimit: Array.isArray(runs) ? runs.length : 0 }), [runs, actions, selectedRunId])`；`filteredItems`：`query.trim() === ''` 走原路径（`applyRecentCommands(allItems, recentIds)` + `filterCommandItems(source, query)`），否则 `filterCommandItems(searchItems, query)`；`handleQueryChange` 的 `nextQuery.trim() === ''` 同理。
- 空查询展示不变（仍 50 条内、导航与操作可见）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/commandpalette`
- `bash scripts/check.sh`

## 测试要求
- `commandItems.test.ts`：60 条 runs 默认调用只含默认容量内前若干条（现有行为不变）；`{ runLimit: 60 }` 时返回全部 60 条运行 + 全部 actionItems；`{ runLimit: 5 }` 只 5 条运行；`runLimit: -3` / `1.9` 边界（0 / 1 条）。
- `CommandPalette.test.tsx`：60 条 runs，输入唯一匹配第 55 条运行的查询（如 `run-55`）→ 出现该运行选项并可点击；空查询时仍只显示 50 条以内且导航/操作 action 仍可见并可点（不被 60 条运行挤出）；最近使用分组在空查询下仍生效。
- 现有测试全部通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
