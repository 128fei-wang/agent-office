# GitHub 对标调研：主会话直接派 Worker 与内联 Worker 工作流（v1.89）

> 调研日期：2026-12-19。目的：按用户要求，在写 v1.89 代码前先看 GitHub 同类产品的真实结构与源码，再定实现计划。
> 样本选择标准：桌面/本地优先、并行 coding agents、Git worktree 隔离、审查 diff 后合入的活跃项目。

## 1. 样本与快照

| 项目 | 快照（默认分支） | 规模信号 | 与本版相关的核心模型 |
|---|---|---:|---|
| BloopAI/vibe-kanban | `09576b3e6589abe3ee11d090fc1abd506bc39272` | ~10k+ stars（README 声明 sunsetting，结构仍值得参考） | Kanban issue → Workspace（agent + branch + terminal + dev server）→ review diff + 行内评论发回 agent → PR/merge |
| generalaction/emdash | `bd783fbcc2485d3d9054999e1440501f73d27269` | 6.4k stars；TypeScript/Electron | 每个任务独立 worktree/branch；自动探测 Agent CLI + hooks 追踪状态/通知/恢复；diff、PR checks、merge 同屏；本地 SQLite |
| johannesjo/parallel-code | `03540da331318ad25272c730b1a6b5fd160d7729` | 1.1k stars；Electron + SolidJS | 任务板按「Needs you / Stopped / Working / PR」排序；Ctrl+Tab 跳到下一个等你处理的任务；diff 行内评论回传 agent；Finish 合并或关闭清理 worktree |
| supabitapp/supacode | `2ad98d3afd509b0fbf098059f63f5208678e6063` | 2.4k stars；macOS SwiftUI | worktree 优先；侧栏实时刷新分支/文件/PR 状态并把需要你处理的 worktree 置顶；Agent 存在感徽标 busy / awaiting input / idle；daemon 持久会话 |
| stablyai/orca（本机 1.4.310 + 公开仓库） | 见 `docs/ORCA_ANATOMY.md` | 连续两周榜首（用户反馈） | Run/Task/Dispatch/Message/Gate；`worker-read` 游标日志、`worker-show` 工具/diff/tests/outputTail、`/ask` gate、steer/follow-up、stop/release 证明、Needs You |

## 2. 源码证据

### 2.1 parallel-code（最接近「主会话里集中处理 Worker」的交互）

- `src/components/next-attention-task.ts`
  - `attentionQueue()` 只收集 `['needs', 'stopped']` 两条泳道中未关闭的任务；
  - `nextInQueue()` 在当前任务之后环绕取下一个，`openNextAttentionTask()` 一键跳到下一个需要你处理的任务；
  - `landingPanel()` 优先落到同一类面板；若都是 Agent 终端，则落到正在提问的那个面板。
- `src/components/AttentionTray.tsx`
  - 侧栏顶部固定 `Needs you (N)` 托盘；每条 row 展示任务名、`label`（问题/待验收等）、`detail`、`changes`（自你上次查看后的变化）与相对时间；
  - 点击问题行打开对应任务/面板；点击 `landingState === 'landed_pending_review'` 的验收行直接打开 `DelegationReviewDialog`。
- `src/components/DelegationPanel.tsx`
  - 展示消息投递失败（可单条关闭）、队列中的消息（等待原因 `waitingReason`、预览展开、复制、取消投递、带入 composer）、子任务并发上限与暂停/恢复、staged 子任务更新与已读确认；
  - 所有操作先走后端请求，成功后再改本地 store（失败不改 UI 状态）。
- 其他相关组件路径：`src/components/TaskBoard.tsx`、`TaskBoardCard.tsx`、`DelegationReviewDialog.tsx`、`ChangedFilesList.tsx`、`CompletionReport.tsx`、`FinishDialog.tsx`、`TaskSwitcher.tsx`、`PromptInput.tsx`、`board/`。

### 2.2 Vibe Kanban / Emdash / Supacode

- Vibe Kanban README：workspace 是一次 agent 执行单元，自带 branch/terminal；在 UI 内 review diff、写行内评论并把反馈发给 agent；支持切换 10+ CLI；可创建 PR 并合并。
- Emdash README：Agent 自动探测 + lifecycle hooks 追踪状态/通知/恢复；diff、PR checks、merge 在一个窗口完成；`apps/emdash-desktop/src/renderer/app/workspace.tsx` 是 workspace 主视图入口。
- Supacode README：侧栏把 awaiting input 的 worktree 置顶；agent presence badge 分 busy / awaiting input / idle；通知驱动；会话由 daemon 持有可重连。

### 2.3 Orca（对照基线）

- 已有对象模型：Task/Dispatch/Gate/Message，`worker-read` 游标读取解析后的工具块/文本，`worker-show` 返回 diff/tests/最近 30 条 toolCalls/outputTail，`/ask` 创建 open gate 阻塞任务，`send` 支持运行中打断或完成后续作，`stop`/`release` 有证明。
- Orca 的 UI 结论（`docs/ORCA_ANATOMY.md` §3.4/§3.8/§5）：人只处理 Needs You；其余交给收件箱与自动推进；工作区/侧栏按需要你优先排序。

## 3. 蒸馏结论（table stakes / 150% / 原创 20%）

| 层次 | 能力 | 来源 | Agent Office v1.89 落地 |
|---|---|---|---|
| Table stakes | 主会话直接创建 Worker：选 Agent、任务说明、隔离 worktree | Emdash / Vibe Kanban / Orca | 主会话「派 Worker」面板：一次创建绑定 Run + Task + Dispatch；默认用当前会话工作区；支持 Agent（Claude/Codex）、权限模式、模型 |
| Table stakes | Worker 实时状态卡 | Supacode / parallel-code | 主会话顶部 Worker 条：排队/启动/运行/等待你/待验收/失败/完成/已停止徽标 + 最新工具 + 改动统计 + 耗时 |
| Table stakes | 完整工日志与工具调用 | Orca `worker-read` / parallel-code | Worker 详情抽屉「日志」：游标增量加载（工具块/文本）、搜索、复制、liveness/observation |
| Table stakes | Worker 提问/审批就地回答 | Orca Gate / Vibe Kanban | 抽屉与内联卡展示 open gate：问题、选项、回答输入、提交后刷新；失败/待验收同样就地处理 |
| Table stakes | 追问 / 打断 / 重试 / 停止 | Orca send / parallel-code queued messages | 抽屉支持运行中「打断并发送」与空闲「发送追问」；停止、重试；失败原因与下一步提示 |
| Table stakes | 审阅 diff 后合入或清理 | Emdash / Vibe Kanban / parallel-code Finish | 抽屉展示改动文件与 diff、验收合入（返回是否合入 base/冲突原因）、release 清理 worktree、在任务板打开 |
| 150% | Needs You 置顶与单条直达 | parallel-code AttentionTray / supacode 置顶 | Worker 条按「等待你 → 待验收 → 失败 → 运行中 → 完成」排序；主会话头部显示待处理徽标；点击直达对应抽屉与 gate/验收操作 |
| 150% | 状态与证据同屏 | parallel-code `changes`/CompletionReport | 卡片与抽屉同时给出：状态、最近工具、文件数/diffStat、测试输出摘要、gate 问题、merge 结果 |
| 150% | 失败不丢上下文 | DelegationPanel 失败/等待原因 | 停止证明失败、并发上限排队、启动失败原因、accept 冲突原因都用中文说明并给下一步动作 |
| 原创 20% | 主会话即指挥台 | — | 主会话线程 + Worker 条 + 抽屉三层一体：主 Agent 聊天与并行 Worker 互补；Worker 提问/待验收直接浮到主会话 |
| 原创 20% | 确定性风险与审计联动 | v1.88 | Worker 工具活动继续脱敏；权限/审批与 v1.88 审计链共用规则；只读走查/浏览器鉴权保持边界 |
| 原创 20% | 双入口兜底 | — | 每个 Worker/Run 可跳转旧任务板；旧任务板保留全部高级能力（race/handoff 等） |

## 4. v1.89 实现计划

### 4.1 目标

在主会话内完成「派 Worker → 看进度与日志 → 回答问题 → 追问/打断/重试 → 看 diff → 验收合入/清理」闭环，不再必须切到旧任务板；旧任务板继续兜底和保留高级编排。

### 4.2 非目标

- 不做多仓库统一 worktree 管理、编辑器/终端内嵌（v1.90）。
- 不做统一 Needs You 中心/通知去重（v1.91）。
- 不重构 orchestration 核心；复用既有 Run/Task/Dispatch/Gate/worker-read/toolCalls 数据与鉴权。

### 4.3 数据与接口（后端）

新模块 `session_workers.py`（避免继续膨胀 `bridge.py`，并用回调注入 bridge 现有 worker 启动/解析能力）：

- `GET /agent-sessions/<id>/workers`：返回 `{ok, sessionId, runs: [...], workers: [...], gates: [...], summary: {active, waiting, review, failed, done}}`；
  每个 worker 行含 `dispatchId, runId, taskId, title, specPreview, agentName, status, attempt, createdAt, startedAt, endedAt, elapsedMs, liveness, waitingOnHuman, gateCount, toolCount, toolCalls(最近 5), changedFiles(最多 20), diffStat, tests, outputTail(≤2000), error, failedStage, codeRunId, retryOf, circuitBroken`，全部经脱敏。
- `GET /agent-sessions/<id>/workers/<dispatchId>`：返回 worker 明细（完整 diff、tests、resource、outputTail ≤ 8000、events 首页）。
- `GET /agent-sessions/<id>/workers/<dispatchId>/events?cursor=<n>&limit=<1..100>`：复用 worker-read 语义 `{events, cursor, nextCursor, total, liveness, observation}`。
- `POST /agent-sessions/<id>/workers`：`{title, spec, agentKind?, permissionMode?, model?, effort?, baseBranch?}`，创建绑定 `mainSessionId=<id>` 的 board Run + Task + Dispatch 并启动 Worker；校验：非空标题（≤120）/说明（≤8000）、agentKind 在白名单、工作区属于当前会话工作区或显式传入的有效工作区、Provider 已配置；返回 `{ok, run, task, dispatch, codeRun}`；失败返回中文错误码（`invalid_worker_request`/`worker_start_failed`）。
- 浏览器已鉴权的现有接口继续用于动作：`POST /orchestration/runs/<runId>/messages`（target=dispatchId，模式 queue/interrupt）、`POST /orchestration/gates/<gateId>/resolve`、`POST /orchestration/dispatches/<dispatchId>/stop|retry|release`、`POST /orchestration/tasks/<taskId>/accept`。

### 4.4 前端组件（`web/src/components/mainsession/`）

- `workerUtils.ts`：类型归一化、状态徽标/中文文案、排序（Needs You 优先）、耗时/文件数格式化、日志过滤（搜索）、错误与下一步映射。
- `MainSessionWorkerBar.tsx`：主会话顶部 Worker 条（可折叠；空态不占位），头部显示待处理徽标；卡片展示状态、标题、Agent、最新工具/错误、等待问题、改动统计；点击打开详情；快捷按钮「回答」「验收」。
- `WorkerDetailDrawer.tsx`：宽屏右抽屉、窄屏覆盖层；头部状态/Agent/耗时；操作栏（在任务板打开、停止、重试、释放）；分区：
  - 提问与待验收（open gate 表单 + 验收合入结果/冲突下一步）；
  - 追问/打断（发送按钮、运行中提示打断、结果反馈）；
  - 日志（自动增量加载、搜索、复制、工具块展开）；
  - 改动与测试（文件列表、diff、tests）；
  - 元信息（worktree/branch/codeRun/liveness/重试链）。
- `WorkerDispatchPanel.tsx`：主会话「派 Worker」弹窗/面板：任务标题、说明、Agent（Claude Code/Codex，显示就绪状态）、权限模式（每次确认/自动编辑/自动）、模型（可选）、Base 分支/工作区摘要；提交中/成功/失败中文提示；成功后自动打开 Worker 条并刷新。
- `MainSessionView.tsx`：接入「派 Worker」入口与 Worker 条、抽屉；每 3s 轮询（页面隐藏或会话归档暂停）；Worker 条摘要进入头部「待处理」提示。
- `client.ts`/`types.ts`/`contracts.ts`：新增 `listSessionWorkers/getSessionWorker/getSessionWorkerEvents/dispatchSessionWorker/addTask/dispatchTask/releaseWorker`。

### 4.5 测试与验收

- 后端新增 `tests/test_session_workers.py`：列表聚合排序/脱敏、事件游标分页与 404、派工校验（非法标题/Agent/工作区/Provider）、真实 dispatch 到 fake agent 并写入文件、gate 回答、accept 合入结果、清理；沿用临时 state/临时仓库。
- 前端新增 `workerUtils.test.ts`、`MainSessionWorkerBar.test.tsx`、`WorkerDetailDrawer.test.tsx`、`WorkerDispatchPanel.test.tsx`；扩展 `MainSessionView.test.tsx`。
- 真实浏览器 E2E：新增/扩展真实 bridge 主会话 E2E，用 fake agent 从主会话派 Worker → 看到运行状态与日志 → Worker 提问 gate → 主会话内回答 → 追问 → 验收合入 → 清理；390px 无横向溢出；零控制台错误。
- 全量门禁：check-web、Python 全量、release-gate 3 轮、部署与只读走查（走查只用临时状态执行派工，真实 state 只读）。

### 4.6 风险与缓解

- **bridge.py 行数预算**：全部新路由与逻辑放 `session_workers.py`，`bridge.py` 只注入回调（新增行数控制在预算余量内）。
- **Worker 启动路径差异**：派工必须走与旧任务板相同的校验/启动函数（复用 `_validate_dispatch_selection`/`_start_orchestration_worker` 回调），避免出现两套语义；失败时按现有 `_record_orchestration_start_failure` 记录。
- **轮询压力**：Worker 条只在有活动 Worker 或抽屉打开时轮询，游标增量读 events，列表只取最近工具与摘要。
- **merge 冲突与清理证明**：验收失败展示 `baseMerge` 原因与下一步；release 只对已结算且证明退出的 Worker 可用，失败时展示原因。

## 5. 调研边界

- 仅通过 GitHub 公开仓库（README、目录结构、指定源码文件）与本机 Orca 已知结论；未运行这些竞品，不引用未核实的源码细节。
- Vibe Kanban 已宣布 sunsetting，但其 workspace/review 结构仍作为交互参考；实现以本仓库现有能力与测试基础设施为准。
