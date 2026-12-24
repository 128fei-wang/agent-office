# v2.15.0 · Diff 行号槽换行修复 + 清理预演显示可释放体积（任务单）

> 来源：2026-12-24 晚间真机功能测试（部署 2.14.1）——
> 1) 工作树看板 → 卡片「查看改动」→ 只读 diff 抽屉里 `web/src/App.tsx`（行号 2003+）的**行号逐位竖排**、行高被撑到 4 倍（`.ao-diff-row__num` 写死 `width: 3.2ch` + 继承 `overflow-wrap: anywhere`）；同一 `DiffViewer` 在审阅/验收 `ChangesPane`、`MainSessionChangesPanel` 复用，凡 1000 行以上文件都会中招。
> 2) 清理预演 `plan` 缺「能腾出多少空间」——「尚未完成」清单中的「不估算释放字节」。
>
> 分支 `feature/v2.15.0-diff-gutter-cleanup-bytes`（基线 `dev` v2.14.1 `d44acb4`）。三个任务白名单互不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2150-1 | [T2150-1_diff_line_number_gutter.md](T2150-1_diff_line_number_gutter.md) | Claude | `web/src/components/review/DiffViewer.tsx`、`review.css`、`DiffViewer.test.tsx` | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/review` + `bash scripts/check.sh` |
| T2150-2 | [T2150-2_cleanup_reclaimable_bytes.md](T2150-2_cleanup_reclaimable_bytes.md) | Claude | `code_cleanup.py`、`tests/test_worktree_cleanup.py` | `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup tests.test_stale_worktree_cleanup` + `bash scripts/check.sh` |
| T2150-3 | [T2150-3_cleanup_preview_bytes_ui.md](T2150-3_cleanup_preview_bytes_ui.md) | Claude | `web/src/api/types.ts`、`web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx` | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/worktrees` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、只用临时目录；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.15.0 / 部署 / 真实入口复测（工作树看板卡片「查看改动」→ diff 抽屉行号单行显示、行高正常；有可释放 worktree 时预览显示「可释放 N 个工作树（约 X MB）」；清理空态仍无「确认清理」）。
