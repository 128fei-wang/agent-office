# v2.25.0 · 数据膨胀治理 + 上下文治理（任务单）

> 主题：把「数据膨胀」和「上下文膨胀」从被动手工清理升级为**可见、可预览、可执行、可配置的治理能力**。
>
> 实测背景（2026-12-28 本机 `~/.agent-office` 1.5 GB）：`code/worktrees` 1.2 GB（7 个 ×175 MB，5 个可经工作树看板释放）、`code/logs` 118 MB、`archive` 92.5 MB、`backups` 36.6 MB、`agent-office.db` 37.7 MB、`orchestration.json` 15 MB、`agent-permissions.json` 700 KB（审计 960 行）。上下文侧：`ContextMeter` 用固定 `16000` 预算，没有可配置预算/预警阈值、没有跨回合用量账本、没有临界提示与预算设置面板。
>
> 非目标：不改 `bridge.py`（行数预算已满；路由沿用既有 `/data/retention*` 钩子与 `/agent-sessions/*` 泛化转发）；不删除/重构既有行为；不新增依赖；不碰真实 `~/.agent-office`（测试全部临时目录/临时 state）。

## A. 数据膨胀治理（后端 `retention` 扩展）

### A1. 策略新增（`retention.DEFAULT_POLICY` + `_normalize_policy`）

| 键 | 默认 | 范围 | 含义 |
|---|---|---|---|
| `archiveKeepCount` | 20 | 1..500 | `archive/` 每组前缀归档保留最新个数 |
| `archiveMaxAgeDays` | 60 | 1..3650 | 归档最大保留天数 |
| `backupKeepUpdater` | 1 | 1..10 | updater 回滚备份（含 `meta.json` 的目录）保留最新个数（至少 1，最新永不删） |
| `backupKeepOthers` | 3 | 0..50 | 其它备份条目保留最新个数 |
| `backupMaxAgeDays` | 14 | 1..3650 | 备份最大保留天数 |
| `bridgeStateMaxAgeDays` | 7 | 1..365 | 过期 `.bridge-state-*.json` 临时文件最大保留天数 |
| `vacuumDatabases` | true | bool | 治理时对 `state_dir/*.db` 执行 `VACUUM` |

整数键用 `_coerce_limit` 同款校验；`vacuumDatabases` 规范化为 bool。

### A2. 新模块 `data_governance.py`（Python 3.9 stdlib）

- `GOVERNANCE_DEFAULTS`：上表默认值。
- `storage_snapshot(state_dir, now=None) -> dict`：
  ```json
  {"generatedAt": "ISO-UTC", "totalBytes": 0, "totalFiles": 0,
   "categories": [{"key": "...", "label": "中文名", "bytes": 0, "files": 0, "count": 0, "actionable": false, "hint": ""}]}
  ```
  类目（固定顺序，缺失目录也返回 0 项）：
  - `worktrees`（工作树）：`state_dir/code/worktrees` 子目录数 `count`；`actionable=false`；`hint="工作树由既有清理流程管理：在工作树看板 → 清理旧工作树 预览并释放"`。
  - `logs`（运行日志）：`state_dir/code/logs`；`actionable=true`；`hint="归档 / 轮转旧日志"`。
  - `archives`（归档包）：`state_dir/archive`；`actionable=true`；`hint="清理超出保留个数且超龄的归档"`。
  - `backups`（备份）：`state_dir/backups`；`actionable=true`；`hint="清理超龄且非最新的备份"`。
  - `sessions`（会话记录）：`state_dir/agent-sessions`；`actionable=false`；`hint="已结束会话保留用于恢复与审计，暂不自动删除"`。
  - `uploads`（上传）：`state_dir/uploads`；`actionable=false`；`hint=""`。
  - `deliveries`（交付物）：`state_dir/deliveries`；`actionable=false`；`hint=""`。
  - `orchestration`（编排状态）：`state_dir/orchestration.json`；`actionable=true`；`hint="按保留策略归档 / 裁剪"`。
  - `databases`（数据库）：`state_dir/*.db`（含 `-wal`/`-shm` sidecar 计入 bytes；`count` 为主库数量）；`actionable=true`；`hint="清理后 VACUUM 回收空闲页"`。
  - `bridgeState`（桥临时状态）：`state_dir/.bridge-state-*.json`；`actionable=true`；`hint="清理过期临时状态快照"`。
  - `permissions`（权限审计）：`agent-permissions*.json` + `agent-context-settings.json`；`actionable=false`；`hint="哈希审计链只增不删"`。
  - `other`（其它）：`state_dir` 顶层未归入上类的文件/目录合计；`actionable=false`；`hint=""`。
  字节统计用 `os.lstat` 递归、不跟随符号链接、忽略权限错误与不存在的路径。
- `apply_governance(state_dir, policy, now=None, dry_run=False, categories=None) -> dict`：
  - `categories=None`/空 → 处理全部可执行项（`archives`、`backups`、`bridgeState`、`databases`）；传列表则只处理列出的键（未知键忽略）。
  - **archives**：`state_dir/archive/*`（仅文件）按前缀分组（文件名第一个 `-` 之前；无 `-` 用全名）；组内按 mtime 降序排名；**仅当「排名 > archiveKeepCount 且 age > archiveMaxAgeDays」才列为候选**（两条件同时满足，保守）。`{"candidates": [name...], "wouldDelete": n, "deleted": [...], "bytes": 候选总字节, "errors": []}`。
  - **backups**：`state_dir/backups/*`。updater 备份 = 目录且含 `meta.json`（按 mtime 降序，永远保留最新 `backupKeepUpdater` 个，至少 1 个；其余 **age > backupMaxAgeDays** 才候选）；其它条目（文件或非 updater 目录）按 mtime 降序保留最新 `backupKeepOthers` 个，其余 **age > backupMaxAgeDays** 才候选。目录 `shutil.rmtree`、文件 unlink。结构同 archives。
  - **bridgeStates**：`state_dir/.bridge-state-*.json` 中 `age > bridgeStateMaxAgeDays` 天的文件为候选；结构 `{"candidates": [...], "wouldDelete": n, "deleted": [...], "bytes": b, "errors": []}`。
  - **databases**：对 `state_dir/*.db` 逐个：`bytesBefore`；`dry_run=False` 且 `vacuumDatabases` 开启 → `sqlite3.connect(path, timeout=5)` 执行 `VACUUM` 并关闭，`bytesAfter`；`dry_run=True` → 不执行（`vacuumed=0`, `bytesAfter=bytesBefore`）。返回 `{"candidates": [...], "vacuumed": n, "skipped": n, "bytesBefore": b1, "bytesAfter": b2, "errors": []}`。
  - 整体返回：
    ```json
    {"ok": true, "dryRun": false, "categories": ["archives","backups","bridgeState","databases"],
     "archives": {...}, "backups": {...}, "bridgeStates": {...}, "databases": {...},
     "freedBytes": 0, "wouldFreeBytes": 0, "errors": []}
    ```
    `wouldFreeBytes` = archives.bytes + backups.bytes + bridgeStates.bytes（候选总字节）；`freedBytes` = dryRun ? 0 : 实际删除字节 + max(0, databases.bytesBefore - databases.bytesAfter)；`ok` = 无 errors。任何单步异常捕获到 `errors` 并继续其余步骤。dryRun 绝不删除/不放行破坏性操作。

### A3. `retention.apply_retention(..., categories=None)` 集成

- `apply_retention(state_dir, log_dir=None, policy=None, now=None, dry_run=False, categories=None)`（新参数默认 None，向后兼容）。
- 旧 state/log 流程照旧；之后 `try: gov = data_governance.apply_governance(...)`，异常记入 `errors`/`error_details`（stage=`governance`）并给空报告；`report["governance"] = gov`、`report["governanceFreedBytes"] = gov["freedBytes"]`、`report["governanceWouldFreeBytes"] = gov["wouldFreeBytes"]`；`report["ok"]` 保持 `not errors`（即含 governance errors）。
- `categories` 只筛选 governance 子动作，不影响 state/log。

### A4. `retention_service.py`

- `policy_from_env` 新增映射：`AO_RETENTION_ARCHIVE_KEEP_COUNT`→`archiveKeepCount`、`AO_RETENTION_ARCHIVE_MAX_AGE_DAYS`→`archiveMaxAgeDays`、`AO_RETENTION_BACKUP_KEEP_UPDATER`→`backupKeepUpdater`、`AO_RETENTION_BACKUP_KEEP_OTHERS`→`backupKeepOthers`、`AO_RETENTION_BACKUP_MAX_AGE_DAYS`→`backupMaxAgeDays`、`AO_RETENTION_BRIDGE_STATE_MAX_AGE_DAYS`→`bridgeStateMaxAgeDays`。
- `run_once(dry_run=False, confirm=False, now=None, categories=None)` 传 `categories` 给 `apply_retention`。
- `_summary_report(report)` 新增字段（缺失取 0）：`governanceFreedBytes`、`governanceWouldFreeBytes`、`archivesPruned`、`archivesWouldPrune`、`backupsPruned`、`backupsWouldPrune`、`bridgeStatesPruned`、`bridgeStatesWouldPrune`、`databasesVacuumed`、`databaseBytesBefore`、`databaseBytesAfter`（从 `report["governance"]` 的 `archives.deleted/wouldDelete`、`backups.deleted/wouldDelete`、`bridgeStates.deleted/wouldDelete`、`databases.vacuumed/bytesBefore/bytesAfter` 取）。
- `handle_http`：
  - `GET /data/retention/storage`（浏览器会话校验同现有）→ `{"ok": true, "storage": data_governance.storage_snapshot(state_dir)}`。
  - `POST /data/retention/run`：body 可选 `categories`（字符串列表；非法类型忽略为 None）传给 `run_once`。
  - 其余路径（`GET /data/retention`、`POST /data/retention/run` 已有语义/错误码/401）保持不变。
- `scripts/check.sh`：只把 `data_governance.py` 加入 Python 编译清单（不要改其它内容）。

## B. 上下文治理（`session_context.py` + `agent_chat.py`）

### B1. 设置文件 `state_dir/agent-context-settings.json`（v1，0600，原子写）

```json
{"version": 1, "budgetTokens": 16000, "warnRatio": 0.7, "criticalRatio": 0.9, "handoffBudgetTokens": 16000}
```

- `session_context.py` 新增：`DEFAULT_WARN_RATIO = 0.7`、`DEFAULT_CRITICAL_RATIO = 0.9`、`CONTEXT_SETTINGS_FILENAME = "agent-context-settings.json"`、`context_settings_defaults()`、`load_context_settings(state_dir)`、`save_context_settings(state_dir, patch)`（或等价签名）。
- 读取容错：文件缺失/损坏/字段非法 → 逐字段回退默认（`budgetTokens` 非 bool 整数 1024..2000000；`handoffBudgetTokens` 非 bool 整数 1024..200000；`warnRatio` 数值 0.1..0.95；`criticalRatio` 数值 0.15..1.0；若 `criticalRatio <= warnRatio` → `min(1.0, warnRatio + 0.05)`）。
- `save_context_settings(state_dir, patch)`：`patch` 必须 dict；仅接受上述 4 个键（未知键忽略、省略键保留现值/默认）；非法值抛 `SessionContextError(消息, code="invalid_settings", status=400)`（消息含字段名与范围：`budgetTokens`/`handoffBudgetTokens`/`warnRatio`/`criticalRatio`）；写入 0600 原子（临时文件 + os.replace）。

### B2. `estimate_context` 升级

`estimate_context(events, budget_tokens=DEFAULT_CONTEXT_BUDGET, warn_ratio=DEFAULT_WARN_RATIO, critical_ratio=DEFAULT_CRITICAL_RATIO) -> dict`

- 旧字段全部保留不变：`estimatedTokens`、`budgetTokens`、`usageRatio`、`source`、`lastTurn`、`eventCount`、`scannedEvents`。
- 新增：
  - `warnRatio`、`criticalRatio`、`level`（用未四舍五入比值判断：`>= critical_ratio` → `"critical"`；`>= warn_ratio` → `"warn"`；否则 `"ok"`）、`recommendedAction`（critical→`"handoff_now"`；warn→`"consider_handoff"`；ok→`"none"`）。
  - `ledger`（从 `turn_complete` 事件聚合）：
    ```json
    {"turns": 0, "inputTokens": 0, "outputTokens": 0, "totalTokens": 0, "costUsd": 0.0,
     "peakInputTokens": 0, "avgInputTokens": 0.0, "lastInputTokens": 0,
     "history": [{"seq": 1, "inputTokens": 100, "outputTokens": 20, "totalTokens": 120, "costUsd": 0.01, "durationMs": 1200}]}
    ```
    - 仅统计带 dict `usage` 的 `turn_complete`：`turns`、`inputTokens`（`usage_input_tokens`）、`outputTokens`（新 helper `usage_output_tokens`：`output_tokens` / `completion_tokens` 首个正值）、`totalTokens = input + output`；`costUsd` 累加事件 `costUsd` 数值；`history` 取最后至多 12 条（按 seq 升序，字段缺失为 `None`）；`peakInputTokens`、`lastInputTokens`、`avgInputTokens`（保留 1 位小数）；无 usage → 全 0、`history: []`。
- 不改变 `quick_ask`/`build_status_pack` 行为。

### B3. `agent_chat.py`

- 新函数：`_context_settings()` → `{"ok": True, "settings": load_context_settings(state_dir)}`；`_set_context_settings(body)` → 校验/保存并返回 `{"ok": True, "settings": ...}`（body 非 dict → `AgentChatError("设置必须是对象", "invalid_settings", 400)`；`SessionContextError` → `AgentChatError(str(exc), "invalid_settings", 400)`）；`state_dir` 来自 `_CONFIG.get("state_dir")`（无 → `AgentChatError("上下文设置服务未配置", "not_configured", 503)`）。
- `_session_context_get(session_id)`：读设置传给 `estimate_context(events, budget_tokens=..., warn_ratio=..., critical_ratio=...)`，返回 `{"ok": True, "context": context}`。
- `_session_handoff(session_id, body)`：body 未提供 `budgetTokens`/`budget` 时用 `settings["handoffBudgetTokens"]` 作为 `budget`；提供了则沿用调用方值。
- 路由（GET 与 POST）：`len(parts) == 3 and parts[1] == "context" and parts[2] == "settings"`（与 `permissions/settings` 分支相邻）→ GET `_context_settings()`、POST 读 body `_set_context_settings(body)`。不改 `bridge.py`。

## C. 前端（见 T2250-3）

API 类型与客户端、HealthPanel 内「数据治理」区（快照/预览/执行/报告）、ContextMeter 等级/账本/建议/预算入口 + `ContextBudgetModal`。

## 任务表（文件白名单互不重叠，可并行）

| Task | 执行 | 文件白名单 | 验收 |
|---|---|---|---|
| T2250-1 后端·数据治理 | Claude | `data_governance.py`（新）、`retention.py`、`retention_service.py`、`scripts/check.sh`、`tests/test_data_governance.py`（新）、`tests/test_retention.py`、`tests/test_retention_service.py` | `python3 -m unittest tests.test_data_governance tests.test_retention tests.test_retention_service` + `bash scripts/check.sh` |
| T2250-2 后端·上下文治理 | Claude | `session_context.py`、`agent_chat.py`、`tests/test_session_context.py`、`tests/test_agent_chat.py` | `python3 -m unittest tests.test_session_context tests.test_agent_chat tests.test_agent_chat_v187 tests.test_needs_you` + `bash scripts/check.sh` |
| T2250-3 前端·治理面板与上下文 | Claude | `web/src/api/types.ts`、`web/src/api/client.ts`、`web/src/components/health/HealthPanel.tsx`、`HealthPanel.test.tsx`、`healthUtils.ts`、`healthUtils.test.ts`、`health.css`、`web/src/components/mainsession/ContextMeter.tsx`、`ContextMeter.test.tsx`、`ContextBudgetModal.tsx`（新）、`ContextBudgetModal.test.tsx`（新）、`quickAsk.css` | `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check && pnpm --dir web test --run src/components/health src/components/mainsession && pnpm --dir web build` |

通用规则：Worker 只改白名单文件、不 commit/push；不联网；不碰真实 `~/.agent-office`（测试用临时目录 / 临时 state）；Python 3.9 语法；不改 `bridge.py`；前端 CSS 只用 `var(--ao-*)`（不新增 hex/rgba）；保留既有 testid、可访问名与既有测试。

主线程发布：在独立 worktree 手动 merge 三个 Worker 分支 → 独立复验（全量 unittest / check-web）→ release-gate 3 轮 → 部署 → 真实入口走查（数据治理预览/执行；上下文预算设置/账本/预警）→ 证据与 tag v2.25.0。
