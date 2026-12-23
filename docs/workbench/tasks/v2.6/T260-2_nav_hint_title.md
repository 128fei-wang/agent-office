# T260-2 · 命令面板导航命令显示「当前」hint + 浏览器标签页标题反映待处理数 / 运行中

## 背景
① ⌘K 输入或浏览导航命令时不知道哪个是当前所在视图（主题命令已有「当前：浅色」提示，视图命令没有）；② 浏览器标签页标题始终是「Agent Office」，切到别的标签后看不出有没有待处理或运行中的任务。

## 目标
- Part A：`navigationCommands.ts` 接收 `activeView`，对应视图的命令加 `hint: '当前'`。
- Part B：新增 `web/src/utils/documentTitle.ts` 纯函数 `formatDocumentTitle`，`App.tsx` 用 effect 把标题设为 `待处理 N` / `运行中` / 两者组合。

## 现有基础（先读）
- `web/src/components/commandpalette/navigationCommands.ts`：`NavigationHandlers { onSelectView, onOpenExternalAgents, onOpenRemoteHosts, onCycleTheme, themePreference?, onOpenShortcutsHelp? }`、`buildNavigationCommands(handlers): CommandAction[]`（view-main / view-worktrees / view-bots / view-timeline / view-workflows / view-ecosystem / open-external-agents / open-remote-hosts / cycle-theme / shortcuts-help），`themeCommandLabel` 已有 `hint` 风格参考（`CommandAction.hint` 渲染为 `<kbd>`）。
- `web/src/App.tsx`：`const workspaceView: WorkspaceView = worktreesOpen ? 'worktrees' : botsOpen ? 'bots' : timelineOpen ? 'timeline' : workflowsOpen ? 'workflows' : ecosystemOpen ? 'ecosystem' : 'main'`（~1624，**在 `commandActions`（~1471）之后声明**，直接引用会 TDZ 报错 → 需把这段 `const workspaceView` 声明原样上移到 `commandActions` 之前，状态变量 `worktreesOpen/botsOpen/...` 在 ~514 一带已声明）；`commandActions` 中 `buildNavigationCommands({ onSelectView, onOpenExternalAgents, onOpenRemoteHosts, onCycleTheme, onOpenShortcutsHelp, themePreference })`（~1472-1494）；`needsYouCount`（~585，统一模式 `counts.total`，否则 `countAttention(attention)`）；`selectedRun`（~565，`transcript?.run ?? runs.find(...) ?? null`，`status?: string`）。
- `navigationCommands.test.ts`、`web/src/utils/format.test.ts` 等现有测试风格（Vitest）。

## 文件白名单
- 改 `web/src/components/commandpalette/navigationCommands.ts`、`navigationCommands.test.ts`
- 新增 `web/src/utils/documentTitle.ts`、`web/src/utils/documentTitle.test.ts`
- 改 `web/src/App.tsx`
- 不改其它文件

## 接口契约
### Part A `navigationCommands.ts`
- `NavigationHandlers` 增加可选字段 `activeView?: 'main' | 'worktrees' | 'bots' | 'timeline' | 'workflows' | 'ecosystem';`（类型可导出别名 `NavigationView`）。
- 6 个视图命令（view-main / view-worktrees / view-bots / view-timeline / view-workflows / view-ecosystem）当 `handlers.activeView === 该视图 id` 时，`hint: '当前'`；其它命令（external/remote/theme/shortcuts）不变。未传 `activeView` 时行为与现在完全一致。
- `App.tsx`：`buildNavigationCommands({ …, activeView: workspaceView })`。

### Part B `web/src/utils/documentTitle.ts`
```ts
export const APP_DOCUMENT_TITLE = 'Agent Office';
export interface DocumentTitleInput { pendingNeedsYou?: number; running?: boolean; appTitle?: string; }
export function formatDocumentTitle(input: DocumentTitleInput): string;
```
规则：`base = (input.appTitle || '').trim() || APP_DOCUMENT_TITLE`；`pending`：`Number.isFinite(pendingNeedsYou) && pendingNeedsYou > 0` 时取 `Math.floor` 值；`running === true` 才算运行中。输出（用 ` · ` 连接）：
- running 且 pending>0 → `运行中 · 待处理 N · Agent Office`
- 仅 pending>0 → `待处理 N · Agent Office`
- 仅 running → `运行中 · Agent Office`
- 都没有 → `Agent Office`（或 appTitle）。
不修改入参；非法/负数 pending 视为 0。
### `App.tsx` effect
- 放在 `needsYouCount` / `selectedRun` 之后、组件顶层（hooks 顺序固定、无条件调用）：
```ts
useEffect(() => {
  document.title = formatDocumentTitle({
    pendingNeedsYou: needsYouCount,
    running: selectedRun?.status === 'running'
  });
}, [needsYouCount, selectedRun]);
```
（`useEffect` 已在 App 导入；import `formatDocumentTitle`。）

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/commandpalette src/utils`
- `bash scripts/check.sh`

## 测试要求
- `navigationCommands.test.ts`：`activeView: 'worktrees'` → `view-worktrees` 的 `hint === '当前'`，其余视图命令无 hint；`activeView: 'main'` → `view-main` hint 当前；不传 `activeView` → 所有视图命令无 hint；外部命令/主题命令不受影响；已有断言保持通过。
- `documentTitle.test.ts`：4 种组合 + `appTitle` 覆盖 + 非法 pending（负数/NaN/小数/undefined）+ running 非 true 不算。
- App 无单测文件（不新增）；靠真实入口走查验证标题。
- 现有测试全部保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
