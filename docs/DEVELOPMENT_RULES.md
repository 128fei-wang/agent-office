# Agent Office 开发纪律 / 项目规则

> 来源：用户 2026-12-16 更新的任务纪律模板；按 Agent Office v1.74.0 当前真实技术栈与仓库结构落地。**所有后续开发、修复、测试与发布默认遵守本文件；与旧文档冲突时以本文件与用户最新指示为准。**

# 项目概述

一句话：**Agent Office 是本地优先的多 Agent 编排工作台——协调者调度 Claude Code / Codex 等 Worker 在隔离 worktree 中执行真实任务，提供审批门、队列/重试/领回、Portable Handoff、审阅与合入，并带独立进程宿主与可恢复会话。**

## 技术栈（现状）

- **前端**：React 18 + TypeScript（strict）+ Vite 6 + pnpm + Zustand；测试 Vitest + Testing Library + jsdom；浏览器集成 Playwright（`playwright-core`）。
- **后端**：Python 3.9 标准库（零 pip 依赖）：`bridge.py`（HTTP/编排入口）、`orchestration.py`（Run/Task/Dispatch/Message/Gate 状态机）、`session_host.py`（独立进程宿主）、`runner.py` + `code_workspace.py`（Worker 执行/worktree/证据）、`agent_sessions.py`（Agent 会话适配/resume）、`project_config.py`（`orca.yaml`/`.worktreeinclude`）、`local_agents.py`、`handoff.py`、`remote_hosts.py`、`terminal.py`、`serve.py`（静态服务与入口）、`log_events.py`、`agentdb.py`。
- **兼容与旧入口**：`work.html`、`workbench.html`、`board.html`、`session.html`、`team.html`、`index.html` 与 `src/*.js` 保留；`/` 默认提供新 React 工作台，`/work.html`、`/classic/`、`/index.html` 为旧应用回退/兼容，禁止删除。

## 目录结构

```
web/                          # 新 React 工作台（pnpm 包）
  src/
    App.tsx / main.tsx
    api/                      # client.ts（统一 API 客户端）、types.ts
    store/                    # workspaceStore.ts（Zustand 单一状态）
    components/               # shell/ sidebar/ stream/ composer/ newrun/ inspector/
                              # review/ gates/ threads/ queue/ remote/ mailbox/
                              # history/ retry/ modal/（每目录自带 css 与 *.test.tsx）
    utils/                    # format/ markdown/ polling/ theme 等纯工具
    styles/                   # tokens.css / global.css
    test/                     # Vitest setup
  tests/e2e/                  # run.mjs（mock）与 real-bridge*.mjs（真实 bridge E2E）
  README.md / package.json / pnpm-lock.yaml / vite.config.ts / eslint.config.js / .prettierrc.json
bridge.py / orchestration.py / session_host.py / runner.py / code_workspace.py / agent_sessions.py
project_config.py / local_agents.py / handoff.py / remote_hosts.py / terminal.py / serve.py
scripts/                      # orchctl.py、check.sh、check-web.sh、release-gate.sh、sync-local.sh 等
tests/                        # Python unittest（单元/集成/真实 bridge 进程测试）
legacy frontend               # work.html、index.html、workbench.html、board.html、dev-*.html、src/*.js、styles*.css
docs/                         # ORCA_ANATOMY.md、ORCA_ALIGNMENT_PLAN.md、DEVELOPMENT_RULES.md、ACCEPTANCE.md、GLOBAL_CHECK.md 等
```

# 开发环境

## 包管理器
- 前端只用 **pnpm**（`web/package.json` 固定 `packageManager: pnpm@12.21.0`）；提交 `web/pnpm-lock.yaml`，禁止混用 npm/yarn。
- 本机若 PATH 无 Node 24/pnpm：`export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH"`（其他机器按实际安装）。
- 新增依赖须有明确理由并确认不是未授权架构变更；不要为一次小功能引入重依赖。

## 启动 / 构建 / 测试命令

| 用途 | 命令 |
|---|---|
| 启动本地产品 | `./start.sh`（或 `python3 bridge.py --port 8787` + `python3 serve.py 5173`，打开 `http://127.0.0.1:5173/`） |
| 新前端开发 | `cd web && pnpm dev`（127.0.0.1:5174） |
| 构建新前端 | `cd web && pnpm build`（`tsc --noEmit && vite build` → `web/dist/`，不提交 dist） |
| 类型/风格 | `cd web && pnpm typecheck`、`pnpm lint`、`pnpm format:check`（修复 `pnpm format`） |
| 前端单元测试 | `cd web && pnpm test`（Vitest；新增/修复逻辑必须有测试） |
| 前端 mock E2E | `cd web && CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium pnpm test:e2e` |
| 全量 Web 门禁 | `bash scripts/check-web.sh`（typecheck/test/lint/build + mock + 6 套真实 bridge E2E：基础/写入/控制面/黄金流程/路由群发等） |
| 后端/Python 单测 | `python3 -m unittest discover -s tests`（也可指定 `tests.test_xxx`） |
| 仓库检查 | `bash scripts/check.sh` |
| 发布门禁 | `ROUNDS=3 CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium bash scripts/release-gate.sh`（S1–S9，3 轮全绿才可发布） |
| 部署本机安装副本 | `cd web && pnpm build && cd .. && bash scripts/sync-local.sh <AgentOffice.app/Contents/Resources/app>` 后重启 serve.py/bridge.py（同步前必须构建；不改真实 state） |

## 环境变量与密钥
- 前端本地配置可放 `web/.env.local`（已被 gitignore，**绝不提交**）；Vite dev 从 `AGENT_OFFICE_SESSION_TOKEN` 或 `~/.agent-office/browser-session.token` 注入；`serve.py` 对生产页面注入 `window.AGENT_OFFICE_SESSION`/`AGENT_OFFICE_BRIDGE_URL`/`AGENT_OFFICE_VERSION`。
- 常用环境变量：`BRIDGE_STATE_DIR`（测试/隔离必须用 tempfile 临时目录）、`AGENT_OFFICE_BRIDGE_URL`、`AGENT_OFFICE_DEV=1`（旧 dev-* 自检页 fetch 包装，仅本地）、`AGENT_OFFICE_SESSION_HOST_DIR`、`AGENT_OFFICE_SESSION_STOP_GRACE`、`AO_SESSION_HOST_IDLE_EXIT`、`AO_COORDINATOR_TIMEOUT`、`AO_RUNNER_HEARTBEAT_SEC`、`CHROME_BIN`、`AO_SKIP_WEB_BUILD=1`。
- **禁止硬编码密钥**。Provider 密钥只允许放在 `~/.agent-office/providers.json`（0600）或由运行环境注入；不得出现在仓库、代码、测试、日志、文档、截图、提交历史或回复中。
- 测试绝不读写/修改真实 `~/.agent-office` 的 missions/providers/uploads/bridge 状态；只用临时 `BRIDGE_STATE_DIR`、临时仓库、临时 HOME/空 providers、临时端口，并清理子进程/daemon。
- 日志、错误、transcript、事件必须递归脱敏（`[redacted]`）；测试要断言 token 不泄露。

# 代码规范

## 风格
- **前端 TS/TSX**：ESLint + Prettier 强制；**2 空格缩进、单引号、分号、无尾逗号（现有 .prettierrc）**；TypeScript strict；**接口优先 `interface`，`type` 次之**；避免 `any` 泛滥（未知输入用 `unknown` + 收窄）。
- **Python**：PEP 8，4 空格缩进；Python 3.9 语法（不用 3.10+ `match` / `X | Y` 标注）；标准库优先。
- **旧零构建 JS/CSS**：2 空格、单引号；不要再往 `work.html` 堆内联补丁脚本，不要新增 `window.fetch` monkey-patch；新功能写进 `web/src` 模块。

## 架构
- **函数组件** + hooks；**状态集中在单一 Zustand store**（`web/src/store/workspaceStore.ts`）；跨组件共享逻辑放 `web/src/utils/`；API 统一走 `web/src/api/client.ts`，不在组件里散落裸 `fetch`。
- 组件按领域分目录并自带 CSS/测试；样式只用 `web/src/styles/tokens.css` 变量（颜色/字号/阴影/圆角），支持浅/深色主题；不硬编码颜色/字号/阴影。
- 组件 CSS 限制在自身目录/全局 tokens；共享契约放 `web/src/components/contracts.ts` 并保持向后兼容；保留 `data-testid` 与可访问名称（E2E 依赖）。
- **后端**按领域拆模块，不在 `bridge.py` 继续堆无关逻辑；保持旧 API/旧入口兼容；重构/跨模块大改需授权。
- 可访问性与响应式是默认质量项：按钮 `type="button"`、图标按钮 `aria-label`/`title`、表单 label、错误 `role="alert"`、提示 `role="status"`、弹窗焦点陷阱/归还（用共享 `Modal`）、390px 无横向溢出。

## 命名
- React 组件：**PascalCase**（如 `WorkspaceHeader`、`TaskDag`）；函数/变量：**camelCase**；常量：**UPPER_SNAKE_CASE**；类型/接口 PascalCase（interface 优先）。
- 文件：组件目录内 PascalCase（tsx），工具/数据模块 kebab-case 或 camelCase（与目录现状一致）；测试 `*.test.ts(x)` 与被测文件同目录；Python 模块 snake_case、类 PascalCase、函数/变量 snake_case、常量 UPPER_SNAKE_CASE；API JSON 字段保持既有 camelCase 兼容。

# 工作流程

## 分支与提交
- 分支：**`feature/xxx` → `dev` → `main`**。功能/修复/文档从 `dev` 切 `feature/xxx`，自测通过后合入 `dev`；`main` 只接受 `dev` 的发布合并并打 annotated tag（如 `v1.74.0`）。
- 提交信息：Conventional Commits，小写类型，如 **`feat: 登录页`**、`fix: …`、`test: …`、`docs: …`、`refactor: …`、`perf: …`；一次提交尽量聚焦；提交前跑相关检查。
- 不直接向 `main` 提交功能代码；不提交密钥、真实用户数据、临时目录、截图/大 fixture、`web/dist`、`node_modules`。

## 测试
- **单元测试必须覆盖**新增/修复逻辑：解析器、状态机、权限/安全/路径边界、持久化/恢复、并发、组件交互与错误分支；修复 bug 必须带回归测试。
- **集成测试**：关键流程必须用真实 bridge/浏览器验证（`pnpm test:e2e` + `scripts/check-web.sh` 的真实 bridge E2E 套件）；不能只用单测/模拟接口宣称完成。
- 发布前必须跑 `ROUNDS=3` 的 S1–S9 release gate（Python 全量 + 45 浏览器自检页 ×3 + 安装副本 + 安全/健康检查）；部分完成/未验证项如实标注，不夸大。
- 测试确定性：不依赖真实网络/真实模型 API/真实用户状态/脆弱时间窗口；等待用明确条件（`waitFor`/轮询），不用裸 sleep 赌时序；清理所有子进程/daemon。

## 安全
- 禁止硬编码密钥/token/个人路径/真实用户数据到代码、测试、文档、截图或提交。
- 敏感信息只用环境变量或 0600 本机密钥文件；日志/transcript/错误必须脱敏。
- 新增网络面（远程/配对/移动）必须 scoped、可撤销、默认 loopback，并带权限/越权测试；测试只用临时 state。
- 不触碰真实用户数据；部署/重启本机副本前确认 runs 空闲；不删除用户文件/未合并改动。

# 边界与沟通

## 禁止（未获用户明确授权）
1. **重构未授权代码**：不借功能任务顺手改动无关模块、公共接口或历史兼容实现。
2. **升级主版本**：不升级产品主版本（如 v1.x → v2.0）或框架/运行时主版本；版本号只在发布节点按计划调整（补丁/次版本见计划），不得擅自跳主版本。
3. **删除文件**：不删除入口页、旧兼容实现、旧测试、文档或用户数据；清理仅在明确授权且可回滚前提下进行。
4. **关键变更先确认**：技术栈/构建链替换、破坏性数据格式、默认入口/权限/安全边界、分支/发布流程、大范围重构，先说明选项与推荐方案并获确认后再做。

## 沟通
- **中文回复**；简洁、结构化，结论/证据先行（命令输出、测试数值、真实运行/截图证据）；不把部分完成说成完成，不编造验证。
- **复杂任务先出计划**：写清目标、范围、非目标、分工/文件所有权、步骤、验收标准与风险，再执行；计划偏差先更新计划/文档。
- **关键变更确认**：涉及上述关键变更先问；日常技术细节按纪律自主决策并汇报。
- **问题带解决方案**：汇报问题时同时给根因、影响与可执行修复方案；技术验证/测试由开发者完成，不丢给用户。
- **可追溯**：重要决定写入 `docs/`、`CHANGELOG.md` 或提交信息；每步留下可复验证据。
- 并行 Codex 分包时：各 worker 只改自己的目录/文件，不 commit/push；主线程逐项审查、独立复跑测试、修复集成问题并如实汇报，不把 worker 自述当验收。

---

## 规则落地检查清单（每个任务/PR 自检）

- [ ] 只改授权范围与文件；未删除文件、未升级主版本、未做未授权重构
- [ ] 符合 ESLint/Prettier（2 空格/单引号/interface 优先）与 Python PEP 8；新前端代码不写入 `work.html` 内联补丁
- [ ] 组件函数式 + Zustand 单 store + utils；命名/目录归属符合规范
- [ ] 单元测试覆盖新增/修复；关键流程有真实 bridge/浏览器 E2E；`pnpm test`、`python3 -m unittest` 与相关 E2E 真实通过
- [ ] 无硬编码密钥/真实数据；测试用临时 state；日志/transcript 已脱敏/断言不泄露
- [ ] 复杂任务有计划、分工文件边界清晰；关键变更已确认；部分完成/未验证项如实记录
- [ ] 分支 `feature/xxx → dev`（发布再 `→ main` + tag）；提交信息 Conventional Commits；证据已写入文档/提交
