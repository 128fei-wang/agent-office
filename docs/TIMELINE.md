# 协作时间线（Collaboration Timeline）

把独立的时间线套件移植进 Agent Office 工作台：查看当前 Run 的多 Agent 协作时间线、导入 Claude Code / Codex 会话 JSONL、以及记录外发/送达/回复/失败/来消息的回执状态机。后端为标准库 Python（`timeline.py`），前端为 React 面板，不引入 Node 运行时依赖。

## 入口

- Header「更多操作」菜单 →「协作时间线…」
- 命令面板（⌘K / Ctrl+K）→「协作时间线」
- 打开后默认加载当前选中的 Run 时间线（`GET /timeline/runs/<runId>`），并列出已导入/回执持久化的会话；左侧「回放源」卡片切换当前运行、已存会话或示例回放。

面板能力（2026-12-21 v2 视觉重做：参考 GitHub `evilmartians/agent-prism` Trace Viewer，方案见 `docs/TIMELINE_REDESIGN.md` §8）：

- **Trace Viewer 表面**：去掉极光/点阵/中轴交替卡片，改为中性 trace 表格表面（只用 `tokens.css` 变量）；顶栏展示标题、会话名/项目/适配器与 4 个紧凑统计（事件 / 已回复 / 未送达 / 总用时）。
- **左侧轨迹栏**：回放源列表（当前运行 / 示例 / 已存会话，支持重命名、删除）与参与者图例（点击聚焦，可与筛选、搜索叠加）。
- **Trace 行 + 共享时间轴**：每行左侧为事件摘要（Agent 头像、标题、类型标签、状态徽标、目标/时间/正文预览/动作 chips/失败原因），右侧为按全会话时间范围定位的迷你耗时条（有持续时间的派发显示区间条，即时事件显示圆点；失败红色、等待空心、进行中带呼吸光环），最右列显示耗时。
- **因果层级**：按 `parentId` 与 `replied/child` 连线生成树形缩进（回复、子会话挂在父事件下），以 1px 折线连接，支持多级嵌套；筛选后父事件不可见时自动提升为根节点。
- **时间概览（ribbon）**：表头共享时间轴刻度（起点/中点/终点时间）+ 可点击事件圆点（按 Agent 着色、失败红色），点击跳转并打开详情；圆点与行内耗时条使用同一时间比例。
- **筛选**：全部 / 已回复 / 未送达 / 进行中 / 待回复（带计数）+ 搜索框（标题/正文/Agent/动作/失败原因）+ 参与者聚焦。
- **事件详情检查器**：点击行 / ribbon 圆点 / 关联连线打开右侧检查器（宽屏为并排侧栏，≤1120px 为覆盖抽屉 + 遮罩），展示状态/时间徽标、回执录入、完整正文、未送达原因、气泡、全部动作、关联连线跳转与元数据；Esc 先关检查器再关弹窗。
- **对话记录抽屉**：工具栏「对话记录」在右侧打开原始消息列表，点击消息定位到对应行并高亮。
- **导入 JSONL**：选择 `.jsonl/.json/.txt` 文件后调用 `POST /timeline/sessions/import`（自动识别 Claude Code / Codex，持久化到 `timeline.json`，服务端脱敏、0600 权限）。
- **示例**：客户端内置示例对话（不写状态）。
- **响应式**：≤900px 左侧栏折叠为顶部横向回放源条；≤860px 行内耗时条移到摘要下方并隐藏表头标签；≤640px 顶栏统计与工具栏换行、检查器全宽覆盖；390px 无横向溢出。`prefers-reduced-motion` 下关闭动画。

## 当前运行时间线适配

`timeline.adapt_run_timeline(snapshot)` 把 `/orchestration/runs/<runId>/transcript` 同源的 orchestration snapshot 转成时间线节点与连线（不落盘，只读）：

| Run 数据 | 时间线节点/连线 |
|---|---|
| Run objective | `user` 节点（你） |
| `messages` 中 `user` | `user` 节点（更新为后续回复的起点） |
| `messages` 中 `coordinator` | `result` 节点（协调者），绿色 `replied` 连线 |
| `dispatch` 状态 `completed` | `outbound`（发给 Agent，状态 `replied`，耗时来自 `startedAt`→`endedAt`/完成消息）+ `reply` 节点；绿色连线带耗时标签 |
| `dispatch` 状态 `failed/stopped/cancelled/timeout/error/superseded` | `outbound`（状态 `failed`，`failReason` 取 error/stopReason/outcome/状态）+ 红虚线边 |
| `dispatch` 状态 `running/active` | `outbound`（状态 `active`，进行中…） |
| `dispatch` 状态 `queued/pending/starting/created` | `outbound`（状态 `waiting`，等待送达…） |
| `workerEvents[dispatchId]`（Worker 日志解析出的工具/文本步骤，每派发最多 24 条、单 Run 最多 80 步） | `tool`（工具调用：名称 + 命令 + 输出摘要，失败标 `failed`）或 `step`（Agent 输出）子节点，`parentId = dispatch:<id>`，时间按派发起止区间插值 |
| 子派发 `parentDispatchId` | `child` 灰边（父派发 → 子派发） |
| `gates` 已解决 | `outbound` 提问（worker → 你，选项作为动作、状态 `replied`，耗时来自 `createdAt`→`resolvedAt`）+ `reply`（你 已回应）+ 绿色连线 |
| `gates` 未解决 | `outbound` 提问（状态 `active`） |
| `messages` 中 `worker_done`/`failure`（未匹配到派发时） | `result` 节点（failure 为 `failed`）；匹配到已有派发时去重跳过 |
| `messages` 中 `system/note/question/answer/completion/tool/approval` 及镜像 gate 消息 | 跳过（避免与派发/Gate 重复） |

节点 ID 前缀：`run-objective`、`dispatch:<id>`、`dispatch-reply:<id>`、`step:<dispatchId>:<n>`、`gate:<id>`、`gate-reply:<id>`、`msg:<id>`。`workerEvents` 由 bridge 的 `_worker_events` 注入（Worker 用 `--output-format stream-json --verbose` 输出日志）；单个派发解析异常会被吞掉，不影响其余节点。

## 回执状态机（Broker）

会话 ID 必须匹配 `[A-Za-z0-9][A-Za-z0-9._:-]{0,119}`。

| 事件 | 必填字段 | 行为 |
|---|---|---|
| `outbound` | `target` | 创建 `outbound` 节点，状态 `waiting`（可带 `messageId/from/title/body/ts`） |
| `delivered` | `messageId` | `waiting` → `delivered`，加 `delivered` 边 |
| `reply` | `messageId` | `waiting/delivered` → `replied`，创建 `reply` 节点并计算 `durationSec`/`durationText`，加绿色 `replied` 边（带耗时 label）；终态拒绝重复回复 |
| `failed` | `messageId`, `reason` | `waiting/delivered` → `failed`，记录 `failReason`，加 `failed` 虚线边 |
| `inbound` | `from`, `body` | 创建 `inbound` 节点（状态 `in`），加蓝色 `inbound` 边 |

非法状态转换或字段缺失返回 422（`code=broker_rejected`）。仅通过浏览器会话 API 调用，当前没有独立 UI 表单。

## HTTP API（均需浏览器会话）

| 方法与路径 | 说明 |
|---|---|
| `GET /timeline/sessions` | 已存会话列表（含 `summary`） |
| `GET /timeline/sessions/<id>/timeline` | 会话完整时间线 `{ok, timeline:{session,nodes,edges,summary}}` |
| `GET /timeline/sessions/<id>/events?since=<ms>` | 增量事件 `{ok, nodes, edges}`（`ts > since` 的节点） |
| `GET /timeline/runs/<runId>` | 当前/历史 Run 的只读时间线（不落盘） |
| `POST /timeline/sessions/import` | 导入 JSONL：`{content, agent?:auto\|claude\|codex, sessionId?, fileName?}` |
| `POST /timeline/broker/<event>` | 回执回调：`{sessionId, receipt:{...}}` 或扁平 `{sessionId, ...}` |

## 存储、限额与安全

- 状态文件：`<BRIDGE_STATE_DIR>/timeline.json`，`0600` 权限、原子替换（`os.replace` + `fsync`），损坏文件自动改名 `timeline.json.corrupt-*` 后按空库启动。
- 节点按会话命名空间隔离（修复原套件全局 node id 跨会话冲突）；会话最多 50 个（超出淘汰最旧 `lastEventAt`），每会话最多 2000 节点/4000 连线。
- 导入限制：≤1,000,000 字符、≤5000 非空行、≤2000 节点；单字段截断（正文 20k、标题 240、动作 400）。
- 所有写入（会话/节点/连线）经注入的脱敏回调处理，读取响应再由 bridge 统一脱敏；不返回任何 token/密钥。
- 原套件内嵌 HTML 使用 `innerHTML` 拼接数据存在 XSS 风险；React 面板全部使用文本节点渲染。
- 原套件 HTTP 服务带 `Access-Control-Allow-Origin: *` 且无鉴权；bridge 路由统一受 Host/Origin + 浏览器会话校验保护，不引入 Node 服务。

## 测试

- `python3 -m unittest tests.test_timeline -v`：10 项（Claude/Codex 适配器、存储持久化/损坏备份/0600、状态机/耗时/连线/汇总、脱敏、限额、Run 适配器、真实 bridge 路由导入/回执/Run 时间线/401/404/422）。
- `web/src/components/timeline/TimelinePanel.test.tsx` 19 项、`timelineUtils.test.ts` 11 项、`timelineApi.test.ts` 3 项、`TimelineHeaderEntry.test.tsx` 2 项（共 35 项）。
- `node web/tests/e2e/real-bridge-timeline.mjs`：真实 bridge + 浏览器 E2E（当前运行时间线、broker 回执/耗时区间条/因果层级缩进、事件详情检查器、对话记录抽屉、UI 导入 JSONL 持久化 0600、示例切换、390px 无溢出、零错误）。
- 视觉对标：v2 参考 `evilmartians/agent-prism` Trace Viewer；v1 历史对标见 `docs/TIMELINE_REDESIGN.md` §1–§7。

## 已知边界

- 只解析 Claude Code / Codex JSONL；其他 Agent 日志需先转换。
- 回执只有 API，没有 UI 录入表单；会话列表/时间线不是实时轮询刷新（提供「刷新」按钮，增量 `/events` API 可供后续接入）。
- 未提供会话删除/重命名 UI；示例对话为前端内置；不跨会话搜索。
- 原套件数据迁移：若需导入原 `.timeline-suite-data.json`，可按会话导出为 JSON 后通过 `POST /timeline/sessions/import` 仅支持 JSONL 文本（JSON store 需脚本转换）。
