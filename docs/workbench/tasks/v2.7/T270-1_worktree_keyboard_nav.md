# T270-1 · 工作树看板键盘导航：j / k（↑ / ↓）在卡片打开按钮间移动焦点，Home / End 首尾

## 背景
工作树看板常见 50 张卡，每张卡的标题区是一个打开按钮（`worktree-card-open-<id>`，点击打开对应主会话或 diff）。Currently 只能 Tab 或鼠标。与 v2.6.0 Needs You 收件箱的键盘导航对齐：`j`/`k`/↑/↓/Home/End 在卡片间移动焦点，`Enter` 打开。

## 目标
在 `WorktreeBoard` 的根容器（`.ao-worktree-board`）挂 `onKeyDown`：非输入目标、无修饰键时，`j`/`J`/`ArrowDown` 聚焦下一张卡的打开按钮，`k`/`K`/`ArrowUp` 上一张，`Home` 首张，`End` 末张；不环绕（越界停住）；`preventDefault()` 防滚动；`scrollIntoView({block:'nearest'})`（jsdom 下缺失则跳过）。焦点列表只取当前筛选/搜索/排序后渲染的卡片按钮（`[data-testid^="worktree-card-open-"]`，跳过 disabled）。

## 现有基础（先读）
- `web/src/components/worktrees/WorktreeBoard.tsx`：`<Modal … testId="worktree-board" overlayTestId="worktree-overlay">` 内根节点 `<div className="ao-worktree-board">`（~258）；筛选栏（`worktree-search` 输入框、`worktree-sort` select、chips）、卡片由 `WorktreeCard` 渲染（`data-testid={`worktree-card-open-${card.id}`}` 按钮）；组件已 import `useRef`、`useState`、`useMemo` 等（按需补 `type KeyboardEvent as ReactKeyboardEvent`）。
- `web/src/components/shell/shortcuts.ts`：`isEditableTarget(target)`（可直接 import；覆盖 input/textarea/select/contenteditable）。
- `WorktreeBoard.test.tsx`：现有 render/fixture 方式（沿用；卡片组件可能用 mock 或真实 `WorktreeCard`——按测试现状写）。

## 文件白名单
- 改 `web/src/components/worktrees/WorktreeBoard.tsx`、`WorktreeBoard.test.tsx`
- 改 `web/src/components/worktrees/worktrees.css`（仅如需 `:focus-visible` 样式，tokens-only）
- 不改其它文件（不改 `WorktreeCard.tsx`、`worktreeUtils.ts`）

## 接口契约
- 新增 `const boardRef = useRef<HTMLDivElement | null>(null);` 挂到 `<div className="ao-worktree-board" ref={boardRef} onKeyDown={handleBoardKeyDown}>`（必要时加 `data-testid="worktree-board-body"` 便于测试；不要改 Modal 的 `testId="worktree-board"`）。
- `handleBoardKeyDown(event: ReactKeyboardEvent<HTMLDivElement>)`：
  - `if (event.metaKey || event.ctrlKey || event.altKey) return;`
  - `if (isEditableTarget(event.target)) return;`（在 `worktree-search` 输入框或 `worktree-sort` 下拉里按键不移动焦点）
  - key 映射：`j`/`J`/`ArrowDown` → +1；`k`/`K`/`ArrowUp` → -1；`Home` → 0；`End` → last；其它 return。
  - `const buttons = Array.from(boardRef.current?.querySelectorAll<HTMLButtonElement>('[data-testid^="worktree-card-open-"]') ?? []).filter((el) => !el.disabled && el.isConnected);` 空 → return（不 preventDefault）。
  - `current = buttons.indexOf(document.activeElement as HTMLButtonElement)`；目标：Home→0；End→length-1；+1：`current < 0 ? 0 : Math.min(length-1, current+1)`；-1：`current < 0 ? length-1 : Math.max(0, current-1)`。
  - `event.preventDefault(); target.focus(); if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'nearest' });`
- 不改变现有 chips/搜索/排序/清除/空态/关闭逻辑。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 测试要求（`WorktreeBoard.test.tsx` 新增 describe）
- 渲染 3 张卡：`fireEvent.keyDown(boardRoot, { key: 'j' })` → activeElement 为第 1 张的 `worktree-card-open-*`；再 `j` → 第 2 张；`k` → 第 1 张；第 1 张再 `k` 停住；`End` → 第 3 张；`Home` → 第 1 张；`ArrowDown`/`ArrowUp` 同效；`J`/`K` 大写同效；`fireEvent.keyDown` 返回 false（已 preventDefault）。
- 从容器外按 `k`/`ArrowUp` 进入 → 末张；从容器外按 `j` → 首张（可 blur 后触发）。
- 在 `worktree-search` 输入框（或 `worktree-sort` 下拉）上按 `j` 不移动焦点。
- 带 `ctrlKey`/`metaKey`/`altKey` 的 `j` 不移动焦点。
- 过滤后（如点某状态 chip 只剩 1 张卡）`End` 只到可见的那张。
- 现有测试全部保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
