# F2 · 命令面板（⌘K）增加视图导航与常用面板命令 + 中英文关键词

## 背景（实测）
v2.0.0 部署后走查：按 ⌘K 打开命令面板输入「工作树」「AI 同事」「时间线」→ 显示「没有匹配的运行或命令」（当前 `commandActions` 只有 新建运行/刷新/需要你处理/邮箱/inspector 等操作，没有视图导航命令）。Orca 的 ⌘K 可直达任意视图/功能；这是「好用」的关键入口。

## 目标
⌘K 可搜并跳转到 6 个视图与常用面板：主会话 / 工作树 / AI 同事 / 协作时间线 / 流程与自动化 / 生态中心 / 添加外部 Agent / 主机、配对与放置 / 切换主题；支持中文、英文关键词（worktree、bots、timeline、workflow、ecosystem、external、host、theme 等）；执行后关闭面板并跳转/打开。

## 现有基础（先读）
- `web/src/components/commandpalette/CommandPalette.tsx`：`CommandAction {id, label, keywords?, group?, run, disabled?}`、`placeholder = '搜索运行或输入命令…'`、`data-testid="command-palette-input"`、`data-testid="command-palette-item"`、`data-command-id`。
- `web/src/components/commandpalette/commandItems.ts`：`buildCommandItems(runs, actions)` / `filterCommandItems`（按 label/keywords/group 过滤，可参考现有测试）。
- `web/src/App.tsx`：`commandActions`（~1284 行起）；`selectWorkspaceView(view: WorkspaceView)`（1541 行，`WorkspaceView = 'main'|'worktrees'|'bots'|'timeline'|'workflows'|'ecosystem'`）；`setExternalAgentsOpen(true)`；`setRemoteOpen(true)`；`cycleTheme`（来自 `useThemeController()`，411 行）；`themePreference` 可用于文案（浅色/深色/跟随系统）。
- `web/src/components/commandpalette/*.test.ts(x)` 现有测试写法。

## 文件白名单
- 新建 `web/src/components/commandpalette/navigationCommands.ts`
- 新建 `web/src/components/commandpalette/navigationCommands.test.ts`
- 改 `web/src/App.tsx`（`commandActions` 合并导航命令；不改其它逻辑）
- 改 `web/src/components/commandpalette/CommandPalette.tsx`（placeholder 改为 `'搜索视图、运行或命令…'`）及受影响测试（如有断言旧占位文案）
- 不改其它文件

## 接口契约
### `navigationCommands.ts`
```ts
import type { CommandAction } from './CommandPalette';
export interface NavigationHandlers {
  onSelectView: (view: 'main' | 'worktrees' | 'bots' | 'timeline' | 'workflows' | 'ecosystem') => void;
  onOpenExternalAgents: () => void;
  onOpenRemoteHosts: () => void;
  onCycleTheme: () => void;
  themePreference?: string;
}
export function buildNavigationCommands(handlers: NavigationHandlers): CommandAction[]
```
返回 `CommandAction[]`（`group: '导航'`），至少 9 条：
| id | label | keywords（含中英文） | run |
|---|---|---|---|
| `view-main` | `主会话` | main, session, chat, 主会话, 工作台, home | `onSelectView('main')` |
| `view-worktrees` | `工作树` | worktree(s), diff, race, pr, 工作树, 竞速, 改动 | `onSelectView('worktrees')` |
| `view-bots` | `AI 同事` | bot(s), colleague(s), ai, 同事, 智能体 | `onSelectView('bots')` |
| `view-timeline` | `协作时间线` | timeline, trace, replay, 时间线, 回放, 追踪 | `onSelectView('timeline')` |
| `view-workflows` | `流程与自动化` | workflow(s), automation(s), 流程, 工作流, 自动化 | `onSelectView('workflows')` |
| `view-ecosystem` | `生态中心` | ecosystem, mcp, plugin(s), radar, 生态, 插件, 雷达 | `onSelectView('ecosystem')` |
| `open-external-agents` | `添加外部 Agent` | external, agent, invite, tunnel, a2a, 外部, 邀请, 隧道 | `onOpenExternalAgents()` |
| `open-remote-hosts` | `主机、配对与放置` | host(s), pair, pairing, device, remote, 主机, 配对, 设备, 远程 | `onOpenRemoteHosts()` |
| `cycle-theme` | `切换主题`（或 `切换主题（当前：浅色/深色/跟随系统）`——用 `themePreference` 映射） | theme, dark, light, mode, 主题, 深色, 浅色 | `onCycleTheme()` |

- 所有命令 `group: '导航'`；label 简洁（≤20 字）；不与其他 command id 冲突。
### `App.tsx`
- `import { buildNavigationCommands } from './components/commandpalette/navigationCommands';`
- `commandActions` 改为 `const commandActions: CommandAction[] = [...buildNavigationCommands({ onSelectView: (view) => { setCommandPaletteOpen(false); selectWorkspaceView(view); }, onOpenExternalAgents: () => { setCommandPaletteOpen(false); setExternalAgentsOpen(true); }, onOpenRemoteHosts: () => { setCommandPaletteOpen(false); setRemoteOpen(true); }, onCycleTheme: () => { setCommandPaletteOpen(false); cycleTheme(); }, themePreference }), ...existingActions];`（顺序：导航在前或后均可；注意现有 `actions` 里若已有同 id 需避免重复）。
- 不改变现有运行搜索、action 行为、快捷键。
### `CommandPalette.tsx`
- 默认 placeholder 改为 `'搜索视图、运行或命令…'`；若测试断言旧文案同步更新。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/commandpalette`
- `pnpm --dir web test --run`（全量回归）
- `bash scripts/check.sh`

## 测试要求（navigationCommands.test.ts）
- `buildNavigationCommands(fakeHandlers)` 返回 ≥9 条、id 唯一、全部 `group === '导航'`、每条有非空 keywords。
- 用 `filterCommandItems` + `buildCommandItems([], actions)`：输入「工作树」命中 `view-worktrees`（且中文/英文 `worktree` 也命中）；输入「AI 同事」「bots」命中 `view-bots`；输入「时间线」「timeline」命中 `view-timeline`；输入「外部」「external」命中 `open-external-agents`；输入「主机」「host」命中 `open-remote-hosts`；输入「主题」「theme」命中 `cycle-theme`；输入「流程」命中 `view-workflows`；输入「生态」命中 `view-ecosystem`。
- 每条命令 `run()` 调用对应 handler 一次（`onSelectView` 收到正确 view）。
- `cycle-theme` 的 label 在 `themePreference='dark'` 时包含「深色」（或对应文案；按实现断言自洽）。
- 现有 commandpalette 测试保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
