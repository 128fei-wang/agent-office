# T96-5 · v1.96 外部 Agent 接线 + 真实 bridge E2E（Wave 3，依赖 T96-1..4 已合入）

## 目标
把外部 Agent 面板接到工作台：顶部「添加外部 Agent」入口、API client/types、App 状态与轮询、Needs You 的 `external_result` 标签与跳转；新增真实 bridge 浏览器 E2E `real-bridge-external-agent.mjs` 并登记 `check-web.sh`。

## 现有基础（先读）
- `web/src/components/shell/WorkspaceHeader.tsx`（桌面 + 移动端「主机、配对与放置」按钮附近，~第 600-820 行）
- `web/src/App.tsx`（`RemoteHostsModal` 的 lazy/挂载/状态写法；`handleNeedsYouJump`；Needs You 10s 轮询）
- `web/src/components/needsyou/needsYouCenterUtils.ts`（`kindLabel/kindBadge/kindTone/groupNeedsYouItems/deepLinkLabel/actionLabel` + 测试）
- `web/src/components/external/ExternalAgentsPanel.tsx`、`externalAgentsUtils.ts`（T96-4 产物）
- `web/src/api/client.ts` / `types.ts`（`getNeedsYou`、`listWorkbenchWorktrees` 写法）
- `web/tests/e2e/real-bridge-needs-you.mjs`（真实 bridge + 临时 state + fake agent 可执行文件 + 浏览器写法）、`scripts/check-web.sh`（E2E 登记）

## 文件白名单
- 改 `web/src/components/shell/WorkspaceHeader.tsx`（+ `WorkspaceHeader.test.tsx`）
- 改 `web/src/App.tsx`（状态/轮询/挂载/跳转）
- 改 `web/src/api/client.ts`、`web/src/api/types.ts`
- 改 `web/src/components/needsyou/needsYouCenterUtils.ts`（+ 对应测试）
- 新建 `web/tests/e2e/real-bridge-external-agent.mjs`；改 `scripts/check-web.sh`
- 其它受影响的既有测试可更新（不得改产品行为范围外代码）

## 接线契约
- 后端接口（T96-3）：
  - `GET /extensions/external-agents` → `{ok, server:{running,host,port,baseUrl}, agents, invites, tasks}`
  - `POST /extensions/external-agents/invites` `{baseUrl?}` → 201 `{ok, invite, baseUrl, instruction}`
  - `POST /extensions/external-agents/invites/<id>/revoke` → `{ok, invite}`
  - `POST /extensions/external-agents/agents/<id>/remove` → `{ok, removed}`
  - `POST /extensions/external-agents/tasks` `{agentId, title, prompt}` → 201 `{ok, task}`
  - `GET /extensions/external-agents/tasks?agentId=&limit=` → `{ok, tasks}`
  - `POST /extensions/external-agents/tasks/<id>/ack` → `{ok, task}`
  - Needs You item：`kind:"external_result"`、`source:"external_agents"`、`deepLink:{view:"external", agentId, taskId}`
- `client.ts` 方法：`getExternalAgentsStatus()`、`createExternalAgentInvite(baseUrl?)`、`revokeExternalAgentInvite(id)`、`removeExternalAgent(id)`、`dispatchExternalAgentTask({agentId,title,prompt})`、`listExternalAgentTasks(agentId?)`、`ackExternalAgentTask(id)`；`types.ts` 增加对应 `ExternalAgent*` 类型（与 `externalAgentsUtils.ts` 的 `ExternalAgentInfo/Invite/Task/ServerStatus` 形状一致）。
- `WorkspaceHeader.tsx`：新增可选 prop `onOpenExternalAgents?: () => void`；提供时在桌面与移动端导航里渲染按钮（`data-testid="open-external-agents"`，`aria-label="添加外部 Agent"`，文字「添加外部 Agent」）。
- `App.tsx`：
  - 新增 `externalAgentsOpen` 及面板数据/加载/错误/busy 状态；lazy 导入并在合适位置挂载 `<ExternalAgentsPanel ... />`。
  - 打开时立即 `refreshExternalAgents()` 并每 **2s** 轮询（不重叠；关闭/卸载清理定时器）；`onGenerateInvite(baseUrl?)` 调 `createExternalAgentInvite` 保存 `instruction` 与 `activeInvite` 并刷新；`onRevokeInvite`、`onRemoveAgent`、`onDispatchTask`、`onAckTask` 调对应 API 后刷新（ack 后同时刷新 Needs You 计数/列表，如触发 `refreshNeedsYou`）。
  - `handleNeedsYouJump`：`deepLink.view === 'external'` → 打开外部 Agent 面板并刷新。
  - 顶栏 Needs You 计数继续由既有统一接口驱动（无需另算）。
- `needsYouCenterUtils.ts`：新增 kind `external_result`：`kindLabel` → 外部结果、`kindBadge` → 外部、`kindTone` → `'info'` 或既有可用 tone；`groupNeedsYouItems` 增加分组「外部 Agent 结果」（放在最后）；`deepLinkLabel`/`actionLabel` 对 `view: 'external'` 与 `action.id === 'view'` 返回「查看结果」。相应更新 `needsYouCenterUtils.test.ts` / NeedsYouInbox 测试（如需要）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run`
- `export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH" && pnpm --dir web build`
- `CHROME_BIN=... AO_SKIP_WEB_BUILD=1 node web/tests/e2e/real-bridge-external-agent.mjs`
- `bash scripts/check-web.sh`（全绿，含新 E2E）
- `bash scripts/check.sh`

## 新 E2E 断言（real-bridge-external-agent.mjs：真实 bridge + 临时 state + 空闲端口 + fake claude + 浏览器）
1. 启动 bridge 时设 `AO_EXTERNAL_AGENTS_HOST=127.0.0.1`、`AO_EXTERNAL_AGENTS_PORT=<空闲端口>`；`AO_SKIP_WEB_BUILD=1`。
2. 打开工作台 → 点击 `[data-testid="open-external-agents"]` → 面板出现 → 在接入地址输入框填 `http://127.0.0.1:<port>` → 点「生成接入码」→ `external-agents-instruction` 含 `curl -fsSL "http://127.0.0.1:<port>/join/<code>" | python3 - --name`。
3. 用 fake `claude` 可执行文件（输出含 `EXTERNAL_AGENT_DONE` 与收到的 `$AGENT_OFFICE_PROMPT`）加入 PATH，在临时目录后台执行该指令（`bash -c <instruction>`），保持运行。
4. 面板轮询后：邀请状态变「已接入」；外部 Agent 列表出现 1 个在线 Agent；填任务标题「写一首秋天的诗」+ 说明「请回复一首关于秋天的四行短诗」→「派发任务」→ 任务行出现 → 收敛为「已完成」，`external-task-output` 含 `EXTERNAL_AGENT_DONE` 与说明文字，显示「未确认」/「知道了」。
5. 顶栏 Needs You 计数增加（≤12s 轮询内）→ 打开 Needs You 收件箱能看到「外部结果」分组项 → 回到外部 Agent 面板点「知道了」→ 任务「未确认」消失、Needs You 计数回落。
6. 移除外部 Agent / 撤销邀请可用（移除后列表为空）；390px 下面板无横向溢出；全程零 console/page error。
7. 清理：结束 connector 子进程、bridge、临时目录；不触碰 `~/.agent-office`。

## 环境准备（worktree）
`export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH" && pnpm --dir web install --frozen-lockfile`（不改 lockfile）。

## 交付格式
变更文件清单 / 各验收命令输出 / E2E 关键断言摘要 / 未完成与风险。
