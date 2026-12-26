# v2.22.0 · Observatory UI 重构（苹果风格 + 星穹观测台）（任务单）

> 用户 2026-12-26：苹果风格 ➕ 重构 UI；「星辰记录过去，而我推倒重演」。
> 先读：`docs/workbench/UI_REDESIGN_OBSERVATORY.md`（GitHub 功课 / 设计论点 / 设计系统 / 验收）、`web/src/styles/tokens.css`（新 token 已就位，含 glass/star/motion）、`wt/ui-before/*.png`（改版前截图）。
>
> 分支 `feature/v2.22.0-observatory-ui`（基线 `dev` v2.21.1 `ae7e281` + T1 基础层提交）。

## 共同纪律（每个任务都适用）

- **只改白名单文件**，不 commit/push；完成后在最终消息给出：变更文件清单 / 验收命令输出 / 设计要点 / 未完成与风险。
- **保护测试契约**：不改 `data-testid`、可访问名（按钮/链接的 aria-label 与文本）、测试断言的文案与类名（如 `is-active`/`is-selected`/`ao-run-dot`/`ao-bot-card` 等）；需要视觉隐藏的文本用 `.ao-visually-hidden` 或加 `aria-hidden` 的装饰元素（不能删文本节点）。
- **CSS 规则**：只用 `var(--ao-*)`，**禁止新增 hex/rgba 颜色**（需要新颜色请用已有 token 或 `color-mix(in srgb, var(--ao-x) N%, transparent)`）；改动追加在对应组件 CSS **文件末尾**的 `/* ---- Observatory skin (v2.22.0) ---- */` 段（同文件后写覆盖先写），必要时小幅修改 TSX 结构与装饰元素（`aria-hidden="true"`）。
- **Apple / Liquid Glass 原则**：内容层（卡片、列表、对话、代码）实底高对比、不再叠玻璃；玻璃（`var(--ao-glass-bg)` + `backdrop-filter: blur(var(--ao-glass-blur)) saturate(180%)` + `var(--ao-glass-highlight)` 顶部内高光 + `var(--ao-glass-shadow)`）只用于功能层：顶栏/侧栏/导航/浮层输入框/弹窗 sheet/命令面板/popover。玻璃容器数量要少；列表卡片不用 `backdrop-filter`。
- **视觉语言**：圆角 9/13/20/28/pill；hairline 边框（`var(--ao-border-soft)`）；层次靠 `--ao-shadow-sm/md/card/float`；主 CTA 墨黑药丸（`var(--ao-ink)` 底 / `var(--ao-on-ink)` 字）或强调蓝；品牌/大标题用 `var(--ao-font-display)`（衬线）或半粗无衬线，正文 13.5–14px；数字 tabular；选中态 `var(--ao-selected)` + 左侧星线（`var(--ao-gradient-accent)`）；动效 `var(--ao-ease-spring)` / `var(--ao-dur-fast|--ao-dur)`，只在 transform/opacity/box-shadow 上做过渡，尊重既有 reduced-motion 规则。
- **星象语法**：运行/状态圆点可做「星体」：完成=微光实点、进行中=呼吸星（`@keyframes ao-star-pulse` 已定义，只用于 1–2 个元素避免晃动）、失败=暗红、待审批=琥珀；品牌诗「星辰记录过去，而我推倒重演。」只出现在 1–2 处（空态/面板页脚），不刷屏。
- **验收必跑**：`pnpm --dir web typecheck`、`pnpm --dir web lint`、`pnpm --dir web format:check`（先 `pnpm --dir web format` 只格式化你的白名单文件）、`pnpm --dir web test --run <你的目录>`、`pnpm --dir web build`。
- 不碰部署中 5173 / 8787 真实状态；不联网；不改 `bridge.py`、不改 `dev-*.html`。

## 任务表（白名单互不重叠，可并行）

| Task | 表面 | 文件 | 验收 |
|---|---|---|---|
| T2220-1 | Shell：品牌标 / 顶栏 / 分段导航 / 侧栏 / 状态栏 | `components/shell/{WorkspaceHeader,WorkspaceNav,StatusBar,ThemeToggle}.tsx`、`shell.css`、`workspaceNav.css`、新 `BrandMark.tsx`、`components/sidebar/{WorkspaceSidebar.tsx,sidebar.css}` + 对应测试（仅必要） | `pnpm --dir web test --run src/components/shell src/components/sidebar` |
| T2220-2 | 主会话舞台 + Composer | `components/mainsession/**`、`components/composer/**`（TSX/CSS/测试） | `pnpm --dir web test --run src/components/mainsession src/components/composer` |
| T2220-3 | 工作树看板 + 命令面板 + 新建运行 + 共享 Modal + 交付卡 | `components/worktrees/**`、`components/commandpalette/**`、`components/newrun/**`、`components/modal/**` | `pnpm --dir web test --run src/components/worktrees src/components/commandpalette src/components/newrun src/components/modal` |
| T2220-4 | 浮层/视图皮肤 A：AI 同事、Needs You、邮箱、外部 Agent、主机、多仓、Issues、健康、Inspector | `components/{bots,needsyou,mailbox,external,remote,multirepo,issues,health,inspector}/**` | `pnpm --dir web test --run src/components/bots src/components/needsyou src/components/mailbox src/components/external src/components/remote src/components/multirepo src/components/issues src/components/health src/components/inspector` |
| T2220-5 | 浮层/视图皮肤 B：时间线、工作流、生态中心、历史、Live、归档、审阅、Stream、Gates、Threads、Queue、Retry、Goals、Checkpoints | `components/{timeline,workflows,ecosystem,history,live,runarchive,review,stream,gates,threads,queue,retry,goals,checkpoints}/**` | `pnpm --dir web test --run` 上述目录 |
