# T2220-5 · 浮层/视图皮肤 B：时间线 / 工作流 / 生态中心 / 历史 / Live / 归档 / 审阅 / Stream / Gates / Threads / Queue / Retry / Goals / Checkpoints

先读：`docs/workbench/UI_REDESIGN_OBSERVATORY.md` §3–4、`web/src/styles/tokens.css`、改版前截图 `wt/ui-before/`。共同纪律与 CSS/测试保护见 `README.md`。共享 Modal 基础材质由 T2220-3 负责；你负责以下表面的**内部视觉语言**（大文件做定向覆盖，不做逐行重写）。

## 文件白名单（全部 `web/src/components/` 下）
`timeline/**`、`workflows/**`、`ecosystem/**`、`history/**`、`live/**`、`runarchive/**`、`review/**`、`stream/**`、`gates/**`、`threads/**`、`queue/**`、`retry/**`、`goals/**`、`checkpoints/**`（TSX/CSS/测试；测试仅必要同步）。

## 设计语言（与全局一致）
- **内容层实底**：卡片/列表项/记录行 `var(--ao-surface)`（浮层内可用 `var(--ao-surface-raised)`）+ `1px solid var(--ao-border-soft)` + `var(--ao-shadow-sm)`/`var(--ao-shadow-card)` + 圆角 `var(--ao-radius-md/lg)`；hover 上浮 1–2px（`var(--ao-ease-spring)`）。列表卡片不加 `backdrop-filter`。
- **玻璃只用于功能浮层**：浮动工具栏/分段控件/搜索胶囊/顶部条可用 `var(--ao-glass-bg)` + `backdrop-filter: blur(var(--ao-glass-blur)) saturate(180%)` + `var(--ao-glass-border)`；每屏 ≤1–2 处。
- **编辑式标题**：面板/弹窗标题 20–22px/650（`var(--ao-font-display)` 或 SF 600，`letter-spacing:-0.02em`），副标题/计数 12px `var(--ao-muted)`；计数徽章安静胶囊。
- **控件**：按钮 32–36px pill；主操作墨黑药丸（`var(--ao-ink)`/`var(--ao-on-ink)`）或强调蓝实底 + `var(--ao-on-accent)`；次操作 ghost/hover `var(--ao-hover)`；危险文字红 `var(--ao-danger)` + hover `var(--ao-danger-soft)`。输入填充式 `var(--ao-surface-muted)`、focus `var(--ao-focus-ring)`。筛选 chips → 分段控件/安静 chips（选中 `var(--ao-selected)` + accent 文本）。
- **时间/轨道元素**：时间线竖轨用 `var(--ao-border-soft)` 细线，节点小星点（语义色 + 光晕）；回执/状态徽章语义 soft 胶囊；mono 时间戳 `var(--ao-font-mono)` 11.5px `var(--ao-faint)` tabular。
- **空态**：星点 `✦`（`aria-hidden`，`var(--ao-gold)`/muted）+ 16px/600 标题 + 12.5px muted 说明；可在最显眼的一个空态（如时间线/归档）加一行 `aria-hidden` 品牌诗句「星辰记录过去，而我推倒重演。」（不要每屏都加）。
- **动效**：过渡 `var(--ao-ease-spring)` / `var(--ao-dur-fast|--ao-dur)`，只动 transform/opacity/box-shadow。
- **CSS 写法**：在对应 CSS 文件**末尾**追加 `/* ---- Observatory skin (v2.22.0) ---- */` 做定向覆盖；大文件（`timeline.css` 2419 行、`review.css` 2011 行、`stream.css` 1820 行等）**不要重写**，只针对弹窗/面板外层容器、头部、筛选栏、列表项、卡片、按钮、空态、输入框追加规则；禁止新增 hex/rgba（只用 `var(--ao-*)` 或 `color-mix(in srgb, var(--ao-x) N%, transparent)`）。注意 `stream.css` 可能被主会话复用：只追加不破坏现有布局的增强（圆角/字体/色 token 已全局生效），不要改尺寸到溢出。

## 各表面要点（优先级从高到低）
1. **时间线（timeline/**）**：面板头部（标题 22px、计数/筛选分段控件、搜索 pill、刷新/关闭 quiet）；左侧时间轴/回放控件轨道细化；事件条目卡片化（实底、radius 14、hairline、hover）、类型徽章语义 soft、星点节点；右侧原始对话 Inspector（`.ao-tl-inspector`）作为安静侧栏（`var(--ao-surface-muted)` 淡底 + hairline）；回执卡片（`timeline-receipt*`）层级清晰，提交按钮强调。
2. **工作流（workflows/**）**：列表/卡片实底 + 状态胶囊；创建表单分区卡片化；步骤节点/连线在现有结构上精修颜色/圆角；空态；主按钮墨黑。
3. **生态中心（ecosystem/**）**：tabs 分段控件；自动化/Skills/MCP/Agent 目录卡片网格（实底卡片 radius 18 + hover 上浮 + 语义状态星点）；搜索 pill；空态。
4. **审阅（review/**）**：审阅弹窗/面板头部编辑式；判定/批注卡实底 + 语义边线；diff 区 `var(--ao-code-bg)` + radius 12；操作栏按钮统一（通过/驳回/提交意见：主=success/accent 实底、驳回=文字红或 danger soft、次=ghost）；批注条目卡片化。
5. **Stream（stream/stream.css）**：事件流条目（工具调用/结果/系统消息）卡片化与更松的行距，kind 徽章 quiet 胶囊；只做不破坏主会话复用的增强。
6. **Gates / Threads / Queue / Retry / Goals / Checkpoints / History / Live / RunArchive**：统一「面板头部 + 分区分组 + 实底卡片行 + 语义状态胶囊 + 空态星点 + 按钮/输入 pill」语言；过滤 tabs 分段化；危险/重试按钮语义色；归档/历史列表行 hover + 时间 mono。

## 保护清单
- 不改任何 `data-testid`、`aria-label`、按钮/标签 accessible name、测试断言文案/类名（`is-active`、`is-selected`、`is-open`、`is-error`、语义类等）；文本需视觉隐藏用 `.ao-visually-hidden`。
- 不改业务逻辑、事件、键盘导航、拖拽/回放/审批等交互；不删 DOM 文本节点。
- 列表/面板保持现有栅格与滚动容器可用，≤390px 不横向溢出。

## 验收命令
- `pnpm --dir web format`（仅白名单文件）
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/timeline src/components/workflows src/components/ecosystem src/components/history src/components/live src/components/runarchive src/components/review src/components/stream src/components/gates src/components/threads src/components/queue src/components/retry src/components/goals src/components/checkpoints`
- `pnpm --dir web build`

## 交付格式
变更文件清单（按表面）/ 验收命令与输出 / 每个表面的设计要点（3–5 条）/ 测试是否改动及原因 / 未完成与风险。
