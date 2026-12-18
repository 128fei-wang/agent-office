# 工作台内完成全部工作：像 Orca 一样的 Agent 原生工作台实现路径

> 日期：2026-12-18 · 基线：Agent Office 1.82.0
>
> 目标不是解决某一个人的使用方式，而是做成产品能力：**任何用户安装/打开 Agent Office 后，不打开 Claude 窗口、终端或其他聊天窗口，在工作台内完成全部工作**——配置 Agent、添加项目、和主 Agent 对话下任务、让 Agent 直接改代码/跑测试或派 Worker、审批、审阅、验收、合入、回滚、重启续接。
>
> 研究依据：`docs/ORCA_ANATOMY.md`（本机 Orca 1.4.310 `app.asar` + 公开仓库 `stablyai/orca`）、`docs/ORCA_ORCHESTRATION_GAP.md`、Agent Office 源码（`session_host.py`、`terminal.py`、`agent_sessions.py`、`local_agents.py`、`bridge.py` 及 `web/src/components/*`），以及本机只读 CLI 检查：Claude Code 2.1.352、Codex CLI 0.179.0。

---

## 1. 结论摘要

Orca 能做到"所有工作都在工作台完成"，依赖四件具体的事：

1. **Agent 会话由运行时自己启动并持有**（不是让用户去别处打开一个 Agent 窗口，再想办法把消息转进来）。
2. **用结构化双工协议直接驱动 Agent**：聊天、工具调用、流式输出、权限审批、中断、恢复都是运行时和 Agent 进程之间的原生协议；没有结构化协议的 Agent 才退回终端（PTY）承载。
3. **工作台是会话与工作对象的前端**：用户面对一个持久主会话；Run/Task/Worker/Gate/改动/终端/编辑器都是这个会话里可见、可操作的对象；模型、权限、账号、安装与登录也在工作台内完成。
4. **会话与进程活在后台 daemon 里**：应用或 bridge 重启/更新后能 warm-reattach 回到同一会话，不丢对话与工作。

Agent Office 已经具备其中约 60% 的底座（session_host 独立进程宿主、Agent 会话 resume、编排对象模型、Needs You/AcceptanceReview、worktree 隔离），但**当前产品主路径仍是"Run 中心"**：协调者是按轮起动的一次性 `print` 进程、默认只开放 Bash、用户消息靠拼 prompt 注入，且默认用户要先有本机 Agent CLI。要把"所有工作在工作台完成"做成所有用户可用的产品功能，需要补齐：

- **运行时**：双工持久 Agent 会话（Claude `stream-json` 双向、Codex app-server/resume 兜底、PTY 终端兜底），由独立 owner 进程持有，bridge 重启不丢；
- **主会话对象与数据模型**：一个（可多个）持久主会话，绑定工作区并拥有多个 Run/Task；
- **完整能力与权限**：主 Agent 默认可读/改/测代码（不只是调度器），也能派 Worker；权限审批卡、提问卡内联在工作台；
- **零终端首次使用（Onboarding）**：工作台内检测/安装/登录 Agent、配置 Provider/密钥、检查可用性、选择工作区——其他用户无需自己敲终端命令；
- **界面主路径**：默认首屏从"新建 Run 表单/任务板"转为"主会话对话 + 工作对象面板"；旧 Run/Worker 视图保留为会话里的能力；
- **保活与自更新**：主会话在 bridge/UI 更新重启后继续，会话内可以安全地"边做边改工作台"。

---

## 2. Orca 的实现路径（研究结果）

### 2.1 架构与进程模型

- Electron 主进程 + React 渲染进程 + 独立 daemon/terminal-host/process-host；Agent 进程与 PTY 由 daemon 持有，应用退出、崩溃或自动更新后下次启动 warm-reattach 到同一进程，恢复布局与滚动缓冲（`ORCA_ANATOMY.md` §3.2）。
- 桌面、手机、CLI、Bots 共用同一 runtime RPC/状态机，不是每个端各写一套（§2.1、§3.1）。
- 状态持久化：Run/Task/Dispatch/Message/Gate、workspace/layout、会话历史、账号/密钥 vault、缓存等；变更有回执语义。

### 2.2 "对话就是在用 Agent"的实现

- 依赖 `@anthropic-ai/claude-agent-sdk`、`node-pty` 等（§2.1）；对 Claude、Codex 等 20+ Agent 提供 **Structured Native Chat**：拥有结构化 transcript、工具调用、内联可视化、slash skills、subagent 视图、queued follow-ups；没有结构化实现的 Agent 自动退回 **terminal-backed Chat**（在终端进程上渲染 transcript）（§3.4）。
- Chat ↔ Terminal 可互通（Continue in terminal/chat、Resume、Fork、Plan mode、usage limit 自动继续）；权限支持 Manual/Auto/Yolo，模型/effort/账号/host vault 可切换；对话里有图片/附件/引用等（§3.4）。
- 权限提示、等待人工、完成/失败/阻塞都反映在会话状态上，并在同一个工作台 UI 里处理；只有需要人时才通过 Needs You 打断（§3.4、§4）。

### 2.3 会话与 Run 的关系

- **Run 绑定协调者的 chat/terminal 会话**；Run 本身不调度、不放置 Worker，只是命名空间 + 协调者收件箱（§3.5）。
- 一个协调者会话可以创建/切换多个 Run（`run-create` / `run-use`），旧 Run 的邮件与任务不丢（`ORCA_ORCHESTRATION_GAP.md` §1.1）。
- 协调者是完整 Agent：直接使用 CLI/skills（`check --wait`、`task-create`、`worker-start`、`gate-*`、`inbox` 等）驱动 Run；Worker 的完成/提问以邮件回到会话，由协调者继续处理。既能自己动手，也能拆给受监督 Worker。
- 结论：**"在工作台里"指的是"用户在会话语义里工作"**；Run/Task/Worker 是助手在这段会话里产生的对象，用户无需感知"我要先新建一个 Run 才能和 Agent 说话"。

### 2.4 其他用户如何零摩擦使用

- Orca 作为安装包内置运行时（Electron + Node + SDK）并自管 Agent 进程与账号/密钥（vault），安装后即可在应用内添加工作区、选择 Agent/模型/账号并开始对话；不要求用户先到外部窗口找 Agent。
- 我们应借鉴的是这个"产品闭环"：**Agent 运行时、安装/登录/认证、会话、审批、恢复都在应用内完成**；而不是把"需要用户自己准备 CLI/终端/另一个窗口"当默认前提。

---

## 3. Agent Office 的现状与差距（1.82.0 实证）

### 3.1 可直接复用的底座

| 已有资产 | 现状 | 可复用点 |
|---|---|---|
| `session_host.py`（4074 行，stdlib） | 独立 daemon（127.0.0.1 + Bearer token）管理进程；wrapper 独立进程组；日志/exit 证明；bridge SIGKILL 后 warm reattach；PTY owner 已支持双向输入（`terminal.py` `write()`） | 主会话进程宿主、保活、停止证明、事件日志；新增"结构化双工 owner"可沿用相同模式 |
| `agent_sessions.py` | 已能从 Claude `stream-json --verbose` / Codex `--json` 提取 `session_id`，并用 `--resume` / `codex exec resume` 续接（目前只用于"每轮 print"的协调者） | 会话恢复、命令改写与安全白名单 |
| `local_agents.py` | 探测 Claude Code / Codex CLI、内置命令模板、provider/model/effort/permission 透传 | 扩展为工作台内 Agent 安装/认证/能力探测 |
| 编排核心（`orchestration.py`/`runner.py`/`code_workspace.py`） | Run/Task/Dispatch/Message/Gate、独立 worktree、重试/熔断、验收/自动合入 | 主 Agent 可直接使用同一套能力；Worker 仍走隔离 worktree + review/accept |
| 前端工作台 | `SessionStream`（协调者事件/消息/Markdown）、`Composer`（队列/立即/打断、草稿、回复上下文）、`WorkspaceSidebar`、`NeedsYouInbox`、`AcceptanceReview`、`Inspector`（文件/Changes/目标/检查点）、`WorkbenchModal`（编辑器/PTY）、`Timeline`/`Ecosystem`/`Workflows` | 组合成主会话主界面；大部分组件可直接复用或小改 |
| 浏览器安全边界 | loopback + browser-session token + 会话/派发 token 脱敏；`providers.json` 0600 | 主会话/审批接口必须沿用同等边界 |

### 3.2 目前与"所有工作在工作台"的差距

1. **协调者不是持久对话进程**：`_run_coordinator_turn` 每轮拼 `_coordinator_prompt`（Handoff + 本轮队列消息）→ `session_host` 跑一个 `claude -p` / `codex exec` 进程 → 轮次结束退出；下一轮 `--resume`。用户消息不是原生 user turn；没有双工 stdin；权限审批走不了 host 协议（当前用 `--permission-prompts none` 自动拒绝）。`bridge.py` 的 `_coordinator_state_text`/handoff 只是缓解上下文问题。
2. **协调者被裁剪为调度器**：`local_agents.py` 内置 Claude coordinator 是 `--restricted --tools "Bash" --allowedTools "Bash" --permission-mode acceptEdits --permission-prompts none`，提示词明确"不要自己改代码"；无法像完整 Claude Code 会话那样用 Read/Edit/Write/Glob/Grep、原生 skills、计划与自查。Codex coordinator 是 `exec --json` 一次性执行。
3. **产品对象以 Run 为中心**：新用户第一步是「新建运行」表单（目标/仓库/协调者/Worker/命令/并发/权限/测试命令/路径/高级路由），成功后面对的是任务板与"协调者执行过程"；对话是 Run 的附属。没有一个"打开就能聊、聊完直接产出工作"的主会话；旧的长期主协调者 Run（`run-3d267df5305c`，35 轮后 idle）是旧版遗留，不是当前入口。
4. **没有面向普通用户的 Agent 运行时准备流程**：工作台能列出本机检测到的 Agent，但默认前提是用户已自行安装/登录 Claude Code 或 Codex CLI（`local_agents._CANDIDATES` 在 `/usr/local/bin`、`~/.local/bin` 等路径探测）；`docs/AI_SETUP.md` 那套 provider 设置是旧 Mission Control 的入口，没有接成主会话的一等配置步骤。对没有这些 CLI 的用户，产品无法"开箱即用"。
5. **直接改代码的会话体验没有闭环**：没有"主 Agent 直接改工作区 → 本轮 diff/测试 → 查看/回滚/提交"的 UI 与权限卡；现有 diff/验收都围绕 codeRun（Worker worktree），主 Agent 自己的改动无处呈现（只能跳终端/外部窗口）。
6. **没有"一个主会话拥有多个 Run"与多会话/工作区切换**：现在是每 Run 一个协调者；Orca 的 `run-use` 多 Run 绑定与"会话历史/重开"在 UI 上未成为主路径。
7. **重启保活只覆盖"轮次中的协调者进程"**：主会话若按双工常驻进程实现，需要 owner 进程持有 stdin/stdout、事件日志持久化、bridge 重启/更新后重连与续发；现有 session_host 的正向输入只覆盖 PTY，不是 JSONL 控制通道。
8. **`bridge.py` 行数预算**：`scripts/check-lines.sh` 固定上限 21564 行，当前正好 21564；新会话控制面必须先落到独立模块（并拆走部分既有代码或采用薄挂载），否则无法接入。

### 3.3 技术可行性已验证（只读检查）

- **Claude Code 2.1.352**（`~/.local/bin/claude --help`）：
  - `-p/--print` + `--input-format stream-json`（明确标注 "realtime streaming input"）+ `--output-format stream-json` + `--verbose` + `--replay-user-messages`：支持在进程存活期间持续从 stdin 喂用户消息、从 stdout 读结构化事件与回执；
  - `--include-partial-messages`（流式增量）、`--include-hook-events`、`--forward-subagent-text`、`--permission-prompts host`（由宿主回答权限提示，对应 print 模式下的 host/SDK 协议）、`--permission-mode`（`acceptEdits`/`auto`/`bypassPermissions`/`manual`/`dontAsk`/`plan`）、`--append-system-prompt`、`--tools`、`--allowedTools`、`--model`、`--effort`、`--session-id`、`--resume`、`--autocompact`、`--max-budget-usd`、`--brief`（SendUserMessage 工具）等；
  - 另有 `--bg` 后台会话 + `claude attach/logs/stop`，可作为参考/兜底，但产品主路径应使用由我们 daemon 持有的流式进程，避免依赖 CLITUI 输出解析。
- **Codex CLI 0.179.0**：已有 `app-server`（experimental，JSON-RPC 双向常驻）、`exec --json`（JSONL 事件）、`resume`/`fork`；可实现 Codex 主会话适配（优先 app-server，失败/旧版本退回 `exec --json` + resume）。
- **我们现有底座**：`session_host` 的 wrapper/owner 模式、`terminal.py` 的双向 PTY、`agent_sessions.py` 的 id 解析与 resume、`orchestration.py` 的编排对象均已存在；不需要重写成 Electron/Node 架构即可实现同样产品行为。

---

## 4. 产品实现路径（模块级）

### 4.1 运行时：`agent_chat.py` + `agent_chat_host.py`（新模块）

**职责**：为每个主会话/工作区会话持有并驱动一个常驻 Agent 进程，支持双工消息、事件流、权限审批、中断、恢复；独立于 bridge 生命周期。

- **进程宿主**：每个会话一个 owner 进程（沿用 `session_host.py`/`terminal.py` 的独立进程组 + loopback 鉴权 + 0600 状态文件模式；不把长连接放在 bridge 内），或扩展 session_host 增加 "stream session" 类型：
  - 持有 Agent 子进程 stdin/stdout（不是只读日志）；
  - 把 stdout 逐行解析为事件追加到 `<state>/agent-sessions/<id>/events.jsonl`（0600、原子追加、带递增 `seq`、脱敏、大小上限/轮转）；
  - 暴露本机鉴权控制面：`send_user_message`、`interrupt`、`respond_permission`、`set_mode`、`stop`、`status`、`events?since=`；
  - 写 `session.json` 元数据（pid/pgid/启动时间/身份指纹、agentKind、agentSessionId、状态）；桥/daemon 重启后按 pid 身份 warm reattach；owner 崩溃后可由 resume 重建进程并保持同一会话 id（UI 不换会话）。
- **适配器接口（统一事件模型）**：
  - `start(spec) -> handle`：command、cwd、env、model、effort、permissionMode、systemPrompt/skill、sessionId 等；
  - `send(text/attachments)`、`respondPermission(requestId, decision)`、`interrupt()`、`close()`；
  - 输出统一事件：`session_started`、`user_message_ack`、`assistant_delta`、`assistant_message`、`tool_use`、`tool_result`、`permission_request`、`question`、`turn_complete`（含 usage/cost）、`error`、`session_id_changed`、`exited`。
- **适配器**：
  1. **Claude Chat（P0，真实）**：`claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --replay-user-messages --permission-mode <mapped> --permission-prompts host ...`；stdin 写 user message/control_response/interrupt 等 JSONL；stdout 解析 system/assistant/user/stream_event/result/control_request；启动后抓取 `session_id`；异常退出/进程丢失时用 `--resume <id>` + 同样双工参数恢复（保留会话历史）。
  2. **Codex Chat（P0/P1）**：优先 `codex app-server` 双向 JSON-RPC（thread/start、turn/start、item 事件、approval 请求、interrupt）；若版本不支持或启动失败，退回 `codex exec --json` + `resume` 的轮次模式（事件模型保持一致，UI 无感）。
  3. **Terminal fallback（P1）**：对没有结构化协议的自定义 Agent，用 `terminal.py` PTY 承载，输出经现有终端/transcript 视图呈现，权限提示在终端内处理；作为"任何 CLI Agent 都可用"的兜底。
- **能力探测与版本护栏**：启动前探测 CLI 版本与 flag 支持（`--help`/版本号），不支持的参数自动降级（例如无 `--include-partial-messages` 就去掉，无 `--input-format` 的旧版退回轮次 resume 或 PTY）；不静默忽略会导致权限失效的差异。
- **并发/状态机**：`idle → running → waiting_permission / waiting_user → running → idle`；单会话单写者、串行 turn；用户消息在 running 时按 queue/immediate/interrupt 处理（复用现有队列语义）；turn 超时/心跳/停滞提示；进程崩溃自动 resume 或给用户一键重试；stop 必须返回证明（沿用 session_host 规则）。
- **测试**：fake Claude/Codex CLI（脚本化 stdin/stdout JSONL：多轮对话、工具事件、权限请求、中断、崩溃、session_id 变化、大事件）做确定性单测/进程测试；再加一条真实 Claude CLI 临时仓库 smoke（不碰真实 state）。

### 4.2 Bridge 控制面与数据模型（新模块 + 薄路由）

- **模型**：
  - `AgentSession`：`id`、`workspaceId`、`title`、`agentKind`（claude/codex/...）、`agentSessionId`、`model`/`effort`、`permissionMode`、`status`、`createdAt`/`updatedAt`、`lastEventSeq`、`usage`、`boundRunIds[]`、`source`（workbench）；
  - 事件日志 `events.jsonl` + 现有 orchestration 消息/任务/验收对象；
  - 每个工作区可有一个默认主会话 + 历史会话列表；会话可绑定/创建多个 Run（`run-use` 语义复用现有 P3-2a）。
- **API（浏览器会话鉴权，示例）**：
  - `POST /agent-sessions`（workspaceId、agentKind、model、effort、permissionMode、title）→ 创建并启动；
  - `GET /agent-sessions?workspaceId=` / `GET /agent-sessions/<id>`；
  - `GET /agent-sessions/<id>/events?since=<seq>`（轮询/SSE，增量、脱敏）；
  - `POST /agent-sessions/<id>/messages` `{text, mode: queue|immediate|interrupt, requestId}`（幂等）；
  - `POST /agent-sessions/<id>/permissions/<requestId>` `{decision: allow|allow_always|deny, reason}`；
  - `POST /agent-sessions/<id>/interrupt`、`/stop`、`/resume`、`PATCH`（model/effort/permission/title）、`DELETE/archive`；
  - `GET /agent-sessions/<id>/diff`、`POST /agent-sessions/<id>/checkpoints` / `restore`（直接改动的审阅与回滚）；
  - 同时提供 Agent 侧工具环境：`AO_BRIDGE_URL`、`AO_AGENT_SESSION_ID`、`AO_AGENT_SESSION_TOKEN`、`AO_ORCH_CLI`（仅回环、仅本会话范围、日志脱敏），让主 Agent 可直接调用现有编排 API/`orchctl.py` 创建任务、派 Worker、建 Gate、验收、读 transcript。
- **System prompt / skill 注入**：在会话启动时追加"Agent Office 主 Agent 指南"：工作区/仓库纪律（先读 `CLAUDE.md`/`AGENTS.md`）、可直接修改/测试/提交、何时派 Worker（并行/隔离/可回滚）、如何用 orchctl 创建任务与验收、Gate/NeedsYou 用法、安全边界（不读用户密钥、不 push 除非确认、不删文件）。对不同 Agent 通过 append-system-prompt/AGENTS.md/临时 skill 目录注入（不污染用户仓库）。
- **权限桥**：Agent 适配器的 `permission_request`（如 Claude `can_use_tool` / Codex approval）写入事件流并置会话状态 `waiting_permission`；用户在工作台审批卡点击后发 `control_response`（allow / allow_always / deny + 原因）；超时/断线保留请求可重新回答；审批记录进审计（脱敏）。默认权限档建议 `auto-edits`（Read/Edit 自动、危险命令/越界/push 需确认），可切 `supervised`/`plan`。
- **`bridge.py` 行数**：路由尽量放入新模块并以最少行挂载；如确需超出预算，先拆出 bridge 的一部分（对应 U13），不直接上调门禁。

### 4.3 主 Agent 能力与工作模型

- **完整工具**：Claude 主会话默认 `Bash,Read,Edit,Write,Glob,Grep`（可加 WebFetch 等按设置），非 `--restricted` 的仅 Bash 模式；Codex 主会话 `workspace-write` + loopback network（能调用本地 bridge）。所有工具调用都通过结构化事件在工作台展示。
- **直接工作 + 派 Worker 统一**：
  - 小/串行任务：主 Agent 直接在工作区 cwd 修改并运行测试，按 turn 生成 diff/测试证据，工作台 Inspector 可查看与回滚；提交/推送遵守分支与确认规则。
  - 大/并行/高风险任务：主 Agent 通过 `orchctl.py`/API 创建 Task、派隔离 worktree 的 Claude/Codex Worker（复用现有 runner/code_workspace/验收链路）；Worker 的完成/失败/提问进入同一会话与 Needs You。
  - 保留 Agent Office 的 review/accept 门禁（Worker 结果不会绕过验收直接进 base）；直接修改先生成 diff/检查点，用户确认后再提交或合入当前分支。
- **提问与决策**：主 Agent 需要用户回答时，优先直接产出可内联回答的问题卡（复用 Gate/NeedsYou/NextActionCenter）；回复作为下一轮 user message 进入同一 Claude/Codex 会话，不再开新 Run 或新窗口。
- **上下文与恢复**：依赖 Agent 自身会话按 `session_id` 持久化与原生压缩；工作台显示"上下文已压缩/会话已恢复"等状态；bridge/daemon 重启后由 owner 重连续流；进程死掉后 `resume` 同一 `session_id` 并在时间线标注"已续接"。

### 4.4 工作台 UI（默认主路径）

- **首屏 = 主会话**：
  - 顶部：工作区选择、会话标题、Agent/模型/Effort/权限选择（可改，影响下一轮或立即重启进程）、连接/运行状态、任务/Worker 入口；
  - 中间：会话流——用户消息、主 Agent 流式回复（Markdown）、工具调用卡（Bash 命令/编辑文件/搜索，折叠/展开结果）、权限审批卡（允许/始终允许/拒绝+理由）、提问卡、turn 完成/用量、错误与重试；
  - 底部：Composer（发送/排队/立即/打断，草稿、附件/引用、/命令如 `/plan` `/compact` 可选）；运行中可继续输入排队；审批卡出现时快捷键可达；
  - 右侧：Inspector（对主会话工作区的文件树/Diff/检查点/目标）；390px 收起为抽屉。
- **会话侧栏**：按工作区分组的主会话/历史会话（新建会话、重命名、归档、搜索）；会话内"任务与 Worker"面板复用现有任务板/验收/时间线入口；旧 `NewRunModal` 变成主会话内的「新建任务 / 派 Worker」与高级设置，不再作为进入应用的唯一大门。
- **首次使用引导（Onboarding）**：空状态三张卡：
  1. **添加工作区**：选择/打开本地 Git 仓库或文件夹（复用现有 workspace 创建）；
  2. **准备 Agent**：列出检测到的 Claude Code / Codex（路径、版本、就绪状态）；未安装则提供工作台内"安装/重试"（后台执行官方安装到用户目录，显示进度/错误与手动命令兜底）；未登录/未配置 Provider 则内嵌登录或 API Key 表单（写入 0600 `providers.json`、测试连接、绝不回显密钥）；多 Agent 时默认选最就绪的一个；
  3. **开始工作**：示例提示（修复问题/加功能/补测试/调研，沿用现有模板文案）点击即发送到主会话；下方可选模型/权限，默认值合理可不管。
  - 工作台内可随时打开"设置 → Agent 与模型"修改；旧 Mission Control 的 AI setup 合并进这套工作台设置。
- **旧功能保留**：Run 列表/任务板、AcceptanceReview、Timeline、Workflows、Ecosystem、多仓、远程主机、PR 看护继续存在，但从"入口前置"变成主会话内/侧栏的可达工具；`WorkspaceNav` 四项不变（运行 = 主会话，其余三项保留）。
- **错误/空态/降级**：Agent 未安装/未登录/密钥失效/模型限流/进程崩溃/离线均有中文说明与下一步按钮（重试、切换模型/Agent、登录、查看诊断）；不把原始堆栈或密钥暴露给页面。

### 4.5 面向其他用户的 Agent 运行时准备（产品关键）

这是"其他用户也能在工作台完成所有工作"的前提，必须当成正式功能：

- **检测**：扩展现有 `local_agents.detect()`：返回每个 Agent 的安装路径、版本、是否已认证（Claude `claude auth`/登录态探测或最小请求；Codex 类似）、可用模型/权限能力、缺失原因；在 `/health` 与设置页暴露。
- **安装**：P0 提供工作台内一键安装（后台运行官方安装方式到 `~/.local` 或应用数据目录，支持取消/重试/进度/错误日志脱敏；不要求用户开终端）；P1 评估随应用打包固定版本 Agent 运行时（例如把 Node + Claude Agent SDK / Codex 二进制或官方 CLI 打包进 `AgentOffice.app`），做到真正"装好应用就能用"，同时保留系统 CLI 检测作为高级选项。
- **认证/Provider**：工作台内完成：
  - Claude 订阅/账号登录：优先官方 CLI 登录流程（可拉起浏览器 OAuth/验证码，或在工作台 PTY 中完成交互并通过既有 PTY 视图展示，不要求用户离开应用；若官方支持纯 API key/兼容网关则直接表单）；
  - API Key / 多 Provider：把 `AI_SETUP.md` 的能力接到主会话设置（Anthropic、OpenAI、DeepSeek、NVIDIA、Gemini、Ollama 等，按 Agent 能力映射环境变量/模型别名），测试连接后写 0600 `providers.json`；页面只显示已配置掩码；
  - 默认策略：只配好一个可用组合时自动选用；失败时给可操作中文提示，不阻塞进入工作台。
- **无任何外部窗口/终端**：所有步骤都能由浏览器内的按钮/表单/审批卡完成；唯一允许的外部动作是用户点击 OAuth 登录打开的浏览器页面（若 CLI 只支持该方式）或官方安装弹窗——产品文档与走查以此为标准。

### 4.6 工作区改动与安全审阅（主 Agent 直接修改）

- 主会话在工作区 cwd 运行；每轮开始/结束记录 git 状态或 checkpoint（引用文件快照/提交，只读记录，不篡改用户分支）；运行后提供本轮 diff（含未跟踪文件摘要）、测试输出、可"恢复到此轮之前"（需用户确认，且仅在没有并发会话冲突时）。
- Inspector / 审阅区新增"主会话改动"视图，复用 `DiffViewer`/评论组件；提交（commit）与推送（push）需要明确确认（push 沿用确认弹窗）；主 Agent 默认不自动 push/merge。
- 权限模式映射与审批：`supervised`（读自动、写/命令逐次确认）、`auto-edits`（编辑自动，危险命令/网络/push 确认，推荐默认）、`auto`/`full` 需明确提示风险；每个审批都写审计。
- 派出的 Worker 继续隔离 worktree + review gate + accept；主 Agent 直接修改与 Worker 交付都在同一会话时间线/任务面板可见。

### 4.7 保活、自更新与"边做边改工作台"

- **会话不随 bridge 退出**：owner 进程独立持有 Agent 子进程；bridge 重启后通过 owner 端点重新订阅事件（`since=lastSeq`），UI 自动重连；session_host daemon 与 owner 的清理/恢复沿用现有证明机制。
- **部署自更新**：构建 `web/dist` 到临时目录再原子替换；同步安装副本；重启 bridge/serve 前检查活跃 Worker 与会话状态：空闲会话无感保活，运行中 turn 由 owner 保持并在新 bridge 重连后继续；先写一条会话内系统提示/记录；保留上一版二进制与 dist 的回滚脚本。
- **验收测试**：在临时 state + fake Agent 下做真实浏览器 E2E——主会话运行中断开/重启 bridge、重启 serve、替换 dist，会话流续接、消息不丢、无重复；真实 CLI smoke 验证 resume。
- 这条链路使主 Agent 可以在工作台内修改 Agent Office 仓库、跑测试、过门禁、部署更新，而用户始终停在同一个工作台会话里。

---

## 5. 分阶段实施计划

### P0 — 主会话 MVP（先让"其他用户"能在工作台把活干完）

| 工作包 | 内容 | 交付/验收 |
|---|---|---|
| **P0-1 双工会话运行时** | `agent_chat.py`（适配器接口 + 事件模型 + Claude 流式双工适配器 + Codex `exec --json`/resume 适配器）+ `agent_chat_host.py`（owner 进程、JSONL 事件、鉴权控制面、重启 reattach、resume、停止证明）+ fake CLI 测试 | 单元/进程测试：多轮对话、工具事件、权限请求/应答、中断、崩溃 resume、事件游标不丢不重；真实 Claude 临时仓库 smoke 完成多轮修改与测试 |
| **P0-2 主会话 API 与编排接入** | `/agent-sessions*` 路由（新模块，bridge 薄挂载）；Agent 环境变量 + 主 Agent skill/prompt（直接修改 + `orchctl` 任务/Worker/Gate）；权限请求→NeedsYou 流程；session↔Run 多对多绑定 | 真实 bridge 集成测试：消息收发、权限审批、中断、创建任务并派假 Worker 完成、验收合入；bridge 重启续接 |
| **P0-3 工作台主会话 UI** | 默认首屏 `MainSessionView`（会话流、流式文本、工具卡、权限/提问卡、Composer 队列/打断、状态/用量）；侧栏会话/工作区/历史；Inspector 主会话改动 diff/检查点；任务与 Worker 面板入口；旧 Run/NewRunModal 兼容降级为会话内动作 | 组件测试 + mock E2E + 真实浏览器 E2E：从主会话完成一次真实修改→diff→回滚/提交；390px 无溢出、键盘可达、控制台无错 |
| **P0-4 Onboarding 与 Agent 设置** | 工作区空态引导；Agent 检测/版本/认证状态；工作台内安装/重试（后台执行 + 进度/错误）；登录/API Key/Provider 表单复用并接主会话；模型/Effort/权限默认与切换 | 空 state 浏览器 E2E（fake Agent 可重复）；真实安装版走查（至少一条真实 Claude 登录/配置路径）；敏感信息不回显、文件 0600 |
| **P0-5 保活/自更新与全量验证** | owner/bridge 重启与 dist 原子替换；E2E 重启续接；文档/CHANGELOG/门禁；`check-web.sh`、Python 全量、release-gate 3/3、部署只读走查；真实 CLI smoke 作为发布证据 | 所有门禁通过；"另一个用户"视角验收清单（见 §6）在工作台内全部完成，无外部 Claude 窗口/终端参与 |

### P1 — 对齐 Orca 的生产力与多会话

- 多工作区/多会话侧栏、会话历史/重开/改名/归档/删除；一个主会话绑定多个 Run/Task 并在 UI 切换；会话内任务板/时间线/验收整合。
- Codex `app-server` 结构化适配（替代 fallback）、终端兜底适配器（任意 CLI Agent）；模型/Agent 中途切换与 handoff；usage/限流自动继续；上下文压缩提示与长会话管理。
- 主会话改动检查点/回退全覆盖；`/plan` 等计划模式（按 Agent 能力）；PR/分支操作与 push 确认；通知覆盖主会话等待/审批。
- Agent 安装/认证体验完善：可用时打包/托管固定运行时，真正做到新机器零外部依赖；`LocalAgents` 能力探测与错误诊断面板。
- External clients 可选：MCP/HTTP attach（供偏好外部 CLI/IDE 的高级用户或远程客户端），不作为默认路径；移动只读审批。

### P2 — 深化与差异化

- 内联编辑器/终端/浏览器预览/多仓 diff 审阅；子 Agent/Worker 树与可视化；plan/fork/checkpoint；跨 Agent 交接与长期记忆；用量/成本面板；桌面打包与自动更新；多语言/可访问性/性能预算。

**非目标（不在本轮）**：Electron/Node 架构重写、云端多租户、20+ Agent 全量适配、Slack/Linear/GitHub bots、移动 E2EE、插件市场；不放弃本地优先、Python 标准库后端、worktree 隔离与 review/accept 门禁。

---

## 6. "另一个用户"验收清单（产品级）

在一个干净的临时 `HOME`/`BRIDGE_STATE_DIR`、无任何已有 Claude 会话/窗口的环境中，仅用浏览器打开 Agent Office：

1. 首屏工作台显示 Onboarding：添加本地测试仓库 → 检测 Agent（fake CLI 确定性 E2E；真实 Claude CLI 另做发布冒烟）→ 完成认证/Provider 配置 → 选择模型/权限 → 无需查看终端输出即可开始。
2. 在主会话输入一句任务（例如"在 README 顶部加一行并跑测试"）：主 Agent 在同一线程流式回复、调用工具修改文件、执行测试并汇报结果；工作台展示本轮 diff 与测试输出；可回滚/确认提交。
3. 在权限为需确认模式下触发写文件/运行命令：对话内出现审批卡，点击允许/拒绝后 Agent 继续/停止，结果写审计；全程不弹终端提示。
4. 让主 Agent 拆两个并行任务并派 Worker：同一会话/任务面板显示 Worker 进度、完成后进入验收；用户在工作台验收（合入/未合入原因）、失败可重试；不离开工作台。
5. 主会话运行中重启/升级 bridge 与 serve（模拟部署更新）：页面恢复后会话流不丢、不重复、能继续发消息；Agent 进程由 owner 托管未丢失。
6. 390px 宽度完成"发消息 → 看流 → 审批 → 验收"；刷新页面后历史会话可重新打开；真实 state 中不外泄密钥。
7. 全程没有打开 Claude 窗口、终端或其他聊天应用（OAuth 浏览器登录除外）。

---

## 7. 关键设计决策与风险

| 决策/风险 | 建议 |
|---|---|
| 其他用户没有 Claude Code/Codex CLI | P0 在工作台内完成检测+一键安装+登录/Provider 配置（后台执行、进度、重试）；P1 随应用打包/托管固定运行时，彻底去掉外部安装前提；同时保留系统 CLI 检测作为高级选项 |
| 账号与 Provider 密钥 | 只写 0600 `providers.json` 或环境变量，页面/日志/事件流脱敏；沿用现有 `AI_SETUP` provider 映射并按 Agent 能力选择；测试连接后再保存，失败不覆盖旧配置 |
| 双工协议稳定性 | Claude/Codex CLI 版本可能变：启动时版本+flag 能力探测、适配器降级（流式→轮次 resume→PTY），CI 固定 fake CLI 协议 fixture + 真实 CLI smoke；记录已验证版本下限 |
| 权限与安全边界 | 默认 `auto-edits`（危险操作/网络/push 确认），`supervised` 逐次确认；`--permission-prompts host` 的请求必须由用户/明确规则应答，不做静默放行；loopback + token、绝不暴露 provider 密钥，Agent 环境 token 只限本会话 |
| 直接改工作区可能弄脏用户仓库 | 每轮 diff/checkpoint 可回滚；不自动 commit/push；重启会话/并发会话时加锁与冲突提示；worker 派发仍用隔离 worktree 与验收门禁 |
| 上下文/长会话 | 优先用 Agent 原生会话与 autocompact；记录 session_id 与 resume 状态；事件日志有界轮转（复用 retention.py）；Handoff 只作恢复补充，不再每轮重建全量 prompt |
| `bridge.py` 行数预算 | 新控制面全部进新模块，bridge 仅薄挂载；若需要先拆出 bridge 一块（U13）腾预算，不改门禁数字 |
| 兼容旧 Run/协调者模式 | 旧 Run、任务板、验收、时间线、Workflows、Ecosystem 全部保留并可继续使用；新用户默认进入主会话；旧每轮协调者作为兼容路径，不破坏已有测试/E2E |
| 测试不能依赖我的本机环境 | 自动化测试用临时 state/临时 HOME/临时仓库/假 CLI；真实 CLI 只做受控 smoke；验收按 §6 从"另一个用户"视角走一遍 |

---

## 8. 与上一版策略的修正

上一版提到的"External Attach 把当前 Claude 窗口接进来"只是解决**我个人**当前会话衔接的过渡手段，不是产品答案。**产品答案是内置的持久主会话成为每个用户的默认工作方式**：运行时持有完整 Agent 会话，工作台自带安装/登录/模型/权限/审批/改动/恢复闭环；外部 attach 最多是 P1 之后给高级用户的额外客户端入口，不能作为"在工作台完成所有工作"的前提。
