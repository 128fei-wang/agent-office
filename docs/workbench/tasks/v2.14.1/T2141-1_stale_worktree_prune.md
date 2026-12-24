# T2141-1 · 陈旧 worktree 登记自愈：目录已缺失但仍登记在 `git worktree list`（prunable）时先清理登记再标记已释放

## 背景（2026-12-24 晚间真机复测 v2.14.0 发现）
- 部署 v2.14.0 后真机执行清理：预览说「可释放 0 个工作树、删除 2 个分支；另有 6 个含未提交/未合入改动会自动保留」，执行结果却是「已释放 0 个工作树（原本已释放 8），保留 0 个；删除分支 1 个，保留分支 7 个」——预览多算了 1 个可删分支。
- 原因：`cr-b4a57d0c77`（demo 工作区）的 worktree 目录已被手工删除，但 Git 仍把它登记为 prunable（`git worktree list` 还列着它）：`_inspect_worktree_locked` → `exists=False`、`registered=True`、`retainReasons=["worktree_missing"]`；`release_run_worktree` 返回 retained(`worktree_missing`) → cleanup 尝试 `delete_run_branch` → 它看到 `inspection.get("registered")` 为 True → 返回 retained `worktree_present`。该分支已合入 main（`merged=True`）却永远删不掉，且预览一直显示「可删除 1 个分支」。
- v2.14.0 的 `code_cleanup._simulate_run` 对此场景预测 `branch: delete`（按 branchResource 的 merged/unpushed 计算）——只要 `release_run_worktree` 先把陈旧登记清掉，模拟与执行就会一致。

## 目标（只改 `code_workspace.py` + 新增 `tests/test_stale_worktree_cleanup.py`）
1. `release_run_worktree`：当 `inspection.get("exists")` 为 False 且 `inspection.get("registered")` 为 True（`projectMode != "folder"`、repo 可用）时，先清理陈旧 worktree 登记：
   - `repo, repo_error = self._workspace_repo_for_run(run)`；若 `repo` 且无 `repo_error`：
   - `removed = self._git(repo, "worktree", "remove", str(inspection.get("path") or ""), timeout=60)`；
   - 若 `removed.returncode != 0` → `self._git(repo, "worktree", "prune")`；
   - 之后重新 `inspection = self._inspect_worktree_locked(run)`，再走原有 `extra`/`reasons` 判断。
   - 位置：在 `inspection = self._inspect_worktree_locked(run)` 与 `if (run.get("worktreeReleasedAt") and not exists and not registered): return already` 之后、`extra = [...]` 之前。
2. `_inspect_worktree_locked`：`worktree_missing` 保留原因只在 `registered` 为 True 时添加：
   `if not exists and not already_released and registered: retain("worktree_missing", "worktree directory is missing")`
   （目录缺失且已不在 Git 登记中 → 不再保留；`release_run_worktree` 走既有 `if not inspection.get("exists")` 分支标记 released/already，之后 cleanup 才能检查分支。）
3. 其它逻辑不变（**不改** `code_cleanup.py`、`worktree_board.py`、`bridge.py`、`extension_runtime.py`）。

## 现有基础（先读）
- `code_workspace.py`：`release_run_worktree`（~2810 行起）、`_inspect_worktree_locked`（~2590 行起，~2726 行 `worktree_missing`）、`_worktree_registered` / `_worktree_entries`、`_workspace_repo_for_run`。
- `tests/test_merged_branch_cleanup.py`：真实临时 git 仓库 + `CodeWorkspaceStore` 的 setUp/start/retire/git 写法（可照抄到新测试文件）。
- `tests/test_worktree_cleanup.py` 的 `RealStoreCleanupIntegrationTest`（~1158 行）可参考 cleanup 断言格式。
- 本机 git 2.50：`git worktree remove <缺失目录>` 返回 0 并移除登记；老版本失败时回退 `git worktree prune`。

## 验收命令
- `python3 -m unittest tests.test_stale_worktree_cleanup tests.test_code_workspace tests.test_merged_branch_cleanup tests.test_worktree_cleanup tests.test_resource_cleanup_policy 2>&1 | tail -4`
- `bash scripts/check.sh`

## 测试要求（新文件 `tests/test_stale_worktree_cleanup.py`，真实临时 git 仓库 + `CodeWorkspaceStore`）
1. `test_missing_prunable_worktree_released_and_merged_branch_deleted`：
   - start run（`agentCmd: "true"`, `permission: "review"`）→ 等进程退出（`os.waitpid`，同 test_merged_branch_cleanup.py）→ `shutil.rmtree(worktree)`（**不要**手动 prune）；确认 `git worktree list --porcelain` 仍列出该路径（prunable）；
   - `inspect_worktree` → `exists is False`、`registered is True`、`"worktree_missing" in retainReasons`；
   - `code_cleanup.cleanup_worktrees(store, dry_run=True, now=time.time())` → `plan["inspected"] == 1`、`plan["unknown"] == 0`、`plan["releaseWorktrees"] == 0`、`plan["alreadyReleasedWorktrees"] == 1`、`plan["deleteBranches"] == 1`、`plan["retainBranches"] == 0`；dry run 只读（`worktreeReleasedAt` 仍为空、分支仍在）；
   - `code_cleanup.cleanup_worktrees(store, now=time.time())` → `released == 0`、`alreadyReleased == 1`、`retained == 0`、`retainReasons == {}`、`branchesDeleted == 1`、`branchesRetained == 0`、`errors == 0`；分支不存在；`git worktree list --porcelain` 不再列出该路径；run `worktreeState == "released"`、`worktreeReleasedAt` 非空、`branchCleanupState == "deleted"`。
2. `test_missing_unregistered_worktree_marks_released`：`shutil.rmtree(worktree)` 后手动 `git worktree prune`（不再 remove）→ `inspect_worktree` 的 `retainReasons` 不含 `worktree_missing`；`release_run_worktree` → `released is True`、`already is True`、`worktreeState == "released"`。
3. `test_missing_prunable_unmerged_branch_is_retained`：给分支加一个未合入 commit（checkout 分支 → 写文件 → commit → checkout main，参考 `tests/test_merged_branch_cleanup.py` 的 `add_unmerged_commit`），再 `shutil.rmtree(worktree)`（不 prune）→ cleanup 执行后 `branchesDeleted == 0`、`branchesRetained == 1`、`branchesDeleted` 对应 `branchRetainReasons` 首因 `unmerged_commits`、分支仍存在；worktree 仍被标记 released（陈旧登记已清）。
4. 回归：以上命令里的既有测试全部通过（dirty → retained `uncommitted_changes`、unmerged → retained `unmerged_changes`、shared → retained `shared_worktree` 等保护不受影响）。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
