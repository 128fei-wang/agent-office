# 多 Agent 编排（1.70）

入口：Workbench 左侧「🧭 编排」→「任务板」（`work.html`）。

这是 Orca Run/Task/Dispatch 模型在 Agent Office 的本地零依赖版本，并蒸馏了 T3 Code 的线程式控制面：一个运行 = 一个协调者线程 + 项目 worktree + 文件/终端/审批 + 苹果风格布局。

## 协调者驱动模式（1.70，默认）

新建运行时选择 **协调者 Agent**（默认 Claude Code）和 **执行 Worker**（默认 Codex CLI）。运行创建后自动开始，**不会预先生成任务清单**：

1. 桥接进程启动协调者的一轮一次性进程（`coordinatorCmd`），把目标、项目目录、当前状态和 `scripts/orchctl.py` 用法写进 `AGENT_OFFICE_PROMPT`，并注入 `AO_ORCH_URL` / `AO_ORCH_RUN` / `AO_ORCH_TOKEN`。Claude 协调者以 `--output-format stream-json --verbose` 输出逐行结构化事件，桥接在进程运行期间实时读取并写入协调者日志。
2. 协调者用 `orchctl.py task-add` 创建任务、用 `orchctl.py dispatch --task <id>` 派给 Worker；dispatch 后结束本轮，不等待 worker。
3. 每个 Worker 仍在独立 worktree 中运行，经过 runner 的 diff / 测试 / 路径范围门禁。Worker 完成、失败、提问、派生 helper、被停止或用户发消息时，事件写入该 Run 的持久化 FIFO 队列，由桥接按顺序再次唤醒协调者；同一 Run 同时只运行一轮协调者，轮次中到达的事件留待后续轮次处理。
4. 协调者用 `orchctl.py inbox` 看 diff、diffStat、测试输出与消息，用 `state` 看不含 diff/tests 的状态快照，用 `worker-list` / `worker-show` 查看 worker 存活与输出；再 `accept`（提交 worker 分支并自动尝试合入项目当前分支，返回 `mergedToBase` 与 `baseMerge`；只有 `mergedToBase=true` 才算已合入）、`retry`、`stop`、`task-cancel` 或添加后续任务，用 `say` 和 `finish` 对用户说话。任务全部结束且没有运行中的 worker 后，只有 `finish` 才会结束运行；运行结束后用户仍可在协调者线程里继续发消息，运行会重新打开。
5. 工作板右侧显示协调者线程（用户/协调者消息）与动态出现的任务卡；验收会自动尝试合入项目当前分支，若因项目工作区未提交或冲突未合入（`baseMerge.ok=false`），解决后仍可在任务详情点 **合入项目**（`merge-to-base`）合入。

协调者 Agent 命令（由本机 Agent 检测自动提供，`/system/local-agents` 的 `coordinatorCommand`）：

- Claude Code：`--restricted --tools "Bash" --allowedTools "Bash" --permission-mode acceptEdits --permission-prompts none --output-format stream-json --verbose --no-session-persistence`。`--output-format stream-json --verbose` 让每轮输出可被桥接实时记录并解析为执行事件；只开放 Bash 来调用 `orchctl.py`，不能直接改代码。
- Codex CLI：`--sandbox workspace-write -c sandbox_workspace_write.network_access=true`，允许访问本机回环桥接。

### `orchctl.py` 命令

- 读取：`task-list`、`state`、`inbox [--thread <id>] [--unread]`、`mailbox [--thread <id>] [--unread] [--priority ...]`、`gate-list`、`worker-list`、`worker-show --dispatch <dispatchId>`。
- 多 Run：`run-list [--removed]`、`run-current`、`run-use <runId>`、`run-show <runId> [--removed]`、`run-remove <runId>`（也支持 `run list/current/use/show/remove`）；当前选择按协调者 token/handle 持久化，重启后保持。
- 邮箱：`mark-read --message <id> | --thread <threadId> | --all`；`queue-list` 支持 `--thread`、`--unread`、`--priority` 筛选。
- 任务：`task-add`、`task-cancel --task <taskId> --reason "原因"`、`dispatch --task <taskId>`、`accept --task <taskId>`、`retry --task <taskId>`。
- 决策门：`gate-create --task <taskId> --question "问题" [--options 选项1,选项2]`、`gate-list`、`gate-resolve --gate <gateId> --resolution "回答"`。
- Worker 控制：`stop --dispatch <dispatchId>`、`worker-release`（别名 `release`）`--dispatch <id>`、`worker-abandon`（别名 `abandon`）`--dispatch <id>`、`worker-keep-open`（别名 `keep-open`）`--dispatch <id> [--off]`、`worker-list`、`worker-show --dispatch <dispatchId>`。
- 资源账本：`worker-list [--state <state>] [--include-remote]`（等价别名 `resources`）返回每个 Worker 的资源条目、worktree 实际检查、helper/子 dispatch 清单和一致性校验。
- 对话与结束：`say --text "给用户的话"`、`finish --summary "最终总结"`。
- `task-add` 支持 `--spec` 或 `--spec-file <path|->`（`-` 从 stdin 读取，覆盖 `--spec`）。`--deps` 同时支持 JSON 数组（如 `'["otask-a","otask-b"]'`）和逗号分隔的任务 ID，并校验依赖存在于同一 Run。
- `state` 返回 Run / Task / Dispatch / Message / Gate 快照，但不带 diff 和 tests；`inbox` 带 diff / tests，供验收前检查。

全局参数 `--url`、`--run`、`--token`、`--request-id` 写在子命令之前。`--request-id` 是协调者写操作的幂等键：同一 Run、调用方与路由下重放相同 ID 会返回首次成功的状态码和响应体，不会重复创建任务、派发或修改状态；同 ID 不同 payload 返回 `409 idempotency_conflict`。仅 2xx 响应会写入缓存，每个 Run 最多保留 200 条。HTTP 接口等价接受请求头 `X-Agent-Office-Request-Id`、`X-Orchestration-Request-Id`、`Idempotency-Key`，或请求体 `requestId` / `idempotencyKey`；见 [API_CONTRACTS.md](API_CONTRACTS.md)。

### 协调者 HTTP 接口

基础路径为 `POST /orchestration/coordinator/<runId>/<action>`，需要该 Run 的 `X-Orchestration-Token`（或已持久绑定的协调者 handle）；token 只注入给协调者，公开 API 不暴露：

```text
run-list     {removed?}             # 含 currentRunId
run-current  {}
run-use      {runId}
run-show     {runId, removed?}
task-add     {title, spec, deps?}
task-list    {}
state        {}
inbox        {threadId?, unread?, target?, priority?, status?}
mailbox      {threadId?, unread?, target?, priority?, status?}
mark-read    {messageId} | {threadId} | {all: true}
send         {target|route, text, mode?, priority?, threadId?, parentMessageId?}
queue-list   {target?, status?, threadId?, unread?, priority?}
task-cancel  {taskId, reason?}
dispatch     {taskId, agentName?, agentCmd?}
accept       {taskId, dispatchId?}   # 返回 task, mergeCommit, mergedToBase, baseMerge
retry        {taskId}
stop         {dispatchId}
worker-list  {includeRemote?, state?}
resource-list {includeRemote?, state?}
worker-show  {dispatchId}
worker-release  {dispatchId, reason?}
worker-abandon  {dispatchId, reason?}
worker-keep-open {dispatchId, keepOpen?, autoReleaseAt?, autoReleaseSeconds?}
gate-create  {taskId, question, options?}
gate-list    {}
gate-resolve {gateId, resolution}
say          {text}
finish       {summary}
```

### Worker 追问、打断与任务 API（1.71.4）

- `task-list --ready` 只列可开工任务；`--brief` 压缩 spec（≤160 字符）/result 摘要，适合协调者快速查看。
- `task-update --task <id> [--status pending|ready|failed|blocked] [--result 文本] [--note 备注]`：协调者更新任务状态/结果/备注；`--status completed` 会走验收流程（等价 `accept`，提交 worker 分支并自动尝试合入当前分支）。活动 Worker 存在时不能把任务改回 pending/ready。
- `request-show --id <requestId>` 查幂等请求是否已生效（返回 `found` 与缓存响应）。
- `run-current` 返回当前绑定 Run 的公开信息（不含 token）。
- `worker-read --dispatch <id> [--cursor N] [--limit 40]` 以游标读取解析后的 Worker 事件（Bash/Edit 工具块、文本），并返回 `liveness` 与 `observation.waitingOnHuman`（开放 gate 或日志中等待人工审批/输入时标记）；`worker-list` / `worker-show` 也带 `observation`。
- `send --dispatch <id> --text "…" [--interrupt]`：
  - 对已结束/失败/停止的 Worker：创建一个 follow-up 任务（标题 `Follow-up: …`，spec 保留原任务 + 追问 + 上次结果摘要；若原任务已验收则依赖原任务并从其提交基线开始），自动派发并复用原 Agent 配置。
  - 对正在运行的 Worker：`--interrupt` 先用停止证明停止旧 Worker，再把指令与中断前输出摘要追加进任务 spec，重新派发尝试；不能证明停止时返回 `stop_unknown`。不带 `--interrupt` 返回 `409 worker_busy`。
  - 启动前检查 Run 并发上限（`concurrency`，1–4），超限返回 `409 concurrency_limit`（dispatch 与 follow-up 同样受限）。

### 完成前检查与 `task-cancel`

- `finish` 先检查未结束的任务：只要仍有 `pending`、`ready`、`dispatched`、`review`、`racing` 或 `blocked` 任务，接口返回 `409`（`code: "unfinished_tasks"`）并列出任务。
- `finish` 随后检查运行中的 worker：只要仍有 `queued`、`starting` 或 `running` 的 dispatch，接口返回 `409`（`code: "active_workers"`）并列出 dispatch。
- 没有任务（空任务列表）时允许 `finish`；已完成、失败或已取消的任务也不阻塞结束。
- 不需要或已放弃的任务用 `task-cancel` 取消：任务变为 `failed`、标记 `cancelled: true` 并记录原因，之后不再阻塞 `finish`。已验收（`done`）任务不能取消（`409 task_done`）；有活动 worker 时必须先用 `stop` 停止（否则 `409 active_dispatch`）。

### Worker `/ask` 与决策门

- worker 可向 `/orchestration/dispatches/<dispatchId>/ask` 提问，桥接创建关联该 task / dispatch 的 open gate 并唤醒协调者。默认等待协调者答复 300 秒；请求体 `waitSeconds` 可调，服务端钳制在 `0` 到 `600` 秒。
- 协调者通过 `gate-list` 查看问题，用 `gate-resolve --gate <gateId> --resolution "答案"` 回答。等待中的 `/ask` 在超时前看到 gate 已解决，会返回 HTTP 200、`status: "answered"` 和 `answer`，同一个 worker 进程据此继续执行。
- 到等待上限仍未回答、`waitSeconds <= 0`，或未传 `waitSeconds` 且 `wait: false` 时，`/ask` 返回 `202` 与 `status: "pending_decision"`；此时 gate 仍为 open，任务仍被阻塞，worker 不能把提问当成已回答。
- 协调者也可用 `gate-create` 主动创建需要用户决定的门。存在 open gate 时任务的 `gateOpen` 为 `true`，会阻止进入 ready、派发（`409 gate_open`）和验收（`409 gate_open`）。
- `gate-resolve` 要求非空答案，记录 `resolution`、`resolvedAt`、`resolvedBy`；同一任务有多个 open gate 时，只有全部解决后 `gateOpen` 才清除。重复解决已关闭 gate 返回 `409 gate_closed`。任务板 `/orchestration/gates/<gateId>/resolve` 也可回答 gate，并会在协调者模式下安排一次 `gate_resolved` 唤醒。

### 事件队列、重启恢复与文件

- Run / Task / Dispatch / Message / Gate、协调者待处理事件和幂等请求缓存都持久化在 `<state>/orchestration.json`。写入使用锁、临时文件、`fsync` 和原子替换。
- 协调者事件队列是持久化 FIFO（最多保留最近 100 条），`run.coordinatorQueue` 暴露当前长度；每个 Run 串行执行协调者轮次。Worker 完成 / 失败 / 停止 / 提问 / 派生、用户消息、用户验收或解决 gate、以及恢复事件都会入队。
- 桥接重启时执行协调者恢复：清理遗留的 `working` / `waking` 状态，继续消费持久队列；如果重启打断了正在执行的协调者轮次且队列为空，会补入 `recovered` 事件并重新唤醒。`paused` / `done` 的 Run 不会自动恢复。
- `<state>/orchestration-coordinator/<runId>.log` 保存最近一轮协调者的原始输出（每轮覆盖）。Claude 协调者以 `--output-format stream-json --verbose` 运行时，桥接在协调者进程运行期间逐行读取并实时写入该文件，而不是等轮次结束后才落盘。
- `<state>/orchestration-coordinator/<runId>-thread.md` 追加每轮摘要（时间、唤醒原因、耗时、错误和输出尾部）；下一轮提示词会注入该文件最后 5000 个字符，形成跨轮线程记忆。
- `<state>/orchestration-coordinator/<runId>-state.json` 每轮写当前任务、调度、决策门和消息状态。注入提示词的当前状态 JSON 超过 24,000 字符时会压缩并标记 `truncated: true`，但该落盘 state 文件不受 24,000 字符截断限制（消息列表仍保留最近 200 条，字段仍受各自长度上限约束）。

### 会话页与工具调用展示

`session.html`（`src/session.js`）轮询 `/orchestration/runs/<id>/transcript`，在同一页面展示协调者与 Worker 的执行过程：

- 协调者：按 `coordinatorEvents` 渲染工具调用块，展示 Bash 命令、输出与耗时等执行事件。
- Worker：按 Worker 的 `events` / `toolCalls` 渲染工具调用块，同样展示 Bash 命令、输出与耗时。
- 右侧面板提供“文件”和“Changes”标签页：文件树读取 Worker worktree 并支持预览文件，Changes 展示各个 Worker 的未合入 diff 与 diffStat。

### 尝试链、熔断与停止证明

- 每次 `retry` 创建新的 dispatch：`attempt` 递增、`retryOf` 指向上一 dispatch，并继承同一重试链的 `startFailures`。
- Worker 启动失败由 `fail_dispatch` 记录 `error`、`failedStage`（默认 `worker_start`）、`residualResources` 列表并递增 `startFailures`。同一重试链累计到 3 次启动失败时，dispatch 和 task 都标记 `circuitBroken: true`，任务失败；后续 `retry` 返回 `409 circuit_broken`。Worker 自己通过 `/done` 上报 `failed` 属于执行失败，不增加该计数。
- `stop` 使用停止证明：先级联处理子 helper，再验证目标 code run / runner 是否已退出或成功收到停止信号。证明成立才把 dispatch 置为 `stopped` 并返回 `stopProof`；无法证明时返回 HTTP 502、`code: "stop_unknown"` 和 `stopProof`（`confirmed: false`，`reason` 如 `stop_unknown`、`kill_failed` 或 `code_run_missing`），不会把目标 dispatch 谎报为 `stopped`。
- `worker-list` 列出本 Run 每个 dispatch 的 `status`、`attempt`、`retryOf`、`startFailures`、`circuitBroken`、`failedStage`、`branch`、`error` 和 `liveness`。
- `worker-show` 返回公开 dispatch 详情（含 `failedStage`、`residualResources`、diff、tests、最近 30 条 `toolCalls` 与总 `toolCount`）、`liveness`、关联 `codeRun` 信息及最多 4000 字符的 `outputTail`。`liveness.state` 为 `live` / `exited` / `unverifiable`，并附带 `proof`（如 `pid_alive`、`pid_gone`、`runner_terminal`、`no_pid`）。

### 资源生命周期与自动释放

- 默认策略在 dispatch 进入终态后等待 120 秒。优先级为 dispatch 请求 > task 配置 > 重试/续作来源的秒数 > Run 默认；Run、task、dispatch 都支持 `autoReleaseSeconds`（0 关闭）与绝对时间 `autoReleaseAt`（ISO-8601 或 Unix 秒）。`keepOpen: true` 保留 Worker 并阻止自动释放，关闭后按已记录的 `autoReleaseAt` 继续。
- `worker-release` 只接受已结算且已证明退出（`liveness.state == "exited"`）的 dispatch；活动 Worker 返回 `409 worker_active`，无法证明退出返回 `502 release_unknown`。重复调用幂等返回 `already: true`。
- 释放总是保留未提交或未合并改动。`CodeWorkspaceStore` 通过真实 `git status`、提交祖先关系、共享路径/分支、进程状态检查 worktree；仅当无脏改动、无未合并提交、无共享引用且目录已登记时才执行非强制的 `git worktree remove`。否则保留 worktree，并在账本的 `worktree.state`、`worktree.retainReasons`、`worktree.retainReason` 中明确记录原因。
- helper 子树不会在仍被引用时被误删：父 worktree 下存在未释放的嵌套 helper worktree 时保留父目录并标记 `nested_helper_worktrees`；helper 释放后再次调用 `worker-release` 会安全重试残留 worktree 清理。
- `worker-abandon` 只设置 `abandoned/fenced`，停止把消息路由到该 Worker，不杀进程也不声称进程已停止（返回 `processStopClaimed: false`）。它不删除 worktree；显式 `worker-release` 仍负责释放。
- `worker-list` 的 `resources` 条目包含 `state`（`active` / `reclaimable` / `retained` / `release_unknown` / `release_failed` / `released`）、`autoReleaseAt`、`keepOpen`、`releasedAt`、`releaseState`、`releaseProof`、`worktree` 实际状态、`liveness`、`helpers`、`issues` 与 `consistent`。响应顶层的 `reconciliation` 报告账本问题与 AO 自有 worktree 目录中的未登记孤儿目录；只报告，不自动删除。
- 远端 dispatch 保留 `remoteHostId`、`remoteJobId`、`remoteRunId`、`remoteCodeRunId` 等元数据；本地不会猜测远端目录并删除，账本以 `remote_worktree_unmanaged` 明确标记远端 worktree 未做本地清理。浏览器可用 `GET /orchestration/runs/<runId>/resources` 查询同一账本。

真实本机回归：Claude Code 协调者 + Codex Worker 在临时仓库 26 秒内完成“加 divide() 与单测”任务，Worker diffStat `2 files changed, +13 -0`、3 个 unittest 通过，协调者检查并验收，`merge-to-base` 后主分支测试通过。

## 任务板模式（旧版，兼容保留）

`mode: "board"` 的运行仍可用：手动加任务 / AI 拆 DAG `/plan`，再点「开始调度」，由调度器按依赖派发。新建运行的默认路径已改为协调者驱动。

## 一次完整使用（任务板模式）

1. 先在「新会话」里登记一个 Git 项目（Code Workspace 会创建 worktree）。
2. 打开「编排」→「新建运行」：
   - 目标：例如“把结账页移动端溢出修好，并补回归测试”
   - 项目：选择已登记仓库
   - 执行 Agent：本机 Claude Code / Codex，或自定义命令
   - 并发：1–4，默认 2
   - 测试命令：可选
3. 创建后在任务框输入标题，点「＋ 加任务」；可以多选已有任务作为依赖。
4. 点「开始调度」：
   - 调度器只启动依赖已完成的 ready 任务；
   - 每个 dispatch 在独立 worktree/终端里运行；
   - 默认最多 2 个 worker 同时跑。
5. Worker 结束：
   - 成功 → 任务进入「待验收」，可打开对应代码会话看 diff；
   - 失败 → 任务「失败」，可再次派发；
   - 验收后任务「已完成」，依赖它的任务才会继续。
6. 「INBOX」记录任务创建、worker 启动、完成、失败和验收事件。

## 任务状态

`pending → ready → dispatched → review → done`  
失败：`failed`；竞赛：`racing`；阻塞：`blocked`。

- 调度器不会自动验收；必须由人点「验收完成」。
- worker 成功但未验收时，不会解锁下游任务。
- 每次 dispatch 都有独立 worktree 和 code run；不是把多个 Agent 塞进同一个目录。
- 协调者模式下，`task-cancel` 把未完成任务置为 `failed` 并标记 `cancelled: true`；它不算验收完成，但不再阻塞 `finish`。

## worker 边界

- Worker 只拿到当前 worktree；preamble 明确禁止 push、merge、reset --hard。
- 代码 run 仍然经过 runner 的退出码、diff、测试和 review 门禁。
- 用户显式配置的 Agent 命令拥有本机用户权限；这不是恶意 Agent 沙箱。
- 任务板公共编排接口按浏览器会话鉴权；worker 与协调者接口分别校验各自 dispatch / run token，公开 Run / Dispatch 响应不返回 token。

## HTTP API（P0）

任务板公共接口（协调者专用接口见上文）：

```text
GET  /orchestration/runs
GET  /orchestration/runs/<id>?diff=1
GET  /orchestration/runs/<id>/transcript
POST /orchestration/runs
POST /orchestration/runs/<id>/start | /pause
POST /orchestration/runs/<id>/tasks
POST /orchestration/tasks/<id>/dispatch
POST /orchestration/tasks/<id>/race
POST /orchestration/tasks/<id>/accept
POST /orchestration/tasks/<id>/gates
POST /orchestration/gates/<id>/resolve
POST /orchestration/dispatches/<id>/stop | /retry
POST /orchestration/runs/<id>/messages
```

### 契约版本与浏览器写接口幂等（v1）

- `GET /api/contract` 与 `GET /orchestration/contract`（浏览器会话鉴权）只读返回 `contractVersion: 1`、`schemaVersion: 1`、统一错误码摘要与幂等头说明。
- 关键写路由接入统一 `requestId` 幂等：runs 创建/use/start/pause、tasks 创建、dispatch/accept、gates resolve、messages send/queue、dispatches stop/retry，以及 `/pr-watches`、`/multi-repo/task-folders/.../{commit,release,pr-rollup}`、`/workflows...`。同调用方/方法/路径/requestId 且同 payload 时重放首次 2xx 状态与响应体；payload 不同返回 409；缓存只保留 2xx，最多 200 条，持久化到 `<state>/api-idempotency.json`（0600）。
- 协调者 `/orchestration/coordinator/<runId>/<action>` 继续复用 Run 内 `coordinatorRequests` 缓存，不重复写第二份；缓存条目新增调用方摘要、路由和 payload 指纹以支持冲突检测。
- SSE `/orchestration/runs/<id>/stream` 与 transcript、核心事件顶层增加只增字段 `schemaVersion: 1`、`contractVersion: 1`；旧字段和旧客户端兼容。

`GET /orchestration/runs/<id>/transcript` 返回 `run`、`tasks`、`dispatches`、`messages`、`gates`、`coordinatorLog`、`coordinatorThread`、`coordinatorText` 和 `workers`，并额外通过 `coordinatorEvents` 返回由 `log_events.parse_coordinator_output` 解析后的协调者执行过程事件（如 Bash 命令、输出与耗时等工具调用块）；Worker 条目包含 `toolCalls`、`events`、`permissionMode` 与 `parentDispatchId`；gate 条目包含 `kind`（question/approval/push）、`agentName`、`parentDispatchId`、`depth`。该接口供会话页展示执行过程，按浏览器会话鉴权，公开响应不包含协调者或 Worker token。

## 权限模式、审批上浮与推送确认（P2-6）

- Run/Worker 权限模式四档：`supervised`、`auto-edits`（默认）、`auto`、`full`；子 Worker 不能高于父级/Run（`permission_escalation` 409）。`local_agents.permission_command` 把内置 Claude/Codex 命令改写为对应边界（如 supervised → Claude `--permission-mode manual` 保留 `--restricted`；full → Claude 去 `--restricted` 用 `bypassPermissions`，Codex `danger-full-access`）。
- Worker 通过 `POST /orchestration/dispatches/<id>/approval` 发起审批/推送确认（长轮询，默认 300s，最长 600s），生成带 `agentName` / `parentDispatchId` / `depth` 的 approval/push gate；`/ask` 仍生成 question gate。协调者用 `gate-list` / `gate-resolve` 处理；push gate 绝不自动批准，且 resolve 本身不会执行 push。
- `POST /code/runs/<id>/push` 必须带严格布尔 `confirm: true`，否则 409 `push_confirmation_required`；成功后记录 `pushConfirmedAt`。
- 长任务运行时 runner 每 10 秒刷新 `heartbeat_at`（`AO_RUNNER_HEARTBEAT_SEC` 可调），避免桥接重启把仍存活的 Worker 误判为 orphaned。

## Worker 回调 / Race / Gate

- worker 环境里有 `AGENT_OFFICE_ORCH_DISPATCH`、`AGENT_OFFICE_ORCH_TOKEN`、`AGENT_OFFICE_BRIDGE_URL`；可以 POST `/done`、`/ask`、`/tool` 或 `/spawn`。不上报时仍由 runner 结算。
- `/ask` 的等待答复、超时和协调者 `gate-resolve` 续跑流程见上文「Worker `/ask` 与决策门」；未解决的 gate 会阻塞任务派发与验收。
- 运行可以配置第二个 Agent 命令；任务「对比 2 个」会启动两个 worktree，完成后逐个看 diff，「选此结果」选择一个，其余停止/让位。
- dispatch 可展开 diff、可停止。

## 嵌套 worker 与文件范围（1.63）

- worker 可 POST `/spawn` 派生 helper；最多 2 层；停止父 dispatch 会级联停止子 dispatch。
- run/dispatch 的 `allowedPaths` 会传给 runner 的 expected-paths 门禁，支持 `tests/**`、`src/**`、`*.py` 等 glob；越界 diff 直接失败，不进入 review。失败时会释放该 run 的路径占用，重试不会误报冲突。
- 任务卡显示嵌套层级和允许范围。

## 任务链基线（1.69）

- 依赖任务派发时，自动以前置已验收任务的提交作为新 worktree 的 base；单依赖直接采用，多依赖仅在某个 head 已包含其余依赖时采用。
- 其余情况回退仓库基线，不伪造合并。

## 工具契约（1.64）

- run/dispatch 可设置 `allowedTools`；worker 通过 `/tool` 上报；不在白名单返回 403 并记录 blocked。
- 每个 dispatch 保留最近 100 条工具记录，Workbench 可展开。
- 这是合作式契约 + 审计，不是 OS 级拦截；文件范围仍由 runner 硬门禁。

## 远程/配对主机与 Dispatch 中继（P3-1a 后端/CLI）

### 默认关闭与显式开启

- 配对服务端默认关闭。只有本地浏览器会话或持有有效 coordinator token 的 `orchctl host config --enable ...` 才能开启；关闭后 `/remote/*` 配对、会话兑换与中继端点返回 `remote_disabled`。
- 主机模型统一：`/hosts` 与 `orchctl host list` 始终包含内置 `local` 主机，再列出已配对/注册的远程主机。`host show --host <id|environment>` 返回主机详情及该主机的项目 setup。
- transport 是可配置适配层：
  - `lan` / `tailscale` 使用 `endpoint` HTTP(S) URL；非 loopback 的明文 HTTP 只允许私有 LAN 或 Tailscale 地址，其余场景要求 HTTPS。
  - `ssh` 使用 `transportConfig.command` 配置的命令/参数列表；桥接把请求 JSON（含 bearer token）从 stdin 传入，token 不出现在 argv，不硬编码真实主机或 tailnet。
- LAN/Tailscale 暴露桥接时设置 `BRIDGE_ALLOW_REMOTE=1`；普通非 scoped API 仍要求 `BRIDGE_TOKEN`，`/remote/*` 通过配对码、poll secret 或 scoped session token 单独鉴权。

### 配对与权限

```bash
orchctl --token "$AO_ORCH_TOKEN" host config --enable \
  --name "Build Mac" --environment build --transport lan \
  --endpoint "http://192.0.2.10:8787"
orchctl --token "$AO_ORCH_TOKEN" host pairing-code \
  --scope read,supervised --transport lan \
  --endpoint "http://192.0.2.10:8787"

# 另一台机器的本地桥接提交配对码/QR 载荷
orchctl --token "$LOCAL_ORCH_TOKEN" host pair \
  --uri "agent-office://pair?..." --name "Laptop" --scope supervised
orchctl --token "$LOCAL_ORCH_TOKEN" host pair-status --id <pairingId>

# 服务端审批/撤销设备
orchctl --token "$SERVER_ORCH_TOKEN" host devices
orchctl --token "$SERVER_ORCH_TOKEN" host approve \
  --device <deviceId> --scope supervised
orchctl --token "$SERVER_ORCH_TOKEN" host revoke \
  --device <deviceId> --reason "lost laptop"
```

- `pairing-code` 返回一次性码与 `qrPayload`（`agent-office://pair?...`），载荷携带 `expiresAt`；码只存哈希，默认 300 秒有效（可配置 1–3600 秒），首次 claim 即消费，重复使用/过期/未知分别返回 `pairing_code_used` / `pairing_code_expired` / `pairing_code_invalid`。客户端 `host pair` 会先检查载荷过期（`pairing_payload_expired`），服务端 claim 再次校验。
- 设备状态机为 `pending → approved → revoked`。claim 后未审批兑换会话返回 `device_pending`；审批后兑换 30 天（2592000 秒）session token，服务端只存哈希；撤销立即吊销该设备全部会话。
- scope 顺序为 `read < supervised < full`，服务端逐请求校验：
  - `read`：主机信息、会话信息和 relay 任务状态/结果/事件；
  - `supervised`：发起/停止远程 Worker、查询；
  - `full`：在 `read`/`supervised` 之外可读取远程维护状态（`GET /remote/admin/status`）；配对码签发、设备审批/撤销与 enable 开关仍由本机浏览器/coordinator token 控制，不因远程 token 扩大权限。
  - 越权返回 `403 remote_scope_denied`，无效/过期/撤销会话分别返回 `remote_unauthorized` / `remote_session_expired` / `remote_session_revoked`。
- 配对码、poll secret、session token、认证头不会写入日志、公开主机/设备响应、错误消息或 orchestration transcript；桥接递归脱敏已知凭据与 `ao_pair_*` / `ao_sess_*` / `ao_poll_*` / `Bearer ...`、`token=...`、`password: ...` 等形态字符串。HTTP/SSH 传输不跟随重定向，SSH 请求凭据只走 stdin，不进入 argv。

### 主机放置与项目 setup

```bash
orchctl task-add --title "改接口" --spec "..."
orchctl dispatch --task <taskId> --on build
# --environment build 与 --on build 等价；缺省仍在本机执行

orchctl host show --host build
orchctl project setups --project <workspaceId>
orchctl project setup --project <workspaceId> --on build \
  --mode run --command "npm ci" --path "/srv/repo"
```

- Run 创建/更新、Task 创建、Dispatch、race 与 start-group 都可携带 `--on`/`--environment`（或 `hostId`/`environment`/`transport`）；Task 上的已校验放置会被后续 Dispatch 继承，React 工作台 NewRun 的“Worker 放置主机”选择会随 Run 创建请求发送。放置优先级：本次请求（含 start-group 共享设置）> 父/重试/续作 dispatch > Task > Run 默认 > `local`。缺省本机路径完全兼容。
- 未知主机返回 `host_not_found`，重名主机返回 `host_ambiguous`；离线/配置关闭返回 `remote_host_offline` / `remote_disabled`；网络不可达返回 `remote_host_unreachable`；认证或授权失败返回对应 `remote_*` 错误。这些错误统一携带 `failedStage`、`retryable`、`automaticRetry` 与安全 `details`，任何失败都不会静默回退本机。
- 项目 setup 按 `(projectId, hostId)` 保存，在目标主机创建 worktree 后执行；`host show` 的 `setups[].lastRun` 记录 dispatch、状态、是否真实执行、退出码与安全截断输出。dispatch 上保留 `environment`、`hostId`、`transport`、`hostSetupApplied`、`setupStatus`、`setupExecuted` 等字段。

### 远程 Dispatch 中继与失败语义

- `POST /remote/relay/start` 在中继主机创建隔离的 relay Run/Task/Dispatch，并复用现有 Code Workspace + runner 启动真实 Worker；客户端桥接按 `remoteJobId` 轮询 `GET /remote/relay/<jobId>`，把状态、diff、测试、setup/readiness、事件与结果映射回本地 Dispatch。`POST /remote/relay/<jobId>/stop` 返回远端停止证明。
- 远程失败保留结构化字段：`code`、`failedStage`、`retryable`、`automaticRetry`、`retryPolicy` 与安全 `details`。例如：
  - 不可达：`code=remote_host_unreachable`, `failedStage=remote_transport`, `retryable=true`, `automaticRetry=false`（仅显式重试）；
  - 越权/撤销：`code=remote_scope_denied|remote_session_revoked`, `failedStage=remote_auth`, `retryable=false`；
  - 远端项目路径无效：`code=remote_project_invalid`, `failedStage=remote_project`, `automaticRetry=false`；
  - 远端 Worker 运行失败：`code=remote_worker_failed`, `failedStage=remote_worker`，不增加启动失败熔断计数。
- 启动失败仍沿用三次熔断链；远程失败不会自动计入成功，也不会把运行重试到本机。远程中断/撤销后的新请求必须重新配对或恢复主机，不能把旧失败当作成功。

### 当前限制（未伪装完成）

- React 工作台的 NewRun 与“主机、配对与放置”弹窗已接入主机选择/状态展示；旧 `work.html` 不新增该功能。
- 远程 Worker 的 `/ask` / `/approval` gate 目前留在中继主机，尚未转发到发起端协调者；跨机人工审批属于后续任务。
- 跨主机验收只记录任务完成与远端结果，不自动把远端分支合回本机；多机负载均衡未实现。
- 单 Run 多机迁移与离线队列 MVP 已提供显式导出/导入（见 `docs/MIGRATION.md`）：导入后 Run 默认暂停、活动 Dispatch 标为 `superseded`，不会自动重连远端任务、自动发送消息或自动 push/merge。
- 远程 `new-child` worktree 尚未支持，会返回 `remote_worktree_unsupported`；远程 `reuse` 需目标主机存在对应 worktree/branch。
- 移动端 E2EE、APNs/FCM/Web Push 与离线审批签名未实现，当前仅有一次性配对码、scoped session、设备撤销与服务端哈希存储；边界详见 `docs/PAIRING.md`。

自动化验证位于 `tests/test_remote_hosts.py`、`tests/test_remote_placement.py` 与 `tests/test_migration.py`：确定性单测覆盖二维码载荷过期、SSH 命令适配器与凭据拒绝、主机歧义、无重定向、任务/运行放置继承、setup/readiness 传递、失败不自动重试、递归脱敏与主机解析；双桥接 loopback E2E 覆盖真实远程 Worker、主机 setup、成功/运行失败/启动失败/停止证明、只读越权、离线、撤销与日志/transcript 不泄密；迁移测试使用临时 state 与临时 Git 仓库验证导出/导入、冲突拒绝、幂等与离线队列恢复。所有测试不触碰真实 `~/.agent-office`。

## 多 Run、路由群发与线程邮箱（P3-2a 后端/CLI）

### 一协调者多 Run

- 一个协调者 token/handle 可以通过 `orchctl run-use <runId>` 切换默认 Run；绑定写入 `orchestration.json` 的 `coordinatorBindings`，桥接重启后 `run-current`、`run-list` 的 `currentRunId` 和无 `--run` 的后续命令继续使用同一选择。
- `run-list` 只列活动 Run，`--removed` 包含归档历史；`run-show --removed` 可查看被移除 Run 的 Task/Dispatch 历史。切换不存在 Run 返回 `404 not_found`，切换已归档/已移除 Run 返回 `404 run_removed`，不会静默保留旧绑定。
- Run 仍是消息隔离边界：队列存在各自 Run 的 `messageQueue` 中，flat `messages`、coordinator event、mailbox/query、parent 回复和已读状态都按 `runId` 过滤；跨 Run 的 `parentMessageId` 返回 `404 parent_not_found`，不会串线或泄漏目标内容。
- 同一协调者仍可显式传 `--run <runId>` 操作另一个 Run；未绑定的其他 Run 仍由现有 token/handle 鉴权拒绝。

### 路由与群发

`orchctl send` 的 `--target`/`--to` 或 API `target`/`to` 支持以下选择器；也可用显式 `route` 字段（字符串或等价的 `{kind, value}` / `{kind, agent|branch|path}` 对象）：

| 选择器 | 匹配规则 |
|---|---|
| `@all` | 当前 Run 内所有存活/活动 Worker；只包含非终态（`queued`、`starting`、`running`、`idle`、`waiting*` 等），排除 `completed`、`failed`、`stopped`、`superseded` 及带 `released`/`archived` 标记的 Worker |
| `@idle` | 当前 Run 内当前空闲或等待输入的存活 Worker：队列中未启动、显式 `idle`/`waiting*`、开放 gate / `waitingOnHuman`、或远端 `waiting_approval` |
| `@agent:<name>` | 当前 Run 内 `agentName` 匹配的存活 Worker（名称大小写不敏感） |
| `@worktree:<branch-or-path>` | 当前 Run 内 `branch`（可带/不带 `refs/heads/`）或规范化 `worktree` 路径匹配的存活 Worker |

- 匹配按 dispatch 创建顺序确定性排列；并发多 Worker 群发时，`messages`、`deliveries`、queue `order` 都使用同一顺序。每个目标得到独立的持久化 queue message；同一批广播共享 `broadcastId`，并默认共享一个线程。
- 无匹配目标返回 `404 route_no_match`（`details.route` 给出选择器、匹配数和排除的终态目标），非法选择器返回 `400 bad_route`，绝不返回静默成功。
- 广播响应包含 `route`、`broadcastId`、`messages`、`queueMessages`、`deliveries`、`count` 与整体 `status`。单目标兼容保留顶层 `message`/`queueMessage`/`target`/`mode`；多目标每个 delivery 都带目标、messageId、状态和实际投递结果。
- 路由批次支持原 `requestId` 幂等：同批重放返回原消息集合与 `replayed/idempotent`，不会重复入队或重复投递。

### 优先级、线程与未读

- 消息优先级为 `low < normal < high < urgent`，默认 `normal`；支持在 `send`、队列/mailbox 过滤中使用。`list_queue`/`mailbox` 按优先级从高到低、同优先级按 `order` FIFO 排序；实际投递在同一优先级内再优先 `interrupt`/`immediate`，最后按创建顺序。
- `threadId` 将消息显式归入线程；省略时新消息生成独立线程。`parentMessageId` 必须指向同一 Run 内的消息，回复自动继承父消息的 `threadId`；同时给出不匹配的 `threadId` 返回 `409 thread_mismatch`。
- 每条队列消息持久化 `read`、`readAt`、`readBy`。`mark-read` 支持单选（`messageId`）、线程（`threadId`）和全部（`all: true`/`--all`），重复标记幂等；mailbox 返回总数与过滤后的未读数以及按线程汇总的 `threads`。
- P2-4 的持久队列状态机（`queued → delivering → delivered`，以及 `cancelled`/`failed`）、编辑/取消/send-now、keep-open 续作和重启恢复完全保留；新字段只是扩展，不改变已有队列接口。

### API 与 CLI

```bash
# 切换并确认默认 Run；重启后仍保持
orchctl run-list
orchctl run-use run-xxxxxxxx
orchctl run-current

# 群发与路由
orchctl send --target @all --mode queue --priority high --thread release-1 --text "..."
orchctl send --route @idle --priority urgent --text "..."
orchctl send --target @agent:reviewer --text "..."
orchctl send --target @worktree:ao/branch-or-path --text "..."

# 线程/优先级/未读查询与已读
orchctl mailbox --thread release-1 --unread
orchctl queue-list --priority high --thread release-1
orchctl mark-read --message <messageId>
orchctl mark-read --thread release-1
orchctl mark-read --all
```

浏览器会话视图也可用 REST 查询：

```text
GET  /orchestration/runs/current
POST /orchestration/runs/<runId>/use                {source?}
GET  /orchestration/runs/<runId>/mailbox?threadId=&unread=1&priority=&target=&status=
GET  /orchestration/runs/<runId>/inbox?threadId=&unread=1
GET  /orchestration/runs/<runId>/queue?threadId=&unread=1&priority=
POST /orchestration/runs/<runId>/mark-read          {messageId|threadId|all}
POST /orchestration/runs/<runId>/mailbox/mark-read  {messageId|threadId|all}
POST /orchestration/runs/<runId>/send               {target|route, text, priority?, threadId?, parentMessageId?}
```

协调者 token 接口等价提供 `mailbox`、`inbox`、`mark-read`、扩展后的 `queue-list` 与 `send`；所有公开响应继续脱敏，不返回 coordinator/dispatch token。

浏览器会话的 `run/current` 与 `run/<id>/use` 是既有 `current_run`/`bind_run` 的轻量代理：绑定按浏览器会话 token 的哈希 handle 持久化，重启后保持；不存在返回 `404 not_found`，已移除返回 `404 run_removed`，未绑定时返回 `404 no_current_run`。这两个入口不改变协调者 token 行为或存储格式。

`inbox` 无筛选时保持原有快照结构并附带 `mailbox`/`unreadCount`/`threads`；传入 `threadId`、`unread`、`priority`、`target` 或 `status` 时，`mailbox`、`queue` 与 `messages` 返回同一份筛选后的邮箱消息，原系统通知留在 `notifications`/`filteredNotifications`。

自动化验证：`tests/test_orchestration.py` 覆盖多 Run 绑定持久化与跨 Run 隔离、全部路由匹配与终态排除、确定性顺序、幂等重放、优先级排序、线程继承与冲突、已读持久化重载及 P2-4 队列兼容；`tests/test_bridge.py` 的真实临时 `BRIDGE_STATE_DIR` E2E 覆盖并发 Worker 路由、CLI、mailbox/未读标记、跨 Run 不串线，以及独立桥接重启后 `run-use`/已读状态保持。所有测试不触碰真实 `~/.agent-office`。

## 还没做

- 多 Run/线程/邮箱的 `work.html` UI（P3-2b）已在本分支实现并附真实浏览器回归与截图，待协调者验收；后端仅新增上述浏览器会话 `run/current` 与 `run/<id>/use` 轻量代理，存储格式与协调者 token 契约未变。
- 远程主机控制面 UI、远程 gate 转发、跨机验收合并、移动审批推送、资源生命周期与 PR/工作流。
- `@worktree` 当前只在同一 Run 内按 branch/path 匹配存活 Worker；跨其他协调者/跨机路由未伪装为完成。
- 外部 Agent MCP / Host CLI 与完整 OAuth（P4）。

这些没有伪装成已完成。
