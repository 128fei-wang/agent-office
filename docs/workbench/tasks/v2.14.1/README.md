# v2.14.1 · 陈旧 worktree 登记自愈（prunable）——预览与执行一致、已合入分支可删（任务单）

> 来源：2026-12-24 晚间真机复测 v2.14.0（部署版执行清理）——预览「可释放 0 个工作树、删除 2 个分支；另有 6 个…自动保留」vs 执行「已释放 0（原本已释放 8），保留 0；删除分支 1 个，保留分支 7 个」。
> 根因：`cr-b4a57d0c77`（demo 工作区）目录已被删但 Git 仍登记为 prunable → `release_run_worktree` 返回 retained(`worktree_missing`) → `delete_run_branch` 看到 `registered=True` 返回 retained `worktree_present`，已合入 main 的分支永远删不掉，预览一直显示可删 1 个。
>
> 分支 `feature/v2.14.1-stale-worktree-prune`（基线 `dev` v2.14.0 `6c688a3`）。单任务 T2141-1。

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| T2141-1 | [T2141-1_stale_worktree_prune.md](T2141-1_stale_worktree_prune.md) | Claude | `code_workspace.py`、`tests/test_stale_worktree_cleanup.py`（新） | `python3 -m unittest tests.test_stale_worktree_cleanup tests.test_code_workspace tests.test_merged_branch_cleanup tests.test_worktree_cleanup tests.test_resource_cleanup_policy` + `bash scripts/check.sh` |

Worker 只改白名单文件、不 commit/push；测试不联网、只用临时目录；不改 `bridge.py`。
主线程发布：全量 unittest / check-web / release-gate 3 轮 / 合并 dev / tag v2.14.1 / 部署 / 真实入口复测（看板点「清理旧工作树」预览应显示「可释放 0 个工作树、删除 0 个分支；另有 6 个…自动保留」或实际可删数，执行后与预览一致；`ao/cr-b4a57d0c77` 分支被删且 `git -C ~/agent-office-demo worktree list` 不再有 prunable 项；再预览进入空态且无「确认清理」）。
