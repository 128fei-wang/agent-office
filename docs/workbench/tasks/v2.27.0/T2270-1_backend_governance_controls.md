# T2270-1 · 后端：治理二期管控（留存策略设置 + 运行证据治理）

先读 `docs/workbench/tasks/v2.27.0/README.md` 的 §A（A1–A5），严格按契约实现。只改以下文件，不 commit / 不 push，不碰真实 `~/.agent-office`（测试全部临时目录）：

- `data_governance.py`
- `retention.py`
- `retention_service.py`
- `tests/test_data_governance.py`
- `tests/test_retention.py`
- `tests/test_retention_service.py`

## 要点

1. **策略新键**：`evidenceKeepDays`（默认 14，1..3650）贯穿 `retention.DEFAULT_POLICY`/`_POLICY_ALIASES`/`_normalize_policy`、`data_governance.GOVERNANCE_DEFAULTS`/`_POLICY_RANGES`、`retention_service.policy_from_env`（`AO_RETENTION_EVIDENCE_KEEP_DAYS`）。
2. **留存策略设置文件** `data-retention-settings.json`（v1，0600，原子写；`load_retention_settings` / `save_retention_settings` / `effective_policy()` / `retention_settings_payload()`）：可覆盖键见 README §A2；严格校验（类型/范围，错误 `RetentionServiceError(..., "invalid_settings", 400)`）；读取容错忽略非法键；`run_once`、`status_payload["policy"]`、GET settings 用有效策略（每次 run_once 重新读文件）。注意 `_CONFIG` 的 state_dir 获取方式（未配置时 503 `not_configured`）。
3. **API**：`GET/POST /data/retention/settings`（含 `/retention/settings` 兼容路径）；POST body 非 dict / 缺 `overrides` / `overrides` 非 dict → 400 `invalid_settings`；非法 JSON → 400 `bad_request`；未授权 401 保持。既有路由保持。
4. **运行证据治理**（`data_governance.py`）：
   - 快照新增 `evidence` 类目（bytes/rows 从 `agent-office.db` 的 `run_evidence` 统计；缺失/不可读 → 0；**不计入 `totalBytes/totalFiles`**，避免与 `databases` 重复）。
   - `ACTIONABLE_CATEGORIES` = `("archives", "backups", "bridgeState", "evidence", "databases")`（evidence 在 databases 前）。
   - `_apply_evidence`：候选 = `run_evidence e LEFT JOIN runs r ON r.id=e.run_id WHERE (r.status IN ('done','failed') OR r.id IS NULL) AND e.created_at < cutoff`；dryRun 只统计不删；非 dryRun DELETE 并 commit；报告 `{"candidates": int, "wouldDelete": int, "deleted": int, "bytes": int, "errors": []}`。
   - `apply_governance` 报告新增 `evidence`，`wouldFreeBytes`/`freedBytes`/`errors` 汇总包含它；`_empty_governance_report` 增加 evidence 空报告。
5. **摘要**：`retention_service._summary_report` 新增 `evidenceWouldPrune` / `evidencePruned`。
6. 不改 `bridge.py`；保持 v2.26.0 全部既有测试通过（如有断言报告字段/键顺序，按新契约更新本文件白名单内的测试）。

## 测试必须覆盖

`tests/test_data_governance.py`：
- `evidence` 快照：临时 state 建 `agent-office.db`（`runs(id,status)` 与 `run_evidence(id,run_id,kind,content,binary,collected_by,created_at)` 最小表即可，或复用 agentdb）→ bytes/rows 正确；库不存在/无表 → 0；`totalBytes` 不含 evidence 字节且与磁盘文件合计一致；`categories` 含 `evidence` 且 `actionable=true`。
- `apply_governance` evidence：done 且超 `evidenceKeepDays` 的行入选；failed 超期入选；`waiting_approval` 超期不入选；未超期不入选；孤儿行（run 不存在）超期入选；dryRun 不删且 `wouldDelete`/`bytes` 正确、`freedBytes==0`；非 dryRun 删除并返回 `deleted` 与字节；`categories=["databases"]` 不删证据；`categories=["evidence"]` 不 VACUUM；默认（全类别）同一轮 evidence 删除后 databases 的 `bytesAfter < bytesBefore`（造带空闲页的 db）；`evidenceKeepDays` 边界（1/3650 钳制或校验）；证据 errors 捕获（如只读/损坏 db 不抛出，进 errors）。
- `retention.DEFAULT_POLICY["evidenceKeepDays"] == 14`；`_normalize_policy` 对非法值规范/拒绝风格与既有键一致。

`tests/test_retention.py`：`apply_retention` 报告 `governance.evidence` 存在、`governanceFreedBytes/governanceWouldFreeBytes` 包含证据字节；`_empty_governance_report` 的 evidence 字段。

`tests/test_retention_service.py`：
- 设置读写：默认 `overrides={}`；保存部分键 → 读回一致、`effective` 覆盖生效、`defaults`/`bounds` 包含暴露键（至少 `keepRuns`、`logKeepFiles`、`logArchiveDays`、`archiveKeepCount`、`archiveMaxAgeDays`、`backupMaxAgeDays`、`bridgeStateMaxAgeDays`、`evidenceKeepDays`、`vacuumDatabases`）；保存 `{}` 清除覆盖；非法值（字符串/越界/bool 当 int/vacuumDatabases 非 bool）→ `invalid_settings` 400；未知键忽略；损坏文件忽略；文件 0600。
- 生效链路：保存 `evidenceKeepDays=1` 后 `run_once(dryRun=True)`（或 `status_payload()["policy"]`）反映新值且报告 `evidenceWouldPrune` 计入超 1 天的 done 证据；`run_once` 后改设置无需重新 configure 即生效。
- `_summary_report` 新字段（缺失 0、有值透传）；`handle_http`（沿用既有 fake handler 方式）：GET/POST `/data/retention/settings` 成功/校验失败/401/坏 JSON；既有 GET/POST 路由不回归。

## 验收命令

```bash
python3 -m unittest tests.test_data_governance tests.test_retention tests.test_retention_service
bash scripts/check.sh
```

完成后回复：改了哪些文件、关键实现点、测试数量与结果、遗留问题（如有）。
