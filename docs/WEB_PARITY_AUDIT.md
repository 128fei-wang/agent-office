# Web Parity 审计：旧工作台 → React 工作区

> 审计日期：2026-12-16（Wave 2 与 Wave 3 合入后更新；严格区分“已验证/未验证”）
> 基线：旧入口 `work.html`、`src/session.js`、`bridge.py`；新入口 `web/src/App.tsx` 及各组件目录（试验入口 `/workspace/`，旧 `work.html` 仍为默认入口）。
> 判定口径：`已实现` 表示 React 生产代码与确定性测试均已覆盖；`部分` 表示只迁移了部分行为或仅有组件/模拟层证据；`缺失` 表示旧功能没有可用入口；`已验证` 仅指真实 bridge/真实浏览器 E2E 实际断言通过的部分。公开文档不记录真实运行状态、个人路径或私有任务数据。

## 1. 用户可见功能 Parity 矩阵

| 模块 | 旧 `work.html` / `src/session.js` 行为 | React 对应与证据 | 状态 | 缺口 / 风险 |
|---|---|---|---|---|
| 顶部栏与导航 | 会话标题/状态、邮箱入口与未读徽标、远程主机入口、刷新、Workbench 链接、暂停/恢复调度、移动端侧栏切换 | `web/src/components/shell/WorkspaceHeader.tsx`、`StatusBar.tsx`；`WorkspaceHeader.test.tsx`（12 项）；真实 bridge E2E 打开邮箱/主机/审查入口 | 部分 · 已验证 | 已有邮箱（未读徽标，数据来自 `refreshUnread` 轮询 `GET /mailbox`）、主机、审查、刷新、新建运行、Workbench 链接（根相对 `/workbench.html`）、暂停/继续调度（`POST /pause`、`/start`）；缺旧版会话 tab 与邮箱未读的即时推送（当前最多 1.5 秒轮询刷新）；刷新/新建仍用字符字形，新按钮为内联 SVG。 |
| 侧栏多 Run | 搜索、当前 Run 条（含未读与切换错误重试）、按项目分组的 Run 列表、版本信息 | `web/src/components/sidebar/WorkspaceSidebar.tsx`、`sidebar.css`；`WorkspaceSidebar.test.tsx`（9 项） | 部分 | 搜索与选中已实现；`store.selectRun` 先 `api.useRun` 成功再切换（失败保留当前 Run 并显示错误），邮箱弹窗已绑定后传 `alreadyBound=true` 不再重复 POST `/use`；`createRun` 绑定当前 Run；移动抽屉已补焦点进入/循环/Escape/归还。缺当前 bridge Run 条、按 workspace 分组、Run 未读徽标、版本信息。 |
| 新建运行 | 目标、项目、协调者/Worker、Provider/模型/Effort、主机放置、Worker 命令、权限、并发、测试命令、允许路径 | `web/src/components/newrun/NewRunModal.tsx`（已迁入 `Modal`）；`NewRunModal.test.tsx`（16 项）；真实 bridge E2E 通过 UI 创建运行（201） | 部分 · 已验证创建 | 已有目标/项目/Agent/命令/权限/并发/测试/路径/路由；权限选项按 Worker 的 `capabilities.permissionModes` 禁用/说明/安全回退，`[]` 阻止创建，协调者差异提示，服务端 409/400 映射中文并保留表单；缺主机与环境选择、项目目录选择器；真实 bridge 的 409 权限拒绝未做浏览器回归。 |
| 权限模式 | `supervised`、`auto-edits`、`auto`、`full`，含说明与高阶权限提示 | `NewRunModal.tsx`、`web/src/utils/format.ts`、`WorkspaceHeader.tsx`；`NewRunModal.test.tsx`、`WorkspaceHeader.test.tsx` | 部分 · 已验证创建表单 | 表单选择、状态 pill、payload 与能力约束单测通过；真实 bridge 正常创建已验证；真实 409 权限拒绝与运行时行为尚未浏览器回归。 |
| 会话流 / 协调者过程 | 消息、任务、Gate、Worker 卡片、协调者日志与工具输出；旧版 Markdown/代码块渲染 | `web/src/components/stream/SessionStream.tsx`、`stream.css`；`SessionStream.test.tsx`（7 项）、`SessionStream.wave2.test.tsx`（5 项） | 部分 | 统一会话流、最近 80 条事件、工具输出折叠与错误重试；真实 bridge 验证了消息、协调者回应与 Gate 已解决状态。旧版 Markdown 渲染仍退化为纯文本。 |
| 工具调用与 Worker 展示 | Worker 日志、工具事件、等待人类提示、权限/模型/分支/diff 摘要、cascade stopped 标记 | `SessionStream.tsx`、`stream.css`；`SessionStream.test.tsx`、`SessionStream.wave2.test.tsx` | 部分 | Worker/子 Worker 合并、等待徽标、事件/日志、“重试 / 换模型…”入口已覆盖；旧版熔断、失败阶段、stop proof 在 Worker 卡片上的完整展示仍只有部分字段（子线程面板已补停止证明）。 |
| Gate / ask / approve / push | 提问、审批、push Gate；push 二次确认且不自动执行 git push；已解决记录 | `web/src/components/gates/GateCard.tsx`、`gates.css`；`GateCard.test.tsx`（7 项）、`PushConfirm.test.tsx`（3 项）；真实 bridge E2E 批准 approval gate | 部分 · 已验证审批 | 真实 bridge 已验证 approval gate 由 UI 批准并变为 resolved；选项/自定义回答/Enter/错误重试/push 二次确认均有单测；push 二次确认出现时焦点移到确认区、取消后归还原触发按钮；真实 git remote push 与并发审批状态未在 React 端做浏览器回归。 |
| 子线程 / 嵌套 Worker | 子线程时间线、谱系、有效权限继承、追问队列/立即/打断、停止子线程与停止证明 | `web/src/components/threads/ChildThreadPanel.tsx`、`threads.css`；`ChildThreadPanel.test.tsx`（9 项） | 部分 · 已验证 UI/模拟 | 时间线、谱系、权限、追问投递已实现并防重复；新增“停止此子线程”二次确认、调用 `api.stopDispatch`、成功/`stopProof` 展示与失败/502 如实告警、级联停止信息；真实 bridge 上停止真实运行中子进程的浏览器 E2E 尚未覆盖（W12 用真实浏览器 + 确定性 mock API 验证）。 |
| 队列面板 | 队列筛选（目标/状态/优先级/线程/仅未读）、排队序号、编辑、撤回、立即发送、错误与忙碌状态 | `web/src/components/queue/QueuePanel.tsx`、`queue.css`、`QueuePanel.test.tsx`（6 项）；`real-bridge-writes.mjs` | 部分 · 已验证写入 | 真实 bridge 写入 E2E 已验证：编辑 `PATCH /queue/<id>` 200 后 bridge 文本与 UI 同步、立即发送 `POST send-now` 202 后 delivered、二次确认取消 `DELETE` 200 后 cancelled；真实 E2E 另验证展示与筛选控件未被裁切；移动端首次挂载（`innerWidth<=640`）默认折叠队列。 |
| Stop / Steer / Queue / Immediate / Interrupt | 统一 Composer 选目标、投递方式、优先级、线程/父消息、显式路由、群发与逐目标回执 | `web/src/components/composer/Composer.tsx`；`Composer.test.tsx`（11 项） | 部分 · 已验证优先级请求 | 已覆盖目标、queue/immediate/interrupt、优先级（low/normal/high/urgent 透传 payload）、Provider/模型/Effort 覆盖、Ctrl/Cmd+Enter、错误重试；缺线程/父消息预填、显式 agent/worktree 路由、群发与逐目标回执。 |
| 重试 / 换模型 / Handoff | 为失败 Worker 打开重试弹窗，指定 Provider/模型/Effort/主机与补充指令，创建 Portable Handoff | `web/src/components/retry/RetryDialog.tsx`（已迁入 `Modal`）、`SessionStream.tsx`；`RetryDialog.test.tsx`、`SessionStream.wave2.test.tsx`；`real-bridge-writes.mjs` | 部分 · 已验证重试写入 | 真实 bridge E2E：内置形态假 codex 首次非零退出形成失败 Worker，UI 打开 `RetryDialog` 提交 `newInstruction` 与 `model=gpt-5.1`，`POST /retry` 201，新 dispatch 具不同 id、`retryOf`、`handoffId`、`newInstruction` 生效，UI 刷新显示新 Worker；缺旧版“主机”维度与交接摘要详情。 |
| 历史回读与检索 | 有界预览、全文检索、字符偏移、命中高亮、加载更多、跳回会话位置、handoff 预算 | `web/src/components/history/HistoryModal.tsx`（已迁入 `Modal`）、`HistoryModal.test.tsx`（7 项）；`real-bridge.mjs` 加载 `/history` | 部分 · 已验证读取 | 有界预览、handoff 摘要/预算/展开、全文检索、cursor/nextCursor 加载更多、按 offset 回读片段、空/错误态已实现；真实 bridge 已验证弹窗加载成功并截图；旧版“跳回会话位置”未迁移；后端 history 行未返回时间时显示“时间未返回”。 |
| Inspector：文件树与预览 | 多 Worker 切换、懒加载目录、文本预览、二进制/截断提示、刷新 | `web/src/components/inspector/Inspector.tsx`、`FileBrowser.tsx`；`Inspector.test.tsx`（11 项）；真实 bridge E2E | 部分 · 已验证读取 | 真实 bridge E2E 读取真实 worktree `real-e2e.txt` 并显示内容，刷新后仍可读取；文件树、过期响应保护、重试、二进制/截断单测通过；大文件性能未实测。 |
| Inspector：Changes / Commits | 本轮/未提交/分支/Commits 范围、提交列表、commit diff、隐藏空白、diff 渲染与查找 | `ChangesPane.tsx`、`review/DiffViewer.tsx`；`Inspector.test.tsx`、`DiffViewer.test.tsx`（3 项）；真实 bridge E2E | 部分 · 已验证本轮 diff | 真实 bridge E2E 在 Changes 读到真实新增文件与 turn diff（+1 −0）；范围切换、commits、隐藏空白、折叠与错误重试已实现；缺旧版 diff 内查找；超长 diff 移动端性能未实测。 |
| 审阅评论 | 选中行/范围评论、指定发送目标与投递模式、评论投递/回复回执、失败保留草稿并复用幂等键 | `ChangesPane.tsx`、`ReviewComments.tsx`、`reviewStatus.ts`；`Inspector.test.tsx`、`ReviewComments.test.tsx` | 部分 | 行选择、评论提交、投递/回复回执、失败重试已实现；评论固定投递给当前 Worker `immediate`，缺旧版目标与投递方式选择；真实 bridge 评论回执未在 React 端做浏览器回归。 |
| Push 确认 | 单独确认弹窗，取消不发请求；必须 `confirm: true`；409 明确失败；展示 `pushConfirmedAt` | `web/src/components/review/PushConfirm.tsx`（已迁入 `Modal`）；`PushConfirm.test.tsx`（3 项） | 部分 | 统一 Modal 后具备 portal、焦点陷阱、Escape、焦点归还；单测覆盖确认/防重复/409；真实 git remote 与 bridge 推送未验证。 |
| 邮箱 / 线程 / 优先级 / 未读 / 多 Run | 每 Run 独立消息、线程汇总、优先级、总未读/筛选未读、单条/整线程/全部已读、刷新、Run 切换同步 bridge | `web/src/components/mailbox/MailboxModal.tsx`（已迁入 `Modal`）、`mailboxModel.ts`；`MailboxModal.test.tsx`（13 项）；`real-bridge.mjs` 与 `real-bridge-writes.mjs` | 部分 · 已验证读写 | 真实 bridge 写入 E2E：单条 `POST mark-read` 200 后 `read:true`、未读数下降并更新 UI；全部已读 selector `all` 200 后未读归零、按钮禁用；多 Run 点击触发真实 `POST /use` 200 且 `GET /runs/current` 与主界面同步切换并可切回；弹窗已绑定后 store 不再重复 POST `/use`。旧版“回复”预填 Composer（线程/父消息）未迁移。 |
| 远程主机 / 配对 / 设备 / Setup / 放置 | 主机列表、配对服务配置、一次性配对码、设备审批/撤销、项目 Setup、按任务或 2–4 任务派发到主机 | `web/src/components/remote/**`（已迁入 `Modal`）；`RemoteHostsModal.test.tsx`（16 项）；`real-bridge.mjs` 与 `real-bridge-writes.mjs` | 部分 · 已验证读写 | 真实 bridge 写入 E2E：UI 保存 `POST /remote/config` 200 并由 GET 确认持久化；UI 生成配对码并验证载荷/倒计时；真实 `claim` 构造 pending 设备后经 UI 完成批准、撤销、拒绝并校验 `POST /remote/devices/<id>/approve|revoke|reject` 与状态刷新；项目 Setup UI 打开校验 `GET /projects/<id>/setups` 200 空态，经真实 API 写入 Setup 后 UI 刷新显示命令/mode/启用状态。限制：未等待 60 秒验证配对码过期清除；Setup UI 仍只读（写入为真实 API 前置条件）；Worker 放置页只读能力展示，不提供派发；共享 client 无 Setup 写接口，未伪造功能。 |
| Provider / 模型路由 | 新建 Run 的协调者与 Worker 独立 Provider/模型/Effort、Composer 单次覆盖、运行默认路由展示 | `NewRunModal.tsx`、`Composer.tsx`、`WorkspaceHeader.tsx`；相关测试 | 部分 | 新建与单次覆盖已实现并校验空值；真实 Retry E2E 验证 model 切换为新 dispatch 生效；缺旧版 Provider 能力提示、真实 409 路由越权回归、host 维度路由。 |
| 任务列表 / DAG / 看板 | `work.html` 展示任务卡、状态、依赖 ID、规格与结果；独立 `board.html` 为旧看板入口 | `SessionStream.tsx` 的 `TaskCard`；`SessionStream.test.tsx` | 部分 | 任务卡与长规格折叠已实现；缺依赖 DAG 图、看板入口、任务归档/筛选与跨任务交互；`board.html` 兼容性未纳入 React。 |
| Stop / 暂停调度 | 顶部“暂停调度/继续”按钮；子线程停止按钮与停止证明 | `WorkspaceHeader.tsx`、`workspaceStore.ts`、`ChildThreadPanel.tsx`；`WorkspaceHeader.test.tsx`、`workspaceStore.test.ts`、`ChildThreadPanel.test.tsx` | 部分 · 已验证 UI/模拟 | 顶栏按 `status==='paused' || auto===false` 显示“暂停调度/继续调度”，调用真实 `/pause`·`/start` 的客户端方法并在 store 中更新与刷新，失败保留状态并报错；子线程停止见上；真实 bridge 的暂停/恢复与停止真实进程尚未纳入浏览器 E2E。 |
| 远程访问与移动端 | 移动侧栏与 Inspector 抽屉、移动审批/通知 | `workspaceStore.ts`、`sidebar.css`、`global.css`、`WorkspaceHeader.tsx`；`run.mjs` 与真实 bridge E2E（390px Inspector 抽屉） | 部分 · 已验证 390px 抽屉 | 侧栏与 Inspector 均有移动抽屉（遮罩、关闭按钮、Escape）；真实 bridge E2E 在 390px 打开/关闭 Inspector 并验证不超视口；移动端主要控件提升至 40px 命中区（非全部 44px）；移动审批/推送/离线队列仍缺失。 |
| Workbench / 兼容入口 | 旧顶栏 `Workbench` 链接及兼容页面 | `WorkspaceHeader.tsx`（根相对 `/workbench.html`）；`workbench.html` 仍存在 | 部分 | React 顶栏已有 Workbench 入口并在新标签页外的同页跳转到旧 Workbench；新旧页面间无 SPA 路由/状态互通。 |

## 2. 邮箱协议核对结论

- **读取邮箱**：`GET /orchestration/runs/<id>/mailbox` 支持 `threadId`、`unread=1`、`priority`；`priority` 实际取值为 `low`、`normal`、`high`、`urgent`。响应字段为 `messages`、`threads`、`count`、`unreadCount`、`filteredUnreadCount`、`filters` 与 `ok`。
- **未读语义**：`list_mailbox` 的 `unreadCount` 是当前 Run 全部队列未读，`filteredUnreadCount` 是当前筛选结果未读；消息行同时返回 `read` 与 `unread`。React UI 使用真实字段，筛选只向 API 传非空参数，并通过递增请求序号忽略乱序响应。
- **已读写入**：`POST /orchestration/runs/<id>/mark-read` 只接受三选一 selector：`{ messageId }`、`{ threadId }` 或 `{ all: true }`；同时传多个 selector 返回 `bad_read_selector`。实现严格只发一个字段。
- **当前 bridge Run**：`POST /orchestration/runs/<id>/use` 持久化当前浏览器会话绑定，`GET /orchestration/runs/current` 读取该绑定；无绑定时返回 `no_current_run`。邮箱弹窗切换成功后才调用 `onSelectRun(runId)`；App 以 `selectRun(runId, true)` 告知已绑定，避免第二次 POST `/use`。
- **状态边界**：顶栏未读徽标由 store `refreshUnread()` 轮询 `GET /mailbox` 更新，失败静默保留旧值且不污染全局错误；标记已读后徽标最迟在下一轮 1.5 秒轮询更新。
- **不做假功能**：旧版邮箱“回复”回填线程/父消息到 Composer 未迁移（Composer 尚未支持线程/父消息字段），因此未放置空按钮。

## 3. 设计系统 / 可访问性 / 响应式收口

### 已关闭（Wave 2/3）

- **统一 Modal 基础组件**：`web/src/components/modal/Modal.tsx` 提供 portal、`aria-modal`、`aria-labelledby`/`label`、`initialFocusRef`、Tab 焦点陷阱、栈式 Escape（仅最上层）、`busy` 时禁止关闭、遮罩语义、body 滚动锁引用计数、焦点归还；`Modal.test.tsx` 13 项。已迁移 `NewRunModal`、`RemoteHostsModal`、`MailboxModal`、`HistoryModal`、`RetryDialog`、`PushConfirm`；`GateCard` 二次确认焦点移动/归还，新增 1 项测试（共 7 项）。
- **移动端 Inspector**：≤920px 提供右滑抽屉（遮罩、关闭按钮、Escape、不超视口），顶栏新增“审查”入口；真实 bridge E2E 在 390px 打开/关闭验证。
- **侧栏移动抽屉**：打开聚焦关闭按钮、Tab 限制在抽屉内、Escape 关闭、关闭后焦点归还。
- **队列面板裁切**：`queue.css` 改为 `flex: 0 0 auto`；真实 E2E 断言筛选控件高度 ≥24px 并截图确认。小屏首次加载默认折叠队列与路由覆盖、隐藏刷新按钮。
- **触控目标（本目录范围）**：≤640px 顶栏按钮 40px、Composer 目标/优先级/模式/发送、侧栏关闭/清除、子线程操作与迁移后的弹窗主要控件提升至约 40px；390px 无横向溢出。
- **图标**：新增邮箱/主机/审查/Workbench/暂停按钮使用内联 SVG；刷新/新建/侧栏仍用字符字形。

### 仍待处理（按优先级）

| 优先级 | 位置 | 问题 | 建议 |
|---|---|---|---|
| P1 | `web/src/components/stream/SessionStream.tsx` | 旧版 Markdown/代码块仍退化为纯文本（当前仅一处加载文案） | 评估安全 Markdown 渲染（禁止 dangerouslySetInnerHTML 直出）并补回归 |
| P1 | `inspector/inspector.css`、`review/review.css`、`shell/shell.css` 等 | 仍有部分点击目标在移动端小于 44px（Inspector tab/树行、部分 40px 按钮、弹窗次要控件）；Inspector 树/移动抽屉长内容未覆盖真实 390px 交互 | 统一最小 44px 命中区；长 ID/长分支 fixture 做 390px 截图回归 |
| P1 | `web/src/components/stream/SessionStream.tsx`、`ChildThreadPanel.tsx` | Worker 卡片上的旧版熔断/失败阶段/停止证明细节展示不完整（子线程面板已展示停止 proof） | 统一 stopProof/失败阶段展示组件并复用 |
| P2 | `web/src/App.tsx` | 全局每 1.5 秒 `refreshAll` + `refreshUnread` 在弹窗打开时仍持续请求，且与主动刷新共享 loading | 弹窗打开时暂停/降频后台轮询；后续迁移 SSE/事件流 |
| P2 | `WorkspaceHeader.tsx`、`WorkspaceSidebar.tsx` | 刷新/新建/侧栏使用字符字形；窄屏顶栏图标较多，标题被压缩到“真实 Bri…” | 统一 SVG 图标；窄屏收纳次要操作到“更多”菜单 |
| P2 | `web/src/components/review/review.css`、`inspector/inspector.css`、`shell/shell.css` | 多处依赖 `white-space: nowrap` + 省略号 | 长 ID/长分支可展开或复制；390px fixture 回归 |
| P2 | 邮箱/组合功能 | 旧版“回复预填 Composer（线程/父消息）”、群发与逐目标回执、Composer 线程/父消息、显式 agent/worktree 路由未迁移 | 扩展共享契约与 Composer 字段后接入，仍不放空按钮 |
| P2 | 全局 | 未实现移动审批/推送/离线草稿队列、任务 DAG 图、暂停调度/停止子线程的真实 bridge 浏览器 E2E | 纳入 Step 4/后续波次 |

### 设计令牌核对

- 组件 CSS 未发现直接写死的十六进制/`rgb()`/`rgba()` 颜色；新 Modal、Remote、Queue、Mailbox、Header 徽标与触控规则均引用 `web/src/styles/tokens.css` 变量。
- 仍需在真实 390px 设备/安全区与软键盘场景复验弹窗滚动与固定底栏行为。

## 4. 测试与证据现状（Wave 3 合并后）

- **前端单元/组件测试**：`pnpm test` 共 21 个测试文件、174 项全部通过，包括 `Modal.test.tsx`（13）、`NewRunModal`（16）、`RemoteHostsModal`（16）、`MailboxModal`（13）、`HistoryModal`（7）、`RetryDialog`（4）、`PushConfirm`（3）、`GateCard`（7）、`WorkspaceHeader`（12）、`WorkspaceSidebar`（9）、`Composer`（11）、`ChildThreadPanel`（9）、`QueuePanel`（6）、`workspaceStore`（14）、`Inspector`（11）、`DiffViewer`（3）、`SessionStream`（7+5）、`StatusBar`（4）、`ReviewComments`（1）、`format`（3）。全部 mock api/store，不访问真实网络与真实 `~/.agent-office`。
- **静态与构建**：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build` 通过；`scripts/check-web.sh` 一键运行前述及三个浏览器脚本。
- **Mock 浏览器 E2E**：`web/tests/e2e/run.mjs` 覆盖 1440px 与 390px 无横向溢出、新建运行（含 Modal 迁移后 Escape/关闭按钮）、Inspector 文件/Diff/评论/Push。
- **真实 bridge E2E（读取/基础写）**：`web/tests/e2e/real-bridge.mjs`（复用 `real-bridge-harness.mjs`）临时 `bridge.py` + `serve.py /workspace/` + 假 Agent：真实新建运行 201、approval gate 批准 resolved、真实文件与 turn diff、POST `/messages` 入队与会话流、刷新持久化；另外打开并真实加载队列面板、邮箱弹窗（`GET /mailbox`）、主机弹窗（`GET /hosts`）、历史回读弹窗（`GET /history`）；390px 打开/关闭 Inspector 抽屉；无页面未捕获异常、无控制台错误。
- **真实 bridge 写入 E2E**：`web/tests/e2e/real-bridge-writes.mjs`（同一隔离模型；临时 HOME/空 providers/假 Agent，不触碰真实 `~/.agent-office`）：
  1. 队列：暂停调度后经 Composer 排队；编辑 `PATCH=200`、恢复后立即发送 `POST=202` 变 delivered 且协调者回应可见；另一条二次确认取消 `DELETE=200` 变 cancelled。
  2. Retry：假 codex 首次非零退出形成失败 Worker；UI `RetryDialog` 提交 `newInstruction` 与 `model=gpt-5.1`，`POST /retry=201`，新 dispatch 带 `retryOf`/`handoffId`/`newInstruction`/model 并显示。
  3. 邮箱与多 Run：单条已读 `mark-read=200` 后 `read:true`、未读下降；全部已读 selector `all` 后归零；多 Run 点击触发 `POST /use=200` + `GET /runs/current` 与主界面切换并可切回（修复重复绑定后每次切换一次 `/use`）。
  4. 远程：UI 保存 `POST /remote/config=200` 并 GET 确认；UI 生成配对码与倒计时；真实 claim 构造 pending 设备后 UI 批准/撤销/拒绝均 200；项目 Setup `GET=200` 空态与刷新列表显示（Setup 数据通过真实 API 预置）。
- **Python 回归**：`python3 -m unittest discover -s tests` 505 项通过、1 项跳过；其中 `tests/test_session_host.py` 16 项覆盖 session host 鉴权/权限、并发 ensure、读写/等待、幂等、SIGTERM→SIGKILL 停止证明、release 证明、daemon SIGKILL 后子进程继续运行与新 daemon 接管、daemon 宕机期间完成/超时、secret env 不落盘、PID 复用防护、日志截断、CLI；`bash scripts/check.sh` 通过。
- **后端 S2-1a 交付**：`session_host.py` + `docs/SESSION_HOST.md`（独立进程宿主，含 stop/release 证明与崩溃恢复）**尚未接入 `bridge.py`/orchestration/runner/PTY**，不计为现有编排已获得会话恢复。
- **未完成验证**：真实 bridge 的暂停/继续调度按钮、子线程停止真实进程、Push 真实 git remote、审阅评论投递、远程配对码 60 秒过期、Worker 放置派发、真实模型多轮 resume 尚未做浏览器/真实 E2E；旧 `work.html` 仍是默认入口，需在 parity 完成后切换并保留回退。
