# T2140-1 · 清理预演（dryRun）返回可信的 `plan` + `worktree_missing` 只保留不再阻塞分支清理

## 背景（2026-12-24 晚间功能测试发现）
1. 工作树看板点「清理旧工作树」的预览（`POST /extensions/workbench/cleanup {dryRun:true}`）显示 `eligible: 5`（「可清理 5 个已结束运行的工作树与分支」）；点「确认清理」执行后 `released 0、retained 3、branchesDeleted 0、branchesRetained 2`——什么都没清掉。`eligible` 只按「终态 + 有本地对象（目录或分支）」计数，没有判断安全原语会怎么处理。
2. 其中 3 个 run 的 worktree 目录已不存在、但状态仍是 `worktreeState='retained'`：`release_run_worktree` 返回 `retained`（`reason="worktree_missing"`），`cleanup_worktrees` 直接跳过分支清理（只有 `rel.released` 才调 `delete_run_branch`）。但 `delete_run_branch` 自己会重新检查（worktree 不存在/未注册 → 检查分支是否已合入），其中已合入默认分支的 `ao/cr-b4a57d0c77` 本应可删。这类 run 永久卡在 eligible。

## 目标
只改 `code_cleanup.py` 与 `tests/test_worktree_cleanup.py`：
- A. dryRun 时对每个 eligible run 做**只读**模拟（不写状态、不删任何东西），summary 新增 `plan`。
- B. 真实执行：`release_run_worktree` 返回 `retained` 且 reasons 仅为 `["worktree_missing"]` → 视为「目录已不在，无需释放」：计入 `alreadyReleased`，并照常尝试 `delete_run_branch`（它自带安全检查）。
- C. 其它字段/语义保持不变；**不改** `code_workspace.py`、`worktree_board.py`、`bridge.py`、`extension_runtime.py`。

## 现有基础（先读）
- `code_cleanup.py`：`cleanup_worktrees(store, *, dry_run=False, keep_days=0, now=None, released_by="cleanup")` 与 `_has_local_work`。
- `code_workspace.py` 只读内部方法：`_find_run(run_id)` 返回 store 内 **live run dict**；`_inspect_worktree_locked(run)` 只读，返回 `exists`、`registered`、`retainReasons`、`projectMode`、`branchResource`（`exists`、`merged`、`retainReasons`、…）等；`self.lock` 是 `threading.RLock`。
- **坑**：`store.list_runs()` 返回 `_public_run(row)` 副本，而 `_inspect_worktree_locked` 靠 `other is run` 跳过自身做 shared_refs 判断 → 必须用 `_find_run(run_id)` 取 live run 再传入，否则会误判 `shared_worktree`。
- `tests/test_worktree_cleanup.py`：`FakeStore`、`run_row`、`NOW`；`tests/test_merged_branch_cleanup.py`：真实临时 git 仓库 + `CodeWorkspaceStore` 的写法可参考。

## 接口契约
新增只读辅助函数：
```python
def _simulate_run(store, run):
    """Read-only prediction of what a real cleanup would do for one run.
    Returns None when the store cannot be inspected read-only."""
```
- `inspect = getattr(store, "_inspect_worktree_locked", None)`；不可调用 → 返回 `None`。
- `run_id = str(run.get("id") or "").strip()`；`find = getattr(store, "_find_run", None)`；若可调用且 `find(run_id)` 返回 dict → 以 live run 为准。
- 用 `store.lock`（若有 `__enter__`/`__exit__`）包住 `inspect(run)`；任何异常 → `None`；`inspect` 返回非 dict → `None`。
- 计算（与 `release_run_worktree` / `delete_run_branch(allow_merged_unpushed=True)` 的判定对齐）：
  - `reasons = [r for r in (insp.get("retainReasons") or []) if isinstance(r, str)]`
  - `exists = bool(insp.get("exists"))`；`registered = bool(insp.get("registered"))`
  - `already_released = bool(run.get("worktreeReleasedAt") or run.get("worktreeState") == "released")`
  - worktree `wt`：
    - `already_released and not exists and not registered` → `"already"`
    - `elif reasons` → `"missing"`（当 `reasons == ["worktree_missing"]`）否则 `"retain"`
    - `elif not exists` → `"already"`
    - `else` → `"release"`
  - 分支（仅当 `wt in ("release", "already", "missing")` 才评估，否则 `branch="skip"`、`branchReasons=[]`）：
    - `br = insp.get("branchResource") if isinstance(insp.get("branchResource"), dict) else {}`
    - `project_mode = str(insp.get("projectMode") or "git")`
    - `project_mode == "folder"` → `branch="retain"`，`branchReasons=["folder_project"]`
    - `elif not br.get("exists")` → `branch="absent"`，`branchReasons=[]`
    - `else`：`b_reasons = [r for r in (br.get("retainReasons") or []) if isinstance(r, str)]`；`if br.get("merged") is True: b_reasons = [r for r in b_reasons if r != "unpushed_commits"]`；`branch = "retain" if b_reasons else "delete"`
  - 返回 `{"worktree": wt, "worktreeReasons": reasons if wt == "retain" else [], "branch": branch, "branchReasons": b_reasons if branch == "retain" else []}`。

dryRun 主循环（原 `if dry_run: continue` 处）：对每个 eligible run 调 `_simulate_run(store, run)`：
- 返回 `None` → `plan_unknown += 1`
- 否则 `plan_inspected += 1`：
  - `wt == "release"` → `release_worktrees += 1`；`wt in ("already", "missing")` → `already_worktrees += 1`
  - `wt == "retain"` → `retain_worktrees += 1`；`_bump(retain_worktree_reasons, worktreeReasons[0] 或 "retained")`
  - `branch == "delete"` → `delete_branches += 1`；`branch == "absent"` → `absent_branches += 1`
  - `branch == "retain"` → `retain_branches += 1`；`_bump(retain_branch_reasons, branchReasons[0] 或 "branch_retained")`

返回 dict：当 `dry_run and plan_inspected > 0` 时新增键 `plan`：
```python
"plan": {
    "inspected": plan_inspected,
    "unknown": plan_unknown,
    "releaseWorktrees": release_worktrees,
    "alreadyReleasedWorktrees": already_worktrees,
    "retainWorktrees": retain_worktrees,
    "retainWorktreeReasons": retain_worktree_reasons,
    "deleteBranches": delete_branches,
    "retainBranches": retain_branches,
    "retainBranchReasons": retain_branch_reasons,
    "absentBranches": absent_branches,
},
```
非 dryRun 或一条都没模拟成功（`plan_inspected == 0`）时**不要出现** `plan` 键。

真实执行分支调整（保留原有 branch/错误计数代码）：
```python
if rel.get("released"):
    if rel.get("already"): already_released += 1
    else: released += 1
    attempt_branch = True
elif rel.get("retained"):
    reasons = <从 rel.get("reasons") 取 list/tuple of str；空则取 rel.get("reason") 单值；都无则 []>
    if reasons == ["worktree_missing"]:
        already_released += 1
        attempt_branch = True
    else:
        retained += 1
        _bump(retain_reasons, _first_reason(rel, "retained"))
if attempt_branch:
    <原有 delete_run_branch 调用与计数逻辑>
```
`if rel.get("ok") is False: record_error(...)` 仍保留。

## 测试要求（`tests/test_worktree_cleanup.py` 新增/更新）
1. **FakeInspectStore**（`lock=threading.RLock()`、`_find_run(id)` 返回 live dict、`_inspect_worktree_locked(run)` 按 run id 返回预设 inspection dict）测 `_simulate_run`：release+delete；retained（`uncommitted_changes`）→ `branch == "skip"`；`["worktree_missing"]` → `worktree == "missing"` 且分支可按规则 delete/retain；`merged True` + `unpushed_commits` → 去掉后可 delete；`merged False` + `unmerged_commits` → retain；`branchResource.exists False` → absent；inspect 抛异常 → `None`；`list_runs` 副本 vs live dict 身份。
2. dryRun 带 FakeInspectStore：断言 `plan` 各字段；且**不调用** `release_run_worktree` / `delete_run_branch`（只读）。
3. 现有 `test_dry_run_does_not_call_store_or_mutate` 仍成立（FakeStore 无 inspect → 无 `plan` 键、`store.calls == [("list_runs", "", True)]`）。
4. 执行：`release_results` 为 retained + `reasons: ["worktree_missing"]` → `retained == 0`、`retainReasons == {}`、`alreadyReleased == 1`、`store.branch_calls == [run_id]` 且 `allow_merged_unpushed=True`。
5. 真实 store 集成（仿 `tests/test_merged_branch_cleanup.py` 的临时 git 仓库）：run 的 worktree 目录被手工删掉（`shutil.rmtree`）而状态未更新 → dryRun 的 `plan` 正确（`missing`、分支 merged → `deleteBranches == 1`），真实执行 → `alreadyReleased == 1`、`branchesDeleted == 1`、分支被删。若成本高可先用 FakeInspectStore 覆盖，但优先真实 store。

## 验收命令
- `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup 2>&1 | tail -4`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
