# T200-3 · 管理路由：公网隧道启停 + 状态含 tunnel/A2A（Wave 2，依赖 T200-1/2 已合入）

## 目标
把 `tunnel.TunnelManager` 与 A2A 信息接入 `ExtensionRuntime`：`POST /extensions/external-agents/tunnel/start|stop`，并在 `/extensions/external-agents` 状态里返回 `tunnel` 与 `a2a` 字段；隧道运行中时外部 baseUrl 优先用隧道 URL（状态与新建邀请指令都用它）。`bridge.py` 0 行变化。

## 现有基础（先读）
- `tunnel.py`（T200-1）：`TunnelManager(state_dir, ...)`、`start(port)`、`stop()`、`status()`、`TunnelError(message, code, status)`、`binary_info()`。
- `external_agents.py`（T200-2）：`store.a2a_key()`、`/.well-known/agent-card.json`、`/a2a?key=...`；`ExternalAgentServer` 实际端口在 `self.external_agent_server.port`。
- `extension_runtime.py`：`__init__` 中 `self.external_agents`、`self.external_agents_host/port`、`self.external_agent_server`；`_dispatch_external(method, parts, qs, body, request_host)` 及 `_external_status_payload`、`_external_server_status`、`_create_external_invite`、`detect_base_url`、`_validate_base_url`；`DeliveryCardError`/`ExternalAgentError` 的映射写法。
- `tests/test_external_agents_routes.py`：真实 bridge HTTP（临时 `BRIDGE_STATE_DIR` + `AO_EXTERNAL_AGENTS_PORT` 空闲端口 + 浏览器会话）写法。

## 文件白名单
- 改 `extension_runtime.py`（只动外部 Agent 相关段与构造/导入）
- 新建 `tests/test_external_tunnel_routes.py`
- 不改其它文件（`bridge.py` 必须 0 行变化；`external_agents.py`/`tunnel.py` 不改）

## 接口契约
### 1) `ExtensionRuntime.__init__`
- `import tunnel as _tunnel`；`self.tunnel_manager = None`，try 创建 `_tunnel.TunnelManager(state_dir)`（失败 stderr 打印 `Tunnel manager disabled: …`）。
- 新增 helper `_tunnel_status()`：manager 存在 → `manager.status()`；否则 `{"running": False, "url": "", "port": 0, "pid": 0, "startedAt": "", "binary": "", "available": False}`。
- 新增 helper `_external_public_base(request_host)`：若 tunnel running 且 url 非空 → 返回该 url（去掉尾部 `/`）；否则 `detect_base_url(request_host, 对外端口)`。
- `_external_server_status(request_host)`：`baseUrl` 改为 `_external_public_base(request_host)`；新增 `directBaseUrl = detect_base_url(request_host, port)`。
- `_external_status_payload(request_host)`：新增 `"tunnel": self._tunnel_status()`；新增 `"a2a": {"enabled": True, "key": store.a2a_key(), "cardUrl": base + "/.well-known/agent-card.json", "endpointUrl": base + "/a2a?key=" + key}`（base = `_external_public_base`）。
- `_create_external_invite(body, request_host)`：baseUrl 优先级：body.baseUrl（校验）→ 隧道运行中的 URL → `detect_base_url(...)`（现有逻辑变为最后兜底）。
### 2) 路由（`_dispatch_external`，浏览器会话鉴权沿用）
- `POST /extensions/external-agents/tunnel/start`：
  - `external_agent_server` 不存在或 `not running` → 409 `{"error":"外部 Agent 对外服务未启动","code":"external_server_not_running"}`
  - `tunnel_manager is None` → 503 `{"error":"公网隧道不可用","code":"tunnel_unavailable"}`
  - `manager.start(port)`（port 用 `external_agent_server.port` 实际值）；成功 → 200 `{"ok": True, "tunnel": status, "baseUrl": url, "a2a": {…同上}}`（a2a 用新 base）。
  - `TunnelError` → `{"error": exc.message, "code": exc.code}` + `exc.status`。
- `POST /extensions/external-agents/tunnel/stop`：`manager.stop()`（manager None 也返回 ok）；200 `{"ok": True, "tunnel": status}`。
- 其它方法（GET tunnel/start 等）沿用现有 405 行为；未知子路径 404。
- 注意 `_dispatch_external` 的路由分支按 `parts`（`extensions/external-agents/...`）匹配，不要破坏现有 invites/agents/tasks/ack 路由。

## 验收命令
- `python3 -m unittest tests.test_external_tunnel_routes tests.test_external_agents_routes tests.test_extension_runtime`
- `bash scripts/check.sh`（bridge.py 21564 ≤ 21564，0 行增长）

## 测试要求（tests/test_external_tunnel_routes.py：真实 bridge HTTP + 临时 state + 空闲 `AO_EXTERNAL_AGENTS_PORT` + 假 cloudflared 可执行脚本）
- 假 cloudflared 脚本：`#!/bin/sh` 向 stderr 输出 `INF |  https://fake-tunnel-test.trycloudflare.com  |` 并 `sleep 60`；通过环境变量 `AGENT_OFFICE_CLOUDFLARED_BIN=<脚本路径>`、`AGENT_OFFICE_TUNNEL_NO_DOWNLOAD=1` 传给 bridge 子进程；测试结束 kill bridge 子进程并确保假脚本进程被终止（bridge 退出或显式 stop）。
1. 无浏览器会话 → 401；带会话 GET `/extensions/external-agents` → 200：`server.directBaseUrl` 存在、`tunnel.running false`、`tunnel.available true`、`a2a.key` 为 32 位 hex、`a2a.cardUrl` 以 `/.well-known/agent-card.json` 结尾、`a2a.endpointUrl` 含 `/a2a?key=`。
2. `POST /extensions/external-agents/tunnel/start` → 200：`tunnel.running true`、`tunnel.url == https://fake-tunnel-test.trycloudflare.com`、`baseUrl` 同 url；随后 GET 状态 → `server.baseUrl == 隧道 url`、`a2a.cardUrl` 以隧道 url 开头、`tunnel.running true`。
3. `POST /extensions/external-agents/invites`（不带 baseUrl）→ 201 `instruction` 含隧道 url 与 `/join/<code>`；带显式 baseUrl → 用显式值（覆盖隧道）。
4. `POST /extensions/external-agents/tunnel/stop` → 200 `tunnel.running false`；随后 GET 状态 → `server.baseUrl == directBaseUrl`；再次 start 成功（幂等可重启）；未知子路径 404；GET `tunnel/start` → 405/404（按现有方法判定，断言非 200 且 4xx）。
5. 不污染真实 state；测试结束清理临时目录与子进程。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项（前端字段名）。
