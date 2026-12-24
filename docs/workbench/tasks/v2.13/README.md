# v2.13.0 · 旧 Worker worktree / 分支批量清理（任务单）

> 来源：2026-12-24 晨间自查——`~/.agent-office/code/worktrees/` 堆积 100+ 个 Worker 工作树（约 7.8GB；101 个目录 / 已释放 64）、153 个 `ao/cr-*` 分支，无批量清理入口（只有单个 Worker 详情里的「释放工作树」）。本版新增安全的批量清理：扫描已结束（done / failed 等终态）的 code run，逐个走既有的 `release_run_worktree`（内置安全检查：有未提交改动 / 未合入提交 / 活动运行时自动保留）与 `delete_run_branch`（仅删已合入的安全分支），先 dry-run 预览再确认执行。
> 分支 `feature/v2.13-worktree-cleanup`（基线 `dev` v2.12.0）。T2130-1（后端：`code_cleanup.py` 新增、`worktree_board.py`、`extension_runtime.py`、新测试）与 T2130-2（前端：`api/types.ts`、`api/client.ts`、`WorktreeBoard.tsx`(+css)、`WorktreeBoard.test.tsx`、`App.tsx`）白名单不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2130-1 | [T2130-1_cleanup_backend.md](T2130-1_cleanup_backend.md) | Claude | `code_cleanup.py`(新)、`worktree_board.py`、`extension_runtime.py`、`tests/test_worktree_cleanup.py`(新) | `python3 -m unittest tests.test_worktree_cleanup tests.test_worktree_board` + `bash scripts/check.sh`（bridge.py 21564 行不得增长） |
| T2130-2 | [T2130-2_cleanup_ui.md](T2130-2_cleanup_ui.md) | Claude | `web/src/api/types.ts`、`web/src/api/client.ts`、`web/src/components/worktrees/WorktreeBoard.tsx`、`worktrees.css`、`WorktreeBoard.test.tsx`、`web/src/App.tsx` | `pnpm --dir web test --run src/components/worktrees` + typecheck/lint/format + `check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、只用临时 state；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.13.0 / 部署 / 真实入口复测（工作树看板点「清理旧工作树」→ dry-run 预览 → 确认 → 刷新卡片；实际清理本机堆积工作树并核对释放空间与保留原因）。
