# T2150-2 · 清理预演 `plan` 增加 `reclaimableBytes`（将释放的 worktree 目录大小，尽力估算）

## 背景
清理预演（dryRun `plan`）已给出可释放 worktree / 可删除分支数；「尚未完成」清单里有「不估算释放字节」。用户在点「确认清理」前想知道能腾出多少空间。

## 目标（只改 `code_cleanup.py`、`tests/test_worktree_cleanup.py`）
1. 新增模块级函数：
   ```python
   def _directory_size(path):
       """Best-effort total size in bytes of a directory tree (no symlink following)."""
   ```
   - `path` 为空、非字符串或 `os.path.isdir(path)` 为 False → 返回 0。
   - `os.walk(path, followlinks=False)`；对每个文件名 `os.lstat(os.path.join(root, name))`，仅当 `stat.S_ISREG(st.st_mode)` 时 `total += st.st_size`（不跟随符号链接；单个文件 `OSError` 跳过；整体异常返回已累计值）。
   - 顶部新增 `import stat`。
2. `cleanup_worktrees` dryRun 循环：模拟成功且 `simulation.get("worktree") == "release"` 时累加 `plan_reclaimable_bytes += _directory_size(run.get("worktree"))`（非 release 不加）。
3. `result["plan"]` 增加 `"reclaimableBytes": plan_reclaimable_bytes`（放在 `absentBranches` 之后）。
4. 不改 `_simulate_run` 的返回结构（`SimulateRunTest` 的精确相等断言保持通过）；执行路径不返回 `reclaimableBytes`；其它字段不变。

## 现有基础（先读）
- `code_cleanup.py`：`_simulate_run`（~131 行）、dryRun 主循环（~292-318 行）、`result["plan"]` 组装（~406-418 行）。
- `tests/test_worktree_cleanup.py`：`FakeInspectStore`、`inspection(...)` 帮助函数、`SimulateRunTest`、`DryRunPlanTest`（`test_dry_run_returns_plan_and_is_read_only` 等）。

## 测试要求（`tests/test_worktree_cleanup.py` 增补）
1. `_directory_size`：`tempfile.TemporaryDirectory` 建嵌套目录与文件（已知字节数），加一个符号链接指向外部文件 → 返回值等于普通文件字节之和（符号链接不计、不跟随）；`_directory_size(None)`、`_directory_size("/nonexistent/xyz")` → 0。
2. `DryRunPlanTest` 新增：一个 run 的 `worktree` 指向真实临时目录（含文件），FakeInspectStore 给 `exists=True, registered=True, reasons=[]` + 分支 delete → `plan["releaseWorktrees"] == 1`、`plan["reclaimableBytes"] == <目录字节数>`；再加一个 retained 的 run → `reclaimableBytes` 只计 release 的。
3. 现有 `DryRunPlanTest`/`CleanupWorktreesTest` 用例：断言 `plan["reclaimableBytes"]`（无真实目录的 run → 0；`run_row` 的 `/tmp/nonexistent/...` → 0）；无 `plan` 的路径（非 dryRun / FakeStore 无 inspect）不出现 `reclaimableBytes`。
4. 全部现有测试保持通过。

## 验收命令
- `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup tests.test_stale_worktree_cleanup 2>&1 | tail -4`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
