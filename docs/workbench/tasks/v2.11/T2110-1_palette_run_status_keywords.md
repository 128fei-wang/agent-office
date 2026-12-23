# T2110-1 · 命令面板运行条目可按中文状态搜索（已完成 / 运行中 / 失败 / 等待审批…）

## 背景
`buildRunItem`（`commandItems.ts`）把 `run.status` 原样（英文值如 `completed` / `done` / `failed` / `running` / `waiting_approval`）放进 keywords；用户输入中文「已完成」「失败」「运行中」搜不到任何运行（只命中标题/objective 里恰好含该词的）。

## 目标
`buildRunItem` 的 keywords 增加 `statusLabel(run.status)`（`utils/format.ts` 的中文状态标签映射），使中文状态搜索可命中运行；英文原值保留。

## 现有基础（先读）
- `web/src/components/commandpalette/commandItems.ts`：`buildRunItem(run, selectedRunId)` → `keywords: uniqueKeywords([run.objective, run.workspaceName, run.coordinatorAgent, run.model, run.status])`；文件已 import `{ excerpt } from '../../utils/format'`。
- `web/src/utils/format.ts`：`export function statusLabel(status?: string | null): string`（`STATUS_LABEL` 映射；未知值原样返回，空 → '未知'）。
- `commandItems.test.ts`、`CommandPalette.test.tsx` 现有测试（如断言 keywords 精确数组需按新行为更新——例如可能断言 `keywords` 等于某数组）。

## 文件白名单
- 改 `web/src/components/commandpalette/commandItems.ts`、`commandItems.test.ts`
- 不改其它文件（不改 `CommandPalette.tsx`、`format.ts`）

## 接口契约
- `commandItems.ts` import `statusLabel`（与 `excerpt` 同一 import 行/同一模块）。
- `buildRunItem` keywords 在 `run.status` 之后加入 `statusLabel(run.status)`（若与已有词重复，`uniqueKeywords` 会去重；`run.status` 为空/undefined 时 statusLabel 返回 '未知'，可加入也可跳过——请只在 `run.status` 为非空字符串时加入 `statusLabel(run.status)`，避免无状态运行被搜「未知」命中）。
- 其余字段/结构/MAX 逻辑不变；`filterCommandItems` 不变（大小写不敏感子串匹配，中文不受影响）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/commandpalette`
- `bash scripts/check.sh`

## 测试要求（`commandItems.test.ts`）
- `run.status = 'completed'`（或 `done`）→ 该 run 项 `keywords` 含 `statusLabel('completed')`（中文「已完成」等，按 `format.ts` 实际映射断言，可在测试里 import `statusLabel` 对照），且仍含原英文值。
- `run.status = 'failed'` → keywords 含 `statusLabel('failed')`。
- `run.status = 'running'` → keywords 含 `statusLabel('running')`。
- `run.status` 缺失/空 → keywords 不含「未知」。
- `filterCommandItems(items, '已完成')` 能命中该 run 项（用 `statusLabel` 的中文映射值作为查询词）。
- 现有断言按新行为更新；全部通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
