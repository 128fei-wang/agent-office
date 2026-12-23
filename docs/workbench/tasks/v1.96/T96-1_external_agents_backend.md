# T96-1 · 外部 Agent 后端核心（external_agents.py：邀请 / 接入 / 任务 / 结果 + 对外服务）

## 目标
新增 `external_agents.py`：一次性邀请码、外部 Agent 接入与心跳、任务队列（queued→running→completed/failed）、结果回传与确认，并内置一个只暴露 `/join/<code>` 与 `/api/*` 的对外 HTTP 服务。只读/标准库，不依赖 bridge 路由。

## 现有基础（先读）
- `needs_you.py` / `agent_permissions.py`：0600 原子写、RLock、损坏文件备份的写法。
- `scripts/workbench_dev.py`、`tests/test_needs_you.py`：临时 state 目录测试写法。
- `serve.py`：ThreadingHTTPServer 用法参考。

## 文件白名单
- 新建 `external_agents.py`（~500 行）
- 新建 `tests/test_external_agents.py`
- 不改任何其它文件（`bridge.py`、`extension_runtime.py` 均不动）

## 接口契约
### 1) 存储 `<state>/external-agents.json`
- `{"version": 1, "invites": [...], "agents": [...], "tasks": [...]}`；权限 0600，临时文件 + `os.replace` 原子替换；模块级/实例 RLock；损坏 JSON 备份为 `external-agents.json.corrupt-<ts>` 并当空处理。
- invite：`{id:"ext-inv-"+12hex, code:8 位(字母表 ABCDEFGHJKLMNPQRSTUVWXYZ23456789), createdAt, expiresAt(ISO, +30 分钟), usedAt:"", agentId:"", revokedAt:""}`
- agent：`{id:"ext-agt-"+12hex, name(1..60), note(≤200), capabilities:[str], inviteId, tokenHash(sha256 hex), createdAt, lastSeenAt:"", removedAt:""}`；`status` 不落盘：`lastSeenAt` 距今 ≤60s 且未移除 → `"online"`，否则 `"offline"`（`now` 可注入便于测试）。
- task：`{id:"ext-task-"+12hex, agentId, title(1..120), prompt(1..8000), status:"queued"|"running"|"completed"|"failed", createdAt, claimedAt:"", completedAt:"", result:null|{ok,bool;output(≤20000);exitCode:int;durationMs:int}, acknowledgedAt:""}`。
- 异常类 `ExternalAgentError(message, code="bad_request", status=400)`。

### 2) `class ExternalAgentStore(state_dir, *, now=None, online_window=60.0)`
- `create_invite()` → `{ok:True, invite}`（**含 code**；过期时间 30 分钟）
- `list_invites()` → `{ok:True, invites:[...]}`（最近 20 条，倒序；不含 code；带 `status`: `pending|claimed|expired|revoked`）
- `revoke_invite(invite_id)` → `{ok:True, invite}`（404 `invite_not_found`；已 claimed → 409 `invite_used`）
- `claim_invite(code, body)` → `{ok:True, agent:{id,name,note,status,capabilities,lastSeenAt,createdAt}, token:"ext-tok-"+32hex, pollInterval:2, heartbeatInterval:15}`
  - body：`{name, note?, runtime?, skills?}`；`name` 去空白后 1..60，否则 400 `invalid_name`；code 不存在 → 404 `invite_not_found`；已用/已撤销/过期 → 410 `invite_unavailable`（中文 message）。
  - 成功后 invite 置 `usedAt`/`agentId`；`token` 只在本次返回，落盘只存 sha256；`skills ≤ 10` 个、每个 ≤40 字，存入 `capabilities`。
- `authenticate(token)` → agent dict；无效/已移除 → 抛 401 `unauthorized`（中文）。
- `heartbeat(agent_id, token)` → `{ok:True, agent}`（校验 token 归属；更新 `lastSeenAt`）
- `list_agents()` → `{ok:True, agents:[...]}`（排除 removed，含 `status`、`lastSeenAt`、`pendingTasks` 数）
- `remove_agent(agent_id)` → `{ok:True, removed: agent_id}`（置 `removedAt`；该 agent 的 queued/running 任务改 `failed`，`result.output="外部 Agent 已被移除"`，`completedAt=now`；404 `agent_not_found`）
- `create_task(agent_id, body)` → `{ok:True, task}`；body `{title, prompt}`（title 去空白 1..120，空则取 prompt 首行前 60 字；prompt 去空白 1..8000，超限 400 `prompt_too_long`）；agent 不存在/已移除 404 `agent_not_found`；全库 queued+running ≥50 → 409 `task_limit`。
- `list_tasks(agent_id="", limit=20)` → `{ok:True, tasks:[...]}`（createdAt 倒序，limit 1..100）
- `ack_task(task_id)` → `{ok:True, task}`（置 `acknowledgedAt`；404 `task_not_found`）
- `pending_results()` → `[task...]`（status ∈ completed/failed 且 `acknowledgedAt == ""`，completedAt 倒序）供 Needs You 使用。
- 对外（供 HTTP 服务调用）：
  - `poll_tasks(agent_id, token)` → `{ok:True, tasks:[{id,title,prompt,createdAt}]}`（仅该 agent 的 queued，最多 5 条）
  - `claim_task(agent_id, token, task_id)` → `{ok:True, task:{id,title,prompt}}`；任务不存在/非本 agent → 404 `task_not_found`；状态 queued → running 并记 `claimedAt`；已是 running 且属于该 agent → 幂等返回 200；其它状态 → 409 `task_not_queued`。
  - `submit_result(agent_id, token, task_id, body)` → `{ok:True, task}`；body `{ok:bool, output:str, exitCode:int, durationMs:int}`；仅允许 running 且属于该 agent（否则 409 `task_not_running`）；`output` 截断 ≤20000；`ok` 为真 → completed，否则 failed；记 `completedAt`、`result`。

### 3) `ExternalAgentServer(store, host="0.0.0.0", port=8790, script_path=None)`（ThreadingHTTPServer 守护线程）
- `start()` 幂等，返回 `(host, actual_port)`（`port=0` 时由系统分配）；`stop()`。
- `script_path` 默认 `<模块目录>/external_agent_join.py`（T96-2 创建；测试可注入临时脚本）。
- 路由（其它路径 404 JSON）：
  - `GET /join/<code>`：邀请存在且 `status == pending` 时返回连接器脚本 `text/x-python; charset=utf-8`，内容把 `__AO_JOIN_BASE__` 替换为 `http://<请求 Host>`、`__AO_JOIN_CODE__` 替换为 `<code>`；邀请不存在 → 404 文本；已用/撤销/过期 → 410 文本「接入码已使用或已过期，请在 Agent Office 重新生成」。
  - `POST /api/claim` `{code, name, note?, runtime?, skills?}` → 200 claim_invite 结果
  - `POST /api/heartbeat`（`Authorization: Bearer <token>`）→ heartbeat
  - `GET /api/tasks`（Bearer）→ poll_tasks
  - `POST /api/tasks/<id>/claim`（Bearer）→ claim_task
  - `POST /api/tasks/<id>/result`（Bearer）→ submit_result
  - 鉴权失败 401；`ExternalAgentError` → `{error, code}` 对应 status；非法 JSON 400；所有响应 `Content-Type: application/json`（`/join` 除外）；不打印 token。

## 验收命令
- `python3 -m unittest tests.test_external_agents`
- `bash scripts/check.sh`

## 测试要求（tests/test_external_agents.py，全部临时 state / 端口）
1. 邀请：创建、一次性 code 格式 8 位、30 分钟过期、claim 后 code 不可复用（410）、过期/撤销（410/409）、list_invites 状态。
2. 接入与认证：name 校验；token 只返回一次且落盘无明文 token；错误 token/被移除 agent → 401；heartbeat 刷新 online/offline（注入 now）。
3. 任务生命周期：create（校验/上限）、poll、claim（幂等/409）、result（截断 20000/非 running 409）、ack、list_tasks 排序。
4. remove_agent：queued/running 任务变 failed、认证失效、list_agents 排除。
5. pending_results：未 ack 的 completed/failed 才返回。
6. 真实 HTTP（`port=0` + urllib）：`/join/<code>` 下发脚本且替换了 base/code；claim → heartbeat → tasks → claim → result → ack 全链路；错误 token 401；POST 非法 JSON 400。
7. 存储 0600、损坏 JSON 自动备份、空 state 安全。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
