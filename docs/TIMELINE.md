# 协作时间线（Collaboration Timeline）

把独立的时间线套件移植进 Agent Office 工作台：查看当前 Run 的多 Agent 协作时间线、导入 Claude Code / Codex 会话 JSONL、以及记录外发/送达/回复/失败/来消息的回执状态机。后端为标准库 Python（`timeline.py`），前端为 React 面板，不引入 Node 运行时依赖。

## 入口

- Header「更多操作」菜单 →「协作时间线…」
- 命令面板（⌘K / Ctrl+K）→「协作时间线」
- 打开后默认加载当前选中的 Run 时间线（`GET /timeline/runs/<runId>`），并列出已导入/回执持久化的会话；左侧「回放源」卡片切换当前运行、已存会话或示例回放。

面板能力（视觉方案与 GitHub 对标见 `docs/TIMELINE_REDESIGN.md`）：

- **Mission Replay 表面**：极光渐变 + 点阵背景、轨道徽标、4 个统计瓦片（事件 / 已回复 / 未送达 / 总用时）、玻璃质感卡片；只用 `tokens.css` 变量，浅色/深色主题一致。
- **时间线画布**：中央发光轴 + 左右交替卡片（≤860px 单列），每个 Agent 一个色相（头像、卡片顶部渐变色条、时间轴节点、连线、概览圆点统一）；状态徽标（已回复/已送达/进行中/未送达/待回复/起点）、动作 chips 与 diff、子会话虚线卡片。
- **时间概览条（ribbon）**：按时间顺序分布的 Agent 彩色圆点，点击跳转并打开详情；左右显示起止时间。
- **连线**：贝塞尔曲线连接卡片内缘；`replied` 绿色实线 + 流动虚线 + 耗时胶囊，`failed` 红虚线，`child` 灰点线，`inbound/delivered` 短连接；选中事件时相关连线加亮加速、无关连线淡化。
- **筛选**：全部 / 已回复 / 未送达 / 进行中 / 待回复（带计数）+ 搜索框（标题/正文/Agent/动作/失败原因）+ 「参与者」图例点击聚焦（可与筛选、搜索叠加）。
- **事件详情检查器**：点击卡片/ribbon 圆点/关联连线打开右侧滑出面板（宽屏为并排侧栏，≤1120px 为覆盖抽屉 + 遮罩），展示完整正文、未送达原因、气泡、全部动作、关联连线跳转与元数据；Esc 先关检查器再关弹窗。
- **对话记录抽屉**：工具栏「对话记录」打开原始消息列表，点击消息定位到对应卡片并高亮。
- **导入 JSONL**：选择 `.jsonl/.json/.txt` 文件后调用 `POST /timeline/sessions/import`（自动识别 Claude Code / Codex，持久化到 `timeline.json`，服务端脱敏、0600 权限）。
- **示例**：客户端内置示例对话（不写状态）。
- **响应式**：≤900px 左侧栏折叠为顶部横向回放源条；≤860px 隐藏 SVG 连线改单列卡片；390px 无横向溢出。`prefers-reduced-motion` 下关闭动画。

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
| 子派发 `parentDispatchId` | `child` 灰边（父派发 → 子派发） |
| `gates` 已解决 | `outbound` 提问（worker → 你，选项作为动作、状态 `replied`，耗时来自 `createdAt`→`resolvedAt`）+ `reply`（你 已回应）+ 绿色连线 |
| `gates` 未解决 | `outbound` 提问（状态 `active`） |
| `messages` 中 `worker_done`/`failure`（未匹配到派发时） | `result` 节点（failure 为 `failed`）；匹配到已有派发时去重跳过 |
| `messages` 中 `system/note/question/answer/completion/tool/approval` 及镜像 gate 消息 | 跳过（避免与派发/Gate 重复） |

节点 ID 前缀：`run-objective`、`dispatch:<id>`、`dispatch-reply:<id>`、`gate:<id>`、`gate-reply:<id>`、`msg:<id>`。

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
- `web/src/components/timeline/TimelinePanel.test.tsx` 10 项、`timelineUtils.test.ts` 6 项、`TimelineHeaderEntry.test.tsx` 2 项。
- `node web/tests/e2e/real-bridge-timeline.mjs`：真实 bridge + 浏览器 E2E（当前运行时间线、broker 回执/流动连线/耗时胶囊、事件详情检查器、对话记录抽屉、UI 导入 JSONL 持久化 0600、示例切换、390px 无溢出、零错误）。
- 视觉对标与设计预算：`docs/TIMELINE_REDESIGN.md`（AgentPrism / React Flow / Langfuse / react-chrono / vis-timeline）。

## 已知边界

- 只解析 Claude Code / Codex JSONL；其他 Agent 日志需先转换。
- 回执只有 API，没有 UI 录入表单；会话列表/时间线不是实时轮询刷新（提供「刷新」按钮，增量 `/events` API 可供后续接入）。
- 未提供会话删除/重命名 UI；示例对话为前端内置；不跨会话搜索。
- 原套件数据迁移：若需导入原 `.timeline-suite-data.json`，可按会话导出为 JSON 后通过 `POST /timeline/sessions/import` 仅支持 JSONL 文本（JSON store 需脚本转换）。
