# T2211-1 · 旧日志归档纳入轮转备份 `*.log.N`（.log.1 / .log.2 …）

## 背景（瘦身盘点 S1/S2 follow-up）
v2.21.0 `archive_old_logs` 只匹配 `*.log`；真机执行（2026-12-25 13:28）归档 321 个 `.log` 后，`~/.agent-office/code/logs` 仍有 37 个 `.log.1` 轮转备份（329.6 MB，来自 retention 单文件轮转 `logMaxBytes=5MB`）。需要把「与 patterns 匹配文件的数字轮转备份」也纳入归档候选（如 `cr-xxx-agent.log.1` / `.log.2` / `.log.3`），继续保持先归档校验再删除与失败安全语义。

## 文件白名单
- `retention.py`
- `tests/test_retention.py`
- `docs/RETENTION.md`

不改其它文件；`_prune_log_dir_impl` / `prune_log_dir` 的轮转行为与匹配规则不变（不能把 `.log.1` 再轮转成 `.log.1.1`）。

## 要求
1. `retention.py`：
   - `archive_old_logs` 的候选匹配扩展为：文件名匹配任一 pattern（默认 `*.log`），**或** 形如 `<base>.<正整数>` 且 `<base>` 匹配任一 pattern（等价于：切出最后一个 `.` 后后缀全为数字且 `int(rest) >= 1`；`.log.0`、`.log.tmp`、`.log.bak`、`.log.1.gz` 都不算）。
   - 其余逻辑不变：按 mtime 降序（同 mtime 文件名升序）排序；前 `logKeepFiles` 个保留；`logArchiveDays > 0` 时 mtime 早于阈值的即使在前 N 个也归档；`0/0` 不归档；跳过符号链接/目录/非普通文件；归档写入/校验/失败清理/删除与 dry_run 行为完全沿用 v2.21.0。
   - 可抽一个内部辅助函数（如 `_log_archive_name_matches(name, patterns)`）便于测试；不改变公开签名/返回字段。
   - 更新 `archive_old_logs` docstring/注释；`apply_retention` 调用无需改动。
2. `docs/RETENTION.md`：把「`*.log.1` 等轮转备份不匹配 `*.log`，不受影响」改为：归档候选 = 匹配 `logPatterns` 的文件 + 其数字轮转备份（`*.log.1` / `.2` …）；轮转函数本身仍只作用于 `*.log`。恢复方法说明 tar 内成员名仍为原文件名（如 `cr-x-agent.log.1`）。
3. 测试（`tests/test_retention.py`）：
   - 新增：`old.log.1` / `old.log.2` 超出 `keep_files` → 被归档并删除原文件，tar 成员含 `.log.1` / `.log.2` 且字节一致；保留窗口内的 `.log.1` 保留。
   - 新增：`archive_days` 阈值下老的 `.log.1` 即使在前 N 个也归档。
   - 新增：`.log.tmp` / `.log.bak` / `.log.0` / `.log.1.gz` 不匹配、保持原样；符号链接 `.log.1` 仍跳过。
   - 既有测试若有把 `.log.1` 当「不匹配」样例的（如 `test_archive_skips_symlinks_directories_and_non_matching`），按新语义调整并在交付说明列出原因。
   - `prune_log_dir` / `rotate_log_file` 全部既有用例保持通过（轮转不处理 `.log.1`）。
4. 其它不变；Python 3.9；不碰真实 `~/.agent-office`（测试只用 `TemporaryDirectory`）。

## 验收命令
- `python3 -m unittest tests.test_retention tests.test_retention_service`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 匹配规则与测试清单 / 未完成与风险 / 需主线程接线事项。
