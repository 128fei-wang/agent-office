# v2.9.0 工作台作业证据（2026-12-24）

- 工作台：本机 Agent Office 2.8.0 基线 → 顺手延续 6（面板快捷键 `g n` / `g x`、协作时间线筛选记忆）→ 同步部署 2.9.0；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.9/`；分支 `feature/v2.9-chords-timeline`（从 `dev` v2.8.0 `9d77676` 切出），主线程复测后 `accept`（`mergedToBase=true`），发布时 `--no-ff` 合入 `dev`（`8ee1824`）。
- 任务（Claude Code Worker，2 个前端任务并行）：
  - T290-1 面板快捷键（`shell/shortcuts.ts` `PANEL_SHORTCUT_KEYS`/`matchPanelChord` + 「面板」分组、`App.tsx` chord else 分支接线，3 文件 +67 -2）：`disp-ea073c1282f3` → `cr-a56ff28d6f` → `badc039`。
  - T290-2 协作时间线筛选记忆（`timelineUtils.ts` 存储常量 + 4 纯函数、`TimelinePanel.tsx` 初值/open effect 恢复 + 写回 effect，4 文件 +357 -8）：`disp-e13bd4870843` → `cr-9db36b6b5e` → `56b0aaa`。
- 独立复验（提交 `ea04e9e` 干净 worktree）：`python3 -m unittest discover -s tests` 1162 项 OK（464.952s）；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1597 项 Vitest、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.9.0)` **3/3 轮**一次通过（04:50–05:28 约 38 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 458.007s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 456.289s / 454.011s / 455.819s + 45/45 浏览器自检页 30.7s / 29.5s / 29.3s；S7 无密钥样式字符串；S8 health version=2.9.0 bootId=1fafe643；S9 通过）。
- 部署（2026-12-24）：`--no-ff` 合入 `dev`（`8ee1824`）；`scripts/sync-local.sh` 同步 2.9.0 到安装副本；重启 bridge（pid 49795）/ serve（pid 49798）；`/health` `version=2.9.0 bootId=d3266ebf650089c6`，根页面 200。
- 真实入口走查（`wt/func/verify_290.cjs`，零控制台错误）：`g` 然后 `n` → `needsyou-modal` 可见，Esc 关闭；`g` 然后 `x` → 外部 Agent 弹层面板可见（`external-tunnel-status`），关闭正常；`g` 然后 `t` → 时间线点「失败」筛选 + 搜索 `zzz` → 存储 `{"filter":"failed","query":"zzz","agentFocus":""}` → 关闭 → 刷新 → 重开 → `timeline-filter-failed` `aria-pressed=true`、搜索框 `zzz`。
- 走查发现（已排入 v2.10.0）：⌘K 搜索「生态中心 / 协作时间线 / 工作流 / AI 同事 / 主机」各出现 2 条重复项（`buildNavigationCommands` 与 `App.tsx` `baseCommandActions` 旧条目重复）。
- 发布证据：`docs/ACCEPTANCE.md` §2.9.0、`docs/GLOBAL_CHECK.md` §2.9.0；机器可读摘要 `workers.json`（脱敏）。
