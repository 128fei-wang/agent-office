# 星环大屏 · STAR RING

> 入口：`starring.html` · 版本：1.59.3 · 本地优先，无外部图片 / 字体 / CDN
>
> 视觉方向：**Deep-Space Observatory / 深空观测站**。不是把更多数据堆上大屏，而是让一个主角、三种语义色和一层可读的仪表结构同时成立。

![星环大屏演示](screenshots/star-ring.png)

## 为什么重做

1.37 的星环已经把 Code run、审批、Cargo 接进了轨道，但视觉上仍然是“功能堆叠”：六只 Agent 各有高饱和身份色，任务、事件、蛛网节点同时争夺注意力，标签常驻，Bloom 又把文字糊掉。用户反馈“感觉不到科技感，也不舒心”。根因不是光效不够，而是**没有主角、没有密度预算、没有排版层级**。

1.38 按“观测站”重做：

| 原则 | 做法 | 结果 |
|---|---|---|
| **一个主角** | 核心星体是唯一最高亮度对象；Agent 缩为轨道上的观测点 | 第一眼先看到任务完成度，而不是六个彩色章鱼 |
| **三色语义** | 冰蓝/钢蓝 = 中性、运行、交付；琥珀 = 待审/门禁；红 = 阻塞 | 身份色退到 HUD 圆点，画布不再出现彩虹 |
| **密度预算** | 蛛网 12 辐 × 4 环；外环只保留 4 条最新信号；已交付任务退为刻度点 | 中央从“碎屑场”变成可读的轨道结构 |
| **标签按需** | 默认不显示 Agent 标签；悬停/点击才展开；移动端只显示当前选中的 Agent | 大屏不靠标签墙解释自己 |
| **状态驱动运动** | 运行中的 Code run 才有数据包；审批只有 pending 才入环；交付蜘蛛只在有交付路线时出现 | 动的东西都有业务含义 |
| **先 Bloom，后读数** | 核心百分比在 Bloom 之后单独绘制 | 光晕保留，数字和仪表文字保持清晰 |
| **负空间** | 左右 HUD 改为无边框 editorial 分区，去掉第四张同权重卡片 | 视线可以停下来，而不是一直扫描 |

## GitHub 前五名交叉对比（2026-12-08）

选择标准：同类（多 Agent / 任务态势 / 可视化控制面）、以视觉与态势为主、公开可运行、star 数与设计完成度综合排序。`agentbox`（约 486 stars）是桌面 GUI/看板，不是全屏视觉作品，未进入前五。

| 作品 | 值得学的地方 | 不照搬的地方 | 在星环里的落点 |
|---|---|---|---|
| [builderz-labs/mission-control](https://github.com/builderz-labs/mission-control)（约 6.5k stars） | 冷静的控制面层级：Fleet、Activity、spend、task inbox → run → review → receipt；信息有明确的主次和留白 | 表格/表单式的管理后台布局 | 左右 HUD 的 editorial 分区、KPI 主次、FLIGHT OPS 与信号流；核心仍用空间叙事而非表格 |
| [yeahhe365/Prisma](https://github.com/yeahhe365/Prisma)（约 334 stars） | Process Flow 节点、状态 tone、计时、可展开详情 | 流程图式的平面节点网络 | 轨道节点 + `SYNAPSE DETAIL` 的按需展开；节点保留空间位置，不变成流程图 |
| [wickedapp/openclaw-office](https://github.com/wickedapp/openclaw-office)（约 219 stars） | 等距办公室、飞行任务信封、多步委托链；运动对应业务动作 | 等距房间与大量常驻角色 | 章鱼 = Agent、蜘蛛 = 交付快递、蛛丝 = 协作依赖；运动只表达“谁把什么交给谁” |
| [jefferysha0627/agent-office-3d](https://github.com/jefferysha0627/agent-office-3d)（约 135 stars） | 高对比状态屏、明确的“需要确认”状态、可读性优先 | 3D 场景与更强的游戏化材质 | 三色语义、审批门禁独立成层、阻塞状态保留红色但降低面积 |
| [jaredrhod/ai-visualizer](https://github.com/jaredrhod/ai-visualizer)（约 130 stars） | 最强的视觉工艺：一个白色月牙主角、颜色岛屿、硬亮度上限、稀疏网格、Bloom 后清晰文字、状态驱动运动；“never still, never a storm” | 单一信号总线的数据模型 | 一个核心主角、亮度预算、状态色只出现在语义位置、Bloom 后重绘读数、慢速呼吸而非频闪 |

结论：同类产品大多在 **office / trace / graph / dashboard** 中选一个方向。Agent Office 的差异化仍然是把任务空间、协作空间、神经空间、工程/审批/交付控制面叠成一个可旋转的星环，并且从真实 mission 数据驱动；但 1.38 明确了“观测站”的视觉纪律，不再用装饰量代替信息层级。

## 从态势屏到控制面（1.39）

![星环审批操作](screenshots/star-ring-actions.png)

1.39 起，星环在 **LIVE ORBIT** 下可以直接处理两类控制动作；DEMO ORBIT 保持只读，按钮禁用并明确标注“只读演示”。

- **审批环**：选中 pending 审批后，`SYNAPSE DETAIL` 出现备注输入、decision 选项（如果有）和 `APPROVE` / `REJECT`。动作调用 `POST /approvals/<id>/resolve`，把 `decision`、`optionId`、`note` 交给与 Mission Control 相同的 `resolve_approval`，然后重新拉取 mission 与 code ops。审批通过/驳回会继续触发原有的 `resume_mission_after_approval`。
- **Code Orbit**：选中 `waiting_approval` 的 code run 后，出现 `APPROVE & COMMIT`；动作调用 `POST /code/runs/<id>/commit`。bridge 在 `MERGE_LOCK` 内重新校验 worktree 冻结状态、base/head 和 diff hash，任何漂移都会拒绝合并；成功后 run 进入 `done`，并回写关联任务。
- **反馈**：动作中按钮禁用并显示 toast；成功后重新拉取数据并保留当前视角；失败显示 bridge 返回的原因（如 `worktree_modified`、`not_stopped`），不在前端假装成功。
- **深链**：`?select=<id>` 可以在加载后直接选中一个 approval / code run / task / agent，便于从 Mission Control 或其他视图链接到具体节点。
- **边界**：星环仍不启动或继续 code run，也不能审批批量、编辑 mission 或替代 Mission Control；它只是把最高频的两个门禁动作放到了大屏上。

## Code 控制补全与 BOSS GATES 队列（1.40）

![星环 Code 控制](screenshots/star-ring-code-actions.png)

1.40 把 Code 控制补到与 Code Workspace 一致，并解决审批节点的发现性问题：

- **BOSS GATES 队列**：左栏 `FLIGHT OPS` 增加待审批队列，显示最多 3 条 `type / amount / task / WAIT`；点击任意一行会选中对应审批并打开右侧动作面板，不必再在星环上寻找六边形节点。
- **CONTINUE**：`review` 或 `blocked` run 出现反馈输入和 `CONTINUE`；调用 `POST /code/runs/<id>/continue`，从 checkpoint 创建子 run，反馈与行内评论一起进入 prompt；成功后自动选中新的子 run。
- **STOP**：`running` / `queued` run 出现 `STOP RUN`；调用 `POST /code/runs/<id>/stop`，由 bridge 终止 runner，状态由真实 runner 回传，不在前端猜测。
- **短屏滚动**：`max-height: 820px` 时左右 HUD 改为整列滚动，不再在卡片内部截断 mission 列表、选中详情或 signal feed；1440×900 / 1920×1080 的布局不变。
- **LIVE 实测**：临时 Git 仓库 + 独立 bridge 创建 `waiting_approval` run，用 Chrome DevTools 点击 `CONTINUE`，子 run 进入 `waiting_approval` 且 prompt 带反馈；再启动一个 `sleep` run 点击 `STOP`，run 被真实终止。真实 `~/.agent-office` 未读写。
- **边界**：仍不提供 push / PR / bulk approval / mission 编辑；这些继续留在 Code Workspace 与 Mission Control。

## Code 闭环：PUSH / PR（1.41）

![星环 Push 动作](screenshots/star-ring-push.png)

1.41 把提交后的最后两步接回星环：

- **PUSH BRANCH**：已 commit、未 push 的 done run 出现 `PUSH BRANCH`；调用 `POST /code/runs/<id>/push`（`remote=origin`），成功后显示 `PUSHED · <branch> · PR READY`。
- **OPEN PR**：已 push、未建 PR 的 run 出现 `OPEN PR`；调用 `POST /code/runs/<id>/pr`，由 bridge 调用 `gh pr create`。如果本机没有 `gh`，toast 明确显示 `GitHub CLI (gh) is not installed`，不会假装创建成功。
- **PR 链接**：run 已有 `prUrl` 时，动作区显示 `OPEN PR ↗` 外链，不再重复创建。
- **状态行**：详情里显示 `COMMITTED · <merge> · NOT PUSHED` / `PUSHED · <branch> · PR READY` / `PR OPEN · <url>`，提交、推送、PR 三段状态一眼可见；没有 commit 的 run 不显示这三段。
- **LIVE 实测**：临时 Git 仓库 + bare remote，通过星环 UI 点击 `APPROVE & COMMIT` → `PUSH BRANCH`，bare remote 上真实出现分支；随后点击 `OPEN PR`，因本机没有 `gh`，UI 收到并展示 `gh_missing`。真实 `~/.agent-office` 未读写。
- **边界**：星环仍不创建新 run，也不替代 Code Workspace 的 diff、行内评论和 PR 详情；它只负责把已提交的 run 推出去。

## START RUN：大屏自己的启动控制台（1.42）

![星环 LAUNCH RUN](screenshots/star-ring-launch.png)

1.42 补上 Code 生命周期的起点：不用跳回 Code Workspace，也能在星环里启动一轮真实工程。

- **入口**：左栏 `FLIGHT OPS` 底部的 `＋ LAUNCH RUN`；DEMO 下按钮禁用并保持只读。
- **表单**：Workspace 选择、Prompt、Executor（内置模型 / Agent CLI）、Provider 或 Agent command、可选测试命令、提交策略（review / auto）。表单在独立 `LAUNCH RUN` 控制台里，不挤占轨道画布。
- **启动**：调用 `POST /code/runs`，带上当前 mission、workspace、prompt、executor、测试命令和权限；bridge 创建独立 worktree，不修改当前仓库。
- **回选**：成功后关闭控制台、刷新 LIVE 数据并自动选中新 run；失败显示 bridge 的真实原因，表单保留以便修改。
- **LIVE 实测**：临时 Git 仓库 + 独立 bridge，通过星环 UI 打开控制台、选择 workspace、执行 Agent CLI，真实创建 run；run 进入 `starting → waiting_approval`，并被星环自动选中。真实 `~/.agent-office` 未读写。
- **边界**：星环不添加新 workspace（路径确认仍在 Code Workspace），也不替代 diff/review；它只负责启动。

## BOSS GATES 批量审批（1.43）

![星环批量审批](screenshots/star-ring-bulk.png)

1.43 把 BOSS GATES 队列做成可多选的门禁收件箱：

- **多选**：每条非 `decision` 审批前有 checkbox；队列支持滚动，最多展示 6 条 pending；`ALL` 可全选/取消。
- **批量动作**：`APPROVE` / `REJECT` 对已选条目逐条调用 `POST /approvals/<id>/resolve`，完成后 toast 显示 `BULK DONE // done/total`，并刷新 LIVE 数据。
- **decision 排除**：`decision` 类型没有 checkbox，状态显示 `DECIDE`，队列下方提示 `DECISION 审批需单独处理`；批量操作不会绕过选项。
- **DEMO 只读**：checkbox、ALL、批量按钮全部禁用，并提示只读演示。
- **LIVE 实测**：临时 bridge + mission 创建 2 条 spend 审批和 1 条 decision 审批；星环全选 2 条 spend 并批量批准，两条变为 `approved`，decision 保持 `pending`，toast `BULK DONE // 2/2`。真实 `~/.agent-office` 未读写。
- **边界**：批量审批只处理非 decision 类型；审批备注/选项仍在单条详情里填写。

## ADD REPOSITORY：启动前的最后一块基础设施（1.44）

![星环添加仓库](screenshots/star-ring-add-workspace.png)

1.44 把 workspace 的添加也收进了 LAUNCH RUN 控制台：

- **入口**：控制台中的 `＋ ADD REPOSITORY` 展开后填写本地 Git 仓库绝对路径和可选名称，点击 `ADD`。
- **校验**：调用 `POST /code/workspaces`，由 bridge 现有的 Git 仓库校验确认路径；不接受非 Git 目录、相对路径或越界路径。
- **添加后**：刷新 workspace 列表并自动选中新仓库，可直接继续填写 prompt 启动 run；失败显示 bridge 返回的真实原因，路径保留以便修正。
- **LIVE 实测**：临时 Git 仓库 + 独立 bridge，在星环 UI 中粘贴路径、点击 `ADD`，新 workspace 出现在下拉框并自动选中；随后用 Agent CLI 成功启动 run。真实 `~/.agent-office` 未读写。
- **边界**：星环只接受已有/可验证的本地仓库路径，不负责创建目录、安装依赖或选择 remote；这些仍在 Code Workspace / 本机完成。

## 空间语言

| 层 | 视觉 | 表达 |
|---|---|---|
| **CORE** | 冰蓝/青绿核心、完成度弧、Bloom 后清晰读数 | 当前 mission 的完成度是唯一主角 |
| **OCTOPUS CREW** | 每只 Agent 是一只八爪章鱼：平滑 Catmull-Rom 触手带、钢蓝机身、玻璃高光、状态进度弧 | 章鱼 = 参与开发的 Agent；身份色只在 HUD 圆点，画布统一为仪表钢蓝 |
| **SPIDER SILK** | 12 辐 × 4 环的稀疏蛛网、Agent 单根弱丝 | 协作关系是背景结构，不是前景噪声 |
| **SPIDER CRAWLERS** | 4 只装饰蜘蛛（女王缩小），CPG 四足步态、两段 IK 落脚 | 蜘蛛 = 快递与巡检；女王不再压过主角 |
| **DELIVERY COURIERS** | 钢蓝机身 + 任务色只出现在文件包上；体型小于 Agent | 交付物有颜色，快递员不抢戏 |
| **CODE ORBIT** | `</>` 工程舱、方向性上行链路、评论卫星、checkpoint 菱形；已交付 run 退为小菱形刻度 | Code Workspace 的 run、分支、diff、测试和 review 状态进入任务轨道 |
| **APPROVAL RING** | 琥珀六边形门禁、扫描线、任务虚线链路；只显示 pending | 审批是独立于执行的门禁层 |
| **CARGO BELT** | 外环旋转的交付物碎片，按文件类型着色 | artifact / evidence 在轨道上可见，和蜘蛛快递一起表达“交付了什么” |
| **SIGNAL FEED** | 右栏 6 行最新信号 | 外环只留 4 个最新事件点，长尾留在可读列表里 |

## 数据

优先读取本机 bridge：

- `GET /missions/overview`：mission 列表、成员、统计、活动流、审批；
- `GET /missions/<id>`：选中 mission 的 tasks、审批、artifact、delivery、workflow 与 evaluation；
- `GET /code/workspaces` → `GET /code/runs?workspaceId=<id>` → `GET /code/runs/<id>`：选中 mission 关联的 code run，以及没有 mission 归属但正在执行的 run；详情接口补 diff、测试输出、checkpoint 和行内评论；
- 浏览器 session 由 `serve.py` 注入 `window.AGENT_OFFICE_SESSION`；星环的 fetch 会发送 `X-Agent-Office-Session`，否则 bridge 会按匿名请求 401，页面只能退回 demo。

自动模式：

1. bridge 有任务且 mission 活跃 → **LIVE ORBIT**；
2. bridge 离线 / mission 没有任务 → **DEMO ORBIT**（明确标注，不伪装成真实）；
3. 顶栏按钮可在演示 / 实时之间切换；实时会保留当前视角；每 12 秒重新拉取 mission + code ops。

读取本身是只读的：星环不会修改 missions、providers 或上传目录。只有 LIVE ORBIT 下显式点击动作时，才会通过 bridge 写入 approvals、从 checkpoint 继续一个 run、停止一个 run，或合并一个已冻结的 code run；授权与校验和 Mission Control / Code Workspace 相同。演示数据完全在 `src/starring-model.js` 内生成，不含真实用户数据。

## 交互

- 默认自动聚焦一个 running/review/blocked Agent，填充右侧 `SYNAPSE DETAIL`，但**不在画布上显示标签**；
- 点击 Agent / 任务 / Gate：右侧显示任务、进度、连接数；悬停才展开画布标签；
- 点击 **CODE ORBIT 工程舱**、左栏 `FLIGHT OPS` 行或 `BOSS GATES` 队列行：显示分支、diff 文件/增删、测试状态、checkpoint、行内评论和关联任务；
- 点击 **APPROVAL RING** 或 `BOSS GATES` 队列：显示审批类型、关联任务、选项和金额；LIVE 下可直接 `APPROVE` / `REJECT`（可填备注、可选择 decision option），DEMO 下按钮禁用；
- 在 `BOSS GATES` 队列勾选多条非 decision 审批，或点 `ALL` 全选，再点 `APPROVE` / `REJECT` 批量处理；decision 审批显示 `DECIDE`，必须单条处理；
- 点击 **CODE ORBIT** 的 `waiting_approval` 工程舱：LIVE 下出现 `CONTINUE` 和 `APPROVE & COMMIT`；`CONTINUE` 可带反馈从 checkpoint 创建子 run，`APPROVE & COMMIT` 由 bridge 重新校验 worktree/diff 后合并；DEMO 下只读；
- 点击 **running / queued** 的 code run：LIVE 下出现 `STOP RUN`，由 bridge 终止真实 runner；
- 点击 **done / committed** 的 code run：LIVE 下出现 `PUSH BRANCH`；已 push 未建 PR 时出现 `OPEN PR`；已有 PR 时显示 `OPEN PR ↗` 外链；
- 点击左栏 `＋ LAUNCH RUN`：LIVE 下打开启动控制台（workspace / prompt / executor / provider 或 agent command / test / policy）；DEMO 下禁用；
- 在启动控制台展开 `＋ ADD REPOSITORY`：填写本地 Git 仓库路径和名称，`ADD` 后 bridge 校验并自动选中新 workspace；
- `Escape` 或 `CANCEL` 关闭启动控制台；点击遮罩空白处也可关闭；
- 点击 **CARGO BELT** 交付物碎片：显示文件名、类型、大小和归档任务；
- 悬停交付蜘蛛：显示“从哪个 Agent → 到哪个 Agent、体型倍数、速度倍数”；
- 点击交付蜘蛛：选中它正在投递的任务；
- 拖拽：旋转星环视角（yaw/pitch）；滚轮：缩放 0.86–1.22；
- `Space` 暂停/继续；`F` 全屏；`R` 重置视角；`D` 切换演示/实时；
- 左上 mission 列表点击切换 mission（实时会重新拉取该 mission 详情）；
- 移动端：隐藏左右 HUD，保留移动 KPI 和底部图例；只显示当前选中 Agent 的标签，避免六个标签互相遮挡。

## 文件

| 文件 | 作用 |
|---|---|
| `starring.html` | 大屏页面与 HUD 骨架 |
| `starring.css` | 观测站式 editorial HUD、KPI、响应式与移动端 |
| `src/starring-model.js` | demo / live 数据归一化、任务/Agent/link、code run / approval / artifact / cargo 模型；冷却后的身份色板 |
| `src/starring.js` | Canvas 星环、章鱼/蜘蛛、蛛丝、神经脉冲、Code/Approval/Cargo 轨道、交互、自检 |
| `docs/screenshots/star-ring.png` | 1.38 演示数据总览截图（1440×900） |
| `docs/screenshots/star-ring-actions.png` | 1.39 审批动作面板截图（演示模式下明确只读） |
| `docs/screenshots/star-ring-code-actions.png` | 1.40 Code 控制与 BOSS GATES 队列截图（演示模式下明确只读） |
| `docs/screenshots/star-ring-push.png` | 1.41 commit → push → PR 状态与动作截图（演示模式） |
| `docs/screenshots/star-ring-launch.png` | 1.42 LAUNCH RUN 启动控制台截图（临时测试 workspace） |
| `docs/screenshots/star-ring-bulk.png` | 1.43 BOSS GATES 多选/批量审批截图（演示模式只读） |
| `docs/screenshots/star-ring-add-workspace.png` | 1.44 LAUNCH RUN 中 ADD REPOSITORY 控制台截图（临时测试仓库） |

## 视觉与性能

- Canvas 2D + DPR 上限 2；背景星云/星场在 resize 时离屏渲染，动画只画前景；
- **密度**：蛛网 12 辐 × 4 环（1.37 为 16 × 6）；外环事件 8 → 4；内轨光点 28 → 18；已交付任务与已交付 Code run 退为刻度点；
- **章鱼**：8 条触手使用 Verlet 点链 + 距离约束（段长与目标点距一致，避免折角），再用 Catmull-Rom 采样成平滑的渐变带；逐段收细、无吸盘噪点；机身统一混向钢蓝，状态色只保留在进度弧；
- **蜘蛛**：8 条腿由交替四足 CPG 驱动 stance/swing，两段 IK 求膝/踝；女王从 2.0 缩到 1.5，交付蜘蛛体型上限从 2.45 降到 1.72，任务色只保留在文件包；
- **控制面**：code run 是 `</>` 工程舱；评论是琥珀卫星；checkpoint 是冰蓝菱形；审批是琥珀六边形；交付物是旋转货舱碎片；三类对象都能 hover / 点击 / 选中；
- **光效**：核心外晕、吸积盘、扩散光波、环上扫光、体积光束；离屏双层 Bloom 的 alpha 为 0.14 / 0.055，背景粒子与扫描线进一步降低；
- **排版**：核心百分比在 Bloom 之后单独绘制；HUD 文字全部在 HTML 层，不经过 Canvas 滤镜；
- **舒适度**：所有运动为慢速正弦/缓动，不使用频闪；`prefers-reduced-motion` 只渲染一帧；
- `?e2e=1`：固定演示数据、渲染一帧、把 title 设为 `PASS`；`?still=1`：加载完成后只画一帧；`?demo=1` / `?live=1` 显式数据源；`?mission=<id>` 深链 mission；`?select=<id>` 深链 approval / code run / task / agent；`?bridge=http://127.0.0.1:<port>` 仅允许 loopback 测试。

## 验收

```bash
python3 -m unittest discover -s tests
python3 scripts/browser_suite.py --pages starring.html --chrome /Applications/Chromium.app/Contents/MacOS/Chromium
./scripts/check.sh
```

- `tests/test_starring.py`：16 项文件/本地资源/入口/模型/自检钩子/爬行与数据流/章鱼与蜘蛛仿真/Code+Approval+Cargo 图层/观测站视觉 token/控制动作接线/门禁队列与 Code 控制接线/push+PR 接线/LAUNCH RUN 接线/批量审批接线/ADD REPOSITORY 接线；
- `starring.html?e2e=1`：模型、Agent、任务、link、code run、approval、cargo、三类详情、HUD、canvas 像素、source label、crawler、data-flow lanes、web streams、orbit motes、bloom、atmosphere、BOSS GATES 队列、批量审批栏、审批/提交/继续/停止/push 动作按钮、LAUNCH RUN 控制台与 ADD REPOSITORY 控件全部 PASS（43 项）；
- **LIVE 动作实测**：用临时 state 启动独立 bridge + 5174 页面，创建 spend 审批并点击 `APPROVE`；创建 2 条 spend + 1 条 decision 审批，在星环全选 2 条 spend 批量批准，二者变为 `approved`，decision 保持 `pending`，toast `BULK DONE // 2/2`；创建临时 Git 仓库与 `waiting_approval` run，点击 `CONTINUE` 后子 run 进入 `waiting_approval` 且 prompt 带反馈；启动 `sleep` run 点击 `STOP`，run 被真实终止；走 `APPROVE & COMMIT` → `PUSH BRANCH`，bare remote 上真实出现分支；点击 `OPEN PR` 时本机无 `gh`，UI 展示 `gh_missing`；打开 `＋ LAUNCH RUN`，在 `＋ ADD REPOSITORY` 中粘贴临时 Git 路径，workspace 出现在下拉框并自动选中，选择 Agent CLI 和 prompt 后真实创建新 run。整个过程不读写真实 `~/.agent-office`；
- 全量：`python3 -m unittest discover -s tests` → **279 tests**, `OK (skipped=1)`；`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**，每轮 **279** 个 Python 测试、**41/41** 个逻辑自检页；
- 已知边界：只做本机大屏，没有 WebGL 3D、历史回放、录制/导出视频；实时 bridge 只允许 5173/5174 origin；离屏/嵌入时以 demo 或 still 为主。控制面覆盖 workspace 添加、start、审批 resolve、批量审批（非 decision）、commit、continue、stop、push、PR，不覆盖 mission 编辑；decision 审批必须单条处理；PR 依赖本机 `gh` 登录。
