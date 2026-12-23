# v2.10.0 · 清理重复命令 + 面板快捷键可发现（顶栏按钮 tooltip）（任务单）

> 来源：v2.9.0 实测 ⌘K 发现——搜索「生态中心 / 协作时间线 / 工作流 / AI 同事 / 主机」各出现 **2 条重复项**（`buildNavigationCommands` 的视图命令/`open-remote-hosts` 与 `App.tsx` `baseCommandActions` 里旧的 `ecosystem` / `timeline` / `workflows` / `bots` / `remote` 重复）；另外新增的 `g n` / `g x` 面板快捷键只出现在 `?` 帮助里，顶栏「待处理」「添加外部 Agent」按钮 tooltip 还没提示（导航项 tooltip 已带「（g 然后 x）」）。
> 分支 `feature/v2.10-dedupe-palette`（基线 `dev` v2.9.0）。T2100-1（`App.tsx`）与 T2100-2（`shell/WorkspaceHeader.tsx`）白名单不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2100-1 | [T2100-1_dedupe_palette_commands.md](T2100-1_dedupe_palette_commands.md) | Claude | `web/src/App.tsx` | typecheck/lint/format + `pnpm --dir web test --run`（相关）+ `check.sh` |
| T2100-2 | [T2100-2_header_tooltip_shortcuts.md](T2100-2_header_tooltip_shortcuts.md) | Claude | `web/src/components/shell/WorkspaceHeader.tsx`、`WorkspaceHeader.test.tsx` | `pnpm --dir web test --run src/components/shell` + typecheck/lint/format + `check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网；不改后端 / `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.10.0 / 部署 / 真实入口复测（⌘K 搜 5 个词各只剩 1 条；「需要你处理」项带 `g n` hint；顶栏两按钮 title 含快捷键）。
