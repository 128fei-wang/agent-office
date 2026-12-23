# T99-4 · AI 同事导航与 App 接线（WorkspaceNav + App + worktrees E2E 断言）
## 目标
主导航新增第 3 项「AI 同事」（`view: 'bots'`，底部文案「一个工作区，六个入口」）；`App.tsx` 懒加载 `BotsBoard` 与 `BotEditor` 并接线（`botsOpen`、`selectWorkspaceView`、`modalOpen`、对话流程 `handleBotChat`）；同步既有导航断言（Vitest + `real-bridge-worktrees.mjs` 的 5→6 断言）。
## 现有基础（先读）
- `web/src/components/shell/WorkspaceNav.tsx` / `WorkspaceNav.test.tsx`：`WorkspaceView = 'main'|'worktrees'|'timeline'|'workflows'|'ecosystem'`，`NAV_ITEMS`、图标函数、底部 `一个工作区，五个入口`。
- `web/src/App.tsx`：`Lazy*` 组件（lazy + `.then(m => ({default: m.X}))`）、`externalAgentsOpen/workflowsOpen/ecosystemOpen` 状态、`modalOpen` 聚合（~548 行）、`workspaceView` 链（~1407 行）、`selectWorkspaceView`（~1417 行）、`handleNeedsYouJump` 各 view 分支（~1040–1087）、命令面板 actions（~1270–1300）、`LazyMainSessionView active=...`（~1508 行）、`openWorktreeCard` 的「切到主会话某 session」写法（~1380–1402：localStorage `agent-office.main-session.selected` + URL `?session=` + `setMainSessionNonce(v=>v+1)` + `setMainSessionMode(true)`）。
- `web/src/components/bots/BotsBoard.tsx`（T99-2）：`BotsBoardProps { open, onClose, onStartChat?: (bot: BotRecord) => void|Promise<void>, editorComponent?: ComponentType<BotEditorComponentProps> }`。
- `web/src/components/bots/BotEditor.tsx`（T99-3）：`export function BotEditor(props: BotEditorComponentProps)`。
- `web/src/components/bots/botsUtils.ts`（T99-2）：`buildBotIntroMessage(bot)`、`BotRecord`。
- `web/src/api/client.ts`（已冻结）：`api.createAgentSession({workspaceId, agentKind, title?, model?, permissionMode?})` → `{session:{id,...}}`；`api.sendAgentSessionMessage(id, {text, mode:'queue'|'immediate'|'interrupt', requestId?})`。
- `web/tests/e2e/real-bridge-worktrees.mjs`：229/235–248/420 行硬编码导航 5 项与「一个工作区，五个入口」。
## 文件白名单
- 修改 `web/src/components/shell/WorkspaceNav.tsx`、`WorkspaceNav.test.tsx`
- 修改 `web/src/App.tsx`
- 修改 `web/tests/e2e/real-bridge-worktrees.mjs`（仅导航数量/文案断言 5→6、五个→六个）
- 不改后端/其它组件/client.ts/types.ts；不 commit/push
## 接口契约
### WorkspaceNav.tsx
- `WorkspaceView` 增加 `'bots'`；`NAV_ITEMS` 顺序：`main` 主会话 → `worktrees` 工作树 → `bots` AI 同事 → `timeline` 协作时间线 → `workflows` 流程与自动化 → `ecosystem` 生态中心。
- 新项：`{ id: 'bots', label: 'AI 同事', hint: '从模板创建 AI 同事，绑定自动化并对话', icon: <BotIcon /> }`（BotIcon 用 viewBox 0 0 16 16、stroke currentColor、strokeWidth 1.6、aria-hidden，简单机器人/笑脸轮廓即可）。
- 底部文案改为 `一个工作区，六个入口`；`data-testid="nav-bots"` 由现有 map 自动生成。
### WorkspaceNav.test.tsx
- 断言 `nav-bots` 文本 `AI 同事`、存在且顺序在工作树之后（可用 `within(nav).getAllByRole('button')` 或 querySelectorAll 校验第 3 项）、点击 `nav-bots` 调 `onSelect('bots')`；文案 `一个工作区，六个入口`；activeView='bots' 时 `aria-current="page"`；其余用例保持通过。
### App.tsx
- 新增 lazy：
  - `const LazyBotsBoard = lazy(() => import('./components/bots/BotsBoard').then((module) => ({ default: module.BotsBoard })));`
  - `const LazyBotEditor = lazy(() => import('./components/bots/BotEditor').then((module) => ({ default: module.BotEditor })));`
  - **必须**用内层 Suspense 包住 LazyBotEditor，避免首次打开编辑器时挂起到外层 `LazyModalBoundary` 把整个 BotsBoard 卸载（丢状态）：
    ```tsx
    function BotEditorSlot(props: BotEditorComponentProps) {
      return (
        <Suspense fallback={<div className="ao-bots-editor-loading">正在加载编辑器…</div>}>
          <LazyBotEditor {...props} />
        </Suspense>
      );
    }
    ```
    （`import { lazy, Suspense, ... } from 'react'`；`BotEditorComponentProps` 用 `import type` 从 `./components/bots/botsUtils` 引入；`editorComponent={BotEditorSlot}`。）
- 状态 `const [botsOpen, setBotsOpen] = useState(false);`；`modalOpen` 聚合加入 `botsOpen`；`LazyMainSessionView` 的 `active` 加入 `!botsOpen`。
- `workspaceView` 链：`worktreesOpen ? 'worktrees' : botsOpen ? 'bots' : timelineOpen ? 'timeline' : workflowsOpen ? 'workflows' : ecosystemOpen ? 'ecosystem' : 'main'`。
- `selectWorkspaceView(view)` 增加 `setBotsOpen(view === 'bots')`（切换其它 view 时关闭）；`handleNeedsYouJump` 的 `main`/`worktrees`/`workflows`/`external` 分支补 `setBotsOpen(false)`；可加 `if (view === 'bots') { ... setBotsOpen(true); 关其它 view; return; }`。
- 命令面板 actions 增加一项：`{ id: 'bots', label: 'AI 同事', keywords: ['bot','ai','同事','colleague','自动化'], group: '操作', run: () => selectWorkspaceView('bots') }`。
- 渲染（放 `LazyModalBoundary` 区域，参考 EcosystemsPanel）：
  ```tsx
  <LazyModalBoundary open={botsOpen}>
    <LazyBotsBoard open onClose={() => setBotsOpen(false)} onStartChat={handleBotChat} editorComponent={BotEditorSlot} />
  </LazyModalBoundary>
  ```
- `handleBotChat(bot: BotRecord)`（`async`，供 BotsBoard await；失败抛出带中文 message 的 Error 由 BotsBoard 显示）：
  1. `workspaceId = bot.workspaceId || workspaces[0]?.id || ''`；为空抛 `Error('请先为这位同事选择工作区')`。
  2. `const resp = await api.createAgentSession({ workspaceId, agentKind: bot.agentKind || 'claude', title: 'AI 同事 · ' + bot.name, permissionMode: bot.permissionMode || 'auto-edits', ...(bot.model ? { model: bot.model } : {}) });` 取 `const sessionId = resp.session?.id`，缺失抛 `Error('创建会话失败：缺少会话标识')`。
  3. `await api.sendAgentSessionMessage(sessionId, { text: buildBotIntroMessage(bot), mode: 'immediate', requestId: 'bot-chat-' + bot.id + '-' + Date.now().toString(36) });`
  4. 跳主会话（沿用 openWorktreeCard 写法）：`localStorage.setItem('agent-office.main-session.selected', sessionId)`（try/catch）、URL `searchParams.set('session', sessionId)` + `history.replaceState`（try/catch）、`setMainSessionNonce(v => v + 1)`、`mainModeDecidedRef.current = true`、`setMainSessionMode(true)`、`setBotsOpen(false)`、关闭 worktrees/timeline/workflows/ecosystem、`setSidebarOpen(false)`。
  - 注意 `buildBotIntroMessage` 可从 `./components/bots/botsUtils` import（小纯函数，可进主包）。
### real-bridge-worktrees.mjs
- 断言 5→6：waitForFunction 数量 `=== 6`、`navItems.count() === 6`、`导航入口数量应为 6`、`一个工作区，六个入口`、日志文案更新；其余流程不动。
## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/shell`
- `bash scripts/check.sh`
## 测试要求
- 更新 WorkspaceNav.test.tsx 覆盖 nav-bots（存在/文案/顺序第 3/点击回调/active/六个入口）；现有用例不回归。
- 不改白名单外文件；不联网、不跑真实 bridge（E2E 由 T99-5 负责）。
## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
