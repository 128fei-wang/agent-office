# 工作树看板与同题竞速（v1.94）

> 模块：[`worktree_board.py`](../worktree_board.py)（后端聚合 + 竞速启动）、[`extension_runtime.py`](../extension_runtime.py)（路由）、[`web/src/components/worktrees/`](../web/src/components/worktrees/)（前端）。
> 上游计划：[`docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md`](DEVELOPMENT_PLAN_v4_INTEGRATED.md) §3.2；任务单：[`docs/workbench/tasks/v1.94/`](workbench/tasks/v1.94/).

## 1. 接口（沿用浏览器会话鉴权 + 响应脱敏）

| 方法 | 路径 | 成功 | 主要错误 |
|---|---|---|---|
| GET | `/extensions/workbench/worktrees?workspaceId=&limit=` | 200 `{ok, cards, count, generatedAt}` | 400 `bad_limit`；503 `workbench_unavailable` |
| POST | `/extensions/workbench/race` | 201 `{ok, run, items, count}` | 400 `bad_race_prompt` / `bad_race_agents` / `duplicate_race_agent` / `agent_unavailable` / `agent_needs_login`；404 `workspace_not_found` |

`limit` 默认 50，夹在 1..200。`bridge.py` 只改既有 `EXT_RUNTIME = ...` 单行注入依赖（`workflows`、`pr_watches`、`agent_chat_module`、`local_agents`、`worker_hooks_getter`、`provider_chat_fn`），行数 21564 ≤ 21564。

## 2. 卡片字段（`list_cards`）

`{id, codeRunId, runId, dispatchId, taskId, workspaceId, workspaceName, title, branch, worktree, agentName, agentKind, model, status, statusReason, prUrl, pr, commentsCount, sessionId, createdAt, updatedAt, endedAt}`

- 数据源：`CODE_WORKSPACES.list_runs`（主列表）+ `ORCHESTRATION.list_runs / tasks_for_run`（按 `codeRunId` 关联 dispatch，跳过 removed/archived）+ `PR_WATCHES.list_watches`（先按 `codeRunId`、再按 `runId` 匹配最新 watch）+ `list_gates`（open gate 判定）。
- 排序：`blocked(0) < review(1) < working(2) < failed(3) < done(4) < idle(5)`，同权重按 `updatedAt` 倒序，截断到 `limit`。
- 前端文案映射：`worktreeUtils.ts` 的 `statusLabel` / `statusReasonLabel` / `prSummary`。

## 3. 状态映射表（`derive_status(run, dispatch=None, pr_watch=None, gate_open=False)`）

| 条件（按顺序） | status | reason |
|---|---|---|
| `gate_open` 为真 | `blocked` | `gate_open` |
| dispatch `queued` | `idle` | `queued` |
| dispatch `starting` / `running` | `working` | 同状态名 |
| dispatch `idle` / `waiting` / `waiting_input` / `waiting_approval` | `blocked` | 同状态名 |
| dispatch `failed` | `failed` | `dispatch_failed` |
| dispatch `stopped` / `superseded` | `idle` | 同状态名 |
| dispatch `completed` + task `done` | `done` | `accepted` |
| dispatch `completed` + PR `checks.failing > 0` | `blocked` | `pr_checks_failing` |
| dispatch `completed` + PR `mergeable == CONFLICTING` | `blocked` | `pr_conflict` |
| dispatch `completed` + PR `reviewDecision == CHANGES_REQUESTED` | `blocked` | `pr_changes_requested` |
| dispatch `completed` + PR `state == MERGED` | `done` | `pr_merged` |
| dispatch `completed` + 其他 | `review` | `awaiting_acceptance` |
| 无 dispatch，run `starting`/`running`/`queued` | `working` | run.status |
| 无 dispatch，run `waiting_approval` | `review` | `awaiting_acceptance` |
| 无 dispatch，run `done`/`committed` | `done` | run.status |
| 无 dispatch，run `failed` | `failed` | `run_failed` |
| 无 dispatch，run `stopped` | `idle` | `stopped` |
| 其他 / 空输入 | `idle` | `unknown` |

## 4. 同题竞速（`launch_race`）

- body：`{workspaceId, prompt(1..8000), agents:[{agentKind, model?, effort?, permissionMode?}]（2..4 个且组合不重复）, baseBranch?}`。
- 创建前完成全部校验（workspace 存在、prompt、Agent 检测/readiness/provider、权限/模型/effort、去重、`worker_validate`/`creation_validate` hooks）；任何失败不创建对象。
- 执行：1 个 Run（`source: "workbench-race"`，`objective = prompt[:120]`，`concurrency = n`，`permissionMode` 取各 Agent 最高）+ 每 Agent 1 个 Task（`竞速 <i> · <agentName>`）+ 1 个 Dispatch（各自 `agentCmd`/`model`/`effort`/`providerId`）→ 逐项 `worker_start`；单项启动失败调 `record_failure` 并在 item 返回中文 error，不阻塞其余项。

## 5. 前端

- 主导航第 2 项「工作树」（`WorkspaceNav.tsx`，5 个入口）：`WorktreeBoard`（按工作区分组、3s 轮询、隐藏/非激活暂停、工作区筛选、空/加载/错误态、`发起竞速` 入口）、`WorktreeCard`（状态字形/原因、Agent、分支、PR、批注数、时间、查看改动）、`RaceLauncher`（题目 + 2–4 个就绪 Agent 勾选 + 高级选项折叠 + 结果/错误）、`WorktreeDiffDrawer`（`api.getRunDiff` + `DiffViewer` 只读）。
- 卡片点击：有 `sessionId` 时写 `agent-office.main-session.selected` / `?session=` 并切到主会话（重挂载按 URL/存储选中）；否则打开只读 diff 抽屉。
- 真实 bridge E2E：`web/tests/e2e/real-bridge-worktrees.mjs`（5 项导航 → 空态 → 竞速 claude + codex 起 2 个 worktree → 2 张卡片 review/done → 刷新恢复 → 只读 diff 抽屉 → 390px 无溢出、零控制台错误），已登记 `scripts/check-web.sh`。

## 6. 尚未覆盖 / 后续

- 同一 Agent 的不同 model/effort 组合竞速：后端 `launch_race` 支持（组合去重），`RaceLauncher` UI 每个 Agent 仅一项勾选（不做同 Agent 多开）。
- 卡片 `sessionId → 主会话` 跳转仅由代码审查与单测/类型检查覆盖，未纳入真实 E2E（竞速 Run 无主会话绑定，E2E 覆盖卡片 → 只读 diff 抽屉）。
- 验收卡 / 批注 / 交付卡 / AI 返工 / AI 同事按计划在 v1.96–v1.98。
