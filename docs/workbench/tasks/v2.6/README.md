# v2.6.0 · 顺手延续 3：Needs You 键盘导航（j/k）+ 导航命令「当前」提示 + 标签页标题反映待处理/运行中（任务单）

> 来源：v2.5.0 之后继续补键盘优先与可感知状态——① Needs You 收件箱有 11 项待处理（大多失败项），只能鼠标滚轮找按钮；② ⌘K 导航命令不提示当前在哪个视图；③ 浏览器标签页标题始终是「Agent Office」，后台时看不出有没有待处理/运行中。
> 分支 `feature/v2.6-keyboard-signals`（基线 `dev` v2.5.0）。T260-1（needsyou 目录）与 T260-2（commandpalette/navigationCommands + utils/documentTitle + App）白名单不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T260-1 | [T260-1_needsyou_keyboard_nav.md](T260-1_needsyou_keyboard_nav.md) | Claude | `web/src/components/needsyou/NeedsYouInbox.tsx`、`NeedsYouInbox.test.tsx`、`needsyou.css` | `pnpm --dir web test --run src/components/needsyou` + typecheck/lint/format + `check.sh` |
| T260-2 | [T260-2_nav_hint_title.md](T260-2_nav_hint_title.md) | Claude | `web/src/components/commandpalette/navigationCommands.ts`(+test)、`web/src/utils/documentTitle.ts`(新)+test、`web/src/App.tsx` | `pnpm --dir web test --run src/components/commandpalette src/utils` + typecheck/lint/format + `check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网；不改后端 / `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.6.0 / 部署 / 真实入口复测（Needs You j/k 移动焦点、⌘K 当前视图 hint、标签页标题）。
