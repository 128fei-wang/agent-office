# Observatory · Agent Office 工作台 UI 重构（v2.22.0）

> 用户 2026-12-26 指示：「修改工作台 UI 设计，苹果风格 ➕ Claude 创造神话的实力，重构 UI 设计，星辰记录过去，而我推倒重演。先做 GitHub 功课，然后思考，再做任务计划。」
> 本文 = GitHub 功课 → 现状诊断 → 设计论点 → 设计系统 → 任务计划 → 验收与风险。

## 1. GitHub 功课（2026-12-26 实查，stars 为当日数据）

| 仓库 | ★ | 学到什么 | 我们怎么用 |
|---|---|---|---|
| `dickwu/apple-design-skill` | 9.7k | Apple 2026 八原则：Purpose / Agency / Responsibility / Familiarity / Flexibility / Simplicity / Craft / Delight（「不要把 delight 当装饰」）。Liquid Glass **两层模型**：内容层（文字/列表/媒体，永远不用玻璃）＋功能层（侧栏、工具栏、sheet、popover、alert，浮在内容之上）；玻璃「没有固有颜色」，随内容取色；**克制使用**；用滚动边缘效果代替实心栏；减少工具栏背景与着色控件。系统字阶 34/28/22/20/17/15/13/12/11，系统色（label #000 / label-2 rgba(60,60,67,.73)），圆角 10/14/22/pill，弹簧缓动 `cubic-bezier(.32,.72,0,1)`。 | 新 token 体系 + 两层材质规则写进每个任务单；仅 shell/nav/sheet/palette/composer 用玻璃，卡片保持实底内容。 |
| `rdev/liquid-glass-react`（7.0k）、`bilalgursen/liquid-glass`（8.1k）、`0kzh/glisse`（2.6k） | 社区 Liquid Glass 实现：`backdrop-filter: blur() saturate()` + 顶部高光内阴影 + SVG 位移/折射；共识是**只给浮层用**，否则可读性与性能双输。 | 玻璃 = `backdrop-filter: blur(28px) saturate(180%)` + 1px 高光内描边 + 双层投影；不引入 SVG displacement（性能与维护成本），保持静态可读。 |
| `siteboon/claudecodeui` | 15.1k | 顶栏 Claude Code UI：暖白画布、聊天优先、克制的无边框布局；工具调用是**可折叠卡片**（命令 + 副标题 + 行数 + `+18 −1` diff 统计）；输入框是大圆角浮层；移动端同等完整。 | 主会话信息层级按「大标题 → 元信息 → 决策卡 → 对话 → 浮层输入」重排；工具/审批卡统一卡片语言；390px 必须可用。 |
| `dip/cmdk` | 13.5k | ⌘K 命令菜单事实标准：分组、`data-selected` 选中态、嵌套项、异步结果、空态；结构语义清晰。 | 命令面板改成 Spotlight 玻璃面板（大输入、分组小标题、选中项着色 + 星标、kbd 键帽、品牌页脚）。 |
| `shadcn-ui/ui`（131.6k）、`heroui-inc/heroui`（31.5k）、`emilkowalski/sonner`（13.8k） | 组件工艺：默认值、可访问性、克制动效；toast/微交互只用弹簧与小位移。 | 统一按钮/输入/chip/卡片形状与 focus ring；动效统一 160/280/420ms 弹簧。 |
| `open-webui/open-webui`（162k）、`OpenHands/OpenHands`（96k）、`anomalyco/opencode`（236k）、`cline/cline`（72k）、`aaif-goose/goose`（58k） | AI 工作区主流形态是「侧栏 + 聊天」；多数同质化。 | 我们的差异化 = **多 Agent 工作台 + 观测台隐喻**：星体=运行/Worker，轨道=工作区，星图=历史。不做成又一个聊天壳。 |

## 2. 现状诊断（改版前截图 `wt/ui-before/`）

1. **三条左栏竞争**：工作区侧栏 + 主会话列表 + 会话内筛选，视觉噪声大，主次不清。
2. **顶栏按钮过载**：一排 10+ 个描边胶囊（Workbench/待处理/邮箱/主机/添加外部 Agent/继续调度/刷新/快速打开/…/新建运行），每个都一样重，没有主行动。
3. **字阶平**：全局 11–13px，标题与正文差距小；大量 1px 描边与浅蓝填充，缺少层次与「呼吸感」。
4. **弹窗平**：工作树/同事/命令面板都是白底 + 细边 + 直角感阴影，无材质与深度；遮罩无模糊。
5. **没有情绪签名**：品牌是蓝色方块「AO」，没有记忆点；与「星辰/重演」的叙事无关。
6. **好消息**：全站 CSS 36,655 行全部走 `var(--ao-*)`（9,559 次引用，tokens 外硬编码颜色 0 处）→ **重写 token + 每个表面追加皮肤层即可整体换血**，风险远低于重写逻辑。

## 3. 设计论点：Observatory · 星穹观测台

> **「星辰记录过去，而我推倒重演。」**
> 每一次运行都是一颗星：已完成的沉入星图，正在进行的沿轨道发光，你需要决策的时刻，星体停在你面前。

- **两层（Apple / Liquid Glass）**：内容层 = 干净的瓷白画布（浅色）/ 深空墨色 + 两团克制极光（深色）；卡片、列表、对话、代码全部实底、高对比。功能层 = 侧栏、顶栏、导航、浮层输入框、弹窗/sheet、命令面板 —— 半透明玻璃 + 顶部 1px 高光 + 双层投影。**玻璃只出现在功能层且克制**。
- **星象语法（克制、有功能含义）**：运行状态 = 星体状态（完成·微光点 / 进行中·呼吸星 / 失败·暗红 / 待审批·琥珀星）；品牌标 = 四芒北极星罗盘（替换「AO」蓝方块）；空态/面板页脚出现一句品牌诗；仅暗色画布有极淡静态星点（无 canvas、无 WebGL、不拖性能）。
- **字体**：SF Pro 系统栈为主；品牌名与大标题用系统衬线（`ui-serif / New York`）做「神话感」的编辑式标题；正文基准 14px；等宽 SF Mono 用于 ID/分支/命令；数字 tabular。
- **色彩**：浅色 `#F5F5F7` 瓷白画布 + 纯白内容 + 墨黑主按钮；深色 `#07080C` 深空 + `#10121A` 面板 + 白/蓝主按钮。强调色 Apple 蓝 `#0A84FF/007AFF`，灵光靛 `#5E5CE6`、星紫 `#AF52DE` 只用于品牌标、渐变细线、选中星标；语义色保证 AA。
- **形状与质感**：圆角 9/13/20/28/pill；边框退为 hairline（8–12% 不透明度），层次靠细腻投影；主按钮「墨黑药丸」（浅色）/「瓷白药丸」（深色）；焦点环 4px 蓝色柔环。
- **动效**：弹簧 `cubic-bezier(.32,.72,0,1)`；sheet 缩放淡入 280ms；卡片 hover 上浮 2px + 阴影加深；尊重 `prefers-reduced-motion`。
- **信息架构**：顶栏变单行玻璃指挥条（标题+元信息靠左；常用工具收为统一圆形图标钮 + ⌘K 搜索胶囊 + 墨黑主 CTA「新建运行」；稀有入口留在 ⋯ 菜单）；导航变 Apple 分段控件；侧栏行变两行式「星体 + 标题 + 元信息」，选中行玻璃高亮 + 星线。

## 4. 设计系统（写入 `web/src/styles/tokens.css`，保留全部旧 token 名）

- 保留：`--ao-font-*`、`--ao-space-1..6`、`--ao-radius-*`、`--ao-text-*`、全部颜色/语义/阴影/尺寸 token，组件 9,559 处引用零改动即可换肤。
- 升级值：`radius-sm 7→9`、`md 10→13`、`lg 14→20`、`pill 999`；`shadow-sm/md/lg` 改双层柔影；`sidebar-width 252→272`、`inspector-width 340→360`、`header-height 52→56`、`status-height 26→28`；浅/深两套色板（见 §3）；`--ao-canvas` 画布渐变。
- 新增 token：`--ao-font-display`、`--ao-text-2xl: 28px`、`--ao-text-3xl: 34px`、`--ao-accent-2`、`--ao-accent-3`、`--ao-gold`、`--ao-gradient-accent`、`--ao-ink`/`--ao-on-ink`、`--ao-glass-bg`/`-strong`/`-border`/`-highlight`/`-blur`/`-shadow`、`--ao-canvas`、`--ao-starfield`、`--ao-ease-spring`/`--ao-ease-out`、`--ao-dur-fast`/`--ao-dur`/`--ao-dur-slow`、`--ao-shadow-float`。
- 规则：组件 CSS 只允许 `var(--ao-*)`（含组件内再定义的自定义属性引用全局 token）；零硬编码 hex/rgba；`backdrop-filter` 只用于功能层容器；`prefers-reduced-motion: reduce` 下关闭位移动画。

## 5. 范围 / 非目标 / 文件边界

**范围**：仅工作台前端（`web/`）视觉与信息层级重构：设计变量、全局画布、Shell（顶栏/导航/侧栏/状态栏）、主会话舞台、工作树看板、命令面板、共享 Modal、新建运行、交付卡、AI 同事、Needs You、时间线、工作流、生态中心、外部 Agent、主机、邮箱、多仓、健康、问题、审阅、Inspector 等全部浮层与视图的皮肤统一。

**非目标（本轮不动）**：不改任何业务逻辑、API、数据结构、路由、快捷键语义、权限/安全边界；不改 `data-testid`、可访问名、测试依赖的文案/类名；不改旧版 `dev-*.html`/`work.html` 等兼容页；不引入外部字体/图片/CDN（保持本地优先）；不升级技术栈；不删除任何功能入口（稀有入口进 ⋯ 菜单）。

## 6. 任务计划（feature `feature/v2.22.0-observatory-ui` → 门禁 → 部署）

| 阶段 | 执行 | 文件边界 | 内容 | 验收 |
|---|---|---|---|---|
| T1 基础（主线程） | 主线程直改 | `web/src/styles/tokens.css`、`global.css`、`web/index.html`、`web/src/utils/theme.ts`、新 `docs/workbench/tasks/v2.22.0/` | 新 token 体系、画布/极光/星点、字体基础、滚动条、选区、焦点环、reduced-motion、theme-color | typecheck/lint/format + 现有 vitest 全绿；dev 5174 预览截图 |
| T2 Shell | Worker | `components/shell/{WorkspaceHeader,WorkspaceNav,StatusBar,ThemeToggle}.tsx`、`shell.css`、`workspaceNav.css`、新 `BrandMark.tsx`、`components/sidebar/*`、`sidebar.css`、对应测试（仅必要同步） | 品牌北极星标 + 玻璃侧栏 + 两行星体列表 + 单行指挥顶栏 + 分段导航 + 透明状态栏 | `pnpm --dir web test --run src/components/shell src/components/sidebar` + typecheck/lint/build |
| T3 主会话舞台 | Worker | `components/mainsession/*`、`components/composer/*`、`mainsession.css`、`sessionList.css`、`workPanel.css`、`workerBar.css`、`workerDetail.css`、`workerDispatch.css`、`composer.css` 等 | 大标题编辑式头部、净化工具栏、星体审批决策卡、空气感对话、浮层玻璃输入框、空态品牌诗句 | `--run src/components/mainsession src/components/composer` + build |
| T4 工作树 + 面板 | Worker | `components/worktrees/*`、`components/commandpalette/*`、`components/newrun/*`、`components/modal/*`、`review/review.css`? 否 | 工作树画廊卡片与玻璃 sheet、Spotlight 命令面板、新建运行、共享 Modal 材质与动效、交付卡 | `--run src/components/worktrees src/components/commandpalette src/components/newrun src/components/modal` |
| T5 浮层/视图皮肤 A | Worker | `components/bots/*`、`needsyou/*`、`mailbox/*`、`external/*`、`remote/*`、`multirepo/*`、`issues/*`、`health/*`、`inspector/*` | 统一 sheet 头部/卡片/按钮/空态语言与对比度 | `--run` 对应目录 + build |
| T6 浮层/视图皮肤 B | Worker | `components/timeline/*`、`workflows/*`、`ecosystem/*`、`history/*`、`live/*`、`runarchive/*`、`review/*`、`stream/*`、`gates/*`、`threads/*`、`queue/*`、`retry/*`、`goals/*`、`checkpoints/*` | 同上（大文件只做头部/卡片/控件的定向覆盖，不逐行重写） | `--run` 对应目录 + build |
| T7 视觉 QA 与打磨（主线程） | 主线程 | 全部前端 CSS/TSX（小修） | `pnpm dev`（5174）真实 bridge 截图：浅/深/390px × 主会话/工作树/命令面板/同事/Needs You/时间线/审批卡；迭代修对比度/溢出/间距/层级 | 截图审查通过；`ux_audit` unnamed=0/overflow=0；`perf_measure` 不劣化 |
| T8 发布（主线程） | 主线程 | 发布文档/证据 | 全量 unittest + check-web + release-gate 3/3 + 合并 dev + sync-local + 部署 + 真机 `verify_2200`/`verify_2140…2190`/`final_sweep` + 前后截图证据 + tag v2.22.0 + push | `RELEASE GATE: PASS (2.22.0)` 3/3；证据 `docs/evidence/workbench/v2.22.0/` |

纪律：Worker 只改白名单文件、不 commit/push；每个 Worker 必须跑通对应 vitest + typecheck + lint + format:check + `pnpm --dir web build`；保留所有 `data-testid`、可访问名、测试断言的类名/文案；组件 CSS 不新增硬编码颜色。

## 7. 验收清单

- **视觉**：浅色/深色/390px；主会话（含审批卡）、工作树看板、命令面板、AI 同事、Needs You、新建运行、时间线；前后截图对比存入 `docs/evidence/workbench/v2.22.0/`；`wt/func/ux_audit.cjs` 13 界面 unnamed=0 / overflow=0。
- **功能不回归**：`pnpm --dir web test --run` 1661+ 项；mock E2E；20 套真实 bridge E2E；`dev-*.html` 45/45；`python3 -m unittest discover -s tests` 1261 项；`verify_2200.cjs`、`verify_2140…2190`、`final_sweep.sh` 全绿；`perf_measure` 不劣化；`prefers-reduced-motion` 生效。
- **可访问性**：对比度 AA、focus-visible 可见、按钮可访问名不变、动画可被减弱。
- **发布**：`RELEASE GATE: PASS (2.22.0)` 3/3；dev 合并 + 部署 + 同步 + 重启 + `/health` 2.22.0 + tag `v2.22.0` 推送。

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| token 全局改值导致个别组件间距/溢出 | 每个 Worker 跑组件测试 + 主线程 `ux_audit`/截图巡检；需要时只调局部 |
| CSS 导入顺序导致覆盖失效 | 每个 Worker 在自己负责的组件 CSS **文件末尾**追加「Observatory skin」段，并在 TSX 中保持原类名 |
| 破坏测试（class/testid/可访问名） | 任务单写明保护清单；Worker 必须跑对应 vitest 目录；主线程全量 check-web 兜底 |
| `backdrop-filter` 性能 | 只用于 shell 容器/浮层/sheet/命令面板；不用于列表卡片；`perf_measure` 对比 |
| 暗色对比度不足 | 深色 token 用 Apple 深色系统色值（#F5F5F7/#30D158/#FF9F0A/#FF453A/#0A84FF）；截图逐屏核对 |
| 范围蔓延 | 本轮仅视觉与层级；功能/接口/文案语义零改动；大 CSS 文件（timeline 2419 行等）只做定向覆盖 |
