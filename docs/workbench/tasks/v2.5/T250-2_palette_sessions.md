# T250-2 · 命令面板「会话」分组：⌘K 切换主会话 + 修复最近使用不落盘 + 关闭视图后刷新不再弹回

## 背景与目标
⌘K 能切「运行」、跳「视图」、记最近命令（v2.4.0），但不能切「主会话」。新增 `sessionCommands.ts` 从主会话列表构建 `CommandAction[]`（分组 `会话`）；`App.tsx` 并入 `commandActions`，执行时关闭面板 → 写 store `selectedSessionId` → `selectWorkspaceView('main')`；`MainSessionView.tsx` 响应 store 外部写入的 `selectedSessionId` 调 `selectSession(id)`。另修 2 处 v2.4.0 实机缺陷（见下）。

## 现有基础（先读）
- `commandpalette/CommandPalette.tsx`：`CommandAction { id, label, keywords?, hint?, group?, disabled?, run() }`。
- `api/types.ts`：`AgentSessionSummary { id, workspaceId, workspaceName?, title, agentKind, agentName, model?, status, archivedAt?, updatedAt, ... }`。
- `App.tsx`：`mainSessions`（~441）、`selectedSessionId`（~443，来自 `useMainSessionActivityStore`）；`commandActions = [...buildNavigationCommands({...}), ...baseCommandActions]`（~1471）；`selectWorkspaceView(view)`（~1636，`main` 时 `setMainSessionMode(true)`）；5 个视图面板 `onClose`（WorktreeBoard ~2013 带 `setWorktreeDeliveryCodeRunId(null)`、WorkflowsPanel ~1957、TimelinePanel ~1981、EcosystemPanel ~1985、BotsBoard ~1990）。`saveViewPreference` 已从 `./utils/viewPreference` 导入（~76）。
- `mainsession/mainSessionActivityStore.ts`：`sessions`、`selectedSessionId`、`setSelectedSessionId(id)`。
- `mainsession/MainSessionView.tsx`：本地 `selectedSessionId` state（~233）；effect 把本地值写入 store（~446）；`function selectSession(sessionId)`（~1159）。

## 文件白名单
- 新增 `web/src/components/commandpalette/sessionCommands.ts`、`sessionCommands.test.ts`
- 改 `web/src/App.tsx`、`web/src/components/mainsession/MainSessionView.tsx`
- 改 `web/src/components/commandpalette/CommandPalette.tsx`、`CommandPalette.test.tsx`
- 不改其它文件（不改 `commandItems.ts`、`recentCommands.ts`、`mainSessionActivityStore.ts`）

## 接口契约（`sessionCommands.ts`）
```ts
export const MAX_SESSION_COMMANDS = 20;
export const SESSION_COMMAND_PREFIX = 'session:';
export function buildSessionCommands(
  sessions: readonly AgentSessionSummary[],
  handlers: { selectedSessionId?: string; onSelectSession: (sessionId: string) => void }
): CommandAction[];
```
规则：非法/空 → `[]`；跳过 `id` 为空或 `archivedAt` 为非空字符串的会话；保持输入顺序，最多 20 条。每条：`id = 'session:' + id`；`label = title.trim() || '未命名会话'`（截 70 字符）；`group = '会话'`；`hint = 当前会话 ? '当前' : 不传`；`keywords = 去重过滤后的 [title, workspaceName, agentName, agentKind, model, status, '会话', 'session', 'switch']`；`run: () => handlers.onSelectSession(id)`；不设 `disabled`；不修改入参。

## App.tsx 接线
- 新增 `const setSelectedSessionId = useMainSessionActivityStore((s) => s.setSelectedSessionId);`（放在现有 `selectedSessionId` 附近）。
- `commandActions` 在 `buildNavigationCommands({...})` 之后、`...baseCommandActions` 之前展开：
```ts
...buildSessionCommands(mainSessions, {
  selectedSessionId,
  onSelectSession: (sessionId) => {
    setCommandPaletteOpen(false);
    setSelectedSessionId(sessionId);
    selectWorkspaceView('main');
  }
}),
```

## MainSessionView.tsx 接线
- `const storeSelectedSessionId = useMainSessionActivityStore((s) => s.selectedSessionId);`
- 在现有「本地 → store」同步 effect 之后新增：
```ts
useEffect(() => {
  if (!storeSelectedSessionId || storeSelectedSessionId === selectedSessionId) return;
  if (!sessions.some((item) => item.id === storeSelectedSessionId)) return;
  selectSession(storeSelectedSessionId);
}, [storeSelectedSessionId]);
```
（`selectSession` 为函数声明会提升；lint 按项目现有写法处理。）本地选会话 → 写 store 同值 → 订阅值相等 → 不触发，无循环。

## 必做修复 1：最近使用不落盘（实机走查）
现象：真实 App 执行命令（如「生态中心」）后 `localStorage['agent-office.palette.recent.v1']` 为 null。根因：`executeItem` 把 `saveRecentCommandIds(next)` 写在 `setRecentIds((prev) => { … })` updater 内，紧接着 `onClose()` 令真实父组件卸载面板，React 不执行 updater。修复：同 `allItemsRef` 模式维护 `recentIdsRef = useRef(recentIds)`，`executeItem` 改为同步：
```ts
const next = recordRecentCommandId(recentIdsRef.current, actionId);
recentIdsRef.current = next;
setRecentIds(next);
saveRecentCommandIds(next);
```
打开时 `loadRecentCommandIds()` 后也同步 ref。`CommandPalette.test.tsx` 加回归用例：条件渲染真实父组件（`{open ? <CommandPalette open onClose={() => setOpen(false)} …/> : null}`）执行 action → 面板已卸载但 localStorage 已写入；再开首组为「最近使用」。

## 必做修复 2：关闭视图后刷新又弹回（实机走查）
现象：`g w` 打开工作树看板 → 点「关闭」→ 刷新 → 看板又被恢复（bots/timeline/workflows/ecosystem 同理）。根因：`workspaceView` 由 open 标志推导回到 `main`，但关闭处理器只 `setXxxOpen(false)`，没更新 `saveViewPreference`。修复（`App.tsx`）：新增
```ts
function closeWorkspaceView() {
  saveViewPreference('main');
  setWorktreesOpen(false);
  setBotsOpen(false);
  setTimelineOpen(false);
  setWorkflowsOpen(false);
  setEcosystemOpen(false);
  setRaceOpen(false);
  setWorktreeDiffCard(null);
}
```
把 5 个视图面板 `onClose` 改为它（WorktreeBoard 保留原有 `setWorktreeDeliveryCodeRunId(null)`）。不改 `selectWorkspaceView`。关闭后刷新停在主视图；视图仍打开时刷新仍恢复该视图。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/commandpalette src/components/mainsession`
- `bash scripts/check.sh`

## 测试要求
- `sessionCommands.test.ts`：空/非法 → []；跳过 archived 与空 id；最多 20 条；id 前缀、label 回退、hint「当前」/无、keywords 去重含工作区名/Agent 名、`run()` 收到正确 id、不改入参。
- `CommandPalette.test.tsx`：上述回归用例 + 按需 session action 用例。
- MainSessionView 测试能补则补（store 改 selectedSessionId → 切会话），不能补在交付说明。
- 现有测试全部通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
