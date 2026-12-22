# 主会话（Main Session）：在工作台内和主 Agent 完成全部工作

> 版本：1.83.0（P0）· 相关：`docs/WORKBENCH_MAIN_SESSION_STRATEGY.md`、`docs/AGENT_SESSION_API.md`、`docs/ORCA_ANATOMY.md`

## 1. 它是什么

主会话把 Orca 的核心工作方式搬进 Agent Office：**用户面对一个持久的 Agent 对话；Agent 本身在工作区里读代码、改文件、跑测试、申请权限并汇报结果；任务/Worker/改动/审批都在同一个工作台里。**

- 全新工作区（没有任何 Run）打开工作台时，默认进入「主会话」：选择工作区、本机 Agent（Claude Code / Codex CLI）、权限模式后即可创建会话并对话。
- 已有 Run 的工作区仍默认显示旧运行/任务板；点击顶部主导航「主会话」进入；主会话里「任务板 / Run…」可切回旧视图。旧视图与原有收件箱/验收/时间线/生态中心全部保留。
- 每次用户消息是一次原生对话 turn：Agent 进程常驻（Claude 通过 `stream-json` 双向流；Codex 用每轮 `exec --json` + `resume` 续接同一 thread），不是每句重新拼一大段 prompt。
- 会话与 Agent 进程由独立 owner 进程（`agent_chat_host.py`）持有，**bridge 重启后会话继续**（warm reattach）；Agent 自身 session id 持久化，进程退出后可点「恢复会话」用 `--resume` 续接。
- 权限：`supervised`（每次操作前确认）、`auto-edits`（自动接受文件编辑，危险操作前确认，推荐）、`auto`。需要确认的操作在对话中以审批卡出现（允许 / 始终允许 / 拒绝），`supervised`/`auto-edits` 下的 `can_use_tool` 请求由 Claude 的 `--permission-prompt-tool stdio` 协议送回工作台。
- 直接改动审阅：会话头部「查看改动」展示当前工作区未提交改动（`git status`/`git diff`，截断保护）；Worker 验收仍沿用独立 worktree + review/accept 门禁。
- 全局反馈/状态：已有「待处理/待验收」行动中心、Needs You、时间线、全局 Toast 继续生效。

## 2. 使用流程

1. 打开工作台（首屏为旧运行视图时点顶部「主会话」）。
2. 在创建面板选择工作区、Agent、权限（可选模型/Effort/标题），点「创建会话」。
3. 在底部输入框描述任务（Enter 发送，Shift+Enter 换行）；运行中可继续输入排队，或勾选「打断当前回合后发送」。
4. 需要审批时点击卡片上的「允许 / 始终允许 / 拒绝」；Agent 完成后在同一线程汇报，点「查看改动」审阅。
5. 停止会话二次确认；进程异常退出时点「恢复会话」续接同一对话。

## 3. 架构

- **后端**：
  - `agent_chat_host.py`：每会话一个 detached owner，持有 Agent 子进程 stdin/stdout，解析并归一化事件到 `<state>/agent-sessions/<id>/events.jsonl`（0600、带 seq、0600 目录），在 `127.0.0.1` 随机端口提供带 Bearer token 的控制面（`/status`、`/events`、`/send`、`/permission`、`/interrupt`、`/stop`、`/resume`），`owner.json` 0600 供 bridge 发现。
  - `agent_chat.py`：会话存储（`session.json` 0600）、Agent 检测（复用 `local_agents.detect`）、owner 启动/重连/resume/停止、事件增量/落盘回退、工作区 diff、HTTP 路由 `/agent-sessions*`（浏览器会话鉴权 + 脱敏）。`bridge.py` 仅薄挂载（`handle_http`），`timeline` 路由已抽到 `timeline.py` 以控制行数预算。
  - **Claude 适配**：`claude -p --input-format stream-json --output-format stream-json --verbose --permission-mode <manual|acceptEdits|auto> --permission-prompt-tool stdio --append-system-prompt <AO 指南> [--model] [--effort] [--resume <id>]`；stdin 写入用户消息/审批响应/打断；stdout 过滤 `thinking_tokens` 等噪声，归一化为 `user_message/assistant_text/tool_use/tool_result/permission_request/permission_resolved/turn_complete/error/exited/status`。
  - **Codex 适配**：每轮 `codex exec --json --sandbox workspace-write -c sandbox_workspace_write.network_access=true [--model/-c effort] [resume <thread>] -`（prompt 走 stdin），解析 `thread.started` / `item.completed` / `turn.completed`；已用真实 Codex 0.179.0 两轮对话验证。
- **前端**：`web/src/components/mainsession/`（`MainSessionView`、`SessionThread`、`sessionUtils`、`mainsession.css`，仅 tokens 变量）由 `App.tsx` 懒加载：`mainSessionMode` 为真时替代旧工作区内容，保留 Header/Nav/StatusBar；`WorkspaceNav` 第一项为「主会话」（`nav-main`）。
- **API 契约**：见 `docs/AGENT_SESSION_API.md`。

## 4. 验证证据（1.83.0）

- `tests/test_agent_chat.py`（7 项）：Agent 检测/校验/缺失引导、Claude fake CLI 多轮事件/文件权限/diff、审批允许/拒绝/非法请求、运行中排队与打断、停止/恢复保留历史、Codex fake CLI 回合与 resume、真实 bridge HTTP 路由 + 409/401 + **bridge 重启后 owner 存活续聊**。
- `web/tests/e2e/real-bridge-main-session.mjs`：临时 state/端口/仓库 + fake Claude CLI，真实浏览器从无 Run 的空工作台进入主会话 Onboarding → 创建会话 → 发送消息 → 审批卡允许 → 工具结果 → 改动 diff 面板 → 390px 无溢出 → 停止会话；401/201 等真实 bridge 请求与零控制台错误断言。
- 真实 CLI 手工冒烟（临时工作区/临时 state，不碰真实 `~/.agent-office`）：真实 Claude Code 2.1.352 主会话（supervised 审批写入文件 + 停止/恢复续聊）与真实 Codex CLI 0.179.0 两轮对话通过。
- 前端测试：`MainSessionView.test.tsx` 18 项 + `sessionUtils.test.ts` 7 项；全量 Vitest 78 文件/802 项。

## 5. 当前边界（如实）

- Onboarding 与主会话头部已有「设置」面板（`MainSessionSetupPanel`）：检测 Agent 就绪度、列出 Provider、保存并测试 API Key/Base URL/模型、测试连接；保存的 Provider 按 Agent 记住并随新建会话传入 `providerId`（Claude/Codex 通过子进程环境变量使用，不写入会话记录）。**工作台内一键安装/登录 Agent CLI（OAuth）仍未实现**——用户仍需本机已安装并登录 Claude Code/Codex CLI，或为对应 Provider 配置 API Key。
- 主会话改动收口已接入 `MainSessionChangesPanel`（头部「提交 / 回滚」）：查看当前 diff/文件/补丁、提交（拒绝疑似密钥文件）、按回合检查点列表与两步确认回滚。权限审计面板尚未做（审批记录仍可在事件流查看）。
- `allow_always` 为会话级自动批准：同一会话内后续相同工具的权限请求自动放行（`permission_resolved` 带 `auto: true`）；不写入 Agent 设置文件，owner 重启/恢复后规则重置。
- 主会话尚未支持内置创建任务/派 Worker 的 UI 联动（使用旧任务板/「新建运行」或通过 Agent 调用本地接口）；一个主会话多 Run 绑定、历史会话归档/搜索、External Attach（MCP/CLI/手机）属于 P1。
- 事件接口单页最多返回 1000 条（`hasMore` 标记）；完整历史分页/清理（接入 `retention.py`）与旧事件展开为后续工作。
- 已有 Run 的工作区打开时仍默认旧运行视图（兼容既有 E2E 与旧工作流）；可在主导航一键切到主会话。
- 真实浏览器自动化以 fake Claude CLI 跑通确定性链路；真实 Claude/Codex 为手工冒烟（未纳入默认 CI，避免消耗模型额度）。

## v1.87 更新（2026-12-19）

- **会话中心**：`MainSessionList` + `sessionListUtils` 提供搜索（标题/工作区/Agent）、全部/已归档切换、工作区分组、内联重命名、归档/取消归档；归档会话只读展示，Composer 替换为「取消归档并继续」提示；`?session=<id>` 深链恢复，选中变化用 `history.replaceState` 写入 URL。
- **任务与活动抽屉**：`MainSessionWorkPanel` + `sessionWorkUtils` + `mainSessionActivityStore`；头部「任务与活动」按钮带待处理/运行中/失败摘要徽标；宽屏右抽屉、900px 以下覆盖层、640px 以下全宽；展示绑定 Run、任务/Worker 工具/Gate 活动，可展开工具详情、在任务板打开、新建 Run（带入 `mainSessionId` 与当前工作区）。主会话每 2s（抽屉打开）/5s（后台徽标）刷新 `/work`，页面隐藏且抽屉关闭时暂停。
- **事件分页**：初始加载按 `nextSeq` 逐页补齐（最多 10 页，合并窗口 2000 条）；超过 1000 条历史不再跳过中间事件。
- **通知**：`App.tsx` 使用 `collectAllLocalNotificationCandidates({ transcript, mainSessions, sessionEvents, maxCandidates: 5 })`，主会话通知点击跳转 `/?view=main&session=<id>`。
- **Onboarding**：工作区/Agent/第一句话前置，标题/模型/推理强度/权限折叠到「更多设置」；创建中显示启动阶段提示。
- 验证与门禁见 `docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md`。

## v1.88 更新（2026-12-19）

- **Agent 就绪与引导**：设置面板展示 `ready/not_installed/needs_login/version_unusable/permission_denied/unknown` 徽标与中文原因；未安装/未登录时展示安装/登录命令与复制按钮（不自动执行）；刷新可重新探测。
- **Provider 草稿测试**：未保存的 API Key/Base URL/模型可直接「测试当前输入（未保存）」，不写配置；切换 Base URL host 需要二次确认；保存仍走原配置流程。
- **权限作用域与风险**：审批卡显示「低/中/高风险」与资源摘要；低风险可选本会话/本项目/全局，中风险可选本会话/本项目，高风险仅允许一次；「始终允许」按所选作用域写入持久规则。
- **权限管理与审计**：主会话头部「权限」打开自动放行规则（按作用域分组、撤销、重试/空态），「审计」打开哈希链审计面板（筛选、分页加载更多、链校验与损坏提示）。
- 验证与门禁见 `docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md`。

## v1.89 更新（2026-12-19）

- **主会话直接派 Worker**：头部「派 Worker」打开派工面板（Agent 就绪选择/标题/说明/权限/可选模型与 Base 分支），一次提交创建绑定主会话的 Run + Task + Dispatch 并在独立 worktree 启动。
- **Worker 条（Needs You 优先）**：主会话顶部展示绑定 Worker 卡片与摘要芯片，按等待你 → 待验收 → 失败 → 运行中/待派发 → 已完成排序；卡片提供最近工具、Gate 问题、改动统计与「回答」「验收」快捷入口；可见时 3s 轮询。
- **Worker 详情抽屉**：日志（游标增量、搜索、复制、工具块）、Gate 回答、验收并合入（含冲突/下一步）、追问/打断、停止/重试/释放、改动文件/diff/tests/outputTail、在任务板打开；宽屏右侧抽屉、900px 以下覆盖层、640px 以下全宽。
- 对标与计划见 `docs/research/GITHUB_BENCHMARK_WORKERS.md`；验证与门禁见 `docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md`。

## v1.93 修复（2026-12-21）

- **「始终允许」对 Bash 生效（修复一直点允许）**：主会话 `auto-edits` 下 Claude 的 `acceptEdits` 只自动接受文件编辑，每条 Bash 命令都会作为 `can_use_tool` 回到审批卡；原规则按精确命令哈希（`Bash:cmd:<hash>`）匹配，换一条命令就不命中。现在对 Bash 选择「本会话 / 本项目」的「始终允许」会写入工具级规则（`resourceKey: "Bash:*"`），后续同作用域内低/中风险 Bash 命令自动放行（`permission_resolved` `auto: true` + `ruleId`）；**高风险命令（`rm -rf`/`sudo`/`curl|bash` 等）不会命中工具级规则，仍需逐次确认**。其他工具与「全局」作用域仍按精确资源匹配；规则可在「权限」面板查看与撤销。`match_rule` 仅在调用方传入请求风险时才启用工具级通配匹配；旧 `always_allow` 会话回退同样对高风险请求关闭。

## v1.90 更新（2026-12-19）

- **文件与改动面板**：头部「文件」打开 `MainSessionFilesPanel`：懒加载目录树、搜索、查看/编辑/保存（`expectedHash` 冲突检测、Ctrl/Cmd+S、未保存切换确认）、归档只读、受保护/二进制/大文件中文错误；「改动」tab 逐文件展示 patch 与 +/− 统计。
- **终端面板**：头部「终端」打开 `MainSessionTerminalPanel`：按会话工作区启动/attach 终端，长轮询增量输出、输入发送、停止二次确认、重连与复制；`orca.yaml` 的 `testCommand`/`runCommand` 作为一键命令按钮写入终端执行；归档只读。
- **工作区切换**：头部工作区下拉可在已有活跃会话之间跳转，或带入所选工作区进入创建面板。
- 对标与计划见 `docs/research/GITHUB_BENCHMARK_FILES_TERMINAL.md`；验证与门禁见 `docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md`。

## v1.94 更新（2026-12-22）

- **流式输出**：Claude 主会话进程带 `--include-partial-messages`；`agent_chat_host.py` 把 `stream_event` 的 `text_delta` 合并为 `assistant_delta` 事件（约 40 字/200ms 一批），前端 `SessionThread` 在「主 Agent · 生成中…」气泡中实时渲染，完整 `assistant_text` 到达后替换；`permission_request`/`tool_use`/`tool_result`/`turn_complete` 等边界会清空旧增量。
- **Worker 实时动态**：Claude Worker 命令模板改用 `--output-format stream-json --verbose`，`_worker_events` 解析工具/文本步骤；`session_workers.list_workers` 对运行中 Worker（`running/starting/queued`）解析日志填入 `toolCalls`/`outputTail`，Worker 条与详情抽屉实时显示最近工具调用。
- **权限审批**：Bash 的「始终允许（本会话/本项目）」写入工具级规则 `Bash:*`，后续低/中风险 Bash 命令自动放行，高风险命令仍逐次确认（见 `docs/AGENT_SESSION_API.md`）。
