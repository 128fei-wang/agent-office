# v2.14.0 · 工作树看板显示全部工作树 + 清理预演如实显示可释放/可删除/自动保留（任务单）

> 来源：2026-12-24 晚间功能测试（部署版 2.13.2 真实状态）——
> 1) 工作树看板只显示 50 / 174 个工作树（摘要写「50 个工作树」，状态筛选只统计已加载的 50 个，已完成 125 个里只见 2 个）；
> 2) 清理预览「可清理 5 个→确认清理」执行后 released 0 / retained 3 / branchesDeleted 0 / branchesRetained 2——`eligible` 未判断安全原语结果；
> 3) 3 个 run 目录已缺失但状态 retained（`worktree_missing`），`release_run_worktree` 返回 retained 后 cleanup 跳过 `delete_run_branch`，其中已合入默认分支的 `ao/cr-b4a57d0c77` 本可删除，永久卡在 eligible。
>
> 分支 `feature/v2.14-worktree-board-accuracy`（基线 `dev` v2.13.2 `fb0112c`）。三个任务白名单互不重叠，可并行；前端按契约先写（后端字段名已定死，见各任务单）。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2140-1 | [T2140-1_cleanup_plan_simulation.md](T2140-1_cleanup_plan_simulation.md) | Claude | `code_cleanup.py`、`tests/test_worktree_cleanup.py` | `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup` + `bash scripts/check.sh` |
| T2140-2 | [T2140-2_worktree_board_total.md](T2140-2_worktree_board_total.md) | Claude | `worktree_board.py`、`tests/test_worktree_board.py` | `python3 -m unittest tests.test_worktree_board` + `bash scripts/check.sh` |
| T2140-3 | [T2140-3_board_and_cleanup_plan_ui.md](T2140-3_board_and_cleanup_plan_ui.md) | Claude | `web/src/api/types.ts`、`web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx`、`web/src/App.tsx`（仅 loadCards 一处） | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/worktrees` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、只用临时目录；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.14.0 / 部署 / 真实入口复测（看板摘要应为「174 个工作树 · 5 个待验收」且「已完成」chip 计数完整；清理预览显示真实可释放/可删除/自动保留，无可操作项时不出现「确认清理」；执行后 `ao/cr-b4a57d0c77` 分支被删）。
