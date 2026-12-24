# v2.17.0 · 工作树「查看改动」失败提示中文化 + 命令面板「清除最近使用命令」（任务单）

> 来源：2026-12-24 晚间真机功能测试（部署 2.16.0）——
> 1) 工作树看板 → 失败卡片（worktree 已释放/缺失，如 `cr-7e5512f4ea`）点「查看改动」→ 抽屉显示原始错误 `加载改动失败：worktree_missing (409)：worktree is missing`；已有 `codeRunErrorMessage` 映射（`worktree_missing` → `工作区已不存在，无法执行 Git 操作`）却未在 `WorktreeDiffDrawer` 使用。
> 2) 晨间报告已知限制「命令面板『最近使用』无手动清除入口」（`localStorage['agent-office.palette.recent.v1']`）。
>
> 分支 `feature/v2.17.0-diff-error-palette-clear`（基线 `dev` v2.16.0 `c791681`）。两个任务白名单互不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2170-1 | [T2170-1_diff_missing_error_friendly.md](T2170-1_diff_missing_error_friendly.md) | Claude | `web/src/components/worktrees/WorktreeDiffDrawer.tsx`、`WorktreeDiffDrawer.test.tsx` | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/worktrees` + `bash scripts/check.sh` |
| T2170-2 | [T2170-2_palette_clear_recent.md](T2170-2_palette_clear_recent.md) | Claude | `web/src/components/commandpalette/recentCommands.ts`、`recentCommands.test.ts`、`CommandPalette.test.tsx`、`web/src/App.tsx`（仅 import + baseCommandActions 追加 1 项） | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/commandpalette` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、只用临时目录；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.17.0 / 部署 / 真实入口复测（失败卡片「查看改动」显示中文提示「加载改动失败：工作区已不存在，无法执行 Git 操作（worktree_missing (409)：worktree is missing）」；⌘K 输入「清除最近使用」执行后重开面板无「最近使用」分组）。
