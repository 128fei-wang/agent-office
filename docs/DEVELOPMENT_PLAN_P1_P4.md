# Agent Office 开发总计划 P1–P4（2026-12-15 定稿，v1.72.0 发布）

## 0. 意见统一：方向与边界

**主参考：Orca 1.4.299 的编排能力，逐项复现。**
**蒸馏借鉴：T3 Code（pingdotgg/t3code，2026-12-15 main `246857f`）里 Orca 没有或偏弱、但对真实生产力有价值的功能，按 Agent Office 的形态吸收。**

保持不变的产品约束：

- 本地优先、零构建静态前端、Python 标准库 bridge、macOS 一键安装、Apple 风格界面。
- 保留 Agent Office 的差异化：验收/合入项目审阅层、像素办公室/星环、群聊/团队/审批/证据与交接。
- 不照搬 T3 的品牌、UI 皮肤或 Effect/TypeScript 技术栈；不把 T3 的完整 issue 平台、语音朗读等低优先级功能塞进 P1/P2。
- 每个阶段结束必须通过 S1–S9 门禁 3 轮、完整 Python + 浏览器回归、至少一条真实本机 Claude+Codex 运行；没有证据的功能不算完成。

对照证据：Orca 1.4.299 的官方 `orca skills get orchestration` 全文、7 个 reference 和全部 `orca orchestration <cmd> --help`；T3 Code 官方 docs（README、composer、subagents、workflows、source-control、diffs、permission-modes、portable-handoffs、remote-access、outside-agents、snap-shot、cli）。详细差距矩阵见 `docs/ORCA_ORCHESTRATION_GAP.md`。

---

## 0.1 2026-12-15 修订：为什么会走偏，以及硬性防走偏规则

### 走偏记录（不掩盖）

- v1.71.0 之后做 Orca 风格界面时，我把新工作区做成了一个**独立页面 `session.html`**，却没有替换用户实际从「任务板」点进去的 `work.html`；`work.html` 仍是旧的四列看板。我却在 v1.71.1 汇报“主界面已是 Orca 式会话工作区”，用户 13:45 打开任务板看到的仍是旧看板——这是误导，不是“已经对齐”。
- 原计划把 UI 工作拆成 P2-4 等任务，但**没有规定“用户实际打开的入口就是交付页”**，也没有要求并排截图/入口自动化测试，导致“做了新页 ≠ 用户看到新页”。
- 已修复（v1.71.5）：`work.html` 本身成为 Orca 式三栏会话工作区；旧看板移到 `board.html`（旧版兼容）；`session.html` 重定向到 `work.html`；工作区内新增「新建运行」弹窗；`dev-session.html` 增加弹窗/三栏/空状态自检；入口自动化测试断言 `work.html` 含 `sess-shell` 且不含旧看板 `work-columns`。

### 强制的入口与 UI 交付规则（之后所有阶段必须遵守）

1. **唯一主入口**：用户从导航的「任务板」「会话」点进去的页面必须就是 Orca 式会话工作区（当前 `work.html`）。不允许“新页面做好了但主入口还是旧页”；新增页面不自动算交付，必须替换/重定向主入口，旧页面归档到 `board.html` 且主导航不再把人送回旧页。
2. **UI 交付证据四件套**：真实入口 URL 的真实数据截图（桌面 + 移动至少各一张）+ 与 Orca/参考实现的并排对照 + 静态/浏览器测试锁定入口与结构 + 对应功能真实运行证据。缺任何一项，任务只能标“进行中”。
3. **不许用局部相似冒充对齐**：没有并排对照前不写“一样/对齐/完成”；只能写“已做 X、还缺 Y”。
4. **功能必须做进当前主工作区**：P2-4～P2-8 等 T3 蒸馏 UI 一律融入 `work.html`（侧栏/会话流/右侧文件/Changes/审批卡/弹窗），不再另起一个孤立页面充当交付。
5. **计划先行与可追溯**：发现方向变化或计划缺口，先更新本文件与 `docs/OPEN_WORK.md`，再写代码；每个交付版本必须映射到计划任务 ID，不得临时改口径。
6. **如实标记状态**：每版 CHANGELOG / ACCEPTANCE 写清实际入口、真实版本、已知差异与未完成项；`work.html` 入口结构由自动化测试锁定，防止回退（例如重新出现旧 `work-columns`）。
7. **发布硬门禁**：S1–S9 三轮 + 真实入口截图 + 真实本机 Claude/Codex 运行 + 本机安装同步重启健康检查；缺一不可发布。

---

## 0.2 当前真实交付与计划状态（2026-12-15，v1.71.5）

| 版本 | 实际交付 | 对应计划 |
|---|---|---|
| v1.71.0 | P1：默认 Worker 回调真实可用；`/ask` 长轮询与 `gate-create/list/resolve` + 会话 gate 卡片；协调者持久事件队列/线程摘要/状态文件/重启恢复/请求幂等；`finish` 校验与 `task-cancel`；停止证明/`stop_unknown`；重试链/3 次启动失败熔断/`failedStage`；`worker-list/show`；orchctl 新命令 | P1-1～P1-4 |
| v1.71.1 | Orca 式三栏会话工作区（左侧运行搜索列表、中间执行流、composer/状态栏、右侧 worktree 文件树 + 文件/Changes 页签）；`/orchestration/runs/<id>/transcript`；初始 `dev-session.html` | P2-1 观察/执行流前置、P2-4/P2-7 UI 前置（当时入口错误，v1.71.5 修正） |
| v1.71.2 | `log_events.py` 解析 Worker 日志为 meta/text/tool（Bash 命令/输出/耗时、Edit）；transcript 返回 `events`；Changes 页签显示 Worker diff | P2-1 / P2-7 前置 |
| v1.71.3 | Claude 协调者 `stream-json --verbose` 实时写入日志；transcript 返回 `coordinatorEvents/coordinatorText` 实时渲染；协调者/dispatch token 在 transcript 递归脱敏 | P2-1 / P2-5 会话流前置、安全修复 |
| v1.71.4 | P2 进度：`send`（已结束 Worker follow-up、运行中 `--interrupt` 证明停止后带指令重派）；`worker-read` 游标事件与 `observation.waitingOnHuman`；`task-list --ready/--brief`、`task-update --status/--result/--note`（completed 走验收）、`request-show`、`run-current`；dispatch/follow-up 并发上限 | P2-1（部分）、P2-2（部分）、P2-3（并发部分） |
| v1.71.5 | 入口修正：`work.html` 本身成为 Orca 式三栏会话工作区；旧看板移到 `board.html`；`session.html` 重定向；工作区内「新建运行」弹窗（目标/项目选择/协调者/Worker/命令/并发/测试/路径） | P2-4/UI 入口纪律、全部 UI 任务的前置 |
| 未发版（目标 v1.72.0） | 99702f8 协调者对话提速（提示词边界、transcript 瘦身、轮询 1.2s、待命状态）；aed66a5 P2-6b 四档权限执行边界/审批上浮/push 确认；21efb40 P2-6c work.html 权限选择、gate 卡片与 push 确认 UI；3acdc3d accept 自动尝试合入 base 并返回 mergedToBase/baseMerge、线程摘要不再写入原始 stream-json；3e0df1f runner 长任务心跳；664d8ed P2-4 Queue/Steer 持久消息队列（排队/立即/打断、编辑/撤回/立即发送、keep-open 检查点续作、work.html 队列面板）；cb65a6b P2-3a model/effort 透传、setupCommand 一次执行、base-branch/已有/子 worktree 复用；7ed9c89 P2-3b readiness 探测、新本机 Agent 探测与 capabilities、start-group 批量启动与服务端队列、文件夹项目；dd8353e P2-3b 收尾（文件夹项目 accept 后 code_run 状态闭环、新 Agent 权限能力约束）；72c78fe P2-5a 跨 Provider/模型切换与 Portable Handoff 后端（16000 token 预算、新指令永不截断、省略历史回读检索、handoff.py）；33c714e P2-5b work.html Provider/模型选择、Handoff 卡片与省略历史回读/检索 UI；8a4725c 新建运行 provider 错误即时渲染修复；d882949 Worker 默认超时 20→40 分钟；27c8ad2 P2-2 收尾（task --parent、run list/current/use/show/remove --removed、--from 审计、旧数据幂等）；c1abdfd P2-7 Turn 级/未提交/分支/commits diff 切换、行内/行范围审阅评论回流与回执、隐藏空白/查找；b10d059 P2-8 子 Agent 子线程谱系/时间线、追问投递与回执、父级停止级联、子权限不超父级 | **P2 全部完成并发布 v1.72.0**；全仓 449 项 Python 测试通过（1 skipped）；真实复合任务与入口截图核对通过 |

**当前阶段状态**：P1 全部完成（v1.71.0）；**P2 全部完成并发布 v1.72.0（2026-12-15，tag v1.72.0，已推送 main）**；**P3 进行中**：P3-1a/P3-1b 远程/配对与主机放置、P3-2a/P3-2b 多 Run/群发/邮箱/UI、P3-3 资源生命周期已合入；P3-4～P3-7、P3-8 及 P4 未完成。**2026-12-16 重大修订**：基于 Orca 源码解剖的新执行主线见 [`docs/ORCA_ALIGNMENT_PLAN.md`](ORCA_ALIGNMENT_PLAN.md)，解剖见 [`docs/ORCA_ANATOMY.md`](ORCA_ANATOMY.md)，强制开发规则见 [`docs/DEVELOPMENT_RULES.md`](DEVELOPMENT_RULES.md) 与本文 §8.1；后续任务以新计划 Step 编号为准，原 P3/P4 任务映射见新计划 §5。

---

## 1. 两类功能来源清单

### 1.1 Orca 复现项（主参考）

| 能力 | Orca 1.4.299 行为 | 我们要复现的形态 |
|---|---|---|
| 协调者模型 | 协调者持有 Run，动态建 Task、派受监督 Worker、结束本轮等唤醒 | 已有骨架；补可靠会话/队列/幂等/恢复 |
| Worker 启动与权限 | 受监督 Agent 会话，支持 `--agent`、`--model`、`--effort`、worktree 放置、setup hooks、readiness | 默认 worker 真能跑命令和回调；支持 model/effort、setup、已有/子 worktree、ready 探测 |
| 消息与唤醒 | `check/inbox/reply/send`，mail 类型、优先级、thread、群发；`status` 不唤醒 | 双向消息、群发、多 Run 邮箱、未读/线程 |
| 提问与决策门 | worker `ask` → 协调者 `reply` 唤醒；`gate-create/list/resolve` 阻塞任务并带选项 | 全链路 CLI + UI + 等待/续跑 + 超时 |
| 完成与失败语义 | `worker_done succeeded/failed`；失败报告绝不完成；静默退出 escalation；成功解锁依赖 | 接通汇报；失败必失败；审阅层保留 |
| 监督/观察 | `worker-show`（agentWait、liveness）、`worker-read`（分页/游标）、`worker-list`（资源账本、autoReleaseAt） | 等价 CLI + 任务板实时状态/日志/等待提示 |
| 生命周期/清理 | settled/ended/destroyed；stop/abandon/release/keep-open；helper 级联；不碰无关进程 | stop 有证明/stop_unknown；worktree 释放策略；helper 清单与级联 |
| 重试/熔断 | `--retry-of` 链，连续 3 次启动失败熔断；`failedStage/effects/residualResources`；受控重开 Task | 重试链/熔断/结构化失败/恢复建议 |
| 幂等/审计 | `--retry-request`、`request-show`、`--from` handle | 所有协调者变更可重放、重复请求不重复执行 |
| Task/Run API | `run-create/use/current/list/show(--removed)`、`task-create` deps JSON/parent、`task-list --ready --brief`、`task-update --status/--result/--note` | 对齐 CLI/API；任务可记录结果与被动备注 |
| 放置/并行/模型 | current/selector/new-child/new-top-level、base-branch/repo、约 4 个并行、批量启动、多 Agent | 对应 worktree 选项、批量派工、服务端并发上限、Agent 探测 |
| 远程 | paired server、`--environment/--on`、hosts、project setups、远程 Dispatch 中继 | 远程/SSH/WSL 放置与配对授权 |
| 多 Run/群发 | 一个协调者多个 Run、Run 邮箱、`@all/@idle/@codex/@worktree` | 多 Run 绑定、群邮、线程/优先级 |

### 1.2 T3 Code 蒸馏项（Orca 没有或偏弱）

| 编号 | T3 Code 功能 | T3 的具体做法 | 在 Agent Office 的形态 | 阶段 |
|---|---|---|---|---|
| TD-1 | **运行中队列/Steer 消息** | composer 可 Queue 或 Steer 正在跑的 turn；队列消息可立即发送、编辑、删除；服务重启后队列按序暂停/恢复；离线排队草稿 | 用户/协调者对协调者和 worker 发消息可选“排队/立即/打断”；队列可编辑/撤回；重启保留 | P2 |
| TD-2 | **跨 Provider/模型切换 + Portable Handoff** | 同一 thread 中途换模型/Provider；上下文按预算迁移（默认 16000 token，省略历史可按需回读；新 prompt 永不截断） | 协调者/worker 失败重试或追问时可换 Claude↔Codex/模型，带线程摘要与可回读原始记录，不丢任务上下文 | P2 |
| TD-3 | **权限模式 + 审批上浮** | Supervised / Auto-accept edits / Auto / Full access 四档；子 agent 审批上浮到父线程并显示名字；子 agent 权限不得超过父级；git push hook 单独确认 | 每次 Run/Worker 可选权限档；Worker 请求审批出现在协调者线程/手机，子任务权限上限继承；push 前钩子确认 | P2 |
| TD-4 | **Turn 级 Diff + 行内审阅评论回流** | diff 按本轮改动/未提交/分支/commits 查看；选中代码行写评论作为 composer 上下文 chip 一次发给 agent；隐藏空白、查找 | Worker/协调者任务详情里按轮次/分支看 diff，选中行评论变成给 Worker/协调者的反馈；带回执 | P2 |
| TD-5 | **子 Agent 子线程与时间线** | 委派子 agent 拥有自己的 composer/隔离 worktree/可选其他机器；父线程时间线可展开；停止父级级联停止；权限不超父级 | Worker `/spawn` 出的子任务作为子线程可打开、可对话、可停止；显示父子谱系 | P2 |
| TD-6 | **Goals（跨轮目标）** | `/goal <criteria>` 让 agent 跨多轮持续工作直到标准满足；可 pause/resume/clear | Run 可设“完成标准”，校验命令/证据未满足时协调者持续迭代，满足后自动汇报（结合 AO verification） | P3 |
| TD-7 | **Durable Workflows + 触发 + 人工 Ask** | TypeScript 持久工作流：agent/code step、`ask` 人工问题（选项/链接/必填理由）、schedule/webhook/issue/PR 触发、checkpoint 恢复、失败重试策略、并发池、幂等 key、`Needs you` 收件箱 | 零构建（Python/JSON）持久工作流：步骤检查点、人工问题审批、定时/Webhook/PR 触发、并发限制、幂等启动、恢复 | P3 |
| TD-8 | **PR 看护（Babysit）与一键 Git/PR** | 线程内 Commit/Push/PR 一键完成；PR 看护每 2 分钟检查，CI 失败/通过/新评论/冲突/合并关闭都唤醒 agent；diff 审阅评论；PR stack | 任务验收后一键 commit/push/PR；看护 PR 在 CI 失败、新评论、冲突时自动唤醒对应 Worker/协调者处理 | P3 |
| TD-9 | **移动审批与推送** | iOS/Android/Web 同一控制面；手机审批命令/回答问题/编辑排队消息；Push/Live Activity/Widget；离线队列 | PWA/移动端适配的“需要你”收件箱：批准/拒绝/回答 gate/继续任务；Web Push 或本机通知；离线草稿队列 | P3 |
| TD-10 | **远程接入（LAN/Tailscale/SSH/配对码）** | T3 Connect/局域网/Tailscale/SSH 托管；一次性配对链接/QR、30 天会话、设备审批、scoped tokens、多机负载均衡、线程带着 Git 状态迁机 | 与 Orca 远程放置合并：LAN/Tailscale/SSH 配对、QR/一次性码、按能力分 scope 的令牌、手机直连 | P3/P4 |
| TD-11 | **外部 Agent 通过 MCP + Host CLI** | MCP 端点让外部 Claude/Codex/ChatGPT 列出/启动/发消息/监控线程，OAuth/配对审批 + read/supervised/full 权限；`t3 thread start/send --wait/show/configure/list` | Agent Office 暴露 MCP 编排工具（受 scope 限制），外部 Agent 可启动/追问/等待 Run；提供 `ao thread ...` 本机 CLI | P4 |
| TD-12 | **内嵌浏览器预览/页面标注 + SnapShots** | 线程内浏览器、端口转发、页面元素标注、预览截图；任意桌面窗口截图 + 辅助功能文本一键进草稿 | 任务详情内嵌预览与截图/标注；桌面端窗口截图+文本进任务草稿（macOS 先行，复用 Swift 辅助） | P4 |
| TD-13 | **多仓项目 & worktree 检查点/回溯** | 一个项目多个仓库；每轮开始/结束检查点，Edit from here 可回退对话与 worktree 文件（仅无其他会话共享时）；Prompt stash/引用回复/Recall | 多仓文件夹项目；Worker/协调者关键轮次可回滚文件+上下文；草稿暂存、引用回复 | P4 |
| TD-14 | **多机负载均衡/线程迁移** | 多台连接机器间按偏好分配新线程；线程把对话+未推送提交/未提交改动迁到另一台机器 | 多机 Run 分配与迁移（P3 远程能力之上） | P4 |

---

## 2. 阶段总览（版本、日期、状态）

> 日期按 1 名主开发（Claude 协调者 + 本机 Codex Worker 并行）估算，以门禁全绿和真实运行通过为前提；若某阶段门禁未过，宁可顺延也不把未完成算完成。2027-01-01 元旦、2027-02-06 春节前完成 P3。

| 阶段 | 版本 | 目标日期 | 工作日 | 主题 | 出口状态 |
|---|---|---|---:|---|---|
| **P1** | v1.71.0 | 2026-12-24（周四） | 7 | 协调者闭环做实（Orca 核心正确性） | 小任务可信可用；还不算完整生产力 |
| **P2** | v1.72.0 | 2027-01-12（周二） | 12 | Orca 单机生产力对齐 + T3 线程/权限/审阅蒸馏 | **上生产力：单机日常可对标 Orca 主流程** |
| **P3** | v1.73.0 | 2027-02-05（周五） | 18 | Orca 远程/多 Run 全量对齐 + T3 工作流/PR 看护/移动审批 | **核心编排与 Orca 一样好用，并具备 T3 差异化** |
| **P4** | v1.80.0 | 2027-03-05（周五） | 20 | 生态/扩展/多仓/浏览器截图/多机 + 打磨 | 完整产品化：简单、强大、小白易上手 |

> 实际状态（2026-12-15）：P1 已在 v1.71.0 完成；P2 进行中（v1.71.1–v1.71.5 为计划内增量，其中 v1.71.5 修正了工作入口）；P3/P4 未开始。下面 P2 的执行顺序按此修订执行。

---

## 3. P1 — 协调者闭环做实（v1.71.0，2026-12-16 → 2026-12-24）

**目标**：把 1.70.0 的“线性最小闭环”变成不撒谎、不丢事件、能被 Worker 真正提问和回答的可靠闭环。全部是 Orca 核心复现；权限/审批的形态提前借用 T3 的简洁表达，但完整权限模式在 P2。

| ID | 任务 | 来源 | 范围 | 验收 | 估时 |
|---|---|---|---|---|---:|
| P1-1 | 默认 Worker 回调通路与受控权限 | Orca `worker_done/ask/tool/spawn` + T3 权限边界 | 修 Claude Worker（`--restricted` 下给受控 Bash/回调）与 Codex Worker（workspace-write + 仅桥接回环网络）；Worker 能在 worktree 内自测并 POST 回调；越界写入仍拒绝 | 命令模板单测；真实 Claude、Codex Worker 分别 `/done` `/ask` `/tool` 成功；越界路径测试仍失败 | 2d |
| P1-2 | 双向提问与决策门全链路 | Orca `ask/reply/gate-create/gate-list/gate-resolve` + T3 审批上浮基础 | Worker `/ask` 等待答复（长轮询/超时或恢复续跑）；协调者 CLI 增加 `reply/gate-create/gate-list/gate-resolve`；解决 gate 唤醒 Worker；任务板协调者线程/详情展示 gate 卡片、选项和自定义回答；`gateOpen` 阻止验收 | 假 Worker E2E：ask→协调者唤醒→回答→Worker 收到并完成；至少一条真实本机问答；浏览器自检覆盖 gate；超时/重复回答/多 gate 正确处理 | 2d |
| P1-3 | 协调者持久线程、可靠唤醒、幂等与崩溃恢复 | Orca 持久邮件/唤醒/`retry-request` + T3 线程上下文有界迁移 | 持久事件队列替代单个 `coordinatorPending`；状态通过文件/分页读取不截断 16k；跨轮保持协调者会话（resume 本机 Agent 会话或线程摘要文件）；启动清理陈旧 working/waking 并恢复 pending；每轮超时/心跳；`finish` 处理或显式停止活动 Worker；所有协调者变更加请求 ID 可重放 | 故障注入：轮次中杀 bridge 重启后可继续；多 Worker 同时完成不丢事件；>16k 状态可读；同请求 ID 重放不重复建任务/派工；`finish` 后无活动 Worker；真实 3+ 任务多轮运行通过 | 2.5d |
| P1-4 | Worker 生命周期证明、重试链与熔断 | Orca worker-teardown / recovery-and-cleanup | Dispatch 增加尝试链；连续 3 次启动失败熔断失败 Task（worker 上报失败不计入）；区分启动失败与执行失败，记录 `failedStage/residualResources` 与恢复建议；`stop` 返回 `signaled/stop_unknown` 并校验退出，不谎报 stopped；`worker-list/worker-show` 最小 CLI；helper 级联停止；保留/释放 worktree 标记 | 单测覆盖熔断、上报失败不计入、stop_unknown、启动失败阶段；真实启动失败与停止；worker-list/show 区分 live/exited/unverifiable；UI 显示失败阶段/重试次数 | 2d |

**P1 出口门禁**：342+ Python 测试全绿；44+ 浏览器页全绿；真实本机“线性任务 + 含提问/重试任务”各一条跑通；S1–S9 门禁 3/3 轮；v1.71.0 发布并同步本机。

**实际完成**：2026-12-15 发布 v1.71.0，P1-1～P1-4 全部交付并通过 3 轮 S1–S9 门禁与真实 Claude+Codex 问答/tool 运行。

**P1 结束时能做什么**：协调者能可靠接任务、派 Worker、回答 Worker 问题、崩溃恢复、失败熔断；适合把明确的小任务交给它无人值守执行。**还不能**说和 Orca 一样好用（缺中途打断、实时观察、审阅回流、模型切换、远程、移动等）。

---

## 4. P2 — Orca 生产力对齐 + T3 工作流体验蒸馏（v1.72.0，2026-12-25 → 2027-01-12）

**目标**：单机日常编码任务达到“像用 Orca 一样顺手”的水平。这是**真正上生产力**的阶段。

**Orca 复现：**

| ID | 任务 | 范围 | 验收 | 估时 |
|---|---|---|---|---:|
| P2-1 | Worker 追问、中途指令与观察 | `send --to dispatch` 队列/立即/打断；已结束 Worker 续作（会话 resume 或带摘要新尝试）；`worker-read` 有界日志/游标；`worker-show` 观察（等待人类提示、存活、停止原因）；`keep-open` | 对运行中 Worker 发指令生效或被中断；结束后追问保留上下文；worker-read 游标稳定；等待人类提示被协调者发现并在 UI 标记 | 2.5d |
| P2-2 | Task/Run API 对齐 | `task-update --status/--result/--note`、`task-list --ready --brief`、deps JSON、`--parent`、`run list/current/use/show --removed`、`request-show`、`--from` 审计；旧缺失幂等表面补齐 | CLI+bridge 测试；两步 DAG 用 `--ready` 驱动；结果/备注显示在任务卡；历史/移除可查 | 1.5d |
| P2-3 | 放置、Agent 模型与并行治理 | `--base-branch`、复用已有/子 worktree、Git 仓库 setup hook、worker 级 model/effort、更多本机 Agent 探测、readiness 探测、批量 `start-group`、服务端默认并发上限 4 + 队列/拒绝原因 | setup hook 只跑一次；并发超限明确入队/拒绝；模型/effort 真传到命令；批量启动 2–4 个 Worker 实测 | 2.5d |

**T3 Code 蒸馏：**

| ID | 任务 | T3 来源 | Agent Office 形态 | 验收 | 估时 |
|---|---|---|---|---|---:|
| P2-4 | 运行中队列/Steer 消息 | T3 composer queue/steer、队列消息编辑/删除、重启恢复 | 用户/协调者消息可选“排队/立即/打断”；协调者线程显示排队消息，可编辑/撤回/立即发；重启后队列按序恢复 | 运行中发排队消息后再发立即消息；编辑/撤出生效；重启恢复队列；浏览器自检 | 1.5d |
| P2-5 | 跨 Provider/模型切换 + Portable Handoff | T3 中途换模型/Provider、16000 token 预算迁移、省略历史可回读 | 协调者/Worker 可指定 provider/model；重试/追问/换模型时迁移有界线程摘要与关键证据，原始记录可检索；新指令永不截断 | Claude↔Codex 切换重试保留任务关键约束；历史预算截断可回读；真实运行验证 | 1.5d |
| P2-6 | 权限模式与审批上浮 | T3 四档权限；子 Agent 审批上浮带名字；权限不超父级；push hook 确认 | 每次 Run/Worker 可选 Supervised / Auto-accept edits / Auto / Full access；Worker 审批/提问浮到协调者线程与任务板；子 Worker 权限上限继承父级；push 前 hook 单独确认 | 越权模式请求被拒绝；Worker 审批在父线程可处理；真实 Supervised 与 Full access 运行 | 1.5d |
| P2-7 | Turn 级 Diff + 行内审阅评论回流 | T3 本轮改动/未提交/分支/commits diff、行内评论 chip、隐藏空白/查找 | 任务详情 diff 按轮次/未提交/分支/commits 切换；选中行写评论→作为反馈发送给 Worker/协调者并带回复回执；隐藏空白/查找 | 浏览器选择行评论并发送成功，Worker 收到反馈修改；commits 切换可用；自检覆盖 | 2d |
| P2-8 | 子 Agent 子线程与时间线 | T3 委派子 agent 自己的 composer/时间线；停止父级级联；权限上限 | Worker `/spawn` 子任务显示为子线程/时间线，可打开查看与追问；父停止级联；权限不超父级 | 父 Worker 派生 helper 子线程可见可停；真实或确定性 E2E；权限上限测试 | 1.5d |

### P2 执行看板（2026-12-15 修订；所有 UI 改动必须做进 `work.html`，不得另起孤立页面）

| ID | 当前状态 | 已完成（有测试/真实验证） | 待完成（v1.72.0 剩余） |
|---|---|---|---|
| P2-1 | 部分完成 | 已结束 Worker follow-up（带 spec/追问/结果摘要、依赖已验收基线）；运行中 `--interrupt` 证明停止后带指令重派；`worker-read` 游标事件 + `observation.waitingOnHuman`；`worker-list/show` 带 observation/events；会话页实时工具流与 Changes 页签 | 运行中非打断式 queue 消息投递、`keep-open` 语义；会话页显示等待人类提示徽标/入口；审批/回答 UI 全链路与真实运行 |
| P2-2 | 已完成（未发版） | `27c8ad2`：task-add `--parent`、run list/current/use/show/remove `--removed`、`--from` 审计、旧数据幂等兼容；此前已交付 `task-list --ready/--brief`、`task-update --status/--result/--note`、`request-show`、`run-current`；任务结果/备注已在 work.html 显示（P2-5b 测试覆盖） | 无（待真实复合任务与发版门禁统一验收） |
| P2-3 | 已完成（未发版） | 服务端并发上限（dispatch/follow-up 返回 409）；`cb65a6b` P2-3a：model/effort 真传入 Agent 命令、setupCommand 只执行一次、`--base-branch`、复用已有/子 worktree；`7ed9c89` P2-3b：readiness 探测、更多本机 Agent 探测与 capabilities、start-group 2–4 Worker 并发队列（默认并发 4、queuedForSlot）、文件夹项目；`dd8353e` 收尾：文件夹项目 accept 后 code_run 状态闭环、Gemini 等新探测 Agent 四档权限能力约束；全仓 416 项测试通过 | 无（待真实复合任务与发版门禁统一验收） |
| P2-4 | 已完成（未发版） | `664d8ed`：持久消息队列（排队/立即/打断）、队列编辑/撤回/立即发送、keep-open 检查点续作、协调者队列事件恢复、orchctl queue 命令、work.html 队列/转向面板与浏览器自检；test_orchestration 30、session_ui 10、bridge 83 通过 | 无（真实复合任务与发版门禁统一验收） |
| P2-5 | 已完成（未发版） | `72c78fe` P2-5a 后端 + `33c714e` P2-5b UI：Provider/模型选择、Portable Handoff 摘要卡片、新指令逐字显示、省略历史有界预览/全文检索/字符偏移定位、重试/换模型弹窗；`8a4725c` 修复新建运行 provider 错误即时渲染；全仓 438 项测试通过 | 无（待真实 Claude↔Codex 切换复合运行与发版门禁统一验收） |
| P2-6 | 已完成（未发版） | P2-6a `a6971db` 权限数据模型与继承校验；P2-6b `aed66a5` 四档命令改写、`/approval` 长轮询与 question/approval/push gate（带 agentName/parentDispatchId/depth）、push 严格 `confirm=true`；P2-6c `21efb40` work.html 权限选择展示、gate 卡片与 push 二次确认弹窗；test_orchestration/local_agents/bridge/session_ui 与隔离真实桥接冒烟 | 无（待与 P2 其余项一起做最终真实复合运行与发版门禁） |
| P2-7 | 已完成（未发版） | `c1abdfd`：Turn 级/未提交/分支/commits diff 范围切换、选中行/行范围评论回流 Worker 与协调者并带投递/回复回执、隐藏空白、查找跳转、390 移动抽屉；全仓 443 项测试通过 | 无（待真实复合任务与发版门禁统一验收） |
| P2-8 | 已完成（v1.72.0） | `b10d059`：work.html 子线程谱系/只读时间线弹窗、追问投递（queue/immediate/interrupt 回执）、父级停止级联与失败不谎报、子权限不超父级；6 文件 +3142/-125；真实浏览器回归通过 | 无（真实复合任务与发版门禁已完成） |

**P2 修订后的执行顺序（先做阻断项，P2 全过才发 v1.72.0）**：
1. **P2-6 权限模式与审批上浮**（安全边界 + 会话流审批卡片，必须先完成再做无人值守强能力）——✅ 2026-12-15 完成（aed66a5 + 21efb40，未发版）
2. **P2-4 Queue/Steer 前端与队列持久化**（`work.html` composer 与消息队列；含 keep-open 展示）——✅ 2026-12-15 完成（664d8ed，未发版）
3. **P2-3 模型/effort、setup hook、放置、批量启动与队列**——✅ 2026-12-15 完成（cb65a6b + 7ed9c89 + dd8353e，未发版）
4. **P2-5 跨 Provider + Portable Handoff**——✅ 2026-12-15 完成（72c78fe + 33c714e，未发版）
5. **P2-3/P2-2 剩余 API 与位置选项**——✅ P2-3（cb65a6b+7ed9c89+dd8353e）、P2-2（27c8ad2）完成
6. **P2-7 行内审阅评论回流 + P2-8 子线程时间线**（全部在 `work.html` 会话工作区呈现）——P2-7 ✅（c1abdfd）；P2-8 进行中
7. 全量真实复合任务 + 入口截图对照 + 359+/45 页测试 + S1–S9 3/3 轮 → 发 v1.72.0

**P2 出口门禁**：Orca 单机核心检查表全勾（下文 §7）；T3 蒸馏 5 项全部有真实交互验证；真实“多任务+中途指令+审批+审阅评论+模型切换”复合任务通过；`work.html` 真实入口截图与参考图并排核对；S1–S9 3/3 轮；v1.72.0 发布。

**P2 结束时**：**上生产力节点**——本地单人日常编码任务可以交给协调者+多 Worker，能追问、打断、审批、换模型、审阅评论、失败可恢复，体验对标 Orca 单机主流程。

---

## 5. P3 — 完整对齐 Orca 远程/多 Run + T3 高级生产力（v1.73.0，2027-01-13 → 2027-02-05）

**目标**：Orca 的核心编排能力全部对齐（含远程/多机/多 Run/资源生命周期），并上线 T3 的三个差异化生产力面：持久工作流、PR 看护、移动审批+远程接入。

**Orca 复现：**

| ID | 任务 | 范围 | 验收 | 估时 |
|---|---|---|---|---:|
| P3-1 | 远程/配对 Worker 与主机放置 | 配对服务器/主机列表/项目 setups、`--environment/--on` 语义、远程 Dispatch 中继、远程失败码与授权；T3 蒸馏：LAN/Tailscale/SSH 托管、一次性配对/QR、scoped tokens、30 天会话/设备审批 | 两台机器或本机模拟配对服务端到端；远程 Worker 可用、失败不误重试；无权限明确拒绝；配对码/令牌不进日志 | 4d |
| P3-2 | 多 Run 群发/线程/邮箱 | 一协调者多 Run、`run-use`、`@all/@idle/@agent/@worktree` 路由、消息优先级/thread/未读 | 多 Run 邮件不串线；群发只到存活 Worker；UI 按 Run/线程查看 | 2d |
| P3-3 | 资源生命周期与自动释放 | `autoReleaseAt` 自动释放休眠 Worker 终端、`keep-open` 保持、release/abandon 语义、worktree 资源账本/清理、helper 清单 | 资源账本与实际进程/目录一致；清理不丢未合并改动；自动释放与 keep-open 测试 | 1.5d |
| P3-8 | 控制面 UI 补齐 | Gate 收件箱、Worker 实时输出/等待徽标、依赖 DAG 图、Run 归档/移除历史、移动端验收 | 每个新增交互有浏览器自检；桌面 1440/移动 390；真实 bridge E2E | 2d |

**T3 Code 蒸馏：**

| ID | 任务 | T3 来源 | Agent Office 形态 | 验收 | 估时 |
|---|---|---|---|---|---:|
| P3-4 | 移动审批与推送 | T3 移动 App、Needs you、Push/Live Activity、离线队列 | 移动端“需要你”收件箱：回答 gate、批准/拒绝命令、继续/停止任务、编辑排队消息；Web Push/本机通知；离线草稿队列 | 手机宽度完整审批/回答/追问流程；推送到达；离线排队恢复；浏览器自检 | 3d |
| P3-5 | 一键 Commit/Push/PR + PR 看护 | T3 Git 动作、PR 看护（CI/评论/冲突唤醒）、审阅评论、PR stacks（基础） | 验收后一键 commit/push/开 PR；开启看护后定时检查 CI/评论/冲突，变化时唤醒对应 Worker/协调者继续处理；不自动合并除非显式配置 | 用临时远端/模拟 GitHub 测试 commit/push/PR；模拟 CI 失败/新评论唤醒 Worker；冲突不乱合 | 3d |
| P3-6 | Durable Workflows + 触发 + 人工 Ask | T3 workflows：步骤检查点、人工 ask（选项/链接/必填理由）、定时/Webhook/PR 触发、重试策略、并发池、幂等 key、Needs you | 基于 Python 标准库的持久工作流定义（零构建）：agent/code step、ask、schedule/webhook/PR 触发、checkpoint/resume、并发池、幂等启动、工作流 store、UI 运行列表/问题收件箱 | 模拟重启后从 checkpoint 续跑；幂等 key 多次启动只建一个；定时/Webhook 触发；人工问题回答后继续；取消/超时 | 4d |
| P3-7 | Goals / 完成标准 | T3 `/goal <criteria>` 跨轮持续工作 | Run 可设完成标准（文本+校验命令/证据）；未满足时协调者继续迭代，满足后汇报；可 pause/resume/clear；与 AO verification 证据联动 | 未满足标准时自动继续到上限；满足后停止并给证据；pause/resume；防止无限循环 | 1.5d |

**P3 出口门禁**：Orca 全量编排能力检查表（见 §7）通过；T3 工作流/PR 看护/移动审批三条真实验证；S1–S9 3/3 轮；v1.73.0 发布。

**P3 结束时**：**与 Orca 一样好用**——Orca 的核心编排面（本地+远程+多 Run+群发+资源生命周期）我们已经对齐；同时在持久工作流、PR 看护、移动审批、跨 Provider 续作上有 T3 蒸馏的差异化优势。

---

## 6. P4 — 完整产品化与生态扩展（v1.80.0，2027-02-08 → 2027-03-05）

**目标**：把“与 Orca 一样好用”升级为完整、简单、小白可上手的生态型产品，补齐 T3 蒸馏的长尾高价值能力与 Orca 剩余扩展。

| ID | 任务 | 来源 | 范围 | 验收 | 估时 |
|---|---|---|---|---|---:|
| P4-1 | 外部 Agent MCP + 本机 Host CLI | T3 outside agents MCP + `t3 thread` CLI | MCP 编排端点（list/start/send/wait/read/stop），配对/OAuth 与 read/supervised/full scoped tokens；`ao thread start/send --wait/show/configure/list`；审计 | 外部 Claude/Codex 通过 MCP 启动并等待一个 Run；权限 scope 正确拒绝越权；CLI 脚本可用 | 3.5d |
| P4-2 | 内嵌预览/页面标注 + SnapShots | T3 built-in browser、preview tunnel、SnapShots | 任务详情内嵌预览与本地端口转发；截图/元素标注进消息；桌面窗口截图+辅助功能文本到草稿（macOS 先行） | 临时页面预览、端口转发、截图标注入任务；越界文件仍只读 | 3.5d |
| P4-3 | 多仓文件夹项目与完整 worktree 放置 | T3 multi-repo + Orca placement | 一个项目关联多个 Git 仓库；folder 项目、附着 worktree、`new-child/new-top-level` 等价语义、各仓库独立 diff/提交 | 两仓临时项目 E2E；worktree 基线/子级/附着测试 | 3d |
| P4-4 | 检查点/回溯 + 草稿/引用 | T3 SnapShots/Edit from here、Prompt stash、Cite | 关键轮次检查点；Edit from here 回退对话（可选回退 worktree 文件，仅无共享会话时）；草稿暂存/恢复、引用回复/Recall | 回退对话与文件测试；共享 worktree 时拒绝回退文件；浏览器自检 | 2.5d |
| P4-5 | 多机负载均衡/线程迁移/离线队列 | T3 多机负载、Continue on another machine | 多连接机器按偏好分配新 Run；线程带对话+未推送提交/未提交改动迁移；失败恢复与拒绝条件 | 本机模拟两台环境迁移 Run；未推送改动不丢；冲突拒绝 | 3d |
| P4-6 | 其余 Agent/自动化 | Orca 多 Agent/setup/automation + T3 providers | 更多已安装 Agent 适配器（有则探测，不硬造）、完整 setup/automation hooks、模型目录与自定义模型、更多 Orca 扩展（bots 视需要） | 检测/启动/模型选择测试；不安装不虚构 | 2d |
| P4-7 | 性能/可访问性/诊断/打磨 | T3 性能与诊断、AO 品牌 | 关键界面性能预算、键盘/读屏可访问性、诊断导出、i18n 文案统一、安装/升级/文档与新手引导 | 性能/可访问性检查、全量门禁、新手路径真实走测 | 2.5d |

**P4 出口门禁**：全部 P4 功能验收；全量 Python/浏览器/S1–S9 3/3 轮；至少 3 条真实复合任务（编码、审阅回流、PR 看护/移动审批）端到端通过；v1.80.0 发布。

---

## 7. “与 Orca 一样好用”的判定清单

### 7.1 核心（P2 结束必须全过 → 单机日常可对标 Orca）

- [x] 默认 Worker 回调真实可用，Worker 能提问并收到回答继续。（v1.71.0）
- [x] 决策门可从协调者 CLI 和会话页创建/查看/解决，阻塞与恢复语义正确。（v1.71.0，work.html gate 卡片）
- [x] 协调者多轮有上下文，重启/超时/多 Worker 并发事件不丢，同一请求重放不重复执行。（v1.70–v1.71.0）
- [x] 能对运行中 Worker 追问/打断，对已结束 Worker 续作；能读 Worker 实时/历史输出并识别等待人类输入。（v1.71.4 CLI/后端 + v1.72.0 队列/Steer、等待审批/回答徽标、keep-open 续作）
- [x] 失败有重试链、3 次熔断、结构化失败阶段；停止有证明，不谎报停止。（v1.71.0）
- [x] 任务/运行 CLI 能力齐全（ready/brief、task-update result/note、run 历史）；并行批量启动与服务端并发上限生效；可选模型/effort 与 setup/放置。（v1.72.0：P2-2 + P2-3a/b）
- [x] 权限模式、diff 行内评论回流、跨 Provider 续作、子 Agent 子线程可用。（v1.72.0：P2-5/P2-6/P2-7/P2-8，真实复合任务验证）
- [x] **入口正确**：用户从任务板/会话入口打开的 `work.html` 就是 Orca 式会话工作区，旧看板仅归档在 `board.html`，并有自动化测试锁定。（v1.71.5 修复，v1.72.0 真实入口截图核对通过）

### 7.2 全量（P3 结束必须全过 → 与 Orca 核心编排一样好用）

- [ ] 远程/配对主机放置与中继可用，授权边界明确。
- [ ] 多 Run、群发、线程/未读邮箱可用。
- [ ] 资源自动释放/keep-open/release/abandon 与 worktree 清理账本一致。
- [ ] 移动审批与推送、持久工作流（触发/人工 ask/checkpoint）、PR 看护、Goals 完成标准可用。

---

## 8. 整体执行规则（每个阶段都适用）

1. **顺序**：P1 全部过门禁才发 v1.71.0；P2/P3 同理。阶段内先做阻断生产力的任务；不跳阶段宣称完成。
2. **任务流转**：每个任务先在 `docs/OPEN_WORK.md` 建卡（含范围、非目标、验收、测试）；我的协调者负责拆任务派给本机 Codex Worker，我负责验收、写关键测试、修集成问题。
3. **证据文化**：单测 + bridge 集成 + 浏览器自检 + 真实本机 Agent 运行四层；没有真实运行证据的功能不标“已完成”。
4. **质量门**：每次发版 `ROUNDS=3 bash scripts/release-gate.sh` 全绿；真实 task 在 `~/agent-office-demo*` 或临时仓库跑通；同步本机两处安装并重启健康检查。
5. **安全**：密钥只存在 `~/.agent-office/providers.json`（0600）；测试只用临时 state；真实 `~/.agent-office` 不因测试被修改；公开文档/截图/仓库不带真实 Agent 名、任务内容、端点、密钥。
6. **衡量生产力**（每阶段记录）：
   - 明确任务无人值守成功率（目标：P1 ≥70% 小任务，P2 ≥85%，P3 ≥90%）；
   - 平均人工介入次数/任务（目标 P3 ≤1）；
   - 需要答复/审批的等待时间（移动审批后目标 <5 分钟）；
   - Worker 卡住/等人被发现的延迟（目标 <30 秒）；
   - 重复动作/丢事件/谎报停止事故数 = 0；
   - 从“下目标”到“有可审阅结果”的时间（P2 起对比 Orca 同任务）。
7. **风险与应对**：
   - Worker 沙箱放开回调带来的越界风险 → 用 seatbelt/沙箱仅允许 worktree + 桥接回环端口，配路径门禁与越界测试；
   - 一次性 Agent 进程无持久会话 → P1-3 先做会话 resume/线程摘要文件，P2-5 做 portable handoff；
   - 远程/移动的安全暴露 → scoped token + 设备审批 + 默认关闭 + 文档明确；
   - 范围膨胀 → T3 低优先级项（语音、完整 issue 平台、OAuth 云生态）不进 P1–P3，留 P4 或不做；
   - transcript/日志泄露 token → 对 coordinator/dispatch token 递归脱敏（v1.71.3 已做），新增日志接口必须过同样的脱敏测试。
8. **入口即交付（新增，2026-12-15）**：UI 变更必须落到用户真实入口 `work.html`；旧 `board.html` 只作兼容，不得成为新建/默认路径；新页面须先替换/重定向主入口并更新导航、serve 白名单、检查/同步/Pages 列表与 selftest，否则不能算完成。
9. **UI 证据硬性要求（新增）**：每个 UI 任务提交真实入口桌面截图 + 移动截图（真实运行数据），并与 Orca/参考截图并排核对；自动化测试必须锁定入口结构（例如 `work.html` 有 `sess-shell`、无旧 `work-columns`）和关键交互；没有这些证据只能写“进行中”。
10. **不许自说“一样”**：没有并排截图和功能清单逐项对照前，禁止在汇报、CHANGELOG、ACCEPTANCE 中写“对齐/一样/完成”；只能写实际做了哪些、证据在哪、还差哪些。
11. **先改计划再改代码**：任何方向调整或计划缺口先修订本文件（含版本映射和未完成项），再开工；每版必须能对应到任务 ID。

### 8.1 项目开发规则（用户 2026-12-16 要求，强制）

> 适用范围：Agent Office 所有后续开发、重构、测试与发布。完整适配版见 [`docs/DEVELOPMENT_RULES.md`](DEVELOPMENT_RULES.md)。以下是用户要求的规则原文模板与本项目落地口径：

> **2026-12-16 更新**：用户更新任务纪律模板；当前已按 v1.74.0 实际技术栈落地（K1/K2/K3 已确认并完成迁移），完整条款见 [`docs/DEVELOPMENT_RULES.md`](DEVELOPMENT_RULES.md)，以下为执行摘要。

**项目概述**
- Agent Office 是本地优先的多 Agent 编排工作台，协调者调度 Claude Code / Codex 等 Worker 在隔离 worktree 中完成真实任务并支持审批、队列、重试/领回、Portable Handoff、审阅与合入。
- 当前真实栈：**前端 React 18 + TypeScript (strict) + Vite 6 + pnpm + Zustand（`web/`，`src/{api,store,components,utils,styles}`，Vitest 同目录 `*.test.tsx`，`web/tests/e2e`）；后端 Python 3.9 标准库**（`bridge.py`/`orchestration.py`/`session_host.py`/`runner.py`/`code_workspace.py`/`agent_sessions.py`/`project_config.py`/`serve.py` 等）。旧 `work.html`、`workbench.html`、`index.html` 等保留兼容/回退，不删除；`/` 默认新 React 工作台。

**开发环境**
- 包管理器：前端只用 **pnpm**（`web/package.json` 固定 `pnpm@12.21.0`，提交 `pnpm-lock.yaml`）；Python 无 pip 依赖。
- 命令：启动 `./start.sh` 或 `python3 bridge.py --port 8787` + `python3 serve.py 5173`；前端 `cd web && pnpm dev` / `pnpm build` / `pnpm typecheck` / `pnpm lint` / `pnpm format:check` / `pnpm test` / `pnpm test:e2e`；Web 全量门禁 `bash scripts/check-web.sh`（含 6 套真实 bridge E2E）；后端 `python3 -m unittest discover -s tests`、`bash scripts/check.sh`；发布 `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh`（S1–S9 3/3）；部署 `cd web && pnpm build` 后 `scripts/sync-local.sh <AgentOffice.app/Contents/Resources/app>` 并重启服务。
- 环境变量/密钥：`web/.env.local` 不提交；密钥只放 `~/.agent-office/providers.json`（0600）或环境注入；`BRIDGE_STATE_DIR`（测试临时 state）、`AGENT_OFFICE_BRIDGE_URL`、`AGENT_OFFICE_SESSION_TOKEN`/页面注入 token、`AGENT_OFFICE_DEV=1`、`CHROME_BIN`、`AGENT_OFFICE_SESSION_HOST_DIR`、`AGENT_OFFICE_SESSION_STOP_GRACE`、`AO_SESSION_HOST_IDLE_EXIT`、`AO_SKIP_WEB_BUILD=1`；禁止硬编码/打印/提交密钥。

**代码规范**
- 风格：**ESLint + Prettier**，**2 空格缩进、单引号、分号**；TypeScript strict；**接口优先 `interface`，`type` 次之**；Python PEP 8（4 空格，Python 3.9 语法）。
- 架构：**函数组件** + 单一 **Zustand store**（`web/src/store/workspaceStore.ts`）+ 工具函数放 `web/src/utils/`；API 统一走 `web/src/api/client.ts`；组件按领域分目录并自带 CSS/测试，只用 `tokens.css` 变量；弹窗用共享 `Modal`；**禁止往 `work.html` 堆内联补丁脚本或新增 `window.fetch` 包装**；后端按领域拆模块，不在 `bridge.py` 堆无关逻辑。
- 命名：组件 **PascalCase**、函数/变量 **camelCase**、常量 **UPPER_SNAKE_CASE**；接口/类型 PascalCase；测试 `*.test.ts(x)`；Python 模块 snake_case、类 PascalCase、函数/变量 snake_case、常量 UPPER_SNAKE_CASE。

**工作流程**
- 分支：**`feature/xxx` → `dev` → `main`**；`main` 只接受 `dev` 发布合并并打 tag；提交 **Conventional Commits**（如 `feat: 登录页`、`fix: …`、`docs: …`、`test: …`、`perf: …`）；不直接向 `main` 提交功能代码。
- 测试：**单元测试必须覆盖**新增/修复逻辑（解析器、状态机、安全/路径/持久化/并发/恢复、组件交互与错误分支）；**集成测试**用真实 bridge/浏览器（`pnpm test:e2e` + `scripts/check-web.sh` 真实 E2E 套件）；发布前 S1–S9 `ROUNDS=3` 全绿；不以单测代替真实运行证据；部分完成/未验证如实标注。
- 安全：**禁止硬编码密钥，敏感信息用环境变量**或 0600 本机密钥文件；日志/transcript/错误递归脱敏 `[redacted]`；测试只用临时 `BRIDGE_STATE_DIR`/临时仓库/临时端口，不碰真实 `~/.agent-office`；远程/配对访问 scoped、可撤销、默认 loopback、有权限测试；不删除用户文件/未合并改动。

**边界与沟通**
- **禁止（未获授权）**：重构未授权代码、升级主版本（产品主版本或框架/运行时主版本）、删除文件（入口页/旧兼容/旧测试/文档/用户数据）、改技术栈/破坏性数据格式/入口·权限·安全边界/分支发布流程/大范围重构等关键变更。
- **沟通**：中文回复；复杂任务**先出计划**（目标/范围/非目标/分工文件边界/步骤/验收/风险）；**关键变更确认**；问题带解决方案；技术测试/验证由开发者完成，不丢给用户；部分完成如实标注并写清可用范围与剩余缺口。
- 并行 Codex 分包：worker 仅改自己的文件、不 commit/push；主线程独立审查、复跑测试、修集成问题并汇报。

**执行检查清单**：改动范围/不删文件/不升级主版本 → 风格与架构/命名 → 单测 + 真实 E2E → 无密钥/临时 state/脱敏 → 计划与关键确认 → 分支/Conventional Commits → 证据真实可复验。详见 `docs/DEVELOPMENT_RULES.md`。

---

## 9. 明确的时间答案

| 时间 | 版本 | 状态 | 可以做什么 | 还不能做什么 |
|---|---|---|---|---|
| 2026-12-24 | v1.71.0 | **可用起点** | 明确小任务交给协调者，有提问/审批/恢复/熔断，不丢事件 | 无中途打断/实时观察/审阅回流/模型切换/远程/移动；不算完整生产力 |
| **2027-01-12** | **v1.72.0** | **上生产力 + 单机日常与 Orca 一样好用** | 本地日常编码：协调者+多 Worker、追问/打断、权限审批、模型切换、diff 行内评论、失败恢复、PLAN/并行 | 远程多机、移动审批、工作流、PR 看护、多 Run |
| 2027-02-05 | v1.73.0 | **核心编排全量对齐 Orca + T3 差异化** | 远程/SSH/Tailscale、配对、移动审批推送、持久工作流、PR 看护、Goals、多 Run/群发 | 外部 MCP、内嵌浏览器/截图、多仓/检查点/多机迁移 |
| 2027-03-05 | v1.80.0 | **完整产品化** | 外部 Agent MCP/CLI、浏览器/截图、多仓、回退/草稿、多机迁移、多 Agent/扩展与打磨 | 持续迭代与社区反馈 |

**一句话**：**P1 结束（12/24）开始敢用；P2 结束（1/12）真正上生产力，单机日常可以与 Orca 一样好用；P3 结束（2/5）核心能力全面对齐 Orca 并叠加 T3 蒸馏优势；P4 结束（3/5）完成产品化。**

**实际节奏（2026-12-15）**：P1 已于 12/15 提前完成（v1.71.0）；12/15 当天发布 v1.71.1–v1.71.5 为 P2 前置/进度增量；12/15 晚完成 P2 全部功能任务（P2-2～P2-8）并通过真实复合任务、入口截图核对、449 项 Python 测试、45 浏览器页与 S1–S9 3/3 轮门禁，发布 v1.72.0（原计划 2027-01-12，提前完成）。下一步按本计划进入 P3（全量对齐 + T3 差异化），再进入 P4。

## 10. 参考来源

- Orca 本机 1.4.299：`/Applications/Orca.app` 的 `orca skills get orchestration`（含 7 个 reference）与 `orca orchestration <cmd> --help`；差距矩阵 `docs/ORCA_ORCHESTRATION_GAP.md`。
- T3 Code GitHub：https://github.com/pingdotgg/t3code （README、`docs/user/composer.md`、`subagents.md`、`workflows.md`、`source-control.md`、`diffs.md`、`permission-modes.md`、`portable-handoffs.md`、`remote-access.md`、`outside-agents.md`、`snap-shot.md`、`cli.md`、`mobile-notifications.md`）。
