# T2220-1 · Shell：品牌北极星标 / 单行顶栏 / 分段导航 / 玻璃侧栏 / 状态栏

先读：`docs/workbench/UI_REDESIGN_OBSERVATORY.md` §3–4、`web/src/styles/tokens.css`（新 token：`--ao-glass-*`、`--ao-ink/--ao-on-ink/--ao-on-accent`、`--ao-gradient-accent`、`--ao-gold`、`--ao-ease-spring`、`--ao-dur*`、`--ao-shadow-card/float`、`--ao-font-display`、`--ao-text-2xl/3xl`、`--ao-canvas`）、改版前截图 `wt/ui-before/01-main-light.png`。共同纪律与 CSS/测试保护见 `README.md`。

## 文件白名单
- `web/src/components/shell/WorkspaceHeader.tsx`、`WorkspaceNav.tsx`、`StatusBar.tsx`、`ThemeToggle.tsx`、`shell.css`、`workspaceNav.css`
- 新建 `web/src/components/shell/BrandMark.tsx`（+ 可选 `BrandMark.css`，或样式并入 `shell.css`）
- `web/src/components/sidebar/WorkspaceSidebar.tsx`、`sidebar.css`
- 对应测试：`shell/{WorkspaceHeader,WorkspaceNav,StatusBar,ThemeToggle}.test.tsx`、`sidebar/WorkspaceSidebar.test.tsx`（**仅在确有必要时**小幅同步，并在交付说明写清原因；优先保持测试零改动通过）

## 要求

### 1. 品牌标 `BrandMark.tsx`（新）
- 导出 `BrandMark({ size?: number; className?: string })`；`aria-hidden="true"`（纯装饰）。
- 设计：圆角方形玻璃/渐变徽章（`background: var(--ao-gradient-accent)`，`border-radius: 29%`，顶部 1px 高光 `inset 0 1px 0 var(--ao-glass-highlight)` + `box-shadow: var(--ao-shadow-sm)`），中央为**四芒北极星**（细长竖横尖角，`fill: var(--ao-on-accent)`），右下角一枚小轨道弧点。尺寸默认 30px。
- 用于侧栏品牌位（替换原 `.ao-sidebar-mark` 里的 "AO" 文本；保留 `.ao-sidebar-mark` 类名节点，内部放 `<BrandMark size={30} />`）。

### 2. 顶栏 `WorkspaceHeader` + `shell.css`
- `.ao-header` 改为 **56px 单行玻璃指挥条**：`background: var(--ao-toolbar-bg)`、`backdrop-filter: blur(var(--ao-glass-blur)) saturate(180%)`、底边 hairline `var(--ao-border-soft)`（或 `var(--ao-glass-highlight)` 内高光），轻微底部投影；`position: sticky` 如需保持原布局可不动。
- 左侧 `.ao-header-title`：`.ao-header-heading` 16–17px / 600 / `letter-spacing:-0.02em`，超长省略；`.ao-header-meta` 12px  muted；状态点做星体：`.ao-status-dot` 圆点可加 `box-shadow: 0 0 0 3px color-mix(in srgb, currentColor 18%, transparent)`；`.ao-perm-pill` 降噪（无描边/淡底、11px、`var(--ao-muted)`；`is-full` 用 `var(--ao-warning-soft)`+`var(--ao-warning)`）。
- 右侧 `.ao-header-actions`：间距 6px；所有 `.ao-header-button` 统一 34px 高、pill/12px 圆角、透明底 + hover `var(--ao-hover)`；**工具类按钮**（`.ao-header-utility`、`.ao-header-refresh`、`.ao-header-workbench`、`.ao-header-inspector-toggle` 等非主 CTA）在视觉上只显示 16px 图标，把 `.ao-header-button-label` 用 sr-only 方式视觉隐藏（**不要 `display:none`，保留可访问名**，如 `主机、配对与放置`、`刷新`、`快速打开命令面板`、`待处理`、`邮箱` 等测试按 accessible name 查找）。badge（`needsyou-badge` / `mailbox-unread-badge`）保留并做成右上角小红/琥珀点或数字胶囊。
- `.ao-header-command`（快速打开）改成 **搜索胶囊**：放在按钮组靠左/靠前位置（可 `order: -1`），宽约 168–200px，内容为放大镜 +「快速打开」+ 装饰 `<span className="ao-header-kbd" aria-hidden="true">⌘K</span>`（kbd：`var(--ao-kbd)` 或自写 keycap 样式；在 `WorkspaceHeader.tsx` 的 command 按钮内加入该 span，`aria-hidden` 不影响 accessible name）；`background: var(--ao-surface-muted)`、透明边框、hover 加深。
- `.ao-header-pause`（继续调度/暂停）：强调胶囊：`background: var(--ao-accent)` + `var(--ao-on-accent)` 或 `var(--ao-accent-soft)` + accent 文字；加载态保留 spinner。
- 「新建运行」按钮（在 WorkspaceHeader 中查找其 class，如 `.ao-header-new`）：**墨黑主 CTA 药丸**：`background: var(--ao-ink); color: var(--ao-on-ink); border-radius: var(--ao-radius-pill); height: 36px; padding: 0 16px; font-weight: 600; box-shadow: var(--ao-shadow-sm)`；hover 上浮 `translateY(-1px)` + `var(--ao-shadow-md)`；active `scale(0.98)`；过渡用 `var(--ao-ease-spring)`。
- ⋯ 溢出菜单按钮与菜单保持可用；菜单项面板做成玻璃浮层（overflow 菜单相关 class 查看现有 class 后追加：`background: var(--ao-glass-bg-strong)`、blur、radius 14、shadow-float、item hover）。
- 移动端（≤920px）：保持现有折叠/显示逻辑，动作区不换行溢出；`新建运行` 仍可见或按现媒体查询处理。

### 3. 导航 `WorkspaceNav` + `workspaceNav.css`
- `.ao-workspace-nav` 改为 **Apple 分段控件玻璃胶囊**：`display: inline-flex; align-self: flex-start; gap: 2px; padding: 4px; margin: 8px 16px 0;`（按现有外边距调整，保持 `data-testid="workspace-nav"`）；`background: var(--ao-glass-bg)`、`border: 1px solid var(--ao-glass-border)`、`border-radius: var(--ao-radius-pill)`、`backdrop-filter: blur(...)`、`box-shadow: var(--ao-glass-shadow)`。
- `.ao-workspace-nav-item`：高 32px、圆角 pill、padding 0 12px、gap 6px、13px/500、颜色 `var(--ao-muted)`、透明底、无边框；hover `var(--ao-hover)` + `var(--ao-text)`；图标 15px。
- `.is-active`：**抬起拇指**：`background: var(--ao-surface-raised)`（浅色白 / 深色深面板）+ `box-shadow: var(--ao-shadow-sm)`、文字 `var(--ao-text)` 600、图标 `var(--ao-accent)` 或渐变星点（可用 `::after` 小星点 `var(--ao-gradient-accent)`）；过渡 `var(--ao-ease-spring)` 220ms。
- `.ao-workspace-nav-note`（「一个工作区，六个入口」）：测试 `toHaveTextContent` 断言其文本存在 → 保留 DOM，用 sr-only 方式视觉隐藏（`.ao-workspace-nav-note { position:absolute; width:1px; height:1px; overflow:hidden; clip-path: inset(50%); white-space:nowrap; }` 或用 `.ao-visually-hidden`）。
- ≤640px：`.ao-workspace-nav` 横向可滚动（`overflow-x:auto; max-width: calc(100vw - 24px); scrollbar-width:none`），不产生页面横向溢出。

### 4. 侧栏 `WorkspaceSidebar` + `sidebar.css`
- `.ao-sidebar-slot` 与 `.ao-sidebar`：**玻璃材质**（`background: var(--ao-sidebar-bg)`、`backdrop-filter: blur(var(--ao-glass-blur)) saturate(180%)`、右边 hairline `var(--ao-border-soft)`、内高光 `inset -1px 0 0 var(--ao-border-soft)`）。移动抽屉 `.is-mobile-open` 保持原有定位/遮罩逻辑不受影响（检查媒体查询后覆盖，勿破坏 `workspace-sidebar.is-mobile-open` 测试）。
- 品牌区：`.ao-sidebar-mark` 内显示 `<BrandMark size={30} />`；`.ao-sidebar-brand-copy` 名称 `Agent Office` 15px/650 `letter-spacing:-0.02em`；副标保留 `工作区` 文本（可加一个 `aria-hidden` 的小字 `OBSERVATORY` 大写 letterspaced `var(--ao-faint)` 11px，如与现有 DOM 冲突可省）。
- `.ao-sidebar-new`（新建运行）：墨黑药丸 CTA（`var(--ao-ink)` / `var(--ao-on-ink)`，高 40px、圆角 `var(--ao-radius-md)`、600、左侧星/加号图标）；hover 上浮。
- 搜索 `.ao-sidebar-search`：`var(--ao-surface-muted)` 填充、无重边、圆角 11px、高 36px；focus-within 用 `var(--ao-focus-ring)`；清除按钮圆点。
- 当前运行卡 `.ao-sidebar-current`：细边框卡片 `var(--ao-shadow-sm)`，选中感 `var(--ao-selected)` 淡底 + 左侧 3px 星线。
- 运行列表：`.ao-sidebar-group-toggle` 小写 caps 风格（11px/600 `var(--ao-muted)`、`letter-spacing: 0.06em`）；`.ao-run-list-item` 行：圆角 `var(--ao-radius-md)`、padding 8px 10px、间距 2px、去掉行间硬边框；`.is-selected`：`background: var(--ao-selected)` + inset 左侧 3px `var(--ao-gradient-accent)` 星线（用 `box-shadow: inset 3px 0 0 var(--ao-accent)` 或 `::before`）+ 标题 600；hover `var(--ao-hover)`；状态点 `.ao-run-dot` 做星体微光（`box-shadow: 0 0 0 3px color-mix(...)`）；`is-running` 可加 `animation: ao-star-pulse 2.4s ease-in-out infinite`（仅当 tests/截图可接受）。元信息行 `.ao-run-meta` 11.5px `var(--ao-faint)`，权限 tag 降噪。
- 底部版本信息保持（`v2.22.0` 由运行时注入）。

### 5. 状态栏 `StatusBar` + `shell.css`
- `.ao-statusbar`：高 28px、`background: var(--ao-toolbar-bg)`、`backdrop-filter: blur(18px) saturate(160%)`、顶部 hairline `var(--ao-border-soft)`、字号 11.5px、颜色 `var(--ao-muted)`；连接点做星体（success `var(--ao-success)` + 微弱光晕）；`code` 用 `var(--ao-surface-muted)` 药丸、11px mono；分隔符弱化。保留所有 testid（`statusbar-connected`、`statusbar-offline`、`workspace-statusbar`）与文本断言（`已连接`、`任务 3` 等）。
- `ThemeToggle`：圆形/胶囊玻璃按钮，hover 显示，保持 `aria-label`/title/文本（测试按 name 查找）。

## 保护清单（测试断言，必须保持）
- 侧栏：`Agent Office`、`工作区`、`新建运行` 按钮名、`data-run-id`、`.ao-run-dot`（`is-running` 等）、`.ao-run-permission`（`is-full`）、`is-mobile-open`、`关闭导航遮罩`/`关闭导航` 按钮名、`还没有运行`、`没有匹配的运行`、`清除搜索`、`正在加载运行…`。
- 导航：`data-testid="workspace-nav"`、`nav-main/nav-worktrees/nav-bots/nav-timeline/nav-workflows/nav-ecosystem`、`aria-current="page"`、`toHaveTextContent('一个工作区，六个入口')`。
- 顶栏：`data-testid="workspace-header"`、`open-needsyou`、`needsyou-badge`、`mailbox-unread-badge`、`open-external-agents`、`open-command-palette`、按钮名 `新建运行`、`继续调度`、`快速打开命令面板`、`主机、配对与放置`（见 `WorkspaceHeader.test.tsx`）。
- 状态栏：上文 testid 与文本。
- **禁止**：删除 DOM 文本节点（用 sr-only 隐藏）、改 `aria-label`/accessible name、改逻辑/状态/事件。

## 验收命令
- `pnpm --dir web format`（仅格式化白名单文件）
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/shell src/components/sidebar`
- `pnpm --dir web build`

## 交付格式
变更文件清单 / 验收命令与输出 / 各表面设计要点（哪些玻璃、哪些实底、哪些文案） / 测试是否改动及原因 / 未完成与风险。
