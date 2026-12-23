# T280-1 · 命令面板导航命令显示快捷键提示（非当前视图 `g w` 等；当前视图 `当前`）

## 背景
命令面板（⌘K）的 6 个视图命令只有当前视图显示 `hint: '当前'`（v2.6.0），非当前视图没有任何提示——用户不知道可以直接按 `g` 然后 `m/w/b/t/f/e` 切视图；`键盘快捷键` 命令也不知道 `?` 就能打开。Orca 式顺手：命令面板里直接看到快捷键。

## 目标
`navigationCommands.ts`：6 个视图命令的 `hint` 规则改为——是当前视图 → `'当前'`；否则 → `g <key>`（如 `g w`，key 取 `VIEW_SHORTCUT_KEYS[view]`）；`shortcuts-help` 命令加 `hint: '?'`；其它命令不变。App.tsx 无需改动（已传 `activeView`）。

## 现有基础（先读）
- `web/src/components/commandpalette/navigationCommands.ts`：`NavigationHandlers { …; activeView?: NavigationView }`、`buildNavigationCommands(handlers)`，6 个视图命令 id 为 `view-main` / `view-worktrees` / `view-bots` / `view-timeline` / `view-workflows` / `view-ecosystem`；当前实现：`hint: handlers.activeView === '<view>' ? '当前' : …（无）`；`shortcuts-help` 命令 `id: 'shortcuts-help'`。
- `web/src/components/shell/shortcuts.ts`：`export const VIEW_SHORTCUT_KEYS: Record<WorkspaceView, string> = { main: 'm', worktrees: 'w', bots: 'b', timeline: 't', workflows: 'f', ecosystem: 'e' }`（只读导入，不改该文件；`WorkspaceView` 类型来自 `../shell/WorkspaceNav`，用法示例 `import { VIEW_SHORTCUT_KEYS } from '../shell/shortcuts';`）。
- `navigationCommands.test.ts` 现有断言（v2.6.0 加了 `activeView` 用例，可能断言非当前视图命令无 hint——需按新行为更新）。

## 文件白名单
- 改 `web/src/components/commandpalette/navigationCommands.ts`、`navigationCommands.test.ts`
- 不改其它文件（不改 `CommandPalette.tsx`、`shortcuts.ts`、`App.tsx`）

## 接口契约
- 视图命令 hint：
  - `handlers.activeView === '<view>'` → `hint: '当前'`
  - 否则 → `hint: 'g ' + VIEW_SHORTCUT_KEYS['<view>']`（小写单空格，如 `g m`、`g w`、`g b`、`g t`、`g f`、`g e`）
  - 未传 `activeView` → 全部显示对应 `g x` 提示
- `shortcuts-help` 命令：`hint: '?'`（label 仍为 `键盘快捷键`，id 不变）。
- `cycle-theme` / `open-external-agents` / `open-remote-hosts`：不加 hint（保持现状）。
- 命令的 `id` / `label` / `keywords` / `group` / `run` 均不变。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/commandpalette`
- `bash scripts/check.sh`

## 测试要求（`navigationCommands.test.ts`）
- 不传 `activeView`：6 个视图命令 hint 分别为 `g m` / `g w` / `g b` / `g t` / `g f` / `g e`。
- `activeView: 'worktrees'`：`view-worktrees` hint `当前`；其余 5 个为各自 `g x`；`open-external-agents`、`open-remote-hosts`、`cycle-theme` 无 hint（`hint` 为 `undefined`）。
- `shortcuts-help`（提供 `onOpenShortcutsHelp` 时）：hint `?`；提供/不提供 `onOpenShortcutsHelp` 时其余命令不变。
- 现有断言按新行为更新，全部通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
