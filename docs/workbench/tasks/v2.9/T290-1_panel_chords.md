# T290-1 · 面板快捷键：`g` 然后 `n` 打开「需要你处理」，`g` 然后 `x` 打开「添加外部 Agent」

## 背景
`g` 序列（v2.1.0）只能切 6 个视图（m/w/b/t/f/e）；最常用的两个弹层——Needs You 收件箱、添加外部 Agent——只能点顶栏按钮或 ⌘K 命令。Orca 式顺手：`g n` / `g x` 直达，并在「键盘快捷键」帮助里可发现。

## 目标
`shell/shortcuts.ts` 新增面板快捷键映射与匹配函数；`App.tsx` 的全局 keydown `chordPendingRef` 分支在 `matchChordView` 未命中时尝试 `matchPanelChord` 并打开对应弹层；`SHORTCUT_GROUPS` 新增「面板」分组。

## 现有基础（先读）
- `web/src/components/shell/shortcuts.ts`：`VIEW_SHORTCUT_KEYS`、`matchChordView(key)`（返回 `WorkspaceView | null`）、`SHORTCUT_GROUPS`（v2.8.0 顺序：导航 → 列表 → 全局 → 输入）、`isEditableTarget`。
- `web/src/App.tsx`：`handleGlobalKeyDown`（~953 起，effect 依赖 `[]`）：`if (chordPendingRef.current) { const view = matchChordView(event.key); clearChord(); if (view) { event.preventDefault(); setCommandPaletteOpen(false); selectWorkspaceViewRef.current(view); } return; }`（~988-998）；同文件有 `openNeedsYou()`（~1014：`setNeedsYouMounted(true); setNeedsYouOpen(true)`）与 `openExternalAgents()`（~1019：`setExternalAgentsOpen(true); void refreshExternalAgentsRef.current()`）函数声明（只用到稳定 setter 与 ref，可在 effect 闭包内调用；如 lint 报 `react-hooks/exhaustive-deps` 可接受（仅 warning）或用 ref 转发，保持行为）。`matchChordView` 的 import 位置（`./components/shell/shortcuts`）。
- `shortcuts.test.ts`（`SHORTCUT_GROUPS` 标题顺序、每组有行、keys/label 非空）、`ShortcutsHelpModal.test.tsx`（按 `SHORTCUT_GROUPS` 动态计算）。

## 文件白名单
- 改 `web/src/components/shell/shortcuts.ts`、`shortcuts.test.ts`
- 改 `web/src/components/shell/ShortcutsHelpModal.test.tsx`（仅当断言需要）
- 改 `web/src/App.tsx`（仅：import `matchPanelChord` + chord 分支接线）
- 不改其它文件

## 接口契约（`shortcuts.ts`）
```ts
export const PANEL_SHORTCUT_KEYS = { needsyou: 'n', external: 'x' } as const;
export type PanelShortcut = keyof typeof PANEL_SHORTCUT_KEYS; // 'needsyou' | 'external'
export function matchPanelChord(key: string): PanelShortcut | null;
// 与 matchChordView 同样归一化（trim + toLowerCase，非字符串/空返回 null）；命中返回 'needsyou' / 'external'；否则 null；不得与视图键冲突（m/w/b/t/f/e 不匹配）
```
`SHORTCUT_GROUPS`：在「列表」之后、「全局」之前新增：
```ts
{
  title: '面板',
  rows: [
    { keys: ['G', 'N'], label: '需要你处理（Needs You 收件箱）' },
    { keys: ['G', 'X'], label: '添加外部 Agent' }
  ]
}
```
（`['G', 'N']` 两个字母，`isChordRow` 为 true → 渲染「G 然后 N」。）其余分组内容与顺序保持：导航 → 列表 → 面板 → 全局 → 输入。

`App.tsx` chord 分支（`matchChordView` 未命中后）：
```ts
const panel = matchPanelChord(event.key);
if (panel) {
  event.preventDefault();
  setCommandPaletteOpen(false);
  if (panel === 'needsyou') openNeedsYou();
  else openExternalAgents();
}
```
（注意 `clearChord()` 已在分支开头调用；未知键不 preventDefault，行为不变。不要改 `?`、⌘K、g 序列视图逻辑。）

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/shell`
- `bash scripts/check.sh`

## 测试要求（`shortcuts.test.ts`）
- `matchPanelChord`：`'n'`/`'N'`/`' n '` → `'needsyou'`；`'x'`/`'X'` → `'external'`；`'w'`/`'m'`/`''`/`'nn'`/`null`（非字符串）→ `null`。
- `PANEL_SHORTCUT_KEYS` 为 `{ needsyou: 'n', external: 'x' }`。
- `SHORTCUT_GROUPS` 标题顺序 `['导航', '列表', '面板', '全局', '输入']`；`面板` 组 rows keys 为 `[['G','N'], ['G','X']]`，label 含「需要你处理」「外部 Agent」；现有断言按新顺序/新组更新。
- `ShortcutsHelpModal.test.tsx` 现有动态断言应继续通过（如有写死的组数需更新）。
- 不联网；现有测试全部通过。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
