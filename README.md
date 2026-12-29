<p align="center">
  <img src="assets/brand/agent-office-logo.png" alt="Agent Office：看见 AI 团队，把事做完" width="560">
</p>

# Agent Office

**产品文档：** [English](README.en.md) · [快速开始](#快速开始) · [使用指南](docs/GUIDE.md) · [外部 Agent 配对](docs/PAIRING.md) · [模型 API](docs/PROVIDERS.md) · [代码工作区](docs/CODE_WORKSPACE.md) · [多 Agent 编排](docs/ORCHESTRATION.md) · [任务工作台](docs/MISSIONS.md) · [一人公司](docs/COMPANY_OS.md) · [Workbench](docs/WORKBENCH.md) · [MCP](docs/MCP.md) · [交付验证](docs/VERIFICATION.md) · [Roadmap](docs/ROADMAP.md)

**实现与验证：** [架构](docs/ARCHITECTURE.md) · [默认入口切换](docs/ENTRY_SWITCH.md) · [Session Host](docs/SESSION_HOST.md) · [Agent 会话](docs/AGENT_SESSIONS.md) · [项目配置](docs/PROJECT_CONFIG.md) · [检查点](docs/CHECKPOINTS.md) · [Run Goals](docs/RUN_GOALS.md) · [数据验证](docs/DATA_VALIDATION.md) · [Run 事件流](docs/EVENT_STREAM.md) · [多仓 Task Folder](docs/MULTI_REPO.md) · [PR 看护](docs/PR_WATCH.md) · [Web Parity 审计](docs/WEB_PARITY_AUDIT.md)

![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)
![React 18 + TypeScript](https://img.shields.io/badge/React_18-TypeScript-149eca.svg)
![Vite 6](https://img.shields.io/badge/Vite-6-646cff.svg)
![pnpm](https://img.shields.io/badge/package_manager-pnpm-f69220.svg)
![Python](https://img.shields.io/badge/python-3.9%2B-blue.svg)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-ff69b4.svg)
![Version](https://img.shields.io/badge/version-2.28.0-55d6c2.svg)

> **看见 AI 团队，把事做完。**<br>
> 谁在干 · 干到哪 · 交付了什么，一眼看清。

<p align="center">
  <a href="https://128fei-wang.github.io/agent-office/docs/media/agent-office-10s.mp4?v=2">
    <img src="docs/media/agent-office-10s-poster.jpg?v=2" alt="Agent Office 10 秒有声宣传片" width="720">
  </a>
</p>

<p align="center">
  <a href="https://128fei-wang.github.io/agent-office/docs/media/agent-office-10s.mp4?v=2">观看 10 秒有声宣传片 · 原创配乐（v1.72.0 录制）</a>
</p>

Agent Office 是本地优先的多 Agent 编排工作台。协调者负责任务拆解、派工和验收，Worker 在隔离 worktree 中执行真实改动；你可以查看会话流、回答审批与问题、审阅 diff，并完成 commit、push 和创建 PR。

默认入口 `/` 是位于 `web/` 的 **React 18 + TypeScript + Vite 6 + pnpm + Zustand** 工作台。`pnpm build` 产出 `web/dist/`，`serve.py` 在 `/` 提供它，并注入浏览器会话、bridge 地址和版本信息。后端是 **Python 3.9 标准库**实现，包含 `bridge.py`、`orchestration.py`、`session_host.py`、`runner.py`、`code_workspace.py`、`health_check.py`、`checkpoints.py`、`run_stream.py`、`multi_repo.py`、`workflows.py`、`github_issues.py` 等模块。

传统零构建演示页面仍保留，包括像素办公室、Trace Lab、Mission Control、Workbench 和星环大屏。它们仍可作为旧入口、书签、兼容页面和本地模拟使用；主产品则必须按下面的步骤安装依赖并构建 React 工作台，“零构建”不再符合当前默认入口的实际情况。

## 近期更新（v1.93 → v2.28.0）

- **治理三期 · 归档与趋势（v2.28.0）**：待验收/审批任务不再无限占盘——超期的待审批运行，其日志（默认 7 天）与工作树（默认 14 天，排除 node_modules / dist / .git 等生成物）自动打包进 `archive/*.tar.gz`，校验成员与大小一致后才删除原始文件（不删 git 分支）；治理台新增「治理历史」曲线：节流快照 + 每次清理前后对比的 `cleanup` 记录（释放字节、各类目大小、增减摘要与迷你趋势条）。
- **治理二期 · 管控（v2.27.0）**：数据治理台新增「留存策略设置」（运行保留数 / 日志 / 归档 / 备份 / 桥状态 / 运行证据保留天数 / VACUUM，保存后下次清理生效，可恢复默认）；运行证据（旧运行 diff / 输出）纳入存储快照与治理清理（默认保留 14 天，保留待审批，VACUUM 同轮回收）；存在工作树占用时可在治理台「预览可释放 → 确认释放」，复用与工作树看板相同的安全清理。
- **数据膨胀治理 + 上下文治理（v2.26.0）**：系统健康新增「数据治理」区——12 类目存储快照（工作树 / 日志 / 归档 / 备份 / 会话 / 数据库 / 编排 / 桥临时状态 / 权限审计等）、先预览再确认清理（归档、备份、过期桥状态保守清理 + SQLite VACUUM）；主会话上下文可配置预算（默认 16K，可设 16K–200K，全局设置）、预警 70% / 临界 90%、用量账本（回合 / 输入输出 / 费用 / 峰值平均 / 最近 12 回合）、偏高与临界时建议交接并高亮入口；交接包预算可单独设置。
- **信任阶梯 + 推演（v2.24.0）**：「星辰记录过去，而我推演未来。」自动允许升级为三档信任阶梯（关闭 / 仅低·中风险 / 全部含高风险）+ 限时信任（30 分钟 / 1 小时，倒计时，到期自动恢复逐项确认）；开启前基于过去 7 天权限审计推演「会替你放行什么、其中高风险多少、过去人工平均等待」；收回或到期生成「推演 vs 实际」信任回执；旧会话残留权限条目不再触发 503 噪音。
- **权限总开关「自动允许」（v2.23.0）**：工作台不再被「需要你确认」弹窗打断——权限面板顶部总开关卡片 + 主会话 Composer 快捷开关，默认关闭；开启后主会话与后台 Agent 的工具权限请求直接自动放行（含高风险，UI 琥珀警示），关闭即恢复逐项确认；切换写入哈希审计链；总开关存于独立 `agent-permissions-settings.json`，不受旧版 host 进程重写影响。
- **Observatory UI 重构（v2.22.0）**：苹果风格 · 星穹观测台——「星辰记录过去，而我推倒重演。」新四芒北极星品牌标；瓷白 / 深空极光星点画布；Liquid Glass 两层材质（玻璃只用于侧栏/顶栏/导航/Composer/命令面板/sheet，内容卡片实底高对比）；单行玻璃指挥顶栏（⌘K 搜索胶囊 + 墨黑主 CTA）；Apple 分段导航；两行星体侧栏；主会话编辑式大标题 + 琥珀星线审批决策卡 + 浮层玻璃输入框；工作树画廊卡片与玻璃 sheet；Spotlight 命令面板（品牌页脚）；全部弹窗与视图统一新语言；深色模式、390px 移动端与 reduced-motion 全适配。
- **瘦身：旧 agent 日志归档（v2.21.0–v2.21.1）**：retention 新增旧日志归档——默认保留最新 120 个文件 / 14 天内日志，其余先打包为 `~/.agent-office/archive/logs-<时间>.tar.gz` 并校验成员数/名称/size 后才移除原文件（失败不动原文件；`logKeepFiles` / `logArchiveDays` 可配，`0/0` 关闭）；候选含数字轮转备份 `*.log.1` / `.log.2` 等；本机执行后 `code/logs` 507 MB → 63 MB（净省约 364 MB，旧日志可从归档恢复）。
- **功能打磨（v2.20.0）**：命令面板查询同时命中命令与运行时，精确/前缀匹配的命令排在运行之前且不会被 50 条上限截断（输入 `T` 仍能看到「多仓 Task Folder」）；清理预览按后端返回的保留原因展示细分（「12 个会自动保留：含未合入提交 12」，未知归「其他原因」）；清理体积统计增加 50000 文件遍历上限；主会话修复既有 `exhaustive-deps` 警告，`pnpm lint` 达到 0 error / 0 warning。
- **工作树看板与清理 v2（v2.14–v2.19）**：工作树看板加载全部工作树（limit 200，截断时显示「N / total 个工作树」）；「清理旧工作树」预览按只读模拟如实显示「可释放 X 个工作树（约 Y MB）、删除 Z 个分支；另有 N 个会自动保留」，无可操作项时显示空态且不出现「确认清理」；陈旧 prunable worktree 登记自愈；清理跟随当前工作区筛选（预览前缀「工作区「名称」：」，切换筛选自动重置）；「进行中」改为「未结束」并细分（如「未结束 5 个：等待审批 5」）；执行结果带工作区前缀。
- **Diff / 提示 / 默认基准（v2.15–v2.17）**：Diff 视图行号列按文件最大行号位数自适应且不换行（4 位以上行号不再竖排）；「查看改动」失败提示中文化（`worktree_missing` → 工作区已不存在，无法执行 Git 操作）；新建 code run 的默认基准改为仓库当前分支 HEAD（不再用过期的工作区快照，修复 setup 失败）；命令面板新增「清除最近使用命令」。
- **键盘优先**：`g` 然后 `m / w / b / t / f / e` 切换六个视图，`g n` 打开「需要你处理」收件箱，`g x` 打开「添加外部 Agent」，`?` 打开快捷键帮助（导航 / 列表 / 面板 / 全局 / 输入五组）；Needs You 收件箱与工作树看板支持 `j / k`（↑ / ↓）移动焦点、`Home / End` 首尾、`Enter` 打开；记住上次视图。
- **命令面板升级（⌘/Ctrl+K）**：视图 / 会话 / 运行 / 操作命令分组、导航命令显示 `g w` 等快捷键与「当前」提示、最近使用置顶、中文状态搜索（「已完成」「失败」「运行中」）、可搜索全部运行（不受 50 条默认容量截断）。
- **外部 Agent 协作 v2**：一键「开启公网入口」（优先 cloudflared quick tunnel，自动下载，429 时限流自动回退 localhost.run，界面显示来源徽标），生成公网接入指令与邀请码；内置 **A2A 兼容端点**（`/.well-known/agent-card.json` 与 `POST /a2a?key=…` 的 `message/send` / `tasks/get` JSON-RPC），Card 基址跟随 https 隧道；外部 Agent 结果进入统一的「需要你处理」。
- **Needs You 统一收件箱与 AI 同事**：审批 / Gate / 失败 Worker / 等待 / 工作流 / 外部结果 / 返工升级集中处理，类型筛选 chips + 记忆、`j/k` 键盘导航；AI 同事（模板 Bot + SOUL/MEMORY + 自动化绑定 + 运行记录）。
- **离线与可发现性**：断线时状态栏显示「离线 · 正在重连…」与中文「无法连接本机服务…」提示（不再出现英文 `Failed to fetch`），恢复后自动回到「已连接」；标签页标题显示「待处理 N · Agent Office」/「运行中」。
- **筛选记忆与搜索**：工作树看板状态 / 搜索 / 排序（最近更新 / 状态优先 / 名称）、Needs You 类型、AI 同事搜索 + 状态、协作时间线类型 + 搜索 + Agent 聚焦均在刷新后保留；工作树搜索支持中文状态标签与模型名。
- **资源清理**：工作树看板「清理旧工作树」一键批量清理已结束运行的旧 Worker worktree 与分支（先 dry-run 预览 → 确认执行 → 结果 + 刷新；未提交改动 / 未合入提交 / 被占用的工作树自动保留；已合入本地基线的分支无需推送即可删除）。
- **测试与门禁**：每版执行 `python3 -m unittest discover -s tests`（1100+ 项）、`bash scripts/check-web.sh`（131 个 Vitest 文件 / 1600+ 项 + 20 套真实 bridge E2E）与 3 轮 `release-gate.sh`（S1–S9）。

> **状态：** 早期开源原型，不是生产级可观测平台，也不是硬化沙箱。交付验证检查文件存在性、哈希、占位内容和语法/结构，不执行生成的应用代码；项目测试需要显式触发，并在 macOS seatbelt / Linux bubblewrap 进程级沙箱内执行。证据回执是本机 HMAC，不等同外部 Agent 身份签名。已知缺口见 [Roadmap](docs/ROADMAP.md) 和文末[已知边界](#已知边界)。

![Agent Office React 工作台](docs/screenshots/p3-2b-work-multirun-desktop.png)

| 邮箱、线程与多 Run | 移动端邮箱 |
| --- | --- |
| ![React 邮箱与线程](docs/screenshots/p3-2b-mailbox-desktop.png) | ![移动端邮箱](docs/screenshots/p3-2b-mailbox-mobile.png) |

| 像素办公室（旧版演示入口） | 星环大屏 |
| --- | --- |
| ![Agent Office](docs/screenshots/office.jpg) | ![Agent Office 星环大屏](docs/screenshots/star-ring.png) |

## 快速开始

### 构建并运行默认 React 工作台

前置条件：请先安装 Node.js 和 pnpm，并确认 `node`、`pnpm` 在 `PATH` 中；后端需要 Python 3.9+。仓库开发与门禁脚本按 Node 24 验证，`web/package.json` 固定 `pnpm@12.21.0`。

在已克隆的仓库根目录执行：

```bash
cd web
pnpm install
pnpm build
cd ..
./start.sh
```

打开 <http://127.0.0.1:5173/>。

`start.sh` **不会自动安装依赖或执行构建**。它会：

- 如果 `127.0.0.1:8787` 上已有健康 bridge，则直接复用；
- 否则启动 `python3 bridge.py --port 8787`，等待健康检查；
- 在 macOS 上尝试打开浏览器；
- 运行 `python3 serve.py 5173` 提供页面。

也可以手动启动两个进程。先启动 bridge：

```bash
python3 bridge.py --port 8787
```

另开终端启动页面服务：

```bash
python3 serve.py 5173
```

然后打开 <http://127.0.0.1:5173/>。如果 `web/dist/index.html` 不存在，`/` 会回退到旧 `index.html`，不会加载新的 React 工作台；`/workspace/` 会返回带 `pnpm build` 提示的 503。

开发前端时可使用 Vite 开发服务器，同时保持 bridge 运行：

```bash
cd web
pnpm dev
# http://127.0.0.1:5174/
```

### 传统零构建演示

直接双击仓库根目录的 `index.html`（或访问旧入口 `/classic/`）仍可运行纯静态本地模拟：不需要 API Key，也不会调用 AI。示例任务、演示剧本和办公室动画可以直接看。真实 Run、Worker、外部 Agent、模型设置和系统健康检查需要上面的 bridge 与主产品构建路径。

## 当前默认工作台

`/` 提供 `web/` 构建出的 React 工作台，主要能力如下。

- **会话流与操作面**：会话流、Composer、Inspector、Queue、Retry、History、Mailbox、Remote、Pairing、Devices、Project setups 和主题切换集中在同一工作台。文件树、Diff、Commits、行内审阅评论、审批 Gate、Worker 日志和协调者消息直接来自真实 Run/Transcript 数据。
- **实时工作区状态带**：顶栏下方常驻显示实时同步/轮询状态与最近更新时间、按真实时间戳每秒更新的会话计时、分段任务进度（完成/待验收/失败/进行中/待处理）与百分比、当前执行 Worker/协调者及耗时、最新动态与可展开的任务动态面板（真实任务、Worker 工具命令与进展摘要、Gate 事件；还原 Worker 起止时间与耗时）。
- **Durable Workflows**：`workflows.py` 提供标准库持久工作流（`agent` / `code` / `ask` 步骤、checkpoint 与重启恢复、幂等启动、超时/重试/并发池、定时与 Webhook 触发）；Header 更多菜单与命令面板打开「工作流…」面板管理定义、运行与待回答的人工问题。详见 [docs/WORKFLOWS.md](docs/WORKFLOWS.md)。
- **工作台内编辑器与终端**：Header 更多菜单「编辑器与终端…」或 Inspector「工作台」打开 React 面板，查看 code run 文件树、编辑保存文本文件并使用交互式终端；PTY 由 `session_host` 托管，bridge 重启后可 reattach，停止返回进程证明。详见 [docs/WORKBENCH_IN_WORKSPACE.md](docs/WORKBENCH_IN_WORKSPACE.md)。
- **GitHub Issues → Run**：Header 更多菜单「GitHub Issues…」列出/搜索仓库 Issue、查看详情并幂等创建关联的 board Run；token 仅从 `0600` 配置或环境变量读取并脱敏。详见 [docs/GITHUB_ISSUES.md](docs/GITHUB_ISSUES.md)。
- **Composer 与路由**：支持目标、优先级、排队/立即/打断、回复上下文、Provider/模型/Effort 覆盖，以及 `@all`、`@idle`、`@agent:<name>`、`@worktree:<branch|path>` 等显式路由和逐目标回执。
- **Quick Open**：按 `⌘/Ctrl+K` 打开命令面板，搜索并切换 Run，或直接打开 Needs You、审查、邮箱、远程主机、健康面板、刷新、Workbench 和经典版。
- **命令面板增强**：导航命令显示 `g` 序列快捷键与「当前」提示、最近使用置顶、中文状态搜索、可搜全部运行。
- **键盘导航与帮助**：`g` 序列切视图、`?` 快捷键帮助（含列表 `j/k/Home/End` 与面板 `g n / g x`）、记住上次视图。
- **旧 Worker 清理**：工作树看板「清理旧工作树」批量释放已结束运行的旧 worktree 与已合入分支（dry-run 预览 → 确认 → 结果）。
- **Needs You 收件箱**：集中处理未解决 Gate（回答、拒绝及必要的二次确认）、失败的 Worker（重试）和等待中的本地活动 Worker（二次确认后停止）。停止只有在 `stopProof.confirmed` 且 Worker 进入 `stopped` 后才算成功，请求过程中有忙碌态和防重复提交。
- **Goal 完成标准**：可在 Inspector 的目标页设置完成标准、验证命令和最大自动继续次数；支持验证命令返回 0，或无验证命令时由协调者最终回复的独立 `GOAL_MET` 行判定。未满足时按上限自动继续，支持暂停、继续和清除，并在 bridge 重启后恢复状态。
- **检查点与安全恢复**：Inspector 的检查点页可创建、恢复和删除检查点。快照保存在私有 Git 引用中；恢复前若工作树有差异，会先自动创建 safety 检查点，活动 Run 返回 `run_busy`，共享 worktree 返回 `worktree_shared`。
- **Composer 离线草稿**：按 Run 在浏览器 localStorage 保存草稿；断网时阻止发送并显示提示，保留可编辑草稿，重连后只提示恢复，不会自动发送。草稿留在当前浏览器 origin，不跨设备同步。
- **审阅闭环**：Changes 面板可审核通过并提交、经二次确认 Push，以及填写标题、正文、base 和 draft 后创建 PR。成功后保留可安全打开的 http(s) PR 链接；失败保留表单并显示可重试错误。PR 创建后可在审阅面板开启 PR 看护：轮询本机 `gh pr view` 的失败检查、合并冲突、要求修改与新增评论数量（并支持签名 Webhook 接收与可配置复检策略/退避），需要处理时给协调者入队提醒并唤醒；不会自动 push 或合并 PR。多仓 Task Folder 支持逐仓 PR rollup（显式 `confirm: true`、幂等、不自动 push/merge）。
- **Run 归档与移除**：可从桌面和移动端“更多”菜单移除当前 Run；活跃中的协调者或 Worker 会被阻止，确认移除后切换到下一个 Run 或清空选中状态。
- **系统健康面板**：读取需要浏览器会话的 `GET /data/health`，展示真实数据验证与数据源验证结果；报告经白名单投影和脱敏，支持刷新、错误和空态。
- **主题、响应式与可访问性**：支持跟随系统、浅色和深色主题，并提供 390px 移动端、350–1440 多宽度响应式回归。界面包含跳到主要内容 skip link、焦点管理、`aria-current`、`prefers-reduced-motion` 降级、模态框焦点陷阱和显式 `aria-busy` 状态。

## 执行与会话可靠性

- **协调者驱动编排**：新建 Run 可选择协调者与 Worker，默认优先 Claude Code 协调者和 Codex Worker。协调者按目标动态创建任务并派发 Worker，不需要先生成固定任务清单；Worker 完成、失败、提问或用户发消息会唤醒协调者，由它检查 diff、测试并验收或重试。
- **权限、审批与队列**：四档权限模式（Supervised / Auto-accept edits / Auto / Full access）按 Agent 能力限制；Worker 的审批、提问和 Push 请求进入 Gate，Push 需要二次确认。消息支持排队、编辑、撤回、立即发送、打断、Portable Handoff 和跨 Provider/模型重试；审阅评论可回流给 Worker。
- **独立 Session Host**：`session_host.py` 是仅监听 loopback、使用 token 鉴权的 Python 标准库进程宿主。协调者轮次通过它执行；bridge 被 `SIGKILL` 后，新 bridge 可 warm reattach 到仍在运行或已结束的同一会话，并只收尾一次。停止需要提交进程组实际消失的 `stopProof`，无法证明时返回 `stop_unverified`。
- **Worker 恢复与 PID 身份**：`runner.py` 与 `code_workspace.py` 在 bridge 重启后通过记录的 PID 启动身份对账 Worker 进程，区分仍运行、已退出、孤儿和 PID 复用；停止会等待 runner/agent 进程组实际退出并生成证明。
- **协调者持久 resume**：Claude 与 Codex 协调者均支持持久会话恢复。Provider、模型或 effort 不匹配时会开新会话；已失效的 resume 会保守回退 fresh 并只重试一次。Codex 已用真实 CLI 做过首轮和一次 resume 的最小 smoke；Worker 仍是一次性会话，未接入持久 resume。
- **Codex JSONL 展示**：`log_events.py` 解析 Codex JSONL 的 `thread.started`、`agent_message`、命令与文件/工具事件，在协调者和 Worker 展示中输出结构化内容，而不是原始 JSON 行。
- **近实时 Run 通知**：`GET /orchestration/runs/<id>/stream` 使用 SSE 通知 Run 状态变化，需要浏览器会话鉴权，默认单连接最长 25 秒，发送 `ready` / `update` / `end` 与心跳，客户端按退避重连；收到通知后仍拉取 transcript。SSE 不可用时保留自适应轮询回退。
- **项目配置**：`orca.yaml` 支持安全扁平 YAML 子集，可声明 setup、base branch、测试、readiness、allowed paths、worktreeInclude 和并发校验；`.worktreeinclude` 在新建物理 Git worktree 时复制明确列出且被 Git 忽略的普通文件。配置错误会 fail-closed，不静默应用部分配置；复用 worktree 和 folder 模式不复制。
- **本地编码 Agent**：bridge 可探测本机 Claude Code / Codex 等 Agent 的版本与能力，探测阶段不执行用户输入；真实运行仍在独立 worktree 中经过 diff、测试、审阅、提交和 Push 门禁。

## 多仓 Task Folder（MVP）

React 标题栏“更多操作”和 Quick Open 提供“多仓 Task Folder…”，通过需要浏览器会话的 `/multi-repo/*` API 工作：

- 扫描一个本地父目录的直接子目录，识别 Git 仓库和非 Git 普通目录；隐藏目录、`node_modules`、`__pycache__`、顶层符号链接和普通文件会被跳过，最多返回 100 个成员。
- 将一个或多个扫描成员保存为多仓项目，并为项目创建 Task Folder：每个 Git 成员生成同一分支的 linked worktree，每个非 Git 成员以符号链接接入共享根目录。
- Task Folder 根目录会自动注册为 Code Workspace 的 folder 工作区，现有 New Run 可直接选择它。
- 可只读 inspect 每个成员的状态、脏文件、ahead 和 diffStat；批量提交要求严格 `confirm: true`，先预检 Git 身份，逐仓提交并如实返回部分失败。
- 安全 release 同样要求确认；有未提交或未跟踪改动时即使 `force: true` 也绝不会丢弃改动；存在尚未合并的提交时默认拒绝，只有显式 `force: true` 才允许释放。释放会移除 worktree 和符号链接，但保留分支、提交和用户新增在根目录中的文件。

它是本地多仓工作流的 **MVP**：仅支持本地父目录直接子成员，不做递归扫描、submodule 发现或远端克隆，不提供 PR rollup、Push 或自动 merge；folder 模式的 Run 不生成单仓 Code Workspace diff/commit/merge；释放后分支保留，因此同名分支在手动处理前会触发 `branch_exists`。完整协议见 [docs/MULTI_REPO.md](docs/MULTI_REPO.md)。

## 数据健康、验证与安全

- **只读数据验证**：`scripts/verify-data.py` 与 `health_check.py` 只读检查 state，不修改、创建或删除文件。它覆盖 orchestration ID、状态与引用不变量，Code Workspace 路径/进程/孤儿 worktree，SQLite `quick_check`（在系统临时副本上执行）、`bridge-state.json`、`remote-hosts.json`、evidence 文件、备份清单、权限、密钥泄露扫描、本机 Agent 探测和工作区 Git 数据源。
- **脱敏与网络边界**：默认不联网；`--check-network` 只对 provider 端点做不超过 3 秒的 TCP 连接，不发送 HTTP、Authorization 或 API key。CLI 输出与 `/data/health` 报告都会递归脱敏；浏览器接口使用字段白名单，不返回绝对路径、原始 remote URL、表名、日志正文或密钥。
- **CLI**：

  ```bash
  python3 scripts/verify-data.py --state-dir ~/.agent-office --json
  python3 scripts/verify-data.py --state-dir ~/.agent-office --strict
  python3 scripts/verify-data.py --state-dir ~/.agent-office --skip-git
  python3 scripts/verify-data.py --state-dir ~/.agent-office --check-network
  ```

  退出码：0 表示通过或在非 strict 模式下仅有告警；1 表示 strict 模式有告警；2 表示有错误或用法错误。
- **系统健康 API**：公共 `GET /health` 不需要浏览器会话；`GET /data/health` 需要有效浏览器会话，成功时仍以报告中的 `overall`、`data.status`、`sources.status` 表示健康度，`network=1` 才显式执行 TCP 探测。
- **交付验证与沙箱**：真实任务的交付验证做文件存在性、大小、SHA-256、占位内容和语法/结构检查；项目测试是显式动作，只能在可用的 macOS seatbelt 或 Linux bubblewrap 中运行，沙箱不可用时会明确返回不可用，不会退化为无沙箱执行。本机 HMAC 回执提供本地篡改证据，不是外部 Agent 身份签名，也不是第三方可观测平台。
- **密钥与隔离**：Provider 密钥只放在权限 `0600` 的 `~/.agent-office/providers.json` 或运行环境变量中；`web/.env.local` 已被 gitignore，绝不提交。测试必须使用临时 `BRIDGE_STATE_DIR`、临时 HOME、临时仓库和临时端口，不读写真实 `~/.agent-office` 的任务、providers、uploads 或 bridge 状态。

## 旧版入口与保留工作流

默认入口切换后，旧页面不会被删除，`serve.py` 继续提供：

| 入口 | 用途 |
| --- | --- |
| `/` | 构建后的 React 工作台；`web/dist` 缺失时回退旧 `index.html` |
| `/classic/` | 显式旧首页回退入口 |
| `/index.html` | 旧首页，兼容旧 `dev-*.html` 自检页、书签和本地文件演示 |
| `/work.html` | 旧版 Orca 风格会话工作台 |
| `/workbench.html` | 旧 Workbench，含多页签真实 PTY 终端和文件树 |
| `/starring.html` | 星环大屏 |
| `/workspace/` | React 构建产物的兼容/调试入口 |

旧版页面和 bridge 仍保留不少有价值的工作流：6 个自主协作 Agent 的像素办公室、Trace Lab、Audit、Evals、Mission Control、一人公司、群聊/私聊、文件与 OCR、Boss 审批、交付包、沙箱执行、代码工作区、ClawChat 迁移、MCP 和自行升级。演示中的文件行号、diff、token/cost 属于模拟遥测并会明确标注；真实任务和真实 Run 的数据来自 bridge、orchestration、Code Workspace 和实际 Agent 输出。旧页面尚未完全迁移到 React 默认工作台的部分，见 [Web Parity 审计](docs/WEB_PARITY_AUDIT.md)。

## 外部 Agent、模型与工具

### 外部 Agent 配对

外部 Agent 采用一次性连接码：生成 8 位连接码和 `setup.md` 地址，把说明发给能执行命令的 Agent，再由它打开 `setup.md` 并调用 `POST /pair/<code>/claim` 领取身份。连接码默认 30 分钟过期、一次性使用，应像邀请一样私下发送。外部 Agent 可接收 Assignment、上报进度和完成；这类完成是自报完成，不经过本地 Worker 审阅，未验证项会保留为审计缺口。完整协议见 [docs/PAIRING.md](docs/PAIRING.md)。

**公网入口与 A2A**：在「添加外部 Agent」面板可一键开启公网入口（cloudflared quick tunnel 自动下载；遇到 Cloudflare 429 限流会自动回退到 localhost.run，并显示隧道来源徽标）。开启后邀请指令、公网 Agent Card 与 A2A 端点（`/.well-known/agent-card.json`、`POST /a2a?key=…`）自动使用公网 https 基址，远端朋友或其它支持 A2A 的 Agent 可直接接入；关闭即断开公网入口。

### 模型 Provider

bridge 支持 NVIDIA NIM、豆包 / Volcengine Ark、DeepSeek、WorkBuddy、Gemini、Claude / Anthropic、OpenAI、Kimi / Moonshot、通义千问 / DashScope、Ollama 等 Provider。NVIDIA NIM 是内置首次使用预设，配置后优先选择；WorkBuddy 需要本地 OpenAI 兼容网关。Provider API 是单次模型调用适配器，不是会自行领取任务的 coding agent。

密钥可来自环境变量，或 `~/.agent-office/providers.json`（权限 `0600`）。示例配置只使用占位符：

```json
{
  "deepseek": { "apiKey": "<your-api-key>", "model": "deepseek-chat" },
  "gemini": { "apiKey": "<your-api-key>", "model": "gemini-2.5-flash" },
  "workbuddy": { "baseUrl": "http://127.0.0.1:10108/v1", "model": "hy3" }
}
```

完整字段、默认端点和故障排查见 [docs/PROVIDERS.md](docs/PROVIDERS.md)。

### MCP 与升级

- **MCP**：bridge 在 `http://127.0.0.1:8787/mcp` 提供本地 MCP 服务，通过 `X-Agent-Id` 绑定外部 Agent，支持状态、Agent、任务、消息和会话等工具；见 [docs/MCP.md](docs/MCP.md)。
- **自行升级**：工具面板可检查 GitHub Release，或选择本地 `.tar.gz` / `.tgz` / `.zip` / `.tar` 包；更新前备份到 `~/.agent-office/backups`，校验失败可回滚，`~/.agent-office` 数据不会被覆盖。命令行入口为 `./update.sh --check`、`--apply`、`--manual <archive>`、`--rollback`。自动升级需要网络，且不会后台自动安装。
- **ClawChat 迁移**：可用 `bash migrate-clawchat.sh` 导入群聊、私聊、成员和完整历史消息，并用一次性接管码恢复 Agent 身份；不复制访问令牌或附件本体，详见 [docs/CLAWCHAT_MIGRATION.md](docs/CLAWCHAT_MIGRATION.md)。

## 测试与发布门禁

### 前端

```bash
cd web
pnpm install
pnpm dev
pnpm build
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm test:e2e
```

`pnpm build` 执行 `tsc --noEmit && vite build`，输出到 `web/dist/`（不提交）。`pnpm dev` 长期监听 `127.0.0.1:5174`。`pnpm test:e2e` 使用 mock bridge 验证桌面 1440px、移动 390px 等浏览器场景。

### 一键检查、后端与发布

```bash
bash scripts/check-web.sh
python3 -m unittest discover -s tests
bash scripts/check.sh
ROUNDS=3 CHROME_BIN=/path/to/chromium bash scripts/release-gate.sh
python3 scripts/verify-data.py --state-dir ~/.agent-office --json
```

- `scripts/check-web.sh` 执行 typecheck、Vitest、lint、format:check、build、mock E2E，以及 **20 套真实 bridge 浏览器 E2E 脚本**：基础、写入、控制面、黄金流程、路由/群发、审阅闭环、新功能（Quick Open / Needs You / Goals / Checkpoints / SSE / 系统健康）、多仓 Task Folder、协作时间线、生态中心和主会话。连同 mock 共 12 套浏览器 E2E。缺少 Node/pnpm 或浏览器时它会明确 SKIP；要作为发布证据必须实际跑过、不能把 SKIP 当通过。1.76.0 的发布记录为 49 个前端测试文件、547 项 Vitest；1.77.0 为 50 个测试文件、588 项；1.79.0 为 61 个测试文件、674 项；1.80.0 为 63 个测试文件、699 项；1.81.0 为 69 个测试文件、728 项；1.82.0 为 76 个测试文件、777 项；1.83.0 为 78 个测试文件、802 项；1.84.0 为 82 个测试文件、848 项；1.85.0 为 83 个测试文件、870 项。
- `python3 -m unittest discover -s tests` 运行 Python 单元与集成测试，包含真实 bridge 进程、临时 Git 仓库、session_host、resume、workers 恢复、检查点、Goals、数据健康和 SSE 测试；测试默认使用隔离 state。
- `bash scripts/check.sh` 检查仓库必需文件、Python 语法和现有 JS 语法；它不是完整浏览器回归。
- `bash scripts/global-check.sh` 是一条命令的全局检查入口：仓库必需文件与语法、全部 Python 测试和旧版浏览器自检页（含星环等）；有 Chromium 时执行浏览器部分，也可用 `--no-browser` 跳过。详细说明与历史记录见 [docs/GLOBAL_CHECK.md](docs/GLOBAL_CHECK.md)。
- `scripts/release-gate.sh` 覆盖 S1–S9：仓库/文件边界、Python 测试、隔离 bridge 基本路径、评估、安装副本、全量回归、安全扫描、健康检查和最终交付。`ROUNDS=3` 会让 S6 的 deep-check 全量回归重复 3 轮；发布要求 S1–S9 全部通过。
- `scripts/verify-data.py` 是只读命令；示例虽然指向 `~/.agent-office`，也不会修改真实 state。测试开发时仍应改用临时 `--state-dir`。

## 环境变量与隔离

- `BRIDGE_STATE_DIR`：测试和隔离实例的 state 目录；测试必须指向临时目录。真实默认 state 为 `~/.agent-office`。
- `AGENT_OFFICE_BRIDGE_URL`：显式指定页面使用的 bridge 地址。
- `AGENT_OFFICE_SESSION_TOKEN`：Vite 开发页面或接口请求使用的浏览器会话 token，也可由 `~/.agent-office/browser-session.token` 提供；不要写入仓库或日志。
- `AGENT_OFFICE_SESSION_HOST_DIR`、`AGENT_OFFICE_SESSION_STOP_GRACE`、`AO_SESSION_HOST_IDLE_EXIT`：session_host 状态目录、停止宽限时间和空闲退出配置。
- `AO_COORDINATOR_TIMEOUT`、`AO_RUNNER_HEARTBEAT_SEC`：协调者超时与 Worker 心跳；`AO_GOAL_VERIFY_TIMEOUT` 控制 Goal 验证命令超时。
- `AO_RUN_STREAM_SECONDS`、`AO_RUN_STREAM_HEARTBEAT_SEC`、`AO_RUN_STREAM_POLL_SEC`：新版 Run SSE 的连接时长、心跳和轮询间隔。
- `CHROME_BIN`：浏览器 E2E 使用的 Chromium/Chrome 可执行文件；`AO_SKIP_WEB_BUILD=1` 供已构建后的 Web 门禁复用产物。
- `AGENT_OFFICE_DEV=1`：仅用于本地 `dev-*.html` 自检页；生产服务不应启用。

`web/.env.local` 不提交。Provider 密钥只写 `~/.agent-office/providers.json`（`0600`）或由环境注入；不要把真实 API Key、真实 Agent/Run 名称或 ID、个人路径、私有任务数据和用户文件写进公开文档、截图、测试或提交。

## 项目结构

```text
agent-office/
├── web/                      React 18 + TypeScript + Vite 6 + pnpm + Zustand 工作台
│   ├── src/                  API client、Zustand store、components、utils、styles、测试
│   ├── tests/e2e/            mock E2E 与真实 bridge E2E 脚本
│   └── package.json          pnpm@12.21.0，构建、类型、lint、测试命令
├── bridge.py                 本地 HTTP/编排/配对/模型/数据健康入口
├── orchestration.py          Run、Task、Dispatch、Message、Gate 状态机
├── session_host.py           独立进程宿主、日志、停止/释放证明
├── runner.py                 Worker 执行与恢复
├── code_workspace.py         worktree、run、diff、commit、push、PR
├── agent_sessions.py         Claude/Codex 协调者 resume 适配
├── project_config.py         orca.yaml 与 .worktreeinclude
├── checkpoints.py            私有 Git 引用快照与安全恢复
├── run_stream.py             Run SSE 事件流
├── multi_repo.py             多仓项目与 Task Folder
├── health_check.py           只读数据与数据源验证
├── serve.py                  安全静态服务、默认入口与 token 注入
├── scripts/                  check-web、check、release-gate、verify-data 等
├── tests/                    Python unittest 单元/集成/真实进程测试
├── docs/                     架构、协议、功能边界与验证证据
├── index.html / work.html / workbench.html / starring.html / src/*.js
└── vendor/, assets/          内置前端库与品牌资源
```

## 已知边界

- **多仓 Task Folder 仍是 MVP**：只支持本地父目录直接子成员，不递归、不发现 submodule、不克隆远端仓库；PR rollup 可为各仓创建 PR（显式确认、幂等），但不自动 push 或 merge；release 后保留分支，因此再次使用同名分支前需要先处理旧分支。folder 模式的 Run 不生成单仓 Code Workspace diff/commit/merge，Windows 符号链接行为未验证。
- **检查点只绑定单个最新 worktree**：不会打包并行 dispatch 的多个 worktree，也不支持跨仓恢复；忽略文件不进入快照，只暂存且与工作树不同的差异不会单独保存。恢复要求 Run 空闲且 worktree 未被其他活动 Run 共享。
- **SSE 只通知状态变化**：`/orchestration/runs/<id>/stream` 需要浏览器会话，只发送 `ready` / `update` / `end`，不携带消息、任务、文件或密钥，也不做历史补发；默认 25 秒后发送 `end` 由客户端重连，轮询回退保留。新版 Run 流强制执行浏览器会话鉴权，与旧群聊/公司的 `/stream` 是不同链路，不能混为一谈。
- **Agent resume 范围有限**：Claude 与 Codex 协调者已启用持久 resume，但真实模型 smoke 是最小验证，尚未覆盖长期多轮、所有模型/provider 或复杂工作区；Worker 仍为一次性会话。PTY 已由 session_host 托管并支持 bridge 重启 warm reattach；旧 `/workbench.html` 终端仍走原有非托管路径，session_host 当前面向 macOS/Linux POSIX。
- **PR 看护边界**：可轮询本机已登录 `gh` 能访问的 GitHub/企业 GitHub PR，并通过签名 Webhook（HMAC-SHA256 或 token）接收事件、按 `recheckPolicy` 复检与退避；不保存评论正文或原始日志、不直接修改代码、不自动 push/merge。多仓 PR rollup 仅覆盖本地直接子仓且需显式确认。
- **Durable Workflows 为 MVP**：已交付标准库持久工作流、`agent`/`code`/`ask` 步骤、checkpoint/恢复、定时与 Webhook 触发和 React 面板；暂不支持条件分支、并行 fan-out、循环和 PR 触发，定义方式较简，Webhook token 不在面板展示，外部副作用步骤需保持幂等。
- **远程与移动端未完成闭环**：React 提供响应式 390px 布局、Remote/Pairing/Devices/Project setups 和本地离线草稿；但没有移动推送、端到端加密（E2EE）、跨设备离线队列同步，也没有完整的远程 Worker 派发、迁移和多机 federation。Worker 放置页当前用于配对服务配置和目标能力参考，不执行实际派发。
- **第三方集成有限**：已有本地 MCP 服务与 GitHub Issues → Run MVP（仅离线假 HTTP 测试，未做真实凭据联调）；Linear/Jira 原生任务、Webhook 自动化、深度 MCP 宿主/插件生态和外部身份公钥验证尚未完成。本机 HMAC 证据不等同外部身份签名。
- **可访问性与平台未完全验收**：已有 skip link、焦点陷阱、`aria-current`、reduced-motion 降级和多宽度回归，但尚未完成完整 WCAG 认证、读屏器全流程或 Windows 符号链接验证。
- **旧入口继续兼容**：`/index.html`、`/classic/`、`/work.html`、`/workbench.html` 和 `/starring.html` 保留，不应删除；旧版并非所有功能都在 React 默认工作台中有等价实现，详见 [Web Parity 审计](docs/WEB_PARITY_AUDIT.md)。旧演示中的模拟证据会明确标注，不能当作真实 Agent 或真实模型遥测。
- **模型、凭据与观测**：Provider API 是单次调用适配器，不会主动认领任务；token 取决于 Provider usage 或外部 Agent 上报，成本仅在用户配置价格表后计算，不会自动抓取厂商价格。自动升级不后台自动安装，且依赖可访问 GitHub Release 或本地升级包。

## 开源与贡献

- License: [MIT](LICENSE)
- 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全策略：[SECURITY.md](SECURITY.md)
- 行为准则：[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- 架构：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 入口切换与兼容：[docs/ENTRY_SWITCH.md](docs/ENTRY_SWITCH.md)
- 工作台对照：[docs/WEB_PARITY_AUDIT.md](docs/WEB_PARITY_AUDIT.md)
- 发布门禁与全局检查：[docs/DELIVERY_GATES.md](docs/DELIVERY_GATES.md)、[docs/GLOBAL_CHECK.md](docs/GLOBAL_CHECK.md)
- 发布清单：[docs/OPEN_SOURCE_CHECKLIST.md](docs/OPEN_SOURCE_CHECKLIST.md)
- Roadmap 与已知缺口：[docs/ROADMAP.md](docs/ROADMAP.md)

仓库当前版本是 **1.90.0**，历史变更见 [CHANGELOG.md](CHANGELOG.md)。
