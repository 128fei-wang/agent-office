# T2180-1 · 清理旧工作树支持按工作区筛选（`workspaceId` 可选参数）

## 背景（2026-12-24 晚间真机功能测试发现）
工作树看板顶部有工作区筛选（全部工作区 / agent-office / demo-clean / agent-office-demo）。选到某个工作区（如 demo-clean，仅 6 张卡片）后点「清理旧工作树」，`POST /extensions/workbench/cleanup` 不接受工作区参数，预览仍显示「扫描 185 个运行…」并会清理**全部工作区**的 run——与当前筛选不一致、易误清。

## 目标（只改 `code_cleanup.py`、`worktree_board.py`、`tests/test_worktree_cleanup.py`）
1. `code_cleanup.cleanup_worktrees(store, *, dry_run=False, keep_days=0, now=None, released_by="cleanup", workspace_id="")` 新增可选关键字参数 `workspace_id`（默认 `""` = 全部，行为与现在完全一致）。
   - 主循环 `for run in rows:` 取到 dict 后、`scanned += 1` 之前：
     `if workspace_id and str(run.get("workspaceId") or "").strip() != workspace_id: continue`
     —— `scanned`/`eligible`/`keptActive`/`keptRecent`/`alreadyClean`/`byStatus`/`plan`/所有执行计数都只统计该工作区的 run。
   - 返回 dict 增加 `"workspaceId": workspace_id`（放在 `keepDays` 之后）。
2. `worktree_board.WorktreeBoard.cleanup_worktrees(self, body=None)`：`workspace_id = _text(body.get("workspaceId"), 120)`；调用改为
   `code_cleanup.cleanup_worktrees(self.workspaces, dry_run=dry_run, keep_days=keep_days, workspace_id=workspace_id)`。
3. 其它不变；**不改** `extension_runtime.py`（body 已透传）、`bridge.py`、`code_workspace.py`。

## 现有基础（先读）
- `code_cleanup.py`：`cleanup_worktrees` 主循环（~274 行 `for run in rows:` 起）与返回 dict（~385 行起）。
- `worktree_board.py`：`cleanup_worktrees(self, body)`（~687-701 行）、`_text` 帮助函数。
- `tests/test_worktree_cleanup.py`：`FakeStore`、`run_row`、`WorktreeBoardCleanupTest`（`test_valid_keep_days_passed_to_cleanup_and_summary_returned` 等，用 patch `code_cleanup.cleanup_worktrees` 记录实参）、`CleanupRouteTest` 的 `FakeBoard`。

## 测试要求（`tests/test_worktree_cleanup.py` 增补）
1. 两个工作区各 2 个终态 run（`run_row` 后给 dict 加 `"workspaceId": "ws-a"` / `"ws-b"`）→ `cleanup_worktrees(store, workspace_id="ws-a", now=NOW)`：`scanned == 2`、`eligible == 2`、`store.release_calls` 只有 ws-a 的 2 个 id、`summary["workspaceId"] == "ws-a"`。
2. dryRun + `workspace_id="ws-a"`（FakeInspectStore）→ `plan` 只统计 ws-a 的 run。
3. 缺省 `workspace_id=""` → 行为与现在一致（现有用例全过）；`summary["workspaceId"] == ""`。
4. `WorktreeBoardCleanupTest`：`board.cleanup_worktrees({"dryRun": True, "workspaceId": "ws-a"})` → 传给 `code_cleanup.cleanup_worktrees` 的 `workspace_id == "ws-a"`（仿现有 keep_days 记录用例）；`POST` 路由 body 带 `workspaceId` 原样透传到 board（`FakeBoard` 记录 body）。
5. 现有全部用例保持通过。

## 验收命令
- `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup tests.test_stale_worktree_cleanup 2>&1 | tail -4`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
