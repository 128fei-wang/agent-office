# T96-3 · 外部 Agent 管理路由 + Needs You 来源（Wave 2，依赖 T96-1 已合入）

## 目标
把 T96-1 的 `ExternalAgentStore` / `ExternalAgentServer` 接进 `ExtensionRuntime`：浏览器通过 `/extensions/external-agents/*` 生成邀请、查看在线状态、派任务、确认结果、撤销/移除；未确认的外部任务结果进入统一 Needs You（新 kind `external_result`）。`bridge.py` 0 行变化。

## 现有基础（先读）
- `extension_runtime.py`：`__init__`（参考 `needs_you` / `worktree_board` 的 try/except 构造）、`handles()`、`_dispatch()`（参考 `/extensions/workbench/worktrees`、`/extensions/needs-you` 写法与 `_query`、错误输出格式）。
- `external_agents.py`（T96-1）：`ExternalAgentStore(state_dir)`、`ExternalAgentServer(store, host, port, script_path=None)`、`ExternalAgentError`、`create_invite/list_invites/revoke_invite/list_agents/remove_agent/create_task/list_tasks/ack_task/pending_results/status`。
- `needs_you.py`：`NeedsYouCollector.__init__(state_dir, *, orchestration, workflows, agent_chat_module, workspaces)`、`collect()` 的来源循环、`_collect_workflow_asks` 的 item 结构。
- `tests/test_needs_you.py` / `tests/test_extension_runtime.py`：临时 `BRIDGE_STATE_DIR` + 真实 bridge HTTP 测试写法。

## 文件白名单
- 改 `extension_runtime.py`（构造 + `handles()` + `_dispatch()` + 小 helper；不改其它扩展路由行为）
- 改 `needs_you.py`（构造参数 + `_collect_external_agents()` + 接入 `collect()` 来源循环）
- 新建 `tests/test_external_agents_routes.py`（新增测试都放这里，不改旧测试文件）
- 不改 `bridge.py`、不改前端

## 接口契约
### 1) `ExtensionRuntime.__init__`
- 新增 `self.external_agents = ExternalAgentStore(state_dir)`（try/except；失败置 None 并 stderr 打印）。
- 新增 `self.external_agent_server = ExternalAgentServer(self.external_agents, host=os.environ.get("AO_EXTERNAL_AGENTS_HOST") or "0.0.0.0", port=int(os.environ.get("AO_EXTERNAL_AGENTS_PORT") or "8790"))`，`start()` 失败只 stderr 打印不抛（`running=False`）；保存实际 `(host, port)`。
- `NeedsYouCollector(...)` 传入 `external_agents=self.external_agents`。

### 2) 路由（`handles()` 认 `/extensions/external-agents` 前缀；沿用 bridge 对 `/extensions/*` 的浏览器会话鉴权）
- `GET /extensions/external-agents` 或 `/status` → 200
  `{ok:true, server:{running, host, port, baseUrl}, agents:[...], invites:[...], tasks:[...]}`（agents=store.list_agents()；invites=最近 10 条；tasks=最近 20 条；baseUrl=`detect_base_url(request_host)`，见下）
- `POST /extensions/external-agents/invites` body `{baseUrl?}` → 201 `{ok:true, invite, baseUrl, instruction}`
  - baseUrl：body.baseUrl 非空 → 校验 `http://` 或 `https://` 开头、无空白、≤300 字符（非法 400 `invalid_base_url`）；否则 `detect_base_url(Host 头)`：Host 主机名不是 `127.0.0.1/localhost/::1` → `http://<hostname>:<实际监听端口>`；否则尝试 UDP socket connect 取本机局域网 IP → `http://<lan-ip>:<port>`，失败回退 `http://127.0.0.1:<port>`。
  - instruction（中文、固定格式，含 base 与 code）：
    ```
    你是外部 Agent，请接入我的 Agent Office 并待命（保持命令运行，不要退出）。
    在终端执行：
    curl -fsSL "<base>/join/<code>" | python3 - --name "<朋友Agent>"
    接入后我会在工作台给你派任务；收到任务请直接执行并回传结果。
    ```
- `POST /extensions/external-agents/invites/<id>/revoke` → `{ok:true, invite}`
- `POST /extensions/external-agents/agents/<id>/remove` → `{ok:true, removed}`
- `POST /extensions/external-agents/tasks` body `{agentId, title?, prompt}` → 201 `{ok:true, task}`
- `GET /extensions/external-agents/tasks?agentId=&limit=` → 200 `{ok:true, tasks}`
- `POST /extensions/external-agents/tasks/<id>/ack` → `{ok:true, task}`
- 错误：`ExternalAgentError` → `{error, code}` 对应 status；未知子路径 404 `not_found`；方法不支持 405 `method_not_allowed`。

### 3) `needs_you.py`
- `NeedsYouCollector.__init__(..., external_agents=None)`；`collect()` 新增来源 `self._collect_external_agents`。
- `_collect_external_agents()`：`external_agents is None` → []；遍历 `external_agents.pending_results()`，每项：
  ```
  {"id": "external_result:<taskId>",
   "kind": "external_result",
   "source": "external_agents",
   "workspaceId": "",
   "title": "外部 Agent 完成：<title>" 或 "外部 Agent 失败：<title>"（≤120 字）,
   "detail": result.output 尾部 ≤300 字,
   "createdAt": task.completedAt,
   "actions": [{"id": "view", "label": "查看结果"}],
   "risk": "low",
   "deepLink": {"view": "external", "agentId": task.agentId, "taskId": task.id}}
  ```
  单条异常跳过；`ack_task` 后不再出现。

## 验收命令
- `python3 -m unittest tests.test_external_agents_routes`
- `python3 -m unittest tests.test_needs_you tests.test_extension_runtime`
- `bash scripts/check.sh`（bridge.py ≤ 21564，必须 0 行变化）

## 测试要求（tests/test_external_agents_routes.py）
1. NeedsYou 单元：fake store 返回 2 条 pending（completed/failed）→ `collect()` 含 2 条 `external_result`、`counts.byKind.external_result == 2`、title/detail/deepLink 正确；store 抛异常不影响其它来源。
2. 真实 bridge HTTP（临时 `BRIDGE_STATE_DIR` + 空闲端口 `AO_EXTERNAL_AGENTS_PORT` 环境变量 + 临时端口启动 bridge.py）：
   - 无浏览器会话 → 401；带会话 GET `/extensions/external-agents` → 200 且 `server.running=true`、`server.port == 设置的空闲端口`。
   - POST `/invites` → 201 含 `invite.code`、`instruction` 含 `/join/<code>`、`baseUrl`；用返回的 baseUrl 走外部 `/api/claim` → 200 拿到 token；GET status → agents 1 个 online。
   - POST `/tasks` → 201；GET `/extensions/needs-you` 仍 200（无结果时不含该项）；外部 `/api/claim`→`/result` 后 GET `/extensions/needs-you` 出现 `external_result`；POST `/tasks/<id>/ack` 后消失。
   - POST `/invites/<id>/revoke`、`/agents/<id>/remove` → 200；非法 baseUrl → 400。
3. 结束后关闭 bridge 与外部服务端口，不污染真实 state。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项（前端 API 列表与字段）。
