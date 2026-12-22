# 协作时间线视觉重做：GitHub 对标与设计计划

> 背景：第一版把独立时间线套件「功能正确」地搬进了工作台，但视觉仍是白底卡片 + 细竖线 + 长交叉绿线的调试列表，缺少层次、节奏和“看回放”的吸引力。本文先做 5 个 GitHub 公开项目的横向对标，再给出完整重做方案，最后按方案实现并验证。

## 1. 选样标准

1. 与「多 Agent 轨迹 / 时间线 / 节点连线」直接相关，有可借鉴的视觉或交互模型；
2. 有明确的社区规模或垂直领域代表性（star 数、活跃度以 2026-12-17 GitHub 搜索为准）；
3. 只借鉴模型与视觉原则，不引入新 npm 运行时依赖（工作台前端仍是 React + TS + 纯 CSS/SVG）；
4. 必须能落到工作台现有 `tokens.css` 明暗主题与 1120px 弹窗尺寸内，并支持 390px 移动端。

## 2. 五个对标项目

| # | 项目 | 规模/语言 | 核心模型 | 借鉴 | 放弃 |
|---|---|---|---|---|---|
| 1 | [evilmartians/agent-prism](https://github.com/evilmartians/agent-prism) | 414★ · TypeScript | AI Agent trace 组件：`TraceList` 侧栏 + `TreeView` 层级 span + `DetailsView` 详情（Attributes/Input/Output/Thinking/Todos/Raw）+ 状态点/时长/Token/Cost 徽标 + 搜索与折叠 | 三栏式 trace viewer 信息结构；状态点 + 软徽标；选中事件后右侧滑出详情检查器；原始对话作为独立抽屉；搜索过滤 | 依赖 Tailwind/Radix/Resizable 面板；纯树形 span 不适合对话/派发/回复的叙事顺序；Alpha API 不稳定 |
| 2 | [xyflow/xyflow](https://github.com/xyflow/xyflow)（React Flow） | 39.4k★ · TypeScript | 节点式画布：自定义节点、贝塞尔边、动画边、MiniMap/Controls、可缩放平移 | 自定义事件卡节点；带流动动画的贝塞尔连线；选中节点时高亮相关边、淡化无关边；明暗主题令牌化 | 不引入依赖；不做自由拖拽/无限画布（时间线顺序有价值，用户不需要重新排布） |
| 3 | [langfuse/langfuse](https://github.com/langfuse/langfuse) | 38.7k★ · TypeScript | LLM/Agent 可观测平台：trace 树/瀑布、span 详情、延迟与成本徽标、过滤与统计 | 顶部统计瓦片（事件/已回复/未送达/总用时）；安静表面 + 少量强调色；状态用语义色而非满屏色块；时间上下文（时长徽标） | 不做完整可观测仪表盘/表格/评估功能，避免弹窗变成后台 |
| 4 | [prabhuignoto/react-chrono](https://github.com/prabhuignoto/react-chrono) | 4.2k★ · TypeScript | React 时间线组件：horizontal / vertical / alternating 模式、富媒体卡片、深色模式、导航与可访问性 | **中轴 + 左右交替叙事卡片**的节奏；时间节点 + 卡片层次；卡片内媒体/动作/徽标排版；键盘可访问 | 不做幻灯片轮播/自动播放；不引入其主题系统与媒体封面（事件本身才是内容） |
| 5 | [visjs/vis-timeline](https://github.com/visjs/vis-timeline) | 2.6k★ · JavaScript | 交互式时间图：时间轴、groups/lanes、point/range、缩放平移 | **时间轴概览条（ribbon）**：按时间分布事件圆点、支持点击跳转；时间起止标签；让长会话有“全局位置感” | 不引入依赖；不做横向多泳道主画布（当前 Run 同一分钟 4 路并行会挤压/横向滚动，长中文卡片可读性差） |

> 补充观察：AgentPrism 的详情检查器 + React Flow 的流动连线 + react-chrono 的交替时间线 + vis-timeline 的时间概览 + Langfuse 的统计层级，正好覆盖「叙事可读、状态清晰、细节可查、全局可控」四个缺口。

## 3. 设计原则（预算）

- **一个影院级表面**：弹窗内使用 `tokens.css` 变量构建极光背景（accent/purple/success-soft 径向渐变）+ 细点阵网格；卡片为表面色玻璃卡 + `--ao-shadow-sm`，**不新增任何硬编码颜色**。
- **三栏任务甲板**：左侧「回放源 + 参与者图例」→ 中间「时间概览条 + 中轴交替时间线」→ 右侧滑出「事件详情 / 对话记录」检查器。默认不占检查器宽度，点击事件后滑出。
- **每个 Agent 一个色相**：你=accent、Codex=success、Claude=warning、Antigravity/协调者=purple、DeepSeek=accent 等，全部来自 token；卡片顶部 3px 渐变色条、头像光环、时间轴节点、ribbon 圆点、连线统一用同一色相。
- **一张卡只说三件事**：标题 + 状态徽标 + 2 行动作/正文摘要；完整正文/动作/diff/元数据进右侧检查器，避免长文把时间线撑成纯文本。
- **中轴交替节奏**：桌面端卡片左右交替并沿中央发光轴排布，节点用带图标的圆点 + 状态环；子会话/回复有清晰区分；时间标记在卡片 meta 与 ribbon 上。
- **连线只服务因果**：贝塞尔连线从源卡片内缘到目标卡片内缘；`replied` 为发光渐变线 + 流动虚线动画 + 时长胶囊；`failed` 红虚线；`child` 灰点线；选中节点时相关边加亮并加速流动、无关边降到 15% 透明度；`inbound/delivered` 用卡内状态表达，不画无目标长线。
- **顶部数字与操作**：4 个统计瓦片（事件 / 已回复 / 未送达 / 总用时）；分段筛选（含计数）；搜索框；刷新 / 导入 JSONL / 示例 / 对话记录按钮；全部 40px 左右可点区域 + focus ring。
- **克制的动效**：卡片入场 stagger 淡入上移；进行中节点呼吸光环；连线流动虚线；悬停抬升；遵守 `prefers-reduced-motion: reduce`（关闭动画）。
- **移动端**：≤980px 左侧栏折叠为顶部横向滑动芯片；卡片单列贴中轴左侧（不再左右交替）；检查器变为覆盖式抽屉；≤860px 隐藏装饰性极光强度/减少留白；390px 保证 `scrollWidth <= innerWidth`。

## 4. 信息结构与交互

```
┌ hero: 轨道图标 + 标题/会话名/项目 + [事件][已回复][未送达][总用时] + 关闭 ┐
├ 控制栏: [全部 已回复 未送达 进行中 待回复] [搜索…] [刷新][导入 JSONL][示例][对话记录] ┤
├ rail (220px)            │ stage                                             │ inspector (300px, 选中时滑出)
│ 回放源                   │ 时间概览 ribbon: 起止时间 + 事件圆点(可点击跳转)   │ 事件详情 / 对话记录
│  · 当前运行 (active)     │ 中轴 + 交替卡片 + 发光连线 + 时长胶囊             │  · 完整正文 / 动作 / 元数据
│  · 示例回放              │  · 状态徽标 / 动作 chips / 气泡                   │  · 关闭按钮
│  · 导入会话…             │                                                   │
│ 参与者 (点击聚焦 Agent)   │                                                   │
└──────────────────────────┴───────────────────────────────────────────────────┘
```

- 筛选：状态筛选 + 搜索文本 + 参与者聚焦三者叠加；筛选后 ribbon/连线/统计保持不变，仅画布与对话列表变化；空态给出明确提示。
- 点击卡片/ribbon 圆点：选中卡片 → 高亮相关连接 → 右侧滑出详情检查器；再次点击同卡片关闭检查器。
- 「对话记录」：抽屉切到原始对话列表；点击任意消息选中对应卡片并切回详情。
- 回放源切换：当前运行 / 示例 / 已存会话；切换时保持平滑加载态，不闪烁旧数据。
- JSONL 导入：沿用后端 `POST /timeline/sessions/import`，成功后切到导入会话并刷新回放源列表。

## 5. 实现范围与非目标

- 只改前端：`web/src/components/timeline/TimelinePanel.tsx`、`timelineUtils.ts`、`timeline.css` 及相关测试/E2E；后端 `timeline.py` 与 bridge 路由不变。
- 不新增 npm 依赖；不引入 Tailwind/React Flow/vis-timeline 库；不改 App/Header 入口。
- 保留现有全部功能：当前运行/已存会话/示例切换、JSONL 导入、刷新、筛选、双向定位（卡片↔详情/原始对话）、移动端适配与零控制台错误。

## 6. 验收

- 单测：`timelineUtils.test.ts`（搜索/统计/时间分桶/色相）、`TimelinePanel.test.tsx`（来源卡片切换、筛选+搜索+Agent 聚焦、详情抽屉、对话抽屉、导入、失败回退、刷新）、`TimelineHeaderEntry.test.tsx`。
- 真实 bridge E2E：`real-bridge-timeline.mjs` 更新为点击来源卡片/检查器/对话记录，覆盖当前运行、broker 回执、JSONL 导入、示例、390px。
- 视觉证据：1440、1920、390 宽度 + 浅色/深色截图；对照旧版检查点阵/时间线/连接/巡检。
- 回归：`bash scripts/check-web.sh`、Python 全量、安装副本部署与真实只读走查（state 哈希不变）。

## 7. 实施结果（2026-12-17）

- **已按方案重做前端视觉面**：`TimelinePanel.tsx` / `timelineUtils.ts` / `timeline.css` 全部重写；后端 `timeline.py`、bridge 路由与数据模型未改动。
- **落地功能**：极光 + 点阵表面、轨道徽标、4 统计瓦片、回放源/参与者侧栏、时间概览 ribbon（按 Agent 着色圆点可点击跳转）、中轴左右交替渐变卡片（每 Agent 独立色相、状态徽标、动作 chips、diff、气泡、子会话虚线卡）、贝塞尔连线（replied 绿色实线 + 流动虚线 + 耗时胶囊、failed 红虚线、child 灰点线）、事件详情检查器（宽屏并排侧栏，≤1120px 覆盖抽屉 + 遮罩；展示正文/动作/关联连线/元数据）、对话记录抽屉（点击定位高亮）、筛选计数 + 搜索 + 参与者聚焦、导入/示例/刷新、≤900px 回放源横向条、≤860px 单列卡片、`prefers-reduced-motion` 关闭动画。
- **测试**：`TimelinePanel.test.tsx` 10 项、`timelineUtils.test.ts` 6 项、`TimelineHeaderEntry.test.tsx` 2 项；真实 bridge E2E `real-bridge-timeline.mjs` 更新并通过（含详情检查器与对话抽屉）。
- **完整回归**：`bash scripts/check-web.sh` 全绿：typecheck、**66 个测试文件 / 717 项 Vitest**、lint、build、mock E2E + 9 套真实 bridge E2E。（一次全量中 `real-bridge-golden.mjs` 出现过一次 `waitForResponse` 20s 超时，单独复跑通过，随后全量复跑通过。）
- **视觉验证**：真实安装副本只读走查（1440 / 1920 / 390，浅色 + 深色，真实当前 Run 与示例）：13 个事件节点、6 条连线与耗时胶囊（36/17/37/38/39/35 分钟）、详情检查器与对话抽屉正常、390px 无横向溢出、控制台/页面错误 0；真实 state 文件 SHA-256 未变、未写入 `timeline.json`。截图：`/tmp/ao-tl-redesign-1440.png`、`/tmp/ao-tl-redesign-1920.png`、`/tmp/ao-tl-redesign-dark-1440.png`、`/tmp/ao-tl-redesign-demo-1440.png`、`/tmp/ao-tl-redesign-inspector-1440.png`、`/tmp/ao-tl-redesign-390.png`。
- **未发布**：`VERSION` 保持 1.80.0，未跑 release-gate、未 push。

## 8. v2 重做（2026-12-21）：参考 `evilmartians/agent-prism` Trace Viewer

> 反馈：第一版（§1–§7）极光背景 + 点阵 + 中轴左右交替卡片 + 跨卡片长贝塞尔连线仍然显得拥挤、留白失衡、装饰噪音大。本次推倒重做，只保留一个明确的 GitHub 参考作品：**[evilmartians/agent-prism](https://github.com/evilmartians/agent-prism)**（414★，TypeScript，AI Agent trace 可视化 React 组件库；参考其 `TraceViewer`：左侧层级 span 列表 + 连接线、行内迷你耗时时间条、右侧 Span 详情检查器）。

### 8.1 借鉴的模型与放弃的部分

| AgentPrism Trace Viewer | 本次落地 | 不照搬 |
|---|---|---|
| 左侧轨迹列表：连接线 + 层级缩进 + 紧凑行 | Trace 行列表：`parentId` 与 `replied/child` 连线生成因果树，1px 折线连接回复与子会话，多级嵌套；行内展示头像、标题、类型标签、状态徽标、目标/时间/正文预览/动作 chips/失败原因 | 展开/折叠交互（保持当前筛选后全量可见，降低复杂度） |
| 行内迷你时间条：共享时间轴的灰色轨道 + 彩色区间条 + 右对齐耗时 | 共享时间轴（全会话起止时间）：有持续时间的派发显示区间条（回复事件圆点落在区间末端），即时事件显示圆点；失败红色、等待空心、进行中呼吸光环；最右列显示耗时 | Token/Cost/类别统计等无关列 |
| 顶部各 Span 自定义详情检查器（标题、状态、延迟、Actions、Attributes、RAW） | 右侧「事件详情」检查器：Agent 标题、状态/时间徽标、回执录入、内容/未送达原因/气泡/动作/关联连线/元数据；宽屏并排、≤1120px 覆盖抽屉 | Tabs 分页与 JSON 原始视图（保留原有全部信息一屏可滚动） |
| 中性浅色底 + 少量类别色徽标 + 细边框，信息密度高 | 全部使用 `tokens.css` 变量（浅色/深色一致）；去掉极光、点阵、中轴、发光节点、SVG 流动动画与卡片顶部渐变色条 | Tailwind/Radix/Resizable 依赖，保持纯 CSS |
| 搜索/过滤工具栏 | 保留并压缩：分段筛选（带计数）+ 搜索 + 自动刷新开关/状态 + 导出/刷新/导入/示例/对话记录 | — |

### 8.2 信息结构

```
┌ 顶栏: 轨迹图标 · 协作时间线 / 会话名 + 项目/适配器标签   [事件][已回复][未送达][总用时] [×] ┐
├ 工具栏: [全部 已回复 未送达 进行中 待回复] [搜索…] [自动刷新] [MD 导出][刷新][导入 JSONL][示例][对话记录] ┤
├ rail (208px)        │ Trace board                                                      │ inspector (336px)
│ 回放源              │ 表头: 事件 n/N │ 时间轴刻度 + 可点击事件圆点 ribbon │ 耗时          │ 事件详情 / 对话记录
│ 参与者（点击聚焦）   │ 行: [缩进折线][头像][标题/类型/状态] [正文/动作/失败] │ 轨道+区间条/圆点 │ 耗时 │
└─────────────────────┴──────────────────────────────────────────────────────────────────┴──────────────────┘
```

- 所有既有交互保留：当前运行/已存会话/示例切换、JSONL 导入、刷新与 2s 自动轮询、重命名/删除、导出 Markdown/JSON、回执录入（送达/回复/失败）、状态/搜索/参与者叠加筛选、ribbon 与对话记录双向定位、Esc 先关检查器再关弹窗、390px 响应式与零控制台错误。
- 响应式：≤900px 左侧栏折叠为顶部横向回放源条；≤860px 行内时间条移到摘要下方；≤640px 顶栏统计与工具栏换行、检查器全宽覆盖、隐藏图例；`prefers-reduced-motion` 关闭动画。

### 8.3 实现范围

- 只改前端：`web/src/components/timeline/TimelinePanel.tsx`、`timelineUtils.ts`（新增 `nodeDurationMinutes`、`formatMinuteKey`、`timelineTrack`、`timelineTreeLayout`，`ribbonDots` 支持共享时间比例）、`timeline.css`（全量重写）、`timelineUtils.test.ts`、`web/tests/e2e/real-bridge-timeline.mjs`（改为验证区间条、层级缩进、检查器与 390px 布局）；后端 `timeline.py` 与 bridge 路由/数据模型未改动。
- 删除第一版的极光/点阵/轨道徽标/中轴/CSS 连接线绘制逻辑（`TimelinePanel.tsx` 减少约 300 行测量与 SVG 代码），无新增 npm 运行时依赖。

### 8.4 验证（2026-12-22）

- `pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build` 全绿。
- `pnpm test`（Node 24.22.3 / pnpm 12.21.0）：**106 个测试文件 / 1140 项通过**；时间线相关 4 个文件 35 项通过（含新增 track/树形布局/时长解析单测）。
- `python3 -m unittest tests.test_timeline`：17 项通过（后端未改）。
- 真实 bridge + 浏览器 E2E `web/tests/e2e/real-bridge-timeline.mjs` 通过（临时 state/端口 5174）：当前运行时间线、broker 回复耗时区间条与因果缩进、事件详情检查器与对话记录、UI 导入 JSONL（工具动作 + 嵌套子会话）、示例、390px 无横向溢出、零页面/控制台错误。
- 视觉走查（1440/1024/390，浅色/深色，示例与真实 Run 结构）：无横向溢出，长失败原因换行、检查器在 390 全宽覆盖；对比旧版消除跨行曲线与大面积留白。
