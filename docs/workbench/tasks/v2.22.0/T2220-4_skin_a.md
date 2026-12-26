# T2220-4 · 浮层/视图皮肤 A：AI 同事 / Needs You / 邮箱 / 外部 Agent / 主机 / 多仓 / Issues / 健康 / Inspector

先读：`docs/workbench/UI_REDESIGN_OBSERVATORY.md` §3–4、`web/src/styles/tokens.css`（新 token 已就位）、改版前截图 `wt/ui-before/04-bots.png`。共同纪律与 CSS/测试保护见 `README.md`。共享 `Modal` 的基础材质（圆角 28、浮影、遮罩模糊）由 T2220-3 负责；你负责这些**具体业务浮层的内部设计与内容语言**。

## 文件白名单（全部 `web/src/components/` 下）
`bots/**`、`needsyou/**`、`mailbox/**`、`external/**`、`remote/**`、`multirepo/**`、`issues/**`、`health/**`、`inspector/**`（TSX/CSS/测试；测试仅必要同步）。

## 设计语言（与全局一致）
- **内容层实底**：卡片/列表 `var(--ao-surface)`（或浮层内 `var(--ao-surface-raised)`）+ `1px solid var(--ao-border-soft)` + `var(--ao-shadow-sm)`/`var(--ao-shadow-card)` + 圆角 `var(--ao-radius-md/lg)`；hover 上浮 1–2px（`var(--ao-ease-spring)`）。不要给列表卡片加 `backdrop-filter`。
- **玻璃只用于功能浮层**：弹窗内的浮动工具栏/分段控件/popover/输入胶囊可用 `var(--ao-glass-bg)` + `backdrop-filter: blur(var(--ao-glass-blur)) saturate(180%)` + `var(--ao-glass-border)`；每屏最多 1–2 处。
- **编辑式标题**：每个弹窗/面板头部：标题 20–22px/650（`var(--ao-font-display)` 衬线或 SF 600，`letter-spacing:-0.02em`），副标题 12.5px `var(--ao-muted)`；计数/徽章做安静胶囊（`var(--ao-surface-muted)` 或语义 soft 底）；关闭按钮如非共享 Modal 则 34px 圆形 `var(--ao-surface-muted)` hover。
- **控件**：按钮统一 32–36px 高、pill/11px 圆角；主操作 = 墨黑药丸（`var(--ao-ink)`/`var(--ao-on-ink)`，600，shadow-sm，hover 上浮 1px）或强调蓝实底 + `var(--ao-on-accent)`；次操作 = ghost（透明 + hairline 或 hover `var(--ao-hover)`）；危险操作用文字红 `var(--ao-danger)` + hover `var(--ao-danger-soft)`。输入/下拉：填充式 `var(--ao-surface-muted)`、无重边、focus `var(--ao-focus-ring)`。筛选项：分段控件/安静 chips（选中 `var(--ao-selected)` + accent 文字；未选透明/muted）。
- **状态**：状态点做星体（`.ao-run-dot` 等语义类按现有 class 着色 + 微弱光晕 `box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 16%, transparent)`）；语义色 token：success / warning / danger / accent / gold / purple。代码/命令/ID 用 `var(--ao-font-mono)` + `var(--ao-code-bg)`。
- **空态**：加星点字形（可用 `✦` 或简单 SVG，`var(--ao-gold)`/muted，`aria-hidden`）+ 16px/600 标题 + 12.5px muted 说明；可在 1 个最显眼的空态（如 AI 同事空态）加 `aria-hidden` 的品牌诗句 `<p>星辰记录过去，而我推倒重演。</p>`（小字 muted，不要到处加）。
- **动效**：hover/选中/弹层过渡 `var(--ao-ease-spring)` / `var(--ao-dur-fast|--ao-dur)`；只动 transform/opacity/box-shadow。
- **CSS 写法**：在各 CSS 文件**末尾**追加 `/* ---- Observatory skin (v2.22.0) ---- */` 段做定向覆盖；避免逐行重写大文件；禁止新增 hex/rgba（只用 `var(--ao-*)` 或 `color-mix(in srgb, var(--ao-x) N%, transparent)`）。

## 各表面要点
- **AI 同事（bots / bots.css / botsEditor.css）**：看板卡片（`.ao-bot-card` 类名被测试断言保留）→ 实底卡片 + 18px 圆角 + hover 上浮；头像/模板图标做礼帽/渐变环；状态 `is-ok`/`is-muted` 用语义色 soft 胶囊；「新建同事」= 墨黑药丸；搜索填充式；详情面板（`.ao-bot-detail`）分区卡片化（SOUL/MEMORY 文档块 `var(--ao-code-bg)` + 12px 圆角）；BotEditor 作为 sheet 内表单：步进/分区标题、模板选择卡片化、底部主按钮墨黑+取消 quiet。
- **Needs You（needsyou/**）**：收件箱标题 22px；类型筛选 chips → 分段/安静 chips；条目卡片：左侧语义星线（审批=gold、失败=danger、等待=accent）、标题 14px/600、摘要 12.5px muted、操作按钮（去处理 = 墨黑/强调小药丸、已读 quiet）；已读/未读区分用文字权重与圆点；空态星点 + 品牌诗；收件箱列表与分组头（今天/更早）精致化。
- **邮箱（mailbox/**）**：双栏（列表+详情）做成安静列表：选中行 `var(--ao-selected)` + 左侧星线；未读圆点 `var(--ao-accent)`；详情头部 20px 标题 + 发件人/时间 12px muted；正文行高 1.65；回复框做浮层玻璃胶囊（如结构允许）；发送按钮强调实底。
- **外部 Agent（external/externalAgents.css）**：卡片分区：公网入口 / A2A / Agent Card 做成实底卡片（radius 18）+ 状态星点；「开启公网入口」主按钮墨黑/强调；URL/令牌 monospace + `var(--ao-code-bg)` + 可复制样式；区块标题小 caps。
- **主机（remote/remote.css）**：tabs 做分段控件；列表项/配对卡片实底 + 圆角 14 + hover；主按钮「添加/配对」墨黑药丸；状态 badge 语义 soft。
- **多仓（multirepo/multirepo.css）**：头部大标题；仓库/Task Folder 卡片实底 + 星点；路径 mono chip；主操作墨黑药丸。
- **Issues（issues/issues.css）**：列表行 hover/选中、标签 pill 语义色 soft（open/closed）；筛选安静；标题 14/600。
- **健康（health/health.css）**：指标卡网格：实底卡片 radius 18、数字 24–28px/650 tabular、标签 12px muted；状态徽章语义 soft；分区标题；刷新 quiet。
- **Inspector（inspector/inspector.css）**：右侧审查面板：标签页做分段/下划线安静风；头部 15px/600；空态星点 + 说明；改动列表/文件行 hover 与选中；操作按钮 pill；代码区 `var(--ao-code-bg)` radius 12。

## 保护清单
- 不改任何 `data-testid`、`aria-label`、按钮/标签 accessible name、测试断言文案/类名（如 `ao-bot-card`、`ao-bots-dialog`、`is-ok`、`is-muted`、`is-active` 等）；文本需视觉隐藏用 `.ao-visually-hidden`。
- 不改业务逻辑、事件、键盘导航、焦点管理；Modal 用法（`role=dialog` 等）不动。
- 逐目录至少保留现有视觉结构（列/栅格）不塌陷，不产生横向溢出（≤390px 也要可用）。

## 验收命令
- `pnpm --dir web format`（仅白名单文件）
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/bots src/components/needsyou src/components/mailbox src/components/external src/components/remote src/components/multirepo src/components/issues src/components/health src/components/inspector`
- `pnpm --dir web build`

## 交付格式
变更文件清单（按表面）/ 验收命令与输出 / 每个表面的设计要点（3–5 条）/ 测试是否改动及原因 / 未完成与风险。
