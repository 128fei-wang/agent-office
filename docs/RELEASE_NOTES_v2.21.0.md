## Agent Office v2.21.0

**看见 AI 团队，把事做完。** 本地优先的多 Agent 编排工作台。

### 本次更新（自 v2.20.0 → v2.21.0）

- **旧 agent 日志归档**：`retention.archive_old_logs` 按数量（`logKeepFiles`，默认 120）与天数（`logArchiveDays`，默认 14）把旧日志归档为 `<state_dir>/archive/logs-<UTC>.tar.gz`：先写临时文件 + 原子替换（0600），重开校验成员数/名称/size 通过后才删除原文件；写入/校验失败不删任何原文件并清临时文件；单个删除失败记录错误并继续；`0/0` 关闭；dry_run 只报告。
- **接线与配置**：`apply_retention` 在每个日志目录轮转后执行归档并汇总 `logsArchived` / `logsWouldArchive` / `logsArchivedBytes` / `logsWouldArchiveBytes` / `logArchivePath` / `logArchiveBytes`；`retention_service` 增加 `AO_RETENTION_LOG_KEEP_FILES` / `AO_RETENTION_LOG_ARCHIVE_DAYS` 与 `/data/retention` 字段；`docs/RETENTION.md` 补「旧日志归档」与恢复方法。
- **实测**：本机 `code/logs` 507.3 MB/478 文件 → 378.4 MB/157 文件（归档 321 个 `.log`，24.1 MB tar.gz）。
- **验证**：`python3 -m unittest discover -s tests` 1258 项 OK；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1661 项 Vitest、lint 0 error / 0 warning、20 套真实 bridge E2E）；`release-gate` 3/3 PASS；真机 `/data/retention` dryRun/confirm 校验。证据：`docs/evidence/workbench/v2.21.0/`。
