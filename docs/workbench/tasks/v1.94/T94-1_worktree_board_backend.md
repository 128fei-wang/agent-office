# T94-1 · 工作树聚合与同题竞速后端

## 目标
新增 `worktree_board.py`：把现有 Code Run / Orchestration Run·Task·Dispatch / PR Watch 聚合成 worktree 卡片列表（单一状态 resolver `derive_status`），并提供「同题多 Agent 竞速」启动方法 `launch_race`（一次创建 1 个 Run + N 个 Task/Dispatch 并逐项启动）。不改现有模块语义。

## 现有基础（先读）
- `session_workers.py`：`dispatch_worker`（633）校验 Agent 就绪、组装 Run/Task/Dispatch、调用 hooks 启动；`AGENT_PROVIDER`。
- `code_workspace.py`：`list_workspaces()`（1198）、`list_runs(workspace_id)`（1270，createdAt 倒序）、`_public_run`（3587）字段：id/workspaceId/status/branch/worktree/createdAt/updatedAt/endedAt/prUrl/reviewComments/model/agentCmd/projectMode 等。
- `orchestration.py`：`list_runs()`（6318）、`public_run`（5804）、`tasks_for_run(run_id)`（2383，返回 public task 含 `dispatches`）、`public_task`（5928）、`public_dispatch`（5984）、`list_gates(run_id)`（3931）、`create_run`（1691）、`add_task`（2076）、`create_dispatch`（2424）、`OrchestrationError`、`PERMISSION_MODES`。
- `pr_watch.py`：`list_watches()`（1326）、`public_watch` → `id/runId/codeRunId/prUrl/branch/createdAt/updatedAt/lastStatus:{state,mergeable,reviewDecision,checks:{total,passing,failing,pending},failingChecks,commentsCount}`。
- `local_agents.py`：`detect()`（976）、`readiness(entry, provider_ready=False)`（926）。

## 文件白名单
- 新建：`worktree_board.py`、`tests/test_worktree_board.py`
- 禁止：改其他任何文件；commit/push；删除文件；测试碰真实 `~/.agent-office`（一律临时目录）。

## 接口契约
### 1) `WorktreeBoardError(RuntimeError)`
`__init__(self, message, code="bad_request", status=400)`。

### 2) `derive_status(run=None, dispatch=None, pr_watch=None, gate_open=False) -> {"status": str, "reason": str}`
纯函数，状态 ∈ `working | blocked | review | done | failed | idle`。严格按以下顺序（全分支写进测试）：
1. `gate_open` 为真 → `blocked` / `gate_open`。
2. 有 dispatch（dict：`status`、`taskStatus`）：
   - `queued` → `idle` / `queued`
   - `starting` / `running` → `working` / 原状态名
   - `idle` / `waiting` / `waiting_input` / `waiting_approval` → `blocked` / 原状态名
   - `failed` → `failed` / `dispatch_failed`
   - `stopped` / `superseded` → `idle` / 原状态名
   - `completed`：
     - `taskStatus == "done"` → `done` / `accepted`
     - `pr_watch.lastStatus.checks.failing > 0` → `blocked` / `pr_checks_failing`
     - `pr_watch.lastStatus.mergeable == "CONFLICTING"` → `blocked` / `pr_conflict`
     - `pr_watch.lastStatus.reviewDecision == "CHANGES_REQUESTED"` → `blocked` / `pr_changes_requested`
     - `pr_watch.lastStatus.state == "MERGED"` → `done` / `pr_merged`
     - 其他 → `review` / `awaiting_acceptance`
   - 其他未知 → `idle` / `unknown`
3. 无 dispatch 但有 run（code run public dict）：`starting|running|queued` → `working`/同名；`waiting_approval` → `review`/`awaiting_acceptance`；`done|committed` → `done`/同名；`failed` → `failed`/`run_failed`；`stopped` → `idle`/`stopped`；其他 → `idle`/`unknown`。
4. 都没有 → `idle` / `unknown`。

### 3) `class WorktreeBoard`
`__init__(self, state_dir, *, orchestration=None, workspaces=None, pr_watches=None, workflows=None, agent_chat_module=None, local_agents=None, worker_hooks_getter=None, provider_chat_fn=None)`。`pr_watches` 可为 callable（返回 store）或 store 对象，两种都要支持；`orchestration`/`workspaces` 为 None 时 `list_cards` 返回空列表、`launch_race` 抛 503 `workbench_unavailable`。

`list_cards(workspace_id="", limit=50) -> {"cards": [...], "count": int, "generatedAt": iso}`：
- `limit` 夹在 1..200；`workspaces.list_workspaces()` 得 id→name；`workspaces.list_runs(workspace_id)` 得 Code Run（已按 createdAt 倒序）。
- `orchestration.list_runs()`（已排除 removed）→ 对每个 run `tasks_for_run(run["id"])` → 跳过 `removed`/`archived` 的 task 与 dispatch → 建 `codeRunId → {run, task, dispatch}` 映射（同 codeRunId 取 createdAt 最新 dispatch）。
- PR watch：`pr_watches.list_watches()`，按 `codeRunId == code run.id` 优先，否则 `runId == orch run.id`，取 createdAt 最新一条。
- `gate_open` = task.gateOpen 为真，或 `list_gates(run["id"])` 中存在 `status == "open"` 且（dispatchId 匹配或 taskId 匹配且无 dispatchId）。
- 跳过 removed/archived 的编排记录；folder 项目（projectMode=="folder"）同样返回；无编排关联的独立 Code Run 也出卡片（dispatch 字段为空串）。
- 卡片字段（缺失用空串/None/0）：
  `{id: codeRunId, codeRunId, runId, dispatchId, taskId, workspaceId, workspaceName, title, branch, worktree, agentName, agentKind, model, status, statusReason, prUrl, pr, commentsCount, sessionId, createdAt, updatedAt, endedAt}`
  - `title` = task.title → run.objective → code run.prompt 首行，≤120 字。
  - `agentName` = dispatch.agentName → run.agentName → ""；`agentKind` 从 agentName/agentCmd/code run.agentCmd 小写匹配 `claude|codex|gemini|opencode|aider|goose|cursor-agent`，否则 ""；`model` = dispatch.model → run.model → code run.model。
  - `prUrl` = code run.prUrl → watch.prUrl；`pr` = `{url, state, mergeable, reviewDecision, checks, failingChecks, watchId, updatedAt}` 或 None（watch.lastStatus 缺失时返回含 url/watchId 的对象或 None 均可，需在测试固定）。
  - `commentsCount` = int(lastStatus.commentsCount) 若 >0，否则 `len(code run.reviewComments or [])`。
  - `sessionId` = orch run.mainSessionId → ""；`createdAt` = code run.createdAt → dispatch.createdAt；`endedAt` = code run.endedAt → dispatch.endedAt；`updatedAt` = code run.updatedAt、endedAt、dispatch.updatedAt、orch run.updatedAt 中最新非空值。
- 排序：状态权重 `blocked(0) < review(1) < working(2) < failed(3) < done(4) < idle(5)`，同权重按 `updatedAt` 倒序；截断到 limit。

### 4) `launch_race(body) -> {"run": {...}, "items": [...], "count": int}`
body：`{workspaceId, prompt, agents:[{agentKind, model?, effort?, permissionMode?}], baseBranch?, permissionMode?}`。
- **创建前**完成全部校验（失败抛 `WorktreeBoardError` 或透传 `OrchestrationError`，且不得创建任何对象）：
  - workspaceId 必填且 `workspaces.get_workspace` 存在（404 `workspace_not_found`）；
  - prompt 去空白后 1..8000 字（400 `bad_race_prompt`，中文 error）；
  - agents 为 list 且 2..4 项（400 `bad_race_agents`）；
  - 每项 agentKind 必填且在 `local_agents.detect()` 中且 found/available/versionOk/command 可用；`local_agents.readiness(entry, provider_ready=...)`（provider_ready 用 `agent_chat_module._agent_provider_ready(kind)`，不可用则 False）为 not_installed/version_unusable/permission_denied → 400 `agent_unavailable`；needs_login 且无 provider → 400 `agent_needs_login`（中文提示与 `session_workers` 一致）；
  - permissionMode ∈ orchestration `PERMISSION_MODES`，默认 `auto-edits`（或 body.permissionMode）；model/effort 用 orchestration 校验（非法 → 400）；
  - 组合 `(agentKind, model, effort, permissionMode)` 去重（400 `duplicate_race_agent`）。
- hooks：`hooks = worker_hooks_getter()`（如有）；建 Run 前调 `hooks["creation_validate"](run_body)`；每个 dispatch 前调 `hooks["worker_validate"](run, task, dispatch_body)`；校验异常 → 400（OrchestrationError 用其 status/code）。
- 执行：`run_body` 含 `workspaceId`、`objective = prompt[:120]`、`source = "workbench-race"`、`concurrency = len(agents)`、`permissionMode` = 所有 agent permissionMode 中最高（rank 最大，避免 dispatch 越权 409）、`baseBranch`（如有）、首项 agent 的 `agentName/agentCmd/workerCmd` 及 `providerId/model/effort`（如有，按 `session_workers` 的做法：provider 仅当 provider_ready 时取 `AGENT_PROVIDER.get(kind,"")`）。
- `run = orchestration.create_run(run_body)`；第 i 项（从 1）：`task = orchestration.add_task(run["id"], {"title": f"竞速 {i} · {agentName}", "spec": prompt, "source": "workbench-race"})`；`dispatch = orchestration.create_dispatch(task["id"], {"agentName", "agentCmd": command, "source": "workbench-race", "permissionMode", 以及如有的 "model"/"effort"/"providerId"/"baseBranch"})`。
- 逐项 `hooks["worker_start"](dispatch)`；成功项 `codeRunId` 写入 item；失败项调用 `hooks["record_failure"](dispatch, exc)`（如有）后 item.error = 异常摘要，**不阻塞其余项**。
- 返回 `{"run": {id, objective, status, workspaceId}, "items": [{agentKind, agentName, status, taskId, dispatchId, codeRunId, error}], "count": 成功数}`；不泄露 token。
- 由 `WorktreeBoardError`/`OrchestrationError` 统一导出错误（路由层映射）。

## 验收命令
- `python3 -m unittest tests.test_worktree_board`
- `bash scripts/check.sh`

## 测试要求（tests/test_worktree_board.py）
- `derive_status` 全分支表（gate_open、completed+PR 各态、无 dispatch 的 run 各态、空输入）。
- `list_cards`：真实 Store（临时目录 + 临时 git 仓库）或 stub，覆盖 codeRunId 关联、PR 聚合、gate_open、removed 跳过、limit、排序、folder 模式、独立 Code Run。
- `launch_race`：2 agents → 1 Run 2 Task 2 Dispatch + worker_start；单/5 个 agent、重复组合、未知/未就绪 agent → 400；未知 workspace → 404；校验失败 0 对象；单项启动失败 → record_failure 被调、其余正常；permissionMode 取最高。

## 交付格式
变更文件清单 / 验收命令输出 / 未完成与风险 / 需主线程接线事项。
