# 多 Agent 编排（1.64）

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
