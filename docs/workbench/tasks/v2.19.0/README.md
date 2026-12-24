# v2.19.0 · 清理预览「未结束」按状态细分 + 执行结果带工作区名 + 前缀分隔符（任务单）

> 来源：v2.18.0 「尚未完成」清单——预览「未结束 5 个」含待审批/待验收无细分；结果文案不显示工作区名；`工作区「X」：扫描 N 个运行：` 双全角冒号。
>
> 分支 `feature/v2.19.0-cleanup-status-breakdown`（基线 `dev` v2.18.0 `ade4a86`）。两个任务白名单互不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2190-1 | [T2190-1_kept_active_by_status.md](T2190-1_kept_active_by_status.md) | Claude | `code_cleanup.py`、`tests/test_worktree_cleanup.py` | `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup tests.test_stale_worktree_cleanup` + `bash scripts/check.sh` |
| T2190-2 | [T2190-2_breakdown_result_prefix.md](T2190-2_breakdown_result_prefix.md) | Claude | `web/src/api/types.ts`、`web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx` | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/worktrees` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、只用临时目录；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.19.0 / 部署 / 真实入口复测（demo-clean 预览「工作区「demo-clean」 · 扫描 6 个运行…」；全部工作区预览「…未结束 5 个：等待审批 5、保留期内 0 个会跳过」）。
