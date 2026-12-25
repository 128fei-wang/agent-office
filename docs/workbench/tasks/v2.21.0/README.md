# v2.21.0 · 瘦身：retention 旧 agent 日志归档（按数量 + 按天数，先归档校验再移除）（任务单）

> 来源：2026-12-25 瘦身盘点 S1/S2。`~/.agent-office/code/logs` 475 文件 / ~496 MB；现有 retention 只有单文件轮转（>5MB）与 `maxLogFiles` 遍历上限，没有按数量/天数的归档，导致单 run 小日志长期累积。
>
> 分支 `feature/v2.21.0-log-archive`（基线 `dev` v2.20.0）。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2210-1 | [T2210-1_log_archive.md](T2210-1_log_archive.md) | Claude | `retention.py`、`retention_service.py`、`tests/test_retention.py`、`tests/test_retention_service.py`、`docs/RETENTION.md` | `python3 -m unittest tests.test_retention tests.test_retention_service` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试只用 `TemporaryDirectory`、不碰真实 `~/.agent-office`；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.21.0 / 部署 / 真实入口复测（`/data/retention` dryRun 报告 + 执行归档后 `code/logs` 体积下降与 `archive/logs-*.tar.gz` 可校验）。
