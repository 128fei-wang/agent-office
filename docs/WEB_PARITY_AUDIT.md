# Web Parity 审计：旧工作台 → React 工作区

> 审计日期：2026-12-16（Wave 2 四个并行分支合入后已更新状态；仍以“已验证/未验证”严格区分）  
> 基线：旧入口 `work.html`、`src/session.js`、`bridge.py`；新入口 `web/src/App.tsx` 及各组件目录。  
> 判定口径：`已实现` 表示 React 生产代码与确定性测试均已覆盖；`部分` 表示只迁移了部分行为或仅有组件层证据；`缺失` 表示旧功能没有可用入口或当前为占位；`未验证` 表示代码存在但尚未通过真实 bridge/浏览器回归。公开文档不记录真实运行状态、个人路径或私有任务数据。

## 1. 用户可见功能 Parity 矩阵

| 模块 | 旧 `work.html` / `src/session.js` 行为 | React 对应与证据 | 状态 | 缺口 / 风险 |
|---|---|---|---|---|
| 顶部栏与导航 | 会话标题/状态、邮箱入口与未读徽标、远程主机入口、刷新、Workbench 链接、移动端侧栏切换 | `web/src/components/shell/WorkspaceHeader.tsx`、`StatusBar.tsx`；`WorkspaceHeader.test.tsx`、`StatusBar.test.tsx`；真实 bridge E2E 打开邮箱/主机/审查入口 | 部分 · 已验证 | 已有邮箱、主机、刷新、新建运行、移动端审查入口（新增按钮使用内联 SVG）；缺旧版 Workbench 链接、会话 tab、暂停/恢复调度与邮箱未读徽标；刷新/新建仍用字符字形。 |
| 侧栏多 Run | 搜索、当前 Run 条（含未读与切换错误重试）、按项目分组的 Run 列表、版本信息 | `web/src/components/sidebar/WorkspaceSidebar.tsx`、`sidebar.css`；`WorkspaceSidebar.test.tsx` | 部分 | 搜索与选中已实现；`store.selectRun` 已改为先 `api.useRun` 成功再切换（失败显示错误并保留当前 Run），`createRun` 也会绑定当前 Run；移动抽屉已补焦点进入/循环/Escape/焦点归还。缺当前 bridge Run 条、按 workspace 分组、Run 未读徽标、版本信息。 |
| 新建运行 | 目标、项目、协调者/Worker、Provider/模型/Effort、主机放置、Worker 命令、权限、并发、测试命令、允许路径 | `web/src/components/newrun/NewRunModal.tsx`；`NewRunModal.test.tsx`（16 项）；真实 bridge E2E 通过 UI 创建运行（201） | 部分 · 已验证创建 | 已有目标/项目/Agent/命令/权限/并发/测试/路径/路由；权限选项会按 Worker 的 `capabilities.permissionModes` 禁用/说明/安全回退，`[]` 阻止创建，协调者差异提示，服务端 409/400 映射中文并保留表单；缺主机与环境选择、项目目录选择器；真实 bridge 的 409 权限拒绝未做浏览器回归。 |
| 权限模式 | `supervised`、`auto-edits`、`auto`、`full`，含说明与高阶权限提示 | `NewRunModal.tsx`、`web/src/utils/format.ts`、`WorkspaceHeader.tsx`；`NewRunModal.test.tsx`、`WorkspaceHeader.test.tsx` | 部分 · 已验证创建表单 | 表单选择、状态 pill、payload 与能力约束单测通过；真实 bridge 正常创建已验证；真实 409 权限拒绝与运行时行为尚未浏览器回归。 |
| 会话流 / 协调者过程 | 消息、任务、Gate、Worker 卡片、协调者日志与工具输出；旧版 Markdown/代码块渲染 | `web/src/components/stream/SessionStream.tsx`、`stream.css`；`SessionStream.test.tsx`（7 项） | 部分 | 已实现统一会话流、最近 80 条事件、工具输出折叠与错误重试；Markdown 渲染退化为纯文本；加载空态存在重复“正在读取会话…”文案；任务结果/错误信息展示需真实 bridge 复核。 |
| 工具调用与 Worker 展示 | Worker 日志、工具事件、等待人类提示、权限/模型/分支/diff 摘要、cascade stopped 标记 | `SessionStream.tsx`、`stream.css`；`SessionStream.test.tsx` | 部分 | Worker/子 Worker 合并、等待徽标、事件/日志已覆盖；旧版熔断、失败阶段、stop proof 详情只展示部分字段；缺“重试 / 换模型…”入口。 |
| Gate / ask / approve / push | 提问、审批、push Gate；push 二次确认且不自动执行 git push；已解决记录 | `web/src/components/gates/GateCard.tsx`、`gates.css`；`GateCard.test.tsx`（6 项）、`PushConfirm.test.tsx` | 部分 | 选项/自定义回答/Enter/错误重试/push 二次确认均已单测；真实 bridge 解析与并发状态未验证；push 二次确认出现时没有显式焦点转移。 |
| 子线程 / 嵌套 Worker | 子线程时间线、谱系、有效权限继承、追问队列/立即/打断、停止子线程与停止证明 | `web/src/components/threads/ChildThreadPanel.tsx`、`SessionStream.tsx`；`ChildThreadPanel.test.tsx`（4 项）、`SessionStream.test.tsx` | 部分 | 时间线、谱系、权限与追问投递已实现并防重复；缺“停止此子线程”入口（`api.stopDispatch` 已有但未接入 UI）与停止证明展示；真实 bridge 未验证。 |
| 队列面板 | 队列筛选（线程/优先级/仅未读）、分组、排队序号、编辑、撤回、立即发送、错误与忙碌状态 | `web/src/components/queue/QueuePanel.tsx`、`queue.css`、`QueuePanel.test.tsx`；真实 bridge E2E 验证队列展示与筛选控件未被裁切 | 部分 · 已验证展示 | 筛选（目标/状态/优先级/线程/仅未读）、序号/模式/状态/优先级/回执/错误、编辑（Enter 保存/Esc 取消）、二次确认取消、立即发送回执均有单测；真实 bridge E2E 已验证消息入队后在面板展示。编辑/取消/立即发送在真实 bridge 上的可写路径尚未浏览器 E2E；移动端默认折叠队列（`innerWidth<=640` 首次挂载）。 |
| Stop / Steer / Queue / Immediate / Interrupt | 统一 Composer 选目标、投递方式、优先级、线程/父消息、显式路由、群发与逐目标回执 | `web/src/components/composer/Composer.tsx`；`Composer.test.tsx`（8 项） | 部分 | 已覆盖目标、queue/immediate/interrupt、Provider/模型/Effort 覆盖、Ctrl/Cmd+Enter、错误重试；缺优先级、线程/父消息、显式 agent/worktree 路由、群发与逐目标回执。暂停调度缺失。 |
| 重试 / 换模型 / Handoff | 为失败 Worker 打开重试弹窗，指定 Provider/模型/Effort/主机与补充指令，创建 Portable Handoff | `web/src/components/retry/RetryDialog.tsx`、`SessionStream.tsx`；`RetryDialog.test.tsx`、`SessionStream.wave2.test.tsx` | 部分 · 未验证真实重试 | 非 active 且任务非 done/dispatched/racing 的 Worker 显示“重试 / 换模型…”，弹窗提交非空 Provider/Model/Effort/newInstruction/handoffTokenBudget 并刷新，409 展示错误；缺旧版“主机”维度与交接摘要详情；真实 bridge 的重试写入未做浏览器 E2E。 |
| 历史回读与检索 | 有界预览、全文检索、字符偏移、命中高亮、加载更多、跳回会话位置、handoff 预算 | `web/src/components/history/HistoryModal.tsx`、`HistoryModal.test.tsx`；真实 bridge E2E 验证 `/history` 加载 | 部分 · 已验证读取 | 有界预览、handoff 摘要/预算/展开、全文检索、cursor/nextCursor 加载更多、按 offset 回读片段、空/错误态已实现；真实 bridge 已验证弹窗加载成功；旧版“跳回会话位置”未迁移；后端 history 行未返回时间时显示“时间未返回”。 |
| Inspector：文件树与预览 | 多 Worker 切换、懒加载目录、文本预览、二进制/截断提示、刷新 | `web/src/components/inspector/Inspector.tsx`、`FileBrowser.tsx`；`Inspector.test.tsx` | 部分 · 未验证 | 文件树、过期响应保护、重试、二进制/截断均单测；真实 bridge、大文件性能与 390px 实机交互未验证。 |
| Inspector：Changes / Commits | 本轮/未提交/分支/Commits 范围、提交列表、commit diff、隐藏空白、diff 渲染与查找 | `ChangesPane.tsx`、`review/DiffViewer.tsx`；`Inspector.test.tsx`、`DiffViewer.test.tsx` | 部分 | 范围切换、commits、隐藏空白、折叠与错误重试已实现；缺旧版 diff 内查找；超长 diff 的移动端性能未实测。 |
| 审阅评论 | 选中行/范围评论、指定发送目标与投递模式、评论投递/回复回执、失败保留草稿并复用幂等键 | `ChangesPane.tsx`、`ReviewComments.tsx`、`reviewStatus.ts`；`Inspector.test.tsx`、`ReviewComments.test.tsx` | 部分 | 行选择、评论提交、投递/回复回执、失败重试已实现；评论固定投递给当前 Worker `immediate`，缺旧版目标与投递方式选择。 |
| Push 确认 | 单独确认弹窗，取消不发请求；必须 `confirm: true`；409 明确失败；展示 `pushConfirmedAt` | `web/src/components/review/PushConfirm.tsx`；`PushConfirm.test.tsx`（3 项） | 部分 | 单测覆盖确认/防重复/409；真实 git remote 与 bridge 推送未验证；当前无焦点陷阱。 |
| 邮箱 / 线程 / 优先级 / 未读 / 多 Run | 每 Run 独立消息、线程汇总、优先级、总未读/筛选未读、单条/整线程/全部已读、刷新、Run 切换同步 bridge | `web/src/components/mailbox/MailboxModal.tsx`、`mailboxModel.ts`、`mailbox.css`；`MailboxModal.test.tsx`（13 项）；真实 bridge E2E 加载 `/mailbox` 并截图 | 部分 · 已验证读取 | 组件实现覆盖 open 重置、焦点进入/归还、Escape/遮罩/关闭、筛选请求与乱序保护、三种 `mark-read` selector、失败重试、防重复、纯文本安全与空态；真实 bridge E2E 已验证当前 Run/多 Run 与未读展示、`GET /mailbox`。真实 bridge 上的已读写入与 Run 切换尚未浏览器 E2E；旧版“回复”预填 Composer 未迁移（缺少共享回调契约）。 |
| 远程主机 / 配对 / 设备 / Setup / 放置 | 主机列表、配对服务配置、一次性配对码、设备审批/撤销、项目 Setup、按任务或 2–4 任务派发到主机 | `web/src/components/remote/**`（`RemoteHostsModal.tsx`、`HostsPanel.tsx`、`PairingDevicesPanel.tsx`、`ProjectSetupsPanel.tsx`、`WorkerPlacementPanel.tsx`、`remoteUtils.ts`）；`RemoteHostsModal.test.tsx`（16 项）；真实 bridge E2E 加载 `/hosts` 并截图 | 部分 · 已验证主机读取 | 四个 tab、loading/错误重试/空态、主机列表与配对服务状态、配对码生成/过期倒计时清除/错误码映射、设备 approve/reject/revoke、项目 Setup 读取、Worker 放置只读能力与 `/remote/config` 可写保存均有单测；真实 bridge E2E 已验证主机列表加载。配对码/设备审批/Setup/Worker 放置与远程配置保存配对真实 bridge 写入路径尚未浏览器 E2E；共享 client 无 Setup 写接口，未伪造派发。 |
| Provider / 模型路由 | 新建 Run 的协调者与 Worker 独立 Provider/模型/Effort、Composer 单次覆盖、运行默认路由展示 | `NewRunModal.tsx`、`Composer.tsx`、`WorkspaceHeader.tsx`；相关测试 | 部分 | 新建与单次覆盖已实现并校验空值；缺旧版 Provider 能力提示、失败 409 真实 bridge 验证、host 维度路由。 |
| 任务列表 / DAG / 看板 | `work.html` 展示任务卡、状态、依赖 ID、规格与结果；独立 `board.html` 为旧看板入口；未见 `work.html` 内 DAG 图 | `SessionStream.tsx` 的 `TaskCard`；`SessionStream.test.tsx` | 部分 | 任务卡与长规格折叠已实现；缺依赖 DAG 图、看板入口、任务归档/筛选与跨任务交互；`board.html` 兼容性未纳入 React。 |
| Stop / 暂停调度 | 顶部“暂停调度/继续”按钮；子线程停止按钮与停止证明 | `api/client.ts` 无对应 start/pause 方法；`ChildThreadPanel.tsx` 无停止按钮 | 缺失 | React 侧栏/顶部无暂停/恢复 Run 调度，Worker 停止未接线。 |
| 远程访问与移动端 | 旧页面提供移动侧栏/右侧 Inspector 抽屉、远程主机入口；移动审批/通知属后续能力 | `workspaceStore.ts`、`sidebar.css`、`global.css`、`WorkspaceHeader.tsx`；`web/tests/e2e/run.mjs` 与真实 bridge E2E（390px 打开/关闭 Inspector 抽屉） | 部分 · 已验证 390px 抽屉 | 侧栏与 Inspector 均有移动抽屉（遮罩、关闭按钮、Escape）；真实 bridge E2E 在 390px 打开/关闭 Inspector 并验证不超视口；移动审批/推送/离线队列仍缺失。 |
| Workbench / 兼容入口 | 旧顶栏 `Workbench` 链接及兼容页面 | `workbench.html` 仍存在，React `WorkspaceHeader` 无入口 | 缺失 | React 工作区无法直接跳回 Workbench；未做路由兼容。 |

## 2. W8 邮箱协议核对结论

- **读取邮箱**：`GET /orchestration/runs/<id>/mailbox` 支持 `threadId`、`unread=1`、`priority`；`priority` 的实际取值仅为 `low`、`normal`、`high`、`urgent`。响应实际字段为 `messages`、`threads`、`count`、`unreadCount`、`filteredUnreadCount`、`filters` 与 `ok`。
- **未读语义**：`list_mailbox` 的 `unreadCount` 是当前 Run 全部队列未读，`filteredUnreadCount` 是当前筛选结果未读；消息行同时返回 `read` 与 `unread`。React UI 采用真实字段，筛选只向 API 传非空参数，并通过递增请求序号忽略乱序响应。
- **已读写入**：`POST /orchestration/runs/<id>/mark-read` 只接受三选一选择器：`{ messageId }`、`{ threadId }` 或 `{ all: true }`；同时传多个 selector 会返回 `bad_read_selector`。本实现严格只发一个字段，不在 body 中夹带筛选对象或未声明字段。
- **当前 bridge Run**：`POST /orchestration/runs/<id>/use` 持久化当前浏览器会话绑定，`GET /orchestration/runs/current` 读取该绑定；无绑定时返回 `no_current_run`。邮箱弹窗切换 Run 时先 `useRun(runId)`，成功后才调用 `onSelectRun(runId)`；失败展示 `role="alert"` 并保持原 Run。
- **跨模块一致性（已修复）**：`store.selectRun` 现在先调用 `api.useRun(runId)`，成功后才切换；失败设置错误并保留当前 Run。`createRun` 成功后也会 best-effort 绑定当前 Run。侧栏与邮箱弹窗行为一致。
- **不做假功能**：旧版邮箱的“回复”按钮会关闭弹窗并把线程/父消息写入 Composer。当前 `MailboxModalProps` 没有对应回调，且 Composer 当前不支持线程/父消息字段，因此不放置空按钮；待共享契约扩展后接入。

## 3. 设计系统 / 可访问性 / 响应式收口清单（交给主线程）

以下问题仅审计记录，本模块未跨目录修改。

| 优先级 | 位置 | 问题 | 建议 |
|---|---|---|---|
| 已修复 | `web/src/store/workspaceStore.ts` | 侧栏选 Run 未调用 `api.useRun`；与邮箱弹窗路径不一致，bridge 当前 Run 可能分叉 | 已改为 `selectRun` 先 `useRun` 成功后再切换；`createRun` 绑定当前 Run；真实 bridge E2E 中邮箱显示当前 Run 已同步 |
| 已修复 | `web/src/components/queue/QueuePanel.tsx`、`web/src/components/remote/RemoteHostsModal.tsx` | 原为占位实现 | Wave 2 已合并实现；队列真实消息展示、主机 `/hosts` 加载已进真实 bridge E2E；其余写入路径见第 4 节未完成验证 |
| 已修复 | `web/src/styles/global.css`、`web/src/App.tsx`、`web/src/components/shell/WorkspaceHeader.tsx` | 920px 以下 Inspector 被隐藏且无入口 | 新增移动端 Inspector 抽屉与顶栏“审查”按钮；真实 bridge E2E 在 390px 打开/关闭并断言宽度不超视口 |
| 已修复 | `web/src/components/sidebar/WorkspaceSidebar.tsx` | 移动抽屉缺焦点进入/陷阱/归还 | 打开时聚焦关闭按钮、Tab 循环限制在抽屉内、Escape 关闭、关闭后归还触发元素焦点 |
| 已修复 | `web/src/components/newrun/NewRunModal.tsx` | 同时注册 `document` 与 `window` Escape 监听 | 仅保留单一 `window` 监听；现有 16 项测试通过；焦点陷阱仍待统一 Modal 基础组件 |
| 已修复 | `web/src/components/queue/queue.css` | 队列面板 `flex-shrink:1` 被会话流挤压导致筛选区被裁切 | 改为 `flex:0 0 auto`；真实 bridge E2E 断言筛选控件高度 ≥24px 并截图复核 |
| P1 | `web/src/components/stream/SessionStream.tsx` | 加载态渲染了两次“正在读取会话…”；旧版 Markdown 渲染退化为纯文本 | 删除重复文案；明确产品是否需要 Markdown 安全渲染并补回归 |
| P1 | `web/src/components/shell/shell.css`、`sidebar/sidebar.css`、`composer/composer.css`、`inspector/inspector.css`、`review/review.css`、`gates/gates.css`、`threads/threads.css` | 多个可点击控件小于 44px 触控目标：顶栏 30/32px、侧栏关闭 28px/清除 22px、投递模式 26px、Inspector tab/树行约 28px、评论弹窗关闭 26px；移动端易误触 | 移动断点下统一最小 44px 命中区，可用透明 padding 保留紧凑视觉；390px 逐个截图核对 |
| P1 | `web/src/components/review/PushConfirm.tsx` | 有关闭后焦点归还，但无 Tab 焦点陷阱；模态背景仍可聚焦 | 复用统一 Modal/Dialog 基础组件（含 aria-modal、focus trap、Escape、焦点归还） |
| P1 | `web/src/components/gates/GateCard.tsx` | push 二次确认出现后原按钮禁用，焦点可能丢失，键盘用户需重新 Tab | 二次确认出现时把焦点移到主确认按钮/确认区，取消后归还原按钮 |
| P1 | `web/src/components/remote/RemoteHostsModal.tsx`、`web/src/components/mailbox/MailboxModal.tsx` | 两处弹窗均未迁入 portal；当前依赖父容器无 transform 才能保持 fixed 定位 | 统一 portal + 滚动锁 + 堆叠 z-index 策略，避免后续父容器动效造成定位失效 |
| P2 | `web/src/components/shell/shell.css` | `.ao-statusbar` 重复声明 `background: var(--ao-toolbar-bg);`；移动端顶栏压缩到 30px，虽然 E2E 验证过无横向溢出，但语义控件过小 | 去重声明；改用图标+透明触控区，不以缩小命中区换空间 |
| P2 | `web/src/components/shell/WorkspaceHeader.tsx` | 使用 `☰`、`✉`、`⌂`、`↻`、`＋` 字符作为图标，跨平台字形和视觉尺寸不稳定 | 依赖批准后统一采用图标库，并为纯图标按钮保留 aria-label/title |
| P2 | `web/src/App.tsx` | 全局每 1.5 秒轮询 `refreshAll`，弹窗打开或页面被遮挡时仍持续请求；与用户主动操作共享 loading 状态 | 弹窗打开时暂停后台轮询或提高空闲间隔，主动刷新独立忙碌态；后续迁移 SSE |
| P2 | `web/src/components/review/review.css`、`inspector/inspector.css`、`shell/shell.css` | 多处依赖 `white-space: nowrap` + 省略号，当前 E2E 只覆盖总页面横向溢出，长 ID/长分支/窄抽屉仍可能遮挡关键信息 | 390px 下用长 ID/长分支 fixture 做截图回归，提供 title 或可复制的展开态 |

### 设计令牌核对

- 当前组件 CSS 未发现直接写死的十六进制/`rgb()`/`rgba()` 颜色；颜色、字号、阴影、焦点环基本均引用 `web/src/styles/tokens.css`。
- 新增邮箱模块全部使用令牌，无内联颜色/字号/阴影；CSS 对 390px 采用单列与 `min-width: 0`/换行约束，真实移动端截图仍需在可用浏览器环境复验。
- 仍需关注上面列出的触控目标、弹窗基础设施和移动 Inspector 入口问题；这些属于跨目录共享收口，不应由单一模块私自修改。

### Wave 2 合并后仍未关闭的共享问题（按优先级）

| 优先级 | 位置 | 问题 | 建议 |
|---|---|---|---|
| P1 | `web/src/components/stream/SessionStream.tsx` | 加载态曾出现重复“正在读取会话…”；当前仅一处，但旧版 Markdown 仍退化为纯文本 | 明确是否需要安全 Markdown 渲染并补回归 |
| P1 | 多组件 CSS | 顶栏/侧栏/Inspector/评论等触控目标仍小于 44px；新增移动端抽屉关闭按钮 36px | 移动断点统一最小 44px 命中区，透明 padding 保留紧凑视觉 |
| P1 | `PushConfirm.tsx`、`NewRunModal.tsx`、`RemoteHostsModal.tsx`、`MailboxModal.tsx`、`HistoryModal.tsx`、`RetryDialog.tsx` | 缺少统一 Modal/Dialog 基础组件（焦点陷阱/portal/滚动锁/堆叠 z-index 不一致） | 抽取共享 Modal 基础组件并迁移，补齐键盘与读屏回归 |
| P1 | `GateCard.tsx` | push 二次确认出现后焦点可能丢失 | 确认区出现时移动焦点，取消后归还原按钮 |
| P2 | `shell/shell.css`、`WorkspaceHeader.tsx` | `.ao-statusbar` 重复 `background` 声明；刷新/新建仍用字符字形；顶栏小屏按钮仅 30px | 去重声明；统一内联 SVG/图标方案并增大命中区 |
| P2 | `App.tsx` | 全局每 1.5 秒 `refreshAll` 在弹窗打开时仍持续请求，且与主动刷新共享 loading | 弹窗打开时暂停/降频后台轮询，后续迁移 SSE |
| P2 | `review/review.css`、`inspector/inspector.css`、`shell/shell.css` | 依赖 `nowrap` + 省略号，390px 长 ID/长分支可能丢信息 | 长 ID/长分支 fixture 做 390px 截图回归与 title/展开态 |

## 4. 测试与证据现状（Wave 2 合并后）

- **前端单元/组件测试**：`pnpm test` 共 20 个测试文件、137 项全部通过（Store 3、Shell 12、Sidebar 12、Stream 12+5、Gates 6、Threads 4、Composer 8、NewRun 16、Remote 16、Queue 13、Retry 4、History 9、Mailbox 13、Inspector 11、Review 4、format 3 等）。测试全部 mock api/store，不访问真实网络与真实 `~/.agent-office`。
- **静态与构建**：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build` 全部通过；`scripts/check-web.sh` 一键运行。
- **Mock 浏览器 E2E**：`web/tests/e2e/run.mjs` 覆盖 1440px 与 390px 无横向溢出、新建运行、Inspector 文件/Diff/评论/Push。
- **真实 bridge 可写 E2E**：`web/tests/e2e/real-bridge.mjs` 启动临时 `bridge.py`（临时 `BRIDGE_STATE_DIR`/临时 HOME/空 providers/假 Agent 命令）与 `serve.py /workspace/`，真实通过：注入 token/bridge/version；UI 新建运行 201；真实 approval gate 由 UI 批准变为 resolved；真实 worktree 文件与 turn diff；UI POST /messages 入队且会话流可见；队列面板展示真实消息且筛选控件未被裁切；邮箱弹窗 GET /mailbox 并展示当前/多 Run 与未读；主机弹窗 GET /hosts；历史回读弹窗 GET /history；刷新后数据仍在；390px 打开/关闭移动端 Inspector 抽屉；无页面异常与控制台错误。
- **Python 回归**：`python3 -m unittest discover -s tests` 489 项通过、1 项跳过（含 `tests/test_serve_web.py` 8 项）；`bash scripts/check.sh` 通过。
- **未完成验证**：真实 bridge 的队列编辑/取消/立即发送写入、Retry 实际重试、邮箱 mark-read/切换绑定、远程配对码/设备审批/项目 Setup/远程配置保存、移动审批/推送/离线队列均未做真实浏览器 E2E；旧 `work.html` 仍是默认入口，需在 parity 完成后切换并保留回退。
