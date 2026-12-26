# T2230-1 · 后端：权限总开关「自动允许」持久化 + host 自动放行 + API + 测试

先读 `docs/workbench/tasks/v2.23.0/README.md` 的「契约」，以及现有实现：`agent_permissions.py`（`PermissionStore`）、`agent_chat_host.py`（`can_use_tool` 分支约 668-766 行、`respond_permission`）、`agent_chat.py`（`_permission_store` / `_permission_rules` / `_respond_permission` / `_pending_permissions_for_session` / `_pending_session_records` / HTTP 路由约 1957-1975 与 2060-2080 行）。

## 文件白名单
- `agent_permissions.py`
- `agent_chat_host.py`
- `agent_chat.py`
- `tests/test_agent_permissions.py`
- `tests/test_agent_chat.py`

不改 `bridge.py`、不改 `web/`、不改其它文件。

## 要求

### 1. `agent_permissions.py`
- `PermissionStore._load()` 追加 `"settings": {"autoAllowAll": bool(...)}`（默认 `False`；非法/缺失回退 `False`），保留既有 `version/rules/audit` 与现有行为；`_save` 写回。
- 新增方法：
  - `get_settings() -> Dict[str, Any]`：返回 `{"autoAllowAll": bool}`（读文件）。
  - `auto_allow_all() -> bool`：返回当前 `autoAllowAll`（供 host 每次请求实时读取，改开关立即生效）。
  - `set_auto_allow_all(enabled: bool, actor: str = "user") -> Dict[str, Any]`：写入 settings；**仅当值发生变化时**追加审计（`_append_audit_locked`，`session_id=""`, event=`"auto_allow_all"`, `autoAllowAll="on"/"off"`, `actor=actor`；确保 `verify_chain()` 仍通过）；返回 `{"autoAllowAll": bool}`。
- 注意：现有 `list_rules/match_rule/create_rule/revoke_rule/append_audit/list_audit/verify_chain` 行为不变；`MAX_RULES/MAX_AUDIT` 逻辑不变。

### 2. `agent_chat_host.py`
- 在 `can_use_tool` 控制请求处理中（已 append `permission_request` 事件与 `requested` 审计之后、`matched_rule` 匹配之前）读取 `auto_allow_all`（每次实时 `self.permission_store.auto_allow_all()`，异常按 False）：
  - 若为真且 `self.proc` 可写：写 `control_response`（与现有自动放行同形：`response: {"behavior":"allow","updatedInput": tool_input}`）；成功后追加事件 `permission_resolved`：`{"requestId": request_id, "decision": "allow", "auto": True, "autoAllowAll": True, "toolKey": tool_key, "risk": classification["risk"], "resourceLabel": classification["resourceLabel"]}`；写审计 `resolved`（`decision="auto_allow"`, `scope="auto_allow_all"`, `toolKey`, `risk`, `resourceHash`, `resourcePreview`）；**直接 return**（不加入 `self.pending`、不置 `waiting_permission`）。
  - 写 `control_response` 失败则继续走既有 pending 流程（不要吞掉）。
  - 总开关优先于规则与风险（`DANGER` 高风险也自动放行）；不创建规则。
  - 关闭后行为与改前完全一致（无 `settings` 字段或为 false 时）。
- 可抽小辅助函数保持可读；不改 `respond_permission` 既有语义与审计字段。

### 3. `agent_chat.py`
- 新增：
  - `_permission_settings() -> Dict[str, Any]`：`{"ok": True, "settings": store.get_settings()}`。
  - `_set_permission_settings(body) -> Dict[str, Any]`：校验 `autoAllowAll` 为严格 bool（`isinstance(value, bool)`；缺失/非 bool → `AgentChatError("autoAllowAll 必须是布尔值", "invalid_settings", 400)`）；`store.set_auto_allow_all(enabled, actor="user")`；若 `enabled=True`：遍历 `_pending_session_records()`，对每个会话 `_pending_permissions_for_session(record)` 的每个请求调用 `_respond_permission(session_id, requestId, {"decision": "allow", "scope": "once"})`（逐项 try/except 忽略单项错误并继续；成功后计数），返回 `{"ok": True, "settings": settings, "resolvedPending": count}`；关闭时 `resolvedPending=0`。
  - 路由：
    - GET `len(parts)==3 and parts[1]=="permissions" and parts[2]=="settings"` → `send(_permission_settings())`（与 `rules` 分支并列，放在 `len(parts)==2` 的 session 路由之前）。
    - POST `len(parts)==3 and parts[1]=="permissions" and parts[2]=="settings"` → `send(_set_permission_settings(body))`（放在路由前部，避免被其它 `len(parts)==3` 分支吞掉；检查现有顺序）。
- 不改其它既有路由语义。

### 4. 测试
- `tests/test_agent_permissions.py`（临时目录）：
  - 默认 `get_settings() == {"autoAllowAll": False}` / `auto_allow_all() is False`；文件不存在也默认 False。
  - `set_auto_allow_all(True)` → 持久化（新实例读取仍 True）、审计出现 1 条 `auto_allow_all` 且 `autoAllowAll=="on"`，`verify_chain()["ok"]` 为真；重复设置 True 不再追加审计；设置 False → 审计 `"off"`；既有 rules 不受影响。
- `tests/test_agent_chat.py`（用现有 fake agent 夹具的 `APPROVE` / `OTHERCMD` / `DANGER` 消息，临时 state）：
  - 默认关闭：`_send_message("APPROVE ...")` 仍进入 `waiting_permission`（既有用例保持全绿）。
  - 开启后：`_set_permission_settings({"autoAllowAll": True})` 返回 settings 为真；发送 `APPROVE` → **不出现 `waiting_permission`**，会话最终 `idle`，事件含 `permission_request` 与 `permission_resolved`（`decision=="allow"`, `auto is True`, `autoAllowAll is True`），`tool_result` 执行成功；`DANGER` 同样自动放行；`OTHERCMD` 同样自动放行（无需人工）。
  - 关闭：再 `_set_permission_settings({"autoAllowAll": False})` 后发送 `OTHERCMD` → 重新进入 `waiting_permission`。
  - 开启时清理等待中请求：先默认关闭下发送 `APPROVE` 等到 `waiting_permission`，再 `_set_permission_settings({"autoAllowAll": True})` → `resolvedPending >= 1`、会话变为 `idle`、事件出现 `permission_resolved(allow)`、`tool_result` 成功。
  - 校验：`{"autoAllowAll": "yes"}` / `{}` → 抛 `AgentChatError` code `invalid_settings` 400。
  - 审计：自动放行记录 `resolved` 且 `decision=="auto_allow"`。
- 现有全部测试保持通过（含 `test_agent_chat_v187.py`、`test_needs_you.py`）。

## 验收命令
- `python3 -m unittest tests.test_agent_permissions tests.test_agent_chat tests.test_agent_chat_v187 tests.test_needs_you 2>&1 | tail -4`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 新增接口与字段说明 / 未完成与风险 / 需主线程接线事项。
