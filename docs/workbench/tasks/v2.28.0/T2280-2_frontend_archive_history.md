# T2280-2 · 前端：策略新增两项 + 治理历史曲线

先读 `docs/workbench/tasks/v2.28.0/README.md` 的 §B。只改以下文件，不 commit / 不 push：

- `web/src/api/types.ts`
- `web/src/components/health/HealthPanel.tsx`
- `web/src/components/health/HealthPanel.test.tsx`
- `web/src/components/health/healthUtils.ts`
- `web/src/components/health/healthUtils.test.ts`
- `web/src/components/health/health.css`

（不改 `client.ts`：`getRetentionStorage` 响应类型已扩展；不改 `App.tsx` 与其它组件。）

## 要点

1. **类型**（types.ts）：`RetentionStorageResponse` 增加可选 `history?: RetentionHistoryEntry[]`；新增 `RetentionHistoryEntry`；`RetentionRunReport` 增加可选 `approvalLogsArchived/approvalLogsWouldArchive/approvalWorktreesArchived/approvalWorktreesWouldArchive/approvalFreedBytes/approvalWouldFreeBytes`（与后端 summary 字段一致）。
2. **策略表单**（沿用 v2.27 表单加载/校验/差异提交/恢复默认/提示）：新增 `retention-policy-approvalLogArchiveDays`（默认 7、范围 0..365）、`retention-policy-approvalWorktreeArchiveDays`（默认 14、范围 0..365）；标签「待验收/审批日志归档天数（0=关闭）」「待验收/审批工作树归档天数（0=关闭）」；bounds 来自响应；非法 → `retention-policy-error` 含「不合法」不发请求；保存差异时包含这两个键；回填与恢复默认同步。
3. **历史曲线**（storage 响应的 `history`）：
   - 区域 `data-testid="data-governance-history-section"`；空/缺失 → `data-testid="data-governance-history-empty"`（「暂无治理历史」）；
   - 非空：摘要 `data-testid="data-governance-history-summary"`（`healthUtils.summarizeGovernanceHistory(history)`）；迷你条取最近至多 12 条升序渲染 `data-testid="data-governance-history-bar"`（`<span title=...>`，title 含 `MM-DD HH:mm`、`formatBytes(totalBytes)`、cleanup 追加 `· 清理释放 {formatBytes(freedBytes)}`；高度按 `totalBytes/max` 归一化；cleanup 加类 `is-cleanup`；CSS 仅 `var(--ao-*)`）。
   - `summarizeGovernanceHistory(history)` 规则：空 → `暂无治理历史`；1 条 → `共 1 条记录：{formatBytes(totalBytes)}`；≥2 条 → `共 {n} 条记录：最近 {formatBytes(last.totalBytes)}，较最早 {+/-}{formatBytes(abs(delta))}（{±pct}%）`（delta 0 → `较最早 持平`；pct 四舍五入带符号，0 → `0%`），存在 cleanup 条目时追加 `；最近清理释放 {formatBytes(freedBytes)}`（取最后一条 cleanup 的 freedBytes）。
4. **报告文案**：`summarizeGovernanceReport` 按 §B.3 追加审批归档文案；证据（v2.27）与既有文案在无新字段时保持不变。
5. 保留 v2.27 全部 testid/文案/既有测试；CSS 只用 `var(--ao-*)`。

## 测试

`HealthPanel.test.tsx`（更新 mocks 含 `history` 的 storage 响应；保留既有）：
- 策略表单显示并回填两个新字段（7/14）；修改为 3/30 → 保存 POST overrides 含 `approvalLogArchiveDays:3, approvalWorktreeArchiveDays:30` 且不含其它默认键；恢复默认清空；非法（如 -1/366）前端拦截不请求。
- 历史区：空 → 空态文案；有 snapshot+cleanup 条目 → 摘要文案、bar 数量（最近 12 条上限）、cleanup bar 带 `is-cleanup`、title 含时间/字节/清理释放；storage 无 history 字段时按空处理。
- 报告文案：预览/执行报告含 `approvalLogsWouldArchive`/`approvalWorktreesArchived` 时追加对应文案；无新字段时与旧测试断言一致。
`healthUtils.test.ts`：`summarizeGovernanceHistory` 全部规则；`summarizeGovernanceReport` 新字段追加与旧字段兼容。

## 验收命令

```bash
pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check && pnpm --dir web test --run src/components/health src/components/mainsession && pnpm --dir web build
```

完成后回复：改了哪些文件、关键 UI/交互点、测试数量与结果、遗留问题（如有）。
