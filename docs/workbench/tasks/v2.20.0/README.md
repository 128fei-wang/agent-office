# v2.20.0 · 功能打磨：命令面板命令优先 + 清理保留原因细分 + 目录遍历上限 + 主会话 lint warning（任务单）

> 来源：2026-12-25 白天全量走查（`final_sweep.sh` 全绿 + `verify_2140…2190` 通过）后的深度探索，对应晨报「建议的下一步」#2/#3/#4。
> 实测 bug：命令面板查询 `T`/`t`（命中 82 个运行）时 50 条上限被运行占满，匹配的命令「多仓 Task Folder」完全消失；查询「新建」「清除最近使用」「时间线」「同事」时命令排在运行之后。
>
> 分支 `feature/v2.20.0-polish-palette-cleanup`（基线 `dev` v2.19.0 `7f8aabb`）。四个任务白名单互不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2200-1 | [T2200-1_palette_command_ranking.md](T2200-1_palette_command_ranking.md) | Claude | `web/src/components/commandpalette/commandItems.ts`、`commandItems.test.ts`、`CommandPalette.tsx`、`CommandPalette.test.tsx` | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/commandpalette` + `bash scripts/check.sh` |
| T2200-2 | [T2200-2_cleanup_retain_reasons.md](T2200-2_cleanup_retain_reasons.md) | Claude | `web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx` | 同上（`--run src/components/worktrees`） |
| T2200-3 | [T2200-3_directory_size_cap.md](T2200-3_directory_size_cap.md) | Claude | `code_cleanup.py`、`tests/test_worktree_cleanup.py` | `python3 -m unittest tests.test_worktree_cleanup tests.test_merged_branch_cleanup tests.test_stale_worktree_cleanup` + `bash scripts/check.sh` |
| T2200-4 | [T2200-4_main_session_deps_warning.md](T2200-4_main_session_deps_warning.md) | Claude | `web/src/components/mainsession/MainSessionView.tsx`、`MainSessionView.test.tsx` | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/mainsession` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试只用临时目录/内存数据、不联网、不碰真实 `~/.agent-office`；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.20.0 / 部署 / 真实入口复测（面板查询 `T` 出现「多仓 Task Folder」；清理预览「12 个会自动保留：含未合入提交 12」；lint 0 warning）。
