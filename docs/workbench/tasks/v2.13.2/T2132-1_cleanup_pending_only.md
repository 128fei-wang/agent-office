# T2132-1 · 清理预演/执行只统计「还有本地工作树目录或分支」的 run（新增 `alreadyClean`）

## 背景（实机功能测试发现）
本机已把全部旧 worktree / `ao/cr-*` 分支清完（`code/worktrees` 0 个目录、0 个分支），但工作树看板点「清理旧工作树」预览仍显示「可清理 167 个已结束运行的工作树与分支」，点确认还要空跑 74 秒（167 个终态 run 每个都去调用 `release_run_worktree` 再 `delete_run_branch`，最后返回全部已释放/已删除/保留 0）。

## 目标
`code_cleanup.py`：对通过状态与 `keep_days` 过滤的候选 run，再判断它是否**真的还有本地对象**（worktree 目录存在，或 branch 仍存在）；没有的计为 `alreadyClean` 并跳过（不再计入 `eligible`、不再调用 store 的写原语）。新增 `_has_local_work(store, run)` 辅助函数。summary 增加 `alreadyClean` 字段（dry-run 与执行都返回）。

## 现有基础（先读）
- `code_cleanup.py`：`cleanup_worktrees(store, *, dry_run=False, keep_days=0, now=None, released_by="cleanup")`；主循环：状态非终态 → `kept_active += 1`；`keep_days` 过滤 → `kept_recent += 1`；然后 `eligible += 1; _bump(by_status, status)`；`if dry_run: continue`；执行时 `store.release_run_worktree(run_id, reason="cleanup", released_by=...)` → 若 released 再 `store.delete_run_branch(run_id, released_by=..., allow_merged_unpushed=True)`。
- `code_workspace.py` `CodeWorkspaceStore` 的内部方法（只读调用，不改它）：`_workspace_repo_for_run(run) -> (repo, repo_error)`、`_git(repo, *args, timeout=30)` 返回 CompletedProcess（有 `.returncode` / `.stdout`）、`_resolved_path(value)`。public run 字段：`worktree`（路径字符串）、`branch`（如 `ao/cr-xxxx`）、`branchCleanupState`（'deleted' 等）、`worktreeState`（'released' / 'retained'）。
- `tests/test_worktree_cleanup.py`：内存 FakeStore 与各用例（构造的 run 可能只有部分字段，注意保持现有用例全过）。
- `tests/test_merged_branch_cleanup.py`：真实临时 git 仓库 + CodeWorkspaceStore 的写法可参考。

## 文件白名单
- 改 `code_cleanup.py`、`tests/test_worktree_cleanup.py`
- 不改其它文件（`worktree_board.py`、`code_workspace.py`、`bridge.py` 均不改）

## 接口契约
```python
def _has_local_work(store, run) -> bool:
    """True if the run still has a worktree directory on disk or its branch exists."""
```
规则：
- `wt = str(run.get("worktree") or "")`；若 `wt` 且 `os.path.isdir(wt)` → `True`。
- `branch = str(run.get("branch") or "").strip()`；为空 → `False`。
- 优先用真实 store 探测分支是否存在：
  - `repo_fn = getattr(store, "_workspace_repo_for_run", None)`、`git_fn = getattr(store, "_git", None)`；两者可调用时：调用 `repo, err = repo_fn(run)`；若 `repo` 且非 `err`：**按 repo 缓存一次** `git_fn(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/")` 的输出（构建 `set`），再看 `branch in set`；任何异常 → 落到下面的回退。
  - 回退（fake store 或上面失败）：`return run.get("branchCleanupState") not in ("deleted", "absent")`。
- 主循环：`eligible += 1` 之前插入：
```python
if not _has_local_work(store, run):
    already_clean += 1
    continue
```
- 返回 dict 增加 `"alreadyClean": already_clean`（放在 `keptRecent` 附近）；其它字段与语义不变（`eligible` 现在=真正有待清理对象的终态 run 数；`byStatus` 也只对 eligible 计数）。

## 验收命令
- `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup 2>&1 | tail -4`
- `bash scripts/check.sh`

## 测试要求（`tests/test_worktree_cleanup.py`）
- 新增/更新：
  1. run 有 `worktree` 目录存在（用 `tempfile.TemporaryDirectory` 建一个真目录）→ 仍 eligible 并正常走 release/delete；
  2. run 无目录、`branch` 有值但 FakeStore 无 `_workspace_repo_for_run`、`branchCleanupState='deleted'` → 计入 `alreadyClean`，**不调用** release/delete，不计 eligible；
  3. run 无目录、无 branch → `alreadyClean`；
  4. dry-run：`eligible` 只含有本地对象的 run，`alreadyClean` 正确；
  5. 真实 store 形态的 FakeStore（带 `_workspace_repo_for_run` 返回 (repo, "") 与 `_git` 返回带 `refs/heads/ao/cr-x` 的 stdout）→ 分支存在 → eligible；`_git` 返回空 → 分支不存在 → alreadyClean（可验证 `_git` 按 repo 只调用一次 for-each-ref）。
- 现有 24 项用例按新逻辑更新（比如原先 FakeStore run 只有 `id/status/branch` 的用例：请给 run 加 `branchCleanupState` 缺省或真实 worktree 目录，使它们仍覆盖原场景）；全部通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
