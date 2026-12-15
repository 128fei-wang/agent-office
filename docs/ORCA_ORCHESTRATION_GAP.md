# Orca 编排对比（2026-12-15 证据版）

> 本文是能力差距证据与原始 M1–M3 草案。**2026-12-15 已与用户统一意见，正式开发阶段改为 P1–P4，见 [docs/DEVELOPMENT_PLAN_P1_P4.md](DEVELOPMENT_PLAN_P1_P4.md)。**


调研对象：本机 `/Applications/Orca.app`，版本 **1.4.299**（`orca --version`）。
证据来源：`/Applications/Orca.app/Contents/Resources/bin/orca skills get orchestration` 全文 + 7 个 reference（coordinator-loop、messaging-and-gates、worker-teardown、recovery-and-cleanup、placement-and-remote、parallel-start、low-level-topology）+ `orca orchestration <command> --help`（run-create、task-create、task-list、task-update、worker-start、worker-show、worker-read、worker-list、worker-stop、worker-abandon、worker-release、worker-keep-open、send、inbox、reply、ask、gate-create、gate-resolve、gate-list 等）。
Agent Office 对照版本：`1.70.0`（`f86a5ee`），代码位置 `orchestration.py`、`bridge.py`、`scripts/orchctl.py`、`local_agents.py`、`src/work.js`、`work.html`。

> 结论先说：1.70.0 只跑通了 Orca 模型里的**线性最小闭环**（一个协调者 → 动态建任务 → 派一次性 worker → 完成唤醒 → 验收 → 合入）。按 Orca 1.4.299 的真实编排能力逐项对照，仍有明显差距；其中两条是当前就会让用户踩坑的硬伤：
> 1. **默认本机 worker 的 `/done`、`/ask`、`/tool`、`/spawn` 回调实际打不通**：Claude worker 命令带 `--restricted` 且没开 Bash，没有执行 `curl` 的能力；Codex worker 是 `--sandbox workspace-write`，没有回环网络权限（实测同配置下访问 `127.0.0.1` 回调 0 次命中）。
> 2. **worker 提问是断头路**：worker 可 POST `/ask` 打开 gate，但协调者 `orchctl.py` 没有 `reply` / `gate-resolve` 命令，任务板也没有回答 gate 的入口；一次性 worker 进程也无法在收到答复后继续。

## 1. Orca 1.4.299 的编排到底怎么工作

### 1.1 对象模型

- **Run**：轻量运行，保存 objective 与任务集合；一个协调者 chat 可以保留多个 Run，后续 `run-create` 不会丢掉旧 Run（旧 Run 的邮件仍会唤醒它）；`run-use` 切换绑定；`run-show --removed` 还能看被移除的 Task/Dispatch/Worker。
- **Task**：`task-create --spec --task-title --deps <JSON array> --parent --run`；状态 `pending / ready / dispatched / completed / failed / blocked`；`task-list --ready --brief` 在每次唤醒时给出可开工任务；`task-update --status completed|failed... --result` 由协调者更新，worker 自己只能用 `--note`（≤500 字，仅活动 Dispatch，不改状态）。
- **Dispatch / Worker**：`worker-start` 启动的是**受监督的完整 Agent 会话**（Orca 的 chat 或终端 TUI，用户设置决定，不由调用方选）。可指定 `--task` 或直接 `--spec`、`--worktree current|selector|new-child|new-top-level`、`--repo`、`--base-branch`、`--name`、`--agent`、`--model`、`--effort`、`--setup run|skip|inherit`、`--keep-open`、`--retry-of`、`--timeout-ms`、`--on <paired-server>`。
- **派发方式**：通常由协调者把任务写成自包含 spec（目标、改动、约束、可改范围、验收证据），并行组最多约 4 个一批启动，然后**结束本轮**，由 Orca 在 worker 回报或异常时唤醒协调者。

### 1.2 消息、唤醒与提问

- **邮件类型**：`status`（不唤醒）、`dispatch`、`worker_done`、`merge_ready`、`escalation`、`handoff`、`decision_gate`、`question`；支持 `--priority normal|high|urgent`、`--thread-id`、`--task-id`、`--dispatch-id`、`--outcome succeeded|failed`、`--files-modified`、`--report-path`、`--phase`。
- **收件与回复**：`check`（可 `--wait`）、`inbox --terminal run:<id>`、`reply --id <msg_id> --body`；对 worker 的提问（`ask --question --options [--wait]`）用 `reply` 回答后**唤醒 worker 继续同一任务**；协调者也可用 `send --to dispatch:<id> [--interrupt | --delivery queue|immediate]` 在中途给 worker 发指令；对已结束/关闭 worker 的 `send` 可作为后续任务重新打开它。
- **群发**：`@all`、`@idle`、`@codex` 等按状态/Agent 路由到本 Run 存活 worker；`@worktree:<id>` 还能到该工作区的其他协调者；`run:<id>` 发给 Run 邮箱。
- **唤醒原则**：Orca 主动唤醒，不允许轮询或 watch 脚本；`status` 永不唤醒；一次 `check` 批次要整批处理。

### 1.3 决策门、监督与完成

- **决策门**：`gate-create --task --question [--options JSON]` 阻塞任务；`gate-list`、`gate-resolve` 解决；worker 的 `ask` 走同一套消息/回答机制。
- **worker_done 语义**：`worker_done --outcome succeeded|failed` 同时结算 Dispatch 与 Task；`succeeded` 完成、`failed` 失败，**上报失败绝不能被标成完成**；Task 成功即解锁依赖（即使报告里有问题，协调者可读完报告自行决定后续任务）；终止的 worker 未报告则触发 escalation 邮件给协调者。
- **监督与观察**：
  - `worker-show`：查看单个 Dispatch；`observation.agentWait` 可标记 worker 正在等人类权限/输入（含证据来源）；`liveness = live|exited|unverifiable`。
  - `worker-read`：按游标读 worker 有界输出，`--source auto|transcript|terminal`；终端释放后仍能读。
  - `worker-list`：列出 worker 的终端资源账本（`active / reclaimable / retained / release_pending / release_unknown / released`），独立于 Task 状态，支持 `--include-remote` 和 `nextCursor`。
  - `worker-keep-open` / `--keep-open`：让用户之后还能继续用这个 worker 的对话；`autoReleaseAt` 在完成后约 2 分钟自动释放（Agent 重新工作时取消）。
- **结束三态**：`settled`（尝试/Task 结果）、`ended`（会话休眠）、`destroyed`（进程被证明退出）；`worker-stop`（受保护地停，失败返回 `stop_unknown`）、`worker-abandon`（围栏但不声称进程已停）、`worker-release`（只释放已结算 worker 的终端，幂等）。停止会连带停止它启动的 helper，但不删 worktree、不碰无关进程。
- **失败恢复与熔断**：同一 `--retry-of` 链连续 3 次启动失败触发 `circuit_broken` 并失败 Task；worker 自己上报 failed 不计入该次数；启动失败返回 `failedStage`、`effects`、`residualResources` 和恢复命令；跨机器/远程 attempt 要在正确机器重试。只有用户明确要求才可重开同一 Task（`task-update --status ready` + 新 `worker-start`），且不会重置历史失败计数。
- **幂等**：所有变更命令支持 `--retry-request <id>` 重放原结果；`request-show` 可先查某请求是否已生效；`--from` 标识调用方 handle。

### 1.4 放置、远程与运行环境

- `--worktree current` 复用当前工作区、`new-child` 嵌套子 worktree、`new-top-level` 独立顶层 worktree；支持 `--base-branch`、`--repo` 选择器、多仓文件夹工作区、附着已有 worktree。
- 支持 paired server / SSH / WSL / 远程主机：`ORCA host list`、`project setups`、`--environment`、`--on <server>`、`--pairing-code`；远程 worker 只用 Dispatch ID 寻址，由服务端中继；协调者负责选机器，worker 不得自行选 `--on`。
- 新 worktree 支持仓库定义的 setup hooks（`--setup run|skip|inherit`）与 agent readiness 等待；`--agent` 支持 claude、codex、copilot、cursor、antigravity、dsh、muse、zcode、opencode、opencode2 等；`--model`/`--effort` 可选。

### 1.5 协调者的安全与行为规范（skill 明确要求）

- 不轮询、不读/操控 worker 终端来 steer（统一用 `send`/`worker-read`）。
- 不替 worker 建 checkout（交给 `worker-start`）。
- 停止未知/用户保留的终端要有证明；`stop_unknown` 或 `unverifiable` 时先查 `worker-show`，不盲目重试或另起一个。
- 启动失败不盲目重跑；先读 `failedStage` 与恢复步骤；receipt 有 `next` 就跟随。
- 失败后先改原因再重试；熔断后停止自动重试并告知用户。

## 2. Agent Office 1.70.0 实际做了什么

- **新运行默认协调者模式**：`work.html` 新建运行选协调者（默认 Claude Code）与执行 Worker（默认 Codex CLI）；创建后启动，**不预生成任务**，服务端不再运行旧看板调度器（`_orchestration_tick` 跳过 coordinator 模式）。
- **协调者运行时**（`bridge.py`）：每轮起一个**一次性**协调者进程（`coordinatorCmd`），注入 `AGENT_OFFICE_PROMPT`（目标、项目目录、状态 JSON ≤16k、`orchctl.py` 用法）、`AO_ORCH_URL/RUN/TOKEN`；默认 Claude 协调者命令为 `--restricted --tools "Bash" --allowedTools "Bash"`（只能 Bash，不能直接改代码）；Codex 协调者命令带 `workspace-write` + `network_access=true`。
- **协调者 CLI / API**（`scripts/orchctl.py` + `/orchestration/coordinator/<runId>/<action>`）：`task-add`、`task-list`、`inbox`、`dispatch`、`accept`、`retry`、`stop`、`say`、`finish`；每 Run 一个 `coordinatorToken`，公开接口不返回；每轮日志 `orchestration-coordinator/<runId>.log`。
- **唤醒**：worker 完成/失败/停止（tick 结算）、worker `/done`、`/spawn`、`/ask`、用户消息、看板停止/验收、点击开始都会 `_schedule_coordinator_wake`；同一 Run 活动时用单个 `coordinatorPending` 字符串合并待唤醒原因；协调者结束后用户发消息会重新打开 Run。
- **任务与验收**：Task `pending/ready/dispatched/review/racing/done/failed/blocked`；每个 Dispatch 走 runner 独立 worktree（基于仓库基线或已验收前置提交）；有 diff、diffStat、测试输出、`allowedPaths` 门禁、工具账本；协调者 `accept` 提交 winning worktree，任务板上可点「合入项目」（fast-forward 或 cherry-pick，冲突则拒绝并保持仓库不动）。
- **Worker 回调**：worker prompt 提供 `curl` 调 `/orchestration/dispatches/<id>/done|ask|tool|spawn`，token 注入 worker 环境；但默认本机 worker 命令**无法真正发出这些 HTTP 回调**（见开头实测），且 `/ask` 无答复/续跑路径。
- **Worker 进程**：一次性 `agentCmd`（Claude `--restricted` 仅文件工具；Codex `workspace-write` 无回环网络）；runner 外部运行测试命令；结算靠 runner 状态 + 可选回调；`stop` 调 `kill_run` 后直接标记 stopped，不校验信号是否送达。
- **UI**：协调者线程（用户/协调者消息，最后 30 条）、状态（工作中/唤醒中/待命/已完成/已暂停）、输入框追问；下方 4 列动态任务板；右侧任务详情（规格、依赖、dispatch、diff、测试、工具账本、验收/重试/停止/合入项目）；可跳 Workbench 打开代码会话。无 gate 回答 UI、无实时 worker 输出、无依赖图、无多 Run 绑定/移除历史。
- **旧看板模式保留**：手动加任务 / `/plan` AI 拆 DAG / 自动调度器仍可处理 `mode: "board"` 的历史运行。

## 3. 能力差距矩阵

记号：✅ 已具备；🟡 部分具备/形式不同；❌ 缺失。优先级：P0 = 当前协调者闭环的真实阻断或可靠性硬伤；P1 = Orca 生产力核心差距；P2 = 平台型能力。

| # | 能力域 | Orca 1.4.299 | Agent Office 1.70.0 实际 | 差距 | 优先级 |
|---|---|---|---|---|---|
| 1 | 默认 worker 通信通路 | 受监督 worker 通过注入 preamble/邮件机制可靠回调；`ask`/`worker_done`/`send`/`worker-read` 全通 | 默认 Claude worker 无 Bash、Codex worker 沙箱无回环网络，`/done` `/ask` `/tool` `/spawn` **实际全部不可达**（实测 Codex 回调 0 命中）；只有自定义不受限命令才可能成功 | 回调是纸面功能；worker 不能提问/中途上报/记工具/派生 helper | **P0** |
| 2 | Worker 提问 → 协调者答复 → 继续 | `ask` 发 question；协调者 `reply --id` 唤醒 worker；决策门 `gate-create/list/resolve`；任务/worker 继续运行 | `/ask` 只建 open gate + wake；协调者 CLI 没有 `reply`/`gate-*`；看板无 gate 回答入口；一次性 worker 进程不会等待答复；gate 只能卡住验收 | 提问是断头路；决策门无法从协调者/UI 解决 | **P0** |
| 3 | 协调者持久会话与上下文 | 协调者是持久 Agent 会话，邮件整条作为新消息喂入；多 Run 共用；`check --wait`；`inbox` 可恢复处理过的邮件 | 每轮全新一次性进程（`--no-session-persistence`）；上下文全靠 prompt 内状态 JSON（≤16k、最后 16 条消息）；长 Run 信息被截断；无跨轮记忆 | 长任务容易丢上下文/重复劳动；协调者不像“同一个负责人” | **P0** |
| 4 | 唤醒事件队列与崩溃恢复 | 邮件持久化、逐条/批次唤醒；无轮询；重启后仍可 `check`/`inbox` 恢复 | `coordinatorPending` 是单个字符串，多事件会覆盖；桥接重启后 `working/waking` 状态可能残留，无启动恢复续跑；协调者进程超时 300s 直接 kill；`finish` 不处理仍在跑的 worker | 事件丢失/卡死风险；长任务与重启场景不可靠 | **P0** |
| 5 | 变更幂等与重放 | 所有变更支持 `--retry-request`/`request-show`，重放不重复执行 | 协调者 API 无请求 ID/重放；网络重试或重复唤醒可能重复 `task-add`/`retry` | 重试可能重复建任务/重复派工 | **P0** |
| 6 | Worker 生命周期/停止证明 | 三态 settled/ended/destroyed；`worker-stop` 有 `stop_unknown`；`worker-abandon`、`worker-release`、`worker-keep-open`；helper 级联停止；不碰无关进程 | `stop` 调 `kill_run` 后无条件 settle 为 stopped，不检查 `signaled`/存活；无 abandon/release/keep-open；worktree 永久保留；无 helper 清单 | 停止/清理结果不可信，资源会泄漏 | **P0/P1** |
| 7 | 重试链/熔断/结构化失败 | `--retry-of` 链；连续 3 次启动失败 `circuit_broken`；worker 自报失败不计入；`failedStage/effects/residualResources` + 恢复命令；重开 Task 流程 | 手动 `retry` 无链计数、无熔断、无阶段/残留报告；不区分启动失败与 worker 报错；重试成功后旧 worktree 仍留 | 无限重试烧时间/资源；失败原因难定位 | **P1** |
| 8 | 完成任务语义 | `worker_done` 直接结算 Dispatch+Task；失败上报绝不完成；终端静默退出触发 escalation；Task 成功即解锁依赖 | 进程退出 + runner 状态结算；`worker_done succeeded` 只记消息，任务仍等协调者 `accept` 审阅（这是 AO 有意保留的 review gate）；`failed` 上报会 kill 并标失败；但默认 worker 回调不可达 | 保留审阅门禁可接受，但需把回调通路与失败语义接通，UI/CLI 说明清楚 | **P0/P1** |
| 9 | Worker 中途指令/追问 | `send --to dispatch:<id>`（queue/immediate/interrupt）；已结束 worker 可 `send` 作为后续任务重开并再 `worker_done`；协调者可纠正方向 | 无任何给运行中/已结束 worker 发消息的能力；只能 stop 后新建任务重派，上下文丢失 | 协调者只能看结果不能纠偏，返工成本高 | **P1** |
| 10 | 观察与输出读取 | `worker-show`（含 `agentWait` 等人类提示、`liveness`）、`worker-read`（有界分页/游标、终端释放后仍可读）、`worker-list`（资源账本、`autoReleaseAt`、`nextCursor`、远程） | 运行中只有状态/日志文件在磁盘；协调者到手的状态是 truncated 摘要；无 `worker-read`/`worker-show` CLI；看板需跳 Workbench 看会话；无存活探测/等待人类提示识别 | 不能及时发现卡住/等人审批的 worker | **P1** |
| 11 | 任务/Run API 对齐 | `run-create/use/current/list/show`、`task-create`（JSON deps、parent）、`task-list --ready --brief`、`task-update --status/--result/--note`、removed 历史 | 只有 `task-add`（逗号分隔 deps）、`task-list`、`run list` 走 HTTP；无 `--ready`/`--brief`/`task-update`/`--note`/`--result`/parent 建任务/`run-use`/removed | 协调者缺少细粒度任务控制与结果记录 | **P1** |
| 12 | 放置与 worktree 语义 | `current / selector / new-child / new-top-level`、`--base-branch`、`--repo`、多仓文件夹、附着 worktree、setup hooks、agent readiness | 每个 Dispatch 固定新建 runner worktree，base 只能自动取仓库基线或已验收前置；仅 Git 仓库，无已有 worktree 复用/子 worktree/文件夹项目/setup hooks/readiness 探测 | 不能无缝接入已有分支/工作区，也不能定义项目初始化步骤 | **P1** |
| 13 | Agent/模型/effort/Surface | 多 Agent（claude/codex/copilot/cursor/...）、默认 agent、`--model`、`--effort`、chat/terminal、用户自己的启动偏好 | 只探测 Claude Code / Codex CLI；固定命令模板，无 model/effort 选择，无 readiness；worker 权限收得过紧导致回调不通（见 #1） | 模型选择与多 Agent 扩展性弱 | **P1** |
| 14 | 并行启动与并发治理 | 一次 shell 并行启动约 4 个；`parallel-start` 规范；Run 级并发与队列；启动前后预算 | 协调者 prompt 建议“最多 2 个并发”，**服务端不强制**；每次 `orchctl dispatch` 串行启动一个；无批量启动/队列 | 多任务时效率低，且并发上限只是口头约定 | **P1** |
| 15 | 消息模型/群发/多 Run | 完整邮件类型/优先级/thread/附件/群发 `@all @idle @codex @worktree:<id>`、Run 邮箱、跨 Run | 平铺消息列表（system/note/coordinator/user/question/completion/failure/worker_done）；只支持一个 Run 一个协调者；UI 线程只显示 coordinator/user；无回复线程/优先级/群发/未读 | 多协作方/多 Run 场景缺失 | **P1/P2** |
| 16 | 决策门 UI/审计 | `gate-create/list/resolve` 全链路，门阻塞任务，协调者/用户可处理 | 数据层有 gate 和 gateOpen；只有 browser-only `/orchestration/gates/<id>/resolve` API，本机工作台无入口，协调者 CLI 无命令，无 options 选择 UI | 门禁对用户形同虚设 | **P0/P1** |
| 17 | 远程/配对服务器/SSH/WSL | `--environment` / `--on` / `--pairing-code`、`host list`、`project setups`、远程 Dispatch 中继、远程 placement 错误码 | 完全本机：Browser session + loopback bridge，无远程 worker/配对/主机清单 | 只支持单机 | **P2** |
| 18 | 幂等/安全/停止边界 | capability token、身份证明、受保护停止/围栏、保留用户终端、远程配对授权 | 已有 per-run coordinator token、per-dispatch worker token、browser session 写保护、路径门禁；但停止无证明、无 capability 分权、无远程安全模型 | 本地基本安全够用，停止/审计证明不足 | **P1** |
| 19 | 看板/控制面 UI | Orca 应用内完整 Run/Task/Worker 监视、状态、输出、门禁、可恢复/保留 worker 管理 | 协调者线程 + 动态任务卡 + 右侧任务详情 + Workbench 代码会话；已能看清主线，但缺 gate 收件箱/回答、实时 worker 输出、依赖图、worker 等待状态、历史/归档 | 能用但监控/干预手段少 | **P1** |
| 20 | 嵌套 helper / 派生 | worker-start 创建的 helper 可级联停止、可保留；每个 helper 资源可追踪 | `worker /spawn` 最多 2 层任务/子 dispatch；无 worker CLI 创建 helper（默认回调不通）、无 helper 列表/级联证明 | 嵌套能力基本停留在数据模型 | **P2** |

### 3.1 差距总结

- **已对齐/可接受**：动态任务（无预生成 DAG）、协调者唯一所有权、worker 独立 worktree、完成唤醒、验收/合入、运行中可暂停/恢复、用户可追问、按任务查看 diff/测试/工具账本（AO 甚至多了 review+merge-to-base 与 Apple 风格控制台）。
- **不是“这样也可以”的部分**：默认 worker 回调死路（#1、#2、#16）、协调者一次性无记忆+状态截断（#3）、事件覆盖/无崩溃恢复/无幂等（#4、#5）、停止无证明（#6）、无重试熔断与结构化失败（#7）、无法给 worker 发指令/读实时输出（#9、#10）。这些是 Orca 用起来“高效、有规则”的核心机制，不是锦上添花。

## 4. 开发任务计划（敲定）

原则：先补**协调者闭环的真实可用性与可靠性**（M1），再补**Orca 的生产力机制**（M2），最后做**平台型远程/多 Run**（M3）。保留 Agent Office 的本地优先、零构建前端、Apple 风格、验收后可合入项目这些差异化；不照搬 Orca 的机器/租户/机器人生态，除非 M3 立项。

### M1 — 协调者闭环做实（P0；预计 1 个迭代，约 4–6 个工作日）

| ID | 任务 | 范围 | 验收标准 |
|---|---|---|---|
| M1-1 | **默认 worker 回调通路与受控权限** | 调整 `local_agents.py`/runner 的 worker 启动：Codex worker 开启 loopback 网络（仅桥接端口）以允许 `/done` `/ask` `/tool` `/spawn`；Claude worker 在 worktree 受限前提下获得受控 Bash/回调能力（seatbelt 限定 worktree，不改全局权限）；worker 能在 worktree 内自测。协调者/worker 命令模板与文档同步 | 单测覆盖命令模板；真实 Codex 与 Claude worker 各自 POST `/done` `/ask` `/tool` 成功；越界文件写入仍被拒绝；默认运行不再出现“提示可回调但实际打不通” |
| M1-2 | **双向提问与决策门全链路** | worker `/ask` 改为可等待答复（长轮询/超时，或等待门禁解决后同一进程继续）；协调者 CLI 增加 `gate-create --task --question [--options]`、`gate-list`、`gate-resolve --gate --resolution`、`reply --id`；解决 gate 后唤醒 worker；任务板协调者线程/任务详情增加 gate 卡片与选项按钮/自定义回答；`gateOpen` 阻止验收；超时/取消/多 gate 处理 | 假 worker E2E：提问→协调者被唤醒→回答→worker 收到答案并完成任务；真实 Claude/Codex worker 至少一个问答闭环；浏览器自检覆盖 gate 显示与回答；超时与重复回答幂等 |
| M1-3 | **协调者可靠状态机 + 长上下文 + 崩溃恢复** | 用持久事件队列替代单个 `coordinatorPending`（不覆盖事件）；状态 JSON 改为文件/分页 CLI，不再 16k 截断；协调者跨轮上下文（优先用本机 Agent 会话 resume，无法 resume 时维护 append-only 线程摘要文件）；桥接启动时清理陈旧 working/waking 并恢复 pending 唤醒；每轮超时/心跳可诊断；协调者 `finish` 前要求处理或显式停止活动 worker；协调者所有变更加请求 ID 幂等重放（`requestId`/`--retry-request`） | 故障注入测试：活动轮次中重启桥接后 run 能继续；多个 worker 同时完成不丢事件；>16k 状态仍能被协调者读到；重复同一请求 ID 不重复建任务/派工；`finish` 后无残留活动 worker；真实 3 任务以上多轮运行通过 |
| M1-4 | **Worker 生命周期证明、重试链与熔断** | 新增 Dispatch 尝试/重试链字段；3 次连续启动失败触发 `circuit_broken` 并失败 Task，worker 上报 failed 不计入；区分启动失败与执行失败，记录 `failedStage`/`residualResources`/恢复建议；`stop` 返回 `signaled`/`stop_unknown` 并校验进程退出，未证明不谎报 stopped；提供 `worker-list`/`worker-show` 等价 CLI（至少状态、存活、输出尾部）；停止级联子 helper；旧 worktree 清理策略（默认保留并在 UI 标可释放，支持手动合入/释放） | 单测覆盖熔断、启动失败 vs 上报失败、stop_unknown；真实启动失败与停止场景；worker-list/show 能区分 live/exited/unverifiable；UI 显示重试次数/失败阶段 |

**M1 验收门禁**：342+ Python 测试全绿、44+ 浏览器页全绿、至少两条真实本机运行（线性任务 + 含提问/重试的任务）由协调者+worker 完成；S1–S9 门禁 3 轮通过后才发版。

### M2 — 对齐 Orca 生产力（P1；预计 1–2 个迭代）

| ID | 任务 | 范围 | 验收标准 |
|---|---|---|---|
| M2-1 | **Worker 追问与中途指令** | 协调者 `orchctl send --to dispatch:<id>` 队列/立即/打断；已结束 worker 可通过会话 resume（或新建续作尝试带线程摘要）继续同一任务并再次 `worker_done`；`worker-read` 有界日志/游标；`worker-show` 观察（等待人类提示/存活/停止原因）；`keep-open` 语义 | 向运行中 worker 发指令生效或被中断；已结束 worker 追问不丢上下文；worker-read 分页/游标稳定；等待人类提示能被协调者发现并在 UI 显示 |
| M2-2 | **Task/Run API 对齐与幂等补齐** | `task-update --status/--result/--note`、`task-list --ready --brief`、deps JSON、`--parent` 建任务；`run list/current/use/show --removed`；所有变更命令支持 `--retry-request`/`request-show`（M1-3 已做底层则此处补 CLI 表面与测试）；`--from` 句柄审计 | CLI 自检 + bridge 集成测试；协作的两步任务 DAG 用 `--ready` 驱动；结果/备注回写任务卡；移除/历史可查 |
| M2-3 | **放置、Agent 与并行治理** | `--base-branch`、复用已有 worktree / 子 worktree / 文件夹项目（按需分批）、仓库 setup hook（`setupCommand`）；worker 级 `model`/`effort`（Claude/Codex 可用选项）；更多本机 Agent 探测（有则显示，不硬造）；启动 readiness 探测；服务端并发上限（默认 4，可配置）+ 批量 `orchctl start-group`；队列与拒绝原因 | 测试 worktree 基线/setup hook 只跑一次；并发超限返回明确错误/入队；模型/effort 传入真实命令；batch 启动 2–4 个 worker 实测 |
| M2-4 | **控制面 UI 补齐** | gate 收件箱（回答/选项/历史）；worker 实时状态与输出尾部、等待人类提示徽标；依赖图/任务 DAG 视图；Run 归档/移除历史；消息线程/未读；移动端验收到位 | 浏览器自检页覆盖每个新增交互；桌面 1440 与移动 390 宽度；真实 bridge E2E |

### M3 — 平台型能力（P2；后续立项）

| ID | 任务 | 范围 | 验收标准 |
|---|---|---|---|
| M3-1 | **远程/配对 worker** | 明确主机/服务器配置与配对码；`--on`/`--environment` 等价语义；远程 worktree 放置与 Dispatch ID 寻址；中继与失败码；远程授权边界 | 两台主机或临时 SSH/本机模拟服务器端到端；远程失败不误重试；无远程权限时明确拒绝 |
| M3-2 | **群发/多 Run/线程** | `@all/@idle/@agent/@worktree` 等价路由、Run 邮箱、多 Run 绑定/切换、消息优先级/thread/附件、群聊与 Run 互通 | 多 Run 邮件不串线；群发只达存活 worker；UI 可按 Run/线程查看 |
| M3-3 | **资源生命周期与自动化** | `autoReleaseAt` 自动释放休眠 worker 终端、worktree 账本与清理策略、setup/automation hooks、其他 Agent surface | 资源账本与实际进程/目录一致；清理不删未合并改动；恢复测试通过 |

### 4.1 执行顺序与规则

1. M1-1 / M1-2 先做（不修这两个，协调者模式只能跑“不问问题、用外部 runner 跑测试”的线性任务）；M1-3 / M1-4 与它们并行或紧随其后，M1 全部完成再发 1.71.0。
2. 每个任务都先写失败测试再改代码；每项完成必须附真实 bridge/真实 worker 证据，不接受只改 UI 文案或只过单测。
3. 不把“旧看板模式/AI 拆任务 /plan”当作 Orca 能力；旧模式仅兼容保留，不再新增功能。
4. 发版沿用现有 S1–S9 门禁、3 轮干净回归、真实本机任务验证与本地同步重启流程。
5. 需要用户投入的只有产品取舍（例如是否要远程多机、是否要更多 Agent）；技术上按下文默认值推进，不拿技术问题打扰用户。

### 4.2 本计划不做/暂缓

- 不复制 Orca 的完整机器人（bot）生态、跨团队配对市场、远程多租户身份系统（归 M3，若产品需要再立项）。
- 不为了“像 Orca”去掉 Agent Office 的验收/合入项目审阅层；Orca 的 `worker_done` 结算语义通过“worker 汇报 + 协调者验收/重试”表达，但**失败上报绝不允许被标成完成**。
- 不做浏览器端 Agent 执行或手机端执行；仅做控制面与审批的移动适配。
