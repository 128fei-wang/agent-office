# T95-3 · v1.95 计数/通知接线 + 真实 bridge E2E（Wave 2，依赖 T95-1/2 已合入）

## 目标
把统一 Needs You（`GET /extensions/needs-you`）接到 App 顶栏计数、收件箱与通知：每 10s 轮询（打开收件箱即时刷新），失败回落旧 `collectAttention(transcript)` 计数；顶栏计数 = `counts.total`；本地存储 `agent-office.needs-you-seen.v1`、`agent-office.needs-you-mute.v1`；通知仅在 `document.hidden || !document.hasFocus()` 且未静音时发；深链跳转对应面板/会话。新增真实 bridge E2E `real-bridge-needs-you.mjs` 并登记 `scripts/check-web.sh`。

## 现有基础（先读）
- `web/src/App.tsx`：`attention = collectAttention(transcript)`、`needsYouCount = countAttention(attention)`（约 294-295 行）；`openNeedsYou()`、`needsYouOpen/needsYouMounted`、`workflowAsks` 拉取（约 491-520）；`<LazyNeedsYouInbox …>`（约 1059-1069）；`WorkspaceHeader needsYouCount`；`mainModeDecidedRef` / `setMainSessionMode` / `timelineOpen` / `workflowsOpen` / `ecosystemOpen` / `worktreesOpen` / `modalOpen`；v1.94 `openWorktreeCard` 里写 `agent-office.main-session.selected` + URL `?session=` + `mainSessionNonce` 的选会话写法。
- T95-2 已交付 `NeedsYouInbox.tsx` 新 props：`items?, loading?, error?, seenIds?, muted?, onRefresh?, onMarkAllRead?, onToggleMute?, onJump?`；`needsYouCenterUtils.ts` 导出 `NeedsYouItem / NeedsYouResponse / normalizeNeedsYouResponse / …`（`items === undefined` 时保持旧 transcript 渲染）。
- `web/src/utils/notifications.ts`：现有本地通知导出（`NotificationKind = 'gate'|'waiting'|'workflow_ask'|'session_permission'`、候选/已发 seen keys、`LOCAL_NOTIFICATION_*` 常量等；先读完现有 export 再改）。
- `web/src/api/client.ts`（`request<T>` 风格）、`web/src/api/types.ts`。
- E2E 样板：`real-bridge-main-session.mjs`（主会话审批权限 fake CLI）、`real-bridge-workflows.mjs`（创建 ask 工作流并启动/回答）、`real-bridge-writes.mjs`（失败 Worker/重试）、`real-bridge-harness.mjs`。

## 文件白名单
- 修改：`web/src/App.tsx`、`web/src/utils/notifications.ts`（可加测试文件 `web/src/utils/notifications.test.ts` 追加用例）、`web/src/api/client.ts`（仅追加方法）、`web/src/api/types.ts`（仅追加类型）、`scripts/check-web.sh`（登记新 E2E）
- 新建：`web/tests/e2e/real-bridge-needs-you.mjs`
- 禁止：改 T95-1/T95-2 已交付文件；改后端；commit/push。

## 接线契约
1. `api/types.ts`：`NeedsYouItem`、`NeedsYouCounts`、`NeedsYouResponse`（字段同 T95-1）；`api/client.ts`：`getNeedsYou: () => request<NeedsYouResponse>('/extensions/needs-you', { timeoutMs: 15000 })`。
2. `utils/notifications.ts`：新增统一候选构建（e.g. `collectNeedsYouNotificationCandidates(items, seenKeys)`）：未读/未 seen 的每个 item → candidate（key `needs-you:<id>`，kind 映射 permission→`session_permission`、gate→`gate`、workflow_ask→`workflow_ask`、dispatch_failed/dispatch_waiting→`waiting`），保留现有导出与旧测试；发通知处收紧为仅 `document.hidden || !document.hasFocus()` 且 `!muted`。
3. `App.tsx`：
   - state：`needsYouData`（`NeedsYouResponse | null`）、`needsYouLoading`、`needsYouError`、`needsYouSeenIds`（初始化 localStorage `agent-office.needs-you-seen.v1`，JSON 字符串数组，上限 300）、`needsYouMuted`（`agent-office.needs-you-mute.v1` `'1'`）；挂载即拉取 + 每 10s 轮询（不可重叠）；`needsYouOpen` 打开时立即拉一次。
   - 计数：`unifiedNeedsYou = needsYouData && !needsYouError ? needsYouData : null`；`needsYouCount = unifiedNeedsYou ? unifiedNeedsYou.counts.total : countAttention(attention)`（失败/首次加载回落旧逻辑）；顶栏 `needsYouCount` 与收件箱同源。
   - 收件箱 props：`items={needsYouData ? needsYouData.items : undefined}`（仅拿到数据后传；否则走旧兼容渲染）、`loading={needsYouLoading}`、`error={needsYouError}`、`seenIds={needsYouSeenIds}`、`muted={needsYouMuted}`、`onRefresh={…}`、`onMarkAllRead`（把当前全部 item id 并入 seen 并写 localStorage）、`onToggleMute`（切换 + 写 localStorage）、`onJump={handleNeedsYouJump}`。
   - `handleNeedsYouJump(item)`：`deepLink.view === 'main'` → 关收件箱、`setMainSessionMode(true)`、`mainModeDecidedRef.current = true`、写 `agent-office.main-session.selected` + URL `?session=<sessionId>`、`setMainSessionNonce(n=>n+1)`（复用 v1.94 写法）；`'worktrees'` → 关收件箱、`setWorktreesOpen(true)`（其他视图关闭）；`'workflows'` → 关收件箱、`setWorkflowsOpen(true)`。
   - 通知：窗口隐藏/失焦且未静音时，对新 items 走现有通知流程（已 seen 不发；点击通知 `openNeedsYou()`）。
4. E2E `web/tests/e2e/real-bridge-needs-you.mjs`（临时 state/端口/仓库 + fake CLI，不碰真实 `~/.agent-office`）：
   - 同时制造 3 类待处理：① 主会话审批权限（创建主会话触发需审批 Bash，参考 `real-bridge-main-session.mjs`）；② 工作流 pending ask（创建含 ask 步骤工作流并启动，参考 `real-bridge-workflows.mjs`）；③ 失败 Worker（参考 `real-bridge-writes.mjs` 的失败 dispatch 或 API 制造）。
   - 浏览器：打开 `/` → 顶栏显示「需要你处理（3 项）」→ 打开收件箱看到 3 项/分区（徽标 审批/提问/失败 或 工作流）→ 逐个处理后（审批允许、ask 回答、失败重试/停止）→ 轮询计数归 0 → 顶栏计数 0 → 390px 无横向溢出 → 零 console/page error。
   - `scripts/check-web.sh` 的浏览器分支、summary、skip 登记 `真实 bridge Needs You E2E`。
5. 单测：`pnpm --dir web test --run` 全量通过；为 notifications 新候选构建/窗口聚焦与静音判断补单测。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check && pnpm --dir web test --run`
- `CHROME_BIN=... AO_SKIP_WEB_BUILD=1 node web/tests/e2e/real-bridge-needs-you.mjs`
- `bash scripts/check.sh`

## 环境准备（W2 worktree）
`export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH" && pnpm --dir web install --frozen-lockfile`（不改 lockfile）。

## 交付格式
变更文件清单 / 各验收命令输出 / E2E 关键断言摘要 / 未完成与风险。
