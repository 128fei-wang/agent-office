# Agent Office × Orca 对齐开发计划（2026-12-16 修订）

> 依据：`docs/ORCA_ANATOMY.md`（本机 Orca 1.4.310 + 公开源码 `stablyai/orca` 解剖）、`docs/DEVELOPMENT_RULES.md`（用户 2026-12-16 强制规则）、当前 Agent Office 基线（v1.72.0，P3-1/2/3 已合入）。
>
> 本计划取代“只按功能清单逐项堆叠”的旧推进方式：**先对齐 Orca 的运行时/工作区模型/交互体验，再补齐功能面与生态**。每一步都必须是可运行、可验收的产品增量；不把 30% 说成 100%。

---

## 0. 目标与“补齐”的定义

用户目标原话：**“与 Orca 一致，窗口信息、代码输入方式、反馈作业标准都要达到生产力一致的功能，要比 Orca 做得更加好用。”**

验收要同时满足三层：

1. **功能对齐**：Orca 的核心对象模型与日常主流程可用：多 Agent 会话、隔离 worktree/多仓工作区、监督编排、权限审批、队列/追问、diff 审阅、Git/PR、远程/多机、移动/通知、自动化/工作流、GitHub/Linear/Jira 任务、Skills/MCP/Plugins、会话恢复。
2. **体验对齐**：主工作区是一个统一、安静、可预期的生产力界面：单一入口、清晰信息层级、可切分面板、内置编辑器/终端/会话、命令面板/快捷键、loading/error/empty/恢复态、桌面与移动端一致；不是 14k 行单文件上叠加补丁脚本。
3. **工程与信任对齐**：真实运行证据、确定性测试、E2E golden journeys、性能/可访问性/可恢复性门禁；用户关窗/重启/断线不丢 Agent 与工作；“能跑”与“已完成”区分清楚。

---

## 1. 从 Orca 解剖得出的五个根因判断

1. **Orca 先有运行时，后有入口**：Electron 桌面、Web、Mobile、CLI、Bots 共享同一套 runtime RPC 与持久状态；Agent Office 目前是“前端静态页 + 单个 Python bridge + 一次性 CLI 子进程”，入口与运行时耦合，窗口/桥接重启会打断工作。
2. **持久化是默认值**：Orca 由后台 daemon/process host 持有 PTY 与 Agent 会话，Cmd-Q/更新/崩溃后仍可恢复；Agent Office 目前无后台会话宿主，coordinator 每轮冷启动一次性进程，上下文靠状态 JSON + 线程摘要拼接。
3. **结构化会话优先、终端兜底**：Orca 对 Claude/Codex 等 20+ Agent 有结构化 chat 适配、终端↔chat 互通、fork/plan/side/usage 限流自动继续；Agent Office 仍依赖日志解析和一次性 worker。
4. **工作区是第一等对象**：Orca 的 worktree 具备分支/基线/setup/保留/清理/多仓 Task Folder/资源管理；Agent Office 有 worktree 与复用/子 worktree/文件夹项目，但缺多仓同步、`orca.yaml/.worktreeinclude`、资源管理与干净清理策略。
5. **交互与工程门禁决定“好用”**：Orca 有设计令牌 + shadcn 组件 + 设计系统门禁 + golden E2E + fixtures 截图 + lint/typecheck/ratchet；Agent Office 的 `work.html` 已 14,009 行（内联补丁、`window.fetch` 包装、多套增强调度器），`bridge.py` 16,751 行，靠自写测试撑质量，已出现 flaky、超时续作、误报等可靠性问题。

---

## 2. 当前基线（2026-12-16 审计）

| 项 | 现状 |
|---|---|
| 已发布版本 | **v1.72.0**（2026-12-15，tag 已推送；S1–S9 3/3，449 项 Python 测试、45/45 浏览器页；真实复合任务通过） |
| P3 已合入 | P3-1a 远程/配对 Worker 后端（`remote_hosts.py` + `--on` 中继）、P3-1b `work.html` 远程主机/配对/setup UI、P3-2a 多 Run 群发/线程/邮箱后端、P3-2b 多 Run UI、P3-3 资源生命周期/自动释放/release/abandon/worktree 账本 |
| P3 未完成 | P3-4 移动审批/推送/离线；P3-5 一键 Commit/Push/PR + PR 看护；P3-6 Durable Workflows + 触发 + 人工 Ask；P3-7 Goals；P3-8 控制面 UI 补齐（gate 收件箱、等待徽标、DAG、归档历史、移动验收） |
| P4 未开始 | MCP/Host CLI、内嵌预览/标注/SnapShots、多仓项目（P4-3）、检查点回溯、多机均衡、更多 Agent、性能/可访问性/诊断打磨 |
| 核心规模 | `bridge.py` 16,751 行、`orchestration.py` 5,204 行、`work.html` 14,009 行、`src/session.js` 1,181 行；无 Electron/daemon/原生终端宿主；467+ 项 Python 测试与浏览器自检为当前主要防线 |
| 当前协调者 | `run-3d267df5305c` 主协调者会话 idle，P3-3 已验收，待按新计划重定向；不删除历史 Run/任务 |

---

## 3. 关键变更确认（按用户规则，执行前需确认）

以下属于“关键变更”，在用户确认前只做文档、审计与不改变架构的准备工作：

| # | 变更 | 选项 | 建议 |
|---|---|---|---|
| K1 | **前端技术栈** | A：保持零构建（原生 ES modules + 静态资源），把 `work.html` 拆成模块化 `src/workspace/*`；B：按规则模板迁移 **React 18 + TypeScript + Vite + pnpm + Zustand**（若追求与 Orca 同架构，进一步选 Electron 或 Tauri/Web） | 先确认：若以“小白易用 + 长期可维护 + 与 Orca 同生产力”为目标，**B（React+TS+Vite+pnpm）长期更稳但需一次受控重写**；A 可立即启动、风险低但组件规模到 Orca 级别仍会受限。默认建议：**先做 Step 0 规划，待你确认 A/B 后执行 Step 1**。 |
| K2 | **分支模型** | 从当前 `feat/mission-delivery` 迁移到 `feature/xxx → dev → main`；释放 `main` 只接收发布合并 | 需要确认迁移时机与协调者工作区基线切换（避免打断进行中的 P3 Worker） |
| K3 | **主工作区/后端重构授权** | 授权把 `work.html` 14k 行与 `bridge.py` 16.7k 行按模块拆分（保留旧文件/兼容入口，不删除）；或先只做新模块增量 | 必须明确授权范围；遵守“禁止删除文件、禁止升级主版本、禁止未授权重构” |

> 确认前可立即执行：Step 0（文档、规则、基线审计），以及不改结构的测试/文档修复。

---

## 4. 分阶段开发任务计划

### Step 0 — 规则、解剖与基线（本次已完成，不改产品行为）

| ID | 任务 | 产出 | 验收 |
|---|---|---|---|
| S0-1 | Orca 深度解剖 | `docs/ORCA_ANATOMY.md`（本地 1.4.310 + `stablyai/orca` 源码证据） | 架构/领域模型/功能面/核心技术/差距表齐全，路径与版本可追溯 |
| S0-2 | 用户规则写入开发计划 | `docs/DEVELOPMENT_RULES.md` + 主计划 §8 + `CLAUDE.md` 索引 | 项目概述/环境/规范/流程/边界沟通完整；与真实零构建栈的适配明确 |
| S0-3 | 对齐计划 | 本文件 `docs/ORCA_ALIGNMENT_PLAN.md` | 依赖顺序、验收、确认门、旧 P3/P4 映射清晰 |
| S0-4 | 基线盘点 | 本文 §2 + 真实测试/目录/行数记录 | 数据来自实际命令输出，不用旧数字 |

### Step 1 — 主工作区架构与交互重构（P0；目标：窗口信息/代码输入/反馈标准）

> 对应 Orca 的 Renderer 组件化 + 设计系统 + 三栏/分屏工作区。**在 K1 确认后选择 A 或 B 方案**。

| ID | 任务 | 范围 | 验收 | 估时 |
|---|---|---|---|---:|
| S1-1 | 前端模块边界（A 方案）或 React/TS 骨架（B 方案） | 拆分 `work.html` 内联脚本为单一入口 + `src/workspace/{store,api,views,stream,composer,inspector,modals,review,remote,threads}`；消除 `window.fetch` 包装、多套 `scheduleEnhance`、重复 DOM 注入；旧 ID/路由/深链兼容 | 无内联补丁脚本；`work.html` 仅壳与挂载点；既有浏览器自检 + 新增 golden 交互全绿；静态/单测/门禁通过 | 2–3d（A）/ 5–7d（B） |
| S1-2 | 设计系统与信息架构 | 对齐 Orca/Apple 令牌：间距/字号/颜色/圆角/暗亮主题/密度；统一左侧运行/项目列表、中间实时流/会话、底部 composer/状态栏、右侧 Files/Changes/Source Control/Review；`Needs You` 徽标与焦点管理；空/加载/错误/断线状态；命令面板 Quick Open（跳 Run/文件/面板）与键盘快捷键 | 1440/390 截图核对；无横向溢出；关键交互键盘可达；会话流信息层级清晰（工具日志可折叠、错误可行动）；浏览器自检覆盖 | 2d |
| S1-3 | 统一代码输入与审阅 | 在主工作区内集成文件编辑（Workbench 编辑器迁入或内置轻量编辑器，保留 Workbench 兼容）、终端面板（xterm 已内置）、Chat/终端切换、diff 范围切换/行内评论回流、push/commit 二次确认；拖拽/`@` 引用/草稿保留；队列/Steer 与权限模式在同一 composer | 真实浏览器流程：打开 run → 编辑文件 → 保存 → 看 diff → 行内评论 → Worker 回复；不离开 `work.html`；端到端自检 + 人工截图核对 | 2–3d |

### Step 2 — 执行底座：可恢复会话与结构化 Agent（P0）

| ID | 任务 | 范围 | 验收 | 估时 |
|---|---|---|---|---:|
| S2-1 | 后台会话/进程宿主（daemon/process host） | 把 Agent/PTY/runner 从 bridge 生命周期解耦：独立进程持有 worker 进程与 PTY/日志；bridge/窗口重启后 warm reattach；停止证明/释放证明；会话恢复（run、打开面板、滚动缓冲、状态） | 杀 bridge/重启应用后运行中的 worker 继续跑并可重新接管；重启恢复布局/记录；停止/释放失败不谎报；故障注入测试 | 3–4d |
| S2-2 | 结构化会话适配层 + 持久 resume | 统一 Agent 启动器/适配协议：Claude `stream-json`/SDK、Codex JSON/stream、终端兜底；持久 session id/resume；事件流式推送（SSE 替代纯轮询）；上下文压缩/线程摘要；失败重试复用会话 | 真实 Claude 与 Codex 各自多轮对话/worker 运行、bridge 重启后 resume 继续；事件延迟/丢事件测试；模型/effort/权限按能力返回 | 3–4d |
| S2-3 | RPC/API 契约与幂等恢复 | 定义并校验 API/事件 JSON schema（stdlib 可实现），统一错误码/回执/幂等 request-id/重放；客户端单一 client；兼容旧接口 | 契约测试；重复提交不重复执行；越权/非法输入明确 4xx；旧客户端兼容 | 1.5–2d |

### Step 3 — 工作区模型对齐（P1）

| ID | 任务 | 范围 | 验收 | 估时 |
|---|---|---|---|---:|
| S3-1 | 多仓项目与 Task Folder | 父目录扫描/显式成员多仓项目；创建时为每个仓生成同分支 worktree 与共享根目录；非 Git 成员链接；统一 Source Control/diff/批量 commit/PR rollup；per-repo remote/base branch | 两仓临时项目 E2E；多仓同步创建/清理/提交；不丢未合并改动；与 Orca 文档行为一致 | 2–3d |
| S3-2 | `orca.yaml` / `.worktreeinclude` / 放置语义 | 项目 setup 声明（setup/run/保存策略）、gitignored 共享文件复制/链接、base-branch、new-child/new-top-level/attach-existing/retry-of 语义、worktree 资源账本与保留分支清理、自动释放策略 | 配置文件解析/校验；setup 只按策略执行；清理保护未合并提交；现有 P3-3 资源测试兼容 | 2d |
| S3-3 | 检查点与回溯 | 关键轮次 worktree checkpoint/回滚（类似 Orca/T3 SnapShots 基础）；拒绝有共享写入风险的回滚；记录审计 | 创建/恢复/清理检查点；未提交改动不丢失；浏览器/CLI 自检 | 1.5d |

### Step 4 — 控制面 UI、审阅闭环与协作（P1；含原 P3-8/P3-5 扩展）

| ID | 任务 | 范围 | 验收 | 估时 |
|---|---|---|---|---:|
| S4-1 | 控制面 UI 补齐（原 P3-8） | Gate 收件箱与回答/拒绝；Needs You 集中视图；Worker 实时输出/等待人类提示徽标；任务依赖 DAG 图；Run 归档/移除历史；多 Run 邮箱/线程/未读；队列消息管理（已有能力接入主界面） | 桌面 1440/移动 390 浏览器自检；真实 bridge E2E；从收件箱直接处理 gate/追问/停止 | 2–3d |
| S4-2 | Commit/Push/PR + PR 看护（原 P3-5） | 从 diff 生成 commit message、commit/push 确认、创建 PR（临时远端/gh/git 抽象）；PR 看护：CI/评论/冲突轮询或 webhook → 唤醒对应 Worker/协调者继续修复；不自动合并除非显式配置；PR rollup | 临时远端/模拟 GitHub 测试；模拟 CI 失败/新评论唤醒 Worker 并修复合入；冲突不乱合；push 仍需 confirm | 3d |
| S4-3 | 移动审批与通知（原 P3-4） | 移动端响应式/PWA 的 Needs You 收件箱：回答 gate、批准/拒绝、继续/停止、编辑排队消息；本机通知/Web Push（可选）；离线草稿队列与重连恢复；安全 token/配对 | 390px 全流程浏览器自检；离线恢复；通知到达；无权限拒绝；令牌不落日志 | 3d |
| S4-4 | Durable Workflows + 触发 + 人工 Ask（原 P3-6） | 标准库持久工作流：agent/code step、ask（选项/必填理由）、schedule/webhook/PR 触发、checkpoint/resume、并发池、超时/取消/重试、幂等 key；UI 运行列表/问题收件箱；与 Run/Task 联动 | 重启恢复 checkpoint；幂等多次启动只建一个；定时/webhook/PR 触发；人工作答继续；取消/超时测试 | 4d |
| S4-5 | Goals 完成标准（原 P3-7） | Run 完成标准（文本+校验命令/证据）；未满足自动继续到上限；满足后给证据结束；pause/resume/clear；防死循环；与证据/测试联动 | 未满足自动迭代/达到上限停止；满足后停止并附证据；pause/resume；防止无限循环测试 | 1.5d |

### Step 5 — 多机、远程与移动端完整化（P1/P2）

| ID | 任务 | 范围 | 验收 | 估时 |
|---|---|---|---|---:|
| S5-1 | 远程 Server / SSH / 主机放置补齐 | 对齐 Orca `orca serve` + 配对访问链接 + Tailscale/LAN 直连/中继；SSH 主机运行时；项目 setups/主机列表/`--on` 放置（P3-1a/b 已有基础）；远程 worker federation（dispatch 寻址、邮件、停止证明）；云端 VM 放置适配器（可后置） | 本机模拟两台主机 E2E；远程 worker 启动/读取/停止/续作；失败不误重试；凭据不进日志；权限拒绝明确 | 3–4d |
| S5-2 | 多机迁移与离线队列 | 线程/对话+未推送提交/未提交改动迁移到另一台机器；拒绝冲突/脏状态；离线队列恢复；按连接/资源偏好分配新 Run | 本机双环境模拟迁移不丢改动；冲突拒绝；离线入队重连恢复 | 2–3d |
| S5-3 | 移动 E2EE/推送（若自建移动端） | 与远程 runtime 的认证/E2EE 通道、推送/实时活动、离线审批；Web 优先或轻量原生壳按确认范围执行 | 配对/加密/断线重连/防重放测试；手机宽度真实流程 | 2–4d |

### Step 6 — 生态、集成与扩展（P2）

| ID | 任务 | 范围 | 验收 | 估时 |
|---|---|---|---|---:|
| S6-1 | GitHub / Linear / Jira 原生任务 | 任务列表/搜索/详情视图；从 issue 创建项目/Run 并带入上下文；PR 与 issue 关联；凭据安全存储 | mock/真实 API 测试；从 issue 开 Run 端到端；失败/限流/无权限明确反馈 | 2–3d |
| S6-2 | Automations / Bots / Webhooks | 定时/Webhook/PR/检查失败触发；Bot 入口（先本机 Webhook/CLI，再考虑 Slack/Linear/GitHub connector）；Markdown 记忆（SOUL/MEMORY）；Needs You 才通知；触发日志与审计 | 定时触发/重启恢复/幂等；模拟 webhook/PR 触发 Run/Workflow；权限/密钥隔离；不重复执行 | 3–4d |
| S6-3 | Skills / MCP / Plugins | 版本化内置 skills 指南（`orchctl`/编排/桌面操作）；Agent 可发现并加载；MCP server 管理（全局/项目覆盖/继承）；插件清单与权限边界（先本地目录，后市场） | 新 Agent 通过 skill 完成编排；MCP 启动/调用/拒绝越权；不硬编码密钥 | 2–3d |
| S6-4 | 内嵌浏览器 / Design Mode / Snapshots + 桌面自动化 | 内嵌预览面板与本地端口访问；元素标注/截图进入 composer/评论；浏览器 Design Mode 复制 HTML/styles/selector；桌面窗口截图+辅助功能文本（按平台）；移动模拟器/Computer Use 视需求后置 | 临时网页预览/端口转发/标注注入任务；文件越界仍只读；浏览器自检 | 3–4d |
| S6-5 | 更多本机 Agent 与模型目录 | 探测本机已装 Agent（Claude/Codex/Gemini/OpenCode/… 有则接入，不虚构）；结构化适配优先、终端兜底；模型/effort/权限能力目录与不可用提示；用量/多账户/vault 安全存储 | 探测/启动/切换/能力错误测试；真实已装 Agent 冒烟；无密钥落盘明文 | 2–3d |

### Step 7 — 工程门禁、体验度量与发布（贯穿全程）

| ID | 任务 | 范围 | 验收 |
|---|---|---|---|
| S7-1 | 契约与静态门禁 | 若引入 Node 工具链：ESLint/Prettier(或 oxlint/oxfmt)+TypeScript strict；统一 lint/typecheck；Python 仍 check.sh+unittest；禁止新增无门禁大文件（行数预算/模块依赖边界） | CI/本地一键 `check` 全绿；新增代码必须过类型与 lint；`work.html`/`bridge.py` 行数只减不增 |
| S7-2 | Golden E2E 与 fixtures | 关键用户旅程（新建 Run→任务→Worker→审批→审阅评论→合入；远程主机；移动审批；PR 看护；工作流恢复）进入 golden 浏览器测试；组件/页面截图 fixture；不依赖真实用户数据 | 每个 Step 增加对应 golden；S1–S9 3/3 轮保持全绿；截图可复现 |
| S7-3 | 性能/可访问性/真实用户走测 | 首屏/交互性能预算、长时间运行内存/日志上限、键盘与读屏基线、中文/英文文案一致；至少一轮非技术用户任务走测（记录完成率、人工介入次数、等待时间） | 预算门禁；可访问性检查；走测记录与缺陷清单关闭 |
| S7-4 | 版本与发布 | v1.73.0（P3 对齐完成）→ v1.74+ 各 Step 交付 → v1.80.0 完整产品化；每版更新 CHANGELOG/ACCEPTANCE/GLOBAL_CHECK，跑 release-gate 3/3，推送 tag | 版本号只在发布时升级；每版真实运行证据齐全 |

---

## 5. 与现有 P3/P4 任务的映射（不重复建设）

| 旧任务 | 新归属 |
|---|---|
| P3-1（远程/配对） | 已完成 P3-1a/b 合入；补齐部分并入 **S5-1**（SSH/云/E2EE/federation 完整化） |
| P3-2（多 Run 群发/线程/邮箱） | P3-2a/b 已合入；UI 收件箱与 Needs You 并入 **S4-1** |
| P3-3（资源生命周期） | 已合入；多仓资源/清理策略/checkpoint 并入 **S3-1/S3-2/S3-3** |
| P3-8（控制面 UI 补齐） | **S4-1**（并吸收 S1-2 设计系统/信息架构成果） |
| P3-4（移动审批） | **S4-3**（Web/PWA 优先，原生/EE2E 见 S5-3） |
| P3-5（Commit/Push/PR + 看护） | **S4-2** |
| P3-6（Durable Workflows） | **S4-4** |
| P3-7（Goals） | **S4-5** |
| P4-1（MCP/Host CLI） | **S6-3**（并与 S2-3 API 契约联动） |
| P4-2（内嵌预览/标注/SnapShots） | **S6-4** |
| P4-3（多仓文件夹项目） | **S3-1**（提前到 P1，Orca 日常核心） |
| P4-4（检查点/回溯） | **S3-3** |
| P4-5（多机均衡/迁移/离线） | **S5-2** |
| P4-6（其余 Agent/自动化） | **S6-5 / S6-2** |
| P4-7（性能/可访问性/打磨） | **S7-1/S7-3** |

旧计划中的“已完成 P1/P2/P3 子项”保留；本计划是下一阶段的执行主线，旧计划作为历史记录与细节参考。

---

## 6. 每步执行流程（严格遵守用户规则）

1. **计划**：每个 Step 开始前写清任务范围/非目标/验收/风险（必要时更新本文件）；复杂任务先给计划再动手。
2. **分支**：用户确认分支迁移后，`feature/<step-id>-<slug>` 从 `dev` 切出；当前过渡期从集成分支切出并在完成后合入，禁止直接提交 `main`。
3. **实现**：遵守 `docs/DEVELOPMENT_RULES.md`；不删除文件、不做未授权重构、不升级主版本；改动最小可回滚。
4. **验证**：
   - 单测覆盖新增/修复逻辑；
   - 浏览器/真实 bridge 集成验证关键流程（新 UI 必须有真截图/DOM 证据，不能只写静态断言）；
   - 全量测试与发布门禁（到发布节点）3/3 轮；
   - 由主协调者验收并合入，不以“Worker 说完成”作为完成。
5. **复盘与文档**：更新本计划进度表、`CHANGELOG.md`/`ACCEPTANCE.md`；发现计划偏差先改计划再改代码。

---

## 7. 近期可执行 Backlog（按顺序）

1. **用户确认 K1/K2/K3**（前端栈、分支迁移、重构授权）。
2. **Step 0 收尾**：把规则写入 `CLAUDE.md` 索引；把主协调者与 Worker 的 prompt 规则同步到新规则（禁止未授权重构/删除/主版本升级；复杂任务先出计划）；清理/归档旧 P3 待办避免与新计划重复。
3. **S1-1 前端模块化**（选 A 或 B 后执行）：
   - 先做 `src/workspace/` 目录与单一入口、移除 `window.fetch` 包装与重复增强脚本；
   - 以现有 45 浏览器页 + session_ui 测试为兼容护栏，逐步迁移会话流/队列/权限/diff/远程/子线程等补丁脚本到模块视图；
   - 产出基线：`work.html` 行数持续下降、无内联脚本、交互一致性测试通过。
4. **S1-2 设计系统/信息架构** 与 **S1-3 统一代码输入/审阅**（与 S1-1 并行或紧随）。
5. **S2-1/S2-2 会话与进程底座**（先把可恢复与持久 session 做实，否则后续体验都是纸面）。
6. 依次进入 S3（工作区模型）、S4（控制面/PR/移动/工作流/Goals）、S5、S6、S7。

---

## 8. 进度记录

| 日期 | 步骤 | 结果/证据 |
|---|---|---|
| 2026-12-16 | Step 0（S0-1/S0-2/S0-3/S0-4） | 完成 `docs/ORCA_ANATOMY.md`、`docs/DEVELOPMENT_RULES.md`、本计划；基线扫描：`bridge.py` 16,751 行、`orchestration.py` 5,204 行、`work.html` 14,009 行；P3-1/2/3 已合入（见 git log）；K1/K2/K3 已由用户确认（推荐方案：React 18+TS+Vite+pnpm+Zustand，暂不上 Electron；迁移 `dev` 分支；分阶段重构） |
| 2026-12-16 | S1-1（第一波并行推进） | 建立 pnpm/React/TS/Vite/Zustand 脚手架 `web/`（`package.json`、`pnpm-lock.yaml`、tokens、API client、Zustand store、contracts、App 壳、基础测试）；创建 `dev` 分支并迁移工作基线。**4 个 Codex Worker 在独立 feature worktree 真正并行开发并合入 dev**：W1 `feature/workspace-shell`（顶栏/状态栏/侧栏/移动抽屉，21 测）、W2 `feature/workspace-stream`（会话流/Gate 审批卡片/子线程时间线，20 测）、W3 `feature/workspace-composer`（Composer 队列/路由/权限 + 新建运行弹窗，20 测）、W4 `feature/workspace-inspector`（文件树/预览/Changes/Diff/行内评论/Push 确认 + E2E harness，21 测）；合并后 `pnpm typecheck`、`pnpm test` 73/73、`pnpm lint`、`pnpm format:check`、`pnpm build`、`pnpm test:e2e`（桌面 1440 + 移动 390 mock bridge）全部通过。旧 `work.html` 入口暂未切换（待 S1-2/S1-3 补齐并做旧功能对照后接管，保留回退），不把本步说成入口已交付 |
| 2026-12-16 | S1-1 第二波（4 个 Codex 并行）+ 集成收口 | 4 个独立 feature worktree 并行并合入 `dev`：W5 `feature/workspace-queue-history`（`QueuePanel` 筛选/编辑/取消/立即发送、`RetryDialog`、`HistoryModal`、SessionStream 入口）、W6 `feature/workspace-remote`（主机/配对与设备/项目 Setup/Worker 放置四 tab、NewRunModal 按 `permissionModes` 能力禁用/回退/409 中文提示）、W7 `feature/workspace-serve-e2e`（`serve.py` 新增 `/workspace/` 试验入口、`scripts/check-web.sh`、`tests/test_serve_web.py`、`web/tests/e2e/real-bridge.mjs`）、W8 `feature/workspace-mailbox`（`MailboxModal` 多 Run/线程/优先级/未读/已读、`docs/WEB_PARITY_AUDIT.md`）。**主线程验收修复**：队列面板被 flex 挤压裁切（`flex:0 0 auto`）；`store.selectRun` 改为先 `api.useRun` 成功再切换、`createRun` 绑定当前 Run；移动端（≤920）Inspector 抽屉 + 顶栏审查入口；侧栏移动抽屉焦点进入/陷阱/归还；NewRunModal Escape 单监听；小屏默认折叠队列与路由覆盖、隐藏刷新按钮；顶栏新按钮改内联 SVG。**验证**：`pnpm typecheck`、`pnpm test` 20 文件/137 项、`pnpm lint`、`pnpm format:check`、`pnpm build`、mock E2E（1440/390）全部通过；真实 bridge 可写 E2E（临时 bridge+serve.py+/workspace/）通过：新建运行、真实 Gate 审批、文件/Diff、POST /messages 入队、队列面板、邮箱 `/mailbox`、主机 `/hosts`、历史 `/history`、刷新持久化、390px 移动 Inspector；截图人工复核（临时目录，不入库）；Python 全量 `unittest discover -s tests` 489 项通过/1 跳过；`scripts/check.sh` 通过。**未完成/诚实边界**：默认入口仍是旧 `work.html`，新入口为 `/workspace/` 试验路径；真实 bridge 的队列编辑/取消/立即发送、Retry 实际重试、邮箱已读/切换绑定、配对码/设备审批/Setup 保存、远程配置保存尚未做真实浏览器 E2E；统一 Modal 基础组件、移动审批/推送/离线、旧版 Markdown/Workbench 链接等见 `docs/WEB_PARITY_AUDIT.md` |
| 2026-12-16 | S2-1a + S1 收口第三波（4 个 Codex 并行）+ 集成验收 | 4 个独立 feature worktree 并行并合入 `dev`：W9 `feature/session-host`（**S2-1a 独立会话/进程宿主** `session_host.py` 3104 行 + `tests/test_session_host.py` 16 项 + `docs/SESSION_HOST.md`：loopback HTTP + 0600 token、独立 wrapper 进程与进程组、daemon 被 SIGKILL 后子进程继续运行/新 daemon 接管、增量日志、exit 证据、SIGTERM→SIGKILL 停止证明、超时、`requestId` 幂等、`releaseProof`、env 不落盘、PID 复用身份校验；**尚未接入 bridge/orchestration**）、W10 `feature/workspace-modal-a11y`（新建 `components/modal/Modal.tsx`：portal/焦点陷阱/栈式 Escape/滚动锁/焦点归还/busy，迁移 NewRun/Remote/Mailbox/History/Retry/PushConfirm，GateCard push 二次确认焦点管理，移动端控件触控目标；新增 14 测）、W11 `feature/workspace-e2e-writes`（抽离 `real-bridge-harness.mjs`，新增 `real-bridge-writes.mjs` 真实写入 E2E：队列编辑 PATCH/立即发送 202/取消 DELETE、失败 Worker 真实 Retry 201 新 dispatch+`retryOf`/`handoffId`/`newInstruction`/model、邮箱单条+全部已读与多 Run `use`/`current` 切换、远程配置保存/配对码生成与倒计时/设备 claim 后 UI 批准·撤销·拒绝/项目 Setup 读取、接入 `scripts/check-web.sh` 与 README）、W12 `feature/workspace-parity-controls`（顶栏 Workbench 链接 `/workbench.html`、暂停/继续调度调用 `/pause`·`/start`、邮箱未读徽标与 `refreshUnread`、子线程停止按钮+二次确认+停止证明展示、Composer 优先级 low/normal/high/urgent 透传 payload、移动端 40px 触控目标；新增 22 测）。**主线程验收修复**：邮箱弹窗已 `useRun` 后 `selectRun(runId,true)` 跳过重复绑定（少一次幂等 POST /use）。**验证**：`bash scripts/check-web.sh` 全绿：typecheck、lint、build、`pnpm test` 21 文件/174 项、mock E2E、`real-bridge.mjs`、`real-bridge-writes.mjs`（全部真实写入断言通过、无页面异常/控制台错误）；截图人工复核（临时目录，不入库）；Python 全量 `unittest discover -s tests` 505 项通过/1 跳过（含 session_host 16 项）；`bash scripts/check.sh` 通过。**未完成/诚实边界**：session_host 未接入现有 bridge/coordinator/worker/PTY；Step 2 S2-2 结构化适配与持久 resume、S2-3 契约/幂等 API 未做；Step 3–7 未开始；真实写 E2E 未等待远程配对码 60 秒过期，Setup/Worker 放置 UI 仍只读（Setup 写入通过真实 API 构造前置条件），移动端审批/推送/离线未做；旧 `work.html` 仍是默认入口，新入口仍为 `/workspace/` 试验路径；旧功能 parity 剩余项见 `docs/WEB_PARITY_AUDIT.md` |
| 2026-12-16 | S2-1b + S1 收口第四波（4 个 Codex 并行）+ 集成验收 | 4 个独立 feature worktree 并行并合入 `dev`：W13 `feature/session-host-coordinator`（**S2-1b**：`_run_coordinator_turn` 改由 `session_host` 执行，run 持久化 `coordinatorSessionId` 等字段；bridge 被 `SIGKILL` 后新 bridge 重新接管仍在运行的协调者轮次并只收尾一次，消息队列 `delivering` 重绑不重复执行；`_interrupt_coordinator_turn` 仅在宿主 `stopProof.confirmed` 时确认，旧无 session 数据回退 `recovered`；新增 `tests/test_coordinator_session_host.py` 6 项真实进程测试 + 1 项 PID 身份格式回归；`docs/SESSION_HOST.md` 更新；worker runner/PTY 尚未接入）、W14 `feature/workspace-stream-sidebar`（安全 Markdown 解析器 `utils/markdown.ts` + `MarkdownMessage` 渲染：标题/段落/粗斜体/行内代码/围栏代码+复制/列表/引用/分隔线/仅 http(s)/mailto 链接，原始 HTML 文本化，无 `dangerouslySetInnerHTML`；SessionStream 消息/协调者/任务文本渲染 Markdown；侧栏按工作区分组可折叠、Run 未读徽标、当前 bridge Run 条、版本信息；新增 27 测）、W15 `feature/workspace-reply-context`（邮箱消息“回复”按钮 → 关闭弹窗并在 Composer 显示回复上下文条，透传 `threadId`/`parentMessageId` 到发送 payload，清除/发送成功/失败保留语义与 390px 样式；新增 15 测）、W16 `feature/workspace-e2e-controls`（新增 `real-bridge-controls.mjs` 真实 E2E：暂停/继续调度真实 `/pause`·`/start` 200 与状态持久化、真实子线程停止 `POST /stop` 200 + `stopProof.confirmed` + 实际进程消失、真实 Push 到临时裸远端（取消不发请求/确认 200/裸仓收到提交/409 失败重试）、真实审阅评论 `POST /comments` 201 + 投递回执；接入 `scripts/check-web.sh` 与 README）。**主线程验收修复**：真实 E2E 暴露的 `session_host` 并发竞态（`_LIBPROC` 初始化未加锁导致偶尔回退 `ps` 时间格式）与退出瞬间 procStart 格式混用误判 `exited_unknown`（进程平台专用身份不可读时不再回退 `ps`；wrapper 仍在收尾时状态为 `stopping` 而非 `exited_unknown`）；真实 E2E 暴露的侧栏空绑定 `GET /current` 404 噪音（store 维护 `currentBridgeRunId` 并持久化，App 传给 Sidebar 避免无绑定探测）；mock bridge 增加 `/current` 路由。**验证**：`bash scripts/check-web.sh` 全绿：typecheck、lint、build、`pnpm test` 24 文件/217 项、mock E2E、`real-bridge.mjs`、`real-bridge-writes.mjs`、`real-bridge-controls.mjs`；Python 全量 `unittest discover -s tests` 512 项通过/1 跳过（含 session_host 16 + coordinator session host 7 项；协调者压力复跑 6/6 通过），无残留 session_host daemon；`bash scripts/check.sh` 通过；截图人工复核（临时目录，不入库）。**未完成/诚实边界**：S2-1b 仅覆盖 coordinator 轮次，worker runner/PTY 尚未接入；S2-2 结构化 Agent 适配/持久 resume、S2-3 统一契约未做；Step 3–7 未开始；旧 `work.html` 仍是默认入口（新入口 `/workspace/`）；Markdown 不支持表格/图片/完整 CommonMark；回复不推断原发件目标/优先级；侧栏缺 `workspaceName` 时按 workspaceId 分组；移动审批/推送/离线、群发路由、手工线程字段、任务 DAG 等仍待做，详见 `docs/WEB_PARITY_AUDIT.md` |
| 2026-12-16 | S2-1c + 默认入口切换 + 前端质量第五波（6 路 Codex 并行）+ 集成验收 | 6 个独立 feature worktree 并行并合入 `dev`：W17 `feature/worker-warm-recovery`（Worker `runner.py` + `code_workspace.py` 崩溃/重启恢复：启动时 `CODE_WORKSPACES.recover_runs()` 对账、PID 启动身份/僵尸/PID 复用校验、`_dispatch_liveness` 基于身份、Worker 停止等待 runner/agent 组实际退出并输出证明、不支持证明时 502 `stop_unverified`；新增 `tests/test_worker_restart_recovery.py` 7 项真实进程测试：跨 bridge SIGKILL 继续运行/宕机期间完成/重启后仍可验证停止/死 runner 立即判孤儿/复用 PID 不误判/独立 kill 证明；测试暴露并修复 runnerRunId 回写竞态）、W18 `feature/entry-switch`（`serve.py` 默认入口 `/` 改为构建后的 React 工作台并安全改写 Vite `./assets` 到 `/workspace/assets`；`/index.html` 保留旧应用兼容旧自检页与书签；`web/dist` 缺失时 `/` 回退旧 index；保留 `/work.html`、`/workbench.html`、新增 `/classic/` 回退；`docs/ENTRY_SWITCH.md`；`tests/test_serve_web.py` 扩展 5 项）、W19 `feature/shell-sidebar-quality`（App 传入 workspaces 解析真实工作区名称并分组；侧栏经典版入口；窄屏顶栏收纳到“更多”菜单并保留 “打开审查面板”直达、触控命中区提升、状态/长文本质量；新增 10 测）、W20 `feature/stream-dag-details`（任务依赖 DAG 图 `TaskDag`/`taskGraph`：拓扑分层、环/缺失依赖容错、节点详情、列表/图切换、390px 内部滚动与键盘可访问；Worker 失败阶段/stopProof/级联/残余资源详情；新增 26 测）、W21 `feature/components-a11y-quality`（Composer/Threads/Queue/Gates/Inspector/Review/Mailbox/Modal/Remote/History/Retry 等移动端 40–44px 命中区、长 ID 换行/内部滚动、aria-label/role/focus 收口；新增 6 测）、W22 `feature/e2e-golden`（新增 `real-bridge-golden.mjs` 真实黄金流程 E2E：邮箱回复 payload 透传 threadId/parentMessageId、清除上下文后不再携带、真实 Markdown 渲染安全（代码块/加粗/安全链接/危险链接与 `<script>` 未执行）、两工作区分组/当前 Run/版本/Workbench/轮询未读徽标、390px 回复上下文可操作与代码块内部滚动无页面横向溢出；接入 `scripts/check-web.sh` 与 README）。**主线程验收**：Web `pnpm test` 28 文件/259 项通过；`scripts/check-web.sh` 全绿（typecheck/lint/build/mock + 真实基础/写入/控制面/黄金 5 套 E2E）；Python 全量 524 项测试 OK（隔离轮次中 2 项按环境跳过）（含 session_host 16、coordinator session host 7、worker restart 7、serve_web 13 等）；无残留 session host daemon；黄金 E2E 与截图人工复核（临时目录，不入库）。**诚实边界**：PTY/Workbench 终端尚未接入 session_host；S2-2 结构化 Claude/Codex 持久 resume 与 S2-3 统一契约未开始；远程配对码过期定时等待、Worker 放置派发、群发路由、移动审批/推送/离线、Step 3–7 未完成；S1–S9 release gate 3/3 轮通过（`RELEASE GATE: PASS (1.73.0)`），详见 `docs/GLOBAL_CHECK.md` |
| 2026-12-16 | 第六/七波打磨（v1.74.0，4+3 路 Codex 并行）+ 集成验收 | **W23** `feature/coordinator-session-resume`（S2-2a：`agent_sessions.py` 解析 Claude stream-json session id、安全构造 resume 命令、保守识别失效错误；coordinator 持久字段 `coordinatorAgentSessionId` 等；provider/model/effort 变更 fresh、失效自动 fresh 重试一次、普通失败/打断保留；Codex 适配器显式未启用；14 项 fake-CLI 真实 bridge 测试，含 SIGKILL 后 warm reattach 仍 resume 与恶意 id 防注入；`docs/AGENT_SESSIONS.md`）、**W24** `feature/project-config-orca`（S3-2a：stdlib `project_config.py` 安全扁平 YAML 子集解析 `orca.yaml` 默认值；新建 Git worktree 时按 `.worktreeinclude` 仅复制明确列出且 gitignored 的普通文件/目录，跳过 tracked/未忽略/符号链接/穿越/超大/已存在目标，内容不落日志；21 项测试 + `docs/PROJECT_CONFIG.md`）、**W25** `feature/workspace-performance`（SessionStream 默认窗口 40 消息/12 Worker/20 已解决 Gate + “显示更早”分页与计数，活动/子线程/Retry 选中 Worker 保持挂载，打开 Gate 全显示，卡片 memo；`utils/polling.ts` 自适应单飞调度 1500/4000/8000ms、hidden 暂停+恢复立即刷新、弹窗关闭刷新；大夹具 DOM 降载；新增 25 测）、**W26** `feature/composer-routing`（Composer 路由选择 `@all`/`@idle`/`@agent:<name>`/`@worktree:<branch|path>`、空值校验不发请求、成功/切换 Run 重置、失败保留；payload 路由时去 target；`sendNotice` 逐目标回执与部分/全部失败摘要；新增 14 测）、**W27** `feature/light-transcript`（transcript `?light=1`/`diff=0` 去掉 Worker `diff` 重字段，默认旧行为保留；React `getTranscript` 使用 `?light=1`；fixture 524KB→34.6KB (~15×)；`tests/test_transcript_light.py`）、**W28** `feature/e2e-routing`（新增 `real-bridge-routing.mjs` 第 6 套 E2E：真实 bridge 双假 Worker，@all/@idle(open gate)/@agent/@worktree(branch)/无匹配 404/成功重置/切换 Run/390px 无溢出，接入 `check-web.sh` 与 README）、**W29** `feature/theme-polish`（跟随系统/浅色/深色主题 `utils/theme.ts` + 状态栏切换控件、localStorage 持久化、系统主题监听、跨标签同步、首屏内联防闪；深/浅色 CSS 变量与截图复核；新增 27 测）。**W30** `feature/polling-latency`（transcript 响应进程内缓存：按 run+light 与源 fingerprint（orchestration 状态/code workspace 状态·DB/coordinator 日志/活进程）失效、LRU、线程安全、脱敏校验，`tests/test_transcript_cache.py` 5 项；静默轮询不置可见 loading、手动刷新/初始加载保留 loading、请求序号防旧响应覆盖；真实本地 24 Worker：light 首次 0.56s/1.15MB、未变化重复 2–3ms，后台轮询时刷新按钮保持可用“刷新”）。**主线程**：合并后 `pnpm test` 32 文件/330 项、`scripts/check-web.sh` 含 6 套 E2E 全绿；Python 全量 565 项测试（1–2 项环境跳过）；本地真实数据只读验证：默认入口 `/` 加载新工作台，`?light=1` 实测将大 transcript 从 5.2MB 降至轻量（见 `docs/GLOBAL_CHECK.md`）；S1–S9 release gate 与安装副本/本地部署证据见 `docs/GLOBAL_CHECK.md`。**诚实边界**：PTY/Workbench 终端未接入会话宿主；Codex 持久 resume 未启用，未调用真实模型 API 验证 resume；多仓 Task Folder、检查点、PR 看护、持久工作流、Goals、移动审批/推送/离线与第三方集成（Step 3–7 其余）未完成 |
| 2026-12-16 | 夜间打磨（v1.75.0，W31–W47 多路 Codex 并行）+ 集成验收 | **W31** `feature/checkpoints-backend`（S3-3：`checkpoints.py` 私有 ref 快照/恢复/safety 检查点/audit/30 条上限/`run_busy`/`worktree_shared`/path 穿越防护；15 项真实 bridge+git 测试；`docs/CHECKPOINTS.md`，主线程解决与 Goals 的 bridge 路由合并冲突）、**W32** `feature/run-goals-backend`（S4-5：`goal` 状态机、verifyCommand/`GOAL_MET` 评估、自动继续与防死循环、pause/resume/clear、重启恢复、输出脱敏与超时进程组清理；15 项测试；`docs/RUN_GOALS.md`）、**W33** `feature/codex-resume`（S2-2b：Codex `thread.started` 会话提取/安全 resume 命令/`no rollout found` 失效重试/真实 Codex CLI 首轮+续轮最小实测；21 项 coordinator 测试；`docs/AGENT_SESSIONS.md`）、**W34/W34fix** `feature/data-health`（只读 `health_check.py` + `scripts/verify-data.py` CLI；32 项测试；按真实 schema 修正 coordinator-thread handoff 哨兵、空 provider baseUrl、占位 key 策略；`docs/DATA_VALIDATION.md`）、**W35** `feature/markdown-polish`（安全 GFM 表格 + http(s) 图片、集中状态中文化与 `superseded` 等映射、writes E2E 设备终态确定性等待；341 项前端测试时点）、**W36** `feature/goals-checkpoints-ui`（Inspector 新增“目标”“检查点”页签/表单/确认/亮暗样式/错误映射，mock E2E；402 项测试时点）、**W37/W38 + 主线程接线** `feature/needsyou-inbox` / `feature/command-palette` / `feature/workspace-wiring`（Header 待处理徽标 + Needs You 收件箱回答/拒绝/等待与失败 Worker；Ctrl/⌘+K 命令面板分组搜索/键盘导航/操作执行；mock E2E 1440/390）、**W39** `feature/codex-jsonl-events`（Codex JSONL 协调者/Worker 展示解析，9 项测试）、**W40** `feature/e2e-newfeatures`（`real-bridge-newfeatures.mjs` 真实 E2E：Quick Open/Needs You/Goals/Checkpoints/390px，连续 2 次通过）、**W41** `feature/codework-pr-ui`（Changes 审阅闭环：审核通过并提交确认、Push 复用、创建 PR 对话框与安全链接/错误映射；402 项测试时点）、**W42** `feature/composer-offline-drafts`（Composer 按 Run 持久草稿/离线提示/重连不自动发送；396 项测试时点）、**W43** `feature/e2e-review-actions`（`real-bridge-review.mjs` 真实 fake-gh 失败→重试→PR 成功/390px，连续 2 次通过）、**W44** `feature/run-archive-ui`（Header 更多菜单桌面/移动可用 + 移除当前运行确认/活跃保护/404 幂等/切换下一 Run；writes E2E 连续 2 次通过）、**W45** `feature/data-health-api`（鉴权只读脱敏 `GET /data/health` + 9 项 API 测试）、**W46 + 主线程接线** `feature/health-panel-ui` / `feature/health-wiring`（系统健康面板接入 Header 更多菜单与命令面板；mock E2E 通过）、**W47** `feature/e2e-health`（系统健康真实 E2E 扩展，连续 2 次通过）、**W48** `feature/responsive-polish`（13 个宽度 350–1440 顶栏/菜单/弹窗/Inspector 真实浏览器审计，修复 1024 标题被挤为 0、821 按钮越界等问题；mock E2E 固化 7 宽度回归）、**W49** `feature/data-health-depth`（SQLite 临时副本完整性、bridge-state/remote-hosts/evidence/备份清单只读检查，严格只读+脱敏 11 项测试 + `browser_report` 白名单扩展）、**W50** `feature/run-event-stream`（`GET /orchestration/runs/<id>/stream` SSE 后端：会话鉴权/CORS/ready·update·end/心跳/25s 上限/断连清理/12 项真实测试 + `docs/EVENT_STREAM.md`）、**W51** `feature/event-stream-client`（SSE 解析器 + `RunUpdateStream` 退避重连 + App 可见性/切换集成，13 项测试）、**主线程修复** macOS zombie 进程组 EPERM 误判为 stop 未知（`code_workspace.group_liveness` + 7 项测试，gate 实测暴露）。**主线程验证**：`scripts/check-web.sh` 全绿（当时 45 文件/485 项 Vitest + mock + 8 套真实 bridge E2E：基础/写入/控制面/黄金/路由/新功能/审阅闭环；随后 SSE 合并后 46 文件/498 项单测与 newfeatures/mock E2E 复验通过）；`dev` Python 全量 640 项 OK/1 跳过（W45 前时点，发布门禁结果见 `docs/GLOBAL_CHECK.md`）；真实 state 只读 `verify-data.py` 预览修复误报后 `sources ok`（真实历史数据存在 3 个重复 message ID 待报告，不改动真实数据）。**诚实边界**：多仓 Task Folder（S3-1 完整体）、检查点仅绑定单个最新 worktree、持久工作流、PR 看护、PTY 接入会话宿主、SSE 事件推送、移动端推送/E2EE、第三方集成与公钥身份等仍未完成 |
| 2026-12-16 | 晚间打磨第二波（v1.76.0，W52–W58 多路 Codex 并行）+ 集成验收 | **W52** `feature/needsyou-actions`（Needs You 失败 Worker 重试/等待 Worker 二次确认停止；store `retryDispatch`/`stopDispatch` 验证 `stopProof.confirmed` 与终态、并发防重、错误抛出；517 项前端测试时点 + 真实 E2E 扩展）、**W53** `feature/a11y-polish`（skip link/主内容焦点/`prefers-reduced-motion` 全局降级/`aria-current`/命令面板 390px 40px 输入框；真实浏览器 1440/390 审计与 mock E2E）、**W54** `feature/e2e-stream`（SSE 真实浏览器 E2E：stream 200、空闲 Run 变更后 34–120ms 刷新、DOM 可见；连续 2 次通过）、**W55** `feature/multi-repo-backend`（S3-1a：`multi_repo.py` 多仓扫描/项目/Task Folder 同分支 worktree+符号链接+自动 folder workspace/inspect/批量提交/git 身份预检/安全 release 保护与回滚；9 项真实 git+bridge 集成测试；`docs/MULTI_REPO.md`）、**W56** `feature/multirepo-ui`（Header 更多菜单“多仓 Task Folder…”+命令面板入口、扫描/创建项目/Task Folder/inspect/提交/释放/删除项目确认与中文错误映射、390px；17+10 项单测 + mock E2E；545 项测试时点）、**W57** `feature/e2e-multirepo`（第 8 个真实 bridge 浏览器 E2E 脚本，连同 mock 共第 9 套浏览器 E2E：临时双 Git 仓+非 Git 目录扫描建项目、同分支 worktree/符号链接/folder workspace、批量提交、active 删除/`worktree_dirty`/`unmerged_commits` 释放保护与 force 释放保留分支/提交/残留文件、删除项目保留源、390px；连续 2 次通过）、**W58** `feature/code-splitting`（React.lazy 按需加载 8 个弹窗与 Inspector Changes/Goal/Checkpoints 面板 + `LazyModalBoundary`；首屏 JS 618→393 kB、CSS 233→125 kB，首屏 gzip 合计 207.8→136.5 kB（-34.3%）；49 文件/547 测试；mock 断言首屏不预加载懒 chunk；真实 newfeatures/golden/writes 通过）。**主线程修复** 合并后 Needs You E2E `openRun` 参数签名（SSE 签名变更）并验证组合 E2E 通过；移动端 SessionStream 控件触控高度≥40px。**诚实边界**：多仓仅本地父目录直接子成员、无自动 merge/PR rollup、folder 运行不生成单仓 diff/merge、释放后分支保留；W58 中 SessionStream 的 History/Retry 仍同步加载；桌面端部分小控件与 WCAG 完整认证未做；其余同前。
| 2026-12-16 | PR 看护波次（v1.77.0，W60–W62）+ 集成验收 | **W60** `feature/pr-watch-backend`（S4-2b：`pr_watch.py` + `/pr-watches` 鉴权 API：创建/列表/读取/切换/删除/立即检查；状态 0600 原子写；PR URL 仅 https `/pull/<n>` 无 userinfo/query/fragment；codeRun 归属与 prUrl 校验；`gh pr view` 无 shell 30s 超时/环境变量最小化/错误脱敏；CheckRun/StatusContext 解析；失败检查/合并冲突/要求修改/新增评论数量动作指纹去重与恢复重置；requestId 幂等队列消息 + 唤醒协调者；paused/removed/非协调者不触发；`AO_PR_WATCH_AUTOPOLL`/`AO_PR_WATCH_INTERVAL` 后台轮询与关闭清理；不自动 merge/push、不保存评论正文；15 项真实临时 bridge + 假 gh 测试，test_bridge 103 项回归通过；`docs/PR_WATCH.md`）、**W61** `feature/pr-watch-ui`（`PrWatchPanel` 接入审阅面板 PR 链接：开启看护、状态/检查计数/失败检查/最近动作/错误展示、立即检查、暂停/恢复、刷新、二次确认停止、中文错误映射与 390px；32 项面板测试 + mock E2E；582 项前端测试）、**W62** `feature/e2e-prwatch`（扩展 `real-bridge-review.mjs` 真实 PR 看护流程：fake gh `pr view` 控制失败/错误/恢复场景，验证真实开启、失败检查展示与隐私脱敏、暂停/恢复/刷新/删除与 390px，连续 2 次通过）。**主线程验证**：`scripts/check-web.sh` 9 套浏览器 E2E（mock + 8 套真实 bridge）全绿；发布门禁 S1–S9 3/3 与部署/真实只读验证证据见 `docs/GLOBAL_CHECK.md`。**诚实边界**：仅本机已登录 `gh` 的 GitHub/企业 GitHub 轮询，无 webhook；只提醒协调者不直接修代码、不解析评论/日志正文、不自动 push/merge、无 PR rollup；生产 30s 超时以短超时同逻辑单测验证未实际等待 30s；其余同前。
| 2026-12-17 | 实时工作区状态带（v1.78.0，Orca 对齐补缺）+ 集成验收 | 顶栏下方常驻状态带：实时同步/轮询状态与最近更新时间（`RunUpdateStream` 新增 `onStatus`：connecting/live/reconnecting/stopped，正常有界轮转保持 live、失败不影响轮询兜底）、按真实时间戳每秒跳动的会话计时（协调者工作中用本轮 `coordinatorSessionStartedAt`，其余用运行 `createdAt`，终态冻结 `updatedAt`）、分段任务进度条与 ARIA progressbar（真实任务状态：完成/失败/进行中/待处理）、当前执行 Worker/协调者与耗时或等待 Gate/待命、最新动态与可展开任务动态面板（真实任务/Worker/派发/Gate 事件，进行中置顶、历史倒序、相对/绝对时间与耗时，不伪造计时或事件、不复制提问正文/日志）。新增纯逻辑/组件/SSE 连接状态测试 23 项（`liveWorkspace.test.ts` 15、`LiveWorkspaceBand.test.tsx` 6、`eventStream.test.ts` 2），前端共 52 文件 / 611 项；`check-web.sh` 9 套浏览器 E2E（mock 与真实 newfeatures 含状态带实时同步/计时跳动/进度 ARIA/动态面板断言）全绿；三轮门禁 3/3（704 项 Python 测试/轮、45/45 浏览器页/轮）；部署 1.78.0 与真实只读数据走查（实时同步、计时 `1天 21:19:33→34`、70%/16/23·失败7、动态 40 条、6 宽度无溢出、0 错误、状态哈希不变）见 `docs/GLOBAL_CHECK.md`。门禁稳定性：Agent 版本探测超时 2.5s→8s、remote E2E 清理重试；高负载下改用轻量 `chrome-headless-shell` 完成 3/3。**诚实边界**：计时为墙钟时间（自真实记录起点），非模型计费/Token 用量；任务动态覆盖任务/Worker/派发/Gate，不含全部消息与原始日志；连接状态只反映浏览器到本地 bridge 的 SSE 连接。 |
| — | 后续 Step 3–S7 剩余 | 进行中/未开始（剩余：移动 E2EE/APNs-FCM/Web Push/离线审批签名（S5-3）、内嵌浏览器/Design Mode/Snapshots/桌面自动化（S6-4）、插件市场安装与 MCP 进程生命周期、多条 PR 自动合并策略、bridge 拆分/行数预算与模块边界（S7-1）、Golden E2E 扩展（S7-2）、性能/可访问性/真实用户走测（S7-3）、完整 WCAG/读屏/Windows 验证等） |
| 2026-12-17 | 四包并行施工（v1.79.0，工作台 4 路 Codex Worker：包A–D）+ 主线程验收 | 主线程先清理工作台主线（备份 state、去重 3 个历史重复 message ID、归档陈旧长期 Run `run-3d267df5305c` 的 23 任务/27 派发、重启后 `verify-data.py` overall=ok），随后在工作台 `run-db5da506e003` 以 4 个独立 worktree 并行交付并验收：**包A S4-4** `workflows.py` + `/workflows*` API + `WorkflowsPanel` + `tests/test_workflows.py`(11) + `docs/WORKFLOWS.md`；**包B S1-3/S2-1** session_host 托管 PTY（warm reattach、stopProof、400KB 滚动缓冲）+ React `WorkbenchModal` 文件编辑/终端面板 + `tests/test_workbench_session_host.py`(7) + `docs/WORKBENCH_IN_WORKSPACE.md`；**包C S3-1/S4-2** 多仓 PR rollup（confirm 门禁/幂等/不自动 push/merge）+ PR 看护 Webhook HMAC/token 与 `recheckPolicy` + 前后端测试与文档更新；**包D S6-1** `github_issues.py` GitHub Issues 列表/详情/创建 board Run（幂等关联、token 脱敏、HTTPS 白名单）+ `IssuesPanel` + 14 项离线测试 + `docs/GITHUB_ISSUES.md`；另含工作台主线修复与动态打磨（失效 `?run=` 回退、board Run 运行中/待验收状态、首屏并行加载、活动流显示 Worker 工具命令/进展摘要/真实起止耗时/待验收进度）。主线程解决 `bridge.py`/`App.tsx`/`WorkspaceHeader.tsx`/`api client/types` 合并冲突并复验：`scripts/check-web.sh` 全绿（61 测试文件 / 674 Vitest 项 + mock + 8 套真实 bridge E2E）、Python 全量 **743 项 OK（1 项按环境跳过）**；详见 `docs/GLOBAL_CHECK.md` / `CHANGELOG.md`。**诚实边界**：Workflows 为无分支/fan-out 的 MVP；GitHub Issues 仅离线 fake HTTP 验证；PR 看护不解析评论正文/日志；移动推送、E2EE、远程 SSH 完整化、其余生态集成仍待后续。 |
| 2026-12-17 | S2–S6 收口（v1.80.0，工作台 4 路 Codex Worker + 主线程 S6）+ 主线程验收 | 工作台 `run-bdddf911cc21` 四路并行交付并经主线程逐包过审/accept 合入 `dev`：**S2-3** `api_contracts.py`（契约/统一错误/幂等重放 0600 LRU/409/协调者指纹/SSE+事件版本字段）+ `tests/test_api_contracts.py`、`tests/test_workbench_terminal_compat.py` + `docs/API_CONTRACTS.md`（两处 gate 由主线程裁定选 A，最小同步 6 处旧断言）；**S3-1/S3-2** 多仓 folder diff/提交、资源账本与 `confirm:true` 清理/未合并保护、`orca.yaml` `runCommand`/`savePolicy` 解析暴露 + `tests/test_multi_repo_folder_diff.py`、`tests/test_resource_cleanup_policy.py`；**S4-3/S4-4** Workflows `when`/并行/PR Watch 触发/编辑与 Token 路由 + 按 Run 离线队列与本地通知 + `tests/test_workflow_branching.py`、`tests/test_workflow_pr_trigger.py`、`offlineQueue/notifications` 前端测试；**S5-1/S5-2** 远程放置补齐（配对过期/SSH 别名拒绝/重定向拒绝/放置继承/NewRun 主机选择）+ `machine_migration.py`、`orchctl migrate export/import`、`docs/MIGRATION.md` + `tests/test_remote_placement.py`、`tests/test_migration.py`；主线程 **S6-2/S6-3/S6-5** `automations.py`、`extensions.py`、`local_agents.catalog()` + `/system/agent-catalog` + 前端无改动。主线程合入冲突为零，另修复 mock E2E `/hosts` 404 并补 `check.sh` 覆盖；复验：`scripts/check-web.sh` 全绿（63 文件 / 699 Vitest + mock + 8 套真实 bridge E2E）、Python 全量 **793 项 OK**（588.4s）、`release-gate.sh` **3/3 PASS**、安装副本部署 1.80.0 与只读走查通过（state 哈希未变）。详见 `docs/GLOBAL_CHECK.md` / `docs/ACCEPTANCE.md` / `CHANGELOG.md`。**诚实边界**：S5-3 E2EE/推送未做；迁移不含运行进程/PTY/token/setup/ignored/submodule/LFS/stash；Workflows 无循环、并行仅 agent/code、PR 触发只消费 PR Watch 摘要；S6-4/S7 待后续。 |
| 2026-12-17 | 协作时间线与生态中心（v1.81.0）+ 视觉重做 + 静态门禁 | 新增 `timeline.py` 与 `/timeline/*` 路由、React Mission Replay 面板；按 5 个 GitHub 项目对标重做时间线视觉（`docs/TIMELINE_REDESIGN.md`）；新增生态中心面板（Automations / Skills+MCP / Agent 目录）及真实 bridge E2E；新增 `scripts/check-lines.sh` 行数门禁与 `format:check`；修复 `test_pr_watch` 临时目录清理竞态。复验：Python **803 项 OK（1 skip）**、check-web **69 文件/728 项 Vitest + mock + 10 套真实 bridge E2E**、`release-gate.sh` **3/3 PASS**（v1.81.0）、安装副本部署与真实只读走查通过。**诚实边界**：S6-4 预览/Design Mode/桌面自动化、MCP 进程生命周期、S7-2/S7-3 大部分、`bridge.py` 实际拆分、多 PR 自动合并、S5-3/平台项未完成。 |
| 2026-12-18 | 好用化第一轮 P0（v1.82.0，工作台 4 路 Codex + 主线程） | 工作台 `run-a6e39b92c2f1` 四路并行交付，主线程审查 diff、独立复跑测试后 accept 合入：**U2** NewRunModal 三段式 + 4 模板 + 空工作区引导/默认工作区；**U4** AcceptanceReview + acceptanceUtils（待验收列表、diff/测试摘要、合入结果中文映射与重试）+ 主线程 AcceptanceReviewModal/store/Inspector Changes 聚焦接线；**U5** Automations 编辑与 MCP/Workflows 表单降门槛；**U11** `retention.py` 状态归档/日志轮转模块 + 12 项单测 + `docs/RETENTION.md`；主线程 **U1/U3/U6**：WorkspaceNav 四项主导航、NextActionCenter、GlobalFeedback Toast + 创建运行/Gate/验收反馈；修复 `.ao-main` flex 布局适配新 shell 行。复验：check-web 全绿（76 文件/777 项 Vitest + mock + 10 套真实 bridge E2E）、Python 全量 815 项 OK（1 skip）、release-gate 3/3、安装副本部署与真实只读走查通过。**诚实边界**：第二轮 U7–U10/U12–U14 未开始（时间线 2.0、自动化/工作流闭环、MCP 进程生命周期/插件、通知与质量基线、`bridge.py` 拆分、Smoke/Full 脚本）；`retention.py` 尚未在 bridge 自动接线（行数预算）；run 内消息级深度压缩待做；远端 push 未执行。 |
| 2026-12-18 | 工作台主会话 P0（v1.83.0，主线 + 1 路 Codex Worker） | 借鉴 Orca「会话为中心」模型落地第一版：新增 `agent_chat_host.py` 独立 owner（0600 事件日志、warm reattach、停止证明）+ `agent_chat.py` `/agent-sessions*` API；Claude Code 2.1.352 `stream-json` 双工 + `--permission-prompt-tool stdio` 审批卡、Codex 0.179.0 `exec --json` + `resume` 适配（均真实临时工作区冒烟通过）；`MainSessionView` + `SessionThread`（Onboarding/流式线程/工具卡/审批/排队打断/停止恢复/diff/390px）接入 `nav-main`；空工作区默认主会话，旧运行视图保留；`timeline` HTTP 路由抽取控制 bridge 行数（21492/21564）。验证：`test_agent_chat` 7 项 + Vitest 78 文件/802 项 + check-web（含新真实浏览器主会话 E2E）全绿（78 文件/802 项 Vitest + mock + 11 套真实 bridge E2E） + Python 全量 822 项 OK（1 skip） + release-gate 3/3 + 安装副本部署走查。**诚实边界**：工作台内 Agent 安装/登录/Provider 配置、检查点/回滚/提交、内建任务/Worker UI、多 Run、历史分页/归档、External Attach、bridge 深度拆分未完成。 |
| 2026-12-18 | 主会话收口（v1.84.0，主线 + 2 路 Codex Worker） | `run-cdd75ca5bed2` 两路 Codex 并行 + 主线程：**Codex A** `MainSessionSetupPanel`（Agent 就绪/Provider 列表/API Key 保存并测试/测试连接）；**Codex B** `MainSessionChangesPanel`（diff/提交/检查点/回滚确认）；主线程：Provider 运行时 env 注入（`providerId` 校验，密钥不落盘）、每轮 Git 检查点、`/checkpoints` `/rollback` `/commit` API（保护 `.env`/`providers.json`/`*.pem` 等、无改动与确认校验）、主会话头部/Onboarding 接线、E2E 扩展。验证：`test_agent_chat` 9 项、Vitest 82 文件/848 项、check-web（11 套真实 E2E）、Python 全量 824 项 OK（1 skip）、release-gate 3/3、安装副本部署走查。**诚实边界**：工作台内一键安装/登录 Agent CLI、`allow_always` 持久化、会话内派 Worker UI、多 Run、历史分页/External Attach、retention 接线与 bridge 深度拆分待夜间长任务。 |
| 2026-12-18 | 夜间 Wave 1（v1.85.0，主线 + 3 路 Codex Worker） | `run-2ee78fdf5597` 三路并行 + 主线程：**Timeline 2.0**（Codex A：会话重命名/删除/导出 JSON+Markdown、自动刷新、回执录入、`timelineApi.ts`、bridge PATCH/DELETE 转发）；**Retention 调度接线**（主线程：`retention_service.py` 后台线程 + `/data/retention` 状态/预览/确认执行、orchestration 锁内重载、默认 300s/6h 可关闭）；**MCP 生命周期 + 本地插件 manifest 后端**（Codex B：`mcp_runtime.py`、`plugins.py`、`extensions.py` 整合与 17 项测试）；**通知候选 + 质量脚本**（Codex C：Workflow/主会话权限通知纯函数、`a11y-audit.mjs`、`perf-budget.mjs`）；**会话级 `allow_always`**（主线程）。复验：Vitest 83 文件/870 项、11 套真实 E2E、Python 全量 848 项 OK（1 skip）、release-gate 3/3、安装副本部署走查。**诚实边界**：MCP/插件 bridge 路由与 UI、通知候选 App 接线、主会话 P1、Agent CLI 一键安装/登录、U8 自动化闭环、前端 bundle 瘦身/bridge 深度拆分、事件日志轮转/分页、External Attach 与夜间 Wave 2–4 其余项未完成。 |
| 2026-12-19 | 可见体验修补（v1.86.0） | 主会话成为所有工作区默认首屏（不再藏在二级入口；旧运行视图经侧栏 Run/「任务板 / Run…」/`?legacy=1` 可达，既有 E2E 显式走 legacy 参数）；Onboarding 增加 4 个快捷模板与「第一句话（可选）」一步创建并自动发送；改动面板未跟踪文件无补丁文案修正；主会话真实 E2E 覆盖模板+一步创建。check-web 全绿、release-gate 3/3、安装版部署走查。**未完成**：夜间 Wave 2–4（MCP/插件 UI、通知接线、主会话 P1、一键安装/登录、U8、瘦身拆分、日志轮转/分页、External Attach、retention UI 等）。 |

---

## 9. 风险与对策

| 风险 | 对策 |
|---|---|
| 前端栈选择错误导致二次重写 | 先确认 K1；无论 A/B，先把模块边界与 API client 抽象出来，避免绑定视图实现 |
| 重构期间旧 bug/回归 | 保留旧入口/旧文件，不删除；以现有 468 项测试 + 浏览器页 + 新增 golden 为硬护栏，分小步合并 |
| 主协调者/Worker 继续按旧 P3 计划产出冲突代码 | Step 0 完成后更新协调者 prompt 与范围提醒，暂停旧 P3 派发，统一到本计划 S1 起 |
| 范围过大导致“什么都做一半” | 每个 Step 小步交付 + 验收；先做 P0 体验/底座，不并行铺开长尾生态 |
| 真实用户数据/密钥泄露 | 遵守安全规则：临时 state 测试、递归脱敏、公开文档/截图不带真实数据；截图只放 `/tmp` 或脱敏 fixture |
| 测试 flaky 拖慢发布 | 新测试不依赖 rAF/裸 sleep 赌时序；用条件等待/确定性事件；发布门禁 3/3 重复跑 |
