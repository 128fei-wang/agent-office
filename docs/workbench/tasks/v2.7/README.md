# v2.7.0 · 顺手延续 4：工作树看板键盘导航（j/k）+ AI 同事筛选记忆（任务单）

> 来源：v2.6.0 给 Needs You 收件箱加了 j/k 键盘导航、v2.4.0 给工作树/Needs You 加了筛选记忆——① 工作树看板 50 张卡同样只能 Tab 或鼠标；② AI 同事视图每次打开都把搜索词与状态筛选重置（`BotsBoard` open effect `setQuery('') / setStatusFilter('all')`），是唯一还没「记住筛选」的主要列表（时间线因切换来源会重置，本轮不动）。
> 分支 `feature/v2.7-keyboard-memory`（基线 `dev` v2.6.0）。T270-1（worktrees 目录）与 T270-2（bots 目录）白名单不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T270-1 | [T270-1_worktree_keyboard_nav.md](T270-1_worktree_keyboard_nav.md) | Claude | `web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx`、`worktrees.css`(按需) | `pnpm --dir web test --run src/components/worktrees` + typecheck/lint/format + `check.sh` |
| T270-2 | [T270-2_bots_filter_sticky.md](T270-2_bots_filter_sticky.md) | Claude | `web/src/components/bots/botsUtils.ts`(+test)、`BotsBoard.tsx`、`BotsBoard.test.tsx` | `pnpm --dir web test --run src/components/bots` + typecheck/lint/format + `check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网；不改后端 / `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.7.0 / 部署 / 真实入口复测（工作树看板 j/k 焦点移动；AI 同事筛选刷新后保留）。
