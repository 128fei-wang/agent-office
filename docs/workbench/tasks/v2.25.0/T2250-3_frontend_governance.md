# T2250-3 · 前端：数据治理区 + 上下文治理（等级/账本/预算设置）

先读 `docs/workbench/tasks/v2.25.0/README.md` 的 §A2（响应形状）与 §C。只改以下文件，不 commit / 不 push：

- `web/src/api/types.ts`
- `web/src/api/client.ts`
- `web/src/components/health/HealthPanel.tsx`
- `web/src/components/health/HealthPanel.test.tsx`
- `web/src/components/health/healthUtils.ts`
- `web/src/components/health/healthUtils.test.ts`
- `web/src/components/health/health.css`
- `web/src/components/mainsession/ContextMeter.tsx`
- `web/src/components/mainsession/ContextMeter.test.tsx`
- `web/src/components/mainsession/ContextBudgetModal.tsx`（新）
- `web/src/components/mainsession/ContextBudgetModal.test.tsx`（新）
- `web/src/components/mainsession/quickAsk.css`

通用：不改 `App.tsx`、命令面板、其它组件；CSS 只用 `var(--ao-*)`（不新增 hex/rgba）；保留既有 testid、可访问名与全部既有测试行为；新 API 字段可选以兼容旧 mock；`typeof api.<newFn> === 'function'` 守卫新端点，避免旧 mock 崩。

## 1. API（types.ts / client.ts）

- 类型见 README §C：`RetentionStorageCategory`、`RetentionStorageSnapshot`、`RetentionStorageResponse`、`RetentionRunBody`、`RetentionRunReport`、`RetentionRunResponse`、`AgentContextSettings`、`AgentContextSettingsResponse`、`AgentContextLedgerTurn`、`AgentContextLedger`；扩展现有 `AgentSessionContext`（新增可选 `level`、`warnRatio`、`criticalRatio`、`recommendedAction`、`ledger`）。
- client：`getRetentionStorage()` → GET `/data/retention/storage`（timeout 45000）；`getRetentionStatus()` → GET `/data/retention`；`runRetention(body: RetentionRunBody)` → POST `/data/retention/run`（timeout 60000，body 至少含 `dryRun`/`confirm`/`categories`）；`getContextSettings()` → GET `/agent-sessions/context/settings`；`setContextSettings(patch: Partial<AgentContextSettings>)` → POST 同路径（timeout 15000）。均返回 response 类型。

## 2. HealthPanel 内「数据治理」区

- 在 HealthPanel 主体健康 sections 之后渲染（HealthPanel 内部实现即可，不改 App）；标题「数据治理」、说明「管理本机存储占用；执行前先预览，确认后才会删除归档 / 备份 / 临时状态并 VACUUM 数据库」。
- 打开面板与点击 `health-refresh` 时并行加载 `getRetentionStorage()` 与 `getRetentionStatus()`（守卫函数存在；两者任一失败只设置治理区错误，不影响健康报告）。
- 展示：`data-testid="data-governance-total"`（`formatBytes(totalBytes) · {totalFiles} 个文件`）；类目列表 `data-testid="data-governance-category-<key>"` 按 bytes 降序（含标签、`formatBytes(bytes)`、`count`，可治理类目带「可治理」标记，有 hint 的类目展示 hint 文案，例如 worktrees 的提示指向「工作树看板 → 清理旧工作树」）。
- 按钮：`data-governance-refresh`（重载快照）；`data-governance-preview`（预览：`runRetention({ dryRun: true })`）；`data-governance-run`（确认执行：`runRetention({ dryRun: false, confirm: true })`，仅在一次成功预览后启用，预览内容变化不影响；执行成功后重载快照与保留状态）。运行中按钮 disabled + `aria-busy`。
- 报告 `data-testid="data-governance-report"`（`role="status"`）：用 `summarizeGovernanceReport(report)` 生成（dryRun：`预览：可释放 {bytes}（归档 N、备份 N、桥状态 N）；日志将归档 N 个 / 轮转 N 个`；执行：`已释放 {bytes}（归档 N、备份 N、桥状态 N、数据库 VACUUM N：{before} → {after}）；日志归档 N 个、轮转 N 个`；`errors` 非空追加 `；错误：…`）。
- 错误 `data-testid="data-governance-error"`（`role="alert"`）：「数据治理加载失败」/「数据治理操作失败，请重试」。加载中 `data-governance-loading`。
- `healthUtils.ts`：`formatBytes`、`summarizeGovernanceReport`（纯函数）+ 单测。

## 3. ContextMeter + ContextBudgetModal

- 兼容旧 context 数据：缺 `level` 时用 `usageRatio` 与默认 0.7/0.9 推导；缺 `ledger` 时按无账本处理。
- 胶囊/进度条使用 level（`data-level`），warn/critical 时显示 `data-testid="context-meter-level"`：「上下文偏高」/「上下文接近上限」；保留既有 testid 与文案格式（`上下文 ≈ X / Y · 来源`）。
- 详情浮层新增：
  - 账本 `data-testid="context-ledger"`（`ledger.turns > 0`）：`回合 {turns} · 输入 {formatTokens(inputTokens)} · 输出 {formatTokens(outputTokens)} · 累计费用 {formatCostUsd(costUsd)}`、`峰值输入 {formatTokens(peakInputTokens)} · 平均输入 {formatTokens(avgInputTokens)}`、`data-testid="context-ledger-history"`（每项一条按 totalTokens 相对最大值设置宽度的 CSS mini bar，title 含 token 数；空 history 不渲染）；`turns === 0` 时 `data-testid="context-ledger-empty"`：「暂无用量账本（等待首个回合上报 usage）」。
  - 建议：`recommendedAction !== 'none'`（或 level 为 warn/critical）时 `data-testid="context-meter-advice"`（warn：「上下文偏高，建议准备交接」；critical：「上下文接近上限，建议立即交接」），并高亮现有交接入口（给该按钮加 `data-testid="context-meter-handoff-cta"`，点击行为沿用 `handleOpenHandoff`）。
  - 按钮 `data-testid="context-budget-open"`（「预算设置」）→ 打开 `ContextBudgetModal`。
- `ContextBudgetModal.tsx`：用现有 `Modal`；打开时 `getContextSettings()` 加载（失败显示 `context-budget-error`「设置加载失败」+ `context-budget-retry`）；输入 `context-budget-tokens`、`context-budget-handoff`、`context-budget-warn`、`context-budget-critical`；预设按钮 `context-budget-preset-16000|32000|64000|128000|200000`（点击填入 tokens）；保存 `context-budget-save`：前端校验（数字、`budgetTokens` 1024..2000000、`handoffBudgetTokens` 1024..200000、`warnRatio` 0.1..0.95、`criticalRatio` 0.15..1.0 且 > warnRatio，不合法 → `context-budget-error` 文案含「不合法」且不发请求）→ `api.setContextSettings({...})` → 成功 `onSaved(settings)` 并关闭；失败 → `context-budget-error`「保存失败，请重试」；关闭/取消 `context-budget-cancel`。加载中 `context-budget-loading`。
- ContextMeter `onSaved` 后重新拉取 context（刷新预算/等级）。

## 4. 测试

更新 `HealthPanel.test.tsx` mock（加入 `getRetentionStorage`/`getRetentionStatus`/`runRetention` 默认实现；保留全部既有用例），新增：治理区渲染总量/类目/hint、预览调用 `{dryRun:true}` 并展示报告、执行按钮预览后启用并调用 `{dryRun:false, confirm:true}`、执行后重新加载快照、加载失败只影响治理区、运行失败错误文案。
`healthUtils.test.ts`：`formatBytes`（B/KB/MB/GB/边界 0）、`summarizeGovernanceReport`（预览/执行/带 errors）。
`ContextMeter.test.tsx`（保留既有）：warn/critical 徽标与 `data-level`、建议文案与交接按钮、账本数字/历史条、无账本文案、预算弹窗打开保存后重新拉取 context、旧数据兼容。
`ContextBudgetModal.test.tsx`：加载并填充、预设按钮、保存成功调用 setContextSettings、前端校验失败不发请求、API 失败提示、关闭/取消。

## 验收命令

```bash
pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check && pnpm --dir web test --run src/components/health src/components/mainsession && pnpm --dir web build
```

完成后回复：改了哪些文件、关键 UI/交互点、测试数量与结果、遗留问题（如有）。
