# v2.23.0 · 权限总开关：自动允许（默认关闭）（任务单）

> 用户 2026-12-26：「工作台一直弹窗允许，设置一个总开关，自动允许，默认关闭」。
>
> 目标：主会话/后台 Agent 会话的工具权限请求（`需要你确认 … 允许 / 始终允许 / 拒绝` 卡片）在总开关开启时自动放行，不再等待人工点击；**默认关闭**，关闭时行为与现在完全一致。总开关全局持久化（服务端 `~/.agent-office/agent-permissions.json`），跨窗口/后台会话/重启后生效；开启与自动放行均写审计记录；开启时 UI 明确警示（琥珀色），高风险操作同样自动放行（总开关语义）。

## 契约（前后端共用）

- **存储**：`agent-permissions.json` 顶层新增 `"settings": {"autoAllowAll": false}`（默认 `false`；`_load` 必须保留默认值与现有 `rules` / `audit` 结构兼容）。
- **API（均由 `agent_chat.py` 处理，`bridge.py` 已把 `/agent-sessions/*` 泛化转发，不改 `bridge.py`）**：
  - `GET /agent-sessions/permissions/settings` → `{"ok": true, "settings": {"autoAllowAll": false}}`
  - `POST /agent-sessions/permissions/settings`，body `{"autoAllowAll": true|false}` → `{"ok": true, "settings": {"autoAllowAll": …}, "resolvedPending": N}`
    - `autoAllowAll` 必须是布尔值（`true`/`false`），否则 400（`AgentChatError(..., "invalid_settings", 400)`）；其它字段忽略。
    - 开启时（`true`）：把当前所有等待中的权限请求（跨会话，含后台会话）以 `decision="allow", scope="once"` 自动处理，`resolvedPending` 为成功处理数；关闭时 `resolvedPending=0`。
- **Host 行为（`agent_chat_host.py`）**：处理 `control_request`（`subtype=can_use_tool`）时，在发出 `permission_request` 事件与 `requested` 审计之后、规则匹配之前：若 `PermissionStore.auto_allow_all()` 为真 → 直接写 `control_response` 允许（`{"behavior":"allow","updatedInput": tool_input}`），追加 `permission_resolved` 事件 `{"requestId","decision":"allow","auto":true,"autoAllowAll":true,"toolKey","risk","resourceLabel"}`，写审计 `resolved`（`decision="auto_allow"`, `scope="auto_allow_all"`），**不进入 `pending`、不置 `waiting_permission`**；若写 `control_response` 失败则回退现有流程（进入 pending）。总开关优先于规则与风险等级（高风险也自动放行）。不创建持久规则。
- **前端**：`api.getPermissionSettings()` / `api.setPermissionSettings({ autoAllowAll })`；前端类型 `AgentPermissionSettings { autoAllowAll: boolean }`、`AgentPermissionSettingsResponse { ok: boolean; settings: AgentPermissionSettings; resolvedPending?: number }`。

## 任务表（白名单互不重叠，可并行）

| Task | 执行 | 文件白名单 | 验收 |
|---|---|---|---|
| T2230-1 后端 | Claude | `agent_permissions.py`、`agent_chat_host.py`、`agent_chat.py`、`tests/test_agent_permissions.py`、`tests/test_agent_chat.py` | `python3 -m unittest tests.test_agent_permissions tests.test_agent_chat tests.test_agent_chat_v187 tests.test_needs_you` + `bash scripts/check.sh` |
| T2230-2 前端 | Claude | `web/src/api/types.ts`、`web/src/api/client.ts`、`web/src/components/mainsession/PermissionPolicyModal.tsx`、`PermissionPolicyModal.test.tsx`、`MainSessionView.tsx`、`MainSessionView.test.tsx`、`permissionPanels.css`、`mainsession.css` | `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check` + `pnpm --dir web test --run src/components/mainsession` + `pnpm --dir web build` |

Worker 只改白名单文件、不 commit/push；不联网；不碰真实 `~/.agent-office`（测试用临时目录/临时 state）；Python 3.9 语法；不改 `bridge.py`；前端 CSS 只用 `var(--ao-*)`（不新增 hex/rgba）。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.23.0 / 部署 / 真实入口走查（权限面板与 Composer 开关；API GET/POST；默认关闭；开启后真实主会话 Bash 请求自动放行）。
