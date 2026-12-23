# T220-2 · Needs You 统一收件箱：按类型筛选 chips（全部 / 审批 / Gate / 失败 / 等待 / 工作流 / 外部结果 / 返工升级）

## 背景
v1.95 起统一收件箱聚合 permission / gate / dispatch_failed / dispatch_waiting / workflow_ask（+ v1.96 external_result、v1.98 rework_exhausted）；真实数据常带 10+ 条历史 Worker 失败，想快速看「审批」「Gate」「外部结果」「返工升级」时需要过滤（Orca 式顺手）。

## 目标
统一模式（`items !== undefined`）下，在收件箱工具条下方增加类型筛选 chips（带每种数量），按 kind 过滤 `items` 后再分区渲染；筛选后无结果显示「没有该类型的待处理项」+「查看全部」；旧 transcript/workflowAsks 模式不受影响。

## 现有基础（先读）
- `web/src/components/needsyou/needsYouCenterUtils.ts`：`NeedsYouItem`、`kindLabel/kindBadge/kindTone`、`groupNeedsYouItems(items)`（返回分组数组：`{kind,label,items}` 或等价结构，按既有顺序 permission → gate → dispatch_waiting → dispatch_failed → workflow_ask → 外部/返工等）、`unseenCount`、测试 `needsYouCenterUtils.test.ts`。
- `web/src/components/needsyou/NeedsYouInbox.tsx`：`items?: NeedsYouItem[]` 统一模式；工具条 `data-testid="needs-you-toolbar"`（共 N 项 · M 项未读 / 刷新 / 全部已读 / 静音通知）；`needs-you-group-<kind>` 分组与 `needs-you-item-<id>` 行；测试 `NeedsYouInbox.test.tsx`；样式 `needsyou.css`（tokens）。
- kinds 全集：`permission | gate | dispatch_failed | dispatch_waiting | workflow_ask | external_result | rework_exhausted`（如代码中另有 kind 常量请以实际为准）。

## 文件白名单
- 改 `web/src/components/needsyou/needsYouCenterUtils.ts`、`needsYouCenterUtils.test.ts`、`NeedsYouInbox.tsx`、`NeedsYouInbox.test.tsx`、`needsyou.css`
- 不改其它文件

## 接口契约
### `needsYouCenterUtils.ts` 新增导出
```ts
export type NeedsYouKindFilter = 'all' | 'permission' | 'gate' | 'dispatch_failed' | 'dispatch_waiting' | 'workflow_ask' | 'external_result' | 'rework_exhausted';
export const NEEDS_YOU_KIND_FILTERS: { id: NeedsYouKindFilter; label: string }[];
// 顺序：全部 / 审批 / Gate / 失败 / 等待 / 工作流 / 外部结果 / 返工升级（label 与 kindLabel 大致一致，可简写：审批、Gate、失败、等待、工作流、外部结果、返工升级）
export function countNeedsYouKinds(items: NeedsYouItem[]): Record<NeedsYouKindFilter, number>; // all = items.length；其余按 item.kind 计数
export function filterNeedsYouItems(items: NeedsYouItem[], filter: NeedsYouKindFilter): NeedsYouItem[]; // all 返回原数组（或浅拷贝）；否则 item.kind === filter
```
### `NeedsYouInbox.tsx`
- 仅统一模式（`Array.isArray(items)` 或 `items !== undefined`）显示筛选行：`data-testid="needs-you-kind-chips"`（位于工具条之后、分组列表之前）；每个 `NEEDS_YOU_KIND_FILTERS` 一个 `<button type="button" aria-pressed={active} data-testid={`needs-you-kind-chip-${id}`}>` 文本 `${label} ${counts[id]}`；默认 `'all'`；点击切换 `kindFilter`。
- 过滤后 `visibleItems = filterNeedsYouItems(items, kindFilter)`；用 `visibleItems` 渲染分组（`groupNeedsYouItems(visibleItems)`）与行；工具条总计数/未读计数仍基于**全部** `items`（不因筛选变化）；「全部已读」仍作用于全部 `items`。
- 当 `items.length > 0 && visibleItems.length === 0`：渲染 `data-testid="needs-you-filter-empty"`「没有该类型的待处理项」+ 按钮「查看全部」（`data-testid="needs-you-filter-empty-clear"`，重置 `kindFilter='all'`）——不渲染空分组。
- 筛选切换/items 更新后保持 `kindFilter`（不强制重置）；旧模式（`items === undefined`）完全不渲染 chips、行为不变。
- 样式加入 `needsyou.css`（tokens only；chips 可换行，390px 无横向溢出）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/needsyou`
- `bash scripts/check.sh`

## 测试要求
- utils：`NEEDS_YOU_KIND_FILTERS` 含 8 项且 id 唯一；`countNeedsYouKinds` 各 kind 计数与 all；`filterNeedsYouItems` 过滤/全部/空。
- NeedsYouInbox：统一模式显示 chips 与计数；点击某 kind 只显示该分组/行且其它分组消失；工具条「共 N 项」保持不随筛选变化；筛选无结果显示「没有该类型的待处理项」并可「查看全部」恢复；旧模式（无 items）不显示 chips 且原用例通过。
- 不联网；不改白名单外文件。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
