# v2.5.0 · 顺手延续 2：工作树看板排序（持久化）+ 命令面板切换主会话（任务单）

> 来源：v2.4.0 之后两个最常被问的「想要」——① 工作树看板 50 张卡只有默认顺序（v2.2.0 筛选 + v2.4.0 记忆之后，缺少按状态/名称/最近更新排序）；② ⌘K 能切运行、能跳视图，却不能切主会话（主会话列表 6 个，切会话要点左侧面板）。
> 分支 `feature/v2.5-sort-sessions`（基线 `dev` v2.4.0）。T250-1（worktrees 目录）与 T250-2（commandpalette + mainsession + App）文件白名单不重叠，可并行。
> T250-2 同时带入 v2.4.0 实机走查发现的 2 处缺陷修复：① 命令面板「最近使用」在真实关闭（父组件卸载）时不落盘；② 关闭工作树/AI 同事/时间线/流程/生态视图后刷新页面又弹回该视图。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T250-1 | [T250-1_worktree_sort.md](T250-1_worktree_sort.md) | Claude | `web/src/components/worktrees/worktreeUtils.ts`(+test)、`WorktreeBoard.tsx`(+test)、`worktrees.css`、`worktrees/WorktreeBoard.test.tsx` | `pnpm --dir web test --run src/components/worktrees` + typecheck/lint/format + `check.sh` |
| T250-2 | [T250-2_palette_sessions.md](T250-2_palette_sessions.md) | Claude | `web/src/components/commandpalette/sessionCommands.ts`(新)+test、`commandpalette/CommandPalette.tsx`(+test)、`web/src/App.tsx`、`web/src/components/mainsession/MainSessionView.tsx` | `pnpm --dir web test --run src/components/commandpalette src/components/mainsession` + typecheck/lint/format + `check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网；不改后端 / `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.5.0 / 部署 / 真实入口复测（排序切换与刷新后保留；⌘K 搜索会话名并切换到该会话）。
