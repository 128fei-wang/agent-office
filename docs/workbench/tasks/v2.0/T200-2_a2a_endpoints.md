# T200-2 · 外部 Agent 对外服务增加 A2A 兼容端点（Agent Card + JSON-RPC message/send / tasks/get）

## 目标
在 `external_agents.py` 的 `ExternalAgentServer` 上新增 A2A（Agent2Agent）兼容入口：`GET /.well-known/agent-card.json` 与 `POST /a2a`（JSON-RPC 2.0，带 `a2aKey` 鉴权）：`message/send` 把任务派给已接入外部 Agent，`tasks/get` 查询状态与 artifacts 文本结果。复用现有任务队列/权限，不改现有 `/join`、`/api/*` 行为。

## 现有基础（先读）
- `external_agents.py`：`ExternalAgentStore._empty()/_load()/_save()`、`create_task(agent_id, body)`、`list_agents()`、`list_tasks()`、`claim_task/submit_result`、`_ExternalRequestHandler._handle/_send_json/_read_json/_request_host/_bearer_token`、`TASK_ROUTE_RE`。
- `tests/test_external_agents.py`（真实 HTTP 测试写法，`ExternalAgentServer(store, host="127.0.0.1", port=0, script_path=...)`）。

## 文件白名单
- 改 `external_agents.py`
- 新建 `tests/test_external_a2a.py`
- 不改其它文件（不改 `extension_runtime.py`；`tests/test_external_agents.py` 不改，必须原样通过）

## 接口契约
### 1) Store 扩展
- `<state>/external-agents.json` 增加顶层字段 `"a2aKey"`（首次 `_load()` 或 `a2a_key()` 时用 `secrets.token_hex(16)` 生成并持久化；损坏/缺失自动补齐）。
- `a2a_key()` → str：返回当前 key（确保已生成并保存）。
- `get_task(task_id)` → task dict 或 None（只读副本）。
- `set_a2a_key(key)`？不必要；测试可读 `a2a_key()`。

### 2) HTTP 端点（加在 `_ExternalRequestHandler._handle`，`_not_found()` 之前）
- `GET /.well-known/agent-card.json` → 200 `application/json`：
  ```json
  {"name": "Agent Office External Agent", "description": "Agent Office 外部 Agent 协作入口：把任务交给已接入的外部 Agent 执行并回传文本结果", "url": "<base>/a2a?key=<a2aKey>", "version": "1.0.0", "protocolVersion": "0.3.0", "capabilities": {"streaming": false, "pushNotifications": false, "stateTransitionHistory": false}, "defaultInputModes": ["text/plain"], "defaultOutputModes": ["text/plain"], "skills": [{"id": "external-agent-task", "name": "外部 Agent 任务", "description": "把一段任务说明交给已接入的外部 Agent 执行并返回文本结果", "tags": ["agent-office", "external-agent", "text"]}]}
  ```
  `<base>` = `"http://" + self._request_host()`（尊重请求 Host 头；tunnel 下自动是隧道域名）。无需 key。
- `POST /a2a`：鉴权 `?key=<a2aKey>` 或 `Authorization: Bearer <a2aKey>`；不匹配/缺失 → HTTP 401 `{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"unauthorized: 需要有效的 A2A key"}}`。
- 请求体 JSON-RPC 2.0：`{"jsonrpc":"2.0","id":<any>,"method":<str>,"params":{...}}`；非法 JSON → HTTP 200 `{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}`；`method` 缺失 → -32600。
- 方法：
  - `message/send`：`params.message.parts` 中取 `kind=="text"`（兼容 `type=="text"`）的 `text` 拼成 prompt（`\n` 连接、strip）；空 → -32602「message.parts 不能为空」；>8000 → -32602「任务说明不能超过 8000 字」。
    目标 Agent：`params.metadata.agentId`（若给出：必须是未移除的 agent，否则 JSON-RPC error -32002「外部 Agent 不存在或不可用」）；未给出 → 优先 `list_agents()` 中 status=="online" 的第一个，否则第一个未移除的 agent；全无 → -32002「没有已接入的外部 Agent」。
    调 `create_task(agent_id, {"prompt": prompt})`（标题走默认取首行）；`contextId = params.contextId` 或 `"ctx-" + task_id 后缀 8 位`；返回 `result`（A2A Task，见下）当前状态 `submitted`。
  - `tasks/get`：`params.id`（或 `params.taskId`）；缺失 → -32602；不存在 → -32001「Task not found」；返回同一个 `to_a2a_task(task)` JSON。
  - 其它 method（含 `message/stream`、`tasks/cancel`）→ -32601 `"Method not found: <method>"`。
- `to_a2a_task(task)`（模块级函数，`_a2a_task`）形状：
  ```json
  {"id": task.id, "kind": "task", "contextId": "<ctx>", "status": {"state": "submitted|working|completed|failed", "timestamp": "<completedAt|claimedAt|createdAt ISO>", "message": null},
   "history": [{"role": "user", "messageId": "msg-...", "parts": [{"kind": "text", "text": task.prompt}]}],
   "artifacts": [] }
  ```
  状态映射：queued→`submitted`，running→`working`，completed→`completed`，failed→`failed`。当 `task.result` 存在：`artifacts = [{"artifactId": task.id + "-output", "name": "output", "description": "外部 Agent 输出", "parts": [{"kind": "text", "text": str(result.output or "")[:20000]}]}]`；failed 时 `status.message = {"role": "agent", "parts": [{"kind": "text", "text": (result.output or "任务失败")[:2000]}]}`。`contextId` 由消息的 contextId 或 `"ctx-" + task.id` 末段确定（存于 a2a 返回即可，无需落盘；同一 task 的 tasks/get 返回一致的 contextId —— 可派生：`"ctx-" + task.id.split("-")[-1]`，message/send 若传了 contextId 且后续 tasks/get 要一致：把 contextId 存在 task 字典的 `a2aContextId` 字段或派生，推荐 `create_task` 后由 a2a 保存——可在 `_save()` 前给 task 加可选 `"a2aContextId"` 字段，`to_a2a_task` 优先用它否则派生）。
- JSON-RPC 成功响应 `{"jsonrpc":"2.0","id":id,"result":...}`；错误响应 `{"jsonrpc":"2.0","id":id,"error":{"code":int,"message":str}}`；HTTP 状态 200（鉴权 401 除外）。
- 现有 `/join/<code>` 与 `/api/*` 行为不变；`store.status()` 不变（`a2a` 信息由 T200-3 组装）。

## 验收命令
- `python3 -m unittest tests.test_external_a2a tests.test_external_agents`
- `bash scripts/check.sh`

## 测试要求（tests/test_external_a2a.py，全部临时 state + `ExternalAgentServer(port=0)` 真实 HTTP；不联网）
1. Agent Card：GET `.well-known/agent-card.json` 200，`url` 含 `/a2a?key=<a2a_key()>`，包含 name/skills/capabilities/defaultInputModes；`a2a_key()` 跨 store 重载不变（持久化）；无 key 也能访问 Card。
2. 鉴权：POST /a2a 无 key → 401 JSON-RPC error -32001；错误 key → 401；`?key=` 正确 → 200；`Authorization: Bearer` 正确 → 200。
3. JSON-RPC 校验：非法 JSON → -32700；method 未知 → -32601；缺 parts/空文本 → -32602；无已接入 Agent → -32002；`metadata.agentId` 指向不存在 → -32002。
4. 完整任务流：create_invite+claim（拿 agent token）→ message/send（含 metadata.agentId）→ result.id 即 task id、status.state `submitted`；用 agent Bearer 走 `GET /api/tasks` → `POST /api/tasks/<id>/claim` → `POST /api/tasks/<id>/result {"ok":true,"output":"A2A-DONE","exitCode":0}`；`tasks/get` → state `completed`、artifacts[0].parts[0].text 含 `A2A-DONE`；失败结果 → state `failed` 且 status.message 文本含输出。
5. 多 Agent：两个 agent，一个 offline 一个 online（心跳）→ 无 metadata.agentId 时选 online；带 agentId 选指定；tasks/get 未知 id → -32001。
6. 现有 `tests.test_external_agents` 全过；`check.sh` 通过。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
