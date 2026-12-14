# 多 Agent 编排（1.61 P0）

入口：Workbench 左侧「🧭 编排」。

这是 Orca Run/Task/Dispatch 模型在 Agent Office 的本地零依赖版本。目标不是再做一个终端管理器，而是让任务有依赖、worker 有独立 worktree、完成有验收、失败可重试。

## 一次完整使用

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

## P0 的诚实边界

已做：Run/Task/Dispatch/Inbox、依赖 DAG、2–4 并发、独立 worktree、验收后解锁、失败重试、race API、gate API、Workbench 面板。

还没做（P1/P2）：

- Worker 显式 `worker_done` / `ask` 回调；P0 以 runner 进程结束和 code run 状态结算。
- Race 的 Workbench 并排 diff 选择和“选一个合并”交互；API 已有，UI 还没有。
- 嵌套 worker、远程/SSH、手机、Slack/Linear/GitHub bot。
- per-dispatch 工具白名单和工具调用账本。

这些没有伪装成已完成。
