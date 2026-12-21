# T93-4 · v1.93 接线 + 真实 bridge E2E（Wave 2，依赖 T93-1/2/3 已合入）

## 目标
把 T93-1 后端与 T93-2/T93-3 前端组件接到 `MainSessionView` 与 API client；新增真实 bridge 浏览器 E2E `real-bridge-quick-ask.mjs` 并登记 `scripts/check-web.sh`；补 `MainSessionView` 集成测试。

## 现有基础（先读）
- `web/src/api/client.ts`（`api` 对象方法风格、`request<T>()`）、`web/src/api/types.ts`（类型风格）。
- `web/src/components/mainsession/MainSessionView.tsx`：header 按钮（`data-testid="main-session-*"`）、`selectedSession`、懒加载弹层挂载方式；`MainSessionView.test.tsx`。
- T93-1 新增接口：`GET /agent-sessions/<id>/context`、`POST /agent-sessions/<id>/quick-ask`、`POST /agent-sessions/<id>/handoff`（错误码 `provider_not_configured`/`quick_ask_failed`/`bad_handoff_budget`/`bad_request`）。
- T93-2 组件：`QuickAskPanel`（props `{open, sessionId, sessionTitle?, ask, onClose}`）、`ContextMeter`（props `{sessionId, loadContext, onOpenHandoff?, refreshKey?}`）。
- T93-3 组件：`SessionHandoffDialog`（props `{open, sessionId, session, buildHandoff, newSession, onClose, onCreated?}`）。
- E2E 样板：`web/tests/e2e/real-bridge-main-session.mjs`、`web/tests/e2e/real-bridge-harness.mjs`（`isolatedEnv`、`startBridge`、`startServe`、`launchBrowser`、`bridgeRequest`、`makeGitRepo`、`writeExecutable`、`stopTrackedRunners` 等）。

## 文件白名单
- 修改：`web/src/api/client.ts`（仅追加方法）、`web/src/api/types.ts`（仅追加类型）、`web/src/components/mainsession/MainSessionView.tsx`（仅接入 header 入口 + 弹层 + state）、`web/src/components/mainsession/MainSessionView.test.tsx`（追加用例）、`scripts/check-web.sh`（登记新 E2E）
- 新建：`web/tests/e2e/real-bridge-quick-ask.mjs`
- 禁止：改后端文件（T93-1 已交付）；改其他组件/样式（除非组件导出缺失时由主线程处理）；commit/push。

## 接线契约
1. `api/client.ts` 追加：
   - `getAgentSessionContext: (id) => request<AgentSessionContextResponse>('/agent-sessions/<id>/context', {timeoutMs: 15000})`
   - `quickAskAgentSession: (id, body: {question: string; providerId?: string; model?: string; budgetTokens?: number}) => request<QuickAskAgentSessionResponse>('/agent-sessions/<id>/quick-ask', {method:'POST', body, timeoutMs: 60000})`
   - `buildAgentSessionHandoff: (id, body: {budgetTokens?: number} = {}) => request<AgentSessionHandoffResponse>('/agent-sessions/<id>/handoff', {method:'POST', body, timeoutMs: 30000})`
   - `api/types.ts`：`AgentSessionContext`、`AgentSessionContextResponse`、`QuickAskAgentSessionRequest/Response`、`AgentSessionHandoff`、`AgentSessionHandoffResponse`（字段与后端 JSON 一致）。
2. `MainSessionView.tsx`：
   - state：`quickAskOpen`、`handoffOpen`（切换会话时关闭）；header meta/按钮区加「快问快答」按钮（`data-testid="main-session-quick-ask-open"`）与 `<ContextMeter sessionId={selectedSession.id} loadContext={(id)=>api.getAgentSessionContext(id).then(r=>r.context)} onOpenHandoff={()=>{setQuickAskOpen(false); setHandoffOpen(true);}} />`（仅在已选会话且未归档时显示）。
   - 挂载：`<QuickAskPanel open={quickAskOpen} sessionId={selectedSession.id} sessionTitle={selectedSession.title} ask={async (id, question) => (await api.quickAskAgentSession(id, {question})).…} onClose={()=>setQuickAskOpen(false)} />`（把响应映射为 `QuickAskResultView`，确保 `tokensIn/tokensOut/durationMs/model/provider/pack` 透传）。
   - 挂载 `<SessionHandoffDialog …>`：`buildHandoff={(id, budget) => api.buildAgentSessionHandoff(id, {budgetTokens: budget}).then(r=>r.handoff)}`；`newSession={async (input) => { const created = await api.createAgentSession({workspaceId: selectedSession.workspaceId, agentKind: input.agentKind, title: input.title, model: input.model || undefined, effort: input.effort || undefined, permissionMode: selectedSession.permissionMode, providerId: selectedSession.providerId}); const newId = created.session.id; await api.sendAgentSessionMessage(newId, {text: input.handoffText, mode: 'queue'}); return {sessionId: newId}; }}`；`onCreated` 后刷新会话列表并选中新会话（复用现有 select/refresh 逻辑；若发送首条失败要让错误冒泡给对话框显示「会话已创建，但首条交接消息发送失败」类信息——可在 newSession 里捕获并抛出带 newId 的中文错误；不要吞错）。
   - 不改原有会话/消息/审批/派工/文件/终端/改动逻辑；`mainsession.css` 如必须追加样式请只用 tokens 变量（优先复用 T93-2 的 `quickAsk.css`）。
3. 集成测试（`MainSessionView.test.tsx` 追加）：点击「快问快答」打开面板；仪表渲染（mock `getAgentSessionContext`）；提交问题调用 `quickAskAgentSession` 并显示回答；「生成交接」打开对话框；用交接新建会话调用 `createAgentSession` 再 `sendAgentSessionMessage`（断言顺序与文本）。

## 真实 bridge E2E：`web/tests/e2e/real-bridge-quick-ask.mjs`
参照 `real-bridge-main-session.mjs` 的临时 state/临时端口/临时仓库/fake CLI 模式，**不碰真实 `~/.agent-office`**：
- fake Claude CLI：在现有 fake 脚本基础上支持 `LONG_HISTORY` 触发（输出 ≥150 条 `assistant_text` 以及若干 `tool_use`/`tool_result`，并在 `result` 事件带 `usage: {input_tokens, cache_read_input_tokens, output_tokens}`），使 `/events` 累计 200+ 事件；正常 prompt 回复简短文本。
- 本地 mock Provider HTTP 服务（Node `http.createServer`，OpenAI 兼容 `POST /v1/chat/completions`）：记录收到的请求体（messages 文本）并返回固定回答（如 `当前进展：…`）。
- 通过真实 bridge HTTP 配置 provider（`POST /providers/openai/configure`，baseUrl 指向 mock、apiKey 用临时假值，不落真实 state）。
- 浏览器流程：创建 workspace + 主会话（supervised/auto-edits 按现有样板）→ 发送触发长历史的 prompt → 等 turn 完成 → 断言 `GET /agent-sessions/<id>/events` 事件数 ≥200 → 页面 context meter 显示数字（`data-testid="context-meter"` 文本含 `上下文` 与数字）→ 打开「快问快答」→ 输入问题提交 → mock Provider 收到请求（记录 prompt 总字符长度，断言不含只在历史中间出现的长标记 `SECRET_MIDDLE_MARKER` 或断言其估算 tokens ≤ 预算）→ 面板显示回答（`data-testid="quick-ask-answer"`）→ 记录提交前后主会话事件 `lastSeq`/`user_message` 数量：**不得新增 `user_message`** → 关闭面板 → 点仪表「生成交接」→ 对话框显示交接文本（`handoff-text` 含「原请求」与首条提示词关键句）与统计 → 点「用此交接新建会话」→ 出现新会话（或提示成功）：通过 bridge `GET /agent-sessions` 确认新增会话，`GET /agent-sessions/<newId>/events` 第一条 `user_message.text` 包含交接文本与原请求关键句 → 390px 无横向溢出 → 零 console error / pageerror。
- 结束清理所有进程与临时目录（沿用 `stopProcess`/`stopTrackedRunners`）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/mainsession`
- `AO_SKIP_WEB_BUILD=1 node web/tests/e2e/real-bridge-quick-ask.mjs`（或按 `real-bridge-main-session.mjs` 的启动方式带 `CHROME_BIN`）
- `bash scripts/check.sh`（bridge 行数 ≤ 21564）

## 交付格式
变更文件清单 / 各验收命令输出 / E2E 关键断言摘要 / 未完成与风险。

## 环境准备（W1 worktree）
- worktree 无 `web/node_modules`：先执行 `export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH" && pnpm --dir web install --frozen-lockfile`（不要修改 lockfile）。
