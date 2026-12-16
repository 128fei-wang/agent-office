# Agent Office Workspace (React + TypeScript + Vite + pnpm + Zustand)

规范入口 `work.html` 的下一代主工作区。迁移期间保留旧 `work.html`/`src/session.js` 作为兼容回退；新应用稳定并通过 golden 测试后接管入口（不删除旧文件）。

## 命令（Node 24 + pnpm 12）

```bash
export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$PATH"
pnpm install
pnpm dev        # http://127.0.0.1:5174（dev 自动注入本机 browser-session token）
pnpm typecheck  # tsc --noEmit
pnpm test       # vitest run
pnpm lint       # eslint .
pnpm build      # tsc --noEmit && vite build → dist/
pnpm test:e2e   # 浏览器集成冒烟（playwright-core + 本机 Chromium）
```

## 本地集成与真实 bridge E2E

新 React 工作区目前作为**试验入口**挂在 `/workspace/`，不会替换旧入口。`/`、`/index.html`、`/work.html` 等旧页面仍按原行为由 `serve.py` 提供；待功能 parity 完成后再切换默认入口。

### 构建与访问

```bash
cd web
pnpm build
cd ..
python3 serve.py 5173
```

打开 `http://127.0.0.1:5173/workspace/`（访问 `/workspace` 会跳转到 `/workspace/`）。`serve.py` 从 `web/dist/index.html` 提供构建产物，只公开 `web/dist/assets/` 与 `web/dist` 顶层的安全静态文件；未构建时会返回中文提示页，提示先运行 `pnpm build`。构建目录 `web/dist` 不提交。

### 环境变量

| 变量                      | 用途                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BRIDGE_STATE_DIR`        | bridge 与 `serve.py` 共用的状态目录；`serve.py` 从 `<目录>/browser-session.token` 读取并注入 `window.AGENT_OFFICE_SESSION`。测试只使用临时目录，不触碰真实 `~/.agent-office`。 |
| `AGENT_OFFICE_BRIDGE_URL` | 注入 `localStorage['agent-office.bridge-url']` 的 bridge 地址，例如 `http://127.0.0.1:8790`；与 bridge 实际监听地址一致即可。                                                  |
| `CHROME_BIN`              | 可选，指定 Playwright E2E 使用的 Chromium/chrome-headless-shell 可执行文件；未设置时脚本会探测 `$HOME/.local/lib/chrome-headless-shell-*` 与系统 Chromium/Chrome。             |
| `AO_SKIP_WEB_BUILD=1`     | 可选，真实 bridge 脚本复用已有的 `web/dist`，跳过重复的 `pnpm build`；目录不存在时会明确失败。                                                                                 |

### 一键检查

```bash
bash scripts/check-web.sh
```

脚本在 `web/` 下依次执行 `typecheck`、`test`、`lint`、`build`；检测到可用浏览器后按顺序运行 mock E2E、真实 bridge E2E、真实 bridge 写操作 E2E、真实 bridge 控制面 E2E、真实 bridge 黄金流程 E2E、真实 bridge 路由/群发 E2E、真实 bridge 新功能 E2E、真实 bridge 审阅闭环 E2E 与真实 bridge 多仓 Task Folder E2E。九个浏览器脚本串行运行，避免争用 `5173/5174` 与临时状态。没有 Node/pnpm 或没有浏览器时会打印明确的 `SKIP` 项与本轮所做/未做的摘要，不会把未运行的检查伪装成通过；命令本身失败则返回非 0。

### 浏览器 E2E

```bash
# web/ 下：原有 mock bridge E2E（桌面 1440 + 移动 390）
pnpm test:e2e

# web/ 下：真实 bridge 可写 E2E
node tests/e2e/real-bridge.mjs

# web/ 下：真实 bridge 写操作 E2E（队列 / Retry / 邮箱 / 远程配置）
node tests/e2e/real-bridge-writes.mjs

# web/ 下：真实 bridge 控制面 E2E（暂停继续 / 停止子线程 / 真实 Push / 审阅评论）
node tests/e2e/real-bridge-controls.mjs

# web/ 下：真实 bridge 黄金流程 E2E（邮箱回复 / Markdown / 侧栏 / 390px）
node tests/e2e/real-bridge-golden.mjs

# web/ 下：真实 bridge 路由/群发 E2E（@all / @idle / @agent / @worktree / 失败重试 / 390px）
node tests/e2e/real-bridge-routing.mjs

# web/ 下：真实 bridge 新功能 E2E（Quick Open / Needs You / Goals / Checkpoints / 390px）
node tests/e2e/real-bridge-newfeatures.mjs

# web/ 下：真实 bridge 审阅闭环 E2E（提交 / Push / 创建 PR / PR 看护 / 错误重试 / 390px）
node tests/e2e/real-bridge-review.mjs

# web/ 下：真实 bridge 多仓 Task Folder E2E（扫描 / 项目 / worktree / 提交 / 释放保护 / 删除 / 390px）
node tests/e2e/real-bridge-multirepo.mjs
```

八个真实 bridge 脚本共用 `tests/e2e/real-bridge-harness.mjs` 的隔离、进程启动/清理、临时仓库、bridge HTTP 等待与浏览器 helper。它们都只在系统临时目录创建 git 仓库、临时 `HOME`、临时 `BRIDGE_STATE_DIR` 与空的临时 providers 文件，使用随机 bridge 端口、随机 session token 和临时 `PATH` 中的假 `claude`/`codex`，不调用外部模型，不读取或输出真实 `~/.agent-office`、真实 providers、真实密钥或真实 bridge。脚本实际启动 `python3 bridge.py` 与 `serve.py`，测试结束统一停止子进程并清理临时状态目录。

`real-bridge.mjs` 验证：

- `/workspace/` 注入 session token、bridge URL 与版本号，页面加载真实运行数据；
- 通过 UI 新建运行，真实 `POST /orchestration/runs` 返回 201，左侧与顶栏出现该运行；
- 假 Worker 通过真实 bridge 发起 approval gate，UI `GateCard` 读取并批准，bridge 状态变为 `resolved`；
- Inspector 读取真实 code run 的 worktree 文件和 turn diff；
- UI 通过真实 `POST /messages` 发送用户消息，消息进入真实持久化队列并在会话流可见；
- 刷新页面后运行、已解决 Gate、消息、文件与 diff 仍在。

`real-bridge-writes.mjs` 在同一隔离模型下额外验证真实写入与可见终态：

- **队列管理**：暂停协调者后经 UI Composer 以“排队”投递消息，保持 `queued`；UI 编辑并保存后校验 `PATCH .../queue/<id>` 200、bridge 中 `text` 更新且 UI 显示新文本；恢复后点“立即发送”校验 `POST .../send-now` 2xx、消息变为 `delivered` 且协调者会话流出现回应；另建 queued 消息，经二次确认取消，校验 `DELETE .../queue/<id>` 200、状态 `cancelled` 且不再提供编辑/立即发送/取消。
- **Retry / 换模型**：使用内置形态的假 `codex` 命令首次非零退出，使 Worker 与任务进入真实 `failed` 终态；UI 的失败 Worker 卡片出现“重试 / 换模型…”，打开 `RetryDialog`，填写 `newInstruction` 与 `model: gpt-5.1` 并提交；校验 `POST /orchestration/dispatches/<id>/retry` 返回 201，新 dispatch 的 `id` 不同，带 `retryOf`、`handoffId`、`handoffReason: retry`、`newInstruction` 与 `model: gpt-5.1`，同时验证 Handoff 详情和 UI 新 Worker 卡片。空 providers 不影响该 model，后端只校验模型格式并让内置形态命令应用该模型。
- **邮箱与多 Run**：打开真实 `/mailbox` 并校验未读 >0 与 UI 未读标记；单条“标记为已读”校验 `POST .../mark-read` 200、消息 `read: true`、`unreadCount` 减少、UI 徽标更新；再点“全部标为已读”校验 selector 为 `all`、未读归零且按钮禁用。随后在“多 Run 管理”点击另一 Run，校验真实 `POST .../use` 2xx、`GET /orchestration/runs/current` 返回目标 Run、弹窗关闭且主界面切换，再切回并再次校验当前绑定。
- **远程配置、配对与设备**：在“Worker 放置”通过 UI 启用配对服务、填写主机名/环境/LAN loopback endpoint 并保存，校验 `POST /remote/config` 200 且 `GET /remote/config` 持久化；在“配对与设备”经 UI 生成一次性配对码，校验 `POST /remote/pairing-codes` 200、配对码/载荷/倒计时可见。测试从设备侧调用真实 `POST /remote/pair/claim` 构造 pending 设备，再经 UI 刷新并完成批准、撤销与拒绝，分别校验真实 `POST /remote/devices/<id>/approve|revoke|reject` 2xx、`GET /remote/devices` 状态变化和 UI 终态。
- **项目 Setup**：通过 UI 打开“项目 Setup”，校验真实 `GET /projects/<workspaceId>/setups` 200 与空态；再用真实 `POST /projects/<workspaceId>/setups` 写入一条临时 Setup 作为读取前置条件，UI 刷新后校验 GET 200 并显示命令、mode 与启用状态。当前 UI 对该 Tab 仅支持读取，不支持保存 Setup。

`real-bridge-controls.mjs` 在同一隔离模型下验证控制面真实写入链，全部由真实页面点击触发并同时核对 bridge 持久化状态与用户可见结果：

- **暂停 / 继续调度**：假协调者在 `run_started` 写下可见消息后退出。通过顶栏“暂停调度”按钮触发真实 `POST /orchestration/runs/<id>/pause`，校验请求挂起期间按钮立即进入禁用与 `aria-busy` 处理中态；响应 200 后 bridge 持久化 `status: paused`、`auto: false`，按钮变为“继续调度”，且暂停期间假协调者不再被唤醒。点击“继续调度”触发 `POST .../start`，校验响应与 bridge 均恢复 `running` / `auto: true`，按钮恢复“暂停调度”，协调者收到 `user_resume` 并再次产出可见消息。
- **停止真实子线程**：假协调者在 `run_started` 通过 `orchctl` 创建并派发父 Worker 与 `parentDispatchId` 子 Worker；两者使用内置形态的假 `codex` 命令长期运行，各自记录主进程、子进程与进程组 ID。UI 打开子 Worker 的 `ChildThreadPanel`，先验证取消二次确认不会发送 stop 请求，再点击确认停止。脚本校验真实 `POST /orchestration/dispatches/<childId>/stop` 200、bridge transcript 中 `status: stopped` 与 `stopProof.confirmed: true`、父 Worker 仍在运行、UI 显示“已停止”和已确认 proof，并轮询 `process.kill(..., 0)` 证明子 Worker 主进程、子进程与整个进程组均已退出。测试随后通过真实 bridge 停止父 Worker 做清理。
- **真实 Push 与二次确认**：临时 Git 仓库配置 `origin` 指向临时裸远端，假 Worker 修改 `w16-push.txt` 后正常退出，脚本通过真实 `/commit` 构造已提交前置条件。UI Inspector 的 Changes 页签切到 Commits 并读取真实 commit diff 后打开 `PushConfirm`；先点“取消”，断言没有 `POST /code/runs/<id>/push` 且裸远端无目标分支。随后临时把 `origin` 指向不存在的临时路径，点击确认得到真实 409 与 UI 失败提示，再恢复临时裸远端并重试：校验请求挂起时立即出现“推送中…”与禁用态，最终 `POST .../push` 返回 200、UI 显示 `pushConfirmedAt`、bridge 持久化 `pushedBranch`/`pushedRemote`，并用 `git --git-dir` 验证裸远端 refs 指向该提交且提交树包含 `w16-push.txt`。
- **审阅评论投递**：在真实分支 diff 中点击新增行，填写评论并点击“发送评论”；校验处理中态、`POST /code/runs/<id>/comments` 201、bridge comments 持久化、对应 orchestration queue 已投递，且假 Worker 收到评论后创建跟进 code run、执行修改并回写 `replyStatus: replied`。重新加载 Inspector 后 UI 评论卡片也显示“已投递”和“已回复”。

控制面脚本在最终汇总中仍要求页面无未捕获异常、无其他控制台错误；唯一例外是通过临时破坏再恢复 `origin` 主动验证 Push 失败/重试时，Chromium 为那次真实 409 自动记录的网络错误。脚本只在该动作窗口内确认并剔除这一条预期 409，其余控制台错误继续严格失败。

`real-bridge-golden.mjs` 使用两个临时 Git 工作区与两个真实 Run，验证新用户黄金流程及其可观察结果：

- **邮箱回复上下文**：通过真实 Composer 发出含未读状态的队列消息，再打开邮箱并点击该消息的回复按钮；校验弹窗关闭、`composer-reply-context` 可见且 `title`/data 与消息 `threadId`、`parentMessageId` 一致。发送回复时断言 `POST /orchestration/runs/<id>/messages` 请求体带有相同 `threadId`/`parentMessageId`、响应 2xx、bridge queue 与 transcript 持久化一致、UI 队列可见，并在成功后清除上下文。请求挂起时验证“发送中…”、禁用与 `aria-busy`，同时派发重复 submit 校验只产生一条真实消息。随后再次打开邮箱回复并点击清除上下文，发送另一条消息，校验请求体不含 `threadId`/`parentMessageId`，bridge 为该消息生成新线程且 `parentMessageId` 为空。
- **Markdown 安全渲染**：临时假协调者通过 `orchctl say` 经真实 bridge 写入含粗体、行内代码、安全链接、危险 `javascript:` 链接、`<script>` 文本、`js` fenced code block 与超长代码行的消息。校验 transcript 原文与 UI 的 `markdown-message`、`markdown-code-block`、`markdown-code-language`、`.ao-markdown-paragraph`、`strong`、行内 `code` 一致；安全链接带 `rel="noopener noreferrer"` 与 `_blank`，危险链接不生成 `href`，脚本只显示为文本且 `window.__xss` 未定义、页面无注入 `script`。最后断言桌面与 390px 下页面无未捕获异常/控制台错误，390px 时代码块在内部横向滚动且 `documentElement.scrollWidth`、`body.scrollWidth` 均不超过视口。
- **侧栏分组、未读、当前 Run、版本与入口**：创建两个不同 workspace 的临时 Run，校验 `sidebar-group` 按真实 `workspaceId` 分组且运行条目在正确组内、当前 bridge Run 卡片与 `GET /orchestration/runs/current` 一致、`sidebar-version` 与注入的 `window.AGENT_OFFICE_VERSION` 一致、Workbench 链接 `href="/workbench.html"`。另向一个初始无未读的 Run 写入真实消息，等待 store 1.5s 轮询后 `sidebar-unread-badge` 出现，并与 bridge runs/mailbox 未读数对齐。
- **390px 新流程**：在 390×844 下打开邮箱并对未读消息点击回复，确认弹窗与上下文均在视口内、Markdown 代码块仍可见、Composer 输入与发送按钮可点击；真实发送一次带 `threadId`/`parentMessageId` 的回复，核对请求体、响应与 bridge 队列，并确认发送完成后页面仍无横向溢出。

黄金流程脚本同样要求整个过程无未捕获页面异常和未过滤的控制台错误；处理中态只通过 Playwright 暂停后原样放行真实请求观察，不改写请求或响应。截图写入系统临时目录并打印绝对路径，不写入仓库。

`real-bridge-routing.mjs` 在真实 coordinator Run 中通过假协调者调用 `orchctl task-add` / `orchctl dispatch` 创建两个长期运行的假 Worker（`worker-alpha`、`worker-beta`），并为 `worker-beta` 创建真实 open gate，使它在 bridge 中保持 live 且满足 `@idle` 判定。测试同时核对真实 bridge 持久化结果与 UI DOM/请求：

- **`@all` 群发**：真实 `POST /orchestration/runs/<id>/messages` 请求体仅带 `route: "@all"`，不含 `target`/`dispatchId`，保留 `text`/`mode`/`priority`/`requestId`；响应返回两个 `queued` delivery，队列中两条消息共享同一 `broadcastId` 与 `threadId`，UI 显示“已群发 @all：2 个目标（2 排队）”，成功后重置路由与草稿。
- **`@agent` 指定与空值校验**：空值点击不产生 POST，`composer-route-error`（`role=alert`）显示中文错误、输入框聚焦且草稿保留；填写 `worker-alpha` 后错误消失，真实请求为 `@agent:worker-alpha`，只投递该 Worker，成功后重置。
- **`@idle` 与 `@worktree`**：`@idle` 仅匹配带 open gate 的 `worker-beta`；`@worktree:<真实 branch>` 仅匹配 `worker-alpha`。两者均核对真实 delivery、队列 `routeKind`/`routeSelector`、UI 回执与成功重置。
- **切换 Run 与失败重试**：切换 Run 会清除路由、路由值输入与本地校验错误；不存在的 `@agent:no-such-worker` 得到真实 404 `route_no_match`，UI 显示 `role=alert` 错误、无成功回执、保留路由/草稿，改为 `worker-alpha` 后重试成功且队列只新增一条记录。
- **390×844 移动端**：折叠态展开路由，切换 `@all`/`@agent`，验证控件宽度不越界、页面 `scrollWidth` 不超过视口，并真实发送一条 `@agent:worker-alpha` 消息。

路由 E2E 的覆盖限制：真实 bridge 对仍为 live 的 Worker 路由会接受并返回 `queued`，因此本脚本不强行制造“部分目标失败”响应；部分失败/全部失败的 `sendNotice` 与 `composerError` 摘要由 `src/store/workspaceStore.test.ts` 覆盖，真实 E2E 覆盖 404 无匹配失败与重试。`@idle` 通过真实 open gate 构造，`@worktree` 通过真实 branch 选择器验证；worktree 路径选择器与跨 Run 隔离由现有后端/组件测试覆盖。

`real-bridge-newfeatures.mjs` 验证 Goals、检查点、Needs You、Quick Open、SSE 事件流与系统健康（见下）；`real-bridge-review.mjs` 验证审阅提交、Push、创建 PR 与 PR 看护（见下）。

`real-bridge-review.mjs` 验证 React 审阅面板的提交、Push、创建 PR 与 PR 看护闭环：

- **真实待审核 Run**：使用隔离 PATH 中的假 worker 在临时 Git worktree 写入文件并正常退出，产生真实 `waiting_approval` code run；临时仓库的 `origin` 指向临时裸远端，并通过空 providers 与隔离 `HOME`/state 避免触碰真实数据。
- **提交确认与持久化**：Inspector → Changes 显示“等待审批 / 待审核提交”，未提交时不出现 `code-run-open-pr`、`code-run-pr-link` 与 `code-run-push`；打开提交确认后先取消，校验没有 `POST /code/runs/<id>/commit` 且后端 `committedAt` 为空；再次确认时校验处理中态、真实 `POST /commit` 200、`code-run-commit-result` 的短 SHA，以及后端 `committedAt`/`mergeCommit`/`done` 状态；刷新页面后仍显示已提交并出现 `code-run-push`。
- **Push 到裸远端**：保留兼容的 `open-push` 并点击 `code-run-push` 打开 `PushConfirm`，校验处理中态和真实 `POST /push` 200；后端记录 `pushedAt`，临时裸远端分支指向 `mergeCommit` 且包含预期文件内容。
- **PR 校验、失败与重试**：使用临时 PATH 中优先命中的 fake `gh`；先取消创建 PR 并校验无请求，再校验空标题不会发请求；fake `gh` 失败模式下真实 `POST /pr` 返回 409 `pr_failed`，UI 显示中文错误且保留标题/正文/base/draft；切到成功模式后无需重填即可重试，真实 `POST /pr` 200，校验 PR 成功回执、链接属性与后端 `prUrl`。
- **PR 看护开启与持久化**：关闭 PR 结果弹窗后等待真实 `GET /pr-watches?runId=...` 200，断言无 watch 时出现 `pr-watch-start`；点击“开启 PR 看护”校验处理中防重、真实 `POST /pr-watches` 201、卡片“看护中”，并通过列表 GET 与临时 `state/pr-watches.json` 核对 runId/codeRunId/prUrl/branch、enabled 与 0600 权限。
- **失败检查、脱敏与动作判定**：扩展 fake `gh` 识别 `pr view <url> --json ...` 并读取临时 fixture/mode；失败检查 fixture 包含 `ci/unit` FAILURE、`ci/e2e` IN_PROGRESS 与带唯一正文/假密钥的评论，校验真实 `POST /check` 200、失败计数与纯文本检查名、`watch.lastStatus`、`run_not_coordinator` 不唤醒，以及 watch JSON、UI、状态文件与 bridge transcript/messages 响应均不泄露评论正文或假密钥。
- **gh 失败/恢复与暂停恢复**：fake `gh pr view` 非零退出且 stderr 含假密钥时，真实 `POST /check` 仍为 200 且 `check.ok=false`；校验 UI 错误与 `watch.lastError` 已脱敏并截断到 300 字符、失败检查保持；切回正常 fixture 后错误清除。暂停/恢复校验真实 toggle 200、`enabled` 与卡片状态；暂停期间手动检查返回 `watch_paused` 且不投递消息。
- **刷新、删除与防重**：桌面与 390px 的 `pr-watch-refresh` 只发真实 GET 且不增加 fake `gh` 调用；删除确认先取消验证不发 DELETE，再确认验证处理中防重、真实 `DELETE` 200、卡片消失并重新出现 `pr-watch-start`、后端列表为空。
- **刷新与防重**：关闭 PR 结果后 Changes 显示持久 PR 链接，最终刷新页面后仍保留且不再出现创建按钮；整个流程核对 commit/push/pr 与 PR 看护请求次数，确认取消、校验与处理中重复提交未造成额外请求，fake `gh pr create` 仅失败 1 次 + 成功 1 次，`gh pr view` 调用参数固定且刷新/删除不触发调用。
- **390px 回归**：在 390×844 下打开移动端 Inspector 抽屉，验证 `code-run-actions`、提交弹窗、创建 PR 弹窗、错误/成功态及存在的 PR 看护卡片均无页面横向溢出，卡片与操作按钮在视口内且可点击，长标题在输入框内部滚动；看护与既有状态截图写入系统临时目录并打印绝对路径。

该脚本同样监听 `pageerror` 与 `console error`；仅对故意触发的 `POST /pr` 409 所对应的 1 条 Chromium 网络控制台错误做精确白名单，fake `gh pr view` 失败按契约返回 HTTP 200，不会产生额外网络控制台错误，其余错误全部失败。
`real-bridge-newfeatures.mjs` 在同一真实 bridge/隔离模型下验证本轮新界面、系统健康与 390px 响应式：

- **Quick Open**：`Control+K` 与 Header 按钮打开命令面板，校验自动聚焦、运行/操作分组、搜索过滤与无结果空态、`ArrowDown`/`Enter` 切换 Run、执行“打开审查面板”操作与 `Escape` 关闭。
- **SSE 事件流**：打开 Run 后捕获真实 `GET /orchestration/runs/<id>/stream`，校验 HTTP 200 与 `content-type: text/event-stream`；在独立的空闲 board Run 上先等一轮 4s 空闲轮询完成，再通过真实 bridge API 写入一条消息，断言下一笔 transcript 请求与 UI 消息均在 1500ms 内出现，证明刷新由 SSE 而非轮询触发，并核对无异常重连或控制台错误。
- **Needs You**：真实 open Gate A 在弹窗中空回答校验后自定义回答，Gate B 走拒绝路径；同时校验按钮处理中态、重复提交防护、真实 bridge `resolved`/`resolution` 与轮询后的徽标和列表刷新。
- **Goals**：空标准校验不发请求；保存后经 Composer 触发协调者轮次，校验 `true` 命令评估为 `met`、`false` 自动继续到 `max_reached`、暂停/继续与清除后的后端和 UI 状态。
- **Checkpoints**：对同一真实 Run 的 Worker worktree 验证快照不改变 HEAD/分支/index/status；覆盖 `run_busy` 失败重试、A/B 检查点、恢复到 A 生成 safety、再恢复 safety 往返、审计与删除。
- **系统健康**：从 Header“更多操作”打开真实 `GET /data/health` 200，校验数据验证/数据源验证分区、关键检查状态、脱敏文本、刷新处理中态与防重复、关闭；390px 下重新打开并验证无横向溢出、弹窗与按钮不越界且可点击。
- **390px**：逐一打开 Goal、Checkpoints、Needs You 与命令面板，验证无横向溢出、弹窗/抽屉不越界、关键按钮可点击，并截图到系统临时目录。

测试中所有用户写动作都由真实页面点击触发并监听实际 bridge 响应；只有构造隐藏前置条件、验证 SSE 外部状态变更或清理临时资源时直接调用真实 bridge API，包括创建临时工作区/运行/任务与派发 Worker、向空闲 Run 写入一条消息、提交临时 code run 作为 Push 前置条件、暂停或恢复协调者、设备侧 `claim`、项目 Setup 写入，以及结束前停止父 Worker。为稳定验证点击后的处理中态，脚本会在关键请求发出时临时用 Playwright 挂起浏览器网络请求，断言按钮禁用/`aria-busy`/处理中文本后再原样 `continue()` 到真实 bridge；不 mock 或改写任何请求、响应或状态。

SSE E2E 不等待单连接 25s 超时后的 `end` 事件与客户端重连；超时结束、重连退避、鉴权与并发断开由 `tests/test_run_stream.py` 及事件流单元测试覆盖。

当前已观察到一个不阻断写入链路的 UI 行为：邮箱弹窗切换 Run 时，`MailboxModal` 自己调用一次 `useRun`，弹窗关闭后 `App` 又调用 store `selectRun` 再次绑定同一 Run，因此一次切换会发出两次幂等 `POST /orchestration/runs/<id>/use`。脚本验证最终绑定与主界面切换，并在输出中如实记录额外绑定写入数量。

覆盖限制：远程配对 TTL 在 UI 中是固定选项 `select`（60–3600 秒），没有可输入非法值的控件，因此脚本验证倒计时递减，不等待 60 秒到期清除；Retry 的失败态通过 RetryDialog 的非法 Handoff 预算校验覆盖，服务端 400/409 组合由既有组件单测覆盖，不在真实 E2E 中刻意制造持久状态污染。当前工作树尚未合并后续工作区名称解析，黄金流程的侧栏分组以 bridge 实际返回的 `workspaceId` 为分组键，不锁定未实现的工作区展示名；邮箱多 Run 切换等原有写入链仍由 `real-bridge-writes.mjs` 覆盖。

`real-bridge-multirepo.mjs` 在真实 Git 仓库、临时 `HOME`/state/providers 与真实 bridge + `serve.py` 下验证多仓项目与 Task Folder（S3-1）完整链路：

- **扫描与项目**：从 Header“更多操作”打开多仓弹窗，扫描含两个 Git 仓库、共享目录、隐藏目录、`node_modules` 与普通文件的临时父目录；核对只发现 3 个有效成员、默认勾选规则、手动勾选目录成员，以及真实 `POST /multi-repo/projects` 201、`GET /multi-repo/projects` 与 UI 选中态。
- **Task Folder**：通过 UI 创建唯一分支的真实 Task Folder，核对两个仓库的 linked worktree 路径/分支与 `git worktree list --porcelain`、`docs-shared` 符号链接及源文件、`GET /code/workspaces` 的 `projectMode="folder"` 工作区，以及 UI 成功提示和列表条目。
- **Inspect 与批量提交**：在 worktree 修改已跟踪文件并新增未跟踪文件，验证刷新处理中态、成员 dirty 徽标与文件数；取消提交不发请求，确认后校验真实 `POST .../commit` 200、防重复、两个成员短 SHA、`docs-shared` 跳过、双仓真实提交日志/干净工作区与刷新后的 UI。
- **删除与释放保护**：验证 active 项目删除返回 409 `project_has_active_task_folders`、脏工作树返回 409 `worktree_dirty`、未强制领先提交返回 409 `unmerged_commits`；勾选 force 后真实释放 200，核对 worktree/符号链接移除、分支与提交保留、用户残留文件保留及 UI 已释放终态。
- **删除与 390px**：释放后删除项目 200 且源仓库、源目录与残留文件均不被删除；390×844 下再次扫描、查看项目与 released inspect，核对弹窗/列表/成员无横向溢出且关键按钮可点击，截图输出到系统临时目录。

该脚本全程监听 `pageerror`、控制台错误与失败响应；只对删除 active 项目、脏工作树释放、未强制释放这 3 个精确窗口内、精确端点的预期 409 做白名单，其余错误全部失败。

截图由八个真实 bridge 脚本输出到系统临时目录并打印绝对路径，不写入仓库。真实 bridge 脚本启动的静态入口必须使用 `5173` 或 `5174` 端口，因为现有 `bridge.py` 的浏览器 Origin 白名单只允许这两个端口；两个端口都被占用时脚本会明确报错退出。若找不到 Chromium/chrome-headless-shell，脚本会打印 `SKIP` 原因并以 0 退出。沙箱环境中应优先使用 `~/.local/lib/chrome-headless-shell-*`；需要图形化 Chromium 时应按本机沙箱规则提升权限。

## 目录与所有权（并行开发约定）

| 路径                                                                                                                    | 所有权                      | 说明                                                              |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------- |
| `src/App.tsx`, `src/main.tsx`, `src/styles/*`, `src/api/*`, `src/store/*`, `src/utils/*`, `src/components/contracts.ts` | 脚手架/集成                 | 并行任务不要直接修改；需要接口变更先提出                          |
| `src/components/shell/*`, `src/components/sidebar/*`                                                                    | feature/workspace-shell     | 布局壳、顶栏、状态栏、运行侧栏、移动抽屉、新运行入口触发          |
| `src/components/stream/*`, `src/components/gates/*`, `src/components/threads/*`                                         | feature/workspace-stream    | 会话流、工具块、Gate 卡片、子线程时间线                           |
| `src/components/composer/*`, `src/components/newrun/*`                                                                  | feature/workspace-composer  | Composer（队列/Steer/路由/权限）与新建运行弹窗                    |
| `src/components/inspector/*`, `src/components/review/*`, `src/components/remote/*`, `tests/e2e/*`                       | feature/workspace-inspector | 文件树/预览、Changes/Diff/审阅评论、Push 确认、远程主机、E2E 冒烟 |

- 每个组件只编辑自己的目录；测试放在所属目录的 `*.test.tsx`。
- 共享数据来自 `useWorkspaceStore`（`src/store/workspaceStore.ts`）与 `api`（`src/api/client.ts`）；props 契约在 `src/components/contracts.ts`。
- 视觉用 `src/styles/tokens.css` 的 CSS 变量，不硬编码新颜色/字号；所有用户可见文案用中文，组件可访问（aria/role/label）。
- 禁止新增 `window.fetch` 包装、禁止向组件注入全局脚本；所有状态在 React/Zustand 中。

## API / 鉴权

- Bridge 默认 `http://127.0.0.1:8787`（可用 `localStorage['agent-office.bridge-url']` 覆盖）；允许 Origin 端口 5173/5174。
- 浏览器会话 token：serve.py 注入 `window.AGENT_OFFICE_SESSION`；Vite dev 从 `~/.agent-office/browser-session.token` 读取并注入（仅本地 dev）。
- 主要端点见 `src/api/client.ts`；错误以 `ApiError` 抛出（含 `code`/`status`）。
