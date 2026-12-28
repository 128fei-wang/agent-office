# T2240-1 · 后端：信任阶梯 + 推演 + 信任回执

先读 `docs/workbench/tasks/v2.24.0/README.md` 的契约（§1–§8），严格按契约实现。只改以下文件，不 commit / 不 push，不碰真实 `~/.agent-office`（测试必须用临时目录）：

- `agent_permissions.py`
- `agent_chat_host.py`
- `agent_chat.py`
- `tests/test_agent_permissions.py`
- `tests/test_agent_chat.py`

## 目标

1. **设置模型 v2**（`agent_permissions.py`）：`agent-permissions-settings.json` 升级为 `{"version": 2, "autoAllowAll": bool, "autoAllowHighRisk": bool, "trustUntil": str|null, "lastReceipt": dict|null}`，字段容错回退（契约 §1）；兼容读取旧内嵌 `settings.autoAllowAll` 回退。保留 v2.23.0 的独立设置文件设计（防旧 host 重写 `agent-permissions.json` 重置开关）。
2. **信任阶梯**：`PermissionStore` 新增/升级 `get_settings(now=None)`、`auto_allow_policy(now=None)`、`auto_allow_all(now=None)`、`set_auto_allow_all(enabled, actor="user", allow_high_risk=None, ttl_minutes=None, forecast=None, now=None)`、`expire_trust_if_due(now=None)`，语义与返回结构见契约 §2、§3、§5、§6。时间用 epoch 秒参数 `now` 便于测试；ISO 用 UTC `…Z`（复用现有 `now_iso` 风格）。所有写操作走 `_locked()` + `_atomic_write_json`（0600）。
3. **推演**：`PermissionStore.permission_forecast(session_id="", window_days=7, now=None)` 按契约 §4 从审计只读聚合（窗口过滤、session/all 范围回退、按工具聚合、平均人工等待、置信度、两种策略预测）。注意审计里的 `ts` 可能是 `YYYY-MM-DDTHH:MM:SSZ`，需容错解析（无 Z / 带毫秒也可解析；解析失败的 ts 跳过）。
4. **审计**（契约 §5）：`auto_allow_all on/off` 的事件字段（`riskScope`、`trustUntil`、`forecastRequests`、`forecastHighRisk`、`updated`、`reason`、`actualAutoAllowed`、`actualHighRisk`、`episodeSeconds`）。哈希链 `verify_chain()` 必须保持通过。关闭/到期时计算回执：
   - 回执放行数从最近一条 `auto_allow_all on` 之后的审计行统计（`event=="resolved" && decision=="auto_allow" && scope=="auto_allow_all"`）。
   - `reason`：手动 `"user"`、到期 `"expired"`；到期回执 `endedAt` 用 `trustUntil` 时刻。
5. **API**（`agent_chat.py`，契约 §7）：
   - `_permission_settings()`：先 `store.expire_trust_if_due()`，返回 `{"ok": True, "settings": store.get_settings()}`。
   - 新增 `_permission_forecast(session_id="", window_days=7)`，返回 `{"ok": True, "forecast": …}`；`windowDays` 非法/越界 → 默认 7、钳制 1..90。
   - `_set_permission_settings(body)`：严格校验（`autoAllowAll` bool 必填；`autoAllowHighRisk` 若出现必须 bool；`ttlMinutes` 若出现且非 null 必须是非 bool 的 int 0..1440；`sessionId`/`windowDays` 可选），错误用 `AgentChatError(消息, "invalid_settings", 400)`。开启前算推演并传给 `set_auto_allow_all`；开启时按策略处理等待中请求（`autoAllowHighRisk=false` 跳过 `risk=="high"`）；返回 `{"ok": True, "settings": …, "resolvedPending": N, "receipt": … , "forecast": …}`。
   - 路由：GET `/agent-sessions/permissions/forecast`（`qs` 里读 `sessionId`、`windowDays`）；保留 GET/POST `/agent-sessions/permissions/settings`。`bridge.py` 不改。
6. **Host**（`agent_chat_host.py`）：按契约 §8 新增 `_auto_allow_policy()` 并在 `can_use_tool` 里按 `enabled && (allowHighRisk || risk != "high")` 决定是否 `_resolve_auto_allow_all_locked`；保留 `_auto_allow_all_enabled()` 包装；安全档下高风险请求落入既有规则/人工确认流程；`permission_resolved` / 审计字段与 v2.23.0 兼容。

## 测试（必须覆盖新增/修复逻辑）

`tests/test_agent_permissions.py`：
- 更新受设置视图影响的既有断言（`get_settings` 现在返回 6 字段视图；`set_auto_allow_all` 返回 `{"settings", "receipt", "changed"}`）。保留：默认关闭、持久化、审计仅变更时写、旧版 store 重写不丢设置、旧内嵌 `settings` 回退、非法字段容错、`verify_chain`。
- 新增：默认设置视图（off / allowHighRisk True / trustUntil None / remaining None / expired False / lastReceipt None）；安全档 `allow_high_risk=False`（`auto_allow_policy` 与审计 `riskScope="non_high"`）；限时信任（`ttl_minutes=30, now=T` → `trustUntil=T+1800`、remaining=1800；`now=T+1800` 起过期：`get_settings` 有效 `autoAllowAll=False, trustExpired=True, trustUntil=None, remaining=0`，`auto_allow_policy` enabled False；`expire_trust_if_due(now=T+1801)` 写 `off/expired` 审计、`actor="system"`、`lastReceipt`、`verify_chain` ok）；立即到期（`now=T+1800` 整）；回执（写入 requested + 人工 allow + auto_allow 审计行后关闭 → `predictedRequests/HighRisk`、`actualAutoAllowed`、`actualHighRisk`、`byTool`、`durationSeconds`、`reason="user"`、`lastReceipt`、off 审计字段、`updated="yes"` 更新条目）；`ttl_minutes=0` 清除时限；重复设置不写审计；关闭状态下改 `allow_high_risk` 不写审计。
- 新增推演：手工写入不同 ts / sessionId / toolKey / risk / decision 的审计行 → 验证窗口过滤、`scopeUsed`（会话样本 ≥3 用 session，否则 all）、`requests/highRisk/allowed/denied/autoAllowed/autoAllowedHighRisk`、`byTool` 排序与计数、`avgDecisionSeconds`（只算人工 allow，不算 auto_allow/deny）、`confidence` 边界（0/low/medium/high）、`predicted` 两种策略、空审计（sampleSize 0、confidence none、predicted 0、byTool []）。

`tests/test_agent_chat.py`：
- 更新 v2.23.0 相关断言以匹配新设置视图/返回体（`resolvedPending`、`forecast`、`receipt` 等）。
- 新增：安全档（`{"autoAllowAll": True, "autoAllowHighRisk": False}`）→ 中风险 `APPROVE …` 自动放行、随后 `DANGER …`（高风险）停在 `waiting_permission` 并人工 `allow` 才完成；审计/事件无该高风险 auto 放行、中风险有 `auto_allow`；再改为 `{"autoAllowAll": True, "autoAllowHighRisk": True}` 后高风险自动放行。
- 新增：开启时安全档只清理非高风险等待中请求（先让 `DANGER` 等待 → `{"autoAllowAll": True, "autoAllowHighRisk": False}` → `resolvedPending == 0` 且仍 waiting；再 `{"autoAllowAll": True, "autoAllowHighRisk": True}` → `resolvedPending == 1` 且会话继续完成）。
- 新增：`ttlMinutes: 30` 开启 → 响应 `settings.trustUntil` 非空、`trustRemainingSeconds` 在 (0, 1800]、响应 `forecast` 形状正确、`forecastRequests/forecastHighRisk` 写入 on 审计；关闭响应带 `receipt`（`actualAutoAllowed`、`durationSeconds`、`reason="user"`）与 `settings.lastReceipt`。
- 新增：`_permission_forecast`（或路由函数）返回结构与窗口参数钳制；`_permission_settings` 在到期后返回 `autoAllowAll False / trustExpired True / lastReceipt`，且下一条请求回到人工确认（可用测试里直接改写设置文件 `trustUntil` 为过去时间来模拟到期）。
- 新增：校验错误 `ttlMinutes` 取 `-1, 1441, "30", True, 1.5`、`autoAllowHighRisk` 取 `"yes", 1, None` → `AgentChatError.code == "invalid_settings"` 且 `status == 400`。

## 验收命令

```bash
python3 -m unittest tests.test_agent_permissions tests.test_agent_chat tests.test_agent_chat_v187 tests.test_needs_you
bash scripts/check.sh
```

完成后在最终回复里简述：改了哪些文件、关键实现点、测试数量与结果、遗留问题（如有）。
