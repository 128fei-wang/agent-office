# T93-1 · 会话上下文后端（上下文估算 / 快问快答 / 便携交接）

## 目标
在主会话（agent_chat）上新增只读的上下文估算、快问快答旁路与便携交接三个接口；不改变主会话对话/turn/审批/进程协议。

## 现有基础（先读）
- `agent_chat.py`：`configure(...)`、`handle_http(...)`、`_read_session`、`_session_events_all`、`_send_message`、`_public_session`、`_redacted`；错误用 `AgentChatError`。
- `agent_chat_host.py`：`_handle_claude_event_locked` 的 `kind == "result"` 分支（约 145–155 行）只记录 durationMs/costUsd；Codex `turn.completed` 已写入 `usage`。
- `bridge.py`：`provider_chat(provider_id, prompt, system="", max_tokens=512, settings=None, max_prompt=4000, max_system=2000)`（约 1092 行，返回 text/model/provider/tokensIn/tokensOut/...）；`provider_settings(provider_id)`。
- `handoff.py`：`estimate_tokens(text)`（约 52 行）、`_truncate_to_tokens`、`DEFAULT_TOKEN_BUDGET=16000`。

## 文件白名单
- 新建：`session_context.py`、`tests/test_session_context.py`
- 修改：`agent_chat.py`（`configure` 增加 `provider_chat=None` 并存入 `_CONFIG`；`handle_http` 增加 GET `context` 分支与 POST `quick-ask`/`handoff` 分支；模块内延迟 import `session_context`）、`agent_chat_host.py`（仅 Claude `result` 分支：若 `obj.get("usage")` 是 dict 则并入 `turn_complete` 的 `usage` 字段）、`tests/test_agent_chat.py`（仅追加 Claude usage 透传断言）、`bridge.py`（仅在既有 `agent_chat.configure(...)` 调用追加一行 `provider_chat=provider_chat,`，总行数必须 ≤ 21564）
- 禁止：改白名单外的任何文件；改旧接口语义；commit/push；删除文件；把测试指向真实 `~/.agent-office`（一律临时 `BRIDGE_STATE_DIR`）。

## 接口契约（全部沿用 agent_chat 浏览器会话鉴权 + `_redacted`，错误 `{error, code}`）

### 1) GET `/agent-sessions/<id>/context`
→ 200 `{ok, context:{estimatedTokens:int, budgetTokens:int, usageRatio:number, source:"provider"|"estimate", lastTurn:{usage?:object, costUsd?:number, durationMs?:number}|null, eventCount:int, scannedEvents:int}}`
- 读事件用 `_session_events_all(session_id)`（最多扫描最近 2000 条）：对 `user_message.text`、`assistant_text.text`、`tool_use.input`（JSON）、`tool_result.content`、`error.message` 用 `handoff.estimate_tokens` 求和。
- 若最近一条 `turn_complete` 带 `usage`（Codex 或 Claude）：估算输入 token（兼容 `input_tokens`/`prompt_tokens`/`total_tokens` 与 `cache_read_input_tokens`/`cached_input_tokens` 等；取 ≤ 数个候选键的和），`estimatedTokens` 取 provider 值且 `source:"provider"`，否则 `source:"estimate"`；`budgetTokens` 默认 16000。`usageRatio = round(estimatedTokens / budgetTokens, 4)`。
- 404 `session_not_found`。

### 2) POST `/agent-sessions/<id>/quick-ask`
body `{question: str 1..2000 必填, providerId?: str, model?: str, budgetTokens?: int 默认 4000, 1024..8000}`
→ 200 `{ok, answer:str, model, provider, tokensIn, tokensOut, durationMs, pack:{estimatedTokens, eventCount}}`
- **status pack**（总 `estimate_tokens ≤ budgetTokens`，超出从最旧内容裁剪）：会话摘要（id/title/agentKind/model/permissionMode/status/pendingPermissions/lastError）+ 最近 ≤6 条 user/assistant 文本（每条 ≤1200 字符）+ 最近 ≤8 个 tool_use（name + input 截断 300 字符）+ 最近 ≤4 个 tool_result（截断 400 字符）+ 最后错误。
- 只调用 `_CONFIG["provider_chat"](provider_id, prompt, system=中文系统提示, max_tokens=400, max_prompt=..., max_system=2000)`，系统提示要求只依据给定状态回答：现状 / 卡点 / 下一步 / 依据；**不调用 owner、不写 session.json、不追加任何事件**。
- Provider 解析顺序：body.providerId → session.providerId → agentKind 映射（claude→anthropic、codex→openai）→ 第一个 `configured` 的 provider（通过 `_CONFIG["provider_settings_getter"]`）。都没有 → 409 `{error:"尚未配置可用的 Provider，请先在设置中配置 API Key", code:"provider_not_configured"}`。
- 错误：空/超长 question → 400 `bad_request`；404 `session_not_found`；provider 调用失败 → 502 `{error:"快问快答失败：" + 摘要, code:"quick_ask_failed"}`。

### 3) POST `/agent-sessions/<id>/handoff`
body `{budgetTokens?: int 默认 16000, 1024..64000}`
→ 200 `{ok, handoff:{text, estimatedTokens, budgetTokens, included:{userMessages:int, assistantMessages:int, toolResults:int}, omitted:{userMessages:int, assistantMessages:int, toolResults:int}, sourceSeq:{from:int, to:int}}}`
- `text` 分段（Markdown 小标题）：`## 原请求`（首条 user_message 原文，**永不省略**；仅当自身超预算时截断并注明）→ `## 最近轮次`（user/assistant 文本，从新到旧尽量填充）→ `## 关键工具结果`（tool_use 名称 + tool_result 摘要）。超出预算的部分计入 `omitted` 计数（不写入正文）。`sourceSeq.from/to` 为纳入内容的最小/最大 seq。
- 错误：400 `bad_handoff_budget`（整数且 1024..64000）；404 `session_not_found`。

## 验收命令
- `python3 -m unittest tests.test_session_context tests.test_agent_chat`
- `bash scripts/check.sh`（bridge 行数 ≤ 21564）

## 测试要求（`tests/test_session_context.py` 至少覆盖）
1. 估算确定性（含 CJK 字符）与 `usageRatio`；
2. status pack 预算硬截断、问题/新内容不被裁剪；
3. handoff：原请求永远保留、超预算时 omitted 计数正确、`budgetTokens` 越界 400、文本包含三段标题；
4. quick-ask 不写 session/events（前后文件 mtime/内容或事件数不变，mock provider_chat）；
5. 无 provider → 409 `provider_not_configured`；provider 抛错 → 502 `quick_ask_failed`；
6. 真实 bridge HTTP 一条（临时 state）：创建会话（fake 数据或直接写 session.json/events.jsonl）后 GET context / POST handoff 200，未知会话 404。
7. `tests/test_agent_chat.py`：fake Claude CLI 的 `result` 事件含 `usage` 时 `turn_complete.usage` 出现。

## 交付格式
变更文件清单 / 每条验收命令与输出 / 未完成与风险 / 需主线程接线事项（如 `bridge.py` 行数、client 方法名）。
