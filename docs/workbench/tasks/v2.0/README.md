# v2.0.0 · 外部 Agent 协作 v2：一键公网入口（cloudflared）+ A2A 兼容端点（任务单）

> 上游：v1.96 外部 Agent 协作（直连版）；分支 `feature/v2.0-external-agent-v2`（基线 `dev` `a86816e`，v1.99.0）；执行通道 Claude 为主（Gemini 免费额度不稳，失败即改派 Claude 同任务单）。

## 目标（用户流程）

1. 工作台「添加外部 Agent」面板新增**公网入口**：点「开启公网入口」→ 后端调用 `cloudflared tunnel --url http://127.0.0.1:<对外端口>`（缺二进制时自动下载到 `<state>/bin/cloudflared`）→ 得到 `https://xxx.trycloudflare.com` → 面板显示已开启 + URL，并可一键「复制指令」；点「关闭公网入口」停止。开启后生成的接入指令自动使用公网 URL（朋友无需同一网络/Tailscale）。
2. 对外端口同时成为 **A2A 兼容端点**：`GET /.well-known/agent-card.json` 返回 Agent Card（url 带一次性 key）；`POST /a2a?key=<a2aKey>` JSON-RPC 2.0 支持 `message/send`（派任务给已接入外部 Agent，返回 A2A Task）与 `tasks/get`（查询状态与 artifacts 文本结果）。key 由后端生成持久化，面板展示卡片地址/端点，可复制。

## 波次

| 波次 | Task | 文件 | 执行 | 依赖 | 说明 |
|---|---|---|---|---|---|
| W1 | T200-1 | [T200-1_tunnel_manager.md](T200-1_tunnel_manager.md) | Claude | 契约 | 新建 `tunnel.py`（cloudflared quick tunnel 生命周期 + 自动下载）+ `tests/test_tunnel.py` |
| W1 | T200-2 | [T200-2_a2a_endpoints.md](T200-2_a2a_endpoints.md) | Claude | 契约 | 改 `external_agents.py`（`a2aKey`、`get_task`、`.well-known/agent-card.json`、`POST /a2a` JSON-RPC）+ 新建 `tests/test_external_a2a.py` |
| W2 | T200-3 | [T200-3_runtime_tunnel_routes.md](T200-3_runtime_tunnel_routes.md) | Claude | T200-1/2 | 改 `extension_runtime.py`：构造 TunnelManager、`POST /extensions/external-agents/tunnel/start|stop`、status 增加 tunnel/a2a（tunnel 运行时 baseUrl 优先隧道 URL）+ 新建 `tests/test_external_tunnel_routes.py` |
| W2 | T200-4 | [T200-4_panel_tunnel_a2a_ui.md](T200-4_panel_tunnel_a2a_ui.md) | Claude | 契约 | 改 `components/external/*`、`App.tsx`、`api/client.ts`、`api/types.ts` + 测试：公网入口卡片、A2A 卡片/端点复制、status 新字段 |
| W3 | T200-5 | [T200-5_external_agent_v2_e2e.md](T200-5_external_agent_v2_e2e.md) | Claude | T200-1..4 | 扩 `web/tests/e2e/real-bridge-external-agent.mjs`：假 cloudflared 启停 UI、A2A card/message/send→tasks/get 全链路 |

## 跨任务约定

- 对外服务仍是 `external_agents.py` 的 `ExternalAgentServer`（`AO_EXTERNAL_AGENTS_HOST` 默认 `0.0.0.0`、`AO_EXTERNAL_AGENTS_PORT` 默认 8790）；管理接口仍只走 bridge `/extensions/external-agents/*`（浏览器会话鉴权）。**`bridge.py` 0 行变化**（保持 21564 行）。
- 环境变量：`AGENT_OFFICE_CLOUDFLARED_BIN`（指定 cloudflared 路径，测试用假脚本）、`AGENT_OFFICE_TUNNEL_NO_DOWNLOAD=1`（禁止自动下载，测试用）、`AGENT_OFFICE_TUNNEL_URL_TIMEOUT`（默认 25 秒）。
- 共享文件只由对应任务修改：T200-1（`tunnel.py`+测试）；T200-2（`external_agents.py`+`tests/test_external_a2a.py`）；T200-3（`extension_runtime.py`+`tests/test_external_tunnel_routes.py`）；T200-4（前端文件 + client/types）；T200-5（E2E 文件 + check-web.sh 如需）。Worker 不 commit/push、不改白名单外文件；测试用临时 state/临时端口（端口 0 或空闲端口），不碰真实 `~/.agent-office`。
- `tests/test_external_agents.py` 现有用例必须继续通过（T200-2 可增补用例但放在新文件）。

## 验收（T200-5 之后主线程）

- `python3 -m unittest discover -s tests`、`bash scripts/check-web.sh`（含扩展后的 `real-bridge-external-agent.mjs`）、`bash scripts/check.sh`（bridge.py 21564 ≤ 21564）
- `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` 3/3 → 合并 `dev`、tag `v2.0.0`、`docs/evidence/workbench/v2.0.0/`、`docs/EXTERNAL_AGENT_GUEST.md` 更新（公网入口 + A2A 用法）、`CHANGELOG.md`/`docs/ACCEPTANCE.md`/`docs/GLOBAL_CHECK.md`、部署到本机安装副本 + 真实入口走查、`DOGFOOD_LOG.md`。
