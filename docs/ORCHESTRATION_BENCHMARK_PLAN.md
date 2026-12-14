# 多 Agent 调度与工具使用：Orca 对标、功能评估与开发计划

> 调研日期：2026-12-14 · 结论先行：**按“多 Agent 调度与工具使用”这个轴评，Agent Office 原先不够看。P0 编排 MVP（Run/Task/Dispatch/Inbox/并行 worker/验收解锁）已在 1.61 落地；race UI、worker_done/ask、嵌套和远程仍未做。**
> 我们不是差在界面，而是差在执行模型：没有 Run/Task/Dispatch/Worker 的所有权、没有真正的 worker 生命周期、没有并行调度和 inbox。

## 1. 市场调研

### 1.1 调研范围

- Orca（stablyai/orca，MIT）：桌面 Agent IDE，本次重点拆解。
- T3 Code（pingdotgg/t3code，MIT）：control plane + `delegate_task` 子代理。
- Emdash（generalaction/emdash，Apache-2.0）：worktree-per-task 的并行 Agent 桌面端。
- Claude Squad（smtg-ai/claude-squad，AGPL-3.0）：tmux TUI，多 worktree。
- Conductor：已被 Meta 收购，产品进入迁移期，不作为长期对标。
- 对比文章多带厂商倾向；下文以官方文档和可验证行为为主，市场排名只作参考。

### 1.2 市场格局

| 产品 | 核心模型 | 多 Agent 调度强项 | 明显边界 |
|---|---|---|---|
| **Orca** | Agent IDE + worktree + 终端 + 浏览器 + 远程 runtime | Run/Task/Dispatch/Message/Gate；每个 worker 独立 worktree/terminal；coordinator 被 worker 消息唤醒；嵌套 worker（默认深度 4）；worker_done 必须带 taskId+dispatchId；decision gate；SSH/远程/手机 | 官方明确**不做 scheduler**：由 agent 自己决定 placement/concurrency；编排仍是 Experimental |
| **T3 Code** | 常驻 server + 桌面/Web/手机客户端 | `delegate_task` 异步子代理，可跨 provider/model；子代理独立 thread/worktree；父线程被唤醒；权限不得高于父级；stop 级联 | 切换 provider 会丢上下文；依赖 T3 自己的 runtime |
| **Emdash** | 桌面 ADE，worktree-per-task | 34 种 CLI Agent、issue 导入、diff/PR、cron automations、MCP、本地 SQLite | 第三方批评其本质仍是“terminal + registry”，缺少统一 dispatch 语义 |
| **Claude Squad** | tmux TUI | worktree per session、review/checkout/push、轻量 | 无 GUI/远程/手机，编排能力弱 |
| **Agent Office（我们）** | 本地零构建办公室 + Mission + Workbench | 任务契约/G0–G8、老板审批、handoff 确认、每 run 独立 worktree/PTY、群聊/Workbench | **任务执行仍是顺序的；没有 worker dispatch、inbox、completion authority、并行调度、工具策略、嵌套 worker、远程/手机** |

### 1.3 Orca 的真实执行模型（不是 UI 皮肤）

Orca 官方 orchestration 文档把系统拆成：

- **Run**：持久命名空间 + coordinator 收件箱，不负责调度或放置 worker。
- **Task**：spec、依赖、状态 `pending / ready / dispatched / completed / failed / blocked`。
- **Dispatch**：一次“把 task 放到某个 terminal 上执行”的尝试，是 `worker_done` 的生命周期权威。
- **Message**：inbox mail，类型包括 `status / dispatch / worker_done / escalation / question / heartbeat`。
- **Decision gate**：coordinator 拥有的问题，解决前阻塞 task。
- **Worker contract**：worker 被注入 preamble，必须且只能发一次 `worker_done`，带 taskId + dispatchId、outcome 和 summary；问题走 `ask`，不要卡在本地 TUI。
- **生命周期**：stop / release / keep-open / retry / abandon 都有明确回执；停止 worker 会级联停止 helper；`worker_done` 的完成权限来自 active dispatch context，不能靠 stale retry 完成错任务。
- **唤醒**：coordinator 发完 worker 后结束自己的 turn，Orca 在 worker report/ask/stop 时唤醒 coordinator；不轮询。
- **并行与嵌套**：worker 可以再开 helper，默认深度 4；每个 worker 可以 `current` 复用当前 worktree，或 `new-child` 新建子 worktree；远程 host/SSH/VM 也是一等 placement 选项。
- **关键诚实边界**：Orca **没有 scheduler**。它提供 DAG、dispatch 和 inbox，但“谁来跑、跑几个、怎么并发”仍由 coordinator agent 决定；这正是我们可以做得更好的地方。

### 1.4 竞品给我们的三条硬结论

1. **worktree 已经是入场券，不是差异化。** Orca/T3/Emdash/Claude Squad 都做到“一个任务一个 worktree”。我们只有 Code Workspace 的 run 有 worktree，Mission 任务仍是文件系统级隔离。
2. **调度语义比“多开几个终端”重要。** Orca 的 Dispatch 解决的是所有权、完成权威、重试、停止和恢复；T3 的 `delegate_task` 解决父子线程和跨 provider；Emdash 的弱点正是只有终端没有这套语义。
3. **工具使用必须和权限、证据绑定。** Orca 把权限提示 escalate 给 coordinator/人；T3 限制子代理不能超过父级权限。我们目前有老板审批和 handoff，但没有 per-dispatch 工具白名单、调用账本和权限升级桥。

## 2. 功能评估：我们差在哪

### 2.1 对比矩阵

图例：✅ 已有且可用 · ◐ 部分/受限 · ❌ 缺失

| 能力 | Orca | T3 Code | Emdash | Agent Office | 说明 |
|---|---|---|---|---|---|
| 每个任务独立 Git worktree | ✅ | ✅ | ✅ | ◐ | 只有 Code Workspace run；Mission 任务没有 |
| 并行 worker | ✅ | ✅ | ✅ | ❌ | 自动执行按依赖顺序一次一个 |
| Run / coordinator inbox | ✅ | ✅ | ◐ | ❌ | 只有 mission 群聊，不是 worker inbox |
| Task/Dispatch 所有权 | ✅ | ✅ | ◐ | ❌ | 没有 dispatch 概念 |
| `worker_done` 完成权威 | ✅ | ✅ | ❌ | ❌ | 任务状态可直接被写 done |
| 嵌套 worker | ✅ 深度 4 | ✅ | ❌ | ❌ | 无父子 worker |
| Decision gate / ask | ✅ | ✅ | ◐ | ◐ | 有老板审批/任务审批，非 worker 级 gate |
| 停止/重试/release/abandon | ✅ | ✅ | ◐ | ◐ | 有 stop/retry，缺所有权和收尾语义 |
| 调度器（自动选 ready task） | ❌（有意不做） | ◐ | ◐ | ◐ | 我们有 auto-run，但顺序且不并行 |
| 工具白名单/调用账本 | ◐ | ✅ 权限继承 | ◐ | ◐ | provider 记账有；per-dispatch 工具策略没有 |
| diff / review / PR | ✅ | ✅ | ✅ | ✅ | Code Workspace 已可用 |
| Race/对比多个 Agent | ✅ | ✅ | ◐ | ❌ | 没有“同一任务多个 Agent 对比择优” |
| 远程/SSH/手机 | ✅ | ✅ | ◐ | ❌ | bridge 可远程绑定，但无 runtime/手机 |
| 本地优先/零构建/易上手 | ◐ | ◐ | ◐ | ✅ | 我们的优势 |
| Mission 契约/审批/证据/handoff | ◐ | ◐ | ◐ | ✅ | 我们的差异化 |

### 2.2 内部评分（10 分制，仅评“多 Agent 调度与工具使用”）

| 产品 | 分数 | 理由 |
|---|---:|---|
| Orca | **9.0** | Dispatch/inbox/gate/ownership/嵌套/远程最完整；无 scheduler 是留白 |
| T3 Code | **8.5** | `delegate_task` 跨 provider、异步 wake、权限继承强 |
| Emdash | **7.5** | worktree/集成/自动化强，执行语义较弱 |
| Claude Squad | **6.0** | 轻量 worktree 管理器，无编排层 |
| **Agent Office** | **4.0** | 有任务/审批/证据，但没有真正的多 worker 调度与工具治理 |

### 2.3 结论

- **如果用户要的是“让一个团队并行把事做完”，我们现在不够看。**
- 我们的强项是“本地优先 + 任务治理 + 老板/本人确认”，不是“多 Agent runtime”。
- 不应该继续加办公室动画或更多表单；应该把 **Orca 的 Run/Task/Dispatch/Worker 模型** 做成我们的本地零依赖版本，并保留我们的审批/证据/易用性优势。

## 3. 新开发计划：Agent Office Orchestrator

目标：让用户在 Workbench 里输入一个目标，coordinator 拆成 DAG 任务，在独立 worktree 里并行派出 2–4 个 worker，worker 能提问、完成任务、被停止/重试；用户能看到 inbox、diff、工具调用和 gate，最后选择/合并结果。

### P0 — Orchestration Core（下一个版本，必须先做）

**数据模型**

- 新增 `orchestration.py`，存储用现有 SQLite（`agentdb` 同库或独立 `orchestration.db`）：
  - `runs(id, objective, status, coordinator_id, created_at, ...)`
  - `tasks(id, run_id, title, spec, deps, status, assignee, ...)`
  - `dispatches(id, task_id, worker_id, worktree, terminal_id, agent, status, started_at, ended_at, outcome, ...)`
  - `messages(id, run_id, dispatch_id, type, subject, body, read_at, ...)`
  - `gates(id, task_id, question, options, resolution, resolved_by, ...)`
- 状态机严格：`pending → ready → dispatched → completed/failed/blocked`；`dispatch` 是 `worker_done` 的唯一权威；重复/过期 dispatch 的 done 必须拒绝。
- 任务 ID、dispatch ID、run token 都不可伪造；worker 只能操作自己的 dispatch。

**Worker runtime**

- 复用 Code Workspace：`worker-start` 创建独立 worktree + PTY/CLI，注入 worker preamble（task/dispatch ID、完成命令、提问命令、停止条件）。
- 新增 worker 端点（MCP 或 CLI）：`check`、`send`、`ask`、`task-update`、`worker-done`；`worker-done` 必须带 taskId + dispatchId + outcome。
- Stop 级联子进程；release 归档输出；retry 复用或新建 worktree；超时/崩溃由 dispatcher 检测，不靠 worker 自报。

**Dispatcher + inbox**

- 依赖 DAG 的 ready queue；默认并发 2（可配 1–4），单 run 最多 4 个活跃 worker；重试 2 次、超时、circuit breaker。
- Coordinator 不轮询：worker 完成/提问/停止时写入 inbox 并唤醒；Workbench 用 SSE 推送。
- 保留并接入现有老板审批/handoff：工具权限、花费、对外动作仍走 gate，不因自动化绕过。

**Workbench UI**

- 新增 Orchestration 面板：Run 列表、任务 DAG、Dispatch 卡（agent/worktree/terminal/状态）、Inbox、Gate。
- 点击 task 看 spec/依赖/验收；点击 dispatch 看终端、diff、工具调用。
- **Race**：同一 task 可启动 2–3 个 dispatch（不同 agent/model/worktree），并排比较 diff，选择一个合并；其余 release。
- 不新增独立页面；全部在 Workbench 内。

**验收（必须自动化）**

1. 3 个任务、2 个依赖层，2 个 worker 并行在独立 worktree；无文件冲突。
2. worker_done 错 dispatch 返回 409；重复 done 幂等；乱序 retry 不会完成错任务。
3. worker `ask` 阻塞该任务，不阻塞其它 worker；coordinator 收到消息 <2s。
4. stop 一个 worker 不影响另一个；子 worker 被级联停止；release 后终端关闭。
5. 工具白名单外调用被拒绝并进账本；审批未通过不能继续。
6. `ROUNDS=3 bash scripts/release-gate.sh` 通过；新增真实 bridge E2E。

### P1 — 工具治理与嵌套

- Per-dispatch 工具策略：文件范围、shell、网络、MCP server、超时、预算；工具调用账本可导出。
- Worker 权限提示升级到 coordinator/人；默认不允许 coordinator 代替本人批准高等级动作。
- 嵌套 worker 深度 2（先不做 4）；父 stop 级联；嵌套预算和并发上限。
- 失败重试策略：同 worktree / 新 worktree / 换 agent；记录每次 dispatch 的差异和成本。

### P2 — 远程与集成（有边界地做）

- SSH/远程 host 作为 placement 选项，先做只读监控 + 远程 worker；不做云 VM 编排。
- GitHub/Linear issue 导入为 task；PR 关联；不做完整 bot marketplace。
- 手机只读 inbox/审批，不在手机上跑 agent。

### 不做

- 不复制 Orca 的桌面 UI/终端皮肤。
- 不做一个“无限并发”的 scheduler；默认 2–4 个 worker，成本和冲突可控。
- 不让 coordinator 自己批准花费/登录/授权；本人确认仍是我们差异化的硬门禁。
- 不在没有真实 worker runtime 前放“假 dispatch”按钮。

## 4. 版本与门禁

| 版本 | 范围 | 通过标准 |
|---|---|---|
| v1.61 | P0 数据模型 + 单机 dispatch + inbox + Orca 面板 + race | S1–S9 全过；3 个并行 worker E2E；旧功能不回归 |
| v1.62 | 工具策略 + 嵌套 worker + 权限升级桥 | 工具越权/审批绕过测试；嵌套 stop 级联；成本账本 |
| v1.63 | 远程 host + issue/PR 集成（可选） | 远程只读/worker 起停；CI 全绿 |

## 5. 风险

- **并发成本失控**：默认 2，硬上限 4，按 run 预算停机。
- **完成权威做错**：dispatch/task 双 ID、幂等、过期拒绝必须有测试。
- **UI 复杂度**：Orchestration 面板只放在 Workbench，不新增入口；小白默认看“目标 + 进度 + 需要你做的事”。
- **和现有 Mission/审批重复**：orchestration task 应挂到 mission task，复用审批/证据，不另起一套账本。
- **远程/安全**：远程 worker 必须 token + 明确主机，不在本版开放公网。

## 6. 结论

这次不把“多 Agent”当口号。Orca 的强项是执行模型，T3 的强项是异步子代理，Emdash 的强项是 worktree 工程化；我们目前只有任务治理和 Code Workspace 的单 run。

**下一步先做 P0：Run/Task/Dispatch/Inbox + 2 个并行 worker + race + 工具账本。** 做完之前，不宣称“多 Agent 调度完成”。

## 参考来源

- [Orca orchestration docs](https://orca.dev/docs/cli/orchestration)
- [Orca worktrees](https://orca.dev/docs/model/worktrees)
- [Orca first 3-agent session](https://orca.dev/docs/first-session)
- [stablyai/orca](https://github.com/stablyai/orca)
- [T3 Code subagents and delegation](https://t3.codes/docs/subagents)
- [T3 Code v0.1.0](https://newreleases.io/project/github/pingdotgg/t3code/release/v0.1.0)
- [Emdash v1](https://emdash.com/blog/emdash-v1-stable)
- [Emdash docs](https://emdash.com/docs)
- [Claude Squad](https://github.com/smtg-ai/claude-squad)
- [T3 Code vs Orca comparison](https://aihubmix.com/blog/zh-CN/t3-code-vs-orca-do-you-need-an-app-to-run-several-coding-agents)
- [Best apps to run coding agents (Trek guide)](https://github.com/dokyit/trek/blob/32b6debcf8bec7165e703bffb4d86ca53cb5d4d0/site/guides/best-apps-to-run-coding-agents/index.html)
