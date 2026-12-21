# 开发计划锁定版 · v1.93 → v1.97（万神造物 v2）

> **⚠️ 已废弃（2026-12-21）：本版把产品升级做成了内核重写（新 daemon、SQLite、重写工作台），工期 2–3 个月，不符合「在现有产品上原地升级」的要求。已被 [`DEVELOPMENT_PLAN_LOCKED_v2_INCREMENTAL.md`](DEVELOPMENT_PLAN_LOCKED_v2_INCREMENTAL.md) 取代，以下仅留档。**
>
> 锁定日期：2026-12-21 · 状态：**SUPERSEDED（原 LOCKED v1.0）**
> 上游蓝图：[`docs/PRODUCT_DISTILLATION_WANSHEN.md`](PRODUCT_DISTILLATION_WANSHEN.md)（Orca 代码级解剖；主参考 Orca，副参考 T3 Code，补充 Paperclip / Orchestrator.inc / Emdash）
> 本文件是 v1.93–v1.97 的唯一执行计划；与旧计划或口头讨论冲突时，以本文件为准。

---

## 0. 锁定声明（写死规则）

**以下 6 项冻结，未经用户明确同意不得更改：**

1. **版本与顺序**：`阶段 0 收口基线 → v1.93 → v1.94 → v1.95 → v1.96 → v1.97`，不可调换、不可合并版本、不可跳过门禁。
2. **技术栈**：Python 3.9 标准库 + `sqlite3` + React 18 / TypeScript / Vite / pnpm / Zustand；不引入新运行时、不引入云依赖、不升级主版本。
3. **目标架构 L0–L5**：daemon 为唯一执行权威；SQLite（WAL）+ 事件日志 + 投影 + receipt；状态只由信号推导并经单一 resolver 展示；adapter 只读 capabilities；版本化 RPC 契约边界；门禁层独立。
4. **范围与非目标**：本文 §3 写死的 In Scope / Out of Scope。
5. **每版 Definition of Done**：§6 全部门禁（全量 unittest、check-web、3 轮 release-gate、部署+真实入口走查、文档如实记录）。
6. **分支与协作纪律**：`feature/xxx → dev → main`（main 仅发布合并与 tag）；Conventional Commits；并行 Worker 只改自己负责的文件、不 commit/push，由主线程审查/复测/收口；测试只用临时 state / 端口 / 仓库。

**允许的调整**：阶段内部的实现细节、任务先后顺序、Worker 分工可以调整，但不得改变交付物、验收标准与时间盒。

**变更控制**：
- 任何范围、顺序、版本内容、非目标、期限的变更，必须用户明确批准并更新本文件（版本号 +1）。
- 未获批准的「顺手做」「顺便加」一律进入 `docs/BACKLOG.md` 式待办，不得夹带进当前阶段。
- **延期规则**：某阶段超出预估上限 **2 个工作日**或 **20%**（取小），停下来向用户报告：已完成/卡点/剩余/选项（缩范围 / 加时间 / 降级），不得静默压缩下一阶段范围，不得把部分完成报成完成。

**估算性质**：工期是基于历史节奏的估算区间，不是保证；锁定的是范围、顺序、验收与估算口径。

---

## 1. 估算口径与假设

| 项 | 口径 |
|---|---|
| 人日定义 | 1 名有效开发者 7–8 小时有效产出（含编码、测试、自测、审查、修门禁） |
| 推荐执行模式 | 1 名主线程（架构/契约/审查/集成/门禁/收口）+ 2–3 路 Codex Worker 并行（各自文件边界，不 commit/push） |
| 并行日历工期 | 按 5 天/周工作日计，已计入并行后的实际推进速度（阶段内约 2.2–2.5 人日/工作日有效产能） |
| 单线程对照 | 并行日历工期 × 1.8–2 |
| 已包含 | 每版完整门禁：`unittest` + `check-web.sh` + `3 轮 release-gate`（≈35 分钟）+ 部署/真实走查（≈15 分钟） |
| 未包含 | 模型 API 限流/排队等待、用户评审/决策等待、第三方 CLI 大版本变化、法定节假日、突发范围变更 |
| 缓冲 | 阶段表**不含**总缓冲；整体完成窗口另加 **20–25%** 风险缓冲 |
| 起算 | D1 = 2026-12-22（周二）；日期按 5 天/周、仅扣周末推算，**未扣法定节假日**（元旦/春节等按国内假期需整体顺延约 1–2 周） |

---

## 2. 锁死的总路线（一页）

| 阶段 | 版本 | 主题 | 用户可感知结果 | 解决的根问题 |
|---|---|---|---|---|
| S0 | 基线 | 收口基线 | 干净 `dev`、全量绿、开工分支就绪 | 三条脏线并行，无法安全拆分内核 |
| S1 | **v1.93** | 内核 + Orca 核心循环 | add → worktree → 多 agent race → watch → diff → ship；关窗/重启不丢现场 | 没有 Runtime Authority / Worktree 对象模型 / 状态真相 |
| S2 | **v1.94** | 可扫读控制面 + 交付闭环 | 统一 Needs You / Activity Center；审阅批注批量化；Reviewer + 自动返工；交付卡；一句话 Mission | Worker 完成 ≠ 可合入；待处理散落；返工 ping-pong |
| S3 | **v1.95** | T3 级线程、上下文与性能 | 长会话快问快答不慢、交接/压缩不爆窗、子 agent/权限统一、性能契约 | 用户最初痛点（长上下文询问延迟）；上下文无预算；性能无门禁 |
| S4 | **v1.96** | Bots / AI 同事 + 团队 OS | 有灵魂/记忆/技能/自动化/群聊/eval 的 AI 同事；Mission Room；团队模板 | 没有 24/7 在岗成员；纠正不沉淀；成本/质量不透明 |
| S5 | **v1.97** | 离开电脑 & 开放生态 | 手机 PWA 审批/回复；远程配对/推送/IM；Always-on 切账号续跑；Outside agents MCP | 必须守电脑；错过审批；封闭生态 |

**关键路径**：`S0 → S1.1/S1.2 → S1.3 → S1.6 → S1.7 → S1.8 → S2.3 → S2.5 → S3.1 → S3.2 → S4.2 → S5.2 → S5.6`（任一环延期直接顺延后续版本）。

---

## 3. 锁死的范围与非目标

### 3.1 In Scope（按版本）

- **v1.93**：OfficeRuntime daemon；SQLite `office.db`；Worktree Manager + Thread/Session；Agent 适配器（Claude Code / Codex）；Status Engine（hooks + OSC 7501 + 单一 resolver）；worktree-native 默认工作台；Review & Ship；首批门禁。
- **v1.94**：Activity Center + 统一 Needs You + 通知；Annotate AI Diff 批量化；Reviewer Agent + CI/review/conflict 自动返工（熔断 3 次 + 预算 + Needs You）；交付卡；一句话 Mission；orchestration DB 化与协调器模块化。
- **v1.95**：Thread/Turn/journal；Portable handoffs + Background compaction + 快问快答旁路 + 上下文仪表；Subagent delegate；权限模式统一 + capability 适配器；性能契约与 per-surface benchmark。
- **v1.96**：Bot 模型与存储（soul/memory 文件、模板、folders、群聊）；Bot 运行时（Home/Group Chat、automations、GitHub/Webhook 连接器首批、who-can-ask）；Routines/Heartbeats + 预算/绩效；Skill Studio + eval 集 + saved runs + 回归门禁；Mission Room + Ready-made teams。
- **v1.97**：手机 PWA；配对/远端（LAN/Tailscale/自托管）/设备管理/推送/IM 其一；Always-on 韧性（后台服务、退避重试、切模型/账号 Auto-continue、send all）；Outside agents via MCP + guest links；skills 分发 + plugins 审查 + workflows 脚本化/ask/触发。

### 3.2 Out of Scope（写死，不做）

1. **不做 20+ 适配器**：只做 Claude Code、Codex 两个一等适配器；其他 CLI 走通用终端 / MCP 接入。
2. **不做 Computer Use、浏览器自动化、Design Mode**。
3. **不做插件市场（公开托管）、云 Relay 账号体系、原生 iOS/Android App**：v1.97 只做 PWA + 自托管/LAN/Tailscale + 本地插件审查安装；云托管与原生 App 只留接口不实现。
4. **不做自动 push / 自动 merge / 静默 force push**：push/PR/merge 必须用户动作；force push 仅显式 `--force-with-lease`。
5. **不改写 `CLAUDE.md` / `AGENTS.md`**（归 Agent 所有）；不重写/删除旧 `work.html`、`index.html`、`workbench.html`，旧 API 保持兼容。
6. **不做计费/订阅/多租户账号体系**；不做多语言 UI（中文界面 + 必要英文技术标签）。
7. **不做无确认的破坏性操作**（删除 worktree+分支、卸载插件、清理会话等必须两步确认）。
8. **v1.97 的「按需」项**（SnapShots / voice / visual replies / MCP apps / triage / secrets / managed policy）：前提是 v1.97 前 5 项与核心验收全绿且缓冲剩余 ≥ 2 天，最多选 1 项；否则直接进 backlog。

### 3.3 版本级硬验收（写死）

| 版本 | 必须通过的产品级硬验收 |
|---|---|
| v1.93 | 真实仓库 + 真实 Claude/Codex 走完 add→worktree→多 agent race→watch→diff→annotate→commit→PR；本机 Orca 对照任务 3 条步骤/点击/等待不更多；关 App/关 bridge 后 agent 继续、重开恢复现场；杀 daemon 后恢复布局/焦点/scrollback；1440/1024/390 无溢出；零控制台错误 |
| v1.94 | 真实仓库 3 任务（新功能/修失败测试/并行 issue）一句话 → 计划卡 → 并行 → Reviewer 返工（≤3 次熔断 + 预算 + 超限转 Needs You）→ 交付卡证据完整；Needs You 去重/批量已读/直达 pane；通知 working→idle 且焦点抑制 |
| v1.95 | 200+ turn 长会话：快问快答不 resume 长会话、本机 P95 ≤ 5s；交接默认 16k token 预算（1024–64000 可配）、新 prompt 永不截断、超窗自动新会话；后台压缩记录 tokensBefore/After；subagent 权限不超过父；perf contracts 通过 |
| v1.96 | 从模板创建「修 CI 的同事」→ 定时/issue/群聊触发 → 交付 → 写回；团队 Mission Room 一键起团队；eval 回归不通过则阻止 skill 发布；预算超限自动暂停并转 Needs You |
| v1.97 | 手机 PWA 配对 → 收到 Needs You → 批准/回复 → agent 继续；断网重连不丢；限额切换账号 Auto-continue；外部 agent 经 MCP 发起/等待 thread；guest link 只读 + 审批；skills 分发 |

---

## 4. 详细开发步骤（WBS）

> 列说明：**人日** = 总工作量；每阶段底部给出并行后的日历工期。依赖中未列出的步骤可在阶段内并行。

### 阶段 0 · 收口基线（0.5–1 人日）

**目标**：把三条未收口线变成干净、可复现的基线，为 v1.93 拆内核开工。
**为什么**：主仓库 `dev` 有 v1.90 未提交改动（24 文件）；worktree `feature/v1.92-wave-e` 有已全绿的 E1–E3 未提交改动；不收口直接拆内核必然冲突返工。
**解决什么**：脏线并行、返工冲突、无法独立发版。

| 编号 | 开发步骤 | 交付物 | 验收/门禁 | 人日 | 依赖 |
|---|---|---|---|---|---|
| S0.1 | 清点主仓库 `dev` 的 v1.90 未提交改动（会话文件/命令/终端等），复核 diff 后按 Conventional Commits 提交到 feature 分支并合入 `dev` | v1.90 干净提交 | 相关单测 + 真实 bridge E2E 通过；diff 审查无越界 | 0.25–0.5 | — |
| S0.2 | 审查并提交 v1.92 Wave E（E1 生态中心、E2 工作流重试/审批、E3 竞品雷达）；核对 v1.91 D1 输入（Needs You 收件箱/工作流审批）是否在基线中，缺则补最小输入 | v1.92 合并提交 | 相关单测/E2E 通过；无密钥/临时文件/软链混入 | 0.25 | S0.1 |
| S0.3 | 复跑全量门禁：`python3 -m unittest discover -s tests`、`bash scripts/check.sh`、`bash scripts/check-web.sh`、`ROUNDS=3 ... release-gate.sh`；记录基线数字（测试数/耗时/行数预算）；打基线 tag；切 `feature/v1.93-runtime` | 基线记录 + tag + 开工分支 | 全绿；release gate 3/3；`bridge.py` 行数 ≤ 预算 | 0.25 | S0.2 |

**阶段验收**：`dev` 工作区干净；全量门禁绿；基线 tag 与 `feature/v1.93-runtime` 就绪；行为与收口前一致。
**并行日历工期**：0.5–1 工作日（2026-12-22）。

---

### 阶段 1 · v1.93「内核 + Orca 核心循环」（19.5–23.5 人日 / 9–11 工作日）

**目标**：把 Agent Office 从「以 Run/Chat 为中心的单聊工作台」改为「daemon + worktree 为中心的个人 Agent 操作系统」第一版：`add → worktree → agent(s) → watch → diff → ship` 真实可用。
**为什么**：Orca 文档明说这个循环就是整个产品；效率提升数倍的根因是 daemon 持有进程 + worktree 对象模型 + 状态真相。地基不立，后面 Activity / Bots / Phone / Mission 都会返工。
**解决什么**：关窗/重启/崩溃丢现场；多 Agent 并行不可信；交互像调试台；后续能力无地基。

| 编号 | 开发步骤（含关键内容） | 交付物 | 验收/门禁 | 人日 | 依赖 |
|---|---|---|---|---|---|
| S1.1 | **L0 OfficeRuntime daemon**：新建 `runtime/` 包。`daemon.py`/`endpoint.py` 实现单实例所有权：私有 bind → 独占 lock/link → 探活分类（connected=occupied；refused/missing=dead；timeout/EPERM=inconclusive 拒绝）→ 复核 inode → 单次原子 rename → 自验证；不做 sweeper；PID 身份用 argv+启动时间；退出码 20。IPC：Unix socket `0600` + 同 UID/peer 校验 + token；版本化 RPC 信封（method/id/params/result/error）。接管 `agent_chat_host` 与 `session_host` 的 agent 进程与终端 PTY（`session_host` 升级为 terminal-host 角色）；进程工具（spawn/进程树 kill/有界输出）；warm reattach；退出策略（关窗保活 vs Quit Completely 全停） | `runtime/daemon.py`、`runtime/endpoint.py`、`runtime/rpc_contract.py`、`runtime/process_utils.py` + 单测 | 单实例/占用/inconclusive 拒绝/原子替换测试；socket 权限 0600 测试；关 App/bridge 后 agent 继续，重开 reattach；Quit Completely 全停 | 2.5–3 | S0 |
| S1.2 | **L1 SQLite `office.db`**：`runtime/state_db.py`（stdlib `sqlite3`，WAL、0600、schema_version 迁移、损坏自动备份）。首批表：workspaces / worktrees / threads / turns / sessions / events / commands / receipts / layouts / checkpoints / needs_you；事件追加 + 投影读取；command 幂等键 + receipt；旧 JSON（bridge-state/orchestration/workflows 等）一次性导入脚本 + 回滚脚本 + dry-run 校验；备份/恢复入口 | `runtime/state_db.py`、迁移与导入脚本、schema 文档 | 临时 state 下 WAL/0600/迁移/损坏备份测试；导入 dry-run 计数一致；回滚可用；旧 JSON 不删除 | 2–2.5 | S0 |
| S1.3 | **L2 Worktree Manager + Thread/Session**：`runtime/worktrees.py`。repo registry（realpath/remote 身份）；base ref / start-from；managed root；后台创建（立即返回 job，完成后事件推送）；删除（目录 + 分支两步确认）；setup hooks；多仓 Task Folder 首版（每成员仓同分支 worktree，普通目录符号链接）+ folder workspace 一等公民；Thread/Turn/Session 持久对象（跨 provider 进程存活）；layout snapshot（open worktrees / tabs / splits / 焦点 / scrollback / 上次目录） | Worktree manager API + Thread/Session/turn 服务 + 单测/集成测试 | 后台创建不阻塞 UI；删除需确认；start-from 生效；多仓 Task Folder/folder workspace 可用；快照写入/恢复测试 | 2.5–3 | S1.2 |
| S1.4 | **L2 Agent 适配器 + 结构化会话**：`runtime/agent_adapters.py`。Claude Code / Codex capability 描述（structured stream、resume、permission、usage-limit、hooks、terminal fallback）；provider 事件归一为 turn 事件（text/tool/approval/status/usage/turn 结束）；session id 与 resume；基础权限模式映射；usage-limit/鉴权失败检测（为 v1.97 Auto-continue 打底）；hooks 安装入口 | 适配器模块 + capability 表 + 契约测试 | 两个 adapter 契约测试通过；structured 事件归一正确；无 structured 时终端兜底；真实 CLI 冒烟 | 2–2.5 | S1.1、S1.2 |
| S1.5 | **L2 Status Engine**：`runtime/status_engine.py`。安装 Claude/Codex hooks 并接收本地回调；OSC 7501 解析与 `?` 探测应答；优先级 hooks > OSC > hooks 沉默 2 分钟 fallback；freshness；子任务未完成时父 done hold（child-work hold）；**单一** `resolve_status_presentation()`（working / waiting / blocked(permission/question/auth) / done / failed / idle）输出状态字形与 Needs You 计数；状态不变量测试 | Status Engine + 单一 resolver + 状态投影 API + 单测 | 优先级/fallback/hold/freshness 测试；UI 无手写状态映射静态检查；字形与 Needs You 计数同源 | 2–2.5 | S1.4 |
| S1.6 | **L4 worktree-native 默认工作台**：左侧 App rail + Repo→Worktree 卡片（状态字形/agent/分支/PR）；prompt-first launcher（同 prompt 起 1–N 个 agent 并排 race；start-from、agent/model、权限模式）；每 worktree 独立 pane 布局（Chat/Terminal/Files/Diff/Tests，可拖拽分屏并持久记忆）；composer（队列消息/打断/一次全发、@model/子 agent、附件与大粘贴转文件）；命令面板与快捷键；刷新/重开按快照恢复；空/错/加载态；1440/1024/390 × 明暗 fixture | 默认工作台前端（组件 + store 切片 + API 接线） | 真实 bridge 浏览器 E2E：新建 worktree→起 agent→状态字形→切分屏→刷新恢复；390/1024/1440 无溢出；零控制台错误；fixture 截图基线 | 5–5.5 | S1.3、S1.4、S1.5（可提前做 UI 壳与契约） |
| S1.7 | **L2/L4 Review & Ship**：`runtime/review.py` + UI。diff viewer；行内批注模型（文件/行/范围/状态，跨编辑跟行，resolve）；batch send 给 owning agent；stage/commit + AI commit 文案；push（禁止静默 force；仅显式 `--force-with-lease`）；PR 创建与 checks 状态；hook 失败 Fix with AI | Review/Ship 后端 + UI + 单测/E2E | 批注→发回→agent 修改→重开仍跟行；commit/push/PR 真实仓库 E2E；force push 仅显式；hook 失败可 Fix with AI | 2–2.5 | S1.3、S1.6 |
| S1.8 | **L5 门禁首批 + Orca 对照验收 + 发布**：用本机 Orca 1.4.31x 录制 3 条对照任务（add→worktree→3 agents race→diff→ship；长会话中断恢复；审批处理）；golden E2E（真实 bridge，杀 daemon 后恢复布局/scrollback；关 App 后 agent 继续）；fixture 截图基线；第一批 ratchet 基线（大文件、热路径同步 I/O、同步 spawn、任意字号、手写状态映射、raw fetch）；perf contracts 框架（操作计数、fake clock）；`scripts/check-changed.sh`；`docs/reliability-gates.jsonc` 初版；全量门禁 + 3 轮 release-gate + 部署走查 + CHANGELOG/ACCEPTANCE/GLOBAL_CHECK；发布 v1.93.0 | 门禁脚本/基线/文档 + v1.93.0 | 3 条对照任务达标（步骤/点击/等待不更多）；`check-changed.sh` 可用；ratchet/perf 框架生效；发布门禁全绿 3/3 | 1.5–2 | S1.1–S1.7 |

**阶段验收**：§3.3 v1.93 硬验收全部通过。
**为什么先做**：Orca 验证过的核心循环 + 内核对齐；没有这一步，S2–S5 全是沙上建塔。
**并行日历工期**：9–11 工作日（乐观 2026-12-23 → 2027-01-04；保守至 2027-01-06）。

---

### 阶段 2 · v1.94「可扫读控制面 + 交付闭环」（18–21.5 人日 / 8–10 工作日）

**目标**：把「审阅 → 返工 → 证据 → 交付」闭合，并把散落的待处理收拢成统一控制面；从一句话目标直接起并行团队到交付卡。
**为什么**：Orchestrator.inc 验证自动返工闭环、Orca 验证审阅闭环、Agent Office 有证据/审批基因；用户只该做 Needs You 判断。
**解决什么**：Worker 完成 ≠ 可合入；review/冲突 ping-pong；待处理散落漏看；一句话目标到并行交付缺失。

| 编号 | 开发步骤（含关键内容） | 交付物 | 验收/门禁 | 人日 | 依赖 |
|---|---|---|---|---|---|
| S2.1 | **统一 Needs You + Activity Center + 通知**：后端 `runtime/activity.py` 从 Status Engine blocked(permission/question/auth)、workflow asks、orchestration escalations/questions、交付/返工事件、bot 请求（v1.96 接入）聚合为统一 item（id/kind/source/workspace/unread/pinned/createdAt/actions/deepLink），去重合并、已读/未读/批量已读/置顶、popover 就地动作、直达精确 pane；前端 Activity Center（newest-first、未读过滤、按类别/workspace 过滤）+ Header 铃铛徽标 + Dock 徽标（与 Needs You 计数同源）；通知仅 working→idle 发、按类别/workspace 静音、用户正在看时焦点抑制 | Activity API/投影 + Activity Center UI + 通知服务 + 单测/E2E | 同一事件在收件箱/铃铛/通知同源；去重/批量已读/直达 pane E2E；通知时机与静音/焦点抑制测试 | 3.5–4 | S1 |
| S2.2 | **Annotate AI Diff 批量化**：批注持久化（文件/行/范围/作者/状态/锚点）；跨编辑跟行（hunk 变化后锚点迁移，失效标注）；resolve/re-review；多选批注打包为结构化 prompt batch send 回 owning agent（新 turn 或队列）；发送回执与 agent 响应回流；UI 行内添加/编辑/删除/筛选/批量条 | 批注模型 + batch send API + UI + E2E | 多处批注一次发回→agent 修改→重开跟行→resolve 真实 E2E；锚点失效不误指 | 2–2.5 | S1.7 |
| S2.3 | **Reviewer Agent + CI/review/冲突自动返工**：reviewer 独立上下文按 spec/diff/tests 输出结构化 verdict（approve / request_changes + findings：severity/file/line/suggestion + 证据命令/结果）；反馈路由：PR CI 失败（检查结论+日志尾部）、PR review 评论、merge conflict（冲突文件+冲突块摘要）→ 失败摘要+相关 diff 回到 owning Worker 新 dispatch；最大轮次 + **熔断 3 次**（`DISPATCH_CIRCUIT_BREAK_FAILURES = 3`）+ 预算上限；无进展/超限 → 带失败历史升级 Needs You；同一失败指纹幂等不重复派发；事件日志可审计 | Reviewer 角色 + 反馈路由器 + 熔断/预算 + 单测/E2E | 真实失败 CI/评论/冲突→自动返工→通过；连续 3 次失败熔断并转 Needs You；预算超限停止；重复失败不重复派发 | 3.5–4 | S1.7、S2.1 |
| S2.4 | **交付卡**：聚合逐文件 diff 统计/摘要、测试与门禁结果、reviewer verdict、证据回执（命令/退出码/日志尾部/链接）、风险与未决项、重试/返工历史；动作：合入 / 提交 / PR / 回滚 / 要求修改；证据完整性校验（缺测试或证据不得显示「可合入」） | 交付聚合 API + Delivery Card UI + 单测/E2E | 交付卡证据完整性与动作 E2E；缺证据阻断；回滚可用 | 2–2.5 | S2.3 |
| S2.5 | **一句话 Mission**：Lead 规划 prompt/skill 产出 2–5 任务计划卡（标题/规格/文件边界/验收/依赖/Agent+模型/权限/预估），可编辑/增删/重排；确认后一键创建 Run/Tasks/Dispatches（复用 orchestration + session_workers），并行 Workers 在各自 worktree；Worker 提问 Lead 按计划代答并写审计记录，决策/高风险/不确定 → 升级 Needs You；Mission 视图基础（进度、任务 DAG、活动、交付卡） | Lead 规划/计划卡/代答审计 + Mission 视图 + E2E | 真实仓库 3 任务（新功能 + 修失败测试 + 并行 issue）一句话→计划卡→并行→返工→交付卡全链路 E2E | 3.5–4 | S2.3、S2.4、S1.6 |
| S2.6 | **编排 DB 化 + coordinator/mailbox/gates 模块化**：orchestration JSON → SQLite（表复用/新增，迁移脚本 + 回滚）；coordinator（phases、2s poll 可配、并发 4、DAG convergence）、mailbox（路由/wake/question reconciler）、decision gate store、dispatch circuit breaker 拆为独立模块；旧 API 保持兼容 | 编排 DB/模块 + 迁移 + 回归测试 | 旧数据迁移 dry-run 一致；coordinator/mailbox/gate/circuit breaker 单测；真实 bridge 旧编排 E2E 不回归 | 2–2.5 | S1.2、S2.3 |
| S2.7 | **门禁 / E2E / 发布**：新增真实 bridge E2E（Mission 3 任务闭环、Needs You 同源/去重/批量/跳转、返工熔断+预算+升级、交付卡证据完整性）；Activity Center / Mission / Delivery Card 三档宽度 fixture 截图；文档（ACTIVITY/MISSION/DELIVERY 等）；全量门禁 + 3 轮 release-gate + 部署走查；发布 v1.94.0 | E2E/截图/文档 + v1.94.0 | 全部新 E2E 零控制台错误；旧 E2E 全绿；release gate 3/3 | 1.5–2 | S2.1–S2.6 |

**阶段验收**：§3.3 v1.94 硬验收全部通过。
**并行日历工期**：8–10 工作日（乐观 2027-01-05 → 2027-01-14；保守至 2027-01-20）。

---

### 阶段 3 · v1.95「T3 级线程、上下文与性能」（13.5–16.5 人日 / 6–8 工作日）

**目标**：解决长会话询问慢/爆窗，补齐 T3 Code 的线程/交接/压缩/子 agent/权限契约，并用性能契约守卫。
**为什么**：这是用户最初的痛点；v1.94 多轮返工更依赖上下文预算；Orca/T3 已给出经过验证的版本级答案。
**解决什么**：`--resume` 整段历史导致慢与超窗；压缩阻塞对话；纠正/权限/子 agent 无统一契约；性能悄悄退化。

| 编号 | 开发步骤（含关键内容） | 交付物 | 验收/门禁 | 人日 | 依赖 |
|---|---|---|---|---|---|
| S3.1 | **Thread/Turn 持久化 + Journal**：Thread 跨 provider 进程退出存活；Turn 状态机（queued/running/waiting_input/settled/interrupted/failed）+ 结算（等 checkpoint/diff 完成）；journal 追加/回放/投影（text/tool/approval/status/compaction/checkpoint）；后台启动 / 发送后跳下一个；scratch thread；同 prompt 多模型并排；崩溃截断标记与中断 turn 续跑入口 | journal/thread 服务 + 前端线程列表/时间线 + 单测/E2E | 关 provider 再开会话与历史不丢；turn 结算语义测试；后台启动不阻塞当前对话；scratch/多模型可用 | 2.5–3 | S1.2、S1.4 |
| S3.2 | **Portable handoffs + Background compaction + 快问快答旁路 + 上下文仪表**：预算化交接器（原请求 + 最近轮次 + 关键工具结果；无 reasoning/原始工具态；省略留可检索引用；**新 prompt 永不截断**；默认 16k tokens，可配 1024–64000；超窗自动新会话）；后台压缩（空闲/阈值触发，不阻塞对话，journal 写入 tokensBefore/tokensAfter）；快问快答旁路（"现在怎么样/卡在哪/改了什么" 只喂状态摘要 + 最近结果 + 轻量模型，不 resume 长会话，不污染主 turn）；上下文仪表（占用、阈值、压缩/交接状态、一键压缩/新会话）；20 条评估集 + 长会话回归 | 交接/压缩/快问后端 + 上下文仪表 UI + 评估集 | 200+ turn 长会话快问快答本机 P95 ≤ 5s；交接预算/永不截断/超窗自动新会话单测；压缩不丢关键事实；仪表显示 tokens 前后 | 3.5–4 | S3.1 |
| S3.3 | **Subagent delegate**：`delegate_task` API/tool（换 provider/model、可选独立 worktree、预算）；父子 lineage 与深度上限；**子权限不超过父**；审批显示在父对话并可操作；结果作为父 turn 的 tool result 回传；子任务时间线 UI | delegate 服务 + 父子权限门禁 + UI | 子权限尝试升级被拒测试；审批出现在父对话 E2E；结果回传正确；深度上限生效 | 2–2.5 | S3.1、S3.4 |
| S3.4 | **权限模式统一 + capability 适配器**：模式 supervised / auto-accept-edits / auto / full-access；按 thread 选 / 项目覆盖 / managed policy 封顶；Remember 可撤销（store+UI 设置页）；Claude/Codex 映射表；adapter capability 描述符与协商（缺能力降级并提示）；统一事件契约（message/tool/approval） | 权限服务 + capability 契约 + 设置 UI | 各模式映射与封顶测试；Remember 撤销生效；capability 缺失降级提示；旧会话迁移默认模式 | 2–2.5 | S1.4 |
| S3.5 | **性能契约与 per-surface benchmark**：`tests/performance/*.performance.test.py`、`web/src/**/*.performance.test.ts`——只数操作（查询数/事件发布数/渲染帧/listener 数），硬编码期望，fake clock，秒级；per-surface benchmark（server/web/wire/startup/cold start/大 state）；替代 A/B 对比脚本；接入 CI 独立 job 与 release gate；记录基线 | perf 契约 + benchmark 脚本 + CI job + 基线记录 | perf contracts 通过；操作计数超标即红；基线入库；release gate 调用 | 2–2.5 | S1.8 |
| S3.6 | **门禁 / E2E / 发布**：真实长会话 E2E（200+ turn/大 transcript：快问快答不阻塞、压缩不丢关键事实、重启续跑）；subagent 权限不超父；权限模式迁移；perf contracts 独立 job；文档（CONTEXT/PERMISSIONS/PERF）；全量门禁 + 3 轮 release-gate + 部署走查；发布 v1.95.0 | E2E/文档 + v1.95.0 | 长会话 E2E 通过；perf job 绿；release gate 3/3 | 1.5–2 | S3.1–S3.5 |

**阶段验收**：§3.3 v1.95 硬验收全部通过。
**并行日历工期**：6–8 工作日（乐观 2027-01-15 → 2027-01-22；保守至 2027-02-01）。

---

### 阶段 4 · v1.96「Bots / AI 同事 + 团队 OS」（14.5–17.5 人日 / 8–9 工作日）

**目标**：把「AI 同事」产品化进主线（身份/灵魂/记忆/技能/自动化/群聊/模板/预算/绩效/培训），复活旧 One-person company 角色资产。
**为什么**：Orca Bots 与 Paperclip 证明「AI 同事/组织/培训」是长期留存与差异化。
**解决什么**：没有 24/7 在岗成员；纠正不沉淀；成本/质量不透明；团队视图缺失。

| 编号 | 开发步骤（含关键内容） | 交付物 | 验收/门禁 | 人日 | 依赖 |
|---|---|---|---|---|---|
| S4.1 | **Bot 模型与存储**：Bot = 名称/头像/purpose + 纯文件 soul/memory（0600，文件即真相 + 索引）+ skills + automations + folders + group chats + 模板目录（24 模板：修 Bug/发布/巡检/调研/每日简报等）；创建/编辑/停用（保留数据）/删除（两步确认）；旧 Mission Control 角色迁移映射与脚本 | Bot schema/存储 + 模板 + 迁移脚本 + UI | 文件权限 0600；停用保留数据；模板创建可用；旧角色迁移 dry-run 一致 | 2.5–3 | S1.2、S1.6 |
| S4.2 | **Bot 运行时 + 自动化 + 连接器首批**：Home Chat（可中途换 agent/model、注入记忆、与 worktree/thread 打通）；Group Chat（@多个同事、回复意图、抑制循环）；automations：schedule / webhook / PR / issue 触发器（GitHub + 通用 webhook 首批），动作 = 起 thread/task/发消息/请求审批；who-can-ask 与权限模式；bot 请求持久化/未决通知/结果回写 | Bot runtime + automations + connectors + UI | 模板 Bot 被 schedule/issue/群聊触发并交付写回 E2E；停用即停触发不丢数据；权限/whitelist 测试 | 3.5–4.5 | S4.1、S2.3、S2.1 |
| S4.3 | **Routines / Heartbeats + 预算 + 绩效**：定时与事件 Routines（复用 automations/workflows）；预算（每 bot/团队/日/周 token + 费用），超限自动暂停 + Needs You；每 Agent 指标：成功率/耗时/成本/返工次数/审批数；列表与详情 UI | Routines 服务 + 预算/绩效统计 + UI | 预算超限自动暂停并转 Needs You；指标聚合与展示测试 | 2–2.5 | S4.2 |
| S4.4 | **Skill Studio + eval 集 + saved test runs + 回归门禁**：从纠正/批注/bad case 一键生成 eval case；eval 集管理；saved test runs 与对比（通过率/成本/延迟）；skill 版本化（文件 + 元数据）；发布前必须跑 eval 集且回归通过才允许发布；Skill Studio UI | Skill Studio + eval 运行器 + 版本门禁 | eval 回归不通过阻止发布测试；saved run 对比；bad case 一键转 eval | 2.5–3 | S4.1、S3.1 |
| S4.5 | **Mission Room 团队视图 + Ready-made teams + 迁移**：团队名册、任务 DAG、活动流、交付卡、审批聚合；团队模板（角色/预算/技能/权限预设）；旧 One-person company 角色资产迁入；一键起团队 Mission | Mission Room + 团队模板 + 迁移 | 一键从模板起团队 Mission E2E；旧角色迁入后可用 | 2–2.5 | S2.5、S4.1 |
| S4.6 | **门禁 / E2E / 发布**：E2E（模板创建「修 CI 的同事」→ 定时/issue/群聊触发 → 交付 → 写回；Mission Room 一键起团队；eval 回归拦截）；fixture 截图（Bot Home/Group Chat/Mission Room/Skill Studio 三档宽度）；文档（BOTS/ROUTINES/EVALS）；全量门禁 + 3 轮 release-gate + 部署走查；发布 v1.96.0 | E2E/截图/文档 + v1.96.0 | 新 E2E 零控制台错误；release gate 3/3 | 2 | S4.1–S4.5 |

**阶段验收**：§3.3 v1.96 硬验收全部通过。
**并行日历工期**：8–9 工作日（乐观 2027-01-25 → 2027-02-03；保守至 2027-02-12）。

---

### 阶段 5 · v1.97「离开电脑 & 开放生态」（16.5–19.5 人日 / 9–11 工作日）

**目标**：手机 PWA 远程处理 Needs You；daemon 常驻韧性（切账号 Auto-continue）；外部 agent 经 MCP 接入；skills/plugins/workflows 开放生态切片；完成「万神造物」第一轮闭环。
**为什么**：Orca 手机 Home/Relay、T3 remote/outside agents/guest links、Orchestrator 手机 push 都证明「离开桌面 + 开放控制面」是产品级护城河。
**解决什么**：必须守电脑；错过审批；限额中断要手动续；封闭生态。

| 编号 | 开发步骤（含关键内容） | 交付物 | 验收/门禁 | 人日 | 依赖 |
|---|---|---|---|---|---|
| S5.1 | **手机 PWA**：响应式手机 Home（Sessions / Workspaces / Activity / Unread）；会话详情（读/回/停止/继续）；文件预览与简单编辑；diff 审阅与批注；审批 / Needs You 处理；Quick Commands；新建 workspace；Hand over / Start agent；用量与限额；触屏与键盘可访问性；断线/离线提示与重连；390px fixture 截图 | 手机 PWA 页面 + 适配 API + E2E | 真实手机视口走查：收到 Needs You→批准/回复→agent 继续；断网重连不丢；无溢出/零控制台错误 | 4–4.5 | S2.1、S3.1 |
| S5.2 | **配对与远程 + 推送 + IM**：配对码/QR/深链；LAN / Tailscale / 自托管 server 模式；设备管理与吊销；Web Push（自托管 VAPID）；状态 Live Activity 类通知；IM 其一（飞书或 Telegram）通知内审批/回复；安全：token/签名/最小暴露/防重放/限速 | 配对/远程服务 + push + IM adapter + 设置 UI | 配对→手机在线；设备吊销即失效；防重放/未授权拒绝测试；push/IM 审批闭环 | 3.5–4 | S1.1、S5.1 |
| S5.3 | **Always-on 韧性**：后台服务（launchd/systemd 等价）守护 daemon + 自动更新检查；限额/限流/失败退避重试；切模型/切账号 + Auto-continue（基于 S1.4 usage-limit 检测 + S3.1 恢复）；排队消息一次全发（send all）；通知告知已切换并续跑 | 后台服务脚本/安装器 + 重试/切换策略 + UI 提示 | 限额触发→切账号→自动续跑 E2E；退避/重试幂等；send all 可用；重启机器后服务自启 | 2–2.5 | S1.4、S3.2、S5.1 |
| S5.4 | **Outside agents via MCP + guest links**：MCP server（stdio + 本地/远程端点）：列出/发起/发消息/等待/读取 thread；权限分级 + 配对码；审计日志；guest links（只读 + 申请批准，可撤销/过期） | MCP server + guest link 服务 + 文档 | 外部 MCP 客户端发起并等待 thread E2E；guest link 越权被拒；撤销/过期生效 | 2–2.5 | S1.1、S1.2 |
| S5.5 | **开放生态切片**：skills hybrid stub + `skills get <name> --full` + live guide 分发；plugins manifest 校验/权限审查/本地安装升级（基于 Wave E 本地插件）；workflows 脚本化 + ask 审批 + 定时/webhook/PR/issue 触发；可选项见 §3.2 第 8 条（前提：前 5 项全绿且缓冲 ≥ 2 天） | skills/plugins/workflows 增强 + 文档 | manifest 校验/权限审查测试；skills live guide 获取；脚本化 workflow + ask + 触发 E2E | 3–4 | S2.6、S4.2（部分依赖 E1 已有本地插件） |
| S5.6 | **门禁 / E2E / 发布**：E2E（配对→手机处理 Needs You→agent 继续；断网重连；限额切账号 Auto-continue；外部 MCP 发起/等待 thread；guest link 审批；skills 分发）；fixture 截图；文档（REMOTE/MCP/OPEN）；全量门禁 + 3 轮 release-gate + 部署走查；发布 v1.97.0 | E2E/文档 + v1.97.0 | 新 E2E 零控制台错误；release gate 3/3；§3.3 v1.97 全部通过 | 2 | S5.1–S5.5 |

**阶段验收**：§3.3 v1.97 硬验收全部通过。
**并行日历工期**：9–11 工作日（乐观 2027-02-04 → 2027-02-16；保守至 2027-03-01）。

---

## 5. 工期估算与整体规划表

### 5.1 阶段汇总表（推荐模式：主线程 + 2–3 路 Worker 并行，7–8h/天有效产出）

| 阶段 | 版本 | 主题 | 人日 | 并行日历工期 | 最早开始 | 最晚结束 | 单线程对照 |
|---|---|---|---|---:|---|---|---:|
| S0 | 基线 | 收口基线 | 0.5–1 | 0.5–1 工作日 | 2026-12-22 | 2026-12-22 | 1 天 |
| S1 | **v1.93** | 内核 + Orca 核心循环 | 19.5–23.5 | 9–11 工作日 | 2026-12-23 | 2027-01-06 | 16–22 工作日 |
| S2 | **v1.94** | 可扫读控制面 + 交付闭环 | 18–21.5 | 8–10 工作日 | 2027-01-05 | 2027-01-20 | 14–20 工作日 |
| S3 | **v1.95** | T3 级线程、上下文与性能 | 13.5–16.5 | 6–8 工作日 | 2027-01-15 | 2027-02-01 | 11–16 工作日 |
| S4 | **v1.96** | Bots / AI 同事 + 团队 OS | 14.5–17.5 | 8–9 工作日 | 2027-01-25 | 2027-02-12 | 14–18 工作日 |
| S5 | **v1.97** | 离开电脑 & 开放生态 | 16.5–19.5 | 9–11 工作日 | 2027-02-04 | 2027-03-01 | 16–22 工作日 |
| **合计** | | | **82.5–100 人日** | **41–50 工作日**（≈ 8.5–10 周） | **2026-12-22** | **2027-03-01** | **74–100 工作日（≈ 15–20 周）** |

**整体结论（写死口径）**：
- **推荐并行模式**：执行工期 **41–50 工作日（≈ 8.5–10 周）**；加 **20–25% 风险缓冲** → **50–62 工作日（≈ 10–12.5 周）**，含缓冲最晚约 **2027-03-17** 完成 v1.97.0。
- **单线程模式**：执行 **74–100 工作日（≈ 15–20 周）**；含缓冲约 **90–124 工作日（≈ 18–25 周）**。
- 以上均按 5 天/周、仅扣周末；未扣法定节假日（元旦、春节等按国内假期需整体顺延约 1–2 周），未含用户评审等待与模型 API 限流等待。

### 5.2 里程碑表

| 里程碑 | 时间（推荐模式） | 判定标准 |
|---|---|---|
| **M0 基线收口** | 2026-12-22 | `dev` 干净、全量门禁绿、`feature/v1.93-runtime` 就绪 |
| **M1 v1.93 发布** | 2027-01-04 ～ 2027-01-06 | Orca 核心循环可用；3 条对照任务不劣于本机 Orca；杀 daemon 恢复现场 |
| **M2 v1.94 发布** | 2027-01-14 ～ 2027-01-20 | 一句话 Mission 3 任务交付闭环；返工熔断 3 次 + 预算 + Needs You；交付卡证据完整 |
| **M3 v1.95 发布** | 2027-01-22 ～ 2027-02-01 | 200+ turn 快问快答 P95 ≤ 5s；交接/压缩生效；perf contracts 绿 |
| **M4 v1.96 发布** | 2027-02-03 ～ 2027-02-12 | 模板 Bot 自动触发交付写回；Mission Room + 团队模板；eval 回归门禁 |
| **M5 v1.97 发布** | 2027-02-16 ～ 2027-03-01 | 手机 PWA 审批/回复闭环；MCP 外部 agent；Auto-continue；开放生态切片 |
| **缓冲关闭** | 不晚于 2027-03-17 | 20–25% 缓冲内收口，无未关闭 P0/P1 缺陷 |

### 5.3 并行分工（参考，非锁定；按文件边界切分）

| 阶段 | 主线程（我） | Worker A | Worker B | Worker C |
|---|---|---|---|---|
| S1 | 架构与 RPC 契约、端到端集成、审查/复测、门禁、Orca 对照、发布 | `runtime/daemon.py` + `state_db.py`（S1.1/S1.2） | worktree manager + adapters + status hooks（S1.3/S1.4/S1.5） | 默认工作台 UI + Review/Ship UI（S1.6/S1.7） |
| S2 | 契约/投影 schema、集成、门禁、发布 | Activity/Needs You + Annotate Diff（S2.1/S2.2） | Reviewer 返工 + 编排 DB 化（S2.3/S2.6） | 交付卡 + Mission + UI（S2.4/S2.5） |
| S3 | 上下文预算/交接规范、perf 门禁、集成、发布 | Thread/journal + handoff/compaction/快问（S3.1/S3.2） | Subagent + 权限/capability（S3.3/S3.4） | 上下文仪表/子任务/权限 UI + perf 脚本（S3.5 前端部分） |
| S4 | Bot 安全/权限边界、eval 门禁、集成、发布 | Bot 存储/模板 + runtime Home/Group Chat（S4.1/S4.2） | Automations/连接器 + Routines/预算（S4.2/S4.3） | Skill Studio + Mission Room + 团队模板 UI（S4.4/S4.5） |
| S5 | Always-on 策略、安全边界、集成、门禁、发布 | 手机 PWA（S5.1） | 配对/远程/push/IM（S5.2） | Outside MCP + guest links + 开放生态切片（S5.4/S5.5） |

> 纪律：Worker 只改自己负责的文件，不 commit/push；完成后交主线程审查、复测、修门禁、合并；主线程负责全部门禁与发布，不把验证抛给用户。

---

## 6. 每版 Definition of Done（所有版本统一）

1. **范围**：本项目阶段清单全部完成；任何未完成/降级项必须如实写进 `ACCEPTANCE.md` 并经用户确认，不得把部分完成报成完成。
2. **单测与 E2E**：新增/修复逻辑有单测；关键流程有真实 bridge/浏览器 E2E（零控制台错误）；`python3 -m unittest discover -s tests` 全绿；`pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check && pnpm --dir web test --run` 全绿；`bash scripts/check.sh`、`bash scripts/check-web.sh` 全绿。
3. **发布门禁**：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` 3/3。
4. **性能与 ratchet**：perf contracts（操作计数）通过；ratchet 基线只减不增；`bridge.py` 行数预算不增。
5. **视觉/UX**：1440/1024/390 + 明暗 fixture 截图更新；无溢出、无硬编码颜色/字号（仅 tokens）；空/错态给动作；后台启动不抢焦点；动效尊重 reduced-motion。
6. **安全**：测试只用临时 state/端口/仓库；无硬编码密钥；日志/transcript 脱敏；daemon socket 0600/同 UID + token；破坏性操作两步确认。
7. **文档**：`VERSION`、`CHANGELOG.md`、`docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md`、相关专题文档更新，带验证证据（命令/结果/时间/链接）。
8. **发布**：feature → dev → main（main 仅发布合并 + tag）；发布后在真实入口按用户点击路径走查并留存记录；标签 `vX.Y.0`。

---

## 7. 风险与应对

| 风险 | 概率 | 影响 | 应对 |
|---|---|---|---|
| daemon 迁移破坏现有主会话/终端路径 | 高 | 高 | 新旧并存、按域迁移（先 worktrees/sessions/events）；每域开关可回退；旧 API 兼容；真实 bridge E2E 守门 |
| SQLite 迁移丢数据/损坏 | 中 | 高 | 迁移前自动备份 + dry-run 校验 + 回滚脚本；WAL/0600；临时 state 演练；损坏备份测试 |
| 真实 Claude/Codex CLI 行为变化 | 中 | 高 | capability 适配器 + 终端 fallback；contract 测试 + 真实 CLI 冒烟；每版实测 |
| 范围蔓延（对标 Orca 49k 文件焦虑） | 高 | 中 | §3.2 写死非目标；变更需用户批准；顺手项进 backlog |
| 界面重做回归/UX 返工 | 中 | 中 | 先 UX rubric + fixtures 截图 + Orca 对照任务；390/1024/1440 × 明暗 |
| 工期估计偏差 | 中 | 中 | 20–25% 缓冲；超 2 天/20% 停下报告；不静默压缩下一阶段 |
| 性能悄悄退化 | 中 | 中 | 操作计数 perf contracts + 基准 CI + release gate |
| 手机/远程安全暴露面 | 中 | 高 | 0600/同 UID/token/签名/防重放/设备吊销/最小暴露面；guest 只读可撤销；安全用例进 E2E |

---

## 8. 开工动作（阶段 0，待用户指令后执行）

1. 清点主仓库 `dev` 未提交的 v1.90 改动并提交/合入（feature 分支 → dev）。
2. 审查并提交 worktree `feature/v1.92-wave-e` 的 E1–E3，合入 `dev`；核对 v1.91 D1 输入。
3. 复跑全量门禁并记录基线；打基线 tag；切 `feature/v1.93-runtime`。
4. 进入 S1.1/S1.2：先冻结 `runtime/` 模块契约、RPC 信封、`office.db` schema 与文件边界，再开 2–3 路 Worker。

---

## 附录 A · 4 路 Worker 敏感性（分析，不改变锁定基线）

**结论**：把 Worker 从 2–3 路加到 4 路，整体只会提前约 **15–20%**（约 **7–8 个工作日 / 1.5–2 周**），不会线性提前 30%+。原因是主线程的契约冻结、审查合入、集成修门禁、E2E 与发布是串行瓶颈（各阶段约 30–40% 工作量不可并行），且 4 路会带来更多合并冲突与返工。

| 阶段 | 版本 | 基线 2–3 路（工作日） | 4 路（工作日） | 说明 |
|---|---|---:|---:|---|
| S0 | 基线 | 0.5–1 | 0.5–1 | 收口是串行动作，无并行空间 |
| S1 | v1.93 | 9–11 | 7–9 | 4 路分别做 daemon+DB / worktree+adapter / status engine / 工作台 UI；Review&Ship 与集成由主线程收尾 |
| S2 | v1.94 | 8–10 | 7–9 | Activity / Annotate Diff / Reviewer 返工 / 交付卡+Mission 可并行；编排 DB 化须与 Reviewer 同步契约 |
| S3 | v1.95 | 6–8 | 5–7 | 后端 handoff/compaction 与 UI/权限/perf 可并行，但依赖 S3.1 接口先冻结 |
| S4 | v1.96 | 8–9 | 6.5–8 | Bot 存储 / runtime+automations / Skill Studio / Mission Room 可并行；大量共享 Bot 模型，需首日冻结 |
| S5 | v1.97 | 9–11 | 7–9 | PWA / 远程推送 / MCP+guest / 开放生态可并行；安全边界与配对协议需单独 owner |
| **合计** | | **41–50 工作日** | **约 33–43 工作日（≈6.5–8.5 周）** | 节省约 7–8 个工作日 |

- **4 路含 20–25% 缓冲**：约 **40–54 工作日（≈8–11 周）**；最晚完成约 **2027-03-05**（基线为 2027-03-17）；执行完成窗口约 **2027-02-18**（基线 2027-03-01）。
- **4 路真正生效的前提**：① 每阶段首日主线程冻结接口/schema/文件所有权表；② 共享文件（`bridge.py`、`App.tsx`、`types.ts`、`client.ts`、store、`tokens.css`）只由主线程或唯一 owner 修改，Worker 只写各自新模块；③ 主线程保留 40–50% 时间用于审查/集成/复测；④ 分波合入，不 4 份 diff 同时砸进来；⑤ Codex 账号并发额度足够（否则会限流排队，反而更慢）。
- **4 路的主要风险**：合并冲突与契约漂移 ↑、集成缺陷 ↑、主线程审查队列变长；若门禁失败率明显上升，收益会被吃回。因此建议：**4 路执行 + 关键路径阶段（S3）保持 2–3 路精干**，基线仍按 41–50 工作日承诺。

---

*本文档状态：LOCKED v1.0（2026-12-21）。任何变更需用户明确批准并更新版本号。*
