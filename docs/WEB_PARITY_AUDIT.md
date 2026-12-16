# Web Parity 审计：旧工作台 → React 工作区

> 审计日期：2026-12-16  
> 基线：旧入口 `work.html`、`src/session.js`、`bridge.py`；新入口 `web/src/App.tsx` 及各组件目录。  
> 判定口径：`已实现` 表示 React 生产代码与确定性测试均已覆盖；`部分` 表示只迁移了部分行为或仅有组件层证据；`缺失` 表示旧功能没有可用入口或当前为占位；`未验证` 表示代码存在但尚未通过真实 bridge/浏览器回归。公开文档不记录真实运行状态、个人路径或私有任务数据。

## 1. 用户可见功能 Parity 矩阵

| 模块 | 旧 `work.html` / `src/session.js` 行为 | React 对应与证据 | 状态 | 缺口 / 风险 |
|---|---|---|---|---|
| 顶部栏与导航 | 会话标题/状态、邮箱入口与未读徽标、远程主机入口、刷新、Workbench 链接、移动端侧栏切换 | `web/src/components/shell/WorkspaceHeader.tsx`、`StatusBar.tsx`；`WorkspaceHeader.test.tsx`、`StatusBar.test.tsx` | 部分 | 已有邮箱、主机、刷新、新建运行；缺旧版 Workbench 链接、会话 tab、暂停/恢复调度按钮；图标仍为字符字形，未统一为图标库。 |
| 侧栏多 Run | 搜索、当前 Run 条（含未读与切换错误重试）、按项目分组的 Run 列表、版本信息 | `web/src/components/sidebar/WorkspaceSidebar.tsx`、`sidebar.css`；`WorkspaceSidebar.test.tsx` | 部分 | 搜索与选中已实现；缺当前 bridge Run 条、按 workspace 分组、Run 未读徽标、版本信息。侧栏切换只调用 store 的 `selectRun`，没有先走 `api.useRun`，会与 bridge 当前绑定分叉。 |
| 新建运行 | 目标、项目、协调者/Worker、Provider/模型/Effort、主机放置、Worker 命令、权限、并发、测试命令、允许路径 | `web/src/components/newrun/NewRunModal.tsx`；`NewRunModal.test.tsx`（9 项） | 部分 | 已有目标/项目/Agent/命令/权限/并发/测试/路径/路由；缺主机与环境选择、项目目录选择器；未在真实 bridge 验证创建与能力校验。 |
| 权限模式 | `supervised`、`auto-edits`、`auto`、`full`，含说明与高阶权限提示 | `NewRunModal.tsx`、`web/src/utils/format.ts`、`WorkspaceHeader.tsx`；`NewRunModal.test.tsx`、`WorkspaceHeader.test.tsx` | 部分 | 表单选择、状态 pill 与 payload 单测通过；真实 bridge 的 409、Worker 权限上限与运行时行为尚未浏览器回归。 |
| 会话流 / 协调者过程 | 消息、任务、Gate、Worker 卡片、协调者日志与工具输出；旧版 Markdown/代码块渲染 | `web/src/components/stream/SessionStream.tsx`、`stream.css`；`SessionStream.test.tsx`（7 项） | 部分 | 已实现统一会话流、最近 80 条事件、工具输出折叠与错误重试；Markdown 渲染退化为纯文本；加载空态存在重复“正在读取会话…”文案；任务结果/错误信息展示需真实 bridge 复核。 |
| 工具调用与 Worker 展示 | Worker 日志、工具事件、等待人类提示、权限/模型/分支/diff 摘要、cascade stopped 标记 | `SessionStream.tsx`、`stream.css`；`SessionStream.test.tsx` | 部分 | Worker/子 Worker 合并、等待徽标、事件/日志已覆盖；旧版熔断、失败阶段、stop proof 详情只展示部分字段；缺“重试 / 换模型…”入口。 |
| Gate / ask / approve / push | 提问、审批、push Gate；push 二次确认且不自动执行 git push；已解决记录 | `web/src/components/gates/GateCard.tsx`、`gates.css`；`GateCard.test.tsx`（6 项）、`PushConfirm.test.tsx` | 部分 | 选项/自定义回答/Enter/错误重试/push 二次确认均已单测；真实 bridge 解析与并发状态未验证；push 二次确认出现时没有显式焦点转移。 |
| 子线程 / 嵌套 Worker | 子线程时间线、谱系、有效权限继承、追问队列/立即/打断、停止子线程与停止证明 | `web/src/components/threads/ChildThreadPanel.tsx`、`SessionStream.tsx`；`ChildThreadPanel.test.tsx`（4 项）、`SessionStream.test.tsx` | 部分 | 时间线、谱系、权限与追问投递已实现并防重复；缺“停止此子线程”入口（`api.stopDispatch` 已有但未接入 UI）与停止证明展示；真实 bridge 未验证。 |
| 队列面板 | 队列筛选（线程/优先级/仅未读）、分组、排队序号、编辑、撤回、立即发送、错误与忙碌状态 | 旧 `work.html` 的队列增强；`api.editQueueMessage` / `cancelQueueMessage` / `sendQueueMessageNow` 已在 client | 缺失 | `web/src/components/queue/QueuePanel.tsx` 当前直接 `return null`，是明确缺口；旧队列交互尚未迁移。 |
| Stop / Steer / Queue / Immediate / Interrupt | 统一 Composer 选目标、投递方式、优先级、线程/父消息、显式路由、群发与逐目标回执 | `web/src/components/composer/Composer.tsx`；`Composer.test.tsx`（8 项） | 部分 | 已覆盖目标、queue/immediate/interrupt、Provider/模型/Effort 覆盖、Ctrl/Cmd+Enter、错误重试；缺优先级、线程/父消息、显式 agent/worktree 路由、群发与逐目标回执。暂停调度缺失。 |
| 重试 / 换模型 / Handoff | 为失败 Worker 打开重试弹窗，指定 Provider/模型/Effort/主机与补充指令，创建 Portable Handoff | 旧 `sessRetryModal`；`api.retryDispatch` 已在 client | 缺失 | React 无重试/切换模型弹窗，也没有 handoff 入口或交接摘要；`retryDispatch` 尚未接线。 |
| 历史回读与检索 | 有界预览、全文检索、字符偏移、命中高亮、加载更多、跳回会话位置、handoff 预算 | 旧 `sessHistoryModal`；`api.getRunHistory` 已在 client | 缺失 | React 无历史弹窗、搜索结果定位或 handoff 读回视图；仅保留 API 方法。 |
| Inspector：文件树与预览 | 多 Worker 切换、懒加载目录、文本预览、二进制/截断提示、刷新 | `web/src/components/inspector/Inspector.tsx`、`FileBrowser.tsx`；`Inspector.test.tsx` | 部分 · 未验证 | 文件树、过期响应保护、重试、二进制/截断均单测；真实 bridge、大文件性能与 390px 实机交互未验证。 |
| Inspector：Changes / Commits | 本轮/未提交/分支/Commits 范围、提交列表、commit diff、隐藏空白、diff 渲染与查找 | `ChangesPane.tsx`、`review/DiffViewer.tsx`；`Inspector.test.tsx`、`DiffViewer.test.tsx` | 部分 | 范围切换、commits、隐藏空白、折叠与错误重试已实现；缺旧版 diff 内查找；超长 diff 的移动端性能未实测。 |
| 审阅评论 | 选中行/范围评论、指定发送目标与投递模式、评论投递/回复回执、失败保留草稿并复用幂等键 | `ChangesPane.tsx`、`ReviewComments.tsx`、`reviewStatus.ts`；`Inspector.test.tsx`、`ReviewComments.test.tsx` | 部分 | 行选择、评论提交、投递/回复回执、失败重试已实现；评论固定投递给当前 Worker `immediate`，缺旧版目标与投递方式选择。 |
| Push 确认 | 单独确认弹窗，取消不发请求；必须 `confirm: true`；409 明确失败；展示 `pushConfirmedAt` | `web/src/components/review/PushConfirm.tsx`；`PushConfirm.test.tsx`（3 项） | 部分 | 单测覆盖确认/防重复/409；真实 git remote 与 bridge 推送未验证；当前无焦点陷阱。 |
| 邮箱 / 线程 / 优先级 / 未读 / 多 Run | 每 Run 独立消息、线程汇总、优先级、总未读/筛选未读、单条/整线程/全部已读、刷新、Run 切换同步 bridge | `web/src/components/mailbox/MailboxModal.tsx`、`mailboxModel.ts`、`mailbox.css`；`MailboxModal.test.tsx`（13 项） | 部分 · 未验证 | 组件实现覆盖 open 重置、焦点进入/归还、Escape/遮罩/关闭、筛选请求与乱序保护、三种 `mark-read` selector、失败重试、防重复、纯文本安全与空态。真实 bridge 与截图回归未完成；旧版“回复”预填 Composer 未迁移（缺少共享回调契约）。 |
| 远程主机 / 配对 / 设备 / Setup / 放置 | 主机列表、配对服务配置、一次性配对码、设备审批/撤销、项目 Setup、按任务或 2–4 任务派发到主机 | 旧 `sessRemoteModal`；`web/src/components/remote/RemoteHostsModal.tsx`、`api/client.ts` 已有部分远端 API | 缺失 | `RemoteHostsModal.tsx` 在当前基线仍是占位弹窗；`RemoteHostsModal` 无测试。后端能力存在，但 React UI 未交付。 |
| Provider / 模型路由 | 新建 Run 的协调者与 Worker 独立 Provider/模型/Effort、Composer 单次覆盖、运行默认路由展示 | `NewRunModal.tsx`、`Composer.tsx`、`WorkspaceHeader.tsx`；相关测试 | 部分 | 新建与单次覆盖已实现并校验空值；缺旧版 Provider 能力提示、失败 409 真实 bridge 验证、host 维度路由。 |
| 任务列表 / DAG / 看板 | `work.html` 展示任务卡、状态、依赖 ID、规格与结果；独立 `board.html` 为旧看板入口；未见 `work.html` 内 DAG 图 | `SessionStream.tsx` 的 `TaskCard`；`SessionStream.test.tsx` | 部分 | 任务卡与长规格折叠已实现；缺依赖 DAG 图、看板入口、任务归档/筛选与跨任务交互；`board.html` 兼容性未纳入 React。 |
| Stop / 暂停调度 | 顶部“暂停调度/继续”按钮；子线程停止按钮与停止证明 | `api/client.ts` 无对应 start/pause 方法；`ChildThreadPanel.tsx` 无停止按钮 | 缺失 | React 侧栏/顶部无暂停/恢复 Run 调度，Worker 停止未接线。 |
| 远程访问与移动端 | 旧页面提供移动侧栏/右侧 Inspector 抽屉、远程主机入口；移动审批/通知属后续能力 | `workspaceStore.ts`、`sidebar.css`、`global.css`；`web/tests/e2e/run.mjs`（1440/390 冒烟） | 部分 | 侧栏有移动抽屉；但 `web/src/styles/global.css` 在 `max-width: 920px` 直接隐藏 `.ao-inspector-slot`，且头部无移动 Inspector 开关，移动端完全失去文件/Changes 审阅；移动审批/推送/离线队列缺失。 |
| Workbench / 兼容入口 | 旧顶栏 `Workbench` 链接及兼容页面 | `workbench.html` 仍存在，React `WorkspaceHeader` 无入口 | 缺失 | React 工作区无法直接跳回 Workbench；未做路由兼容。 |

## 2. W8 邮箱协议核对结论

- **读取邮箱**：`GET /orchestration/runs/<id>/mailbox` 支持 `threadId`、`unread=1`、`priority`；`priority` 的实际取值仅为 `low`、`normal`、`high`、`urgent`。响应实际字段为 `messages`、`threads`、`count`、`unreadCount`、`filteredUnreadCount`、`filters` 与 `ok`。
- **未读语义**：`list_mailbox` 的 `unreadCount` 是当前 Run 全部队列未读，`filteredUnreadCount` 是当前筛选结果未读；消息行同时返回 `read` 与 `unread`。React UI 采用真实字段，筛选只向 API 传非空参数，并通过递增请求序号忽略乱序响应。
- **已读写入**：`POST /orchestration/runs/<id>/mark-read` 只接受三选一选择器：`{ messageId }`、`{ threadId }` 或 `{ all: true }`；同时传多个 selector 会返回 `bad_read_selector`。本实现严格只发一个字段，不在 body 中夹带筛选对象或未声明字段。
- **当前 bridge Run**：`POST /orchestration/runs/<id>/use` 持久化当前浏览器会话绑定，`GET /orchestration/runs/current` 读取该绑定；无绑定时返回 `no_current_run`。邮箱弹窗切换 Run 时先 `useRun(runId)`，成功后才调用 `onSelectRun(runId)`；失败展示 `role="alert"` 并保持原 Run。
- **剩余跨模块不一致**：`App.tsx` 的侧栏切换路径仍直接调用 store 的 `selectRun(runId)`，没有同步 `api.useRun`；这与旧版全局拦截侧栏切换的行为不一致，需要主线程在共享边界统一处理。
- **不做假功能**：旧版邮箱的“回复”按钮会关闭弹窗并把线程/父消息写入 Composer。当前 `MailboxModalProps` 没有对应回调，且 Composer 当前不支持线程/父消息字段，因此不放置空按钮；待共享契约扩展后接入。

## 3. 设计系统 / 可访问性 / 响应式收口清单（交给主线程）

以下问题仅审计记录，本模块未跨目录修改。

| 优先级 | 位置 | 问题 | 建议 |
|---|---|---|---|
| P0 | `web/src/App.tsx` + `web/src/store/workspaceStore.ts` | 侧栏选 Run 未调用 `api.useRun`；与邮箱弹窗路径不一致，bridge 当前 Run 可能分叉 | 在共享选择动作或 App 回调中统一为“use 成功后 select”，失败保留当前 Run 并提示 |
| P0 | `web/src/components/queue/QueuePanel.tsx`、`web/src/components/remote/RemoteHostsModal.tsx` | 当前仍为占位实现，旧版队列管理与远程主机/配对/Setup/派发现流程不可用 | 合并对应专项分支后补真实浏览器闭环与回归，不以组件存在冒充功能完成 |
| P0 | `web/src/styles/global.css`（`@media max-width: 920px`）、`web/src/components/shell/WorkspaceHeader.tsx` | 920px 以下直接隐藏 Inspector，且无移动端开启入口 | 复用侧栏抽屉模式提供 Inspector 移动抽屉或底部 tab；在 390px 实机/截图验证 |
| P0 | `web/src/components/sidebar/WorkspaceSidebar.tsx` | 移动抽屉打开后未把焦点移入、未限制焦点逃逸、关闭后未显式归还焦点 | 增加 focus trap、初始焦点、Escape 与关闭后焦点归还；补真实 DOM 测试 |
| P1 | `web/src/components/newrun/NewRunModal.tsx` | 同时在 `document` 和 `window` 注册 Escape 监听，事件冒泡时可能重复调用 `onClose`；无焦点陷阱 | 只保留单一监听并做 event 去重；补焦点循环与单次关闭断言 |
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

## 4. 测试与证据现状

- **W8 邮箱组件**：`web/src/components/mailbox/MailboxModal.test.tsx` 共 13 项，覆盖：
  - `open=false`、打开加载、当前 Run / bridge Run、线程与未读汇总、脚本字符串纯文本安全；
  - 线程 / 优先级 / 仅未读筛选参数、乱序响应忽略；
  - 单条 `{ messageId }`、整线程 `{ threadId }`、全部 `{ all: true }` 已读、防重复、失败重试；
  - Run 切换 `useRun -> onSelectRun`、失败不切换、重试、刷新 Run；
  - Escape（焦点在筛选控件内）/遮罩/关闭按钮、焦点进入与归还、空态、长文展开折叠、重开重置。
- **共享组件测试**：`pnpm test` 包含 shell、sidebar、stream、gates、threads、composer、newrun、inspector、review；结论仅限组件/模拟接口层。
- **浏览器冒烟**：`web/tests/e2e/run.mjs` 当前覆盖 1440px 与 390px 页面无横向溢出、新建运行、Inspector 文件/Diff/评论/Push；尚未覆盖邮箱弹窗、队列面板、远程主机弹窗、子线程停止与真实 bridge 状态持久化。
- **未完成验证**：本审计不把真实 bridge 联调、真实多 Run 持久绑定、真实推送、真实远程配对或真实移动审批标记为通过；需要在合并后补独立 E2E/真实 bridge 验证。
