## Agent Office v2.23.0

**看见 AI 团队，把事做完。** 本地优先的多 Agent 编排工作台。

### 本次更新（自 v2.22.0 → v2.23.0）

**权限总开关「自动允许」（默认关闭）** —— 不再被「需要你确认」弹窗打断。一个全局总开关：默认关闭、保持逐项确认；开启后主会话与后台 Agent 的工具权限请求直接自动放行；关闭即恢复逐项确认。

- **总开关卡片**：权限面板顶部新增「自动允许所有权限请求」开关卡片（默认关闭；开启时显示琥珀警示「含高风险」）；主会话 Composer 底部新增「自动允许」快捷开关，与面板实时同步、失败内联提示。
- **自动放行**：开启后 host 在 `can_use_tool` 阶段直接放行（不进入 `waiting_permission`、不创建持久规则），仍记录 `permission_request`、`permission_resolved(auto: true, autoAllowAll: true)` 与审计 `resolved(auto_allow, auto_allow_all)`；开启瞬间等待中的请求自动以 `allow/once` 处理；前端对当前会话未解决请求有自动 `allow` 兜底。
- **独立设置文件**：总开关存于 `~/.agent-office/agent-permissions-settings.json`（0600，默认 `false`，全局持久化）；不放在 `agent-permissions.json` 内，避免升级前已启动的旧版 host 进程重写主文件时把总开关重置；旧版内嵌 `settings` 仅在专用文件缺失时兼容读取。切换审计 `auto_allow_all on/off` 仍接入既有哈希审计链。
- **API**：`GET /agent-sessions/permissions/settings` → `{"ok": true, "settings": {"autoAllowAll": false}}`；`POST /agent-sessions/permissions/settings` body `{"autoAllowAll": true|false}`（非布尔 → 400 `invalid_settings`）。
- **验证**：`python3 -m unittest discover -s tests` 1270 项 OK；`check-web.sh` 全绿（131 测试文件 / 1671 项 Vitest、20 套真实 bridge E2E）；修复提交 `7d59804` 上 `release-gate` 3/3 PASS；部署版真实入口验证默认关闭 → 开启持久化并自动放行等待中请求 → 关闭恢复，最终保持关闭；`final_sweep.sh` 全绿；证据与截图见 `docs/evidence/workbench/v2.23.0/`。
