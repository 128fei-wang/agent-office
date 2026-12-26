# T2220-3 · 工作树看板 / 命令面板 / 新建运行 / 共享 Modal / 交付卡

先读：`docs/workbench/UI_REDESIGN_OBSERVATORY.md` §3–4、`web/src/styles/tokens.css`、改版前截图 `wt/ui-before/02-worktrees.png`、`03-palette.png`。共同纪律与 CSS/测试保护见 `README.md`。

## 文件白名单
- `web/src/components/worktrees/**`（`WorktreeBoard.tsx`、`WorktreeCard.tsx`、`worktrees.css`、`deliveryCard.css`、`WorktreeBoard.test.tsx` 等；测试仅必要同步）
- `web/src/components/commandpalette/**`（`CommandPalette.tsx`、`commandItems.ts` 等、`commandpalette.css`、测试）
- `web/src/components/newrun/**`（`NewRunModal.tsx`、`newrun.css`、测试）
- `web/src/components/modal/**`（`Modal.tsx`、`modal.css`）
- 不改其他目录。

## 设计方向

### 1. 共享 Modal（`modal.css`，影响所有弹窗，先做）
- `.ao-modal-overlay`：`background: var(--ao-backdrop)` **+ `backdrop-filter: blur(14px) saturate(140%)`**（玻璃遮罩），径向可加细腻暗角；`animation: ao-fade-in var(--ao-dur-fast) var(--ao-ease-out)`。
- `.ao-modal-dialog`：实底内容面 `var(--ao-surface-raised)`（**不用整窗玻璃**），`border-radius: var(--ao-radius-xl)`（28px；≤640px 用 `var(--ao-radius-lg)`），`border: 1px solid var(--ao-border-soft)`，`box-shadow: var(--ao-shadow-float)`，顶部 1px 内高光 `inset 0 1px 0 var(--ao-glass-highlight)`（浅色时可用 `var(--ao-border-soft)` 替换避免过亮）；入场 `animation: ao-sheet-in var(--ao-dur) var(--ao-ease-spring)`。`transform-origin: center`。
- `.ao-modal-close`：34px 圆形，`var(--ao-surface-muted)` 透明底 hover `var(--ao-hover)`，不描边，hover 旋转 90°（`transition: transform var(--ao-dur) var(--ao-ease-spring)`，reduced-motion 已全局禁用）。
- 窄屏保持现有尺寸与可点区域（≥44px 处保留）。

### 2. 命令面板（`CommandPalette.tsx` + `commandpalette.css`）
- 整体：**Spotlight 玻璃面板**。`.ao-command-palette`：`width: min(640px, calc(100vw - 32px))`，`border-radius: 22px`，`background: var(--ao-glass-bg-strong)`、`backdrop-filter: blur(30px) saturate(190%)`、`border: 1px solid var(--ao-glass-border)`、`box-shadow: var(--ao-shadow-float), inset 0 1px 0 var(--ao-glass-highlight)`，`overflow: hidden`；遮罩层（检查现有 overlay class）加 `backdrop-filter: blur(10px)`。
- `.ao-command-palette-search`：高 60px，padding 0 18px，无底边重线（用 `var(--ao-border-soft)`），`.ao-command-palette-search-icon` 18px `var(--ao-muted)`，`.ao-command-palette-input` 17–18px、600? 500、placeholder `var(--ao-faint)`；右侧 `.ao-command-palette-hint`（⌘K）做 keycap（`.ao-kbd` 风格：`var(--ao-surface-muted)` + hairline + 11px）。
- 列表 `.ao-command-palette-list` padding 8px；`.ao-command-palette-group-label` 11px/600 大写 `letter-spacing: 0.06em` `var(--ao-muted)` padding 10px 12px 6px；列表项（检查现有 option class）：高 40px、radius 12px、padding 0 12px、gap 10px、13.5px；选中/`aria-selected`/现有关键类：`background: var(--ao-selected)` + 左侧 3px 星线（`box-shadow: inset 3px 0 0 var(--ao-accent)`）+ 文字 `var(--ao-text)` 600；hover `var(--ao-hover)`；`.ao-command-palette-empty` 居中 13px muted padding 28px。保留 `role=listbox/option` 与全部 testid（`command-palette`、`command-palette-input`、`command-palette-list`）。
- 页脚品牌行：在面板底部（列表之后、组件内）加 `<div className="ao-command-palette-footer" aria-hidden="true"><span className="ao-command-palette-star">✦</span> 星辰记录过去，而我推倒重演。<span className="ao-kbd">⌘K</span><span className="ao-kbd">Esc</span></div>`（仅装饰，`aria-hidden`，不干扰键盘/role；样式：高 34px、hairline 顶边、11.5px `var(--ao-muted)`、两侧对齐、`star` 用 `var(--ao-gold)`）。
- 移动端 ≤640px：宽度 `calc(100vw - 16px)`，圆角 18px。

### 3. 工作树看板（`WorktreeBoard.tsx` / `WorktreeCard.tsx` / `worktrees.css`）
- 外层 overlay/sheet（检查现有类，如 `.ao-worktree-overlay` / `.ao-worktree-modal`）：**大玻璃 sheet**：`background: var(--ao-glass-bg-strong)` + `backdrop-filter: blur(30px) saturate(180%)` + `border-radius: var(--ao-radius-xl)`（或现宽度 `min(980px, …)` 保持内容宽）+ `box-shadow: var(--ao-shadow-float), inset 0 1px 0 var(--ao-glass-highlight)` + hairline；遮罩 `backdrop-filter: blur(12px)` + `var(--ao-backdrop)`。列表滚动区域可设背景透明/微白（内部卡片为实底白/深面板）。
- `.ao-worktree-header`：`.ao-worktree-title` **24px / 650 / `var(--ao-font-display)` 或 SF**、`letter-spacing:-0.02em`；`.ao-worktree-summary` 12.5px `var(--ao-muted)`；工具区（工作区下拉、发起竞速、刷新、清理旧工作树、关闭）统一 34px pill 按钮：`ao-worktree-button` ghost 透明/hairline hover；`is-primary`（发起竞速）= 墨黑药丸（`var(--ao-ink)`/`var(--ao-on-ink)`）；`is-quiet` 纯文字 muted；下拉 `.ao-worktree-sort__select` 填充式圆角 10px。
- `.ao-worktree-filter-bar` / `.ao-worktree-status-chips`：做成 Apple **分段控件**（轨道 `var(--ao-surface-muted)`、pill、active 拇指白/深面板 + shadow-sm + 计数 muted）；搜索 `.ao-worktree-search` pill 填充 36px；排序 quiet。不要一排描边蓝胶囊。
- `.ao-worktree-grid`：gap 16px；`≤900px` 1 列或自动填充；分组标题 `.ao-worktree-group-title` 14px/600 + `.ao-worktree-group-count` muted；`.ao-worktree-group-head` 弱分隔。
- `.ao-worktree-card`：实底 `var(--ao-surface)`、`border-radius: var(--ao-radius-lg)`（20px）、`border: 1px solid var(--ao-border-soft)`、`box-shadow: var(--ao-shadow-sm)`、padding 16px、transition transform/box-shadow `var(--ao-ease-spring)`；hover：`transform: translateY(-2px)` + `var(--ao-shadow-card)` + 边框 `var(--ao-border)`；active scale .995。状态语义用左侧星线：在 `.ao-worktree-card` 上用 `box-shadow: inset 3px 0 0 color` 依据现有状态修饰类（检查 TSX 中状态类名/`data-*`），或对 `.ao-worktree-card-glyph`/`.ao-worktree-card-status` 着色：完成→`var(--ao-success)`、进行中→`var(--ao-accent)`、失败/阻塞→`var(--ao-danger)`、待验收/审批→`var(--ao-gold)`。
  - `.ao-worktree-card-title` 15px/650 行高 1.35（最多 2 行）；`.ao-worktree-card-status-row` 12px muted；`.ao-worktree-card-glyph` 状态星点 + 光晕；`.ao-worktree-card-meta` 12px muted 单行；`.ao-worktree-card-branch` mono 11.5px `var(--ao-surface-muted)` 药丸；`.ao-worktree-card-time` 11.5px `var(--ao-faint)`；`.ao-worktree-card-actions` 按钮（查看改动/交付卡）= 32px pill（ghost 描边或填充 `var(--ao-surface-muted)`），hover `var(--ao-hover)`。
- 清理预览面板（`.ao-worktree-cleanup*`）：做成玻璃/淡底提示条（`var(--ao-surface-muted)`、radius 14、无重边），确认清理=墨黑或强调主按钮，取消 quiet；`worktree-cleanup-*` testid/文案不改。
- `.ao-worktree-empty` 空态：星点 glyph + 居中标题（16px/600）+ 说明 muted。

### 4. 新建运行（`NewRunModal.tsx` + `newrun.css`）
- 头部：标题 20–22px/650 编辑式；`.ao-newrun-step-index` 做渐变星标圆形（`background: var(--ao-gradient-accent)`、`var(--ao-on-accent)` 11px/700、22px 圆或 24px 圆角方块）；`.ao-newrun-step` 卡片化（`var(--ao-surface)`、radius `var(--ao-radius-lg)`、hairline、`var(--ao-shadow-sm)`、padding 16px、gap 16px）；`.ao-newrun-step-heading` 15px/600；`.ao-newrun-field` 标签 12px/600 muted；输入/下拉填充式（`var(--ao-surface-muted)`、无重边、focus `var(--ao-focus-ring)`）；模板卡 `.ao-newrun-template-picker` 卡片 hover 上浮 + 选中 `var(--ao-selected)` + accent 边；`.ao-newrun-hint` 11.5px muted；主按钮墨黑药丸（`var(--ao-ink)`/`var(--ao-on-ink)`），取消 quiet。保留全部 testid 与文案/role。

### 5. 交付卡（`worktrees/deliveryCard.css`）
- 与 Modal 语言一致：头部大标题、状态徽章安静胶囊（语义色 soft/文字）、分区卡片实底 + hairline + radius 16、主操作墨黑/accent 药丸、危险操作文字红；代码/diff 区 `var(--ao-code-bg)` radius 12；不改 testid/文案。

## 保护清单
- 命令面板：`data-testid="command-palette"`、`command-palette-input`、`command-palette-list`、`role="option"` 顺序与文案（`CommandPalette.test.tsx` 断言 optionIds、selectedOptionId、最近使用/分组等）；键盘上下/回车/Esc 行为不动。
- 工作树看板：所有 `worktree-*` testids（overlay、close、cleanup-open、cleanup-panel、cleanup-confirm、cleanup-cancel、cleanup-result、cleanup-dismiss、cleanup-error、card-*、card-open-* 等）与文案断言（见 `WorktreeBoard.test.tsx`，例如 `全部 N`、`待验收 5`、`清理旧工作树`、清理预览/结果文案——不要改）。`data-testid="worktree-card-*"` 结构保留。
- 新建运行：`NewRunModal.test.tsx` 的 role/label/testid/文案。
- Modal：`Modal` 的 focus trap/滚动锁/`role="dialog"` 不动；`modal.css` 类名保留。
- **禁止**：删除 DOM 文本节点、改 `aria-label`/accessible name、改逻辑/事件/文案语义。

## 验收命令
- `pnpm --dir web format`（仅白名单文件）
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees src/components/commandpalette src/components/newrun src/components/modal`
- `pnpm --dir web build`

## 交付格式
变更文件清单 / 验收命令与输出 / 设计要点 / 测试是否改动及原因 / 未完成与风险。
