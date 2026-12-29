# v2.28.0 · 治理三期：待验收/审批资源自动归档 + 治理历史曲线

> 背景（v2.27.0 后）：① 处于 `waiting_approval`（待验收 / 待审批）的运行，其工作树与日志被安全清理按设计永久保留——8 个 review 任务累积 ~47 MB 日志，若它们保有工作树则 ~175 MB/个，缺少「归档后瘦身」的机制；② 治理台只有当前快照，看不到增长/清理曲线（每次清理释放了多少、总量如何变化）。
>
> 目标（v2.28.0）：
> 1. **待验收/审批资源自动归档**：新增策略 `approvalLogArchiveDays`（默认 7，0=关闭）与 `approvalWorktreeArchiveDays`（默认 14，0=关闭）。对 `waiting_approval` 且 `started_at` 超过天数的运行：把其日志 / 工作树打包进 `archive/`（tar.gz，先写后校验），校验通过后才删除原始日志文件 / 工作树目录；**保留 git 分支**（不删分支）；`dryRun` 只列候选、不写不删；报告与摘要记录数量、字节与归档路径。
> 2. **治理历史曲线**：新增 `data-governance-history.json`（上限 90 条）；`GET /data/retention/storage` 记录节流快照历史并在响应中返回 `history`；`run_once`（非 dryRun）在产生变化时追加 `cleanup` 记录（含 `freedBytes` 与清理后类目字节）；健康面板治理区渲染迷你趋势条、变化摘要与最近清理释放。
>
> 非目标：不改 `bridge.py`；不归档 `waiting_approval` 之外（running/done/failed 等）的资源；不删除 git 分支、不调用 git 命令；不新增依赖；不破坏 v2.27.0 既有接口、字段、testid、文案与测试；不碰真实 `~/.agent-office`（测试全部临时目录/临时 state）。

## A. 后端契约

### A1. 新策略键（贯穿 `data_governance.py` / `retention.py` / `retention_service.py`）

- `approvalLogArchiveDays`：int，默认 **7**，范围 **0..365**（0 = 关闭日志归档）。
- `approvalWorktreeArchiveDays`：int，默认 **14**，范围 **0..365**（0 = 关闭工作树归档）。
- 加入：`retention.DEFAULT_POLICY`、`retention._POLICY_ALIASES`（如 `approval_log_archive_days`）、`retention._normalize_policy`（范围 0..365 校验/规范化，沿用既有风格）、`data_governance.GOVERNANCE_DEFAULTS`、`data_governance._POLICY_RANGES`、`retention_service.policy_from_env`（`AO_RETENTION_APPROVAL_LOG_ARCHIVE_DAYS`、`AO_RETENTION_APPROVAL_WORKTREE_ARCHIVE_DAYS`）、v2.27 的留存策略设置可覆盖键/默认值/bounds/校验（`GET/POST /data/retention/settings` 的 `defaults`/`bounds`/`effective` 包含这两个键，`overrides` 可设置）。

### A2. 候选识别（`agent-office.db`）

- 读取 `state_dir/agent-office.db` 的 `runs` 表：`SELECT id, worktree_path, started_at FROM runs WHERE status = 'waiting_approval'`（库/表不存在或无行 → 无候选，不抛错；读失败进 errors）。
- 运行标识：`worktree_basename = basename(worktree_path.rstrip('/'))`（如 `cr-4d7e436bba`）；`worktree_path` 为空跳过。
- 年龄：`now - started_at`（ISO 解析，沿用项目时间解析习惯）；`started_at` 缺失/不可解析的跳过。
- 候选条件：`age >= days * 86400` 且对应策略值 > 0。

### A3. 日志归档（`approvalLogs`，实现放在 `retention.py` 或等价独立函数）

- 候选文件：`log_dir` 下**普通文件**（跳过 symlink），文件名以 `<worktree_basename>-` 开头（如 `cr-4d7e436bba-agent.log.1`、`cr-4d7e436bba.log`）。
- `dry_run=True`：不写归档、不删文件；报告候选。
- 实际执行：把候选文件写入 `state_dir/archive/logs-<stamp>.tar.gz`（`<stamp>` = UTC `%Y%m%dT%H%M%SZ`；重名追加 `-2`、`-3`… 类似既有 `archive_old_logs` 命名；arcname 用文件名）；**校验**：重新打开归档，确认成员名集合 == 候选文件名集合且解压后大小与原文件一致（或总字节 > 0 且成员齐全）；校验通过才 `unlink` 原始日志文件；归档创建/校验/删除任何异常 → 不删剩余文件（已删的无法回滚，尽量先全部校验再删）、错误写入 `errors`、不抛出。
- 报告：`{"candidates": [names...], "wouldArchive": <int>, "archived": <int>, "bytes": <int 候选原始总字节>, "archivePath": "<相对 archive 文件名或空>", "archiveBytes": <int 归档文件大小（实际执行且生成时）>, "errors": []}`。
- 过滤：只处理属于上表 `waiting_approval` 运行的日志；其它日志（running 等）绝不动。注意 `log_dir` 可能不存在 → 空报告。

### A4. 工作树归档（`approvalWorktrees`）

- 候选：`waiting_approval` 且任职的 `worktree_path` 目录**存在**，且其真实路径必须位于 `state_dir/code/worktrees/` 之下（`realpath` 前缀检查；不在则跳过并记 error？——**跳过不记错**即可，避免碰任意路径）。
- `dry_run=True`：不写归档、不删目录。
- 实际执行：把每个候选工作树目录打入单个 `state_dir/archive/worktrees-<stamp>.tar.gz`（重名处理同上），arcname 为 `worktrees/<basename>/<相对路径>`；**排除**：`node_modules`、`web/node_modules`（任意层级名为 `node_modules` 的目录）、`__pycache__`、`.vite`、`dist`、`.git`（文件或目录）、符号链接（不跟随、不打包）。记录期望打包的文件数/相对路径；**校验**：重新打开归档，确认至少包含每个候选工作树的一个成员且成员名集合与期望集合一致（或至少数量一致且总解压字节 > 0 与原文件一致）；校验通过才 `shutil.rmtree` 各工作树目录；**不调用 git 命令、不删除分支**；失败时保留未删目录、错误写入 `errors`、不抛出。
- 报告：`{"candidates": [basenames...], "wouldArchive": <int>, "archived": <int>, "bytes": <int 候选目录原始总字节>, "archivePath": "<文件名或空>", "archiveBytes": <int>, "errors": []}`。

### A5. 集成进 `retention.apply_retention` 与 `retention_service`

- `apply_retention(state_dir, log_dir=None, policy=None, now=None, dry_run=False, categories=None)`：
  - **触发条件**：`categories` 为 None/空（默认全量）或列表包含 `"approval"` 时执行日志+工作树归档；显式传入其它 categories（如 `["databases"]`）时跳过（保持 v2.27 语义）。`categories` 过滤继续透传给 `apply_governance`（其忽略 `"approval"`）。
  - 在 process 顺序：state → logs（轮转/旧日志归档）→ approval（logs → worktrees）→ governance；任一步异常捕获进 `errors`/`error_details`（stage `approval`），其余继续。
  - 报告新增顶层 `"approval": {"logs": {...}, "worktrees": {...}}`；`_empty_governance_report` 保持一致风格（可加 `_empty_approval_report`）。`dryRun` 绝不写盘/删除。
  - `report["ok"] = not errors`（errors 包含 approval errors）。
- `retention_service._summary_report` 新增字段（缺失 0/空）：`approvalLogsArchived`、`approvalLogsWouldArchive`、`approvalWorktreesArchived`、`approvalWorktreesWouldArchive`、`approvalFreedBytes`（实际执行时 = worktrees.bytes − archiveBytes − 被排除释放部分？**定义**：`max(0, worktrees.bytes - worktrees.archiveBytes)` 当工作树归档有归档文件，否则 0；日志归档不减少总占用（日志字节转入归档），不计入）、`approvalWouldFreeBytes`（dryRun/预览：worktrees.bytes 若有候选，否则 0）、`approvalLogsArchivePath`、`approvalWorktreesArchivePath`。整体 `bytesSaved` 等既有字段语义不变。
- `run_once(dry_run, confirm, now, categories)` 不变（`categories` 已透传）。

### A6. 历史曲线（`data_governance.py` + `retention_service.py` + API）

- 文件 `state_dir/data-governance-history.json`（v1，0600，原子写）：`{"version": 1, "entries": [...]}`；条目：
  ```json
  {"ts": "2026-12-29T04:00:00Z", "kind": "snapshot", "totalBytes": 150800000, "totalFiles": 1054, "freedBytes": 0,
   "categories": {"worktrees": 0, "logs": 47000000, "...": 0}}
  ```
  上限 **90** 条（追加后保留最后 90 条）。`ts`  UTC ISO；`categories` 为 `storage_snapshot` 各类目 `key → bytes` 映射（含 `evidence`）。
- 函数（命名等价即可）：`load_governance_history(state_dir) -> list[dict]`（容错：缺失/损坏/非 list → `[]`）、`append_governance_history(state_dir, entry) -> list[dict]`（追加+裁剪+原子写，0600；写失败抛 `GovernanceError` 由调用方捕获/降级）、`governance_history(state_dir, limit=30) -> list[dict]`（返回**时间升序**的最后 `limit` 条）。
- `GET /data/retention/storage`：计算 snapshot 后，若历史为空 或 最后一条 `kind != "snapshot"` 或 `now - last.ts >= 300s`（节流 5 分钟）→ 追加一条 `kind="snapshot"` 记录（`freedBytes=0`）；历史写失败不影响响应（忽略或记录）。响应变为 `{"ok": true, "storage": <snapshot>, "history": [<最近 30 条，升序>]}`。
- `run_once`：仅当 `not dry_run` 时计历史：调用 `apply_retention` 前取 `before = data_governance.storage_snapshot(state_dir, now=…)`，执行后取 `after = storage_snapshot(state_dir, now=…)`；若 `after.totalBytes != before.totalBytes` 或 `summary["bytesSaved"]` 或 `summary["governanceFreedBytes"]` 或 `approval*Archived` 或 `logsArchived` 非零 → 追加 `kind="cleanup"` 记录：`{"ts": iso, "kind": "cleanup", "totalBytes": after.totalBytes, "totalFiles": after.totalFiles, "freedBytes": max(0, before.totalBytes - after.totalBytes), "categories": {key: bytes}}`。`dry_run=True` 绝不写历史。历史写失败不使清理失败（可记入 `lastError` 或忽略）。
  - 注意 `run_once` 里 `now` 可能为 None（用当前时间）；快照可带 now 参数。

### A7. 其他

- 不改 `bridge.py`；保持 v2.27.0 既有全部测试与行为；保留政策设置文件结构 `{"version":1,"overrides":{...}}`（新增 2 个可覆盖键）。

## B. 前端契约（T2280-2）

- `types.ts`：
  - `RetentionStorageResponse` 增加可选 `history?: RetentionHistoryEntry[]`；新增 `RetentionHistoryEntry { ts: string; kind: string; totalBytes: number; totalFiles: number; freedBytes?: number; categories?: Record<string, number> }`；
  - `RetentionRunReport` 增加可选：`approvalLogsArchived?: number; approvalLogsWouldArchive?: number; approvalWorktreesArchived?: number; approvalWorktreesWouldArchive?: number; approvalFreedBytes?: number; approvalWouldFreeBytes?: number;`（如后端 summary 字段一致）。
- `client.ts`：无新方法（`getRetentionStorage` 响应类型已扩展）。
- `HealthPanel.tsx` 数据治理区：
  1. **策略设置表单**新增两个数值输入（沿用 v2.27 表单机制、校验、差异提交与默认恢复）：
     - `data-testid="retention-policy-approvalLogArchiveDays"`（「待验收/审批日志归档天数（0=关闭）」）
     - `data-testid="retention-policy-approvalWorktreeArchiveDays"`（「待验收/审批工作树归档天数（0=关闭）」）
     默认值取 `effective`（7 / 14），范围取 `bounds`（0..365），前后端校验一致（非法 → `retention-policy-error` 含「不合法」不发请求）；加载时回填。
  2. **治理历史曲线**（区域 `data-testid="data-governance-history-section"`，数据来自 storage 响应的 `history`）：
     - `history.length === 0`：显示 `data-testid="data-governance-history-empty"`（「暂无治理历史」）；
     - 否则：摘要 `data-testid="data-governance-history-summary"` 使用 `summarizeGovernanceHistory(history)`；迷你条：取最近至多 12 条按时间升序渲染 `data-testid="data-governance-history-bar"`（每条一个 `<span title="...">`，`title` 含本地化时间 `MM-DD HH:mm`、`formatBytes(totalBytes)`、cleanup 条目追加 `· 清理释放 {formatBytes(freedBytes)}`；高度按 `totalBytes / max` 归一化（如 `height = 12% + 88% * ratio` 的百分比或 px 由你实现，CSS 用 `var(--ao-*)`；cleanup 条目加类 `is-cleanup`）；
     - 摘要文案见 `summarizeGovernanceHistory`：空 → `暂无治理历史`；1 条 → `共 1 条记录：{formatBytes(totalBytes)}`；≥2 条 → `共 {n} 条记录：最近 {formatBytes(last.totalBytes)}，较最早 {+/-}{formatBytes(abs(delta))}（{±pct}%）`（delta=0 时 `较最早 持平`；pct 取整带符号），若存在 cleanup 条目追加 `；最近清理释放 {formatBytes(freedBytes)}`（取最后一条 cleanup）。
  3. **报告文案** `healthUtils.summarizeGovernanceReport`：预览若 `approvalLogsWouldArchive > 0` 追加 `；审批日志将归档 {n} 个`，若 `approvalWorktreesWouldArchive > 0` 追加 `；审批工作树将归档 {n} 个`；执行若 `approvalLogsArchived > 0` 追加 `、审批日志归档 {n} 个`，若 `approvalWorktreesArchived > 0` 追加 `、审批工作树归档 {n} 个`；证据文案保持 v2.27；无新字段时输出与 v2.27 完全一致。
  4. CSS 只用 `var(--ao-*)`；保留 v2.27 全部 testid/文案/既有测试。
- `healthUtils.ts`：新增 `summarizeGovernanceHistory(history)` 纯函数 + 必要辅助（如 `formatHistoryTime`）；单元测试覆盖空/1 条/多条增长/下降/持平/含 cleanup/仅 1 条 cleanup。

## C. 任务表（文件白名单互不重叠，可并行）

| Task | 执行 | 文件白名单 | 验收 |
|---|---|---|---|
| T2280-1 后端·归档与历史 | Claude | `data_governance.py`、`retention.py`、`retention_service.py`、`tests/test_data_governance.py`、`tests/test_retention.py`、`tests/test_retention_service.py` | `python3 -m unittest tests.test_data_governance tests.test_retention tests.test_retention_service` + `bash scripts/check.sh` |
| T2280-2 前端·治理台（策略新增 + 历史曲线） | Claude | `web/src/api/types.ts`、`web/src/components/health/HealthPanel.tsx`、`HealthPanel.test.tsx`、`healthUtils.ts`、`healthUtils.test.ts`、`health.css` | `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check && pnpm --dir web test --run src/components/health src/components/mainsession && pnpm --dir web build` |

通用规则：Worker 只改白名单文件、不 commit/push；不联网；不碰真实 `~/.agent-office`；Python 3.9 语法；不改 `bridge.py`；CSS 只用 `var(--ao-*)`；保留既有 testid/可访问名/既有测试。

主线程发布：独立 worktree 手动 merge 两 Worker 分支 → 独立复验（全量 unittest / check-web）→ release-gate 3 轮 → 部署 → 真实入口走查 + 临时 state 完整状态切换 → 证据与 tag v2.28.0。
