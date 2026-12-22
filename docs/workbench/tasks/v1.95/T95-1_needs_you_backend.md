# T95-1 · 统一 Needs You 后端（聚合四源 + GET /extensions/needs-you）

## 目标
新增 `needs_you.py`：只读聚合 4 类「需要你处理」来源（主会话待审批权限 / orchestration 未解决 Gate / 失败与等待中的 Worker / 工作流待回答 ask），输出统一 item schema 与计数；`agent_chat.py` 新增 `pending_permission_items()`；由 `ExtensionRuntime` 挂载 `GET /extensions/needs-you`。只读、不落盘、不存已读、不改各来源提交接口。

## 现有基础（先读）
- `extension_runtime.py`：`ExtensionRuntime.__init__`（已有 orchestration / workspaces / workflows / pr_watches / agent_chat_module / local_agents 等依赖）、`handles()`、`_dispatch()`、`handle()` 异常映射。
- `agent_chat.py`：`_list_sessions()`、`_read_session`、`_owner_meta`、`_owner_request(session_dir, "GET", "/status", timeout=...)`、`_events_from_disk`、`_session_events_all`、`_public_session`。owner `/status` 返回 `pendingPermissions: [{requestId, toolName, toolKey, input, description, risk, allowedScopes, resourceLabel}]`（见 `agent_chat_host.py summary_locked`）；事件里有 `permission_request` / `permission_resolved`（按 `requestId`）。
- `orchestration.py`：`list_runs()`、`list_gates(run_id)`、`public_task` / `public_dispatch`。run 字段含 `workspaceId/objective/mainSessionId`；task 含 `id/runId/title/status/dispatchIds`；dispatch 含 `id/runId/taskId/status/agentName/error/failedStage/queueReason/createdAt/updatedAt/endedAt`；Gate 字段：`id/runId/taskId/dispatchId/kind/status/question/options/agentName/createdAt/resolvedAt`。
- `workflows.py`：`list_asks(status="pending")` → `public_ask`：`id/runId/workflowId/workflowName/stepId/question/options/requiredReason/status/createdAt`。
- `web/src/components/needsyou/attention.ts`：前端旧规则（gate 终态集合、等待 Worker 状态、已关联 open gate 的等待 Worker 不重复计数）——后端沿用其语义并成为单一真相。

## 文件白名单
- 新建：`needs_you.py`、`tests/test_needs_you.py`
- 修改：`agent_chat.py`（仅新增 `pending_permission_items()` 及私有 helper）、`extension_runtime.py`（挂 `/extensions/needs-you` 并委派 needs_you）
- 禁止：改其他任何文件（不改 bridge.py / orchestration.py / workflows.py / 前端）；commit/push；删除文件；测试碰真实 `~/.agent-office`（一律临时 state/目录）。

## 接口契约
### 1) `needs_you.py`
`class NeedsYouCollector:` `__init__(self, state_dir, *, orchestration=None, workflows=None, agent_chat_module=None, workspaces=None)`
`collect() -> {"ok": True, "items": [...], "counts": {"total": int, "byKind": {kind: int}}, "generatedAt": iso}`

统一 item（字段齐全，id 稳定）：
`{id, kind, source, workspaceId, title, detail, createdAt, actions, risk, options, deepLink}`
- `kind` ∈ `permission | gate | dispatch_failed | dispatch_waiting | workflow_ask`；`source` ∈ `main_session | orchestration | workflows`。
- `actions`：`[{id, label}]`——permission `[{id:"open",label:"去处理"}]`；gate `[{id:"answer",label:"回答"}]`；dispatch_failed / dispatch_waiting `[{id:"inspect",label:"查看 Worker"}]`；workflow_ask `[{id:"answer",label:"回答"}]`。
- `deepLink`：
  - permission：`{"view":"main","sessionId":..., "requestId":...}`
  - gate：`{"view":"worktrees","runId":..., "taskId":..., "dispatchId":..., "gateId":...}`
  - dispatch_failed/dispatch_waiting：`{"view":"worktrees","runId":..., "taskId":..., "dispatchId":...}`
  - workflow_ask：`{"view":"workflows","workflowRunId":..., "stepId":..., "workflowId":...}`
- 四类来源：
  1. **permission**：`agent_chat_module.pending_permission_items()` 每项 → `id="permission:<sessionId>:<requestId>"`，`title="主会话需要确认：<toolName>"`（≤120），`detail=description | resourceLabel | input 摘要`（≤300），`risk` 透传，`options=[]`，`createdAt` 取事件/session updatedAt，`workspaceId=session.workspaceId`。
  2. **gate**：`orchestration.list_runs()`（跳过 removed）→ 每个 run `list_gates(runId)` → 保留 `status == "open"`（或非终态；终态集合沿用 attention.ts）→ `id="gate:<gateId>"`，`title="Worker 提问：<task.title 或 agentName>"`，`detail=question`（≤500），`options=options`（≤10），`risk="medium"`，`createdAt=gate.createdAt`，`workspaceId=run.workspaceId`。记录 `open_gates_by_dispatch` / `open_gates_by_task` 供 ③ 去重。
  3. **dispatch_failed / dispatch_waiting**：遍历未 removed run 的 tasks 与 dispatches：
     - failed：dispatch `status` ∈ `failed,error`（同一 task 有重试链时只保留**最新**一条 failed dispatch；task 已 cancelled 跳过）→ `id="dispatch_failed:<dispatchId>"`，`title="Worker 失败：<task.title>"`，`detail=error | failedStage`（≤300），`risk="medium"`，`createdAt=endedAt|updatedAt|createdAt`。
     - waiting：dispatch `status` ∈ `waiting,waiting_human,waiting_input,waiting_approval,idle,queued` 中属于「等待人工」者（`queued` 仅在 `waitingOnHuman` 或 task.gateOpen 时算；普通排队不算），且未关联 open gate（dispatchId 或 taskId 在 open gate 集合中则跳过，避免重复）→ `id="dispatch_waiting:<dispatchId>"`，`title="Worker 等待：<task.title>"`，`detail=status | queueReason`，`risk="medium"`。
  4. **workflow_ask**：`workflows.list_asks(status="pending")` → `id="workflow_ask:<askId>"`，`title="工作流需要回答：<workflowName>"`，`detail=question`（≤500），`options=options`，`risk="medium"`，`createdAt=ask.createdAt`，`workspaceId=""`。
- 排序：`createdAt` 倒序（同时间按 id 倒序）；`counts.byKind` 只含出现过的 kind；`total = len(items)`；`generatedAt` = 当前 UTC ISO。
- 容错：任一来源异常 → 跳过该来源不 500；依赖为 None 时跳过；全空 → `{ok:true, items:[], counts:{total:0, byKind:{}}, generatedAt}`。只读：不写任何文件。

### 2) `agent_chat.pending_permission_items() -> list[dict]`
- 遍历 `_list_sessions(include_archived=False)`（跳过已归档）：对 `status == "waiting_permission"` 或 ownerAlive 的会话尝试 `_owner_request(session_dir, "GET", "/status", timeout=1.0)` 读 `pendingPermissions`；owner 不可用/超时 → 回退扫描事件（`_session_events_all` / `_events_from_disk`：`permission_request` 中 requestId 没有对应 `permission_resolved` 的记录）。
- 每项：`{sessionId, sessionTitle, workspaceId, requestId, toolName, description, risk, allowedScopes, resourceLabel, input, createdAt}`（input 截断 ≤300 字符；createdAt 取 permission_request 事件 ts 或 session.updatedAt）。
- 单会话失败只跳过；**不写** session.json / 事件。

### 3) 路由 `GET /extensions/needs-you`
- `extension_runtime.py`：`handles()` 认 `/extensions/needs-you`；`_dispatch` 委派 `NeedsYouCollector`（构造时用已有 `orchestration`、`workflows`、`agent_chat_module`、`workspaces`）；200 返回 `collect()` 结果（含 `ok: True`）；非 GET → 405 `method_not_allowed`；collector 不可用 → 503 `needs_you_unavailable`（文档与测试固定）。沿用浏览器会话鉴权与 `handle()` 脱敏。

## 验收命令
- `python3 -m unittest tests.test_needs_you`
- `python3 -m unittest tests.test_extension_runtime tests.test_agent_chat`
- `bash scripts/check.sh`（bridge.py 保持 ≤ 21564）

## 测试要求（tests/test_needs_you.py，stub/fake + 一条真实 bridge HTTP）
1. 四源齐全：fake `agent_chat.pending_permission_items` 1 项 + 2 open gate + 1 resolved gate（排除）+ 1 failed dispatch + 1 waiting dispatch + 1 条关联 open gate 的 waiting dispatch（不重复）+ 2 pending workflow ask（1 条 answered 排除）→ 断言 items 数量/kind/id/deepLink/title/counts；createdAt 倒序。
2. 最新 failed dispatch 去重（同一 task 两次 failed 只保留最新）；task cancelled 跳过。
3. 容错：单来源抛异常不 500；依赖为 None 跳过；空数据返回空结构；只读（临时 state 目录文件列表/内容前后不变）。
4. `agent_chat.pending_permission_items`：临时 state 写 session.json（`status=waiting_permission`，owner 不可达）→ 回退事件扫描得到 open permission（有 permission_request 无 resolved），带 resolved 的不返回；返回字段齐全。
5. 真实 bridge HTTP（临时 state）：无浏览器会话 401；带会话 `GET /extensions/needs-you` 200，`ok=True`、`items`/`counts`/`generatedAt` 存在；POST 405。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
