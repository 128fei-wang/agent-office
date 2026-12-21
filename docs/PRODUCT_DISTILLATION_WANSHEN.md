# 万神造物 v2 · Orca 代码级深挖与精修开发计划

> 2026-12-21 · 主参考 Orca（`stablyai/orca`，cloned tree `main` @ 2026-12-21，49,430 文件），副参考 T3 Code（`pingdotgg/t3code`），补充 Paperclip / Orchestrator.inc / Emdash / Muse4AI / ai-employees。
> 这一版不再停在产品文档与 Release Notes：直接读了源码结构、模块 AGENTS/README、门禁脚本、ast-grep 规则、基准测试与 CI；所有结论都带证据路径。
> **执行计划（整合版 v4：在工作台上开发 + v1.93–v1.98 升级 + 自用反馈闭环，待确认）**：见 [`docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md`](DEVELOPMENT_PLAN_v4_INTEGRATED.md)（v1/v2/v3 均已废弃）。

---

## 0. 结论先行：Orca 的灵魂

**Orca 不是一个“功能更多的 AI 聊天/终端壳”，而是把已经付费的 CLI Agent 当作 CPU，自己做了一台个人 Agent 操作系统：**

| 类比 | Orca 的对应物 | 代码位置（证据） |
|---|---|---|
| 内核 | `daemon`/`orcad`：持有 PTY、agent 进程、会话、布局恢复 | `src/main/daemon`（653 文件）、`src/main/orcad`（213） |
| 设备驱动 | Rust `orca-terminal-host`（只做 PTY/子进程 I/O/进程树），`@orca/process-host`（统一 spawn/kill） | `native/orca-terminal-host/README.md`、`src/packages/process-host` |
| 文件系统/日志 | SQLite 持久状态 + 事件日志 + 投影 + 幂等 receipt | `src/main/persistence`（697）、`src/main/sqlite`、`src/main/runtime/orchestration/db`（285） |
| 中断/状态 | Agent hooks + OSC 7501 Program Status Protocol → 单一展示解析器 | `src/main/agent-hooks`（259）、`src/shared/program-status/presentation.ts`、`src/shared/agent-status`（202） |
| 系统调用 | 版本化 RPC 契约（1165 个 method 模块）+ capability 适配器 | `src/main/runtime/rpc`（1,165）、`src/shared/agent-session/capabilities` |
| 进程/隔离 | **worktree = 进程**：每任务独立 worktree/分支/布局/终端/agent | `src/main/workspaces`（255）、`docs/site/.../model/worktrees.mdx` |
| 调度/服务 | Run/Task/Dispatch/Message/Gate 编排 + Bots（有灵魂/记忆/自动化） | `src/main/runtime/orchestration`（838）、`src/main/bots`（778） |
| 安全/中断 | `Needs You`（permission/question/auth）+ 通知/Activity Center/手机 | `src/shared/program-status/protocol.ts`、`activity.mdx`、`mobile.mdx` |
| 门禁（为什么不会塌） | 737 个 `config/scripts` 门禁 + ratchet 基线只减不增 + 可靠性门禁成熟度 + 性能契约（操作计数）+ 截图 fixture + golden E2E | `package.json` 229 个 scripts、`config/scripts`（737）、`config/reliability-gates.jsonc` |

**它为什么连续霸榜/涨星（实证）：**
- 2026-03-17 创建，**199,401 stars / 12,910 forks**（9 个月），`pushed_at` 与每日发布（v1.4.305→v1.4.316 在 12-11→12-20 连续 10 天几乎每天 1–2 版）；15,103 open issues 说明真实用户反馈与修复闭环极快。
- **真正的飞轮 = 内核级工作模型 × 门禁纪律 × 日更节奏**：建模对了（worktree + daemon + 状态真相 + Needs You），每个小修复都能被几千个 gate/ratchet 安全地合入，每天发布，用户每天都更顺手。护城河不是某一个功能，而是“**每天真能用 + 每天变好**”的复利。

**用户效率提高数倍的三个产品机制（表层）与底层支撑：**
1. **worktree-native 并行**（同题多 agent race、互不打扰）← 独立 worktree + pane 布局 + 后台创建 + 一键删除/归档。
2. **零丢现场、零等待**（关窗/更新/崩溃 agents 继续；重开恢复现场；后台压缩让长对话不等摘要）← daemon 持有进程 + 恢复快照 + Background compaction。
3. **人只做判断**（Annotate AI Diff 批注发回、Fix with AI、Needs You 统一、Activity Center 扫读、手机处理）← 状态真相 + 统一投影 + 就地动作。

---

## 1. Orca 代码级解剖

### 1.1 规模与分层（2026-12-21 主分支）

| 区域 | 文件数 | 说明 |
|---|---:|---|
| `src/main/` | 19,457 | 主进程/运行时：`runtime/` 4,421、`native-chat/` 1,523、`ipc/` 1,195、`browser/` 1,068、`bots/` 778、`persistence/` 697、`daemon/` 653、`codex/` 641、`acp/` 433、`git/` 403、`claude/` 375、`workspaces/` 255、`agent-hooks/` 259、`ssh/` 230、`orcad/` 213、`pty/` 126、`providers/` 130… |
| `src/renderer/` | 15,817 | React UI（组件 + store） |
| `src/shared/` | 5,758 | 跨端契约：`agent-session` 474、`agent-status` 202、`program-status` 22、orchestration 等 |
| `src/cli/` | 823 | `orca` CLI（orchestration 65、specs、skills、bots、automations、webhooks…） |
| `mobile/` | 4,561 | iOS/Android 伴侣应用 |
| `native/` | 157 | Rust/Swift/C++：`orca-terminal-host`、`orca-sidecar`、`socket-owner-macos`、`worktree-cow-clone`、`provider-exec` 等 |
| `tests/` / `config/scripts/` / `docs/` | 404 / 737 / 297 | golden E2E、fixtures、门禁脚本、设计与模块规则 |
| 合计 | **49,430 文件 / ~328 MB 源码** | MIT，pnpm 12.18 + Bun 类型检查 + Node 24 |

引用文件数来自 GitHub tree API `recursive=1`，非估计。

### 1.2 运行时与进程所有权（内核层）

- **`orca-terminal-host`（Rust）= 极薄的 PTY 设备层，不是产品**：只拥有 OS PTY 句柄、子进程 I/O、进程树检查；**没有 VT 模拟、没有屏幕快照、没有领域概念（worktree/tab/agent 都归 TypeScript daemon）**。协议 `pty-bridge-v1`：`[u32 len][u8 kind][payload]` 帧，16 MiB 上限；`CMD_FENCED_WRITE` 带 `expected_fg_pgid` 防写错前后台；支持 **live daemon handover**（冻结在因果屏障、缓冲 ≤4 MiB/PTY、不丢 exit/inputClosed）；macOS/Linux 私有 `0600` Unix socket + peer UID 校验，Windows owner-only Named Pipe + Job Object；`src/main/daemon/protocol/daemon-protocol-bump.test.ts` 用**禁止 token + 禁止依赖 `alacritty_terminal`** 在 CI 守边界。（`native/orca-terminal-host/README.md`）
- **Session restore 的对象级定义**（`docs/site/.../model/session-restore.mdx`）：恢复 open worktrees、每 worktree 的 tabs/splits/焦点、**运行中的 agent 进程（daemon 持有 PTY，Cmd-Q/更新/App 崩溃都不杀）**、每终端 scrollback（含关闭期间产出）、上次目录；Host 重启只恢复布局/scrollback、agents 终止；"Quit Completely" 才全停。
- **Daemon endpoint 所有权协议**（`src/main/daemon/AGENTS.md` + `src/main/daemon/endpoint/publication/daemon-endpoint-ownership.ts`）：私有 `.p` 名 bind → **`link()` 独占认领**（失败才探活）→ 用连接结果分类（只有 `connected`=occupied，`refused/missing`=死亡，timeout/EPERM=inconclusive 必须拒绝）→ 复核 inode（不用 birthtime）→ **单次 `rename()` 原子替换** → 验证自己持有；**不设 sweeper、关机不 unlink**；PID 存活≠daemon（要 argv+启动时间身份校验）；有 3 次重试上限与明确 exit code 20。
- **`@orca/process-host`**：桌面、headless server、CLI、SSH relay、daemon 共用一套 spawn/fork/取消/有界输出/进程树终止/Windows 参数处理的实现；政策通过 `process-tree-kill-gate` 与 `spawn-observer` 注入。
- **守护进程与服务**：`src/main/daemon/` 内 `endpoint/`、`sessions/`、`pty-subprocess/`、`terminal-host/`、`providers/`、`provider-relay/`、`admission/`（终端 spawn 准入/上限）、`emulation/`（headless VT/scrollback）、`protocol/`、`launch/`；`orcad` 可独立部署（desktop/server/模板/bun AOT）。

**这就是“关窗/崩溃/更新不丢活”的物理基础**——不是 UI 层的“保存草稿”。

### 1.3 状态真相引擎（Agent Status）

- **双通道**（`src/main/agent-hooks/README.md`）：
  1. **Managed hooks**：给每个 Agent 安装 hook/plugin/extension，POST 到 loopback hook server（Claude/Codex/Cursor/OpenCode/Amp/Droid/…）；
  2. **OSC 7501 Program Status Protocol**：Agent 自己往终端流里写状态，Orca 解析并回答探测（`OSC 7501 ; ?`）。规格：states = `idle|working|done|blocked|error`；kinds = `permission|question|auth`；可选 `progress`、`msg`、`children`；4096 字节上限；能力标识 `terminal.program-status.v1`（`src/shared/program-status/protocol.ts`）。
- **优先级与降级**（`src/main/agent-hooks/server/program-status/hook-precedence.ts`）：hooks 赢；OSC 7501 只补位（hooks 关闭/未安装/程序无集成/**hooks 沉默 2 分钟**）；OSC 7501 作为 facet 附着，**永不决定 row state**；已完成的 turn 沉默是设计；子 agent 未完成时父 done 被 hold（`isAgentStatusHeldOpenByChildWork`）；Antigravity 子 agent 的 done 可能早于 Stop hook → 2 秒 grace 重试一次。
- **单一展示解析器**（`src/shared/program-status/presentation.ts`）：桌面/仪表盘/手机共用的唯一函数 `resolveProgramStatusPresentation(entry)` —— 决定 progress / message / attention（只在 blocked 且 live 或 done & 非 turn-scoped 时露出 auth 等 block）；结构化 hook 预览（"Edit: src/app.ts"）优先于程序自由文本；动作由 `programStatusAttentionLabel` 映射 "Sign-in required / Needs approval / Needs an answer / Needs you"。
- **状态由信号推导，不手写**：`src/shared/agent-status/`（lifecycle 17 个 transition/fold 模块、contracts freshness、child-work 28 个模块、store、项目投影）— 有 `agent-status-freshness`、`agent-transitions`、`agent-lead-status-fold` 等。

### 1.4 Worktree / 工作区模型

- **worktree-native**：每 repo 有 base ref；每 worktree 有 start-from ref、独立分支、磁盘文件、**自己的整套 pane 布局**、自己的 agent 终端；创建对话框**立即关闭、后台完成 fetch/worktree add**；生命周期 create → work → review → ship → archive/delete；删除同时删目录+分支（确认）。
- **多仓 Multi-Repo Project**：父文件夹自动发现嵌套 repo 或手动添加成员；新 workspace 生成 **Task Folder**（每个成员仓一个同分支 worktree，普通文件夹用符号链接）；agent/terminal 在 task root 打开，可跨仓读写；每成员独立 remote/base。
- **Folder workspace 是一等公民**（"Don't assume every workspace is a git worktree" — AGENTS.md First Class Citizens）。
- **Hooks 与记忆**：worktree 创建后可跑 setup hooks（pnpm install 等）；读取仓库 `.claude/`/`.codex/` hooks；不改写 `CLAUDE.md`/`AGENTS.md`（归 Agent 所有）；Orca 管理的 status hooks 写入磁盘 endpoint 文件，长会话重启可回调；`orca.yaml` 提供 per-workspace 环境配方。

### 1.5 结构化会话与 Agent 适配层（Native Chat）

- 规模：`src/main/native-chat/` 1,523 文件；`agent-session-wire/` 579（host/delivery/publication/observations/operations/recovery/startup/termination/rewind）、`agent-session-journal/` 629、`checkpoints/` 59（git checkpoint capture/restore/LFS/attributes/budget/SQLite 持久）、transcript 解码/发现/流式/观察/查找等。
- 适配层按 **capabilities** 而非 provider 名组织（`src/shared/agent-session/capabilities/agent-session-runtime-capabilities.ts` 18 KB）；Claude/Codex/ACP/OpenCode/Cursor/Grok/… 各自目录（`src/main/claude` 375、`codex` 641、`acp` 433、`antigravity` 213、`opencode`…），`providers/` 130 个文件。
- **Structured chat vs Terminal**：支持的 Agent 默认进入 structured chat（transcript + composer + 控件），旧终端会话保留终端回显；`agent-session-wire` 把 provider 事件归一成 journal/timeline items；有 `conversation-context/`（compaction、continuation、fork-context、context-usage、provider-context、context-clear）——压缩在 journal 里是一条带 `tokensBefore/tokensAfter` 的 status row（`agent-session-compaction.ts`）；交接 `continuation` 用有界 transcript（`buildBoundedSessionTranscript`）+ 明示原 provider session 只读、不对其 resume。
- **恢复体系**：`agent-session-wire/recovery/` 61 个模块：restart candidates / continuation envelope / interrupted continuation / **account-switch controller** / idle compaction / crash-cut marker / restart failure ledger / offer records & withdrawal / reconcile… 对应 Release Notes 的“关窗恢复、中断续跑、限额自动切账号 Auto-continue”。
- **模型目录与用量/限额**：`agent-model-catalog/`（56 文件：发现、fingerprint、entry lifetime、degraded listing）、`src/main/*-accounts`、`*-usage`、`rate-limits/`（215 文件）。
- **权限**：Manual/Auto/Yolo 三类默认；权限模式与 hooks、每 thread 覆盖、项目设置。

### 1.6 编排（Orchestration）实现

- 对象（`docs/site/.../cli/orchestration.mdx`）：Run（命名空间 + 协调者收件箱，**不调度**）、Task（spec/依赖/状态：pending/ready/dispatched/completed/failed/blocked）、Dispatch（一次尝试，`worker_done` 的生命周期权威）、Message（inbox mail：status/dispatch/worker_done/escalation/question/heartbeat…）、Decision Gate（阻塞任务直到解决）；worker 可再起 helper，嵌套深度默认 4。
- 代码：`src/main/runtime/orchestration/` 838 文件：`coordinator/`（`coordinator.ts` 293 行，phase：`decomposing→dispatching→monitoring→merging→done`，2s poll、并发默认 4、DAG 收敛 `coordinator-dag-convergence`、decision gates、dispatch refusal、escalation triage）、`workers/`（98：launch/dispatch brief/worker runtime/approvals（终端审批 authority/chat worker 审批）/reports（failure escalation、attention context）/lifecycle（liveness reconciliation、done resend、exit observation）/restart-resume）、`mailbox/`（95：路由/wake/通知/问题 reconcile/question reconciler/sleeping mailbox）、`crew/`（48：crew 读模型/拓扑/recipient）、`federation/`（68）、`legacy-remote/`。
- `db/`（244）：`orchestration-db` + dispatch context（**`dispatch-circuit-breaker.ts`：`DISPATCH_CIRCUIT_BREAK_FAILURES = 3`**）、attempt observation/outcome、decision-gate-store、dispatch brief/links/progress/starter/worker results、follow-up lineage、coordinator run store…（SQLite 存储 + 投影 + cache revision）。
- 对外：`orca orchestration ...` CLI 输出“下一步要用的 ID 与状态，下一步放最后”；`--json` 单行；skills 采用 hybrid stub（短 SKILL.md → `orca skills get <name> --full` 拉 live guide；`src/cli/specs` + `skills/`）。

### 1.7 Bots / AI 同事层

- `src/main/bots/` 778 文件 + `src/shared/bot-*`（soul / memory lines/fences/anchors / roster / runtime-capabilities / notifications / tools / types / templates）：Bot = name/purpose/头像 + **纯文件 soul/memory/abilities** + automations + folder + Home Chat + Group Chat；24 模板；connectors（Slack/GitHub/Linear/Google/webhook；本地 `/ GitHub / Linear / Lark / Telegram / iMessage` 等目录）；`bot-request-*`（持久请求/未决通知/结果）、`bot-group-*`（群聊 DB/回复意图）、`sharing`/`team-share`（共享）、`tool-oauth`/`tool-relay`。
- 自动化触发器：`src/shared/automation-github-triggers.ts`、`automation-google-triggers.ts`、`automation-trigger-filters.ts`、`automation-once.ts`、`automation-workflow-wait-recipe.ts` 等；schedules/connectors 统一“谁可以问（who can ask）”、权限模式、停用不丢数据。
- 旧版 Agent Office 的 One-person company / Mission Control 角色资产与此同构——可移植进新工作台。

### 1.8 多端、远程、移动

- RPC：`src/main/runtime/rpc` 1,165 文件（methods 884、server 141、transports 16、dispatch 14、callers 16、mobile 23…）；`src/main/runtime/client` 36；`window-ownership` 81；`session-tabs` 117；`workspace-layout` 28。
- 远程/移动：`remote-layout-snapshot`、`remote-policies`、`mobile-cloud-relay` 69、`mobile-desktop-relay` 68、`push/` 45、`ssh/` 230、`managed-server`、`ephemeral-vm`；`mobile/` 4,561 文件（iOS/Android，含 RPC recording 测试支持）；pairing（code/Relay/LAN/深链）、mobile Home（Sessions/Workspaces/Activity/Unread）、文件/审批/Quick Commands/新建 workspace/Hand over、push/Live Activity。
- 通知（`src/main/notifications` 16 文件）：`notification-delivery-service`（12 KB）、`announced-notification-registry`（10 KB）、desktop away/focus state、macOS/Windows focus suppression —— 通知只在合适状态/焦点下发。

### 1.9 门禁与代码规则（“为什么它每天能安全发几十个修复”）

| 门禁/规则 | 机制（证据） |
|---|---|
| `pnpm check:changed` | PR 前唯一命令：按改动路径**选择需要的检查**并并行；pass cache（hash）；从改动模块的 import 图选直接相关测试；按平台分块（Windows 命令行 32K 限制）；步进超时；输出尾部；`--force/--related/--base`（`config/scripts/preflight/changed-checks/check-changed.mjs`） |
| **Ratchet 基线只减不增** | `check:max-lines-ratchet`：默认上限 ts 300 / tsx 400 / test 800 / mjs 600；`config/max-lines-baseline.txt` 只允许缩小，新增超限禁止（必须拆文件）；`--prune` 只清陈旧项。还有 path-literal / vague-module-name / ts-nocheck / whole-hot-map-selector / id-only-store-write / focus-read / layout-writer / workspace-record-read / worktree-id-composer / recurring-timer / main-sync-fs / main-sync-spawn / daemon-blocking-call…几十个同类基线（`config/scripts/static-analysis/ratchets/`） |
| **进程/模块边界** | `check:import-boundaries`（process-host imports + compat boundary）、`check:daemon-protocol-crossing`、`check:runtime-electron-ratchet`、`check:legacy-relay-fence-ratchet`、`native-chat` 设计 token 规则、`test lint:ast-grep-gates` |
| **ast-grep 结构规则** | `config/ast-grep/rules/`：`flaky-tests/*`（禁止 wall clock、polling loop、real-time wait；timeout 必须写理由；skip 必须进 quarantine、禁止 in-test import actual、禁止逐字节 buffer 比较）、`native-chat-no-arbitrary-font-size`、`no-softened-foreground`、`no-weakened-focus-ring`、`no-bare-ripgrep-spawn`、`no-bare-taskkill`、`main-worker-thread-spawn`、`bots-no-local-target`、`claude-chat-entrypoint`… |
| **oxlint 配置群** | `lint:design-system`、`lint:react-doctor`、`lint:js-plugins`、`lint:rust`、`audit:perf`（type-aware performance audit）、`lint-dead-classes`、`zod-prefer-lazy` 等（`config/oxlint-*.json`） |
| **Renderer store 规则** | 只用 `useAppStoreKey/Entry/Fields`（最小订阅）；稳定引用（`useShallow`）；按 ID 记录用 `recordDraft`/`replaceRecordEntries` 保留未变引用；CI 限制 wildcard subscription 与返回整个热 map 的 selector（`src/renderer/src/store/AGENTS.md`） |
| **性能契约** | `*.performance.test.{ts,tsx,mjs}` 是唯一允许“计数工作”的测试：**操作计数**（frames sent/publications/listener registrations/admitted launches）对硬编码常量，**绝不 wall time**；per-action I/O 预算用 `countIo`/`expectIoAtScale`；PR 里注明防回归的 incident；秒级 + fake clock；`pnpm test:perf:contracts` 独立 CI matrix（ubuntu/macos×3/windows×3）；另有 server/web/mobile/wire/thread payload/startup chunk/cold start benchmark（`docs/internals/16_performance-regressions.md`） |
| **可靠性门禁注册表** | `config/reliability-gates.jsonc`：每个 gate 有 id/title/maturity（experimental/soak/blocking/accepted-gap/deprecated）/owner/layer/invariant/oracle/evidence/performanceBudget/flakeHistory/redGreenEvidence/promotionCriteria/knownGaps/demotionRule；晋升门槛：**100 次 soak 运行 + 14 天 + 0 未解释 flake**；example: `terminal-output.resize-parse-barrier`、`terminal-provider.windows-daemon-registry-package` |
| **测试纪律** | `docs/agents-md-refs/test-antipatterns.md`：默认不写单测，**用运行证明改动**；只保留“回退就会失败、硬编码期望、位于最便宜的唯一层、大小匹配行为”的测试；禁止复刻生产逻辑做 oracle、mock 断言、只测 mock、测第三方、计数内部工作/墙钟、私有状态、真实时间/网络；perf contract 例外；CI 命中时直接报失败 |
| **视觉/UX 门禁** | `docs/STYLEGUIDE.md`（**monochrome & quiet**：灰色承载 chrome，颜色只给状态/选择环/销毁/git 装饰；token 在 `main.css` 唯一来源；shadcn primitives 优先）；`docs/styleguide/ux-rules.md`（0–100ms 无反馈/100ms–1s 仅 disabled/1–3s disabled+spinner/3s+ 阶段标签；**预占空间**；兄弟组件一致性；Cancel/Discard 非 destructive；渐进披露；1–2 次点击；默认焦点；快捷键标签只显示真实实现；copy 质量；settings 副文本 ≤1 行；空/错状态给动作；SSH 延迟假设）；`ux-review-rubric.md`（评审输出格式：Top fixes / Friction / Suggested changes / Keyboard check / follow-ups）；`native-chat.md`（聊天专用字号档位 `text-sm/xs/2xs/3xs/chat-code`，lint 强制，禁止任意 px/字号、弱化 focus ring）；`fixtures:shot` 组件 fixture 截图对比；`ORCA_BACKGROUND_LAUNCH=1` 永不抢焦点；`tests/e2e/golden-journeys/`（worktree create→switch、tab-bar agent launch、source-control commit、file open edit save、shell after agent exit、agent TUI launch 等 golden E2E）；Playwright CDP 隐藏渲染器截图验证 |
| **模块级 AGENTS.md** | 决策就近写在代码旁：`src/main/daemon/AGENTS.md`、`src/renderer/src/store/AGENTS.md`、`native-chat/composer/AGENTS.md`（列全 composer 邻居：find bar/Jump to latest/worker island/question card/composer tray/goal banner/MCP tray/queued messages/usage-limit card；320/390/720 + 明暗主题；改动前后 fixtures 截图对比）、`src/main/agent-hooks/README.md`、`tests/AGENTS.md`、`docs/agents-md-refs/*`（git-workflow、cross-platform-support、component-fixtures、test-antipatterns） |
| **发布节奏** | 每日 1–2 版（v1.4.305–316），版本说明以用户收益为标题（Background compaction、22x faster workspaces、phone Home、Bot folders、Threads view、terminal link previews、inline confirmations…）+ 修复列表；maintainer 用 "Cut Release" workflow；社区 PR 给 co-author 与链接 |

### 1.10 核心循环的代码映射（“整个 Orca”）

**add → worktree → agent → watch → diff → ship**：
1. add repo：`workspaces/catalog`（realpath 身份、git remote 身份、folder workspace 一等公民、多仓项目）。
2. worktree：`workspaces/creation`（后台 fetch + worktree add、start-from、Task Folder、setup hooks）、`removal/cleanup`（删目录+分支+清理）。
3. agent：`agent-launch` + `native-chat` 或 `pty/terminal`（structured 优先、终端兜底；hooks+OSC 7501 上报状态）。
4. watch：状态引擎 → 统一字形/Needs You 计数 → Agents feed/Activity Center/通知（`agent-status`、`program-status`、`notifications`）。
5. diff：`review` 的 diff viewer + Annotate AI Diff（行级评论、跨编辑跟行、batch send；`review/annotate-ai-diff` 文档）；`native-chat/checkpoints` 提供 rewind 检查点。
6. ship：`git/` + `source-control`（stage/commit、AI 生成 commit/PR 文案、hook 失败 Fix with AI、force push with lease 仅显式、PR/checks）；不静默 push/force。

---

## 2. 蒸馏：Orca 的“灵魂”与可移植原则

1. **运行时优先于界面**：app 是客户端，daemon 是内核；关窗/崩溃/更新/=不丢活；重开即现场。UI 只是 runtime 的一个视图。
2. **worktree 是进程，不是文件夹**：隔离、可并行、可丢弃；布局/会话/终端都属于 worktree。
3. **状态是推导出来的，不是手写的**：hooks + OSC 7501 → 单一解析器；同一字形在所有表面一致。
4. **只有 Needs You 需要人**：blocked(permission/question/auth) 汇聚；其他自动推进；通知在 working→idle 才发；可静音/按机器/按类别。
5. **每条边界都有所有权规则和门禁**：daemon endpoint、PTY host、process-host、import boundary、renderer store、设计系统、perf contract、reliability gates——协议被测试锁死，ratchet 只减不增。
6. **一切以真实用户路径验证**：golden E2E、fixture 截图、UX rubric；不用单测替代“运行它”；后台启动不抢焦点。
7. **BYO Agent，可开放**：把你已有的订阅/CLI 当一等公民；skills 让 agent 学会用 Orca CLI；远程/手机/连接器/Bots/插件共用同一 runtime。
8. **每天发布 + 每天修复**：产品飞轮靠日更节奏和门禁护航。

### 2.1 不可盲目照抄的部分（取舍）

- 不照搬 Electron/Node/Bun/Rust 多语言栈：我们保持 **Python 3.9 stdlib + React/TS/Vite**；但**结构、协议、门禁思想**照搬。
- 不先做 20+ 适配器、Computer Use、浏览器自动化、Design Mode、插件市场、云 Relay 账号体系、原生 iOS/Android。
- 不做自动 push/merge；不做无确认的破坏性操作。

---

## 3. Agent Office 差距（按“层”诊断）

| 层 | Orca | Agent Office 现状（2026-12-21） | 根因 |
|---|---|---|---|
| 进程/恢复 | daemon + Rust terminal-host + process-host；restore layout/scrollback/进程 | 单一 Python `bridge.py` + 仅主会话的 owner 进程 + session_host 终端；JSON 状态 | 没有统一 Runtime Authority（session + PTY + 进程归属） |
| 持久化/事件 | SQLite + journal/projection + receipt/outbox | `bridge-state.json` / `orchestration.json` / `workflows.json` 等大 JSON；无事件日志/幂等 receipt 体系 | 无 durable store 与事务纪律 |
| 状态真相 | hooks + OSC 7501 + freshness + 单一 resolver | 状态字段手写/分散在组件/后端；无统一状态引擎与字形契约 | 无 Status Engine |
| 工作区模型 | worktree-native + per-worktree 布局 + multi-repo Task Folder + folder workspace | 主会话聊天为主；文件/终端/改动是面板；worktree 仅是代码运行内部对象 | 对象模型仍是 Run/Chat，不是 Worktree/Session |
| 会话/适配 | native chat（1,523 文件）+ capabilities + 恢复/压缩/切账号 | Claude `stream-json` + Codex exec/resume + 文本 transcript；`--resume` 整段历史 | 无 adapter capability 契约与 journal/compaction |
| 编排 | DB 驱动 Coordinator + mailbox/gates/circuit breaker(3)/嵌套 4 | orchestration.py + 手动主会话派 Worker + workflows；无系统化 Coordinator 监督 | 无事件化协调器与监督闭环 |
| 控制面/UI | App rail、Activity Center、Needs You 同字形、通知焦点抑制、命令面板、inline confirmations | 四导航 + modal 弹窗 + 部分 Needs You inbox；状态/活动/通知分散 | 没有统一投影与交互规范 |
| 上下文/性能 | Background compaction、portable handoff、perf contracts（操作计数）、fleet gate | 长会话 `--resume` 重放历史；性能脚本存在但无契约门禁 | 无上下文预算与性能契约 |
| 团队/Bots | Bots（soul/memory/automations/24 模板/connectors/folders/群聊） | 旧 Mission Control 角色遗产未进入默认工作台 | 办公室没产品化进主线 |
| 门禁体系 | 737 脚本 + ratchet + reliability-gates + anti-patterns + fixtures + golden E2E | check.sh/check-web.sh/release-gate + 行数预算 + 单测/E2E；无 ratchet/契约/成熟度体系 | 门禁不成体系 |

---

## 4. 万神造物 v2：目标架构与产品模型

### 4.1 北极星与三条循环

> **本地优先的 AI 团队操作系统：把已有的 Claude Code / Codex 当作 CPU，Orca 式 worktree-native 工作台 + daemon 运行时为骨架，T3 Code 式可移植上下文/多端/权限契约为神经，Paperclip/Orchestrator 式任务-团队-审阅-返工-证据交付为心，Agent Office 的办公室/证据/审批为魂。**

1. **Orca 循环**：add → worktree → agent(s) → watch → diff → ship（单人日常）。
2. **团队闭环**：一句话目标 → Lead 计划卡（可改）→ 团队并行（Lead/Workers/Reviewer）→ Reviewer + CI/评论/冲突自动返工 → 交付卡（diff/测试/证据）→ 合入/提交/回滚/PR。
3. **Always-on**：daemon 常驻 → Needs You 推送（桌面/手机/IM）→ 手机批准/回复 → 限额切账号/自动继续 → Activity Center 补齐。

### 4.2 目标分层（Agent Office 版）

```
L5 门禁与质量层   changed-checks / ratchets / boundary / perf-contracts / 状态不变量 / fixtures 截图 / golden E2E / reliability-gates / UX rubric
L4 客户端与界面   Worktree-native 工作台 · Mission Room · Activity Center / Needs You · Bots · Review/Ship · 手机 PWA · CLI
L3 API 契约边界   版本化 JSON-RPC（方法表、capability、错误包、幂等键、订阅）——所有客户端与外部 agent（MCP）共用
L2 领域服务       Workspace/Worktree Manager · Agent Adapter(capabilities) · Thread/Turn + Journal · Status Engine · Orchestration(Run/Task/Dispatch/Message/Gate) · Review/Delivery · Bots · Workflows/Routines · Extensions(skills/plugins/MCP)
L1 持久化         SQLite(WAL) + event journal + projections + command receipts(outbox) + migrations + retention + corruption backup
L0 运行时         OfficeRuntime daemon（单实例 endpoint 所有权协议；持有 agent 进程 + PTY（terminal host）；warm reattach；restore snapshot；process utils）
```

**分层规则（写进我们的 AGENTS.md / 门禁）：**
- 执行权归拥有工作区的进程（daemon），UI/CLI/Phone 都是 RPC 客户端，不持有权威状态；
- 领域层不做 I/O 决定状态（orchestrator 纯状态机），副作用进 outbox，结果回灌为 command；
- 每个"跨进程/跨模块"边界要有 ownership 契约 + 测试门禁（例如 daemon endpoint、PTY host 协议、adapter capability、RPC 契约 schema）；
- 状态只由信号推导 → 单一 presentation resolver；禁止组件手写状态映射；
- 大文件/大函数只减不增（ratchet）；热路径禁止同步 I/O/同步 spawn；renderer 只做最小 keyed 订阅；
- 性能用**操作计数**契约守护（frames/publications/queries/listeners），不用墙钟；
- 每个高风险修复进 `reliability-gates`（成熟度：experimental → soak(≥100 次/14 天/0 flake) → blocking）。

### 4.3 对象模型（Orca + T3 + 团队）

```
Workspace/Project（repo / multi-repo / folder）
└─ Worktree（branch, start-from, own pane layout, own terminals/chat/browser, setup hooks）
   ├─ Thread/Turn（durable conversation + work history; journal; checkpoint; permission mode; portable handoff）
   │  └─ Subagent/Worker（own worktree optional; capability ≤ parent; approval surfaces in parent）
   ├─ Mission（optional: objective → plan card → Tasks DAG → Lead/Workers/Reviewer → Delivery Card）
   └─ Review/Ship（annotate diff → batch send → reviewer verdict → evidence → commit/push/PR/rollback）
Bot（name/purpose/soul+memory files/skills/automations/folders/group chats/connectors/templates）
Needs You / Activity Center（cross-worktree/bot/workflow/agent unread+attention+notifications）
Workflow/Routine（schedule/webhook/PR/issue triggers → agent/code/ask-human steps）
Extension（Skills hybrid stub + live guide / Plugins / MCP / Outside Agents / Connectors）
Runtime（daemon owns processes+PTY; SQLite journal; command receipts; capability RPC）
```

---

## 5. 精修开发计划（阶段 0–5）

> 顺序原则：**先地基后楼层**。每个阶段必须以“用户可感知的产品结果”验收，同时交付对应架构层与门禁；不先建门禁的代码不进主线。

### 阶段 0 · 收口基线（0.5 天，发布动作）
- 把 v1.90 未提交改动、v1.92 Wave E（`feature/v1.92-wave-e`）合入 `dev`，补 v1.91 D1 输入；跑绿 `unittest`/`check-web.sh`；建立干净分支 `feature/v1.93-runtime`。
- **为什么**：三条脏线同时改 App/MainSession；不收口无法做内核级拆分。
- **解决**：避免返工与冲突；为每阶段独立发版铺路。

### 阶段 1 · v1.93「内核 + Orca 核心循环」（第一个产品版本，最高优先）

**先做什么（按依赖序）：**
1. **L0 OfficeRuntime daemon**（新 Python 包 `runtime/`）：单实例 endpoint 所有权协议（借鉴 Orca：私有 bind → 独占 link/锁文件 → 探活分类 → 原子替换；拒绝“不确定=死亡”；PID 身份 argv+启动时间）；统一持有主会话 agent 进程、Worker 进程、终端 PTY（`session_host` 升级为 terminal host 角色）；App/桥重启 warm reattach；退出策略（关窗保活 vs 彻底退出停全部）。
2. **L1 持久化**：stdlib `sqlite3` 建 `office.db`（WAL、0600、迁移版本、损坏备份）：workspaces / worktrees / sessions / threads / turns / events / commands+receipts / layout snapshots / checkpoints。替换关键域的 JSON 读写；旧 JSON 做一次性迁移并保留回滚。
3. **L2 Worktree Manager + Thread/Session 对象**：repo base ref/start-from、后台创建（对话框立即关闭）、managed root、删除（目录+分支确认）、setup hooks、多仓 Task Folder、folder workspace 一等公民；Thread/Turn 持久对象（跨 provider 进程存活）。
4. **L2 Status Engine**：Claude Code / Codex 的 hooks 接入 + OSC 7501 兼容解析 + freshness + 子任务 hold + **单一 `presentation resolver`**（working/waiting/blocked(permission/question/auth)/done/failed/idle → 统一字形与 Needs You 计数）；能力标识按 host 广告。
5. **L4 Worktree-native 默认工作台**：左侧 Repo→Worktree 卡片（状态字形/agent/分支/PR）、prompt-first launcher（一次新建多个 agent 并排 race）、每 worktree 独立 pane 布局（Chat/Terminal/Files/Diff/Tests，拖拽分屏并记忆）、prompt composer（队列/打断/一次全发、@model/子 agent、附件/大粘贴转文件）、命令面板/快捷键；重开恢复布局/焦点/scrollback。
6. **L2/L4 Review & Ship**：diff viewer + 行内批注（跨编辑跟行、resolve、**batch send to agent**）、stage/commit（AI 文案）、push（不静默 force）、PR/checks、hook 失败 **Fix with AI**。
7. **L5 门禁首批**：golden E2E（新建 worktree→起 agent→状态字形→diff→commit→Cmd-Q/杀 daemon 重启→恢复现场）、状态解析器不变量测试（单一真相）、组件 fixture 截图基线、第一批 ratchet（禁止新增大文件/热路径同步 I/O/同步 spawn/任意字号）、perf contracts 框架（操作计数，fake clock）、`check:changed` 式受影响检查入口。

**为什么先做**：Orca 文档明说 `add→worktree→agent→watch→diff→ship` 就是整个产品；它效率提升几倍的根因是 daemon 持有的进程与 worktree 对象模型。我们现在“主会话单聊 + 弹窗 + 手动派 Worker”是架构错位；不先立内核，Activity/Bots/Phone/Mission 都会返工。
**解决什么**：关窗/重启/崩溃丢现场；多 Agent 并行不可信；交互像调试台而不是工作台；后续能力无地基。
**验收**：真实仓库 + 真实 Claude/Codex 走完整循环；用本机 Orca 做同样任务对比，步骤/点击/等待不更多；杀 daemon/bridge 后恢复布局与运行中会话；1440/1024/390 无溢出；零控制台错误。

### 阶段 2 · v1.94「可扫读控制面 + 交付闭环」
- **Activity Center + 统一 Needs You**：把 Status Engine / Orchestration / Bots / Workflows 的 attention 汇总成一个 newest-first 收件箱（未读过滤、批量已读、置顶、popover 就地处理、点击跳到精确 pane）；Header 铃铛 + Dock 徽标 + 系统通知（working→idle 才发；按类别/workspace 静音；焦点抑制）。
- **Annotate AI Diff 批量化**（行内评论跨编辑跟踪、一批发回 owning agent、resolve/re-review）+ **Reviewer Agent**（独立上下文按 spec/diff/测试出 verdict）+ **CI 失败/review 评论/merge 冲突自动回到 owning Worker**（失败摘要+日志尾部+相关 diff；最大轮次 + **circuit breaker 3 次** + 预算熔断；超限转 Needs You）+ **交付卡**（逐文件 diff/测试/Reviewer 结论/证据回执/风险 + 合入/提交/PR/回滚/要求修改）。
- **一句话 Mission**：Lead 把目标拆成 2–5 任务的可编辑计划卡（规格/文件边界/验收/依赖/Agent 权限/预估）→ 一键创建 Run/Tasks/Dispatches 并行 Workers（复用 `orchestration` + `session_workers`）→ Worker 提问 Lead 先按计划代答（可审计），决策/高风险升级 Needs You。
- **架构落点 / 门禁**：orchestration DB 化 + coordinator/mailbox/gates 模块化；projection 供 Activity/Needs You；交付卡证据完整性测试；返工熔断/幂等 E2E；真实仓库 3 任务（新功能/修失败测试/并行 issue）E2E。
- **为什么/解决什么**：Orchestrator 验证的返工闭环、Orca 验证的审阅闭环、我们的证据化交付；解决“Worker 完成≠可合入”、review/冲突 ping-pong、待处理散落漏看。

### 阶段 3 · v1.95「T3 级线程、上下文与性能」
- **Thread/Turn 持久化 + Journal**（T3 语义）：thread 跨 provider 进程退出存活；turn 结束≠checkpoint/diff 结算完成；后台启动/发送并跳下一个；scratch thread；同 prompt 多模型；subagent delegate（换 provider/model、独立 worktree、**权限不超过父**、审批显示在父对话）。
- **Portable handoffs + Background compaction + 快问快答旁路**：预算化交接（原请求+最近轮次+关键工具结果；丢 reasoning/原始工具态；省略留引用可检索；新 prompt 永不截断；默认 16k 预算可配；超窗自动新会话）；Orca 式后台压缩（压缩行记录 tokensBefore/After）；“现在怎么样”只喂状态摘要+轻量模型不 resume 长会话；上下文仪表与阈值。
- **权限模式统一 + 能力适配器**：supervised/auto-edits/auto/full-access，按 thread 选/项目覆盖/managed policy 封顶/Remember 可撤销；provider 适配器只读 capabilities；消息/工具/审批统一事件契约。
- **性能契约与基准**：per-surface benchmarks（server/web/wire/startup/cold start/大 state）、操作计数 perf contracts 接入 CI 与 release gate、交替 A/B 对比。
- **为什么/解决什么**：用户原始痛点（长会话询问慢/爆窗）；Orca/T3 的版本级答案；阶段 2 返工多轮更依赖上下文预算；防止性能悄悄退化。

### 阶段 4 · v1.96「Bots / AI 同事 + 团队 OS」
- **Bots**：name/头像/purpose/**纯文件 soul+memory**/skills/automations/folders/群聊/模板（修 Bug/发布/巡检/调研/每日简报…，复活 One-person company 角色）；Home Chat（可中途换 agent/model）；Group Chat（@多个同事）；Connectors（GitHub/Linear/Slack/Webhook 分阶段）；who-can-ask + 权限；可停用保留数据。
- **Routines/Heartbeats + 预算 + 绩效**：定时与事件（PR/Issue/Webhook/CI）触发；预算超限自动暂停；每个 Agent 成功率/耗时/成本/返工次数；**Skill Studio + eval 集 + saved test runs + 回归通过才发布**（Paperclip 第四支柱）。
- **Mission Room 团队视图**：团队名册/任务 DAG/活动流/交付卡/Team 模板 Ready-made teams。
- **为什么/解决什么**：Orca Bots 与 Paperclip 证明“AI 同事/组织/培训”是长期留存与差异化；解决“没有 24/7 在岗成员、纠正不沉淀、成本质量不透明”。

### 阶段 5 · v1.97「离开电脑 & 开放生态」
- **手机/远程**：响应式 PWA 手机页（Home：Sessions/Workspaces/Activity/Unread；文件/diff/审批/Quick Commands/新建 workspace/Hand over/Start agent/用量限额）；配对码/QR/深链 + LAN/Tailscale/自托管；push/Live Activity/widgets；IM（飞书/Telegram 先其一）通知可审批回复；后台服务（launchd/systemd 等价）+ 自动更新。
- **Always-on 韧性**：daemon 常驻；限额/限流/失败自动退避重试、切模型/切账号 + Auto-continue；排队消息一次全发。
- **开放**：outside agents via MCP（外部 Claude/Codex/ChatGPT 读/发起/发消息/等待 thread，权限分级 + 配对码）；guest links；skills hybrid stub + live guide；plugins 市场（manifest 校验/权限审查）；workflows 脚本化 + ask 审批 + 触发；SnapShots/voice/visual replies/MCP apps/triage/secrets/managed policy（按需）。
- **为什么/解决什么**：Orca 手机 Home/Relay、T3 remote/outside agents/guest links、Orchestrator 手机 push 都证明“离开桌面 + 开放控制面”是产品级护城河；解决必须守电脑、错过审批、封闭生态。

---

## 6. 工程门禁清单（我们照抄的“纪律”，适配 Python + React 栈）

1. **单一入口**：`bash scripts/check-changed.sh`（按改动路径选检查、并行、缓存、直接相关测试选择）——本地/agent 提交前唯一命令；`--force` 全量。
2. **基线只减不增**：`config/ratchets/*-baseline.txt`（大文件、同步 I/O、同步 spawn、轮询 timer、任意 px 字号、手写状态映射、raw fetch、window 全局、renderer 热图 selector）；提供 `--prune` 只清陈旧项。
3. **边界检查**：`bridge.py` 行数预算延续但**只减**；进程/模块边界（runtime 不 import UI、renderer 不直接调 fetch、领域模块不互相越过 owner）；`bridge.py` 目标逐步缩为 RPC→HTTP 适配层。
4. **状态不变量**：所有状态字形只能经 `runtime/status_engine.py` 的单一 resolver；禁止组件内写映射（静态检查 + 单测）；hooks/OSC 7501 优先级与 2 分钟 fallback 有测试。
5. **性能契约**：新增 `tests/performance/*.performance.test.py` / `web/src/**/*.performance.test.ts`——只数操作（查询数、事件发布数、渲染帧、listener 数），硬编码期望，fake clock，秒级；CI 独立 job；另有 `web/scripts/perf-budget.mjs` 走查。
6. **视觉/UX 门禁**：tokens.css 唯一来源；组件 fixture 截图（1440/1024/390 × 明暗）；UX rubric 评审输出；禁止硬编码颜色/字号；动效尊重 reduced-motion；后台启动不抢焦点。
7. **Golden E2E**：`web/tests/e2e/golden-*.mjs`（worktree 创建→切换→重启恢复；agent 启动→状态字形→Needs You；diff 批注→发回→重跑；commit→push 前置检查；shell after agent exit），真实 bridge/CLI，零控制台错误。
8. **可靠性门禁注册表**：`docs/reliability-gates.jsonc`（invariant/oracle/evidence/maturity/soak≥100/14 天/0 flake/promotion/demotion），像 Orca 一样把“这个坑不会再回来”写成流程。
9. **测试纪律**：默认用真实运行证明；只保留回退即红、硬编码期望、最便宜唯一层的测试；禁止 mock 断言/复刻生产逻辑/墙钟/真实等待；test anti-pattern 写进我们 CLAUDE.md。
10. **发布节奏**：日更/小步发布 + 每版全量 gate（unittest + check-web + 3 轮 release-gate）+ 部署走查；版本说明以用户收益为标题。

---

## 7. 风险与取舍

- **不要大爆炸重写**：新 runtime 与旧 `bridge.py` 并存，按域迁移（先 worktrees/sessions/events，再 orchestration/workflows/bots），旧 API 保留兼容；每个域迁移有回滚脚本与数据校验（临时 state 演练）。
- **范围克制**：Orca 49k 文件是 9 个月、多人+AI 的产物；我们只抄“内核 + 核心循环 + 门禁”，不抄 20+ adapters、Computer Use、浏览器自动化、插件生态、云 Relay、原生 App。
- **不要用 UI 掩盖地基**：每个阶段先确认 L0–L5 的归属/门禁，再动界面；避免再回到“弹窗堆功能”。
- **安全边界**：daemon socket 仅 0600/同 UID（macOS getpeereid / 文件权限 + token）；不自动 push/merge；force push 仅显式 with lease；插件/worker 权限审查；日志/transcript 脱敏；测试只用临时 state/端口/仓库。

## 8. 立刻开工的 10 件事

1. 阶段 0：合并 v1.90 + v1.92 到 `dev`，开 `feature/v1.93-runtime`。
2. 建 `runtime/` 包：`daemon.py`（endpoint 所有权 + 单实例 + warm reattach）、`state_db.py`（SQLite schema/迁移/备份）、`worktrees.py`、`status_engine.py`、`agent_adapters.py`、`rpc_contract.py`。
3. `agent_chat_host.py` 与 `session_host.py` 收编进 daemon 管理（终端 PTY 走 terminal-host 契约）；App/bridge 重启只重连不丢会话。
4. `office.db` 首批表与迁移：workspaces/worktrees/sessions/threads/turns/events/commands/receipts/layouts；旧 JSON 一次性导入 + 回滚。
5. 状态引擎：Claude/Codex hooks + OSC 7501 解析 + 单一 resolver + 状态字形组件 + 测试。
6. 默认工作台：Worktree 列表卡片 + 新建向导（后台创建、start-from、prompt-first 多 agent）+ 每 worktree 标签/分屏/记忆 + 恢复。
7. Review/Ship：diff 批注与批量发回、commit（AI 文案）、push/PR（force with lease 仅显式）、Fix with AI。
8. 门禁第一批：`check-changed.sh`、ratchet 基线、状态不变量测试、性能契约框架、fixture 截图基线、golden E2E 脚手架。
9. 用本机 Orca 1.4.31x 录制 3 个对照任务脚本（add→worktree→3 agents race→diff→ship、长会话中断恢复、审批处理），作为阶段 1 验收基线。
10. 阶段 1 收口后发布 v1.93，再进入阶段 2。

---

### 证据索引（本轮实际读取）
- Orca：`AGENTS.md`、`docs/STYLEGUIDE.md`、`docs/styleguide/ux-rules.md`、`ux-review-rubric.md`、`native-chat.md`、`docs/development.md`、`.github/CONTRIBUTING.md`、`package.json`、`config/max-lines-baseline.txt`、`config/reliability-gates.jsonc`、`config/scripts/preflight/changed-checks/check-changed.mjs`、`config/scripts/static-analysis/ratchets/source-budget/check-max-lines-ratchet.mjs`、`config/scripts/static-analysis/process-boundaries/check-import-boundaries.mjs`、`docs/agents-md-refs/test-antipatterns.md`、`.github/workflows/performance-contracts.yml`、`config/ast-grep/rules/**`、`src/main/daemon/AGENTS.md`、`src/main/daemon/endpoint/publication/daemon-endpoint-ownership.ts`、`native/orca-terminal-host/README.md`、`src/packages/process-host/README.md`、`src/main/agent-hooks/README.md`、`src/main/agent-hooks/server/program-status/hook-precedence.ts`、`src/shared/program-status/protocol.ts`、`src/shared/program-status/presentation.ts`、`src/shared/agent-session/conversation-context/agent-session-compaction.ts`、`agent-session-continuation.ts`、`src/main/runtime/orchestration/coordinator/coordinator.ts`、`db/dispatch-context/dispatch-circuit-breaker.ts`、`src/renderer/src/store/AGENTS.md`、`src/renderer/src/components/native-chat/composer/AGENTS.md`、`src/main/notifications/*`、GitHub tree API（49,430 文件统计）与 releases API（v1.4.305–316 日期）。
- Orca 产品文档：`docs/site/content/docs/{index,first-session,activity,notifications,mobile,model/agents-sessions,model/session-restore,model/worktrees,model/multi-repo-projects,bots/index,bots/use-cases,bots/security,agents/native-chat,agents/hooks-memory,cli/orchestration,cli/skills,review/annotate-ai-diff,review/commit-push,plugins/overview}.mdx`。
- T3 Code：`README.md`、`docs/README.md`、`docs/internals/{00_glossary,01_architecture,16_performance-regressions}.md`、`docs/user/{thread-sidebar,composer,subagents,permission-modes,portable-handoffs,workflows,outside-agents,remote-access,guest-links,mobile-notifications,activity-log,html-renders,snap-shot,triage,background-service}.md`。
- 补充：Paperclip、Orchestrator.inc、Emdash、Muse4AI、ai-employees、awesome-agent-orchestrators README。
