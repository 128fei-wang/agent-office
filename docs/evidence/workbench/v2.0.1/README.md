# v2.0.1 工作台作业证据（2026-12-23）

- 工作台：本机 Agent Office 2.0.0 基线 → 修复 v2.0.1（功能测试即时修复：公网入口备用隧道 + 命令面板视图导航）→ 同步部署 2.0.1；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.0.1/`；分支 `fix/v2.0.1-tunnel-palette`（从 `dev` `f206787` 切出），主线程复测后 `accept`（`mergedToBase=true`）。
- 来源：2026-12-23 晚 v2.0.0 部署后的全量功能走查（`wt/func/full_walk.cjs` 17 步 + 深挖探测 `deep_probe*.cjs` + 真实点击「开启公网入口」），发现两个 P1 问题并当天修复（见 `docs/DOGFOOD_LOG.md`）。
- 任务（Claude Code Worker）：
  - F1 公网隧道备用 provider（`tunnel.py` + `tests/test_tunnel.py` 31 项，+551 -80）：`disp-90eccbd3da0e` → `cr-36c039702e` → `1c3c879`。
  - F2 命令面板视图导航（`navigationCommands.ts` + `.test.ts`、`App.tsx`、`CommandPalette.tsx`/测试，+241 -3）：`disp-b2a5d100e8aa` → `cr-0c6ef95a4c` → `a261aa7`。
- 独立复验（提交 `0215721` 干净 worktree）：`python3 -m unittest discover -s tests` 1152 项 OK（475.9s）；`bash scripts/check-web.sh` 全绿（125 测试文件 / 1432 项 Vitest、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.0.1)` 3/3 轮（约 34 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1152 项 OK 472.052s（skipped 1）；S2 隔离 bridge 3/3 页面 1.2s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1152 项 OK 456.988s / 455.240s / 460.043s（均 skipped 1）+ 45/45 浏览器自检页 30.4s / 29.5s / 29.7s；S7 无密钥样式字符串；S8 health version=2.0.1 bootId=33be3b16；S9 通过）。
- 部署（2026-12-23）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 2.0.1；重启 bridge（pid 77649）/ serve（pid 77652）；`/health` `ok=true version=2.0.1 bootId=b614e639359b36db`，根页面 200。真实入口验证（无头浏览器 `wt/func/verify_201.cjs`）：
  - 页面显示 v2.0.1；⌘K 输入「工作树」→ 列表出现「导航 工作树」→ 回车 → 打开工作树看板。
  - 点「开启公网入口」：cloudflared 返回 429 快速失败 → 自动回退 localhost.run，19 秒内显示「公网入口：已开启 https://f87f03b674feb5.app.lhr.life」；从公网 fetch `https://f87f03b674feb5.app.lhr.life/.well-known/agent-card.json` → 200 `Agent Office External Agent`（url 含 `/a2a?key=`）；公网 `POST /a2a` 无 key → 401；点「关闭公网入口」→ 未开启且无残留 ssh/cloudflared 进程；全程零控制台/页面错误（截图 `wt/func/out/v201-*.png`）。
- 发布证据：`docs/ACCEPTANCE.md` §2.0.1、`docs/GLOBAL_CHECK.md` §2.0.1、`docs/DOGFOOD_LOG.md`；机器可读摘要 `workers.json`（脱敏：无 token/密钥/邀请码/隧道 URL）。
