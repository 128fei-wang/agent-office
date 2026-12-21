# T94-4 · v1.94 接线 + 真实 bridge E2E（Wave 2，依赖 T94-0/1/2/3 已合入）

## 目标
把 T94-1 的 `worktree_board` 挂到 `ExtensionRuntime` 路由与 `bridge.py`，把 T94-2 看板 / T94-3 竞速启动器接到 App 导航与 API client；新增只读 diff 抽屉与真实 bridge 浏览器 E2E `real-bridge-worktrees.mjs` 并登记 `scripts/check-web.sh`；给 `workbench_dev.py dispatch` 加 `--allow-empty-diff`。

## 现有基础（先读）
- `extension_runtime.py`（`__init__`/`handles`/`_dispatch`/`handle` 错误映射）；`bridge.py` 约 484 行 `EXT_RUNTIME = extension_runtime.ExtensionRuntime(...)`（**只改这一行，0 行增长**；`WORKFLOWS`/`PR_WATCHES`/`agent_chat`/`local_agents` 已可用，`_session_worker_hooks_bundle`/`provider_chat` 用 `lambda` 延迟取）。
- T94-1：`worktree_board.WorktreeBoard`（`list_cards(workspace_id, limit)`、`launch_race(body)`、`WorktreeBoardError`）。
- T94-2：`WorktreeBoard.tsx`（props `open, onClose, active?, workspaces?, loadCards, onOpenCard?, onOpenDiff?, onOpenRace?, pollMs?, refreshKey?`）、`WorktreeCard.tsx`、`worktreeUtils.ts`、`worktrees.css`。
- T94-3：`RaceLauncher.tsx`（props `open, onClose, workspaces, defaultWorkspaceId?, loadAgents, launchRace, onLaunched?`）、`raceUtils.ts`。
- 前端范例：`App.tsx`（`workspaceView`/`selectWorkspaceView`/`Lazy*`/`LazyModalBoundary`/`mainModeDecidedRef`/`modalOpen`）、`WorkspaceNav.tsx`、`client.ts`/`types.ts`、`MainSessionView` 选中会话来源（URL `?session=<id>` 与 localStorage `agent-office.main-session.selected`，见 `pickSessionId`）、`DiffViewer.tsx`、`api.getRunDiff(codeRunId)`。
- E2E 样板：`real-bridge-main-session.mjs`（fake claude、临时 state/仓库）、`real-bridge-quick-ask.mjs`（mock Provider）、`real-bridge-harness.mjs`（`isolatedEnv`/`startBridge`/`startServe`/`launchBrowser`/`bridgeRequest`/`makeGitRepo`/`writeExecutable`/`stopTrackedRunners`/`stopProcess`）。

## 文件白名单
- 修改：`extension_runtime.py`、`bridge.py`（仅 EXT_RUNTIME 单行追加 kwargs；≤ 21564 行）、`client.ts`、`types.ts`、`WorkspaceNav.tsx` + 测试、`worktrees.css`（补 T94-3 样式）、`App.tsx`、`check-web.sh`（登记新 E2E）、`workbench_dev.py`（dispatch 加 `--allow-empty-diff`）、`RaceLauncher.tsx`（仅 props/导出缺失时小修）
- 新建：`tests/test_workbench_routes.py`、`web/src/components/worktrees/WorktreeDiffDrawer.tsx`、`WorktreeDiffDrawer.test.tsx`、`web/tests/e2e/real-bridge-worktrees.mjs`
- 禁止：改 T94-0/1/2/3 的核心逻辑（发现缺陷由主线程处理或记录在交付里）；改 `MainSessionView.tsx`；commit/push。

## 后端接线契约
1. `extension_runtime.py`：`import worktree_board`（及 `import orchestration as _orchestration`）；`__init__` 加 `workflows=None, pr_watches=None, agent_chat_module=None, local_agents=None, worker_hooks_getter=None, provider_chat_fn=None`，按 T94-1 构造参数建 `self.worktree_board`（try/except，失败置 None 并打印）。
2. `handles()`：`path == "/extensions/workbench" or path.startswith("/extensions/workbench/")` → True。`_dispatch`：`parts[0]=="extensions" and parts[1]=="workbench"` → `_dispatch_workbench(method, parts, qs, body)`：
   - `GET /extensions/workbench/worktrees`（len(parts)==3）：`workspaceId` 取 qs 首值去空白；`limit` 解析 int（非整数 → 400 `bad_limit` 中文 error；夹 1..200，默认 50）；board 为 None → 503 `workbench_unavailable`；返回 `{"ok": True, **board.list_cards(workspace_id, limit)}`，200。
   - `POST /extensions/workbench/race`（len(parts)==3）：`{"ok": True, **board.launch_race(body)}`，201。
   - 其他方法 405 `method_not_allowed`；未知子路径 404 `not_found`。
   - `handle()` 捕获 `worktree_board.WorktreeBoardError` 与 `_orchestration.OrchestrationError` → `{error, code}` + 对应 status。
3. `bridge.py`：EXT_RUNTIME 单行追加 `workflows=WORKFLOWS, pr_watches=lambda: PR_WATCHES, agent_chat_module=agent_chat, local_agents=local_agents, worker_hooks_getter=lambda: _session_worker_hooks_bundle(), provider_chat_fn=lambda *a, **k: provider_chat(*a, **k)`。
4. `tests/test_workbench_routes.py`：真实 bridge（临时 state/仓库 + fake `claude`）：无浏览器会话 401；GET worktrees 空 `{ok, cards:[], count:0}`；POST race 1 个 agent → 400 `bad_race_agents`；未知 workspace → 404 `workspace_not_found`；Agent 就绪后 POST race 2 个组合（`claude` + `supervised` 与 `claude` + `auto-edits`）→ 201、items 2 个、轮询 GET worktrees 出现 2 张卡片（含 codeRunId/branch/status）。

## 前端接线契约
1. `api/types.ts` 追加：`WorkbenchWorktreePrChecks`、`WorkbenchWorktreePr`、`WorkbenchWorktreeCard`（同后端卡片字段，status 联合类型）、`WorkbenchWorktreesResponse`、`WorkbenchRaceAgentInput`、`WorkbenchRaceRequest`、`WorkbenchRaceItem`、`WorkbenchRaceResponse {run?, items, count}`。
2. `api/client.ts` 追加：`listWorkbenchWorktrees(params = {})` → GET `/extensions/workbench/worktrees`（timeoutMs 20000）；`launchWorkbenchRace(body)` → POST `/extensions/workbench/race`（timeoutMs 60000）。
3. `WorkspaceNav.tsx`：`WorkspaceView` 加 `'worktrees'`，`NAV_ITEMS` 第 2 项 `{ id: 'worktrees', label: '工作树', hint: 'worktree 状态、PR 与同题竞速' }` + 图标，底部文案「一个工作区，五个入口」；更新 `WorkspaceNav.test.tsx`。
4. `App.tsx`：
   - 新 state：`worktreesOpen`、`raceOpen`、`worktreeDiffCard`（`WorkbenchWorktreeCard | null`）、`worktreeRefreshKey`、`mainSessionNonce`；新 lazy：`LazyWorktreeBoard`、`LazyRaceLauncher`、`LazyWorktreeDiffDrawer`。
   - `workspaceView` 与 `selectWorkspaceView` 纳入 `worktrees`（切换时关闭 race/diff）；`MainSessionView` 传 `key={mainSessionNonce}`，`active` 排除 `worktreesOpen`。
   - `<LazyModalBoundary open={worktreesOpen}>` 内渲染 `LazyWorktreeBoard`（`active={worktreesOpen && !raceOpen && !worktreeDiffCard}`、`workspaces` 映射为 `{id, name}`、`loadCards={(workspaceId) => api.listWorkbenchWorktrees({workspaceId: workspaceId || undefined}).then(r => r.cards)}`、`onOpenCard`、`onOpenDiff={(card) => setWorktreeDiffCard(card)}`、`onOpenRace={() => setRaceOpen(true)}`、`refreshKey`、`onClose={() => setWorktreesOpen(false)}`）。
   - `openWorktreeCard(card)`：有 `card.sessionId` → localStorage 写 `agent-office.main-session.selected`、URL `?session=` 用 `history.replaceState` 写入、`setMainSessionNonce(n => n + 1)`、`mainModeDecidedRef.current = true`、`setMainSessionMode(true)`、`setWorktreesOpen(false)`；否则 `setWorktreeDiffCard(card)`。
   - `raceOpen` 时渲染 `LazyRaceLauncher`（`loadAgents` 把 `api.listAgentSessionAgents(refresh)` 映射为 `RaceAgentOption`：`ready = Boolean(a.available ?? a.state === 'ready')`、`reason: a.reason || ''`；`launchRace={(body) => api.launchWorkbenchRace(body)}`；`onLaunched`/`onClose` 均 `setWorktreeRefreshKey(k => k + 1)`）。
   - `WorktreeDiffDrawer.tsx`：props `{card: WorkbenchWorktreeCard | null; onClose: () => void}`；`Modal`（testId `worktree-diff-drawer`），`api.getRunDiff(card.codeRunId)` → `<DiffViewer diffText loading error truncated onRetry />`（只读），标题含 title/branch/diffStat + 「只读视图」；补 `WorktreeDiffDrawer.test.tsx`（加载/成功/失败重试/关闭）。
5. `scripts/workbench_dev.py`：`dispatch` 加 `--allow-empty-diff`（`action="store_true"`，为真时 `body["allowEmptyDiff"] = True`）。

## 真实 bridge E2E：`web/tests/e2e/real-bridge-worktrees.mjs`
沿用 `real-bridge-main-session.mjs` 的临时 state/临时端口/临时仓库/fake CLI 模式（**不碰真实 `~/.agent-office`**）：
- 临时 bin 放 fake `claude` 与 fake `codex`（`--version` 输出版本；工作时各写不同文件 `race-claude.txt` / `race-codex.txt` 后 exit 0）；让两个 Agent readiness=ready（配置 fake Provider 或传 `ANTHROPIC_API_KEY`/`OPENAI_API_KEY`）；`POST /code/workspaces` 添加临时仓库。
- 浏览器流程：打开 `/` → 导航 5 项（`nav-worktrees`「工作树」+「一个工作区，五个入口」）→ 点工作树 → `worktree-empty` → 点 `worktree-race-open` → 选 claude + codex、填 `race-prompt` → `race-submit` → `race-result` 显示启动成功 → 关闭 → 看板出现 2 张卡片（不同 branch，状态到 `review`/`done`）→ 刷新页面重新点工作树仍有 2 张 → 点 `worktree-card-diff-*` 打开 `worktree-diff-drawer` 显示 fake 文件 diff → 关闭 → 390px 无横向溢出 → 零 console error / pageerror → 清理进程与临时目录。
- 在 `scripts/check-web.sh` 的浏览器分支与 summary/skip 中登记该 E2E（`RUN 真实 bridge 工作树 E2E` / `OK 真实 bridge 工作树 E2E`）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check && pnpm --dir web test --run`
- `python3 -m unittest tests.test_workbench_routes tests.test_extension_runtime`
- `AO_SKIP_WEB_BUILD=1 node web/tests/e2e/real-bridge-worktrees.mjs`（先 `CHROME_BIN=$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell`）
- `bash scripts/check.sh`（bridge.py ≤ 21564）

## 环境准备（W2 worktree）
`export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH" && pnpm --dir web install --frozen-lockfile`（不改 lockfile）。

## 交付格式
变更文件清单 / 各验收命令输出 / E2E 关键断言摘要 / 未完成与风险。
