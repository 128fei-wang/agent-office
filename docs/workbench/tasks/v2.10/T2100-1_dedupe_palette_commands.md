# T2100-1 · 命令面板去重：删除 `baseCommandActions` 中与导航命令重复的 5 条 + 「需要你处理」加 `g n` 提示

## 背景（v2.9.0 部署实测）
⌘K 命令面板搜索「生态中心」「协作时间线」「工作流」「AI 同事」「主机」时各出现 2 条重复项：
- `view-ecosystem`（导航，`生态中心 g e`）与 `ecosystem`（操作，`生态中心`）
- `view-timeline`（导航，`协作时间线 g t`）与 `timeline`（操作，`协作时间线`）
- `view-workflows`（导航，`流程与自动化 g f`）与 `workflows`（操作，`工作流`）
- `view-bots`（导航，`AI 同事 g b`）与 `bots`（操作，`AI 同事`）
- `open-remote-hosts`（导航，`主机、配对与放置`）与 `remote`（操作，`主机、配对与放置`）
`buildNavigationCommands`（`commandpalette/navigationCommands.ts`）已完整覆盖这些视图/面板入口（且会保存视图偏好），`baseCommandActions` 里的旧条目是重复来源。

## 目标
1. `App.tsx` 的 `baseCommandActions` 删除 5 个重复条目：id 为 `remote`、`workflows`、`timeline`、`ecosystem`、`bots` 的对象整段删除（保留 `new-run`、`refresh`、`needs-you`、`mailbox`、`inspector`、`workbench-in-workspace`、`multi-repo`、`health`、`github-issues`、`workbench`、`classic`）。
2. `needs-you`（操作组「需要你处理」）条目增加 `hint: 'g n'`（与 v2.9.0 面板快捷键一致）。
3. 不改 `buildNavigationCommands`、`baseCommandActions` 其它条目、其它行为。

## 现有基础（先读）
- `web/src/App.tsx`：`const baseCommandActions: CommandAction[] = [ … ]`（~1363 起，16 个条目：`new-run`, `refresh`, `needs-you`, `mailbox`, `inspector`, `workbench-in-workspace`, `remote`, `multi-repo`, `health`, `workflows`, `timeline`, `ecosystem`, `bots`, `github-issues`, `workbench`, `classic`）；`commandActions = [...buildNavigationCommands({...}), ...buildSessionCommands(...), ...baseCommandActions]`（~1490-1528）。
- `web/src/components/commandpalette/navigationCommands.ts`：已包含 `view-worktrees` 等 6 个视图、`open-external-agents`、`open-remote-hosts`、`cycle-theme`、`shortcuts-help`。
- 注意：`setRemoteOpen` 仍被 `open-remote-hosts` 导航命令使用、`selectWorkspaceView` 仍被 `view-bots` 等使用——**不要删任何 state/setter/函数**，只删 `baseCommandActions` 里的 5 个数组元素。

## 文件白名单
- 改 `web/src/App.tsx`
- 不改其它文件（`navigationCommands.ts` 等不动；如发现其它文件有对 `remote`/`workflows`/`timeline`/`ecosystem`/`bots` 命令 id 的引用与断言，在交付说明中列出，不要改）

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/commandpalette src/components/shell`
- `pnpm --dir web build`
- `bash scripts/check.sh`

## 测试要求
- 本任务无 App 级单测；以 `pnpm --dir web build` 通过 + 现有测试全绿为准。检查 `web/tests/e2e/*.mjs` 中是否有 `data-command-id="ecosystem|timeline|workflows|bots|remote"` 或按这些文字点击的步骤（只读检查，若有请在交付说明列出文件与行号，不要改 E2E）。
- 不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
