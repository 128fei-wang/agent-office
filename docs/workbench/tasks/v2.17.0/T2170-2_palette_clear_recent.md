# T2170-2 · 命令面板新增「清除最近使用命令」操作（已知限制：最近使用无手动清除入口）

## 背景
晨间报告「已知限制」：命令面板「最近使用」无手动清除入口（`localStorage['agent-office.palette.recent.v1']` 只能越积越多或被覆盖）。v2.17.0 在命令面板加一条「清除最近使用命令」操作。

## 文件白名单
- `web/src/components/commandpalette/recentCommands.ts`
- `web/src/components/commandpalette/recentCommands.test.ts`
- `web/src/components/commandpalette/CommandPalette.test.tsx`
- `web/src/App.tsx`（只在 `baseCommandActions` 数组里加 1 个 action + 对应 import）

## 要求
1. `recentCommands.ts` 新增导出：
   ```ts
   /** 清空最近使用记录（移除 localStorage 键）；无 window / 存储不可用时静默忽略。 */
   export function clearRecentCommandIds(): void
   ```
   实现：`typeof window === 'undefined'` 直接 return；`try { window.localStorage.removeItem(RECENT_COMMANDS_KEY); } catch { /* ignore */ }`。
2. `App.tsx`：从 `./components/commandpalette/recentCommands` 导入 `clearRecentCommandIds`；在 `baseCommandActions` 末尾追加：
   ```ts
   {
     id: 'clear-recent-commands',
     label: '清除最近使用命令',
     keywords: ['clear', 'recent', 'history', 'palette', '清除', '清空', '最近使用'],
     group: '操作',
     run: () => {
       clearRecentCommandIds();
     }
   }
   ```
   注意 `CommandPalette.executeItem` 的执行顺序：先 `saveRecentCommandIds(nextRecentIds)`（把本命令记为最近）再 `item.action.run()` → 本 action 随后 `clearRecentCommandIds()` 移除键 → 关闭后再开 `loadRecentCommandIds()` 得到 `[]`（不再出现「最近使用」分组）。
3. 其它命令/行为不变。

## 测试要求
- `recentCommands.test.ts`：`clearRecentCommandIds()` 移除 `RECENT_COMMANDS_KEY`（先 `saveRecentCommandIds(['a'])` → clear → `loadRecentCommandIds()` 为 `[]`）；键不存在时调用不抛错。
- `CommandPalette.test.tsx` 新增（仿现有「最近使用分组置顶」用例的 actions 写法）：localStorage 预置最近使用 → 打开面板输入「清除最近使用」→ 执行 action（action 的 `run` 调 `clearRecentCommandIds`）→ 关闭再打开 → 空查询不再出现「最近使用」分组（`queryAllByTestId('command-palette-group')` 里没有 `最近使用` 文本）；同时无查询时报错 0。
- 现有全部用例保持通过。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/commandpalette`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
