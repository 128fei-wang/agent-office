# v2.11.0 · 搜得更准：命令面板运行可按中文状态搜 + 工作树搜索含中文状态与模型（任务单）

> 来源：⌘K 搜运行只索引原文（objective / workspace / agent / model / **英文** status 值），输入「已完成」「失败」「运行中」搜不到运行；工作树看板搜索只查标题/分支/Agent 名与类型，不查中文状态标签与模型名。Orca 式顺手：用用户的话搜。
> 分支 `feature/v2.11-search-zh-status`（基线 `dev` v2.10.0）。T2110-1（commandpalette）与 T2110-2（worktrees）白名单不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2110-1 | [T2110-1_palette_run_status_keywords.md](T2110-1_palette_run_status_keywords.md) | Claude | `web/src/components/commandpalette/commandItems.ts`、`commandItems.test.ts` | `pnpm --dir web test --run src/components/commandpalette` + typecheck/lint/format + `check.sh` |
| T2110-2 | [T2110-2_worktree_search_status_model.md](T2110-2_worktree_search_status_model.md) | Claude | `web/src/components/worktrees/worktreeUtils.ts`、`worktreeUtils.test.ts` | `pnpm --dir web test --run src/components/worktrees` + typecheck/lint/format + `check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网；不改后端 / `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.11.0 / 部署 / 真实入口复测（⌘K 搜「已完成」命中已完成运行；工作树搜「失败」/模型名命中）。
