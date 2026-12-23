# v1.96 · 外部 Agent 协作（添加外部 Agent + 派活 + 结果回传）（任务单）

> 上游计划：[`docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md`](../../../DEVELOPMENT_PLAN_v4_INTEGRATED.md)（v1.96 插队版）；基线 `dev`（tag `v1.95.0`）；分支 `feature/v1.96-external-agents`。执行通道：**Claude + Gemini**（每波 2 路并行）。原 v1.96「批注 + 交付卡」分支 `feature/v1.96-review-delivery-card` 保留，顺延为 v1.97；Reviewer 返工顺延 v1.98；AI 同事顺延 v1.99。

## 用户流程（MVP）

工作台顶部「＋ 添加外部 Agent」→ 生成一次性接入码与一段可转发的话（含一行命令）→ 发给朋友的 Agent → 朋友的 Agent 运行 `curl -fsSL "<base>/join/<code>" | python3 - --name "<名字>"` → 接入并心跳 → 出现在「外部 Agent」列表（在线/离线）→ 我给它派任务 → 它在本机跑本地 Agent（claude / codex / gemini / 自定义命令）→ 结果回传，进入任务列表与 Needs You 收件箱 → 我查看后确认（ack）。

## 波次

| 波次 | Task | 文件 | 执行 | 依赖 | 说明 |
|---|---|---|---|---|---|
| W1 | T96-1 | [T96-1_external_agents_backend.md](T96-1_external_agents_backend.md) | Claude | 契约 | `external_agents.py`：邀请/接入/心跳/任务队列/结果 + 内置对外 HTTP 服务 + `GET /join/<code>` 下发连接器脚本 |
| W1 | T96-2 | [T96-2_external_agent_connector.md](T96-2_external_agent_connector.md) | Gemini | 契约 | 新建 `external_agent_join.py`（被 `/join/<code>` 下发的单文件连接器）+ `tests/test_external_agent_join.py` |
| W2 | T96-3 | [T96-3_external_agents_routes_needs_you.md](T96-3_external_agents_routes_needs_you.md) | Claude | T96-1 | `extension_runtime.py` 管理路由 `/extensions/external-agents/*` + `needs_you.py` 新增 `external_result` 来源 + 测试 |
| W2 | T96-4 | [T96-4_external_agents_panel_ui.md](T96-4_external_agents_panel_ui.md) | Gemini | 契约 | 新建 `components/external/ExternalAgentsPanel.tsx` / `externalAgentsUtils.ts` / `externalAgents.css` + 测试（只新建文件） |
| W3 | T96-5 | [T96-5_external_agents_wiring_e2e.md](T96-5_external_agents_wiring_e2e.md) | Claude | T96-1..4 | 顶部「添加外部 Agent」入口 + `client.ts`/`types.ts` + `App.tsx` + Needs You 跳转/标签 + `real-bridge-external-agent.mjs` + `check-web.sh` |

## 跨任务约定

- 存储：`<state>/external-agents.json`（0600 原子写、RLock、损坏备份），`{"version":1,"invites":[...],"agents":[...],"tasks":[...]}`。
- 对外服务：`ExternalAgentServer` 监听 `AO_EXTERNAL_AGENTS_HOST`（默认 `0.0.0.0`）:`AO_EXTERNAL_AGENTS_PORT`（默认 `8790`），只用标准库 `http.server`；只暴露 `/join/<code>`、`/api/claim`、`/api/heartbeat`、`/api/tasks`、`/api/tasks/<id>/claim`、`/api/tasks/<id>/result`；管理接口只走 bridge 的 `/extensions/external-agents/*`（浏览器会话鉴权）。`bridge.py` **0 行变化**。
- 邀请：一次性 8 位码（字母表 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`），30 分钟有效；接入后发 `ext-tok-` + 32 hex Bearer token（只展示一次，服务端存 sha256）。
- 任务：`{id, agentId, title, prompt(≤8000), status: queued|running|completed|failed, createdAt, claimedAt, completedAt, result:{ok, output(≤20000), exitCode, durationMs}, acknowledgedAt}`。
- 共享文件只由 T96-3（`extension_runtime.py`、`needs_you.py` 及对应测试）和 T96-5（`WorkspaceHeader.tsx`、`App.tsx`、`client.ts`、`types.ts`、`needsYouCenterUtils.ts`、`NeedsYouInbox` 如需、`check-web.sh` 及受影响测试）修改；T96-1 只改/建 `external_agents.py`、`tests/test_external_agents.py`；T96-2 只改/建 `external_agent_join.py`、`tests/test_external_agent_join.py`；T96-4 只新建文件。
- Worker 不 commit/push、不改白名单外文件；测试用临时 state 与临时端口（不得占用 8790 / 8787 / 5173 / 5174）；Gemini 任务请批量化工具调用。
- 测试约定：所有测试/连接器不得触碰真实 `~/.agent-office`；E2E 的对外端口由测试挑空闲端口并通过 `AO_EXTERNAL_AGENTS_PORT` 传给 bridge。

## 验收（T96-5 之后主线程执行）

- `python3 -m unittest discover -s tests`、`bash scripts/check-web.sh`（含新增 `real-bridge-external-agent.mjs`）、`bash scripts/check.sh`（bridge.py 21564 ≤ 21564）
- `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` 3/3 → 合并 `dev`、tag `v1.96.0`、`docs/evidence/workbench/v1.96.0/`、`DOGFOOD_LOG.md`、部署到本机安装副本（含 `AO_EXTERNAL_AGENTS_*` 默认值验证）。
- 文档：`docs/EXTERNAL_AGENT_GUEST.md`（使用说明：本机/局域网/Tailscale/隧道，安全边界），发布说明更新到 `CHANGELOG.md` / `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`。
