# T94-0 · 狗粮修复：orca.yaml setup 自动继承 + 只读任务允许空 diff

## 目标
修复 v1.93 狗粮发现的两项 P1（`docs/DOGFOOD_LOG.md`）：
1. 主会话派工（`_start_orchestration_worker` → `CODE_WORKSPACES.start_run`）时 `setupCommand` 被显式传空串，覆盖了仓库 `orca.yaml` 的 `setup` 默认值；改为未显式配置时不传该键，让 `project_config` 的默认值生效。
2. 无文件改动的只读/调研任务被 runner 判 `failed: empty_run`；新增可选 `allowEmptyDiff: true`（派工 → Run/Task/Dispatch → CodeRun → runner），开启后空 diff 且 exit 0 走 `waiting_approval`（reviewReason `no_change_allowed`），可正常验收合入。

## 现有基础（先读）
- `bridge.py`：`_start_orchestration_worker`（约 5071 行；`setup_command` 约 5118；`body = {...}` 约 5195–5255）；`_orchestration_settle`（约 8893：`waiting_approval` → dispatch completed）；`merge_run`（13909，`had_diff=False` 直接 done）；`merge_code_run_to_base`（13992）。
- `code_workspace.py`：`start_run`（约 1275；`"setupCommand" in body` 约 1453；runner_args 约 1790–1825；run 记录 dict 约 1835+）；`_public_run`（3587）。
- `project_config.py`：`config_defaults_for_run`（903；已有测试 `test_config_defaults_never_override_explicit_body_fields`）；`orca.yaml` 的 `setup` → `setupCommand`。
- `runner.py`：参数解析约 360–378；门禁判定约 536–556（`empty_run` / `waiting_approval` / `no_change_claim`）。
- `orchestration.py`：`create_run`（1691）、`add_task`（2076）、`_add_dispatch_locked`（2461；dispatch dict 约 2760–2850）。
- `session_workers.py`：`dispatch_worker`（633；`run_body` / `task_body` / `dispatch_body` 组装）。

## 文件白名单
- 修改：`bridge.py`（仅 `_start_orchestration_worker` 内：`setupCommand` 非空才传；把 `allowEmptyDiff` 从 dispatch/task/run 传入 start_run body；**总行数必须 ≤ 21564**，当前 21563，最多 +1 行）、`session_workers.py`（`dispatch_worker` 接受并透传 `allowEmptyDiff`）、`orchestration.py`（dispatch 记录保存 `allowEmptyDiff`，需要时 run/task 也保存）、`code_workspace.py`（start_run 保存 `allowEmptyDiff`、为 runner 追加 `--allow-empty-diff`、`_public_run` 输出该字段）、`runner.py`（`--allow-empty-diff` 参数与门禁分支）
- 新建：`tests/test_dogfood_fixes.py`
- 禁止：改白名单外任何文件；改变未开启 `allowEmptyDiff` 时的既有行为（空 diff 仍 `failed/empty_run`，`noChange` claim 仍 `no_change_claim`）；改旧接口语义；commit/push；删除文件；测试指向真实 `~/.agent-office`。

## 行为契约
### A. orca.yaml setup 继承
- 派工链路中 dispatch / task / run 的 `setupCommand` 均为空串或缺失时，`_start_orchestration_worker` 发给 `CODE_WORKSPACES.start_run` 的 body **不得包含** `setupCommand` 键（不要把空串当显式值），使 `start_run` 走 `project_config.config_defaults_for_run` 读取仓库 `orca.yaml` 的 `setup`。
- 显式非空 `setupCommand`（dispatch/task/run 任一层）仍必须透传并优先于 orca.yaml。
- 显式 `setupMode: "skip"` 仍必须跳过 setup。
- 不改 `code_workspace.start_run` 现有“显式 body 字段优先于配置”的语义（`config_defaults_for_run` 不动）。

### B. allowEmptyDiff（只读/调研任务）
- `POST /agent-sessions/<id>/workers` body 可带 `allowEmptyDiff: true`（默认 false）；`dispatch_worker` 存入 Run 与 Dispatch（Task 可选），public 输出保留该字段。
- `_start_orchestration_worker` 读取 `dispatch.allowEmptyDiff`（回退 task/run），把 `allowEmptyDiff` 放进 `CODE_WORKSPACES.start_run` 的 body。
- `start_run` 在 run 记录保存 `allowEmptyDiff`（bool），`_public_run` 输出；为 runner 命令行追加 `--allow-empty-diff`。
- `runner.py` 新增 `--allow-empty-diff`（store_true）。门禁调整（其余分支不变）：
  - `not has_diff and not claim.get("noChange") and not args.allow_empty_diff` → `failed` / `empty_run`（保持）；
  - exit 0、未超时、未被杀、未篡改、测试通过（如有）、`not has_diff` 且（`args.allow_empty_diff` 或 `claim.get("noChange")`）→ `waiting_approval`，review_reason：有 `claim.noChange` 用 `no_change_claim`，否则 `no_change_allowed`。
- 端到端：开启后空 diff 工作树 → dispatch `completed`、task `review`、worker 列表 `reviewReady=true`；`POST /orchestration/tasks/<id>/accept` 成功且 `mergedToBase=true`、base 分支 HEAD 不变；未开启时同样空 diff 仍 `failed/empty_run`。

## 验收命令
- `python3 -m unittest tests.test_dogfood_fixes`
- `python3 -m unittest tests.test_project_config tests.test_runner tests.test_session_workers tests.test_orchestration`
- `bash scripts/check.sh`（bridge.py ≤ 21564）

## 测试要求（tests/test_dogfood_fixes.py）
1. setup 继承（store 级即可，参考 `tests/test_project_config.py::CodeWorkspaceProjectConfigIntegrationTest` 的 fake-runner argv 捕获 + 临时 git 仓库）：仓库含 `orca.yaml`（`setup: printf ok > setup-ran.txt`）→ 经 `OrchestrationStore.create_run/add_task/create_dispatch` + 桥接同款 body 组装（或不传 setupCommand 键）调用 `CodeWorkspaceStore.start_run` → fake runner argv 中 `--setup-command`/body 体现 orca.yaml 的 setup；显式非空 `setupCommand` 优先；`setupMode=skip` 不执行。再用真实临时 bridge + 临时 bin 里的 fake `claude`（参考 `tests/test_agent_chat.py` 的 fake-claude 与真实 HTTP 启动方式）走 `POST /agent-sessions/<id>/workers`：`GET /code/runs/<id>` 返回的 `setupCommand` 等于 orca.yaml 的 setup，worktree 中 `setup-ran.txt` 存在。
2. `allowEmptyDiff`：同一真实 bridge 流程，fake agent 只输出文本、不改文件、exit 0；不传 → dispatch `failed`（`error` 含 `empty_run`）；传 `allowEmptyDiff: true` → 轮询 dispatch `completed`、task `review`、`GET /agent-sessions/<id>/workers/<dispatchId>` `reviewReady=true`、`POST /orchestration/tasks/<taskId>/accept` 200 且 `mergedToBase=true`。
3. runner 单元：用 `runner.py --allow-empty-diff` 直接跑（agent_cmd=`true`，临时 git 仓库工作区）→ 空 diff 得 `waiting_approval` + `no_change_allowed`；不带仍 `failed/empty_run`；带 + 测试失败（`--test-command` 失败命令）仍 `failed/test_failed`。
4. dispatch / code run 记录与 public 输出保留 `allowEmptyDiff`。

## 交付格式
变更文件清单 / 验收命令输出 / 未完成与风险 / 需主线程接线事项（如 workbench_dev.py 的 `--allow-empty-diff` 参数、前端勾选由主线程加）。
