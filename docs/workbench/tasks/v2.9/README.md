# v2.9.0 · 顺手延续 6：面板快捷键（`g n` 需要你处理 / `g x` 外部 Agent）+ 协作时间线筛选记忆（任务单）

> 来源：① `g` 序列目前只能切 6 个视图，最常用的两个弹层（Needs You 收件箱、添加外部 Agent）只能点顶栏按钮；② 时间线筛选（类型 + 搜索 + Agent 聚焦）每次打开都被重置（`TimelinePanel` open effect `setFilter('all'); setQuery(''); setAgentFocus('')`），是最后一个未「记住筛选」的主要列表。
> 分支 `feature/v2.9-chords-timeline`（基线 `dev` v2.8.0）。T290-1（shell/shortcuts + App）与 T290-2（timeline 目录）白名单不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T290-1 | [T290-1_panel_chords.md](T290-1_panel_chords.md) | Claude | `web/src/components/shell/shortcuts.ts`、`shortcuts.test.ts`、`ShortcutsHelpModal.test.tsx`(按需)、`web/src/App.tsx` | `pnpm --dir web test --run src/components/shell` + typecheck/lint/format + `check.sh` |
| T290-2 | [T290-2_timeline_filter_sticky.md](T290-2_timeline_filter_sticky.md) | Claude | `web/src/components/timeline/timelineUtils.ts`(+test)、`TimelinePanel.tsx`、`TimelinePanel.test.tsx` | `pnpm --dir web test --run src/components/timeline` + typecheck/lint/format + `check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网；不改后端 / `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.9.0 / 部署 / 真实入口复测（g n 打开 Needs You、g x 打开外部 Agent；时间线筛选刷新后保留）。
