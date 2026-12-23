# T210-1 · Orca 式顺手打磨：键盘导航（g 序列）+ 快捷键帮助（?）+ 记住上次视图 + 命令面板入口

## 目标
对标 Orca 的「键盘随手可达 + 布局可恢复」：
1. 非输入状态下按 `g` 再按 `m / w / b / t / f / e` 直达 6 个视图（主会话 / 工作树 / AI 同事 / 协作时间线 / 流程与自动化 / 生态中心）。
2. 按 `?`（Shift+/）打开「键盘快捷键」帮助弹层（分组展示 keycap，可关闭）。
3. 刷新/重新打开时恢复上次所在视图（localStorage `agent-office.workspace.view.v1`；非法值回退 `main`）。
4. 命令面板（⌘K）新增「键盘快捷键」命令（group `导航`）打开帮助弹层；导航项 tooltip 标注快捷键提示（如 `（g 然后 w）`）。

## 现有基础（先读）
- `web/src/App.tsx`：`selectWorkspaceView(view)`（约 1541 行）、`handleGlobalKeyDown`（约 921-930 行，现仅 ⌘K）、`commandActions`（约 1284 行，已含 `buildNavigationCommands`）、`LazyCommandPalette` 渲染（约 1822 行）、`commandPaletteOpen` state、`WorkspaceNav` 渲染（约 1620 行，`activeView={workspaceView} onSelect={selectWorkspaceView}`）。
- `web/src/components/shell/WorkspaceNav.tsx`：`NAV_ITEMS`（id/label/hint/icon；渲染 `data-testid={`nav-${item.id}`}`、`title={item.hint}`）。
- `web/src/components/commandpalette/navigationCommands.ts`（`buildNavigationCommands` + 测试 `navigationCommands.test.ts`）。
- `web/src/components/modal/Modal.tsx`（参考 CommandPalette 用法）。
- `web/src/components/shell/*.test.tsx` 的 Testing Library 写法。

## 文件白名单
- 新建 `web/src/utils/viewPreference.ts`、`web/src/utils/viewPreference.test.ts`
- 新建 `web/src/components/shell/shortcuts.ts`、`shortcuts.test.ts`、`ShortcutsHelpModal.tsx`、`ShortcutsHelpModal.test.tsx`、`shortcutsHelp.css`
- 改 `web/src/App.tsx`、`web/src/components/shell/WorkspaceNav.tsx`、`web/src/components/commandpalette/navigationCommands.ts`（及其测试 `navigationCommands.test.ts` 按需）
- 不改其它文件

## 接口契约
### `web/src/utils/viewPreference.ts`
```ts
import type { WorkspaceView } from '../components/shell/WorkspaceNav';
export const VIEW_STORAGE_KEY = 'agent-office.workspace.view.v1';
export const WORKSPACE_VIEWS: WorkspaceView[] = ['main', 'worktrees', 'bots', 'timeline', 'workflows', 'ecosystem'];
export function isWorkspaceView(value: unknown): value is WorkspaceView;
export function loadViewPreference(storage?: Pick<Storage, 'getItem'> | null): WorkspaceView; // 无 localStorage/异常/非法值 → 'main'
export function saveViewPreference(view: WorkspaceView, storage?: Pick<Storage, 'setItem'> | null): void; // 异常静默忽略
```
### `web/src/components/shell/shortcuts.ts`
```ts
import type { WorkspaceView } from './WorkspaceNav';
export const VIEW_SHORTCUT_KEYS: Record<WorkspaceView, string> = { main: 'm', worktrees: 'w', bots: 'b', timeline: 't', workflows: 'f', ecosystem: 'e' };
export function matchChordView(key: string): WorkspaceView | null; // 'm'→'main' …；大小写不敏感；未知 → null
export function isEditableTarget(target: EventTarget | null): boolean; // input/textarea/select/isContentEditable → true（含 role=textbox? 可选）
export function viewShortcutHint(view: WorkspaceView): string; // 如 'g 然后 w'
export interface ShortcutRow { keys: string[]; label: string; }
export interface ShortcutGroup { title: string; rows: ShortcutRow[]; }
export const SHORTCUT_GROUPS: ShortcutGroup[]; // 至少：导航（G 然后 M/W/B/T/F/E 对应 6 视图）、全局（⌘K 快速打开、? 快捷键帮助、Esc 关闭浮层/取消等待）、输入（Enter 发送 / Shift+Enter 换行、⌘S 保存文件/编辑器）
```
### `ShortcutsHelpModal.tsx`
- Props：`{ open: boolean; onClose: () => void }`；`open === false` 返回 null。
- 用 `Modal` 渲染（`label="键盘快捷键"`、`overlayTestId="shortcuts-help-overlay"`、`testId="shortcuts-help-modal"`、`overlayClassName`/`dialogClassName` 复用现有弹层样式类或 `shortcutsHelp.css`）。
- 内容：标题「键盘快捷键」+ 说明「按 ? 随时打开；Esc 关闭」+ 关闭按钮（`aria-label="关闭快捷键帮助"`、`data-testid="shortcuts-help-close"`）；遍历 `SHORTCUT_GROUPS`：分组标题 + 每行 `<kbd>` keycap（`<kbd data-testid="shortcut-key">`）+ label。
- `shortcutsHelp.css` 只用 tokens 变量；`kbd` 样式清晰；两列/自适应网格，390px 无横向溢出；`overflow:auto` 最大高度。
### `App.tsx`
- 挂载时恢复上次视图：用 `loadViewPreference()` 初始化对应 view 状态，或挂载后 `useEffect` 调用一次 `selectWorkspaceView(loadViewPreference())`（不要覆盖 URL `?session=` 等初始逻辑；偏好为 `'main'` 时保持现状；确保刷新后停留在上次视图）。
- `selectWorkspaceView(view)` 中调用 `saveViewPreference(view)`。
- 新增 `const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);`，懒加载/直接引入 `ShortcutsHelpModal` 并渲染（`open={shortcutsHelpOpen} onClose={() => setShortcutsHelpOpen(false)}`）。
- 扩展 `handleGlobalKeyDown`（现在只处理 ⌘K；保持 ⌘K 行为不变）：
  - 仅在 `!isEditableTarget(event.target)` 且无 ⌘/Ctrl/Alt 修饰时处理纯字母键与 `?`：维护 `chordPendingRef`（按 `g` 置 true 并设 1500ms 定时清除；下一键若 `matchChordView(key)` 命中且 chordPending → `event.preventDefault(); setCommandPaletteOpen(false); selectWorkspaceView(view); chordPending=false`；其它键清除 chord）。`?`（`event.key === '?'` 且非输入目标）→ `setShortcutsHelpOpen(true)`。已有 ⌘K 分支逻辑保留（⌘K 打开命令面板时也可同时清理 chord）。
  - 用 ref/稳定回调保持监听稳定，避免每次渲染重绑。
- `commandActions`：把 `onOpenShortcutsHelp` 传给 `buildNavigationCommands`（见下）或在 actions 里追加 `{id:'shortcuts-help', label:'键盘快捷键', keywords:['shortcut','keyboard','help','快捷键','帮助'], group:'导航', run: () => { setCommandPaletteOpen(false); setShortcutsHelpOpen(true); }}`。
### `navigationCommands.ts`
- `NavigationHandlers` 增加 `onOpenShortcutsHelp?: () => void`；提供时在返回列表末尾追加 `{id:'shortcuts-help', label:'键盘快捷键', keywords:['shortcut','shortcuts','keyboard','help','快捷键','帮助'], group:'导航', run: () => handlers.onOpenShortcutsHelp?.()}`（现有 9 条不变，顺序保持）。
### `WorkspaceNav.tsx`
- 每个导航按钮 `title` 在 `item.hint` 后追加快捷键提示：`${item.hint}（${viewShortcutHint(item.id)}）`（例如 `worktree 状态、PR 与同题竞速（g 然后 w）`）；不改其它属性/行为（现有测试若断言 title 需同步更新）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/utils/viewPreference.test.ts src/components/shell src/components/commandpalette`
- `pnpm --dir web test --run`（全量回归）
- `bash scripts/check.sh`

## 测试要求
- viewPreference：合法值读取、非法值/异常 storage 回退 'main'、写入/异常忽略、`isWorkspaceView`。
- shortcuts：`matchChordView` 大小写/未知/空；`isEditableTarget`（input/textarea/select/contentEditable true；div/button/null false）；`viewShortcutHint`；`SHORTCUT_GROUPS` 每组有行、keys/label 非空、含 6 视图与 ⌘K/?/Esc。
- ShortcutsHelpModal：open=false 不渲染；open 渲染分组与 kbd、关闭按钮调用 onClose；Esc 关闭（如 Modal 已支持则断言触发 onClose）。
- navigationCommands：`onOpenShortcutsHelp` 提供时含 `shortcuts-help` 且 `run()` 调用一次；不提供时不含；其余 9 条保持。
- 现有测试全部保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
