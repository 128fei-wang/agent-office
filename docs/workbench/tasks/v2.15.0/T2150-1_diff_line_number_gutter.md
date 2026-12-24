# T2150-1 · Diff 视图行号槽换行修复（4 位以上行号逐位竖排、行高被撑到 4 倍）

## 背景（2026-12-24 晚间真机功能测试发现）
工作树看板 → 卡片「查看改动」→ 只读 diff 抽屉（`WorktreeDiffDrawer` → `DiffViewer`）：改动文件是 `web/src/App.tsx`（行号 2003+），**行号列 `.ao-diff-row__num` 把 4 位行号逐位竖排**（"2003" 占 4 行、`height: 75px`、`width: 21px`），行高被撑到 4 倍。原因：`review.css` 写死 `width: 3.2ch`，而该 span 继承 `white-space: normal` + `overflow-wrap: anywhere`，超过 3 位就断行。同一个 `DiffViewer` 也被 `ChangesPane`（主会话审阅/验收）与 `MainSessionChangesPanel` 复用，任何 1000 行以上的文件都会中招。

## 目标（只改这 3 个文件）
- `web/src/components/review/DiffViewer.tsx`
- `web/src/components/review/review.css`
- `web/src/components/review/DiffViewer.test.tsx`

改动：
1. `DiffViewer.tsx`：在 `visibleFiles.map(...)` 渲染每个文件时，按该文件最大行号位数计算行号列宽，并写到该文件的 `.ao-diff__scroll` 容器上：
   ```ts
   const maxLine = file.rows.reduce(
     (max, row) => Math.max(max, row.newLine ?? 0, row.oldLine ?? 0), 0);
   const digits = Math.max(3, String(maxLine).length);
   const numStyle = { '--ao-diff-num-width': `${digits + 0.2}ch` } as CSSProperties;
   ```
   `<div className="ao-diff__scroll" style={numStyle} ...>`（参考 `FileBrowser.tsx:219` 的 `{ '--ao-tree-depth': ... } as CSSProperties` 写法；`import { ..., type CSSProperties } from 'react'`）。
   注意 `digits` 最小 3 → 3 位以内仍是 `3.2ch`（视觉不变）；4 位 `4.2ch`、5 位 `5.2ch`。
2. `review.css`：`.ao-diff-row__num`：
   - `width: 3.2ch;` → `width: var(--ao-diff-num-width, 3.2ch);`
   - 增加 `white-space: nowrap;`
   - 其余属性与其它规则不动（仍只使用 `var(--ao-*)` 令牌）。
3. 不做其它改动；不改 `diffParser.ts`、`WorktreeDiffDrawer.tsx`、`ChangesPane.tsx`。

## 现有基础（先读）
- `DiffViewer.tsx`：`visibleFiles.map(({ file, rows, hiddenByBudget, fileFoldRemaining }) => ...)`（~177 行）；`<div className="ao-diff__scroll" role="listbox" ...>`（~197-202 行）；行号 span `<span className="ao-diff-row__num" aria-hidden="true">{row.newLine ?? ''}</span>`（~234 行）。
- `review.css`：`.ao-diff-row__num`（~267-275 行）。
- `DiffViewer.test.tsx`（125 行，4 个用例）：`render(<DiffViewer diffText={...} />)`；可参考 `WorktreeBoard.test.tsx` 里 `readFileSync(resolve(process.cwd(), 'src/components/...css'))` 的 CSS 静态断言写法。

## 测试要求（`DiffViewer.test.tsx` 增补）
1. 现有 4 个用例保持通过。
2. 大行号：diff 文本带 `@@ -1998,3 +1998,3 @@` 之类 hunk → 渲染后的 `.ao-diff__scroll`（`role="listbox"`，`getByRole('listbox')`）inline style `--ao-diff-num-width` 为 `4.2ch`。
3. 小行号：`@@ -1,2 +1,2 @@` → `3.2ch`；多文件时各自独立计算（文件 A 起始第 1 行、文件 B 起始第 12345 行 → 两个 listbox 分别 `3.2ch` / `5.2ch`）。
4. CSS 静态断言：`review.css` 的 `.ao-diff-row__num` 规则含 `var(--ao-diff-num-width` 与 `white-space: nowrap`。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/review`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
