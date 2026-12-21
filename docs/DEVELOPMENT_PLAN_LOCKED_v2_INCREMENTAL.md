# 开发计划锁定版 v2 · 现有产品原地升级（v1.93 → v1.99）

> **⚠️ 已被 [`DEVELOPMENT_PLAN_v3_BOUNDED.md`](DEVELOPMENT_PLAN_v3_BOUNDED.md) 取代（2026-12-21）：v2 未对照现有代码，边界模糊。v3 基于代码盘点重写，以 v3 为准；本文件仅留档。**
>
> 锁定日期：2026-12-21 · 状态：**SUPERSEDED（原 LOCKED v2）**
> 上一版 [`DEVELOPMENT_PLAN_LOCKED_v1.93_v1.97.md`](DEVELOPMENT_PLAN_LOCKED_v1.93_v1.97.md) 把「以 Orca 为参考做产品升级」做成了「重做内核」（新 daemon、迁 SQLite、重写工作台），算出 41–50 个工作日（2–3 个月），属于过度设计，**已废弃**。
> 本版原则只有一句：**不重做、不换地基，在现有 Agent Office 产品上做增量升级。**
> 参考蓝图仍是 [`PRODUCT_DISTILLATION_WANSHEN.md`](PRODUCT_DISTILLATION_WANSHEN.md)，但只取其中**可直接加到现有产品上的高杠杆能力**。

---

## 0. 纠正声明

| 项 | 旧版（已废弃） | 新版（本文件） |
|---|---|---|
| 做法 | 新建 `runtime/` daemon、SQLite `office.db`、重写 worktree-native 工作台 | **复用现有 bridge.py / orchestration.py / session_host.py / workflows.py / extensions.py + 现有 React 工作台**，按能力增量加模块与面板 |
| 数据 | 旧 JSON 迁 SQLite | **继续用现有 JSON state**，不迁数据 |
| 工期 | 41–50 工作日（2–3 个月） | **18–24.5 工作日（≈3.5–5 周）**（2–3 路 Worker 并行，含每版门禁/发布）；**4 路约 15–20 工作日（≈3–4 周）** |
| 首个价值 | 先造内核，v1.93 才见产品 | **第 1 周内出 v1.93 + v1.94**：快问快答/上下文预算 + Worktree 卡片/一句话起多 Agent |

**工期口径**：下表「天」= **并行日历工作日**（我 + 2–3 路 Codex Worker，7–8h/天，已含每版完整门禁 + 3 轮 release-gate + 部署走查）。不是人日。未含模型 API 限流等待、用户评审等待、法定节假日；整体另加 25% 缓冲。

---

## 1. 复用的现有资产（不动）

- **后端**：`bridge.py`（21562 行，预算 21564，**不新增行**；新路由沿用 `extension_runtime.py` 模式挂新模块）、`orchestration.py`、`session_host.py`、`agent_sessions.py`、`agent_chat_host.py`、`workflows.py`、`extensions.py`、`mcp_runtime.py`、`plugins.py`、`code_workspace.py`、`competitor_radar.py`。
- **前端**：React 18 + TS + Vite + pnpm + Zustand 四导航工作台、MainSessionView（文件/终端/命令/会话）、WorkflowsPanel、NeedsYouInbox（含工作流审批）、EcosystemPanel（MCP/插件/竞品雷达）、API client/types。
- **兼容层**：旧 `work.html`/`index.html`/`workbench.html` 与旧 API 保留。
- **门禁**：907 项 Python unittest、1037 项 Vitest、13 套真实 bridge E2E、`scripts/check.sh`、`scripts/check-web.sh`、`scripts/release-gate.sh`、行数预算。

**不动的决定**：不新建 daemon；不迁 SQLite；不重写工作台；不改现有入口与权限边界；不删除旧页面。之前 v1 计划里的「L0–L5 内核重排」降级为设计原则，不列入本轮工期。

---

## 2. 锁定的升级规则

1. **小版本快发**：v1.93 → v1.94 → v1.95 → v1.96 → v1.97 → v1.98 → v1.99，顺序固定；每版 2–4 个工作日，独立验收、独立发布。
2. **只加不改地基**：新能力写成新模块/新面板，接入现有 API client 与导航；`bridge.py` 行数不增；共享文件（`App.tsx`、`types.ts`、`client.ts`、store、`tokens.css`）只由主线程或唯一 owner 改，Worker 只写自己的新文件、不 commit/push。
3. **每版 DoD**：相关单测 + 真实 bridge E2E（零控制台错误）+ 全量 `unittest` + `check.sh` + `check-web.sh` 全绿 + 3 轮 `release-gate.sh` 3/3 + 部署/真实入口走查 + VERSION/CHANGELOG/ACCEPTANCE/GLOBAL_CHECK 如实记录；`feature → dev → main`（main 仅发布 + tag）。
4. **范围写死**：本轮**不做** Computer Use/浏览器自动化/Design Mode、不做 20+ 适配器、不做云 Relay/原生 App、不做自动 push/merge、不静默 force push、不改写 `CLAUDE.md`/`AGENTS.md`。
5. **变更/延期**：每版范围变更需用户批准；单版超过预估上限 1 个工作日就停下报告（已完成/卡点/剩余/选项），不静默拉长整个计划、不把未完成项带进下一版。
6. **估算诚实**：每版工期含门禁与发布；若某版实际超时，优先把非核心子项移入 backlog 保发布节奏，不砍验收。

---

## 3. 升级步骤与工期（WBS）

### v1.93 · 快问快答 + 上下文预算/压缩 + 上下文仪表（2–3 天）
> 解决原始痛点：任务跑久后问一句要等很久。**1 天内让「现在怎么样」不再等主对话。**
- **R1.1 快问快答旁路**：新模块（如 `quick_ask.py`，经现有路由委托）+ `/api/sessions/<id>/quick-ask`。只喂「会话状态摘要 + 最近工具结果/改动摘要 + 轻量模型」；不 resume 长历史、不写主 transcript（或写独立旁路记录）；返回结构化回答（现状/卡点/下一步/依据）。
- **R1.2 上下文预算与便携交接**：预算化交接器（原请求 + 最近轮次 + 关键工具结果；不带 reasoning/原始工具态；省略留引用；新 prompt 永不截断；默认 16k tokens 可配 1024–64000）；超窗自动开新会话/交接；后台压缩（空闲/阈值触发，不阻塞对话，记录 tokensBefore/After）。
- **R1.3 前端**：MainSession 加「快问快答」入口 + 旁路回答卡片（不打断主 turn）；上下文占用仪表（占用/阈值/一键压缩/新会话）；交接提示；390/1024/1440 × 明暗 fixture。
- **R1.4 门禁/发布**：长会话单测 + 真实 bridge E2E（构造 200+ turn 大 transcript：快问快答不读长历史、响应 ≤5s 量级；压缩后关键事实保留）；全量门禁 + 发布 v1.93.0。

### v1.94 · Worktree 卡片 + 一句话起多 Agent（race）+ 每 worktree 面板与恢复（3–4 天）
> Orca 核心循环第一版：add → worktree → agent(s) → watch → diff。
- **R2.1 后端聚合**：复用 `code_workspace.py` + `orchestration`/`session_host` 现有 worktree 与 run 数据，加 `/worktrees/cards` 聚合接口（状态、分支、agent、改动数、最近活动、耗时）；统一状态小 resolver（working/blocked/done/failed/idle，禁止组件手写映射）。
- **R2.2 前端 worktree-first 首页/侧栏**：Repo → Worktree 卡片（状态字形/agent/分支/改动数）；空态引导添加仓库。
- **R2.3 prompt-first launcher**：一句 prompt + 选 2–4 个 agent/model → 一次创建 N 个 worktree 并并行启动（复用现有 run 派发）；卡片并排显示进度/状态/diff 数；可停止/继续/删除（两步确认）。
- **R2.4 每 worktree 标签与恢复**：Chat / Terminal / Files / Diff 标签复用现有组件；布局与选中 worktree 记忆（刷新/重开恢复）；状态字形与 Needs You 计数同源。
- **R2.5 门禁/发布**：真实仓库 E2E（一句 prompt 起 2 个 agents race → 看 diff → 切换 → 刷新恢复）；三档宽度 fixture；全量门禁 + 发布 v1.94.0。

### v1.95 · 统一 Needs You + Activity Center + 通知（2–2.5 天）
> 把散落的待处理收拢成一个可扫读收件箱（Orca Activity Center 的增量版）。
- **R3.1 聚合 API**：新模块 `activity.py` 汇总现有 NeedsYouInbox、workflow asks、orchestration escalations/questions、agent blocked 状态（来自现有会话/流事件）；统一 item schema（id/kind/source/workspace/unread/pinned/createdAt/actions/deepLink）、去重合并、已读/批量已读/置顶、直达精确面板。
- **R3.2 前端**：Activity Center 页面（newest-first、未读过滤、按类别/workspace 过滤、行内动作）+ 顶栏铃铛徽标（与 Needs You 计数同源）。
- **R3.3 通知**：仅在 working→idle 且页面隐藏/未聚焦时发；按类别/workspace 静音；点击直达。
- **R3.4 门禁/发布**：同一事件收件箱/铃铛/通知同源 E2E；去重/批量已读/跳转 E2E；fixture；全量门禁 + 发布 v1.95.0。

### v1.96 · 行内批注批量化 + Reviewer 自动返工 + 交付卡（3–4 天）
> Worker 完成 ≠ 可合入；审阅 → 返工 → 证据 → 交付闭环。
- **R4.1 行内批注**：在现有 Files/Diff 面板加批注（文件/行/范围/作者/状态）；跨编辑跟行与失效标注；resolve/re-review；多选批注打包成结构化 prompt **批量发回 owning agent**（新 turn/队列）；发送回执与 agent 响应回流。
- **R4.2 Reviewer Agent**：独立上下文按 spec/diff/tests 输出结构化 verdict（approve / request_changes + findings：severity/file/line/suggestion + 证据命令/结果）。
- **R4.3 自动返工**：CI 失败（检查结论 + 日志尾部）、PR review 评论、merge 冲突（冲突文件 + 摘要）→ 失败摘要 + 相关 diff 回到 owning Worker 新 dispatch；熔断 3 次 + 预算上限；无进展/超限 → 带失败历史转 Needs You；同失败指纹幂等不重复派发。
- **R4.4 交付卡**：聚合逐文件 diff 统计、测试/门禁结果、reviewer verdict、证据回执（命令/退出码/日志尾部/链接）、风险与未决项、返工历史；动作：合入/提交/PR/回滚/要求修改；缺证据不得显示「可合入」。
- **R4.5 门禁/发布**：真实 CI 失败/评论/冲突 → 自动返工 → 通过 E2E；熔断 3 次 + 预算 + 升级 Needs You；交付卡证据完整性；fixture；全量门禁 + 发布 v1.96.0。

### v1.97 · 一句话 Mission + 并行 Workers + Mission 视图（2–3 天）
> 一句话目标 → 可改计划卡 → 并行团队 → 交付。
- **R5.1 Lead 计划**：prompt/skill 产出 2–5 任务计划卡（标题/规格/文件边界/验收/依赖/Agent+模型/权限/预估），可编辑/增删/重排。
- **R5.2 一键并行**：确认后创建现有 orchestration Run/Tasks/Dispatches（复用现有 `orchestration.py` 与 worker 派发），各 Worker 在独立 worktree；Worker 提问 Lead 按计划代答并写审计记录，高风险/不确定 → 升级 Needs You。
- **R5.3 Mission 视图**：任务 DAG/进度、活动流、交付卡入口。
- **R5.4 门禁/发布**：真实仓库 3 任务（新功能 + 修失败测试 + 并行 issue）一句话 → 计划卡 → 并行 → 返工 → 交付卡 E2E；全量门禁 + 发布 v1.97.0。

### v1.98 · AI 同事（Bots 精简）+ 自动化 + eval 基础（3–4 天）
> 把旧 Mission Control 角色资产产品化进主线（Orca Bots + Paperclip 的轻量版）。
- **R6.1 Bot 模型/存储**：名称/头像/purpose + 纯文件 soul/memory（0600）+ 技能引用 + 自动化 + folders + 群聊 + 模板首批 8 个（修 CI/发布/巡检/调研/每日简报/Review/补测试/文档）；创建/编辑/停用（保留数据）/删除（两步确认）；旧角色迁移映射。
- **R6.2 运行时与自动化**：Home Chat（可中途换 agent/model）；Group Chat（@多个同事、抑制循环）；automations 复用现有 workflows 的定时/webhook/PR/issue 触发；who-can-ask 与权限模式；bot 请求持久化/未决通知/结果回写。
- **R6.3 预算/绩效 + eval 基础**：每 bot 预算（超限暂停 + Needs You）；成功率/耗时/成本/返工统计；Skill Studio 精简版（纠正/批注/bad case 一键成 eval case；保存 runs；eval 回归不过不允许发布 skill）。
- **R6.4 门禁/发布**：模板 Bot 被定时/issue/群聊触发 → 交付写回 E2E；预算暂停 E2E；eval 拦截发布测试；fixture；全量门禁 + 发布 v1.98.0。

### v1.99 · 手机 PWA + 远程审批/推送 + Auto-continue + MCP 外部 Agent（3–4 天）
> 离开电脑也能处理 Needs You；外部 Agent 可接入。
- **R7.1 手机 PWA**：响应式手机 Home（Sessions/Workspaces/Activity/Unread）；会话读/回/停/续；文件预览；diff 查看与批注；审批/Needs You 处理；Quick Commands；新建 workspace；Hand over/Start agent；用量限额；断线重连提示；390px fixture。
- **R7.2 配对/远程/推送**：配对码/QR/深链 + LAN/Tailscale/自托管最小版；设备管理与吊销；Web Push（或 IM 其一：飞书/Telegram）通知内审批/回复；安全：token/签名/防重放/限速/最小暴露。
- **R7.3 Always-on 韧性**：后台服务脚本（launchd/systemd 等价）守护 bridge/daemon 等价进程；限额/限流/失败退避重试；切模型/账号 Auto-continue（基于现有 usage-limit 检测）+ 排队消息 send all。
- **R7.4 Outside agents via MCP + guest links**：MCP server（list/launch/message/wait/read threads）+ 权限分级 + 配对码 + 审计；guest link（只读 + 申请批准，可撤销/过期）。
- **R7.5 门禁/发布**：手机视口 E2E（配对 → Needs You 批准/回复 → agent 继续 → 断网重连）；Auto-continue E2E；外部 MCP 客户端 E2E；guest link 越权被拒；全量门禁 + 发布 v1.99.0。

---

## 4. 整体规划表（2–3 路并行，含门禁/发布；起算 2026-12-22 周二，仅扣周末）

| 版本 | 主题 | 工期（工作日） | 最早结束（累计） | 最晚结束（累计） | 核心验收 |
|---|---|---:|---|---|---|
| **v1.93** | 快问快答 + 上下文预算/压缩 + 仪表 | 2–3 | 2026-12-23 | 2026-12-24 | 200+ turn 长会话快问快答不读长历史、≤5s 量级；压缩保留关键事实 |
| **v1.94** | Worktree 卡片 + 一句话起多 Agent race + 面板/恢复 | 3–4 | 2026-12-28 | 2026-12-30 | 真实仓库一句 prompt 起 2 agents race → diff → 刷新恢复 |
| **v1.95** | 统一 Needs You + Activity Center + 通知 | 2–2.5 | 2026-12-30 | 2027-01-04 | 同源/去重/批量已读/直达；通知 working→idle + 静音 + 焦点抑制 |
| **v1.96** | 行内批注批量化 + Reviewer 自动返工 + 交付卡 | 3–4 | 2027-01-04 | 2027-01-08 | 真实 CI 失败/评论/冲突 → 返工 → 通过；熔断 3 次+预算；交付卡证据完整 |
| **v1.97** | 一句话 Mission + 并行 Workers + Mission 视图 | 2–3 | 2027-01-06 | 2027-01-13 | 真实仓库 3 任务一句话 → 计划卡 → 并行 → 交付卡 |
| **v1.98** | AI 同事（Bots 精简）+ 自动化 + eval 基础 | 3–4 | 2027-01-11 | 2027-01-19 | 模板 Bot 被定时/issue/群聊触发 → 交付写回；eval 拦截发布 |
| **v1.99** | 手机 PWA + 远程审批/推送 + Auto-continue + MCP 外部 Agent | 3–4 | 2027-01-14 | 2027-01-25 | 手机配对 → Needs You 批准/回复 → agent 继续；外部 MCP 接入；guest link |
| **合计** | | **18–24.5 工作日（≈3.5–5 周）** | **2027-01-14** | **2027-01-25** | |

**结论**：
- **2–3 路并行**：执行 **18–24.5 工作日（≈3.5–5 周）**；**第 1 周内出 v1.93 + v1.94**（原始痛点 + Orca 核心循环）；前 4 版到 2027-01-04～01-08（约 2–2.5 周）。
- **4 路并行**：约 **15–20 工作日（≈3–4 周）**（提速约 15–20%，见 §5）。
- **含 25% 风险缓冲**：约 **23–31 工作日（≈4.5–6 周）**，最晚约 **2027-02-01**。
- 按国内法定节假日（元旦等）再顺延约 1–2 天。
- 对比旧版：最晚完成从 2027-03-17 提前到约 2027-02-01（含缓冲），整体缩短约 6 周。

---

## 5. 4 路 Worker 说明（沿用上一轮结论）

- 4 路只提速 **15–20%**，不会翻倍：主线程的契约冻结、审查合入、集成修门禁、E2E 与发布仍是串行瓶颈；4 路合并冲突与契约漂移风险更高。
- 适配方式：每版首日冻结接口/文件所有权；共享文件单一 owner；分波合入；主线程保留 40–50% 时间审查/复测；S3 类共享面大的版本（v1.95/v1.97）保持 3 路 + 1 路做独立验收/文档。
- 前提：Codex 账号并发额度足够（避免限流排队）。

---

## 6. 风险与应对

| 风险 | 应对 |
|---|---|
| 碰共享文件造成冲突（`bridge.py`、`App.tsx`、`types.ts`、`client.ts`） | 新功能一律新模块/新组件 + 路由委托（照 `extension_runtime.py` 模式）；共享文件仅主线程或唯一 owner 改；`bridge.py` 行数不增 |
| 快问快答/压缩质量不够 | 评估集（20 条问题）；不 resume 长历史的硬证据；保留「压缩前 tokens/压缩后 tokens」与关键事实回归 |
| Reviewer/返工死循环或预算失控 | 熔断 3 次 + 预算上限 + 无进展检测 + 指纹幂等 + 超限转 Needs You |
| 手机/远程暴露面 | 0600/同 UID/token/签名/防重放/设备吊销/限速/最小暴露；guest 只读可撤销；越权用例进 E2E |
| 每版门禁拖慢节奏 | 门禁耗时已计入工期；4 轮以上发布可改为「本地门禁 + 关键版本 3 轮 release-gate」，由主线程决定并在 ACCEPTANCE 记录 |
| 单版超时 | 超 1 个工作日停下报告；非核心子项进 backlog，保发布节奏不砍验收 |

---

## 7. 下一步

用户说「开工」后从 **v1.93** 开始：按「先验证再改」——先确认现有 `session_host`/`agent_sessions`/`MainSessionView` 的快问快答与上下文接口位置、跑相关测试，再冻结 `quick_ask` 与 handoff 的小契约，然后开 Worker 并行（R1.1/R1.2/R1.3），主线程集成、门禁、发布 v1.93.0。

---

*本文档状态：LOCKED v2（2026-12-21）。取代 v1 内核重写版。任何范围/顺序/工期变更需用户明确批准并更新版本号。*
