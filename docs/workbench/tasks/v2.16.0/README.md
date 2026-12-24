# v2.16.0 · 新建 code run 的默认基准改为仓库当前分支 HEAD + 派 Worker 提示同步（任务单）

> 来源：2026-12-24 晚间真机功能测试（部署 2.15.0）——用 `POST /code/runs` 创建探针 run（不带 baseBranch）时，默认基准取 `workspace.base = feat/mission-delivery`（12/15 创建工作区时的旧分支快照，停在 12/16 提交 `8558293`，无 `web/` 目录）→ `orca.yaml` setup `pnpm --dir web install` 失败 `No such file or directory`（`setupStatus: failed`）；而合并目标回退是仓库当前分支 `dev`，base 与 merge target 不一致。「派 Worker」留空 Base 分支同样中招。
>
> 分支 `feature/v2.16.0-default-base-head`（基线 `dev` v2.15.0 `d3bc33a`）。两个任务白名单互不重叠，可并行。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2160-1 | [T2160-1_default_base_head.md](T2160-1_default_base_head.md) | Claude | `code_workspace.py`、`tests/test_default_base_head.py`（新） | `python3 -m unittest tests.test_default_base_head tests.test_code_workspace tests.test_merged_branch_cleanup tests.test_stale_worktree_cleanup tests.test_worktree_cleanup tests.test_resource_cleanup_policy` + `bash scripts/check.sh` |
| T2160-2 | [T2160-2_dispatch_placeholder.md](T2160-2_dispatch_placeholder.md) | Claude | `web/src/components/mainsession/WorkerDispatchPanel.tsx`、`WorkerDispatchPanel.test.tsx` | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/mainsession` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、只用临时目录；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.16.0 / 部署 / 真实入口复测（`POST /code/runs` 不带 baseBranch：新建 run 的 `baseCommit` == 仓库当前分支 HEAD、worktree 有 `web/`、setup 成功 status 完成/可运行；显式 `baseBranch` 仍生效；「派 Worker」Base 分支 placeholder 更新）。
