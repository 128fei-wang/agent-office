# T2250-1 · 后端：数据膨胀治理（存储快照 + 留存扩展）

先读 `docs/workbench/tasks/v2.25.0/README.md` 的 §A（A1–A4），严格按契约实现。只改以下文件，不 commit / 不 push，不碰真实 `~/.agent-office`（测试全用临时目录）：

- `data_governance.py`（新）
- `retention.py`
- `retention_service.py`
- `scripts/check.sh`（仅把 `data_governance.py` 加进 Python 编译清单，不改其它）
- `tests/test_data_governance.py`（新）
- `tests/test_retention.py`
- `tests/test_retention_service.py`

## 要点

1. `data_governance.py`：`GOVERNANCE_DEFAULTS`、`storage_snapshot`、`apply_governance`（archives / backups / bridgeStates / databases 四类动作 + `categories` 过滤 + 保守候选规则 + dryRun 零破坏 + `freedBytes`/`wouldFreeBytes`）。只用标准库（os/json/sqlite3/shutil/time/pathlib/datetime）。
2. `retention.py`：策略键与校验（A1）、`apply_retention(..., categories=None)` 集成 governance 报告字段（A3）；保持既有测试语义与错误处理风格。
3. `retention_service.py`：env 映射、`run_once(..., categories=None)`、`_summary_report` 新字段、`GET /data/retention/storage`、`POST /data/retention/run` 透传 `categories`（A4）。
4. 不改 `bridge.py`；不改变已有报告字段含义；不新增依赖。

## 测试必须覆盖

`tests/test_data_governance.py`：
- `storage_snapshot`：在临时 state 里造 worktrees（2 个子目录 + 文件）、logs、archive（含 orchestration-* 与 logs-*.tar.gz）、backups（updater 目录含 meta.json + 普通 .gz 文件）、agent-sessions、uploads、deliveries、orchestration.json、`app.db`（+ `-wal`）、`.bridge-state-old.json`、`.bridge-state-new.json`、permissions 文件 → 校验各类 `bytes/files/count/actionable/hint`、`totalBytes ≥ 各类之和`、缺失目录也返回 0 项、不跟随 symlink。
- `apply_governance` archives：同前缀 5 个文件，`archiveKeepCount=2, archiveMaxAgeDays=10`，其中 3 个超龄（超个数且超龄）→ 候选仅同时满足两个条件的；新文件即使排名靠后也不删；dryRun 不删且 `freedBytes==0`、`wouldFreeBytes>0`；真删后 `freedBytes>0`；`categories=["backups"]` 不碰 archives。
- backups：最新 updater 备份（含 meta.json）即使超龄也不删；旧 updater 备份超龄且排名 > keepUpdater → 删；未超龄不删；其它备份保留最新 N、超龄且超 N 才删；dryRun 不删。
- bridgeStates：超龄 `.bridge-state-*.json` 删/候选；未超龄与 `bridge-state.json` 不动。
- databases：VACUUM dryRun 不执行（vacuumed=0，bytes 不变）；真实创建带空闲页的 sqlite（建表插多行 → 删除大半 → 记录 free pages）→ 运行后 `vacuumed>=1` 且 `bytesAfter <= bytesBefore`（若有空闲页则更小）；损坏/不是 sqlite 的 .db 记 errors 不抛出。
- `freedBytes`/`wouldFreeBytes`/`ok` 语义；`apply_retention` 集成：report 含 `governance`、`governanceFreedBytes`、`governanceWouldFreeBytes`，governance errors 使 `ok=false` 但 state/log 仍执行；policy 新键非法值规范化。
- `tests/test_retention_service.py`：`_summary_report` 新字段（0 默认与有值）；`run_once(dry_run=True)` 不删文件；`run_once(confirm=True, categories=[...])` 过滤生效；`handle_http` 用现有测试的 fake handler 方式验证 `GET /data/retention/storage` 返回 `{"ok": true, "storage": ...}`、`POST /data/retention/run` 透传 `categories`、无浏览器会话 401 保持。

## 验收命令

```bash
python3 -m unittest tests.test_data_governance tests.test_retention tests.test_retention_service
bash scripts/check.sh
```

完成后回复：改了哪些文件、关键实现点、测试数量与结果、遗留问题（如有）。
