# T280-2 · 快捷键帮助新增「列表」分组：J / K / Home / End（Needs You 收件箱 + 工作树看板）

## 背景
v2.6.0 给 Needs You 收件箱、v2.7.0 给工作树看板加了 `j`/`k`（及 `↑`/`↓`）移动焦点、`Home`/`End` 首尾项的键盘导航，但按 `?` 打开的「键盘快捷键」帮助（`SHORTCUT_GROUPS`）只有 导航 / 全局 / 输入 三组，看不到这些按键。Orca 式顺手：所有可用快捷键都在帮助里可发现。

## 目标
`shortcuts.ts` 的 `SHORTCUT_GROUPS` 新增 `列表` 分组（放在 `导航` 之后、`全局` 之前），4 行：`J` 下一项、`K` 上一项、`Home` 第一项、`End` 最后一项；帮助弹层按现有逻辑自动渲染（无需改 `ShortcutsHelpModal.tsx`，除非测试断言需要）。

## 现有基础（先读）
- `web/src/components/shell/shortcuts.ts`：`ShortcutRow { keys: string[]; label: string }`、`SHORTCUT_GROUPS: ShortcutGroup[]`（当前 导航 / 全局 / 输入 三组，文件末尾）。
- `web/src/components/shell/ShortcutsHelpModal.tsx`：遍历 `SHORTCUT_GROUPS` 渲染 `data-testid="shortcut-group"` / `shortcut-row` / keycap；`isChordRow(row)` 仅对「两个 a-z 字母」用「然后」连接，其它用 `+`；单键行渲染一个 keycap。
- `web/src/components/shell/shortcuts.test.ts`（`SHORTCUT_GROUPS` 每组有行、keys/label 非空；覆盖六视图与关键按键）、`ShortcutsHelpModal.test.tsx`（按 `SHORTCUT_GROUPS` 动态计算数量/标题）。

## 文件白名单
- 改 `web/src/components/shell/shortcuts.ts`、`shortcuts.test.ts`
- 改 `web/src/components/shell/ShortcutsHelpModal.test.tsx`（仅当断言需要按新分组更新）
- 不改其它文件（不改 `ShortcutsHelpModal.tsx`、`shortcutsHelp.css`、`App.tsx`）

## 接口契约（`shortcuts.ts`）
```ts
{
  title: '列表',
  rows: [
    { keys: ['J'], label: '下一项（Needs You 收件箱 / 工作树看板）' },
    { keys: ['K'], label: '上一项（Needs You 收件箱 / 工作树看板）' },
    { keys: ['Home'], label: '第一项' },
    { keys: ['End'], label: '最后一项' }
  ]
}
```
- 分组顺序：`导航` → `列表` → `全局` → `输入`。
- 现有 `导航` / `全局` / `输入` 三组内容不变（六视图 G 序列、⌘K、?、Esc、Enter、Shift+Enter、⌘S 保持原样）。
- `keys` 用视觉大写单字母（`'J'`、`'K'`），`Home` / `End` 首字母大写。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/shell`
- `bash scripts/check.sh`

## 测试要求
- `shortcuts.test.ts`：
  - `SHORTCUT_GROUPS.map(g => g.title)` 精确等于 `['导航', '列表', '全局', '输入']`（或至少包含新顺序断言）；
  - `列表` 组 rows 的 keys 为 `[['J'], ['K'], ['Home'], ['End']]`，label 含「下一项」「上一项」「第一项」「最后一项」；
  - 每组有行、keys/label 非空等现有断言继续通过（新组也满足）。
- `ShortcutsHelpModal.test.tsx`：现有动态断言继续通过（4 组、行数/keycap 数随之变化）；可补一条：打开后能看到「列表」分组标题与 `J`/`K`/`Home`/`End` 的 `shortcut-key` keycap。
- 不联网；现有测试全部通过。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
