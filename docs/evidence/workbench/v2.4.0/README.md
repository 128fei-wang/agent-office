# v2.4.0 工作台作业证据（2026-12-24）

- 工作台：本机 Agent Office 2.3.0 基线 → 顺手延续（命令面板「最近使用」MRU、工作树看板筛选记忆、Needs You 类型筛选记忆）→ 同步部署 2.4.0；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.4/`；分支 `feature/v2.4-sticky-preferences`（从 `dev` v2.3.0 `1d249a3` 切出），主线程复测后 `accept`（`mergedToBase=true`），发布时 `--no-ff` 合入 `dev`（`8736621`）。
- 任务（Claude Code Worker，3 个前端任务并行）：
  - T240-1 命令面板最近使用（`recentCommands.ts` 新增 + `CommandPalette.tsx`，4 文件 +571 -4）：`disp-3112f807ec25` → `cr-49f8b7c9bb` → `4011d5f`。
  - T240-2 工作树筛选记忆（`worktreeUtils.ts` 存储读写 + `WorktreeBoard.tsx` 初值/写回，4 文件 +321 -3）：`disp-8e902cca8cf2` → `cr-3f0fef896e` → `e46164f`。
  - T240-3 Needs You 类型筛选记忆（`needsYouCenterUtils.ts` + `NeedsYouInbox.tsx`，4 文件 +253 -5）：`disp-b25dc746000f` → `cr-381bbef12d` → `5d74310`。
- 独立复验（提交 `1308b38` 干净 worktree）：`python3 -m unittest discover -s tests` 1162 项 OK（465.435s）；`bash scripts/check-web.sh` 全绿（129 测试文件 / 1521 项 Vitest、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.4.0)` 3/3 轮（23:50–00:24 约 34 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 457.662s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 456.223s / 455.085s / 457.452s + 45/45 浏览器自检页 144.8s / 29.5s / 29.6s；S7 无密钥样式字符串；S8 health version=2.4.0 bootId=0759cb8f；S9 通过）。
- 部署（2026-12-24）：`--no-ff` 合入 `dev`（`8736621`）；`scripts/sync-local.sh` 同步 2.4.0 到安装副本；重启 bridge（pid 87491）/ serve（pid 87494）；`/health` `version=2.4.0 bootId=a02277fcbe9f112b`，根页面 200。
- 真实入口走查（`wt/func/verify_240.cjs`）：页面 2.4.0；工作树「待验收」+ 搜索 `agent` →「显示 1 / 50 个」，存储 `{"status":"review","query":"agent"}`，刷新后工作树看板恢复且 chip `aria-pressed=true`、搜索值 `agent`、计数「显示 1 / 50 个」，清除后存储 `{"status":"all","query":""}`；Needs You 选「返工升级」存储 `"rework_exhausted"`，刷新后 chip `aria-pressed=true` + 空态可见，点「全部」存储 `"all"`；零控制台错误。
- 走查发现 2 处缺陷（如实记录，已排入 v2.5.0 T250-2）：① ⌘K 执行命令后 `localStorage['agent-office.palette.recent.v1']` 仍为 null、再开面板无「最近使用」分组——`executeItem` 把 `saveRecentCommandIds` 放进 `setRecentIds` updater，真实父组件 `onClose()` 立即卸载面板导致 updater 不执行（组件单测未卸载故通过）；② `g w` 打开工作树看板点「关闭」后刷新又弹回看板（bots/timeline/workflows/ecosystem 同理）——关闭处理器只 `setXxxOpen(false)` 未更新 `saveViewPreference`，与推导出的 `workspaceView='main'` 不一致。
- 发布证据：`docs/ACCEPTANCE.md` §2.4.0、`docs/GLOBAL_CHECK.md` §2.4.0；机器可读摘要 `workers.json`（脱敏）。
