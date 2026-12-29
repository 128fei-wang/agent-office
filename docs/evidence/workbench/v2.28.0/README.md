# v2.28.0 工作台作业与验收证据（2026-12-29）

**主题**：治理三期 · 归档与趋势 —— 待验收/审批资源自动归档 + 治理历史曲线。

## 实现摘要

- **待验收/审批资源自动归档**：策略新增 `approvalLogArchiveDays`（默认 7，0..365，0=关闭）与 `approvalWorktreeArchiveDays`（默认 14，0..365，0=关闭），可经 env（`AO_RETENTION_APPROVAL_LOG_ARCHIVE_DAYS` / `AO_RETENTION_APPROVAL_WORKTREE_ARCHIVE_DAYS`）与留存策略设置覆盖。仅针对 `runs.status='waiting_approval'` 且 `started_at` 超期的运行：① 日志（`<worktree>-*`）→ `archive/logs-<stamp>.tar.gz`；② 工作树（仅限 `state_dir/code/worktrees/` realpath 包含、目录存在）→ `archive/worktrees-<stamp>.tar.gz`（排除任意层级 `node_modules`/`__pycache__`/`.vite`/`dist`/`.git` 与符号链接）。两类归档都会**重新打开校验成员与大小一致后才删除**原始日志/目录；不删 git 分支、不调用 git；`dryRun` 零写入零删除；`categories=["approval"]` 可单独执行，显式其它 categories 跳过；报告新增 `approval.{logs,worktrees}`，摘要新增 `approvalLogsArchived/approvalLogsWouldArchive/approvalWorktreesArchived/approvalWorktreesWouldArchive/approvalFreedBytes/approvalWouldFreeBytes/approvalLogsArchivePath/approvalWorktreesArchivePath`。
- **治理历史曲线**：`data-governance-history.json`（v1，0600，上限 90 条）；`GET /data/retention/storage` 节流记录 `snapshot`（空/上次非 snapshot/≥300s）并在响应返回 `history`（最近 30 条升序）；`run_once`（非 dryRun）有变化时前后快照对比追加 `cleanup` 条目（`freedBytes`、清理后 `totalBytes/totalFiles`、`categories`）；dryRun 不写历史；历史写失败不影响清理。
- **主线程复验修复 `5c2a6cb`**：临时验证发现清理后总量被无关增长抵消（+50 KB）导致 `cleanup.freedBytes` 为 0 → `_cleanup_freed_bytes` 取 `max(快照差, 动作级释放之和)`（`bytesSaved + governanceFreedBytes + approvalFreedBytes`），修复后 UI 摘要正确显示「最近清理释放 8 KB」。
- **前端治理台**：策略表单新增两项（`retention-policy-approvalLogArchiveDays` / `retention-policy-approvalWorktreeArchiveDays`，默认 7/14，0..365，校验+差异提交+恢复默认）；新增治理历史区（`data-governance-history-section`：摘要 `data-governance-history-summary` + 最近 12 条迷你趋势条 `data-governance-history-bar`（cleanup 加 `is-cleanup`，title 含时间/字节/清理释放）+ 空态 `data-governance-history-empty`）；报告文案追加「审批日志将归档/归档 N 个」「审批工作树将归档/归档 N 个」；CSS 仅用 `var(--ao-*)`；沿用 v2.27 全部 testid；`bridge.py` 未改动。

## 工作台作业（workers.json）

| 任务 | 派发 | Worker | 改动 | 合并 |
|---|---|---|---|---|
| T2280-1 后端·审批归档与治理历史 | `disp-73d76d450ab8` / `run-98c5cba2a30e` | Claude Code (`cr-04f024c8d3`) | 6 文件 +2211 -3（`data_governance.py`、`retention.py`、`retention_service.py`、3 个测试文件） | `ao/cr-04f024c8d3` → 手动 merge `9d5876b` |
| T2280-2 前端·策略新增与历史曲线 | `disp-648c559c3ebf` / `run-35e4ec6f9763` | Claude Code (`cr-18889015e9`) | 6 文件 +677 -8（`api/types.ts`、`HealthPanel`、`healthUtils`、`health.css`、2 个测试文件） | `ao/cr-18889015e9` → 手动 merge `041a892` |

主线程：Worker worktree 复核并提交 `ao/cr-*` 分支，在独立 worktree（`feature/v2.28.0-approval-archive-history`，基于 v2.27.0 tag `89d5f76`）手动 merge；主仓库由并行会话共享，未调用 accept 以免改动 `dev`。

## 验证

- **Worker 复测**：T2280-1 `test_data_governance + test_retention + test_retention_service` 106 项 OK；T2280-2 `health + mainsession` 35 文件 / 474 项 OK；合并后目标后端测试 106 项 OK、`check.sh` OK、类型检查与构建 OK。
- **独立复验（干净 worktree，提交 `470d2cd`）**：`python3 -m unittest discover -s tests` **1367 项 OK（690.215s）**（较 v2.27.0 +31）；`check.sh` OK；`check-web.sh` 一次全绿（typecheck、**132 文件 / 1749 项 Vitest**（+11）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0）。
- **发布门禁（最终提交 `470d2cd`）**：`RELEASE GATE: PASS (2.28.0)` **3/3 轮**（约 55.0 分钟；S2–S4 1367 项 OK 980.709s；S6 三轮 1367 项 OK 714.248 / 693.360 / 704.547s（OK skipped=1）+ 45/45 浏览器自检页 59.0 / 63.3 / 65.7s；S8 bootId=36badd6b）。首次运行在 S2–S4 阶段被上一会话关闭中断；清理 2 个孤儿 session-host 进程与 505 个 TMPDIR 残留（31.3 MB）后以 `nohup` 分离重跑 3/3 通过。
- **部署**：从干净 worktree 同步 2.28.0；重启后 `/health` `version=2.28.0`（bootId `8520f2c7b45036af` → final_sweep 重连后 `6ca152962580012a`）；用户 `autoAllowAll=true` 设置原样保留；`data-retention-settings.json` 未创建。
- **真实部署 5173 只读走查（`verify_v2280_readonly.cjs`）**：
  - `GET /data/retention/settings` 200：`approvalLogArchiveDays=7`、`approvalWorktreeArchiveDays=14`、bounds 17 键；
  - `GET /data/retention/storage` 200：total `377,361,310`（359.9 MB），`history` 1 条 snapshot；数据治理面板总量「359.9 MB · 10,391 个文件」；策略表单新字段回填 7 / 14；历史区「共 1 条记录：359.9 MB」、1 条趋势条；
  - 视图打开时按设计创建 `data-governance-history.json`（0600，1 条 snapshot，含各类目 bytes：worktrees 197.7 MB、logs 67.1 MB、…）；
  - 预览「可释放 0 B（归档 0、备份 0、桥状态 0）；日志将归档 0 个 / 轮转 0 个」（当前无超期 waiting_approval 日志/工作树）；consoleErrors 0。
- **完整状态切换（临时 state 的真实 bridge + 同版 worktree 代码，`harness_v2280_temp.sh` + `verify_v2280_temp.cjs`；种子 3 个运行：waiting 超期 20 天 `cr-old000000001`（工作树含 src/docs/node_modules/dist/.git/__pycache__/symlink + 2 个日志）、waiting 近期 `cr-new000000002`、done 超期 `cr-done00000003`）**：
  - 快照：总量 320.4 KB / 26 文件（工作树 9.3 KB / 3 项、日志 5 KB / 4 项）；
  - 策略表单：新字段 7 / 14；输入 `-1` → 前端拦截「待验收/审批日志归档天数（0=关闭） 不合法（需为 0–365 的整数）」；保存 5 / 3 → 提示「策略已保存，下次清理生效」、`overrides={"approvalLogArchiveDays":5,"approvalWorktreeArchiveDays":3}` 生效；恢复默认 → `{}`、eff 7/14；
  - 历史：初始 1 条 snapshot（「共 1 条记录：320.4 KB」，1 条趋势条）；
  - 预览（dryRun）→「…日志将归档 0 个 / 轮转 0 个；**审批日志将归档 2 个；审批工作树将归档 1 个**」；预览后文件零变化（worktrees 9490 B、logs 5120 B、history 仍 1 条）；
  - 确认执行 →「已释放 0 B（归档 0、备份 0、桥状态 0、数据库 VACUUM 2：152 KB → 152 KB）；日志归档 0 个、轮转 0 个、**审批日志归档 2 个、审批工作树归档 1 个**」；之后 worktrees 1024 B（仅近期 waiting + done）、logs 1024 B、archive 566 B；
  - 文件系统实查：worktrees 仅 `cr-done00000003`、`cr-new000000002`；logs 同；archive 生成 `logs-*.tar.gz` 与 `worktrees-*.tar.gz`；工作树归档成员 2 个（`src/a.py`、`docs/b.md`），**不含** node_modules / dist / .git / `__pycache__` / 符号链接；
  - 历史：`history` 3 条（snapshot → cleanup → snapshot）；UI 摘要「共 3 条记录：最近 370 KB，较最早 +49.7 KB（+16%）；最近清理释放 8 KB」，趋势条 3 条其中 cleanup 高亮 1 条；
  - API 非法 `approvalLogArchiveDays=-1` → 400 `invalid_settings`；前端控制台错误 0。
- **回归**：`verify_2200` 符合（consoleErrors 0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=130ms、verify_230_reconnect 正常、全部探测 consoleErrors=0）。
- 日志：`wt/v2280-unittest2.log`、`wt/v2280-checkweb.log`、`wt/v2280-gate2.log`、`wt/v2280-sweep.log`。

## 截图

- `live-history-policy.png` — 真实部署 5173：数据治理区 + 策略表单（含两个审批归档天数）+ 历史区（1 条快照，只读）
- `temp-before.png` — 临时 state：治理前（工作树 9.3 KB / 3 项、日志 5 KB / 4 项）
- `temp-preview.png` — 预览：审批日志将归档 2 个；审批工作树将归档 1 个
- `temp-after.png` — 确认执行后：审批日志归档 2 个、审批工作树归档 1 个 + 历史趋势（3 条，cleanup 高亮，最近清理释放 8 KB）

## 说明与边界

- 审批归档仅针对 `waiting_approval` 运行：`approvalLogArchiveDays` 默认 7、`approvalWorktreeArchiveDays` 默认 14（0=关闭，范围 0..365）；首次归档最早在运行超过阈值时发生（v2.26/v2.27 review 任务日志将于 1 天后进入日志归档阈值）。
- 归档为 tar.gz 存入 `archive/`（归档本身仍计入存储总量），校验成员与大小一致后才删除原始文件/目录；不删 git 分支；后续清理可对归档继续按 archive 留存策略处理（默认保留 20 个 / 60 天，且超个数且超龄才删）。
- 治理历史文件 `data-governance-history.json` 上限 90 条；快照条目节流 ≥300s；只有实际变化的清理才写 cleanup 条目；预览零写入。
- 真实入口验证只读 + 预览：视图打开按设计写入 1 条 snapshot 历史；未保存策略、未执行清理；收尾手动移除本次 Worker worktree `cr-18889015e9`（188.6 MB，review 中任务按设计保留）与特性 worktree；`dev` 未被本次发布改动（`origin/dev` 仍 258d999），仅推 tag `v2.28.0`（位于 `feature/v2.28.0-approval-archive-history`，基于 v2.27.0 tag）。
