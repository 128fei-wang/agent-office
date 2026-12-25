# T2200-1 · 命令面板：精确/前缀匹配的命令排在运行之前，且不被 50 条上限截断

## 背景（已实测）
`buildCommandItems` 返回 `[...runItems, ...actionItems]`；`filterCommandItems` 保持输入顺序并在 `limit`（默认 50）处截断。真机：
- 查询 `T` / `t`：82 个运行全部命中，前 50 条全是运行，匹配的命令「多仓 Task Folder」（label 含 Task）**完全不出现**。
- 查询「新建」「清除最近使用」「时间线」「同事」：命令排在运行之后（「清除最近使用」时运行 T2170-2 在命令前）。
- 期望：查询同时命中命令与运行时，精确/前缀匹配的命令优先展示；匹配的命令永不因运行占满 50 条而被丢弃；空 query 的「最近使用」等现有行为不变。

## 文件白名单
- `web/src/components/commandpalette/commandItems.ts`
- `web/src/components/commandpalette/commandItems.test.ts`
- `web/src/components/commandpalette/CommandPalette.tsx`（如确有必要；当前 `searchItems` 已传 `runLimit: runs.length`，大概率不用改）
- `web/src/components/commandpalette/CommandPalette.test.tsx`（补 1 条查询顺序用例，可选）

不改其它文件；不改 `buildCommandItems` 的返回值结构 / item 字段；不改空 query 时 `applyRecentCommands` 逻辑。

## 要求
1. `filterCommandItems(items, query, limit)`：仅当 query 非空时改变顺序（空 query / 全空白 query 保持原顺序逻辑不变）：
   - 先按现有 token AND 规则筛出匹配项（搜索字段仍为 `id + label + keywords`，大小写不敏感）。
   - 为每个匹配项计算排序分（越小越靠前），**稳定排序**（同分保持原相对顺序）后再按 `cappedLimit` 截断：
     - `item.kind === 'run'` → 5
     - `item.kind === 'action'`：规范化 `label = item.label.trim().toLowerCase()`，`q = tokens.join(' ')`：
       - `label === q` → 0
       - `label.startsWith(q)` → 1
       - `label.includes(q)` → 2
       - 所有 token 都出现在 `label` 中 → 3
       - 其余（只命中 keywords/id）→ 4
   - 因为先排序后截断：当 ≥50 个运行命中时，精确/前缀（乃至 keyword）命中的命令仍会出现在结果里并排在运行之前；命令数量 ≤12，不会挤掉全部运行。
   - 不修改入参数组。
2. 示例期望：
   - `新建`（有 action「新建运行」+ 标题含「新建」的运行）→ `action:new` 在最前，随后是运行。
   - `清除最近使用`（action「清除最近使用命令」+ 标题含该词的运行）→ action 在前。
   - 60 个运行 objective 都含 `Task` + action「多仓 Task Folder」→ 结果含该 action 且排第一。
   - `wb`（仅命中 action 的 keyword）→ 仍能匹配（不被截断）；无运行的场景行为不变。
   - `new 新建`（多 token）→ `action:new`。
   - `T200-5`（只命中运行）→ 仍只出运行，相对顺序不变。
3. 测试（`commandItems.test.ts` 必加；`CommandPalette.test.tsx` 可选加 1 条「查询新建时首项为新建运行」）：
   - 至少覆盖：大量运行（>50）命中时匹配 action 仍在且第一；精确/前缀命令排在运行前；仅 keyword 命中的 action 不丢；空 query / 既有状态搜索 / 多 token / 不修改输入数组等现有用例保持通过（必要时同步调整旧断言，理由写进交付说明）。

## 验收命令
- `pnpm --dir web typecheck`
- `pnpm --dir web lint`
- `pnpm --dir web format:check`（必要时先 `pnpm --dir web format` 只格式化白名单文件）
- `pnpm --dir web test --run src/components/commandpalette`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 排序分规则与示例 / 未完成与风险 / 需主线程接线事项。
