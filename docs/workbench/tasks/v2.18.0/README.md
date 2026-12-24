# v2.18.0 · 清理旧工作树跟随工作区筛选 + 「进行中」→「未结束」（任务单）

> 来源：2026-12-24 晚间真机功能测试（部署 2.17.0）——工作树看板顶部工作区筛选选到某个工作区（如 demo-clean，仅 6 张卡片）后点「清理旧工作树」，预览仍显示「扫描 185 个运行…」并清理**全部工作区**（`cleanup` API 无工作区参数），与当前筛选不一致、易误清；另预览里「进行中 N 个」实际统计的是非终态 run（本机 5 个全是 `waiting_approval` 待审批/待验收）。
>
> 分支 `feature/v2.18.0-cleanup-workspace-scope`（基线 `dev` v2.17.0 `2edcf26`）。两个任务白名单互不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2180-1 | [T2180-1_cleanup_workspace_filter.md](T2180-1_cleanup_workspace_filter.md) | Claude | `code_cleanup.py`、`worktree_board.py`、`tests/test_worktree_cleanup.py` | `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup tests.test_stale_worktree_cleanup` + `bash scripts/check.sh` |
| T2180-2 | [T2180-2_cleanup_ui_workspace_filter.md](T2180-2_cleanup_ui_workspace_filter.md) | Claude | `web/src/api/types.ts`、`web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx` | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/worktrees` + `bash scripts/check.sh` |
| T2180-3 | [T2180-3_reset_cleanup_on_filter_and_lint.md](T2180-3_reset_cleanup_on_filter_and_lint.md) | Claude | `WorktreeBoard.tsx`、`worktreeUtils.ts`、`worktreeUtils.test.ts`、`WorktreeBoard.test.tsx` | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/worktrees` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、只用临时目录；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.18.0 / 部署 / 真实入口复测（工作树看板选工作区 demo-clean → 清理预览「工作区「demo-clean」：扫描 6 个运行…」且请求带 `workspaceId`；全部工作区时请求体不变；文案「未结束 5 个」）。
