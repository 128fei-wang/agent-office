# v2.24.0 工作台作业与验收证据（2026-12-28）

**主题**：信任阶梯 + 推演 —— 「星辰记录过去，而我推演未来」。
自动允许从单个开关升级为**可调、可见、可收回、可推演**的信任阶梯：三档（关闭 / 仅低·中风险 / 全部含高风险）、限时信任（不限时 / 30 分钟 / 1 小时，倒计时，到期自动恢复逐项确认）、开启前的推演卡片（基于过去 7 天审计）与结束后的信任回执（推演 vs 实际）。

## 实现摘要

- **设置 v2**：`~/.agent-office/agent-permissions-settings.json`（0600）`{"version":2,"autoAllowAll":false,"autoAllowHighRisk":true,"trustUntil":null,"lastReceipt":null}`；字段容错回退；专用文件缺失时兼容读取旧内嵌 `settings.autoAllowAll`；兼容 v2.23.0 的 version 1 文件（默认关闭、全部档）。
- **Store**：`PermissionStore.get_settings(now)` / `auto_allow_policy(now)` / `auto_allow_all(now)` / `set_auto_allow_all(enabled, actor, allow_high_risk, ttl_minutes, forecast, now)` / `expire_trust_if_due(now)` / `permission_forecast(session_id, window_days, now)`；到期结算写 `auto_allow_all off(reason=expired, actor=system)`；回执对照 `predictedRequests/predictedHighRisk` vs `actualAutoAllowed/actualHighRisk`。
- **API**：`GET /agent-sessions/permissions/settings`（先到期结算）；`GET /agent-sessions/permissions/forecast?sessionId=&windowDays=`；`POST /agent-sessions/permissions/settings` 扩展 `autoAllowHighRisk` / `ttlMinutes`（0..1440）/ `sessionId` / `windowDays`，严格校验 400 `invalid_settings`；开启时按策略清理等待中请求（安全档跳过高风险）。
- **Host**：`_auto_allow_policy()` 每次请求现读 `enabled && (allowHighRisk || risk != "high")`；安全档下高风险请求走既有规则/人工确认。
- **前端**：权限面板信任阶梯卡片（`permission-auto-allow-scope-all|safe`、`permission-auto-allow-ttl-none|30|60`、`permission-auto-allow-countdown`、`permission-forecast*`、`permission-trust-receipt`）；主会话 Composer 快捷开关 + `main-session-trust-mode` / `main-session-trust-countdown` / `main-session-trust-notice` / `main-session-trust-receipt`；自动应答兜底在安全档跳过高风险，且仅对 `waiting_permission` 会话生效。

## 工作台作业（workers.json）

| 任务 | 派发 | Worker | 合入 | 改动 |
|---|---|---|---|---|
| T2240-1 后端 | `disp-a1d35ff97838` / `run-4ca175fb387e` | Claude Code (`cr-5ebf6697a1`) | `3a23802` | 5 文件 +1591 -66（`agent_permissions.py`、`agent_chat_host.py`、`agent_chat.py`、2 个测试文件） |
| T2240-2 前端 | `disp-0baf8ea641c6` / `run-f9e5ddca6bea` | Claude Code (`cr-e6c2765ec3`) | `819c5ea` | 10 文件 +2128 -41（`api/types.ts`、`api/client.ts`、`MainSessionView`、`PermissionPolicyModal`、`permissionPanelsUtils`、CSS、测试） |

主线程：复测 accept；测试稳定性修复 `bf04022`（新增测试实时时钟跨秒断言）、`824512d`（`test_tunnel` 4 个 `url_timeout=10` fast-fail 上界 4.0→8.0s）；真实入口复验修复 `e18aee5`（自动应答兜底仅 `waiting_permission`）。

## 验证

- **独立复验（干净 worktree）**：`python3 -m unittest discover -s tests` 在 `9f77c42` 上 **1286 项 OK（704.665s）**（较 v2.23.0 +16）；`check.sh` OK；`check-web.sh` 在最终提交 `e18aee5` 上全绿：typecheck、**131 文件 / 1691 项 Vitest**（+20）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**（此前运行遇 Goal UI 时序竞态、黄金流程 teardown `ENOTEMPTY` 等环境型 flake）。
- **发布门禁（最终提交 `76dc9ca`）**：`RELEASE GATE: PASS (2.24.0)` **3/3 轮**，约 50.0 分钟；S2–S4 1286 项 OK 697.422s；S6 三轮 1286 项 OK 693.557 / 681.926 / 730.298s + 45/45 浏览器自检页 63.0 / 61.1 / 58.1s；S8 bootId=3f94f00c。此前尝试遇 `test_tunnel` fast-fail 负载时序 flake、新增测试跨秒断言、`test_session_ui` 临时占用 5174 与 S2 端口检测竞态，均已记录在 `docs/GLOBAL_CHECK.md`。
- **部署**：从干净 worktree `76dc9ca` 同步 2.24.0；`/health` `version=2.24.0`（bootId 依次 `fd45144860a08b6a` → 兜底修复后 `6e97e6fdb60d9576` → final_sweep 重连后 `d50849ea79f569f3`）。
- **真实部署 5173 只读走查**（保留用户当时已手动开启的自动允许状态，未改动设置文件）：设置 API `autoAllowAll=true, autoAllowHighRisk=true, trustUntil=null`（兼容读取 version 1 文件）；快捷开关 aria=true、「含高风险」；面板「已开启」+ 含高风险警示、5 个阶梯控件；推演卡片「按过去 7 天（本会话）N 次请求推演：开启后约自动放行 N 次，其中高风险 M 次；过去人工平均等待 X 秒」+ 置信度「高」；控制台错误 **0**。
- **完整状态切换**（临时 state 的真实 bridge + 同版安装构建产物，`wt/func/verify_v2240.cjs`）：默认关闭 → 开启全部 → 切安全档 → 30 分钟时限（倒计时 29:59、API remaining≈1798）→ 面板关闭后 Composer「仅低 / 中风险」+ 倒计时 29:58 → 快捷关闭（回执「推演 0 · 实际放行 0」，`reason=user`）→ 面板回执 → 1 分钟限时到期（首次 GET `trustExpired=true, remaining=0, reason=expired`，再次 GET `trustExpired=false` 回执持久化）→ 恢复默认；空样本推演文案正确；控制台错误 0。
- **回归**：`verify_2140…2200` 符合（`consoleErrors=0`）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、tNav=129ms、重连正常、全部探测 consoleErrors=0）。
- 日志：`wt/v2240-unittest.log`、`wt/v2240-checkweb4.log`、`wt/v2240-gate6.log`、`wt/v2240-sweep.log`。

## 真实入口复验发现并修复的缺陷

- 开启自动允许后，主会话视图会对**已退出旧会话**（如 `ags-bb27e0b14b3f`，`exited`）历史残留的未解决权限条目发起自动 `allow` → 宿主不在 → `POST …/permissions/<id>` 503（控制台噪音，探测 `consoleErrors` 0→1）。
- 修复 `e18aee5`：自动应答兜底仅在当前会话 `status === "waiting_permission"` 时触发；新增 1 项回归测试。修复后重新部署，只读走查与 final_sweep 控制台错误全为 0。

## 截图

- `live-main-on.png` / `live-modal-on.png` — 真实部署 5173（用户已开启总开关）的只读走查：Composer 含高风险徽标、面板信任阶梯 + 真实推演
- `modal-off.png` — 默认关闭：权限面板 + 空样本推演
- `modal-on-all.png` — 开启全部档（含高风险警示）
- `modal-on-safe.png` — 安全档（低/中风险，高风险仍需确认）
- `main-on-safe-timed.png` — Composer：仅低/中风险徽标 + 限时倒计时
- `main-off-receipt.png` / `modal-receipt.png` — 关闭后的信任回执（Composer 与面板）

## 说明与边界

- 只覆盖主会话 / 后台 Agent 会话的工具权限请求；推演是基于审计窗口的频次统计；限时最小 1 分钟；到期结算发生在下一次 settings 读取/写入（host 判定立即生效）。
- 并行会话冲突说明：另一会话在本仓库同时提交了 `b441c67`（v2.24.1 批次，改 VERSION/CHANGELOG 等）并留有未提交 `web/` 改动。v2.24.0 的最终文档与 tag 位于分支 `release/v2.24.0`（基于 `9cee2d5`，树为 2.24.0，不含 `b441c67`）；本地 `dev` 未推送。
- 真实入口验证期间未改动用户已开启的总开关与权限设置文件；临时 state 验证全部在 `/tmp/ao-v2240-state.*` 下完成并清理。
