# v1.96.0 工作台作业证据（2026-12-23）

- 工作台：本机 Agent Office 1.95.0 基线 → 开发 v1.96.0（外部 Agent 协作，插队版）→ 同步部署 1.96.0；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v1.96/`（README + T96-1..5）；分支 `feature/v1.96-external-agents`（从 `dev` `4eb2a99` 切出），主线程复跑验收后 `accept`（`mergedToBase=true`）。
- 任务：
  - T96-1 外部 Agent 后端核心（`external_agents.py` + `tests/test_external_agents.py`，25 项）：`disp-8f7766bc1afa` → `cr-b03a813195` → merge `d3c61d5`。
  - T96-2 连接器脚本（`external_agent_join.py` + `tests/test_external_agent_join.py`，13 项）：先派 Gemini `disp-596ee127d841`（模型 503 高负载重试，主线程 `stop`）；改派 Claude `disp-6da90694f72b` → `cr-eb1fa48ffa` → merge `698eadb`。
  - T96-3 管理路由 + Needs You 来源（`extension_runtime.py`、`needs_you.py`、`tests/test_external_agents_routes.py`，16 项）：`disp-f882de131cff` → `cr-0b67dc8450` → merge `1697e5b`。
  - T96-4 外部 Agent 面板前端（`components/external/*`，31 项 Vitest）：先派 Gemini `disp-4f74c3a8a20d`（写完 5 文件后 429 每日免费额度用尽，失败）；改派 Claude `disp-bcb4b8950ae1` → `cr-2fefbe0586` → merge `3ecf4b9`。
  - T96-5 接线 + 真实 E2E（10 文件 +1102 -20，含 `real-bridge-external-agent.mjs`）：`disp-57086ce55a7e` → `cr-78b33740bf`；Worker 在跑全量 check-web 时遇 API 网络错误（ENOTFOUND）退出，主线程在其 worktree 复跑 typecheck/lint/format、Vitest 116 文件/1280 项、build、新 E2E 通过后收口提交 `da4d081`。
- 独立复验（提交 `fc4c01a` 干净 worktree）：`python3 -m unittest discover -s tests` 1022 项 OK（685.9s）；`bash scripts/check-web.sh` 全绿（116 测试文件 / 1280 项 Vitest、mock E2E + 17 套真实 bridge E2E，含新增 `real-bridge-external-agent.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (1.96.0)` 3/3 轮（约 47 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1022 项 OK 612.386s；S2 隔离 bridge 3/3 页面 2.3s；S5 安装副本 3/3 页面 1.9s；S6 三轮 1022 项 OK 614.098s / 631.302s / 624.628s + 45/45 浏览器自检页 52.5s / 126.4s / 61.9s；S7 无密钥样式字符串；S8 health version=1.96.0 bootId=304f8858；S9 通过）。
- 部署（2026-12-23）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 1.96.0；重启 bridge（pid 40971）/ serve（pid 40974）；`/health` `ok=true version=1.96.0 bootId=08966ff42f8b68f9`，根页面 200，对外接入服务 `127.0.0.1:8790` 已监听（未知路径 404）。无头浏览器真实入口走查：顶栏按钮「添加外部 Agent」→ 模态「添加外部 Agent / 接入指令 / 已接入的外部 Agent / 派任务 / 任务与结果」→ 点「生成接入码」→ 指令 `curl -fsSL "http://192.168.10.4:8790/join/Z55ZZLGG" | python3 - --name "<朋友Agent>"`、等待接入 + 有效期 + 撤销；390px 无横向溢出、零控制台/页面错误（截图 `wt/ao-look-v196/`）。
- 发布证据：`docs/ACCEPTANCE.md` §1.96.0、`docs/GLOBAL_CHECK.md` §1.96.0、`docs/EXTERNAL_AGENT_GUEST.md`、`docs/DOGFOOD_LOG.md`；机器可读摘要 `workers.json`（脱敏：无 token/密钥/邀请码）。
