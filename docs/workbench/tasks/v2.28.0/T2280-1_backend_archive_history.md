# T2280-1 · 后端：待验收/审批资源自动归档 + 治理历史曲线

先读 `docs/workbench/tasks/v2.28.0/README.md` 的 §A（A1–A7），严格按契约实现。只改以下文件，不 commit / 不 push，不碰真实 `~/.agent-office`（测试全部临时目录）：

- `data_governance.py`
- `retention.py`
- `retention_service.py`
- `tests/test_data_governance.py`
- `tests/test_retention.py`
- `tests/test_retention_service.py`

## 要点

1. **新策略键** `approvalLogArchiveDays`（默认 7，0..365）与 `approvalWorktreeArchiveDays`（默认 14，0..365）：贯穿 `GOVERNANCE_DEFAULTS` / `_POLICY_RANGES`、`retention.DEFAULT_POLICY` / `_POLICY_ALIASES` / `_normalize_policy`、`retention_service.policy_from_env`（两个新 env）以及 v2.27 留存策略设置（可覆盖键/defaults/bounds/校验）。
2. **候选**：`agent-office.db` `runs` 表 `status='waiting_approval'` 且 `started_at` 超过天数（ISO 解析；`worktree_path` basename 作前缀；库/表缺失 → 无候选不抛错）。
3. **日志归档** `approvalLogs`（A3）：`log_dir` 下 `<basename>-*` 普通文件 → `archive/logs-<stamp>.tar.gz`（重名 `-2`…）→ 校验成员齐全+大小一致 → 才 unlink 原始文件；dryRun 只列候选不写不删；错误进 `errors` 不抛出。
4. **工作树归档** `approvalWorktrees`（A4）：仅 `state_dir/code/worktrees/` 之下且存在的候选目录 → `archive/worktrees-<stamp>.tar.gz`（arcname `worktrees/<basename>/...`；排除任意层级 `node_modules`、`__pycache__`、`.vite`、`dist`、`.git`、符号链接）→ 校验成员齐全且解压字节一致 → 才 `shutil.rmtree`；不调用 git、不删分支；错误保留目录进 errors。
5. **集成**（A5）：`apply_retention` 在 `categories` 为 None/空或包含 `"approval"` 时执行 approval（logs → worktrees），置于 state/log 之后、governance 之前；报告新增 `approval: {logs, worktrees}`；`_summary_report` 新字段 `approvalLogsArchived/approvalLogsWouldArchive/approvalWorktreesArchived/approvalWorktreesWouldArchive/approvalFreedBytes/approvalWouldFreeBytes/approvalLogsArchivePath/approvalWorktreesArchivePath`（定义见 A5）。
6. **历史曲线**（A6）：`data-governance-history.json`（v1，0600，上限 90）；`load_governance_history` / `append_governance_history` / `governance_history(limit=30)`（升序）；`GET /data/retention/storage` 记录节流 snapshot 条目（空/上次非 snapshot/≥300s）并在响应加 `"history"`；`run_once` 非 dryRun 且总量/清理有变化时追加 `cleanup` 条目（前后快照法，`freedBytes=max(0, before-after)`）；dryRun 绝不写历史；历史写失败不影响清理。
7. 不改 `bridge.py`；保持 v2.27.0 全部既有测试通过（如需按新契约更新本文件白名单内测试）。

## 测试必须覆盖

`tests/test_data_governance.py`：
- 历史：load 空/损坏容错；append 追加、上限 90 裁剪、0600；governance_history(limit) 升序；快照记录辅助若在 governance 层。

`tests/test_retention.py`：
- 策略键默认 7/14、别名、越界规范化。
- approval logs：构造临时 state（`agent-office.db` 用 `agentdb.init_schema` + `create_run` + `set_run_status(..., 'waiting_approval')`，并把 `started_at` 更新为旧 ISO；或直接建最小表结构）与 `code/logs` 文件：超期 waiting 运行的 `cr-x-agent.log`/`cr-x.log` 入选；未超期 waiting 日志不入选；done/running 运行日志不入选；非前缀日志不入选；dryRun 不建归档不删文件、报告 `wouldArchive/bytes`；非 dryRun 生成 `archive/logs-*.tar.gz`（tar 内成员与内容一致）且原文件删除、`archived/bytes/archivePath/archiveBytes` 正确；`approvalLogArchiveDays=0` 关闭；`categories=["databases"]` 跳过 approval、`categories=["approval"]` 执行 approval（且不跑 governance 的 archives/backups）；错误捕获不抛出。
- approval worktrees：临时 `code/worktrees/cr-old` 含普通文件与 `web/node_modules/x`、`.git`、`dist/a.js`、`__pycache__/x.pyc`、符号链接；超期 waiting 运行 → 归档 tar 包含普通文件且**不含**排除项与符号链接，原目录被删、`archived/bytes/archivePath/archiveBytes` 正确；dryRun 不建归档不删目录；未超期 waiting / non-waiting / 不在 `code/worktrees` 下的路径（如 state 外目录）不动；`approvalWorktreeArchiveDays=0` 关闭；`archive/worktrees-*.tar.gz` 重名不覆盖（第二次带 `-2`）。

`tests/test_retention_service.py`：
- 设置：新键在 defaults/bounds/effective/overrides 中；保存 `approvalLogArchiveDays=1` 等生效；非法（-1/366/字符串）→ 400 `invalid_settings`。
- 摘要：`_summary_report` 新字段（有值/缺省 0/空串）。
- `run_once(dry_run=True)` 不写历史、不建归档/不删；`run_once(confirm=True)` 归档审批日志/工作树后摘要字段正确 + 追加 `cleanup` 历史条目（`totalBytes` 为清理后、`freedBytes>0`、`categories` 含 key）；无变化（全空 state）的 confirm 不追加 cleanup 条目；`handle_http GET /data/retention/storage` 响应含 `history` 且节流（连续两次 GET 只 1 条 snapshot；用可选 now/monkeypatch 或时间参数验证 ≥300s 后再加一条——如实现不方便可只测「响应含 history」与 throttle 函数行为）。

## 验收命令

```bash
python3 -m unittest tests.test_data_governance tests.test_retention tests.test_retention_service
bash scripts/check.sh
```

完成后回复：改了哪些文件、关键实现点、测试数量与结果、遗留问题（如有）。
