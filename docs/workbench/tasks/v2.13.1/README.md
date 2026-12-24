# v2.13.1 · 清理已合入的本地分支（无需推送）+ 批量清理解锁分支删除（任务单）

> 来源：v2.13.0 真机清理发现——工作树释放 65 个（8.0G→2.6G），但 `删除分支 0 个、保留分支 128 个`：既有 `delete_run_branch` 要求分支「已推送且已合入」，本地工作流从不 push → `unpushed_commits` 永远保留。本版给 `delete_run_branch` 增加 `allow_merged_unpushed`（默认 False，行为不变），批量清理传 True：已合入本地 merge target 且无 worktree 占用的分支可删（仍用 `git branch -d` 非强制）；未合入/被占用的继续保留。
> 分支 `feature/v2.13.1-merged-branch-cleanup`（基线 `dev` v2.13.0）。单任务 T2131-1（后端）。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2131-1 | [T2131-1_merged_branch_cleanup.md](T2131-1_merged_branch_cleanup.md) | Claude | `code_workspace.py`、`code_cleanup.py`、`tests/test_worktree_cleanup.py`、`tests/test_merged_branch_cleanup.py`(新) | 新测试 + `tests.test_worktree_cleanup` + `tests.test_code_workspace` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、只用临时仓库；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.13.1 / 部署 / 真实入口复测（再次走看板「清理旧工作树」→ 分支删除数 > 0，`ao/cr-*` 合入分支清掉，未合入保留）。
