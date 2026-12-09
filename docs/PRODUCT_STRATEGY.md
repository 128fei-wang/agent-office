# 产品对照与主线（2026-12-09）

这不是“功能许愿单”，而是 Agent Office 在同类产品里的取舍记录。  
结论先说：**不跟头部产品比功能数量，专注把“一个目标 → 本机 Agent 执行 → 人审 → 可验证交付”做成最短路径。** 多 Agent 团队、审批、证据和星环是差异化，不是装饰。

## 对照对象

数据取自 2026-12-09 GitHub 仓库页面；星数为当日快照。

| 产品 | Stars | 它最强的地方 | Agent Office 不照搬的部分 |
|---|---:|---|---|
| [OpenHands](https://github.com/OpenHands/OpenHands) | 95.2k | 通用编码 Agent 平台：SDK / CLI / GUI、沙箱、评测、集成 | 不做通用 Agent 云平台；先做本机可控交付 |
| [Cline](https://github.com/cline/cline) | 72.1k | IDE 内的 Plan/Act、终端、MCP、检查点、多模型 | 不绑定 VS Code；保留独立工作台和多 Agent 任务面 |
| [cc-haha](https://github.com/NanmiCoder/cc-haha) | 15.8k | 桌面 Claude Code 工作台：多会话、worktree、diff、浏览器预览、权限、Agent Teams、手机/IM | 不追 Computer Use、技能市场和 IM 全家桶 |
| [openbot](https://github.com/nightly-labs/openbot) | 15.5k | 常驻 AI 队友：Codex/Claude/Grok、任务队列、文件共享、浏览器控制 | 不把“常驻桌面队友”作为第一形态 |
| [ekko-studio](https://github.com/EKKOLearnAI/ekko-studio) | 11.9k | 多 Agent 聊天 + 编码 + 可视化工作流，桌面/Web | 不做节点式工作流编辑器 |
| [omnigent](https://github.com/omnigent-ai/omnigent) | 11.7k | Meta-harness：统一编排 Claude Code/Codex/Cursor 等，策略、沙箱、多端 | 不先做“接入所有 harness”的适配层；先把两三个做好 |
| [Kun](https://github.com/KunAgent/Kun) | 6.4k | 一个 runtime 覆盖编码、写作、设计、研究、自动化 | 不扩成通用办公 Agent |
| [Apache Maka](https://github.com/apache/maka) | 6.0k | 事件溯源、完整记录、Rust 本地运行时 | 保留现有 Python/JSON 轻量栈，逐步补持久化 |

Orca（约 16.6 万 stars）仍是聊天交互的主要参考：一个安静会话列、正文优先、内联工作行、大 composer。它是“怎么对话”的参考，不是“怎么交付”的答案。

## 共性能力（头部产品都有）

1. **直接接管本机已有 Agent**：Claude Code、Codex、Cursor、Goose 等，不需要用户先配一套新模型。
2. **项目/会话工作区**：选仓库、独立 worktree、diff、逐文件审阅、撤销。
3. **权限与审批**：危险命令、文件写入、网络访问都需要人确认。
4. **检查点/恢复**：失败能重试，长任务能继续，不静默停摆。
5. **多 Agent 协作**：任务拆分、并行、依赖、通信。
6. **可扩展工具**：MCP、技能、浏览器预览/Computer Use。
7. **离开电脑也能处理**：手机/远程审批和派任务。
8. **可安装**：签名安装包、自动更新、Windows/Linux。

## Agent Office 的现状与差距

| 能力 | 现状 | 差距 |
|---|---|---|
| 本机 Agent | **1.46 已支持自动检测 Claude Code / Codex，并作为代码任务执行者** | 还没覆盖 Gemini/Goose/Cursor；Codex 依赖 Node |
| 选项目 | **1.46 已支持 macOS 原生文件夹选择 + 最近项目** | Windows/Linux 仍是手填路径 |
| 执行隔离 | 已有独立 worktree、diff、测试、review 后提交 | 还没有逐文件勾选/撤销、检查点恢复 |
| 多 Agent | 已有 mission、自动拆任务、审批、报告、证据 | 并行度、依赖泳道、失败重试还不如头部 |
| 权限 | 已有 boss gates；本机 Agent 用受限模式 | 还没有统一的逐工具审批面板 |
| 工具生态 | MCP 服务端、技能/记忆基础 | 没有 MCP 图形化管理、技能市场 |
| 远程 | 聊天移动端可用 | 手机审批/派任务、IM 接入未做 |
| 安装 | macOS App + 本地服务 | 未签名/未公证，Windows/Linux 安装未完成 |
| 持久化 | JSON + 证据账本 | 无 SQLite/事件源、崩溃恢复弱 |

## 产品主线（不再摇摆）

**一句话：把“本机 Agent 能改代码”升级成“团队能对结果负责”。**

- 入口：一个目标 + 一个项目文件夹。默认用本机 Agent，不再先要求 API Key。
- 执行：本机 Agent 在隔离 worktree 改代码；测试和 diff 由产品收集；人审核后才提交。
- 团队：需要多角色、拆任务、审批、汇报时，进入 Mission Control；它不是一个独立的“演示产品”。
- 证据：每个交付物有来源、diff、测试和审批记录；演示与真实明确分开。
- 界面：Quick Start 是默认入口；办公室和星环是观察/控制视图，不是首屏。

## 1.46–1.47 已落地

- `local_agents.py`：检测本机 Claude Code / Codex；只跑 `--version`，不执行用户输入。
- Claude Code 使用 `--restricted --permission-mode acceptEdits --permission-prompts none`；Codex 使用 `exec --sandbox workspace-write`。
- `GET /system/local-agents`（浏览器会话）；`POST /system/pick-folder`（浏览器写、macOS 原生选择）。
- Quick Start「改代码」：执行者选择、原生选文件夹、最近项目、无 API Key 也能启动。
- 真实端到端探针：临时 Git 仓库 + Claude Code，run 从 running → waiting_approval，diff 含 `hello.txt`，内容 `OK`。
- **1.47 Workbench**：worktree/session 左栏，Chat/Terminal/Changes/Tests 四页签绑定同一个 code run，新会话、continue/stop/commit；Quick Start 改代码进入 Workbench。
- **1.48 真终端与分屏**：Terminal 页签升级为 run worktree 内的交互式 PTY（xterm.js、输入/缩放/停止、bridge 退出清理），宽屏支持 Chat + 当前视图分屏。
- **1.49 多终端与拖拽分屏**：每个 run 最多 4 个终端页签（新增/切换/关闭/回放），分屏分隔条可拖动或用方向键调整并记住比例。
- **1.50 按 Orca 重建工作台**：浅色三栏（项目/会话侧栏、会话页签、Chat+视图分屏、worktree 文件树），Chat 串起 continue 的多轮对话并渲染 Markdown/Recap，文件树支持懒加载、Git 状态和预览；仍没有原生窗口 chrome、代码编辑器和任意 pane 树。

## 下一版优先级

1. **可靠性**：run 检查点/恢复、失败重试、逐文件撤销、统一权限面板。
2. **接更多本机 Agent**：Gemini CLI、Goose、Cursor；验证命令后再放进 UI。
3. **移动审批**：手机打开任务/审批/停止，不要求桌面常开。
4. **安装与更新**：签名安装包、Windows/Linux、自动更新。
5. **MCP 管理**：图形化增删改、项目/全局作用域、来源与安全状态。

不优先：Computer Use、技能市场、节点式工作流、IM 全家桶。它们很强，但不是当前主线；先把“可控交付”做穿。
