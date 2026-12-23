# T99-5 · 真实 bridge E2E（real-bridge-bots.mjs：AI 同事全流程）
## 目标
新建 `web/tests/e2e/real-bridge-bots.mjs` 并登记到 `scripts/check-web.sh`：真实 bridge + serve + 假 claude CLI，浏览器走「AI 同事」：导航 6 项 → 新建「修 CI 的同事」→ 编辑 MEMORY.md → 绑定已有 webhook 自动化 → 触发 → 运行记录 → 停用/启用 → 「对话」建主会话并发送首条注入消息 → 390px 无横向溢出、零页面/控制台错误；并在临时 state 验证 `bots.json`/`SOUL.md`/`MEMORY.md` 落盘与权限。
## 现有基础（先读）
- `web/tests/e2e/real-bridge-harness.mjs`：`findChromium, runBuild, findFreePort, findServeOriginPort, isolatedEnv, makeGitRepo, writeExecutable, startBridge, startServe, launchBrowser, bridgeRequest, bridgeFailure, delay, stopProcess, stopTrackedRunners`。
- `web/tests/e2e/real-bridge-external-agent.mjs`：临时 state/bin/repo/providers 文件、token 文件、`isolatedEnv`、`AO_EXTERNAL_AGENTS_*` 端口隔离、bridge/serve env、page 错误收集、390px 检查、截图目录的完整样板（照此结构写）。
- `web/tests/e2e/real-bridge-main-session.mjs`：流式 `FAKE_CLAUDE`（处理 `--version`/`auth status`/stdin stream-json）与主会话页面断言（`main-session-view`、`main-session-thread`、`main-session-status`）。
- `scripts/check-web.sh`：E2E 顺序在 `real-bridge-rework.mjs` 之后；Chromium 缺失时 else 分支的 skipped/echo 列表也要加一行。
- 前端 testid（T99-2/3/4 契约）：`workspace-nav`、`nav-bots`、`bots-board`、`bots-create`、`bots-empty`、`bots-search`、`bot-filter-*`、`bots-counts`、`bots-refresh`、`bot-card`（`data-bot-id`）、`bot-card-status`、`bot-card-chat`、`bot-card-toggle`、`bot-detail`、`bot-detail-name`、`bot-soul`、`bot-memory`、`bot-detail-automations`、`bot-runs`/`bot-run`、`bot-detail-chat`、`bot-detail-edit`、`bot-detail-toggle`、`bot-detail-delete`/`bot-delete-confirm`、`bot-editor`、`bot-editor-template-<id>`、`bot-editor-name/avatar/purpose/workspace/agent/model/permission/soul`、`bot-editor-memory-view/input/append/overwrite`、`bot-editor-automation-<id>`、`bot-editor-submit`、`bot-editor-close/cancel`。
- 接口：`POST /code/workspaces {path,name}`；`POST /automations {name, trigger:{type:'webhook'}, action:{type:'create_run', workspaceId, objective}}` → `{automation:{id,...}, webhookUrl}`；`POST /automations/<id>/run-now {}`（browser token）；`GET /agent-sessions`（列出 `{sessions:[{id,title,...}]}`）；`GET /agent-sessions/<id>/events`（含用户消息事件文本）。
## 文件白名单
- 新建 `web/tests/e2e/real-bridge-bots.mjs`
- 修改 `scripts/check-web.sh`（仅登记新 E2E：RUN/OK 各一行；else 分支 skipped 与 SKIP 各一行）
- 不改其它文件；不 commit/push；测试只用临时 state/端口/仓库，不碰真实 `~/.agent-office`
## 流程契约（必须逐项断言）
1. 启动：临时 state/bin/repo，`writeExecutable(bin/claude, FAKE_CLAUDE)`（复用 main-session 的假 claude 行为：`--version`、`auth status`、stdin stream-json 回显/回复），providers 空文件，`AO_EXTERNAL_AGENTS_HOST=127.0.0.1` + 空闲端口避免占用 8790；`findServeOriginPort` 选端口；`page.goto(origin + '/workspace/')`。
2. 准备工作区 `POST /code/workspaces {path: repoDir, name: 'AI 同事 E2E 仓库'}`；准备 webhook 自动化 `POST /automations {name:'仓库巡检钩子', trigger:{type:'webhook'}, action:{type:'create_run', workspaceId, objective:'AI 同事巡检'}}`，记下 `automationId`。
3. 导航：`workspace-nav` 可见且有 6 个 `.ao-workspace-nav-item`，`nav-bots` 文本 `AI 同事`，点击 → `bots-board` 可见、空态 `bots-empty` 含「还没有 AI 同事」。
4. 新建：点 `bots-create` → `bot-editor` 可见；点 `bot-editor-template-fix-ci` → `bot-editor-purpose` 与 `bot-editor-soul` 值非空；填 `bot-editor-name` = `修 CI 的同事`、`bot-editor-avatar` = `🔧`、`bot-editor-workspace` 选临时工作区 → 点 `bot-editor-submit` → `bots-board` 出现 `bot-card` 且文本含 `修 CI 的同事`，详情 `bot-detail-name` 为 `修 CI 的同事`，`bot-soul` 含模板 SOUL 文本，`bot-memory` 为 `（空）`。
5. 状态落盘：读临时 state：`bots.json` 存在且权限 0600、`bots/<botId>/SOUL.md` 与 `MEMORY.md` 存在且 0600（`fs.statSync(file).mode & 0o777 === 0o600`），SOUL.md 非空。
6. 编辑 MEMORY + 绑定：点 `bot-detail-edit` → 在 `bot-editor-memory-input` 填 `先跑 lint 再跑测试。` → 点 `bot-editor-memory-append` → `bot-editor-memory-view` 出现该文本；勾选 `bot-editor-automation-<automationId>` → `bot-detail-automations`（保存/关闭后）含 `仓库巡检钩子`；点 `bot-editor-close` 关闭编辑器；`bot-memory` 含 `先跑 lint 再跑测试。`，磁盘 `MEMORY.md` 同步含该文本。
7. 触发与运行记录：`bridgeRequest` `POST /automations/<automationId>/run-now` 状态 200 且 `payload.ok === true`；点 `bots-refresh`（或重新点卡片）等待 `bot-runs` 出现 `bot-run` 且文本含 `仓库巡检钩子` 与 `成功`（若首次加载早于触发，刷新后必须出现）。
8. 停用/启用：点 `bot-detail-toggle` → `bot-card-status` 变 `已停用`，`bot-detail-chat` disabled；再点 `bot-detail-toggle` → `启用中`，`bot-detail-chat` enabled。
9. 对话：点 `bot-detail-chat` → 等 `bots-board` 消失、URL `session=` 出现且 `main-session-view` 可见；`GET /agent-sessions` 含标题 `AI 同事 · 修 CI 的同事` 的会话；取该会话最新一条（按 title 匹配）`GET /agent-sessions/<id>/events` 的用户消息文本含 `你是 修 CI 的同事` 与 `请先自我介绍并等待任务。` 与 `先跑 lint 再跑测试。`（轮询等待 ≤15s）；页面 `main-session-thread` 出现该会话标题或首条消息文本。
10. 390px：`page.setViewportSize({width:390,height:844})`，回到 AI 同事看板（重新点 `nav-bots`；若移动端导航需先打开侧栏按钮，参考现有 E2E 的移动端做法），断言 `document.documentElement.scrollWidth <= window.innerWidth + 1`；截图到 `artifactsDir`。
11. 收尾：`pageErrors` 与 `consoleErrors`（忽略 favicon）为空；`console.log` 每步摘要；失败时截图并打印 `bridgeFailure`/页面文本；`finally` 中 `stopTrackedRunners`/`stopProcess`/`browser.close()`。
## 验收命令
- `node web/tests/e2e/real-bridge-bots.mjs`（`CHROME_BIN` 可指定浏览器；无浏览器时应输出 SKIP 且退出 0）
- `bash -n scripts/check-web.sh`
## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
