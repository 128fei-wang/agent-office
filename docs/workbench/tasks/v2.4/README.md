# v2.4.0 · 顺手延续：命令面板最近使用 + 工作树筛选记忆 + Needs You 类型筛选记忆（任务单）

> 来源：v2.1.0「记住上次视图」之后用户最常重复操作的三个面板（命令面板、工作树看板、Needs You 收件箱）每次打开都回到初始状态（v2.2.0 尚未完成项：筛选不跨刷新持久化；命令面板每次都是同一长列表）。Orca 式顺手：常用命令置顶、上次筛选记住。
> 分支 `feature/v2.4-sticky-preferences`（基线 `dev` v2.3.0）。3 个纯前端任务，目录白名单互不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T240-1 | [T240-1_palette_recent.md](T240-1_palette_recent.md) | Claude | `web/src/components/commandpalette/recentCommands.ts`(新)+test、`CommandPalette.tsx`、`CommandPalette.test.tsx` | `pnpm --dir web test --run src/components/commandpalette` + typecheck/lint/format + `check.sh` |
| T240-2 | [T240-2_worktree_filter_sticky.md](T240-2_worktree_filter_sticky.md) | Claude | `web/src/components/worktrees/worktreeUtils.ts`(+test)、`WorktreeBoard.tsx`、`WorktreeBoard.test.tsx` | `pnpm --dir web test --run src/components/worktrees` + typecheck/lint/format + `check.sh` |
| T240-3 | [T240-3_needsyou_filter_sticky.md](T240-3_needsyou_filter_sticky.md) | Claude | `web/src/components/needsyou/needsYouCenterUtils.ts`(+test)、`NeedsYouInbox.tsx`、`NeedsYouInbox.test.tsx` | `pnpm --dir web test --run src/components/needsyou` + typecheck/lint/format + `check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、用 jsdom localStorage（测试间清理）；不改后端 / `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.4.0 / 部署 / 真实入口复测（⌘K 最近使用、工作树筛选刷新后仍在、Needs You 筛选刷新后仍在）。
