# v2.13.2 · 清理预演更准确：只剩真正还有工作树/分支的 run 才算「可清理」+ 空态提示（任务单）

> 来源：2026-12-24 晚间功能测试（清理全部旧工作树/分支后的真实状态）——工作树看板点「清理旧工作树」预览仍显示「扫描 172 个运行：可清理 167 个已结束运行的工作树与分支」，但本机此时已没有任何 worktree / 分支（实际执行耗时 74s 全在做无用功并返回 0 删除）。`code_cleanup.cleanup_worktrees` 的 `eligible` 只按「终态 run」计数，没有判断是否还有本地工作树目录或分支存在。
> 分支 `feature/v2.13.2-cleanup-accuracy`（基线 `dev` v2.13.1）。T2132-1（后端 `code_cleanup.py` + 测试）与 T2132-2（前端 `WorktreeBoard.tsx` + `api/types.ts` + 测试）白名单不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2132-1 | [T2132-1_cleanup_pending_only.md](T2132-1_cleanup_pending_only.md) | Claude | `code_cleanup.py`、`tests/test_worktree_cleanup.py` | `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup` + `bash scripts/check.sh` |
| T2132-2 | [T2132-2_cleanup_zero_state_ui.md](T2132-2_cleanup_zero_state_ui.md) | Claude | `web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx`、`web/src/api/types.ts` | `pnpm --dir web test --run src/components/worktrees` + typecheck/lint/format + `check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、只用临时目录；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.13.2 / 部署 / 真实入口复测（清理后的本机状态：预览显示待清理 0、无「确认清理」按钮；有可清理项时仍正常）。
