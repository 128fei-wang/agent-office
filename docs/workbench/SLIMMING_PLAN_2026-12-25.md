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

（执行后回填：每项的命令、前后大小、校验、测试/门禁结果。）
