# T260-1 · Needs You 收件箱键盘导航：j / k（↑ / ↓）在待处理项主操作按钮间移动焦点，Home / End 首尾

## 背景
Needs You 收件箱统一模式常见 10+ 项待处理（失败、Gate、等待等），每项右下角一个主操作按钮（`needs-you-item-action-<id>`）。只靠鼠标/Tab 很多次才能到达想要的项。Orca 式顺手：打开收件箱后 `j` / `k`（或 ↓ / ↑）逐项移动焦点，`Enter` 直接触发焦点按钮（原生按钮行为），`Home` / `End` 到首/尾项。

## 目标
在统一模式（`items !== undefined`）的收件箱主体容器上加 `ref` + `onKeyDown`：非输入目标、无修饰键时，`j`/`J`/`ArrowDown` 聚焦下一项主操作按钮，`k`/`K`/`ArrowUp` 聚焦上一项，`Home` 首项，`End` 尾项；不环绕（越界停住）；`preventDefault()` 防方向键滚动页面；按钮列表只取当前可见（按当前类型筛选后的）项，且跳过 disabled。

## 现有基础（先读）
- `web/src/components/needsyou/NeedsYouInbox.tsx`：
  - `const unifiedMode = items !== undefined;`（~332）；`filteredUnifiedItems = useMemo(() => filterNeedsYouItems(unifiedItems, kindFilter), …)`（~335）；
  - 统一模式主体 `<div className="ao-needsyou-body">`（~781）内渲染分组与 `<article data-testid={`needs-you-item-${item.id}`}>`，每项主操作按钮 `<button type="button" className="ao-needsyou-button is-primary" data-testid={`needs-you-item-action-${item.id}`} …>`（~908）；
  - import 了 `useEffect, useId, useMemo, useRef, useState, type FormEvent`（第 9 行；需要 `type KeyboardEvent as ReactKeyboardEvent` 时自行补充导入）。
- `web/src/components/shell/shortcuts.ts`：`isEditableTarget(target)`（可直接 import 复用）。
- `NeedsYouInbox.test.tsx`：现有统一模式测试的 fixture/render 方式（沿用）。

## 文件白名单
- 改 `web/src/components/needsyou/NeedsYouInbox.tsx`
- 改 `web/src/components/needsyou/NeedsYouInbox.test.tsx`
- 改 `web/src/components/needsyou/needsyou.css`（仅如需 `:focus-visible` 样式，tokens-only）
- 不改其它文件

## 接口契约
- 主体容器：`const unifiedBodyRef = useRef<HTMLDivElement | null>(null);`；统一模式 `<div className="ao-needsyou-body" data-testid="needs-you-body" ref={unifiedBodyRef} onKeyDown={handleUnifiedBodyKeyDown}>`（旧模式 div 不加 testid、不挂 handler）。
- `handleUnifiedBodyKeyDown(event: ReactKeyboardEvent<HTMLDivElement>)`：
  - `if (event.metaKey || event.ctrlKey || event.altKey) return;`
  - `if (isEditableTarget(event.target)) return;`
  - `const key = event.key;` 映射：`j`/`J`/`ArrowDown` → +1；`k`/`K`/`ArrowUp` → -1；`Home` → 0；`End` → last；其它 return。
  - 列表：`const buttons = Array.from(unifiedBodyRef.current?.querySelectorAll<HTMLButtonElement>('[data-testid^="needs-you-item-action-"]') ?? []).filter((el) => !el.disabled && el.isConnected);`（jsdom 中 `isConnected` 为 true；不需要可见性判断）
  - 空列表 → return（不 preventDefault）。
  - `const active = document.activeElement; const current = buttons.indexOf(active as HTMLButtonElement);`
  - 计算目标：Home → 0；End → buttons.length-1；+1：`current < 0 ? 0 : Math.min(buttons.length - 1, current + 1)`；-1：`current < 0 ? buttons.length - 1 : Math.max(0, current - 1)`（`k`/↑ 从容器外进入时聚焦最后一项，`j`/↓ 进入时聚焦第一项）。
  - `event.preventDefault(); const target = buttons[nextIndex]; target.focus(); if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'nearest' });`
- 不影响现有行为：点击/打开/选择项/筛选/关闭/Esc 等逻辑不变；在收件箱内的输入框（如 Gate 输入）打字 `j`/`k` 不移动焦点。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/needsyou`
- `bash scripts/check.sh`

## 测试要求（`NeedsYouInbox.test.tsx`）
- 渲染统一模式 3 项（沿用现有 fixture）：聚焦 `needs-you-body`（或 container）后 `fireEvent.keyDown(body, { key: 'j' })` → `document.activeElement` 为第 1 项主操作按钮；再 `j` → 第 2 项；`k` → 第 1 项；第 1 项上再 `k` → 停在第 1 项；`End` → 第 3 项；`Home` → 第 1 项；`ArrowDown`/`ArrowUp` 与 j/k 等效。
- 焦点在收件箱内输入框（若有 input/textarea 的现有 fixture；没有可用 `fireEvent.keyDown(input, { key: 'j' })` 于任意 input）时按 `j` 不改变 activeElement。
- 带修饰键（ctrlKey/metaKey/altKey）的 `j` 不移动焦点。
- 现有测试全部保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
