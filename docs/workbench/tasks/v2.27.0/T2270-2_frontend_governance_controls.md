# T2270-2 · 前端：治理台管控（工作树释放 + 留存策略设置 + 证据报告）

先读 `docs/workbench/tasks/v2.27.0/README.md` 的 §B。只改以下文件，不 commit / 不 push：

- `web/src/api/types.ts`
- `web/src/api/client.ts`
- `web/src/components/health/HealthPanel.tsx`
- `web/src/components/health/HealthPanel.test.tsx`
- `web/src/components/health/healthUtils.ts`
- `web/src/components/health/healthUtils.test.ts`
- `web/src/components/health/health.css`

通用：不改 `App.tsx` 与其它组件；CSS 只用 `var(--ao-*)`（不新增 hex/rgba）；保留 v2.26.0 全部 testid、文案与既有测试；新 API 调用用 `typeof api.<fn> === 'function'` 守卫；类型新字段用可选。

## 1. API（types.ts / client.ts）

- `RetentionPolicySettings` / `RetentionPolicySettingsResponse`（字段见 README §B）；`RetentionRunReport` 增加可选 `evidenceWouldPrune?: number`、`evidencePruned?: number`。
- client：`getRetentionSettings()` → GET `/data/retention/settings`（timeout 15000）；`setRetentionSettings(overrides: Record<string, number | boolean>)` → POST 同路径 body `{ overrides }`；工作树释放复用既有 `cleanupWorkbenchWorktrees(body)`。

## 2. HealthPanel 数据治理区扩展

在 v2.26 `GovernanceSection` 内新增两块（保留既有总览/类目/预览/执行/报告/错误）：

**工作树释放**（快照 `worktrees.count > 0 || worktrees.bytes > 0` 时显示 `data-testid="data-governance-worktrees"`）：
- 说明文案 + `data-testid="data-governance-worktree-preview"`（预览可释放）→ `cleanupWorkbenchWorktrees({ dryRun: true })` → `data-testid="data-governance-worktree-report"`（role=status）：「可释放 {plan.releaseWorktrees ?? eligible} 个工作树（{formatBytes(reclaimableBytes)}）、删除 {plan.deleteBranches ?? 0} 个分支；保留活跃运行 {keptActive} 个」；
- 预览成功后启用 `data-testid="data-governance-worktree-run"`（确认释放）→ `cleanupWorkbenchWorktrees({ dryRun: false })` → 报告「已释放 {released} 个工作树、删除 {branchesDeleted} 个分支」→ 成功后重新加载存储快照（与保留状态）；运行中 disabled + `aria-busy`；错误 `data-testid="data-governance-worktree-error"`（role=alert：「工作树预览失败，请重试」/「工作树释放失败，请重试」）。
- 返回体形状参见 `web/src/api/types.ts` 的 `WorktreeCleanupResponse`（含 `plan?: WorktreeCleanupPlan` 及 `released`/`branchesDeleted`/`keptActive` 等）；防御式读取缺省。

**留存策略设置**（`data-testid="data-governance-policy"`）：
- 治理区打开/刷新时加载 `getRetentionSettings()`（失败显示 `data-testid="data-governance-policy-error"` 不阻塞其余治理功能）；`data-testid="data-governance-policy-open"`（「策略设置」）展开/收起表单（或常显，但需保证点击 open 后表单可见）。
- 表单字段（初始取 `effective` 值；`bounds` 来自响应，缺省用内置范围）：数值输入 `retention-policy-keepRuns`、`retention-policy-logKeepFiles`、`retention-policy-logArchiveDays`、`retention-policy-archiveKeepCount`、`retention-policy-archiveMaxAgeDays`、`retention-policy-backupMaxAgeDays`、`retention-policy-bridgeStateMaxAgeDays`、`retention-policy-evidenceKeepDays`；复选框 `retention-policy-vacuumDatabases`；说明「保存后下次清理生效；与默认值相同的项不会写入覆盖」。
- `retention-policy-save`：校验（非空必须为整数且在 bounds 内，空视为默认；越界/非法 → `retention-policy-error` 文案含「不合法」且不发请求）→ 构造 overrides：只包含与 `effective`（或默认）不同的键（保留服务端已有的其它 override 键，避免被覆盖丢失：以加载时的 overrides 为基线，合并本次表单差异，移除与默认值相等的键；数字键与 `defaults[key]` 相等则不放）→ `setRetentionSettings(overrides)` → 成功 `retention-policy-saved`（role=status「策略已保存，下次清理生效」）并用响应 `effective`/`overrides` 刷新；失败 `retention-policy-error`「保存失败，请重试」。
- `retention-policy-reset`（「恢复默认」）→ `setRetentionSettings({})` → 成功刷新表单 + 提示；失败同上。

**报告文案**（`healthUtils.summarizeGovernanceReport`）：有 `evidenceWouldPrune > 0` 时预览追加 `；证据将清理 {n} 行`；有 `evidencePruned > 0` 时执行追加 `、证据清理 {n} 行`；无证据字段时输出与 v2.26 完全一致。

## 3. 测试

更新 `HealthPanel.test.tsx` mocks（加入 `getRetentionSettings`/`setRetentionSettings`/`cleanupWorkbenchWorktrees` 默认实现；保留全部既有用例），新增：
- 快照含工作树时显示工作树区；预览调用 `{dryRun:true}` 并展示报告、确认按钮预览后启用；确认调用 `{dryRun:false}` 展示结果并重载快照；预览/释放失败错误文案；
- 策略设置：加载并回填生效值；保存只提交差异（如把 evidenceKeepDays 从 14 改 7 → POST overrides 含 `evidenceKeepDays:7` 且不含其它默认键）；保留服务端其它 override 键；恢复默认 POST `{}`；前端校验失败（非数字/越界）不发请求并提示；API 失败提示；保存成功提示；加载失败只影响策略区；
- `healthUtils.test.ts`：summarize 追加证据文案与旧字段兼容；如有辅助（差异构造/校验）加单测。

## 验收命令

```bash
pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check && pnpm --dir web test --run src/components/health src/components/mainsession && pnpm --dir web build
```

完成后回复：改了哪些文件、关键 UI/交互点、测试数量与结果、遗留问题（如有）。
