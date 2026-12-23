# v2.8.0 工作台作业证据（2026-12-24）

- 工作台：本机 Agent Office 2.7.0 基线 → 可发现性（命令面板导航命令快捷键 hint、快捷键帮助「列表」分组）→ 同步部署 2.8.0；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.8/`；分支 `feature/v2.8-discoverability`（从 `dev` v2.7.0 `91955c1` 切出），主线程复测后 `accept`（`mergedToBase=true`），发布时 `--no-ff` 合入 `dev`（`f91104b`）。
- 任务（Claude Code Worker，2 个前端任务并行）：
  - T280-1 命令面板导航命令快捷键提示（`navigationCommands.ts` `currentHint` → `当前` 或 `g <key>`、`shortcuts-help` hint `?`，2 文件 +61 -37）：`disp-afa644f0126a` → `cr-0228110421` → `baa1471`。
  - T280-2 快捷键帮助「列表」分组（`shell/shortcuts.ts` `SHORTCUT_GROUPS` 新增 `列表` 组 J/K/Home/End，3 文件 +34 -3）：`disp-755b3f7b8164` → `cr-6eba07afb7` → `171e1e2`。
- 独立复验（提交 `cb227ee` 干净 worktree）：`python3 -m unittest discover -s tests` 1162 项 OK（465.026s）；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1585 项 Vitest、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.8.0)` **3/3 轮**一次通过（03:58–04:38 约 40 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 455.435s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 458.160s / 453.571s / 454.526s + 45/45 浏览器自检页 217.3s / 29.5s / 29.6s；S7 无密钥样式字符串；S8 health version=2.8.0 bootId=70601499；S9 通过）。
- 部署（2026-12-24）：`--no-ff` 合入 `dev`（`f91104b`）；`scripts/sync-local.sh` 同步 2.8.0 到安装副本；重启 bridge（pid 8499）/ serve（pid 8502）；`/health` `version=2.8.0 bootId=1e12704fb8482950`，根页面 200。
- 真实入口走查（`wt/func/verify_280.cjs`，零控制台错误）：页面 2.8.0；⌘K 搜「主会话」→ 项「主会话 当前」；「工作树」→「工作树 g w」；「快捷键」→「键盘快捷键 ?」；「生态中心」→「生态中心 g e」；按 `?` 打开帮助 → 分组 `["导航","列表","全局","输入"]`，「列表」组文本 `J 下一项（Needs You 收件箱 / 工作树看板） K 上一项（…） Home 第一项 End 最后一项`。
- 发布证据：`docs/ACCEPTANCE.md` §2.8.0、`docs/GLOBAL_CHECK.md` §2.8.0；机器可读摘要 `workers.json`（脱敏）。
