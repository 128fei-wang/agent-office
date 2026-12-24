# T2190-1 · 清理 summary 增加 `keptActiveByStatus`（未结束 run 按状态细分）

## 背景
清理预览里「未结束 5 个」实际全是 `waiting_approval`（待审批/待验收），无细分（v2.18.0 尚未完成项）。后端给出按状态的计数，前端可显示 `未结束 5 个：等待审批 5`。

## 目标（只改 `code_cleanup.py`、`tests/test_worktree_cleanup.py`）
1. `cleanup_worktrees` 新增计数器 `kept_active_by_status: Dict[str, int] = {}`；主循环非终态分支：
   ```python
   if status not in TERMINAL_RUN_STATUSES:
       kept_active += 1
       _bump(kept_active_by_status, status or "unknown")
       continue
   ```
   （`status` 是该循环里已 `.strip().lower()` 过的值；workspace 过滤在它之前 → 只统计范围。）
2. 返回 dict 增加 `"keptActiveByStatus": kept_active_by_status`（放在 `keptActive` 之后；dryRun 与执行都返回）。
3. 其它字段/行为不变。

## 测试要求（`tests/test_worktree_cleanup.py`）
- 新增：2 个 `waiting_approval` + 1 个 `running` + 1 个 `done`（带本地对象）→ `keptActive == 3`、`keptActiveByStatus == {"waiting_approval": 2, "running": 1}`；全部终态 → `keptActiveByStatus == {}`。
- `workspace_id` 过滤时只统计该工作区的非终态（如 ws-a 有 1 个 waiting_approval、ws-b 有 2 个 running → `workspace_id="ws-a"` → `keptActiveByStatus == {"waiting_approval": 1}`）。
- 现有全部用例保持通过。

## 验收命令
- `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup tests.test_stale_worktree_cleanup 2>&1 | tail -4`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
