# 开发总计划 v4 · 在工作台上开发 Agent Office（工作台迁移 + v1.93–v1.98 升级 + 自用反馈闭环）

> 日期：2026-12-21 · 状态：**执行中**（v1.93.0、v1.94.0 已发布并部署到本机；v1.94 含权限/时间线/流式修复；v1.95 任务单见 `docs/workbench/tasks/v1.95/`，剩余 v1.96–v1.98）
> 取代：[`DEVELOPMENT_PLAN_v3_BOUNDED.md`](DEVELOPMENT_PLAN_v3_BOUNDED.md)（v3 只有产品升级边界，没有把开发作业本身搬进工作台）；[`DEVELOPMENT_PLAN_LOCKED_v2_INCREMENTAL.md`](DEVELOPMENT_PLAN_LOCKED_v2_INCREMENTAL.md)、[`DEVELOPMENT_PLAN_LOCKED_v1.93_v1.97.md`](DEVELOPMENT_PLAN_LOCKED_v1.93_v1.97.md) 均已废弃。
> 上游蓝图：[`PRODUCT_DISTILLATION_WANSHEN.md`](PRODUCT_DISTILLATION_WANSHEN.md)。

**一句话**：从 S0 之后开始，**不再在聊天窗口里直接派开发**——把每个版本拆成任务单，搬进 Agent Office 工作台（开发主会话 → 派 Worker → Needs You → Worker 详情/交付卡 → 验收合入）；一边用工作台管理这次开发，一边把遇到的摩擦当版修掉，形成「用 → 记 → 改 → 再用」的闭环；产品升级按 v1.93 → v1.98 推进。

---

## 0. 和 v3 的差别（整合了什么）

| 项 | v3 | v4（本文件） |
|---|---|---|
| 产品升级范围与文件/接口边界 | 有（v1.93–v1.98） | 保留，逐版保留白名单、接口、数据、不做项 |
| 开发作业在哪里发生 | 没写（默认仍在聊天窗口） | **工作台迁移计划 M0–M6**：工作区、开发主会话、任务单入仓、派工/审批/验收/合入协议、helper CLI |
| 任务细化 | 只有版本级 WBS | **每版拆到可派工的 Task**（ID / 文件边界 / Agent / 依赖 / 预估 / 验收命令 / 波次） |
| 一边做一边修改 | 没写 | **DOGFOOD 闭环**：使用记录 `docs/DOGFOOD_LOG.md` → 分诊（P0/P1/P2）→ 当版修/下版修 → 每版双验收；每版新能力从下一版起立刻用于开发 |
| 证据 | 单测/E2E | 增加：工作台任务与验收记录导出到 `docs/evidence/workbench/` |

---

## 1. 基线（已代码调研，v3 §1 精简）

- **已有、不动**：`session_host.py`（会话/PTY 宿主、停止证明、warm reattach）；`agent_chat.py` + `agent_chat_host.py`（每会话 owner；Claude `stream-json` 常驻、Codex `exec --json` + `resume`；审批/检查点/回滚；v1.90 文件与终端 API）；`code_workspace.py`（worktree 创建/复用/子 worktree、setup hooks、diff、commit/push/PR、`reviewComments`、`continue_run` 带交接）；`orchestration.py`（Run/Task/Dispatch/Gate/Queue/Goal/重试/熔断）；`session_workers.py`（主会话派 Worker）；`pr_watch.py`（失败检查/冲突/要求修改/新评论 → 高优消息 + 唤醒协调者）；`workflows.py`、`automations.py`、`handoff.py`（16k 预算、CJK 感知）；`extension_runtime.py`（`/extensions/*` 外挂路由）；`remote_hosts.py`；`missions.py` + 旧 `/company` `/rooms` `/memories`。
- **前端已有**：主导航 4 项（主会话 / 协作时间线 / 流程与自动化 / 生态中心）；`MainSessionView`（会话列表、Worker 条、Worker 详情抽屉、派工面板、权限/审计、改动面板）；`NeedsYouInbox`（只看当前 run transcript + 工作流 ask）；`DiffViewer`（支持行选择）、`ReviewComments`、`PrWatchPanel`、`AcceptanceReview` 等旧 Inspector 组件。
- **门禁基线**：907 Python 单测、97 文件 / 1037 Vitest、13 套真实 bridge E2E；`bridge.py` 21562 行（预算 21564，**只剩 2 行**）；v1.91 在代码里不存在；v1.90 UI 在主仓库未提交；v1.92 Wave E 在 worktree 未提交。
- **本机环境**：主仓库 `agent-office` 的 `web/node_modules` 存在；仓库无 `orca.yaml`；`local_agents.detect()` 的真实 Worker 命令支持 Claude（`Bash,Read,Edit,Write,Glob,Grep`，`acceptEdits`）与 Codex（`workspace-write` + 网络）；`scripts/orchctl.py` 是协调者模式 CLI；bridge 浏览器会话鉴权 = `X-Agent-Office-Session` 头（token 在 `<state>/browser-session.token`，0600）。

---

## 2. 主线 B：把开发作业搬进 Agent Office 工作台（迁移计划 M0–M6）

### 2.1 目标与完成判定（M6 验收标准）

1. v1.93–v1.98 的**所有实现类任务**都在工作台里有记录：任务标题（`T93-1 …`）、Worker 派工、worktree/branch、日志、diff、测试、验收（`accept`）记录。
2. 聊天窗口只保留：用户决策/审批、主线程的计划与证据汇总、发布说明；**不再在聊天里直接下达或执行实现任务**。
3. 每版发布后 48 小时内（下一版开工前）能用工作台跑完一次「派 Worker → 审批 → 验收 → 合入」的真实闭环。
4. `docs/DOGFOOD_LOG.md` 中每个 P0/P1 都有处理版本与状态；无未处理 P0；P1 在最近两个版本内关闭或明确降级。
5. 每版保留工作台证据导出：`docs/evidence/workbench/vX.Y.Z/*.json`（脱敏的 Worker 列表/详情、验收与 Gate 记录摘要）。

### 2.2 角色与载体

| 角色 | 是谁 | 做什么 |
|---|---|---|
| 产品负责人 | 用户 | 确认关键变更、审批 Needs You、验收发布 |
| 主协调者 / 主线程 | 我（本窗口的 Claude Code）+ 真实工作台里的「开发主会话」 | 维护计划与任务单；在工作台建会话/派 Worker/跟进；审查 Worker 产出、复测、`accept` 合入；跑全量门禁/release-gate/部署/发布；维护 `DOGFOOD_LOG.md` |
| Worker | 真实 Claude Code / Codex CLI（由工作台在各自 worktree 启动） | 只改自己任务单白名单里的文件；不 commit/push；自测并把变更/测试/遗留写进交付；有问题走 Gate（`/ask`）或直接失败回报 |
| 工作台 | 本机 Agent Office（React 工作台 + bridge + 真实 `~/.agent-office` 或独立开发 state） | 承载：开发主会话、Worker 条与详情抽屉、Needs You 收件箱、Worktree 视图（v1.94 起）、交付卡（v1.96 起）、AI 审阅/返工（v1.97 起） |

**作业载体（本轮固定，不混用）**：
- 主路径 = **主会话 +「派 Worker」**（`POST /agent-sessions/<id>/workers`）：每次派工自动创建绑定主会话的 Run + Task + Dispatch，并在独立 worktree 启动 Worker；顶部 Worker 条与 Worker 详情抽屉可看日志/工具/diff/tests/输出尾部、回答 Gate、验收合入。
- 不把协调者模式（`orchctl.py`）与旧任务板作为本轮主路径（避免界面分叉）；主线程需要的批量操作走 `scripts/workbench_dev.py`（见 2.3）。
- 任务依赖用**波次**表达（每版 Wave 1 并行 2–3 个独立任务 → 验收后 Wave 2 接线/测试）；不依赖工作台跨 Worker 的任务 DAG。

### 2.3 迁移准备物（M1 新增到仓库，均为主线程在 `feature/v1.93-session-quick-ask` 提交）

| 文件 | 内容 | 边界 |
|---|---|---|
| `orca.yaml`（仓库根，新文件） | `setup: pnpm --dir web install --frozen-lockfile`（让每个新 worktree 自动装 web 依赖；不写密钥、不自动执行安装脚本之外的命令） | 仅此键；不改现有构建/测试脚本 |
| `scripts/workbench_dev.py`（新，stdlib） | 狗粮驱动 CLI：`health`、`add-workspace <path>`、`new-session <workspaceId> --agent --title`、`dispatch <sessionId> --task-file <md> --agent --base-branch [--model --effort --permission-mode]`、`list <sessionId>`、`show <sessionId> <dispatchId>`、`accept <taskId> [--dispatch]`、`gates <sessionId>`、`answer <gateId> <resolution>`、`stop <dispatchId>`；读取 `$BRIDGE_STATE_DIR/browser-session.token`（默认 `~/.agent-office/browser-session.token`）作为 `X-Agent-Office-Session` 发往 `http://127.0.0.1:8787`；**永不打印 token**；仅回环；`dispatch` 读取任务单 `.md` 作为 spec（超 8000 字符自动取摘要 + 文件引用）；title 自动加任务 ID 前缀 | 开发辅助脚本，不属于产品运行路径；不进 `scripts/check.sh` required；不改 bridge/serve |
| `docs/workbench/README.md`（新） | 狗粮作业手册：角色、任务单模板、派工/审批/验收/合入/发布协议、波次、降级通道、DOGFOOD 流程 | 文档 |
| `docs/workbench/tasks/v1.93/*.md` … `v1.98/*.md`（新） | 每个 Task 一个任务单文件：目标 / 现有基础 / **文件白名单（可新建、可修改）** / 禁止改动 / 接口契约 / 验收命令 / 交付格式（改了什么、怎么测、遗留）/ 提示 | 文档；随版本提交到对应 feature 分支，Worker 的 spec 引用它 |
| `docs/DOGFOOD_LOG.md`（新） | 自用反馈日志：`日期 | 场景/步骤 | 现象 | 级别 P0/P1/P2 | 处理版本 | 状态 | 证据` | 文档 |
| `docs/evidence/workbench/vX.Y.Z/`（新，每版） | 导出：Worker 列表、Worker 详情摘要（脱敏：无 token/密钥）、验收/Gate 摘要 | 证据 |

**任务单模板**（每个 Task 文件按此写，Worker 的 prompt 也要求先读）：
```
# T93-1 · 会话上下文后端
- 目标：（1–3 句）
- 现有基础：（文件/方法）
- 文件白名单：
  - 新建：session_context.py, tests/test_session_context.py
  - 修改：agent_chat.py（仅 configure + handle_http 3 条路由）, agent_chat_host.py（仅 Claude turn_complete usage）, bridge.py（仅 +1 行）
- 禁止：改其他文件；改旧接口语义；commit/push；把测试指向真实 ~/.agent-office；删除文件
- 接口契约：（见 docs/.../API_v1.93.md）
- 验收命令：python3 -m unittest tests.test_session_context tests.test_agent_chat
- 交付格式：变更文件清单 / 测试命令与结果 / 未完成与风险 / 需主线程接线事项
```

### 2.4 作业协议（每个版本固定循环）

1. **契约冻结（主线程，0.2 天，不派工）**：在 `feature/v1.9x-...`（从 `dev` 切出）提交本版任务单、接口契约片段与任务总表；确认 `bridge.py` 行数预算；把「共享文件」划给主线程接线任务，Worker 任务只碰自己白名单内文件。
2. **Wave 1 派工**：主线程用工作台（UI「派 Worker」或 `workbench_dev.py dispatch`）把 2–3 个独立 Task 派给 Worker：
   - `title = "<TaskID> · <短标题>"`；`spec` = 任务单内容（≤8000 字）；`agentKind` 常规 = Claude Code（后端/复杂逻辑）或 Codex（前端/并行任务）；`permissionMode = auto-edits`（默认；涉及安全/发布的 Task 用 `supervised`）；`baseBranch = feature/v1.9x-...`；`model/effort` 默认留空（用默认）。
   - 并发上限 **3**（本轮先按 2–3 路，4 路可作为后续提速选项）；每个 Worker 在独立 worktree。
3. **看护（Worker 运行中）**：Worker 提问 → 工作台 Gate / Needs You（v1.95 起统一收件箱）；主线程在 Worker 详情抽屉看日志、工具块、diff、tests、outputTail；失败先看是任务问题还是产品问题（后者记 DOGFOOD_LOG）。
4. **审查与复测（主线程，不丢给用户）**：Worker 完成 → 主线程看 Worker 详情（diff 与 tests）→ 在临时状态或独立检查工作树复跑任务单验收命令 + 相关测试（不在真实 state 上跑测试）→ 通过则 `accept`（`POST /orchestration/tasks/<taskId>/accept`，确认 `mergedToBase=true`；未合入按 `baseMerge.code` 处理冲突/脏树）；不通过 → 在工作台里 `retry`（带文字反馈）或追加 follow-up 消息（v1.96 起用批注批量发回）。
5. **Wave 2 接线/验收**：Wave 1 任务合入 feature 分支后，主线程（或一个接线 Worker）做共享文件接线（`extension_runtime.py`、`App.tsx`、`client.ts`、`types.ts`、E2E 脚本、`scripts/check-web.sh`），并派/跑真实 bridge E2E；E2E 结果回填 Worker 详情或任务单。
6. **版本发布（主线程）**：在 feature 分支复跑全量门禁（unittest + web typecheck/lint/format/test/build + `check.sh` + `check-web.sh` + 3 轮 `release-gate.sh` + 部署/真实入口走查）→ feature 合入 `dev` → 合入 `main` 并打 tag `vX.Y.0` → 更新本机安装副本 → 写 `VERSION`/`CHANGELOG`/`ACCEPTANCE`/`GLOBAL_CHECK`/专题文档 → 导出工作台证据到 `docs/evidence/workbench/vX.Y.Z/` → 记录自用验收结果。
7. **自用验收（每版结束）**：主线程用本版新能力 + 工作台完成一个真实小闭环（见各版「自用验收点」），把摩擦记入 `docs/DOGFOOD_LOG.md`，能当版修的小问题立刻修（补丁版 vX.Y.1 或并入下一版首批任务），否则进 backlog。

**降级通道**：若工作台自身缺陷阻塞开发（如派工接口报错、Worker 启动失败、Needs You 丢消息），主线程可临时用 `scripts/workbench_dev.py` 直调 bridge 或本地 git worktree 继续推进，但必须在 `DOGFOOD_LOG.md` 记 P0 并在 **1 个工作日内**修复/绕过；不得长期绕过工作台。

### 2.5 自用反馈闭环（"一边做一边修改"）

- **观察项（开工前预判，重点验证）**：
  1. 主会话派 Worker 一次只建一个 Run（无跨任务依赖）→ 看波次管理是否够顺手（v1.94 工作树看板是否缓解）。
  2. Worker 详情里看得全不全（日志/diff/tests/耗时）；验收合入流程顺不顺。
  3. Gate 提问/审批是否容易漏（v1.95 前分散在各 Worker 抽屉，v1.95 后看统一收件箱与顶栏计数）。
  4. 审阅 Worker 产出是否方便（v1.96 前靠 diff + 口述，v1.96 后看批注/交付卡是否省事）。
  5. 长开发主会话的问题（v1.93 快问快答/交接是否真的提速、是否少爆窗）。
  6. Worktree 依赖是否自动装好（`orca.yaml` setup）、测试跑不跑得动。
- **分级与处理**：
  - **P0 阻塞**：当版立即修（计入当版缓冲；超过 0.5 天停下报告）。
  - **P1 明显影响效率**（多 2 次以上点击/信息缺失/误报）：当版收尾前修，或在下一版 Wave 1 加一个修复 Task。
  - **P2 小摩擦/建议**：记入 backlog，下一版计划评审时排。
- **记录字段**：日期 / 场景（建会话、派工、审批、验收、合入、发布、查看） / 步骤 / 现象 / 期望 / 级别 / 处理版本 / 状态 / 证据（截图或日志路径，脱敏）。
- **每版双验收**：① 产品验收（§3 各版验收 + DoD）；② 自用验收（本版用工作台完成开发闭环的步骤数、卡点数、DOGFOOD 关闭情况）。

---

## 3. 主线 A：产品升级 v1.93 → v1.98（含工作台任务拆解）

> 通用 DoD（每版）：单测 + 真实 bridge E2E（临时 state/端口/仓库，零 console error，390px）+ 全量 unittest + web typecheck/lint/format/test/build + `check.sh` + `check-web.sh` + 3 轮 `release-gate.sh` 3/3 + 部署/真实入口走查 + 文档如实记录 + 工作台证据导出。`bridge.py` 预算 21564 不变（本轮最多 +1 行）。新持久化文件一律 0600 原子写、损坏备份为空。

### 3.1 v1.93 · 快问快答 + 上下文仪表 + 新会话交接（3 个工作日）

- **解决什么**：长任务问一句要等很久（原痛点）；上下文占用不可见；无法带交接开新会话。
- **现有基础**：`agent_chat_host.py`（`turn_complete`）、`agent_chat._session_events_all/_send_message`、`bridge.provider_chat`（`bridge.py:1092`，OpenAI/Anthropic/Gemini，返回 tokens）、`handoff.estimate_tokens/_truncate_to_tokens`、`api.createAgentSession/sendAgentSessionMessage`。
- **改动边界**：
  - 新增后端 `session_context.py`（~350 行）：`estimate_context(events)`、`build_status_pack(session, events, budget)`（状态/待审批/最近 6 条消息/最近 8 个工具调用与结果摘要/最后错误，硬上限）、`build_handoff(session, events, budget)`（原请求 + 最近轮次 + 关键工具结果，省略留计数，问题永不截断）、`quick_ask(...)`（只喂 status pack 给 `provider_chat`，`max_tokens=400`，不写 session、不调 owner）。
  - 新增接口（`agent_chat.py` `handle_http`）：`GET /agent-sessions/<id>/context` → `{ok, context:{estimatedTokens, budgetTokens, usageRatio, source:'provider'|'estimate', lastTurn, eventCount, scannedEvents}}`；`POST /agent-sessions/<id>/quick-ask` `{question(1..2000), providerId?, model?, budgetTokens?=4000(≤8000)}` → `{ok, answer, model, provider, tokensIn, tokensOut, durationMs, pack}`；错误 400/404/409 `provider_not_configured`/502 `quick_ask_failed`；`POST /agent-sessions/<id>/handoff` `{budgetTokens?=16000, 1024..64000}` → `{ok, handoff:{text, estimatedTokens, budgetTokens, included, omitted, sourceSeq}}`；错误 400 `bad_handoff_budget`。
  - 修改后端（白名单 3 文件）：`agent_chat.py`（`configure` 加 `provider_chat=None`；`handle_http` +3 路由，约 +25 行，延迟 import）；`agent_chat_host.py`（Claude `result` 含 `usage` 时并入 `turn_complete`，约 +3 行）；`bridge.py`（`agent_chat.configure(...)` +1 行 `provider_chat=provider_chat,` → 21563）。
  - 新增前端（`web/src/components/mainsession/`）：`quickAskUtils.ts`、`QuickAskPanel.tsx`（问题→回答/耗时/模型/"未读取完整历史"标记/错误重试）、`ContextMeter.tsx`（占用条 + 详情 + 生成交接）、`SessionHandoffDialog.tsx`（预览、预算 1024–64000、复制、"用此交接新建会话" = `createAgentSession` + `sendAgentSessionMessage` 发送交接文本）、`handoffUtils.ts`、`quickAsk.css` + 测试。组件通过 props 注入回调，不改共享文件。
  - 修改前端（接线）：`MainSessionView.tsx`（Header 加「快问快答」+ `<ContextMeter>`，挂弹层，约 +35 行）；`api/client.ts` / `api/types.ts`（3 个方法 + 类型）。
  - 不改：`agent_chat_host.py` 启动参数/turn/审批协议（除 usage）；`MainSessionChangesPanel`、`WorkerDetailDrawer`、`orchestration/workflows/code_workspace`。
- **工作台任务拆解**（`feature/v1.93-session-quick-ask`，base `dev`）：

| Task | 执行 | 交付 / 文件白名单 | 依赖 | 预估 | 验收命令 |
|---|---|---|---|---:|---|
| T93-1 会话上下文后端 | Worker-1（Claude） | 新建 `session_context.py`、`tests/test_session_context.py`；改 `agent_chat.py`（configure + 3 路由）、`agent_chat_host.py`（usage）、`bridge.py`（+1 行）、`tests/test_agent_chat.py` 增补 | 契约 | 1.2d | `python3 -m unittest tests.test_session_context tests.test_agent_chat` |
| T93-2 快问快答/仪表前端 | Worker-2（Codex） | 新建 `mainsession/quickAskUtils.ts`、`QuickAskPanel.tsx`、`ContextMeter.tsx`、`quickAsk.css` + 测试（不改 `client.ts/types.ts/MainSessionView.tsx`） | 契约 | 1.0d | `pnpm --dir web test --run src/components/mainsession`（相关） |
| T93-3 交接对话框前端 | Worker-3（Codex） | 新建 `mainsession/handoffUtils.ts`、`SessionHandoffDialog.tsx` + 测试 | 契约 | 0.7d | 相关 Vitest |
| T93-4 接线 + E2E | Worker-2 → 主线程（Wave 2） | `api/client.ts`、`api/types.ts`、`MainSessionView.tsx` 接线、`MainSessionView.test.tsx`、`web/tests/e2e/real-bridge-quick-ask.mjs`、`scripts/check-web.sh` | T93-1/2/3 | 0.8d | 新 E2E（200+ 事件 + mock Provider：prompt ≤ 预算、主会话无新增 `user_message`、交接新会话成功、390px、零 console error） |

- **自用验收点**：v1.94 开发时，用「快问快答」问开发主会话"现在进度/卡在哪"（不触发主 turn）；会话变长后用「生成交接 → 新建会话」继续。
- **工期**：3 个工作日；主线程另含契约 0.2d + 集成/门禁/发布 0.6d。

---

### 3.2 v1.94 · 工作树总览 + 同题多 Agent 竞速（4 个工作日）

- **解决什么**：worktree 成为一等视图（卡片 + 单一状态）；一句 prompt 同时起 2–4 个 Agent 在各自 worktree 竞速。
- **现有基础**：`CODE_WORKSPACES.list_workspaces/list_runs`、`ORCHESTRATION.create_run/add_task/create_dispatch`、`session_workers.dispatch_worker`（可复用的派工流程）、`bridge._session_worker_hooks_bundle()`、`local_agents.detect()/readiness()`、`PR_WATCHES.list_watches`、`ExtensionRuntime` 外挂路由。
- **改动边界**：
  - 新增后端 `worktree_board.py`（~450 行）：`derive_status(run, dispatch, pr_watch)` 纯函数 → `working / blocked / review / done / failed / idle` + `reason`（全分支映射表写进文档与测试）；`list_cards(workspace_id="", limit=50)` 聚合 `list_runs` + dispatch（按 `codeRunId` 关联）+ PR watch → `{id, codeRunId, runId, dispatchId, taskId, workspaceId, workspaceName, title, branch, worktree, agentName, agentKind, model, status, statusReason, prUrl, pr, commentsCount, sessionId, createdAt, updatedAt, endedAt}`（跳过 removed/archived，folder 同样返回）；`launch_race(body)`：`{workspaceId, prompt(1..8000), agents:[{agentKind, model?, effort?, permissionMode?}](2..4 且组合不重复), baseBranch?}` → 复用同款校验/hooks：任一 Agent 校验失败在创建前 400；创建 `ORCHESTRATION.create_run({workspaceId, objective: prompt[:120], source:'workbench-race', concurrency: n})` → 每 Agent 一个 Task（`title:"竞速 <i> · <agentName>"`, `spec: prompt`）+ Dispatch（`agentCmd`, `agentName`, model/effort/providerId, `source:'workbench-race'`）→ `worker_start(dispatch)`；单个启动失败 `record_failure` 并在该项 `error` 返回、不阻塞其他项（201）。
  - 新增接口（`ExtensionRuntime` 委派，沿用浏览器会话鉴权 + 脱敏）：`GET /extensions/workbench/worktrees?workspaceId=&limit=`；`POST /extensions/workbench/race`。
  - 修改后端：`extension_runtime.py`（`handles()`/`_dispatch` 加 workbench 分支；构造 `WorktreeBoard` 用 `EXT_RUNTIME` 传入的 `workflows`、`pr_watches`、`agent_chat_module`、`local_agents`、`worker_hooks_getter`、`provider_chat_fn`）；`bridge.py` 只改既有 `EXT_RUNTIME = ...` 单行追加 kwargs（**0 行增长**）。
  - 新增前端 `web/src/components/worktrees/`：`WorktreeBoard.tsx`（按工作区分组、3s 轮询、隐藏暂停、空/加载/错误态）、`WorktreeCard.tsx`（状态字形+原因、Agent、分支、PR/检查、批注数、时间；点击 → 有 sessionId 去主会话；有 codeRunId 开只读 diff 抽屉）、`RaceLauncher.tsx`（prompt + 选 2–4 个 Agent（`api.listAgentSessionAgents()` 显示就绪原因）、模型/权限折叠、中文错误）、`worktreeUtils.ts`、`worktrees.css` + 测试。
  - 修改前端：`WorkspaceNav.tsx`（`WorkspaceView` 加 `'worktrees'`，第 2 项「工作树」，文案「一个工作区，五个入口」）；`App.tsx`（`worktreesOpen`、`selectWorkspaceView`、`LazyWorktreeBoard`）；`api/client.ts` / `api/types.ts`（`listWorkbenchWorktrees`、`launchWorkbenchRace` + 类型）。
  - 不改：`code_workspace.py`、`session_workers.py`、`orchestration.py` 语义；`MainSessionView.tsx` 不动。
- **工作台任务拆解**（`feature/v1.94-worktree-board`）：

| Task | 执行 | 交付 / 文件白名单 | 依赖 | 预估 | 验收命令 |
|---|---|---|---|---:|---|
| T94-1 工作树聚合与竞速后端 | Worker-1（Claude） | 新建 `worktree_board.py`、`tests/test_worktree_board.py` | 契约 | 1.6d | `python3 -m unittest tests.test_worktree_board` |
| T94-2 工作树看板前端 | Worker-2（Codex） | 新建 `components/worktrees/WorktreeBoard.tsx`、`WorktreeCard.tsx`、`worktreeUtils.ts`、`worktrees.css` + 测试 | 契约 | 1.3d | 相关 Vitest |
| T94-3 竞速启动器前端 | Worker-3（Codex） | 新建 `components/worktrees/RaceLauncher.tsx`、`raceUtils.ts` + 测试 | 契约 | 0.9d | 相关 Vitest |
| T94-4 接线 + E2E | Worker-2 → 主线程（Wave 2） | `extension_runtime.py`、`bridge.py`（EXT_RUNTIME 单行）、`WorkspaceNav.tsx`、`App.tsx`、`client.ts`/`types.ts`、`real-bridge-worktrees.mjs`、`check-web.sh` | T94-1/2/3 | 0.9d | 新 E2E（2 Agent 同题起跑 → 2 卡片/two branch → working→done/review → 只读 diff → 刷新恢复 → 390px、零错误） |

- **自用验收点**：v1.95 起用「工作树」看板跟踪 Worker 卡片；在 v1.95 的一个小任务上用 RaceLauncher 做一次真实双 Agent 竞速（验证并选优）。
- **工期**：4 个工作日；主线程另含契约 0.2d + 集成/门禁/发布 0.6d。

---

### 3.3 v1.95 · 统一 Needs You 收件箱 + 通知规则（3 个工作日）

- **解决什么**：一个收件箱收齐主会话审批 / Worker Gate、等待、失败 / 工作流 ask /（v1.97 起）返工升级；顶栏计数同源；通知有边界。
- **现有基础**：`NeedsYouInbox`、`needsyou/attention.ts`、`/workflows/asks`、gate / permission / workflow ask 的现有 resolve 接口、`utils/notifications.ts`。
- **改动边界**：
  - 新增后端 `needs_you.py`（~350 行）：`collect(...)` 聚合五源（第 5 源 v1.97 接）：① 主会话 open permission（`agent_chat.pending_permission_items()`）→ `kind:'permission'`，`deepLink:{view:'main', sessionId}`；② 全部未解决 orchestration Gate → `kind:'gate'`，`deepLink:{runId, dispatchId}`；③ 失败 dispatch `dispatch_failed` / 未关联 open gate 的等待 dispatch `dispatch_waiting`（有关联 gate 的不重复计数；规则沿用 `attention.ts` 并成为后端单一真相）；④ 工作流 pending ask → `kind:'workflow_ask'`，`deepLink:{view:'workflows', workflowRunId, stepId}`。统一 item `{id, kind, source, workspaceId?, title, detail, createdAt, actions[], risk?, options?, deepLink}`；倒序；`{ok, items, counts:{total, byKind}, generatedAt}`。只读，不落盘、不存已读。
  - 新增接口：`GET /extensions/needs-you`（`ExtensionRuntime` 委派）。
  - 修改后端：`agent_chat.py`（`pending_permission_items()`，~30 行；`waiting_permission` 会话读 owner `/status` 的 `pendingPermissions`，失败回退事件扫描）；`extension_runtime.py`（挂路由 + 委派）。`bridge.py` 0 行。
  - 新增前端：`needsyou/needsYouCenterUtils.ts`（统一 item → 分区/文案/深链/动作纯函数）+ 测试。
  - 修改前端：`NeedsYouInbox.tsx`（新增可选 props `items?, loading?, error?, onRefresh?, onJump?`；按来源分区渲染 + 来源徽标 + 全部已读 + 静音开关；保留旧 transcript/workflowAsks 兼容）；`App.tsx`（`needsYouItems` 可见时 10s + 打开弹窗时拉取，失败回落旧 `collectAttention(transcript)` 计数；`needsYouCount = counts.total`；`onJump` 深链；通知仅 `document.hidden || !document.hasFocus()` 时发；seen/mute localStorage：`agent-office.needs-you-seen.v1`、`agent-office.needs-you-mute.v1`）；`api/client.ts` / `types.ts`（`getNeedsYou()` + 类型）。
  - 不改：各来源提交接口与现有内联 UI；不做服务端已读。
- **工作台任务拆解**（`feature/v1.95-unified-needs-you`）：

| Task | 执行 | 交付 / 文件白名单 | 依赖 | 预估 | 验收命令 |
|---|---|---|---|---:|---|
| T95-1 统一 Needs You 后端 | Worker-1（Claude） | 新建 `needs_you.py`、`tests/test_needs_you.py`；改 `agent_chat.py`（helper）、`extension_runtime.py`（`/extensions/needs-you`） | 契约 | 1.4d | `python3 -m unittest tests.test_needs_you` |
| T95-2 收件箱统一来源前端 | Worker-2（Codex） | 新建 `needsyou/needsYouCenterUtils.ts` + 测试；改 `NeedsYouInbox.tsx`、`NeedsYouInbox.test.tsx` | 契约 | 1.1d | `pnpm --dir web test --run src/components/needsyou` |
| T95-3 计数/通知接线 + E2E | Worker-3（Codex） | 改 `App.tsx`、`utils/notifications.ts`、`client.ts`/`types.ts`；新建 `real-bridge-needs-you.mjs`、`check-web.sh` | T95-1/2 | 0.9d | 新 E2E（主会话审批 + 工作流 ask + 失败 Worker → 计数 3 → 收件箱三类 → 处理后归 0 → 390px、零错误） |

- **自用验收点**：v1.96 起所有 Worker 的 Gate/审批/失败只从统一收件箱处理；顶栏计数与收件箱一致。
- **工期**：3 个工作日；主线程另含契约 0.2d + 集成/门禁/发布 0.5d。

---

### 3.3b v1.96（插队，2026-12-23）· 外部 Agent 协作：添加外部 Agent + 派活 + 结果回传（直连版 MVP）（1 个工作日）

- **解决什么**：工作台一键「添加外部 Agent」→ 生成一次性接入码与一段可转发的话（含一行 `curl -fsSL "<base>/join/<code>" | python3 - --name "…"` 命令）→ 发给朋友的 Agent → 对方运行后接入、心跳、出现在外部 Agent 列表 → 我给它派任务 → 它在本机执行本地 Agent CLI（claude / codex / gemini / 自定义命令）→ 结果回传进入任务列表与统一 Needs You 收件箱。
- **开源参考结论**（2026-12-23 GitHub 调研）：不整包引入；协议借 A2A（任务状态 / artifacts / 能力卡，v2 再兼容）、连接借 Happy（一次性邀请码 + 双方出站 relay，v2）、朋友侧适配借 acpx/agentapi（单文件连接器）。
- **改动边界**（不碰 `bridge.py`，0 行变化）：
  - 新增 `external_agents.py`：`<state>/external-agents.json`（0600 原子）+ 一次性邀请码（8 位、30 分钟、可撤销）+ 外部 Agent（token 只在接入时返回一次、落盘 sha256；心跳 60s 在线窗口）+ 任务队列（queued→running→completed/failed、`result.output` ≤20000、ack 确认）+ 内置对外 HTTP 服务（`AO_EXTERNAL_AGENTS_HOST` 默认 `0.0.0.0`、`AO_EXTERNAL_AGENTS_PORT` 默认 `8790`；只暴露 `GET /join/<code>` 与 `/api/claim|heartbeat|tasks|tasks/<id>/claim|result`）。
  - 新增 `external_agent_join.py`：单文件纯标准库连接器（`/join/<code>` 下发时替换 `__AO_JOIN_BASE__` / `__AO_JOIN_CODE__`）；`--agent claude|codex|gemini|cmd`、`--cwd`、`--once`、`--timeout`。
  - 改 `extension_runtime.py`（构造并启动对外服务 + `/extensions/external-agents/*` 管理路由：status / invites / revoke / remove / tasks / ack；baseUrl 可由请求体覆盖或按 Host/局域网 IP 推导）与 `needs_you.py`（新来源 `external_result`，deepLink `{view:'external', agentId, taskId}`，ack 后消失）。
  - 前端：新增 `components/external/ExternalAgentsPanel.tsx`、`externalAgentsUtils.ts`、`externalAgents.css` + 测试；改 `WorkspaceHeader.tsx`（「添加外部 Agent」按钮）、`App.tsx`（面板状态、打开时 2s 轮询、Needs You 跳转 `external`）、`client.ts`/`types.ts`、`needsYouCenterUtils.ts`（`external_result` 标签/分组）；新增真实 bridge E2E `real-bridge-external-agent.mjs` + `check-web.sh`。
  - **非目标（v2 再做）**：免配置公网 relay（WebSocket 出站 + E2E 加密）；A2A 兼容端点；外部 Agent 直接改本机 worktree（MVP 是任务说明 → 文本/diff 结果回传 → 我审阅采纳）。
- **工作台任务拆解**（`feature/v1.96-external-agents`，Claude + Gemini 双通道；详见 `docs/workbench/tasks/v1.96/`）：

| 波次 | Task | 执行 | 交付 / 文件白名单 | 依赖 | 验收命令 |
|---|---|---|---|---|---|
| W1 | T96-1 外部 Agent 后端核心 | Claude | 新建 `external_agents.py`、`tests/test_external_agents.py` | 契约 | `python3 -m unittest tests.test_external_agents` |
| W1 | T96-2 连接器脚本 | Gemini（503 → Claude 兜底） | 新建 `external_agent_join.py`、`tests/test_external_agent_join.py` | 契约 | `python3 -m unittest tests.test_external_agent_join` |
| W2 | T96-3 管理路由 + Needs You 来源 | Claude | 改 `extension_runtime.py`、`needs_you.py`；新建 `tests/test_external_agents_routes.py` | T96-1 | `python3 -m unittest tests.test_external_agents_routes tests.test_needs_you tests.test_extension_runtime` |
| W2 | T96-4 外部 Agent 面板前端 | Gemini | 新建 `components/external/ExternalAgentsPanel.tsx`、`externalAgentsUtils.ts`、`externalAgents.css` + 测试（只新建文件） | 契约 | `pnpm --dir web test --run src/components/external` |
| W3 | T96-5 接线 + 真实 E2E | Claude | 改 `WorkspaceHeader.tsx`、`App.tsx`、`client.ts`/`types.ts`、`needsYouCenterUtils.ts`；新建 `real-bridge-external-agent.mjs`、`check-web.sh` | T96-1..4 已合入 | 新 E2E（生成指令 → 连接器真实接入 → 派任务 → fake claude 执行回传 → Needs You「外部结果」→ 知道了 → 390px、零错误） |

- **自用验收点**：把生成的接入指令发给朋友的 Agent，接入后派一个真实任务并确认结果。
- **工期**：约 1 个工作日（插队）；主线程另含契约 0.2d + 集成/门禁/发布 0.5d。**原 v1.96（批注+交付卡）顺延为 v1.97**（分支 `feature/v1.96-review-delivery-card` 保留），原 v1.97 → v1.98，原 v1.98 → v1.99。

---

### 3.4 v1.96（原版，已顺延为 v1.97）· 主会话行内批注批量发回 + 交付卡（只读聚合）（3 个工作日）

- **解决什么**：主会话改动面板按行批注、多处批注一次发回主 Agent；任意 Code Run/Worker 的交付用一张卡看清并复制证据、跳转。
- **现有基础**：`DiffViewer`（行选择）、`ReviewComments`、`code_workspace.reviewComments` 与 `get_diff`、`changesUtils.ts`、`MainSessionChangesPanel`、`AcceptanceReview`、`pr_watch.public_watch`、dispatch `attach_code_run`、`continue_run` 的 `continuedBy` 链。
- **改动边界**：
  - 新增后端 `session_annotations.py`（~260 行）：存储 `<state>/agent-sessions/<sessionId>/annotations.json`（0600 原子、RLock、损坏备份）；`{id, file, line, lineEnd, lineContent, body(≤2000), status:'open'|'sent'|'resolved', createdAt, sentAt, requestId}`；≤100 条/会话；`file` 必须是工作区内相对路径、`line ≥ 1`；`send_annotations` 组装文本（`文件:行[-行尾]` + 行内容 + 批注 + 汇总）→ `agent_chat._send_message`（默认 `queue`；归档 409 `session_archived`；未运行 409 `session_not_running`）→ 标 `sent`。**v1 不做自动跟行**：重载 diff 比对同行文本，不一致标「锚点可能漂移」。
  - 新增后端 `delivery_card.py`（~300 行）：`GET /extensions/workbench/delivery?codeRunId=` 只读聚合——链尾解析（沿 `continuedBy`）+ 反查 dispatch/run/task + PR watch：`{ok, delivery:{target, diff:{scope, files, filesChanged, additions, deletions, truncated}, checks:{commit, pushedAt, pushedRemote, prUrl, prWatch, tests:{command, outputTail}}, comments:{total, open, sent}, annotations:{count}, verdicts:[], rework:{attempts:0, max:3, history:[]}, evidence[], actions[]}}`；缺失降级为 null/空；`verdicts/rework` v1.97 接入。
  - 新增接口：`GET /agent-sessions/<id>/annotations`；`POST /agent-sessions/<id>/annotations`；`POST /agent-sessions/<id>/annotations/<aid>/resolve`；`POST /agent-sessions/<id>/annotations/<aid>/delete`；`POST /agent-sessions/<id>/annotations/send`；`GET /extensions/workbench/delivery`。
  - 修改后端：`agent_chat.py`（annotations 5 条分支，~+20 行）；`extension_runtime.py`（`_dispatch` 加 delivery → `delivery_card`）。`bridge.py` 0 行。
  - 新增前端：`mainsession/SessionAnnotations.tsx`、`annotationUtils.ts`、`annotations.css` + 测试；`components/worktrees/DeliveryCard.tsx`、`deliveryUtils.ts` + 测试。
  - 修改前端：`MainSessionChangesPanel.tsx`（diff 区用 `DiffViewer` + 底部 `SessionAnnotations`，约 +60 行；提交/回滚/检查点不动）；`WorkerDetailDrawer.tsx`（头部「交付卡」按钮 + 自挂 `DeliveryCard`，约 +20 行）；`WorktreeCard.tsx`（「交付卡」按钮）；`client.ts`/`types.ts`。
  - 不改：`code_workspace.py` 的 `reviewComments` 与 `/code/runs/<id>/comments*`；`pr_watch.py`；`orchestration.py`；不重复造 commit/push/PR 对话框（交付卡 = 只读聚合 + 复制证据 + 跳转）。
- **工作台任务拆解**（`feature/v1.96-review-delivery-card`，Claude + Gemini 双通道，每波 2 路并行）：

| 波次 | Task | 执行 | 交付 / 文件白名单 | 依赖 | 预估 | 验收命令 |
|---|---|---|---|---:|---|
| W1 | T96-1 主会话批注后端 | Claude | 新建 `session_annotations.py`、`tests/test_session_annotations.py`；改 `agent_chat.py`（5 条 annotations 路由） | 契约 | 1.2d | `python3 -m unittest tests.test_session_annotations` |
| W1 | T96-2 批注面板前端 | Gemini | 新建 `mainsession/SessionAnnotations.tsx`、`annotationUtils.ts`、`annotations.css` + 测试（只新建文件） | 契约 | 0.9d | `pnpm --dir web test --run src/components/mainsession` |
| W2 | T96-3 交付卡聚合后端 | Claude | 新建 `delivery_card.py`、`tests/test_delivery_card.py`；改 `extension_runtime.py`（delivery 分支） | 契约 | 1.0d | `python3 -m unittest tests.test_delivery_card` |
| W2 | T96-4 交付卡组件前端 | Gemini | 新建 `worktrees/DeliveryCard.tsx`、`deliveryUtils.ts` + 测试（只新建文件，按契约 props 渲染） | 契约（T96-3 响应结构） | 0.6d | `pnpm --dir web test --run src/components/worktrees` |
| W3 | T96-5 接线 + 真实 E2E | Claude | 改 `MainSessionChangesPanel.tsx`、`WorkerDetailDrawer.tsx`、`WorktreeCard.tsx`、`client.ts`/`types.ts`；新建 `real-bridge-review-card.mjs`、`check-web.sh` | T96-1..4 已合入 | 1.0d | 新 E2E（加 2 条批注 → 批量发送 → 主会话新增 1 条含两条批注的 `user_message` → 已发送 → 交付卡 diff/证据 → 复制摘要 → 390px、零错误） |

- **自用验收点**：v1.97 的 Worker 交付用「交付卡」查看证据；在开发主会话改动上用一次批注批量发回（例如让主会话补测试或更新文档）。
- **工期**：约 2.5 个工作日（Claude + Gemini 双通道 3 波）；主线程另含契约 0.2d + 集成/门禁/发布 0.5d。

---

### 3.5 v1.98（原 v1.97）· Reviewer 自动返工 + 熔断 + 升级 Needs You（4 个工作日）

- **解决什么**：独立 Reviewer 出 verdict；PR 失败检查/冲突/要求修改/新评论自动回给 owning Worker 在同一 worktree 续作；最多 3 次、有 token 预算，超限升 Needs You。
- **现有基础**：`pr_watch.run_check`（`lastActionInfo.fingerprint`、唤醒协调者）、`code_workspace.continue_run`（同 worktree 续作，`continuedBy` 链；路由 `POST /code/runs/<id>/continue`）、`bridge.provider_chat`、v1.95 Needs You、v1.96 交付卡。
- **改动边界**：
  - 新增后端 `rework.py`（~420 行）：`<state>/rework.json`（0600 原子、RLock、损坏备份）：`{version:1, chains:{<rootCodeRunId>:{attempts, maxAttempts:3, budgetTokens:200000, spentTokens, history:[{fingerprint, at, reason, verdictId?, fromCodeRunId, newCodeRunId?, tokensIn, tokensOut, error?}], verdicts:[{id, verdict, summary, findings:[{severity, file, line, body}], provider, model, tokensIn, tokensOut, createdAt}], escalated, escalatedAt}}, fingerprints:{...}}`。① `review(code_run_id, body)`：任务 spec/prompt + 链尾 diff（优先 `branch`，回退 `turn`/`uncommitted`，截断 40k 字符）+ 测试输出尾部 + 批注 → `provider_chat_fn(provider_id, prompt, system=REVIEWER_SYSTEM, max_tokens=1200)`，要求 JSON `{verdict, summary, findings[]}`（去 fence、取首个 JSON；非法 = 失败）；未配 Provider 409 `provider_not_configured`；失败 502 `review_failed`；成功记 verdict 并累加 spentTokens。② `request_rework(code_run_id, {feedback?, verdictId?, source, fingerprint?})`：`attempts ≥ 3` → 409 `rework_limit_reached` + 升级；`spentTokens ≥ budgetTokens` → 409 `rework_budget_exhausted` + 升级；否则 `CODE_WORKSPACES.continue_run(latest_run_id, {feedback})`（沿用原 Agent/模型，不升权）→ 成功 `attempts+1` 记 history/`newCodeRunId`；启动失败记 history error、不计数、502 `rework_start_failed`。③ `handle_pr_action(watch, observed, action)`（`pr_watch` 的 `action_observer`，异常吞掉）：仅 `action.triggered` 且 `watch.codeRunId` 非空；action fingerprint 去重；失败摘要（失败检查名/冲突/要求修改/新评论数，≤800 字）→ `request_rework(source='pr_watch')`。④ `escalations()` 供 `/extensions/needs-you` 生成 `kind:'rework_exhausted'`（`id:'rework:<chainId>'`，`deepLink:{view:'worktrees', codeRunId, open:'delivery'}`）。
  - 新增接口：`POST /extensions/workbench/review` `{codeRunId, providerId?, model?}`；`POST /extensions/workbench/rework` `{codeRunId, feedback?, verdictId?, source?:'manual'}`。
  - 修改后端：`pr_watch.py`（`PrWatchStore.__init__` 加 `action_observer=None`；`run_check` action 触发且消息入队后 try/except 调用，约 +8 行；不改轮询/指纹/消息格式/策略）；`bridge.py`（`PR_WATCHES = ...` 既有 `webhook_observer=...` 同一行尾追加 `action_observer=lambda *a, **k: EXT_RUNTIME and EXT_RUNTIME.on_pr_watch_action(*a, **k)`，**0 行增长**）；`extension_runtime.py`（review/rework 路由 + `on_pr_watch_action`）；`needs_you.py`（加 rework 升级源）；`delivery_card.py`（填 verdicts/rework/escalated）。
  - 修改前端：`DeliveryCard.tsx`（「AI 审阅」按钮 + verdict 卡片 + findings + 「发回返工」+ `n/3` + 预算/历史 + 升级提示）；`NeedsYouInbox` / `needsYouCenterUtils.ts`（`rework_exhausted` 项 + 跳转）；`WorktreeBoard`（`deliveryTarget` state 支持外部打开交付卡）；`client.ts`/`types.ts`。
  - 不改：`pr_watch.py` 检查/指纹/消息/策略；`orchestration.py`；`code_workspace.continue_run`；`workflows.py`。
- **工作台任务拆解**（`feature/v1.98-reviewer-rework`，Claude + Gemini 双通道；原「后端接线」拆为 T98-3/T98-4，原前端改为 T98-2）：

| 波次 | Task | 执行 | 交付 / 文件白名单 | 依赖 | 预估 | 验收命令 |
|---|---|---|---|---:|---|
| W1 | T98-1 返工与审阅核心 | Claude | 新建 `rework.py`、`tests/test_rework.py` | 契约 | 1.5d | `python3 -m unittest tests.test_rework` |
| W1 | T98-2 审阅/返工前端 | Gemini | 改 `DeliveryCard.tsx`、`deliveryUtils.ts`、`NeedsYouInbox.tsx`/`needsYouCenterUtils.ts`、`WorktreeBoard.tsx`、`client.ts`/`types.ts`；补 Vitest | 契约 | 1.2d | `pnpm --dir web test --run src/components/worktrees src/components/needsyou` |
| W2 | T98-3 后端接线：路由与回调 | Claude | 改 `pr_watch.py`（action_observer）、`bridge.py`（PR_WATCHES 单行，0 行增长）、`extension_runtime.py`（review/rework/`on_pr_watch_action`）；补测试 | T98-1 | 0.9d | `python3 -m unittest tests.test_extension_runtime tests.test_pr_watch` |
| W2 | T98-4 Needs You 升级源 + 交付卡回填 | Gemini | 改 `needs_you.py`（`rework_exhausted` 源）、`delivery_card.py`（verdicts/rework/escalated）；补 `tests/test_needs_you.py`、`tests/test_delivery_card.py` | T98-1 | 0.5d | `python3 -m unittest tests.test_needs_you tests.test_delivery_card` |
| W3 | T98-5 真实 E2E | Claude | 新建 `web/tests/e2e/real-bridge-rework.mjs`、`check-web.sh` 登记 | T98-1..4 已合入 | 0.7d | E2E（假 gh 第 1–3 次失败检查 → 自动返工 1/2/3 次同 worktree 续作 → 第 4 次达上限 → Needs You 升级项 → 打开交付卡；AI 审阅 request_changes 显示 findings；390px、零错误） |

- **自用验收点**：给开发分支开 PR watch → 用假/真实失败触发一次返工；下一版 Worker 交付先用「AI 审阅」预检。
- **工期**：约 3 个工作日（Claude + Gemini 双通道 3 波）；主线程另含契约 0.2d + 集成/门禁/发布 0.6d。

---

### 3.6 v1.99（原 v1.98）· AI 同事 v1（模板 Bot + 灵魂/记忆文件 + 自动化绑定 + 运行记录）（4 个工作日）

- **解决什么**：旧公司/记忆资产与新工作流/自动化接成「AI 同事」：从模板创建、有 `SOUL.md`/`MEMORY.md`、绑定已有自动化、看最近运行、一键对话。
- **现有基础**：`automations.py`（interval/webhook → start_workflow/create_run）、`workflows.py`、`agent_chat`、`local_agents`、旧 `/company` `/rooms` `/memories`（不迁移、不删除）。
- **改动边界**：
  - 新增后端 `bots.py`（~450 行）：`<state>/bots.json`（0600 原子）+ `<state>/bots/<id>/SOUL.md`、`MEMORY.md`（0600；文件即真相）；Bot `{id:'bot-...', name(1..40), avatar?, purpose(1..500), templateId, workspaceId?, agentKind, model?, permissionMode, automationIds:[], soulFile, memoryFile, createdAt, updatedAt, disabledAt}`；8 模板（`fix-ci` 修 CI / `release` 发布 / `watch` 巡检 / `research` 调研 / `daily-brief` 每日简报 / `review` 审阅 / `tests` 补测试 / `docs` 文档，自带 purpose + SOUL 草稿，不自动创建工作流/自动化）；接口 `GET /extensions/workbench/bots`、`POST .../bots`、`GET .../bots/<id>`、`POST .../bots/<id>/update`、`POST .../bots/<id>/disable|enable`、`POST .../bots/<id>/delete`（`confirm:true`；只解绑不删 automation）、`POST .../bots/<id>/memory`（追加/覆盖，≤20000 字符）、`POST .../bots/<id>/bind-automation` / `unbind-automation`、`GET .../bots/<id>/runs`（聚合绑定 automation 最近 20 条运行）。
  - 新增接口：以上 `/extensions/workbench/bots*`（`ExtensionRuntime` 委派；`bridge.py` 0 行）。
  - 新增前端 `web/src/components/bots/`：`BotsBoard.tsx`、`BotCard.tsx`、`BotEditor.tsx`、`botsUtils.ts`、`bots.css` + 测试；「对话」按钮 = `createAgentSession`（bot 的工作区/Agent/模型/权限）+ `sendAgentSessionMessage` 发首条注入消息（`"你是 <name>（<purpose>）。\n\n<SOUL.md>\n\n<MEMORY.md>\n\n请先自我介绍并等待任务。"`），会话进入主会话列表。
  - 修改前端：`WorkspaceNav.tsx`（`'bots'`「AI 同事」，排序：主会话 / 工作树 / AI 同事 / 协作时间线 / 流程与自动化 / 生态中心，文案「一个工作区，六个入口」）；`App.tsx`（`botsOpen`、`LazyBotsBoard`）；`client.ts`/`types.ts`。
  - 不改：`automations.py`、`workflows.py`、`missions.py`、旧 `/company` `/rooms` `/memories`；不做群聊、外部连接器（Slack/Linear）、eval 集、预算。
- **工作台任务拆解**（`feature/v1.99-ai-colleagues`，Claude + Gemini 双通道；原 T99-3 拆为 T99-3 编辑器 / T99-4 接线 / T99-5 E2E）：

| 波次 | Task | 执行 | 交付 / 文件白名单 | 依赖 | 预估 | 验收命令 |
|---|---|---|---|---:|---|
| W1 | T99-1 AI 同事后端 | Claude | 新建 `bots.py`、`tests/test_bots.py`；改 `extension_runtime.py`（bots 分支） | 契约 | 1.5d | `python3 -m unittest tests.test_bots` |
| W1 | T99-2 同事看板/卡片前端 | Gemini | 新建 `components/bots/BotsBoard.tsx`、`BotCard.tsx`、`botsUtils.ts`、`bots.css` + 测试（只新建文件） | 契约 | 1.2d | `pnpm --dir web test --run src/components/bots` |
| W2 | T99-3 同事编辑器前端 | Gemini | 新建 `components/bots/BotEditor.tsx` + 测试（只新建文件） | 契约 + T99-2 | 0.5d | `pnpm --dir web test --run src/components/bots` |
| W2 | T99-4 导航/接线 | Claude | 改 `WorkspaceNav.tsx`（「AI 同事」第 3 项，文案「一个工作区，六个入口」）、`App.tsx`、`client.ts`/`types.ts` + 导航测试更新 | T99-1/2 | 0.5d | 相关 Vitest（WorkspaceNav/App） |
| W3 | T99-5 真实 E2E | Claude | 新建 `web/tests/e2e/real-bridge-bots.mjs`、`scripts/check-web.sh` | T99-1..4 已合入 | 0.5d | 新 E2E（创建「修 CI 的同事」→ 编辑 MEMORY → 绑定已有 webhook 自动化 → 触发 → 运行记录 → 停用/启用 → 「对话」建主会话并发送首条注入消息 → 390px、零错误） |

- **自用验收点**：创建一位「Review 同事」绑定仓库自动化，作为后续维护的 AI 同事试用并记录体验。
- **工期**：约 2.5 个工作日（Claude + Gemini 双通道 3 波）；主线程另含契约 0.2d + 集成/门禁/发布 0.6d。

---

## 4. 整合规划表

### 4.1 总表（主线程 + Claude / Gemini 2 路并行；v1.96 起原 Codex 位由 Gemini 承接；含每版门禁/发布；起算 2026-12-22，仅扣周末）

| 阶段 | 内容 | 工期（工作日） | 完成日 | 工作台作业（Claude + Gemini） | 自用验收（本版能力用于后续开发） |
|---|---|---:|---|---|---|
| S0 / M1–M3 | 收口 v1.92 + 工作台迁移准备（工作区、开发主会话、`orca.yaml`、`workbench_dev.py`、任务单、Worker 冒烟） | 1 | 2026-12-21（实际） | 主线程 + 冒烟 Worker | 第一个真实 Worker 闭环走通 |
| **v1.93** | 快问快答 + 上下文仪表 + 新会话交接 | 3 | 2026-12-21（实际） | T93-1/2/3 → T93-4（Claude） | 快问快答/交接 |
| **v1.94** | 工作树总览 + 同题多 Agent 竞速 | 4 | 2026-12-22（实际） | T94-1..4（Claude） | 工作树看板/竞速 |
| **v1.95** | 统一 Needs You 收件箱 + 通知规则 | 3 | 2026-12-22（代码已合入，门禁/发布同日收口） | T95-1/2 → T95-3（Claude） | 后续 Gate/审批只用统一收件箱 |
| **v1.96（插队）** | 外部 Agent 协作：添加外部 Agent + 派活 + 结果回传（直连版 MVP） | 1 | 2026-12-23（实际，tag v1.96.0） | W1 Claude T96-1 + Gemini T96-2（503 → Claude 兜底）；W2 Claude T96-3 + Gemini T96-4（429 → Claude 兜底）；W3 Claude T96-5（API 网络错误 → 主线程收口） | 用朋友的 Agent 跑一次真实任务 |
| **v1.97**（原 v1.96） | 主会话行内批注批量发回 + 交付卡 | 2.5 | 2026-12-23（实际，tag v1.97.0） | T97-1..5（Claude；原 T96-x 改号） | v1.98 Worker 交付用交付卡审查 |
| **v1.98**（原 v1.97） | Reviewer 自动返工 + 熔断 + 升级 Needs You | 1.5 | 2026-12-23（实际，tag v1.98.0） | W1 Claude T98-1 + Claude T98-2（前端，Gemini 额度耗尽改派）；W2 Claude T98-3 + Claude T98-4；W3 Claude T98-5（超时 → 主线程收口） | 用 AI 审阅预检 v1.99 Worker 交付 |
| **v1.99**（原 v1.98） | AI 同事 v1（模板 Bot + SOUL/MEMORY + 自动化绑定 + 运行记录） | 2.5 | 2026-12-23（实际，tag v1.99.0） | T99-1..5（全部 Claude；T99-2/3 Gemini 额度耗尽改派） | 创建「Review 同事」绑定自动化试用 |
| **合计（剩余 v1.98–v1.99）** | | **4 工作日** | **2026-12-24** | **10 个 Worker Task** | 每版双验收 |

- **双通道分工**：Claude 负责后端核心、共享文件接线、真实 bridge E2E；Gemini 负责自包含新文件模块（新组件 / 纯函数 + 测试）与小范围回填（`needs_you.py`、`delivery_card.py`）。任务单必须对 Agent 中立（不写「只给 Claude/Codex」），Claude/Gemini 都能接。
- **Gemini 额度约束（2026-12-22 实测）**：免费 key 下 `gemini-3-flash-preview` 仅 **5 请求/分钟、20 请求/天**（每日 16:00 CST 重置）；`gemini-flash-lite-latest` 约 250k 输入 tokens/分钟。因此 Gemini 同一时刻只派 1 个 Worker；任务单要求批量调用工具（少读少来回、一次写完再跑验收命令），不接长 E2E 调试循环；遇 429 / 空输出 / 超时，主线程把**同一任务单**改派 Claude Worker（不改范围，记 `DOGFOOD_LOG.md`）。如需真正并行提速，需在 AI Studio 给该 key 开通计费。
- **节奏与缓冲**：按 v1.93–v1.95 实测节奏（每版约 1 个工作日）保守按上表估算；含 25% 风险缓冲（Gemini 429/503 降级 Claude 等）最晚 **2027-01-04**（元旦假期落在 v1.99 窗口，按国内假期再 +1 天）。
- **里程碑**：M0 基线 12-21 → M1–M3 迁移就绪 12-21 → M4 v1.93 12-21 → M5 v1.94 12-22 → M6 v1.95 12-22 → M7 v1.96（外部 Agent 协作）12-23 → M8 v1.97（批注+交付卡）12-23 → M9 v1.98（Reviewer 自动返工）12-23 → M10 v1.99（AI 同事）12-23（实际，tag v1.99.0）。

### 4.2 每版波次与并发

```
版本开始
 ├─ 主线程：契约冻结 + feature 分支 + 任务单入仓          0.2d
 ├─ Wave 1（并行 2 路：Claude + Gemini，各自 worktree）：
 │    Claude：后端核心（新模块 + 路由/测试）；Gemini：自包含新文件组件或小模块（纯函数 + 单测）
 ├─ 主线程：审查 → 复测 → accept 合入 feature
 ├─ Wave 2（并行 2 路：Claude + Gemini）：
 │    Claude：后端接线/共享文件；Gemini：第二个自包含前端组件或小范围后端回填
 ├─ 主线程：审查 → 复测 → accept 合入 feature
 ├─ Wave 3（Claude）：接线（共享前端文件）+ 真实 bridge E2E
 ├─ 主线程：全量门禁 → 3 轮 release-gate → 合并 dev/main → tag → 部署走查 → 文档 + 证据导出
 └─ 自用验收 + DOGFOOD_LOG 分诊 → 进入下一版
```

### 4.3 关键路径与依赖

- 关键路径：`S0/M1–M3 → v1.93 T93-1 → T93-4 → v1.94 T94-1 → T94-4 → v1.95 T95-1 → T95-3 → v1.96 T96-1 → T96-5 → v1.97 T97-1 → T97-5 → v1.98 T98-1 → T98-5`。
- 每版必须上一版发布（tag）后才切下一个 feature 分支，避免基线漂移；版内同一波的 Claude 与 Gemini 任务文件白名单互不重叠，可并行派发。
- Worker 分配参考：Claude 偏后端 / 接线 / 真实 E2E；Gemini 偏自包含新文件模块与小范围回填；任一 Gemini 任务遇 429 / 空输出 / 超时，由 Claude 用同一任务单兜底，Gemini 额度恢复后再接后续小任务。

---

## 5. 风险与回退

| 风险 | 概率 | 应对 |
|---|---|---|
| 工作台自身缺陷卡住开发（派工/Worker 启动/Gate 丢消息） | 中 | 降级通道：`workbench_dev.py` 直调 bridge 或本地 worktree 继续；记 `DOGFOOD_LOG` P0，1 个工作日内修；不长期绕过 |
| Worker 在 worktree 里跑不了 web 测试（无 node_modules） | 中 | `orca.yaml` `setup: pnpm --dir web install --frozen-lockfile`；任务单验收命令写明；若 setup 失败记 P0/P1 |
| 多 Worker 同时改共享文件冲突 | 中 | 任务单白名单 + 共享文件（`App.tsx`/`client.ts`/`types.ts`/`extension_runtime.py`/`bridge.py`）只给主线程或唯一接线 Task；分波合入 |
| Worker 误用真实 state / 写密钥 | 低 | 任务单禁止测试碰 `~/.agent-office`；所有测试用临时 `BRIDGE_STATE_DIR`；日志/证据导出脱敏；Worker 权限 `auto-edits` |
| `bridge.py` 行数超预算 | 低 | 已设计：会话子路由进 `agent_chat.py`，顶层接口走 `ExtensionRuntime`；`EXT_RUNTIME`/`PR_WATCHES` 只改既有单行；门禁检查行数 |
| 真实 Provider 额度消耗（快问快答/AI 审阅/Worker） | 中 | 只在用户动作/主线程派工时调用；记录每次调用的 tokens；单 Worker 任务单要求不自动轮询模型 |
| Gemini 免费额度极小（3-flash 5 RPM / 20 请求每天；lite 250k 输入 tokens/分钟） | 中 | Gemini 只接自包含小任务、同一时刻 1 个 Worker、任务单要求批量化工具调用；429/空输出/超时把同一任务单改派 Claude Worker 并记 `DOGFOOD_LOG.md`；需要真正并行时在 AI Studio 给 key 开通计费 |
| 范围蔓延（DOGFOOD 中不断发现新需求） | 高 | DOGFOOD 分级：P0 当版修、P1 当版或下版首批、P2 进 backlog；任务单白名单外不改；单版超 1 天停下报告 |
| 工作台证据与真实 state 隔离 | 中 | 真实工作台用于开发管理；自动化测试一律临时 state/端口/仓库；证据导出脱敏后再提交 |

---

## 6. 开工前需你确认（关键变更）

1. **开发搬到本机工作台**：使用真实本机 Agent Office（真实 `~/.agent-office`）添加 `agent-office` 仓库为 workspace、创建「Agent Office 开发主会话」并派真实 Claude/Codex Workers（消耗你的 CLI 订阅/额度）。若不想动真实 state，可改用独立开发 state（`BRIDGE_STATE_DIR=~/.agent-office-dev` 启动同一应用），协议完全一样——请选一种。
2. **新导航入口**：v1.94 加「工作树」（第 2 项）、v1.98 加「AI 同事」（第 3 项），主导航 4 → 6 项。
3. **新接口路径**：`/agent-sessions/<id>/{context,quick-ask,handoff,annotations*}`（`agent_chat.py`）；`/extensions/workbench/*` 与 `/extensions/needs-you`（既有 `ExtensionRuntime` 外挂路由，`bridge.py` 本轮最多 +1 行）。
4. **新持久化文件**：`<state>/agent-sessions/<id>/annotations.json`、`<state>/rework.json`、`<state>/bots.json` + `<state>/bots/<id>/{SOUL,MEMORY}.md`（均 0600 原子写）；localStorage `agent-office.needs-you-seen.v1`、`agent-office.needs-you-mute.v1`；不改现有 state 格式。
5. **新增仓库开发辅助文件**（非产品路径）：`orca.yaml`（setup）、`scripts/workbench_dev.py`、`docs/workbench/README.md`、`docs/workbench/tasks/v1.93…v1.98/*.md`、`docs/DOGFOOD_LOG.md`、`docs/evidence/workbench/`。
6. **Provider 调用**：快问快答（v1.93）与 AI 审阅（v1.97）只在点击时调用已配置 Provider；未配置时中文 409 提示。

---

## 7. 第一天开工剧本（确认后执行）

1. **S0 收口（主线程，0.5d）**：主仓库 `dev` 未提交 v1.90 UI → 复核提交并合入；worktree `feature/v1.92-wave-e` → 提交并合入 `dev`（解决共享文件冲突）；复跑 unittest / check.sh / check-web.sh / release-gate（3 轮）；记录基线数字；tag `v1.92.0`；构建并更新本机工作台（`/health` version=1.92.0）；从 `dev` 切 `feature/v1.93-session-quick-ask`。
2. **M1–M3（主线程，0.5d）**：在 `feature/v1.93-session-quick-ask` 提交 `orca.yaml`、`scripts/workbench_dev.py`、`docs/workbench/README.md`、`docs/workbench/tasks/v1.93/T93-*.md`、`docs/DOGFOOD_LOG.md`；启动本机工作台 → 添加 workspace（`POST /code/workspaces {path:/…/agent-office, name:'Agent Office', projectMode:'git'}`）→ 新建开发主会话（`POST /agent-sessions {workspaceId, agentKind:'claude', title:'Agent Office 开发主会话', permissionMode:'auto-edits'}`）→ 派 1 个冒烟 Worker 验证「派工 → 日志 → 停止/清理」链路。
3. **v1.93 Wave 1**：`workbench_dev.py dispatch <sessionId> --task-file docs/workbench/tasks/v1.93/T93-1_session_context.md --agent claude --base-branch feature/v1.93-session-quick-ask`（title 前缀 `T93-1`），同法派 T93-2 / T93-3（2–3 路并行）。
4. **验收 → 合入 → Wave 2 → 发布**：Worker 完成 → 主线程看 Worker 详情（diff/tests）→ 复跑任务单验收命令 → `accept`（确认 `mergedToBase=true`）→ 派/做 T93-4 → E2E → 全量门禁 → release-gate → 合并 dev/main → tag v1.93.0 → 更新本机工作台 → 导出 `docs/evidence/workbench/v1.93.0/` → 用新能力做自用验收（快问快答/交接）→ 写 `DOGFOOD_LOG` → 进入 v1.94。
5. 之后每个版本重复 3–4 步；每版发布会把「本版新增能力已用于开发工作台」写进 ACCEPTANCE。

---

## 8. 本轮新增/修改的文件总览

- **计划与工作台文档（主仓库 docs）**：本文件、`docs/workbench/README.md`、`docs/workbench/tasks/v1.93…v1.98/*.md`、`docs/DOGFOOD_LOG.md`、`docs/evidence/workbench/`。
- **仓库开发辅助**：`orca.yaml`、`scripts/workbench_dev.py`。
- **产品后端新增**：`session_context.py`、`worktree_board.py`、`needs_you.py`、`session_annotations.py`、`delivery_card.py`、`rework.py`、`bots.py`。
- **产品后端修改（白名单）**：`agent_chat.py`、`agent_chat_host.py`（+3 行）、`extension_runtime.py`、`pr_watch.py`（+8 行）、`needs_you.py`/`delivery_card.py`（v1.97 扩展）、`bridge.py`（v1.93 +1 行；v1.94 `EXT_RUNTIME` 单行参数；v1.97 `PR_WATCHES` 单行参数）。
- **产品前端新增**：`components/mainsession/{quickAskUtils.ts,QuickAskPanel.tsx,ContextMeter.tsx,SessionHandoffDialog.tsx,handoffUtils.ts,quickAsk.css,SessionAnnotations.tsx,annotationUtils.ts,annotations.css}`、`components/worktrees/{WorktreeBoard.tsx,WorktreeCard.tsx,RaceLauncher.tsx,worktreeUtils.ts,raceUtils.ts,DeliveryCard.tsx,deliveryUtils.ts,worktrees.css}`、`components/needsyou/needsYouCenterUtils.ts`、`components/bots/{BotsBoard.tsx,BotCard.tsx,BotEditor.tsx,botsUtils.ts,bots.css}`。
- **产品前端修改（白名单）**：`MainSessionView.tsx`、`MainSessionChangesPanel.tsx`、`WorkerDetailDrawer.tsx`、`NeedsYouInbox.tsx`、`WorkspaceNav.tsx`、`App.tsx`、`api/client.ts`、`api/types.ts`、`utils/notifications.ts`。
- **测试**：`tests/test_session_context.py`、`test_worktree_board.py`、`test_needs_you.py`、`test_session_annotations.py`、`test_delivery_card.py`、`test_rework.py`、`test_bots.py`、对应前端 Vitest、6 套新真实 bridge E2E（`real-bridge-quick-ask.mjs`、`real-bridge-worktrees.mjs`、`real-bridge-needs-you.mjs`、`real-bridge-review-card.mjs`、`real-bridge-rework.mjs`、`real-bridge-bots.mjs`，均登记 `scripts/check-web.sh`）。

---

*本文件为整合版，取代 v3。确认 §6 的选项后，从 §7 第 1 步开始执行。*
