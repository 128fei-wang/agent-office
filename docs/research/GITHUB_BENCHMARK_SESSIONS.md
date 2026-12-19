# GitHub 对标调研与 v1.87 体验打磨计划

> 调研范围：主会话、多会话管理、会话与任务/Run/Worker 的绑定、工作台内实时活动流与通知、主会话首屏与新建体验
> 调研日期：2026-12-19
> Agent Office 基线：`1.86.0`，本地基线提交 `1a8abfcdf5aa2893567804fafb88055ea134bf24`
> 任务边界：本文只做调研和实现计划，不改代码、不提交、不推送

## 1. 结论先行

Agent Office 的主会话运行时已经够用，v1.87 的短板集中在前端组织方式和工作台信息架构：

1. **会话列表缺少元数据管理闭环**：当前只能按 `updatedAt` 展示、选择和删除式停止，没有重命名、归档/取消归档、搜索、按工作区/注意力筛选；`selectedSessionId` 只存 `localStorage`，不能通过 URL 回到指定会话。
2. **会话历史恢复存在游标语义缺口**：`agent_chat_host.py` 在单页事件被截断时仍把 `nextSeq` 设为全局最新序号，`MainSessionView.tsx` 又直接用该值推进 `lastSeqRef`。超过 1000 条事件后可能静默跳过中间历史，应优先修正。
3. **主会话与 Run/Task/Worker 尚未建立一等关系**：`agent_chat.py` 只注入 `AO_AGENT_SESSION_ID`，`orchestration.py` 的 Run 也没有 `mainSessionId`。用户在主会话里看不到“派生了哪些 Run、哪些 Task/Worker 正在做什么”。
4. **可见活动能力可大量复用，不必重写**：`SessionStream.tsx` 已展示协调者工具、Worker 详情、Gate、Task 列表依赖图；`OrchestrationStore.record_tool()` 已把 Worker `/tool` 上报写入 `toolCalls` 和消息；`RunUpdateStream` 已支持 `/orchestration/runs/<id>/stream` SSE。
5. **通知纯函数已经存在，但 App 尚未接入主会话**：`web/src/utils/notifications.ts` 已实现 `collectMainSessionNotificationCandidates()` 与 `collectAllLocalNotificationCandidates()`，`App.tsx` 目前只对旧 Run `transcript` 调用 `collectLocalNotificationCandidates()`。

5 个开源项目的共同做法可以归纳为 5 点：

- 会话列表只读轻量元数据，完整 transcript 在选中后按需加载。
- 改名/归档等操作先即时反馈，再异步落盘；失败时回滚并允许重试。
- 会话与子任务/子会话通过显式 ID 或父子字段关联，不把父子关系藏在临时 UI 状态里。
- 实时活动以“状态 + 事件/帧 + 游标”驱动，不用全量刷新代替增量同步。
- 首屏优先让用户马上描述任务；配置项渐进展开，启动过程和错误/重试就地可见。

---

## 2. 调研项目与快照

本次通过 GitHub REST API 读取各仓库默认分支 `main` 的树，再读取下列目录和文件源码。以下 commit 为 2026-12-19 读取到的 `main` 提交，路径均位于对应 commit 快照。

| 项目 | GitHub 链接与调研快照 | 选它的原因 |
|---|---|---|
| OpenHands | [OpenHands/OpenHands @ 4e5ed2c921d3](https://github.com/OpenHands/OpenHands/tree/4e5ed2c921d359e05252a5673d521d269f55142a) | 会话标签归档、分页列表、WebSocket 游标回放、启动进度和首屏新建最完整 |
| Cline | [cline/cline @ 9989d14323e8](https://github.com/cline/cline/tree/9989d14323e87ca176c90916100e9437751b9129) | Task history、SDK 事件协调器、TurnState、动作按钮防重复与 Quick Wins 首屏 |
| Roo Code | [RooCodeInc/Roo-Code @ b867ec914575](https://github.com/RooCodeInc/Roo-Code/tree/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16) | 父子任务树、任务元数据缓存与对账、Fzf 搜索、子任务状态恢复 |
| Continue | [continuedev/continue @ 5522c6f44ca0](https://github.com/continuedev/continue/tree/5522c6f44ca0ac3528b37244818fbfa39b5af470) | 轻量 session metadata、日期分组、MiniSearch、内联改名和 Redux 会话恢复 |
| Goose | [aaif-goose/goose @ d7dcf763dfdd](https://github.com/aaif-goose/goose/tree/d7dcf763dfddd8e2fe123320fcee593c555406e6) | SQLite 会话模型、服务端搜索与游标、项目侧栏、状态指示、多活动会话保活、通知适配 |

说明：用户示例中的 `block/goose` 在 GitHub 当前重定向到 `aaif-goose/goose`，本文按实际仓库链接记录。

---

## 3. 横向对照

| 能力 | OpenHands | Cline | Roo Code | Continue | Goose |
|---|---|---|---|---|---|
| 会话/任务数据 | `AppConversation` + 分页 `AppConversationPage` | `SessionHistoryRecord` 映射为 `HistoryItem` | 每任务 `history_item.json` + `_index.json` | 每会话 JSON + `sessions.json` 元数据 | SQLite `sessions`、`messages` 表 |
| 列表展示 | 置顶区、分组/时间线、已归档过滤、分页 | 今天/更早分组、筛选、分页 50 | 父任务 + 可折叠子任务树；搜索时拍平 | 今天/本周/本月/更早分组 | 日期卡片网格、项目侧栏最近 25 条 |
| 重命名 | 卡片/菜单内联编辑，乐观更新，失败回滚 | 未看到独立重命名入口，标题来自首条任务或 metadata | 未看到独立重命名入口 | 历史行内联编辑，加载完整会话后保存 | 列表弹窗改名、侧栏内联改名；流式运行中禁用内联改名 |
| 归档 | 服务端标签 `archived`，旧本地存储迁移到标签；可取消归档 | 未看到归档 | 未看到归档 | 未看到归档 | 后端有 `archived_at` 与 archive/unarchive ACP 方法；本次查看的列表 UI 未暴露归档入口 |
| 搜索 | `searchConversations()` 是分页列表接口，当前调用只传 `limit/page_id/sort_order`，未看到关键词输入 | 服务端 `searchQuery` 子串过滤 + 前端 Fuse.js 模糊匹配/高亮 | 前端 Fzf 对 `task` 文本搜索并高亮，支持当前/全部工作区 | 前端 MiniSearch：精确、模糊、前缀三路合并，按日期分组 | 前端 300ms 防抖，将 `keyword` 传给服务端；SQLite 匹配可见消息文本并预取剩余分页 |
| 历史恢复 | URL `/conversations/<id>` + WebSocket `sync/durable seq` + REST 历史 | `showTaskWithId` 读取 SDK 持久消息或旧任务文件，恢复为当前任务 | 从 `api_conversation_history.json` 与 UI 消息重建 Task，再显示 resume ask | `history/load` 读取完整会话；切换前后台保存当前会话并恢复模型 | ACP `session/load` 重建消息/工具状态；缓存命中直接显示；多活动会话以隐藏 DOM 保活 |
| 会话与任务/Run/Worker 绑定 | `parent_conversation_id`、`sub_conversation_ids`，面板可嵌套显示子会话 | 单活动 task；有本地/Cloud `executionTarget`，未看到 Run/Worker 编排对象 | `rootTaskId/parentTaskId/childIds/awaitingChildId/status=delegated`，子任务完成回流父任务 | 仅 session 与工具调用，没有 Worker 编排层 | `parent_session_id`、`session_type=sub_agent`；子 Agent 可独立成会话 |
| 实时活动 | WebSocket `delta/item_started/item_aborted/durable/transient/sync`；启动任务 500ms/3s 轮询 | `SdkSessionEventCoordinator` 过滤 stale session，翻译消息并发布权威 `TurnState` | 每任务消息文件 + `historyItem` 更新；Webview 流式/等待/完成状态 | Redux `history/isStreaming/toolCallStates`，流式工具栏与 thinking 指示 | ACP 通知适配为消息/工具/状态/token；侧栏显示 error/streaming/unread；子 Agent 进度需手动刷新 |
| 主会话首屏 | “新会话”先选工作区，立即导航到 launch view；显示用户消息与启动步骤，失败可编辑重试 | `WelcomeSection` + 最近 3 条历史 + Quick Wins 模板，点击模板立即 `newTask` | 任务页头部展示任务与上下文；子任务可返回父任务 | `NewSessionButton` + 收藏 slash command 卡片，点击后填入编辑器而非立刻创建 | `Hub` 居中时钟/问候/输入框；首次提交创建 session，显示 Loading 后进入 `/pair` |

---

## 4. 逐项目源码分析

### 4.1 OpenHands

**GitHub 链接**：[OpenHands/OpenHands](https://github.com/OpenHands/OpenHands/tree/4e5ed2c921d359e05252a5673d521d269f55142a)

**查看的路径**

- 存储与状态：`src/stores/conversation-store.ts`、`src/stores/archived-conversations-store.ts`、`src/stores/session-activity-store.ts`
- 会话列表与卡片：`src/components/features/conversation-panel/conversation-panel.tsx`、`src/components/features/conversation-panel/conversation-panel-list-helpers.ts`、`src/components/features/conversation-panel/conversation-card/conversation-card.tsx`、`src/components/features/conversation-panel/conversation-card/conversation-card-context-menu.tsx`、`src/components/features/conversation-panel/conversation-card/conversation-status-badges.tsx`
- 列表与改名：`src/hooks/query/use-paginated-conversations.ts`、`src/hooks/mutation/use-update-conversation.ts`
- API 与类型：`src/api/conversation-service/agent-server-conversation-service.api.ts`、`src/api/conversation-service/agent-server-conversation-service.types.ts`
- 实时事件：`src/contexts/conversation-websocket-context.tsx`
- 启动与新建：`src/components/features/conversation-panel/local-new-conversation-menu.tsx`、`src/components/features/conversation-panel/start-task-card/start-task-card.tsx`、`src/components/features/chat/conversation-launch-view.tsx`、`src/components/features/conversation/conversation-main/conversation-main.tsx`、`src/routes/conversation.tsx`
- 活动与通知：`src/hooks/query/use-start-tasks.ts`、`src/components/conversation-events/chat/event-message-components/session-activity.tsx`、`src/hooks/use-agent-notification.ts`

**真实结构**

- **数据模型**：`AppConversation` 把标题、仓库、分支、模型、执行状态、workspace、`tags`、`parent_conversation_id`、`sub_conversation_ids`、`title_generation` 放在同一列表对象上。分页响应是 `{ items, next_page_id }`。
- **归档与置顶**：列表注释明确说明置顶/归档已迁到服务端标签 `pinned`、`archived`；旧的 `archived-conversations-store.ts` 只用于迁移旧 `localStorage`。`isEffectivelyArchivedConversation()` 将“显式归档”和“运行时缺失且不可恢复”统一为同一归档表现，避免列表、角标和菜单状态不一致。
- **改名**：`useUpdateConversation` 在 `onMutate` 中同时更新分页列表缓存和详情缓存，并立即改 `updated_at`；失败时恢复旧缓存，`onSettled` 再让 query 失效。卡片内直接切换标题编辑态。
- **列表与搜索**：`usePaginatedConversations` 每 30 秒轮询 `searchConversations(limit, page_id, { sort_order: UPDATED_AT_DESC })`。本次查看的 `searchConversations()` 调用没有 `query` 参数，`conversation-panel.tsx` 也没有发现关键词搜索框；这里的 “search” 实际承担分页枚举职责，不应误写成已经具备全文会话搜索。
- **分组与排序**：`conversation-panel-list-helpers.ts` 支持按工作区/仓库或标签分组、按创建/更新时间排序、置顶单独分区、父会话嵌套子会话，以及跨页“Load more”直到可见结果增长。
- **实时活动与恢复**：`ConversationWebSocketProvider` 将帧分为：
  - `delta`：流式文本增量，经 batcher 合并后写入临时槽；
  - `item_started` / `item_aborted`：开始时打开临时流槽，取消时中止；
  - `durable`：带 `seq`、可持久化、推进恢复游标；
  - `transient`：不推进游标的瞬时状态；
  - `sync`：声明回放边界；
  - `error`：保留连接并在会话内显示错误。
  主历史通过 REST 读取，WebSocket 负责后续与回放；`src/routes/conversation.tsx` 用 URL 的 `conversationId` 恢复会话，并把最近选择写入 `last-conversation-store`。
- **新建首屏**：`LocalNewConversationMenu` 在当前列表头直接展开工作区列表，选工作区即创建并导航，创建中禁用重复点击。`ConversationLaunchView` 先渲染用户消息，再展示 `ConversationStartupProgress`；创建失败提供“修改后重试”，不会要求用户回退后重填全部内容。`useStartTasks` 对未就绪启动任务以 500ms/3s 间隔轮询，已 READY 时使会话列表失效，列表用 `StartTaskCard` 显示启动中状态。
- **通知**：`useAgentNotification` 只在状态转入 `AWAITING_USER_INPUT`、`FINISHED`、`AWAITING_USER_CONFIRMATION` 时播放声音，且仅在状态变化时触发；浏览器 tab title 由另一处逻辑更新。

**可借鉴**

- 归档/置顶作为服务端会话元数据，不依赖浏览器本地状态。
- 改名乐观更新、失败回滚，且列表和详情同步更新。
- 可恢复游标、durable/transient 区分、历史分页和启动中占位卡片。
- “创建后立刻显示用户消息和启动步骤”，失败时可以保留原输入重试。
- 会话父子 ID 映射到 Agent Office 的“主会话 -> Run/Task/Worker”。

**不适用**

- OpenHands 的 Cloud sandbox、多后端、组织共享、标签编辑器和 30 秒会话列表轮询不是 v1.87 必须复制的内容。
- 当前 UI 没有真正的标题/正文关键词搜索；不能把接口名当成成熟搜索体验直接照搬。
- 旧 `localStorage` 归档存储仅作为迁移来源，不适合作为 Agent Office 的最终持久层。

**与 Agent Office 的映射**

- `MainSessionView.tsx` 当前 `sessions.map(...)` 的简单列表，升级为 `MainSessionList`，承载搜索、归档切换、分组、内联改名和菜单动作。
- `agent_chat.py` 的 `session.json` 增加 `archivedAt`，对应 OpenHands 的服务端标签状态。
- `MainSessionView.tsx` 的 1 秒增量轮询继续保留；先修正 `nextSeq` 语义，不急于引入 WebSocket。
- `MainSessionWorkPanel` 参考 `sub_conversation_ids` 与启动进度，展示绑定 Run 的实时摘要。

---

### 4.2 Cline

**GitHub 链接**：[cline/cline](https://github.com/cline/cline/tree/9989d14323e87ca176c90916100e9437751b9129)

**查看的路径**

- 数据模型：`apps/vscode/src/shared/HistoryItem.ts`
- 历史控制器：`apps/vscode/src/core/controller/task/getTaskHistory.ts`、`showTaskWithId.ts`、`newTask.ts`、`toggleTaskFavorite.ts`、`apps/vscode/src/sdk/SdkController.ts`
- 历史存储与加载：`apps/vscode/src/sdk/sdk-task-history.ts`、`apps/vscode/src/sdk/sdk-session-history-loader.ts`
- 事件与状态：`apps/vscode/src/sdk/sdk-session-event-coordinator.ts`
- 前端历史：`apps/vscode/webview-ui/src/components/history/HistoryView.tsx`、`HistoryViewItem.tsx`、`HistoryPreview.tsx`
- 首屏与任务 UI：`apps/vscode/webview-ui/src/components/chat/chat-view/components/layout/WelcomeSection.tsx`、`ActionButtons.tsx`、`MessagesArea.tsx`、`apps/vscode/webview-ui/src/components/welcome/SuggestedTasks.tsx`、`apps/vscode/webview-ui/src/components/chat/task-header/TaskHeader.tsx`

**真实结构**

- **数据模型**：`HistoryItem` 包含 `id/ts/task/tokens/cost/model/provider/isFavorited/size/cwdOnTaskInitialization`，并扩展到 `executionTarget`、`cloudStatus`、`cloudRepoUrl/cloudBranch`。标题主要是 `metadata.title` 或首条 prompt 的显示文本，没有独立“会话名”编辑接口。
- **存储与列表**：`SdkTaskHistory` 合并 SDK `SessionHistoryRecord`、旧版 task history 和 Cloud 会话，并按 `updatedAt -> endedAt -> startedAt` 倒序。`SdkController.getTaskHistory()` 接收 `favoritesOnly/searchQuery/sortBy/currentWorkspaceOnly/cloudOnly/limit/offset`，在服务端按标题子串过滤、按费用/token/时间排序，并限制每页最多 100 条。
- **前端搜索与筛选**：`HistoryView.tsx` 默认每页 50 条；当输入搜索时，服务端先过滤，前端再用 Fuse.js 对 `task` 字段做模糊匹配和高亮，并自动切到 `mostRelevant`。同时支持收藏、当前工作区、Cloud、排序和批量删除。
- **历史恢复**：`showTaskWithId` 委托 `SdkController`，`SdkSessionHistoryLoader` 优先读取 SDK 持久消息，失败再退回 classic API history；取到后作为当前任务重新挂载。`showTaskWithId` 还会切回 Chat 视图。
- **事件状态流**：`SdkSessionEventCoordinator.handleSessionEvent()` 首先用 `activeSession.sessionId` 丢弃 stale 事件，然后把 SDK 事件翻译为 `ClineMessage`，更新权威 `TurnState`（`streaming/completed/awaiting_followup/error`），持久化 usage，再把状态发回 webview。取消后的迟到 `turn-complete` 事件被明确识别并忽略。
- **交互防重复与处理中反馈**：`ActionButtons.tsx` 用 `askIdentity` 锁住当前交互，点击后立刻禁用按钮；后端未开始新动作时释放锁以允许重试。`MessagesArea.tsx` 在新任务提交后先放一个“Thinking...”占位行，不等后端先回状态，减少空白等待。
- **首屏与新建**：`WelcomeSection.tsx` 在无活动任务时显示横幅、运行中的 Cloud 任务、`HistoryPreview`（最多 3 条最近任务 + View All）和 `SuggestedTasks`。`SuggestedTasks` 的 Quick Wins 卡片点击后直接 `TaskServiceClient.newTask({ text, images: [] })`。
- **运行中活动**：`TaskHeader` 展示任务标题、工作目录、费用、上下文占用和折叠详情；`MessagesArea` 使用虚拟列表及“滚过首条用户消息后用 sticky 提示跳回”的方式保持长任务可读。

**可借鉴**

- 服务端分页与筛选，前端仅对当前页或短列表做即时搜索，不让每次输入都重扫全部 transcript。
- 历史加载器先读新格式，再兼容旧格式；恢复失败可降级。
- 权威 `TurnState` 驱动按钮和 thinking 占位，不依赖最后一条消息猜测状态。
- 操作点击即锁、后端拒绝即解锁；处理中状态必须同步出现。
- 首屏同时给“最近任务”和“可立即开始的模板”。

**不适用**

- Cline 没有看到会话重命名/归档，不能作为这两项的参考实现。
- VS Code Webview 的 gRPC thunk、Cloud 任务解析与 SDK 抽象成本较高，Agent Office 不应为 v1.87 引入同类大改。
- `mostRelevant` 依赖 Fuse.js 模糊搜索；Agent Office 当前依赖面较轻，先用确定性子串匹配更稳妥。

**与 Agent Office 的映射**

- `MainSessionView.tsx` 的 `handleCreateSubmit` 可参考 Cline 的 `newTask`，创建前立即进入处理中视觉状态，创建后先展示用户第一句话，不让表单一直停留。
- `SessionThread.tsx` 与 `MainSessionView.tsx` 的发送/审批按钮已经有多数防重复 ref；会话改名、归档、通知重试也要使用同一模式。
- `CollectLocalNotification` 已有按事件去重思路，可复用 Cline 的“当前交互锁 + 失败释放”原则处理审批通知。

---

### 4.3 Roo Code

**GitHub 链接**：[RooCodeInc/Roo-Code](https://github.com/RooCodeInc/Roo-Code/tree/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16)

**查看的路径**

- 数据模型与索引：`packages/types/src/history.ts`、`packages/core/src/task-history/index.ts`、`src/core/task-persistence/TaskHistoryStore.ts`
- 任务运行时：`src/core/task/Task.ts`、`src/core/webview/ClineProvider.ts`
- 历史 UI：`webview-ui/src/components/history/HistoryView.tsx`、`TaskItem.tsx`、`TaskGroupItem.tsx`、`TaskItemFooter.tsx`、`types.ts`
- 搜索与分组：`webview-ui/src/components/history/useTaskSearch.ts`、`useGroupedTasks.ts`
- 任务头部与运行态：`webview-ui/src/components/chat/TaskHeader.tsx`、`ProgressIndicator.tsx`、`ChatView.tsx`

**真实结构**

- **数据模型**：`historyItemSchema` 含 `id/rootTaskId/parentTaskId/number/ts/task/workspace/mode/status`，以及委派字段 `delegatedToId/childIds/awaitingChildId/completedByChildId/completionResultSummary`。`status` 是 `active | completed | delegated`。
- **持久化设计**：每个任务的元数据写到 `tasks/<taskId>/history_item.json`，列表读取用 `tasks/_index.json` 作为启动缓存；`TaskHistoryStore` 在进程内加写锁、文件写入用锁，索引延迟 2 秒刷盘，并启动 `fs.watch` 与 5 分钟一次对账，修正磁盘与索引漂移。
- **列表读取与恢复**：`packages/core/src/task-history/index.ts` 的 `readTaskSessionsFromStoragePath()` 先读索引，再扫描缺失任务目录的 `history_item.json`，最后剔除磁盘上不存在的条目。`ClineProvider.getTaskWithId()` 读取 `api_conversation_history.json`，损坏或缺失时返回空历史而不是崩溃；`showTaskWithId()` 对非当前任务调用 `createTaskWithHistoryItem()` 重建，再切回 Chat。
- **搜索**：`useTaskSearch.ts` 在 webview 用 Fzf 对任务文本搜索并高亮，同时支持当前/全部工作区、时间/费用/token/相关度排序。搜索时 `useGroupedTasks()` 不展示树，而把匹配任务拍平并标记 `isSubtask`；结束搜索后恢复父子任务树。
- **父子任务与 Worker 语义**：`delegateParentAndOpenChild()` 先刷新父任务工具结果到 API 历史，再卸载父任务、创建唯一活动子任务，并把父任务写成 `status=delegated`、`delegatedToId=child`、`awaitingChildId=child`；子任务完成后 `reopenParentFromDelegation()` 把结果作为 `subtask_result` 与 `tool_result` 写回父任务，恢复父任务。
- **活动展示**：`Task.ts` 每新增/更新 Cline 消息都会落盘并发出事件，`historyItem` 在消息变化时更新；`ChatView` 以 `isStreaming` 控制消息与输入状态。`TaskHeader` 显示上下文、token、费用与父任务返回入口。
- **删除**：`deleteTaskWithId` 默认递归删除 `childIds`，并清理对应 checkpoint 与任务目录；删除前 UI 计算子任务数量并弹确认。

**可借鉴**

- 任务/子任务的显式父子和等待状态，适合映射 Agent Office 的 Run -> Task -> Worker。
- “元数据索引 + 单对象真源 + 对账”比只扫描大文件稳健；v1.87 可不新建索引，但应保证任何归档/改名先写 session 真源。
- 搜索模式拍平父子结果，普通模式按父任务聚合，避免搜索结果被折叠隐藏。
- 删除/归档带影响说明，不让用户误删子任务。

**不适用**

- Roo Code 没有看到重命名和归档能力。
- 它强制单一活动 Task，委派时先卸载父任务；Agent Office 需要并行 Run/Worker 和隔离 worktree，不能照搬“单活动任务”不变量。
- 它把父子关系直接压进 Task 历史文件；Agent Office 应保留 Run/Task/Dispatch 独立对象，只增加主会话绑定字段。

**与 Agent Office 的映射**

- `orchestration.py` 已有 `Task.parentTaskId`、`spawn_child()`、`dispatch.parentDispatchId`，可直接映射 Roo 的父子状态，不需要新建第二套任务模型。
- `MainSessionWorkPanel` 普通视图按 Run 聚合 Task/Worker，搜索活动时拍平显示 Worker/工具记录。
- `MainSessionView.tsx` 的会话列表不应转成任务树；会话仍是一级对象，绑定 Run 在右侧工作面板展示。

---

### 4.4 Continue

**GitHub 链接**：[continuedev/continue](https://github.com/continuedev/continue/tree/5522c6f44ca0ac3528b37244818fbfa39b5af470)

**查看的路径**

- 类型与存储：`core/index.d.ts`、`core/util/history.ts`
- Redux：`gui/src/redux/slices/sessionSlice.ts`、`gui/src/redux/thunks/session.ts`、`gui/src/redux/thunks/streamResponse.ts`
- 历史 UI：`gui/src/pages/history/index.tsx`、`gui/src/components/History/index.tsx`、`HistoryTableRow.tsx`、`util.ts`
- 首屏与生成态：`gui/src/components/mainInput/belowMainInput/NewSessionButton.tsx`、`gui/src/components/ConversationStarters/ConversationStarterCards.tsx`、`ConversationStarterCard.tsx`、`gui/src/components/mainInput/Lump/LumpToolbar/StreamingToolbar.tsx`、`gui/src/components/gui/TimelineItem.tsx`、`gui/src/components/StepContainer/ThinkingIndicator.tsx`

**真实结构**

- **数据模型**：`Session` 包含 `sessionId/title/workspaceDirectory/history/mode/chatModelTitle/usage`；`BaseSessionMetadata` 只有 `sessionId/title/dateCreated/workspaceDirectory/messageCount`，列表不加载完整消息。
- **持久化**：`HistoryManager` 用每会话一个 JSON 文件 + `sessions.json` 元数据列表。`list()` 过滤旧格式、按创建顺序反转，支持 `workspaceDirectory` 与 `limit/offset`；`save()` 同时写会话文件和更新元数据（标题、工作目录、assistant 消息数）；`delete()` 删除文件并从列表移除。
- **Redux 状态**：`sessionSlice` 保存 `allSessionMetadata`、当前 `history`、`isStreaming`、`toolCallStates`、`mode`、`codeBlockApplyStates`、`compactionLoading` 等。`newSession` 会中止现有流、重置 streaming、恢复目标会话或创建新 UUID。
- **保存与恢复**：`saveCurrentSession` 可先 `dispatch(newSession())`，再保存旧会话引用；新标题优先调用 `chatDescriber/describe`，失败则截取首条用户消息；保存成功后刷新 metadata。`loadSession` 在切换前异步保存当前会话，再拉取目标会话，并恢复 `chatModelTitle`。
- **历史页面**：`History` 用 MiniSearch 分别执行精确、模糊 0.3、前缀模糊 0.2 三路检索，去重后按优先级和分数合并，再按日期分成 Today / This Week / This Month / Older。`HistoryTableRow` 支持 hover 操作、内联改名（加载完整 session 再保存）、删除、Markdown 分享。
- **首屏与生成态**：首页有 `NewSessionButton`；`ConversationStarterCards` 展示收藏的 slash command，点击只是插入编辑器，让用户继续补充上下文，不会无条件立即发请求。生成中 `StreamingToolbar` 立即显示 GeneratingIndicator 与 Stop，`ThinkingIndicator` 只在模型支持且尚无内容时显示。

**可借鉴**

- 轻量 metadata 列表与完整 session 文件分离，列表分页和搜索不被大 transcript 拖慢。
- 内联重命名、日期分组、搜索三档优先级、删除确认。
- 切换会话前在后台保存当前会话，恢复时带模型/模式，不只是换 ID。
- 新建前用可编辑 starter 卡片，把“快速开始”和“补充上下文”结合起来。

**不适用**

- Continue 没有归档、Run/Worker 绑定和可靠的跨会话活动流。
- 它把语言模型标题生成和 slash command 编辑器深度绑定；Agent Office v1.87 不需要新增模型标题调用或编辑器重写。
- 内联改名为了更新标题会完整加载 session；Agent Office 的 `session.json` 本身就是轻量元数据，可直接处理，不需要复制这一往返。

**与 Agent Office 的映射**

- `agent_chat.py` 目前每个会话已有独立 `session.json` 和 `events.jsonl`，方向与 Continue 接近；补 `archivedAt`、改名 API 和筛选参数即可。
- `MainSessionView` 的 `composerDrafts` 已按 sessionId 保存草稿，可继续扩展为按会话恢复滚动/面板状态。
- 搜索、日期/工作区分组和“无结果”文案可放入新 `MainSessionList`，不塞进已 1748 行的 `MainSessionView.tsx`。
- `MainSessionSetupPanel` 已承担复杂配置；首屏可以把模型/Effort/权限折叠到“更多设置”，沿用模板填入第一句话的交互。

---

### 4.5 Goose

**GitHub 链接**：[aaif-goose/goose](https://github.com/aaif-goose/goose/tree/d7dcf763dfddd8e2fe123320fcee593c555406e6)

**查看的路径**

- 会话模型：`ui/desktop/src/types/session.ts`
- ACP 状态与会话控制：`ui/desktop/src/acp/chatSessionStore.ts`、`chatSessionController.ts`、`sessions.ts`、`chatNotifications.ts`、`sessionNotificationAdapter.ts`、`adapter/gooseSessionNotifications.ts`
- 会话列表与搜索：`ui/desktop/src/components/sessions/SessionsView.tsx`、`SessionListView.tsx`、`ui/desktop/src/components/conversation/SearchView.tsx`、`SearchBar.tsx`
- 侧栏与状态：`ui/desktop/src/sessions.ts`、`ui/desktop/src/hooks/useNavigationSessions.ts`、`ui/desktop/src/utils/projectSessions.ts`、`ui/desktop/src/components/Layout/NavigationPanel.tsx`、`SessionIndicators.tsx`、`SessionActionsHeader.tsx`、`SubagentSessionNotice.tsx`
- 多会话与首屏：`ui/desktop/src/components/ChatSessionsContainer.tsx`、`BaseChat.tsx`、`MessageList.tsx`、`LoadingGoose.tsx`、`Hub.tsx`、`LauncherView.tsx`
- 后端模型与搜索：`crates/goose/src/session/session_manager.rs`、`chat_history_search.rs`、`crates/goose/src/acp/server/list_sessions.rs`、`manage_sessions.rs`、`tool_notifications.rs`

**真实结构**

- **数据模型**：`Session` 包含 `id/name/user_set_name/session_type/working_dir/created_at/updated_at/archived_at/project_id/parent_session_id/message_count/last_message_at/last_message_snippet/provider/model/usage/recipe` 等。`SessionType` 有 `user/scheduled/sub_agent/hidden/terminal/gateway/acp`。
- **SQLite 列表查询**：`SessionListFilters` 支持 `types/working_dir/keyword/tags/only_sessions_with_messages`。`list_sessions_matching()` 将消息时间与 `updated_at` 组合为 `sort_timestamp`，并用 `(sort_timestamp, session_id)` 作为 keyset 游标，避免同秒记录丢项。关键词按空格拆词，在可见文本消息上做 `instr(LOWER(text), ?)` 匹配。
- **ACP 列表接口**：`list_sessions.rs` 默认每页 50，游标包含 `sort_at/session_id/filter_hash`，过滤器变化时旧游标失效，避免把搜索词 A 的下一页误用于搜索词 B。另一个全文召回实现 `chat_history_search.rs` 仍在，返回命中消息内容、会话描述、总消息数和最近活动。
- **改名/归档/删除/导出/分叉**：`manage_sessions.rs` 提供 `on_rename_session`（设置 `user_set_name`）、`on_archive_session`（写 `archived_at` 并释放会话）、`on_unarchive_session`、删除、导入导出；Fork 与 truncate 由会话控制器发起。`SessionManager.maybe_update_name()` 通过 `WHERE COALESCE(user_set_name, FALSE)=FALSE` 避免自动命名覆盖用户改名。
- **列表 UI**：`SessionListView.tsx` 使用 300ms 防抖的 `keyword` 调后端，首次加载显示骨架，搜索不重复闪骨架；先取第一页，再在后台预取剩余分页，搜索时切到扁平/全量已加载按日期分组。卡片提供重命名弹窗、复制、删除、导出 JSON/Markdown、在新窗口打开。归档/取消归档在本次查看的该列表 UI 中没有入口，仅后端能力已存在。
- **侧栏与未读**：`useNavigationSessions` 取最近 25 条并按 `workingDir` 项目分组，处理 `SESSION_CREATED/DELETED/RENAMED/STATUS_UPDATE` 事件，并给主动刷新、删除和状态刷新加请求版本以丢弃旧响应。`NavigationPanel` 在侧栏内联改名，流式运行中禁用；`SessionIndicators` 按 `error > streaming > unread` 优先级显示；点击会话清除 unread。
- **多活动会话**：`ChatSessionsContainer` 用 `hidden`/`block` 保留所有活动会话的 `BaseChat`，使后台会话继续收 SSE/ACP 通知并保持状态。这是 Goose 桌面端做法，不是 Agent Office 当前结构。
- **状态/通知适配**：`chatSessionStore` 为每个 session 保存消息、token、notification、progressMessage、chatState、activeRunId、等待用户输入 ID；`sessionNotificationAdapter` 将 `agent_message_chunk/tool_call/tool_call_update/thinking/session_info` 转成状态变化；`gooseSessionNotifications` 单独处理 progress、token usage、message usage。`tool_notifications.rs` 将日志/进度/平台事件/实时 shell 输出附到 `tool_call_update` 的 `_meta.toolNotification`。
- **消息与首屏**：`MessageList` 只显示 `userVisible` 消息，长会话默认展示头 20 + 尾 200 条，搜索快捷键或“Show all”展开。`LoadingGoose` 按 `LoadingConversation/Thinking/Streaming/WaitingForUserInput/Compacting/RestartingAgent` 显示不同文案。`Hub` 居中显示时钟、问候和输入框；首次提交进入 `isCreatingSession`，创建成功后清空草稿并导航到 `/pair`。`SubagentSessionNotice` 明确提示“子 Agent 进度不在此实时显示”，需要按钮手动刷新。

**可借鉴**

- `archived_at`、`user_set_name`、`parent_session_id`、`last_message_at` 等字段直接对应 Agent Office 所需的会话元数据。
- 服务端游标带排序键与过滤哈希，是会话多页列表的正确性防线。
- 项目分组 + 侧栏错误/流式/未读三态，比单纯状态徽章更利于多会话切换。
- 搜索防抖、首次骨架与搜索不闪骨架，以及记录请求版本/序列以丢弃旧响应。
- 新建 Hub 的“提交即创建、创建中即时反馈、保留正在编辑的草稿”。

**不适用**

- Goose 桌面端保留所有活动会话 DOM，并依赖 ACP 通知流；Agent Office 当前是每会话 1 秒轮询，不宜在 v1.87 直接改成多份隐藏 `MainSessionView`，内存和事件连接成本会上升。
- 子 Agent 不实时显示、需要手动刷新，恰好是需要避免的体验，不应照搬。
- 会话列表归档 UI 尚缺，不能把后端存在误写成列表已交付。
- SQLite 全文召回与多类型会话适合大型桌面端，Agent Office 本版仍以目录 JSON + 现有编排存储为准。

**与 Agent Office 的映射**

- `agent_chat.py` 的会话目录结构保留；补充 `archivedAt`、`userSetName` 语义可简化为直接保存用户标题，不需要后台自动命名器。
- `MainSessionWorkPanel` 采用 Goose 的“项目分组 + 状态指示”思路展示绑定 Run，状态优先级设为：需要你处理 > 失败 > 运行中 > 空闲。
- `App.tsx` 本地通知接入可复用 Goose 的“未读由后台状态变化产生、选中即清零”原则，但通知数据库与权限仍走现有浏览器通知封装。
- `MainSessionView` 新建流程参考 Hub：提交后立即显示处理状态和用户第一句话，创建与首条消息发送互不阻塞 UI。

---

## 5. Agent Office 现状与差距映射

### 5.1 当前代码能力

| 现有位置 | 当前能力 | 与目标的差距 |
|---|---|---|
| `web/src/components/mainsession/MainSessionView.tsx:47, 462-529` | 会话事件 1 秒增量轮询，`active=false` 暂停，防重叠请求 | 只处理当前选中会话；启动时忽略 `hasMore`；游标可能跳过被截断页 |
| `MainSessionView.tsx:785-886` | 创建会话、可选标题/模型/Effort/权限/第一句话；创建后发送第一句话 | 表单较长；创建期间没有即时会话线程/阶段提示；创建和首条消息顺序等待 |
| `MainSessionView.tsx:965-1060` | 单列会话列表，状态徽章、排队数、待审批标记 | 无搜索、归档、改名、工作区分组、注意力筛选；列表项是整块 `<button>`，增加嵌套控件前必须改语义结构 |
| `MainSessionView.tsx:1353-1498` | 会话头部、恢复/设置/提交回滚/停止/Diff、线程、Composer | 无重命名/归档；无会话绑定任务入口；无活动抽屉 |
| `web/src/components/mainsession/SessionThread.tsx` | 用户/助手/工具/权限/完成/错误事件；工具结果折叠；审批四态和防重复 | 缺少跨 Run 的 Worker 活动与任务进度聚合 |
| `web/src/components/mainsession/mainsession.css:65-80, 1568-1760` | 220px 侧栏 + 主区 + 可选 Diff 列；900px 以下侧栏横向条 | 新增搜索/菜单/归档区后需重新约束移动端高度和 390px 无溢出 |
| `agent_chat.py:168-177, 590-711` | 每会话 `session.json`，列表按 `updatedAt` 排序，支持按 `workspaceId` 过滤 | 无 `archivedAt`、改名/归档接口、关键词筛选；列表刷新会对每个会话调用 owner 状态 |
| `agent_chat_host.py:281-292` | 会话事件 `events_since(since, limit)`、`hasMore`、`nextSeq` | `nextSeq` 永远返回全局 `self.seq`，截断时前端会跳过缺失页 |
| `orchestration.py:788-834, 1691, 3650-3675` | Run/Task/Dispatch 模型、Run 摘要计数、Worker `/tool` 与 Gate | Run 没有 `mainSessionId`；没有按主会话聚合的公开工作快照 |
| `web/src/components/stream/SessionStream.tsx:346-400, 1425-1700` | 协调者工具、Task 列表/依赖图、Worker 详情、Gate、历史回读 | 组件位于旧 Run 视图；主会话未绑定/嵌入它 |
| `web/src/utils/notifications.ts:469-548` | 主会话待审批通知候选、事件去重、合并旧 Run/工作流入口 | `App.tsx:313-332` 只调用旧 `collectLocalNotificationCandidates(transcript)`，没有传入主会话 |
| `web/src/App.tsx:212, 731-820` | 默认主会话，`?legacy=1` 保留旧视图，导航切换 | 主会话仅内部选中，无 `?session=` 深链；通知点击不能定位具体主会话 |

### 5.2 必须优先解决的正确性问题

`agent_chat_host.py:281-292` 在 `hasMore=true` 时返回：

- `events`：最多 1000 条；
- `nextSeq`：`self.seq`，即全局最新序号；
- `hasMore`：仍有更多。

`MainSessionView.tsx:423-443` 直接把 `response.nextSeq` 写入 `lastSeqRef`。若会话累计 1500 条事件，首次请求拿到 1..1000，却把游标推进到 1500；后续轮询 `since=1500`，1001..1500 永久缺失。OpenHands 的 `durable seq + sync`、Goose 的 keyset cursor 都强调游标必须与本次响应边界一致。

v1.87 的第一项后端修复应是：

- `nextSeq` 改为本次返回事件中最大 `seq`，无事件时回退为请求的 `since`；
- 新增 `latestSeq` 返回全局最新序号；
- `MainSessionView` 在初始加载时按 `nextSeq` 继续拉取，直到 `hasMore=false` 或达到前端保留上限；若仍有更多，显示“历史已截断”状态，不得假装完整；
- 增量轮询只从最后已合并事件的 `seq` 继续，保持 `mergeEvents()` 去重。

---

## 6. v1.87 实现计划

### 6.1 目标

在**不改写 Agent 会话运行时、不重做旧 Run 视图**的前提下，把主会话升级为可靠的多会话工作入口：

1. 用户能在主会话侧栏搜索、按工作区查看、重命名、归档/取消归档，并恢复上次选中的会话；归档与重命名故障可回滚/重试。
2. 主会话可以绑定多个 Run；用户可在主会话的“任务与活动”抽屉中看到 Run/Task/Worker 的实时状态与最近工具活动，并切换到对应 Run。
3. 超过 1000 条事件的历史恢复不丢页、不重复；审批/失败/完成能进入现有本地通知体系，并可在点击后回到对应主会话。
4. 主会话首屏把“工作区 + Agent + 第一句话”前置，模型、Effort、权限折叠为高级设置；提交后立即可见处理态，不等待不相关后台任务。

### 6.2 非目标

- 不新增 Agent 会话 WebSocket/SSE 传输，不替换现有 1 秒轮询；绑定 Run 的实时详情复用现有 `RunUpdateStream`。
- 不做会话正文全文索引、向量检索或跨项目语义搜索；搜索只覆盖会话标题、工作区名和 Agent 名。
- 不做归档自动删除、retention 联动删除或云端同步；归档只是可逆元数据。
- 不对已有 Run 做推断式历史绑定；旧 Run 保持未绑定，仍可从旧视图访问。
- 不做收藏/置顶、标签编辑、拖拽排序、文件夹和多后端切换；这些留给后续版本。
- 不删除或替换 `?legacy=1`、旧任务板、时间线、工作流视图。

### 6.3 数据与接口设计

#### 会话元数据

在 `agent_chat.py` 的 `session.json` 与 `_public_session()` 中增加：

- `archivedAt?: string`：ISO 时间，空表示未归档。
- `title`：用户可改为 1..120 字符；创建时的默认标题回退规则不变。
- 保留现有 `updatedAt` 作为列表排序时间；改名、归档、取消归档成功后更新 `updatedAt`。

不新增独立 `titleSource` 字段，因为 Agent Office 当前没有后台自动改名任务，不存在覆盖用户标题的冲突。

#### API（继续挂在已有 `/agent-sessions` 路由下）

所有端点沿用现有 `agent_chat.handle_http()` 与 `GET`/`POST` 挂载，避免修改 `bridge.py` 新增路由分支：

| 方法与路径 | 请求 | 响应/语义 |
|---|---|---|
| `GET /agent-sessions?workspaceId=&includeArchived=1&query=` | 查询参数均可选 | 默认不返回已归档；`includeArchived=1` 返回全部，并在每项标出 `archivedAt`；`query` 对 `title/workspaceName/agentName` 做大小写不敏感子串匹配。先过滤再查 owner，避免隐藏会话拖慢列表 |
| `POST /agent-sessions/<id>/rename` | `{title}` | 校验非空、去首尾空白、最长 120；幂等：同名直接返回当前会话；404/400 返回现有统一错误结构 |
| `POST /agent-sessions/<id>/archive` | `{}` | 活跃状态 `starting/running/waiting_permission` 返回 409 `session_active`；已归档幂等返回；写入 `archivedAt=now` |
| `POST /agent-sessions/<id>/unarchive` | `{}` | 清空 `archivedAt`；未归档时幂等返回 |
| `GET /agent-sessions/<id>/work?limit=60` | 可选 `limit`，服务端夹在 20..200 | 返回与当前主会话绑定的 Run 摘要、统一活动条目和汇总计数，不返回 token、完整 diff 或原始密钥 |

#### 会话与 Run 绑定

在 `orchestration.py` 增加可空字段 `mainSessionId`：

- 加进 `_run_defaults()`、`create_run()` 与 `public_run()`；
- `create_run` 允许 `mainSessionId`，只做 120 字符规范化和格式校验，不复制会话标题或 token；
- 保持为空时不改变现有 API 行为；
- Run 列表按 `mainSessionId` 过滤由新方法完成，不改 `/orchestration/runs` 旧返回结构。

在 `OrchestrationStore` 新增只读聚合方法 `session_work(session_id, limit=60)`：

- 在锁内筛选 `run.mainSessionId == session_id` 且未删除的 Run；
- 复用 `public_run/public_task/public_dispatch` 的结果，**不直接返回 raw dispatch**；
- 输出：
  ```json
  {
    "runs": [{ "id": "", "objective": "", "status": "", "taskCount": 0, "activeCount": 0, "reviewCount": 0, "updatedAt": "" }],
    "activity": [{ "id": "", "kind": "run|task|worker|tool|gate", "runId": "", "taskId": "", "dispatchId": "", "label": "", "detail": "", "status": "", "at": "" }],
    "summary": { "activeRuns": 0, "activeWorkers": 0, "waitingGates": 0, "failedWorkers": 0 }
  }
  ```
- `activity` 来源限定为公开字段：Run 状态、Task 状态、Dispatch 最近 `toolCalls`、Gate 与 Worker 完成/等待消息；
- `detail` 截断到 500 字符，`toolCalls` 只取最近 5 条、结果最多 500 字符，并经过现有 `_redact_secrets`；
- 输出按 `at` 倒序且总活动数不超过 `limit`。

绑定入口：

- 主会话“任务与活动”抽屉的“新建 Run”按钮打开现有 `NewRunModal`，传入当前 `workspaceId` 与 `mainSessionId`；
- 现有 `CreateRunInput` 增加可选 `mainSessionId`；非主会话入口不传该值；
- `worker /tool`、`/ask`、`/approval`、`/done` 继续写原编排存储，由 `session_work()` 聚合后出现在主会话，不重复写第二份活动日志。

#### 事件游标修正

在 `agent_chat_host.py` 与 `agent_chat.py` 保持以下契约：

```json
{
  "events": [],
  "nextSeq": 1000,
  "latestSeq": 1500,
  "hasMore": true
}
```

- `nextSeq` 只表示本次响应最后一个事件的序号；
- `latestSeq` 只用于显示/判断是否落后，不用于推进增量游标；
- 无事件时 `nextSeq = since`；
- 离线落盘回退路径同样遵循该语义。

### 6.4 文件边界

| 区域 | 文件 | 改动职责 |
|---|---|---|
| 会话后端 | `agent_chat.py` | `archivedAt`、列表过滤、rename/archive/unarchive、`work` 路由、编排工作 getter 配置 |
| 会话宿主 | `agent_chat_host.py` | `events_since()` 游标语义；覆盖超 1000 条事件的测试辅助 |
| 编排后端 | `orchestration.py` | Run `mainSessionId`、`session_work()` 只读聚合与脱敏截断 |
| Bridge 接线 | `bridge.py` | 只在 `agent_chat.configure()` 增加 orchestration getter，控制在 3 行以内，不新增路由分支 |
| API 类型/客户端 | `web/src/api/types.ts`、`web/src/api/client.ts` | `archivedAt`、列表 query、rename/archive/unarchive、work 快照、`CreateRunInput.mainSessionId` |
| 主会话列表 | 新 `web/src/components/mainsession/MainSessionList.tsx`、`sessionListUtils.ts` | 搜索、工作区/注意力筛选、归档视图、分组、内联改名、动作菜单与 ARIA 状态 |
| 任务活动面板 | 新 `web/src/components/mainsession/MainSessionWorkPanel.tsx`、`sessionWorkUtils.ts` | 绑定 Run 列表、活动时间线、状态汇总、空/加载/失败/重试、点击切换 Run |
| 主会话编排 | `web/src/components/mainsession/MainSessionView.tsx` | 只负责加载、选中、动作调用、轮询、绑定面板与菜单接线；避免继续堆大文件 |
| 跨组件状态 | 新 `web/src/components/mainsession/mainSessionActivityStore.ts` | 为主会话通知提供只读 sessions/events 快照，避免让 `App` 轮询接口 |
| App 接线 | `web/src/App.tsx` | 改用 `collectAllLocalNotificationCandidates()` 接入主会话通知；保留现有通知权限/开关 UI |
| 样式 | `web/src/components/mainsession/mainsession.css` | 新列表/活动面板/移动端布局；不修改全局样式 token |
| 后端测试 | `tests/test_agent_chat.py`、`tests/test_orchestration.py` | 改名/归档/列表过滤/游标/绑定/脱敏/幂等测试 |
| 前端测试 | `MainSessionView.test.tsx`、新 `MainSessionList.test.tsx`、`MainSessionWorkPanel.test.tsx`、`sessionListUtils.test.ts`、`sessionWorkUtils.test.ts`、`notifications.test.ts` | 四态、防重复、失败回滚/重试、移动宽度、通知候选 |
| 真实浏览器 E2E | `web/tests/e2e/real-bridge-main-session.mjs` 或新增 `real-bridge-main-session-p1.mjs` | 真实 bridge + fake CLI + 临时工作区，真实 DOM 点击与截图 |
| 文档 | `docs/AGENT_SESSION_API.md`、`docs/MAIN_SESSION.md`、`docs/ACCEPTANCE.md`、`CHANGELOG.md` | 实现完成后同步契约、操作说明和验收证据；本轮调研不改这些文件 |

### 6.5 分步执行

#### 步骤 0：先锁事件游标契约

1. 修改 `agent_chat_host.py:events_since()`，拆分 `nextSeq` 与 `latestSeq`。
2. 修改 `agent_chat.py:_events_for()` 的 owner 与磁盘回退两条路径，返回相同字段。
3. `MainSessionView` 初始加载按页补齐，使用 `latestSeq` 只做“正在补齐”提示，不再推进游标。
4. 单测覆盖 0 条、恰好 1000 条、1500 条、2500 条，断言无 seq 间隙且无重复。

退出条件：会话有 1500 条历史事件时，首次恢复必须最终显示最新的 1500 条中前端保留窗口内的连续事件，不能从 1..1000 直接跳到 1500..。

#### 步骤 1：会话元数据与管理 API

1. 在 `_create_session()` 初始化 `archivedAt: ""`；旧 `session.json` 读取时缺省即视为未归档，不做迁移写放大。
2. 实现 `_rename_session()`、`_archive_session()`、`_unarchive_session()`，使用 `_LOCK` + `_write_session()` 原子落盘。
3. `_list_sessions()` 增加 `include_archived/query` 参数，默认过滤归档；关键词匹配标题、工作区名、Agent 名。
4. `handle_http()` 增加三个 POST 子路由和 `work` GET 子路由；不要增加 PATCH/DELETE 方法，以免触碰 Bridge 方法分发。
5. 返回的 `_public_session()` 增加 `archivedAt`，仅非空时输出或统一输出空串；前端类型兼容二者。

退出条件：API 测试覆盖成功、同名幂等、空标题 400、运行中归档 409、归档隐藏/显示、取消归档、跨进程冷启动后状态仍存在。

#### 步骤 2：Run 绑定与主会话工作快照

1. `orchestration.py` 为 Run 增加 `mainSessionId` 默认/创建/公开字段。
2. 增加 `session_work(session_id, limit)`，复用公开序列化方法，不读取/返回 `token`、`coordinatorToken`、`session_api_key` 和完整 diff。
3. `bridge.py` 在 `agent_chat.configure()` 传入 orchestrator getter，保持新增行数不超过 bridge 预算。
4. `agent_chat.py` 的 `/agent-sessions/<id>/work` 校验 session 存在后调用 getter；编排模块不可用时返回 `{ok:true, runs:[], activity:[], summary:zero, unavailable:true}` 或 503，二选一并写入契约。建议 503，前端显示可重试错误而不是把“不可用”伪装成空。
5. 在旧 `CreateRunInput` 路径透传 `mainSessionId`，现有不传的调用保持空值。

退出条件：绑定两个 Run 后 `work` 只返回这两个；Worker `/tool` 结果经脱敏/截断成为活动；传其他 session ID 看不到该 Run；旧 Run 不报错。

#### 步骤 3：拆出可测试的会话列表

1. 新建 `sessionListUtils.ts`：
   - `filterSessions()`：归档过滤、`query` 匹配、注意力筛选；
   - `groupSessionsByWorkspace()`：组内保持 `updatedAt` 倒序；
   - `nextSelectedSessionId()`：当前选中被隐藏/归档时，优先保留合法当前项，否则 URL session，再否则第一项。
2. 新建 `MainSessionList.tsx`：
   - 顶部：搜索框、清空按钮、`全部/已归档` 切换、结果计数；
   - 列表项根节点从 `<button>` 改为非按钮容器，主内容区用按钮/链接语义，菜单按钮与内联输入为兄弟元素，避免嵌套交互元素；
   - 每项提供“更多”菜单：重命名、归档或取消归档；
   - 内联改名支持 Enter 保存、Escape 取消、失焦取消；提交中 `aria-busy` 且输入/动作禁用；失败保持原值并显示“重试”；
   - 已归档项降低对比度并显示“已归档”，不显示待审批误导徽章。
3. `MainSessionView` 仅传入 `sessions/selectedId/loading/error/action states` 和回调。

退出条件：纯函数测试和组件测试覆盖搜索无结果、工作区排序、归档切换、焦点顺序、Escape、防重复提交。

#### 步骤 4：主会话接线、URL 恢复与改名/归档四态

1. `MainSessionView` 增加动作状态：
   - `renamingById`、`archiveInFlightIds`、`archiveErrorsById`、`renameErrorsById`；
   - 所有动作用 `Set` 或 Map 防重复，而不是单一全局 `busy`，允许对会话 A 操作时仍可查看会话 B。
2. 改名成功后同步 `sessions` 与 `selectedSession.title`；失败保留编辑草稿并提供重试。
3. 归档成功后从当前列表移除或移入“已归档”过滤；如果归档的是当前会话，选择下一项；取消归档则从归档列表移除并恢复。
4. `selectedSessionId` 读取优先级改为：URL `?session=`、当前合法值、`localStorage`、列表首项；选中变化时用 `history.replaceState` 更新 `?session=`，不新增页面路由。
5. 已归档会话的线程保持只读可查看；Composer、恢复、继续发送禁用，顶部提供“取消归档后继续”。
6. 主会话初始加载仍与 Agents 并行，但列表刷新使用请求 generation，旧响应不能覆盖刚完成的改名/归档。

退出条件：重命名/归档按钮在点击后立即显示处理中；成功后列表、头部、URL 一致；失败回滚且可重试；连续双击只发一次请求。

#### 步骤 5：任务与活动面板

1. 新建 `sessionWorkUtils.ts`：
   - 将 `work.runs/activity/summary` 规范化为可渲染项；
   - 状态优先级：`waiting_gates > failed > active > done > idle`；
   - 活动文案映射：`run_created -> 创建 Run`、`worker_tool -> Worker 工具`、`worker_ask -> Worker 提问`、`worker_done -> Worker 完成` 等，只映射已定义 kind。
2. 新建 `MainSessionWorkPanel.tsx`：
   - 入口位于主会话头部“任务与活动”，在宽屏右抽屉展示；900px 以下改为覆盖层，640px 以下全宽；
   - 顶部显示汇总芯片：运行中、待处理、失败；
   - 上半区列出绑定 Run，显示目标、Task 完成数、活跃 Worker、待验收数；
   - 下半区显示最近活动时间线，工具活动可展开查看已脱敏的短输出；
   - “新建 Run”打开现有 `NewRunModal` 并带入 `mainSessionId/workspaceId`；
   - “在任务板打开”调用现有 `onOpenLegacyRun` 并选中该 Run，保留完整详情能力。
3. 数据刷新：
   - 面板可见且当前会话活跃时每 2 秒拉 `/work`，空闲 5 秒；
   - 页面隐藏、`active=false`、面板关闭时停止；
   - 请求有 in-flight 防重叠与 generation；失败保留上次快照并显示重试条；
   - 用户选中某个绑定 Run 时，用现有 `RunUpdateStream` 订阅该 Run SSE 并触发 `/work` 刷新；
   - 主会话发送、创建、停止不得等待 `/work` 返回；活动面板独立异步刷新。
4. 不直接嵌入完整 `SessionStream`，避免右侧窄栏承载旧任务板全部复杂控件；保留“在任务板打开”作为完整详情入口。

退出条件：真实 Worker 调用 `/tool` 后 2 秒内活动面板出现工具名和摘要；失败重试、无绑定空态、Run SSE 重连后状态可收口；面板不会重叠触发多个请求。

#### 步骤 6：主会话通知与未读

1. 新建 `mainSessionActivityStore.ts`，仅存：
   - `sessions: AgentSessionSummary[]`；
   - `eventsBySession: Record<string, AgentEvent[]>`，每会话最多 2000 条；
   - `selectedSessionId`、`setSessionSnapshot()`、`setSessionEvents()`。
2. `MainSessionView` 在列表加载/更新、事件合并和选择变化时批量写入该 store；只对 `waiting_permission` 的后台会话按需拉一次事件，避免为所有历史会话轮询。
3. `App.tsx` 的通知 effect 改为：
   ```ts
   collectAllLocalNotificationCandidates({
     transcript,
     mainSessions: snapshot.sessions,
     sessionEvents: snapshot.eventsBySession,
     maxCandidates: 5
   })
   ```
   继续沿用现有权限检查、开关、`seenNotificationKeys` 和失败不标记已见的逻辑。
4. 通知 `onclick` 可聚焦窗口并写入 `?session=<id>`/`?view=main`；如果当前在旧 Run 视图，则切换到主会话。
5. 会话列表新增小型“需要你处理”标记；点击会话后清除该会话未读，不把旧 Run 的 `unreadCount` 混入主会话。

退出条件：后台会话进入 `waiting_permission` 时，开启通知可看到一条通知且重复轮询不重复弹；点击通知打开对应会话；权限拒绝/不支持时按钮与错误状态保持现有行为。

#### 步骤 7：首屏渐进展开与启动反馈

1. `MainSessionView` 无会话时：
   - 保留 `工作区`、`Agent`、`第一句话` 为首屏主区；
   - 将 `标题`、`模型`、`Effort`、`权限模式` 放入可展开的“更多设置”，显示当前权限模式摘要，默认 `auto-edits` 不增加点击成本；
   - 保持 4 个快捷模板，点击只填输入并聚焦，不自动提交。
2. 点击“创建并开始”后：
   - 按钮立即进入 `创建中…`，所有表单控件禁用，`createInFlightRef` 防重复；
   - 在当前舞台显示一个本地“正在启动会话”阶段卡，步骤固定为 `创建工作区会话 -> 启动 Agent -> 发送第一句话`；
   - 创建成功后立刻切到会话线程并显示用户气泡；首条消息发送失败只在该会话 Composer 上方显示错误与重试，不回滚已创建会话；
   - 创建失败保留表单与第一句话，显示中文错误和重试。
3. 首屏标题只做短说明，不添加营销文案或教程段落。

退出条件：无需展开高级设置即可完成常见创建；创建中、成功、首条发送失败/重试都有真实 DOM 反馈，按钮不能被二次点击。

### 6.6 验收方案

#### 后端自动化

执行：

```sh
python3 -m unittest tests.test_agent_chat tests.test_orchestration
python3 -m unittest discover -s tests -p 'test_*.py'
```

必须覆盖：

- 改名/归档/取消归档的 200、400、404、409、幂等和落盘持久化；
- 默认隐藏归档、`includeArchived=1` 返回、关键词匹配标题/工作区/Agent；
- 1500/2500 条事件下 `events_since()` 的 `nextSeq/latestSeq/hasMore` 与无间隙恢复；
- `mainSessionId` 持久化、`session_work()` 仅聚合绑定 Run、工具/消息脱敏截断；
- 公开响应不包含 `token`、`coordinatorToken`、`session_api_key`、完整 diff。

#### 前端单测

执行：

```sh
cd web && pnpm test -- --run src/components/mainsession src/utils/notifications.test.ts
```

必须覆盖：

- `sessionListUtils` 搜索、排序、分组、归档切换、选中回退；
- `MainSessionList` 改名与归档的初始、处理中、成功、失败/重试、重复点击；
- `MainSessionWorkPanel` 加载、空态、失败重试、状态优先级、活动文案与展开；
- 通知候选对主会话权限事件的去重、失败不标 seen、点击定位；
- 原 `MainSessionView.test.tsx` 18 项全部回归通过。

#### 真实浏览器回归与截图

沿用 `web/tests/e2e/real-bridge-main-session.mjs` 的真实 bridge、临时 state、临时 Git 仓库和 fake CLI 路径，新增一条 P1 E2E；所有控件必须用真实 DOM 点击/输入触发生产代码：

1. **搜索与空态**：创建 3 个不同工作区/标题的会话，输入关键词显示匹配项；输入不存在词显示“无匹配结果”，清空恢复全量。
2. **改名四态**：
   - 初始：标题 A；
   - 处理中：点击保存后立即出现 `aria-busy`/“保存中”与禁用，双击只发一次请求；可用浏览器路由延迟一次网络请求以稳定捕获处理中；
   - 成功：列表、头部、`?session=` 同步更新；
   - 失败/重试：对超长标题触发真实后端 400，显示错误并保留输入，改为合法标题后重试成功。
3. **归档四态**：
   - 初始：未归档，菜单显示“归档”；
   - 失败/重试：运行中会话归档触发真实 409，显示原因，不移动卡片；
   - 处理中/成功：停止后归档显示忙碌，随后从默认列表移除并可切到“已归档”找回；
   - 取消归档：恢复后回到正常列表，刷新页面状态保持。
4. **会话切换与恢复**：刷新页面后从 `?session=`/`localStorage` 恢复同一会话；归档当前会话后自动选中下一项；超过 1000 条事件使用 fake CLI 生成，验证无漏页。
5. **Run/Worker 活动**：在主会话创建绑定 Run，派发 fake Worker 调用真实 `/tool`；2 秒内活动面板出现工具条目，Worker 完成后状态更新；停止/重连不重复显示同一条。
6. **通知**：在测试浏览器授予通知权限，后台会话进入 `waiting_permission` 后只产生一条通知；点击通知切回对应会话。若浏览器环境不支持权限，则记录该环境边界，不伪造通过。
7. **响应式与可访问性**：1440、1024、390 宽度无横向溢出；搜索、更多菜单、改名输入、归档按钮键盘可达；无控制台/页面错误。

截图至少保存：

- `docs/screenshots/v1.87-main-session-sessions-1440.png`
- `docs/screenshots/v1.87-main-session-work-activity-1440.png`
- `docs/screenshots/v1.87-main-session-rename-error-390.png`
- `docs/screenshots/v1.87-main-session-onboarding-390.png`

#### 全量门禁

实现阶段最终执行：

```sh
scripts/check-web.sh
scripts/check-lines.sh
```

并记录 `tests/test_agent_chat.py`、`tests/test_orchestration.py`、前端测试和真实浏览器 E2E 的数量与结果。本文是只读调研，本次未执行上述实现验收。

### 6.7 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| `bridge.py` 行数预算只剩约 15 行 | 新增路由或配置过多会触发门禁 | 所有新端点走已有 `/agent-sessions` GET/POST 挂载；Bridge 只增加 orchestration getter，执行 `scripts/check-lines.sh` |
| 事件游标修复改变响应语义 | 现有调用方可能依赖旧 `nextSeq` | 保留字段名，新增 `latestSeq`；全局搜索所有消费方并补兼容测试；`hasMore` 显式处理 |
| 主会话并发操作互相干扰 | 同时操作多会话时全局 busy 会锁死界面 | 使用按 sessionId 的 in-flight Map/Set；列表请求加 generation，旧响应不得覆盖新写入 |
| 后端归档与运行态竞态 | 运行中的会话被隐藏，用户找不到正在执行的工作 | 服务端对活跃状态返回 409；前端在运行中禁用归档并说明原因；取消归档可恢复 |
| 活动快照泄漏 token 或命令输出 | `/work` 聚合扩大暴露面 | 只调用 `public_*` 序列化，白名单字段，显式删除 token，截断并复用 `_redact_secrets` |
| 列表/活动高频轮询 | 本地 bridge 请求堆积、页面卡顿 | 1 秒会话事件与 2/5 秒工作快照分离；in-flight 防重叠、generation 去旧响应、页面隐藏停止、仅面板可见时轮询 |
| 列表项嵌套按钮无效 HTML | 键盘/点击事件互相冒泡，改名误触选中 | 列表项根节点改非按钮容器，主点击区与更多菜单为兄弟元素；RTL 键盘测试 |
| 移动端横向滚动条增加 | 390px 溢出 | 搜索/筛选行 `flex-wrap`，列表卡片保持 190/210px，活动抽屉全宽覆盖；真实 390px 截图 |
| 通知重复或点击不到具体会话 | 用户被反复打扰，通知价值下降 | 使用 requestId 稳定 key；失败不写 seen；只对后台 `waiting_permission` 触发；通知点击写 `?session=` |
| 历史 Run 没有绑定信息 | 旧数据看起来“丢失” | 默认不推断、不伪造绑定；旧 Run 继续在旧 Run 视图和 `/orchestration/runs` 可见；文档明确绑定从 v1.87 起生效 |

---

## 7. 具体交互改进建议

以下建议按优先级排列，前 4 项建议直接纳入 v1.87。

### 建议 1：主会话侧栏变成“会话中心”，但保持窄而安静

- 初始：列表头下的搜索框、`全部/已归档` 切换、结果数；宽屏 220px 仍是一列。
- 每条会话显示：标题、Agent/模型、工作区、相对时间、当前状态；等待审批/失败使用单一强提示角标，不再堆多个视觉标签。
- “更多”菜单收纳重命名、归档/取消归档；重命名走内联输入，不弹大表单。
- 归档成功后提供短暂“已归档，撤销”提示；不再弹额外确认，因为操作可逆。
- 借鉴：OpenHands 的标签式归档、Continue 的内联改名、Goose 的项目/注意力状态；不引入 OpenHands 的重型多级筛选器。

### 建议 2：首屏默认只问“在哪做、用谁、要做什么”

- 首屏主区固定显示工作区、Agent、第一句话和快捷模板。
- 标题、模型、Effort、权限模式放入“更多设置”；摘要行显示“自动接受文件编辑（推荐）”，本地持久化上次选择。
- 点击快捷模板只填文案并聚焦输入，不自动创建；点击“创建并开始”后立即显示启动阶段和用户第一句话。
- 借鉴：Cline 的 Quick Wins、Goose Hub 的提交即创建、OpenHands 的 launch view 失败编辑重试。

### 建议 3：在主会话右侧加入“任务与活动”工作抽屉

- 头部“任务与活动”按钮带汇总徽标，例如“2 运行中 · 1 待处理”。
- 抽屉顶部是绑定 Run 列表；下方按时间倒序展示最近活动：
  - `主会话`：发送、工具调用、审批、完成；
  - `Run`：创建、状态变化；
  - `Task`：开始、完成、待验收；
  - `Worker`：工具名与摘要、提问、审批、完成/失败。
- 每条活动可点击聚焦对应 Run；展开只显示脱敏、截断后的短输入/输出。需要完整 transcript 时再点“在任务板打开”。
- 新活动出现在当前滚动位置上方时显示“有 N 条新活动”跳转按钮，不强制抢滚动位置；借鉴 Cline 的 `StickyUserMessage` 和 Continue/Goose 的长内容可读性处理。

### 建议 4：审批通知必须能“一键回到那一条会话”

- 会话列表显示“等待审批”角标，后台会话产生通知后侧栏出现未读点；选中会话即清除未读。
- 通知点击后切到主会话并选中对应 `?session=`；如果浏览器已拒绝通知，页面内仍在会话列表显示待处理，不依赖系统通知作为唯一入口。
- 对同一 `requestId` 只通知一次；审批完成后不补发、不重复提醒。
- 借鉴：Goose 的 `error > streaming > unread` 侧栏状态、OpenHands 的状态跃迁触发通知；不照搬 Goose 对所有活动都做隐藏多 DOM 保活。

### 建议 5：切换会话时恢复“工作上下文”，不要只换消息数组

- 除 Composer 草稿外，保存每个会话的：
  - 当前滚动位置/最后已读事件 seq；
  - 展开的工具/审批结果 key；
  - 是否打开“改动”或“任务与活动”抽屉；
  - 上次选中的绑定 Run。
- 使用 `sessionStorage`/按会话 Map，避免多个隐藏 `MainSessionView` 同时轮询；刷新或从通知回来时仍能落回用户刚才的工作位置。
- 借鉴：Goose 的会话级 snapshot 与 Continue 的 session 恢复；实现成本低于 Goose 的多活动会话常驻挂载。

### 建议 6：把“归档”做成低风险整理动作

- 归档只影响默认可见性，不删除事件、检查点或 Run；
- 归档列表里明确显示“已归档”，可直接取消归档；
- 归档运行中会话返回可操作解释：“会话仍在执行，停止或等待完成后再归档”，不在后台偷偷停止 Agent；
- 借鉴：OpenHands 的显式归档与 Goose 的 `archived_at` 数据模型；不采用“删除即归档”。

---

## 8. 调研边界与复核说明

- 上述实现细节均来自本文列出的 GitHub 源码路径；没有把 README、测试名或按钮文案当成未读源码功能的证明。
- 对未找到的功能明确记为“未看到”，包括 Cline 的重命名/归档、Roo Code 的重命名/归档、Continue 的归档、OpenHands 当前 UI 的关键词搜索、Goose 列表 UI 的归档入口。
- 本调研不判断这些项目线上部署版本或未合并分支行为，只对应表中 pinned `main` commit。
- 本次没有修改 Agent Office 代码，只新建本调研文档；没有 commit/push，也没有运行实现阶段测试。
