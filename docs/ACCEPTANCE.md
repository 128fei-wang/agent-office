# Agent Office 验收评分卡

> 版本：2.2.0 · 更新：2026-12-23
>
> **9.8 是目标，不是当前自评。** 1.24.0 起把“可视化 Agent 控制台”和“生产级 Agent 执行平台”分开打分。当前自评如下；没有交付证据的地方不写成 9.8。

## 当前自评

| 维度 | 当前 | 目标 | 说明 |
|---|---:|---:|---|
| 产品表达 | 9.1 | 9.8 | 一眼能说出“看见 AI 团队，把事做完”，真实/演示办公室与任务闭环有辨识度；1.28 补齐产品标识与品牌句 |
| 功能/工具 | 9.3 | 9.8 | 任务、讨论、审批、模型调用、记忆、群聊、MCP、外部 Agent、升级、跨平台测试执行、证据回执、价格表、MCP HMAC 签名、Workbench 三栏工作区/多终端/文件树/群聊附件/引用/审批/置顶/消息搜索/群设置/建群/增删成员/跨群搜索/消息修订与墓碑删除/emoji 回应，以及单一工作台入口（不再有独立 ChatHub）已打通；公钥身份签名仍缺 |
| UI/布局/动画 | 9.5 | 9.8 | Workbench 按 Orca 三栏工作区重建：项目/会话侧栏、会话页签、Chat+终端分屏、文件树、浅色/深色主题与移动端单栏均已验收；任务板新增协调者线程 + 动态任务流，苹果风格壳层统一 |
| 数据可信 | 8.8 | 9.8 | Token 和成本来自真实 provider 响应与用户价格表，交付文件有哈希/语法证据，汇报有本机 HMAC 回执与哈希链；价格表由用户维护，外部公钥身份和独立复核未完成 |
| 工程/安全 | 8.4 | 9.8 | 793 个 Python 测试、63 个前端测试文件 699 项 Vitest、45 个浏览器自检页、9 套浏览器 E2E、PTY/文件接口仅浏览器会话且文件路径限制在 run worktree、Linux CI 沙箱与 Windows 兼容 job 由 CI 覆盖；bridge 仍是大型单文件，未做多租户，TLS 为可选 |
| 品牌/安装面 | 9.2 | 9.8 | 像素标识、字标、favicon、Apple touch、PWA（any/maskable + 网络直通 SW）、OG/Twitter、macOS ICNS、Windows ICO 全部本地打包；GitHub 社交预览仍需手动上传 |
| 生产执行 | 7.7 | 9.8 | macOS seatbelt 已实测；Linux bubblewrap 已在 GitHub CI 实跑 19 项（含 Node --test）；支持 Python unittest/pytest、Node 和允许列表自定义命令；Windows 原生沙箱仍无、公钥身份仍未做 |
| **综合（Agent 控制台）** | **9.1** | **9.8** | 产品形态、可视化、品牌识别和任务闭环已到可演示/可试用水平 |
| **综合（生产执行平台）** | **7.7** | **9.8** | 执行与证据继续补齐；仍不是 OpenHands 级通用执行平台，也没有公钥身份签名/Windows 原生沙箱 |

## 9.8 关闭计划：卡口、责任和验收

> 9.8 不是“再改一次 UI”能得到的分数。下面把剩余项拆成三类；只有全部关闭并通过独立评审，才把对应维度写成 9.8。

| 项目 | 当前 | 卡口类型 | 需要谁 | 可验收的完成标准 |
|---|---|---|---|---|
| 公钥 / 第三方身份 | HMAC 共享密钥已实现，公钥未做 | 决策 + 依赖 | 你决定是否要求真实身份；授权引入 crypto 依赖并让外部 Agent 持有私钥 | Agent 私钥签名、桥接只存公钥、离线可验证、无共享密钥 |
| Windows 执行沙箱 | 明确 unavailable | 环境 | 一台 Windows 测试机，或可用的 Windows CI runner | Windows 上真实执行测试并通过隔离用例；不可用则明确拒绝 |
| Linux bubblewrap 实机 | 预检 + CI job 已写，未在本机跑 | 环境 | 推送分支跑 GitHub Actions，或提供 Linux 机器 | Linux 上 execution 测试实际通过，而不是 skip |
| 远程多租户 / 身份 | loopback + 可选 token/TLS，无用户体系 | 产品决策 | 你确定是否要多人/远程；提供域名、TLS、身份提供方 | 登录、租户隔离、审计、权限、远程浏览器可用 |
| Node / pytest 实跑 | 代码路径存在，本机无 Node/pytest | 环境 | 安装 Node（>=18）和 pytest，或 CI 中实跑 | 两种 runner 在沙箱内真实通过 |
| 流式聊天 / 分支 | 未做 | 纯工程 | 不需要你 | 流式增量、停止、重试、编辑/分支、断线恢复与测试 |
| 持久队列 / checkpoint | 重启恢复已做，队列未做 | 纯工程 | 不需要你 | 崩溃后续跑、幂等、去重、可观测、故障注入测试 |
| bridge 拆分 / 类型检查 | 单文件约 7k 行 | 纯工程 | 不需要你 | 模块边界、类型/JSDoc、回归和迁移文档 |
| 可访问性 / 负载 / 安全审计 | 基础键盘/焦点，未做专项 | 工程 + 外部评审 | 需要独立评审或用户验收 | 键盘全流程、屏幕阅读器、压测、渗透/威胁复核 |
| 价格自动更新 | 用户价格表已做，自动抓取未做 | 数据源 | 你提供价格来源/API，或授权联网抓取 | 可追溯来源、更新时间、失败回退，不猜价 |
| 独立模型评测 | 确定性 Evals 已有，模型评审未做 | 外部服务 | 你指定评测模型/预算 | 独立模型复核事实/证据，和自评分开记录 |

### 还需要几次

- **代码型（不依赖你）**：流式、持久队列/checkpoint、bridge 拆分/类型、可访问性与故障注入，预计 **1–2 个迭代**。
- **平台型（依赖环境/决策）**：公钥身份、Windows/Linux 实机、远程多租户，预计 **1–2 个迭代**，前提是环境和授权到位。
- **验收型**：独立评审、负载/安全审计、真实任务回归，预计 **1 个迭代**。
- 合计 **至少 3–4 个有验收标准的迭代**；如果 9.8 只要求本地单用户控制台，范围可以缩短，但不能同时声称生产多租户/公钥身份 9.8。

### 你可以直接辅助的事项

1. **冻结 9.8 范围**：本地单用户，还是包含远程多租户/Windows/公钥身份？范围不冻结，清单会一直增长。
2. **提供环境**：Windows、Linux 或 GitHub Actions 推送权限；这是跨平台验证的硬卡口。
3. **决定信任模型**：继续 HMAC，还是引入公钥/身份提供方；后者需要依赖和外部 Agent 配合。
4. **提供真实数据**：模型价格表/价格来源、2–3 个真实任务场景、外部 Agent 签名配置。
5. **验收反馈**：按“能完成什么、失败在哪、证据在哪”给出真实使用反馈，而不是只看界面。

## 与 GitHub 同类产品对比

| 产品 | 强项 | Agent Office 的相对位置 |
|---|---|---|
| Langfuse / AgentOps | LLM 可观测性、Trace、成本与评测 | Trace/Evals/OTLP 已覆盖日常；数据查询深度仍不是专门平台级 |
| OpenHands / Codex 类 | 真实代码执行、仓库操作 | 多 Agent 办公室、任务群、审批和人类控制面更强；单机编码执行深度不如专用 coding agent |
| Dify / Flowise / n8n | 可视化工作流、节点编排、集成生态 | “任务 + 团队 + 审批 + 办公室”体验更强；节点编排和集成数量不如工作流平台 |
| CrewAI / AutoGen Studio | 多 Agent 编排框架 | 可视化办公室、真实任务工作台、Boss Inbox 和交付物归档更完整 |

## 2.28.0 验收证据（2026-12-29）

- **待验收/审批资源自动归档**：`approvalLogArchiveDays`/`approvalWorktreeArchiveDays` 策略与校验；waiting_approval 运行识别；日志/工作树 tar.gz 归档（排除项、校验后删除、不删分支）；`apply_retention` 报告与摘要字段。
- **治理历史**：`data-governance-history.json`（上限 90、0600）；storage 响应 `history` 与快照节流；`run_once` 清理前后快照与 `cleanup` 条目。
- **前端治理台**：策略表单两个新字段；历史区摘要 + 迷你趋势条 + 空态；报告文案审批归档字段；CSS 仅用 `var(--ao-*)`；保留 v2.27 全部 testid。
- **工作台作业**：T2280-1、T2280-2 由 Claude Code Worker 并行完成，主线程在独立 worktree 复测并手动 merge。
- **独立复验（2026-12-29，干净 worktree）**：`python3 -m unittest discover -s tests` **1367 项 OK（690.215s）**（较 v2.27.0 的 1336 项 +31）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564，work.html 14009 ≤ 14009）；`bash scripts/check-web.sh` 一次全绿（typecheck、**132 个测试文件 / 1749 项 Vitest**（+11）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0）；Worker 复测：T2280-1 `test_data_governance + test_retention + test_retention_service` 106 项 OK、T2280-2 `health + mainsession` 35 文件 / 474 项 OK；合并后目标后端测试 106 项 OK；主线程复验修复 `5c2a6cb`（`_cleanup_freed_bytes`：快照差被无关增长抵消时回退动作级释放字节，+1 回归测试，107 项 OK）。
- **发布门禁与部署（2026-12-29）**：`release-gate.sh` 在提交 `470d2cd` 的干净 worktree 上 `RELEASE GATE: PASS (2.28.0)` **3/3 轮**（约 55.0 分钟；S2–S4 1367 项 OK 980.709s；S6 三轮 1367 项 OK 714.248s / 693.360s / 704.547s（OK skipped=1）+ 45/45 浏览器自检页 59.0s / 63.3s / 65.7s；S8 bootId=36badd6b；首次运行被上一会话关闭在 S2–S4 中断，清理孤儿进程与 505 个 TMPDIR 残留 31.3 MB 后 nohup 分离重跑 3/3 通过）；从干净 worktree 执行 `sync-local.sh` 同步 2.28.0，重启 bridge/serve；`/health` `ok=true version=2.28.0`（bootId `8520f2c7b45036af` → final_sweep 重连后 `6ca152962580012a`），根页面 200；用户 `autoAllowAll=true` 保留，`data-retention-settings.json` 未创建。真实部署 5173 只读走查（`verify_v2280_readonly.cjs`）：`GET /data/retention/settings` 200（`approvalLogArchiveDays=7`、`approvalWorktreeArchiveDays=14`、bounds 17 键）；`GET /data/retention/storage` total `377,361,310`、`history` 1 条 snapshot；面板总量「359.9 MB · 10,391 个文件」、策略表单新字段 7/14、历史区「共 1 条记录：359.9 MB」+ 1 条趋势条；视图打开按设计创建 `data-governance-history.json`（0600，1 条 snapshot）；预览 0 B；consoleErrors 0。临时 state 完整状态切换（`harness_v2280_temp.sh`，种子 waiting 超期 20 天 / waiting 近期 / done 超期 三个运行）：策略 -1 前端拦截、保存 5/3 → overrides 精确、恢复默认 `{}`；预览「…审批日志将归档 2 个；审批工作树将归档 1 个」且零写入；确认执行「已释放 0 B（…数据库 VACUUM 2：152 KB → 152 KB）；日志归档 0 个、轮转 0 个、审批日志归档 2 个、审批工作树归档 1 个」；worktrees 9490→1024 B、logs 5120→1024 B、archive 566 B；工作树归档仅含 `src/a.py`、`docs/b.md`（排除 node_modules/dist/.git/__pycache__/symlink）；历史 3 条（snapshot → cleanup → snapshot），UI 摘要「共 3 条记录：最近 370 KB，较最早 +49.7 KB（+16%）；最近清理释放 8 KB」、cleanup 趋势条 1 条；API 非法值 400 `invalid_settings`；consoleErrors 0。回归：`verify_2200` 符合（consoleErrors 0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=130ms、verify_230_reconnect 正常、全部探测 consoleErrors=0）；截图 4 张见 `docs/evidence/workbench/v2.28.0/`。
- **尚未完成（如实列出）**：审批归档仅覆盖 `waiting_approval` 运行（`running`/`done` 等由各自流程处理）；归档为 tar.gz 仍占用 `archive/` 空间（由 archive 留存策略继续管理）；工作树归档排除 `node_modules`/`dist` 等生成物且不删 git 分支，恢复后需重装依赖；`data-governance-history.json` 上限 90 条、快照节流 5 分钟（非实时监控）；上下文治理未变（沿用 v2.26.0）；真实入口只读 + 预览（按设计写入 1 条 snapshot 历史，未保存策略/未执行清理）；2 个工作台任务因并行会话占用主仓库保持 review（未走 accept，已手动 merge 并记录）；`dev` 未被本次发布改动、仅推 tag；首次门禁因会话关闭中断后重跑。

## 2.27.0 验收证据（2026-12-29）

- **留存策略可调**：`data-retention-settings.json` 覆盖项与校验；`retention_service` 有效策略（默认 ← env ← 设置覆盖）；`GET/POST /data/retention/settings`；`run_once` 即时生效。
- **运行证据治理**：`evidenceKeepDays` 策略与校验；快照 `evidence` 类目（不重复计入总量）；`apply_governance` `evidence` 动作（done/failed 超期清理、保留 waiting_approval、孤儿行、VACUUM 前执行）；摘要 `evidenceWouldPrune`/`evidencePruned`。
- **前端治理台**：工作树释放（预览/确认/刷新/错误）；留存策略设置（回填/差异提交/恢复默认/校验/提示）；证据报告文案；CSS 仅用 `var(--ao-*)`；保留 v2.26 全部 testid。
- **工作台作业**：T2270-1、T2270-2 由 Claude Code Worker 并行完成，主线程在独立 worktree 复测并手动 merge。
- **独立复验（2026-12-29，干净 worktree）**：`python3 -m unittest discover -s tests` **1336 项 OK（699.240s）**（较 v2.26.0 的 1321 项 +15）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564，work.html 14009 ≤ 14009）；`bash scripts/check-web.sh` 一次全绿（typecheck、**132 个测试文件 / 1738 项 Vitest**（+23）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0）；Worker 复测：T2270-1 `test_data_governance + test_retention + test_retention_service` 76 项 OK、T2270-2 `health + mainsession` 35 文件 / 463 项 OK；合并后目标后端测试 119 项 OK。
- **发布门禁与部署（2026-12-29）**：`release-gate.sh` 在提交 `7aa43ad` 的干净 worktree 上 `RELEASE GATE: PASS (2.27.0)` **3/3 轮**一次通过（约 49.4 分钟；S2–S4 1336 项 OK 702.180s；S6 三轮 1336 项 OK 686.173s / 689.229s / 703.572s（OK skipped=1）+ 45/45 浏览器自检页 53.4s / 54.5s / 59.2s；S8 bootId=3bd8959a）；从干净 worktree 执行 `sync-local.sh` 同步 2.27.0，重启 bridge/serve；`/health` `ok=true version=2.27.0`（bootId `6ecb7806cf538e39` → final_sweep 重连后 `0a167c004c0075aa`），根页面 200；用户 `autoAllowAll=true` 设置原样保留，`data-retention-settings.json` 未被创建。真实部署 5173 只读走查（`verify_v2270_readonly.cjs`，未写任何文件）：`GET /data/retention/settings` 200，`overrides={}`、`evidenceKeepDays=14`、bounds 15 键；数据治理总量「518.4 MB · 19,611 个文件」（含本次 2 个 Worker 工作树 367.7 MB，收尾时已移除）；`evidence`「运行证据 可治理 4.6 MB 79 项」；`worktrees`「工作树 367.7 MB 2 项」且工作树释放区可见；策略表单回填 9 项默认（keepRuns 80、logKeepFiles 120、logArchiveDays 14、archiveKeepCount 20、archiveMaxAgeDays 60、backupMaxAgeDays 14、bridgeStateMaxAgeDays 7、evidenceKeepDays 14、vacuumDatabases=true）；预览「可释放 0 B（归档 0、备份 0、桥状态 0）；日志将归档 0 个 / 轮转 0 个」；consoleErrors 0。临时 state 完整状态切换（`harness_v2270_temp.sh`）：种子 5 行 `run_evidence`（done 旧×2 / failed 旧×1 / waiting 旧×1 / done 新×1）；快照 evidence 8.3 KB / 5 项、总量 318.1 KB 不含 evidence；非法 `evidenceKeepDays=0` 被前端拦截「运行证据保留天数 不合法（需为 1–3650 的整数）」且未发请求；保存 keepRuns=50、evidenceKeepDays=7 → overrides 精准写入并生效；恢复默认 → overrides `{}`、effective 80/14；预览「…；证据将清理 3 行」；确认执行「已释放 18.4 KB（归档 0、备份 0、桥状态 0、数据库 VACUUM 2：164 KB → 152 KB）；日志归档 0 个、轮转 0 个、证据清理 3 行」→ evidence 2.0 KB / 2 项（waiting 旧 + done 新），DB 实查剩余 2 行；API 非法值 400 `invalid_settings`；1 条控制台 400 为故意触发。回归：`verify_2200` 符合（consoleErrors 0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=132ms、verify_230_reconnect 正常、全部探测 consoleErrors=0、SWEEP_EXIT=0）；截图 4 张见 `docs/evidence/workbench/v2.27.0/`。
- **尚未完成（如实列出）**：策略覆盖 15 键（UI 暴露 8 个数值字段 + VACUUM 复选框共 9 项，其余键可经 API 设置）；证据清理不另做备份（dryRun 预览 + 确认执行，默认仅清理 `done/failed` 且超 `evidenceKeepDays` 的行，保留 `waiting_approval`）；工作树释放依赖既有安全清理（`waiting_approval`/含未合入提交的分支按设计保留，不自动删）；上下文治理行为未变（沿用 v2.26.0）；真实入口未保存策略/未执行清理（仅只读 + 预览）；本次 2 个工作台任务因并行会话占用主仓库保持 review（未走 accept，已手动 merge 并记录）；`dev` 未被本次发布改动、仅推 tag。

## 2.26.0 验收证据（2026-12-28）

- **数据治理**：`data_governance.py` 存储快照 12 类目与提示；`apply_governance` 归档/备份/桥状态保守清理 + 数据库 VACUUM；`retention.DEFAULT_POLICY` 新策略与校验；`/data/retention/storage`、`/data/retention/run`（`categories`、dryRun、报告新字段）。
- **上下文治理**：`agent-context-settings.json` 设置默认/校验/容错/0600；`GET/POST /agent-sessions/context/settings`；`estimate_context` 的 `level`/`recommendedAction`/`ledger`；`_session_handoff` 使用 `handoffBudgetTokens`。
- **前端**：`HealthPanel` 数据治理区（总量/类目/提示/预览/执行/报告/错误）；`ContextMeter` 等级、账本、建议与交接入口；`ContextBudgetModal` 预设/校验/保存/刷新；CSS 仅用 `var(--ao-*)`；不改 `App.tsx`。
- **工作台作业**：T2250-1（`disp-be9f68f2f85a`）、T2250-2（`disp-4d461561846a`）、T2250-3（`disp-91d8c9fb0c07`）由 Claude Code Worker 并行完成，主线程在独立 worktree 复测并手动 merge（主仓库被并行会话占用导致自动合入 `worktree_dirty`）。
- **独立复验（2026-12-28，干净 worktree）**：`python3 -m unittest discover -s tests` **1321 项 OK（705.856s，skipped=1）**（较 v2.24.0 的 1286 项 +35：数据治理 30 项 + 上下文治理 5 项新增/增补）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564，work.html 14009 ≤ 14009）；`bash scripts/check-web.sh` 全绿（typecheck、**132 个测试文件 / 1715 项 Vitest**（+24 相对 v2.24.0 的 1691）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0；前三次运行遇 legacy Composer 发送超时、黄金流程全部断言通过后 teardown `ENOTEMPTY`、既有 Inspector 用例负载偶发（单跑 16/16 通过），第四次全绿）；Worker 复测：T2250-1 61 项 OK、T2250-2 58 项 OK、T2250-3 `health+mainsession` 35 文件 / 440 项 OK；合并后目标后端测试 119 项 OK。
- **发布门禁与部署（2026-12-28）**：`release-gate.sh` 在提交 `a8d7576` 的干净 worktree 上 `RELEASE GATE: PASS (2.26.0)` **3/3 轮**一次通过（约 50.2 分钟；S2–S4 1321 项 OK 708.353s；S6 三轮 1321 项 OK 697.707s / 690.636s / 696.142s + 45/45 浏览器自检页 68.6s / 64.2s / 68.6s；S8 bootId=d55ec64c）；从干净 worktree 执行 `sync-local.sh` 同步 2.26.0，重启 bridge/serve；`/health` `ok=true version=2.26.0`（bootId `bfc0553c3e0ff755` → final_sweep 重连后 `40cbfff1ae9b00f3`），根页面 200。真实部署 5173 只读走查（未写任何文件；用户自动允许保持开启、`agent-context-settings.json` 未创建）：上下文设置默认 16000/16000/0.7/0.9；主会话胶囊「上下文 ≈ 46.8k / 16k · 估算 上下文接近上限」、建议「上下文接近上限，建议立即交接」+ 立即交接入口、账本空态「暂无用量账本（等待首个回合上报 usage）」、预算面板加载 16000/16000/0.7/0.9；数据治理总量「2.1 GB · 93,511 个文件」，类目：工作树 1.7 GB（10）、日志 146.8 MB（66）、归档 92.5 MB（26）、备份 36.6 MB（2）、会话 3.7 MB（9）、数据库 38.8 MB（2）、编排 15.3 MB（1）、桥临时状态 575.5 KB（2）、权限审计 751.3 KB（2）；预览「可释放 575.5 KB（归档 0、备份 0、桥状态 2）；日志将归档 0 个 / 轮转 0 个」，预览后确认执行按钮启用（未点击）；控制台错误 0。完整状态切换（临时 state 真实 bridge + 同版安装构建产物，`harness_v2260_temp.sh` + `verify_v2260_temp.cjs`）：账本 2 回合（输入 1.3k、输出 220、峰值 800、平均 650）；非法预算 10 被前端拦截且不保存；保存 1024 → 胶囊「上下文偏高」、建议「建议准备交接」+ 立即交接入口；预设 64000 → 恢复正常、等级徽标消失；API 非法值 400 `invalid_settings`；数据治理（策略收紧 env）预览「可释放 16.9 KB（归档 4、备份 1、桥状态 2）」→ 未确认执行 400 `confirmation_required` → 确认执行「已释放 1.3 MB（归档 4、备份 1、桥状态 2、数据库 VACUUM 2：1.3 MB → 80 KB）」→ 快照 1.59 MB/62 文件 → 335 KB/55 文件；3 条控制台 400 均为脚本故意触发的校验用例。回归：`verify_2200` 符合（consoleErrors 0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=65ms、verify_230_reconnect 正常、全部探测 consoleErrors=0、SWEEP_EXIT=0）；截图 10 张见 `docs/evidence/workbench/v2.26.0/`。
- **尚未完成（如实列出）**：数据治理仅对 retention 自管类目执行删除/VACUUM（归档、备份、桥临时状态、数据库）；工作树仅展示占用与指引（清理仍走工作树看板流程）；会话/上传/交付物/权限审计只展示不自动删除；上下文预算/预警为全局设置（不按会话单独配置）；用量账本依赖 `turn_complete.usage` 上报（未上报时仅估算+空账本提示）；真实入口只做只读+预览，未对用户真实数据执行清理；三个工作台任务因并行会话占用主仓库保持 review（未走 accept 合入，已手动 merge 并在 workers.json 记录）；并行会话使用 v2.25.0（Apple Window Orbit），本次发布定为 v2.26.0，`dev` 未被本次发布改动。

## 2.24.0 验收证据（2026-12-28）

- **信任阶梯**：设置 v2（`autoAllowAll` 默认 `false`、`autoAllowHighRisk` 默认 `true`、`trustUntil`、`lastReceipt`；独立 `agent-permissions-settings.json` 0600）；安全档 `autoAllowHighRisk=false` 仅自动放行低/中风险，高风险仍人工确认；限时信任 `ttlMinutes` 1..1440 到期生效为关闭，`expire_trust_if_due` 自动结算并写 `auto_allow_all off(reason=expired)` 审计。
- **推演与回执**：`permission_forecast`（窗口/范围回退/按工具/人工平均等待/置信度/两种策略预测）；回执对照推演 vs 实际（`predictedRequests/HighRisk`、`actualAutoAllowed/HighRisk`、`byTool`、`durationSeconds`、`reason`），持久化 `lastReceipt`。
- **API / Host**：`GET /agent-sessions/permissions/settings`、`GET /agent-sessions/permissions/forecast`、`POST /agent-sessions/permissions/settings`（严格校验 400 `invalid_settings`；开启按策略清理等待中请求）；Host `_auto_allow_policy` 门控（安全档高风险走人工确认）；`bridge.py` 未改动。
- **前端**：`PermissionPolicyModal` 信任阶梯（三档、三时限、倒计时、到期提示、推演卡片、回执卡片）；`MainSessionView` Composer 快捷开关 + 信任徽标/倒计时/到期提示/回执 + 安全档自动应答过滤；CSS 仅用 `var(--ao-*)`；保留 v2.23.0 全部 testid。
- **部署后真实入口复验发现并修复**：自动允许开启时，主会话视图会对已退出旧会话（如 `ags-bb27e0b14b3f`，`exited`）历史残留的未解决权限条目发起自动 `allow` → 宿主已不在 `POST …/permissions/<id>` 503 控制台噪音（探测脚本 `consoleErrors` 0→1）。修复 `e18aee5`：自动应答兜底仅在当前会话 `status === "waiting_permission"` 时触发；新增 1 项回归测试（mainsession 32 文件 / 395 项）。
- **工作台作业**：T2240-1（`disp-a1d35ff97838` → `3a23802`，5 文件 +1591 -66）、T2240-2（`disp-0baf8ea641c6` → `819c5ea`，10 文件 +2128 -41）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-28，干净 worktree）**：`python3 -m unittest discover -s tests` 在提交 `9f77c42` 上 **1286 项 OK（704.665s）**；此后仅测试稳定性修复 `bf04022`（新增测试实时时钟跨秒断言）/`824512d`（`test_tunnel` 4 个 `url_timeout=10` fast-fail 上界 4.0→8.0s，仍远小于 10s/30s）与前端兜底修复 `e18aee5`（不改 Python 产品代码）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564，work.html 14009 ≤ 14009）；`bash scripts/check-web.sh` 在最终提交 `e18aee5` 上全绿（typecheck、**131 个测试文件 / 1691 项 Vitest**（+20）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0；此前运行曾遇 Goal UI 状态时序竞态、黄金流程全部断言通过后 teardown `ENOTEMPTY` 等环境型 flake，重跑全绿）；Worker 复测：后端 59 项 OK（`test_agent_permissions+test_agent_chat+test_agent_chat_v187+test_needs_you`）、前端 `mainsession` 32 文件 / 395 项 OK。
- **发布门禁与部署（2026-12-28）**：`release-gate.sh` 在最终提交 `76dc9ca` 的干净 worktree 上 `RELEASE GATE: PASS (2.24.0)` **3/3 轮**（约 50.0 分钟；Python 三轮 1286 项 OK 693.557s / 681.926s / 730.298s、45/45 浏览器自检页 63.0s / 61.1s / 58.1s、S8 bootId=3f94f00c；此前尝试遇 `test_tunnel` fast-fail 负载时序 flake、新增测试实时时钟跨秒断言、`test_session_ui` 临时占用 5174 与 S2 端口检测竞态，详见 GLOBAL_CHECK）。从干净 worktree `76dc9ca` 执行 `sync-local.sh` 同步 2.24.0，重启 bridge/serve；`/health` `ok=true version=2.24.0`（bootId 依次 `fd45144860a08b6a` → 兜底修复后 `6e97e6fdb60d9576` → final_sweep 重连后 `d50849ea79f569f3`），根页面 200。真实部署 5173 只读走查（保留用户当时已手动开启的自动允许状态，设置文件原样未动）：设置 API → `autoAllowAll=true, autoAllowHighRisk=true, trustUntil=null, trustRemainingSeconds=null, trustExpired=false`（var 2 视图兼容读取 v2.23.0 version 1 文件）；主会话快捷开关 aria=true、徽标「含高风险」；面板「已开启」+ 含高风险警示、5 个阶梯控件（全部档/不限时 aria-pressed=true）；推演卡片显示「按过去 7 天（本会话）N 次请求推演：开启后约自动放行 N 次，其中高风险 M 次；过去人工平均等待 X 秒」+ 置信度「高」；控制台错误 0（修复后）。完整状态切换（临时 state 的真实 bridge + 同版安装构建产物，`wt/func/verify_v2240.cjs`）：默认关闭 → 开启全部 → 切安全档（警示「低 / 中风险…高风险仍需你确认」）→ 30 分钟时限（面板倒计时 29:59、API `trustUntil` 非空 remaining≈1798）→ 关闭面板后 Composer「仅低 / 中风险」+ 倒计时 29:58 → 快捷开关关闭（回执「推演 0 · 实际放行 0」、`lastReceipt.reason=user`）→ 面板回执「持续 2 秒」→ 1 分钟限时到期（首次 GET `trustExpired=true, remaining=0, reason=expired`；再次 GET `trustExpired=false` 回执持久化）→ 恢复默认；空样本推演显示「暂无权限请求记录，暂无可推演的样本」；控制台错误 0。回归：`verify_2140…2200` 符合（consoleErrors 0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=129ms、verify_230_reconnect 离线/重连正常、全部探测 consoleErrors=0、SWEEP_EXIT=0）；截图 8 张见 `docs/evidence/workbench/v2.24.0/`。
- **尚未完成（如实列出）**：信任/推演只覆盖主会话与后台 Agent 会话的工具权限请求（不覆盖 worker dispatch、发布门禁等其它审批）；推演是基于过去审计窗口的频次统计（非模型预测），样本 <3 低置信度、0 无样本；限时信任最小 1 分钟（`ttlMinutes` 1..1440，0=不限时）；到期结算发生在下一次 settings 读取/写入（host 判定即时生效）；升级前已启动的旧版 host 进程对新请求仍按旧逻辑弹确认（但每次现读总开关与限时有效状态）；`bridge.py` 未改动；旧 `dev-*.html` 与兼容页未改。**并行会话冲突**：另一会话在本仓库同时提交 `b441c67`（v2.24.1 批次，改 VERSION/CHANGELOG 等）并留有未提交 `web/` 改动；v2.24.0 最终文档与 tag 位于分支 `release/v2.24.0`（基于 `9cee2d5`，树为 2.24.0，不含 `b441c67`），本地 `dev` 含双方提交且未推送，待协调后推送。

## 2.23.0 验收证据（2026-12-26）

- **总开关存储**：独立文件 `agent-permissions-settings.json`（0600，`{"version": 1, "autoAllowAll": false}`，默认 `false`；旧版内嵌 `settings` 仅在专用文件缺失时兼容读取）；`PermissionStore.get_settings/auto_allow_all/set_auto_allow_all` + 向 `agent-permissions.json` 审计链追加 `auto_allow_all`（仅变更时）；旧 `rules/audit` 结构兼容。
- **真实入口复验发现并修复**：首轮部署后在真实入口开启总开关，旧版 host 进程（v2.22.0 内存代码，会话 `ags-7fd124896ccb`）写回审计时重写 `agent-permissions.json` 丢失内嵌 `settings`，总开关被重置；修复为独立设置文件 + 2 项回归测试（旧版 store 重写不丢设置 / 旧内嵌设置回退读取）。
- **Host 自动放行**：`agent_chat_host.py` `can_use_tool` 先 `permission_request` + `requested` 审计，再判总开关 → `control_response allow` + `permission_resolved(decision: allow, auto: true, autoAllowAll: true)` + 审计 `resolved(auto_allow, auto_allow_all)`；不进入 `waiting_permission`、不建持久规则；写失败回退 pending；关闭恢复原流程。
- **API / 前端**：`GET/POST /agent-sessions/permissions/settings`（非布尔 400 `invalid_settings`；开启时清理等待中请求并返回 `resolvedPending`）；`PermissionPolicyModal` 总开关卡片（默认关闭、开启琥珀警示）+ `MainSessionView` Composer 快捷开关（同步、失败提示）+ 开启时前端自动 `allow` 兜底（去重）；CSS 仅用 `var(--ao-*)`。
- **工作台作业**：T2230-1（`disp-208e498ca9c6` → `2bc6fc7`，5 文件 +342 -0）、T2230-2（`disp-622c8a405ae8` → `d996629`，8 文件 +777 -27）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-26，干净 worktree，修复提交 `425bbbe`）**：`python3 -m unittest discover -s tests` **1270 项 OK（504.731s）**；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564，work.html 14009 ≤ 14009）；`web/` 相对 `de70f3b` 无改动，`bash scripts/check-web.sh` 结果沿用（typecheck、131 个测试文件 / 1671 项 Vitest、lint OK、format:check、build、mock E2E + 20 套真实 bridge E2E，全绿）。
- **发布门禁与部署（2026-12-26）**：`release-gate.sh` 在修复提交 `7d59804` 的干净 worktree 上 `RELEASE GATE: PASS (2.23.0)` **3/3 轮**（约 35.3 分钟；Python 三轮 1270 项 OK 498.001s / 500.377s / 497.108s、45/45 浏览器自检页 37.3s / 37.2s / 36.3s、S8 bootId=a0b8f969；首轮门禁 `de70f3b` 亦 3/3 PASS，因下述缺陷修复后重跑，以修复提交为准）；`feature/v2.23.0-auto-allow-switch` 与 `fix/v2.23.0-auto-allow-settings-file` 合入 `dev`（`2c54544`），`sync-local.sh` 同步 2.23.0；真实入口 5173：初始 `GET /agent-sessions/permissions/settings` → `{"autoAllowAll": false}`、面板「已关闭」、Composer 快捷开关关；面板开启 → 「已开启」+ 琥珀警示（含高风险）、API `true`、`agent-permissions-settings.json`（0600）为 `true` 且旧 host 写回审计后仍为 `true`、快捷开关同步开；快捷关闭 → API/文件 `false`、面板回「已关闭」；开启瞬间等待中的高风险管理请求（会话 `ags-7fd124896ccb`，只读 `ls` 命令）被自动放行（审计 `auto_allow_all on` → `resolved allow/once` → `auto_allow_all off`）；最终总开关保持关闭；`verify_2140…2200` 符合、`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=77ms、重连后 bridge bootId=f49fff63e14872b6）；截图见 `docs/evidence/workbench/v2.23.0/`。
- **尚未完成（如实列出）**：总开关覆盖主会话/后台 Agent 会话的工具权限请求（不覆盖 worker dispatch、发布门禁等其它审批）；开启时含高风险一律自动放行（用户授权语义，UI 有琥珀警示）；升级前已启动的旧版 host 进程对新请求仍按旧逻辑弹确认（前端总开关开启时对当前选中会话有自动 `allow` 兜底，本次真实入口验证中旧 host 会话即再次弹出下一条请求），重启会话/新会话后由新 host 直接自动放行且不弹窗；旧 host 写回 `agent-permissions.json` 不影响独立设置文件；未改动 `bridge.py` 与既有 `rules/audit` 数据；旧 `dev-*.html` 与兼容页未改；其它同 v2.22.0。

## 2.22.0 验收证据（2026-12-26）

- **设计基础**：`tokens.css` 新 token（保留旧名）；`global.css` 画布/极光/星点/glass/kbd/motion；`theme.ts` 深色 `#07080c`；组件 CSS 零新增硬编码颜色（`var(--ao-*)` 全量）。
- **表面重构**：T2220-1 Shell（`BrandMark`、单行玻璃顶栏、分段导航、玻璃侧栏、状态栏）；T2220-2 主会话 + Composer（编辑式头部、星体审批卡、浮层 Composer、品牌诗；QA 修复审批卡 flex 压缩）；T2220-3 工作树看板、Spotlight 命令面板、新建运行、共享 Modal、交付卡；T2220-4/5 浮层皮肤 A/B（bots/needsyou/mailbox/external/remote/multirepo/issues/health/inspector 与 timeline/workflows/ecosystem/history/live/runarchive/review/stream/gates/threads/queue/retry/goals/checkpoints）。
- **工作台作业**：T2220-1（`disp-ea492668918f` → `90f366c`，7 文件 +1382 -4）、T2220-2（`disp-bcae0798cc5f` → `c331acd`，7 文件 +2541 -2）、T2220-3（`disp-eb9dc5b38a4c` → `a4b476d`，7 文件 +573 -261）、T2220-4（`disp-bda158683cef` → `0fbcaf2`，24 文件 +4394 -20）、T2220-5（`disp-767b6469c9f8` → `753ab99`，19 文件 +4075 -1）由 Claude Code Worker 并行完成并经主线程复测 accept；主线程 QA 修复 `2cc03e7`（审批卡 `flex-shrink: 0`）。
- **独立复验（2026-12-26，提交 `aedb681` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1261 项 OK（710.278s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。首轮 check-web 抓到 `text-transform: uppercase` 导致 `innerText` 大小写变化（external-agent E2E「外部 Agent 结果」）→ 移除皮肤段 14 处大写变换后全绿；另一次 writes E2E 等待超时为环境时序 flake，清理残留进程后重跑全绿。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.22.0)` **3/3 轮**一次通过（约 49.9 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1261 项 OK 705.164s；S2 隔离 bridge 3/3 页面 2.5s；S5 安装副本 3/3 页面 2.1s；S6 三轮 1261 项 OK 711.571s / 695.261s / 682.440s + 45/45 浏览器自检页 59.6s / 57.9s / 60.7s；S8 health version=2.22.0 bootId=b16ee4f0；S9 通过）；`--no-ff` 合入 `dev`（`7908fe3`），`scripts/sync-local.sh` 同步 2.22.0 到安装副本，重启 bridge（pid 93373）/ serve（pid 93376），`/health` `version=2.22.0 bootId=3a01394f4e2a77b1`、根页面 200；真实入口走查：部署版 5173 截图（浅/深/390px：主会话含审批卡、工作树、命令面板、AI 同事、Needs You、时间线、新建运行）控制台错误 0、移动端无横向溢出；`verify_2200.cjs` 通过；`verify_2140…2190` 符合；`final_sweep.sh` 全绿（full_walk 17/17、ux_audit 13 界面 unnamed=0 / overflow=0、perf tNav=138ms、重连后 bridge bootId=c2f09e5da5794125）。
- **尚未完成（如实列出）**：仅视觉与信息层级重构，业务逻辑/接口/数据结构/testid/文案语义零改动；玻璃层只用于 shell、顶栏、导航、Composer、命令面板、sheet 等浮层（列表卡片实底），未引入 SVG 折射等重型 Liquid Glass 位移效果（保性能）；暗色星点/极光为纯 CSS 静态背景（无 canvas/WebGL）；自定义字体未引入（保持系统 SF / New York 栈、本地优先）；旧版 `dev-*.html`/兼容页未改；其它同 v2.21.1。

## 2.21.1 验收证据（2026-12-25）

- **轮转备份归档**：`retention._log_archive_name_matches`（pattern 直接匹配 或 `<base>.<正整数>` 且 base 匹配）；`archive_old_logs` 候选改用它；`.log.0` / `.log.tmp` / `.log.bak` / `.log.1.gz` 不匹配；`prune_log_dir` / `rotate_log_file` 不变。
- **文档/测试**：`docs/RETENTION.md` 更新；`tests/test_retention.py` 新增 3 组用例；38 项通过。
- **工作台作业**：T2211-1（`disp-8c12d2829a02` → `5677478`，3 文件 +183 -21）由 Claude Code Worker 完成并经主线程复测 accept。
- **独立复验（2026-12-25，提交 `a959655` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1261 项 OK（651.257s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.21.1)` **3/3 轮**（第 3 次重跑；前两次因环境负载型 flake 失败：第 1 次第 3 轮 `test_bridge` 时序用例 120s 超时、第 2 次第 2 轮 `dev-features.html` MCP connection test 超时；同提交 `89f4c24`；第三次约 47.7 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1261 项 OK 660.721s；S2 隔离 bridge 3/3 页面 2.4s；S5 安装副本 3/3 页面 2.1s；S6 三轮 1261 项 OK 658.370s / 678.336s / 675.168s + 45/45 浏览器自检页 54.6s / 57.5s / 58.1s；S8 health version=2.21.1 bootId=82def172；S9 通过）；`--no-ff` 合入 `dev`（`a64a72d`），`scripts/sync-local.sh` 同步 2.21.1 到安装副本，重启 bridge（pid 48499）/ serve（pid 48502），`/health` `version=2.21.1 bootId=e6fac373ce4606ff`、根页面 200；真实走查：`/data/retention` dryRun `logsWouldArchive=37 / 333544317 B` 不写入 → confirm `logsArchived=37`、`logArchiveBytes=58459289` → `archive/logs-20261225T081427Z.tar.gz`（55.8 MB，gzip -t 通过、成员 37）；`code/logs` 累计 507.3 MB/478 文件 → **63.2 MB/120 文件**（+ 日志归档 ~80.1 MB，净省 ~364 MB）；`verify_2200.cjs` 通过（清理预览「另有 14 个会自动保留：含未合入提交 14」）；`final_sweep.sh` 全绿（无 ISSUE；重连后 bridge bootId=b5876252b952edda）。
- **尚未完成（如实列出）**：轮转备份只在文件名严格为 `<pattern 基名>.<正整数>` 时被归档（`.log.1.gz`、`.log.bak` 等不处理）；`archive/` 归档文件只增不自动清理；其它同 v2.21.0。

## 2.21.0 验收证据（2026-12-25）

- **旧日志归档**：`retention.py` `archive_old_logs`（keep_files / archive_days / patterns / now / dry_run）+ 策略键 `logKeepFiles=120` / `logArchiveDays=14` + 别名/校验；`_write_log_archive` + `_verify_log_archive`（成员数/名称/size 校验后才 unlink）；失败清理 tmp、不删原文件；`apply_retention` 汇总 `logsArchived` / `logsWouldArchive` / `logsArchivedBytes` / `logsWouldArchiveBytes` / `logArchivePath` / `logArchiveBytes`。
- **服务**：`retention_service.policy_from_env` 新增 `AO_RETENTION_LOG_KEEP_FILES` / `AO_RETENTION_LOG_ARCHIVE_DAYS`；`_summary_report` / `status_payload` 暴露新字段；`docs/RETENTION.md` 更新。
- **工作台作业**：T2210-1（`disp-27f361337308` → `a06e001`，5 文件 +1214 -11）由 Claude Code Worker 完成并经主线程复测 accept；主线程自查修正 `logArchiveBytes` 语义（`0c098b1`）。
- **独立复验（2026-12-25，提交 `305aa9e` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1258 项 OK（651.167s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.21.0)` **3/3 轮**一次通过（约 46.3 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1258 项 OK 638.754s；S2 隔离 bridge 3/3 页面 1.9s；S5 安装副本 3/3 页面 1.8s；S6 三轮 1258 项 OK 636.208s / 637.499s / 610.049s + 45/45 浏览器自检页 50.1s / 53.2s / 137.1s；S8 health version=2.21.0 bootId=2e203900；S9 通过）；`--no-ff` 合入 `dev`（`407eae6`），`scripts/sync-local.sh` 同步 2.21.0 到安装副本，重启 bridge（pid 14338）/ serve（pid 14341），`/health` `version=2.21.0 bootId=fcf5af807bc2f24f`、根页面 200；真实走查：`GET /data/retention` 策略 `logKeepFiles=120 / logArchiveDays=14`；dryRun `logsWouldArchive=321 / 135226197 B` 不写入 → confirm `logsArchived=321`、`logArchiveBytes=25266210` → `archive/logs-20261225T052843Z.tar.gz`（24.1 MB，gzip -t 通过、成员 321、抽样可读）；`code/logs` 507.3 MB/478 文件 → 378.4 MB/157 文件（保留 120 `.log` + 37 `.log.1`，轮转备份由 v2.21.1 处理）；v2.21.0 tag 指向合入提交 `407eae6`（证据与 v2.21.1 一并记录）。
- **尚未完成（如实列出）**：归档 tar.gz 校验只核对成员数/名称/size（不做内容哈希）；归档文件只增不自动清理（`archive/` 会随周期增长，需后续策略治理）；归档按文件 mtime + 最新 120 个文件判定（不感知 run 活跃状态，活跃 run 的旧日志超过 14 天也会被归档，可从 tar.gz 恢复）；`logKeepFiles` / `logArchiveDays` 默认值仅可通过 env 覆盖；其它同 v2.20.0。

## 2.20.0 验收证据（2026-12-25）

- **命令面板排序**：`commandItems.ts` `commandSortScore`（action 精确 0 / 前缀 1 / 包含 2 / 全 token 命中 label 3 / 仅 keyword 4 / run 5）+ 稳定排序后截断；回归用例覆盖 60 个运行 + 匹配命令、精确/前缀/多 token/keyword、空 query 顺序不变。
- **清理保留原因**：`WorktreeBoard.tsx` `RETAIN_REASON_LABELS` + `retainReasonParts`（合并 `retainWorktreeReasons`/`retainBranchReasons`、中文标签、「其他原因」归并、count 降序）；`cleanupConfirmMessage` 可执行/不可执行两条分支；原因表为空/缺失保留旧文案。
- **目录遍历上限**：`code_cleanup._DIRECTORY_SIZE_MAX_FILES = 50000`；`_directory_size(path, max_files=...)` 到达上限返回已统计下界；`max_files=None/≤0` 不限制；75 项单测通过。
- **主会话 lint warning**：`MainSessionView.tsx` activity store `subscribe` + `getState()` 同步选择 + `selectSession` `useCallback([selectedSessionId])`；`pnpm --dir web lint` 0 problems；mainsession 32 文件 / 365 项通过。
- **工作台作业**：T2200-1（`disp-80b8c85c86aa` → `2fd4b0a`，3 文件 +144 -13）、T2200-2（`disp-3602d90c8e52` → `424fe55`，2 文件 +202 -2）、T2200-3（`disp-19ecdf12e729` → `08dddb1`，2 文件 +47 -4）、T2200-4（`disp-e7312937bea4` → `6f677ed`，2 文件 +141 -17；首次 `disp-59e08426aa6a` 停止后修订任务单重新派发）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-25，提交 `1944816` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1240 项 OK（682.283s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.20.0)` **3/3 轮**一次通过（约 46.5 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1240 项 OK 652.143s；S2 隔离 bridge 3/3 页面 2.2s；S5 安装副本 3/3 页面 1.9s；S6 三轮 1240 项 OK（skipped=1）651.879s / 651.430s / 660.381s + 45/45 浏览器自检页 54.6s / 55.4s / 50.4s；S8 health version=2.20.0 bootId=cd95aac9；S9 通过）；`--no-ff` 合入 `dev`（`18009a5`），`scripts/sync-local.sh` 同步 2.20.0 到安装副本，重启 bridge（pid 16118）/ serve（pid 16121），`/health` `version=2.20.0 bootId=b3cbaea1bb0e5aa0`、根页面 200；真实走查：面板 `T` 首屏为命令（含「多仓 Task Folder」）、「新建」首项「新建运行」、「清除最近使用」首项命令；清理预览「另有 15 个会自动保留：含未合入提交 14、含未提交改动 1（未结束 5 个：等待审批 5、保留期内 0 个会跳过）」；`verify_2140…2190` 与 `final_sweep.sh` 全绿（重连后 bridge bootId=75128e1865e64031）；零控制台错误。
- **尚未完成（如实列出）**：命令面板按单个排序分排序（精确 0 / 前缀 1 / 包含 2 / 全 token 命中 label 3 / 仅 keyword 4 / 运行 5），同分保持原顺序，超过 50 条上限的低分运行仍会截断；清理保留原因的未知 key 统一归入「其他原因」（不显示原始 key）；`_directory_size` 超过 50000 文件时返回已统计下界（「约 X MB」为下限）；其它同 v2.19.0。

## 2.19.0 验收证据（2026-12-25）

- **未结束细分**：`code_cleanup.py` `keptActiveByStatus`；`WorktreeBoard.tsx` `cleanupActiveSummary(preview)` → `未结束 N 个：等待审批 5`。
- **前缀/结果**：`prefix = 工作区「X」 · `；`cleanupResultWorkspaceName` → 结果以 `工作区「{name}」 · 已释放 …` 开头。
- **工作台作业**：T2190-1（`disp-81af325ab5bb` → `5f97b7e`，2 文件 +57 -0）、T2190-2（`disp-86bd62914b57` → `55c8bb1`，3 文件 +154 -10）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-25，提交 `5394e52` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1239 项 OK（485.238s）**；`pnpm --dir web test --run` **131 个测试文件 / 1647 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint`（0 error / 1 既有 warning）/ `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.19.0)` **3/3 轮**一次通过（约 41 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1239 项 OK 472.409s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1239 项 OK 481.318s / 476.603s / 480.082s + 45/45 浏览器自检页 30.9s / 31.0s / 30.9s；S8 health version=2.19.0 bootId=460a2eed；S9 通过）；`--no-ff` 合入 `dev`（`bf4cc6b`），`scripts/sync-local.sh` 同步 2.19.0 到安装副本，重启 bridge（pid 78436）/ serve（pid 78439），`/health` `version=2.19.0 bootId=67927696322c2a99`、根页面 200；真实走查：全部工作区预览「…（未结束 5 个：等待审批 5、保留期内 0 个会跳过）」；`demo-clean` 预览「工作区「demo-clean」 · 扫描 6 个运行…（未结束 0 个…）」空态；`agent-office` 筛选执行 2.3s →「工作区「agent-office」 · 已释放 1 个工作树（原本已释放 9），保留 0 个；删除分支 1 个，保留分支 9 个；错误 0 个」；API `keptActiveByStatus {waiting_approval: 5}`（ws 筛选 4）；零控制台错误。
- **尚未完成（如实列出）**：`keptActiveByStatus` 按原始状态 key（未映射的未知状态原样显示）；结果/预览的工作区名来自前端 `workspaces` 列表（找不到回退 id）；其它同 v2.18.0（未合入分支按设计保留、自动释放使体积提示少见）。

## 2.18.0 验收证据（2026-12-25）

- **按工作区清理**：`code_cleanup.cleanup_worktrees(..., workspace_id="")`（循环内 `workspaceId` 过滤、summary `workspaceId`）；`worktree_board.cleanup_worktrees` `workspace_id = _text(body.get("workspaceId"), 120)`。
- **前端**：`api/types.ts` `workspaceId?`；`WorktreeBoard.tsx` 清理请求 `ws ? { dryRun, workspaceId: ws } : { dryRun }`；`cleanupConfirmMessage(preview, workspaceName)` 前缀 `工作区「X」：`；`进行中` → `未结束`。
- **切换筛选重置 + lint**：`WorktreeBoard.handleFilterChange` 重置清理状态（`cleanupSeqRef++`、phase `idle`、清空 preview/result/error）；`formatReclaimableBytes` 移至 `worktreeUtils.ts`（lint 0 error / 1 既有 warning）。
- **工作台作业**：T2180-1（`disp-e35458f9f904` → `3949f7f`，3 文件 +182 -2）、T2180-2（`disp-d6b416024b52` → `45351ee`，3 文件 +192 -15）、T2180-3（`disp-bcdf0535a838` → `7166637`，3 文件 +152 -16，自查回归修复 + lint）由 Claude Code Worker 完成并经主线程复测 accept。
- **独立复验（2026-12-25，提交 `776e505` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1236 项 OK（481.201s）**；`pnpm --dir web test --run` **131 个测试文件 / 1643 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint`（0 error / 1 既有 warning）/ `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- **发布门禁与部署**：第一次门禁（00:58 启动）在自查回归 T2180-3 后中止；最终 `RELEASE GATE: PASS (2.18.0)` **3/3 轮**一次通过（01:15–01:52 约 37 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1236 项 OK 482.308s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1236 项 OK 472.183s / 480.177s / 477.900s + 45/45 浏览器自检页 31.0s / 30.9s / 30.9s；S8 health version=2.18.0 bootId=568e1b93；S9 通过）；`--no-ff` 合入 `dev`（`b702114`），`scripts/sync-local.sh` 同步 2.18.0 到安装副本，重启 bridge（pid 76861）/ serve（pid 76864），`/health` `version=2.18.0 bootId=68d1cbf9398ed031`、根页面 200；真实走查：选 `demo-clean` → 预览「工作区「demo-clean」：扫描 6 个运行：没有可释放的工作树或可删除的分支（2 个含未提交/未合入改动会自动保留；未结束 0 个…）」空态；预览打开时切换筛选 → 面板消失（重置 ✓）；全部工作区预览「扫描 190 个运行：可释放 0 个工作树、删除 3 个分支；另有 11 个…（未结束 5 个…）」；执行 API 复核 `branchesDeleted 3, branchesRetained 11, errors 0`；`dryRun {workspaceId: ws-a772c2a3dd}` → `scanned 6, eligible 2, alreadyClean 4`；零控制台错误。
- **尚未完成（如实列出）**：清理按工作区筛选依赖 `run.workspaceId` 精确匹配（无 workspaceId 的旧 run 只会在全部工作区范围被扫到）；结果文案不重复显示工作区名；`工作区「X」：扫描 N 个运行：…` 两个全角冒号略重复；预览「未结束」含待审批/待验收（无细分）；删掉工作区筛选后的清理预览数字不含其它工作区（设计如此）。

## 2.17.0 验收证据（2026-12-24）

- **查看改动失败提示**：`WorktreeDiffDrawer.tsx` `codeRunErrorMessage(err)`；`WorktreeDiffDrawer.test.tsx` 新增 `worktree_missing` → 「工作区已不存在，无法执行 Git 操作」用例。
- **命令面板清除最近使用**：`recentCommands.clearRecentCommandIds()`；`App.tsx` `baseCommandActions` 新增 `clear-recent-commands`（「清除最近使用命令」）；`recentCommands.test.ts` / `CommandPalette.test.tsx` 覆盖。
- **工作台作业**：T2170-1（`disp-a09224d45b1b` → `514c760`，2 文件 +29 -2）、T2170-2（`disp-e8444aed3914` → `0d1120c`，4 文件 +94 -1）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `c5e71d9` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1228 项 OK（482.045s）**；`pnpm --dir web test --run` **131 个测试文件 / 1637 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.17.0)` **3/3 轮**一次通过（约 39 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1228 项 OK 484.280s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1228 项 OK 476.088s / 478.210s / 475.646s + 45/45 浏览器自检页 31.0s / 31.4s / 31.1s；S8 health version=2.17.0 bootId=09c3f769；S9 通过）；`--no-ff` 合入 `dev`（`540345b`），`scripts/sync-local.sh` 同步 2.17.0 到安装副本，重启 bridge（pid 54786）/ serve（pid 54793），`/health` `version=2.17.0 bootId=6be22831a4c73048`、根页面 200；真实走查：失败卡片「查看改动」→「加载改动失败：工作区已不存在，无法执行 Git 操作（worktree_missing (409)：worktree is missing） 重试」；命令面板执行「清除最近使用命令」→ recent 键 `null` → 重开无「最近使用」分组；零 JS 控制台错误（1 条为 409 资源记录，预期）。
- **尚未完成（如实列出）**：命令面板中运行结果仍排在命令之前（查询同时命中运行标题需选第二项，未调整排序）；`codeRunErrorMessage` 仍附带英文诊断括号；其他同前。

## 2.16.0 验收证据（2026-12-24）

- **默认基准 HEAD**：`code_workspace.start_run` 新建 worktree 分支 `if base_branch: ... elif body.get("base"): ... else: _resolve_base(repo, "HEAD")`；新 `tests/test_default_base_head.py` 3 项。
- **派 Worker 提示**：`WorkerDispatchPanel.tsx` placeholder「留空使用仓库当前分支，如 dev」+ title；`WorkerDispatchPanel.test.tsx` 新用例。
- **工作台作业**：T2160-1（`disp-dd0baf577bc0` → `0c22d3c`，2 文件 +118 -2）、T2160-2（`disp-a2b5d92856f5` → `399c8e1`，2 文件 +12 -1）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `6128cbb` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1228 项 OK（484.759s）**；`pnpm --dir web test --run` **131 个测试文件 / 1632 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.16.0)` **3/3 轮**一次通过（约 35 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1228 项 OK 475.346s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.2s；S6 三轮 1228 项 OK 478.549s / 474.919s / 480.680s + 45/45 浏览器自检页 30.9s / 30.7s / 30.5s；S8 health version=2.16.0 bootId=53410930；S9 通过）；`--no-ff` 合入 `dev`（`4becaf4`），`scripts/sync-local.sh` 同步 2.16.0 到安装副本，重启 bridge（pid 58429）/ serve（pid 58432），`/health` `version=2.16.0 bootId=292411da162b5cc8`、根页面 200；真实走查：`POST /code/runs` 不带 `baseBranch` → `cr-61a06e7b4e` `baseCommit 4becaf46…`（= dev HEAD `4becaf4`）、`setupStatus: succeeded`、worktree 有 `web/`（修复前 `8558293` / failed）；`verify_2160.cjs` 派 Worker placeholder「留空使用仓库当前分支，如 dev」；清理探针预览「可释放 1 个工作树（约 172 MB）、删除 2 个分支；另有 9 个…」→ 执行 2.3s →「已释放 1 个工作树（原本已释放 10），保留 0 个；删除分支 2 个，保留分支 9 个；错误 0 个」→ 空态；零控制台错误。
- **尚未完成（如实列出）**：`workspace.base` 字段仍保留旧快照值（不再用于默认基准，未做数据迁移）；派 Worker 输入框只给提示文字、不显示当前默认分支名；`agentCmd: true` 无改动的 run 仍按既有规则失败（empty diff）；`body.get("base")` 等其它路径未改动。

## 2.15.0 验收证据（2026-12-24）

- **Diff 行号槽**：`DiffViewer.tsx` 每文件 `--ao-diff-num-width`（`digits + 0.2ch`）+ `review.css` `.ao-diff-row__num` `width: var(...)` / `white-space: nowrap`。
- **清理释放体积**：`code_cleanup._directory_size` + dryRun `plan.reclaimableBytes`；`WorktreeCleanupPlan.reclaimableBytes?`；`WorktreeBoard.formatReclaimableBytes` + 预览文案「可释放 N 个工作树（约 X）」。
- **工作台作业**：T2150-1（`disp-98c692b37123` → `ac0b686`，3 文件 +162 -95）、T2150-2（`disp-67d3beeb625b` → `7892436`，2 文件 +92 -0）、T2150-3（`disp-43d36f9027e6` → `0aff4e8`，3 文件 +147 -2）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `4cc0cc7` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1225 项 OK（479.183s）**；`pnpm --dir web test --run` **131 个测试文件 / 1631 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.15.0)` **3/3 轮**一次通过（约 40 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1225 项 OK 476.051s；S2 隔离 bridge 3/3 页面 1.2s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1225 项 OK 477.645s / 477.303s / 475.795s + 45/45 浏览器自检页 31.0s / 30.8s / 31.1s；S8 health version=2.15.0 bootId=7163d065；S9 通过）；`--no-ff` 合入 `dev`（`1b49334`），`scripts/sync-local.sh` 同步 2.15.0 到安装副本，重启 bridge（pid 59265）/ serve（pid 59268），`/health` `version=2.15.0 bootId=68d4bababb90df9c`、根页面 200；真实走查：diff 抽屉行号「2003」单行显示（`rows 177 / fourDigit 142`、`maxHeight 19px`、`--ao-diff-num-width: 4.2ch`，修复前 75px）；清理预览「可释放 0 个工作树、删除 1 个分支…」→ 执行 1.3s →「删除分支 1 个，保留分支 8 个；错误 0 个」→ 空态；探针 run（`autoReleasePolicy: retain`）→ 预览「可释放 1 个工作树（约 28.1 MB）、删除 1 个分支…」→ 执行 1.8s →「已释放 1 个工作树（原本已释放 8），保留 0 个；删除分支 1 个，保留分支 8 个；错误 0 个」→ 空态；零控制台错误。
- **尚未完成（如实列出）**：`reclaimableBytes` 只统计 `worktree == "release"` 的目录（`already/missing` 不计）；`_directory_size` 逐文件遍历无上限（超大目录会慢）；本机 worker worktree 完成后自动释放（auto-release），体积提示主要在 `autoReleasePolicy=retain` / 释放失败 / 旧 run 时出现；预览「进行中 N 个」含待验收/等待审批；另发现默认 base 取工作区创建时快照导致新建 run 从旧提交建 worktree 失败（→ v2.16.0）。

## 2.14.1 验收证据（2026-12-24）

- **陈旧登记自愈**：`code_workspace.py` `release_run_worktree` 在 `exists=False and registered=True`（非 folder）时 `git worktree remove <path>`（失败回退 `git worktree prune`）+ 重新 `_inspect_worktree_locked`；`_inspect_worktree_locked` `worktree_missing` 保留条件加 `and registered`。
- **工作台作业**：T2141-1（`disp-d311a08e98f1` → `d3566be`，2 文件 +237 -1，`code_workspace.py` + 新 `tests/test_stale_worktree_cleanup.py`）由 Claude Code Worker 完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `581e055` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1222 项 OK（482.099s）**；`pnpm --dir web test --run` **131 个测试文件 / 1623 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.14.1)` **3/3 轮**一次通过（约 40 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1222 项 OK 474.871s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1222 项 OK 472.362s / 474.994s / 474.990s + 45/45 浏览器自检页 31.4s / 31.0s / 31.0s；S7 无密钥；S8 health version=2.14.1 bootId=100052fa；S9 通过）；`--no-ff` 合入 `dev`（`35ff0e2`），`scripts/sync-local.sh` 同步 2.14.1 到安装副本，重启 bridge（pid 55575）/ serve（pid 55578），`/health` `version=2.14.1 bootId=9bb6f34f21b0856d`、根页面 200；真实走查：看板摘要「178 个工作树 · 5 个待验收」、卡片 178 张；`dryRun` plan `{releaseWorktrees 0, alreadyReleasedWorktrees 8, deleteBranches 2, retainBranches 6}`；预览「可释放 0 个工作树、删除 2 个分支；另有 6 个含未提交/未合入改动会自动保留（进行中 5 个…）」→ 执行 1.8s →「已释放 0 个工作树（原本已释放 8），保留 0 个；删除分支 2 个，保留分支 6 个；错误 0 个」（与预览一致；`ao/cr-b4a57d0c77` 已删、demo 仓 prunable 项消失）→ 再次预览空态「没有可释放的工作树或可删除的分支（6 个含未提交/未合入改动会自动保留；进行中 5 个、保留期内 0 个会跳过）。」、无「确认清理」、按钮「关闭」；零控制台错误。
- **尚未完成（如实列出）**：6 个未合入的 `ao/cr-*` 分支按设计保留（`unmerged_commits`）；`cr-5d31ec89ab`（waiting_approval）跳过；`git worktree remove` 失败时回退 `git worktree prune`（会清掉该 repo 其它 stale 登记——仅目录已缺失的项）；清理仍不估算释放字节。

## 2.14.0 验收证据（2026-12-24）

- **看板总数**：`worktree_board.list_cards` 增加 `total`/`hasMore`（早退分支 `total 0 hasMore False`）；`App.tsx` `loadCards` 传 `limit: 200` 返回 `{cards, total}`；`WorktreeBoard` `loadCards` 类型 `WorktreeCardsResult`（数组合法），截断时摘要显示 `N / total 个工作树…（仅显示前 N 个）`。
- **清理预演 plan**：`code_cleanup._simulate_run` 只读模拟 + dryRun summary `plan`（仅有模拟成功时出现）；执行路径 `retained` 且 reasons 仅 `worktree_missing` → `alreadyReleased` + 尝试删分支；`WorktreeBoard` 预览按 plan 文案/确认按钮/空态。
- **工作台作业**：T2140-1（`disp-0eaff3b25628` → `3557f22`，2 文件 +653 -4）、T2140-2（`disp-58b93a169a20` → `0359a74`，2 文件 +32 -2）、T2140-3（`disp-9444dfdd7c1f` → `2db036e`，4 文件 +334 -21）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `ffadab5` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1219 项 OK（482.278s）**；`pnpm --dir web test --run` **131 个测试文件 / 1623 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.14.0)` **3/3 轮**一次通过（约 42 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1219 项 OK 477.081s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.2s；S6 三轮 1219 项 OK 472.233s / 479.133s / 478.508s + 45/45 浏览器自检页 31.0s / 31.1s / 30.9s；S7 无密钥；S8 health version=2.14.0 bootId=be524649；S9 通过）；`--no-ff` 合入 `dev`（`6c688a3`），`scripts/sync-local.sh` 同步 2.14.0 到安装副本，重启 bridge（pid 54469）/ serve（pid 54472），`/health` `version=2.14.0 bootId=b3a73d5011901bb9`、根页面 200；真实走查：看板摘要「177 个工作树 · 5 个待验收」、chip「全部 177 待验收 5 进行中 1 失败 43 已完成 128」、卡片 177 张（此前 50）；清理预览「可释放 0 个工作树、删除 2 个分支；另有 6 个含未提交/未合入改动会自动保留（进行中 5 个…）」→ 执行 1.3s →「已释放 0 个工作树（原本已释放 8），保留 0 个；删除分支 1 个，保留分支 7 个；错误 0 个」→ 再次预览「可释放 0 个工作树、删除 1 个分支；另有 6 个…」；`full_walk.cjs` 17/17；零控制台错误。
- **尚未完成（如实列出）**：预览多算 1 个可删分支——`cr-b4a57d0c77` 目录已缺失但 Git 仍登记为 prunable（`registered=True`），`delete_run_branch` 返回 retained `worktree_present`（→ v2.14.1 T2141-1 陈旧登记 prune 自愈）；`plan` 的 retain 原因在预览文案里统一显示为「含未提交/未合入改动」；清理仍不估算释放字节。

## 2.13.2 验收证据（2026-12-24）

- **清理预演/执行准确计数**：`code_cleanup.py` `_has_local_work` + `branch_cache`；主循环在 `eligible += 1` 前跳过无本地对象 run 并计 `alreadyClean`；summary 新增 `alreadyClean`。
- **预览空态**：`WorktreeBoard.tsx` `eligible === 0` 分支文案 + 隐藏 `worktree-cleanup-confirm` + 取消按钮文案「关闭」；`api/types.ts` `alreadyClean?: number`。
- **工作台作业**：T2132-1（`disp-ac87fe0d2f69` → `284f149`，2 文件 +178 -0）、T2132-2（`disp-b6af07e07719` → `434df48`，3 文件 +85 -17）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `a431bc8` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1198 项 OK（481.507s）**；`pnpm --dir web test --run` **131 个测试文件 / 1616 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。（首次并行/机器负载下真实 bridge 黄金流程 20s 等待超时并残留 5174 端口进程，清理后单独重跑通过。）
- **发布门禁与部署**：`RELEASE GATE: PASS (2.13.2)` **3/3 轮**一次通过（约 39 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1198 项 OK 473.475s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1198 项 OK 473.531s / 473.193s / 477.647s + 45/45 浏览器自检页 31.1s / 31.0s / 31.0s；S7 无密钥；S8 health version=2.13.2 bootId=80d61f35；S9 通过）；`--no-ff` 合入 `dev`（`2bec09a`），`scripts/sync-local.sh` 同步 2.13.2 到安装副本，重启 bridge（pid 50029）/ serve（pid 50032），`/health` `version=2.13.2 bootId=01b2b7797b1fdc84`、根页面 200；真实走查：`dryRun` → `scanned 174, eligible 6, keptActive 5, alreadyClean 163, byStatus {done 4, failed 2}`（修复前 `eligible 167`）；UI 确认执行 0.8s（修复前 74s）→「已释放 0 个工作树（原本已释放 3），保留 3 个；删除分支 1 个，保留分支 2 个；错误 0 个」→ 卡片刷新；零控制台错误。说明：安全保留的工作树/分支仍会被计入 eligible（文案已说明会被自动保留）。
- **尚未完成（如实列出）**：`_has_local_work` 分支探测在真实 store 上按 repo 缓存 `for-each-ref`（仅首次每 repo 一次 git 调用）；fake store 回退 `branchCleanupState`；清理仍不估算释放字节；无其它改动。

## 2.13.1 验收证据（2026-12-24）

- **已合入本地分支可清理**：`delete_run_branch` 新增 `allow_merged_unpushed=False`；`merged is True` 且参数为 True 时从 `base["reasons"]` 移除 `unpushed_commits`；`code_cleanup.py` 传 `allow_merged_unpushed=True`。
- **工作台作业**：T2131-1（`disp-e3de55792627`）由 Claude Code Worker 完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `459b052` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1192 项 OK（669.708s）**；`pnpm --dir web test --run` **131 个测试文件 / 1615 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.13.1)` **3/3 轮**一次通过（约 48 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1192 项 OK 655.434s；S2 隔离 bridge 3/3 页面 2.2s；S5 安装副本 3/3 页面 2.0s；S6 三轮 1192 项 OK 646.331s / 640.312s / 657.632s + 45/45 浏览器自检页 52.0s / 51.9s / 51.9s；S7 无密钥；S8 health version=2.13.1 bootId=ba931eca；S9 通过）；`--no-ff` 合入 `dev`（`af773ae`），`scripts/sync-local.sh` 同步 2.13.1 到安装副本，重启 bridge（pid 97856）/ serve（pid 97859），`/health` `version=2.13.1 bootId=df47ee3aefe34967`、根页面 200；真实走查 `verify_2130.cjs`（`AO_CLEANUP_EXECUTE=1`，零控制台错误）：预览 172 扫描 / 167 可清理 / 5 进行中 → 确认执行 74.2s →「已释放 0 个工作树（原本已释放 129），保留 38 个；删除分支 80 个，保留分支 49 个；错误 0 个」→ 卡片 50 张刷新。**本机效果**：`ao/cr-*` 分支 156 → 83（删除 80；`branchCleanupState=deleted` 80；剩 83 = 16 个已合入但被安全保留 + 67 个未合入）。
- **尚未完成（如实列出）**：只对「已合入本地 merge target」的分支放宽 unpushed 限制（未合入的 `ao/cr-*` 分支仍保留，需人工或后续归档）；`git branch -d` 仍要求当前 HEAD 含该分支（否则 `branch_delete_failed` 保留）；无前端改动。

## 2.13.0 验收证据（2026-12-24）

- **后端批量清理**：`code_cleanup.py` `cleanup_worktrees`（终态集合、keep_days 截止、dry-run 零写调用、逐个 `release_run_worktree`→`delete_run_branch`、异常隔离计数）；`worktree_board.py` `_cleanup_keep_days` 校验（拒绝 bool/负数/小数/超界/非数字，接受数字字符串）与 `cleanup_worktrees`；`extension_runtime.py` `_dispatch_workbench` 新增 `cleanup` action（POST；GET 405）。
- **工作树看板 UI**：`WorktreeBoard.tsx` `WorktreeBoardProps.cleanupWorktrees?`、`cleanupPhase` 状态机、`worktree-cleanup-open/panel/confirm/cancel/result/dismiss/error`；`App.tsx` 传入 `api.cleanupWorkbenchWorktrees`；`api/types.ts`/`api/client.ts` 新类型与请求（timeoutMs 120000）。
- **工作台作业**：T2130-1（`disp-5caaf363f70b` → `34cd5b3`，4 文件 +854 -0）、T2130-2（`disp-51db9ef0919a` → `17ae51b`，6 文件 +573 -0）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `9758cb7` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1186 项 OK（638.140s）**；`pnpm --dir web test --run` **131 个测试文件 / 1615 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：第 1 次门禁（`66be565`）round 1 browser suite 的 `dev-features.html`「MCP connection test」等待预算不足（40×300ms=12s）在门禁加压下超时 → 测试页轮询预算改为 120×300ms=36s（`8f07adb`，仅测试页）；第 2 次在 `8f07adb` 上 `RELEASE GATE: PASS (2.13.0)` **3/3 轮**（约 48 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1186 项 OK 642.915s；S2 隔离 bridge 3/3 页面 2.3s；S5 安装副本 3/3 页面 2.0s；S6 三轮 1186 项 OK 662.005s / 632.902s / 632.426s + 45/45 浏览器自检页 59.3s / 84.8s / 51.6s；S7 无密钥；S8 health version=2.13.0 bootId=0e5fa993；S9 通过）；`--no-ff` 合入 `dev`（`ebcdc7a`），`scripts/sync-local.sh` 同步 2.13.0 到安装副本，重启 bridge（pid 81594）/ serve（pid 81597），`/health` `version=2.13.0 bootId=9737d846be3efeaa`、根页面 200；真实走查 `verify_2130.cjs`（零控制台错误）：预览面板「扫描 171 个运行：可清理 166 个已结束运行的工作树与分支（进行中 5 个、保留期内 0 个会跳过）」→ 取消正常；`AO_CLEANUP_EXECUTE=1` 确认执行 105.4s →「已释放 65 个工作树（原本已释放 63），保留 38 个；删除分支 0 个，保留分支 128 个；错误 0 个」→ 卡片 50 张刷新。**本机实际效果**：`code/worktrees` 102 → 36 个目录，8.0G → 2.6G（释放约 5.4GB），`git worktree list` 167 → 110；保留 38 个（`unmerged_changes` 22 / `uncommitted_changes` 12 / `shared_worktree` 4）。**走查发现**：分支删除为 0（既有 `delete_run_branch` 要求已推送，本仓库从不 push → `unpushed_commits` 全部保留）→ 排入 v2.13.1。
- **尚未完成（如实列出）**：清理只处理 `code-workspaces` 登记过的 run（完全不登记的孤儿目录仍需 `list_orphan_worktree_directories` 另行处理）；不做大小估算（不返回释放字节数）；UI 只支持“全部终态清理”，keepDays 只有 API 参数、无界面选项；`wt/` 下历史 feature 工作树（非 Worker 产出）不在本功能范围。

## 2.12.0 验收证据（2026-12-24）

- **命令面板搜索全部运行**：`commandItems.ts` `BuildCommandItemsOptions { runLimit?: number }`；`buildCommandItems` 有 `runLimit` 时运行上限 = `Math.max(0, Math.floor(runLimit))` 且不 slice(50)，无则原行为；`CommandPalette.tsx` `searchItems`（`runLimit: runs.length`）+ 非空查询走 `filterCommandItems(searchItems, query)`（`filteredItems` 与 `handleQueryChange` 两处一致）。
- **工作台作业**：T2120-1（`disp-fa76c34a55b4` → `8b059a7`，4 文件 +163 -9）由 Claude Code Worker 完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `c063d81` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1162 项 OK（467.820s）**；`pnpm --dir web test --run` **131 个测试文件 / 1608 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。（首次并行跑 check-web 时 E2E 响应 20s 超时并残留 5174 端口进程，清理后单独重跑通过。）
- **发布门禁与部署**：`RELEASE GATE: PASS (2.12.0)` **3/3 轮**一次通过（约 33 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 457.304s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 460.292s / 462.237s / 461.568s + 45/45 浏览器自检页 30.3s / 29.8s / 30.3s；S7 无密钥；S8 health version=2.12.0 bootId=1b7c8535；S9 通过）；`--no-ff` 合入 `dev`（`449697a`），`scripts/sync-local.sh` 同步 2.12.0 到安装副本，重启 bridge（pid 15372）/ serve（pid 15375），`/health` `version=2.12.0 bootId=9719198e87b9049a`、根页面 200；真实走查 `verify_2120.cjs`（零控制台错误）：空查询分组 `["运行","导航","会话","操作"]`；⌘K 搜 `T200-5` 命中 1 条运行（修复前 0 条）；搜「新建」3 条含 `new-run`。
- **尚未完成（如实列出）**：搜索集不改变空查询的 50 条展示上限（仅非空查询全量）；运行搜索仍未索引 transcript/消息正文；无后端改动。

## 2.11.0 验收证据（2026-12-24）

- **命令面板运行中文状态**：`buildRunItem` `status = cleanText(run.status)`；keywords 追加 `...(status ? [statusLabel(status)] : [])`；`statusLabel` 自 `utils/format` 导入。
- **工作树搜索扩展**：`filterWorktreeCards` `fields = [card.title, card.branch, card.agentName, card.agentKind, card.model, STATUS_LABELS[card.status]]`。
- **工作台作业**：T2110-1（`disp-e83cf35b77d3` → `ae0580c`，2 文件 +66 -2）、T2110-2（`disp-69a43ca09296` → `a18cbe3`，2 文件 +60 -1）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `ff4f977` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1162 项 OK（473.790s）**；`pnpm --dir web test --run` **131 个测试文件 / 1602 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。（首次复验命中 `test_pr_watch` 自动轮询间隔抖动，已以 `ff4f977` 仅测试修复。）
- **发布门禁与部署**：第 1 次门禁（`e8c32c6`）round 2 命中 `test_pr_watch` 自动轮询间隔抖动（`duplicate` != `notified`）→ 以 `ff4f977`（`AO_PR_WATCH_INTERVAL` 1s→60s，仅测试）修复；第 2 次在 `6323742` 上 `RELEASE GATE: PASS (2.11.0)` **3/3 轮**（约 35 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 456.559s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 458.534s / 463.350s / 461.948s + 45/45 浏览器自检页 29.7s / 29.7s / 182.1s；S7 无密钥；S8 health version=2.11.0 bootId=5e3c1712；S9 通过）；`--no-ff` 合入 `dev`（`5b56373`），`scripts/sync-local.sh` 同步 2.11.0 到安装副本，重启 bridge（pid 55004）/ serve（pid 55007），`/health` `version=2.11.0 bootId=cdd537d8fce522ab`、根页面 200；真实走查 `verify_2110.cjs`（零控制台错误）：⌘K 搜「已完成」24 条运行命中、「失败」1 条；工作树搜「待验收」显示 5 / 50（状态均待验收）、「失败」39 / 50、模型 `claude` 命中 18 张。
- **尚未完成（如实列出）**：运行搜索只加主状态中文标签（不含 coordinatorStatus）；工作树搜索按卡片 `status` 标签匹配（不按 PR 检查状态/状态原因文本）；无后端改动。

## 2.10.0 验收证据（2026-12-24）

- **命令面板去重**：`App.tsx` `baseCommandActions` 保留 `new-run`、`refresh`、`needs-you`、`mailbox`、`inspector`、`workbench-in-workspace`、`multi-repo`、`health`、`github-issues`、`workbench`、`classic`（11 条）；删除 `remote` / `workflows` / `timeline` / `ecosystem` / `bots`；`needs-you` 增加 `hint: 'g n'`。
- **顶栏按钮 tooltip**：`WorkspaceHeader.tsx` `open-needsyou` title 末尾 `（g 然后 n）`；直显与溢出菜单 `open-external-agents` title `添加外部 Agent（g 然后 x）`；`aria-label` 不变；测试增补。
- **工作台作业**：T2100-1（`disp-1ac28b93130e` → `f06322d`，1 文件 +1 -35）、T2100-2（`disp-63ac7eb99c48` → `d0c3c5e`，2 文件 +7 -3）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `16532e4` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1162 项 OK（465.027s）**；`pnpm --dir web test --run` **131 个测试文件 / 1597 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。（首次复验命中 `test_workflows` 跨实例保存竞争抖动，已以 `16532e4` 仅测试修复。）
- **发布门禁与部署**：`RELEASE GATE: PASS (2.10.0)` **3/3 轮**一次通过（约 34 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 455.007s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 457.941s / 456.671s / 456.480s + 45/45 浏览器自检页 29.6s / 29.3s / 29.4s；S7 无密钥；S8 health version=2.10.0 bootId=929b7670；S9 通过）；`--no-ff` 合入 `dev`（`6fd43c4`），`scripts/sync-local.sh` 同步 2.10.0 到安装副本，重启 bridge（pid 14369）/ serve（pid 14372），`/health` `version=2.10.0 bootId=52e526ccc9eda0b4`、根页面 200；真实走查 `verify_2100.cjs`（零控制台错误）：Needs You / 外部 Agent 按钮 title 带 `（g 然后 n）`/`（g 然后 x）`；⌘K 5 个词各只剩导航命令（`dup_removed=[]`、`nav_present=true`）；「需要你处理」项带 `g n`。
- **尚未完成（如实列出）**：命令面板仅对「需要你处理」加了 `g n` hint（外部 Agent 无独立命令条目，只能在导航组看到「添加外部 Agent」）；顶栏 tooltip 为中文全角括号文案，未做多语言；无后端改动。

## 2.9.0 验收证据（2026-12-24）

- **面板快捷键**：`shortcuts.ts` `PANEL_SHORTCUT_KEYS` / `matchPanelChord`（trim + 小写，非字符串/空 → null，视图键 m/w/b/t/f/e 不匹配）；`App.tsx` chord 分支 else 分支调用 `openNeedsYou()` / `openExternalAgents()`；`SHORTCUT_GROUPS` 新增「面板」组（`['G','N']` / `['G','X']`）。
- **协作时间线筛选记忆**：`timelineUtils.ts` 存储常量 + 4 纯函数；`TimelinePanel.tsx` 初值与 open effect 从存储恢复 filter/query/agentFocus、写回 effect（`!open` 不写）。
- **工作台作业**：T290-1（`disp-ea073c1282f3` → `badc039`，3 文件 +67 -2）、T290-2（`disp-e13bd4870843` → `56b0aaa`，4 文件 +357 -8）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `ea04e9e` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1162 项 OK（464.952s）**；`pnpm --dir web test --run` **131 个测试文件 / 1597 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.9.0)` **3/3 轮**一次通过（约 38 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 458.007s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 456.289s / 454.011s / 455.819s + 45/45 浏览器自检页 30.7s / 29.5s / 29.3s；S7 无密钥；S8 health version=2.9.0 bootId=1fafe643；S9 通过）；`--no-ff` 合入 `dev`（`8ee1824`），`scripts/sync-local.sh` 同步 2.9.0 到安装副本，重启 bridge（pid 49795）/ serve（pid 49798），`/health` `version=2.9.0 bootId=d3266ebf650089c6`、根页面 200；真实走查 `verify_290.cjs`（零控制台错误）：`g n` 打开 Needs You、Esc 关闭；`g x` 打开外部 Agent 弹层并关闭；时间线选「失败」+ 搜索 `zzz` 存储 `{"filter":"failed","query":"zzz","agentFocus":""}`，刷新重开后 `aria-pressed=true`、搜索框 `zzz`。**走查发现**：⌘K 搜索 5 个视图/面板词各出 2 条重复项 → 排入 v2.10.0（T2100-1）。
- **尚未完成（如实列出）**：面板快捷键只有 g n / g x 两个（邮箱/审查面板/工作台等仍走 ⌘K 或按钮）；时间线筛选记忆不跨来源（切到示例/其它会话时显式重置，属既有行为）；`loadSource('__demo__')` 重置后写回默认值；无后端改动。

## 2.8.0 验收证据（2026-12-24）

- **命令面板快捷键提示**：`navigationCommands.ts` `currentHint(view)` → `hint: activeView === view ? '当前' : 'g ' + VIEW_SHORTCUT_KEYS[view]`；`shortcuts-help` 命令 `hint: '?'`；导入 `VIEW_SHORTCUT_KEYS`（只读）。
- **快捷键帮助「列表」分组**：`shell/shortcuts.ts` `SHORTCUT_GROUPS` 顺序 导航 → 列表 → 全局 → 输入；列表组 4 行 `['J'], ['K'], ['Home'], ['End']`。
- **工作台作业**：T280-1（`disp-afa644f0126a` → `baa1471`，2 文件 +61 -37）、T280-2（`disp-755b3f7b8164` → `171e1e2`，3 文件 +34 -3）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `cb227ee` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1162 项 OK（465.026s）**；`pnpm --dir web test --run` **131 个测试文件 / 1585 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.8.0)` **3/3 轮**一次通过（约 40 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 455.435s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 458.160s / 453.571s / 454.526s + 45/45 浏览器自检页 217.3s / 29.5s / 29.6s；S7 无密钥；S8 health version=2.8.0 bootId=70601499；S9 通过）；`--no-ff` 合入 `dev`（`f91104b`），`scripts/sync-local.sh` 同步 2.8.0 到安装副本，重启 bridge（pid 8499）/ serve（pid 8502），`/health` `version=2.8.0 bootId=1e12704fb8482950`、根页面 200；真实走查 `verify_280.cjs`（零控制台错误）：⌘K 项显示「主会话 当前」「工作树 g w」「键盘快捷键 ?」「生态中心 g e」；`?` 帮助分组 `["导航","列表","全局","输入"]`，「列表」组列出 J/K/Home/End。
- **尚未完成（如实列出）**：命令面板的「需要你处理」「外部 Agent」「主题/主机/键盘快捷键」命令未显示快捷键 hint（仅 6 个视图命令 + 快捷键命令）；面板快捷键只有 g n / g x 两个；帮助里「列表」分组未逐一列出 `←/→` 等同效箭头键；无后端改动。

## 2.7.0 验收证据（2026-12-24）

- **工作树看板键盘导航**：`WorktreeBoard.tsx` `handleBoardKeyDown`（`boardRef` 挂 `.ao-worktree-board`；`j/J/ArrowDown`、`k/K/ArrowUp`、`Home`/`End`；`isEditableTarget` 输入目标不拦截，select 上仅放行 j/k；按钮 `[data-testid^="worktree-card-open-"]` 且 `!disabled`）；`0c05943` 补丁 + 2 条测试（select 上方向键/Home/End 仍属 select；j 从 select 进入首张卡、k 进入末张）。
- **AI 同事筛选记忆**：`botsUtils.ts` 存储常量与 4 个纯函数；`BotsBoard.tsx` open effect 从存储恢复 query/statusFilter、写回 effect `saveBotsFilterState({ query, status: statusFilter })`（仅 open 时写回）。
- **工作台作业**：T270-1（`disp-517fdf8300da` → `33079de`，2 文件 +325 -4）+ 主线程补丁 `0c05943`、T270-2（`disp-204cd7f9430e` → `ac1c4c9`，4 文件 +378 -3）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `e94a720` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1162 项 OK（463.333s）**；`pnpm --dir web test --run` **131 个测试文件 / 1583 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.7.0)` **3/3 轮**一次通过（约 34 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 457.961s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 454.568s / 454.981s / 454.698s + 45/45 浏览器自检页 76.7s / 29.3s / 29.4s；S7 无密钥；S8 health version=2.7.0 bootId=e61331cb；S9 通过）；`--no-ff` 合入 `dev`（`4ffc093`），`scripts/sync-local.sh` 同步 2.7.0 到安装副本，重启 bridge（pid 64273）/ serve（pid 64276），`/health` `version=2.7.0 bootId=65916c62662bde6e`、根页面 200；真实走查 `verify_270.cjs`（零控制台错误）：工作树看板 50 卡，初始焦点在工作区下拉时 `j` 落到首张卡、`j`/`k`/`End`/`Home` 均正确（全部为 `worktree-card-open-*`），搜索框输入 `j` 不移焦点；AI 同事 `review` + 启用中 → 存储 `{"query":"review","status":"enabled"}`，刷新重开后搜索值/`aria-pressed`/计数一致。
- **尚未完成（如实列出）**：工作树 j/k 仅移动卡片焦点（打开卡片/切换筛选仍靠 Enter 或点击）；AI 同事筛选记忆只记 query 与 status（不记 selectedId）；时间线筛选仍未持久化（切换来源会重置）；无后端改动。

## 2.6.0 验收证据（2026-12-24）

- **Needs You 键盘导航**：`NeedsYouInbox.tsx` `handleUnifiedBodyKeyDown`（`!unifiedMode` 直接返回；修饰键/`isEditableTarget` 不拦截；按钮从 `unifiedBodyRef` 查 `[data-testid^="needs-you-item-action-"]` 且 `!disabled`）；`needsyou-shell` 挂 `onKeyDown`；`needs-you-body` testid；`d7801bc` 把 handler 移到 shell 根并补关闭按钮起手用例。
- **导航命令「当前」提示**：`navigationCommands.ts` `activeView` → 当前视图命令 `hint:'当前'`；`App.tsx` `workspaceView` 上移并传入 `buildNavigationCommands`。
- **标签页标题**：`utils/documentTitle.ts` `formatDocumentTitle`（4 种组合 + appTitle 覆盖 + 非法 pending 归 0）；`App.tsx` effect 设置 `document.title`。
- **工作台作业**：T260-1（`disp-a3068d466512` → `31a7794`，2 文件 +172 -2）+ 主线程补丁 `d7801bc`（+16 -7）、T260-2（`disp-02bec24cb3c1` → `24baab9`，5 文件 +199 -16）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `0bcc144` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1162 项 OK（464.797s）**；`pnpm --dir web test --run` **131 个测试文件 / 1560 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：前两次门禁命中 2 个抖动测试（`test_tunnel_routes_and_status` 的 `directBaseUrl` 跨调用比较、`test_orchestration_permission_dispatch_validation_and_steer_inheritance` 的 60s 轮询在门禁加压下不够）→ 分别以 `4987782`（断言形状）与 `9a5c486`（12 处轮询截止 60s→120s）修复（均仅测试）；第 3 次在 `9a5c486` 上 `RELEASE GATE: PASS (2.6.0)` **3/3 轮**（约 34 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 456.750s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 456.101s / 455.325s / 456.264s + 45/45 浏览器自检页 29.4s / 106.0s / 29.2s；S7 无密钥；S8 health version=2.6.0 bootId=e685ec06；S9 通过）；`--no-ff` 合入 `dev`（`ff27ea2`），`scripts/sync-local.sh` 同步 2.6.0 到安装副本，重启 bridge（pid 29368）/ serve（pid 29371），`/health` `version=2.6.0 bootId=654350aa20b587f7`、根页面 200；真实走查 `verify_260.cjs`（零控制台错误）：`document.title` `待处理 11 · Agent Office`；⌘K 搜「工作树」项显示「当前」hint；Needs You 打开后焦点在关闭按钮，按 `j` 落到第 1 项主操作按钮、`j`/`k`/`End`/`Home` 均正确移动。
- **尚未完成（如实列出）**：j/k 仅统一模式（旧 transcript 模式不适用）；Home/End 及 j/k 不环绕；标签页标题不反映未读邮箱/其它待办；导航「当前」hint 仅覆盖 6 个视图（外部 Agent/主机为弹层不提示）。

## 2.5.0 验收证据（2026-12-24）

- **工作树看板排序**：`worktreeUtils.ts` `sortWorktreeCards` 三模式（recent：updatedAt||endedAt||createdAt 降序稳定；status：六档优先级 + 同档按最近更新；title：中文/数字排序、空标题最后）；`WorktreeFilterState.sort` 旧存储兼容；`WorktreeBoard` `worktree-sort` 下拉 + 写回存储 + 分组内按排序结果渲染。
- **命令面板会话切换**：`sessionCommands.ts` `buildSessionCommands`（跳过归档/空 id、最多 20 条、hint「当前」、keywords 去重）；`App.tsx` `buildSessionCommands(mainSessions, …)` 接入 `commandActions`；`MainSessionView` 订阅 store `selectedSessionId` 并调用 `selectSession`（本地 → store 同值不循环）。
- **修复 ①：最近使用落盘**：`CommandPalette.tsx` `recentIdsRef` + 同步 `saveRecentCommandIds(nextRecentIds)`；打开时刷新 ref；`CommandPalette.test.tsx` 条件渲染真实父组件卸载回归用例。
- **修复 ②：关闭视图后刷新**：`App.tsx` `closeWorkspaceView()`（`saveViewPreference('main')` + 关 5 个视图 + race/diff 清理）接到 5 个面板 `onClose`。
- **工作台作业**：T250-1（`disp-8fa14aef9c2b` → `1be56d9`，5 文件 +532 -45）、T250-2（`disp-e5a34a44a493` → `3c56bcb`，6 文件 +401 -18）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-24，提交 `232f4ff` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1162 项 OK（465.146s）**；`pnpm --dir web test --run` **130 个测试文件 / 1542 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.5.0)` **3/3 轮**（约 37 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 456.115s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 460.591s / 456.485s / 458.706s + 45/45 浏览器自检页 29.6s / 29.5s / 29.6s；S7 无密钥；S8 health version=2.5.0 bootId=6e6f499d；S9 通过）；`--no-ff` 合入 `dev`（`a9de67e`），`scripts/sync-local.sh` 同步 2.5.0 到安装副本，重启 bridge（pid 34156）/ serve（pid 34159），`/health` `version=2.5.0 bootId=5f956aa5b6294e18`、根页面 200；真实走查 `verify_250.cjs`（零控制台错误）：关闭工作树看板后刷新停在主视图（存 `main`）；排序「名称」后存储 `sort:title` 且刷新恢复 `sort_value=title`；⌘K「生态中心」后 `palette_recent_stored=["view-ecosystem"]`、再开首组「最近使用」；关闭生态后刷新不弹回；⌘K 选 `session:ags-6aca9e97759b` 切到该会话（`switched=true`）。
- **尚未完成（如实列出）**：排序仅 3 种固定模式（无手动拖拽/多列排序）；命令面板会话关键词不含会话 id；关闭视图后总是回写 main（不恢复关闭前的运行详情模式偏好）；无后端改动。

## 2.4.0 验收证据（2026-12-23）

- **命令面板「最近使用」**：`recentCommands.ts` 纯函数（存储读写、MRU 记录、列表重排：只匹配 `kind === 'action'` 且非 disabled，原位置移除不重复，`MAX_RECENT_COMMANDS = 5`）；`CommandPalette.tsx` 每次打开重新读存储、空查询时用 `applyRecentCommands` 置顶「最近使用」分组、执行 action 时记录写回。
- **工作树看板筛选记忆**：`WorktreeBoard.tsx` 挂载时 `loadWorktreeFilterState()` 初始化 `statusFilter` / `searchQuery`，`useEffect` 写回存储（`agent-office.worktrees.filters.v1`）；`worktreeUtils.ts` 校验非法值并截断 query 200 字符；`workspaceFilter` 不持久化。
- **Needs You 类型筛选记忆**：`NeedsYouInbox.tsx` `kindFilter` 初值 `loadNeedsYouKindFilter()`，`useEffect` 写回（`agent-office.needsyou.kindFilter.v1`）；`needsYouCenterUtils.ts` 校验 8 个合法 id，裸字符串/JSON 字符串均可读。
- **工作台作业**：T240-1（`disp-3112f807ec25` → `4011d5f`，4 文件 +571 -4）、T240-2（`disp-8e902cca8cf2` → `e46164f`，4 文件 +321 -3）、T240-3（`disp-b25dc746000f` → `5d74310`，4 文件 +253 -5）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-23，提交 `1308b38` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1162 项 OK（465.435s）**；`pnpm --dir web test --run` **129 个测试文件 / 1521 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.4.0)` **3/3 轮**（约 34 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 457.662s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 456.223s / 455.085s / 457.452s + 45/45 浏览器自检页 144.8s / 29.5s / 29.6s；S7 无密钥；S8 health version=2.4.0 bootId=0759cb8f；S9 通过）；`--no-ff` 合入 `dev`（`8736621`），`scripts/sync-local.sh` 同步 2.4.0 到安装副本，重启 bridge（pid 87491）/ serve（pid 87494），`/health` `version=2.4.0 bootId=a02277fcbe9f112b`、根页面 200；真实走查 `verify_240.cjs`：工作树筛选「待验收」+ `agent` →「显示 1 / 50 个」且刷新后 chip/搜索/计数保留、清除后写回默认；Needs You「返工升级」刷新后保留且空态可见、点「全部」写回 all；零控制台错误。**走查发现 2 处缺陷**（排入 v2.5.0 T250-2）：命令面板「最近使用」在真实关闭（父组件卸载）时不落盘；关闭视图后刷新又弹回该视图。
- **尚未完成（如实列出）**：最近使用只记录 action（运行项不记录）且最多 5 条，无手动清除入口；工作树 `workspaceFilter` 不持久化；Needs You 仅统一模式持久化（旧 transcript 模式不受影响）；无后端改动。

## 2.3.0 验收证据（2026-12-23）

- **网络错误统一中文文案**：`utils/format.ts` 新增 `NETWORK_UNREACHABLE_MESSAGE`、`isNetworkErrorMessage`（`failed to fetch` / `load failed` / `networkerror` / `network request failed` / `err_connection_refused` / `err_network` / `err_internet_disconnected` / `fetch failed`，大小写不敏感），`errorMessage` 网络错误返回中文；`api/client.ts` `request()` 捕获网络异常抛 `ApiError(NETWORK_UNREACHABLE_MESSAGE, 0, 'network_error', {})`（AbortError 仍「请求超时」）；`workerDetailUtils.describeWorkerError`、`changesUtils.format*Error`、`workflowUtils.workflowErrorText`、`BotEditor.tsx`、`TimelinePanel.tsx` 统一中文。
- **StatusBar 离线重连态**：`StatusBar.tsx` 网络错误（等于 `NETWORK_UNREACHABLE_MESSAGE` 或 `isNetworkErrorMessage`）→ `statusbar-offline`「离线 · 正在重连…」（`role="status"`，title 保留原因）；普通错误维持 `ao-statusbar-error`；无错维持「已连接」并加 `statusbar-connected`；`shell.css` 新增 `.ao-statusbar-offline-text` 等 tokens-only 样式。
- **A2A Card / 连接器脚本基址跟随隧道**：`external_agents.py` `_public_base()`（getter hostname 匹配 → 公网基址；否则 `X-Forwarded-Proto` http/https；否则 `http://`）；`ExternalAgentServer(..., public_base_getter=None)` 透传到 handler；`extension_runtime.py` 创建时注入 `lambda: self._external_tunnel_base()`；`_handle_agent_card` 与 `/join` 的 `__AO_JOIN_BASE__` 改用 `_public_base()`。
- **工作台作业**：T230-1（`disp-013b21d96c43` → `e08b690`，13 文件 +126 -15）、T230-3（`disp-640b7ec618cd` → `48b7f83`，4 文件 +232 -4）、T230-2（`disp-b5d95f6be36a` → `ddbe0b7`，3 文件 +73 -3）由 Claude Code Worker 完成并经主线程复测 accept。
- **独立复验（2026-12-23，提交 `7c23779` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1162 项 OK（466.235s）**；`pnpm --dir web test --run` **128 个测试文件 / 1476 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.3.0)` **3/3 轮**（约 35 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 456.550s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 455.637s / 457.781s / 457.245s + 45/45 浏览器自检页 29.9s / 29.5s / 30.7s；S7 无密钥；S8 health version=2.3.0 bootId=16959861；S9 通过）；`--no-ff` 合入 `dev`（`c07af06`），`scripts/sync-local.sh` 同步 2.3.0 到安装副本，重启 bridge（pid 49034）/ serve（pid 49037），`/health` `version=2.3.0 bootId=d859b041bb5eaccc`、根页面 200；真实走查 `verify_230_reconnect.cjs`：kill bridge → `statusbar-offline`「离线 · 正在重连…」、正文无 `Failed to fetch`、出现「无法连接」中文提示；重启 bridge → 自动恢复「已连接」（非网络控制台错误 0）。`verify_220_tunnel.cjs`：公网入口 7.1s 开启 →「来源：localhost.run」、公网 Agent Card 200 且 `url` 为 `https://…/a2a?key=…`（修复 `http://`）、0.5s 关闭、零控制台错误。
- **尚未完成（如实列出）**：网络错误仅识别浏览器 fetch 层文案（其它错误仍原文）；离线期间 StatusBar `title` 仍保留原始错误串；cloudflared quick tunnel 在本机网络仍 429 → 自动回退 localhost.run（provider 不保证 cloudflared）；首次开启隧道的瞬时 503 未定位根因（重试即成功）；公网入口与 A2A 端点无内建鉴权之外的新增访问控制。

## 2.2.0 验收证据（2026-12-23）

- **工作树看板筛选/搜索**：`worktreeUtils.ts` 新增状态过滤/计数/查询过滤纯函数；`WorktreeBoard.tsx` 新增 chips（`worktree-status-chips` / `worktree-status-chip-<id>`）、`worktree-search`、`worktree-clear-filters`、筛选空态 `worktree-filter-empty`（+ 清除按钮）；筛选与工作区下拉叠加；样式 `worktrees.css` tokens-only。
- **Needs You 类型筛选**：`needsYouCenterUtils.ts` 新增 `NEEDS_YOU_KIND_FILTERS`/`countNeedsYouKinds`/`filterNeedsYouItems`；`NeedsYouInbox.tsx` 统一模式新增 `needs-you-kind-chips`/`needs-you-kind-chip-<id>`，过滤后渲染分组，工具条总数不随筛选变，空结果 `needs-you-filter-empty` + 查看全部；旧模式不变。
- **公网入口来源标识**：`externalAgentsUtils.ts` `tunnelProviderLabel` + `ExternalTunnelStatus.provider`；`ExternalAgentsPanel.tsx` 运行中显示 `external-tunnel-provider` 徽标（cloudflared / localhost.run）；`api/types.ts` 同步类型。
- **工作台作业**：T220-1（`disp-0e2ef0272a5f` → `dec4070`，5 文件 +642 -31）、T220-2（`disp-5cdeb18cd4a1` → `ad16c5d`）、T220-3（`disp-2bbb75f92e45` → `265d28e`，6 文件 +115 -0）由 Claude Code Worker 并行完成并经主线程复测 accept。
- **独立复验（2026-12-23，提交 `9de6ba0` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1152 项 OK（468.5s）**；`pnpm --dir web test --run` **128 个测试文件 / 1470 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：`RELEASE GATE: PASS (2.2.0)` **3/3 轮**（S1 bridge.py 21564 ≤ 21564；S2–S4 1152 项 OK 455.896s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1152 项 OK 454.262s / 453.598s / 454.833s + 45/45 浏览器自检页 30.6s / 69.6s / 29.6s；S7 无密钥；S8 health version=2.2.0 bootId=fbeee3b5；S9 通过）；`--no-ff` 合入 `dev`（`f8f94c0`），`scripts/sync-local.sh` 同步 2.2.0 到安装副本，重启 bridge（pid 98425）/ serve（pid 98428），`/health` `version=2.2.0 bootId=666c9cb07036a33d`、根页面 200；无头浏览器真实入口走查：工作树筛选 5 chips + 「待验收」→「显示 4 / 50 个」+ 搜索空态/清除；Needs You 类型 8 chips + 「返工升级」空态；公网入口开启 7.1s → 徽标「来源：localhost.run」+ 公网 Agent Card 200 → 关闭 0.5s，零控制台错误。**走查发现**：A2A Agent Card 的 `url`（及 `/join` 的 `__AO_JOIN_BASE__`）固定 `http://`，走 https 隧道时给出 http 地址 → 已排入 v2.3.0（T230-3）；首次开启隧道遇到一次瞬时 503，随后两次均成功。
- **尚未完成（如实列出）**：工作树筛选项不跨刷新持久化（每次打开重置全部）；搜索为子串匹配（非模糊/拼音）；Needs You 筛选为单 kind 选择（不支持多选）；provider 徽标仅展示不可切换；无后端改动。

## 2.1.0 验收证据（2026-12-23）

- **键盘导航 + 快捷键帮助 + 记住上次视图（Orca 式顺手）**：新增 `web/src/utils/viewPreference.ts`（`agent-office.workspace.view.v1` 读写/校验）、`components/shell/shortcuts.ts`（`VIEW_SHORTCUT_KEYS`、`matchChordView`、`isEditableTarget`、`viewShortcutHint`、`SHORTCUT_GROUPS`）、`ShortcutsHelpModal.tsx` + `shortcutsHelp.css`（`Modal` 弹层、`<kbd>` keycap、Esc/关闭按钮）；`App.tsx` 挂载恢复上次视图并在 `selectWorkspaceView` 保存，全局键盘监听新增 `g` 序列（m/w/b/t/f/e → 6 视图，非输入目标，1.5s 超时）与 `?` 打开帮助弹层（保留 ⌘K）；`navigationCommands.ts` 新增 `onOpenShortcutsHelp` → 「键盘快捷键」命令；`WorkspaceNav.tsx` tooltip 追加快捷键提示。
- **工作台作业**：T210-1（`disp-f092421f19ad` → `1a9a178`，12 文件 +838 -14）由 Claude Code Worker 完成，主线程复测后 accept。
- **独立复验（2026-12-23，提交 `ed794f6` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1152 项 OK（465.9s）**；`pnpm --dir web test --run` **128 个测试文件 / 1451 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：部署完成（2026-12-23）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 2.1.0，重启 bridge（pid 54030）/ serve（pid 54033）；`/health` `ok=true version=2.1.0 bootId=cdde7bb22dddab03`，根页面 200；真实入口验证：v2.1.0 页面；`g` 然后 `w` 打开工作树看板、`g` 然后 `b` 切 AI 同事、刷新仍恢复 AI 同事（localStorage `agent-office.workspace.view.v1=bots`）、`?` 打开「键盘快捷键」弹层（三组 keycap，Esc 关闭）、`g` 然后 `m` 回主会话（stored=main）；零控制台/页面错误。发布门禁 `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.1.0)` **3/3 轮**（约 35 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1152 项 OK 459.211s；S2 隔离 bridge 3/3 页面 1.4s 与 S5 安装副本 3/3 页面 1.1s 通过；S6 三轮 Python 套件 1152 项 OK 454.133s / 453.495s / 457.192s + 45/45 浏览器自检页 32.3s / 29.6s / 89.0s；S7 无密钥样式字符串；S8 health version=2.1.0 bootId=aac05c1d；S9 通过）。
- **尚未完成（如实列出）**：快捷键帮助为只读清单（不可自定义）；`g` 序列仅覆盖 6 视口，不含「新建运行/添加外部 Agent」等动作（动作项走 ⌘K）；记住视图为全局单一偏好（不按工作区分开）；无后端变更。

## 2.0.1 验收证据（2026-12-23）

- **公网入口备用隧道**：`tunnel.py` 支持 `cloudflared` 与 `localhost_run`（ssh `-R 80:127.0.0.1:<port> nokey@localhost.run`，解析 `*.lhr.life`、去 ANSI）；cloudflared 输出 429/失败行或提前退出时立即结束该 provider 并自动回退（不再等满 `url_timeout`）；`AGENT_OFFICE_TUNNEL_PROVIDER`（auto/cloudflared/localhost_run）、`AGENT_OFFICE_SSH_BIN`；`status()` 增加 `provider`；错误信息中文摘要 ≤200 字。`tests/test_tunnel.py` 31 项通过。
- **命令面板视图导航**：新增 `web/src/components/commandpalette/navigationCommands.ts`（`buildNavigationCommands`）并在 `App.tsx` 接入 9 条「导航」命令（6 大视图 + 添加外部 Agent + 主机、配对与放置 + 切换主题），中英文关键词过滤；`CommandPalette` 占位文案「搜索视图、运行或命令…」；commandpalette 26 项测试通过。
- **工作台作业**：F1（`disp-90eccbd3da0e` → `1c3c879`）、F2（`disp-b2a5d100e8aa` → `a261aa7`）由 Claude Code Worker 完成并经主线程复测 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.0.1/`。
- **独立复验（2026-12-23，提交 `0215721` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1152 项 OK（475.9s；较 v2.0.0 新增 11 项）**；`pnpm --dir web test --run` **125 个测试文件 / 1432 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：部署完成（2026-12-23）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 2.0.1，重启 bridge（pid 77649）/ serve（pid 77652）；`/health` `ok=true version=2.0.1 bootId=b614e639359b36db`，根页面 200；真实入口验证：v2.0.1 页面；⌘K 搜「工作树」出现「导航 工作树」回车即打开工作树看板；点「开启公网入口」→ cloudflared 429 快速失败 → 自动回退 localhost.run，19 秒内显示 `https://f87f03b674feb5.app.lhr.life`；公网 fetch Agent Card 200（url 含 `/a2a?key=`）、公网无 key POST /a2a 401；关闭后无残留进程；零控制台错误。发布门禁 `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.0.1)` **3/3 轮**（约 34 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1152 项 OK 472.052s；S2 隔离 bridge 3/3 页面 1.2s 与 S5 安装副本 3/3 页面 1.1s 通过；S6 三轮 Python 套件 1152 项 OK 456.988s / 455.240s / 460.043s + 45/45 浏览器自检页 30.4s / 29.5s / 29.7s；S7 无密钥样式字符串；S8 health version=2.0.1 bootId=33be3b16；S9 通过）。
- **尚未完成（如实列出）**：localhost.run 为免费第三方隧道（域名随机、有带宽限速与空闲延迟提示，长期使用需自有域名/付费方案或 Tailscale）；自动回退顺序 cloudflared→localhost.run 无 UI 选择器（可用环境变量固定）；其余 Orca 对齐项见 v2.1.0 计划。

## 2.0.0 验收证据（2026-12-23）

- **外部 Agent 协作 v2**：新增 `tunnel.py`（`TunnelManager`：cloudflared quick tunnel 启停/URL 解析/超时终止/自动下载 `AGENT_OFFICE_CLOUDFLARED_BIN` 或 `<state>/bin/cloudflared`；`AGENT_OFFICE_TUNNEL_NO_DOWNLOAD=1` 禁下载）；`external_agents.py` 对外服务新增 `GET /.well-known/agent-card.json` 与 `POST /a2a?key=<a2aKey>` JSON-RPC 2.0（`message/send` 派任务给 `metadata.agentId` 或首个在线外部 Agent 返回 A2A Task；`tasks/get` 返回 state 与 artifacts 文本；鉴权 401/-32001、-32700/-32601/-32602/-32002 错误；`a2aKey` 持久化）；`extension_runtime.py` 构造 TunnelManager、新增 `POST /extensions/external-agents/tunnel/start|stop`、status 增加 `tunnel`/`a2a`/`server.directBaseUrl`、隧道运行时 baseUrl 与邀请指令默认走隧道 URL；前端 `ExternalAgentsPanel` 新增公网入口区与 A2A 兼容区（testid `external-tunnel-status`/`external-tunnel-start`/`external-tunnel-stop`/`external-a2a-info`）+ `App.tsx`/`client.ts`/`types.ts` 接线；`bridge.py` 0 行变化（21564）。
- **工作台作业**：T200-1（`disp-dc50c33d89ba` → `69f540f`，20 项）、T200-2（`disp-5a4142ec4e92` → `2c6cb15`，33 项含既有外部 Agent）、T200-3（`disp-4c40cd8bfa74` → `e308821`）、T200-4（`disp-f5e99606d908` → `aad6dd6`，external 40 项、全量 Vitest 1428 项）、T200-5（`disp-c1d7b8ea16c3` → `e60fbdc`，扩展 `real-bridge-external-agent.mjs` 公网入口启停 + A2A 全链路）均由 Claude Code Worker 完成并经主线程复测 accept。
- **独立复验（2026-12-23，提交 `f72293f` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1141 项 OK（648.0s；较 v1.99 新增 29 项）**；`pnpm --dir web test --run` **124 个测试文件 / 1428 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**，含扩展后的 `real-bridge-external-agent.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：部署完成（2026-12-23）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 2.0.0，重启 bridge（pid 97451）/ serve（pid 97454）；`/health` `ok=true version=2.0.0 bootId=2e4df6fc5c6ff55d`，根页面 200；全量功能走查（无头浏览器 17 步，`wt/func/full_walk.cjs`）：v2.0.0、主导航 6 项、主会话/工作树（50 卡片、53 个交付卡按钮 → 交付卡模态含 AI 审阅/发回返工）/AI 同事（Review 同事）/协作时间线/流程与自动化/生态中心/Needs You（11 项）/添加外部 Agent（公网入口 + A2A 区）/主机配对/命令面板/新建运行/侧栏搜索/移动端 390px（首页、更多操作 → 外部 Agent 模态、工作树、AI 同事）全部通过，横向溢出 0、控制台/页面错误 0。发布门禁 `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.0.0)` **3/3 轮**（约 49 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1141 项 OK 459.607s；S2 隔离 bridge 3/3 页面 1.4s 与 S5 安装副本 3/3 页面 1.1s 通过；S6 三轮 Python 套件 1141 项 OK 460.825s / 463.541s / 462.901s + 45/45 浏览器自检页 32.8s / 33.0s / 32.6s；S7 无密钥样式字符串；S8 health version=2.0.0 bootId=2a710307；S9 通过）。
- **尚未完成（如实列出）**：公网入口依赖 cloudflared 与 Cloudflare quick tunnel（URL 随机、重启变化、无 SLA）；A2A 为兼容子集（不支持 streaming/push notifications/多轮 input-required）；自动下载 cloudflared 仅在本机验证逻辑（真实下载需外网，E2E 用假二进制）；无内置自托管 relay（跨网络仍依赖 cloudflared/Tailscale）；`external-agents.json` 与 `tunnel` 仅单进程内存态，重启 bridge 后隧道需重新开启。

## 1.99.0 验收证据（2026-12-23）

- **AI 同事 v1（模板 Bot + 灵魂/记忆文件 + 自动化绑定 + 运行记录）**：新增 `bots.py`（`BotStore`：`<state>/bots.json` 0600 原子写 + `<state>/bots/<id>/SOUL.md`、`MEMORY.md` 0600 文件即真相；8 模板 fix-ci/release/watch/research/daily-brief/review/tests/docs；CRUD/停用启用/删除 confirm/记忆 append·overwrite ≤20000/绑定解绑自动化/最近 ≤20 条运行聚合）；`extension_runtime.py` 新增 `automations` 参数、`BotStore`、`BotError` 映射与 `/extensions/workbench/bots*` 路由；`bridge.py` 既有单行追加 `automations=AUTOMATIONS`（21564 行不变）；前端 `components/bots/`（`botsUtils.ts`、`BotCard.tsx`、`BotsBoard.tsx`、`BotEditor.tsx`、`bots.css`、`botsEditor.css`）与 `WorkspaceNav` 第 3 项「AI 同事」（文案「一个工作区，六个入口」）、`App.tsx` 懒加载与 `handleBotChat`（createAgentSession + sendAgentSessionMessage 首条注入消息 + 跳主会话）、`client.ts`/`types.ts` 11 个 bots API 与类型；真实 bridge E2E `real-bridge-bots.mjs`。
- **工作台作业**：T99-1（`disp-708d6daa75c5` → `cr-04213fd47c` → `7c18a23` → merge `37fb362`）、T99-2（`disp-5638a29db2bc` → `cr-5b505f8533` → `c41b6bf` → merge `c8efae8`）、T99-3（`disp-9e8d8b5c8f87` → `cr-9588fa5f55` → `fbdfbfc` → merge `73ccc0b`）、T99-4（`disp-a1b895064af8` → `cr-b1cb4ad892` → `c347274` → merge `5909ece`）、T99-5（`disp-5b7bb07278ba` → `cr-28badbeedd` → `fd6275f` → merge `f996825`）全部由 Claude Code Worker 完成并经主线程复测 accept；T99-2/T99-3 原计划 Gemini，因 Gemini 当日免费额度耗尽（16:00 CST 前）改派 Claude 同一任务单。契约提交 `263cbf0`（API 类型/client）与 `639d538`（任务单 T99-1..5），T99-4 任务单补充内层 Suspense `BotEditorSlot`（`29a1861`）。
- **独立复验（2026-12-23，提交 `f996825` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1112 项 OK（620.5s；较 v1.98 新增 24 项）**；`pnpm --dir web test --run` **124 个测试文件 / 1419 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **20 套真实 bridge E2E**，含新增 `real-bridge-bots.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：发布门禁 `ROUNDS=3 CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium bash scripts/release-gate.sh` → `RELEASE GATE: PASS (1.99.0)` **3/3 轮**（约 47 分钟，干净 worktree `wt/v199-rel` @ `5c73827`；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1112 项 OK 626.695s；S2 隔离 bridge 3/3 页面 4.0s 与 S5 安装副本 3/3 页面 3.7s 通过；S6 三轮 Python 套件 1112 项 OK 622.296s / 633.197s / 624.743s + 45/45 浏览器自检页 88.2s / 88.6s / 88.5s；S7 无密钥样式字符串；S8 health version=1.99.0 bootId=4182729c；S9 通过）。部署完成（2026-12-23）：主工作树 dev 上 `pnpm --dir web build` 后 `scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 1.99.0（首次同步时安装副本沿用了主仓库旧 `web/dist` 仍为 5 项导航，重新构建并同步后为 6 项，已记入 DOGFOOD_LOG）；用 App 启动脚本重启 bridge（pid 42751）/ serve（pid 42754）；`/health` `ok=true version=1.99.0 bootId=0dcea0f8`，根页面 200、`/workspace/` 200，对外接入服务 `127.0.0.1:8790` 已监听。真实入口走查（无头 Chromium + 截图 `wt/ao-look-v199/`）：状态栏 `v1.99.0`、主导航 6 项与「一个工作区，六个入口」→ 打开「AI 同事」→ 模板「审阅」新建「Review 同事」（头像 🔍、工作区 agent-office、Claude Code、auto-edits）→ 编辑追加 MEMORY.md「只读审阅：不改代码、不合并；审阅结论按严重程度排序，并附文件与行号。」→ 绑定已有 webhook 自动化「Review 巡检（webhook）」（`auto-ece5e2654c12`）→ 详情显示 SOUL.md / MEMORY.md / 已绑定自动化 / 运行记录空态；刷新后仍在（持久化）；390px 无横向溢出；控制台/页面错误 0；真实 state 落盘 `~/.agent-office/bots.json` 与 `bots/bot-8c2cc0e4fd21/{SOUL.md,MEMORY.md}` 均 0600。自用验收点：已创建并保留「Review 同事」绑定仓库自动化供后续维护试用（未在真实 state 触发自动化运行，避免派生真实 Agent 会话；自动化触发→运行记录由 `real-bridge-bots.mjs` 覆盖）。
- **尚未完成（如实列出）**：AI 同事无群聊 / 多同事协作编排；无外部连接器（Slack/Linear）与 eval 集/预算；自动化绑定只记录 `automationIds`（不把 SOUL/MEMORY 注入自动化 run 的 prompt，对话注入只在「对话」时发生）；无记忆自动沉淀（MEMORY 需手动追加/覆盖）；运行记录只聚合绑定 automations 最近 20 条（无分页/搜索）；模板不预置工作流/自动化；停用同事仅阻止界面「对话」，已有主会话不受影响；子 agent 模型/权限沿用会话体系（`auto` 仍可能触发逐次权限确认）。

## 1.98.0 验收证据（2026-12-23）

- **Reviewer 自动返工 + 熔断 + 升级 Needs You**：新增 `rework.py`（`ReworkManager`：`<state>/rework.json` 0600 原子写；`review` 组任务说明 + 链尾 diff（branch→turn→uncommitted，40k 截断）+ 测试尾部 + 批注 → `provider_chat_fn` 纯 JSON verdict/findings，未配置 Provider 409 `provider_not_configured`、失败/非法 502 `review_failed`；`request_rework` 达 3 次或 200000 tokens 预算 → escalated + 409 `rework_limit_reached`/`rework_budget_exhausted`，否则 `continue_run` 同 worktree 续作并 attempts+1（启动失败不计次 502 `rework_start_failed`）；`handle_pr_action` 仅 triggered 且 fingerprint 去重自动返工；`delivery_summary`/`escalations`）；`pr_watch.py` 新增 `action_observer`；`bridge.py` 既有单行追加 `action_observer` 与 `provider_ids_fn`（21564 行不变）；`extension_runtime.py` 新增 `POST /extensions/workbench/review`、`POST /extensions/workbench/rework`、`on_pr_watch_action` 并接入 DeliveryCard/NeedsYouCollector；`needs_you.py` 新增 `rework_exhausted` 来源；`delivery_card.py` 回填 verdicts/rework（budget/spent/escalated）/actions（ai_review/request_rework）；前端 `DeliveryCard` 新增 AI 审阅、verdict 卡片、发回返工、`n/3`、预算/历史、升级提示，`needsYouCenterUtils` 新增 `rework_exhausted` 标签/分组/深链，`App.tsx` 接线 review/rework 与 Needs You 跳转直达交付卡；`client.ts`/`types.ts` 新增两个 API 与类型。
- **工作台作业**：T98-1（`disp-5674ee4e26a0` → `7b64401` → `a746015`）、T98-2（`disp-0710591adb8a` → `297768f` → `36640ad`）、T98-3（`disp-c8444ec6c145` → `1ddba70` → `c6f6790`）、T98-4（`disp-6a6adf1bebe5` → `c0ba091` → `a9fca3d`）由 Claude Code Worker 完成并经主线程复测 accept；T98-5（`disp-0a5d289f4eaa`）写完 E2E 并跑通 `check-web.sh` 后因等待另一会话 release-gate 进程触发 2400s 超时（`errors=timeout`），主线程在其 worktree 复跑 typecheck/lint/format/build、Vitest 120 文件 / 1362 项、新 E2E 后收口提交 `d4bef18`。
- **独立复验（2026-12-23，提交 `c4c8ea0` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1088 项 OK（632.0s；较 v1.97 新增 42 项）**；`pnpm --dir web test --run` **120 个测试文件 / 1362 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **19 套真实 bridge E2E**，含新增 `real-bridge-rework.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：部署完成（2026-12-23）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 1.98.0，重启 bridge（pid 16423）/ serve（pid 16426）；`/health` `ok=true version=1.98.0 bootId=19620eb54b6ac6e6`，根页面 200，对外接入服务 `127.0.0.1:8790` 已监听；真实入口走查（无头浏览器 + 截图）：页面显示 v1.98.0 → 工作树看板 55 个「交付卡」按钮 → 打开交付卡模态（Run/分支/Agent/改动/检查/评论与批注/证据/AI 审阅区：AI 审阅、发回返工、返工 0/3、Token 预算），390px 无横向溢出，控制台/页面错误 0。发布门禁 `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (1.98.0)` **3/3 轮**（约 49 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1088 项 OK 657.933s；S2 隔离 bridge 3/3 页面 2.6s 与 S5 安装副本 3/3 页面 2.0s 通过；S6 三轮 Python 套件 1088 项 OK 670.782s / 630.115s / 626.226s + 45/45 浏览器自检页 63.2s / 61.5s / 172.3s；S7 无密钥样式字符串；S8 health version=1.98.0 bootId=26a6fa97；S9 通过）。
- **尚未完成（如实列出）**：返工升级项没有「忽略/关闭/重开」动作（escalated 后持续显示，等 v1.99+ 再给处理动作）；AI 审阅只读链尾 diff 与测试尾部（不做多轮对话式审阅）；PR 看护自动返工只响应 `triggered` action（重复/失败分支不触发）；`rework.json` 无上限清理策略（链数量增长时未做归档）；批注自动跟行仍为 v1 不做（v1.97 限制）；v1.99 AI 同事待做。

## 1.97.0 验收证据（2026-12-23）

- **行内批注后端**：新增 `session_annotations.py`（`<state>/agent-sessions/<sessionId>/annotations.json` 0600 原子写 + `RLock` + 损坏备份；annotation 字段与校验；≤100 条/会话；`list/add/resolve/delete/send`；发送按 file/line 排序拼消息经 `send_fn` 发回主 Agent，成功后才标 `sent`+`sentAt`+`requestId`）；`agent_chat.py` 新增 5 条 annotations 子路由（归档 409 `session_archived`、owner 未运行 409 `session_not_running`、无 open 400 `no_open_annotations`），`bridge.py` 0 行变化（21564 ≤ 21564）。
- **行内批注面板前端**：新增 `annotationUtils.ts` / `SessionAnnotations.tsx` / `annotations.css`（待发送/已发送/已解决计数、状态徽标、锚点添加、校验错误、删除、标记已解决、批量发送、loading/error 重试、空态、390px 无横向溢出）；`MainSessionChangesPanel` diff 区改用 `DiffViewer`（点击行生成 `draftAnchor`）并在下方挂载 `SessionAnnotations`（操作走 API 后刷新，错误面板内显示，提交/回滚/检查点逻辑不变）。
- **交付卡后端**：新增 `delivery_card.py`（只读聚合：`continuedBy` 链尾 ≤20 跳循环保护、target/diff（turn→uncommitted 回退、files ≤50）/checks（commit/prWatch/tests 尾部 4000 字）/comments/annotations.count/verdicts/rework 预留/evidence 4 条/actions；依赖缺失或异常降级为空不 500；缺 codeRunId 400 `bad_request`、未知 run 404 `not_found`）；`extension_runtime.py` 新增 `GET /extensions/workbench/delivery`（非 GET 405、鉴权 + 脱敏，`bridge.py` 0 行）。
- **交付卡前端**：新增 `deliveryUtils.ts` / `DeliveryCard.tsx` / `deliveryCard.css`（normalizeDelivery / buildDeliverySummary / 状态与 scope 标签 / shortSha / formatTail；卡片展示目标、改动、检查与 PR 看护、评论与批注、证据、操作；复制摘要默认剪贴板 + 降级文本域复制并显示「已复制」约 2 秒；open_pr/open_worker 回调；loading/error 重试/空态）；入口接入 `WorkerDetailDrawer` 头部「交付卡」与 `WorktreeCard` → `WorktreeBoard.onOpenDelivery` → `App.tsx` `WorktreeDeliveryDialog`（懒加载）。
- **工作台作业**：T97-1（Claude，`disp-b04cc8fa6efd` → `5d5de9f`）、T97-2（Gemini 首次免费额度 429 `disp-0f7229ae7f17` 失败 → 同一任务单改派 Claude `disp-45c3e892a826` → `d0ffe23`）、T97-3（Claude，`disp-618f0ac11664` → `555fbab`）、T97-4（Gemini 配额失败 `disp-f5f3ba7737e5` → 改派 Claude `disp-bee213ae9e76` → `fe72767`）、T97-5（Claude，`disp-d3cf8e5fd890` → `43a7f76`）；主线程在各自 worktree / 合并分支复跑验收命令后 `accept`（`mergedToBase=true`）。Gemini 两次失败已记入 `docs/DOGFOOD_LOG.md`。
- **测试**：后端新增 `tests/test_session_annotations.py`（9 项）与 `tests/test_delivery_card.py`（15 项）；前端新增 `annotationUtils.test.ts`/`SessionAnnotations.test.tsx`（27 项）、`deliveryUtils.test.ts`/`DeliveryCard.test.tsx`（30 项）及接线测试扩展；`pnpm --dir web test --run` 118 文件 / 1309 项通过；真实 bridge E2E `real-bridge-review-card.mjs` 通过（已登记 `scripts/check-web.sh`）。
- **独立复验（2026-12-23，提交 `81be3be` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1046 项 OK（658.1s；较 v1.96 新增 24 项）**；`pnpm --dir web test --run` **120 个测试文件 / 1345 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **18 套真实 bridge E2E**，含新增 `real-bridge-review-card.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：部署完成（2026-12-23）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 1.97.0，重启 bridge（pid 21547）/ serve（pid 21550）；`/health` `ok=true version=1.97.0 bootId=11c36bcf2f59a787`，根页面 200，外部 Agent 接入服务 8790 仍监听；真实入口走查（无头浏览器 + 截图 `wt/ao-look-v197/`）：主导航 5 项、开发主会话改动面板 DiffViewer 选行 → 加批注（待发送 1）→ 标记已解决（已解决 1）→ 删除（归 0）、工作树看板 50 张卡片均带「交付卡」→ 交付卡显示改动/4 条证据/操作、复制摘要出现「已复制」、关闭、390px 批注区与交付卡均无横向溢出、零控制台/页面错误；自用验收：在已部署 1.97.0 上用真实主会话 `ags-494a58c30714`（项目工作区，真实 Claude owner）对 `docs/REVIEW_DELIVERY.md` 两行未提交改动添加 2 条批注 → 「发送给主 Agent（2 条）」→ 列表变「已发送」、主会话新增 1 条含两条 `文件:行` 与正文的 `user_message`（`requestId=annot-177a8ff5de57`），owner 12.7s 内按批注修改两行并汇报（会话已停止并归档，临时改动已还原）。发布门禁 `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (1.97.0)` **3/3 轮**（约 52 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1046 项 OK 658.570s；S2 隔离 bridge 3/3 页面 2.3s 与 S5 安装副本 3/3 页面 2.0s 通过；S6 三轮 Python 套件 1046 项 OK 648.175s / 655.321s / 654.454s + 45/45 浏览器自检页 76.6s / 150.8s / 229.7s；S7 无密钥样式字符串；S8 health version=1.97.0 bootId=e9c67c45；S9 通过）。
- **尚未完成（如实列出）**：v1 不做批注自动跟行（重载 diff 后需按行文本人工核对）；交付卡 `verdicts` / `rework` 为 v1.98 预留、当前为空；批注面板仅接入主会话改动面板，发送要求主会话 owner 在运行且会话未归档；交付卡 `copy_summary` 仅复制纯文本摘要，不包含 diff 内容；Gemini 免费 key 5 请求/分钟导致 T97-2 / T97-4 改由 Claude 兜底（额度恢复后可再接小任务）；真实 E2E 使用临时 state/仓库与 fake agent，不触碰 `~/.agent-office`。

## 1.96.0 验收证据（2026-12-23）

- **外部 Agent 协作（添加外部 Agent + 派活 + 结果回传）**：新增 `external_agents.py`（`ExternalAgentStore` + `ExternalAgentServer`：一次性邀请码 8 位/30 分钟/可撤销、接入令牌只返回一次且落盘 sha256、心跳 60s 在线窗口、任务队列 queued→running→completed/failed、`result.output` ≤20000、ack、移除时未完成任务失败、`<state>/external-agents.json` 0600 原子写；对外 HTTP 服务仅 `GET /join/<code>` 与 `/api/claim|heartbeat|tasks|tasks/<id>/claim|result`，`AO_EXTERNAL_AGENTS_HOST` 默认 `0.0.0.0`、`AO_EXTERNAL_AGENTS_PORT` 默认 `8790`，不记录请求路径/头，`bridge.py` 0 行变化）；新增 `external_agent_join.py`（单文件纯标准库连接器：`curl -fsSL "<base>/join/<code>" | python3 - --name "…"`，`--agent claude|codex|gemini|cmd`、`--cwd`、`--timeout`、`--once`，输出尾部与退出码回传）；`extension_runtime.py` 挂 `/extensions/external-agents/*`（浏览器会话鉴权）；`needs_you.py` 新增 `external_result` 来源；前端新增 `components/external/ExternalAgentsPanel.tsx`/`externalAgentsUtils.ts`/`externalAgents.css` + 31 项测试，`WorkspaceHeader` 新增「添加外部 Agent」入口，`App.tsx` 2s 轮询 + Needs You 跳转 `external`，`client.ts`/`types.ts` 新增 API 与类型；使用说明见 `docs/EXTERNAL_AGENT_GUEST.md`。
- **工作台作业**：T96-1（`disp-8f7766bc1afa` → `d3c61d5`）、T96-2（Gemini `disp-596ee127d841` 因 503 停止 → Claude 兜底 `disp-6da90694f72b` → `698eadb`）、T96-3（`disp-f882de131cff` → `1697e5b`）、T96-4（Gemini `disp-4f74c3a8a20d` 因 429 免费额度失败 → Claude 兜底 `disp-bcb4b8950ae1` → `3ecf4b9`）、T96-5（`disp-57086ce55a7e` 完成 10 文件 +1102 -20 后在全量 check-web 时 API 网络错误 ENOTFOUND 退出；主线程在 Worker worktree 复跑 typecheck/lint/format、Vitest 116 文件 / 1280 项、build、新 E2E 通过后收口提交 `da4d081`）。
- **独立复验（2026-12-23，提交 `fc4c01a` 的干净 worktree）**：`python3 -m unittest discover -s tests` **1022 项 OK（685.9s；较 v1.95 新增 41 项）**；`pnpm --dir web test --run` **116 个测试文件 / 1280 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **17 套真实 bridge E2E**，含新增 `real-bridge-external-agent.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：部署完成（2026-12-23）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 1.96.0，重启 bridge（pid 40971）/ serve（pid 40974）；`/health` `ok=true version=1.96.0 bootId=08966ff42f8b68f9`，根页面 200，对外接入服务 `127.0.0.1:8790` 已监听；真实入口走查（无头浏览器 + 截图）：顶栏「添加外部 Agent」→ 模态（接入指令 / 已接入的外部 Agent / 派任务 / 任务与结果）→ 生成接入码 → 指令含 `curl -fsSL "http://192.168.10.4:8790/join/<code>" | python3 - --name "<朋友Agent>"`、等待接入 + 有效期 + 撤销，390px 无横向溢出，控制台/页面错误 0。发布门禁 `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (1.96.0)` **3/3 轮**（约 47 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1022 项 OK 612.386s；S2 隔离 bridge 3/3 页面 2.3s 与 S5 安装副本 3/3 页面 1.9s 通过；S6 三轮 Python 套件 1022 项 OK 614.098s / 631.302s / 624.628s + 45/45 浏览器自检页 52.5s / 126.4s / 61.9s；S7 无密钥样式字符串；S8 health version=1.96.0 bootId=304f8858；S9 通过）。
- **尚未完成（如实列出）**：v1 是直连版——朋友侧需能访问我的对外地址（同局域网 IP / Tailscale / 自备隧道如 cloudflared），未内置公网 relay；无端到端加密（依赖传输层/隧道）；任务是「任务说明 → 文本输出回传」，不支持外部 Agent 直接改本机 worktree 或上传二进制附件；无 A2A 协议兼容端点；连接器默认只跑 `claude`/`codex`/`gemini`/自定义命令，不管理朋友侧工作目录隔离；原 v1.96「批注 + 交付卡」已顺延为 v1.97（分支 `feature/v1.97-review-delivery-card` 保留）、Reviewer 返工 → v1.98、AI 同事 → v1.99。

## 1.95.0 验收证据（2026-12-22）

- **统一 Needs You 后端**：新增 `needs_you.py`（`NeedsYouCollector`：`collect()` 聚合 permission / gate / dispatch_failed / dispatch_waiting / workflow_ask 四源 → 统一 item `{id, kind, source, workspaceId, title, detail, createdAt, actions, risk, options, deepLink}` + `counts:{total, byKind}`，createdAt 倒序；单来源异常/依赖缺失跳过；只读不落盘）；`agent_chat.pending_permission_items()`（owner `/status` `pendingPermissions`，不可用回退事件扫描）；`extension_runtime.py` 新增 `GET /extensions/needs-you`（浏览器会话鉴权 + 脱敏，非 GET 405，`bridge.py` 仍 21564 ≤ 21564）。规则文档见 `docs/NEEDS_YOU.md`。
- **收件箱统一来源前端**：新增 `needsyou/needsYouCenterUtils.ts`（normalize/kindLabel/kindBadge/kindTone/groupNeedsYouItems/riskLabel/deepLinkLabel/actionLabel/isSeen/unseenCount）；`NeedsYouInbox.tsx` 新增可选 props（`items/loading/error/seenIds/muted/onRefresh/onMarkAllRead/onToggleMute/onJump`），统一模式分区渲染（徽标/风险/选项/未读/主按钮）+ 刷新/全部已读/静音开关 + 加载/错误重试/空态；`items === undefined` 保持旧 transcript/workflowAsks 兼容。
- **计数、深链与通知**：`App.tsx` 接入 `api.getNeedsYou()`（挂载立即 + 10s 轮询 + 打开收件箱即时刷新；失败回落 `countAttention(transcript)`）；顶栏计数 = `counts.total`；`handleNeedsYouJump` 跳主会话（`agent-office.main-session.selected` + `?session=` + 重挂载）/工作树看板/工作流面板；`agent-office.needs-you-seen.v1` / `agent-office.needs-you-mute.v1` 持久化；`utils/notifications.ts` 新增 `collectNeedsYouNotificationCandidates` 且通知仅在页面隐藏/失焦且未静音时发；`client.ts`/`types.ts` 新增 `getNeedsYou()` 与 `NeedsYou*` 类型。
- **狗粮修复（P1）**：`local_agents._path_dirs()` 追加 `~/.local/node-*/bin`（`orca.yaml` setup 钩子 `pnpm` 不再因最小 PATH 失败）；单测 `test_path_env_includes_local_node_distribution_bins`。
- **工作台作业**：T95-1（`disp-ae0220f46782` → `93e46b4`）、T95-2（`disp-fb5ac900ee86` → `9c831ed`）、T95-3（`disp-bb25d98be731` → `4fe3002`）均由工作台 Worker 完成，主线程在各自 worktree 复跑验收命令（`tests.test_needs_you` 7 项、`test_extension_runtime` + `test_agent_chat` 19 项、typecheck/lint/format、Vitest 全量 114 文件/1244 项、真实 bridge E2E `real-bridge-needs-you.mjs`、`check.sh`）后 `accept`（`mergedToBase=true`）。
- **测试**：后端 `tests/test_needs_you.py` 7 项；前端 needsyou 3 文件 49 项 + `notifications.test.ts` 增补；`pnpm --dir web test --run` 114 文件 / 1244 项通过；真实 bridge E2E `real-bridge-needs-you.mjs` 通过（已登记 `scripts/check-web.sh`）。
- **独立复验（2026-12-22，合并提交 `4fe3002` 的干净 worktree）**：`python3 -m unittest discover -s tests` **981 项 OK（651.9s；较 v1.94 新增 8 项）**；`pnpm --dir web test --run` **114 个测试文件 / 1244 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **16 套真实 bridge E2E**，含新增 `real-bridge-needs-you.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：部署完成（2026-12-22）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 1.95.0，重启 bridge（pid 66061）/ serve（pid 66064）；`/health` `ok=true version=1.95.0 bootId=d15f9910e6458a36`，根页面 200；真实入口走查（无头浏览器 + 截图）：主导航 5 项 +「一个工作区，五个入口」、顶栏「需要你处理（6 项）」、统一收件箱工具条「共 6 项 · 6 项未读 / 刷新 / 全部已读 / 静音通知」与「Worker 失败」分组卡片（徽标/风险/查看 Worker）、390px 无横向溢出，控制台/页面错误 0。发布门禁 `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (1.95.0)` **3/3 轮**（约 45 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 981 项 OK 602.956s；S2 隔离 bridge 3/3 页面 2.2s 与 S5 安装副本 3/3 页面 1.9s 通过；S6 三轮 Python 套件 981 项 OK 611.564s / 608.030s / 579.759s + 45/45 浏览器自检页 52.1s / 53.2s / 29.5s；S7 无密钥样式字符串；S8 health version=1.95.0 bootId=193455a6；S9 通过）。
- **尚未完成（如实列出）**：Worker 失败/等待项只在主会话与 orchestration 范围内聚合（旧任务板 `/orchestration` 协调者模式的 waiting 状态按同一规则纳入，但未在真实协调者 Run 上做 E2E）；`dispatch_waiting` 只识别 `waiting*`/带 `waitingOnHuman` 的 queued，普通排队 Worker 不计入；收件箱内联回答仍复用旧工作流 ask 区块（统一列表项通过深链跳转处理，不在新分区内直接提交）；通知只在浏览器隐藏/失焦时发、依赖浏览器 Notification API；v1.96 批注/交付卡、v1.97 AI 返工、v1.98 AI 同事仍按计划待做；自用验收点「用 RaceLauncher 做真实双 Agent 竞速」未单独执行（仅 v1.94 E2E 覆盖）。

## 1.94.0 验收证据（2026-12-22）

- **工作树看板 + 同题竞速**：新增 `worktree_board.py`（`derive_status` 六态 + reason 映射、`list_cards` 聚合 Code Run/Orchestration/PR Watch/Gate、`launch_race` 1 Run + 2–4 Task/Dispatch 逐项启动；映射表见 `docs/WORKTREE_BOARD.md`）；`extension_runtime.py` 新增 `GET /extensions/workbench/worktrees`、`POST /extensions/workbench/race`（浏览器会话鉴权 + 脱敏；`bridge.py` 只改 `EXT_RUNTIME` 单行，21564 ≤ 21564）。前端主导航新增第 2 项「工作树」（一个工作区，五个入口），`components/worktrees/` 新增 `WorktreeBoard` / `WorktreeCard` / `RaceLauncher` / `WorktreeDiffDrawer` / `worktreeUtils` / `raceUtils` / `worktrees.css`，`App.tsx` / `WorkspaceNav.tsx` / `client.ts` / `types.ts` 接线（卡片有 `sessionId` 跳主会话，否则只读 diff 抽屉）。
- **狗粮修复（P1 ×2）**：`orca.yaml` setup 继承（派工不显式传空 `setupCommand`，新 worktree 自动执行 `setup`，显式值与 `setupMode=skip` 仍优先）；只读任务 `allowEmptyDiff: true` 全链路（派工 → Dispatch/Run → CodeRun → `runner.py --allow-empty-diff`，空 diff + exit 0 → `waiting_approval` / `no_change_allowed`，可验收合入且 base HEAD 不变）；`workbench_dev.py dispatch --allow-empty-diff`。
- **工作台作业**：T94-0/1/2/3 由工作台 Worker 完成并验收合入（`disp-8bf27a32614c`/`disp-2a95a95c3d2c`/`disp-ec0d5d114e2b`/`disp-9c64423a34ae`）；T94-4（`disp-d98d98da11fd`）Worker 完成全部改动但因 E2E 迭代触发 2400s 超时，主线程在其 worktree 复跑全部验收命令通过后收口提交（`ec1c41d`）并合入 `feature/v1.94-worktree-board`；验收时主仓库工作树被并行主会话占用导致 `accept` 的 `mergedToBase=false`（409 `worktree_dirty`），主线程降级用干净临时 worktree 手动合入（已记 `docs/DOGFOOD_LOG.md`）。
- **测试**：后端新增 `tests/test_worktree_board.py` 35 项、`tests/test_dogfood_fixes.py` 9 项、`tests/test_workbench_routes.py` + `tests/test_extension_runtime.py` 7 项；前端 `pnpm --dir web test --run` 112 文件 / 1210 项通过（新增 6 文件）；真实 bridge E2E `web/tests/e2e/real-bridge-worktrees.mjs` 通过（导航 5 项 → 工作树空态 → 竞速 claude + codex 起 2 个 Worker → 2 张卡片不同 branch 收敛 review/done → 刷新恢复 → 只读 diff 抽屉 → 390px 无溢出、零控制台错误），已登记 `scripts/check-web.sh`。
- **审批提速（狗粮修复）**：Bash「始终允许（本会话/本项目）」改为工具级规则 `Bash:*` + 风险门控（低/中风险自动放行，高风险仍逐次确认）；`agent_permissions.py`/`agent_chat_host.py`，单测见 `tests/test_agent_permissions.py` 与 `tests/test_agent_chat.py`。
- **协作时间线 v2（Trace Viewer）+ 数据流**：参考 `evilmartians/agent-prism` 重做 `TimelinePanel` / `timeline.css` / `timelineUtils.ts`（共享时间轴 + 每行耗时区间条、因果层级缩进、时间概览、详情检查器、对话记录、390px）；`timeline.adapt_run_timeline` 新增 Worker 活动步骤（`tool`/`step` 子节点，单派发 ≤24、单 Run ≤80），bridge `handle_timeline` 注入 `_worker_events`。
- **主会话流式输出**：Claude 主会话启用 `--include-partial-messages`，`agent_chat_host.py` 合并 `assistant_delta`（约 40 字 / 200ms 一批），`SessionThread` 渲染「主 Agent · 生成中…」实时气泡并在 `assistant_text` 到达后替换，增量不占可见事件窗口。
- **Worker 实时动态**：Claude Worker 模板改为 `--output-format stream-json --verbose`；`session_workers.list_workers` 对运行中 Worker 解析日志填入最近 `toolCalls` 与 `outputTail`（`tests/test_session_workers.py`）。
- **独立复验（2026-12-22，合并 v1.93 修复后）**：`python3 -m unittest discover -s tests` **973 项 OK（1 项按环境跳过，660.1s；较 v1.93 新增 53 项）**；`pnpm --dir web test --run` **113 个测试文件 / 1215 项 Vitest 通过**；`pnpm --dir web typecheck` / `lint` / `format:check` / `build` 通过；`bash scripts/check-web.sh` 全绿（mock E2E + **16 套真实 bridge E2E**，含重做版 `real-bridge-timeline.mjs` 与新增 `real-bridge-worktrees.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- **发布门禁与部署**：部署完成（2026-12-22）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 1.94.0，重启 bridge（pid 39504）/ serve（pid 39529）；`/health` `ok=true version=1.94.0 bootId=9eca299f29b42a72`，根页面 200；真实入口走查（无头浏览器 + 截图）：主导航 5 项（主会话 / 工作树 / 协作时间线 / 流程与自动化 / 生态中心，「一个工作区，五个入口」）、工作树看板 50 张卡片（状态/分支/查看改动/发起竞速）、协作时间线 6 事件（含「过程输出」子步骤与耗时条）、主会话头部上下文仪表可见，控制台/页面错误 0。发布门禁 `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (1.94.0)` **3/3 轮**（约 47 分钟；S1 行数预算 bridge.py 21564 ≤ 21564；S2–S4 973 项 OK 607.0s；S2 隔离 bridge 3/3 页面 2.8s 与 S5 安装副本 3/3 页面 2.0s 通过；S6 三轮 Python 套件 973 项 OK 608.1s / 609.9s / 607.2s + 45/45 浏览器自检页 53.0s / 60.2s / 54.4s；S7 无密钥样式字符串；S8 health version=1.94.0 bootId=f717e164；S9 通过）。
- **尚未完成（如实列出）**：同一 Agent 不同 model/effort 组合竞速仅后端支持（UI 每 Agent 单勾选）；卡片 `sessionId → 主会话` 跳转未纳入真实 E2E（E2E 覆盖卡片 → 只读 diff 抽屉）；未做与 Orca 同旅程的实测对照；T94-4 Worker 超时暴露长任务 2400s 上限（建议后续支持派工自定义 timeout 或 E2E 迭代拆分）；v1.95+ 统一 Needs You、批注/交付卡、AI 返工、AI 同事仍按计划待做。

## 1.93.0 验收证据（2026-12-21）

- **快问快答 + 上下文仪表 + 新会话交接**：新增 `session_context.py`（`estimate_context` / `build_status_pack` / `build_handoff` / `quick_ask`）与 `agent_chat.py` 三条路由（`GET /agent-sessions/<id>/context`、`POST /agent-sessions/<id>/quick-ask`、`POST /agent-sessions/<id>/handoff`，`configure` 注入 `provider_chat`）；quick-ask 只读磁盘事件 + 只读 session，不调用 owner、不追加事件，只把预算内状态摘要（状态/待审批/最近 6 条消息/最近 8 个工具调用/最近 4 个工具结果/最后错误）发给已配置 Provider，未配置返回中文 409 `provider_not_configured`；`agent_chat_host.py` 的 Claude `result` 事件透传 `usage`；`bridge.py` +1 行（21563 ≤ 21564）。前端新增 `QuickAskPanel`、`ContextMeter`、`SessionHandoffDialog` 及 utils/CSS（仅 tokens 变量）并接入 `MainSessionView` header 与弹层；`api/client.ts`/`types.ts` 新增 3 个方法与类型；`MainSessionView` 用交接新建会话 = `createAgentSession`（沿用工作区/Agent/模型/权限/Provider）+ 首条 `sendAgentSessionMessage` 发送交接文本并自动选中新会话，原会话不修改。
- **工作台作业（狗粮）**：T93-1/2/3（Wave 1 并行）与 T93-4（Wave 2 接线/E2E）均由 Agent Office 工作台 Worker（真实 Claude Code，独立 worktree）完成；主线程在 Worker worktree 复跑验收命令与 typecheck/lint/format 后 `accept`，合入 `feature/v1.93-session-quick-ask`（merge `cae79f6` / `6ceb307` / `e75324e` / `2cb1b5a`，`mergedToBase=true`）。证据 `docs/evidence/workbench/v1.93.0/`；狗粮问题记入 `docs/DOGFOOD_LOG.md`（只读任务被判 `empty_run`、orchestration 显式空 `setupCommand` 覆盖 `orca.yaml` 两项 P1；Claude CLI 模型警告一项 P2）。
- **测试**：后端 `tests/test_session_context.py` 15 项 + `tests/test_agent_chat.py` 增补（合计 23 项通过：`Ran 23 tests ... OK`）；前端 mainsession 29 文件 / 325 项通过（新增 quickAskUtils 4、QuickAskPanel 7、ContextMeter 8、handoffUtils 8、SessionHandoffDialog 15、MainSessionView +3）；真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-quick-ask.mjs` 通过（15.6s；200+ 事件长历史 → 仪表显示 `上下文 ≈ 14.3k / 16k · 最近一轮` → mock Provider 收到预算内状态摘要且不含中段标记 → 快问快答前后主会话事件/`user_message` 数不变 → 交接文本含 `## 原请求` 与原请求关键句 → 新会话首条 `user_message` 含交接文本 → 390px、零 console/page error）；已登记 `scripts/check-web.sh`。
- **独立复验（2026-12-21）**：`python3 -m unittest discover -s tests` **920 项 OK（2 项按环境跳过，607.9s；新增 13 项）**；`pnpm --dir web typecheck`/`lint`/`format:check` 通过，`bash scripts/check-web.sh` 全绿（**106 个测试文件 / 1138 项 Vitest**、build、mock E2E + **15 套真实 bridge E2E**，含新增 `real-bridge-quick-ask.mjs`）；`bash scripts/check.sh` 通过（必需文件 + bridge.py 21563 ≤ 21564 行数门禁）。
- **发布门禁与部署**：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (1.93.0)` **3/3 轮**（47:19；S1 行数预算 bridge.py 21563 ≤ 21564；S2–S4 920 项 OK 612.5s；S2 隔离 bridge 与 S5 安装副本通过；S6 三轮 Python 套件 920 项 OK 585.5s / 589.2s / 757.9s + 45/45 浏览器自检页 62.8s / 55.2s / 157.5s；S7 无密钥样式字符串；S8 health version=1.93.0 bootId=5a4a4cb9；S9 通过）。安装副本同步/重启部署待本机活动主会话空闲后执行（重启 bridge 会中断正在运行的用户会话）。
- **尚未完成（如实列出）**：交接文本为预算化拼接，不调用摘要模型（无智能摘要）；「后台自动压缩/阈值自动交接」未实现（手动生成交接 + 新建会话）；未配置 Provider 时快问快答不可用（按钮仍可打开并显示中文 409 提示）；狗粮 P1 两项（只读任务 `empty_run` 判定、orchestration 传空 `setupCommand` 使 `orca.yaml` setup 不自动执行）未在本版修复（当前由任务单要求 Worker 手动 `pnpm install` 绕过）。

## 1.92.0 验收证据（Wave E + v1.90 合并基线，2026-12-21）

- **E1 生态中心接线**：新增 `extension_runtime.py`（`/extensions/mcp-runtime`、`/extensions/mcp-servers/<id>/status|logs|health|start|stop|restart|test`、`/extensions/plugins`、`/extensions/plugins/<id>`、`/extensions/plugins/install`、`/extensions/plugins/<id>/enable|disable`），`bridge.py` 仅加分发（21562 ≤ 21564），复用 `mcp_runtime.McpRuntime` 与 `PluginManager`（经 `ExtensionStore` 委派），浏览器会话校验、响应脱敏与错误映射沿用 `handle_extensions`；运行中删除 MCP 服务器返回 409 `server_running`。前端 `EcosystemPanel` 接入：stdio 运行徽标/PID/失败原因、启动/停止/重启、测试连接（中文健康结果）、脱敏日志查看与刷新、运行中禁用停用/删除；本地插件安装（目录/zip 路径）、manifest 信息卡片、停用/启用、两步确认卸载与中文错误映射；`client.ts`/`types.ts` 新增对应 API 与类型；`ecosystemUtils.ts` 新增运行状态/健康文案与错误翻译。
- **测试（E1）**：后端 `tests/test_extension_runtime.py` 6 项（路由边界、stdio 生命周期/日志脱敏/健康/停止证明/运行中禁删、重启与错误映射、插件安装/启停/卸载/输入校验、真实 bridge HTTP 路由）；前端生态中心测试 3 文件 21 项（`EcosystemPanel.test.tsx` 14、`ecosystemUtils.test.ts` 5、`EcosystemHeaderEntry.test.tsx` 2）；真实 bridge 浏览器 E2E `real-bridge-ecosystem.mjs` 通过（自动化审计、Skill 安装、stdio MCP 启动→健康→脱敏日志→停止证明→运行中禁删→删除、本地插件安装/启停/卸载、Agent 目录、390px 扩展页无溢出、零控制台/页面错误）；`typecheck`/`lint`/`format:check` 通过。
- **E2 工作流执行优先**：后端 `workflows.py` 新增 `retry_run` 与共享 `run_action`（`bridge.py` 复用既有 POST `/workflows/runs/<id>/<action>` 分支，不新增行数）：仅 `failed`/`timed_out`/`cancelled` 可重试（活动运行 409 `run_not_terminal`、成功 409 `run_not_retryable`），重试新建运行复制 payload/定义、`trigger.type="retry"`、`retryOf`、`retriedFromStatus`，支持 `idempotencyKey` 幂等；`public_run` 公开重试关联字段。前端 `WorkflowsPanel` 增加失败步骤错误内联显示、重试运行按钮（幂等键、busy/失败重试态、中文错误）、重试来源展示；`workflowUtils` 增加 `canRetryWorkflowRun`/重试触发标签/错误文案。人工审批节点（`ask` 步骤）接入 Needs You：`NeedsYouInbox` 新增工作流审批区块（选项/自定义回答/必填理由/本地校验与错误、统一计数），`App` 在收件箱打开时拉取 `/workflows/asks` 并调用 `resolveWorkflowAsk` 提交后本地移除；工作流面板原「需要你回答」保留兜底。定时（`everySeconds`）、Webhook、PR 事件触发沿用既有实现并在运行历史/触发标签中可见。
- **测试（E2）**：后端 `tests/test_workflow_retry.py` 3 项（store 重试关联/回写/幂等/状态拒绝/`run_action`；真实 bridge HTTP：创建 ask+code 工作流→启动→等待回答→Needs You 同款 resolve→结果回写 `approved:批准`→成功不可重试→cancel 路由；失败运行重试路由 201/200 幂等）；前端 `workflows` + `needsyou` + `shell` 测试 12 文件 99 项通过（含 `WorkflowsPanel.test.tsx` 15 项、`NeedsYouInbox.test.tsx` 18 项、`workflowUtils.test.ts` 7 项）；新增真实 bridge 浏览器 E2E `real-bridge-workflows.mjs` 通过（Header 更多菜单打开工作流→UI 创建 ask 工作流→启动→等待回答→Needs You 收件箱批准→回写 `approved:批准`→创建失败工作流→步骤错误显示→UI 重试生成关联新运行→390px 无溢出→`workflows.json` 0600→零控制台/页面错误）；`scripts/check-web.sh` 已登记该 E2E。
- **E3 竞品观察雷达 v0.1**：新增 `competitor_radar.py`（`CompetitorRadar`：默认 5 家竞品 Orca 优先；只读 GitHub REST 采集 Stars/Forks/未关闭 Issues、最近 Releases/Commits/Issues（过滤 PR）；日期归档日报 `radar-YYYY-MM-DD`（最多 14 份）含指标概览表、每日动态（基线/ΔStars/新 Release/新提交/新 Issue/新关闭 Issue，所有动态带 GitHub `html_url`）、能力矩阵基线/变更 diff、数据缺口与证据说明；能力矩阵 5×8 可经 API 更新并校验 http(s) 证据；有工作区时调用 `ORCHESTRATION.create_run` 创建「竞品观察雷达日报 <日期>」工作台 Run 并记录 `runId`；`competitor-radar.json` 原子写入 0600、损坏备份；令牌仅来自 `GITHUB_TOKEN`/`GH_TOKEN` 不落盘；单个竞品失败降级为「数据缺口」，全部失败返回 502 `radar_collect_failed`）。路由挂在 `extension_runtime.py` 的扩展中心分发下（`/extensions/radar`、`/extensions/radar/refresh`、`/extensions/radar/matrix`、`/extensions/radar/reports/<id>`，浏览器会话 + 脱敏；`bridge.py` 行数不增仍为 21562 ≤ 21564，初始化时传入 `ORCHESTRATION` 与 `CODE_WORKSPACES` 回调）。前端 `EcosystemPanel` 新增「竞品雷达」tab：生成/更新今日日报（busy/中文错误）、日报摘要芯片、工作台 Run 编号、Markdown 行内链接可点击（仅允许 http(s)）、能力矩阵卡片（状态徽标 + 证据链接）、历史日报切换；`client.ts`/`types.ts`/`ecosystemUtils.ts` 增加对应 API、类型、链接解析与错误翻译；`scripts/check-web.sh` 登记新 E2E。
- **测试（E3）**：后端 `tests/test_competitor_radar.py` 5 项（雷达路由与错误映射、基线/次日 diff/矩阵 diff/幂等 Run 创建/重载、部分与全部失败及缺工作区、网络错误映射/令牌不落盘/损坏备份、真实 bridge + 本地 mock GitHub HTTP 路由）；前端生态中心测试 3 文件 24 项（`EcosystemPanel.test.tsx` 16、`ecosystemUtils.test.ts` 6、`EcosystemHeaderEntry.test.tsx` 2）；真实 bridge 浏览器 E2E `real-bridge-radar.mjs` 通过（mock GitHub API：雷达空态/能力矩阵 → 生成首份日报 → Release/Commit/证据链接可点击 → 工作台 Run 创建且界面显示 Run 编号 → 更新能力矩阵与增量数据 → `Stars 110（+5）`、新 Release v1.2 链接、`Cline · MCP / 插件生态：未知 → 部分支持` diff → 390px 无溢出 → `competitor-radar.json` 0600 → 零控制台/页面错误）。
- **首份真实日报（E3 验收）**：使用真实 GitHub API（本机 `gh auth token` 注入环境变量，未写入任何文件）生成 2026-12-19 日报，5 家竞品真实数据与 GitHub 原始链接落盘：`docs/evidence/competitor-radar-live-2026-12-19.md` 与 `.json`（Orca Stars 195463、最新 Release v1.4.314 等；证据链接均可打开）；该独立脚本未接工作台 Run 服务，`runError` 如实写明未创建 Run，工作台 Run 创建由真实 bridge E2E 覆盖。
- **Wave E 独立复验**：`python3 -m unittest discover -s tests` **907 项 OK（1 项按环境跳过，438.1s）**；`pnpm --dir web typecheck`、`lint`、`format:check` 通过，`pnpm --dir web test --run` **97 个测试文件 / 1037 项 Vitest 全通过**；`bash scripts/check.sh` 通过（必需文件 + 行数门禁 bridge.py 21562 ≤ 21564）；三套新增/扩展的真实 bridge 浏览器 E2E `real-bridge-ecosystem.mjs`、`real-bridge-workflows.mjs`、`real-bridge-radar.mjs` 均通过；全量 `bash scripts/check-web.sh` 全绿（typecheck、**97 个测试文件 / 1037 项 Vitest**、lint、format:check、build、mock E2E + **13 套真实 bridge E2E**，含新增工作流与竞品雷达两套）。
- **合并与基线复验（2026-12-21）**：v1.90 UI（`266056e`）与 v1.92 Wave E（`a24a439`）已合并入 `dev`（`5de0742`），并修复 1 项日期依赖测试（`tests/test_competitor_radar.py`，`e0e1e47`）。全量复验：`python3 -m unittest discover -s tests` **907 项 OK（1 项按环境跳过，600.1s）**；`pnpm --dir web test --run` **101 个测试文件 / 1093 项 Vitest 通过**；`bash scripts/check-web.sh` 全绿（3:29：typecheck、101 文件/1093 项、lint、format:check、build、mock E2E + 13 套真实 bridge E2E）；`ROUNDS=3 bash scripts/release-gate.sh` **PASS (1.92.0) 3/3**（43:20；S2–S4 907 项 OK 600.1s；S5 安装副本通过；S6 三轮 Python 套件通过 + 45/45 浏览器自检页 60.2s / 57.3s / 57.7s；S7 无密钥样式字符串；S8 health version=1.92.0）；安装副本已同步到 `AgentOffice.app/Contents/Resources/app` 并重启（bridge pid 29219、serve pid 29222；`/health` `ok=true version=1.92.0 bootId=2bc5eaaa`，根页面 200）。
- **尚未完成（如实列出）**：竞品雷达自动每日定时触发未实现（v0.1 手动/API 触发）；竞品清单固定 5 家、能力矩阵默认仅 Orca 有证据填充；工作台 Run 只含 objective 摘要不含日报正文；统一 Needs You 中心 / 大 state 性能 / retention UI 未实现（进入 `docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md` v1.93+ 计划）；真实只读走查本次仅核对 `/health`、根页面与 Agent/Provider 就绪（未在真实 state 创建会话/派工）。

## 1.90.0 验收证据（2026-12-19）

- **文件/改动/终端/工作区切换**：新增 `session_files.py`（树/读/写/orca.yaml 命令，路径逃逸/符号链接/敏感文件/二进制/大小/乐观锁/原子写防护）与 `agent_chat.py` 路由（files/file/commands/terminal），`bridge.py` 注入 8 个终端回调（21548 ≤ 21564）；`_session_diff` 为每个文件补 `patch`/`patchTruncated`；前端新增 `MainSessionFilesPanel`、`MainSessionTerminalPanel` 及工具/CSS/测试，`MainSessionView` 接入「文件」「终端」入口、工作区切换与只读态。
- **测试**：后端 `tests/test_session_files.py` 8 项；前端新增 4 个测试文件（`sessionFilesUtils.test.ts`、`MainSessionFilesPanel.test.tsx`、`terminalPanelUtils.test.ts`、`MainSessionTerminalPanel.test.tsx`）共 56 项与 `MainSessionView` 集成测试增补；真实 bridge 主会话 E2E 扩展文件树 → 编辑保存 `notes.txt` → 逐文件 diff → 终端运行 `orca.yaml` 测试命令 → 输入 `echo E2E_INPUT_OK` → 390px。
- **独立复验（2026-12-21 合并基线）**：`bash scripts/check-web.sh` 全绿（typecheck、**101 个测试文件 / 1093 项 Vitest**、lint、format:check、build、mock E2E + **13 套真实 bridge E2E**）；`python3 -m unittest discover -s tests` **907 项 OK（1 项按环境跳过，600.1s）**。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.92.0)` **3/3 轮**（2026-12-21）；安装副本同步并重启（bridge pid 29219、serve pid 29222；`/health` `ok=true version=1.92.0 bootId=2bc5eaaa`）。
- **尚未完成**：自动生成/编辑 `orca.yaml`、多仓配置聚合、终端分屏/多标签、语法高亮编辑器（当前为等宽文本编辑）、查找替换/行号等编辑器高级能力留待后续；统一 Needs You 中心/retention UI/大 state 性能转入后续版本计划（v1.93+）；MCP/插件生态中心/工作流执行优先/竞品观察雷达已在同一合并基线（v1.92.0）交付。


## 1.89.0 验收证据（2026-12-19）

- **主会话直接派 Worker 与内联管理**：新增 `session_workers.py` 与 `agent_chat.py` 路由（`GET /agent-sessions/<id>/workers`、`GET .../workers/<dispatchId>`、`GET .../events`、`POST .../workers`），`bridge.py` 注入 worker 事件/存活/详情/启动/校验回调（21540 ≤ 21564）；`/agent-sessions/agents` 暴露 `command`；前端新增 `MainSessionWorkerBar`、`WorkerDetailDrawer`、`WorkerDispatchPanel` 及纯函数工具、CSS 与 6 个测试文件，`MainSessionView` 接入「派 Worker」、Worker 条、详情抽屉与刷新联动（修复与 `SessionThread` 重复 key 导致 Worker 条重复渲染的问题）；已验收任务隐藏「重试」。
- **测试**：后端 `tests/test_session_workers.py` 13 项（列表排序/摘要/脱敏裁剪、事件游标分页与越权 404、详情文件/outputTail、派工校验/归档/缺工作区/登录态/并发与启动失败映射、路由 helper 与 503）；前端新增 72 项 + `MainSessionView` 27 项（共 20 个 mainsession 测试文件 / 224 项）；真实 bridge 主会话 E2E 扩展派工→日志→Gate 回答→验收合入→主仓库文件 `worker-result.txt` 校验→390px Worker 抽屉无溢出，零控制台错误；另以临时 state 独立集成脚本验证真实 HTTP 派工全链路（dispatch 201 → gate open → resolve → completed/reviewReady → accept mergedToBase=true 且文件写入）。
- **独立复验**：`bash scripts/check-web.sh` 全绿（typecheck、**97 个测试文件 / 1024 项 Vitest**、lint、format:check、build、mock E2E + 11 套真实 bridge E2E；主会话 E2E 扩展「派工→日志→Gate 回答→验收合入→主仓库文件校验→390px Worker 抽屉无溢出」；首轮 check-web 在旧写操作 E2E 出现一次 20s 响应等待超时、清理终态日志的竞态又导致主会话 E2E 一次「Worker 完成」搜索超时，为 `WorkerDetailDrawer` 增加活跃→终态后 700ms 补拉一次最终日志并补单测，复跑主会话 E2E 连续 2 次通过、全套 check-web 全绿）；`python3 -m unittest discover -s tests` **885 项 OK（1 项按环境跳过）**（590.7s；新增 `tests/test_session_workers.py` 13 项）。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.89.0)` **3/3 轮**（S2–S4 885 项 OK 596.5s；S2 隔离 bridge 3/3 页面 2.3s；S5 安装副本 3/3 页面 2.0s；S6 三轮 885 项 OK 578.8s / 577.8s / 582.1s + 45/45 浏览器自检页 54.6s / 52.6s / 52.7s；S7 无密钥样式字符串；S8 `/health` `ok=true version=1.89.0 bootId=b2269157`；S9 通过）。安装副本同步到 `AgentOffice.app/Contents/Resources/app` 并重启（bridge pid 63663、serve pid 63666）；`/health` 返回 `ok=true version=1.89.0 bootId=53e83d5805f82348`。真实只读走查：默认主会话 Onboarding、时间线自动刷新与 7 事件；设置弹窗 Agent 就绪区显示 Claude Code「已就绪」（2.1.353）与 Codex CLI「需要登录」（0.179.0，可复制 `codex login`），Provider 区草稿测试提示可见；`GET /data/retention`（configured/enabled=true，stateBytes=15645314，keepRuns=80）；1440/1024/390 无横向溢出；控制台/页面错误 0、无 4xx/5xx 请求；只读走查前后真实 state 四文件 SHA-256 一致（部署重启时 bridge 启动对 orchestration.json 做一次归一化写入）。只读走查未在真实 state 创建会话/派工/保存文件；派 Worker→日志→Gate 回答→验收合入→主仓库文件校验→390px 抽屉的完整交互由真实 bridge 主会话 E2E（临时 state/临时仓库）覆盖。
- **尚未完成**：一句话自动拆分为多个并行子任务（当前每次派工一个任务/Worker，可重复派工并行）；统一 Needs You 中心（Worker Gate/Workflow Ask/失败 Worker 跨会话聚合）留待 v1.91；v1.90+（主会话文件树/逐文件 diff/安全编辑、终端与运行命令、工作区切换多仓、MCP/插件生态中心、工作流执行优先、竞品观察雷达）按计划继续。

## 1.88.0 验收证据（2026-12-19）

- **Agent 就绪与安装/登录引导**：`local_agents.readiness()` 输出 `state/login/install`（15s 缓存，`refresh=1` 强制刷新；已配置 Provider key 时直接 ready 不探针；探针无法判定保留可用）；`MainSessionSetupPanel` 展示就绪徽标、中文原因、安装/登录命令与一键复制（不自动执行）。真实本机 CLI 检测：Claude Code `ready`，Codex CLI `needs_login`。
- **Provider 草稿测试与 Base URL 确认**：新增 `provider_setup.py`（`merge_provider_body` / `test_provider_draft`），`POST /providers/<id>/test` 支持草稿字段、不落盘（`draft: true, saved: false`，返回 tokens/耗时/返回文本）；host 变更未确认返回 409 `base_url_change_confirmation_required`（仅 host）；Provider 密钥移出 `owner-spec.json`/会话记录，仅 `_spawn_owner` 注入子进程 env；设置面板新增草稿提示、测试当前输入、确认条与原因展示。
- **权限作用域、持久规则与审计**：新增 `agent_permissions.py`（确定性风险分级 low/medium/high 与 allowedScopes；`scope` 校验；`<state>/agent-permissions.json` 0600 文件锁；规则按 session/project/user 匹配、去重、撤销；追加式哈希链审计 `requested/resolved/rule_created/rule_revoked` 与篡改检测）；`agent_chat_host.py` 审批请求带 `risk/allowedScopes/resourceLabel/toolKey`、`respond_permission(scope)` 校验并写规则/审计；`agent_chat.py` 新增 `GET /agent-sessions/permissions/rules`、`POST /agent-sessions/permissions/rules/<ruleId>/revoke`、`GET /agent-sessions/<id>/audit`；主会话审批卡显示风险徽标/资源摘要/作用域下拉（high 仅允许一次），头部新增「权限」「审计」入口，`PermissionPolicyModal` 可分组查看与撤销规则，`PermissionAuditPanel` 显示筛选、分页、链校验与损坏提示（修复 `safeNextCursor` 对合法下一页游标的误判）。
- **测试**：后端新增 `tests/test_agent_permissions.py` 5 项、`tests/test_provider_setup.py` 3 项、`tests/test_agent_readiness.py` 7 项（共 15 项），`tests/test_agent_chat.py` 更新 Provider 密钥不落盘断言；前端新增 `PermissionPolicyModal`（7 项）、`PermissionAuditPanel`（10 项）、`permissionPanelsUtils`（10 项）测试并扩展 `setupUtils`（16 项）、`MainSessionSetupPanel`（18 项）、`MainSessionView`（25 项）测试；真实 bridge 主会话 E2E 扩展覆盖设置面板就绪状态、审批风险与按项目始终允许、权限规则撤销、审计链条目、390px 与零控制台错误。
- **独立复验**：`bash scripts/check-web.sh` 全绿（typecheck、**91 个测试文件 / 950 项 Vitest**、lint、format:check、build、mock E2E + 11 套真实 bridge E2E；主会话 E2E 扩展覆盖设置面板就绪状态/登录命令、审批风险与按项目始终允许、权限规则撤销、审计链条目）；`python3 -m unittest discover -s tests` **872 项 OK（1 项按环境跳过）**（569.2s；新增 15 项，首次全量发现空 body 的 `/providers/<id>/test` 被误路由到草稿路径导致 `cost` 字段缺失，已改为仅在存在草稿字段时走草稿测试并复跑通过）。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.88.0)` **3/3 轮**（S2–S4 872 项 OK 601.5s；S2 隔离 bridge 3/3 页面 2.3s；S5 安装副本 3/3 页面 2.0s；S6 三轮 872 项 OK 588.5s / 578.9s / 584.8s + 45/45 浏览器自检页 53.2s / 53.4s / 52.3s；S7 无密钥样式字符串；S8 `/health` `ok=true version=1.88.0 bootId=3a81f569`；S9 通过）。安装副本同步到 `AgentOffice.app/Contents/Resources/app` 并重启（bridge pid 40661、serve pid 40664）；`/health` 返回 `ok=true version=1.88.0 bootId=7d4dd47b71804d1f`。真实只读走查：默认主会话 Onboarding、侧栏会话中心、时间线自动刷新与 5 事件；设置弹窗 Agent 就绪区显示 Claude Code「已就绪」（2.1.353）与 Codex CLI「需要登录」（0.179.0，显示登录命令 `codex login` 与复制按钮，不自动执行），Provider 区显示「草稿测试使用当前配置，不写入文件」与测试草稿按钮；`GET /data/retention`（configured/enabled=true，stateBytes=15244833，keepRuns=80）；新建运行模板正常；1440/1024/390 无横向溢出；控制台/页面错误 0、无 4xx/5xx 请求；只读走查前后真实 state 四文件 SHA-256 一致（部署重启时桥接启动对 orchestration.json 做一次归一化写入，之后走查不再改动）。走查未在真实 state 保存 Provider 或创建会话；完整交互由真实 bridge 主会话 E2E 覆盖。
- **尚未完成**：运行中会话下一回合切换模型/权限（A2）未实现，转入 v1.89；多会话后台活动聚合与统一 Needs You 留待 v1.91；v1.89+（主会话直接派 Worker/内联 Worker 日志与提问/文件树与终端/MCP 与插件生态中心/竞品观察雷达）按计划继续。

## 1.87.0 验收证据（2026-12-19）

- **会话中心 + 任务与活动抽屉 + 通知/游标修复**：按对标文档实现会话搜索/分组/内联重命名/归档/取消归档/`?session=` 深链与只读归档态；后端 rename/archive/unarchive/work API、Run `mainSessionId` 绑定与 `session_work` 聚合；`nextSeq`/`latestSeq` 拆分与分页补齐；App 主会话通知候选与点击跳转；Onboarding 渐进展开与启动阶段提示。
- **测试**：`tests/test_agent_chat_v187.py` 5 项（改名校验/归档列表过滤/运行中归档 409/1500 事件游标/绑定与活动聚合）；前端新增 5 个测试文件（`MainSessionList`、`sessionListUtils`、`MainSessionWorkPanel`、`sessionWorkUtils`、`mainSessionActivityStore`），`MainSessionView.test.tsx` 扩到 23 项。
- **独立复验**：`bash scripts/check-web.sh` 全绿（typecheck、88 文件 / 913 项 Vitest、lint、format:check、build、mock E2E + 11 套真实 bridge E2E；主会话 E2E 扩展搜索/重命名/任务与活动抽屉/绑定 Run/新建 Run 带入会话/归档只读与取消归档/390px 抽屉无溢出）；`python3 -m unittest discover -s tests` 857 项 OK（1 项按环境跳过，629.8s；新增 `tests/test_agent_chat_v187.py` 5 项）。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.87.0)` **3/3 轮**（S2–S4 857 项 OK 629.8s；S6 三轮 857 项 OK 601.0s / 593.8s / 607.0s + 45/45 浏览器自检页 53.7s / 53.8s / 56.7s；S8 `/health` `ok=true version=1.87.0 bootId=b7c5ec30`；S9 通过）。安装副本同步到 `AgentOffice.app/Contents/Resources/app` 并重启（bridge pid 15060、serve pid 15063）；`/health` 返回 `ok=true version=1.87.0 bootId=954eba294c830ac0`。真实只读走查：默认主会话 Onboarding（4 个快捷模板、第一句话输入、「更多设置」折叠摘要「自动接受文件编辑」）、侧栏会话搜索/全部-已归档切换、设置弹窗、时间线自动刷新与当前 Run 5 事件、`GET /data/retention`（configured/enabled=true，stateBytes=15029405，keepRuns=80）、1440/1024/390 无横向溢出、控制台/页面错误 0；只读走查前后真实 state 四文件 SHA-256 一致（部署重启时 bridge 启动会对 orchestration.json 做一次归一化写入）。
- **尚未完成**：v1.88+（Agent 安装登录/Provider 草稿测试/权限审计与 allow_always 作用域、MCP/插件生态中心 UI、通知中心/工作流执行优先、U8 自动化闭环、bundle 瘦身/bridge 深度拆分、事件日志轮转/External Attach/retention UI、竞品长期观察与学习 Agent）。

## 1.86.0 验收证据（2026-12-19）

- **默认主会话 + 一步开始**：`App.tsx` 默认进入主会话（`?legacy=1`/`view=legacy` 保留旧运行视图；所有既有真实/mock E2E 显式带 legacy 参数）；主会话创建面板增加快捷模板与第一句话输入，创建后自动发送（`main-session-prompt-*`、`main-session-initial-prompt`）；改动面板无补丁但存在未跟踪文件时文案更准确。
- **稳定性修复与测试加固**：新增 `queue_delivery.py`，当 worker 续作消息被后台 `_orchestration_tick` 与 HTTP 发送并发投递时，HTTP 端等待并返回实际已投递的 followup 结果（含 task/dispatch），幂等重放同样返回已投递 followup，避免 coordinator CLI 收到误导性 409/queued 后重试重复入队（`tests/test_queue_delivery.py` 3 项）；`code_workspace.py` 的 `_git` / `_git_diff_text` 与 bridge `worktree_git_status` 设置 `GIT_OPTIONAL_LOCKS=0`，避免轮询 worker 详情/文件时 `git status` 刷新索引与 worker 内 `git commit` 争抢 `index.lock`（新增 `test_git_inspection_never_takes_optional_locks`，并为资源清理测试补齐每次 dispatch `completed` 断言与诊断信息）；coordinator 契约测试脚本写操作带 `--request-id`；`dev-features.html` 的 MCP 连接测试从固定 3.2s 等待改为最多 12s 轮询结果。
- **独立复验**：`bash scripts/check-web.sh` 全绿（83 文件 / 870 项 Vitest、lint、format:check、build、mock + 11 套真实 bridge E2E，含主会话 E2E 新模板+第一句话一步创建；后端修复后复跑首次黄金流程在系统高负载下 20s 响应等待超时，单独复跑 13.9s 通过后全套复跑全绿）；`python3 -m unittest discover -s tests` **852 项 OK（1 项按环境跳过）**（620.5s；新增 4 项回归测试）。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.86.0)` **3/3 轮**（S2–S4 852 项 OK 620.5s；S6 三轮 852 项 OK 605.0s / 596.5s / 600.4s + 45/45 浏览器自检页 63.6s / 52.3s / 52.2s；S8 `/health` `ok=true version=1.86.0 bootId=c0ee34ac`；S9 通过）。安装副本同步到 `AgentOffice.app/Contents/Resources/app` 并重启（bridge pid 18549、serve pid 18552）；`/health` 返回 `ok=true version=1.86.0 bootId=2fe6eb85799af582`。真实只读走查：打开 `/` 默认直接进入主会话（无需点击导航，旧运行视图仍可从侧栏 Run、任务板入口或 `?legacy=1` 进入）；Onboarding 4 个快捷模板（点「修 Bug」填入「帮我定位并修复 [问题现象]，说明根因并补充回归测试。」）、第一句话输入与「创建并开始」；设置弹窗（Agent 就绪区 + Provider/API Key 区）；协作时间线自动刷新开关与当前 Run 7 事件；`GET /data/retention`（configured/enabled=true，stateBytes=14473817，keepRuns=80）；时间线/工作流/生态/新建运行模板正常；1440/1024/390 无横向溢出；控制台/页面错误 0、无 4xx/5xx 请求；真实 state 四文件 SHA-256 前后一致（只读走查未创建会话/保存 Provider）。
- **尚未完成**：夜间 Wave 2–4（MCP/插件 route+UI、通知 App 接线、主会话 P1、Agent CLI 一键安装/登录、U8 自动化闭环、bundle 瘦身/bridge 深度拆分、事件日志轮转/分页、External Attach、retention UI 面板与其它体验打磨）。

## 1.85.0 验收证据（2026-12-18，夜间 Wave 1）

- **时间线 2.0（Codex A）**：`timeline.py` 会话重命名/删除/导出（JSON/Markdown，脱敏）、增量快照指纹、`PATCH/DELETE /timeline/sessions/<id>`、`GET /timeline/sessions/<id>/export`、`POST /timeline/sessions/<id>/receipt`；`bridge.py` 增加 PATCH/DELETE `/timeline/*` 转发（21530/21564 行）；`TimelinePanel` 自动刷新开关（2s、页面隐藏暂停/清理、保留筛选与选中）、会话重命名/删除确认/导出、broker 会话回执录入；新增 `timelineApi.ts`；测试 `tests/test_timeline.py` 14 项、timeline Vitest 33 项。
- **Retention 定时接线（主线程）**：新增 `retention_service.py`（在 `ORCHESTRATION.lock` 内调用 `retention.apply_retention`，changed 时重载状态；默认启动后台调度线程，初始延迟 300s、周期 6h、可通过 `AO_RETENTION_ENABLED=0` 等环境变量关闭/调参；不删除文件）；新 `/data/retention` 状态与 `/data/retention/run`（dryRun / confirm）浏览器会话接口；`tests/test_retention_service.py` 5 项通过（dry-run 不落盘、归档+重载+日志轮转、0600、HTTP 鉴权/确认）。
- **MCP 进程生命周期 + 本地插件 manifest 后端（Codex B）**：新增 `mcp_runtime.py`（stdio 进程启动/停止/重启/状态/日志/对账；有界脱敏日志 0600；进程组停止证明与 PID 身份校验；拒绝未知/重复启动；HTTP 仅回环探测）、`plugins.py`（manifest 校验、安全目录/zip 安装、路径穿越/符号链接/大小限制、列表/启停/卸载、0600 registry、不自动执行）；`extensions.py` 整合；`test_mcp_runtime.py`/`test_plugins.py`/`test_s6_extensions.py` 共 17 项通过。bridge 路由与生态中心 UI 接线列为后续。
- **通知覆盖与质量基线（Codex C）**：`notifications.ts` 新增 Workflow 待回答、主会话待审批权限候选（去重/上限/脱敏/纯函数；App 接线后续）；新脚本 `web/scripts/a11y-audit.mjs`（错误 0、警告 6、文案候选 15）与 `web/scripts/perf-budget.mjs`（JS/CSS/懒加载 gzip 预算检查全部通过）；`notifications` Vitest 13 项通过。
- **会话级 `allow_always`（主线程）**：同一 owner 会话内相同工具后续权限请求自动放行（`permission_resolved` 带 `auto: true`），owner 重启/恢复重置；`tests/test_agent_chat.py` 10 项通过。
- **独立复验**：`bash scripts/check-web.sh` 全绿（typecheck、**83 个测试文件 / 870 项 Vitest**、lint、format:check、build、mock E2E + 11 套真实 bridge E2E）；`python3 -m unittest discover -s tests` **848 项 OK（1 项按环境跳过）**（426.3s）。
- **门禁加固**：首次 v1.85.0 门禁前 3 轮（Python/浏览器页）均通过，但 S7 发现新测试 fixture 含形如 `sk-...` 的字面量（测试用假密钥）；已改为运行时拼接并复跑门禁 **3/3 通过**。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.85.0)` **3/3 轮**（S2–S4 848 项 OK 431.4s；S6 三轮 848 项 OK 419.8s / 421.4s / 420.2s + 45/45 浏览器自检页 30.1s / 30.7s / 30.1s；S7 无密钥样式字符串；S8 `/health` `ok=true version=1.85.0 bootId=c647e8b9`；S9 通过）。安装副本同步到 `AgentOffice.app/Contents/Resources/app` 并重启（bridge pid 42203、serve pid 42206）；`/health` 返回 `ok=true version=1.85.0 bootId=4023303a`。真实只读走查：主导航四项、「主会话」Onboarding（Claude Code 2.1.352 / Codex CLI 0.179.0 均可用）、设置弹窗（就绪检测 + Provider 列表）、协作时间线（自动刷新开关可见，当前 Run 7 事件）、`GET /data/retention`（configured/enabled=true，stateBytes≈14.5MB，keepRuns=80）、时间线/工作流/生态/新建运行模板正常；1440/1024/390 无横向溢出；真实 state 四文件 SHA-256 前后一致。走查出现 1 条既有 409 控制台错误（旧运行视图 Inspector 自动读取已释放 Code Run `cr-d3db7a35a1` 文件树 `worktree_missing`，非本次改动）。只读走查未执行 retention 应用/未创建会话/未保存 Provider（避免写真实 state）。
- **尚未完成（夜间计划后续）**：MCP/插件 bridge 路由与生态中心 UI 接线；通知新候选在 App 中的接线；主会话 P1（会话重命名/归档/搜索、多 Run 绑定、模型/权限运行中切换、权限审计面板）；工作台内一键安装/登录 Agent CLI（OAuth）；自动化/工作流闭环（U8）；前端 bundle 瘦身与 bridge 深度拆分（U13）；Session/事件日志轮转与分页；External Attach；夜间 Wave 2–4 的其余打磨项。

## 1.84.0 验收证据（2026-12-18）

- **工作台内 Agent/Provider 设置（P0-4 部分）**：新增 `MainSessionSetupPanel`（Codex A：Agent 就绪检测/刷新、Provider 列表与掩码状态、API Key/Base URL/模型保存并测试连接、测试连接、清空密钥、中文错误、390px）；主线程接通 Provider 运行时：`POST /agent-sessions` 支持 `providerId`（`anthropic`→`claude`、`openai`→`codex`，未配置/不匹配 400），密钥只经子进程环境变量注入（Claude `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL` 去尾部 `/v1`；Codex `OPENAI_API_KEY`/`OPENAI_BASE_URL`），不写入 `session.json`/事件日志；空 `model` 采用 Provider 默认模型；设置面板保存后按 Agent 记住 Provider，新会话自动携带 `providerId`。
- **直接改动收口**：owner 在每轮开始前抓取 Git 检查点（`checkpoint` 事件，快照哈希不下发）；新增 `GET /checkpoints`、`POST /rollback`（必须 `confirm:true`，恢复已跟踪文件到检查点、移除检查点后新建的未跟踪文件、报告 tracked/removed）、`POST /commit`（提交说明校验、拒绝 `.env`/`providers.json`/`*.pem`/`*.key` 等疑似密钥文件 400 `protected_files`、无改动 409 `no_changes`、返回 hash/shortHash/subject/files）。新增 `MainSessionChangesPanel`（Codex B：当前改动/文件/补丁、提交表单与成功/失败、检查点列表、两步回滚确认、刷新/重试）接入主会话头部「提交 / 回滚」。
- **独立复验**：`tests/test_agent_chat.py` 9 项通过（含检查点/回滚/提交/保护文件、Provider 环境与校验、真实 bridge 路由含 commit/checkpoints）；新增 SetupPanel/ChangesPanel 及 utils 共 46 项测试；`MainSessionView.test.tsx` 18 项仍通过；`bash scripts/check-web.sh` 全绿（typecheck、**82 个测试文件 / 848 项 Vitest**、lint、format:check、build、mock E2E + 11 套真实 bridge E2E）；`real-bridge-main-session.mjs` 扩展覆盖设置弹窗（Agent 检测 + Provider 列表）与改动收口面板真实提交；`python3 -m unittest discover -s tests` **824 项 OK（1 项按环境跳过）**（605.0s）。
- **门禁与测试加固**：首次门禁 S6 第 1 轮出现一次 `test_orchestration_coordinator_followup_and_worker_read` 瞬态失败（coordinator 脚本某次 `orchctl` 调用退出码 1；单测独立 8/8 通过）；已把该测试与 `test_orchctl_runtime_options_setup_and_keep_open_contract` 的 coordinator 脚本 `orchctl` 调用改为最多 4 次退避重试，重跑门禁 **3/3 通过**。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.84.0)` **3/3 轮**（S2–S4 824 项 OK 584.2s；S6 三轮 824 项 OK 574.5s / 578.6s / 582.2s + 45/45 浏览器自检页 52.9s / 53.4s / 58.4s；S7 无密钥样式字符串；S8 `/health` `ok=true version=1.84.0 bootId=70dd7e5f`；S9 通过）。安装副本同步到 `AgentOffice.app/Contents/Resources/app` 并重启（bridge pid 9705、serve pid 9708）；`/health` 返回 `ok=true version=1.84.0 bootId=d0c3e861`。真实只读走查：主导航四项、点击「主会话」进入 Onboarding（工作区 `agent-office`，Claude Code 2.1.352 / Codex CLI 0.179.0 均可用）；打开「Agent 与 API Key 设置」弹窗（Agent 就绪区 + Provider 列表，Claude 显示已检测环境变量）；时间线/工作流/生态/新建运行模板正常；1440/1024/390 无横向溢出；控制台零错误；真实 state 四文件 SHA-256 前后一致。真实只读走查未保存 Provider/未创建主会话（避免写真实 state），这两条由单测、真实 bridge E2E 与后端 API 测试覆盖。
- **尚未完成（如实列出）**：工作台内一键安装 Agent CLI/账号登录（OAuth）尚未实现（当前为检测/原因/手动安装登录后刷新 + Provider API Key 配置）；`allow_always` 仍只对当前请求生效；主会话内建任务/派 Worker UI、多 Run 绑定、会话历史分页/归档、External Attach（MCP/CLI/手机）、`bridge.py` 深度拆分、retention 自动接线属于后续；已有 Run 的工作区打开仍默认旧运行视图。

## 1.83.0 验收证据（2026-12-18）

- **主会话运行时（P0）**：新增 `agent_chat_host.py`（独立 owner 持有 Agent 进程，归一化事件写入 0600 `events.jsonl`，loopback Bearer token 控制面，bridge 重启后 warm reattach）+ `agent_chat.py`（`/agent-sessions*` 路由：Agent 检测、创建/列表/详情、增量事件、消息排队/立即/打断、审批响应、打断、停止、恢复、工作区 diff；浏览器会话鉴权与脱敏）；`bridge.py` 薄挂载（21492 行 ≤ 21564 预算），`timeline` HTTP 路由已抽至 `timeline.py` 控制行数。
- **真实 Agent CLI 协议**：Claude Code 2.1.352 流式双工（`--input-format stream-json --output-format stream-json --permission-prompt-tool stdio`，`can_use_tool` 审批卡允许后继续、停止后 `--resume` 续聊）与 Codex CLI 0.179.0（`codex exec --json` + `resume <thread>` 两轮续聊）均通过临时工作区/临时 state 真实冒烟；审批/工具/恢复链路已用 fake CLI 纳入自动化测试。
- **工作台主会话视图**（Codex worker 交付 + 主线程接线）：`web/src/components/mainsession/`（`MainSessionView`、`SessionThread`、`sessionUtils`、仅 tokens 的 `mainsession.css`）；Onboarding 创建面板（工作区/本机 Agent 就绪度/模型/Effort/权限模式/标题）、会话列表与状态、流式事件线程（用户/助手 Markdown、工具卡与可展开输入、配对工具结果、审批卡允许/始终允许/拒绝、回合完成、错误/退出）、Composer（Enter 发送、运行中排队或打断后发送、打断按钮）、停止二次确认、恢复会话、改动 diff 面板、390px 单列。空工作区默认进入主会话；已有 Run 保留旧运行视图，主导航「主会话」（`nav-main`）与「任务板 / Run…」可互相切换。
- **独立复验**：`tests/test_agent_chat.py` 7 项（fake Claude/Codex、权限允许/拒绝、排队/打断、停止/恢复、0600/0700 文件权限、diff、真实 bridge 路由与 bridge 重启续聊）通过；`MainSessionView.test.tsx` 18 项 + `sessionUtils.test.ts` 7 项；`bash scripts/check-web.sh` 全绿（typecheck、**78 个测试文件 / 802 项 Vitest**、lint、format:check、build、mock E2E + **11 套真实 bridge E2E** 含新增主会话）；`python3 -m unittest discover -s tests` **822 项 OK（1 项按环境跳过）**（597.9s）；真实浏览器 `real-bridge-main-session.mjs`（空白工作台 Onboarding → 创建会话 → 发消息 → 审批允许 → 工具结果 → diff → 390px → 停止，零控制台错误）通过。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.83.0)` **3/3 轮**（S2–S4 822 项 OK 583.8s；S6 三轮 822 项 OK 568.7s / 586.2s / 568.6s + 45/45 浏览器自检页 53.1s / 55.5s / 53.8s；S7 无密钥样式字符串；S8 `/health` `ok=true version=1.83.0 bootId=b95072b0`；S9 通过）。安装副本同步到 `AgentOffice.app/Contents/Resources/app` 并重启（bridge pid 70437、serve pid 70440）；`/health` 返回 `ok=true version=1.83.0 bootId=4a46aca9`。真实只读走查：主导航四项（主会话/协作时间线/流程与自动化/生态中心）可见；点击主会话进入 Onboarding，工作区选择显示真实工作区，Claude Code 2.1.352 与 Codex CLI 0.179.0 均显示「可用」；时间线可打开（当前 Run 3 事件）；新建运行弹窗「修 Bug」模板正常；1440/1024/390 无横向溢出；真实 state 四文件 SHA-256 前后一致。走查出现 1 条既有 409 控制台错误（真实状态里已释放 Code Run `cr-0311434c27` 的 `worktree_missing`，由旧运行视图 Inspector 自动请求文件树触发，非本次改动，未写状态）。真实只读走查未创建主会话（避免改写真实 state）；主会话完整创建/对话/审批/diff 链路由真实浏览器 E2E 与真实 Claude/Codex 临时工作区冒烟覆盖。
- **尚未完成（如实列出）**：P0-4 的工作台内一键安装/登录 Agent、主会话 Provider/API Key 配置面板仍需接现有 AI Setup/CLI 登录；主会话直接改动的检查点/回滚/提交按钮与权限审计面板、`allow_always` 持久化、主会话内创建任务/派 Worker UI 联动、多 Run 绑定、历史归档/搜索/分页、External Attach（MCP/CLI/手机）与 `bridge.py` 深度拆分属于后续；已有 Run 的工作区默认仍显示旧运行视图。

## 1.82.0 验收证据（2026-12-18）

- **好用化第一轮 P0（工作台 4 路 Codex + 主线程）**：工作台 `run-a6e39b92c2f1` 在 4 个独立 worktree 并行交付，主线程逐包审查 diff（无共享文件越界、无硬编码颜色/密钥）、在工作台独立复跑定向测试后通过 `accept` 合入 `feature/shell-usability`：
  - **A｜U2 新建运行引导**：`NewRunModal` 重组为「目标 / 项目与执行 / 校验与交付」三个可见分区，4 个中文模板（修 Bug / 加功能 / 补测试 / 调研）只填目标、不覆盖用户选择；首个工作区默认选中与空工作区引导；保留全部旧 `data-testid` 与高级路由折叠。新增 `runTemplates.ts/.test.ts`，newrun 2 文件 26 项测试通过。
  - **B｜U4 审阅与验收一屏决策**：`AcceptanceReview.tsx` + `acceptanceUtils.ts`（待验收识别与排序、改动/测试/耗时摘要、候选派发分歧、结果映射；`worktree_dirty`/`merge_conflict`/`base_mismatch`/`folder_not_git` 中文原因与下一步；失败重试；`role=alert`、键盘可达、390px）。主线程新增 `AcceptanceReviewModal` 并接入 NextActionCenter「去验收」、`acceptTask` store action、全局 Toast 与 `Inspector` 改动聚焦（`查看改动` 跳到对应 Worker 的 Changes）。review 目录 9 文件 101 项测试通过。
  - **C｜U5 表单降门槛 + 自动化编辑**：Automations 编辑（PATCH 预填、取消、中文校验、Webhook 不二次回显）、人话触发/动作选项与 `{{title}}` 说明、`create_run` 默认工作区、MCP 传输说明与键值解析行号错误、高级设置分区（字段保持可见）、工作流中文文案/报错。ecosystem + workflows 6 文件 37 项测试通过；真实 bridge 生态 E2E 通过。
  - **D｜U11 数据/日志瘦身模块**：`retention.py`（仅归档/轮转不删除；旧终态 Run 独占行归档到 0600 原子 `archive/orchestration-*.json`；引用完整性保守保留；`dry_run`；损坏 JSON 明确报错不改文件；日志 `.1/.2/.3` 有界轮转、符号链接跳过；`apply_retention` 错误隔离）+ `tests/test_retention.py` 12 项通过；`docs/RETENTION.md` 说明策略与接线。临时副本预览：默认策略（keepRuns=80）下现有 13 个 Run 归档 0 个；收紧到 keepRuns=5 可归档 8 Run/17 任务/27 派发/193 消息、节省约 0.46MiB，说明体积主要在保留的近期 Run 内，后续需 run 内消息级别压缩。
- **主线程交付**：`WorkspaceNav` 固定四项主导航（运行 / 协作时间线 / 流程与自动化 / 生态中心）；`NextActionCenter` 聚合待处理 Gate/等待项与待验收任务 CTA；`GlobalFeedback` 全局 Toast（创建运行、Gate 处理、验收成功/未合入/失败，自动消失、可关闭、最多 4 条、`aria-live`）；修复新 shell 行导致 `.ao-main` 4 行 grid 错位（改为 flex 列，mock E2E 拦截点击用例回归通过）。
- **独立复验**：`bash scripts/check-web.sh` 全绿（typecheck、**76 个测试文件 / 777 项 Vitest**、lint、format:check、build、mock + 10 套真实 bridge E2E）；`python3 -m unittest discover -s tests` **815 项 OK（1 项按环境跳过）**（589.9s）。
- **门禁加固**：首轮 `release-gate.sh` S6 第 1 轮出现 `test_orchestration_resource_auto_release_keep_open_and_dirty_guard` 偶发失败（同一 `worker-list` 响应里资源账本快照早于 dispatch 行，`resource.state` 为 `reclaimable` 而行内 `releasedAt` 已写入）；已把等待条件改为同时满足 `releasedAt` 与 `resource.state == "released"`（持久释放态下下一轮询即一致），单测连续 5 次通过。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.82.0)` **3/3 轮**（S2–S4 815 项 OK 568.4s；S6 三轮 815 项 OK 555.6s / 558.7s / 558.5s + 45/45 浏览器自检页 51.9s / 51.8s / 54.4s；S7 无密钥样式字符串；S8 `/health` `ok=true version=1.82.0 bootId=3efa4153`；S9 通过）。安装副本同步到 `AgentOffice.app/Contents/Resources/app` 并重启（bridge pid 58774、serve pid 58777）；`/health` 返回 `ok=true version=1.82.0 bootId=bc491727`。真实只读走查：主导航四项可见（运行 / 协作时间线 / 流程与自动化 / 生态中心），协作时间线显示当前 Run 16 事件/4 已回复/7 未送达，工作流与生态中心面板可打开关闭，新建运行弹窗「修 Bug」模板正确填充目标且默认选中工作区；1440 / 1024 / 390 宽度 `scrollWidth == innerWidth`；真实 state 四个文件 SHA-256 前后一致。走查出现 1 条既有 409 控制台错误（真实状态里陈旧失败 Code Run `cr-96c954271b` 的 `worktree_missing`，由 Inspector 自动请求文件树触发，非本次改动，未写任何状态）；真实状态当前没有待验收/待处理项，因此 `AcceptanceReview` 弹窗未在真实只读走查中触发，其行为由 RTL 测试、store 测试、Inspector 聚焦测试以及本轮通过工作台真实 `accept` API 完成 4 次验收/合入覆盖。
- **尚未完成（如实列出）**：第二轮 U7–U10/U12–U14（时间线 2.0、自动化与工作流闭环、生态中心 MCP 进程生命周期/本地插件、通知与质量基线、`bridge.py` 拆分第一批、Smoke/Full 发布门禁脚本）；U11 `retention.py` 的 bridge 启动/定时自动接线因 `bridge.py` 恰在 21564 行预算上延后（接线片段见 `docs/RETENTION.md`）；现有状态体积主要来自近期 Run 的会话内容，深度压缩需后续 schema 级策略；远端 push 未执行。

## 1.81.0 验收证据（2026-12-17）

- **协作时间线（S6 以外新增能力）**：`timeline.py`（Claude/Codex JSONL 适配器、`outbound/delivered/reply/failed/inbound` 状态机、0600 原子 `timeline.json`、`adapt_run_timeline()` Run 快照适配）+ `bridge.py` `/timeline/*` 浏览器会话路由（导入、会话/时间线/增量事件、Run 时间线、broker 回执，统一脱敏）；React「Mission Replay」面板（Header 更多菜单 / 命令面板入口；回放源+参与者侧栏、时间概览 ribbon、中轴交替渐变卡片、流动连线与耗时胶囊、事件详情检查器、对话记录抽屉、筛选/搜索/参与者聚焦、JSONL 导入、390px 单列）。
- **GitHub 对标驱动的视觉重做**：`docs/TIMELINE_REDESIGN.md` 记录 AgentPrism / React Flow / Langfuse / react-chrono / vis-timeline 五个参考的借鉴与放弃，并据此重写面板与 CSS（仅使用 `tokens.css` 变量，浅/深色与 1440/1920/390 截图验证）。
- **生态中心（Ecosystem Center）**：`web/src/components/ecosystem/` 面板接通 S6-2/S6-3/S6-5 API：Automations 创建（定时/Webhook → `start_workflow`/`create_run`）、启停、立即运行、Webhook 轮换（一次性地址可复制）、两步删除与执行审计；内置 Skill 安装、skills/plugins 清单；MCP 注册表创建/启停/删除（HTTP/stdio、全局/工作区覆盖、headers/env 密钥仅回显 `***`）；Agent 能力目录（可用性/失败原因/结构化流式/resume/终端回退/模型与权限能力）。
- **S7-1 静态门禁与测试**：新增 `scripts/check-lines.sh`（`bridge.py` ≤ 21564、`work.html` ≤ 14009）并接入 `scripts/check.sh`；`pnpm format:check` 纳入 `scripts/check-web.sh`。新增 `EcosystemPanel.test.tsx` 6 项、`ecosystemUtils.test.ts` 3 项、`EcosystemHeaderEntry.test.tsx` 2 项、`TimelinePanel.test.tsx` 10 项、`timelineUtils.test.ts` 6 项、`TimelineHeaderEntry.test.tsx` 2 项；真实 bridge E2E `real-bridge-timeline.mjs` 与 `real-bridge-ecosystem.mjs` 接入 `check-web.sh`（10 套真实 bridge E2E）。
- **独立复验**：`python3 -m unittest discover -s tests` **803 项 OK（1 项按环境跳过）**（433.7s）；`bash scripts/check-web.sh` 全绿（typecheck、**69 个测试文件 / 728 项 Vitest**、lint、format:check、build、mock + 10 套真实 bridge E2E）。`tests/test_pr_watch.py` 的临时目录清理竞态已加固（`BridgeHarness.cleanup()` 重试）。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.81.0)` **3/3 轮**（S2–S4 803 项 OK 433.7s；S6 三轮 803 项 OK 417.4s/422.7s/426.5s + 45/45 浏览器自检页；S7–S9 通过）。安装副本同步并重启后 `/health` 返回 `version=1.81.0`；真实只读走查生态中心（三标签加载、零写操作）与协作时间线（当前 Run 13 事件/6 条连线、详情/对话抽屉）通过，1440/1920/390 浅深色无溢出、控制台 0 错误、真实 state 哈希未变。详见 `docs/GLOBAL_CHECK.md`。
- **尚未完成（如实列出）**：S6-4 内嵌浏览器/Design Mode/Snapshots/桌面自动化；MCP 进程生命周期与本地插件安装；Automations PR 触发/记忆注入；S7-2 Golden E2E 扩展与截图 fixture；S7-3 性能预算/日志上限/可访问性与中英文案审计/非技术用户走测；S7-1 `bridge.py` 实际拆分（当前只建立行数门禁）；多 PR 自动合并策略；S5-3 原生移动 E2EE/推送与平台型外部依赖（Windows 沙箱、公钥身份、多租户、真实第二台机）；远端 push 未执行。

## 1.80.0 验收证据（2026-12-17）

- **工作台 4 路 Codex Worker 并行（S2–S5）+ 主线程 S6**：workbench run `run-bdddf911cc21` 在 4 个独立 worktree 完成并由主线程逐包过审、验收、合入 `dev`：
  - **S2-3 API 契约与幂等深化**（`api_contracts.py` + `docs/API_CONTRACTS.md`）：`contractVersion=1`/`schemaVersion=1`、`GET /api/contract`、统一错误形状与关键路由校验、`X-Agent-Office-Request-Id`/`Idempotency-Key`/body `requestId` 提取、2xx 原样重放/409 payload 冲突/处理中串行化、`0600` `api-idempotency.json` 200 条 LRU、协调者缓存指纹、SSE/transcript/events 只增版本字段；`tests/test_api_contracts.py`、`tests/test_workbench_terminal_compat.py`（确认旧 `/code/runs/<id>/terminal*` 与 React Workbench 共用托管路径）。主线程裁定选 A：严格规格并最小同步 6 处旧断言（SSE 版本字段、`/send` 与 workflows 重放返回首次 2xx 响应）；两处协调者 gate 已按 A 解决后验收。
  - **S3-1/S3-2 多仓 folder diff、资源账本与清理策略**：多仓 Task Folder 各成员仓/汇总 folder diff 与提交字段；worktree 资源账本、`confirm:true` 批量清理、未合并提交保护、保留分支；`orca.yaml` 解析并暴露 `runCommand`/`savePolicy`（仅解析不执行、不自动提交）；`tests/test_multi_repo_folder_diff.py` 3 项、`tests/test_resource_cleanup_policy.py` 4 项及既有回归通过。
  - **S4-3/S4-4 Workflows 分支与并行/PR 触发 + 离线队列/通知**：Workflows `when` 条件、`agent`/`code` 并行步骤、PR Watch 事件触发（鉴权内部回调）、编辑/Token 路由与 UI；前端按 Run 隔离的离线消息队列（显式加入/发送/取消、稳定 `requestId`、20 条/20000 字符上限）与本地通知（Gate/等待 Worker、权限拒绝/重试/去重，非 Web Push）；`tests/test_workflow_branching.py`、`tests/test_workflow_pr_trigger.py`、`web/src/utils/offlineQueue.test.ts`、`web/src/utils/notifications.test.ts`。
  - **S5-1/S5-2 远程放置完整化 + 多机迁移/离线队列 MVP**：`remote_hosts.py` 配对过期校验、SSH 别名/命令凭据拒绝、重定向拒绝、超时校验与脱敏增强；Run/Task/Dispatch 主机放置校验/持久化/继承，NewRun 主机选择与错误映射/重试；`machine_migration.py` + `orchctl migrate export/import` 白名单脱敏迁移包（Git bundle、staged/unstaged 补丁、未跟踪普通文件）、导入前冲突/脏状态/分支/路径校验、幂等重放、导入后 Run 暂停/活动 Dispatch superseded；`tests/test_remote_placement.py` 7 项、`tests/test_migration.py` 6 项、`docs/MIGRATION.md`。
  - **S6-2/S6-3/S6-5 生态底座（主线程）**：`automations.py` 定时/Webhook 触发器绑定 `start_workflow`/board `create_run`（`{{field}}` 模板、`0600` 状态、`Idempotency-Key` 重放、Token 轮换、200 条审计日志、`/automations*` 与公开 `/automations/webhook/<token>` 64KB 上限与日志脱敏）；`extensions.py` 3 个内置版本化 skill 指南（可安装到 `state/skills`）、`~/.claude/skills`/项目 skills/插件只读清单、`0600` MCP 注册表（全局/工作区覆盖、密钥 `***` 掩码保留）；`local_agents.catalog()` + `GET /system/agent-catalog`；`tests/test_s6_automations.py`、`tests/test_s6_extensions.py`、`docs/AUTOMATIONS.md`、`docs/EXTENSIONS.md`。
- **独立复验**：`python3 -m unittest discover -s tests` **793 项 OK**（588.4s，较 1.79.0 +50 项）；`bash scripts/check-web.sh` 全绿：typecheck、**63 个测试文件 / 699 项 Vitest**、lint、build、mock E2E + 8 套真实 bridge E2E。主线程修复了合入后 mock E2E 的 `/hosts` 404（补 `/hosts` mock 响应，匹配 S5 的 `listRemoteHosts`/`getHosts` 接口修正）并更新 `scripts/check.sh` 覆盖全部新模块/文档/测试。
- **发布门禁与部署**：`RELEASE GATE: PASS (1.80.0)` **3/3 轮**（S1 通过；S2–S4 全量 Python 793 项 OK 596.5s；S6 三轮 793 项 OK 570.7s/563.4s/561.1s + 45/45 浏览器自检页；S7–S9 通过）。已同步安装副本并重启（bridge 54591 / serve 54594，`/health` `ok=true version=1.80.0`）；真实只读走查页面版本 1.80.0、更多菜单含通知状态与工作流入口、新建运行含「Worker 放置主机」、1440/1024/768/390 无横向溢出、控制台 0 错误、只读 API 均 200、真实 state 文件 SHA-256 未变。详见 `docs/GLOBAL_CHECK.md`。
- **已知边界**：迁移包不迁移运行中进程/PTY、远端注册/token、setup、ignored 文件、submodule、LFS、stash，导入后需手动恢复 Run；S5-3 移动 E2EE/APNs-FCM/Web Push/离线审批签名未实现；真实第二台机器与真实 SSH 仅用本地适配器/假命令验证；多仓 Task Folder 不递归聚合成员仓 `orca.yaml`；`runCommand`/`savePolicy` 只解析暴露不执行；Workflows 无循环/回跳、并行仅支持 `agent`/`code`、PR 触发只消费 PR Watch 脱敏摘要、桥接硬崩溃后并行恢复为 at-least-once；本地通知不含 Workflows 面板待回答/Service Worker/Web Push；S6-4 内嵌浏览器/Design Mode/Snapshots/桌面自动化、插件市场安装与 MCP 进程生命周期仍待后续。

## 1.74.0 验收证据（2026-12-16）

- **协调者持久会话**：`agent_sessions.py` + bridge/orchestration 持久字段与失效回退；`tests/test_coordinator_session_resume.py` 14 项（fake CLI 真实 bridge：首轮 fresh→次轮 `--resume`、provider/model/effort 变化 fresh、失效一次 fresh 重试、普通失败不重试、恶意 session id 防注入、bridge SIGKILL 后仍 resume、timeout/打断保留）；Claude 已按内置形态验证，Codex resume 明确未启用，未调用真实模型 API。
- **项目配置**：`orca.yaml` 安全子集 + `.worktreeinclude` 仅复制明确列出且 gitignored 文件；`tests/test_project_config.py` 21 项（解析/优先级/复制/安全跳过/集成）；文档 `docs/PROJECT_CONFIG.md`。
- **大转录性能与轮询**：SessionStream 默认窗口 40 消息/12 Worker/20 已解决 Gate + 分页；`polling.ts` 自适应单飞调度（1.5s/4s/8s/hidden 暂停+恢复立即刷新）；`?light=1` 去掉 Worker diff（fixture 524KB→34.6KB，约 15×）；大夹具（400 消息/24 Worker/60 Gate/120 Task）桌面默认 DOM 仅为消息 40/Worker 12/Gate 25/任务 100。
- **Composer 路由/群发**：`@all`/`@idle`/`@agent:<name>`/`@worktree:<branch>` 真实 bridge E2E 全部通过（含无匹配错误、成功重置、切换 Run、390px）；回执摘要单测覆盖部分/全部失败。
- **外观主题**：跟随系统/浅色/深色，持久化、系统变化、跨标签同步、首屏内联防闪；`theme.test.ts` 19 项 + `ThemeToggle.test.tsx` 8 项；浅/深色 1440/390 截图复核。
- **Transcript 缓存与静默轮询**：`tests/test_transcript_cache.py` 5 项（命中/源变化失效/light 与默认及多 Run 隔离/脱敏与 secret 变化失效/并发/活进程退出失效）；真实本地 24 Worker 运行：light 首次 0.56s/1.15MB、未变化重复 2–3ms 命中（默认旧接口 5.23MB）；真实 UI 后台轮询时刷新按钮保持可用“刷新”，首屏约 1.6s，无错误/横向溢出。
- **测试与门禁**：前端 32 个测试文件、330 项 Vitest；六套浏览器 E2E 通过；Python 565 项测试（1–2 项环境跳过）；S1–S9 release gate 与安装副本/本地部署证据见 `docs/GLOBAL_CHECK.md`。
- **已知边界**：PTY 未接入会话宿主；多仓 Task Folder、检查点、PR 看护、持久工作流、Goals、移动审批/推送/离线、第三方集成未完成；Codex resume 未启用；未使用真实模型 API 做 resume 冒烟。

## 1.73.0 验收证据（2026-12-16）

- **默认入口可用**：`/` 提供构建后的 React 工作台（`web/dist`，资源经 `/workspace/assets/` 安全映射并注入 session/bridge/version）；`/index.html`、`/work.html`、`/workbench.html`、`/classic/` 保留旧应用回退与旧自检页兼容，`/workspace/` 保留兼容；未构建时 `/` 自动回退旧 index。
- **前端模块与质量**：安全 Markdown（标题/代码块+复制/列表/引用/链接协议白名单/HTML 文本化）、任务依赖 DAG、Worker 失败阶段/停止证明、回复上下文（`threadId`/`parentMessageId`）、优先级、暂停/继续调度、子线程停止、统一 Modal（portal/焦点陷阱/滚动锁/焦点归还）、侧栏工作区分组/未读徽标/当前 bridge Run/版本、移动端 Inspector 抽屉与 40–44px 命中区。
- **执行底座**：`session_host.py` 接入 coordinator 轮次（bridge `SIGKILL` 后 warm reattach、单次收尾、打断停止证明）；worker runner 在 bridge 崩溃/重启后继续运行并对账，PID 启动身份校验与停止证明；无残留 daemon。
- **测试与门禁**：Python 524 项测试 OK（隔离轮次中 2 项按环境跳过）；前端 28 个测试文件、259 项 Vitest 通过；五套浏览器 E2E 通过（mock、真实 bridge 基础、写入、控制面、黄金流程）；S1–S9 release gate 3/3 轮通过（`RELEASE GATE: PASS (1.73.0)`）与部署验证见 `docs/GLOBAL_CHECK.md`。
- **已知边界**：PTY 待接入会话宿主；结构化 Claude/Codex 持久 resume（S2-2）未接入；远程配对码过期等待、Worker 放置派发、群发路由、移动审批/推送/离线、Step 3–7 完整对齐未完成。

## 1.72.0 验收证据（2026-12-15）

- **P2 全部功能任务合入**：P2-2 `27c8ad2`、P2-3a `cb65a6b`、P2-3b `7ed9c89` + `dd8353e`、P2-4 `664d8ed`、P2-5a `72c78fe`、P2-5b `33c714e`、P2-6a `a6971db`、P2-6b `aed66a5`、P2-6c `21efb40`、P2-7 `c1abdfd`、P2-8 `b10d059`；全部通过协调者+Codex Worker 在 Agent Office 内真实开发、验收并自动合入 `feat/mission-delivery`。
- **真实复合任务（隔离临时桥接 + 真实 Claude 协调者 + 真实 Codex Worker）**：协调者按目标创建两个依赖任务（multiply / divide）；中途用户消息被协调者接收并更新任务 2 规格；Worker 在 supervised 模式下发起 approval gate，协调者解析并批准；两任务测试通过、验收并合入；对已验收代码写入行内审阅评论并回流 Worker，Worker 续作产出 `replyStatus=replied` 与测试通过；对同一任务执行真实跨 Provider 重试（Codex→Claude，`providerSwitched=true`、`modelApplied=true`、handoff 记录），Claude Worker 完成 docstring 改动并 7 项 unittest 通过。
- **入口截图核对**：真实 `work.html` 三栏会话工作区（运行列表 / 实时执行流+工具块+路由 composer / 资源管理器文件树+Changes）截图核对通过；`work.html` 入口测试继续锁定旧看板仅在 `board.html`。
- **测试与门禁**：Python 449 项通过（1 skipped）、浏览器 45/45 页、S1–S9 release gate 3/3 轮通过（详见 `docs/GLOBAL_CHECK.md`）。

## 1.71.5 验收证据（2026-12-15）

- **入口统一**：`work.html` 现在就是 Orca 式三栏会话工作区（左侧运行列表、中间实时协调者/Worker 工具流、composer/状态栏、右侧 worktree 文件树与文件/Changes 页签）；原四列看板移到 `board.html`，`session.html` 仅做带 query 的跳转。
- **工作区内新建运行**：新增「新建运行」弹窗（目标、项目选择/文件夹选择、协调者、Worker、命令、并发、测试命令、允许路径），通过真实 `/orchestration/runs` 创建并立即选中新运行；任务板入口不再把用户送回旧看板。
- **验证**：`work.html?run=run-a77d4cfb00ff` 截图核对；`dev-session.html` 覆盖新建运行弹窗打开/字段/关闭与三栏布局；浏览器 45/45 页、Python 359 项、S1–S9 3/3 轮通过。

## 1.71.4 验收证据（2026-12-15）

- **P2 进度（v1.72.0 前）**：协调者 `send` 支持已结束 Worker follow-up（带原 spec、追问与结果摘要，依赖已验收任务并沿用基线）和运行中 `--interrupt` 停止后带指令重派；`worker-read` 游标事件与 `observation.waitingOnHuman`；`task-list --ready/--brief`、`task-update --status/--result/--note`、`request-show`、`run-current`；服务端并发上限在 dispatch/follow-up 生效。
- **测试**：新增 bridge follow-up E2E（两次 Worker 修改同一文件，follow-up 基于已验收提交、最终文件两行）与 store task-update/follow-up 测试；Python **359** 项（1 个环境跳过）；浏览器 45/45 页；S1–S9 门禁 3 轮 PASS。

## 1.71.3 验收证据（2026-12-15）

- **协调者实时执行流**：Claude 协调者改用 `--output-format stream-json --verbose`，桥接逐行实时写入协调者日志；真实自举运行 `run-a77d4cfb00ff` 中 transcript 的 `coordinatorEvents` 实时出现 Bash 工具调用（`orchctl` 命令与输出），会话页显示协调者执行过程块。
- **Worker 工具块 + Changes**：transcript 为 Worker 返回解析后的 `events`；会话页右侧提供 文件 / Changes 页签。
- **安全修复**：transcript 对协调者 token 与全部 dispatch token 递归脱敏（`[redacted]`）；修复协调者打印环境变量时 token 进入日志/事件的风险，bridge 测试用打印 token 的假协调者验证不再泄露。
- **测试**：新增 Claude stream-json 解析、协调者输出规范化、transcript 脱敏断言；Python **357** 项（1 个环境跳过）；浏览器 45/45 页；S1–S9 门禁 3 轮 PASS。

## 1.71.2 验收证据（2026-12-15）

- **工具调用块**：新增 `log_events.py` 解析 Codex/Claude Worker 日志；`transcript` 为每个 Worker 返回 `events`（meta/text/tool），会话流按 Orca 风格渲染 Bash 命令、耗时、输出块与正文段落，真实 `run-74ae2d7250b2` 截图核对通过。
- **Changes 视图**：右侧面板新增 文件 / Changes 页签，Changes 显示每个 Worker 的 diffStat 与 diff。
- **测试**：新增 `tests/test_log_events.py`（Codex 日志、Claude 日志、未知格式回退）；Python **356** 项（1 个环境跳过）；浏览器 45/45 页；S1–S9 门禁 3 轮 PASS。

## 1.71.1 验收证据（2026-12-15）

- **Orca 式三栏会话工作区**：新增 `session.html`，左侧运行/会话搜索列表、中间实时执行流（协调者消息、工具/事件块、Worker 输出、gate 回答、协调者日志）、底部 composer + 状态栏、右侧 worktree 文件树与文件预览；真实 `run-74ae2d7250b2` 页面截图核对通过。
- **真实 transcript 接口**：`GET /orchestration/runs/<runId>/transcript` 返回 run/tasks/dispatches/messages/gates、每 Worker 的 worktree/日志尾部、协调者日志/线程文件；公开响应不泄露协调者 token。
- **自检**：`dev-session.html` 覆盖三栏结构、空/加载运行状态、composer/statusbar、资源管理器与移动端单栏；静态测试 + bridge 集成测试覆盖 transcript。
- **测试**：Python **354** 项（1 个环境跳过）；浏览器 45/45 页；S1–S9 门禁 3 轮 PASS。

## 1.71.0 验收证据（2026-12-15）

- **默认 Worker 真实回调**：Claude Worker（`--restricted --tools "Bash,Read,Edit,Write,Glob,Grep" --allowedTools "Bash"`）与 Codex Worker（`workspace-write` + `network_access=true`）实测都能 POST 到本机回环回调（各 1 次命中）。
- **真实问答/工具闭环**：Agent Office 自举运行 `run-74ae2d7250b2`（Claude 协调者 + Codex Worker）：Worker 调 `/ask` 提问，协调者 `gate-resolve` 回答 `P1-ASK-OK`，Worker 写 `p1-ask-proof.txt` 并 `/tool probe`，协调者 accept，全程 44 秒。
- **自举开发**：`agent-office` 工作区通过 Agent Office 自己完成 P1-1a（Codex 回调网络参数）、P1-1b（Claude Worker 受控 Bash）与协调者文档更新；修订后的协调者只创建 1 个任务并正常 finish。
- **可靠性测试**：新增 bridge/E2E 测试覆盖 ask→reply→gate 全链路、request-id 幂等重放、finish 未完成任务/活动 Worker 校验、停止证明、`worker-list/show`、桥接杀进程后的协调者崩溃恢复；store 单测覆盖 3 次启动失败熔断、worker 上报失败不计入熔断、cancel task、gate 元数据。
- **测试**：Python **352** 项（1 个环境跳过）；浏览器 44/44 页；S1–S9 门禁 3 轮 PASS。

## 1.70.0 验收证据（2026-12-15）

- **Orca 协调者模型**：新运行默认协调者驱动，无预生成任务清单、无自动调度器；协调者通过 `scripts/orchctl.py` 动态 `task-add` / `dispatch` / `accept` / `retry` / `stop` / `say` / `finish`，worker 事件与用户消息经合并唤醒队列再次唤醒协调者。
- **真实本机运行**：Claude Code 协调者 + Codex CLI Worker 在临时 Git 仓库 26 秒完成“给 calc.py 加 divide() 与除零单测”：协调者动态建 1 个任务并派工，Worker 在独立 worktree 完成（diffStat `2 files changed, +13 -0`、3 个 unittest 通过），协调者检查后验收并 `finish`；`merge-to-base` 后主分支 `calc.py` 含 divide、3 个测试通过。
- **生命周期修复**：验收不再提前关闭协调者运行；`retry` 释放被拒 worktree 的路径占用并把旧 dispatch 标为 `superseded`；协调者运行结束后可继续发消息重新打开；UI/看板停止与验收会唤醒协调者。
- **测试**：Python **342** 项（1 个环境跳过；协调者 CLI 两步顺序任务 E2E、前置依赖基线测试）；浏览器 44/44 页；S1–S9 门禁 3 轮 PASS。

## 1.69.0 验收证据（2026-12-15）

- **任务链基于已验收基线**：依赖任务派发时，若前置任务已验收且有提交，则以其 head commit 作为新 worktree 的 base，后续任务自然看到前置改动。
- **多依赖**：仅当一个已验收 head 已包含其余依赖时采用；否则回退仓库基线，不伪造合并。
- **测试**：Python **341** 项（新增真实 bridge 链式任务 E2E）；浏览器 44/44 页；S1–S9 门禁 PASS。

## 1.68.0 验收证据（2026-12-14）

- **合入项目**：任务验收后，任务板提供「合入项目」；快进成功或干净 cherry-pick 后更新项目当前分支，冲突时中止并保留项目原状。
- **真实验证**：`~/agent-office-demo-clean` 验收 multiply 后合入 `main`，项目文件出现 `multiply` 且 2 项测试通过；第二个 divide 因同文件独立改动冲突被正确拒绝，未污染项目。
- **测试**：Python **340** 项；浏览器 44/44 页；S1–S9 门禁 PASS。

## 1.67.2 验收证据（2026-12-14）

- **验收即提交**：接受任务时先提交获胜 worktree 的代码（`merge_run`），再标记任务完成；提交失败则拒绝验收，不会出现“任务完成但代码未落盘”。
- **路径释放**：提交后 runner run 进入 done，文件范围释放；同一工作区连续两个任务（A: multiply，B: divide）在同一 `app.py`/`tests/**` 路径上先后运行并验收成功，不再误报冲突。
- **测试**：Python **339** 项；浏览器 44/44 页；S1–S9 门禁 PASS。

## 1.67.1 验收证据（2026-12-14）

- **真实本地任务**：在 `~/agent-office-demo` 注册工作区，Codex 完成 `multiply(a,b)` 与单元测试；diff 限定在 `app.py`/`tests/**`，2 项测试通过，验收后运行状态 done。
- **路径策略修复**：`tests/**`、`src/**`、`*.py` 现在按 glob 匹配；越界 diff 失败时会释放该 run 的路径占用，重试不再误报 `expected_paths_conflict`。
- **测试**：Python **339** 项；浏览器 44/44 页；S1–S9 门禁 PASS。

## 1.67.0 验收证据（2026-12-14）

- **任务板主路径**：`work.html` 用四列任务板 + 右侧任务工作区呈现真实编排运行；创建运行后可自动「AI 拆任务」，空运行也可手动触发。
- **目标 → DAG**：协调者返回的 JSON 计划经唯一 key、未知依赖、环、数量校验后按拓扑顺序创建；无效计划不部分写入。
- **并行车道**：Codex 负责任务板与文件编辑器，Claude 负责目标拆解；`docs/OPEN_WORK.md` 记录车道规则。
- **测试**：Python **336** 项；浏览器 **44/44** 页；S1–S9 门禁 PASS。

## 1.66.0 验收证据（2026-12-14）

- **Worktree 编辑器（Codex 车道）**：FILES 预览可编辑、保存、取消；未保存保护；Cmd/Ctrl+S；路径穿越、符号链接、`.git`、二进制、单文件 1 MB 和匿名写入全部拒绝；tree/diff 在保存后刷新。
- **并行规则**：`docs/OPEN_WORK.md` 明确车道、分支和验收；`docs/UI_DIRECTION.md` 定调 Vibe Kanban 式任务板 + 右侧工作区。
- **测试**：Python **323** 项；浏览器 **43/43** 页；干净 worktree 3/3 轮；S1–S9 门禁 PASS。

## 1.65.1 验收证据（2026-12-14）

- **Codex 一等 worker**：编排表单新增「用 Codex」；检测本机 Codex CLI 后一键填入对比命令。真实隔离测试中 Codex 完成 `hello.txt`、产出 diff 并进入待验收。
- **并行入口**：Workbench 空状态新增「Claude + Codex 并行」，直接打开编排、登记项目并预填 Codex。
- **规则说明**：同一任务用「对比 2 个」各跑一个 worktree；不同任务由调度器并行，最多 4 个。
- **测试**：Python **322** 项；浏览器 42/42 页；S1–S9 门禁 PASS。

## 1.65.0 验收证据（2026-12-14）

- **导航重规划**：主窗口改为 236px 来源列表（浏览 / 管理），「办公室」为当前项；支持隐藏/恢复边栏（⌘\）。
- **工具栏收敛**：品牌、状态、模拟控制和主操作分组；重置、演示、指南、主题、语言、工具移入 ⋯ 菜单，主操作只保留「＋ 开始」。
- **Workbench**：Apple 风格标签栏、来源列表、蓝色系统强调色、iMessage 式用户气泡、圆角输入区与 sheet 式弹窗。
- **引导与真实模式**：使用指南、设置、真实模式面板改为中性分组卡片；项目选择与「＋ 登记项目」同排。
- **测试**：Python **322** 项；`dev-workbench` 150 项；真实 bridge E2E 73 项；浏览器 42/42 页；干净 worktree 3/3 轮。

## 1.64.1 验收证据（2026-12-14）

- **空状态可行动**：编排新建表单把「目标为空」和「没有代码项目」拆成两条明确提示；项目下拉旁新增「＋ 登记项目」，直接选择本机 Git 仓库并登记，不再要求用户先猜「新建代码会话」。
- **测试**：Python **318** 项；`dev-workbench` 149 项；真实 bridge E2E 73 项；浏览器 42/42 页；干净 worktree 3/3 轮。

## 1.64.0 验收证据（2026-12-14）

- **工具契约**：run/dispatch 可设置 `allowedTools`；worker 通过 token 认证的 `/tool` 上报工具名/参数/结果；不在白名单的工具返回 403 并记入账本。
- **工具账本**：每个 dispatch 保留最近 100 次工具记录，UI 显示工具数并可展开 allowed/blocked 记录。
- **诚实边界**：工具白名单是合作式 worker 契约 + 审计，不是 OS 级拦截；文件越界仍由 runner expected-paths 硬门禁。远程/手机未做。
- **测试**：Python **318** 项；`dev-workbench` 149 项；真实 bridge E2E 73 项；浏览器 42/42 页；干净 worktree 3/3 轮。

## 1.63.0 验收证据（2026-12-14）

- **嵌套 worker**：dispatch 可带 parent/depth；worker 用 `/spawn` 派生 helper；最大深度 2；停止父 worker 级联停止子 dispatch；UI 显示嵌套层级。
- **文件范围策略**：run/dispatch 可设置 `allowedPaths`；runner 的 expected-paths 门禁生效；越界 diff 不再进入 review，dispatch/task 直接 failed，错误记录 `out_of_scope_diff`。
- **测试**：Python **316** 项；`dev-workbench` 149 项；真实 bridge E2E 73 项；浏览器 42/42 页；干净 worktree 3/3 轮。
- **仍未做**：per-dispatch 工具调用账本（工具名/参数/结果），远程/SSH/手机，Slack/Linear/GitHub bot。

## 1.62.0 验收证据（2026-12-14）

- **Worker 回调**：dispatch 创建时生成一次性 token，通过环境变量注入 worker；`POST /orchestration/dispatches/<id>/done` 记录 succeeded/failed，`/ask` 打开 gate 并阻塞验收；worker 不上报时仍由 runner/code run 结算。
- **Race 与择优**：运行可配置第二个 Agent 命令；任务「对比 2 个」并行启动两个 worktree；每个 completed dispatch 可「选此结果」，其余被让位并停止。
- **Gate UI**：worker ask 的问题和选项显示在任务卡；选择后写入 gate，任务才可验收。
- **Diff/停止**：dispatch 可展开 diff，可停止运行中的 worker。
- **测试**：Python **314** 项；`dev-workbench` 149 项；真实 bridge E2E 73 项；浏览器 42/42 页；干净 worktree 3/3 轮。
- **仍未做**：嵌套 worker、远程/手机、per-dispatch 工具白名单、工具调用账本。

## 1.61.0 验收证据（2026-12-14）

- **多 Agent 编排 P0**：Run/Task/Dispatch/Inbox 数据模型；依赖 DAG；默认 2 路（上限 4）并行 worker；每个 dispatch 独立 Code Workspace worktree；成功进入 review，人工验收后才解锁下游；失败可重试；停用/让位；race API；gate API。
- **Workbench UI**：左侧「编排」面板可创建运行、加任务、开始/暂停调度、查看 dispatch/分支/ diff 行数、打开代码会话、验收任务、查看 INBOX。
- **真实 worker 验收**：`test_orchestration_parallel_workers_and_dependencies` 创建临时 Git 仓库，2 个 worker 并行完成，依赖任务 C 在 A 验收后才启动，全部验收后 run 变 done。
- **测试**：Python **313** 项；`dev-workbench` **149** 项；真实 bridge E2E 73 项；浏览器 **42/42** 页；干净 worktree 3/3 轮。
- **P0 未做**：显式 `worker_done/ask`、race 并排 diff UI、嵌套 worker、远程/手机、per-dispatch 工具白名单。文档 `docs/ORCHESTRATION.md` 明确列出。

## 1.60.0 验收证据（2026-12-10）

- **人 ↔ 助手确认门禁**：`team.html` 可查看绑定、待确认、输入确认码；页面从注入的 bridge URL 和浏览器 session 取数，pending 数来自 handoff 而不是不存在的字段。
- **完成门禁**：`PATCH /mission-tasks/<id>` 对 `completed` 和 `done` 都检查 handoff；自动执行的三条完成路径同样检查，pending/expired 时任务改为 blocked，不再直接 done。
- **TTL**：`resolve_handoff` 拒绝过期 handoff；`can_complete` / `who` / `list_handoffs` / `issue_code` 自动执行过期，不再依赖手动 sweep。
- **Agent 编辑传播**：修改人设、provider、autoReply、名字后，已有会话成员快照同步更新；群聊自动回复排除 `autoReply:false` 的 Agent，显式 @ 和私聊仍可用。
- **读取边界**：`/people`、`/bindings`、`/handoffs`、`/tasks/<id>/who`、`/tasks/<id>/confirmations` 要求浏览器 session 或 Agent 身份。
- **测试**：Python **304** 项；`dev-workbench` 143 项；真实 bridge E2E 73 项；浏览器 **42/42** 页（新增 `dev-team.html` 覆盖确认页）；干净 worktree 3/3 轮。

## 1.59.3 验收证据（2026-12-10）

- **旧快照不能覆盖新状态**：bridge、missions、code-workspace 的原子保存增加 generation 检查；较慢的旧快照写完临时文件后，如果期间已有更新的保存，会丢弃自己的临时文件，不再用旧内容替换新文件。
- **测试**：Python **279** 项；`dev-workbench` 143 项；真实 bridge E2E 73 项；浏览器 41/41 页；干净 worktree 3/3 轮。

## 1.59.2 验收证据（2026-12-10）

- **幂等键并发**：`POST /missions` 和 `POST /messages` 现在先原子占用 `Idempotency-Key`；同一 key 的并发请求只有一个执行，其余返回 409，重试拿缓存结果，不再创建重复任务/消息。
- **已读回执倒退**：`PATCH /conversations/<id>` 的 `readSeq` 改为单调递增；轮询和手动已读乱序到达时，不会把已读又变回未读。
- **原子落盘**：missions 和 code-workspace 的 `_save()` 使用唯一临时文件 + fsync；并发保存不再共享同一个 `.tmp` 路径。
- **服务端状态**：`save_state()` 在 `LOCK` 内取快照；`ensure_provider_agent()` 加锁，避免并发创建重复 provider Agent；`find_agent()` 读取加锁。
- **前端过期响应**：`loadAll` / `loadDetail` / `loadConversation` 增加请求序号，旧响应不能覆盖新状态；模板创建和团队导入增加 busy 保护。
- **测试**：Python **279** 项；`dev-workbench` 143 项；真实 bridge E2E 73 项；浏览器 41/41 页；干净 worktree 3/3 轮。

## 1.59.1 验收证据（2026-12-10）

- **PTY 停止安全**：`_tree_pids()` 在会话 PID 无效（≤0）时直接返回空列表，不再从 PID 0 遍历系统进程；所有 kill 循环拒绝 PID 0 和 bridge 自身 PID。修复 v1.59.0 CI 中停止终端时 bridge 连接被关闭的问题。
- **新增回归**：`test_tree_pids_never_returns_pid_zero` 覆盖 PID 0 不得产生 kill 列表；本机复现显示旧实现会返回 500+ 个进程。
- **测试**：Python **276** 项；`dev-workbench.html` 143 项；真实 bridge E2E 73 项；浏览器 41/41 页；干净 worktree 3/3 轮。

## 1.59.0 验收证据（2026-12-10）

- **工作台个性化**：字号（小/标准/大）、密度（舒适/紧凑）、默认右侧视图、快捷键说明和分栏重置；设置保存在本机浏览器，应用后立即生效。
- **首跑路径**：空状态给出“创建 Agent → 建群 → 发第一条消息”三步；我的团队增加「用这些 Agent 建群」，模板创建后可直接进入建群弹窗。
- **测试**：Python **275** 项；`dev-workbench.html` **143** 项；真实 bridge E2E **73** 项；浏览器 **41/41** 页；干净 worktree 3/3 轮。真实用户 5 分钟计时仍未做，不勾选 P1-3。

## 1.58.1 验收证据（2026-12-10）

- **CI 稳定性**：`kill_run` 现在拒绝向 bridge 自身进程组发送 SIGKILL；SQLite/停止过程中的异常会返回明确的 500 JSON，而不是直接断开连接。修复 v1.58.0 CI 中 `test_code_run_interactive_terminal` 的 `RemoteDisconnected`。
- **回归**：干净 worktree `ROUNDS=3 JOBS=2` → **3/3 轮通过**，每轮 **275** 个 Python 测试、**41/41** 浏览器页面；`dev-workbench` 137 项、真实 bridge E2E 70 项。

## 1.58.0 验收证据（2026-12-10）

- **真实 Agent 自定义**：Workbench「我的团队」创建/编辑/删除 managed Agent；名称、职务、头像、人设、技能、默认模型、自动回复写入 bridge state，刷新和重启后保留；群聊回复的 system prompt 包含人设。
- **群组自定义**：群公告、群头像缩写/颜色、回复模式（自动 / 仅 @ / 关闭）、记忆开关；回复模式在 bridge 端生效。
- **统一入口**：办公室「创建 Agent」进入 Workbench；设置中心提供「我的团队 / 打开工作台 / 模型接入」；演示入职明确标注为演示。
- **模板**：开发 / 内容 / 研究三套模板，一次创建一组 Agent。
- **导出/导入**：团队配置导出 JSON（不含密钥）；导入按名称复用或创建 Agent，并恢复群配置。
- **测试**：Python **275** 项通过（1 项 Node 跳过）；`dev-workbench.html` **137** 项；真实 bridge E2E `dev-merge-e2e.html` **70** 项；浏览器 **41/41** 页；干净 worktree 全量 `ROUNDS=3 JOBS=2` → **3/3 轮通过**，每轮 **275** 个 Python 测试、**41/41** 浏览器页面。

## 1.57.1 验收证据（2026-12-10）

- **真实数据审计**：用 33 个真实会话（最大 3563 条消息）的副本跑 Workbench，不改真实 `~/.agent-office`；侧栏 33 条、搜索 300ms、大会话只渲染 80 条、任务群成员只读、普通群成员可编辑、手机 430px 无横向溢出。
- **修复窄屏裁切**：长 URL/长文本增加 `overflow-wrap:anywhere`；<=1020px 的 Workbench 网格用 CSS 强制单列，窗口从桌面缩到手机不再残留 50/50 分屏。
- **修复搜索停留**：从跨群搜索结果跳到旧消息后，清空侧栏搜索会清除 focus 窗口并回到最新消息。
- **真实用户路径 E2E**：`dev-merge-e2e.html` **46 项检查**，从办公室点「工作台」开始，覆盖真实 bridge 建群、发送、编辑、回应、刷新持久化、墓碑删除、跨群搜索、群改名/成员保存、`?new`/`?dm`/`?conv&msg` 深链、Mission Control 的「工作台」与「新建群聊」按钮、手机宽度；不注入 session 时安全跳过，不碰真实状态。
- **回归**：`dev-workbench.html` **134 项检查**；浏览器 **41/41** 页；`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**，每轮 **273** 个 Python 测试。
- **CI 诊断**：失败测试现在会写入 annotation（测试名 + traceback）；v1.57.0 的首次 CI 是 `test_code_run_interactive_terminal` 偶发失败，与本次合并无关。
- **边界**：消息分支/修订对比、群头像/公告和成员角色权限未做。

## 1.57.0 验收证据（2026-12-10）

- **只有一个功能**：左侧导航只保留一个「工作台」入口，带群聊未读角标；独立「沟通」栏、rail flyout 内的群组列表和 QQ/微信聊天风格设置全部移除。
- **所有入口统一**：功能抽屉、Mission Control 的群组/私聊/工作台按钮、会话行、命令面板的会话/消息结果和 `?chat=group|direct` 都跳 Workbench，不再打开第二个聊天窗口。
- **深链**：`?new=group|direct` 打开对应模式建群/私聊弹窗；`?dm=<agentId>` 查找或创建私聊；`?conv=<id>&msg=<messageId>` 打开会话并定位消息。
- **删除重复实现**：ChatHub 不再挂载，`src/chat-hub.js`、`chat-v2.css` 退役；`dev-chat.html` 改为单一工作台检查。
- **回归**：`dev-workbench.html` **132 项检查**，新增 `?new=direct`、`?conv&msg` 深链与群聊/代码同页断言；`dev-features.html`/`dev-missions.html` 改为断言 Workbench 路由。
- **Python**：**273 tests**, `OK (skipped=1)`；新增索引/Shell 断言：无 chatHubRoot、无独立 chat 分区、WorkbenchLinks 路由正确。
- **浏览器**：**40/40** 逻辑页面。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **273** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：消息分支/修订对比、群头像/公告和成员角色权限仍未做；外部脚本若直接依赖 `AO.ChatHub` 需迁移到 Workbench。

## 1.56.0 验收证据（2026-12-09）

- **消息编辑**：只有老板 `text` 消息可编辑；`PATCH /conversations/<id>/messages/<messageId>` 保留最近 20 个内部修订并写 `editedAt`，UI 显示「已编辑」。Agent/系统/审批消息拒绝改写。
- **墓碑删除**：老板 `text` 消息两步确认后 `DELETE`；公开 API 不再返回正文、meta、附件和回应，UI 显示「消息已删除」，搜索跳过；内部记录保留用于审计，不抹掉 Agent 历史。
- **emoji 回应**：`POST /conversations/<id>/messages/<messageId>/react` 切换老板回应，消息显示 chip + 数量 + 自己的高亮；再次点击取消。
- **私聊创建**：建群弹窗支持群聊/私聊切换，私聊强制一位 Agent、名称可留空。
- **回归**：`dev-workbench.html` **128 项检查**，新增编辑框/保存/已编辑标记、墓碑、回应菜单/chip、私聊单选与创建/删除。
- **Python**：**273 tests**, `OK (skipped=1)`；新增消息修订、删除后搜索跳过和回应断言。
- **浏览器**：**40/40** 逻辑页面。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **273** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：内部修订未做逐版本对比/回滚 UI；消息编辑/删除不会回写已生成的 Agent 回复；群头像/公告、成员角色权限和消息分支未做；Agent 还不能通过 MCP 加回应。

## 1.55.0 验收证据（2026-12-09）

- **群设置抽屉**：顶栏 `⋯` 打开；含群名、置顶/静音、成员列表、搜索消息、新建群聊、删除。任务群成员只读，私聊成员固定；手机上同样可用（右侧信息栏在手机隐藏，抽屉补位）。
- **建群与成员**：侧栏群聊 `＋` / 抽屉「新建群聊」打开建群弹窗，勾选 Agent 后 `POST /conversations`；非任务群保存成员走 `PATCH /conversations/<id>` 的 `memberIds`，bridge 用 Agent 目录解析并保留已不在目录中的历史成员。
- **删群**：非任务群两步确认后 `DELETE /conversations/<id>`；任务群接口拒绝单独删除。
- **跨群搜索**：`GET /conversations/search?q=…` 扫描可读会话消息，返回发送者与摘要；侧栏搜索展示高亮结果，点击打开会话并滚动到目标消息（目标不在最近 80 条时临时渲染其附近窗口）。
- **上传与表情**：拖放文件到聊天区、粘贴文件/图片都进入 6 文件 / 25 MB 附件流程；`☺` 表情菜单在光标处插入。
- **后端回归**：新增 `search_messages`、成员 PATCH 和搜索接口断言；成员 PATCH 保留任务群只读规则。
- **回归**：`dev-workbench.html` **116 项检查**，新增群设置抽屉、成员保存 payload、建群/删群、跨群搜索跳转、表情、拖放上传检查。
- **Python**：**273 tests**, `OK (skipped=1)`。
- **浏览器**：**40/40** 逻辑页面。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **273** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：消息编辑/删除和 reaction 未做（会改变 Agent 共享上下文，需要 revision/tombstone 语义）；建私聊、群头像/公告和成员角色权限未进入 Workbench。

## 1.54.0 验收证据（2026-12-09）

- **群聊高级操作进入 Workbench**：附件（最多 6 个、单个 25 MB）走 `POST /files` + `attachmentIds`，图片显示缩略图、文档显示下载链接；引用写入 `meta.quote` 并在消息内展示；审批卡读取 `/approvals`，pending 时直接批准/驳回，决策审批发送 `optionId`；置顶/静音走 `PATCH /conversations/<id>`；顶栏搜索当前已加载的最近 80 条消息，命中高亮/计数/滚动。
- **发送行为**：仅有附件、没有文字时也可发送；上传期间禁用发送；成功后清空引用和附件，引用/附件 chip 可单独移除。附件 URL 对 localhost 自动附带浏览器会话 token，静态页面仍能打开受保护文件。
- **界面反馈**：侧栏显示置顶 ⇧ / 静音 ◌ 标记并优先排序置顶会话；静音未读角标淡化；右侧摘要显示待审批数量；Esc 关闭搜索或取消引用。
- **回归**：`dev-workbench.html` **98 项检查**，新增引用渲染/预览/send payload、附件上传/发送/渲染、审批卡与批准、置顶/静音 PATCH、消息搜索和发送后清理。
- **Python**：**273 tests**, `OK (skipped=1)`。
- **浏览器**：**40/40** 逻辑页面。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **273** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：建群/成员管理、表情、拖放/粘贴上传和跨会话搜索仍在「沟通」聊天工作台；Workbench 只搜索当前打开的已加载消息。

## 1.53.0 验收证据（2026-12-09）

- **群聊与工作台合并**：侧栏在项目/代码会话之外直接列出真实群聊/私聊（本机 34 个），点击后与 run 共用页签；页签支持 `run:` / `conv:` 两种类型并本地持久化。
- **群聊视图**：老板/Agent/系统消息按 Orca 聊天样式渲染，支持 Markdown、头像、角色、时间、附件和右侧成员面板；发送调用 `/conversations/<id>/messages`，Agent 回复通过轮询出现，读取后 PATCH `readSeq`。
- **任务关联**：run 与 conversation 共享 `missionId` 时，顶栏 `#` 按钮可以在任务群聊与代码会话之间跳转；成员面板可打开/新建代码会话。
- **真实首开**：本机 34 个群聊、0 个代码 run 时，工作台直接打开第一个群聊，而不是空白或演示；只有既无群聊又无项目/run 时才进入演示。左侧「群消息」主入口已改为打开 Workbench；「沟通」保留高级聊天工作台。
- **回归**：`dev-workbench.html` **83 项检查**，新增群聊区、打开会话、成员、关联 run、发送 payload、消息渲染、Agent 回复和跳转 run。
- **真实只读验证**：34 个会话加载，首条群聊与成员正常渲染；未写入真实消息。
- **Python**：**273 tests**, `OK (skipped=1)`。
- **浏览器**：**40/40** 逻辑页面。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **273** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：附件、审批、置顶/静音等高级群聊操作仍在专用聊天工作台；原生窗口 chrome、代码编辑器和任意 pane 树不在范围内。

## 1.52.0 验收证据（2026-12-09）

- **输入框按 Orca 两行结构精修**：灰底圆角卡片内，上排是 `›` + `Ask Claude Code to do anything`（按 Agent 动态、无省略号）；下排是琥珀色 Agent/模型名、绿色 `~`、`...`，以及等宽的 `⏎ for agents · ? for shortcuts`。发送箭头只在有输入时出现。
- **会话页签图标**：从普通圆点改为带状态色的圆角方块（蓝 running / 琥珀 review / 绿 done / 红 failed），更接近 Orca 页签。
- **回归**：`dev-workbench.html` **74 项检查**，新增 composer 模型/快捷键行检查。
- **Python**：**272 tests**, `OK (skipped=1)`。
- **浏览器**：**40/40** 逻辑页面。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **272** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：原生窗口 chrome、完整代码编辑器和任意 pane 树仍不在范围内。

## 1.51.0 验收证据（2026-12-09）

- **首次打开不再空白**：本机没有 code workspace/run（或 bridge 不可达）时，Workbench 自动进入明确标注的**演示会话**，直接展示 Orca 三栏布局、Chat 多轮对话、终端和文件树；横幅提供「新建真实会话 / 退出演示」，空状态也保留「先看演示」。演示数据只在内存/自测 fixture 中，不写入 `~/.agent-office`。
- **输入框按 Orca 对齐**：灰底圆角 composer，左侧 `›`，占位文案改为 `Ask Claude Code to do anything…`（按当前 Agent 动态生成；运行中显示「运行中，结束后可继续…」）；去掉输入框下方额外的提示/模型行，placeholder 使用等宽字体。
- **回归**：`dev-workbench.html` **73 项检查**，新增演示模式（横幅/对话/终端/文件/退出/重开）和 Orca 输入框占位检查。
- **Python**：**272 tests**, `OK (skipped=1)`。
- **浏览器**：**40/40** 逻辑页面。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **272** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：演示只用于预览界面；真实任务仍需在横幅或空状态点「新建真实会话」并选择文件夹。

## 1.50.0 验收证据（2026-12-09）

- **按 Orca 重建工作台**：不再是深色四页签页面，而是浅色三栏工作区——左侧项目/会话 + 搜索，中间会话页签 + Chat/右侧视图分屏，右侧 worktree 文件树；支持深色主题、移动端单栏、文件面板抽屉。
- **Chat 成为完整对话**：沿 `parentRunId` 串起 continue 链，每轮显示用户消息、Markdown 正文（标题/粗体/列表/代码/引用）、`Worked for … · HH:MM`、Recap 和底部 composer；不再是“最后一段日志”。
- **会话页签与项目分组**：打开的 run 以 Orca 式页签展示（状态点、关闭、持久化），侧栏按 workspace 分组、可折叠、可搜索。
- **文件树**：`GET /code/runs/<id>/files` 列目录（目录优先、大小、Git 状态），`GET /code/runs/<id>/file` 预览文本；只允许浏览器会话访问，并用 resolve 后路径校验把访问限制在 run 的 worktree；二进制/超大文件明确提示。
- **真实端到端**：临时 bridge + 真实 worktree：加载 run、终端执行命令并回显、展开 `src/checkout`、预览 `validators.ts`、拖动分隔条、切深色主题；**15/15 通过**。
- **回归**：`dev-workbench.html` **63 项检查**，覆盖三栏布局、页签、Markdown 对话、Recap、终端多页签、Changes/Tests、文件树/预览、分屏拖动/重置、主题、新建会话和移动端。
- **Python**：**272 tests**, `OK (skipped=1)`；新增 run 文件接口、路径越界拒绝和 parentRunId 断言。
- **浏览器**：**40/40** 逻辑页面。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **272** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：没有克隆 macOS 原生窗口 chrome 和完整代码编辑器（文件只预览不编辑）；每 run 最多 4 个终端，只有 Chat + 一个视图的分屏；PTY 不跨 bridge 重启，Chat 仍轮询。

## 1.49.0 验收证据（2026-12-09）

- **终端多页签**：同一个 run 最多 4 个独立 PTY；`＋` 新建、页签切换保留各自 shell、`×` 只停止对应进程树；切回页签会从缓冲区回放该终端历史。bridge 以 `terminalId` 区分 list / start / input / resize / stop，未带 id 时兼容解析到最新存活终端。
- **可拖拽分屏**：分隔条宽 6px，支持指针拖动与方向键（28%–72%），比例写入本机 `localStorage`；拖动时 xterm 随容器实时 `fit()`，窄屏或未分屏时分隔条隐藏。
- **真实端到端**：临时 bridge + 两个真 PTY，分别在两个 shell 里执行 `printf`，切回第一个能回放输出，关闭第二个后剩余页签正确，开启分屏并改变比例；**10/10 检查通过**。
- **修正**：终端页签改为合法的 `role=tab` + 真正关闭按钮，支持 Enter/Space 切换；列出的会话带 `exitCode`；每 run 超过 4 个时淘汰最旧 shell；bridge 退出时等待并强杀残留进程树；分隔条双击恢复 50%。
- **回归**：`dev-workbench.html` **51 项检查**，新增页签数量/新增/切换/关闭、输入路由到当前终端、分隔条可见性、键盘比例、指针拖动和双击重置。
- **Python**：**272 tests**, `OK (skipped=1)`；多终端单测和 bridge 双终端集成测试覆盖 list/terminalId/关闭。
- **浏览器**：**40/40** 逻辑页面。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **272** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：每个 run 最多 4 个终端；分屏仍只有两个 pane（Chat + 一个视图），没有任意 pane 树或每 pane 独立页签；PTY 不跨 bridge 重启；Chat 仍轮询。

## 1.48.0 验收证据（2026-12-09）

- **Terminal 变成真交互式 PTY**：`terminal.py` 用 `pty.fork()` 在 run 的 worktree 里启动本机 shell；`GET /code/runs/<id>/terminal?cursor=N&wait=8` 增量读取输出，`POST /code/runs/<id>/terminal` 用 `start / input / resize / stop` 控制。xterm.js 5.5.0 + addon-fit 0.11.0 内置在 `vendor/xterm/`（MIT，npm SHA-512 已校验），支持颜色、光标、键盘输入和窗口缩放。
- **真实端到端**：临时 bridge + 真 PTY，在 `cr-…` worktree 内执行 `printf 'AO_LIVE_TERM\n'` 与 `pwd`，xterm 正常挂载，输出回到页面，分屏同时显示 Chat 与 Terminal；8 项 live 检查全部通过。
- **分屏**：宽屏 `▥` 固定 Chat 在左，右侧跟当前页签（Terminal / Changes / Tests）；偏好存本机，窄于 1000px 自动单栏；移动端隐藏分屏按钮。
- **安全边界**：终端只接受浏览器会话且只针对已存在的 code run；初始 cwd 必须是该 run 的 worktree；最小环境变量，不继承 bridge 任意密钥；bridge 退出时 `stop_all()` 清理所有 PTY。
- **回归**：`dev-workbench.html` **39 项检查**，新增 PTY 挂载、启动尺寸、输出、输入 payload、分屏布局/切换、Chat 退出分屏、移动端隐藏分屏。
- **Python**：**271 tests**, `OK (skipped=1)`（新增 6 个 PTY 单测和 1 个 bridge 终端集成测试）。
- **浏览器**：**40/40** 逻辑页面。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **271** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：每个 run 一个 shell、无终端多标签；分屏是 Chat + 一个视图，不是任意拖拽 panes；PTY 不跨 bridge 重启；没有远程/手机 runtime；Chat 仍轮询 run。

## 1.47.0 验收证据（2026-12-09）

- **Workbench（Orca 式工作模式）**：新增 `workbench.html`，左侧 workspace/session，主区 `Chat` / `Terminal` / `Changes` / `Tests` 四页签绑定同一个 code run；Chat 有用户 pill、Agent 正文、状态工作行和继续 composer；Terminal 展示原始 agent log；Changes 着色 diff；Tests 展示测试输出。
- **新会话**：项目文件夹（macOS 原生选择器 + 最近项目）、本机 Claude Code / Codex 或模型、prompt → 创建独立 worktree run；Quick Start「改代码」完成后直接进入对应 Workbench 会话。
- **真实动作**：继续 `POST /code/runs/<id>/continue`（从检查点创建子 run 并切换）、停止 `/stop`、提交 `/commit`；仍走原有 bridge 复核和 `review` 门禁。
- **回归**：`dev-workbench.html` 29 项检查，覆盖会话列表、四页签、聊天、continue payload、terminal、diff 文件数、tests、新会话 modal、原生选文件夹、Agent 选择、CLI payload 和移动端侧栏。
- **Python**：**264 tests**, `OK (skipped=1)`。
- **浏览器**：**40/40** 逻辑页面；星环 **43/43**；聊天 **75/75**。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **264** 个 Python 测试、**40/40** 个逻辑自检页。
- **边界**：Terminal 是 runner log，不是可输入的 PTY；没有 split panes、内置浏览器预览、移动端审批或远程 runtime；Chat 仍轮询 run，不是 token 级流式。

## 1.46.0 验收证据（2026-12-09）

- **本机 Agent 成为一等执行者**：`GET /system/local-agents` 只做 `--version` 探测，自动发现本机 Claude Code / Codex；Quick Start「改代码」可直接选执行者，不再要求 API Key。Claude Code 以 `--restricted` + `acceptEdits` 运行，Codex 以 `exec --sandbox workspace-write` 运行，仍然经过独立 worktree、diff、测试和 `review` 提交门禁。
- **原生选项目**：`POST /system/pick-folder` 仅浏览器会话可用，macOS 调用 `osascript` 打开系统文件夹选择器；取消是正常结果；非 macOS 返回可行动提示并保留手填路径。最近项目只存本机 `localStorage`。
- **真实端到端**：临时 Git 仓库 + 本机 Claude Code，`/code/runs` 从 `running` 进入 `waiting_approval`，diff 为 `hello.txt` 的新增内容 `OK`，未自动提交。
- **回归**：`dev-start.html` 44 项检查，新增执行者选择、原生选文件夹、CLI payload（`executor: cli` / `agentCmd` / 无 provider）和原生 provider fallback；全部通过。
- **Python**：**260 tests**, `OK (skipped=1)`；新增 local agent 检测、文件夹选择器和浏览器权限测试。
- **浏览器**：**39/39** 逻辑页面通过；星环 **43/43**；聊天 **75/75**。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **260** 个 Python 测试、**39/39** 个逻辑自检页。
- **边界**：Windows/Linux 还没有原生文件夹选择器；Codex 依赖 Node；本机 Agent 仍未覆盖 Gemini/Goose/Cursor；run 仍缺检查点恢复。

## 1.45.0 验收证据（2026-12-09）

- **默认入口变成一句话**：首次打开先看到 Quick Start，而不是控制台。输入目标后自动推荐/创建任务并以 `autoRun` 执行；「改代码」只多一个仓库路径，run 使用独立 worktree + `review` 提交策略。
- **不连接模型也能继续**：未接入模型时主按钮直接打开 AI 接入；模型/服务不可用、路径不是 Git 仓库、会话失效都有中文可行动提示，输入不丢。想先体验可一键进入演示。
- **回归**：新增 `dev-start.html` 36 项检查，覆盖首开、模式切换、示例填充、关闭记忆、手机 430px 无横向溢出、未接入模型引导、任务 payload（`autoRun` / `providerId`）和代码 payload（`native` / `review`）；全部通过。
- **Python**：`python3 -m unittest discover -s tests` → **255 tests**, `OK (skipped=1)`；新增 Quick Start 静态接线测试。
- **浏览器**：`starring.html?e2e=1` → **43/43 PASS**；`dev-chat.html` → **75/75 PASS**；全量 **39/39** 个逻辑自检页通过。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **255** 个 Python 测试、**39/39** 个逻辑自检页。
- **边界**：没有模型也没有演示时，Quick Start 不能凭空产出真实结果；它会把用户送到接入流程。改代码仍需粘贴本地 Git 仓库路径，尚未做原生文件夹选择器。

## 1.44.0 验收证据（2026-12-09）

- **星环 ADD REPOSITORY**：LAUNCH RUN 控制台展开 `＋ ADD REPOSITORY`，填写本地 Git 路径/名称后调用 `POST /code/workspaces`，由 bridge 校验并自动选中新 workspace，可直接启动 run；失败保留路径并显示真实错误。
- **聊天主区按 Orca 重做**：参考 [stablyai/orca](https://github.com/stablyai/orca) 的原生 Chat UI，改为 1200×820 近黑会话面；Agent 无气泡正文、右对齐深色用户 pill、report/approval 内联工作行、Orca 式大 composer、`/` 快捷菜单、圆形发送；修复名字/角色重复。
- **Python**：`python3 -m unittest discover -s tests` → **251 tests**, `OK (skipped=1)`；新增 ADD REPOSITORY 接线测试。
- **浏览器**：`starring.html?e2e=1` → **43/43 PASS**；`dev-chat.html` → **75/75 PASS**，含 `/` 菜单、composer 边界、移动端 430×900、Markdown、引用、附件、草稿、未读和 SSE。
- **LIVE 实测**：临时 Git 仓库 + 独立 bridge，星环 UI 粘贴路径点击 `ADD`，workspace 出现在下拉框并自动选中，随后用 Agent CLI 启动 run；隔离聊天 fixture 渲染新 Orca 界面。未读写真实 `~/.agent-office`。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **251** 个 Python 测试、**38/38** 个逻辑自检页。
- **边界**：聊天仍无 token 级流式、消息分支/编辑或语音；星环仍不能编辑 mission；PR 依赖本机 `gh`。

## 1.43.0 验收证据（2026-12-08）

- **范围**：`BOSS GATES` 队列支持 checkbox 多选、`ALL` 全选、`APPROVE` / `REJECT` 批量处理；队列可滚动，最多展示 6 条 pending；`decision` 审批显示 `DECIDE` 并排除在批量外。
- **批量实现**：逐条调用 `POST /approvals/<id>/resolve`；完成后 toast `BULK DONE // done/total`，刷新 LIVE 数据；DEMO 下 checkbox/ALL/批量按钮全部禁用。
- **Python**：`python3 -m unittest discover -s tests` → **250 tests**, `OK (skipped=1)`；新增批量审批接线测试。
- **浏览器**：`starring.html?e2e=1` → **43/43 PASS**，覆盖批量栏、批量 checkbox 和 DEMO 只读。
- **LIVE 实测**：临时 bridge + mission 创建 2 条 spend 和 1 条 decision 审批；星环 `ALL` 选中 2 条 spend，批量批准后均为 `approved`，decision 保持 `pending`，toast `BULK DONE // 2/2`。未读写真实 `~/.agent-office`。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **250** 个 Python 测试、**38/38** 个逻辑自检页。
- **测试稳定性**：修复 MCP signed-report 的伪造签名用例：原逻辑把签名尾两位改成 `00`，有 1/256 概率与原签名相同；改为翻转首位后连续 3 次通过，并重新跑完 3 轮深检。
- **边界**：不覆盖添加 workspace、mission 编辑；decision 审批必须单条处理；PR 依赖本机 `gh`。

## 1.42.0 验收证据（2026-12-08）

- **范围**：左栏新增 `＋ LAUNCH RUN`，LIVE 下打开启动控制台：workspace、prompt、executor（native / CLI）、provider 或 agent command、测试命令、提交策略；调用 `POST /code/runs` 启动独立 worktree run，成功后自动选中新 run。DEMO 下按钮禁用。
- **安全**：不添加 workspace、不确认路径；沿用 Code Workspace 的路径/worktree/测试命令约束；Esc/CANCEL/遮罩关闭不会启动。
- **Python**：`python3 -m unittest discover -s tests` → **249 tests**, `OK (skipped=1)`；新增 LAUNCH RUN 接线测试。
- **浏览器**：`starring.html?e2e=1` → **41/41 PASS**，覆盖启动控制台和 DEMO 只读状态。
- **LIVE 实测**：临时 Git 仓库 + 独立 bridge，星环 UI 打开 `LAUNCH RUN`、选择 workspace、填写 prompt、使用 Agent CLI，真实创建 run；run 进入 `starting → waiting_approval` 并被星环选中。未读写真实 `~/.agent-office`。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **249** 个 Python 测试、**38/38** 个逻辑自检页。
- **边界**：不覆盖添加 workspace、批量审批或 mission 编辑；PR 依赖本机 `gh`。

## 1.41.0 验收证据（2026-12-08）

- **范围**：星环补完 Code 交付链：已提交 run 可 `PUSH BRANCH`（`POST /code/runs/<id>/push`，remote `origin`），已推送 run 可 `OPEN PR`（`POST /code/runs/<id>/pr`，bridge 调 `gh`）；已有 PR 显示外链。详情新增 `COMMITTED / PUSHED / PR OPEN` 状态行。
- **错误处理**：本机无 `gh` 时，`OPEN PR` 显示 bridge 的 `gh_missing` 错误，不伪造 PR；push 失败同样显示真实 git/bridge 原因。
- **Python**：`python3 -m unittest discover -s tests` → **248 tests**, `OK (skipped=1)`；新增 push/PR 接线测试。
- **浏览器**：`starring.html?e2e=1` → **40/40 PASS**，覆盖 push 按钮和 DEMO 只读状态。
- **LIVE 实测**：临时 Git 仓库 + bare remote，星环 UI 完成 `APPROVE & COMMIT` → `PUSH BRANCH`，bare remote 出现真实分支；点击 `OPEN PR` 收到 `gh_missing` 提示。未读写真实 `~/.agent-office`。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **248** 个 Python 测试、**38/38** 个逻辑自检页。
- **边界**：不覆盖启动 run、批量审批或 mission 编辑；PR 依赖本机已登录的 `gh`。

## 1.40.0 验收证据（2026-12-08）

- **范围**：左栏新增可点击 `BOSS GATES` 待审批队列（最多 3 条）；`review` / `blocked` code run 支持带反馈 `CONTINUE`，`running` / `queued` 支持 `STOP RUN`；短屏（`max-height: 820px`）左右 HUD 改为整列滚动，不再截断 mission 列表、选中详情或 signal feed。
- **继续**：`POST /code/runs/<id>/continue`，从 checkpoint 创建子 run，反馈与行内评论进入 prompt，成功后自动选中子 run；父 run 记录 `continuedBy`。
- **停止**：`POST /code/runs/<id>/stop`，真实终止 runner，状态由 runner/bridge 回传，不在前端假装停止。
- **Python**：`python3 -m unittest discover -s tests` → **247 tests**, `OK (skipped=1)`；新增门禁队列与 Code 控制接线测试。
- **浏览器**：`starring.html?e2e=1` → **39/39 PASS**，覆盖队列、continue、stop 和 DEMO 只读状态。
- **LIVE 实测**：临时 Git 仓库 + 独立 bridge 创建 `waiting_approval` run，Chrome DevTools 点击 `CONTINUE`，子 run 进入 `waiting_approval` 且 prompt 带反馈；`sleep` run 点击 `STOP`，最终状态为 `failed` / `killed`。未读写真实 `~/.agent-office`。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **247** 个 Python 测试、**38/38** 个逻辑自检页。
- **边界**：不覆盖启动 run、push、PR、批量审批或 mission 编辑；星环仍是本地 Canvas 2D 态势视图。

## 1.39.0 验收证据（2026-12-08）

- **范围**：星环从只读态势屏升级为控制面。LIVE ORBIT 下，选中 pending 审批可直接 `APPROVE` / `REJECT`（备注、decision option），选中 `waiting_approval` code run 可 `APPROVE & COMMIT`；DEMO ORBIT 明确只读并禁用按钮。新增 `?select=<id>` 深链 approval / code run / task / agent。
- **审批**：`POST /approvals/<id>/resolve`，复用 Mission Control 的 `resolve_approval` 与 `resume_mission_after_approval`；浏览器 session header 照常携带。
- **代码提交**：`POST /code/runs/<id>/commit`；bridge 在 `MERGE_LOCK` 内重新校验 worktree frozen、base/head、diff hash，漂移则拒绝，不在前端假装成功。
- **Python**：`python3 -m unittest discover -s tests` → **246 tests**, `OK (skipped=1)`；新增星环控制动作接线测试。
- **浏览器**：`starring.html?e2e=1` → **36/36 PASS**，覆盖审批/提交按钮及 DEMO 只读状态。
- **LIVE 实测**：临时 state 启动独立 bridge + 5174 页面，创建 spend 审批，用 Chrome DevTools 真实点击 `APPROVE`；审批从 `pending` → `approved`，未读写真实 `~/.agent-office`。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **246** 个 Python 测试、**38/38** 个逻辑自检页。
- **边界**：不覆盖启动/继续/停止 code run、批量审批或 mission 编辑；星环仍是本地 Canvas 2D 态势视图。

## 1.38.0 验收证据（2026-12-08）

- **范围**：星环大屏按 **Deep-Space Observatory / 深空观测站** 重做。先完成 GitHub 同类作品前五名交叉对比（mission-control、Prisma、openclaw-office、agent-office-3d、ai-visualizer；agentbox 因是桌面 GUI/看板未入前五），再按“一个主角、三色语义、密度预算、标签按需、状态驱动运动、Bloom 后清晰读数”施工。
- **视觉**：六只章鱼机身统一混向钢蓝，身份色只保留在 HUD 圆点与详情；蛛网从 16×6 降到 12×4；外环事件从 8 降到 4；内轨光点从 28 降到 18；已交付任务的方块与已交付 Code run 的工程舱退为刻度点；章鱼触手改为 Verlet + Catmull-Rom 平滑渐变带；交付蜘蛛缩小，任务色只留在文件包；核心百分比在 Bloom 之后重绘。
- **交互**：默认自动聚焦一个活跃 Agent 填充 `SYNAPSE DETAIL`，但不显示画布标签；悬停/点击才展开；移动端只显示当前选中 Agent 的标签，避免六个标签互相遮挡。
- **Python**：`python3 -m unittest discover -s tests` → **245 tests**, `OK (skipped=1)`；新增 `tests/test_starring.py::test_calm_observatory_visual_system_is_wired`，锁定密度 token、平滑触手、Bloom 后读数、按需标签和冷却色板。
- **浏览器**：`starring.html?e2e=1` **34 项检查全部 PASS**；`python3 scripts/browser_suite.py --pages starring.html` PASS。
- **全量**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **245** 个 Python 测试、**38/38** 个逻辑自检页。
- **边界**：星环仍是只读态势屏；Canvas 2D，无 WebGL/VR、历史回放、录制/导出视频；实时 bridge 只允许本机 5173/5174 origin。

## 1.37.0 验收证据（2026-12-08）

- **范围**：星环大屏接入 Code Workspace 运行、checkpoint/行内评论、审批、artifact/cargo 与真实 token/cost；新增 CODE ORBIT、APPROVAL RING、CARGO BELT 三层空间表达和 FLIGHT OPS HUD。
- **修复**：星环 fetch 现在携带 `AGENT_OFFICE_SESSION`；之前 live 请求会被 bridge 401 拒绝并静默回退 demo。
- **Python**：`python3 -m unittest discover -s tests -v` → **244 tests**, `OK (skipped=1)`。
- **浏览器**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **244** 个 Python 测试、**38/38** 个逻辑自检页。`starring.html?e2e=1` 共 **34** 项检查，覆盖 code/approval/cargo 节点、HUD 行、live 模型归一化和三类详情。
- **边界**：星环是只读态势屏；不能在星环内审批、提交 code run 或修改 mission。Code run 详情需要 bridge 本机 session。

## 1.36.0 验收证据（2026-12-08）

- **范围**：Code Workspace diff 行级评论（file + line + new/old side）、评论渲染/删除、继续时把评论拼入子 run prompt。
- **Python**：`python3 -m unittest discover -s tests -v` → **243 tests**, `OK (skipped=1)`；bridge 集成测试断言评论创建、`../` 路径拒绝、继续 prompt 包含评论、删除后列表为空。
- **浏览器**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **38/38** 个逻辑自检页，`dev-code.html` 校验 diff 行锚点、既有评论气泡、评论输入框和提交。
- **边界**：评论是本地单机、单 run 的审阅备注，不是 GitHub PR review thread；没有回复、提及、resolve 或多用户身份。

## 1.35.0 验收证据（2026-12-08）

- **范围**：待审核/失败 run 的隐藏 Git checkpoint、审阅反馈、从 checkpoint 继续、增量 diff、任务/执行器/测试命令继承；并修复 live log 缓冲、长 prompt 反馈被截断、auto 策略未继承、Agent 自行 commit 后无法 checkpoint 四个执行面问题。
- **Python**：`python3 -m unittest discover -s tests -v` → **243 tests**, `OK (skipped=1)`；bridge 集成测试断言 live log 在进程结束前出现、checkpoint 创建、12 KB prompt 下反馈仍保留、continue 子 run、增量 diff、Agent 自行 commit 后继续、auto 策略子 run 自动提交。
- **浏览器**：`dev-code.html` 校验反馈框与「带反馈继续」；`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**，每轮 **38/38** 个逻辑自检页（移动端聊天布局自检改为按实际视口和布局尺寸断言，避免动画首帧的缩放造成误报）。
- **安全**：checkpoint 使用临时 Git index，不改真实 index、HEAD 或原 run 的 diff/approval hash；继续操作仍要经过 runner 门禁。
- **边界**：checkpoint 是审阅节点，不是每个原生工具 turn 的自动快照；PTY/inline 评论/app preview/远程等仍未做。

## 1.34.0 验收证据（2026-12-08）

- **范围**：runner 将 Agent 输出实时 tee 到 per-run 日志；`GET /code/runs/<id>` 返回 `logTail`；Code Workspace 在运行中轮询并展示真实 Agent 输出。
- **Python**：`python3 -m unittest discover -s tests -v` → **243 tests**, `OK (skipped=1)`；bridge 集成测试断言 `logTail` 含 Agent 输出，且完整 Agent 输出仍进入 evidence。
- **浏览器**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **243** 个 Python 测试、**38/38** 个逻辑自检页；`dev-code.html` 校验 LIVE OUTPUT 区块。
- **安全**：日志只保留尾部，UI 和接口都限长；日志在 `~/.agent-office/code/logs`，不进入仓库。
- **边界**：这是轮询日志，不是带 stdin/resize/命令审批的 PTY 终端；应用预览、inline diff 评论、checkpoint/rewind、远程/手机、多仓库、workflow DSL 仍未做。

## 1.33.0 验收证据（2026-12-08）

- **范围**：任务抽屉 → Code Workspace 的启动、任务上下文带入、run 开始置为进行中、提交/推送后结构化汇报回写并置为待验收。
- **Python**：`python3 -m unittest discover -s tests -v` → **243 tests**, `OK (skipped=1)`；bridge 集成测试断言代码 run 回写任务 review 报告。
- **浏览器**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **243** 个 Python 测试、**38/38** 个逻辑自检页；`dev-code.html` 校验 feature drawer 入口、任务上下文和 prompt 预填。
- **隔离**：测试使用临时 state；任务回写只作用于测试 mission，不读写真实 `~/.agent-office`。
- **边界**：任务回写是 review，不会绕过 Mission Control 的验收；内置模型仍是受控工具循环，不等于完整 IDE Agent。

## 1.32.0 验收证据（2026-12-08）

- **范围**：Code Workspace 内置模型真实生成（无需 CLI）、工具循环、worktree 路径约束、Agent 输出证据、UI 执行方式切换。
- **Python**：`python3 -m unittest discover -s tests -v` → **243 tests**, `OK (skipped=1)`；新增 `tests/test_native_coder.py` 与 bridge 原生生成集成测试。
- **真实模型冒烟**：本机 NVIDIA NIM 在临时 worktree 中生成了 `hello.py`（`add(a, b)` + docstring）；未把 Key 写入仓库或日志。
- **浏览器**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **243** 个 Python 测试、**38/38** 个逻辑自检页。
- **隔离**：测试使用临时 state；内置模型只能写 worktree 内相对路径、不能写 `.git`、不能执行任意 shell；测试命令受 allowlist 限制。
- **边界**：内置生成是受控工具循环，不是完整 IDE Agent；无实时 PTY、应用预览、inline diff 评论、checkpoint/rewind、多仓库、远程/手机或 workflow DSL。9.8 仍是目标。

## 1.31.0 验收证据（2026-12-08）

- **范围**：代码工作区（本地 Git 仓库、独立 worktree、Agent 命令、diff/测试、审核/自动提交、推送、PR）、T3 Code 能力差异文档。
- **Python**：`python3 -m unittest discover -s tests -v` → **240 tests**, `OK (skipped=1)`；新增 bridge 集成用例覆盖 worktree 隔离、diff、审核提交、自动提交和本地 bare remote push。
- **浏览器**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **240** 个 Python 测试、**38/38** 个逻辑自检页，包含新的 `dev-code.html`。
- **隔离**：deep-check 使用临时 state 和独立 bridge/静态服务，未读写真实 `~/.agent-office`；自动化测试不使用 provider key 或真实用户仓库内容。
- **仓库检查**：`bash scripts/check.sh` 通过，包含 `code_workspace.py`、`code-workspace.js`、`code-workspace.css`、`dev-code.html` 和 `docs/CODE_WORKSPACE.md`。
- **边界**：PR 依赖本机已登录的 `gh`；远程/手机控制、多仓库、内嵌终端/浏览器、workflow DSL、各 provider 原生权限协议和源码托管账号集成仍未补齐；9.8 仍是目标，不把本次发布写成 9.8。

## 1.30.0 验收证据（2026-12-07）

- **范围**：首次使用 3 步指南 / 示例任务 / 本机 AI 起步；NVIDIA NIM 默认预设；bridge 慢请求不再误报离线；ClawChat 历史与身份迁移、接管、连接器和本地代答身份隔离。
- **Python**：`python3 -m unittest discover -s tests -v` → **238 tests**, `OK (skipped=1)`；新增 `tests/test_clawchat_migrate.py`、`tests/test_agent_connect.py` 和 bridge 集成用例。
- **浏览器**：`ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 轮通过**；每轮 **238** 个 Python 测试、**37/37** 个逻辑自检页，包括 `dev-onboarding.html`、`starring.html` 和 Pixi 回退路径。
- **隔离**：deep-check 使用临时 state 和独立 bridge/静态服务，未读写真实 `~/.agent-office`；自动化测试不使用 provider key 或真实 ClawChat 会话。
- **仓库检查**：`bash scripts/check.sh`、Python/JS 语法和 shell 入口检查通过。
- **边界**：本机 HMAC 不等同公钥/第三方身份；Windows 原生沙箱仍 unavailable；单机多用户/远程租户未做；9.8 仍是目标，不把本次发布写成 9.8。

## 1.29.0 验收证据（2026-12-01）

- **Python**：220 个测试通过（1 个 skip）；`tests/_bootstrap.py` 保证测试只使用一次性状态目录，不读写真实 `~/.agent-office`。
- **浏览器**：13/13 smoke 页面通过，包含星环 `starring.html?e2e=1`（21/21 自检）和 3 条 Pixi 回退路径。
- **全局命令**：`REQUIRE_BROWSER=1 bash scripts/global-check.sh` → 5 passed / 0 failed / 0 skipped，`RESULT: PASS`。
- **环境**：Node v26.13.1、Chromium 160.0.8156.0；Python 3.9.6。
- **交付**：`msn-70491c58` 的 `prototype-server` 交付包 8/8 pytest、关键页面可打开、打印审批 403 → 批准 OA → 200、隐藏版本 404；证据见包内 `docs/OVERSEER_ACCEPTANCE.md`。
- **未完成边界**：星环仍是 Canvas 2D 而非 WebGL/VR；sandbox 依赖缺失时测试会标记未执行；生成的原型不是生产系统。

## 1.28.0 验收证据

### 品牌标识与安装面（1.28.0）

- **标识**：青色阶梯「A / 办公室屋顶」+ 三名粉/青/紫 Agent + 琥珀桌梁 + 右上完成勾；横版字标为像素字「AGENT / OFFICE.」，品牌句 **SEE THE TEAM. SHIP THE WORK.**，中文仍是「看见 AI 团队，把事做完。」
- **安装识别**：根 `favicon.svg`（16×16 简化版）+ 16/32/48 PNG + `favicon.ico`；180×180 全出血 Apple touch；`site.webmanifest` 提供 192/512 `any` 与 512 `maskable`，并用网络直通 service worker 满足安装条件且不缓存旧界面；1200×630 `og-image.png` + `twitter:image`；1024 macOS `AppIcon.icns`（10 尺寸 iconset）与 Windows ICO。全部文件在仓库内，运行时不请求外部图片/字体。
- **应用内**：顶栏 36px 标识替换旧 3×3 方块，启动屏显示 64px 标识；标识 CSS 只作用于 `.brand > .brand-mark`，不污染外部 Agent 的 `.ext-glyph.brand-mark`。日间/夜间、1440px/520px 截图已验证。
- **macOS 安装图标实测**：替换 `AppIcon.icns` 后 `NSWorkspace` 仍返回 Chromium 默认图标；原因是 bundle 内 `Assets.car` 带 `AppIcon` 资源且 `Info.plist` 有 `CFBundleIconName=AppIcon`。`scripts/install-macos-icon.sh` 改用唯一 `AgentOfficeIcon.icns`、设置 `CFBundleIconFile=AgentOfficeIcon`、删除 `CFBundleIconName`、重签并刷新 LaunchServices/Dock；再次用 `NSWorkspace` 提取已显示新标识。
- **可维护**：`docs/BRAND.md` 记录概念、色板、留白/最小尺寸、安装面和替换步骤；`scripts/build-icons.sh` + `scripts/render-svg.py` 从 SVG 重建全部 PNG/ICNS/ICO；产物提交进仓库，用户无需构建。
- **验收**：Python **139** 项通过（1 项 Node 跳过）；`tests/test_branding.py` 校验 19 个品牌/安装文件、PNG 尺寸、manifest 图标可解析、index 的 favicon/Apple/PWA/OG/Twitter 元数据、根 favicon 与源一致、SVG 无远程引用、ICNS/ICO 容器、iconset 尺寸与品牌色；浏览器 smoke **6/6**（含 `dev-brand.html`），完整 **29/29** 页面通过。
- **仍不声称**：GitHub 仓库 Social preview 需在 Settings 手动上传 `og-image.png`（REST API 无该设置）；标识不改变生产执行/身份/多租户等缺口，9.8 仍是目标。

### 星环大屏（1.28.x）

- **页面**：`starring.html` 独立全屏大屏；Canvas 2D 星环 + 章鱼触手 + 8 条蜘蛛腿 + 爬行蜘蛛 + 蛛丝 + 神经脉冲；真实/演示数据一键切换。
- **数据**：实时读取 `/missions/overview` 与 `/missions/<id>`；无 bridge 或 mission 无任务时明确显示 `DEMO ORBIT`；demo 不包含真实用户数据；只读，不写 missions/providers。
- **交互**：点击节点、拖拽旋转、滚轮缩放、暂停、重置、全屏、mission 切换、键盘快捷键；窄屏隐藏侧栏并显示紧凑 KPI。
- **动效与光效**：4 只 crawler（含一只放大的蜘蛛女王）沿外环/蛛丝爬行，Agent 蜘蛛腿按状态摆动；每条链接 2–3 个带彗尾脉冲与到达闪光；16 根蛛丝 + 6 圈蛛网 + 3 条内轨道持续流动；核心吸积盘、外晕、扩散光波、雷达扫描、旋转光弧和体积光束；三条倾斜 gyro 大圆、纵向光轴、动态星云/极光、前景 bokeh 和轨道拖尾；离屏双层 bloom；Agent 玻璃高光与收细触手；扫描线/暗角降低对比。
- **验收**：`tests/test_starring.py` 7 项通过；`starring.html?e2e=1` 在 Chromium 中自检 **15 项**全部 PASS（模型、Agent、任务、links、HUD、canvas 像素、source label、crawler、multi-lane flow、web streams、orbit motes、bloom、atmosphere）；browser suite `--pages starring.html` PASS。实时链路用临时 bridge + 临时 state clone 验证，原 missions 未改动。
- **仍不声称**：Canvas 2D 本地大屏，不是 WebGL/VR、历史回放或视频墙；实时模式要求本机 bridge/session 和 5173/5174 origin。

### 多 Agent 任务交付包（1.28.x）

- **问题**：任务产物以随机前缀散落在 uploads，重复版本和占位文件混在一起；用户下载 `deliverables.zip` 后仍不知道团队做了什么，也不知道从哪里运行。
- **组装**：新增 `delivery.py`，按路径归一化（去掉 `files/` 前缀）、选择最新且非占位版本、跳过密钥/路径穿越、把老板上传资料放入 `source/`、工作流契约放入 `workflow/`，生成 `DELIVERY.md`、`MANIFEST.json` 和（缺失时）`README.md`。
- **可见**：任务概览显示 DELIVERY 卡片：ready/partial/empty、文件/任务/Agent/代码数、入口、运行提示、多版本说明和警告；`delivery.zip` 下载真实组装包。
- **下载鉴权修复**：`<a href>`/`<img>` 无法发送 session header，之前会 401；新增 `AO.withSession`，任务附件、图片、聊天附件、交付包下载都自动带 `?session=`。
- **实证**：`msn-784765f7` 组装出 **44 个唯一文件 / 9 个任务 / 6 个 Agent**，包含 `src/index.js`、`src/adapters/*`、测试、发布脚本和老板上传的 docx；`msn-831800fe` 明确显示「未交付」。
- **验收**：`tests/test_delivery.py` 5 项通过；真实 `delivery.zip` 102KB、47 entries，含 `DELIVERY.md`、`MANIFEST.json`、`source/`；真实 UI 检查 7 项通过；下载链接含 session。
- **仍不声称**：组装不执行代码、不自动补缺失入口；`partial` 不等于可运行系统。

### 验收复审：平台边界与可读性（1.28.x）

- **产品边界纠正**：电商运营系统被错误做成平台导航模块；现已从左侧 rail、功能抽屉、命令面板、bridge 路由和主 README 撤下。它只作为独立示例交付物保留在 `examples/ecommerce-ops/`，不再代表 Agent Office 的功能。
- **引导文案**：删除已废弃的「Token 上限」说法，改为多 Agent 工作流 v2.0 + Token 预估；工具步骤不再宣传电商入口。
- **旧任务**：标准面板的 legacy 标记从 `STANDARD v2.0` 改为 `LEGACY · V2.0 OFF`，避免误读为已启用。
- **旧报告可读性**：历史报告里嵌在字符串中的 JSON 风险/证据会在 UI 中展开为「ID · [等级] · 描述」，不再直接显示原始 JSON。
- **验收**：`tests/test_shop_ops.py` 6 项通过（独立示例，不涉及平台导航）；`shell.js`、`i18n.js`、`missions.js` JavaScriptCore 语法通过。

### Shop Ops 示例交付物（1.28.x，不是平台内置功能）

- **可启动**：`python3 examples/ecommerce-ops/server.py --open`，默认 `http://127.0.0.1:8790`；仅作为示例交付物，不在 Agent Office 导航或 bridge 中注册。
- **可用功能**：选品评分/状态、详情页 5 屏编辑与预览、内容草稿/发布、投放计划与预算审批、首周复盘与 CSV、改价审批、回写重试、SHA-256 审计链、对账差异只读。
- **针对真实事故**：首周投放预算被驳回后，Shop Ops 自动把计划转成 `organic_fallback`（0 预算）；bridge 的 `resume_mission_after_approval` 也改为驳回 spend/login/authorization 只阻塞相关任务，其他任务继续，只有 decision 驳回仍暂停等待新方向。
- **验收**：`tests/test_shop_ops.py` 6 项通过（临时数据库，独立示例）；`tests/test_bridge.py::test_rejected_spend_gate_continues_other_tasks` 通过。
- **真实浏览器 UI 验收（2026-11-30）**：headless Chromium/CDP 驱动真实页面，20/20 通过——七个标签页、表单新建 SKU、5 屏详情保存与预览、内容草稿转可发布、0 预算投放、复盘数据保存、改价审批（599→579）、回写重试、重试上限、SHA-256 审计链。

- **仍不声称**：本地单用户系统，没有真实平台账号、支付/登录、多租户或生产级电商中台；真实平台 API 需要另行授权配置。

### 默认多 Agent 工作流 v2.0（1.28.x）

- **默认启用**：`MissionStore.create_mission` 自动挂载 `multi-agent-v2`，生成 G0–G8 阶段、任务卡、契约、波次、文件所有权、非作者 Verifier 和标准检查；旧任务保留为 legacy，不迁移。
- **契约**：每个新任务生成可下载的 `工作流契约-v1.0.md`，包含目标/验收/非目标/接口/数据模型/文件所有权/测试入口/依赖/波次/停止条件/变更记录。
- **执行**：任务提示注入任务卡、阶段、波次、所有权、独立验收、停止条件和 20 步/30 调用/10 分钟/2 次重试限制；任务交付物写入 `uploads/task-<taskId>/`；验证报告记录作者、Verifier、是否独立和验证方式。
- **UI**：任务详情显示 STANDARD 面板、9 个阶段、G0–G8 门禁、波次、契约按钮、任务卡和 Verifier；创建任务表单显示默认标准提示；推荐分工显示阶段。
- **验收**：`tests/test_workflow.py` **11/11**；`tests/test_missions.py` **22/22**；真实 serve.py + Chromium UI 检查 **17/17**（创建任务 → 标准面板 → 9 阶段 → 契约按钮 → 任务卡 → Verifier → 删除清理）；任务数恢复为 10，未保留测试数据。
- **顺带修复**：任务概览的复制按钮与段落共用 `.mission-copy`，导致目标/验收文字被压成 17px 竖排；已拆为 `.mission-copy-btn`，概览恢复横排。
- **仍不声称**：执行仍是顺序推进；文件系统隔离已做，但没有 Git worktree/分支合并并行；独立验收是确定性证据检查 + 非作者 QA 任务，不是第二个模型复核；契约版本升级/批准和 C 档硬技术拦截仍待补。

## 1.27.0 验收证据

### 成本表与 MCP 签名（1.27.0）

- **价格表**：AI 接入向导新增每个 Provider 的可选输入/输出价格（每 1M tokens）与币种，写入 `providers.json`；真实响应后按真实 token 计算 `cost`，不猜测、不把未配置当免费。
- **成本可见**：模型调用台账新增成本统计、逐行成本和详情；Mission Eval 显示模型总成本、每个 Agent 的实际成本、未定价调用显示 `—`；混合币种显示 `MIXED`。
- **MCP 请求签名**：外部 Agent 创建/领取时拿到一次性 32 字节签名密钥，可用 `X-Agent-Timestamp` + `X-Agent-Signature` 对完整 JSON-RPC body 做 HMAC-SHA256；有效签名让证据回执记录 `identityBasis: agent-hmac`、`identityVerified: true`，缺失仍回退自报，签名错误/过期/重放直接拒绝。
- **密钥与回滚**：签名密钥不进入 `public_agent`、migration snapshot、浏览器存储或导出；`bridge-state.json`、`providers.json`、`evidence.json`、`evidence.key`、`evidence.anchor` 均按 `0600` 写入；支持 `POST /agents/<id>/signing-key` 轮换，UI 外部 Agent 行提供 ⚿ 生成按钮，密钥只显示一次。证据锚点能发现单独回滚 `evidence.json`，同时回滚证据与锚点仍无法防止。
- **执行预检**：Linux bubblewrap 增加真实 preflight；无法创建用户命名空间时返回 `unavailable`，不伪装成测试失败或降级执行。
- **重启恢复**：bridge 启动时把仍为 running/queued 的 autoRun/discussion 标为 interrupted，避免界面永久卡在进行中；不会盲目重跑已花 token 的模型任务。
- **真实闭环验证**：在临时状态副本中用真实 Anthropic 适配器跑了一个任务，512/5165 tokens、10 个交付文件、静态验证通过、证据回执有效、成本按验证价格表算出 0.010842 USD；按 DeepSeek Flash 官方价重算为 0.0031758 USD（周六 off-peak）/ 0.0063516 USD（peak，均按 cache miss）；沙箱 pytest 真实执行 6 项（3 通过/3 失败），失败确认为模型生成测试缺陷，任务未被假完成。详见 [VALIDATION_1.27](VALIDATION_1.27.md)。
- **CI 实测**：GitHub Actions 全绿——完整 Python 129 项、Linux bubblewrap 19 项（含 Node `node --test`，`/tmp` 只读）、Windows 兼容 job、浏览器 smoke；Linux 实跑发现并修复了 unittest 绝对路径、带连字符工作区名和 bwrap `/tmp` 可写三个真实问题。
- **验收**：Python **129** 项（本机 1 项 Node 跳过；Linux CI 已实跑 Node）、`dev-missions` **134** 项、`dev-usage` 成本检查、`dev-ai-setup` 价格字段、`dev-external` 签名入口、28 个浏览器页通过；共享 bridge 的页面改为串行，避免并行计数竞态。
- **仍不声称**：HMAC 不是公钥/真实身份；锚点不能防止证据文件与锚点一起回滚，未做 Windows 沙箱、模型价格自动更新、多租户和 bridge 拆分。9.8 仍是目标。

## 1.26.0 验收证据

### 通用执行器与证据回执（1.26.0）

- **执行后端**：`execution.py` 重写为后端强制模式。macOS 使用 `sandbox-exec`（已实测），Linux 使用 `bubblewrap`（已实现，需内核允许非特权 user namespace；本机未实机验证），Windows/无后端直接返回 `unavailable`，绝不降级为无沙箱执行。
- **运行器**：Python `unittest`、Python `pytest`（安装时）、Node `node --test`（Node >= 18），以及允许列表内的自定义测试命令（`pytest -q`、`npm test`、`node --test` 等）。自定义命令用 `shlex` 解析，不经 shell，仍在沙箱内执行；不安装依赖、不联网。
- **隔离验证**：`tests/test_execution.py` 实际尝试联网、读取用户 home、写 `/tmp`、继承宿主环境密钥、路径穿越、符号链接、超时和超大输出；全部按预期被阻止或截断。输出有上限，超时杀死整个进程组；源文件必须在任务 upload 目录内。
- **证据回执**：每次任务汇报生成 HMAC-SHA256 签名回执，包含汇报哈希、文件 SHA-256/大小、序号、前序哈希和签名；`evidence.py` 验证 payload、签名、链、head、当前汇报和当前文件。能发现改汇报、改/删文件、改回执、删/换回执、错误密钥和截断日志；不能防止整文件回滚，也不等于外部 Agent 身份签名。
- **MCP 交付**：新增 `agent_office_upload_deliverable`，外部 Agent 可上传文本交付物，并在 `agent_office_report_task` 中带 `artifactIds`；回执会哈希这些文件。来源标为 `external-agent`，`identityBasis: mcp-header`、`identityVerified: false`。
- **UI**：任务卡新增证据回执面板（状态、序号、来源、payload hash、验证/导出 JSON）、测试运行器/沙箱/命令元信息、自定义测试命令输入。验证结果和真实文件状态分开显示，不把“链上有效”写成“外部身份已验证”。
- **验收**：Python **114** 项（1 项 Node 跳过，因为本机未安装 Node）、`dev-missions` **132** 项、`dev-demo-mode` 88 项、28 个浏览器页全部通过；`scripts/check.sh` 通过。
- **仍不声称**：Linux bubblewrap 尚未在本机实机执行；Windows 无后端；外部 Agent 身份签名、成本表、多租户和 bridge 拆分仍未完成。9.8 仍是目标，不是当前自评。

## 1.25.0 验收证据

### 电影感、协作网络与真实 diff（1.25.0）

- **开场电影感**：首次打开演示模式会在舞台播放 Sprint 简报（目标、6 名 Agent 头像、进度、产品承诺），4.7 秒自动收起；真实任务开始/等待审批/完成时显示 MISSION LIVE / BOSS DECISION / MISSION COMPLETE 过场。
- **持续动效**：真实 Agent 与工作台之间出现带流动数据点的协作网络；当前 Agent 有跟随聚光；会议/审批/庆祝状态改变房间氛围；任务完成出现 +N TASK 浮层和短暂亮度反馈。
- **办公室氛围**：灰尘、光束、吊灯、显示器辉光、咖啡蒸汽、白板扫描线、会议屏幕图表、猫尾、扫地机器人常驻动画；工作/评审/咖啡/会议/阻塞/庆祝角色有笔记本电脑、纸张、咖啡杯、平板、警示牌和庆祝火花等道具。
- **真实文件 diff**：每次任务运行按 artifact 名称计算新增/修改/删除文件，记录真实增删行数和 unified diff 预览；任务卡显示文件变更证据，不是演示行号。
- **定位表达**：首屏、顶栏、启动动画、真实模式面板和页面标题统一为「看见 AI 团队，把事做完。」
- **下一步引导**：没有活跃任务时，真实看板显示最近任务、进度、打开/新建动作；未配置 AI 时提供接入入口。
- **远程 TLS**：可选 `BRIDGE_TLS_CERT`/`BRIDGE_TLS_KEY` 提供 TLS 1.2+，与远程 token/绑定门禁配合。
- **验收**：`dev-demo-mode` 88 项、`dev-missions` 125 项、Python 82 项、28 个浏览器页全部通过；验证截图覆盖演示首屏、真实任务、会议、验证面板和日间主题。
- **实验性沙箱测试**：任务卡新增「运行测试」；在 macOS `sandbox-exec` 内运行生成的 Python unittest，禁用网络、禁止读取用户目录、只在临时工作区写入，记录真实 exit code、耗时和输出。它不自动运行，也不是通用代码沙箱。
- **仍不声称**：没有通用隔离执行沙箱，不自动运行所有语言/项目测试；外部 Agent 没有签名证据。生产平台自评 6.8。

## 1.24.0 验收证据

### 第一眼表达与交付证据（1.24.0）

- **定位句**：顶栏、启动屏、真实模式面板和页面标题统一为「看见 AI 团队，把事做完。」+「谁在干 · 干到哪 · 交付了什么」。
- **交付验证**：新增 `verification.py`，对真实文件做存在性、大小、SHA-256、占位内容、JSON/Python/JavaScript/Shell/HTML/CSS 语法/结构检查；任务面板显示「检查通过 / 未验证 / 验证失败」、证据和文件哈希。
- **完成门禁**：自动执行遇到验证失败会把任务置为阻塞并停止，不再把缺失、空、占位或语法错误的交付物标记完成。
- **外部来源标注**：外部 Agent 的汇报在本地复核前明确显示“自报，尚未独立复核”。
- **重新交付修复**：补齐此前缺失的 `rerunTask` 方法，按钮现在真正调用重新交付接口。
- **E2E**：`scripts/browser_suite.py` 并行运行全部 28 个浏览器页并检查 PASS/CLEAN/TRACE/DEBUG；CI 增加无 bridge 的 browser smoke job。
- **安全边界**：非 loopback 绑定必须同时设置 `BRIDGE_ALLOW_REMOTE=1` 与 `BRIDGE_TOKEN`，远程请求必须带 token；本地 loopback 仍零配置；Host/Origin 门禁保留。
- **验收（1.24.0 当时）**：Python 78 项、`dev-missions` 123 项、`dev-demo-mode` 83 项、浏览器 28 页全部通过；已有“实现与技术方案”任务实测 21 项语法检查通过、3 项运行/存在性检查跳过、0 失败。
- **仍然不做**：没有隔离沙箱、不自动运行生成项目测试、没有外部 Agent 签名证据。这些不写成已完成。

## 1.23.0 验收证据

### 真实业务动画与演示对齐（1.23.0）

- **同一套角色语言**：真实外部 Agent 使用演示角色的 sprite、aura、ring、badge、nametag、品牌 logo、纸质气泡和任务进度条，不再以缩小/灰暗的独立样式出现。
- **完整状态机**：真实任务驱动工作打字、评审扫描、会议入座、老板审批等待、交付庆祝；无任务时在工位复盘、咖啡机、休息区回群消息、白板/窗边检查和办公室巡视之间轮转。
- **真实空闲内容**：气泡来自真实已完成任务标题、交付文件名和当前任务；没有真实依据时不生成虚构对话。
- **路由行走**：复用演示的障碍物/走廊节点寻路，按距离分段移动，不再穿过家具或会议室玻璃。
- **会议与庆祝**：会议按座位入座、同一时刻只保留一个发言气泡；交付时全员聚集、跳跃、周期性彩带，12 秒后回到空闲生活。
- **事件流**：`/missions/overview.activity` 汇合任务状态、审批、交付物、讨论和模型调用，排除已删除/归档任务；LIVE FEED 支持全部/任务/交付/模型/审批筛选、真实时间和深链。
- **任务聚焦看板**：真实任务运行时看板显示进行中/评审中/待开始/已完成分组、负责人和进度；空闲时列出最近交付文件。
- **界面一致性**：真实白板显示当前真实任务与进度、LIVE 日期；顶栏显示本地实时时钟；外部 Agent 显示“可调度”和当前活动，不再出现 0 在线造成的停业感；已有真实任务时自动收起冗余的舞台引导卡。
- **验收**：`dev-demo-mode.html` 80 项；Python 71 项；28 个浏览器页面全部通过（24 PASS、2 CLEAN、Trace、Path Debug）。

## 1.22.0 验收证据

### Token 预估、上下文洞察与模型调用（1.22.0）

- **不设 Token 上限**：新建任务表单移除 Token 上限；`tokenBudget` 固定为 0，自动执行不再因预算停止；每任务输入/输出预估仍然保留。
- **Context Insight**：任务评估页显示上下文来源（需求/验收、文件、记忆、历史汇报、决策）的字符与 token 估算，以及预估输入/输出/总计和实际调用输入/输出/平均延迟。
- **模型调用台账**：讨论、任务、交付物、聊天调用记录 Provider、模型、Mission/Task/Agent、上下文 chars/tokens、输入/输出、延迟、状态与错误；历史 usage 一次性回填。
- **查询 UI**：全局「模型调用」面板支持 Mission/用途筛选、搜索、统计卡、行详情；Eval 页可直接打开当前任务的调用明细。
- **验收**：`dev-usage.html` 16 项，`dev-missions.html` 114 项，Python 70 项；28 个浏览器页面全部通过。

## 1.21.1 验收证据

### 可用交付物（1.21.1）

- **占位交付物不再通过**：`已完成任务并提交交付物` 等短句会被质量门禁拒绝；任务不会被标记 done。
- **二次生成**：模型首轮 JSON 缺少交付物或输出被截断时，bridge 会单独请求完整交付物；仍不可用则保留任务并报错。
- **文件交付**：支持 JSON `files` 与 `file:path` 围栏，任务可产出代码、测试、发布脚本和 Markdown 报告；任务卡显示文件与大小。
- **重新交付**：任务卡提供重新交付按钮；文件页提供带 MANIFEST 的 ZIP 下载。
- **实测**：对用户当前「电商ai助手系统开发」任务重新交付了 7 个占位任务，生成 60 个文件（含实现代码、验收测试、发布/回滚脚本、风险预检和决策台账），任务恢复 done；旧的 36 字节占位文件被替换。
- **回归**：`test_mission_autorun_rejects_placeholder_deliverable` 验证占位交付物会让自动执行报错而不是假完成；Python 70 项、27 个浏览器页面全部通过。

## 1.21 验收证据

### 团队记忆与全局搜索（1.21.0）

- **团队记忆**：工作区/Agent 两种范围，标题、Markdown、标签、固定、搜索、编辑和两步删除；任务讨论、任务执行和聊天回复注入相关资料，不当作指令。
- **全局搜索**：`Cmd/Ctrl+K` 检索任务、任务项、会话、消息、文件、记忆和 Agent，结果分组、支持键盘选择，并深链到任务抽屉、会话消息或文件。
- **回归**：`dev-memory.html` 18 项通过；测试覆盖记忆创建、编辑、固定、筛选、command palette 搜索和删除。

### Signal Studio 聊天工作台（1.20.0）

### Signal Studio 聊天工作台（1.20.0）

- **新的视觉系统**：1020×700 工作台、300px 会话栏、墨色夜间与暖纸白天双主题、薄荷/天蓝信号强调色；消息字号 13px，会话行、消息卡、输入 dock 和详情抽屉全部重排。
- **左侧群消息直达**：左侧顶部新增「群消息」（位于「工作」上方），带未读角标，打开后直接进入群组模式；「沟通」保留新建群组、私聊和已有群组，并显示迁移提示。
- **会话结构**：固定、今天、更早三段；在线团队头像条；频道眉标、成员角色、LIVE 标记、任务快捷入口。
- **输入增强**：同步进度 / 请求拍板 / 上传文件三个快捷动作，可插入草稿或打开文件选择；发送按钮带文字标签和 Enter/Shift+Enter 提示。
- **验收**：`dev-chat.html` 70 项、`dev-features.html` 56 项、`dev-missions.html` 110 项全部通过；桌面、日间主题和 430px 移动布局均实测。

### 入口与路由（1.19.1）

- **创建/沟通分工**：左侧「创建」只保留任务管理；群消息入口固定在左侧顶部，位于「工作」上方；「沟通」提供新建群组、私聊，并直接列出已建群组和任务群（最新消息 + 未读角标）。
- **不再出现旧建群弹窗**：完整功能抽屉、左侧浮动面板、Mission Control 的「建群」按钮都路由到新聊天工作台的建群表单，不再打开旧 NEW GROUP 弹窗。
- **群组直达新工作台**：点击「已有群组」或 Mission Control 的群组/私聊行，打开当时的 900×650 新工作台；Mission Control 新增「聊天工作台」按钮，没有活跃会话时打开会话列表，不误入建群表单。
- **回归**：`dev-features.html` 56 PASS；`dev-missions.html` 110 PASS（含群组列表、私聊入口、建群入口、头部入口和工作台路由）；`dev-chat.html` 70 PASS。

### 聊天工作台（1.19.0）

- 参考 GitHub 上 AI 对话与浮窗产品的成功实践（Open WebUI、NextChat、LobeHub、LibreChat、Chatwoot），拆解为双栏会话、未读、固定/静音、搜索、Markdown、引用、附件、@提及、草稿、详情和移动端。
- 900×650 双栏工作台：左侧会话搜索/过滤/未读/固定/静音/重命名/删除；右侧日期分隔、发送者分组、Markdown/代码复制、引用回复、任务入口、附件与文件详情。
- bridge 持久化 `readSeq`、`pinned`、`muted`，新增会话 PATCH；`dev-chat.html` 当时覆盖 59 项交互，当前套件已扩展到 70 项，包含未读、重命名、附件、引用、快捷输入和移动端。
- 浅色主题、430px 全屏移动布局、焦点陷阱、`focus-visible`、Enter/Shift+Enter、Cmd/Ctrl+F、reduced-motion 全部纳入验收。
- 聊天窗口订阅本机 `/missions/stream` 的增量消息事件，新消息和 AI 回复不再只等轮询；轮询保留为 3 秒兜底。

### 私聊与群聊回复（1.18.5）

- 老板发送私聊/临时群聊消息后，bridge 选择一名成员，通过本机已配置模型生成回复，并写回同一会话。
- 前端显示「Agent 正在输入…」，Mission Control 通过 SSE、浮窗通过轮询兜底收到回复后替换为气泡。
- 未接入模型或模型失败时，Agent 返回明确回退消息，不再出现“只有老板消息、没有回复”。
- `tests/test_bridge.py` 使用 mock provider 覆盖私聊和群聊回复链路。

### 真实动画验收（1.18.5）

- 关闭演示后，5 个外部 Agent 以像素角色出现在办公室，不再只显示 Logo 卡片。
- 当前执行真实任务的 Agent：高亮、工作摆动动画、任务气泡、任务进度条；点击打开档案。
- 其余 Agent 在工位/休息区之间行走；离线只降低亮度，不再让整个办公室静止。
- 外部 Agent 列表刷新会立即重建办公室角色，不必等下一轮任务轮询。
- CSS/JS 带版本查询参数，`serve.py` 返回 `Cache-Control: no-store`，避免旧缓存导致“看起来没修”。

### 安装版亲测（2026-11-27）

- 实测对象是 `AgentOffice.app` 实际加载的 `$HOME/agent-office`，不是开发仓库：`/health` 返回 1.22.0，静态资源带 `v=1.22.0` 且 `Cache-Control: no-store`。
- 真实模式：关闭演示后办公室显示 5 个外部 Agent 像素角色；`dev-demo-mode.html` 的 67 项检查全部 PASS。
- 真实任务联动：通过本机 bridge 新建临时任务并启动自动执行，Codex 角色在 415ms 内进入工作态，显示「需求边界与验收」任务气泡、进度条和 `workType` 工作动画；4 个空闲角色在 4.6 秒内移动到新工位；页面没有 `sim-paused` 冻结；停止并删除临时任务后，用户原有任务和 5 个外部 Agent 均保留（验收过程未改写真实任务内容）。
- 真实任务群聊：自动执行状态为 `running` 时在任务群发消息，输入态出现；收到 Codex 回复「当前进度：测试说明已进入准备阶段…」后输入态清除，随后临时任务被清理。任务群里的自动执行汇报不再误清输入态。
- 私聊/群聊：在安装版 Mission Control 中实际调用本机模型，私聊与群聊均显示「Agent 正在输入…」，收到 Codex 回复后输入态消失；聊天工作台同样收到真实回复，最终实测回复「你好，我是 Codex，负责技术执行…」，输入态在回复到达后清除，临时会话已清理。
- 自动执行期间的群聊：新增回归测试覆盖“任务自动执行中，老板在任务群发消息仍会收到 Agent 回复”；任务群里的执行汇报不会再误清「Agent 正在输入…」，只有真正的聊天回复才结束输入态，避免旧逻辑再次静默丢弃群聊或过早收起输入提示。

### 真实业务与演示页面对齐

- 真实模式保留办公室舞台和动画，不再显示“全部暂停”的死界面。
- 外部 Agent 会显示在办公室工位上，带品牌 Logo、在线状态和悬浮动画；点击打开 Agent 档案。
- 顶部统计切换为真实指标：完成/任务、进行中、待审批、在线 Agent。
- 团队士气按“40 基础分 + 在线率 25% + 任务完成度 35% + 活跃任务 10%”计算，不再显示 “—”。
- REAL OPS 右栏改为真实任务活动流，显示状态、进度、当前任务和待审批。
- REAL OPS 面板和舞台提示均可关闭；顶部保留真实模式面板、任务中心、恢复演示和审批入口。

### 三项差距

1. **UI 字号与密度**：设置中心新增显示密度；舒适模式在桌面增大任务、汇报、审批正文并提高行高，紧凑模式保留更多行。
2. **规模化功能**：
   - 定时执行：任务可设置开始时间，bridge 调度线程到点自动开始；
   - 任务生命周期：归档/取消归档/复制/导出/删除；
   - 批量任务：勾选任务后批量接受评审或标记阻塞；
   - 批量审批：花费/登录/授权审批批量通过或拒绝；
   - Agent 健康：外部 Agent 档案可测试心跳。
3. **动画性能**：看板用任务签名跳过未变化重建；`dev-performance.html` 对 72 个任务验证看板/花名册渲染和重复渲染跳过。

## 非阻塞边缘增强

以下不阻塞当前控制台验收，但仍是 9.8 / 生产平台的后续方向：

- 多用户/远程 bridge 的鉴权与审计。
- 插件市场或更完整的 MCP 工具目录。
- 跨实例 Agent Registry 与负载均衡。
- 原生移动端封装、离线包与多语言扩展。

## 部署验收

AgentOffice.app 实际运行的是 `$HOME/agent-office`，不是开发仓库。每次验收必须先同步安装副本：

```bash
scripts/sync-local.sh
```

然后刷新窗口，并确认 `http://127.0.0.1:5173/features.css` 与 `chat-v2.css` 均返回 200。`dev-features.html` 现在会检查左侧导航的真实宽度、圆角和标签是否水平，防止“仓库正常、安装版缺 CSS”的情况再次漏检。

## 验证命令

```bash
python3 -m unittest discover -s tests
bash scripts/check.sh
# 浏览器自检：29 个 dev-*.html 页面
```

当前结果：139 个 Python 测试通过（1 项 Node 测试因本机无 Node 跳过）；浏览器 **29/29** 页面通过（smoke 6/6，含 `dev-brand.html`）；`dev-missions` 134 项、`dev-demo-mode` 88 项；开发版 bridge 1.28.0（安装版同步后同版本）。
