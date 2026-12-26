# v2.23.0 工作台作业与验收证据（2026-12-26）

**主题**：权限总开关「自动允许」（默认关闭）——工作台不再被「需要你确认」弹窗打断。

## 实现摘要

- **存储**：`~/.agent-office/agent-permissions-settings.json`（0600，`{"version": 1, "autoAllowAll": false}`），默认关闭；不放在 `agent-permissions.json` 内（旧版 host 进程重写主文件时不会重置总开关）；旧版内嵌 `settings` 仅在专用文件缺失时兼容读取。
- **Host**：`agent_chat_host.py` 处理 `can_use_tool` 时先记录 `permission_request` + `requested` 审计；总开关开启 → 直接写 `control_response` 放行，追加 `permission_resolved(decision: allow, auto: true, autoAllowAll: true)` 与审计 `resolved(auto_allow, auto_allow_all)`；不进入 `waiting_permission`、不建持久规则；含高风险一律放行。
- **API**：`GET/POST /agent-sessions/permissions/settings`（非布尔 → 400 `invalid_settings`；开启时把等待中的权限请求以 `allow/once` 自动处理并返回 `resolvedPending`）。
- **前端**：`PermissionPolicyModal` 顶部「自动允许所有权限请求」总开关卡片（默认关闭，开启时琥珀警示「含高风险」）；主会话 Composer 底部「自动允许」快捷开关（与面板同步、失败内联提示）；总开关开启时对当前选中会话未解决请求自动 `allow` 兜底（`requestId` 去重）。CSS 仅用 `var(--ao-*)`。

## 工作台作业（workers.json）

| 任务 | 派发 | Worker | 合入 | 改动 |
|---|---|---|---|---|
| T2230-1 后端 | `disp-208e498ca9c6` / `run-8ed5e20d8974` | Claude Code (`cr-20cebf07ac`) | `2bc6fc7` | 5 文件 +342 -0（`agent_permissions.py`、`agent_chat_host.py`、`agent_chat.py`、2 个测试文件） |
| T2230-2 前端 | `disp-622c8a405ae8` / `run-c6b85fb4f1ca` | Claude Code (`cr-eeb3ab6fff`) | `d996629` | 8 文件 +777 -27（`api/types.ts`、`api/client.ts`、`MainSessionView`、`PermissionPolicyModal`、CSS、2 个测试文件） |

## 真实入口复验发现并修复的缺陷

- 首轮部署（`4c4a145`）后在 5173 开启总开关：旧版 host 进程（v2.22.0 内存代码，会话 `ags-7fd124896ccb`）写回权限审计时用旧 `_load/_save` 重写 `agent-permissions.json`、丢失内嵌 `settings`，总开关被静默重置为关闭。
- 修复（`425bbbe`，修复分支 `fix/v2.23.0-auto-allow-settings-file` → 合入 `2c54544`）：总开关改存独立 `agent-permissions-settings.json`；旧版内嵌 `settings` 仅作缺失时兼容回退；新增 2 项回归测试（旧版 store 重写不丢设置 / 旧内嵌设置回退读取）。
- 修复后真实入口复验：开启 → API `true`、设置文件 `true`；期间旧 host 追加 `requested` 审计（09:23/10:14 UTC 序列）后仍为 `true`；关闭 → `false`。

## 验证

- **独立复验（干净 worktree，`425bbbe`）**：`python3 -m unittest discover -s tests` **1270 项 OK（504.731s）**；`check.sh` OK（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）；`web/` 自 `de70f3b` 未改动，`check-web.sh` 结果沿用：typecheck、**131 文件 / 1671 项 Vitest**、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E** 全绿。
- **发布门禁（`7d59804`，修复提交）**：`RELEASE GATE: PASS (2.23.0)` **3/3 轮**，约 35.3 分钟；S2–S4 1270 项 OK 501.516s；S6 三轮 1270 项 OK 498.001 / 500.377 / 497.108s + 45/45 浏览器自检页 37.3 / 37.2 / 36.3s；S8 bootId=a0b8f969。
- **部署**：`sync-local.sh` → 2.23.0；重启后 `/health` `ok=true version=2.23.0 bootId=009a035d5e73422b`；最终走查后 bootId=`f49fff63e14872b6`。
- **真实入口 5173（`wt/func/verify_v2230.cjs`）**：初始 `{"autoAllowAll": false}` / 面板「已关闭」/ 快捷开关关 → 面板开启「已开启」+「含高风险」警示 + API `true` + 设置文件 `true` + 快捷开关同步 → 快捷关闭 API/文件 `false` + 面板回「已关闭」。开启瞬间等待中的高风险管理请求（`ags-7fd124896ccb` 的只读 `ls` 命令）被自动放行；旧 host 随即再次发出下一条请求（`cef87777`）并等待——符合「旧 host 进程需重启/新会话才原生自动放行，当前会话有前端兜底」的边界。最终总开关保持关闭。
- **回归**：`verify_2140…2200` 符合；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=77ms）。
- 日志：`wt/v2230-unittest2.log`、`wt/v2230-check2.log`、`wt/v2230-gate2.log`、`wt/v2230-sweep.log`。

## 截图

- `modal-off.png` — 权限面板总开关卡片（默认关闭）
- `modal-on.png` — 开启态（琥珀警示，含高风险）
- `modal-on-dark.png` — 暗色开启态
- `main-off.png` — 主会话 Composer 快捷开关（关）
- `main-on.png` — 主会话 Composer 快捷开关（开，与面板同步）
- `main-off-again.png` — 关闭后恢复

## 说明与边界

- 总开关只覆盖主会话 / 后台 Agent 会话的工具权限请求，不覆盖 worker dispatch、发布门禁等其它审批。
- 开启时高风险请求也自动放行（用户授权语义，UI 有明确警示）；审计链记录 `auto_allow_all on/off` 与 `resolved(auto_allow)`。
- 真实入口验证期间向用户权限审计链追加了 5 条记录（seq 540–543 等：on / resolved / requested(旧 host) / off），并自动放行了当时等待中的只读 `ls` 请求；总开关已恢复关闭。
