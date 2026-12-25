# T2210-1 · retention 旧 agent 日志归档（按数量 + 按天数；先归档校验再移除原文件）

## 背景（瘦身盘点 S1/S2）
`~/.agent-office/code/logs` 现有约 475 个文件 / 496 MB（197 个 code run 的 `cr-*-agent.log` / `-setup.log` / `.log`）。现有 retention 只做单文件轮转（`logMaxBytes=5MB`，仅 >5MB 的文件被轮转）+ `maxLogFiles` 只是「每轮最多处理 N 个」的遍历上限，**没有按数量/天数的归档**，因此大量 1–5 MB 的单 run 日志长期累积。目标：给 retention 增加「旧日志先打包归档、校验无误后再移除原文件」的能力，默认保留最新 120 个文件 / 14 天内日志，其余归档为 `~/.agent-office/archive/logs-<stamp>.tar.gz`。

## 文件白名单
- `retention.py`
- `retention_service.py`
- `tests/test_retention.py`
- `tests/test_retention_service.py`
- `docs/RETENTION.md`

不改其它文件；不动 `bridge.py`；不碰真实 `~/.agent-office`（测试只用 `TemporaryDirectory`）；Python 3.9 语法。

## 要求

### 1. `retention.py` 策略键
- 新增常量：`DEFAULT_LOG_KEEP_FILES = 120`、`DEFAULT_LOG_ARCHIVE_DAYS = 14`。
- `DEFAULT_POLICY` 增加 `"logKeepFiles": DEFAULT_LOG_KEEP_FILES`、`"logArchiveDays": DEFAULT_LOG_ARCHIVE_DAYS`；`_POLICY_ALIASES` 支持别名（如 `log_keep_files` / `logArchiveKeep`；`log_archive_days` / `logMaxAgeDays`）。
- `_normalize_policy` 对两键做 `_coerce_limit`（非负整数；`logArchiveDays` 允许 0；`logKeepFiles` 允许 0 = 不做数量归档）；`_policy_json` 自动包含。
- 语义：对 `log_dir` 下匹配 `logPatterns`（默认 `*.log`）的普通文件，按 `mtime` 降序（同 mtime 按文件名升序）排序：
  - 前 `logKeepFiles` 个为「保留」；其余命中数量阈值进入归档集；
  - `logArchiveDays > 0` 时，`mtime < now - logArchiveDays*86400` 的文件即使在前 N 个也进入归档集；
  - `logKeepFiles == 0` 且 `logArchiveDays == 0` → 不归档（行为与 v2.20.0 完全一致）。
  - 跳过符号链接、目录、非普通文件、不匹配文件；`*.log.1` 等轮转备份不匹配 `*.log`，不受影响。

### 2. 新公开函数 `archive_old_logs`
```python
archive_old_logs(log_dir, archive_dir, *, keep_files=DEFAULT_LOG_KEEP_FILES,
                 archive_days=DEFAULT_LOG_ARCHIVE_DAYS,
                 patterns=DEFAULT_LOG_PATTERNS, now=None, dry_run=False) -> dict
```
- 归档集为空 → 不创建目录/tar，`ok=True`、`archived=0`、`archivePath=""`。
- 非空且非 `dry_run`：
  - 创建 `archive_dir`（按 retention 现有私有目录约定，尽量 0700；已存在则沿用）；归档文件 `logs-<UTC YYYYMMDDTHHMMSSZ>.tar.gz`（重名递增后缀），先写 `*.tmp` 再 `os.replace` 原子落盘，文件权限 0600；`tarfile.open(..., "w:gz")`，`arcname` 只用文件名（防路径穿越）。
  - **写入后重新打开归档校验**：成员数 == 预期文件数，且每个成员 size == 原文件 `lstat().st_size`，成员名集合一致；校验通过才逐个 `os.unlink` 原文件。
  - 校验失败 / 写归档异常：不得删除任何原文件；`ok=False`，`errors` + `errorDetails`（`stage: "log_archive"`、`code` 如 `log_archive_failed` / `log_archive_verify_failed`）；已写入的残留 tmp 清理。
  - 单个原文件删除失败：记录错误进 `errors`（继续删除其余已校验归档成功的文件）；已删/未删在 `files` 里如实反映。
- `dry_run=True`：不创建目录、不写 tar、不删文件；给出 `wouldArchive`（数量）、`wouldArchiveBytes`、`plannedArchivePath`。
- 返回 dict 至少含：`ok, logDir, archiveDir, dryRun, keepFiles, archiveDays, matched, kept, archived, archivedBytes, wouldArchive, wouldArchiveBytes, archivePath, files, errors, errorDetails`；`files` 为 `[{name, bytes, action: "archived"|"would_archive"|"kept"}]`（按归档优先/保留顺序稳定即可）。

### 3. `apply_retention` 接线
- 每个 log 目录：先跑现有 `_prune_log_dir_impl`（轮转，行为不变），再调用 `archive_old_logs(directory, Path(state_dir) / "archive", keep_files=normalized["logKeepFiles"], archive_days=normalized["logArchiveDays"], patterns=normalized["logPatterns"], now=moment, dry_run=dry_run)`；把归档报告挂到该目录的 `log_report["archive"]`（异常隔离，失败进 `errors`/`errorDetails`，不阻断 state 归档与轮转）。
- 顶层汇总新增：`logsArchived`、`logsWouldArchive`、`logsArchivedBytes`、`logsWouldArchiveBytes`、`logArchivePath`（有归档时路径；无则 `""`）。`totalBytesBefore` 计入 `archivedBytes`（dry_run 用 `wouldArchiveBytes`）；`totalBytesAfter` 计入实际生成的归档文件大小（dry_run 不变）；保持既有 `bytesBefore/bytesAfter/bytesSaved` 字段语义与现有测试通过。
- 报告顶层字段保持向后兼容（不删既有键）。

### 4. `retention_service.py`
- `policy_from_env` 增加 `"logKeepFiles": "AO_RETENTION_LOG_KEEP_FILES"`、`"logArchiveDays": "AO_RETENTION_LOG_ARCHIVE_DAYS"` 映射。
- `_summary_report` 增加 `logsArchived`、`logsWouldArchive`、`logArchiveBytes`、`logArchivePath`（缺省 0/""）；`/data/retention` 与 `/data/retention/run`（dryRun/confirm）语义不变。

### 5. 测试（`tests/test_retention.py`、`tests/test_retention_service.py`，全部 `TemporaryDirectory`）
- 新函数：保留最新 N、归档其余（原文件被删、tar.gz 内可读回字节一致、`archived/archivedBytes/kept` 正确）。
- 天数阈值：用 `os.utime` 设 mtime，老文件即使在前 N 也被归档；新文件保留。
- `dry_run`：不产生目录/文件变化，报告 `wouldArchive`/`wouldArchiveBytes`/`plannedArchivePath`。
- 符号链接 / 子目录 / 非匹配文件跳过不动；`0/0` 不归档。
- 失败安全：mock 写入或校验失败（如让成员 size 不符）→ 原文件全部仍在、`ok=False`、`errors` 非空。
- `apply_retention`：state + 轮转 + 归档组合；dry_run 不写；新增汇总字段正确；既有 `prune_log_dir` / `apply_retention` 用例全部保持通过。
- `retention_service`：`policy_from_env` 读取新 env；`_summary_report`/status 含新字段；HTTP dry-run/confirm 用例保持通过。
- `docs/RETENTION.md` 补「旧日志归档」章节（默认 120 文件 / 14 天、归档路径、tar.gz 校验后才删除、dry_run、env 变量、恢复方法）。

## 验收命令
- `python3 -m unittest tests.test_retention tests.test_retention_service`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 归档安全与失败回滚说明 / 未完成与风险 / 需主线程接线事项。
