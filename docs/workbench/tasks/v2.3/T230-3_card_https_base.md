# T230-3 · A2A Agent Card / 连接器脚本基址跟随公网隧道与转发协议（不再固定 `http://`）

## 背景（实测 Bug）
v2.2.0 部署走查：开启公网入口（localhost.run → `https://<id>.app.lhr.life`）后，公网读取 `https://<id>.app.lhr.life/.well-known/agent-card.json`，Card 的 `url` 却是 `http://<id>.app.lhr.life/a2a?key=...`。原因：`external_agents.py` 的 `_handle_agent_card`（~1061 行）与 `/join` 生成连接器脚本（~1231 行）都写死 `base = "http://" + self._request_host()`。localhost.run 容忍 http，但 cloudflared 会把 http 301 到 https（POST 可能丢 body / 变 GET），A2A 客户端按 Card 的 `url` 调用就会失败。另：外部 Agent 服务在隧道后应优先给出 https 地址。

## 目标
新增请求基址推导 `_public_base()`：
1. 若 `server.public_base_getter`（可选可调用对象，由 `extension_runtime` 传入 `lambda: self._external_tunnel_base()`）返回合法 `http(s)://` 地址，且其 hostname 等于当前请求 `Host` 的 hostname（忽略大小写，去掉端口；IPv6 方括号）→ 返回该地址（去掉末尾 `/`）。例如隧道运行时 Host 为 `<id>.app.lhr.life` → 返回 `https://<id>.app.lhr.life`。
2. 否则看请求头 `X-Forwarded-Proto`（取第一个逗号前的值，小写，只接受 `http`/`https`）→ `<proto>://<request_host>`。
3. 否则保持现有 `http://<request_host>`。
`_handle_agent_card` 的 `url` 与 `/join` 的 `__AO_JOIN_BASE__` 都改用 `_public_base()`。

## 现有基础（先读）
- `external_agents.py`：`_ExternalHTTPServer`、`_ExternalRequestHandler._request_host()`（~1010）、`_handle_agent_card()`（~1058）、`/join` 脚本替换 `__AO_JOIN_BASE__`（~1226）、`ExternalAgentServer.__init__` / `start()`（~1313，`setattr(httpd, "store", ...)` / `setattr(httpd, "script_path", ...)`）。
- `extension_runtime.py`：`__init__` 里创建 `ExternalAgentServer`（~245-252）；`_external_tunnel_base()`（~515）。
- 测试：`tests/test_external_a2a.py`（`AgentCardTest`，request 辅助支持 `headers=`）、`tests/test_external_agents.py`（连接器脚本测试 ~699-757）、`tests/test_external_tunnel_routes.py`、`tests/test_external_agents_routes.py`。

## 文件白名单
- 改 `external_agents.py`
- 改 `extension_runtime.py`（仅创建 `ExternalAgentServer` 处加 `public_base_getter=lambda: self._external_tunnel_base()`，及必要的类型/注释；不改其它行为）
- 改/增测试：`tests/test_external_a2a.py`、`tests/test_external_agents.py`（或新增 `tests/test_external_public_base.py`）、`tests/test_external_tunnel_routes.py`（按需）
- 不改前端、不改 `bridge.py`、不 commit/push

## 接口契约
- `ExternalAgentServer.__init__(self, store, host="0.0.0.0", port=8790, script_path=None, public_base_getter=None)`（新增可选参数，默认 None，向后兼容）。
- `start()` 里 `setattr(httpd, "public_base_getter", self.public_base_getter)`。
- `_ExternalRequestHandler._public_base(self) -> str`：
  - 调 getter 时异常/返回非字符串/非 `http://` 或 `https://` 开头 → 忽略；
  - hostname 比较：`urlsplit(public).hostname` 与 `urlsplit("http://" + self._request_host()).hostname` 都转小写比较；任一为 None → 不匹配；
  - 匹配 → 返回 `public.rstrip("/")`（保留 getter 给的 scheme 与端口）；
  - 不匹配 → `proto = 第一个 X-Forwarded-Proto（小写）`，仅 `http`/`https` 有效，否则 `http`；返回 `proto + "://" + self._request_host()`。
- Card 其它字段不变（name/version/protocolVersion/capabilities 等）。默认无 getter、无转发头时行为与现在完全一致（`http://127.0.0.1:<port>/a2a?key=...`）。

## 验收命令
- `python3 -m unittest tests.test_external_a2a tests.test_external_agents tests.test_external_tunnel_routes tests.test_external_agents_routes -v`（或先不带 -v）
- `python3 -m unittest tests.test_tunnel tests.test_extension_runtime 2>/dev/null`（存在则跑）
- `bash scripts/check.sh`

## 测试要求
- `test_external_a2a.py`：新增用例：
  1. `X-Forwarded-Proto: https` 头（无 getter）→ Card `url` 以 `https://127.0.0.1:<port>/a2a?key=` 开头；
  2. 带 `public_base_getter=lambda: "https://<当前 Host>/"`（Host 用请求的实际 `127.0.0.1:<port>`，如 `https://127.0.0.1:<port>/`，带末尾斜杠）→ Card `url` 为 `https://127.0.0.1:<port>/a2a?key=...`（无重复斜杠）；
  3. getter 返回其它 host（如 `https://other.example`）→ 回退现有 http 地址；
  4. getter 抛异常 → 回退现有 http 地址；
  5. `X-Forwarded-Proto: ftp` 或 `https, http` 混合串按契约处理（前者回退 http，后者取第一个 `https`）。
- `/join` 脚本：带 `X-Forwarded-Proto: https` 或匹配 getter 时 `JOIN_BASE` 为 https 地址；默认仍为 `http://127.0.0.1:<port>`（现有断言保持通过）。
- `test_external_tunnel_routes.py`（或新增）：构造 ExtensionRuntime（按该文件既有方式）断言其 `external_agent_server.public_base_getter` 可调用且隧道未运行时返回空串（或通过 Card 请求验证）。若测试基础设施难以构造，可只做 `ExternalAgentServer` 级单测并在交付里说明。
- 现有测试全部保持通过；不联网、不碰真实 `~/.agent-office`。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
