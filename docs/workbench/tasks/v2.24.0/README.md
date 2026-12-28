# v2.24.0 · 信任阶梯 + 推演（任务单）

> 格言：**「星辰记录过去，而我推演未来」**。
>
> 背景：v2.23.0 上线了「自动允许」总开关（默认关闭，全部放行含高风险）。它是止疼药，但审批疲劳的根源是缺少**可调、可见、可收回、可推演**的信任。
>
> 目标（v2.24.0）：
> 1. **信任阶梯**：总开关从二元升级为三档 —— 关闭 / 仅低·中风险（高风险仍需确认）/ 全部（含高风险）；并支持**限时信任**（不限时 / 30 分钟 / 1 小时，到期自动恢复逐项确认）。
> 2. **推演**：基于审计历史推演「开启后会替你放行什么」（请求数、其中高风险数、工具分布、过去人工平均等待）；开启前展示，结束（手动收回或到期）时生成**信任回执**对照「推演 vs 实际」。
> 3. **向后兼容**：`autoAllowAll` 默认 `false`；v2.23.0 的 API 字段、testid、文案、默认行为保持不变；旧 `agent-permissions.json` 的 `rules/audit` 结构与哈希链不变；`bridge.py` 不改。

## 契约（前后端共用）

### 1. 设置文件 `agent-permissions-settings.json`（0600）

```json
{
  "version": 2,
  "autoAllowAll": false,
  "autoAllowHighRisk": true,
  "trustUntil": null,
  "lastReceipt": null
}
```

- `autoAllowAll`：bool，默认 `false`（原始开关）。
- `autoAllowHighRisk`：bool，默认 `true`。`true`=全部放行（含高风险，v2.23.0 语义）；`false`=仅低/中风险自动放行，高风险仍走人工确认。
- `trustUntil`：ISO-8601 UTC 字符串（`YYYY-MM-DDTHH:MM:SSZ`）或 `null`。开启且 `now >= trustUntil` → **有效状态视为关闭**（过期）。
- `lastReceipt`：最近一次信任回执对象或 `null`。
- 容错：文件字段类型不对时回退默认（`autoAllowAll` 非 bool→`false`；`autoAllowHighRisk` 非 bool→`true`；`trustUntil` 非可解析字符串→`null`；`lastReceipt` 非 dict→`null`）。专用设置文件缺失时仍兼容读取 `agent-permissions.json` 内嵌 `settings.autoAllowAll`（v2.23.0 回退逻辑）。

### 2. 设置视图（`settings` 对象，API 与 store 共用）

```json
{
  "autoAllowAll": true,
  "autoAllowHighRisk": false,
  "trustUntil": "2026-12-28T10:30:00Z",
  "trustRemainingSeconds": 1800,
  "trustExpired": false,
  "lastReceipt": null
}
```

- `autoAllowAll` 是**有效状态**（过期后为 `false`）。
- 过期时：`autoAllowAll=false`、`trustExpired=true`、`trustUntil=null`、`trustRemainingSeconds=0`。
- 关闭时：`trustExpired=false`、`trustUntil=null`、`trustRemainingSeconds=null`。
- 开启无时限：`trustUntil=null`、`trustRemainingSeconds=null`。
- 开启有时限未过期：`trustUntil` 原样、`trustRemainingSeconds = max(0, int(until - now))`（向下取整秒）。
- `lastReceipt` 透传持久化的最近回执或 `null`。

### 3. 信任回执（receipt）

```json
{
  "startedAt": "2026-12-28T10:00:00Z",
  "endedAt": "2026-12-28T10:12:00Z",
  "durationSeconds": 720,
  "predictedRequests": 3,
  "predictedHighRisk": 1,
  "actualAutoAllowed": 2,
  "actualHighRisk": 1,
  "byTool": [{"toolKey": "Bash", "count": 2, "highRisk": 1}],
  "reason": "user"
}
```

- 一次信任回合 = 最近一条 `auto_allow_all on` 审计到本次结束（`user` 手动关闭 / `expired` 到期）。
- 实际放行：该 `on` 条目之后的审计中 `event=="resolved" && decision=="auto_allow" && scope=="auto_allow_all"` 的行；`actualHighRisk` 为其中 `risk=="high"` 的行数；`byTool` 按 `toolKey` 聚合（`[{"toolKey","count","highRisk"}]`，count 降序、toolKey 升序）。
- `predictedRequests` / `predictedHighRisk` 取自该 `on` 审计条目的 `forecastRequests` / `forecastHighRisk`（无则 0）。
- `durationSeconds = max(0, int(endedAt - startedAt))`；`endedAt` 到期回合用 `trustUntil` 时刻。

### 4. 推演 `permission_forecast`（GET 返回的 `forecast` 对象）

```json
{
  "windowDays": 7,
  "scopeUsed": "session",
  "sampleSize": 5,
  "confidence": "medium",
  "requests": 5,
  "highRisk": 2,
  "allowed": 4,
  "denied": 1,
  "autoAllowed": 1,
  "autoAllowedHighRisk": 0,
  "avgDecisionSeconds": 12.5,
  "byTool": [{"toolKey": "Bash", "count": 3, "highRisk": 2, "allowed": 2, "denied": 1, "autoAllowed": 1}],
  "predicted": {
    "ifAutoAllowAll": {"autoAllowed": 5, "autoAllowedHighRisk": 2},
    "ifSafeOnly": {"autoAllowed": 3, "stillAsk": 2}
  },
  "generatedAt": "2026-12-28T10:00:00Z"
}
```

- 数据源：`agent-permissions.json` 的 `audit`（只读）。窗口 = `ts >= now - windowDays*86400`。
- 范围：`sessionId` 非空且该会话在窗口内 `requested` 数 ≥ 3 → 只用该会话的行，`scopeUsed="session"`；否则用全部会话的行，`scopeUsed="all"`。
- `requests` = `event=="requested"` 行数；`highRisk` = 其中 `risk=="high"`。
- `allowed` = `event=="resolved"` 且 `decision in ("allow","auto_allow")`；`denied` = `decision=="deny"`；`autoAllowed` = `decision=="auto_allow"`；`autoAllowedHighRisk` = `decision=="auto_allow" && risk=="high"`。
- `avgDecisionSeconds`：同一 `requestId` 的 `requested` → 人工 `resolved`（`decision=="allow"`，不含 `auto_allow`/`deny`）时间差（秒）的平均值，保留 1 位小数；无样本为 `null`。
- `byTool`：按 `requested` 行的 `toolKey`（缺失记 `"unknown"`）聚合：`count`、`highRisk`；`allowed/denied/autoAllowed` 取同 `toolKey` 的 `resolved` 行计数；`count` 降序、`toolKey` 升序。
- `confidence`：`sampleSize`（= `requests`）0 → `"none"`；1–2 → `"low"`；3–9 → `"medium"`；≥10 → `"high"`。
- `predicted.ifAutoAllowAll = {"autoAllowed": requests, "autoAllowedHighRisk": highRisk}`；`predicted.ifSafeOnly = {"autoAllowed": requests - highRisk, "stillAsk": highRisk}`。
- `windowDays` 由调用方钳制 1..90（默认 7）。

### 5. 审计（追加到 `agent-permissions.json` 哈希链，`verify_chain` 必须保持通过）

- 开启（从关到开）：`event="auto_allow_all"`, `autoAllowAll="on"`, `actor`（默认 `"user"`）, `riskScope`（`"all"` | `"non_high"`）, `trustUntil`（有时限才写）, `forecastRequests`（int）, `forecastHighRisk`（int）。
- 开启状态下变更（仅当 `autoAllowHighRisk` / `trustUntil` / 推演值有变化）：再写一条 `auto_allow_all on`，额外带 `updated="yes"`，并带上新的 `riskScope`/`trustUntil`/`forecastRequests`/`forecastHighRisk`。
- 关闭（手动）：`event="auto_allow_all"`, `autoAllowAll="off"`, `actor`, `reason="user"`, `actualAutoAllowed`, `actualHighRisk`, `episodeSeconds`, `forecastRequests`, `forecastHighRisk`。
- 到期（`expire_trust_if_due` 或写入前发现已过期）：同关闭，`actor="system"`, `reason="expired"`。
- 关闭状态下只改 `autoAllowHighRisk`：持久化但不写审计。
- 值未变化的重复设置：不写审计（同 v2.23.0）。

### 6. `PermissionStore` 方法（`agent_permissions.py`）

- `get_settings(now=None) -> Dict`：返回设置视图（`now` 为 epoch 秒，用于测试；None 用当前时间）。
- `auto_allow_policy(now=None) -> Dict`：`{"enabled": bool, "allowHighRisk": bool}`（过期 → `enabled=False`；只读、不写审计）。
- `auto_allow_all(now=None) -> bool`：有效 `enabled`。
- `set_auto_allow_all(enabled, actor="user", allow_high_risk=None, ttl_minutes=None, forecast=None, now=None) -> {"settings": <视图>, "receipt": <回执或 None>, "changed": bool}`：
  - 写入前若原始开启且已过期 → 先按到期结算（写 off/expired 审计、`lastReceipt`）。
  - `enabled=True`：`allow_high_risk` 为 None 时保留当前存储值；`ttl_minutes`：None → 若当前有效开启且已有 `trustUntil` 则保留，否则不设时限；`0` → 清除时限；`1..1440` → `trustUntil = now + ttl*60`。`forecast` 为 `{"requests": int, "highRisk": int}`（可选，缺省按 0）。
  - `enabled=False`：清空 `trustUntil`；若此前有效开启 → 计算并持久化回执（`reason="user"`）并写 off 审计；`receipt` 返回该回执。
- `expire_trust_if_due(now=None) -> Optional[dict]`：原始开启且已过期 → 结算到期（写 off/expired 审计、`lastReceipt`、持久化关闭），返回回执；否则 None。
- `permission_forecast(session_id="", window_days=7, now=None) -> Dict`：见 §4。
- 所有写操作沿用 `_locked()` 文件锁与 `_atomic_write_json`（0600），设置文件独立于 `agent-permissions.json`。

### 7. API（`agent_chat.py`，`bridge.py` 已泛化转发 `/agent-sessions/*`，不改 `bridge.py`）

- `GET /agent-sessions/permissions/settings`：先 `expire_trust_if_due()` 再返回 → `{"ok": true, "settings": <设置视图>}`。
- `GET /agent-sessions/permissions/forecast?sessionId=&windowDays=`：`windowDays` 非法 → 7，钳制 1..90 → `{"ok": true, "forecast": <推演>}`。
- `POST /agent-sessions/permissions/settings`，body：
  ```json
  {"autoAllowAll": true, "autoAllowHighRisk": false, "ttlMinutes": 30, "sessionId": "ags-…", "windowDays": 7}
  ```
  - `autoAllowAll` 必须存在且为 bool，否则 400 `invalid_settings`（消息「autoAllowAll 必须是布尔值」）。
  - `autoAllowHighRisk` 若出现必须是 bool，否则 400 `invalid_settings`（「autoAllowHighRisk 必须是布尔值」）。
  - `ttlMinutes` 若出现且非 null 必须是 int（非 bool）且 0..1440，否则 400 `invalid_settings`（「ttlMinutes 必须是 0–1440 的整数」）。
  - `sessionId` / `windowDays` 可选，用于推演上下文（`windowDays` 钳制 1..90，默认 7）。
  - 开启前先算推演 `forecast` 并把 `{requests, highRisk}` 传给 `set_auto_allow_all`；开启时把当前所有等待中的权限请求按当前策略自动处理（`allow/once`）：`autoAllowHighRisk=false` 时**跳过 `risk=="high"` 的等待中请求**，`resolvedPending` 只计实际处理数。
  - 返回：`{"ok": true, "settings": <视图>, "resolvedPending": N, "receipt": <回执或 null>, "forecast": <开启时的推演；关闭时为 null>}`。

### 8. Host（`agent_chat_host.py`）

- 新增 `_auto_allow_policy()`：每次请求从 `PermissionStore.auto_allow_policy()` 现读（异常 → `{"enabled": False, "allowHighRisk": False}`）；保留 `_auto_allow_all_enabled()` 为其兼容包装。
- `can_use_tool`：在 `permission_request` 事件与 `requested` 审计之后、规则匹配之前：
  `policy.enabled` 且（`policy.allowHighRisk` 或 `classification["risk"] != "high"`）→ `_resolve_auto_allow_all_locked(...)` 直接放行（同 v2.23.0：不进入 pending、不建规则、写 `permission_resolved(auto:true, autoAllowAll:true)` 与审计 `resolved(auto_allow, auto_allow_all)`）；写失败回退既有流程。
- 安全档（`allowHighRisk=false`）遇到高风险请求 → 不自动放行，继续走规则匹配/人工确认。

## 任务表（文件白名单互不重叠，可并行）

| Task | 执行 | 文件白名单 | 验收 |
|---|---|---|---|
| T2240-1 后端 | Claude | `agent_permissions.py`、`agent_chat_host.py`、`agent_chat.py`、`tests/test_agent_permissions.py`、`tests/test_agent_chat.py` | `python3 -m unittest tests.test_agent_permissions tests.test_agent_chat tests.test_agent_chat_v187 tests.test_needs_you` + `bash scripts/check.sh` |
| T2240-2 前端 | Claude | `web/src/api/types.ts`、`web/src/api/client.ts`、`web/src/components/mainsession/PermissionPolicyModal.tsx`、`PermissionPolicyModal.test.tsx`、`MainSessionView.tsx`、`MainSessionView.test.tsx`、`permissionPanelsUtils.ts`、`permissionPanelsUtils.test.ts`、`permissionPanels.css`、`mainsession.css` | `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check && pnpm --dir web test --run src/components/mainsession && pnpm --dir web build` |

通用规则：Worker 只改白名单文件、不 commit/push；不联网；不碰真实 `~/.agent-office`（测试用临时目录 / 临时 state）；Python 3.9 语法；不改 `bridge.py`；前端 CSS 只用 `var(--ao-*)`（不新增 hex/rgba）；保留 v2.23.0 全部 testid、可访问名与已测文案。

主线程发布：独立复验（全量 unittest / check-web）→ release-gate 3 轮 → 合并 dev → 部署 → 真实入口走查（默认关闭 / 安全档高风险仍确认 / 限时到期自动关闭 / 推演与回执）→ 证据与 tag v2.24.0。
