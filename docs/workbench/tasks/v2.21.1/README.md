# v2.21.1 · 瘦身 follow-up：旧日志归档纳入轮转备份 `*.log.N`（任务单）

> 来源：v2.21.0 真机执行后：`code/logs` 仍有 37 个 `.log.1` 轮转备份（329.6 MB），`archive_old_logs` 只匹配 `*.log`。本版把数字轮转备份纳入归档候选（先归档校验再删除，语义不变）。
>
> 分支 `feature/v2.21.1-log-archive-rotated`（基线 `dev` v2.21.0 `407eae6`）。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2211-1 | [T2211-1_log_archive_rotated.md](T2211-1_log_archive_rotated.md) | Claude | `retention.py`、`tests/test_retention.py`、`docs/RETENTION.md` | `python3 -m unittest tests.test_retention tests.test_retention_service` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试只用 `TemporaryDirectory`、不碰真实 `~/.agent-office`；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.21.1 / 部署 / 真实入口复测（`/data/retention` dryRun + 确认归档后 `.log.1` 归档、`code/logs` 体积继续下降）。
