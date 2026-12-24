# v2.17.0 工作台作业证据（2026-12-25）

- 工作台：本机 Agent Office 2.16.0 基线 → 功能测试修复（「查看改动」失败提示中文化 + 命令面板「清除最近使用命令」）→ 同步部署 2.17.0；开发主会话 `ags-6aca9e97759b`；任务单 `docs/workbench/tasks/v2.17.0/`；分支 `feature/v2.17.0-diff-error-palette-clear`（从 `dev` v2.16.0 `c791681` 切出），主线程复测后 2 个任务 `accept`（`mergedToBase=true`），发布时 `--no-ff` 合入 `dev`（`540345b`）。
- 任务（Claude Code Worker，2 个任务并行）：
  - T2170-1 前端 `WorktreeDiffDrawer.tsx`：`.catch` 里 `errorMessage(err)` → `codeRunErrorMessage(err)`（`codeRunErrors.ts` 既有映射：`worktree_missing` → 「工作区已不存在，无法执行 Git 操作」）；`WorktreeDiffDrawer.test.tsx` 新增 `worktree_missing` 中文映射用例（2 文件 +29 -2）：`disp-a09224d45b1b` → `514c760`。
  - T2170-2 前端 `recentCommands.ts` 新增 `clearRecentCommandIds()`（移除 `localStorage['agent-office.palette.recent.v1']`）；`App.tsx` `baseCommandActions` 追加「清除最近使用命令」（id `clear-recent-commands`，keywords clear/recent/history/palette/清除/清空/最近使用）；`recentCommands.test.ts` / `CommandPalette.test.tsx` 覆盖（4 文件 +94 -1）：`disp-e8444aed3914` → `0d1120c`。
- 独立复验（提交 `c5e71d9` 干净 worktree）：`python3 -m unittest discover -s tests` 1228 项 OK（482.045s）；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1637 项 Vitest、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.17.0)` **3/3 轮**一次通过（00:00–00:39 约 39 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1228 项 OK 484.280s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1228 项 OK 476.088s / 478.210s / 475.646s + 45/45 浏览器自检页 31.0s / 31.4s / 31.1s；S7 无密钥样式字符串；S8 health version=2.17.0 bootId=09c3f769；S9 通过）。
- 部署（2026-12-25）：`--no-ff` 合入 `dev`（`540345b`）；`scripts/sync-local.sh` 同步 2.17.0 到安装副本；重启 bridge（pid 54786）/ serve（pid 54793）；`/health` `version=2.17.0 bootId=6be22831a4c73048`，根页面 200。
- 真实入口走查（部署后，`wt/func/verify_2170.cjs`）：
  - 失败探针卡片（`cr-7e5512f4ea`，worktree 已释放）→「查看改动」→ 抽屉「加载改动失败：工作区已不存在，无法执行 Git 操作（worktree_missing (409)：worktree is missing） 重试」（`friendly_error=true`；修复前为原始英文 `worktree_missing (409)：worktree is missing`）；该 409 响应的资源错误是浏览器对 GET /code/runs/<id>/diff 失败请求的常规控制台记录（预期）。
  - 命令面板：先执行「生态中心」→ `localStorage['agent-office.palette.recent.v1']` = `["view-ecosystem"]`、面板出现「最近使用」分组 → 输入「清除最近使用」→ 结果含标题匹配的运行 `T2170-2 …` 与 operation「清除最近使用命令」→ 点击该命令 → recent 键为 `null` → 重开面板不再出现「最近使用」分组（`groups_after_clear_has_recent=false`）；`version_2_17_0=true`。
  - 观察（未改）：查询同时命中运行标题与命令时，运行结果仍排在命令之前（`groupCommandItems` 按 `buildCommandItems` 顺序：运行在前、操作在后）。
- 发布证据：`docs/ACCEPTANCE.md` §2.17.0、`docs/GLOBAL_CHECK.md` §2.17.0；机器可读摘要 `workers.json`（脱敏）。
