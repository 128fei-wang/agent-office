# T98-2 · 审阅 / 返工前端（DeliveryCard + Needs You 升级项 + 跳转 + client/types）

## 目标
把 v1.98 的 AI 审阅与返工接到交付卡：新增「AI 审阅」按钮（调用 review API）、verdict 卡片 + findings、「发回返工」+ `n/3` + token 预算/历史 + 升级提示；Needs You 新增 `rework_exhausted` 标签/分组/跳转（跳交付卡）；`WorktreeBoard` 支持外部打开交付卡。

## 现有基础（先读，均在当前分支 v1.97.0 基线）
- `web/src/components/worktrees/DeliveryCard.tsx`（props：`delivery, loading?, error?, onRetry?, onClose?, onOpenWorker?, onOpenPr?, copyText?`）、`deliveryUtils.ts`（`DeliveryData`：`verdicts: unknown[]`、`rework:{attempts,max,history}`、`actions`；`normalizeDelivery`）、`DeliveryCard.test.tsx`、`deliveryUtils.test.ts`
- `web/src/components/needsyou/needsYouCenterUtils.ts`（`kindLabel/kindBadge/kindTone/groupNeedsYouItems/deepLinkLabel/actionLabel` 与 `needsYouCenterUtils.test.ts`）、`NeedsYouInbox.tsx`、`NeedsYouInbox.test.tsx`
- `web/src/components/worktrees/WorktreeBoard.tsx`（props 已含 `onOpenDelivery?: (codeRunId: string) => void`）与测试
- `web/src/App.tsx`：`WorktreeDeliveryModal` 包装组件（`delivery` state + `LazyDeliveryCard`）、`handleNeedsYouJump`（`view === 'worktrees'` 分支）、providers store（`useWorkspaceStore((s) => s.providers)`）
- `web/src/api/client.ts` / `types.ts`（`getWorkbenchDelivery`、`Delivery*` 类型写法）

## 文件白名单
- 改 `web/src/components/worktrees/DeliveryCard.tsx`、`deliveryUtils.ts`、`DeliveryCard.test.tsx`、`deliveryUtils.test.ts`
- 改 `web/src/components/needsyou/needsYouCenterUtils.ts`、`needsYouCenterUtils.test.ts`、`NeedsYouInbox.tsx`、`NeedsYouInbox.test.tsx`（按需）
- 改 `WorktreeBoard.tsx`（+测试，按需）、`App.tsx`、`api/client.ts`、`api/types.ts`
- 不改后端文件；不改其它组件

## 接口契约
### 后端接口（T98-3）
- `POST /extensions/workbench/review` `{codeRunId, providerId?, model?}` → 200 `{ok:true, verdict:{id, verdict:'approve'|'request_changes'|'comment', summary, findings:[{severity,file,line,body}], provider, model, tokensIn, tokensOut, createdAt}, rework:{attempts,max,maxAttempts,budgetTokens,spentTokens,history,verdicts,escalated,escalatedAt}}`；错误 `{error, code}`（409 `provider_not_configured`、502 `review_failed`、404 `not_found`）。
- `POST /extensions/workbench/rework` `{codeRunId, feedback?, verdictId?, source?}` → 200 `{ok:true, attempt, codeRunId, rework}`；409 `rework_limit_reached` / `rework_budget_exhausted`；502 `rework_start_failed`。
- `GET /extensions/workbench/delivery?codeRunId=` 的 `delivery.verdicts` / `delivery.rework` / `delivery.actions` 由 T98-3/4 回填（verdicts 数组形状同上；rework 含 `attempts/max/budgetTokens/spentTokens/history/escalated/escalatedAt`；actions 追加 `{id:'ai_review',label:'AI 审阅'}`、`{id:'request_rework',label:'发回返工'}`）。

### deliveryUtils.ts
- 导出 `interface DeliveryFinding { severity: string; file: string; line: number; body: string }` 与 `interface DeliveryVerdict { id: string; verdict: string; summary: string; findings: DeliveryFinding[]; provider: string; model: string; tokensIn: number; tokensOut: number; createdAt: string }`
- `DeliveryData.verdicts` 改为 `DeliveryVerdict[]`；`DeliveryData.rework` 增加可选 `budgetTokens?: number; spentTokens?: number; escalated?: boolean; escalatedAt?: string;`（`normalizeDelivery` 需安全规范化这些字段与 `verdicts`）。
- 新增：`verdictLabel(v)`（approve 通过 / request_changes 需修改 / comment 有建议）、`verdictTone(v)`、`reworkBudgetText(rework)`（`已用 X / Y tokens`，缺省 `已用 X tokens`）、`latestVerdict(verdicts)`、`buildReworkFeedback(verdict)`（纯文本：summary + findings）。

### DeliveryCard.tsx
- props 新增：`onReview?: (providerId?: string) => void | Promise<void>`、`onRequestRework?: (feedback?: string) => void | Promise<void>`、`reviewing?: boolean`、`reworking?: boolean`、`reviewError?: string`、`reworkError?: string`。
- 新增「AI 审阅」区（有 `onReview` 时显示）：
  - 按钮 `data-testid="delivery-ai-review"`（文字「AI 审阅」，`reviewing` 时「AI 审阅中…」并禁用）→ 调 `onReview()`。
  - `reviewError` 显示中文错误；无 Provider 时后端 409 的 message 直接展示。
  - verdict 列表：最新在前（倒序），每张卡片 `data-testid="delivery-verdict"`：徽标（`verdictLabel`）、summary、findings 列表（`[severity] file:line body`，空则「无具体问题」）、provider/model、tokens、时间。
  - 「发回返工」按钮 `data-testid="delivery-request-rework"`（有 `onRequestRework` 时显示；`reworking` 或 `rework.attempts >= rework.max` 时禁用；点击调 `onRequestRework(latestVerdict ? buildReworkFeedback(latestVerdict) : undefined)`）。
  - 返工进度：`data-testid="delivery-rework-progress"` 显示 `返工 <attempts>/<max>` + `reworkBudgetText` + history 最近 3 条（时间 + newCodeRunId 或 error）；`rework.escalated` 为真时显示升级提示 `data-testid="delivery-rework-escalated"`：「返工已达上限，已升级到 Needs You」。
  - `reworkError` 显示中文错误。

### needsYouCenterUtils.ts / NeedsYouInbox
- 新增 kind `rework_exhausted`：`kindLabel` → 返工升级；`kindBadge` → 返工；`kindTone` → 既有可用 tone（如 `'danger'` 或 `'warn'`，与现有 tone 类型一致）；`groupNeedsYouItems` 增加分组「返工升级」（放在最后）；`deepLinkLabel` 对 `view:'worktrees'` 且 `open:'delivery'` 返回「查看交付卡」；`actionLabel` 对 `action.id === 'view'` 保持「查看结果」即可。
- NeedsYouInbox 如需按 kind 渲染则同步；原有用例保持通过。

### App.tsx
- `WorktreeDeliveryModal`（或现有交付卡包装）：读取 `useWorkspaceStore` 的 providers，找已配置 provider（`configured` 为真，取第一个，或详情里的 `providerId`）；`onReview` 调 `api.reviewWorkbenchDelivery(codeRunId, { providerId })` 成功后重新拉取交付卡数据；`reviewing/reviewError` 状态；`onRequestRework` 调 `api.requestWorkbenchRework(codeRunId, { feedback, verdictId? })` 成功后重新拉取交付卡；`reworking/reworkError` 状态（409/502 的中文 message 直接展示）。错误信息格式沿用现有 `formatChangesError`/`formatLoadError` 风格或 `String(error.message)`。
- `handleNeedsYouJump`：`view === 'worktrees'` 且 `typeof deepLink?.codeRunId === 'string'` 时，打开工作树视图并调用现有打开交付卡逻辑（`openWorktreeDelivery(codeRunId)` 或等价），不再只是切到看板；若无 codeRunId 保持原行为。
- `WorktreeBoard.tsx`：如已有 `onOpenDelivery` 则无需改；确保 deepLink 的 codeRunId 能打开交付卡。

### client.ts / types.ts
- 新增 `reviewWorkbenchDelivery(codeRunId: string, body?: { providerId?: string; model?: string })` → `POST /extensions/workbench/review`；`requestWorkbenchRework(codeRunId: string, body?: { feedback?: string; verdictId?: string; source?: string })` → `POST /extensions/workbench/rework`；请求写法参考 `getWorkbenchDelivery`（同一 `/extensions/workbench/*` 风格）。
- `types.ts` 增加 `DeliveryVerdict` / `DeliveryFinding` / `ReviewDeliveryResponse` / `ReworkDeliveryResponse`（与 deliveryUtils 对齐，避免循环依赖：类型可重复声明）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees src/components/needsyou`
- `bash scripts/check.sh`

## 测试要求
- deliveryUtils：normalizeDelivery 规范化 verdicts/rework 新字段（缺省安全）；verdictLabel/verdictTone/reworkBudgetText/latestVerdict/buildReworkFeedback。
- DeliveryCard：无 onReview 不显示 AI 审阅区；点击 AI 审阅调 onReview；reviewing 禁用；reviewError 显示；verdict 卡片（findings、无 findings 文案）；发回返工调 onRequestRework（带 verdict 反馈文本/无 verdict 时 undefined）；attempts >= max 禁用；进度/预算/历史/升级提示；reworkError 显示。
- needsYouCenterUtils：`rework_exhausted` 的 label/badge/分组/`deepLinkLabel`（`{view:'worktrees', codeRunId, open:'delivery'}` → 查看交付卡）。
- 不改白名单外文件；不联网、不接真实 bridge。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
