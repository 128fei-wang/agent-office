# T2220-2 · 主会话舞台 + Composer：编辑式头部 / 星体决策卡 / 空气感对话 / 浮层输入框

先读：`docs/workbench/UI_REDESIGN_OBSERVATORY.md` §3–4、`web/src/styles/tokens.css`、改版前截图 `wt/ui-before/01-main-light.png`。共同纪律与 CSS/测试保护见 `README.md`。当前主会话是**核心戏眼**：现在太密、按钮多、审批卡橙框重，要变成「Apple 质感 + 观测台叙事」的舞台。

## 文件白名单
- `web/src/components/mainsession/**`（所有 `.tsx` / `.css` / `.test.tsx`，测试仅必要同步）
- `web/src/components/composer/**`（`Composer.tsx`、`composer.css`、`Composer.test.tsx`）
- 不改 `App.tsx`、不改 `shell/*`/`sidebar/*`/`worktrees/*`（其他任务负责）。

## 设计方向（按优先级）
1. **大标题 + 清晰层级**：`.ao-main-session-header` 变 Apple 编辑式头部：
   - `.ao-main-session-header__title` 标题 20–22px（`var(--ao-font-display)` 衬线或 SF 600，`letter-spacing:-0.02em`；中文用 `var(--ao-font-display)` 时确保 `'Songti SC'` 回退可读，可在 `.ao-main-session-header__title h1/.ao-main-session-title` 试衬线，若中文显细可改 SF 600）。标题旁状态徽章（`.ao-main-session-status-badge`）做安静胶囊（无重边：`var(--ao-surface-muted)` + `var(--ao-muted)`，11.5px；已归档用 `var(--ao-warning-soft)`）。
   - `.ao-main-session-header__meta` 12px `var(--ao-muted)` 单行；`.ao-main-session-workspace-switch` 做成轻量弹出按钮（hover `var(--ao-hover)`）；`ContextMeter` 是进度条 → 细线 4px 渐变 `var(--ao-gradient-accent)`→track `var(--ao-border-soft)`，文字 11.5px tabular。
   - `.ao-main-session-header__actions`：按钮统一 32px 高、pill/11px 圆角、gap 6px；`.ao-main-session-button` 默认 ghost（透明底、hairline 边 `var(--ao-border-soft)`、`var(--ao-text-2)`，hover `var(--ao-hover)`+文字 `var(--ao-text)`）；`.is-primary` = **墨黑药丸**（`var(--ao-ink)` 底 / `var(--ao-on-ink)` 字、600、`var(--ao-shadow-sm)`、hover 上浮 1px）；`.is-quiet` 无边框纯文字/图标按钮、`var(--ao-muted)`；动作过多时允许 `flex-wrap: wrap` 行距 6px，不横向溢出；≤920px 收紧 padding。
2. **左会话栏**（`MainSessionList.tsx` + `sessionList.css`）：
   - `.ao-main-session__sidebar` 从「白底卡片列」变安静导航栏：背景透明/`var(--ao-surface-muted)` 淡底（或玻璃？它是功能层可轻玻璃：`var(--ao-glass-bg)` + blur + 右边 hairline；**只这一处玻璃**），宽 ~252px，圆角 0（贴边）或 `var(--ao-radius-lg)` 视现有布局；padding 14px 12px。
   - `.ao-main-session__sidebar-head` + `main-session-new`（新会话按钮）：墨黑药丸或强调蓝药丸，高 36px、圆角 pill、`width: 100%`，hover 上浮。
   - `.ao-main-session__sidebar-title` 小 caps（11px/600/`letter-spacing:.06em`/`var(--ao-muted)`）。
   - `.ao-session-list__tabs` 做分段控件（pill 轨道 `var(--ao-surface-muted)`，active 白/深面板拇指 + `var(--ao-shadow-sm)`）；`.ao-session-list__search` 填充式圆角 11px 无重边；过滤 chips 降噪（选中 `var(--ao-selected)` + accent 文本，未选透明/ muted）。
   - 会话项（`.ao-session-list-item` 及 `__top`/`__title`/`__meta`）：两行式，圆角 `var(--ao-radius-md)`，gap 2px，去掉行间硬线；标题 13.5px/600 单行截断；meta 11.5px muted；当前选中（`is-active`/`aria-current` 等现有类）：`background: var(--ao-selected)` + inset 3px 左侧星线 `var(--ao-accent)`；hover `var(--ao-hover)`；生成中/失败状态用星点。菜单按钮 quiet。
3. **对话与工具卡**（`SessionThread.tsx` + `mainsession.css`）：
   - `.ao-main-session-thread` 内容最大宽 ~820–880px 居中、padding 24–28px 上下；消息间距 18–22px，空气感。
   - `.ao-main-session-message__author` 12px/600 柔和（可加小圆点/星点）；`.ao-main-session-message__bubble`：assistant 无气泡（透明、直接排版）或极淡 `var(--ao-surface-muted)` 圆角 16px；user 气泡 `var(--ao-surface-muted)` 圆角 18px 内边距 12px 16px；`.ao-main-session-markdown` 行高 1.65；代码块 `var(--ao-code-bg)` + 12px 圆角 + hairline。
   - `.ao-main-session-tool`（工具调用）：可折叠卡片风（参考 claudecodeui）：`var(--ao-surface)` + `1px solid var(--ao-border-soft)` + 圆角 14px + `var(--ao-shadow-sm)`，hover `var(--ao-shadow-card)`；`__head` 12.5px，`__kind` 做小胶囊（`var(--ao-surface-muted)`，mono 11px）。不要整卡玻璃。
   - **决策/审批卡**（`SessionThread.tsx` 中 `aria-label={需要你确认：…}` 的 `role="group"`、`.ao-main-session-permission*`、`.ao-main-session-decision-badge`、命令行 `pre`）：从橙色大框改成 **「任务控制卡」**：实底 `var(--ao-surface)` + 圆角 `var(--ao-radius-lg)` + `var(--ao-shadow-card)` + hairline，左侧 4px 琥珀星线（`box-shadow: inset 4px 0 0 var(--ao-gold)` 或 ::before 渐变 `linear-gradient(var(--ao-gold), var(--ao-warning))`），顶部 `eyebrow` 用 `var(--ao-gold)`/`var(--ao-warning)` 11px 大写 letterspaced；标题 15px/600；风险徽章（中风险）做成安静 `var(--ao-warning-soft)` + `var(--ao-warning)` 胶囊；命令预览区 `var(--ao-code-bg)` + 圆角 12px + mono 12px 可滚动；操作按钮：允许 = 墨黑/强调主按钮（`var(--ao-ink)` 或 `var(--ao-accent)` 实底白字，取对比度更好的：建议 accent 实底 `var(--ao-accent)`+`var(--ao-on-accent)`，圆角 pill，高 34px）、始终允许 = quiet 玻璃/描边按钮、拒绝 = 文字红按钮（`var(--ao-danger)` 文本 + hover `var(--ao-danger-soft)` 自然胶囊，不要大红底）；已决策状态 `.ao-main-session-permission-resolved[data-decision=...]` 保持低调（淡底 + 小徽章）。
   - `.ao-main-session-details` / `result` / `complete` 等沿用现有结构，用新 token 精修间距与边框。
4. **Composer（`Composer.tsx` + `composer.css`）**：
   - 输入区做 **浮层玻璃胶囊**：外层 `.ao-composer` 容器（检查 CSS 结构）`background: var(--ao-glass-bg-strong)`、`backdrop-filter: blur(var(--ao-glass-blur)) saturate(180%)`、`border: 1px solid var(--ao-glass-border)`、`border-radius: var(--ao-radius-lg)`（或 22px）、`box-shadow: var(--ao-shadow-float)`（`var(--ao-shadow-float)`），聚焦时 `box-shadow: var(--ao-focus-ring), var(--ao-shadow-float)`；padding 12px 14px；textarea 14px、行高 1.55、无边框无内阴影、placeholder `var(--ao-faint)`；最小高度按现有。
   - 发送按钮 `.ao-composer-send`：36px 圆形/药丸，主色 `var(--ao-accent)`+`var(--ao-on-accent)`（或墨黑），disabled 降透明；hover 上浮/缩放 `var(--ao-ease-spring)`。
   - 路由/模式/模型控件（`.ao-composer-field`、`.ao-composer-route-toggle`、`.ao-composer-controls`、`.ao-composer-effective`）：都做成 quiet 小药丸（11.5–12px，`var(--ao-surface-muted)` 或透明 + hover），不要一圈重边；`.ao-composer-offline` / `-notice` 用柔和提示条；`.ao-composer-route-picker` 弹出层做玻璃/实底浮层（`var(--ao-surface-raised)` + `var(--ao-shadow-float)` + 圆角 14）。
   - 移动端 ≤640px：composer 不溢出，按钮换行规则保持现有测试行为。
5. **空态 / 引导**（`.ao-main-session-onboarding`、`.ao-main-session-thread-empty` 等）：用 `var(--ao-font-display)` 大标题（22–24px）+ `var(--ao-muted)` 说明；在空态（thread-empty 或 onboarding 顶部）加一行 `aria-hidden` 的品牌诗句 `<p className="ao-main-session-tagline" aria-hidden="true">星辰记录过去，而我推倒重演。</p>`（12px letterspaced `var(--ao-muted)`，前面可加一枚四芒星 `✦` 用 `var(--ao-gold)`）；不替换/不删除任何现有测试断言的文案与按钮。
6. 不改任何业务逻辑、事件、状态、快捷键（`g` 序列、⌘K 等）与 `data-testid`/`aria-label`/accessible name。

## 保护清单（测试必须原样通过；抽查自 `.test.tsx`）
- 所有 `main-session-*` testids（root、new、onboarding、view、status、archived-badge、workspace-switch、quick-ask-open、unarchive、resume、setup-open、permissions-open、audit-open、files-open、terminal-open、dispatch-open、changes-open、stop、work-toggle、diff-toggle、legacy、error、composer、item-*、event-*、thread 等）。
- 文本/角色：`需要你确认：…` group 的 accessible name、`需要你确认` 文本、允许/始终允许/拒绝按钮名、会话切换 `aria-current`、列表 tab 名称（全部/已归档等）、`新会话` 按钮、Composer 占位与发送按钮/快捷键提示文本。
- 类名：`ao-main-session-permission-resolved[data-decision]`、`.ao-main-session-decision-badge`、`.ao-session-list-item*`、`.ao-composer-*` 等测试查询的类名/属性保留。
- **禁止**：删除 DOM 文本节点（视觉隐藏用 `.ao-visually-hidden`）、更改 `aria-label`/accessible name、改业务逻辑或事件绑定。

## 验收命令
- `pnpm --dir web format`（仅白名单文件）
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/mainsession src/components/composer`
- `pnpm --dir web build`

## 交付格式
变更文件清单 / 验收命令与输出 / 设计要点（头部、审批卡、对话、composer、空态诗句的位置）/ 测试是否改动及原因 / 未完成与风险。
