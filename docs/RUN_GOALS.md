# Run Goals 完成标准（S4-5 后端）

本文规定 Agent Office Run 的 Goal 数据契约、API、协调者轮次评估、自动继续、暂停/清除、安全与已知限制。本次交付只覆盖后端与测试，不包含前端 UI。

## 数据模型

Run 新增可选字段 `goal`，默认 `null`。公开 Run（列表、详情、snapshot、transcript、Goal GET）都会携带该字段；内部去重状态不会出现在公开对象中。

```json
{
  "criteria": "实现并验证目标",
  "verifyCommand": "python3 -m unittest",
  "maxIterations": 5,
  "iterations": 0,
  "status": "active",
  "lastCheck": {
    "at": "2026-12-16T09:00:00Z",
    "met": false,
    "source": "command",
    "exitCode": 1,
    "summary": "验证命令失败（exit 1）\n..."
  },
  "history": [
    {
      "at": "2026-12-16T09:00:00Z",
      "iteration": 0,
      "met": false,
      "source": "command",
      "exitCode": 1,
      "summary": "验证命令失败（exit 1）\n..."
    }
  ],
  "createdAt": "2026-12-16T09:00:00Z",
  "updatedAt": "2026-12-16T09:00:00Z"
}
```

字段约束：

- `criteria`：字符串，trim 后非空，长度 1..4000。
- `verifyCommand`：字符串，可省略，默认为空；trim 后长度不超过 2000。空字符串表示使用协调者最终回复标记判定。
- `maxIterations`：严格整数（拒绝布尔值、浮点数、数字字符串），范围 1..20，默认 5。
- `iterations`：已安排的自动继续次数，初始 0。
- `status`：`active`、`met`、`max_reached`、`paused`、`cleared` 之一。
- `lastCheck`：`null` 或最近一次评估记录。字段固定为 `at`、`met`、`source`、`exitCode`、`summary`。
- `history`：按时间顺序保留最近 20 条评估记录；每项额外包含 `iteration`，其值是本次评估前 `goal.iterations` 的值（初始评估为 0，第一次自动继续后的评估为 1，以此类推）。
- `source` 只允许 `command` 或 `coordinator`；非命令评估的 `exitCode` 为 `null`。
- 时间均为 UTC ISO-8601，格式 `YYYY-MM-DDTHH:MM:SSZ`。

## HTTP API

所有接口沿用现有 `/orchestration` 路由的浏览器鉴权、JSON 错误格式 `{"error": "...", "code": "..."}` 和脱敏规则。未知 Run 返回 `404` / `not_found`。

### GET `/orchestration/runs/<runId>/goal`

返回当前 Goal 或 `null`：

```json
{"runId": "run-...", "goal": {"criteria": "...", "...": "..."}}
```

```json
{"runId": "run-...", "goal": null}
```

### POST `/orchestration/runs/<runId>/goal`

请求体：

```json
{
  "criteria": "必须满足的完成标准",
  "verifyCommand": "可选的验证命令",
  "maxIterations": 5
}
```

成功返回 `200 {"goal": {...}}`。新建和替换行为一致：

- `status="active"`、`iterations=0`、`lastCheck=null`、`history=[]`。
- 更新 `createdAt` / `updatedAt`；旧 Goal 中尚未投递的自动继续消息会被取消并从协调者事件队列移除，不会污染新 Goal。
- 更新内部 Goal revision，使进行中的旧验证结果失效，不能写回新 Goal。

校验失败返回 `400`：

- `bad_goal_criteria`：`criteria` 非字符串、trim 后为空或超过 4000 字符（非对象 JSON 请求经现有路由归一为对象后同样返回该 400）。
- `bad_goal_verify_command`：`verifyCommand` 非字符串或超过 2000 字符。
- `bad_goal_max_iterations`：`maxIterations` 非严格整数或不在 1..20。

### POST `/orchestration/runs/<runId>/goal/pause`

请求体必须是：

```json
{"paused": true}
```

或：

```json
{"paused": false}
```

`paused` 缺失或不是布尔值返回 `400` / `bad_goal_paused`。Run 没有 Goal 返回 `409` / `goal_not_set`。

状态规则：

- `paused=true`：当前 `status="active"` 时改为 `paused`；已 `paused` 时幂等返回 `200`。尚在 `queued` 的自动继续消息会被取消并移除事件，且对应未执行的 `iterations` 回退，避免暂停/恢复白白消耗次数。
- `paused=false`：当前 `status="paused"` 时改回 `active`。如果已有 `lastCheck.met=false`、`iterations < maxIterations`，且 Run 仍在自动调度（`auto=true`、`status` 不是 `paused`/`done`），会立刻排队一条自动继续消息；协调者空闲时由 bridge 唤醒一次。已 `active` 时幂等返回 `200`，不会重复排队。
- `met`、`max_reached`、`cleared` 均为终态，暂停或恢复均返回 `409` / `goal_terminal`。

成功返回 `200 {"goal": {...}}`。

### DELETE `/orchestration/runs/<runId>/goal`

固定响应格式为 `200 {"goal": {...}}`：

- 有 Goal 时：保留 `history` 与 `lastCheck`，将 `status` 置为 `cleared`，取消尚未投递的自动继续消息，不再评估或自动继续；重复 DELETE 幂等返回同一 `cleared` Goal。
- Run 存在但从未设置 Goal 时：返回 `200 {"goal": null}`。
- Run 不存在：返回 `404` / `not_found`。

## 评估触发与规则

Goal 只在一轮协调者**正常结束收尾**时评估，满足以下全部条件才触发：

- 协调者会话正常退出，退出码为 0，没有协调者错误。
- 本轮不是用户打断、超时或外部信号恢复的轮次。
- Run 未被暂停/移除，Goal 当前 `status="active"`。

因此：设置 Goal 本身不会立刻触发验证；协调者失败轮次、被打断轮次、Run 暂停期间不评估；board/scheduler 模式的 Run 不参与自动 Goal 评估。协调者通过 worker 完成、重试、停止、handoff、用户消息或 session resume 唤醒并正常结束的每一轮，都走同一评估路径。

bridge 重启后，持久化 Goal 会继续生效：

- 正在运行的协调者会话由 session-host 重新接管，正常收尾后只评估一次。
- 若 bridge 在验证命令执行期间退出，`goalPendingEval` 会被恢复；同一 `turnId` 不会重复评估或重复排队。
- `goalEvaluatedTurnIds`、`goalPendingEval`、`goalRevision` 等内部字段只在持久化状态中存在，公开 Run 不返回。

### 1. `verifyCommand` 非空（命令验证）

- 优先级高于协调者回复标记。
- 命令按明确的 shell 语义执行：`/bin/sh -c <verifyCommand>`。
- 工作目录解析顺序：
  1. 若 Run 存在可用的 `coordinatorWorktree` 或 `worktree` 目录，使用该目录。
  2. 否则通过 `CODE_WORKSPACES.get_workspace(run.workspaceId)` 读取工作区路径。
  3. 读取失败、路径为空或目录不存在时，不执行命令，直接判定 `met=false`、`source="command"`、`exitCode=null`，并在 `summary` 中明确记录工作目录失败原因。
- 默认超时 120 秒；环境变量 `AO_GOAL_VERIFY_TIMEOUT` 可覆盖，合法范围 1..600 秒（超出范围按边界夹取，非数字/非有限值回退 120）。
- stdout 与 stderr 合并采集；只保留有限滚动窗口用于脱敏，脱敏后再截取最后 8000 个 UTF-8 字节作为证据尾部，避免大输出占满状态文件。
- 超时后向该命令独立进程组发送 `SIGKILL`，等待回收，并把 `exitCode` 记为 `null`。
- 退出码 0 => `met=true`；非 0 或超时 => `met=false`。`summary` 带中文状态头（通过/失败/超时）和脱敏后的输出尾部。
- 该命令在协调者后台轮次线程中执行，不占用 HTTP 事件循环；执行子进程时不持有 orchestration 存储锁。

### 2. `verifyCommand` 为空（协调者标记）

- 检查本轮协调者最终解析文本（非工具日志）的每一行。
- 只有单行 `trim()` 后大小写不敏感地**精确等于** `GOAL_MET` 才算满足。
- 采用独占行规则：`GOAL_MET: reason`、`prefix GOAL_MET`、代码块中的行内提及等都不算满足。真实完成时请单独输出一行，例如：

```text
检查完成，所有验收项通过。
GOAL_MET
```

- `source="coordinator"`、`exitCode=null`。满足时 `summary` 为“协调者最终回复包含独立行 GOAL_MET”，否则为“协调者最终回复未包含独立行 GOAL_MET”。

## 状态机与自动继续

每次评估会写入 `lastCheck`、追加 `history`（最多 20 条）、更新 `updatedAt`，并在 Run 时间线（`messages`，`type="goal"`）记录中文事件。

| 评估结果 | 状态变化 | 自动继续 | 时间线事件 |
| --- | --- | --- | --- |
| `met=true` | `status="met"` | 不继续；取消仍未投递的 Goal 自动消息 | `目标完成标准已满足`，含来源、退出码与脱敏摘要 |
| `met=false` 且 `iterations < maxIterations` | 保持 `active`，`iterations += 1` | 原子排队一条 Goal 自动继续消息，并加入 `coordinatorEvents` | `Goal 未满足，已排队自动继续` |
| `met=false` 且 `iterations >= maxIterations` | `status="max_reached"` | 不继续 | `目标已达到最大自动继续次数`，含最后证据 |

`met` 不会强制把 Run 改成 `done`；正常 Run 收尾仍由协调者 `finish` 或现有生命周期决定。若协调者在同一轮调用了 `finish`，但 Goal 评估未满足且仍有剩余次数，系统会把 Run 从 `done` 重新打开为 `running`/`auto=true` 并投递自动继续消息；达到 `met` 或 `max_reached` 后则保留 `done`。

### 自动继续消息

自动继续复用既有 `messageQueue` 和 `coordinatorEvents` 机制，不新建旁路队列：

- 目标固定为 `coordinator`，`mode="queue"`，`priority="normal"`。
- 通过 `createdBy="goal"`、`source="goal"`、`from="goal"` 与用户消息区分。
- 队列项带元数据：`goalContinuation=true`、`goalIteration`、`goalRevision`。
- 正文包含：当前 `criteria`、完成动作要求、以及上次未满足证据的脱敏截断摘要。
- 若配置了 `verifyCommand`，要求继续修改直到验证命令返回 0；否则要求完成目标后在最终回复最后一行单独输出 `GOAL_MET`。
- 同一时刻最多保留一条 `queued` 的 Goal 自动继续消息。若用户在自动继续尚未投递时又触发了一轮评估，系统只记录检查结果并等待已有自动消息，不叠加队列。
- 自动消息与用户消息共享同一队列/事件顺序；用户立即消息可优先投递，但两者都会各自送达，Goal 暂停/清除/替换只取消 `goalContinuation` 消息，不会动用户消息。

### 暂停、恢复、清除

- Goal `paused` 时不执行验证，也不根据协调者标记判定完成；已投递正在执行的轮次可以自然结束，但其结果不会写回暂停中的 Goal。
- 暂停期间取消的 `queued` 自动消息会回退 `iterations`；恢复时若已有未满足评估且次数未耗尽，再重新排队一次。
- Goal `cleared` 后不再评估、不再自动继续；`history`、`lastCheck` 保留供审计。
- 在验证命令执行期间暂停、清除或替换 Goal 时，进行中的旧结果会因状态或 revision 变化被丢弃，不会覆盖新状态。

## 幂等、并发与重启

- 每个协调者轮次使用持久化请求/会话标识作为 `turnId`，`goalEvaluatedTurnIds` 记录最近评估轮次，同一轮重复回调不会二次评估。
- 在验证命令执行前持久化 `goalPendingEval`；bridge 重启后恢复未完成评估，已完成的轮次直接跳过。
- 评估、`history`/`lastCheck` 写入、`iterations` 递增、自动继续消息和协调者事件在同一把 orchestration 锁内原子落盘，避免并发重复入队。
- 同一 Run 的协调者循环继续由 `_COORDINATOR_ACTIVE` 单飞保护；Goal 恢复/重启唤醒复用 `_spawn_coordinator_thread`，不会并行启动多个协调者轮次。
- Run 暂停、协调者停止证明、打断替换、普通失败和失败重试的既有语义不变。只有正常结束的轮次参与 Goal 评估。

## 安全与脱敏

验证命令输出、`summary`、历史记录、Goal 时间线消息和自动继续证据在落盘前都会脱敏：

- 复用 bridge 的递归脱敏，覆盖 Run 协调者 token、dispatch token、远程主机密钥以及常见 `ao_pair_` / `ao_poll_` / `ao_sess_` token 和 Bearer token。
- 额外收集当前进程环境变量中名称含 `TOKEN`、`SECRET`、`PASSWORD`、`API_KEY`、`PRIVATE_KEY`、`ACCESS_KEY`、`CREDENTIAL`、`AUTHORIZATION` 等模式且长度合理的值并替换为 `[redacted]`。
- 额外覆盖常见 `sk-` / `pk-` / `rk-`、GitHub `gh*_`、Slack `xox*` 以及 `api_key=...`、`token=...`、`password=...` 形态。
- 不记录验证进程的环境变量，不把原始命令输出写入协调者日志；只写入脱敏摘要。
- 命令超时使用独立进程组并 `SIGKILL` 整个组，防止子进程残留。

用户提供的 `criteria` 与 `verifyCommand` 会按契约持久化并在 Run 公开字段中返回；不要把真实密钥直接写入这两个字段。需要读取环境变量时，在验证命令中引用变量并在输出端依赖上述脱敏。

## 限制与未覆盖范围

- 不包含任何前端 UI 改动；前端可按本文契约实现轮询与操作。
- board/scheduler 模式 Run 可保存 Goal 与手动暂停/清除，但自动评估只接入协调者轮次。
- 当前仓库没有独立的 Run 级协调者 worktree 字段；实际协调者在 Code Workspace 的项目目录运行，因此 `verifyCommand` 默认也在该 workspace 目录执行。若未来持久化 `coordinatorWorktree`，现有解析顺序会优先使用它。
- Goal 达成本身不替代协调者 `finish` 或现有 Run 生命周期；本条按 S4-5 契约实现“满足后停止自动继续”，不强制关闭 Run。
- 验证命令正常超时时会清理整个进程组；若 bridge 在验证期间被外部直接终止，正在运行的验证子进程不会由新 bridge 重新接管，可能自行运行到结束。后续如需跨进程崩溃回收，可接入现有 session-host/runner 进程宿主。
- 本次未运行前端 E2E；后端使用真实 bridge 子进程和 fake 协调者 CLI 完成进程级回归。
