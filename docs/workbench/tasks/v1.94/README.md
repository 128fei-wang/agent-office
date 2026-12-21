# v1.94 · 工作树总览 + 同题多 Agent 竞速（任务单）

> 上游计划：[`docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md`](../../../DEVELOPMENT_PLAN_v4_INTEGRATED.md) §3.2；基线 `dev`（含 v1.93.0 `8e362b3`）；分支 `feature/v1.94-worktree-board`。

## 波次

| Task | 文件 | 依赖 | 说明 |
|---|---|---|---|
| T94-0 | [T94-0_dogfood_fixes.md](T94-0_dogfood_fixes.md) | 无 | 狗粮 P1 ×2：orca.yaml setup 继承（派工不传空 `setupCommand`）+ 只读任务 `allowEmptyDiff` |
| T94-1 | [T94-1_worktree_board_backend.md](T94-1_worktree_board_backend.md) | 无 | `worktree_board.py`：卡片聚合 / `derive_status` / `launch_race` |
| T94-2 | [T94-2_worktree_board_ui.md](T94-2_worktree_board_ui.md) | 无 | `components/worktrees/`：`WorktreeBoard` / `WorktreeCard` / `worktreeUtils` / `worktrees.css` |
| T94-3 | [T94-3_race_launcher_ui.md](T94-3_race_launcher_ui.md) | 无 | `components/worktrees/`：`RaceLauncher` / `raceUtils` |
| T94-4 | [T94-4_wiring_e2e.md](T94-4_wiring_e2e.md) | T94-0/1/2/3 已合入（Wave 2） | `extension_runtime.py` + `bridge.py` EXT_RUNTIME 单行 + `WorkspaceNav`/`App`/client 接线 + `WorktreeDiffDrawer` + 真实 bridge E2E `real-bridge-worktrees.mjs` |

## 跨任务约定

- 后端路由（T94-4）：`GET /extensions/workbench/worktrees?workspaceId=&limit=` → 200 `{ok, cards, count, generatedAt}`；`POST /extensions/workbench/race` → 201 `{ok, run, items, count}`；错误 `{error, code}`。
- 前端类型：T94-2 的 `WorktreeCardData`/`WorktreeBoardProps`（`worktreeUtils.ts`）与 T94-3 的 `RaceAgentOption`/`RaceRequest`/`RaceResult`/`RaceLauncherProps`（`raceUtils.ts`）互相独立；T94-4 在 `api/types.ts` 定义同名形状的 `Workbench*` 类型并映射。
- 共享文件（`App.tsx`、`WorkspaceNav.tsx`、`client.ts`、`types.ts`、`extension_runtime.py`、`bridge.py`、`check-web.sh`）只由 T94-4 修改；T94-0 只改派工/runner 链路文件（`session_workers.py`、`orchestration.py`、`code_workspace.py`、`runner.py` 及 `bridge.py` 的 `_start_orchestration_worker` 内），与 T94-4 的 EXT_RUNTIME 单行不重叠。
- `bridge.py` 行数上限 21564（T94-0 最多 +1 行；T94-4 的 EXT_RUNTIME 单行 0 行增长）。
- Worker 不 commit/push、不改白名单外文件；自测用临时目录/临时 state。

## 验收（T94-4 之后主线程执行）

- `python3 -m unittest discover -s tests`、`bash scripts/check-web.sh`、`bash scripts/check.sh`
- `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` 3/3 → 合并 `dev`、tag `v1.94.0`、证据导出 `docs/evidence/workbench/v1.94.0/`、`DOGFOOD_LOG.md` 状态更新。
