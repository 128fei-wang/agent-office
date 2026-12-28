# T2250-2 · 后端：上下文治理（预算设置 + 用量账本 + 预警 + 交接联动）

先读 `docs/workbench/tasks/v2.25.0/README.md` 的 §B（B1–B3），严格按契约实现。只改以下文件，不 commit / 不 push，不碰真实 `~/.agent-office`（测试全用临时目录）：

- `session_context.py`
- `agent_chat.py`
- `tests/test_session_context.py`
- `tests/test_agent_chat.py`

## 要点

1. `session_context.py`：设置常量/默认值、`load_context_settings(state_dir)`、`save_context_settings(state_dir, patch)`（校验范围与错误码 `invalid_settings`/400、0600 原子写、损坏回退、`criticalRatio <= warnRatio` 自动修正）；`usage_output_tokens(usage)`；`estimate_context(events, budget_tokens=..., warn_ratio=..., critical_ratio=...)` 新增 `warnRatio`/`criticalRatio`/`level`/`recommendedAction`/`ledger`（保留全部旧字段与旧行为；默认预算仍 16000）。
2. `agent_chat.py`：`_context_settings()` / `_set_context_settings(body)`；`_session_context_get` 读取设置传给 `estimate_context`；`_session_handoff` 未给预算时用 `handoffBudgetTokens`；新增 GET/POST 路由 `/agent-sessions/context/settings`（放在 permissions/settings 分支附近，注意不要与 `/agent-sessions/<id>/context` 冲突）。不改 `bridge.py`。
3. 不改 `quick_ask` / `build_status_pack` 逻辑；不新增依赖；Python 3.9 语法。

## 测试必须覆盖

`tests/test_session_context.py`：
- 设置默认值；`save_context_settings` 持久化（重读一致）、部分字段 patch 保留其它值、未知键忽略；非法值（`budgetTokens` 0/1023/2000001/"1"/True、`handoffBudgetTokens` 1023/200001、`warnRatio` 0.05/0.96/"x"、`criticalRatio` 0.1/1.01、`criticalRatio <= warnRatio`）分别报错（`code="invalid_settings"`, `status=400`）或按契约修正；文件缺失/损坏/字段非法回退默认；文件权限 0600。
- `estimate_context`：旧字段不变；新字段默认（ok / none、ledger 全 0）；阈值边界（usageRatio 恰等于 warn/critical、高于）；ledger 多回合聚合（usage input/cache/output 各字段、total、costUsd、durationMs、history 截 12 条升序、peak/avg/last）；无 usage 回合不计；`usage_output_tokens` 的 `output_tokens`/`completion_tokens` 分支；自定义 budget/ratio 生效。

`tests/test_agent_chat.py`：
- `_context_settings()` 默认；`_set_context_settings` 保存后 `_context_settings` 反映；非法 body（非 dict、非法字段）→ `AgentChatError.code == "invalid_settings"`, `status == 400`；状态目录未配置时 503 `not_configured`（可按现有测试模式设置/还原 `agent_chat._CONFIG`）。
- `_session_context_get` 在保存 `budgetTokens=1000` 等设置后返回 `budgetTokens` 与 `level`/`warnRatio`/`criticalRatio` 反映设置（用现有测试夹具造会话事件）。
- `_session_handoff` 未传 `budgetTokens` 时 `handoff` 使用设置里的 `handoffBudgetTokens`；显式传入时以调用方为准。

## 验收命令

```bash
python3 -m unittest tests.test_session_context tests.test_agent_chat tests.test_agent_chat_v187 tests.test_needs_you
bash scripts/check.sh
```

完成后回复：改了哪些文件、关键实现点、测试数量与结果、遗留问题（如有）。
