# Orca 产品解剖（底层 / 架构 / 功能 / 核心技术）

> 研究日期：2026-12-16
> 研究对象：本机安装的 **Orca 1.4.310**（`/Applications/Orca.app`，`com.stablyai.orca`，Electron 应用）与公开源码仓库 **`stablyai/orca`**（MIT，克隆 HEAD `dc353579e1f1aba3c323d40ed77cbf8eec4f28b9`，`package.json` 版本 1.4.214；公开仓库与本机编译包存在版本差，本解剖以本机 1.4.310 的 `app.asar` 校验产品面、以公开仓库校验源码结构）。
>
> 证据来源：
> 1. `/Applications/Orca.app/Contents/Resources/app.asar`：`package.json`、`out/` 目录结构（7,469 个文件、171.2 MB 编译产物）、`out/cli/specs/*`、`out/cli/orchestration/*`、`out/shared/*`。
> 2. 公开仓库 `stablyai/orca`：`README.md`、`AGENTS.md`、`package.json`、`skills/orchestration/SKILL.md`、`docs/site/content/docs/**`、`src/main|renderer|shared|cli|preload` 目录清单。
> 3. 本机 `~/Library/Application Support/orca` 仅用于确认本地运行时存在（不读取/不导出任何用户数据与密钥）。

---

## 1. 一句话定位

**Orca 是面向“并行 Agent 开发”的开源桌面 IDE / 运行时**：把 Claude Code、Codex 等本机或远程 CLI Agent 放进隔离 worktree、分屏面板和受监督编排系统里；用户在桌面、手机或 Slack/Linear/GitHub 发一句话，Agent 就能拆任务、并行工作、在需要人时通知你，并带着 diff/测试/PR 回来。

它的核心不是“聊天壳”，而是一个 **本地优先的 Agent 运行时 + 工作区操作系统 + 多端控制面**：
- 本机是完整运行时（仓库、worktree、终端/PTY、进程、Agent 会话、编辑器、浏览器、审批、凭据、编排数据库）。
- 远程服务器 / SSH / 配对主机只是把“运行时”放到另一台机器，桌面/手机/CLI 都是客户端。
- CLI、MCP、Skills、Bots、Automations、Mobile 都是同一运行时的不同入口。

---

## 2. 技术栈与工程规模

### 2.1 技术栈（有代码/元数据证据）

| 层 | 技术 | 证据 |
|---|---|---|
| 桌面壳 | **Electron**（主进程 / preload / 多渲染进程）+ 自动更新（Squirrel）+ 菜单栏应用 + 原生 helper | `app-update.yml`、`Contents/Frameworks/Electron Framework.framework`、`Contents/Resources/Orca Menu Bar.app`、`Contents/MacOS/*` 原生二进制 |
| 前端 | **React + TypeScript + Vite / electron-vite**；UI 基于 shadcn 风格 primitives + 设计令牌 | `electron.vite.config.ts`、repo `AGENTS.md`（Design System、`components/ui`）、`reactDoctor` 配置、`config/scripts/development/launch/run-electron-vite-dev.mjs` |
| 状态 | 自定义细粒度 React store hooks（`useAppStoreKey` / `useAppStoreEntry` / `useAppStoreFields` + `appStoreActions`），不是简单全量重渲染 | repo `AGENTS.md`「Renderer store」、`src/renderer/src/store/use-app-store-keys`、`create-chunked-store.ts` |
| 运行时 | **Node.js 24**；主进程、后台守护进程（daemon/`orcad`）、终端宿主（`orca-terminal-host`）、sidecar/process-host | `package.json` engines、`src/main/daemon`、`src/main/orcad`、`src/main/terminal`、`src/packages/process-host`、`out/*/package.json` |
| 包管理/构建 | **pnpm 12.18.0**；`pnpm dev / build / test / tc / lint`；electron-builder 打包 macOS/Windows/Linux；Bun AOT 为部分 CLI/runtime 产物 | repo `package.json` scripts / `packageManager`、`src/main/daemon` 构建脚本 |
| 原生能力 | 20+ 原生模块（macOS computer-use、terminal host、sidecar、socket owner、Windows security/registry/notifications/cli launcher、Wayland clipboard、Linux launcher badge 等）；C/C++/Rust/Objective-C 混合 | `native/*` 目录（`computer-use-macos`、`orca-terminal-host`、`orca-sidecar`、`windows-security`、`journal-file-lock` 等） |
| 关键依赖 | `@anthropic-ai/claude-agent-sdk`、`node-pty`、`@parcel/watcher`、`ssh2`、`ws`、`tweetnacl`、`zod`、`i18next`、`yaml`/`smol-toml`/`jsonc-parser` | 本机 `app.asar/package.json` |
| 编辑器/终端/预览 | Monaco 编辑器、tree-sitter WASM（TS/TSX/Bash/Rust/C/C++/C#/Ruby 等）、xterm、PDF worker、图片/视频/字体 | `out/renderer/assets/use-monaco-theme-*`、`tree-sitter-*.wasm`、`pdf.worker.min-*`、`src/main/pty` |
| 测试/质量 | **Vitest** 单测、**Playwright** E2E（含 golden journeys）、组件 fixture 截图（`fixtures:shot`）、oxlint / oxfmt / ast-grep / react-doctor、几十项 ratchet 门禁（行数预算、进程边界、import 边界、状态读取、flaky 模式等） | repo `package.json` scripts、`config/scripts/**`、`AGENTS.md`、`docs/agents-md-refs/test-antipatterns.md` |
| 通信 | 强类型 RPC 契约（request/response/transport/capabilities）+ WebSocket/本地 IPC；移动端 E2EE v2；远程认证通道（直连/relay） | `src/shared/rpc-contract`（204 文件）、`src/main/runtime/rpc`（846 个 method 模块）、`src/shared/remote-runtime`（408 文件，含 `e2ee/`、`control/`） |

### 2.2 代码体量（公开仓库 `git ls-tree -r` 文件计数）

| 区域 | 文件数 | 说明 |
|---|---:|---|
| `src/main` | 18,491 | 主进程、runtime、daemon、IPC/RPC、Agent 适配、编排、PTY、SSH、Git、Browser、插件、Bots、持久化等 |
| `src/renderer` | 15,263 | React UI：组件 11,225（native-chat 1,408；settings 1,141；bots 1,005；sidebar 957；terminal-pane 931；editor 842；right-sidebar 829；browser-pane 519…）、lib 1,465、store 1,121、runtime 788、hooks 209 |
| `src/shared` | 5,624 | 跨进程共享契约：agent-session 466、remote-runtime 408、native-chat 327、bots 295、terminal 240、plugins 226、rpc-contract 204、orchestration 62、automations 60、ai-vault 56 等 |
| `src/cli` | 801 | `orca` CLI：69 组命令规格、orchestration 44 文件（worker-start/read/stop/release、mailbox、gates、recovery）、runtime 连接/配对、skills 指南分发 |
| `src/preload` | 283 | 安全桥接层 |
| 合计 | ≈40k TS/TSX 文件 | 另有 `native/`、`config/scripts`、`tests/e2e`、`docs/site`、`mobile/`、`cloud/` 等 |

结论：Orca 不是“一个 Agent 包装器”，而是接近小型 IDE 厂商规模的工程体系；它的体验优势主要来自 **运行时架构、统一会话/工作区模型、极多入口共享一套状态和强工程门禁**。

---

## 3. 系统架构

### 3.1 总体分层

```mermaid
flowchart TB
  subgraph Clients["入口 / 客户端"]
    D[Electron Desktop\nReact + TS Renderer]
    W[Web client / Mobile Web\n同一套 runtime RPC]
    M[Orca Mobile App\niOS / Android + E2EE]
    C[orca CLI\n69 组命令 + skills guides]
    B[Bots / Connectors\nSlack · Linear · GitHub · Webhook]
  end

  subgraph Runtime["Orca Runtime（本机或远程服务器 / 云端 VM）"]
    RPC[RPC Contract + Auth/Capabilities\nlocal IPC / WS / relay / E2EE]
    MAIN[Main Runtime\norchestration · workspaces · agent-session\nbrowser · git · github/linear · bots · automations]
    DAEMON[背景守护进程 / orcad\nPTY + 进程宿主 + 会话持久化]
    DB[(持久化：Run/Task/Dispatch/Message DB\nworkspace/layout/secrets/accounts)]
    HOST[Execution Host Adapters\n本地 · SSH · paired server · 云 VM]
  end

  subgraph Exec["执行环境"]
    WT[Worktrees / Multi-repo Task Folders / Folder Workspaces]
    PTY[PTY / Terminal / Agent CLI 进程]
    NATIVE[Native helpers\nterminal-host · sidecar · computer-use · browser]
    AGENTS[Claude Code · Codex · 20+ CLI Agents]
  end

  D --> RPC
  W --> RPC
  M --> RPC
  C --> RPC
  B --> RPC
  RPC --> MAIN
  MAIN --> DB
  MAIN --> DAEMON
  MAIN --> HOST
  HOST --> WT
  DAEMON --> PTY
  HOST --> NATIVE
  PTY --> AGENTS
  AGENTS --> WT
```

### 3.2 进程与持久化模型

1. **Electron 主进程**：应用生命周期、窗口、菜单栏、自动更新、运行时装配；不直接承载 Agent 工作。
2. **Render 进程**：React UI，按工作区/面板分组件；通过强类型 RPC 调用主进程；开发/测试用隐藏 renderer + CDP 截图，禁止抢焦点。
3. **Preload**：受控 IPC 桥，隔离 renderer 与 Node 能力。
4. **本地 daemon / `orcad` / process-host**：
   - **真正拥有 PTY、Agent CLI 进程、终端 scrollback、会话恢复** 的独立后台进程。
   - 用户 Cmd-Q、应用崩溃、自动更新重启时，Agent 继续运行；下次启动 warm-reattach 到同一进程并恢复 tabs/panes/splits/scrollback/焦点；`Quit Completely` 才会终止全部会话。
   - 宿主重启只会丢失进程，但布局与最后持久化的 scrollback 仍可恢复。
5. **远端 / SSH / paired server**：同一个 runtime 可以跑在另一台机器（`orca serve` 或桌面应用共享）；桌面/手机/CLI 都是客户端；服务器保存仓库、worktree、终端、Agent 会话、provider 账户。网络路径推荐 Tailscale/LAN，通道认证；移动端 E2EE v2。
6. **持久化**：运行时 DB（Run/Task/Dispatch/Message/Gate、removed work、pagination）、workspace/layout、会话历史、账号/ai-vault、Github/Linear 缓存、automations/workflows 状态等；所有变更走可恢复的 mutation/receipt 语义。
7. **能力协商**：RPC 方法带 caller 身份与 capability 校验；远端/旧版本以 capability/compat envelope 协商，避免“客户端以为能做但服务端不支持”。

### 3.3 工作区模型（Workspace / Worktree / Multi-repo）

- **Workspace = 隔离工作环境**：一个 Git worktree、一个 Multi-repo Task Folder，或一个 plain Folder workspace。
- **Worktree**：每个 worktree 有独立分支、base branch、起始选择器（Start-from picker）、emoji 命名、创建后台化；支持 `--base-branch`、新建/复用/子 worktree/附着现有 worktree。
- **Multi-repo Project / Task Folder**：父目录含多个嵌套 Git 仓库时，创建 Task Folder 并为每个选中仓库生成**同分支**的 worktree；非 Git 成员用链接；Agent/终端在 task root 启动，可跨仓读写；右侧 Source Control 统一 diff/勾选/批量 commit、PR rollup、per-member remote/base branch、per-project MCP/secrets/env。
- **项目初始化与保留**：`orca.yaml`（repo root）定义 setup/生命周期；`.worktreeinclude` 复制被 gitignore 的共享文件/目录；setup 只在创建时按策略执行；`Resource Manager` + 自动清理 + preserved branches 保证清 worktree 不丢未合并提交。
- **Folder workspaces**：不假设一切是 Git；支持普通文件夹、共享目录/链接、只读概览。

### 3.4 Agent Session 与 Native Chat

- **Agent Session 定义**：一个 CLI Agent 进程在一个终端/一个 worktree 中；Orca 追踪其生命周期与状态：
  - 工作（spinner）、等待你（琥珀 `?` / Needs You，权限或问题）、完成（绿）、阻塞/失败（红）、空闲（灰）。
  - 状态来源：终端 OSC 标题序列 + Agent hooks（Claude/Codex 等发出的事件）。
- **Structured Native Chat**：Orca 直接与 20+ Agent 的会话协议/CLI 通信（Claude、Codex、Grok、OpenCode、Pi、Antigravity、Copilot、Cursor、Gemini CLI、DeepSeek Harness、Hermes 等），拥有结构化 transcript、工具调用、内联可视化、slash skills、subagent 视图、queued follow-ups；无结构化实现的 Agent 自动退回 **terminal-backed Chat**（在终端进程上渲染 transcript）。
- **Chat ↔ Terminal 互通**：`Continue in terminal` / `Continue in chat`、Resume in New Chat/Terminal；`Send to agent`/hand off to another agent；Fork from response、`/fork`、`/btw`/`/side` 旁路问题、Plan mode（`/plan`）；usage limit 自动继续。
- **Composer 与输入**：文件/图片拖拽与附件、`@` 引用文件/目录、右键 Add to chat、图片/视频标注（pins/boxes/notes）、引用回复、离线草稿保留、移动端同构。
- **模型/权限/账户**：每 Agent 的 Command/Arguments 保存；Chat/CLI 选择；Manual/Auto/Yolo 权限；模型/effort 选择（按 Agent 能力）；用量与多账户切换存储于 host 的 vault/secure storage；随 Agent 能力显示不可用状态而不是静默丢弃。

### 3.5 Orchestration（编排）对象模型

这是 Orca 最核心的差异化层：

| 对象 | 语义 |
|---|---|
| **Run** | 持久命名空间 + 协调者收件箱（inbox）。**本身不调度、不放置 worker**；绑定 coordinator 的 chat/terminal 会话。 |
| **Task** | 带 spec、依赖（DAG）与状态 `pending / ready / dispatched / completed / failed / blocked` 的工作项；支持 `--ready`、`--brief`、`task-update --note/--result`、parent、removed 历史。 |
| **Dispatch** | 一次在某个终端/主机上执行 Task 的尝试，是 `worker_done` 的生命周期权威；带 Dispatch ID、attempt/retry-of、worktree/终端/主机、权限/model/effort、keep-open、资源归属。 |
| **Message** | 持久化收件箱邮件：`status / dispatch / worker_done / escalation / question / heartbeat …`；优先级、thread/reply、未读、群发地址（`@all / @idle / @claude / @codex / @worktree:<id> / run:<id>`）；不是把文字打进终端，而是 Agent 通过 `check` 读邮件；消息被持久化与确认，大消息改为 `check` 提示。 |
| **Decision Gate** | 协调者拥有的阻塞决策：`gate-create/list/resolve`；首答生效（重复同答幂等，异答 `answer_conflict`）；阻塞任务验收/解锁。 |
| **Worker 合约** | worker 启动时注入 preamble：完成后恰好一次 `worker_done`（`succeeded/failed` + `--body` + `--files-modified` + taskId/dispatchId），提问用 `ask`（可 `--wait`）后结束本轮等待邮件回答；不依赖本地 TUI 提示。 |
| **Placement** | `--worktree current / new-child / new-top-level / 已有 worktree` + `--on <host>` / `--environment` / `--repo`；远端配对服务器中继；协调者只记录 placement，worker 启动/重试复用或新建 worktree。 |
| **Worker 生命周期** | `worker-start / worker-show / worker-read / worker-stop / worker-release / worker-keep-open / worker-abandon / retry-of`；三态 settled / ended / destroyed；`stop_unknown` 绝不谎报停止；`release_pending` / `release_unknown` 有明确恢复动作；`deny`/`approve` 处理权限提示上浮；helper 级联停止（默认嵌套深度 4）；worker 自动关闭（不改变 Task 结果）。 |
| **监督循环** | 协调者启动 worker 后结束本轮；worker 完成/提问/退出（未回报则失败并退回 ready 或熔断）/邮件到达时唤醒协调者；`check` 取未被消费的最旧邮件，支持 `--peek/--all`、长等待心跳、`--retry-request`/`request-show` 幂等恢复。 |
| **失败与恢复** | 连续启动失败熔断 `circuit_broken`，自报失败不计数；结构化失败码、failedStage、残留资源、恢复命令；所有变异可幂等重放；Orchestration 状态存于 runtime DB，支持 removed/历史/翻页。 |
| **Federation** | 远程/配对服务器 worker 与本地同一套对象模型；worker 放置、邮件、dispatch ID 寻址跨主机；远端 owned worker 可被 `send` 复用/续跑。 |

### 3.6 Git / Review / Source Control

- 右侧 Source Control 统一多仓 diff、文件级勾选、批量 commit、commit message 草稿、PR 创建与 rollup badge（各仓 CI 状态）。
- 行级/行范围审阅评论 → 发送给对应 Agent（回到 Worker/协调者并带投递/回复回执）；PR 评论/失败检查也可回流 Agent 修复。
- GitHub/Linear/Jira 原生任务列表：看到的 issue 可直接开 workspace/让 Agent 做；PR 看护/CI/评论/冲突唤醒对应 Agent。
- 维护 worktree 资源：清理前检查未提交/未推送改动、preserved branches、checkpoint/回溯基础。

### 3.7 自动化、Bots、Skills、插件、MCP

- **Automations**：定时/Webhook/PR/CI 触发 prompt/工作流（夜间依赖升级、周度 triage、flaky test 扫描等）；运行记录可审计。
- **Bots**：Slack/Linear/GitHub 等入口的常驻 bot；可分配任务、开 worktree、跑自己的 Claude/Codex；`SOUL.md` / `MEMORY.md` 可审阅的 Markdown 记忆；触发条件包括 PR 打开、检查失败、webhook、定时；输出可到 tested PR；Needs you 才打断人。
- **Skills**：随程序分发的版本匹配指南（`orca skills get <skill>`）；`orca-cli`、`orchestration`、`orca-computer-use`、Jira/Linear、插件作者等；Agent 自己通过 CLI 发现/加载，不靠模型记忆过时文档。
- **Plugins**：主题、编辑器、语言、面板；插件 marketplace / 本地开发 watch；声明式插件工具 `.workflow-tools`。
- **MCP servers**：全局/项目级/继承/覆盖；项目 secrets/env 注入终端、Agent 与 hook。
- **Browser / Design Mode / Computer Use / Emulator**：内嵌浏览器面板，Design Mode 点击页面元素复制 HTML/styles/selector 到 Agent 输入框；原生 Computer Use 看/操作桌面应用与外部浏览器；移动模拟器与 Agent 并排。

### 3.8 UI 信息架构（桌面）

- 顶栏：窗口/工作区/项目导航、全局搜索、命令面板/Quick Open（一跳跨仓库/主机/标签）、通知/Needs You、账户/用量。
- 左侧栏：Projects / Multi-repo groups / Workspaces（worktree 卡片带状态点、emoji 名、搜索/筛选）、Agents/会话入口；支持 folder groups、归档。
- 主区：**可任意切分的 Tabs/Panes/Splits**（Agent Chat、Terminal、Editor、Diff/Review、Browser、Task Page、PR 页、文件预览、图片/PDF/Markdown 查看器）；布局持久化/恢复；拖拽分屏。
- 右侧栏：Source Control / Files / Agent Session History / Preview / PR rollup / 任务详情/审批等上下文面板；可切换/折叠。
- 底部/浮层：composer、权限/模型选择、状态栏、移动端响应式单栏 + 抽屉。
- 设计系统：`docs/STYLEGUIDE.md` + `src/renderer/src/assets/main.css` tokens + shadcn primitives；禁止自定义颜色/字号/阴影层级；暗/亮主题、可访问焦点、键盘快捷键体系；多语言（i18next，含 zh）。
- 视觉语言：紧凑、工业化、信息密度高但层次清楚；不是“玩具聊天框”。

### 3.9 安全与信任边界

- 配对访问链接是一次性/可撤销、可 scoped 的凭据；远程 runtime 有认证通道（直连/relay），移动端 E2EE v2。
- 账户/密钥进 ai-vault / OS secure storage；项目环境/密钥仅注入到该项目的终端/Agent/hook；不硬编码进仓库。
- 权限提示上浮：worker 卡在权限提示时 escalate 给协调者/人；只有人能真正 allow/deny，设置允许时协调者可代批并说明理由；第一条回答生效。
- 进程边界：严格的主进程/daemon/终端宿主/原生边界和 ratchet；阻止 renderer 直接 spawn/fs；remote-first 功能规则；跨平台 macOS/Windows/Linux。
- 变更可恢复：mutation request/receipt、idempotent replay、stop proof、release proof、removed work 审计。

---

## 4. 功能全景（Orca 产品面）

| 域 | 能力 |
|---|---|
| 多 Agent 会话 | Chat UI / Terminal 双形态、20+ CLI Agent 结构化或终端适配、模型/effort/权限、fork/plan/side、续聊/换 Agent、用量/账户、状态检测、自动继续 |
| 工作区 | 单仓/多仓 Task Folder/文件夹项目、worktree 并行、base/start-from、子/附着 worktree、orca.yaml、.worktreeinclude、资源管理器与清理、preserved branches |
| 编排 | Run/Task/Dispatch/Message/Gate、worker-start/read/stop/release/keep-open/abandon、嵌套 helper、群发/邮件路由、重试/熔断、幂等恢复、协调者监督、远程 federation |
| 工程界面 | 编辑器（Monaco、tree-sitter）、终端（xterm、scrollback 恢复）、可切分面板、diff/行内评论、Git/PR、文件预览、Quick Open、命令面板、快捷键、多语言 |
| 浏览器/桌面自动化 | 内嵌浏览器面板、Design Mode、Snapshots、Computer Use（macOS/Linux）、移动模拟器 |
| 自动化/生态 | Automations、Bots（Slack/Linear/GitHub）、connectors、webhooks、MCP servers、plugins、skills |
| 多端/远程 | Remote Orca Server（Tailscale/LAN）、SSH 主机、云端 workspace VM、mobile app（E2EE、push、Needs you、回复/审批）、CLI 全能力、Web 客户端 |
| 任务集成 | GitHub、Linear、Jira 原生列表 → workspace/Agent 工作流、PR 看护与 rollup |
| 会话持久化 | daemon 持有 PTY/Agent 会话，Cmd-Q/崩溃/更新后继续运行并 warm reattach；布局/滚动条/会话恢复 |
| 安全/账号 | vault、secure storage、E2EE、scoped access link、权限提示审批、secret/env 注入、审计/回执 |

---

## 5. 核心技术判断（为什么它“好用”）

1. **先有运行时，再有入口**：桌面、CLI、Web、Mobile、Bots 共享同一套 RPC/状态机；不是每个端各写一套逻辑。新功能必须同时考虑 local/remote/mobile/folder（AGENTS.md 的 First Class Citizens）。
2. **持久化与可恢复是默认值**：daemon 持有进程、会话、布局；所有编排状态入 DB；变更带幂等与 receipt；停止/释放必须有证明。用户的“关掉窗口/重启/断线”不会等于任务丢失。
3. **结构化优先，终端兜底**：对能讲协议的 Agent 用结构化 chat 拿到工具/状态/审批/子 Agent 信息；其余 Agent 用终端 + transscript 视图兜底；同一会话可 Chat↔Terminal 迁移。
4. **工作区是第一等隔离单位**：worktree 不是一次性临时目录，而是带分支、setup、资源账本、清理策略、多仓协调的长期对象；Agent 与终端在 worktree 内运行，文件/评审/提交围绕它闭环。
5. **监督编排是明确对象模型**：Run 不调度、Task 是工作项、Dispatch 是尝试、Message 是持久邮件、Gate 是阻塞决策；职责清晰才能做到停止证明、重试熔断、跨主机寻址、幂等恢复。
6. **人只处理“Needs You”**：权限提示、提问、失败冲突才浮到人；其余都进收件箱/自动推进；手机/桌面/CLI 都能处理同一件事。
7. **强契约 + 强门禁**：RPC schema、能力协商、类型检查、oxlint/ast-grep/react-doctor/ratchet、Vitest/Playwright/golden journeys、设计系统令牌、组件 fixture 截图，防止大仓失控；性能/可访问性/跨平台是持续门禁而非口号。
8. **扩展面围绕 Agent 原生习惯**：CLI、skills 指南、MCP、plugins、Markdown 记忆（SOUL/MEMORY）、文件拖拽/@引用、编辑器右键 Add to chat，降低“把上下文喂给 Agent”的摩擦。

---

## 6. 与 Agent Office 当前实现的结构性差距（2026-12-16 审计）

> Agent Office 当前：Python 3.9 stdlib bridge（`bridge.py` 16,751 行）+ `orchestration.py` 5,204 行 + 零构建静态前端（`work.html` 14,009 行、含多段内联补丁脚本；`src/*.js`）；本机 8787/5173；测试为 Python unittest + Chromium 浏览器自检；v1.72.0 已发布，P3-1/2/3 已合入。

| 域 | Orca | Agent Office 当前 | 差距性质 |
|---|---|---|---|
| 进程/运行时 | Electron + daemon/PTY host + RPC + 远端 runtime；关窗不杀 Agent | 单个 Python bridge 进程 + 一次性 CLI worker 子进程；重启桥接依赖 runner 心跳，无 PTY 会话/布局恢复 | **架构级** |
| 会话形态 | 结构化 Chat + Terminal 互通，20+ Agent，resume/fork/plan/usage | 终端日志解析 + 一次性 Worker；`work.html` 会话页是事后 transcript 视图，无结构化多轮会话/终端 UI 集成 | **架构/体验级** |
| 前端架构 | 模块化 React/TS 组件、单一 store、统一设计系统 | 14k 行 `work.html` + 内联脚本叠加 DOM 注入、包装 `window.fetch`、多套 `scheduleEnhance`；样式/交互层叠 | **架构/体验级** |
| 工作区 | 多仓 Task Folder、orca.yaml、.worktreeinclude、资源管理器、子/附着 worktree、清理策略 | 单仓 worktree + P2/P3 的复用/子/文件夹项目/资源账本；无多仓同步、无 orca.yaml/.worktreeinclude | 功能/模型级 |
| 编辑器/终端/浏览器 | 内嵌 Monaco、xterm 分屏、浏览器 Design Mode、图片/PDF/Markdown 预览 | Workbench 另有编辑器/终端（独立页面）；`work.html` 仅文件预览，无分屏/浏览器/设计模式 | 体验级 |
| 编排核心 | Run/Task/Dispatch/Message/Gate、群发邮件、worker-release/keep-open/abandon、嵌套 4 层、federation | P2/P3 已覆盖大部分对象/API/审批/队列/Handoff/回执；协调者仍是每轮一次性 CLI + 状态 JSON 拼接；无持久会话；嵌套深度 2；无真正远端 federation | 部分功能级 / 协调者架构级 |
| 远程/移动 | 远程 server、SSH、云端 VM、Tailscale/LAN、E2EE mobile、Push | P3-1 已合入远程配对后端 + 主机 UI；无独立移动 App/E2EE/推送，Web 仅响应式 | 功能级 |
| 集成/自动化 | GitHub/Linear/Jira、Bots、Automations、Skills、MCP、Plugins、Cloud 账户 | 有 MCP/HMAC/外部 Agent/Workflow 早期模块；无 GitHub/Linear/Jira 原生任务、Bots、Skills、插件市场、Automations 触发器 | 生态级 |
| 安全/账号 | vault/secure storage/E2EE/scoped links/权限审批/审计 | 浏览器 session token、per-run/worker token、本地脱敏、权限模式；无 vault/E2EE/多账号 | 架构/安全级 |
| 测试/质量 | 单测+E2E+golden+fixtures+lint+ratchet+性能/可访问性门禁 | 468 项 unittest + 45 页自检 + S1–S9 3/3；存在 flaky 浏览器测试/大而全 mock；无类型检查/lint/性能预算 | 工程级 |

---

## 7. 结论：对 Agent Office 产品路线的直接启示

1. **不能继续在 14k 行单文件上叠加补丁**；先把主工作区拆成可维护的零构建模块（或在确认后迁移到 React+TS+Vite），并建立设计系统与 golden 交互测试。
2. **“像 Orca 一样好用”的根因在运行时**：需要把 Agent/PTY/会话从 bridge 进程中解耦成可恢复的后台宿主，并把结构化会话适配层做好（Claude/Codex 优先，其他本机已安装 Agent 逐步探测接入）。
3. **工作区模型要对齐**：多仓 Task Folder、orca.yaml/.worktreeinclude、资源账本/清理/保留分支、worktree 放置语义，是 Orca 日常生产力的核心，不应只当成 P4 长尾。
4. **控制面 UI 与 Needs You 体验决定用户是否愿意把活交给它**：Gate 收件箱、实时输出/等待徽标、DAG、历史/归档、移动审批/推送要在主工作区统一呈现，而不是分散在隐藏入口。
5. **生态与多端是第二轮**：先把单机日常主流程做到稳定、顺手，再补 GitHub/Linear/Jira、Bots、Automations、远程/移动/云；否则会回到“功能多但不好用”的旧路。
6. **工程门禁必须升级**：参考 Orca 的 RPC 契约/能力协商、E2E golden journeys、设计令牌、lint/typecheck/ratchet、真实用户走测和性能/可访问性预算，替代当前“只靠自写单元测试 + 全文替换工具冒烟”。

下一步执行计划见：[`docs/ORCA_ALIGNMENT_PLAN.md`](ORCA_ALIGNMENT_PLAN.md)。
