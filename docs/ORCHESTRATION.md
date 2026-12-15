# 多 Agent 编排（1.70）

入口：Workbench 左侧「🧭 编排」→「任务板」（`work.html`）。

这是 Orca Run/Task/Dispatch 模型在 Agent Office 的本地零依赖版本，并蒸馏了 T3 Code 的线程式控制面：一个运行 = 一个协调者线程 + 项目 worktree + 文件/终端/审批 + 苹果风格布局。

## 协调者驱动模式（1.70，默认）

新建运行时选择 **协调者 Agent**（默认 Claude Code）和 **执行 Worker**（默认 Codex CLI）。运行创建后自动开始，**不会预先生成任务清单**：

1. 桥接进程启动协调者的一轮一次性进程（`coordinatorCmd`），把目标、项目目录、当前状态和 `scripts/orchctl.py` 用法写进 `AGENT_OFFICE_PROMPT`，并注入 `AO_ORCH_URL` / `AO_ORCH_RUN` / `AO_ORCH_TOKEN`。
2. 协调者用 `orchctl.py task-add` 创建任务、用 `orchctl.py dispatch --task <id>` 派给 Worker；dispatch 后结束本轮，不等待 worker。
3. 每个 Worker 仍在独立 worktree 中运行，经过 runner 的 diff / 测试 / 路径范围门禁。Worker 完成、失败、提问或用户发消息时，桥接自动再次唤醒协调者（运行中到达的事件会合并为下一轮）。
4. 协调者用 `orchctl.py inbox` 看 diff、diffStat、测试输出与消息，再 `accept`（提交工作成果）、`retry`、`stop` 或添加后续任务；用 `say` 和 `finish` 对用户说话。所有任务完成后只有 `finish` 才会结束运行；运行结束后用户仍可在协调者线程里继续发消息，运行会重新打开。
5. 工作板右侧显示协调者线程（用户/协调者消息）与动态出现的任务卡；任务验收后可在任务详情点 **合入项目** 把已接受分支合入项目当前分支。

协调者命令（由本机 Agent 检测自动提供，`/system/local-agents` 的 `coordinatorCommand`）：

- Claude Code：`--restricted --tools "Bash" --allowedTools "Bash"`，只开放 Bash 来调用 `orchctl.py`，不能直接改代码。
- Codex CLI：`--sandbox workspace-write -c sandbox_workspace_write.network_access=true`，允许访问本机回环桥接。

HTTP 接口（需要 `X-Orchestration-Token`，token 只在创建时返回给桥接内部，公开 API 不暴露）：

```text
POST /orchestration/coordinator/<runId>/task-add   {title, spec, deps?}
POST /orchestration/coordinator/<runId>/task-list
POST /orchestration/coordinator/<runId>/inbox
POST /orchestration/coordinator/<runId>/dispatch   {taskId, agentName?, agentCmd?}
POST /orchestration/coordinator/<runId>/accept     {taskId, dispatchId?}
POST /orchestration/coordinator/<runId>/retry      {taskId}
POST /orchestration/coordinator/<runId>/stop       {dispatchId}
POST /orchestration/coordinator/<runId>/say        {text}
POST /orchestration/coordinator/<runId>/finish     {summary}
```

协调者的每轮日志在 `<state>/orchestration-coordinator/<runId>.log`。真实本机回归：Claude Code 协调者 + Codex Worker 在临时仓库 26 秒内完成“加 divide() 与单测”任务，Worker diffStat `2 files changed, +13 -0`、3 个 unittest 通过，协调者检查并验收，`merge-to-base` 后主分支测试通过。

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

## worker 边界

- Worker 只拿到当前 worktree；preamble 明确禁止 push、merge、reset --hard。
- 代码 run 仍然经过 runner 的退出码、diff、测试和 review 门禁。
- 用户显式配置的 Agent 命令拥有本机用户权限；这不是恶意 Agent 沙箱。
- 编排 API 只接受浏览器会话；外部 Agent 不能通过它改调度状态。

## HTTP API（P0）

```text
GET  /orchestration/runs
GET  /orchestration/runs/<id>?diff=1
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

## Worker 回调 / Race / Gate（1.62）

- worker 环境里有 `AGENT_OFFICE_ORCH_DISPATCH`、`AGENT_OFFICE_ORCH_TOKEN`、`AGENT_OFFICE_BRIDGE_URL`；可以 POST `/done` 或 `/ask`。不上报时仍由 runner 结算。
- 运行可以配置第二个 Agent 命令；任务「对比 2 个」会启动两个 worktree，完成后逐个看 diff，「选此结果」选择一个，其余停止/让位。
- worker ask 会打开 gate，任务卡显示问题和选项；未解决前不能验收。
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

## 还没做

- 远程/SSH/手机、Slack/Linear/GitHub bot。

这些没有伪装成已完成。
