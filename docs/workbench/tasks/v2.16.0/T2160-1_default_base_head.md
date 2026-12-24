# T2160-1 · 新建 code run 的默认基准改为仓库当前分支 HEAD（不再用工作区创建时的旧快照 `workspace.base`）

## 背景（2026-12-24 晚间真机功能测试发现）
`POST /code/runs`（界面「派 Worker」留空 Base 分支同理）不带 `baseBranch`/`base` 时，`start_run` 的默认
`base_commit = self._resolve_base(repo, body.get("base") or workspace.get("base"))`
取的是 `add_workspace` 时记录的分支快照 `workspace.base`。本机 agent-office 工作区是 12/15 创建时记录的 `feat/mission-delivery`，停在 12/16 的旧提交 `8558293`（甚至没有 `web/` 目录）→ 新建 run 的 worktree 检出旧提交 → `orca.yaml` setup `pnpm --dir web install --frozen-lockfile` 失败：`canonicalizing the --dir argument: web ... No such file or directory`（`setupStatus: failed`，探针 run `cr-7e5512f4ea`）。
且 `_merge_target_ref` 在 `run.baseBranch` 为空时回退到仓库**当前分支**（`dev`）→ 默认 base 与 merge target 不一致。

## 目标（只改 `code_workspace.py` + 新增 `tests/test_default_base_head.py`）
`start_run` 里新建 worktree 的基准解析（约 1758-1763 行）：
```python
if base_branch:
    base_commit, base_branch = self._resolve_base_branch(repo, base_branch)
else:
    base_commit = self._resolve_base(
        repo, body.get("base") or workspace.get("base"))
```
改为：
```python
if base_branch:
    base_commit, base_branch = self._resolve_base_branch(repo, base_branch)
elif body.get("base"):
    base_commit = self._resolve_base(repo, body.get("base"))
else:
    base_commit = self._resolve_base(repo, "HEAD")
```
- 其它路径（worktree reuse / 子 worktree 的 `body.get("base")` 分支 1651/1723 行、folder 项目、显式 `baseBranch`、项目配置 `baseBranch` 1535 行）**不变**。
- `workspace.base` 字段保留在 workspace 数据与 `_public_workspace` 里（不删字段、不改 `add_workspace`）。
- 行为：仓库当前在分支 A（哪怕 `workspace.base` 是旧分支 B）时，不传 base 的 run → `baseCommit == A 的 HEAD`、`baseBranch == ""`；worktree 内容为 A 的 HEAD。

## 现有基础（先读）
- `code_workspace.py`：`_resolve_base(repo, base)`（~831 行：`_safe_ref(base) or "HEAD"` + `rev-parse --verify <ref>^{commit}`）、`start_run` ~1448-1537 与 ~1757-1770、`_public_run` 的 `baseBranch`/`baseCommit` 字段。
- `tests/test_code_workspace.py` / `tests/test_merged_branch_cleanup.py`：真实临时 git 仓库 + `CodeWorkspaceStore` 的 setUp/start/retire 写法（照抄到新测试文件）。

## 测试要求（新文件 `tests/test_default_base_head.py`，真实临时 git 仓库 + `CodeWorkspaceStore`）
1. `test_default_base_uses_current_branch_not_stale_workspace_base`：
   - 临时仓库 `main` 提交 base → `store.add_workspace(...)`（断言 `workspace["base"] == "main"`）；
   - `git checkout -b dev` 并在 dev 上新增提交（如 `dev-only.txt`）；
   - `store.start_run(ws_id, {"prompt": "...", "agentCmd": "true", "permission": "review"})` → `run["baseCommit"] == dev HEAD`（≠ main HEAD）、`run["baseBranch"] == ""`、worktree 内存在 `dev-only.txt`（`Path(run["worktree"]) / "dev-only.txt"`）。
2. `test_explicit_base_branch_still_wins`：`{"baseBranch": "main"}` → `run["baseCommit"] == main HEAD`、`run["baseBranch"] == "main"`，worktree 无 `dev-only.txt`。
3. `test_body_base_ref_still_honored`：`{"base": "main"}` → `run["baseCommit"] == main HEAD`。
4. 现有相关测试全部通过（`tests.test_code_workspace`、`tests.test_merged_branch_cleanup`、`tests.test_stale_worktree_cleanup`、`tests.test_worktree_cleanup`、`tests.test_resource_cleanup_policy`）。

## 验收命令
- `python3 -m unittest tests.test_default_base_head tests.test_code_workspace tests.test_merged_branch_cleanup tests.test_stale_worktree_cleanup tests.test_worktree_cleanup tests.test_resource_cleanup_policy 2>&1 | tail -4`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
