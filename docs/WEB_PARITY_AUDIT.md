# Web Parity 审计：旧工作台 → React 工作区

> 审计日期：2026-12-16（Wave 2–7 合入后更新；严格区分“已验证/未验证”）
> 基线：旧入口 `work.html`、`src/session.js`、`bridge.py`；新入口 `web/src/App.tsx` 及各组件目录（`/` 与 `/index.html` 已默认提供构建后的 React 工作台；`/classic/`、`/work.html`、`/workbench.html` 保留旧应用回退，见 `docs/ENTRY_SWITCH.md`）。
> 判定口径：`已实现` 表示 React 生产代码与确定性测试均已覆盖；`部分` 表示只迁移了部分行为或仅有组件/模拟层证据；`缺失` 表示旧功能没有可用入口；`已验证` 仅指真实 bridge/真实浏览器 E2E 实际断言通过的部分。公开文档不记录真实运行状态、个人路径或私有任务数据。

## 1. 用户可见功能 Parity 矩阵

| 模块 | 旧 `work.html` / `src/session.js` 行为 | React 对应与证据 | 状态 | 缺口 / 风险 |
|---|---|---|---|---|
| 顶部栏与导航 | 会话标题/状态、邮箱入口与未读徽标、远程主机入口、刷新、Workbench 链接、暂停/恢复调度、移动端侧栏切换 | `web/src/components/shell/WorkspaceHeader.tsx`、`StatusBar.tsx`；`WorkspaceHeader.test.tsx`（12 项）；真实 bridge E2E 打开邮箱/主机/审查入口 | 部分 · 已验证 | 已有邮箱（未读徽标，数据来自 `refreshUnread` 轮询 `GET /mailbox`）、主机、审查、刷新、新建运行、Workbench 链接（根相对 `/workbench.html`）、暂停/继续调度（`POST /pause`、`/start`）；缺旧版会话 tab 与邮箱未读的即时推送（当前最多 1.5 秒轮询刷新）；刷新/新建仍用字符字形，新按钮为内联 SVG。 |
| 侧栏多 Run | 搜索、当前 Run 条（含未读与切换错误重试）、按项目分组的 Run 列表、版本信息 | `web/src/components/sidebar/WorkspaceSidebar.tsx`、`sidebar.css`；`WorkspaceSidebar.test.tsx`（16 项）、`workspaceStore.test.ts`；真实 bridge E2E | 部分 · 已验证 | 搜索与选中、按工作区（`workspaceName || workspaceId || 未分组`）分组可折叠、Run 未读徽标（>99 显示 99+）、当前 bridge Run 条（来自 store `currentBridgeRunId` 并持久化，切换/新建经 `useRun` 成功后更新）、版本信息（读取 `window.AGENT_OFFICE_VERSION`）；`selectRun` 先 `useRun` 成功再切换，邮箱弹窗已绑定后传 `alreadyBound=true` 不重复 POST `/use`；移动抽屉焦点管理保留。已通过 `api.listWorkspaces` 的 `workspaces` 解析真实工作区名称（App 传给 Sidebar）；缺真实 `workspaceName` 且无匹配 workspace 时回退 workspaceId/未分组；Run 未读依赖 1.5s 轮询，缺切换错误重试条。 |
| 新建运行 | 目标、项目、协调者/Worker、Provider/模型/Effort、主机放置、Worker 命令、权限、并发、测试命令、允许路径 | `web/src/components/newrun/NewRunModal.tsx`（已迁入 `Modal`）；`NewRunModal.test.tsx`（16 项）；真实 bridge E2E 通过 UI 创建运行（201） | 部分 · 已验证创建 | 已有目标/项目/Agent/命令/权限/并发/测试/路径/路由；权限选项按 Worker 的 `capabilities.permissionModes` 禁用/说明/安全回退，`[]` 阻止创建，协调者差异提示，服务端 409/400 映射中文并保留表单；缺主机与环境选择、项目目录选择器；真实 bridge 的 409 权限拒绝未做浏览器回归。 |
| 权限模式 | `supervised`、`auto-edits`、`auto`、`full`，含说明与高阶权限提示 | `NewRunModal.tsx`、`web/src/utils/format.ts`、`WorkspaceHeader.tsx`；`NewRunModal.test.tsx`、`WorkspaceHeader.test.tsx` | 部分 · 已验证创建表单 | 表单选择、状态 pill、payload 与能力约束单测通过；真实 bridge 正常创建已验证；真实 409 权限拒绝与运行时行为尚未浏览器回归。 |
| 会话流 / 协调者过程 | 消息、任务、Gate、Worker 卡片、协调者日志与工具输出；旧版 Markdown/代码块渲染 | `web/src/components/stream/SessionStream.tsx`、`MarkdownMessage.tsx`、`web/src/utils/markdown.ts`；`markdown.test.ts`（10 项）、`MarkdownMessage.test.tsx`、`SessionStream*.test.tsx`（7+5 项） | 部分 · 已验证（组件/浏览器 mock） | 统一会话流、最近 80 条事件、工具输出折叠与错误重试；真实 bridge 验证了消息、协调者回应与 Gate 已解决状态。安全 Markdown 渲染已实现：标题/段落/粗斜体/行内代码/围栏代码块+语言标签+复制/有序无序列表/引用/分隔线/仅 `http(s)`·`mailto` 链接，原始 HTML 文本化、无 `dangerouslySetInnerHTML`，390px 代码块内部横向滚动；日志/工具输出保持纯文本。不支持表格/图片/完整 CommonMark。 |
| 工具调用与 Worker 展示 | Worker 日志、工具事件、等待人类提示、权限/模型/分支/diff 摘要、cascade stopped 标记 | `SessionStream.tsx`、`stream.css`；`SessionStream.test.tsx`、`SessionStream.wave2.test.tsx` | 部分 | Worker/子 Worker 合并、等待徽标、事件/日志、“重试 / 换模型…”入口已覆盖；旧版熔断、失败阶段、stop proof 在 Worker 卡片上的完整展示仍只有部分字段（子线程面板已补停止证明）。 |
| Gate / ask / approve / push | 提问、审批、push Gate；push 二次确认且不自动执行 git push；已解决记录 | `web/src/components/gates/GateCard.tsx`、`gates.css`；`GateCard.test.tsx`（7 项）、`PushConfirm.test.tsx`（3 项）；真实 bridge E2E 批准 approval gate | 部分 · 已验证审批 | 真实 bridge 已验证 approval gate 由 UI 批准并变为 resolved；选项/自定义回答/Enter/错误重试/push 二次确认均有单测；push 二次确认出现时焦点移到确认区、取消后归还原触发按钮；真实 git remote push 与并发审批状态未在 React 端做浏览器回归。 |
| 子线程 / 嵌套 Worker | 子线程时间线、谱系、有效权限继承、追问队列/立即/打断、停止子线程与停止证明 | `web/src/components/threads/ChildThreadPanel.tsx`、`threads.css`；`ChildThreadPanel.test.tsx`（9 项） | 部分 · 已验证 UI/模拟 | 时间线、谱系、权限、追问投递已实现并防重复；新增“停止此子线程”二次确认、调用 `api.stopDispatch`、成功/`stopProof` 展示与失败/502 如实告警、级联停止信息；真实 bridge 上停止真实运行中子进程的浏览器 E2E 尚未覆盖（W12 用真实浏览器 + 确定性 mock API 验证）。 |
| 队列面板 | 队列筛选（目标/状态/优先级/线程/仅未读）、排队序号、编辑、撤回、立即发送、错误与忙碌状态 | `web/src/components/queue/QueuePanel.tsx`、`queue.css`、`QueuePanel.test.tsx`（6 项）；`real-bridge-writes.mjs` | 部分 · 已验证写入 | 真实 bridge 写入 E2E 已验证：编辑 `PATCH /queue/<id>` 200 后 bridge 文本与 UI 同步、立即发送 `POST send-now` 202 后 delivered、二次确认取消 `DELETE` 200 后 cancelled；真实 E2E 另验证展示与筛选控件未被裁切；移动端首次挂载（`innerWidth<=640`）默认折叠队列。 |
| Stop / Steer / Queue / Immediate / Interrupt | 统一 Composer 选目标、投递方式、优先级、线程/父消息、显式路由、群发与逐目标回执 | `Composer.tsx`、`contracts.ts`、`workspaceStore.ts`；`Composer.test.tsx`（28 项）、`workspaceStore.test.ts`（23 项）；`real-bridge-routing.mjs` | 部分 · 已验证路由/群发/回执 | 已覆盖目标、queue/immediate/interrupt、优先级、回复上下文（`threadId`/`parentMessageId` 与清除）、显式路由 `@all`/`@idle`/`@agent:<name>`/`@worktree:<branch>`、空值校验不发请求、成功/切换 Run 重置、失败保留、逐目标回执与部分/全部失败摘要、Provider/模型/Effort 覆盖；真实 bridge 路由 E2E 全部通过；缺手工线程/父消息输入与候选目标发现（由后端匹配/返回 route_no_match）。 |
| 重试 / 换模型 / Handoff | 为失败 Worker 打开重试弹窗，指定 Provider/模型/Effort/主机与补充指令，创建 Portable Handoff | `web/src/components/retry/RetryDialog.tsx`（已迁入 `Modal`）、`SessionStream.tsx`；`RetryDialog.test.tsx`、`SessionStream.wave2.test.tsx`；`real-bridge-writes.mjs` | 部分 · 已验证重试写入 | 真实 bridge E2E：内置形态假 codex 首次非零退出形成失败 Worker，UI 打开 `RetryDialog` 提交 `newInstruction` 与 `model=gpt-5.1`，`POST /retry` 201，新 dispatch 具不同 id、`retryOf`、`handoffId`、`newInstruction` 生效，UI 刷新显示新 Worker；缺旧版“主机”维度与交接摘要详情。 |
| 历史回读与检索 | 有界预览、全文检索、字符偏移、命中高亮、加载更多、跳回会话位置、handoff 预算 | `web/src/components/history/HistoryModal.tsx`（已迁入 `Modal`）、`HistoryModal.test.tsx`（7 项）；`real-bridge.mjs` 加载 `/history` | 部分 · 已验证读取 | 有界预览、handoff 摘要/预算/展开、全文检索、cursor/nextCursor 加载更多、按 offset 回读片段、空/错误态已实现；真实 bridge 已验证弹窗加载成功并截图；旧版“跳回会话位置”未迁移；后端 history 行未返回时间时显示“时间未返回”。 |
| Inspector：文件树与预览 | 多 Worker 切换、懒加载目录、文本预览、二进制/截断提示、刷新 | `web/src/components/inspector/Inspector.tsx`、`FileBrowser.tsx`；`Inspector.test.tsx`（11 项）；真实 bridge E2E | 部分 · 已验证读取 | 真实 bridge E2E 读取真实 worktree `real-e2e.txt` 并显示内容，刷新后仍可读取；文件树、过期响应保护、重试、二进制/截断单测通过；大文件性能未实测。 |
| Inspector：Changes / Commits | 本轮/未提交/分支/Commits 范围、提交列表、commit diff、隐藏空白、diff 渲染与查找 | `ChangesPane.tsx`、`review/DiffViewer.tsx`；`Inspector.test.tsx`、`DiffViewer.test.tsx`（3 项）；真实 bridge E2E | 部分 · 已验证本轮 diff | 真实 bridge E2E 在 Changes 读到真实新增文件与 turn diff（+1 −0）；范围切换、commits、隐藏空白、折叠与错误重试已实现；缺旧版 diff 内查找；超长 diff 移动端性能未实测。 |
| 审阅评论 | 选中行/范围评论、指定发送目标与投递模式、评论投递/回复回执、失败保留草稿并复用幂等键 | `ChangesPane.tsx`、`ReviewComments.tsx`、`reviewStatus.ts`；`Inspector.test.tsx`、`ReviewComments.test.tsx`（1 项）；`real-bridge-controls.mjs` | 部分 · 已验证投递 | 真实 bridge 控制面 E2E：在真实分支 diff 选第 1 行提交评论，`POST /code/runs/<id>/comments` 201，处理中按钮禁用/`aria-busy`，bridge 持久化 `deliveryStatus=delivered` 与投递回执，UI 显示；行选择、失败保留草稿并复用幂等键有单测。评论仍固定投递给当前 Worker `immediate`，缺旧版目标与投递方式选择。 |
| Push 确认 | 单独确认弹窗，取消不发请求；必须 `confirm: true`；409 明确失败；展示 `pushConfirmedAt` | `web/src/components/review/PushConfirm.tsx`（已迁入 `Modal`）；`PushConfirm.test.tsx`（3 项）；`real-bridge-controls.mjs` | 部分 · 已验证推送 | 真实 bridge 控制面 E2E：临时工作区 + 临时裸远端，UI Inspector→Changes→Commits 打开 `PushConfirm`；取消确认无 `POST /push`；确认真实 `POST /code/runs/<id>/push` 200（`confirm:true`）且临时裸仓收到该分支新提交；另验证真实 409 失败提示与重试（脚本仅剔除该动作窗口的预期 409 控制台网络错误）。统一 Modal 后具备 portal/焦点陷阱/Escape/焦点归还。 |
| 邮箱 / 线程 / 优先级 / 未读 / 多 Run | 每 Run 独立消息、线程汇总、优先级、总未读/筛选未读、单条/整线程/全部已读、刷新、Run 切换同步 bridge、回复预填 Composer | `MailboxModal.tsx`（已迁入 `Modal`）、`mailboxModel.ts`、`Composer.tsx`、`App.tsx`；`MailboxModal.test.tsx`（17 项）、`Composer.test.tsx`（20 项）、`workspaceStore.test.ts`；`real-bridge.mjs` 与 `real-bridge-writes.mjs` | 部分 · 已验证读写 | 真实 bridge 写入 E2E：单条/全部 `mark-read` 200 后未读下降/归零并更新 UI；多 Run 点击 `POST /use` 200 且 `GET /runs/current` 与主界面同步切换并可切回；弹窗已绑定后 store 不重复 POST `/use`。消息“回复”按钮调用 `onReply`，App 关闭弹窗并在 Composer 显示回复上下文条（线程/父消息，支持清除）；发送 payload 透传 `threadId`/`parentMessageId`，成功后清除上下文，失败保留草稿与上下文。回复不自动切换发送目标/优先级；未实现群发/人工输入线程 ID。 |
| 远程主机 / 配对 / 设备 / Setup / 放置 | 主机列表、配对服务配置、一次性配对码、设备审批/撤销、项目 Setup、按任务或 2–4 任务派发到主机 | `web/src/components/remote/**`（已迁入 `Modal`）；`RemoteHostsModal.test.tsx`（16 项）；`real-bridge.mjs` 与 `real-bridge-writes.mjs` | 部分 · 已验证读写 | 真实 bridge 写入 E2E：UI 保存 `POST /remote/config` 200 并由 GET 确认持久化；UI 生成配对码并验证载荷/倒计时；真实 `claim` 构造 pending 设备后经 UI 完成批准、撤销、拒绝并校验 `POST /remote/devices/<id>/approve|revoke|reject` 与状态刷新；项目 Setup UI 打开校验 `GET /projects/<id>/setups` 200 空态，经真实 API 写入 Setup 后 UI 刷新显示命令/mode/启用状态。限制：未等待 60 秒验证配对码过期清除；Setup UI 仍只读（写入为真实 API 前置条件）；Worker 放置页只读能力展示，不提供派发；共享 client 无 Setup 写接口，未伪造功能。 |
| Provider / 模型路由 | 新建 Run 的协调者与 Worker 独立 Provider/模型/Effort、Composer 单次覆盖、运行默认路由展示 | `NewRunModal.tsx`、`Composer.tsx`、`WorkspaceHeader.tsx`；相关测试 | 部分 | 新建与单次覆盖已实现并校验空值；真实 Retry E2E 验证 model 切换为新 dispatch 生效；缺旧版 Provider 能力提示、真实 409 路由越权回归、host 维度路由。 |
| 任务列表 / DAG / 看板 | `work.html` 展示任务卡、状态、依赖 ID、规格与结果；独立 `board.html` 为旧看板入口 | `SessionStream.tsx`、`TaskDag.tsx`、`taskGraph.ts`、`workerDetails.ts`；`taskGraph.test.ts`、`TaskDag.test.tsx`、`SessionStream.tasks/workerDetails.test.tsx` | 部分 · 已验证（组件/浏览器 mock） | 任务卡与长规格折叠、任务依赖 DAG（拓扑分层、分叉/钻石/缺失依赖与环容错、节点详情、列表/依赖图切换、键盘可访问、390px 内部滚动）已实现；Worker 失败阶段/停止证明/级联停止/残余资源展示已补齐；缺旧 board.html 兼容、任务归档/筛选/跨任务交互与看板独立入口。 |
| Stop / 暂停调度 | 顶部“暂停调度/继续”按钮；子线程停止按钮与停止证明 | `WorkspaceHeader.tsx`、`workspaceStore.ts`、`ChildThreadPanel.tsx`；`WorkspaceHeader.test.tsx`、`workspaceStore.test.ts`、`ChildThreadPanel.test.tsx`；`real-bridge-controls.mjs` | 部分 · 已验证真实操作 | 真实 bridge 控制面 E2E：UI 点击“暂停调度”触发 `POST /pause` 200，持久化 `status=paused`/`auto=false`，处理中按钮禁用/`aria-busy`，UI 变“继续调度”；恢复触发 `POST /start` 200，状态回到运行；真实子线程停止：假 Worker 主/子进程保持运行，UI 取消确认不发请求、确认后 `POST /dispatches/<child>/stop` 200、`stopProof.confirmed=true`、假 Worker 进程/进程组消失，UI 展示 proof；真实 bridge 重启 warm reattach 另由 Python 真实进程测试覆盖。 |
| 远程访问与移动端 | 移动侧栏与 Inspector 抽屉、移动审批/通知 | `workspaceStore.ts`、`sidebar.css`、`global.css`、`WorkspaceHeader.tsx`；`run.mjs` 与真实 bridge E2E（390px Inspector 抽屉） | 部分 · 已验证 390px 抽屉 | 侧栏与 Inspector 均有移动抽屉（遮罩、关闭按钮、Escape）；真实 bridge E2E 在 390px 打开/关闭 Inspector 并验证不超视口；移动端主要控件提升至 40px 命中区（非全部 44px）；移动审批/推送/离线队列仍缺失。 |
| Workbench / 兼容入口 | 旧顶栏 `Workbench` 链接及兼容页面 | `WorkspaceHeader.tsx`（根相对 `/workbench.html`）；`workbench.html` 仍存在 | 部分 | React 顶栏已有 Workbench 入口并在新标签页外的同页跳转到旧 Workbench；新旧页面间无 SPA 路由/状态互通。 |

## 2. 邮箱协议核对结论

- **读取邮箱**：`GET /orchestration/runs/<id>/mailbox` 支持 `threadId`、`unread=1`、`priority`；`priority` 实际取值为 `low`、`normal`、`high`、`urgent`。响应字段为 `messages`、`threads`、`count`、`unreadCount`、`filteredUnreadCount`、`filters` 与 `ok`。
- **未读语义**：`list_mailbox` 的 `unreadCount` 是当前 Run 全部队列未读，`filteredUnreadCount` 是当前筛选结果未读；消息行同时返回 `read` 与 `unread`。React UI 使用真实字段，筛选只向 API 传非空参数，并通过递增请求序号忽略乱序响应。
- **已读写入**：`POST /orchestration/runs/<id>/mark-read` 只接受三选一 selector：`{ messageId }`、`{ threadId }` 或 `{ all: true }`；同时传多个 selector 返回 `bad_read_selector`。实现严格只发一个字段。
- **当前 bridge Run**：`POST /orchestration/runs/<id>/use` 持久化当前浏览器会话绑定，`GET /orchestration/runs/current` 读取该绑定；无绑定时返回 `no_current_run`。邮箱弹窗切换成功后才调用 `onSelectRun(runId)`；App 以 `selectRun(runId, true)` 告知已绑定，避免第二次 POST `/use`。
- **状态边界**：顶栏未读徽标由 store `refreshUnread()` 轮询 `GET /mailbox` 更新，失败静默保留旧值且不污染全局错误；标记已读后徽标最迟在下一轮 1.5 秒轮询更新。
- **回复与投递**：邮箱“回复”通过 `onReply` 把 `threadId`/`parentMessageId` 带入 Composer 回复上下文并按真实后端字段发送；不推断原发件目标/优先级，也不实现未支持的群发/手工线程 ID（未放弃空按钮）。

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
| P1 | `inspector/inspector.css`、`review/review.css`、`shell/shell.css` 等 | 仍有部分点击目标在移动端小于 44px（Inspector tab/树行、部分 40px 按钮、弹窗次要控件）；Inspector 树/移动抽屉长内容未覆盖真实 390px 交互；Markdown 仅支持常用子集（无表格/图片） | 统一最小 44px 命中区；长 ID/长分支与 Markdown 内容做 390px 截图回归 |
| P1 | `web/src/components/stream/SessionStream.tsx`、`ChildThreadPanel.tsx` | Worker 卡片上的旧版熔断/失败阶段/停止证明细节展示不完整（子线程面板已展示停止 proof） | 统一 stopProof/失败阶段展示组件并复用 |
| P2 | `web/src/App.tsx` | 全局每 1.5 秒 `refreshAll` + `refreshUnread` 在弹窗打开时仍持续请求，且与主动刷新共享 loading | 弹窗打开时暂停/降频后台轮询；后续迁移 SSE/事件流 |
| P2 | `WorkspaceHeader.tsx`、`WorkspaceSidebar.tsx` | 刷新/新建/侧栏仍使用字符字形；窄屏顶栏图标较多，标题被压缩到“真实 Bri…”；侧栏缺 `workspaceName` 时按 workspaceId 分组 | 统一 SVG 图标；窄屏收纳次要操作到“更多”菜单；补齐工作区名称来源 |
| P2 | `web/src/components/review/review.css`、`inspector/inspector.css`、`shell/shell.css` | 多处依赖 `white-space: nowrap` + 省略号 | 长 ID/长分支可展开或复制；390px fixture 回归 |
| P2 | 邮箱/组合功能 | 群发与逐目标回执、手工输入线程/父消息、显式 agent/worktree 路由未迁移；回复不推断原发件目标/优先级 | 扩展共享契约与 Composer 字段后接入，仍不放空按钮 |
| P2 | 全局 | 未实现移动审批/推送/离线草稿队列、任务 DAG 图；Step 2 仅 coordinator 走 session_host，worker runner/PTY/结构化 resume 未接入 | 纳入 Step 2 后续与 Step 4 |

### 设计令牌核对

- 组件 CSS 未发现直接写死的十六进制/`rgb()`/`rgba()` 颜色；新 Modal、Remote、Queue、Mailbox、Header 徽标与触控规则均引用 `web/src/styles/tokens.css` 变量。
- 仍需在真实 390px 设备/安全区与软键盘场景复验弹窗滚动与固定底栏行为。

## 4. 测试与证据现状（Wave 7 合并后）

- **默认入口与回退**：`/` 默认提供构建后的 React 工作台（`web/dist` 缺失时回退旧 index）；`/index.html` 保留旧应用兼容旧 `dev-*.html` 自检与书签；`/work.html`、`/workbench.html` 与 `/classic/` 保留回退；`tests/test_serve_web.py` 共 13 项覆盖默认入口注入、资源映射、HEAD、无构建回退、classic、旧入口兼容与路径/符号链接安全；`docs/ENTRY_SWITCH.md` 有部署与回退说明。
- **前端单元/组件测试**：`pnpm test` 共 32 个测试文件、330 项全部通过（含主题 27 项、性能/分页 25 项、路由/回执 14 项），包括 `modal`（13）、`NewRunModal`（16）、`RemoteHostsModal`（16）、`MailboxModal`（17）、`HistoryModal`、`RetryDialog`、`PushConfirm`（3）、`GateCard`、`WorkspaceHeader`、`WorkspaceSidebar`、`Composer`、`ChildThreadPanel`、`QueuePanel`、`workspaceStore`（17）、`Inspector`、`DiffViewer`（3）、`MarkdownMessage`+`SessionStream`、`TaskDag`/`taskGraph`/`workerDetails`、`markdown.test.ts`（10）、`StatusBar`（4）、`ReviewComments`（1）、`format`（3）等。全部 mock api/store，不访问真实网络与真实 `~/.agent-office`。
- **静态与构建**：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build` 通过；`scripts/check-web.sh` 一键运行前述及四个浏览器脚本。
- **Mock 浏览器 E2E**：`web/tests/e2e/run.mjs` 覆盖 1440px 与 390px 无横向溢出、新建运行（含 Modal 迁移后 Escape/关闭按钮）、Inspector 文件/Diff/评论/Push；已补 `/orchestration/runs/current` mock 路由避免无绑定 404 噪音。
- **真实 bridge E2E（读取/基础写）**：`web/tests/e2e/real-bridge.mjs`（复用 `real-bridge-harness.mjs`）临时 `bridge.py` + `serve.py /workspace/` + 假 Agent：真实新建运行 201、approval gate 批准 resolved、真实文件与 turn diff、POST `/messages` 入队与会话流、刷新持久化；另外打开并真实加载队列面板、邮箱弹窗（`GET /mailbox`）、主机弹窗（`GET /hosts`）、历史回读弹窗（`GET /history`）；390px 打开/关闭 Inspector 抽屉；无页面未捕获异常、无控制台错误。协调者轮次现已由 `session_host` 执行且通过。
- **真实 bridge 写入 E2E**：`web/tests/e2e/real-bridge-writes.mjs`（临时 HOME/空 providers/假 Agent，不触碰真实 `~/.agent-office`）：
  1. 队列：暂停调度后经 Composer 排队；编辑 `PATCH=200`、恢复后立即发送 `POST=202` 变 delivered 且协调者回应可见；另一条二次确认取消 `DELETE=200` 变 cancelled。
  2. Retry：假 codex 首次非零退出形成失败 Worker；UI `RetryDialog` 提交 `newInstruction` 与 `model=gpt-5.1`，`POST /retry=201`，新 dispatch 带 `retryOf`/`handoffId`/`newInstruction`/model 并显示。
  3. 邮箱与多 Run：单条已读 `mark-read=200` 后 `read:true`、未读下降；全部已读 selector `all` 后归零；多 Run 点击触发 `POST /use=200` + `GET /runs/current` 与主界面切换并可切回（每次切换一次 `/use`）。
  4. 远程：UI 保存 `POST /remote/config=200` 并 GET 确认；UI 生成配对码与倒计时；真实 claim 构造 pending 设备后 UI 批准/撤销/拒绝均 200；项目 Setup `GET=200` 空态与刷新列表显示（Setup 数据通过真实 API 预置）。
- **真实 bridge 黄金流程 E2E**：`web/tests/e2e/real-bridge-golden.mjs`（同隔离模型）通过：邮箱回复卡片关闭弹窗并预填 `threadId`/`parentMessageId` 到 Composer；回复 `POST /messages`、真实队列、transcript 与 UI 三者一致；清除上下文后再次发送不含这两个字段；真实协调者 Markdown 安全渲染（代码块/语言标签/加粗/安全链接/危险链接不生成可点击链接/`<script>` 未执行）；两个 workspaceId 分组、当前 bridge Run、版本、Workbench 链接与轮询未读徽标可见；390px 邮箱回复上下文可操作、代码块内部滚动且页面无横向溢出；页面无未捕获异常/控制台错误。
- **真实 bridge 路由/群发 E2E**：`web/tests/e2e/real-bridge-routing.mjs`（第 6 套）通过：真实临时 bridge 中由假协调者创建两个长期运行 Worker（alpha/beta，beta 带 open gate），UI 分别以 `@all`、`@agent`、`@idle`、`@worktree:<branch>` 发送并断言请求 payload/队列/投递目标与回执，验证空值客户端校验不发请求、无匹配 404 错误提示保留草稿、成功后重置路由、切换 Run 重置以及 390px 无溢出。
- **真实 bridge 控制面 E2E**：`web/tests/e2e/real-bridge-controls.mjs`（同隔离模型）：
  1. 暂停/继续调度：真实 UI `POST /pause=200` 持久化 `status=paused`/`auto=false`、处理中禁用、按钮变“继续调度”；`POST /start=200` 恢复；
  2. 停止真实子线程：假协调者用 `orchctl` 建父/子 Worker，假 codex 主/子进程持续运行；UI 取消确认不请求，确认后 `POST /dispatches/<child>/stop=200`、`stopProof.confirmed=true`、假 Worker 进程/进程组消失、UI 显示 proof；
  3. 真实 Push：临时裸远端；取消确认无 `POST /push`；确认后 `POST /code/runs/<id>/push=200`、`confirm:true`、裸仓收到新提交；另测真实 409 失败提示与重试；
  4. 审阅评论：选 diff 行提交，`POST /code/runs/<id>/comments=201`、`deliveryStatus=delivered` 与回执 UI 可见。
  四组全部通过，页面无未捕获异常/非预期控制台错误。
- **Python 回归**：`python3 -m unittest discover -s tests` 565 项测试 OK（1–2 项按环境跳过）；新增 `tests/test_coordinator_session_resume.py` 14 项、`tests/test_transcript_light.py` 1 项、`tests/test_project_config.py` 21 项；`bash scripts/check.sh` 通过；全量后无残留 `session_host.py` daemon。
  - `tests/test_session_host.py` 16 项：鉴权/权限、并发 ensure、读写/等待、幂等、SIGTERM→SIGKILL 停止证明、release 证明、daemon SIGKILL 后子进程继续运行与新 daemon 接管、daemon 宕机期间完成/超时、secret env 不落盘、PID 复用防护、日志截断、CLI。
  - `tests/test_worker_restart_recovery.py` 7 项：Worker 跨 bridge `SIGKILL` 继续运行并由新 bridge 对账一次、bridge 宕机期间完成不重跑、桥存活/重启后停止证明、runner 死亡立即判孤儿、复用 PID 不误判、独立 runner kill 证明、goroutine/进程组清理；修复了 `runnerRunId` 回写前停止的竞态。
  - `tests/test_coordinator_session_host.py` 7 项：协调者轮次经 session host 执行与脱敏、**bridge `SIGKILL` 后重启 warm reattach 只收尾一次**、消息 `delivering` 重绑不重复投递、打断使用 stopProof 后替换轮次、无 session 旧数据回退 `recovered`、非零退出/超时映射、PID 身份格式防混用回归；修复 `_LIBPROC` 并发初始化竞态与退出瞬间 `ps`/`darwin` 格式混用后，压力复跑 6/6 通过。
- **后端 S2-1b/S2-1c 交付**：coordinator 轮次由 `session_host.py` 执行（run 持久化 `coordinatorSessionId`、warm reattach、打断/停止证明、无活跃会话 daemon 空闲退出可配 `AO_SESSION_HOST_IDLE_EXIT`）；Worker 执行仍采用 `runner.py` + 独立进程组 + SQLite 证据模型，新增启动时 `CODE_WORKSPACES.recover_runs()` 对账、PID 启动身份/僵尸/PID 复用校验与等待进程组实际退出的 worker 停止证明，bridge SIGKILL 后继续执行/接管已验证。**PTY/Workbench 终端（`terminal.py`）尚未接入会话宿主**；Claude coordinator 持久 resume 已接入（fake CLI 验证，Codex 显式未启用、真实模型 API 未调用）；`orca.yaml` + `.worktreeinclude` 项目配置已接入；多仓 Task Folder/检查点/S2-3 统一事件推送/PR 看护/工作流/Goals/移动端尚未完成。
- **未完成验证/边界**：真实 Claude/Codex 模型 API resume 冒烟与 Codex 持久 resume、PTY 重启接管、远程配对码 60 秒过期、Worker 放置派发、移动审批/推送/离线草稿、手工线程/父消息输入、旧版会话 tab、独立 board 看板未完成；Markdown 不支持表格/图片/完整 CommonMark；群发/显式路由与主题、性能改造已通过单测与真实 bridge E2E；v1.74.0 的 S1–S9 发布门禁/部署结果记录于 `docs/GLOBAL_CHECK.md`。
