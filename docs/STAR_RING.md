# 星环大屏 · STAR RING

> 入口：`starring.html` · 版本：1.37.0 · 本地优先，无外部图片 / 字体 / CDN

![星环大屏演示](screenshots/star-ring.png)

星环大屏是 Agent Office 的「全屏作业视图」，不是办公室场景的放大版。它把一次多 Agent 任务拆成四层空间语言：

| 层 | 视觉 | 表达 |
|---|---|---|
| **OCTOPUS** | 每个 Agent 是一只八爪章鱼：8 条 Verlet 约束触手、逐段收细、吸盘环、肌肉波和发光末端 | 章鱼 = 参与开发的 Agent，触手在星环上持续呼吸/摆动 |
| **SPIDER SILK** | 从 Agent 连到任务、从任务连到依赖、从 Agent 连到外环的蛛丝 | 谁和谁在协作，哪条依赖正在拉扯 |
| **SPIDER CRAWLERS** | 4 只装饰蜘蛛 + 最多 8 只交付蜘蛛。蜘蛛腿由 CPG 交替四足步态驱动、两段 IK 落脚；交付蜘蛛背着文件方块沿任务依赖路线爬向下一个 Agent | 蜘蛛 = 交付快递；项目越完成，蜘蛛越大、腿越长、速度越快 |
| **DATA FLOW** | 每根神经链接多包脉冲 + 尾巴、16 根蛛丝的数据包、6 圈蛛网环流、3 条内轨道光点 | 任务、工具调用和证据在 Agent 之间持续流动 |
| **NEURAL WEB** | 带流动突触的曲线网络、脉冲点、环形神经束 | 工具调用、事件和证据的回传路径 |
| **CODE ORBIT** | 工程舱（`</>` 菱形）+ 带方向的数据上行链路 + 评论卫星 + checkpoint 标记 | Code Workspace 的 run、分支、diff、测试和 review 状态进入任务轨道 |
| **APPROVAL RING** | 琥珀色六边形门禁、扫描线、任务到门禁的虚线链路 | 老板审批是独立于执行的门禁层，不混进任务节点 |
| **CARGO BELT** | 外环旋转的交付物碎片，按文件类型着色 | artifact / evidence 在轨道上可见，和蜘蛛快递一起表达「交付了什么」 |
| **STAR RING** | 核心恒星 + 任务环 + Agent 环 + Code 环 + 信号环 + 审批/货舱环 + 极环 | 任务围绕 Mission Core 运转；完成度就是核心的亮度与进度弧 |

## 参考与取舍（GitHub 调研）

- [openclaw-office](https://github.com/wickedapp/openclaw-office)：虚拟 AI 办公室、实时工作流、多步委派链、成本/活动统计。保留「实时作业要有空间隐喻」，但不复用它的等距办公室，改用轨道。
- [RagaAI Catalyst](https://github.com/raga-ai-hub/RagaAI-Catalyst)：多 Agent tracing、execution graph、timeline。星环把 trace 压缩成可一眼看懂的连线与脉冲。
- [Langfuse](https://github.com/langfuse/langfuse) / [AgentOps](https://github.com/AgentOps-AI/agentops)：成本、调用、评估可观测性。HUD 保留 token/cost/完成度，不把大屏做成纯装饰。
- [TensorSpace](https://github.com/tensorspace-team/tensorspace) / [Netron](https://github.com/lutzroeder/netron)：神经网络的空间化、分层、可交互。星环借「层级 + 空间」而不是做模型结构图。
- [AntV G6](https://github.com/antvis/G6)：图布局与交互；这里用自定义 Canvas 轨道，避免引入运行时依赖。
- [paperclip](https://github.com/paperclipai/paperclip)：Agent 工作台/编排的宏观信息层级。大屏只保留一屏能读懂的 KPI，不复制工作台表单。

本次「控制面元素入轨」补充调研：

- [builderz-labs/mission-control](https://github.com/builderz-labs/mission-control)：task inbox → run → review → completion receipt；把 run 检视、失败复盘、spend、approval、activity stream 放进一个控制面。星环对应新增 Code Ops / Approval Ring / Cargo；不复制它的表单和表格。
- [jaredrhod/ai-visualizer](https://github.com/jaredrhod/ai-visualizer)：状态机驱动的 signal bus；同一个状态改变粒子、核心、雷达和 HUD。星环的 Code/Approval/Cargo 也共享 mission model，而不是独立装饰层。
- [yeahhe365/Prisma](https://github.com/yeahhe365/Prisma)：Process Flow 节点图 + 节点展开内部状态 + 计时。星环用轨道节点和 `SYNAPSE DETAIL` 做同一件事，但保留空间叙事而不是流程图。
- [honorstudio/claude-ville](https://github.com/honorstudio/claude-ville)：实时多 Agent 工作世界的态势感知；星环只抽取「谁在干、卡在哪、交付了什么」，不嵌入它的 3D 场景。

结论：同类产品大多在「office / trace / graph / dashboard」中选一个。Agent Office 的差异化是把 **任务空间、协作空间、神经空间、工程/审批/交付控制面** 叠成一个可旋转的星环，并且从真实 mission 数据驱动。

本次视觉升级补充参考（只借鉴设计与管线，不引入运行时依赖）：

- [DataV-Team/DataV](https://github.com/DataV-Team/DataV)：大屏装饰边框、飞线/流向表达。对应本次的 HUD 角标、渐变连线和方向性数据包。
- [yyhsong/iDataV](https://github.com/yyhsong/iDataV)：大屏信息层级与 KPI 组合。对应左侧遥测、任务轨道和门禁分区。
- [vasturiano/3d-force-graph](https://github.com/vasturiano/3d-force-graph)：3D 图节点/方向粒子与 bloom 示例。对应多包脉冲、到达闪光和「发光优先」的节点语言。
- [tengbao/vanta](https://github.com/tengbao/vanta)：动态大气背景。对应缓慢移动的星云、极光和前景 bokeh，而不是纯黑底。
- [PavelDoGreat/WebGL-Fluid-Simulation](https://github.com/PavelDoGreat/WebGL-Fluid-Simulation)：光流/体积感参考。对应低透明度体积光束和柔和 bloom，不复制流体算法。
- [three.js UnrealBloomPass](https://threejs.org/examples/webgl_postprocessing_unreal_bloom.html)：bloom 的阈值/强度/半径思路。对应 Canvas 2D 的离屏双层 bloom。

## 数据

优先读取本机 bridge：

- `GET /missions/overview`：mission 列表、成员、统计、活动流、审批；
- `GET /missions/<id>`：选中 mission 的 tasks、审批、artifact、delivery、workflow 与 evaluation；
- `GET /code/workspaces` → `GET /code/runs?workspaceId=<id>` → `GET /code/runs/<id>`：选中 mission 关联的 code run，以及没有 mission 归属但正在执行的 run；详情接口补 diff、测试输出、checkpoint 和行内评论；
- 浏览器 session 由 `serve.py` 注入 `window.AGENT_OFFICE_SESSION`；星环的 fetch 现在会发送 `X-Agent-Office-Session`，否则 bridge 会按匿名请求 401，页面只能退回 demo。

自动模式：

1. bridge 有任务且 mission 活跃 → **LIVE ORBIT**；
2. bridge 离线 / mission 没有任务 → **DEMO ORBIT**（明确标注，不伪装成真实）；
3. 顶栏按钮可在演示 / 实时之间切换；实时会保留当前视角；每 12 秒重新拉取 mission + code ops。

实时数据只读，不会修改 missions、providers、上传目录或 code workspace。演示数据完全在 `src/starring-model.js` 内生成，不含真实用户数据。

## 交互

- 点击 Agent / 任务 / Gate：右侧 `SYNAPSE DETAIL` 显示任务、进度、连接数；
- 点击 **CODE ORBIT 工程舱** 或左栏 `FLIGHT OPS` 行：显示分支、diff 文件/增删、测试状态、checkpoint、行内评论和关联任务；
- 点击 **APPROVAL RING**：显示审批类型、关联任务、选项和金额；
- 点击 **CARGO BELT** 交付物碎片：显示文件名、类型、大小和归档任务；
- 悬停交付蜘蛛：显示「从哪个 Agent → 到哪个 Agent、体型倍数、速度倍数」；
- 点击交付蜘蛛：选中它正在投递的任务；
- 拖拽：旋转星环视角（yaw/pitch）；
- 滚轮：缩放 0.86–1.22；
- `Space` 暂停/继续；`F` 全屏；`R` 重置视角；`D` 切换演示/实时；
- 左上 mission 列表点击切换 mission（实时会重新拉取该 mission 详情）；
- 全屏按钮 / 返回办公室按钮。

## 文件

| 文件 | 作用 |
|---|---|
| `starring.html` | 大屏页面与 HUD 骨架 |
| `starring.css` | 大屏响应式布局、卡片、KPI、移动端 |
| `src/starring-model.js` | demo / live 数据归一化、任务/Agent/link、code run / approval / artifact / cargo 模型 |
| `src/starring.js` | Canvas 星环、章鱼/蜘蛛、蛛丝、神经脉冲、Code/Approval/Cargo 轨道、交互、自检 |
| `docs/screenshots/star-ring.png` | 演示数据截图 |

## 视觉与性能

- Canvas 2D + DPR 上限 2；背景星云/星场在 resize 时离屏渲染，动画只画前景；
- Agent 按深度排序，前后景分层；触手/蜘蛛腿有独立相位，不整屏同步摆动；
- **章鱼生物仿真**：8 条触手使用 Verlet 点链 + 距离约束 + 各向阻尼，叠加肌肉波目标轨迹；逐段收细、吸盘环、冰蓝高光和发光末端。不同 Agent/触手有独立相位，不会整屏同步；
- **蜘蛛生物仿真**：8 条腿由交替四足 CPG（central pattern generator）驱动 stance/swing 周期，脚点沿丝面种植，两段 IK 求膝/踝关节；交付蜘蛛的体型、腿长、步频和路线速度都随任务完成度增长；
- **蛛丝快递**：交付路线根据任务依赖计算，蜘蛛携带文件方块、丝线流光、到达爆裂粒子和悬停详情；最多 8 条路线，避免纯噪声；
- **控制面入轨**：code run 是带状态色的 `</>` 工程舱；评论是环绕它的琥珀卫星，checkpoint 是冰蓝菱形标记；审批是外环六边形门禁，交付物是旋转货舱碎片；三类对象都能被 hover / 点击 / 选中，和任务、Agent、蜘蛛共用一套 depth 与 bloom；
- **光效**：核心外晕、吸积盘、3 层扩散光波、旋转光弧、环上扫光、体积光束、雷达扫描、节点柔光；离屏双层 bloom 把高亮元素扩散成电影感光晕；所有光效使用 `lighter` 混合但保持低 alpha；
- **空间感**：三条不同倾角的 gyro 大圆、纵向光轴、缓慢移动的星云/极光、前景 bokeh 和轨道运动拖尾，让星环看起来有体积而不是平面图表；
- **材质**：Agent 球体有玻璃高光、边缘光和内部神经纹理；章鱼触手改为逐段收细并带吸盘环；蜘蛛女王放大并保留 8 腿步态、拖丝和琥珀识别环；
- **数据流**：链接渐变 + 流动虚线、2–3 包脉冲 + 彗尾、到达节点时的扩散闪光、蛛丝/蛛网/内轨道的持续流，以及 `DATA FLOW N PKT` / `N PKT FLOW` 读数；
- **舒适度**：扫描线透明度从 0.32 降到 0.14，暗角从 0.72 降到 0.55，背景星场和光束降低对比；所有运动为慢速正弦/缓动，不使用频闪；
- `prefers-reduced-motion`：只渲染一帧，不启动循环；
- `?e2e=1`：固定演示数据、渲染一帧、把 title 设为 `PASS`，供无头浏览器套件使用；避免持续 rAF 卡住 `--dump-dom`；
- `?still=1`：实时/演示加载完成后只画一帧，供截图和嵌入；
- `?demo=1` / `?live=1`：显式数据源；`?mission=<id>` 深链 mission；`?bridge=http://127.0.0.1:<port>` 仅允许 loopback 测试。

## 验收

```bash
python3 -m unittest tests.test_starring -v
python3 scripts/browser_suite.py --pages starring.html --chrome /Applications/Chromium.app/Contents/MacOS/Chromium
./scripts/check.sh
```

- `tests/test_starring.py`：9 项文件/本地资源/入口/模型/自检钩子/爬行与数据流/章鱼与蜘蛛仿真/Code+Approval+Cargo 图层检查；
- `starring.html?e2e=1`：模型、Agent、任务、link、code run、approval、cargo、三类详情、HUD、canvas 像素、source label、crawler、data-flow lanes、web streams、orbit motes、bloom、atmosphere 全部 PASS（34 项）；
- 实时链路：用带 `X-Agent-Office-Session` 的 bridge 请求验证 LIVE ORBIT；code run 拉取失败只隐藏 Code 层，不会让整个 mission 退回 demo；
- 全量：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **244** 个 Python 测试、**38/38** 个逻辑自检页；
- 已知边界：只做本机大屏，没有 WebGL 3D、历史回放、录制/导出视频；实时 bridge 只允许 5173/5174 origin；离屏/嵌入时以 demo 或 still 为主。
