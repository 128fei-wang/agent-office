# v2.8.0 · 可发现性：命令面板导航命令显示快捷键（g w 等）+ 快捷键帮助新增「列表」分组（j/k/Home/End）（任务单）

> 来源：v2.1.0 加了 `g` 序列与 `?` 帮助、v2.6.0/v2.7.0 给 Needs You 收件箱与工作树看板加了 `j/k/Home/End` 键盘导航，但这些快捷键在 ⌘K 命令面板和「键盘快捷键」帮助里都看不到（用户不知道 j/k 可用、不知道导航命令有 g 序列）。Orca 式顺手：快捷键可发现。
> 分支 `feature/v2.8-discoverability`（基线 `dev` v2.7.0）。T280-1（commandpalette 目录）与 T280-2（shell 目录）白名单不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T280-1 | [T280-1_palette_shortcut_hints.md](T280-1_palette_shortcut_hints.md) | Claude | `web/src/components/commandpalette/navigationCommands.ts`、`navigationCommands.test.ts` | `pnpm --dir web test --run src/components/commandpalette` + typecheck/lint/format + `check.sh` |
| T280-2 | [T280-2_help_list_group.md](T280-2_help_list_group.md) | Claude | `web/src/components/shell/shortcuts.ts`、`shortcuts.test.ts`、`ShortcutsHelpModal.test.tsx` | `pnpm --dir web test --run src/components/shell` + typecheck/lint/format + `check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网；不改后端 / `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.8.0 / 部署 / 真实入口复测（⌘K 导航项 hint 显示 g w / 当前；? 帮助出现「列表」分组）。
