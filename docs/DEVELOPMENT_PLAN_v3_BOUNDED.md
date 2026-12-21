# 开发修改计划 v3 · 基于现有产品的边界化升级（v1.93 → v1.98）

> **⚠️ 已被 [`DEVELOPMENT_PLAN_v4_INTEGRATED.md`](DEVELOPMENT_PLAN_v4_INTEGRATED.md) 取代（2026-12-21）：v4 在本文件基础上整合了「把开发作业搬进 Agent Office 工作台」的迁移计划、逐 Task 派工拆解与 DOGFOOD 自用反馈闭环。以 v4 为准；本文件仅留档。**
>
> 调研日期：2026-12-21 · 状态：**SUPERSEDED（原待确认 v3）**
> 取代：[`DEVELOPMENT_PLAN_LOCKED_v1.93_v1.97.md`](DEVELOPMENT_PLAN_LOCKED_v1.93_v1.97.md)（v1 内核重写版，已废弃）、[`DEVELOPMENT_PLAN_LOCKED_v2_INCREMENTAL.md`](DEVELOPMENT_PLAN_LOCKED_v2_INCREMENTAL.md)（v2 增量版，未读代码、边界模糊，被本文件取代）。
> 基线：worktree `feature/v1.92-wave-e`（`VERSION=1.92.0`，基于 `dev` `c9296bf`）+ 主仓库 `dev` 未提交的 v1.90 主会话文件/终端 UI（14 个文件）。
> 原则一句话：**现有产品已经有大半个 Orca 的骨架，本轮不重做任何底座，只补 6 个真实缺口，每一处改动都落在明确文件和接口上。**

---

## 0. 先纠正前两版的错误

| 版本 | 错在哪 | 证据 |
|---|---|---|
| v1 内核重写版（41–50 人日、2–3 个月） | 假设产品缺 daemon、缺 SQLite、缺 worktree、缺结构化会话，于是计划重写内核 | 实际已有：`session_host.py`（独立会话/PTY 宿主、停止证明、warm reattach）、`agent_chat_host.py`（每会话 detached owner，关 bridge 会话继续）、`code_workspace.py`（完整 worktree 控制面）、`orchestration.py`（Run/Task/Dispatch/Gate/Queue/Goal） |
| v2 增量版（18–24.5 天） | 方向改为增量，但没有对照代码：把已有的 `reviewComments`、`pr_watch` 唤醒、`handoff.py`、`remote_hosts.py`、`workflows/automations` 当成从零做，边界落不到文件和接口，字数多但"改哪里、不改哪里"说不清 | 本文件 §1 的代码盘点 |

---

## 1. 调研：现有产品到底有什么（代码证据）

### 1.1 后端（Python 3.9 标准库，根目录模块）

| 能力 | 现有实现（证据） | 结论 |
|---|---|---|
| 主会话（结构化对话 + 审批 + 检查点） | `agent_chat.py`（1742 行：会话存储、owner 拉起/重连/恢复、diff、commit、rollback、文件/命令/终端路由）、`agent_chat_host.py`（1271 行：Claude `stream-json` 常驻进程；Codex 每轮 `exec --json ... resume`；事件归一写入 `events.jsonl`；权限审批） | **已有，复用**；缺上下文估算/快问快答/交接（见 G1） |
| 会话/PTY 宿主 | `session_host.py`（4074 行：daemon 锁、进程组、PTY 管理、停止证明、warm reattach） | **已有，不动** |
| Worktree 控制面 | `code_workspace.py`（4377 行：`start_run`、reuse/new-child worktree、setup hooks、diff（`turn/uncommitted/branch/commits/commit`）、commit/push/PR、`reviewComments`、检查点、`continue_run`（带便携交接）、释放/清理）、`multi_repo.py`（3215 行） | **已有，不动** |
| 编排 | `orchestration.py`（6324 行：Run/Task/Dispatch/Gate/Message/Mailbox/Queue/Goal/子派发/启动失败熔断/`retry_dispatch`/`snapshot`）、`session_workers.py`（823 行：主会话直接派 1 个 Worker → Run+Task+Dispatch+worktree） | **已有，复用**；缺 worktree 卡片聚合与同题多开（G2） |
| PR 看护 | `pr_watch.py`（2602 行：`gh` 轮询/Webhook → 失败检查/冲突/要求修改/新评论 → 指纹去重 + 高优消息 + 唤醒协调者） | **已有**；缺 Reviewer 与有界返工/升级（G5） |
| 工作流 / 自动化 | `workflows.py`（3778 行：agent/code/ask/parallel 步骤、定时/webhook/PR 触发、重试、ask）、`automations.py`（672 行：interval/webhook → start_workflow/create_run） | **已有，复用** |
| 便携交接 | `handoff.py`（784 行：`DEFAULT_TOKEN_BUDGET=16000`、`estimate_tokens`（CJK 感知）、省略留引用、readback、`build_code_run_handoff`） | **已有**；只服务 code run/orchestration，主会话未接（G1） |
| 审阅 UI 组件 | `web/src/components/review/`：`DiffViewer.tsx`（支持行选择 `selection`/`onSelectionChange`）、`ReviewComments.tsx`、`PrWatchPanel.tsx`、`AcceptanceReview.tsx`、`CodeRunActions.tsx`、`CreatePrDialog.tsx`、`PushConfirm.tsx` | 旧 Inspector（code run）在用；主会话改动面板未接（G4） |
| Needs You（部分） | `NeedsYouInbox.tsx` + `needsyou/attention.ts`（只收集**当前选中 run 的 transcript** 的 open gates / waiting workers / failed dispatches）+ v1.92 的工作流 ask（打开弹窗时单独拉 `/workflows/asks`） | 未跨会话/跨 Run、不覆盖主会话审批（G3） |
| 生态 / 远程 / 旧公司资产 | `extension_runtime.py`（`/extensions/*` 外挂路由：MCP/插件/雷达）、`mcp_runtime.py`、`plugins.py`、`competitor_radar.py`、`remote_hosts.py`（2151 行：配对码/设备/主机/放置/中继）、`missions.py`（3176 行）、`/company` `/rooms` `/memories` 路由（仅旧 UI 使用） | 生态已有；公司/记忆未进新工作台（G6）；远程无手机审批面 |

### 1.2 前端（React 18 + TS + Vite + Zustand + pnpm）

- 入口：`web/src/App.tsx`（1099 行）；主导航 `WorkspaceNav.tsx` 只有 4 项：**主会话 / 协作时间线 / 流程与自动化 / 生态中心**。
- 主会话：`web/src/components/mainsession/`（50 个文件）。`MainSessionView.tsx`（84KB）含会话列表、Onboarding、Worker 条（`MainSessionWorkerBar`）、Worker 详情抽屉（`WorkerDetailDrawer`）、派工面板（`WorkerDispatchPanel`，**一次派 1 个 Worker**）、权限面板/审计、改动面板（`MainSessionChangesPanel`：diff 摘要/文件/补丁 + 提交/回滚/检查点，**无批注**）、任务与活动抽屉。主仓库未提交的 v1.90 新增 `MainSessionFilesPanel`（文件树/改动/安全编辑）与 `MainSessionTerminalPanel`、工作区切换。
- 其他入口：`NeedsYouInbox`（modal）、`WorkflowsPanel`、`EcosystemPanel`（MCP/插件/雷达）、`TimelinePanel`、`RemoteHostsModal`、`MultiRepoModal`、`CommandPalette`、`AcceptanceReviewModal`、`WorkbenchModal`、`HealthPanel`、`IssuesPanel`。

### 1.3 测试与门禁基线

- Python：88 个测试文件，最近全量 **907 项 OK**（1 项按环境跳过，约 438s）。
- 前端：**97 个测试文件 / 1037 项 Vitest**；`typecheck`/`lint`/`format:check`/`build`。
- 真实 bridge 浏览器 E2E：**13 套**（`scripts/check-web.sh` 登记，含 main-session / review / workflows / ecosystem / radar / golden / multirepo 等）。
- 行数预算：`scripts/check-lines.sh` 检查 `bridge.py ≤ 21564`（当前 **21562**，仅剩 2 行）、`work.html ≤ 14009`。
- 发布门禁：`scripts/release-gate.sh`（3 轮）。**没有** perf 契约与通用 ratchet（只有行数预算）。
- 注：v1.91（统一 Needs You / retention UI / 大 state 性能）在代码里不存在，不按旧编号补，直接由本计划 v1.95 承接统一 Needs You，其余列为不做。

---

## 2. 真实差距（本轮的 6 件事，只做这些）

| 编号 | 差距（代码证据） | 用户感受 | 版本 |
|---|---|---|---|
| **G1** | 主会话没有快问快答/上下文仪表/新会话交接：Claude 常驻进程每次提问都带完整长上下文；Codex 每轮 `resume` 整段 thread；`agent_chat_host.py` 只从 Codex `turn.completed` 拿 `usage`、Claude `result` 只取 `durationMs/costUsd`；前端不显示任何 usage；`handoff.py` 只给 code run 用 | 长任务跑久后问一句要等很久，可能爆窗 | **v1.93** |
| **G2** | 没有 worktree 卡片聚合与统一状态派生；`WorkerDispatchPanel` 一次只能派 1 个 Worker（v1.89 验收原文"一句话自动拆分为多个并行子任务未完成"）；没有"同一 prompt 起多个 Agent 各自 worktree 竞速"的入口 | 多 Agent 并行看不见、不好起，仍像调试台 | **v1.94** |
| **G3** | Needs You 只看当前 run 的 `transcript` + 弹窗时拉的 `/workflows/asks`；主会话审批只在 `MainSessionView` 内联处理；跨 Run/跨会话未聚合，Header 计数不含主会话审批与工作流 ask（v1.91 未交付） | 待处理散落、漏看、要四处找 | **v1.95** |
| **G4** | 主会话 `MainSessionChangesPanel` 只有 diff/commit/rollback，没有行内批注与批量发回（只有旧 Inspector 的 code run 有 `reviewComments` + `/code/runs/<id>/comments/<id>/send`）；交付证据没有聚合卡片（`delivery.py` 属于旧 Mission Control） | 审阅靠口述、交付内容不透明 | **v1.96** |
| **G5** | 返工无边界：`pr_watch` 只把失败/冲突/评论/要求修改作为高优消息发给 Run 协调者，没有 Reviewer verdict、没有 3 次熔断/预算上限/升级 Needs You；主会话直接派的 Run 没有协调者线程时无人接手 | CI 失败/冲突无人闭环或可能无限循环 | **v1.97** |
| **G6** | 旧 Mission Control 的 `/company` `/rooms` `/memories` 与 `automations.py` 没有进入新工作台：没有 Bot 模板、soul/memory 文件、自动化绑定与运行记录 | 团队资产沉睡，无法把"AI 同事"产品化 | **v1.98** |

**明确不在本轮（列出来避免边界漂移）**：
- 手机 PWA / Web Push / IM 通知 / 远程访问工作台 API —— 现有 `/remote/*` 设备/中继/放置只覆盖主机与 Worker 放置，手机调用工作台 API 的远程鉴权是**安全边界变更**，需要单独出方案与确认，不在本轮。
- hooks / OSC 7501 状态协议、daemon、SQLite、重写 workbench、20+ 适配器、Computer Use、浏览器自动化、Design Mode、插件市场、云 Relay、原生 App、自动 push/merge、静默 force push、改写 `CLAUDE.md`/`AGENTS.md`、大 state 性能契约 / retention UI。
- 不引入任何新的 pnpm/npm/Python 第三方依赖（继续 Python 3.9 标准库 + 现有 React/Vite/Zustand）。

---

## 3. 锁定边界规则（所有版本共同遵守）

1. **底座不动**：不新建 daemon、不迁 SQLite、不重写 `session_host.py` / `code_workspace.py` / `orchestration.py` / `workflows.py` / `automations.py` / `remote_hosts.py` 语义；只调用它们已有方法。
2. **白名单修改**：每版只改 §4 列出的文件；新增逻辑一律放新模块 / 新组件。共享文件（`bridge.py`、`App.tsx`、`WorkspaceNav.tsx`、`MainSessionView.tsx`、`MainSessionChangesPanel.tsx`、`WorkerDetailDrawer.tsx`、`NeedsYouInbox.tsx`、`api/client.ts`、`api/types.ts`、`agent_chat.py`、`extension_runtime.py`、`pr_watch.py`）只由主线程或唯一 owner 改，改动点逐条列明。
3. **`bridge.py` 行数预算 21564 不变**：
   - 本轮最多 **+1 行**（v1.93 在既有 `agent_chat.configure(...)` 调用里加一行 `provider_chat=provider_chat,`，21562 → 21563）。
   - v1.94 起新顶层接口全部挂在**既有** `ExtensionRuntime` 外挂路由下（`/extensions/workbench/*`、`/extensions/needs-you`）：在既有 `EXT_RUNTIME = extension_runtime.ExtensionRuntime(...)` 单行初始化里追加 kwargs（不新增行），在 `extension_runtime.py` 内加 `handles()/_dispatch` 分支。这样复用浏览器会话鉴权、脱敏与错误映射，不改 `check-lines.sh`、不重构无关代码。
   - 会话子路由加在 `agent_chat.py` 的 `handle_http`（不经过 `bridge.py`）。
4. **每一版 DoD（缺一不算完成）**：
   - 新增逻辑单测；关键流程真实 bridge 浏览器 E2E（临时 `BRIDGE_STATE_DIR`/临时端口/临时仓库，零控制台错误，390px 检查）；新 E2E 登记 `scripts/check-web.sh`。
   - 全量 `python3 -m unittest discover -s tests`、`pnpm --dir web typecheck && lint && format:check && test && build`、`bash scripts/check.sh`、`bash scripts/check-web.sh` 全绿；`ROUNDS=3 ... release-gate.sh` 3/3。
   - 部署/真实入口走查并留记录；`VERSION`、`CHANGELOG.md`、`docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md` 与相关专题文档如实更新（含"尚未完成"）。
   - `feature/xxx → dev → main`（main 仅发布合并 + tag）；Conventional Commits；Worker 只改自己文件、不 commit/push，由主线程审查、复测、收口。
5. **只做加法、每版可独立发布和回退**：不改旧接口语义；新状态文件缺失/损坏时自动备份为坏文件并以空状态降级，不阻塞主流程。
6. **超时/变更**：单版超过预估上限 1 个工作日即停下报告（已完成/卡点/剩余/选项）；范围变更需用户明确批准。

---

## 4. 版本计划（每版：目标 / 改动边界 / 接口 / 验收 / 工期）

### S0 · 收口基线（0.5 个工作日，v1.93 开工前）

- 主仓库 `dev` 未提交的 v1.90 UI（`MainSessionFilesPanel`/`MainSessionTerminalPanel`/`MainSessionView` 等 14 文件）复核 → 提交并合入 `dev`。
- `feature/v1.92-wave-e`（v1.92.0：E1 生态中心、E2 工作流重试/Needs You 工作流审批、E3 竞品雷达）复核 → 提交并合入 `dev`；解决与 v1.90 在 `App.tsx`/`MainSessionView`/`NeedsYouInbox`/`scripts/check-web.sh` 的冲突。
- 复跑基线门禁并记录数字（期望：unittest 907 项；Vitest 1037 项；13 套真实 bridge E2E），打基线 tag，开 `feature/v1.93-session-quick-ask`。
- **不做**：不补 v1.91 旧编号、不清理旧页面、不改 `check-lines.sh`。

---

### v1.93 · 快问快答 + 上下文仪表 + 新会话交接（3 个工作日）

**解决什么**：原始痛点——长任务跑久了问一句要等很久；同时让上下文占用可见、可手动交接开新会话。

**现有基础**：`agent_chat_host.py` 事件流（`turn_complete`）、`agent_chat._session_events_all()`、`agent_chat._send_message()`、`bridge.provider_chat()`（`bridge.py:1092`，支持 OpenAI/Anthropic/Gemini 协议，返回 text/tokensIn/tokensOut/cost）、`handoff.estimate_tokens` / `_truncate_to_tokens`（CJK 感知）、`api.createAgentSession` + `sendAgentSessionMessage`。

**改动边界**

| 类型 | 文件 / 接口 |
|---|---|
| 新增后端 | `session_context.py`（约 350 行）：`estimate_context(events)`；`build_status_pack(session, events, budget)`（状态/待审批/最近 6 条消息/最近 8 个工具调用与结果摘要/最后错误，硬上限）；`build_handoff(session, events, budget)`（原请求 + 最近轮次 + 关键工具结果，省略项留计数，原问题/新问题永不截断）；`quick_ask(...)`（只把 status pack 交给 `provider_chat`，`max_tokens=400`，**不写 session、不调 owner、不进入主对话**） |
| 新增接口（`agent_chat.py` `handle_http` 内） | `GET /agent-sessions/<id>/context` → `{ok, context:{estimatedTokens, budgetTokens, usageRatio, source:'provider'|'estimate', lastTurn:{usage, costUsd, durationMs}|null, eventCount, scannedEvents}}`；`POST /agent-sessions/<id>/quick-ask` `{question(1..2000), providerId?, model?, budgetTokens?=4000(≤8000)}` → `{ok, answer, model, provider, tokensIn, tokensOut, durationMs, pack:{estimatedTokens, eventCount}}`；错误 `bad_request` 400 / `session_not_found` 404 / `provider_not_configured` 409（中文引导去设置）/ `quick_ask_failed` 502；`POST /agent-sessions/<id>/handoff` `{budgetTokens?=16000, 1024..64000}` → `{ok, handoff:{text, estimatedTokens, budgetTokens, included:{userMessages, assistantMessages, toolResults}, omitted:{...}, sourceSeq:{from,to}}}`；错误 `bad_handoff_budget` 400 |
| 修改后端（3 处，逐点） | `agent_chat.py`：`configure(...)` 加 `provider_chat=None` 存入 `_CONFIG`；`handle_http` 加 GET `context` 分支、POST `quick-ask`/`handoff` 分支（约 +25 行，内部延迟 import `session_context`，避免循环依赖）。`agent_chat_host.py`：Claude `result` 事件若含 dict `usage` 则并入 `turn_complete.usage`（约 +3 行；Codex 的 `turn_complete.usage` 已有）。`bridge.py`：既有 `agent_chat.configure(...)` 调用加一行 `provider_chat=provider_chat,`（+1 行 → 21563 ≤ 21564） |
| 新增前端（`web/src/components/mainsession/`） | `quickAskUtils.ts`、`QuickAskPanel.tsx`（问题输入 → 回答/耗时/模型/"未读取完整历史"标记/错误重试）、`ContextMeter.tsx`（Header 占用条 + 详情：组成、阈值、最近 usage、"生成交接"）、`SessionHandoffDialog.tsx`（交接预览、预算可调 1024–64000、复制、"新建会话并带交接"= 现有 `createAgentSession`（同工作区/Agent/模型/权限/Provider）后 `sendAgentSessionMessage` 首条发送交接文本；原会话不动）、`quickAsk.css` + 对应测试 |
| 修改前端 | `MainSessionView.tsx`：Header 加「快问快答」按钮 + `<ContextMeter>`，挂载两个弹层（约 +35 行；不动会话/消息/派工/改动逻辑）；`api/client.ts` / `api/types.ts`：`getAgentSessionContext`、`quickAskAgentSession`、`buildAgentSessionHandoff` + 3 个类型 |
| 不改 | `agent_chat_host.py` 的启动参数/turn/审批协议（除 usage 透传）；`MainSessionChangesPanel`、`WorkerDetailDrawer`、`orchestration.py`、`workflows.py`、`code_workspace.py`、`bridge.py` 其它任何行 |

**验收**
- 后端 `tests/test_session_context.py`：估算确定性/CJK、预算硬截断、省略计数、问题永不截断、无事件、无 Provider 409、quick-ask 不写 session 事件；`tests/test_agent_chat.py` 增补 Claude usage 透传。
- 前端 Vitest：QuickAskPanel / ContextMeter / SessionHandoffDialog / quickAskUtils / MainSessionView 新入口。
- 真实 bridge E2E `real-bridge-quick-ask.mjs`：临时仓库 + fake Claude 生成 200+ 事件 + 本地 mock Provider → 点「快问快答」→ mock Provider 收到的 prompt token 估算 ≤ 预算（**不包含完整历史**）→ 回答显示 → 主会话 `/events` 无新增 `user_message` → 仪表显示数字 → 生成交接并新建会话成功（新会话首条消息 = 交接摘要）→ 390px 无溢出 → 零控制台错误；登记 `scripts/check-web.sh`。

**工期**：3 个工作日（后端 / 前端 / 测试门禁三条线并行）。

---

### v1.94 · 工作树总览 + 同题多 Agent 竞速（4 个工作日）

**解决什么**：worktree 成为工作台一等视图：一张卡片看全所有 worktree 的状态/Agent/分支/PR/批注数；一句 prompt 同时起 2–4 个 Agent 在各自 worktree 竞速。

**现有基础**：`CODE_WORKSPACES.list_workspaces()/list_runs()`；`ORCHESTRATION.create_run()/add_task()/create_dispatch()`；`session_workers.dispatch_worker`（可直接复用的派工流程）；`bridge._session_worker_hooks_bundle()`（`worker_start`/`worker_validate`/`creation_validate`/`record_failure`）；`local_agents.detect()/readiness()`；`PR_WATCHES.list_watches(run_id)`；`ExtensionRuntime` 外挂路由（`extension_runtime.py`）。

**改动边界**

| 类型 | 文件 / 接口 |
|---|---|
| 新增后端 | `worktree_board.py`（约 450 行）：① `derive_status(run, dispatch=None, pr_watch=None)` 纯函数 → `working / blocked / review / done / failed / idle` + `reason`（例如 run running→working；dispatch waiting_human/waiting_approval 或 open gate→blocked；run done 且未验收/PR 检查失败或待处理评论→review；已接受/已合入→done；failed/stopped/冲突→failed；released/archived→idle；映射表写进文档并有全分支测试）。② `list_cards(workspace_id="", limit=50)` 聚合 `CODE_WORKSPACES.list_runs` + 由 `dispatch.codeRunId` 关联的 orchestration dispatch + `PR_WATCHES.list_watches` → `{id, codeRunId, runId, dispatchId, taskId, workspaceId, workspaceName, title, branch, worktree, agentName, agentKind, model, status, statusReason, prUrl, pr:{state, checks, mergeable, reviewDecision}|null, commentsCount, sessionId, createdAt, updatedAt, endedAt}`；跳过 removed/archived，最多 50 张，folder 项目同样返回。③ `launch_race(body)`：`{workspaceId, prompt(1..8000), agents:[{agentKind, model?, effort?, permissionMode?}](2..4 且组合不重复), baseBranch?}` → 复用 `session_workers.dispatch_worker` 同款校验/hooks：先校验全部 Agent（本地检测/readiness/登录/Provider/权限）→ 任一失败在创建前返回 400；通过后 `ORCHESTRATION.create_run({workspaceId, objective: prompt[:120], source:'workbench-race', concurrency: n})` → 每个 Agent 一个 Task（`title:"竞速 <i> · <agentName>"`, `spec: prompt`）+ Dispatch（`agentCmd=command`, `agentName`, model/effort/providerId, `source:'workbench-race'`）→ `worker_start(dispatch)`；单个启动失败调 `record_failure` 并在该项 `error` 返回、不阻塞其他项（201）；返回 `{ok, raceId, run:{id,objective}, workers:[{taskId, dispatchId, codeRunId, agentKind, agentName, model, branch, worktree, error?}]}` |
| 新增接口（经 `ExtensionRuntime` 委派） | `GET /extensions/workbench/worktrees?workspaceId=&limit=`；`POST /extensions/workbench/race`（浏览器会话鉴权 + 脱敏沿用 `handle_extensions`） |
| 修改后端 | `extension_runtime.py`：`handles()` 加 `/extensions/workbench/worktrees`、`/extensions/workbench/race`；`_dispatch` 加 `workbench` 分支委派 `worktree_board`；构造 `WorktreeBoard`（使用 `EXT_RUNTIME` 追加传入的 `workflows`、`pr_watches`、`agent_chat_module`、`local_agents`、`worker_hooks_getter`、`provider_chat_fn`）。`bridge.py`：**只改既有 `EXT_RUNTIME = ...` 单行的参数**（追加 kwargs，如 `workflows=WORKFLOWS, pr_watches=PR_WATCHES, agent_chat_module=agent_chat, local_agents=local_agents, worker_hooks_getter=lambda: _session_worker_hooks_bundle()`），**行数不变** |
| 新增前端（`web/src/components/worktrees/`） | `WorktreeBoard.tsx`（按工作区分组卡片网格；3s 轮询、页面隐藏暂停；空态/加载/错误重试）、`WorktreeCard.tsx`（状态字形 + 原因、Agent、分支、PR/检查、批注数、时间；点击：有 sessionId → 主会话；有 codeRunId → 只读 diff 抽屉）、`RaceLauncher.tsx`（prompt 输入 + 选 2–4 个 Agent，来自 `api.listAgentSessionAgents()`，显示就绪原因；可选模型/权限折叠；提交错误中文）、`worktreeUtils.ts`、`worktrees.css` + 测试 |
| 修改前端 | `WorkspaceNav.tsx`：`WorkspaceView` 加 `'worktrees'`，导航加「工作树」（第 2 项），文案改「一个工作区，五个入口」；`App.tsx`：加 `worktreesOpen` state、`selectWorkspaceView('worktrees')`、`LazyWorktreeBoard`（与 timeline/workflows/ecosystem 同构）；`api/client.ts` / `api/types.ts`：`listWorkbenchWorktrees`、`launchWorkbenchRace` + `WorktreeCard`/`WorkbenchRaceResponse` 类型 |
| 不改 | `code_workspace.py`（worktree 创建/清理/继续运行）、`session_workers.py`、`orchestration.py` 任何语义；`MainSessionView.tsx` 不改（主会话内派工保持原样） |

**验收**
- 后端 `tests/test_worktree_board.py`：状态映射全分支、cards 聚合（含 dispatch/PR watch/folder/archived 跳过）、race 参数校验（1 个/重复/不可用/未登录）、部分启动失败 201、真实 bridge HTTP + 401。
- 前端 Vitest：WorktreeBoard / WorktreeCard / RaceLauncher / worktreeUtils / WorkspaceNav / App 路由。
- 真实 bridge E2E `real-bridge-worktrees.mjs`：临时仓库 + fake CLI → 打开「工作树」→ RaceLauncher 同一 prompt 选 Claude + Codex → 出现 2 张卡片且 branch/worktree 不同 → 状态 working → done/review → 打开只读 diff → 刷新恢复 → 390px 无溢出 → 零控制台错误；登记 `scripts/check-web.sh`。

**工期**：4 个工作日。

---

### v1.95 · 统一 Needs You 收件箱 + 通知规则（3 个工作日）

**解决什么**：一个收件箱收齐所有"需要你"（主会话审批 / Worker Gate、等待、失败 / 工作流 ask / v1.97 起的返工升级）；顶栏计数同源；通知只在合适时机发出并可分类静音。

**现有基础**：`NeedsYouInbox`（已支持 gate 回答/重试/停止 + workflow asks）、`needsyou/attention.ts`、`/workflows/asks`、`/orchestration/gates/<id>/resolve`、`/agent-sessions/<id>/permissions/<requestId>`、`utils/notifications.ts`（本地通知候选、已见集合、权限、点击跳转）。

**改动边界**

| 类型 | 文件 / 接口 |
|---|---|
| 新增后端 | `needs_you.py`（约 350 行）：`collect(...)` 聚合五源（第 5 源在 v1.97 接）：① 主会话审批（`agent_chat.pending_permission_items()`，open `permission_request` 无对应 `permission_resolved`）→ `id:'perm:<sid>:<requestId>'`, `kind:'permission'`, risk/allowedScopes, `deepLink:{view:'main', sessionId}`；② 全部未解决 orchestration Gate（`list_runs()` + `list_gates(run_id)`）→ `id:'gate:<gateId>'`, `kind:'gate'`, options, `deepLink:{runId, dispatchId}`；③ 失败 dispatch → `kind:'dispatch_failed'`；等待中的 dispatch 若未关联 open gate → `kind:'dispatch_waiting'`（有关联 gate 的不重复计数，沿用 `attention.ts` 规则并下沉为后端单一真相）；④ 工作流 pending ask（`WORKFLOWS.list_asks(status='pending')`）→ `id:'workflow-ask:<runId>:<stepId>'`, `kind:'workflow_ask'`, options, `deepLink:{view:'workflows', workflowRunId, stepId}`。统一 item：`{id, kind, source, workspaceId?, title, detail, createdAt, actions[], risk?, options?, deepLink}`；按 createdAt 倒序；返回 `{ok, items, counts:{total, byKind}, generatedAt}`。**只读聚合，不落盘、不保存已读** |
| 新增接口 | `GET /extensions/needs-you`（经 `ExtensionRuntime` 委派） |
| 修改后端 | `agent_chat.py`：新增 `pending_permission_items()`（约 30 行；遍历会话，对 `waiting_permission` 会话读 owner `/status` 的 `pendingPermissions`，失败回退最近事件扫描）；`extension_runtime.py`：`handles()` + `/extensions/needs-you`，`_dispatch` 委派 `needs_you.collect`（使用 `orchestration`、`workflows`、`agent_chat_module`，v1.97 起加 `rework`）。`bridge.py` 0 行 |
| 新增前端 | `web/src/components/needsyou/needsYouCenterUtils.ts`（统一 item → 分区/文案/深链/动作纯函数）+ 测试 |
| 修改前端 | `NeedsYouInbox.tsx`：新增可选 props `items?, loading?, error?, onRefresh?, onJump?`；`items` 存在时按来源分区渲染（主会话审批 / Worker 提问与确认 / 工作流审批 / 失败 Worker），每条显示来源徽标、时间、动作（批准/拒绝/回答/打开）；支持多选「全部已读」与静音开关（按 kind）；保留旧 transcript/workflowAsks 路径兼容。`App.tsx`：新增 `needsYouItems`（可见时每 10s + 打开弹窗时拉取 `/extensions/needs-you`，失败回落旧 `collectAttention(transcript)` 计数）；`needsYouCount` 用统一 `counts.total`；`onJump` 深链（main session 选中 / run+dispatch / workflows）；通知候选改用统一 items：**只在 `document.hidden || !document.hasFocus()` 时发**，按 kind 静音，seen 集合 `agent-office.needs-you-seen.v1`，静音配置 `agent-office.needs-you-mute.v1`。`api/client.ts` / `api/types.ts`：`getNeedsYou()` + `NeedsYouItem` / `NeedsYouResponse` |
| 不改 | 各来源的提交接口与现有内联 UI（`MainSessionView` 审批卡、`WorkflowsPanel`、`WorkerDetailDrawer` 都保持可用）；不做服务端已读状态 |

**验收**
- 后端 `tests/test_needs_you.py`：四源聚合、gate↔waiting 去重、排序、空态、真实 bridge HTTP（401/200）。
- 前端 Vitest：NeedsYouInbox（统一来源/动作/全部已读/静音/跳转）、needsYouCenterUtils、App 计数回落。
- 真实 bridge E2E `real-bridge-needs-you.mjs`：临时 state 同时制造 ① 主会话审批 ② 工作流 ask ③ 失败 Worker → 顶栏计数 = 3 → 收件箱三类可见 → 分别批准/回答/重试 → 计数降到 0 → 390px → 零控制台错误；登记 `scripts/check-web.sh`。

**工期**：3 个工作日。

---

### v1.96 · 主会话行内批注批量发回 + 交付卡（只读聚合）（3 个工作日）

**解决什么**：在主会话改动面板按行批注，多处批注一次发回主 Agent；任意 Code Run / Worker 的交付内容用一张卡片看清并复制证据、跳转处理。

**现有基础**：`DiffViewer`（支持行选择）、`ReviewComments`、`code_workspace.reviewComments` 与 `get_diff`（`turn/uncommitted/branch/commits/commit`）、`changesUtils.ts`、`MainSessionChangesPanel`、`AcceptanceReview`、`pr_watch.public_watch`、`ORCHESTRATION` dispatch（`attach_code_run` 关联 `codeRunId`）、`code_workspace.continue_run` 的 `continuedBy` 链。

**改动边界**

| 类型 | 文件 / 接口 |
|---|---|
| 新增后端 | `session_annotations.py`（约 260 行）：存储 `<state>/agent-sessions/<sessionId>/annotations.json`（0600、原子写、RLock、损坏备份为空）；模型 `{id:'ann-...', file, line, lineEnd, lineContent, body(≤2000), status:'open'|'sent'|'resolved', createdAt, sentAt, requestId}`；上限 100 条/会话；`file` 必须是工作区内相对路径、`line ≥ 1`。函数：`list_annotations`、`add_annotation`、`update_annotation`（resolve/删除）、`send_annotations(session_id, ids, mode)` → 组装文本（每条 `文件:行[-行尾]` + 行内容 + 批注 + 一条汇总指示）→ 调用 `agent_chat._send_message`（默认 `queue`；归档 409 `session_archived`；未运行 409 `session_not_running`）→ 成功写 `status:'sent', sentAt, requestId`。**v1 不做自动跟行**：只保存 `lineContent`，前端重载 diff 时比对同一文件同一行文本，不一致标「锚点可能漂移」，不自动移动。 |
| 新增后端 | `delivery_card.py`（约 300 行）：`GET /extensions/workbench/delivery?codeRunId=`（经 `extension_runtime` 委派）只读聚合：解析链尾（沿 `continuedBy` 跟到最新 run，返回 `chain`）+ 反查 orchestration dispatch/run/task + PR watch；返回 `{ok, delivery:{target:{codeRunId, runId, dispatchId, taskId, title, status, branch, worktree, agentName, model, parentRunId, createdAt, endedAt}, diff:{scope, files:[{path, additions, deletions}], filesChanged, additions, deletions, truncated}, checks:{commit, pushedAt, pushedRemote, prUrl, prWatch:{state, checks, mergeable, reviewDecision, lastActionInfo, lastError}|null, tests:{command, outputTail(≤2000)}}, comments:{total, open, sent}, annotations:{count}, verdicts:[], rework:{attempts:0, max:3, history:[]}, evidence:[{label, value}], actions:[{id, label, deepLink}]}}`；缺 PR/缺测试/无 dispatch 时对应字段降级为 null/空数组；`verdicts/rework` 在 v1.97 接入 |
| 新增接口 | `GET /agent-sessions/<id>/annotations`；`POST /agent-sessions/<id>/annotations` `{file, line, lineEnd?, lineContent?, body}`；`POST /agent-sessions/<id>/annotations/<aid>/resolve`；`POST /agent-sessions/<id>/annotations/<aid>/delete`；`POST /agent-sessions/<id>/annotations/send` `{ids:[...], mode?:'queue'|'immediate'}` → `{ok, session, annotations, sent:{count, requestId}}`；`GET /extensions/workbench/delivery?codeRunId=` |
| 修改后端 | `agent_chat.py`：`handle_http` 增加 annotations 5 条分支（约 +20 行，延迟 import `session_annotations`）；`extension_runtime.py`：`_dispatch` 加 `workbench/delivery` 委派 `delivery_card`（用 `workspaces`、`orchestration`、`pr_watches`）。`bridge.py` 0 行 |
| 新增前端 | `web/src/components/mainsession/SessionAnnotations.tsx`、`annotationUtils.ts`、`annotations.css` + 测试（选行写批注、列表/状态、多选批量发送、发送结果/错误中文、解决/删除、锚点漂移提示）；`web/src/components/worktrees/DeliveryCard.tsx`、`deliveryUtils.ts` + 测试（分区、复制证据摘要、打开 PR、查看 diff、关闭） |
| 修改前端 | `MainSessionChangesPanel.tsx`：diff 区改用/并列 `DiffViewer`（复用，支持 selection），底部挂 `SessionAnnotations`（约 +60 行；提交/回滚/检查点逻辑不动）。`WorkerDetailDrawer.tsx`：头部加「交付卡」按钮并自挂 `DeliveryCard`（约 +20 行，`MainSessionView` 不需要传新 prop）。`WorktreeCard.tsx`（v1.94 新文件）：加「交付卡」按钮。`api/client.ts` / `api/types.ts`：annotations 5 个方法 + `getWorkbenchDelivery` + 类型 |
| 不改 | `code_workspace.py` 的 `reviewComments` 与 `/code/runs/<id>/comments*`（旧 Inspector 继续用）；`pr_watch.py`；`orchestration.py`；交付卡不重复造 commit/push/PR 对话框（动作 = 跳转到现有 UI 或复制证据） |

**验收**
- 后端 `tests/test_session_annotations.py`（校验/上限/0600/批量文案/归档/未运行/真实 bridge HTTP）、`tests/test_delivery_card.py`（聚合 + 链尾解析 + 降级 + 证据字段）。
- 前端 Vitest：SessionAnnotations / annotationUtils / DeliveryCard / deliveryUtils / MainSessionChangesPanel / WorkerDetailDrawer。
- 真实 bridge E2E `real-bridge-review-card.mjs`：主会话改动面板选行加 2 条批注 → 批量发送 → 主会话事件新增 1 条包含两条批注的 `user_message` → 批注显示「已发送」→ 打开交付卡看到 diff 统计/证据 → 复制摘要 → 390px → 零控制台错误；登记 `scripts/check-web.sh`。

**工期**：3 个工作日。

---

### v1.97 · Reviewer 自动返工 + 熔断 + 升级 Needs You（4 个工作日）

**解决什么**：给交付加有界闭环——独立 Reviewer 出 verdict；PR 失败检查/冲突/要求修改/评论自动回到 owning Worker 在同一 worktree 续作；最多 3 次、有 token 预算，超限升 Needs You，不无限循环。

**现有基础**：`pr_watch.run_check`（已能识别失败检查/冲突/要求修改/新评论，写 `lastActionInfo.fingerprint`，投递消息并唤醒协调者）、`code_workspace.continue_run`（同 worktree 续作，带 handoff + feedback，写 `continuedBy/parentRunId`，已有路由 `POST /code/runs/<id>/continue`）、`bridge.provider_chat`、v1.95 Needs You、v1.96 交付卡。

**改动边界**

| 类型 | 文件 / 接口 |
|---|---|
| 新增后端 | `rework.py`（约 420 行）：持久化 `<state>/rework.json`（0600、原子、RLock、损坏备份）：`{version:1, chains:{<rootCodeRunId>:{attempts, maxAttempts:3, budgetTokens:200000, spentTokens, history:[{fingerprint, at, reason, verdictId?, fromCodeRunId, newCodeRunId?, tokensIn, tokensOut, error?}], verdicts:[{id, verdict:'approve'|'request_changes', summary, findings:[{severity, file, line, body}], provider, model, tokensIn, tokensOut, createdAt}], escalated:false, escalatedAt:""}}, fingerprints:{...}}`。① `review(code_run_id, body)`：输入 = 任务 spec/prompt + 链尾 diff（`get_diff` 优先 `branch`，空回退 `turn`/`uncommitted`，截断 40k 字符）+ 测试输出尾部（≤2000）+ 既有批注；调用注入的 `provider_chat_fn(provider_id, prompt, system=REVIEWER_SYSTEM, max_tokens=1200)`，要求 JSON `{verdict, summary, findings[]}`（去 code fence、取首个 JSON 对象，非法 JSON 视为失败）；未配 Provider 409 `provider_not_configured`，调用失败/解析失败 502 `review_failed`；成功记录 verdict、累加 `spentTokens`。② `request_rework(code_run_id, body)`：`{feedback?, verdictId?, source, fingerprint?}`；解析链尾 run；`attempts >= 3` → 标记 escalated 并写史，返回 409 `rework_limit_reached`；`spentTokens >= budgetTokens` → 409 `rework_budget_exhausted`（同样升级）；否则调用 `CODE_WORKSPACES.continue_run(latest_run_id, {feedback})`（沿用原 Agent/模型，不升权）；成功 → `attempts+1`、记录 history/`newCodeRunId`；启动失败 → 记 history error、**不计数**、返回 502 `rework_start_failed`。③ `handle_pr_action(watch, observed, action)`（`pr_watch` 的 `action_observer` 调用，异常吞掉不影响 PR watch）：仅 `action.triggered` 且 `watch.codeRunId` 非空；用 action fingerprint 去重；构造失败摘要（失败检查名/冲突/要求修改/新评论数，≤800 字）→ `request_rework(..., source='pr_watch', fingerprint)`。④ `escalations()` 供 `needs_you.collect()` 生成 `kind:'rework_exhausted'` item（`id:'rework:<chainId>'`，`deepLink:{view:'worktrees', codeRunId, open:'delivery'}`） |
| 新增接口 | `POST /extensions/workbench/review` `{codeRunId, providerId?, model?}` → `{ok, verdict, rework:{attempts, maxAttempts, spentTokens, budgetTokens}}`；`POST /extensions/workbench/rework` `{codeRunId, feedback?, verdictId?, source?:'manual'}` → `{ok, attempt, maxAttempts, newCodeRunId, rework}`；错误见上 |
| 修改后端 | `pr_watch.py`：`PrWatchStore.__init__` 加可选 `action_observer=None`；`run_check` 在 action 触发且消息入队后调用 `self.action_observer(watch, status, watch["lastActionInfo"])`（try/except，约 +8 行；不改轮询/指纹/消息格式/策略）。`bridge.py`：既有 `PR_WATCHES = pr_watch.PrWatchStore(...)` 的 `webhook_observer=_forward_pr_event_to_workflows,` 同一行尾部追加 `action_observer=lambda *a, **k: EXT_RUNTIME and EXT_RUNTIME.on_pr_watch_action(*a, **k)`（**0 行增长**；运行时 `EXT_RUNTIME` 已初始化）。`extension_runtime.py`：加 `workbench/review`、`workbench/rework` 路由与 `on_pr_watch_action()`；`needs_you.py` 注入 `rework.escalations()`；`delivery_card.py` 填 `verdicts/rework/escalated`。`bridge.py` 其余 0 行 |
| 修改前端 | `DeliveryCard.tsx`：新增「AI 审阅」按钮（loading/错误/中文）、verdict 卡片（verdict 徽标 + summary + findings 列表：severity/file/line/body）、「发回返工」按钮（有 request_changes verdict 或手动反馈输入）、`尝试 n/3 · 已用 token / 预算` 与返工历史、升级提示。`NeedsYouInbox` / `needsYouCenterUtils.ts`：渲染 `rework_exhausted` 项并跳转交付卡；`WorktreeBoard` 持 `deliveryTarget` state 支持外部跳转打开 `DeliveryCard`。`api/client.ts` / `api/types.ts`：`reviewWorkbenchRun`、`requestWorkbenchRework` + 类型扩展 |
| 不改 | `pr_watch.py` 的检查/指纹/消息/策略逻辑；`orchestration.py`；`code_workspace.continue_run`（直接复用）；`workflows.py` |

**验收**
- 后端 `tests/test_rework.py`：verdict 解析（approve / request_changes / 坏 JSON / Provider 错误）；3 次上限；预算超限；指纹幂等；链尾解析；continue_run 失败不计数；escalation → `/extensions/needs-you`；真实 bridge HTTP + `action_observer` 注入 + mock Provider。
- 前端 Vitest：DeliveryCard 审阅/返工/历史、NeedsYouInbox rework 项、utils。
- 真实 bridge E2E `real-bridge-rework.mjs`：临时仓库 + fake CLI（可重复续作）+ 假 `gh`（`AO_GH_BIN` 脚本：第 1–3 次返回失败检查）+ 本地 mock Provider（返回 Reviewer JSON）→ 建 Worker + PR watch → 检查触发自动返工 1/2/3 次（交付卡显示 attempts 3/3、同 worktree 续作 run）→ 第 4 次失败达上限 → Needs You 出现「返工已达上限」→ 点击打开交付卡；点「AI 审阅」返回 request_changes 并显示 findings；390px → 零控制台错误；登记 `scripts/check-web.sh`。

**工期**：4 个工作日。

---

### v1.98 · AI 同事 v1（模板 Bot + 灵魂/记忆文件 + 自动化绑定 + 运行记录）（4 个工作日）

**解决什么**：把旧公司/记忆资产和新工作流/自动化接成"AI 同事"：从模板创建、有 `SOUL.md`/`MEMORY.md` 文件、能绑定已有自动化、能看最近运行、能一键对话。

**现有基础**：`automations.py`（interval/webhook 触发 → start_workflow/create_run）、`workflows.py`、`agent_chat`（主会话对话）、`local_agents`、旧 `/company` `/rooms` `/memories`（旧 UI，不迁移、不删除）。

**改动边界**

| 类型 | 文件 / 接口 |
|---|---|
| 新增后端 | `bots.py`（约 450 行）：持久化 `<state>/bots.json`（0600 原子）+ `<state>/bots/<id>/SOUL.md`、`MEMORY.md`（0600；文件即真相）；Bot 字段 `{id:'bot-...', name(1..40), avatar?, purpose(1..500), templateId, workspaceId?, agentKind, model?, permissionMode, automationIds:[], soulFile, memoryFile, createdAt, updatedAt, disabledAt}`；内置 8 模板（`fix-ci` 修 CI / `release` 发布 / `watch` 巡检 / `research` 调研 / `daily-brief` 每日简报 / `review` 审阅 / `tests` 补测试 / `docs` 文档），模板自带 purpose + SOUL 草稿，**不自动创建工作流/自动化**；`GET /extensions/workbench/bots`（列表 + 模板 + 绑定 automation 摘要）、`POST .../bots`（从模板创建）、`GET .../bots/<id>`、`POST .../bots/<id>/update`、`POST .../bots/<id>/disable|enable`（停用保留文件与绑定）、`POST .../bots/<id>/delete`（必须 `confirm:true`；只解除绑定不删 automation）、`POST .../bots/<id>/memory`（追加/覆盖 MEMORY.md，≤20000 字符）、`POST .../bots/<id>/bind-automation` `{automationId}` / `unbind-automation`（只校验存在并写入 `automationIds`，不改 `automations.py`）、`GET .../bots/<id>/runs`（聚合绑定 automation 的最近 20 条运行，按 `automations.py` 现有运行查询接口） |
| 新增接口 | 以上 `/extensions/workbench/bots*`（经 `ExtensionRuntime` 委派；用 `agent_chat_module`、`local_agents`、`automations` 摘要/运行查询回调） |
| 新增前端（`web/src/components/bots/`） | `BotsBoard.tsx`、`BotCard.tsx`、`BotEditor.tsx`（SOUL/MEMORY 编辑、绑定已有自动化下拉来自 `api.listAutomations()`、启停、两步确认删除）、`botsUtils.ts`、`bots.css` + 测试；「对话」按钮 = 用现有 `createAgentSession`（bot.workspaceId/agentKind/model/permissionMode）+ `sendAgentSessionMessage` 发送首条注入消息（`"你是 <name>（<purpose>）。\n\n<SOUL.md>\n\n<MEMORY.md>\n\n请先自我介绍并等待任务。"`），会话出现在主会话列表；不新增聊天后端 |
| 修改前端 | `WorkspaceNav.tsx`：加 `'bots'`「AI 同事」（排序：主会话 / 工作树 / AI 同事 / 协作时间线 / 流程与自动化 / 生态中心），文案改「一个工作区，六个入口」；`App.tsx` 加 `botsOpen` + `LazyBotsBoard`；`api/client.ts` / `api/types.ts` 加 bots 方法与类型 |
| 修改后端 | `extension_runtime.py`：`handles()`/`_dispatch` 加 `workbench/bots*`；`bridge.py` 0 行（`EXT_RUNTIME` 初始化单行追加 `automations=AUTOMATIONS`） |
| 不改 | `automations.py`、`workflows.py`、`missions.py`、旧 `/company` `/rooms` `/memories`（不迁移、不删除）；不做群聊、外部连接器（Slack/Linear）、eval 集、预算——全部列为后续 |

**验收**
- 后端 `tests/test_bots.py`：模板创建、0600/原子、停用保留、删除确认、绑定校验、memory 上限、真实 bridge HTTP。
- 前端 Vitest：BotsBoard / BotCard / BotEditor / botsUtils / WorkspaceNav / App。
- 真实 bridge E2E `real-bridge-bots.mjs`：创建「修 CI 的同事」→ 编辑 MEMORY → 绑定一个已有 webhook 自动化 → 触发它 → 运行记录出现 → 停用/启用 → 点「对话」创建主会话并发送首条注入消息 → 390px → 零控制台错误；登记 `scripts/check-web.sh`。

**工期**：4 个工作日。

---

## 5. 整体规划表

### 5.1 版本汇总（推荐：主线程 + 2–3 路 Worker 并行，7–8h/天，已含每版门禁与发布；起算 2026-12-22，仅扣周末）

| 版本 | 主题 | 工期（工作日） | 累计完成日 | 性质 |
|---|---|---:|---|---|
| S0 | 收口基线（v1.90 + v1.92 合入 dev、门禁、开分支） | 0.5 | 2026-12-22 | 准备 |
| **v1.93** | 快问快答 + 上下文仪表 + 新会话交接 | 3 | 2026-12-25 | 第一批 |
| **v1.94** | 工作树总览 + 同题多 Agent 竞速 | 4 | 2026-12-31 | 第一批 |
| **v1.95** | 统一 Needs You 收件箱 + 通知规则 | 3 | 2027-01-05 | 第一批 |
| **v1.96** | 主会话行内批注批量发回 + 交付卡（只读聚合） | 3 | 2027-01-08 | 第一批 |
| **v1.97** | Reviewer 自动返工 + 熔断 + 升级 Needs You | 4 | 2027-01-14 | 第一批 |
| **v1.98** | AI 同事 v1（模板 Bot + 灵魂/记忆文件 + 自动化绑定 + 运行记录） | 4 | 2027-01-20 | 第二批 |
| **合计** | | **21.5 工作日（≈4.3 周）** | **2027-01-20** | |

- **第一批（S0 + v1.93–v1.97）**：13.5 + 0.5 = 14 个日历工作日 → **2027-01-08** 完成，1 周内见 v1.93+v1.94，**2.5 周内核心闭环全部落地**。
- **4 路 Worker**（提速 15–20%）：全量约 **17.5–18 个工作日（≈3.5 周）**，约 2027-01-14 完成；含 20% 缓冲约 22 个工作日 → 2027-01-20。
- **含 25% 风险缓冲**（2–3 路）：约 27 个工作日 → 最晚 **2027-01-27**。
- 未扣法定节假日：元旦 2027-01-01（周五）落在 v1.95 窗口，按国内假期整体顺延 1 天。
- 对比 v1/v2 不再按"重做内核"估；本轮不做手机/远程（见 §2 不做清单）——若要加入手机审批页，需先单独确认远程鉴权安全边界后再估工期。

### 5.2 里程碑

| 里程碑 | 日期（2–3 路并行） | 判定 |
|---|---|---|
| M0 基线 | 2026-12-22 | `dev` 干净、门禁全绿、`feature/v1.93-session-quick-ask` 就绪 |
| M1 v1.93 | 2026-12-25 | 快问快答不读完整历史、不写主对话；上下文仪表可见；交接新建会话可用 |
| M2 v1.94 | 2026-12-31 | 「工作树」视图卡片 + 2–4 Agent 同题竞速真实可用 |
| M3 v1.95 | 2027-01-05 | 顶栏计数/收件箱/通知三处同源；四类 Needs You 统一处理 |
| M4 v1.96 | 2027-01-08 | 主会话批注批量发回可用；交付卡可看可复制证据 |
| M5 v1.97 | 2027-01-14 | Reviewer + 自动返工 3 次熔断/预算/升级 Needs You 闭环 |
| M6 v1.98 | 2027-01-20 | AI 同事模板、SOUL/MEMORY 文件、自动化绑定、运行记录可用 |

### 5.3 并行分工（参考；按文件边界，Worker 不 commit/push）

| 版本 | 主线程（我） | Worker A | Worker B | Worker C |
|---|---|---|---|---|
| v1.93 | 契约/接口、`agent_chat.py` 路由与 bridge 1 行、集成、门禁、发布 | `session_context.py` + 后端测试 | QuickAskPanel + ContextMeter + utils | SessionHandoffDialog + MainSessionView 接线 + E2E |
| v1.94 | `extension_runtime.py` 委派与 bridge 单行参数、集成、门禁、发布 | `worktree_board.py` + 后端测试 | WorktreeBoard + WorktreeCard + utils | RaceLauncher + WorkspaceNav/App/client 接线 + E2E |
| v1.95 | `needs_you.py` + `agent_chat.pending_permission_items` 契约、集成、门禁 | `needs_you.py` 实现 + 后端测试 | NeedsYouInbox 统一来源改造 + utils | App 轮询/计数/通知 + 客户端 API + E2E |
| v1.96 | `session_annotations.py` 路由与 client/types、集成、门禁 | `session_annotations.py` 实现 + 后端测试 | `delivery_card.py` + 后端测试 | SessionAnnotations + DeliveryCard + 面板接线 + E2E |
| v1.97 | `pr_watch.py` observer + bridge 单行 + `extension_runtime` 接线、集成、门禁 | `rework.py`（review/rework/ledger）+ 后端测试 | `rework.py` pr_watch 接入 + needs_you/delivery_card 扩展 | DeliveryCard 审阅/返工 UI + NeedsYou 跳转 + E2E |
| v1.98 | `bots.py` 契约、`extension_runtime` 接线、集成、门禁 | `bots.py` 后端 + 测试 | BotsBoard + BotCard + utils | BotEditor + WorkspaceNav/App/client 接线 + E2E |

---

## 6. 关键变更（按项目规则，开工前需你确认）

1. **新入口**：主导航新增「工作树」（v1.94）与「AI 同事」（v1.98），导航由 4 项变 6 项（排序：主会话 / 工作树 / AI 同事 / 协作时间线 / 流程与自动化 / 生态中心）。
2. **新接口路径约定**：
   - 会话子路由在 `agent_chat.py`：`/agent-sessions/<id>/context`、`/quick-ask`、`/handoff`、`/annotations*`。
   - 工作台聚合接口挂在既有 `ExtensionRuntime` 外挂路由：`/extensions/workbench/worktrees`、`/extensions/workbench/race`、`/extensions/needs-you`、`/extensions/workbench/delivery`、`/extensions/workbench/review`、`/extensions/workbench/rework`、`/extensions/workbench/bots*`（沿用 `handle_extensions` 的浏览器会话鉴权与脱敏；`bridge.py` 0–1 行增长，不改行数预算）。
3. **新持久化文件（均 0600、原子写、损坏备份）**：`<state>/agent-sessions/<sessionId>/annotations.json`（v1.96）、`<state>/rework.json`（v1.97）、`<state>/bots.json` + `<state>/bots/<id>/{SOUL,MEMORY}.md`（v1.98）；浏览器 localStorage 新 key：`agent-office.needs-you-seen.v1`、`agent-office.needs-you-mute.v1`（v1.95）。不改现有 `bridge-state.json` / `orchestration.json` / `workflows.json` 格式。
4. **外部调用与额度**：快问快答（v1.93）与 AI 审阅（v1.97）只在你点击时调用**已配置的 Provider**（消耗其额度）；未配置 Provider 时返回中文 409 提示并引导去设置；不自动轮询调用、不新增密钥存储。

你确认以上 4 项（或直接说「按 v3 开工」）后，我从 S0 收口基线开始，按 v1.93 → v1.98 顺序执行；每个版本结束交付门禁证据与真实走查结果，再进入下一版。
