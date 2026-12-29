# v2.27.0 · 治理二期：管控（留存策略可调 + 运行证据治理 + 工作树释放进治理台）

> 背景：v2.26.0 上线了数据治理快照/预览/执行与上下文预算/账本；12-28 大清洗实测发现剩余可治理点：① 留存策略只能靠环境变量，页面无法调节（`keepRuns`/日志/归档/备份/桥状态等）；② DB `run_evidence`（旧运行 diff/输出证据，37 MB）不在治理范围，旧终态运行的证据只写不展示；③ 工作树（最大占用项，1.2 GB）在治理台只展示与提示，不能直接预览/释放（既有 `/extensions/workbench/cleanup` 已具备安全清理能力）。
>
> 目标（v2.27.0）：
> 1. **留存策略可控**：新增 `data-retention-settings.json` 覆盖项 + `GET/POST /data/retention/settings`；`run_once` / `status_payload` 使用「默认 ← 环境变量 ← 设置文件覆盖」的有效策略；健康面板「数据治理」区提供策略设置表单（保存/恢复默认/校验/错误提示）。
> 2. **运行证据治理**：`run_evidence` 纳入存储快照（`evidence` 类目）与治理动作（清理超期终态 `done/failed` 运行的证据，保留 `waiting_approval`；策略 `evidenceKeepDays` 默认 14 天；证据删除排在数据库 VACUUM 之前，同一轮即可回收空间）；报告/摘要新增证据字段。
> 3. **工作树释放进治理台**：治理区在存在工作树占用时提供「预览可释放 → 确认释放」，复用既有 `POST /extensions/workbench/cleanup`（dryRun 预览 / 非 dryRun 执行），执行后刷新快照。
>
> 非目标：不改 `bridge.py`；不做会话/上传/交付物的自动删除；不新增依赖；不破坏 v2.26.0 既有接口、字段、testid、文案与测试；不碰真实 `~/.agent-office`（测试全部临时目录/临时 state）。

## A. 后端契约

### A1. 策略新键与默认值

- `retention.DEFAULT_POLICY` 新增 `evidenceKeepDays: 14`；常量 `DEFAULT_EVIDENCE_KEEP_DAYS = 14`、`MAX_EVIDENCE_KEEP_DAYS = 3650`；`_POLICY_ALIASES` 增加 `evidenceKeepDays: ("evidenceKeepDays", "evidence_keep_days")`；`_normalize_policy` 校验 1..3650（整数；非法沿用现有 `_coerce_limit`/边界规范风格）。
- `data_governance.GOVERNANCE_DEFAULTS` 增加 `evidenceKeepDays: 14`；`_POLICY_RANGES` 增加 `evidenceKeepDays: (1, 3650)`。
- `retention_service.policy_from_env` 增加 `AO_RETENTION_EVIDENCE_KEEP_DAYS` → `evidenceKeepDays`。

### A2. 留存策略设置文件 `state_dir/data-retention-settings.json`（v1，0600，原子写）

```json
{"version": 1, "overrides": {"keepRuns": 100, "evidenceKeepDays": 7, "vacuumDatabases": true}}
```

- 可覆盖键（其余键忽略）：`keepRuns`、`keepTasks`、`keepDispatches`、`keepMessages`、`keepQueue`、`logKeepFiles`、`logArchiveDays`、`archiveKeepCount`、`archiveMaxAgeDays`、`backupKeepUpdater`、`backupKeepOthers`、`backupMaxAgeDays`、`bridgeStateMaxAgeDays`、`evidenceKeepDays`（均为 int，范围与 `retention._normalize_policy` / `data_governance._POLICY_RANGES` 一致；`keepRuns` 等沿用 retention 既有范围）、`vacuumDatabases`（bool）。
- 校验（保存时）：值类型不符（bool 不算 int、字符串等）或越界 → `RetentionServiceError(消息含键名与范围, "invalid_settings", 400)`。文件读取容错：缺失/损坏/非法字段 → 逐键忽略回退（不抛错）。
- 有效策略：`effective_policy()` = `_CONFIG["policy"]`（默认+环境变量）复制后叠加 `overrides`。`run_once`、`status_payload()["policy"]`、`GET /data/retention/settings` 的 `effective` 均使用它（每次 `run_once` 重新读取设置文件 → 保存后下次清理立即生效，无需重启）。
- 提供（`retention_service.py` 内，命名可等价）：`RETENTION_SETTINGS_FILENAME = "data-retention-settings.json"`、`load_retention_settings(state_dir) -> {"overrides": {...}}`、`save_retention_settings(state_dir, overrides) -> {...}`、`retention_settings_payload()`。

### A3. API（`retention_service.handle_http`，沿用既有 `/data/retention*` 钩子，不改 `bridge.py`）

- `GET /data/retention/settings`（也兼容 `/retention/settings`）→
  ```json
  {"ok": true, "settings": {
     "overrides": {...},
     "effective": {...有效策略（含 evidenceKeepDays）...},
     "defaults": {...可覆盖键的默认值...},
     "bounds": {"keepRuns": [min,max], ..., "evidenceKeepDays": [1,3650]},
     "settingsPath": "data-retention-settings.json"}}
  ```
- `POST /data/retention/settings`（也兼容 `/retention/settings`）：body `{"overrides": {...}}`（body 必须是 dict；`overrides` 缺失/非 dict → 400 `invalid_settings`；`overrides: {}` = 清除全部覆盖恢复默认）；成功 → `{"ok": true, "settings": <同 GET>}`；非法值 → 400 `invalid_settings`（消息含键名与范围）；非法 JSON → 400 `bad_request`（同现有习惯）；未授权 401 保持。
- 既有 `GET /data/retention`、`GET /data/retention/storage`、`POST /data/retention/run` 行为保持；`status_payload()["policy"]` 为有效策略。

### A4. 运行证据治理（`data_governance.py`）

- **快照**：新增类目 `evidence`（label「运行证据」，`actionable=true`，hint「清理超期终态运行（done / failed）的 diff / 输出证据（保留待审批运行）」）：读取 `state_dir/agent-office.db` 的 `run_evidence` 表：`bytes = SUM(LENGTH(CAST(content AS BLOB)) + LENGTH(COALESCE(binary, X'')))`，`files = count = 行数`；库不存在/表缺失/读失败 → 全 0（不抛错）。**注意不重复计入总量**：`totalBytes` / `totalFiles` 只汇总磁盘文件类目（`evidence` 的字节已包含在 `databases` 的 `agent-office.db` 里），即 `evidence` 类目参与展示但不计入 `totalBytes/totalFiles`。`categories` 顺序：`evidence` 放在 `databases` 之后、`bridgeState` 之前（或 `databases` 之后均可，但必须在 `other` 之前且 `other` 的顶层保留集不受影响）。
- **治理动作** `evidence`：`ACTIONABLE_CATEGORIES`（`_normalize_categories` 顺序）改为 `("archives", "backups", "bridgeState", "evidence", "databases")` —— `evidence` 必须在 `databases` 之前执行，使同一轮 VACUUM 能回收空间。
  - `_apply_evidence(root, policy, moment, dry_run)`：打开 `root/agent-office.db`（sqlite3，`timeout=15`；不存在 → 空报告）；候选条件：`run_evidence e LEFT JOIN runs r ON r.id = e.run_id WHERE (r.status IN ('done','failed') OR r.id IS NULL) AND e.created_at < cutoff`，`cutoff = (moment - evidenceKeepDays*86400)` 的 UTC ISO（`YYYY-MM-DDTHH:MM:SSZ`）。`waiting_approval` 及其他状态行永不入选。
  - 报告形状：`{"candidates": <int 候选行数>, "wouldDelete": <int>, "deleted": <int>, "bytes": <int 候选总字节>, "errors": []}`（dryRun：`deleted=0`、不删；非 dryRun：执行 `DELETE FROM run_evidence WHERE id IN (...)` 并 commit，`deleted=行数`，失败捕获 errors 不抛出）。
  - `apply_governance`：`reports`/`freed_by_section` 增加 `evidence`；`wouldFreeBytes` 增加 `evidence.bytes`；`freedBytes`（非 dryRun）增加证据实际删除字节；`errors` 汇总包含 evidence errors；返回新增 `"evidence": {...}` 字段。
- `retention_service._summary_report` 新增字段（缺失 0）：`evidenceWouldPrune`（`governance.evidence.wouldDelete`）、`evidencePruned`（`governance.evidence.deleted`）。
- 真实环境使用说明：`run_evidence` 删除只针对 `done/failed` 且超 `evidenceKeepDays` 的行；不生成额外备份（与日志轮转同属留存策略，dryRun 可先预览）。

### A5. `retention.py` 集成

- `apply_retention` 既有 `categories` 透传给 `apply_governance` 保持不变；governance 报告含 `evidence`；`report["governanceFreedBytes"]` / `report["governanceWouldFreeBytes"]` 已由 governance 的 freed/wouldFree 汇总（自然包含 evidence）。检查 `_empty_governance_report` 增加 `"evidence": {"candidates": 0, "wouldDelete": 0, "deleted": 0, "bytes": 0, "errors": []}`。

## B. 前端契约（T2270-2）

- `web/src/api/types.ts`：
  - `RetentionPolicySettings { overrides: Record<string, number | boolean>; effective: Record<string, number | boolean>; defaults: Record<string, number | boolean>; bounds: Record<string, [number, number]>; settingsPath?: string }`、`RetentionPolicySettingsResponse { ok: boolean; settings: RetentionPolicySettings }`；
  - `RetentionRunReport` 增加可选 `evidenceWouldPrune?: number; evidencePruned?: number;`；
  - （`WorktreeCleanupResponse` / `WorktreeCleanupPlan` 已有，勿改）。
- `web/src/api/client.ts`：`getRetentionSettings()` → GET `/data/retention/settings`；`setRetentionSettings(overrides: Record<string, number | boolean>)` → POST 同路径 body `{ overrides }`（timeout 15000）。工作树清理用既有 `cleanupWorkbenchWorktrees(body)`。
- `HealthPanel.tsx` 数据治理区（在 v2.26 的 `GovernanceSection` 基础上扩展，保留 v2.26 全部 testid/文案/行为）：
  1. **工作树释放**（当快照存在且 `worktrees.count > 0 || worktrees.bytes > 0` 时显示区域 `data-testid="data-governance-worktrees"`；否则可不渲染该区域）：
     - 说明「工作树占用较大时，可在此预览并释放已终结运行的工作树（与工作树看板同一套安全清理）」；
     - 按钮 `data-testid="data-governance-worktree-preview"`（「预览可释放」）→ `api.cleanupWorkbenchWorktrees({ dryRun: true })`（守卫函数存在）→ 报告 `data-testid="data-governance-worktree-report"`（role=status）：「可释放 {releaseWorktrees} 个工作树（{formatBytes(reclaimableBytes)}）、删除 {deleteBranches} 个分支；保留活跃运行 {keptActive} 个」（缺字段回退 `eligible`/`released` 等）；
     - 预览成功后启用 `data-testid="data-governance-worktree-run"`（「确认释放」）→ `api.cleanupWorkbenchWorktrees({ dryRun: false })` → 报告「已释放 {released} 个工作树、删除 {branchesDeleted} 个分支」→ 成功后重新加载存储快照（与保留状态）；运行中按钮 disabled + aria-busy；失败 `data-testid="data-governance-worktree-error"`（role=alert「工作树释放失败，请重试」/预览失败「工作树预览失败，请重试」）。
  2. **留存策略设置**（区域 `data-testid="data-governance-policy"`）：打开面板/刷新时 `api.getRetentionSettings()`（守卫存在）；加载中/失败状态（`data-testid="data-governance-policy-error"` 等，不阻塞存储快照与清理）。表单（数值 input，初始值取 `effective[key]`；显示在面板内展开区或常显均可，testid 必须在点击 `data-testid="data-governance-policy-open"`（「策略设置」）后可见——若常显则 open 按钮可省，但需保证以下 testid 唯一存在）：
     - `data-testid="retention-policy-keepRuns"`（编排运行保留数）
     - `data-testid="retention-policy-logKeepFiles"`（日志保留文件数）
     - `data-testid="retention-policy-logArchiveDays"`（日志归档天数）
     - `data-testid="retention-policy-archiveKeepCount"`（归档保留个数）
     - `data-testid="retention-policy-archiveMaxAgeDays"`（归档最大天数）
     - `data-testid="retention-policy-backupMaxAgeDays"`（备份最大天数）
     - `data-testid="retention-policy-bridgeStateMaxAgeDays"`（桥临时状态最大天数）
     - `data-testid="retention-policy-evidenceKeepDays"`（运行证据保留天数）
     - checkbox `data-testid="retention-policy-vacuumDatabases"`（清理后 VACUUM 数据库）
     - 保存 `data-testid="retention-policy-save"`：前端校验每个数字字段（空 → 视为使用默认/清除覆盖；非空必须为整数且在 `bounds` 内，越界/非法 → `data-testid="retention-policy-error"` 文案含「不合法」并不发请求）→ 仅提交与 `effective` 不同的键（`vacuumDatabases` 仅在与默认不同时提交；`overrides` 中未列出的键不提交 → 后端按 overrides 全量替换，所以必须提交完整差异集：等于默认值的键不放入 overrides）→ `api.setRetentionSettings(overrides)` → 成功显示 `data-testid="retention-policy-saved"`（role=status「策略已保存，下次清理生效」）并用返回的 effective 更新表单；失败 `retention-policy-error`「保存失败，请重试」。
     - `data-testid="retention-policy-reset"`（「恢复默认」）→ `api.setRetentionSettings({})` → 成功刷新表单与提示。
  3. **报告文案** `healthUtils.summarizeGovernanceReport`：预览在既有文案后追加（当 `evidenceWouldPrune > 0`）`；证据将清理 {n} 行`；执行追加（当 `evidencePruned > 0`）`、证据清理 {n} 行`（放在数据库 VACUUM 段之后、`；日志…` 之前或末尾均可，需在测试中断言）；既有文案在无证据字段时保持不变（兼容旧测试）。
  4. CSS 只用 `var(--ao-*)`；保留 v2.26 全部既有 testid（`data-governance-total`、`data-governance-category-*`、`data-governance-preview`、`data-governance-run`、`data-governance-report`、`data-governance-error` 等）与既有测试。

## C. 任务表（文件白名单互不重叠，可并行）

| Task | 执行 | 文件白名单 | 验收 |
|---|---|---|---|
| T2270-1 后端·管控 | Claude | `data_governance.py`、`retention.py`、`retention_service.py`、`tests/test_data_governance.py`、`tests/test_retention.py`、`tests/test_retention_service.py` | `python3 -m unittest tests.test_data_governance tests.test_retention tests.test_retention_service` + `bash scripts/check.sh` |
| T2270-2 前端·治理台管控 | Claude | `web/src/api/types.ts`、`web/src/api/client.ts`、`web/src/components/health/HealthPanel.tsx`、`HealthPanel.test.tsx`、`healthUtils.ts`、`healthUtils.test.ts`、`health.css` | `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check && pnpm --dir web test --run src/components/health src/components/mainsession && pnpm --dir web build` |

通用规则：Worker 只改白名单文件、不 commit/push；不联网；不碰真实 `~/.agent-office`；Python 3.9 语法；不改 `bridge.py`；CSS 只用 `var(--ao-*)`；保留既有 testid/可访问名/既有测试。

主线程发布：独立 worktree 手动 merge 两 Worker 分支 → 独立复验（全量 unittest / check-web）→ release-gate 3 轮 → 部署 → 真实入口走查（策略设置读写、证据治理预览、工作树释放区状态）+ 临时 state 完整状态切换 → 证据与 tag v2.27.0。
