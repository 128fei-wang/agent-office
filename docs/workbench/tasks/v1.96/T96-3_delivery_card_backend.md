# T96-3 · 交付卡只读聚合后端（delivery_card.py + extension_runtime.py）

## 目标
`GET /extensions/workbench/delivery?codeRunId=<id>` 只读聚合一个 Code Run 的交付信息（目标 / 改动 / 检查 / 评论 / 批注 / 证据 / 操作），沿 `continuedBy` 解析到链尾。只读、不落盘、不改现有 store。

## 现有基础（先读）
- `code_workspace.py`：`get_run(run_id)`（public run + `diff`/`testOutput`/`agentOutput`/`logTail`/`claim`；`continuedBy` 为后继 run id 字符串；字段含 `branch/worktree/status/prompt/testCommand/model/agentKind/pushedAt/pushedRemote/prUrl/mergeCommit/checkpointCommit/reviewComments` 等）、`get_diff(run_id, scope="turn")` → `{ok, diff, stats:{files, filesChanged, additions, deletions, text}, truncated, ...}`、`list_comments(run_id)` → `[{id,file,line,deliveryStatus,replyStatus,...}]`。
- `worktree_board.py` 的 `_orchestration_index()`：`orchestration.list_runs()` + `tasks_for_run(run_id)` 反查 task/dispatch（dispatch 含 `codeRunId`；run 含 `id/objective/mainSessionId/workspaceId`）。
- `pr_watch.py`：`list_watches()` → watch 含 `id/codeRunId/runId/prUrl/enabled/lastStatus/lastActionAt/lastActionInfo/lastError/updatedAt`。
- `extension_runtime.py`：`handles()` / `_dispatch()` 现有 `/extensions/workbench/worktrees`、`/extensions/needs-you` 写法；`self.workspaces` 是 `CodeWorkspaceStore`，`self.orchestration`、`self.pr_watches`。
- `<state>/agent-sessions/<mainSessionId>/annotations.json`（T96-1 格式 `{"version":1,"annotations":[...]}`；直接读文件，不存在/损坏当 0，不要 import `session_annotations`）。

## 文件白名单
- 新建 `delivery_card.py`（~300 行）
- 新建 `tests/test_delivery_card.py`
- 改 `extension_runtime.py`（`__init__` 挂 `DeliveryCard`；`handles()` 认 `/extensions/workbench/delivery`；`_dispatch` 委派；只 GET）

## 接口契约
- `class DeliveryCardError(RuntimeError)`（`code="bad_request"`, `status=400`）。
- `class DeliveryCard(state_dir, *, code_workspaces=None, orchestration=None, pr_watches=None, rework=None, session_annotations=None)`：依赖均可 None（None 时对应段降级为空，不 500）。
- `get(code_run_id)` → `{"ok": True, "delivery": {...}}`；空 codeRunId → 400 `bad_request`；run 不存在（含 store 抛的 not_found）→ 404 `not_found`。
- `delivery` 字段全部存在，缺失用 `null/""/[]/0`：
  ```
  {
    "target": {"codeRunId","workspaceId","title","agentKind","model","status","branch","worktree","createdAt","endedAt","mainSessionId"},
    "diff": {"scope","files":[path...≤50],"filesChanged","additions","deletions","truncated"},
    "checks": {"commit","pushedAt","pushedRemote","prUrl","prWatch":null|{"id","prUrl","enabled","lastActionAt","lastActionInfo","lastError"},"tests":{"command","outputTail"}},
    "comments": {"total","open","sent"},
    "annotations": {"count"},
    "verdicts": [],
    "rework": {"attempts":0,"max":3,"history":[]},
    "evidence": [{"id","label","value"}],
    "actions": [{"id","label","url"?}]
  }
  ```
- 解析规则：
  - 链尾：从 `code_run_id` 沿 `continuedBy` 最多 20 跳（循环保护），tail 为最终 run。
  - target.title：orchestration 反查 task title → run objective → prompt 首行（≤120 字）→ codeRunId；agentKind/model 取 run 的 `agentKind`/`model` 或 `providerAgent`，缺省 `"claude"`/`""`；mainSessionId 取 run.mainSessionId（空 ""）。
  - diff：`get_diff(tail_id, scope="turn")`；`stats.filesChanged == 0` 时再试 `"uncommitted"`；取 `stats.files/filesChanged/additions/deletions` 与 `truncated`；抛错时 `scope` 保留尝试值、其余 0/[]/False。
  - checks：`commit = run.mergeCommit or run.checkpointCommit or ""`；`pushedAt/pushedRemote/prUrl` 取 tail run；`prWatch` 从 `pr_watches.list_watches()` 匹配 `codeRunId == tail_id`（多条取 `updatedAt` 最新）；`tests.command = tail.testCommand or ""`；`tests.outputTail = (tail.testOutput or "")[-4000:]`。
  - comments：`list_comments(tail_id)`：`total=len`；`sent = deliveryStatus=="delivered"`；`open = total - sent - cancelled(deliveryStatus=="cancelled")`；异常降级 0。
  - annotations.count：读 `<state>/agent-sessions/<mainSessionId>/annotations.json` 的 `annotations` 总数。
  - evidence 至少 4 条：`diff`（`N 个文件 +A -D`）、`tests`（command 或 `未记录测试命令`）、`commit`（sha 或 `未提交`）、`pr`（prUrl 或 `未创建 PR`），每条 `{id,label,value}`。
  - actions 固定 `[{id:"copy_summary",label:"复制摘要"},{id:"open_worker",label:"查看 Worker 详情"}]`；有 prUrl 追加 `{id:"open_pr",label:"打开 PR",url:prUrl}`；v1.97 再追加 review/rework。
  - `rework` 依赖若提供 `delivery_summary(code_run_id)` 类方法可选填充，否则默认空（v1.97 接入）。
- `extension_runtime.py`：仅 GET（其它 405）；`handles()` 认路径；`_dispatch` 调 `self.delivery_card.get(_query("codeRunId"))`；`DeliveryCardError` 输出 `{error, code}` 对应 status；未知异常 500 中文；`bridge.py` 0 行。

## 验收命令
- `python3 -m unittest tests.test_delivery_card`
- `python3 -m unittest tests.test_extension_runtime tests.test_worktree_board`
- `bash scripts/check.sh`

## 测试要求（tests/test_delivery_card.py，fake store + 一条真实 bridge HTTP）
1. 完整交付：fake code_workspaces + fake orchestration + fake pr_watches + 临时 `annotations.json` → 全字段正确；链尾解析 root→child→grandchild。
2. 降级：依赖 None/抛异常 → 200 结构完整不 500；未知 run 404 `not_found`；缺 codeRunId 400 `bad_request`；循环 continuedBy 不卡死。
3. prWatch 匹配 tail；comments 计数（delivered/cancelled/queued）；diff turn→uncommitted 回退。
4. 真实 bridge HTTP（临时 state）：无会话 401；带会话 GET 缺 codeRunId 400 / 未知 404；POST 405。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
