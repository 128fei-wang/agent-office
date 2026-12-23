# v2.3.0 · 稳定好手感：离线/断线友好中文错误 + StatusBar 离线重连态 + A2A Card 基址跟随 https 隧道（任务单）

> 来源：2026-12-23 晚实测——① 在已部署页面打开时杀掉 bridge 再重启（`wt/func/reconnect_test.cjs`）：UI 自动恢复「已连接」正常，但断线期间状态栏与 Worker 面板显示英文原文 `Failed to fetch`（浏览器 TypeError 透传），不是给普通用户看的文案。② v2.2.0 走查开启公网入口后读公网 Agent Card：`url` 写死 `http://<隧道域>/a2a?key=...`（`/join` 脚本的 `__AO_JOIN_BASE__` 同理），https 隧道下 scheme 不对，cloudflared 301 会伤 POST。
> 分支 `feature/v2.3-offline-friendly-errors`（基线 `dev` v2.2.0）。T230-1 与 T230-3 白名单不重叠可并行；T230-2 依赖 T230-1 的 `format.ts` 导出，在 T230-1 合入后派工。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T230-1 | [T230-1_network_error_copy.md](T230-1_network_error_copy.md) | Claude | `web/src/utils/format.ts`(+test)、`web/src/api/client.ts`(+如有 test)、`components/mainsession/workerDetailUtils.ts`(+test)、`changesUtils.ts`(+test)、`components/workflows/workflowUtils.ts`(+test)、`components/bots/BotEditor.tsx`、`components/timeline/TimelinePanel.tsx` | 各自相关 Vitest + typecheck/lint/format + `check.sh` |
| T230-2 | [T230-2_statusbar_offline.md](T230-2_statusbar_offline.md) | Claude | `web/src/components/shell/StatusBar.tsx`、`StatusBar.test.tsx`、`shell.css` | `pnpm --dir web test --run src/components/shell` + typecheck/lint/format + `check.sh` |
| T230-3 | [T230-3_card_https_base.md](T230-3_card_https_base.md) | Claude | `external_agents.py`、`extension_runtime.py`（仅注入 public_base_getter）、`tests/test_external_*.py`（含新增） | `python3 -m unittest tests.test_external_a2a tests.test_external_agents tests.test_external_tunnel_routes tests.test_external_agents_routes` + `check.sh` |

Worker 不 commit/push；测试不联网；不碰真实 `~/.agent-office`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.3.0 / 部署 / 真实断线重连复测（`reconnect_test.cjs`，期望离线期间中文「离线 · 正在重连…」/「无法连接本机服务…」，恢复后自动回「已连接」）+ 公网入口复测（Card `url` 为 `https://...`）。
