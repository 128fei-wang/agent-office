# 晨报 · 2026-12-25（无人值守：2026-12-24 18:20 → 2026-12-25 约 03:05）

> 用户指示（2026-12-24 18:20）：「都清理了，今晚继续打磨十个小时的功能测试，github更新发布产品新的说明。」
> 本轮：全量清理 → GitHub 产品说明更新 → 夜间连续功能测试 + 即时修复 + 发布（**v2.13.2 → v2.19.0，8 个版本**，每版独立复验 + 3 轮 release-gate PASS + 同步部署 + 真实入口走查 + 证据/tag）。

## 1. 启动前清理（18:20）

- 停 bridge/serve → 备份 `~/.agent-office/code-workspaces.json`（`wt/code-workspaces.backup-20261224-1820.json`）与分支清单（`wt/ao-branches-archive-20261224-1820.txt`）。
- 删除 72 个历史 `wt/` feature worktree + 32 个已注册 code worktree + 4 个未注册目录；删除 83 个剩余 `ao/cr-*` 分支；更新 state（`worktreeState=released`、`branchCleanupState=deleted`）。
- 重启部署版（2.13.1）。当前：`~/.agent-office/code/worktrees` **0 个目录**；`git worktree list` **5**（主 + 4 个旧的顶层 worktree：codex-board / codex-editor / goal-dag / mobile）；`ao/cr-*` 分支剩 **9**（全部未合入，按设计保留）。

## 2. GitHub 产品说明更新

- `README.md` / `README.en.md`：版本徽章 → **2.19.0**；「近期更新（v1.93 → v2.19.0）」/「Recent updates」段落（工作树看板与清理 v2、Diff/提示/默认基准等 v2.14–v2.19 亮点）；此前 18:2x 已更新到 2.13.1 的段落随后续版本继续追加。
- `docs/RELEASE_NOTES_v2.18.0.md`（汇总 v2.13.1 → v2.18.0）、`docs/RELEASE_NOTES_v2.19.0.md`（v2.18.0 → v2.19.0）；`docs/RELEASE_NOTES_v2.13.1.md` 保留。
- 推送：`dev` 全部提交 + 所有 tag（`v2.13.0` … `v2.19.0` 均在 origin；`git ls-remote --tags origin` 已核对）。`gh release create` / repo 描述仍受 GitHub token 权限限制（403），以 README + tag + release-notes 文档代替。

## 3. 夜间发布（8 个版本，全部 release-gate 3/3 PASS）

| 版本 | 主题 | 发现 → 修复 | 独立复验 | gate |
|---|---|---|---|---|
| v2.13.2 | 清理预演准确计数 + 预览空态 | 全量清理后预览仍「可清理 167 个」、执行空跑 74s → `_has_local_work` 只算仍有目录/分支的 run（`alreadyClean`）+ 空态隐藏「确认清理」 | 1198 项 OK | 3/3 |
| v2.14.0 | 工作树看板显示全部工作树 + 清理预演 `plan` | 看板只显示 50/174 个 run（已完成 125 只见 2）；预览「可清理 5」执行全 0 → `limit: 200` + `total`/`hasMore` 截断提示；dryRun 只读模拟 `plan`（可释放/可删除/自动保留）+ `worktree_missing` 不再卡死分支清理 | 1219 项 OK；Vitest 131/1623 | 3/3 |
| v2.14.1 | 陈旧 worktree 登记自愈 | v2.14.0 真机：预览「删除 2 分支」实际只删 1（`cr-b4a57d0c77` 目录缺失但 Git 仍登记 prunable → `worktree_present` 保留）→ `release_run_worktree` 先 `git worktree remove`（失败回退 `git worktree prune`）再重新 inspect；`worktree_missing` 仅在仍登记时保留 | 1222 项 OK；131/1623 | 3/3 |
| v2.15.0 | Diff 行号槽修复 + 清理预演可释放体积 | 真机 diff 抽屉 4 位行号逐位竖排、行高 75px → 每文件 `--ao-diff-num-width` + nowrap；`plan.reclaimableBytes`（`_directory_size`）+ 预览「可释放 N 个工作树（约 X MB）」 | 1225 项 OK；131/1631 | 3/3 |
| v2.16.0 | 新建 code run 默认基准 = 仓库当前 HEAD | `POST /code/runs` 不带 baseBranch 时默认取工作区创建时快照 `workspace.base`（12/16 旧提交无 `web/`）→ setup `pnpm --dir web install` 失败且与 merge target 不一致 → 默认 `_resolve_base(repo, "HEAD")`；派 Worker placeholder 同步 | 1228 项 OK；131/1632 | 3/3 |
| v2.17.0 | 「查看改动」失败提示中文化 + 命令面板清除最近使用 | 失败卡片 diff 显示原始 `worktree_missing (409)：worktree is missing` → `codeRunErrorMessage`（工作区已不存在，无法执行 Git 操作）；已知限制补「清除最近使用命令」 | 1228 项 OK；131/1637 | 3/3 |
| v2.18.0 | 清理跟随工作区筛选 + 「未结束」文案 | 选工作区后清理仍扫全部运行 → `cleanup` 接受 `workspaceId`、预览前缀 `工作区「名称」：`、「进行中」→「未结束」；自查发现「预览打开时切筛选 → 旧预览 + 新筛选错配」→ T2180-3 `handleFilterChange` 重置清理状态 + `formatReclaimableBytes` 移至 `worktreeUtils.ts`（lint 0 error / 1 既有 warning） | 1236 项 OK；131/1643 | 3/3（第 1 次门禁因自查修复中止后重跑） |

| v2.19.0 | 清理预览「未结束」按状态细分 + 结果工作区前缀 | 「未结束 5 个」无细分 / 结果无工作区名 / 前缀双冒号 → `keptActiveByStatus` →「未结束 5 个：等待审批 5」；前缀 ` · `；结果带 `工作区「agent-office」 · ` | 1239 项 OK；131/1647 | 3/3 |

每版流程：任务单（`docs/workbench/tasks/<ver>/`）→ Claude Code Worker 并行实现（只改白名单文件）→ 主线程复验/accept → 干净 worktree 全量 `unittest` + `check-web.sh` → 3 轮 `release-gate`（S1–S9）→ `--no-ff` 合入 dev → build + `sync-local.sh` → 重启 → 真实入口走查（`wt/func/verify_2140/2150/2160/2170/2180.cjs`）→ 证据 + tag + push。

## 4. 真实入口走查证据（部署版 v2.19.0）

- `verify_2140.cjs`（v2.14.x）：看板摘要「178 个工作树 · 5 个待验收」、178 张卡片；清理预览「可释放 0 个工作树、删除 2 个分支；另有 6 个…（进行中 5 个…）」→ 执行 1.8s →「删除分支 2 个，保留分支 6 个；错误 0 个」→ 再预览空态（无「确认清理」，按钮「关闭」）；`ao/cr-b4a57d0c77` 已删。
- `verify_2150.cjs`（v2.15.0）：diff 抽屉行号 `maxHeight 19px`（修复前 75px）、`--ao-diff-num-width: 4.2ch`、177 行 / 142 个 4 位行号；探针 run（`autoReleasePolicy: retain`）→ 预览「可释放 1 个工作树（约 28.1 MB）、删除 1 个分支…」→ 执行 1.8s →「已释放 1 个工作树（原本已释放 8）…」。
- `verify_2160.cjs` + API（v2.16.0）：`POST /code/runs` 不带 baseBranch → `cr-61a06e7b4e` `baseCommit 4becaf46…`（= dev HEAD `4becaf4`）、`setupStatus: succeeded`、worktree 有 `web/`；派 Worker placeholder「留空使用仓库当前分支，如 dev」；清理探针预览「可释放 1 个工作树（约 172 MB）、删除 2 个分支…」→ 执行 2.3s →「已释放 1 个工作树（原本已释放 10）…删除分支 2 个，保留分支 9 个」。
- `verify_2170.cjs`（v2.17.0）：失败卡片 diff →「加载改动失败：工作区已不存在，无法执行 Git 操作（worktree_missing (409)：worktree is missing） 重试」；命令面板执行「清除最近使用命令」→ recent 键 `null` → 重开无「最近使用」分组。
- `verify_2180.cjs`（v2.18.0）：选 `demo-clean` → 预览「工作区「demo-clean」：扫描 6 个运行：没有可释放的工作树或可删除的分支（2 个含未提交/未合入改动会自动保留；未结束 0 个、保留期内 0 个会跳过）。 关闭」；预览打开时切换筛选 → 面板消失；全部工作区预览「扫描 190 个运行：可释放 0 个工作树、删除 3 个分支；另有 11 个…（未结束 5 个…）」；API 执行 `branchesDeleted 3, branchesRetained 11, errors 0`；`dryRun {workspaceId: ws-a772c2a3dd}` → `scanned 6, eligible 2, alreadyClean 4`。
- `verify_2190.cjs` + agent-office 筛选执行（v2.19.0）：全部工作区预览「扫描 192 个运行：可释放 1 个工作树（约 172 MB）、删除 1 个分支；另有 12 个…（未结束 5 个：等待审批 5、保留期内 0 个会跳过）」；`demo-clean` 预览「工作区「demo-clean」 · 扫描 6 个运行…（未结束 0 个…）」；`agent-office` 筛选执行 2.3s →「工作区「agent-office」 · 已释放 1 个工作树（原本已释放 9），保留 0 个；删除分支 1 个，保留分支 9 个；错误 0 个」；API `keptActiveByStatus {waiting_approval: 5}`（ws 筛选 4）。
- **最终全量回归 `final_sweep.sh`（部署 v2.18.0 `final-sweep-2180.log` 与 v2.19.0 `final-sweep-2190.log` 各跑一次，均全绿）**：`full_walk` 17/17 步；`deep_probe` 1/2；`verify_240 … verify_2120`；`explore_flows`、`dark_walk`、`perf_measure`、`ux_audit`（13 界面 0 未命名 / 0 溢出）；`verify_220`；`verify_230_reconnect`（杀 bridge →「离线 · 正在重连…」、无英文错误 → 重启自动恢复，`after_restart_connected=true`）；所有探针控制台错误 0。重连测试后已重启 bridge（`/health` 2.19.0 bootId `4cc0e7415fc906ff`，根页面 200）。

## 5. 已知限制 / 尚未完成

- 清理按工作区筛选依赖 `run.workspaceId` 精确匹配（无 workspaceId 的旧 run 只在全部工作区范围扫到）；`keptActiveByStatus` 的未知状态 key 原样显示；工作区名解析找不到时回退 id。
- `reclaimableBytes` 只统计 `worktree == "release"` 的目录；`_directory_size` 逐文件遍历无上限；worker worktree 完成后默认自动释放（auto-release），体积提示主要在 `autoReleasePolicy=retain` / 释放失败 / 旧 run 时出现。
- 预览「未结束」已细分（`未结束 5 个：等待审批 5`，v2.19.0）；结果文案已带工作区前缀（v2.19.0）。
- 命令面板查询同时命中运行标题与命令时，运行结果仍排在命令之前（未调整排序）。
- 「查看改动」失败提示保留英文诊断括号（`（worktree_missing (409)：worktree is missing）`）。
- `workspace.base` 字段仍保留旧快照值（不再用于默认基准，未迁移）；`MainSessionView` 仍有 1 条既有 eslint warning（0 error）。
- 早期原型定位不变：本地优先；公网访问依赖隧道（cloudflared / localhost.run）；未在第二台机器做外部 Agent 端到端实测。
- `gh release create` / repo 描述因 token 权限 403 未能设置（README/tag/release notes 已推送）。

## 6. 如何复验

```bash
cd /Users/hashmai/Desktop/claude-work/agent-office
python3 -m unittest discover -s tests          # 1239 项
bash scripts/check-web.sh                          # 131 文件 / 1647 项 Vitest + 20 套真实 bridge E2E
ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh
# 部署版探针（需 127.0.0.1:8787/5173 运行）
cd /Users/hashmai/Desktop/claude-work/wt/func && bash final_sweep.sh
```

## 7. 建议的下一步（可选）

1. 公网外部 Agent 第二台机器端到端实测（手机热点 / 另一台电脑）：真实 `join → 派任务 → 回传`。
2. 命令面板查询同时命中运行与命令时，考虑让精确/前缀匹配的命令排在运行之前（当前运行优先，需选第二项）。
3. 清理：保留分支原因在预览中也做细分（当前统一显示「含未提交/未合入改动会自动保留」）；`_directory_size` 可加遍历上限。
4. `~/.agent-office` 旧数据迁移：`workspace.base` 旧快照可清理；`MainSessionView` 既有 eslint warning 可顺手修复。
5. 稳定公网入口：配置自有 cloudflared named tunnel / 反向代理替代 localhost.run 回退。
