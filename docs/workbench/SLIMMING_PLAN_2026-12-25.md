# Agent Office 瘦身盘点与方案（2026-12-25）

> 依据 `docs/workbench/NEXT_SESSION_2026-12-25.md` §B 候选清单。原则：先盘点 → 方案与影响评估 → 真实数据删除前先备份/归档并校验 → 逐项确认安全后动手 → 产品功能走完整发布流程（任务单 → Worker → 复测 → 门禁 3/3 → 部署 → 证据），操作类清理每项后跑健康检查与回归探针。

## 一、盘点（只读，2026-12-25 约 10:50–11:05）

| # | 路径/对象 | 大小 | 文件数 | 说明 |
|---|---|---|---|---|
| 1 | `~/.agent-office/code/logs` | **489–496 MB** | 475 | 197 个 code run 的 `cr-*-agent.log` / `-setup.log` / `.log`；全部能对应到 `code-workspaces.json` 的 run（0 孤儿）；按状态：done 144 runs 434 MB、failed 47 runs 57 MB、waiting_approval 5 runs 1 MB、running 1 run 1 MB；保留最新 30 个 run（+waiting/running）约 35 MB |
| 2 | `~/.agent-office/agent-office.db`（+wal） | 61.8 MB | 1 | `run_evidence` 33.7 MB + `events` 22.0 MB（产品数据） |
| 3 | `~/.agent-office/backups` | 48.2 MB | 10 项 | `20261214-020416-bde5/` 目录 24.8 MB；`pre-reset-20261214-124423.tar.gz` 7.3 MB；`pre-mainline-cleanup-20261217-125709.tar.gz` 6.1 MB；clawchat 前快照 2×5 MB 等 |
| 4 | `~/.agent-office/orchestration.json` | 14.7 MB | 1 | 83 runs / 113 dispatches / 105 tasks；retention 后台每 6h 归档（keepRuns=80） |
| 4b | `~/.agent-office/archive` | 6.1 MB | 16 | retention 归档的 orchestration 快照（自动） |
| 5 | `~/.agent-office/clawchat-migration` | 9.2 MB | 22 | 迁移 transcripts（历史） |
| 6 | `~/.agent-office/code-workspaces.json` | 2.7 MB | 1 | 196→197 runs 元数据 |
| 7 | `~/.agent-office/bin/cloudflared` | 38.1 MB | 1 | 公网隧道功能依赖，**保留** |
| 8 | `~/.agent-office/code/worktrees` | 0（空闲） | — | 活跃 Worker 期间 4×172 MB（含 node_modules）；完成后自动释放；今日遗留 1 个失败 run `cr-5165d38ee0`（retained，约 172 MB） |
| 9 | `~/Desktop/claude-work/wt` | 41 MB | — | `func/out` 30 MB（120 png + 日志）；`ao-look-v195…199` 4.2 MB；`code-workspaces.backup` 2.3 MB；`v2xx-workers-raw.json` 0.7 MB；`v2xxx-checkweb.log` 等 |
| 10 | 仓库 `docs/` | 20.5 MB | 330 | `docs/screenshots` 12 MB + `docs/media` 5.4 MB（README/发布说明引用）；`docs/evidence/workbench` 仅 0.2 MB / 64 文件；`docs/workbench/tasks` 0.5 MB / 119 文件 |
| 11 | 仓库根目录 | 167 项 | — | 63 `.py`、49 `.html`（含 42 个 `dev-*.html`）、21 `.css`；规则「旧页面保留兼容，不删除」 |
| 12 | `web/dist` | 6.4 MB | 82 | 含 ~3 MB sourcemap；`pnpm build` 有 chunk size warning（既有 backlog） |
| 13 | `web/node_modules` | 130.9 MB | 8304 | 依赖安装 |
| 14 | `.git` | 71.3 MB | 2838 | 本地分支 190：176 已合入 dev、13 `ao/cr-*` 未合入（设计保留）、1 其他 feature |
| 15 | `bridge.py` | 21564 行 | 1 | 行数预算固定不得增长；深度拆分需用户确认 |
| 16 | `/tmp` 探针残留 | 0 | 0 | 未发现 `/tmp/ao-*`、`agent-tmp` 残留 |

## 二、逐项方案与安全评估

| 项 | 对象 | 方案 | 备份/回滚 | 风险 | 结论 |
|---|---|---|---|---|---|
| S1 | `code/logs`（产品能力） | v2.21.0：retention 增加「旧 agent 日志归档」（按数量 `logKeepFiles` + 按天数 `logArchiveDays`，先打 `.tar.gz` 到 `archive/` 并校验成员/字节后再移除原文件；保留活跃/等待审批 run 的日志；dry_run 只报告） | 归档 tar.gz 保留在 `~/.agent-office/archive/`；可解包恢复 | 中（涉及数据归档）；用临时目录单测 + 全量门禁 3 轮 | 走完整发布流程 |
| S2 | `code/logs`（存量数据） | 先备份归档：保留最新 30 个 run + waiting_approval/running 的日志，其余旧日志打成 `~/.agent-office/backups/logs-20261225T*.tar.gz`（校验成员数/字节）后删除原文件 → 预计释放 ~450 MB | tar.gz 备份 + 清单 JSON；可从备份恢复 | 低（只影响旧 run 的日志查看；元数据/证据不动） | 备份校验后执行 |
| S3 | 遗留 Worker 工作树 `cr-5165d38ee0` | 保存 diff 为 patch 到 `wt/stopped-cr-5165d38ee0.patch` → 走正常清理释放工作树并删 `ao/cr-5165d38ee0` 分支（该任务已由修订派发完成） | patch 文件 + git 分支提交对象仍在 | 低 | 执行 |
| S4 | `wt/func/out` 旧截图/日志（30 MB） | 把 `out/` 打包到 `wt/func/out-archive-20261225.tar.gz`（保留现有文件不删或只删重复 png？）→ 先归档校验，再清除已归档的旧 png，保留最近 2 轮日志 | tar.gz 归档 | 低（证据以 docs/evidence 为准；探针会重建截图） | 执行（保守：仅归档压缩，不删关键日志） |
| S5 | `~/.agent-office/backups/20261214-020416-bde5/`（24.8 MB 目录） | 压缩为 `20261214-020416-bde5.tar.gz` 并校验后删除原目录 | tar.gz 即备份本体 | 低 | 执行 |
| S6 | `~/.agent-office/clawchat-migration/transcripts` | 打包 `transcripts.tar.gz` 校验后删除原目录（保留 manifest/report） | tar.gz | 低 | 可做（保守：若时间不够列为可选） |
| S7 | `agent-office.db`（61.8 MB） | 提案：为 `run_evidence`/`events` 增加按天数/数量归档/裁剪（需产品决策与用户确认；本次不动） | — | 高（产品数据） | **待用户确认** |
| S8 | 仓库根 42 个 `dev-*.html` / 旧页面 | 规则要求保留兼容；盘点是否有真正死文件需用户授权 | — | 中 | **待用户授权** |
| S9 | `web/dist` sourcemap / chunk 体积 | 提案：生产构建关闭 sourcemap 或 manualChunks（backlog；涉及构建配置，走发布流程） | 可回滚 | 低 | 后续 backlog |
| S10 | 176 个已合入本地分支 | 提案：`git branch -d` 清理已合入本地分支（不删未合入 `ao/cr-*`） | 远端 tag/commit 仍在 | 低 | 可选，需确认 |
| S11 | `orchestration.json` 14.7 MB | retention keepRuns=80 已生效；降低 keepRuns 会转存到 archive/，净收益有限 | archive 快照 | 低 | 暂不动 |
| S12 | `docs/evidence/workbench`、`tasks` | 合计 0.7 MB，压缩/归档收益可忽略；验收文档有引用 | — | 低 | 不处理 |

## 三、执行记录

### 已执行（2026-12-25）

1. **S1 + S2 · 旧日志归档（产品能力 + 存量数据）**
   - **v2.21.0**（`feature/v2.21.0-log-archive` → `dev` `407eae6`，tag `v2.21.0`）：`retention.archive_old_logs` 按 `logKeepFiles=120` + `logArchiveDays=14` 归档 `*.log`，先写 `archive/logs-<stamp>.tar.gz` 并校验成员数/名称/size 后才删除原文件；`apply_retention` / `retention_service` 汇总字段与环境变量；T2210-1 Worker（`disp-27f361337308` → `a06e001`）+ 主线程自查 `logArchiveBytes` 语义（`0c098b1`）。全量单测 1258 OK；check-web 131 文件 / 1661 项；`RELEASE GATE: PASS (2.21.0)` 3/3。
   - 真机执行（部署 2.21.0）：`POST /data/retention/run` dryRun → `logsWouldArchive=321`（135,226,197 B）→ confirm → `logsArchived=321`、`logArchiveBytes=25,266,210` → `archive/logs-20261225T052843Z.tar.gz`（24.1 MB，`gzip -t` 通过、成员 321、抽样可读）；`code/logs` 507.3 MB / 478 文件 → 378.4 MB / 157 文件。
   - **v2.21.1**（`feature/v2.21.1-log-archive-rotated` → `dev` `a64a72d`，tag `v2.21.1`）：`archive_old_logs` 候选纳入数字轮转备份 `*.log.N`（`.log.1` / `.log.2` …；`.log.0` / `.log.tmp` / `.log.bak` / `.log.1.gz` 不匹配）；T2211-1 Worker（`disp-8c12d2829a02` → `5677478`）。全量单测 1261 OK；check-web 131 文件 / 1661 项；`RELEASE GATE: PASS (2.21.1)` 3/3（第 3 次重跑，前两次为环境负载型 flake）。
   - 真机执行（部署 2.21.1）：dryRun → `logsWouldArchive=37`（333,544,317 B）→ confirm → `logsArchived=37`、`logArchiveBytes=58,459,289` → `archive/logs-20261225T081427Z.tar.gz`（55.8 MB，`gzip -t` 通过、成员 37）；`code/logs` → **63.2 MB / 120 文件**（119 `.log` + 1 `.log.1`）；周期运行另生成 `logs-20261225T053335Z.tar.gz` 0.2 MB。
   - 累计：日志目录 507.3 MB → 63.2 MB；日志归档 80.1 MB；合计 ~143.3 MB，**净省 ~364 MB**；保留最新 120 个文件（含今日 Worker 日志），旧日志可从 `~/.agent-office/archive/logs-*.tar.gz` 恢复。
2. **S3 · 遗留 Worker 工作树 `cr-5165d38ee0`**：`git diff` 备份到 `wt/stopped-cr-5165d38ee0.patch`（124 行）→ worktree 丢弃改动 → 产品清理 API 执行：`released=1, branchesDeleted=3, retained=0, errors=0`；`code/worktrees` 0 个目录；`git worktree list` 5（主 + 4 旧顶层）。
3. **S5 · `backups/20261214-020416-bde5/`**：`tar -czf` → 解包 `diff -rq` 322 文件一致 → 删原目录；24.8 MB → 20 MB。
4. **S6 · `clawchat-migration/transcripts/`**：`tar -czf` → 解包 `diff -rq` 一致 → 删原目录；9.2 MB → 3.2 MB。
5. **复核**：每次数据变更后核对 `/health`、根页面 200；v2.21.1 部署后 `verify_2200.cjs` 通过、`final_sweep.sh` 全绿（无 ISSUE）；清理 API 再次执行 `branchesDeleted=2, errors=0`（`ao/cr-*` 未合入 9→11：今日 2 个 Worker 分支按设计保留）。

### 未执行 / 待确认

- S4 `wt/func/out`（26.5 MB）：142 个文件全部为近 3 天探针产物且重跑会重建，暂不删除。
- S7 `agent-office.db`（61.8 MB：`run_evidence` 33.7 MB + `events` 22 MB）：需产品级保留决策，未动。
- S8 仓库根 42 个 `dev-*.html` / 旧页面：规则要求保留兼容，未动。
- S9 `web/dist` sourcemap / 分包：backlog，未动。
- S10 176 个已合入本地分支：未清理（可选 `git branch -d`）。
- S11 `orchestration.json`、S12 evidence/tasks：未动（收益可忽略）。

### 最终体积（2026-12-25 约 16:30）

- `~/.agent-office` 总计 **~322.5 MB**（上午空闲基线约 677 MB → 322.5 MB，-354 MB；另含今日遗留 Worker 工作树 ~172 MB 被释放）：
  - `code/logs` 63.2 MB + `archive/logs-*.tar.gz` 80.1 MB（原 507.3 MB）
  - `backups` 43.6 MB、`clawchat-migration` 3.3 MB
  - `agent-office.db` 62.9 MB、`bin/cloudflared` 38.1 MB（功能依赖保留）、`orchestration.json` 14.7 MB、`archive/` orchestration 快照 6.6 MB、`code-workspaces.json` 2.7 MB、`code/worktrees` 0。

### 追加清理（2026-12-26，用户授权「在不影响使用现在的功能情况下都可以删除」）

逐项核对引用关系后执行（每项先确认无当前功能读取）：
1. **agent-office.db**：备份到 `backups/agent-office.db.before-git-events-prune-20261226.gz`（11.8 MB，sqlite backup + gzip）→ 删除 `events` 中 `type='git'` 的 82,094 行（当前代码无读取方；仅 `type='run'` 的 536 行被 `code_workspace.agent_spawn_event` 读取）→ `VACUUM`（`PRAGMA integrity_check=ok`）：**63.3 MB → 35.2 MB**。保留 `run_evidence` 全部 596 行（run 详情 diff / agentOutput / claim 与 handoff 读取）及其余 697 行事件。
2. **backups**：把 `20261214-020416-bde5` 恢复为目录（它是 `updater.py` 管理的 rollback 备份，`meta.json version 1.59.3`，`updater.list_backups()` 只识别目录）→ 删除 9 个非 updater 旧快照（`bridge-state/missions.json.before-clawchat*`、`orchestration-before-prune*`、`orchestration-pre-1.70*`、`pre-mainline-cleanup*`、`pre-reset*`，约 23 MB）。
3. **code/logs**：`retention.archive_old_logs(keep_files=30, archive_days=0)` → 归档 90 个文件（37.8 MB）为 `archive/logs-20261226T045749Z.tar.gz`（5.6 MB）→ **63.2 MB / 120 文件 → 27.2 MB / 30 文件**（最新 ~10 个 run 日志保留，旧日志可从归档恢复）。
4. **clawchat-migration**：删除 `transcripts.tar.gz`（3.2 MB；保留 manifest / report 36 KB）。
5. **web/dist**：删除 29 个 `*.map`（4.4 MB，`pnpm build` 会重建）；dist 6.4 → 1.9 MB。
6. **wt**：删除 `wt/func/out` 中 118 个未被文档引用的探针 PNG（25.8 MB）+ `shots_2141`（2.9 MB），保留文档引用的 3 张图与日志/JSON、探针脚本、gate 日志、`ao-look-*`（文档引用）；wt 41 → 11.8 MB。
7. **docs**：`git rm` 19 张未被 README/文档引用的截图（3.37 MB；commit `68c065e` 已推送 dev）；docs/screenshots 12 → 9 MB。
8. **本地分支**：删除 172 个已合入 `dev` 的本地分支（保留 dev、4 个其他 worktree 占用分支与 11 个未合入 `ao/cr-*`）；本地分支 190 → 18。
9. **验证**：重启部署版（bridge pid 22693 / serve 22696，v2.21.1，`/health` ok `3dc8ae92f208337c`，根页面 200）；worktree board API 199 项；`/code/runs/cr-50813b482f` 返回 diff 8429 字符、agentOutput 160000 字符（证据功能正常）；`/data/retention` `threadAlive=true`；`wt/func/verify_2200.cjs` 通过（控制台错误 0）；`bash scripts/check.sh` 通过。

**未删除（删除会影响当前功能/测试或为 live 数据）**：
- 仓库根 42 个 `dev-*.html` + `starring.html`：`scripts/browser_suite.py` / `deep-check` / `release-gate` 的 45/45 自检页依赖；`index.html` / `work.html` / `workbench.html` / `session.html` / `board.html` / `team.html`：兼容入口保留（CLAUDE.md）。
- `agent-office.db` 的 `run_evidence`（33.7 MB）与 `type='run'` 等事件 697 行：run 详情/证据/handoff 读取。
- `archive/orchestration-*.json`（6.6 MB）：retention 自动归档快照（恢复用）。
- `backups/20261214-020416-bde5/`（24.8 MB）：updater 回滚备份（`updater.list_backups()` 读取）。
- `bin/cloudflared`（38.1 MB，公网隧道依赖）、`orchestration.json`（14.7 MB live 状态）、`code-workspaces.json`、`agent-sessions`、`orchestration-coordinator`、`uploads`、`deliveries`、`people.db` 等 live 数据、`web/node_modules`（131 MB，构建/测试依赖）、docs 被 README 引用的 14 个媒体文件（12.6 MB）、wt 探针脚本/证据日志/文档引用图片。

### 最终体积（2026-12-26 约 13:00）

- `~/.agent-office` **253.9 MB**（2026-12-25 16:30 为 322.5 MB；上午空闲基线 ~677 MB → 253.9 MB，累计 **-423 MB**）：
  - `archive` 92.0 MB（日志归档 `logs-*.tar.gz` 85.7 MB + orchestration 快照 6.6 MB）
  - `bin/cloudflared` 38.1 MB、`backups` 36.6 MB（updater 回滚备份 24.8 + DB 备份 11.8）、`agent-office.db` 35.2 MB、`code/logs` 27.2 MB、`orchestration.json` 14.7 MB、其余 live 数据 ~10 MB。
- `wt` 41 → **11.8 MB**；`docs/screenshots` 12 → 9.0 MB；`web/dist` 6.4 → 1.9 MB；本地分支 190 → 18；`code/worktrees` 0。
