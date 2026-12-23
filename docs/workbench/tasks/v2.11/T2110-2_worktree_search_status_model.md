# T2110-2 · 工作树看板搜索扩展：中文状态标签（待验收 / 失败 / 已完成…）与模型名也可命中

## 背景
`filterWorktreeCards`（`worktreeUtils.ts`）搜索字段只有 `title`、`branch`、`agentName`、`agentKind`；卡片上显示的中文状态标签（`STATUS_LABELS`）与模型名（卡片 agent 行展示 `card.model`）搜不到。用户看着卡片写「待验收」「失败」「opus」在搜索框里却无结果。

## 目标
`filterWorktreeCards` 的匹配字段增加 `card.model` 与 `STATUS_LABELS[card.status]`（中文状态标签），其余逻辑（状态 chip 过滤、trim、大小写不敏感、空查询返回全部）不变。

## 现有基础（先读）
- `web/src/components/worktrees/worktreeUtils.ts`：`const STATUS_LABELS: Record<WorktreeStatus, string> = { working: '进行中', blocked: '需处理', review: '待验收', done: '已完成', failed: '失败', idle: '空闲' }`（~173）；`filterWorktreeCards(cards, { status, query })`（~405）：`const fields = [card.title, card.branch, card.agentName, card.agentKind];`。
- `WorktreeCardData { …, agentName?, agentKind?, model?, status, … }`。
- `worktreeUtils.test.ts`（~513 起 `filterWorktreeCards 组合状态与查询过滤` 等）。

## 文件白名单
- 改 `web/src/components/worktrees/worktreeUtils.ts`、`worktreeUtils.test.ts`
- 不改其它文件（不改 `WorktreeBoard.tsx`、`WorktreeCard.tsx`）

## 接口契约
```ts
const fields = [card.title, card.branch, card.agentName, card.agentKind, card.model, STATUS_LABELS[card.status]];
```
- 保持现有 `typeof value === 'string' && value.toLowerCase().includes(query)` 判定（STATUS_LABELS 值恒为字符串）；`query` 仍 `trim().toLowerCase()`。
- 不改变 `status` 过滤（`matchesWorktreeStatus`）与返回顺序；不改函数签名。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 测试要求（`worktreeUtils.test.ts`）
- 新增：某卡 `status: 'review'` → `filterWorktreeCards(cards, { status:'all', query:'待验收' })` 命中该卡（且不命中其它状态卡）；`status: 'failed'` 搜索「失败」命中；`query: '已完成'` 命中 done 卡。
- 某卡 `model: 'opus-4'` → `query: 'opus'` 命中该卡。
- 组合：`status:'all', query:'待验收'` 与 chip 状态过滤叠加仍正确（如 `status:'failed'` + `query:'待验收'` 不命中任何 review 卡）。
- 现有断言全部保持通过（若有用例假设搜索状态词不命中，按新行为更新）；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
