# T2131-1 · 清理允许删除「已合入本地 merge target 且未占用」的分支（无需远端推送）

## 背景（v2.13.0 实机清理发现）
v2.13.0 首次真机清理释放了 65 个工作树（8.0G→2.6G），但**删除分支 0 个、保留 128 个**：既有 `CodeWorkspaceStore.delete_run_branch` 的安全规则要求分支「已推送且已合入」（`_inspect_branch_resource` 中 `out["unpushed"] = not out["pushed"]`，无远端/从未 push → 永远带 `unpushed_commits` 保留原因）。本仓库工作流从不 push 到远端，已合入 `dev` 的 88 个 `ao/cr-*` 分支因此永远删不掉。

## 目标
`delete_run_branch(run_id, released_by="", allow_merged_unpushed=False)` 新增可选参数（默认 False，行为不变）：为 True 且 `branch_resource.get("merged") is True`（分支 HEAD 已包含在 merge target 中）时，允许忽略 `unpushed_commits` 这一条保留原因（其它保留原因照常生效：`unmerged_commits`、`base_branch_protected`、`shared_worktree`、`worktree_present`、`branch_in_use`、`branch_missing`、`folder_project` 等）；实际删除仍用 `git branch -d`（非强制），失败则 `branch_delete_failed` 保留。`code_cleanup.py` 调用 `delete_run_branch(..., allow_merged_unpushed=True)`，使批量清理能删掉已合入的本地分支；未合入分支仍被保留（`unmerged_commits`）。

## 现有基础（先读）
- `code_workspace.py`：`delete_run_branch(self, run_id, released_by="")`（~2973 行起）：`inspection = self._inspect_worktree_locked(run)` → `branch_resource = inspection.get("branchResource") or {}` → `base = {"reasons": list(branch_resource.get("retainReasons") or []), ...}`；随后顺序判断：folder_project → not exists(already) → `inspection.get("exists") or inspection.get("registered")`（→ `worktree_present` retained）→ `if base["reasons"]:`（→ `reason=base["reasons"][0]` retained）→ repo → `_find_worktree_for_branch`（registered → `branch_in_use` retained）→ `git branch -d branch` → 校验 → `branchCleanupState="deleted"`。
- `_inspect_branch_resource` 产生的 retainReasons 见 ~2540-2560 行（`base_branch_protected` / `unmerged_commits` / `unpushed_commits` / `shared_worktree` / `branch_in_use`），并给出 `merged` 布尔（`git merge-base --is-ancestor branch_head merge_target_ref`）与 `unpushed` 布尔。
- `code_cleanup.py`：`cleanup_worktrees` 中调用 `br = store.delete_run_branch(run_id, released_by=released_by)`（一次）。返回处理：`deleted` / `already|absent` / `retained`（`reason` 或 `reasons[0]`）。
- 测试：`tests/test_worktree_cleanup.py`（内存 FakeStore 两处 `def delete_run_branch(self, run_id, released_by="")`，~79 与 ~386 行）；`tests/test_code_workspace.py`（真实 git 仓库 + CodeWorkspaceStore 的既有测试方式，请先找其中与 worktree/branch 释放相关的用例复用其 helper 风格）。

## 文件白名单
- 改 `code_workspace.py`、`code_cleanup.py`
- 改 `tests/test_worktree_cleanup.py`
- 新增 `tests/test_merged_branch_cleanup.py`（或在 `tests/test_code_workspace.py` 追加测试类——二选一，白名单都允许）
- 不改其它文件（`bridge.py` 不得改，行数 21564 预算）

## 接口契约
### `code_workspace.py`
```python
def delete_run_branch(self, run_id, released_by="", allow_merged_unpushed=False):
```
- 默认 False：与现在逐字段一致（既有测试不改也应通过）。
- True：在 `base` 构造完成后（且在任何 return 之前），若 `allow_merged_unpushed and branch_resource.get("merged") is True`：从 `base["reasons"]` 中移除 `"unpushed_commits"`（仅此一条）。其余逻辑不变（`worktree_present`、`branch_in_use`、`git branch -d` 等照旧）。
- 注意：`base["reasons"]` 为空的 `already/missing` 分支逻辑（`reason = base["reasons"][0] if base["reasons"] else "branch_missing"`）在移除后仍要安全（用 `base["reasons"]` 的当前值）。
- docstring 说明新参数语义（"merged into local merge target; unpushed alone is acceptable"）。
### `code_cleanup.py`
- 执行路径的调用改为 `store.delete_run_branch(run_id, released_by=released_by, allow_merged_unpushed=True)`。（FakeStore 的兼容性由测试同步更新；无需 try/except TypeError 兜底。）

## 验收命令
- `python3 -m unittest tests.test_merged_branch_cleanup tests.test_worktree_cleanup tests.test_code_workspace 2>&1 | tail -5`（若测试放在 test_code_workspace.py 则相应替换）
- `bash scripts/check.sh`

## 测试要求
- 新测试（真实临时 git 仓库 + `CodeWorkspaceStore`，或复用 `tests/test_code_workspace.py` 现有 fixture/helper）：
  1. 默认 `allow_merged_unpushed=False`：分支已合入 merge target 但未推送、worktree 已不存在 → 仍 `retained`，`reasons` 含 `unpushed_commits`；
  2. `allow_merged_unpushed=True` 且已合入（分支 tip 是 merge target 祖先）、无 worktree 占用 → `deleted=True`、`state="deleted"`，分支确实被删除（`git branch --list` 为空）；
  3. `allow_merged_unpushed=True` 但未合入（分支有独有提交）→ `retained`，`reasons` 含 `unmerged_commits`（分支仍在）；
  4. `allow_merged_unpushed=True` 且仍被 worktree 占用 → `retained`（`worktree_present` 或 `branch_in_use`），不删除。
- `tests/test_worktree_cleanup.py`：更新 FakeStore `delete_run_branch` 签名接受 `allow_merged_unpushed=False` 并记录；新增断言：清理执行时传入 `allow_merged_unpushed=True`；`retained` 分支原因镜像逻辑不变。
- 不联网；只用临时目录；不改真实 `~/.agent-office`。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
