# T2240-2 · 前端：信任阶梯 + 推演 + 信任回执

先读 `docs/workbench/tasks/v2.24.0/README.md` 的契约（§2–§4、§7 的 API 形状）。只改以下文件，不 commit / 不 push：

- `web/src/api/types.ts`
- `web/src/api/client.ts`
- `web/src/components/mainsession/PermissionPolicyModal.tsx`
- `web/src/components/mainsession/PermissionPolicyModal.test.tsx`
- `web/src/components/mainsession/MainSessionView.tsx`
- `web/src/components/mainsession/MainSessionView.test.tsx`
- `web/src/components/mainsession/permissionPanelsUtils.ts`
- `web/src/components/mainsession/permissionPanelsUtils.test.ts`
- `web/src/components/mainsession/permissionPanels.css`
- `web/src/components/mainsession/mainsession.css`

通用：CSS 只用 `var(--ao-*)` 变量，不新增 hex/rgba；保留 v2.23.0 全部 testid（`permission-auto-allow`、`permission-auto-allow-switch`、`permission-auto-allow-state`、`permission-auto-allow-error`、`main-session-auto-allow-switch`、`main-session-auto-allow-error`）与既有通过测试的行为；新 API 字段在类型里用可选（旧 mock 仍可编译）。

## 1. 类型与 API（`types.ts` / `client.ts`）

- 新增 `AgentPermissionForecast`、`AgentTrustReceipt`（按契约 §3、§4 字段，snake/camel 与后端一致）。
- `AgentPermissionSettings` 增加可选字段：`autoAllowHighRisk?: boolean`、`trustUntil?: string | null`、`trustRemainingSeconds?: number | null`、`trustExpired?: boolean`、`lastReceipt?: AgentTrustReceipt | null`。
- `AgentPermissionSettingsResponse` 增加可选：`forecast?: AgentPermissionForecast | null`、`receipt?: AgentTrustReceipt | null`。
- 新增 `AgentPermissionForecastResponse { ok: boolean; forecast: AgentPermissionForecast }` 与 `AgentPermissionSettingsBody { autoAllowAll: boolean; autoAllowHighRisk?: boolean; ttlMinutes?: number | null; sessionId?: string; windowDays?: number }`。
- `api.setPermissionSettings(body: AgentPermissionSettingsBody)`；新增 `api.getPermissionForecast(params?: { sessionId?: string; windowDays?: number })` → `GET /agent-sessions/permissions/forecast?...`（用 URLSearchParams，省略空值）。

## 2. 权限面板 `PermissionPolicyModal.tsx`

保留现有总开关卡片与全部 testid；升级为「信任阶梯」：

- **打开时**：照旧加载规则与设置；另调用 `getPermissionForecast({ sessionId })`（若 `typeof permissionPolicyApi.getPermissionForecast === 'function'`）。推演失败静默（不阻塞开关、不写 `permission-auto-allow-error`）。
- **总开关**（`permission-auto-allow-switch` / `permission-auto-allow-state` / `permission-auto-allow-warning` 不变）：默认关闭；点击开启 → `POST {autoAllowAll:true, autoAllowHighRisk: 当前档位(默认 true), ttlMinutes: 当前选择(默认 0), sessionId}`；点击关闭 → `POST {autoAllowAll:false}`，若响应带 `receipt` 则展示回执并同步 `lastReceipt`。开启/关闭都通过可选回调 `onSettingsChange?.(settings)` 通知父组件。
- **档位**（仅开启时显示，两个分段按钮）：
  - `permission-auto-allow-scope-all`：「全部（含高风险）」
  - `permission-auto-allow-scope-safe`：「仅低 / 中风险」
  - `aria-pressed` 反映当前 `autoAllowHighRisk !== false`；点击另一档 → `POST {autoAllowAll:true, autoAllowHighRisk:false|true, sessionId}`（**不传 `ttlMinutes`**，保留现有时限）。
- **时限**（仅开启时显示，三个按钮）：`permission-auto-allow-ttl-none`（不限时）/ `permission-auto-allow-ttl-30`（30 分钟）/ `permission-auto-allow-ttl-60`（1 小时），`aria-pressed` 反映当前选择（`!trustUntil` → none；`trustUntil && remaining <= 1800` → 30；`> 1800` → 60）。关闭状态下点击只记录待用选择；开启状态下点击 → `POST {autoAllowAll:true, ttlMinutes: 0|30|60, sessionId}`。
- **倒计时**（开启且 `trustUntil` 且剩余 > 0）：`data-testid="permission-auto-allow-countdown"`，文案 `信任剩余 mm:ss（到期自动恢复逐项确认）`；每秒递减（基于 `trustUntil` 与 `Date.now()` 计算，避免漂移）；到 0 → 重新 `GET` 设置（拿到 `lastReceipt`/`trustExpired`）并 `onAutoAllowAllChange?.(false)`、显示到期提示。
- **警示**（含现有 testid 的文案容器）：`autoAllowHighRisk !== false` 时保留原文案「已开启：所有工具请求（含高风险）都会自动放行，请仅在信任的本地任务期间使用。」；安全档时显示「已开启：低 / 中风险工具请求自动放行，高风险仍需你确认。」
- **推演卡片** `data-testid="permission-forecast"`（始终显示在总开关卡片下方）：
  - 标题「推演」；`permission-forecast-summary`：
    - `sampleSize === 0` → `过去 7 天暂无权限请求记录，暂无可推演的样本。`
    - 否则 → `按过去 {windowDays} 天（{scopeUsed==='session' ? '本会话' : '全部会话'}）{requests} 次请求推演：` +（全部档：`开启后约自动放行 {predicted.ifAutoAllowAll.autoAllowed} 次，其中高风险 {predicted.ifAutoAllowAll.autoAllowedHighRisk} 次`；安全档：`仅低 / 中风险约自动放行 {predicted.ifSafeOnly.autoAllowed} 次，仍有 {predicted.ifSafeOnly.stillAsk} 次高风险需你确认`）+（`avgDecisionSeconds != null` → `；过去人工平均等待 {n} 秒`）+ `。`
  - `permission-forecast-confidence`：`置信度：{none→无样本 / low→低 / medium→中 / high→高}`。
  - 工具分布（`byTool` 前几项）：`data-testid="permission-forecast-tool"`，如 `Bash ×3（高风险 2）`。
  - 档位切换时推演文案随 `autoAllowHighRisk` 变化（不需要重新请求）。
- **回执卡片** `data-testid="permission-trust-receipt"`：当 `lastReceipt`（来自设置加载、关闭响应或推演刷新）存在时显示：`上次信任回执：推演 {predictedRequests} 次（高风险 {predictedHighRisk}）· 实际自动放行 {actualAutoAllowed} 次（高风险 {actualHighRisk}）· 持续 {时长}`；`reason === 'expired'` 时前缀「信任到期自动收回 ·」。时长格式：`<60s → {n} 秒；<3600s → {n} 分钟；否则 {h} 小时 {m} 分钟`。
- 加载设置时同步 `autoAllowHighRisk`（缺省 true）、`trustUntil`、`trustRemainingSeconds`、`lastReceipt`、`trustExpired`；`trustExpired` 时总开关为关并显示到期提示（可用 `permission-auto-allow-error` 以外的 `role="status"` 文本，如 `permission-auto-allow-expired`：「上次信任已到期，已恢复逐项确认。」）。

## 3. 主会话 `MainSessionView.tsx`

- 状态：新增 `autoAllowHighRisk`（默认 true）、`trustUntil: string | null`、`trustRemainingSeconds: number | null`、`lastReceipt: AgentTrustReceipt | null`、`trustNotice: string`（到期/回执提示）。`applyPermissionSettings(settings)` 统一从 `AgentPermissionSettings` 更新上述状态（供加载、快捷开关、面板 `onSettingsChange` 复用）；加载设置失败保持关闭（同现状）。
- **Composer 快捷开关**（`main-session-auto-allow-switch` 不变）：开 → `POST {autoAllowAll:true}`（后端保留当前 `autoAllowHighRisk`；默认全部含高风险）；关 → `POST {autoAllowAll:false}`，响应有 `receipt` 时更新 `lastReceipt`。失败文案不变（`main-session-auto-allow-error`）。
- **状态徽标**（Composer 底部状态行）：
  - 开启时 `data-testid="main-session-trust-mode"`：`autoAllowHighRisk === false ? '仅低 / 中风险' : '含高风险'`。
  - 开启且 `trustUntil` 且剩余 > 0 时 `data-testid="main-session-trust-countdown"`：`信任剩余 mm:ss`（title/aria-label 含「到期自动恢复逐项确认」）；每秒基于 `trustUntil` 刷新；到 0 → 本地置 `autoAllowAll=false`、`trustUntil=null`、`trustNotice='信任已到期，已恢复逐项确认'` 并重新 GET 设置拿 `lastReceipt`（失败静默）。
  - 关闭且 `lastReceipt` 存在时 `data-testid="main-session-trust-receipt"`（`role="status"`）：`上次信任回执：推演 {predictedRequests}（高风险 {predictedHighRisk}）· 实际放行 {actualAutoAllowed}（高风险 {actualHighRisk}）`。
  - `trustNotice` 非空时 `data-testid="main-session-trust-notice"`（`role="status"`）。
- **自动应答兜底**（旧 host 会话）：仅当 `autoAllowAll` 为真；`autoAllowHighRisk === false` 时跳过 `entry.request.risk === 'high'` 的未解决请求（其余照旧去重 `allow`）。
- 把 `autoAllowAll`、`onAutoAllowAllChange`（现有）与新增 `onSettingsChange={applyPermissionSettings}` 传给 `PermissionPolicyModal`；面板关闭后父组件状态与面板一致（`[selectedSessionId]` 加载设置 effect 保持）。

## 4. 测试（Vitest）

更新 `PermissionPolicyModal.test.tsx` 与 `MainSessionView.test.tsx` 的 api mock：加入 `getPermissionForecast`（默认 `{ok:true, forecast: 一个 sampleSize=0 或小样本对象}`），`setPermissionSettings` 按 body 返回对应 settings（保留既有全部用例）。

新增用例至少覆盖：
- 面板：推演加载并显示 `permission-forecast-summary` / 置信度 / 工具分布；`sampleSize=0` 显示无样本文案；推演请求失败静默不影响开关；切到安全档调用 `setPermissionSettings({autoAllowAll:true, autoAllowHighRisk:false, sessionId})` 且警示文案切为低/中风险；选择 30 分钟开启时 body 带 `ttlMinutes:30`；开启且 `trustUntil` 时显示 `permission-auto-allow-countdown` 且在假时钟推进后到期自动刷新为关闭并通知父组件；关闭响应带 `receipt` 时显示 `permission-trust-receipt` 文案（含推演/实际数字）；`lastReceipt` 从设置加载时显示回执（`reason:'expired'` 前缀「信任到期自动收回」）。
- 主会话：加载 `autoAllowAll:true, autoAllowHighRisk:false` → 快捷开关 aria=true 且 `main-session-trust-mode` 文案「仅低 / 中风险」，且有高风险未解决权限请求时**不**自动调用 `respondAgentSessionPermission`，低/中风险请求仍自动 `allow`；`trustUntil` 未来时间显示 `main-session-trust-countdown`，假时钟到点后开关回 false 并显示 `main-session-trust-notice`/回执；关闭响应带 `receipt` → 显示 `main-session-trust-receipt`；`trustExpired:true` 加载 → 开关为关、显示到期提示。
- `permissionPanelsUtils.ts` 如有格式化/解析辅助（时长格式、倒计时格式、设置解析）加对应单测。

## 验收命令

```bash
cd web && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test --run src/components/mainsession && pnpm build
```

（或仓库根目录 `pnpm --dir web ...` 等价命令。）

完成后在最终回复里简述：改了哪些文件、关键 UI/交互点、测试数量与结果、遗留问题（如有）。
