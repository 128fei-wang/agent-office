# Agent Office 开发规则（用户要求，2026-12-16 起强制）

> 本文件是用户 2026-12-16 给出的项目规则模板，按 Agent Office 当前真实技术栈适配后的版本；同时写入 `docs/DEVELOPMENT_PLAN_P1_P4.md` §8 与根目录 `CLAUDE.md` 索引。**冲突时以本文件与用户最新指示为准。**

## 1. 项目概述

一句话：**Agent Office 是本地优先、零构建的多 Agent 可视化办公室 + 任务工作台 + Orca 风格编排运行时，让协调者调度 Claude Code / Codex 等 Worker 在隔离 worktree 中完成真实开发任务，并完成审批、审阅、验收与合入。**

### 当前技术栈（现状）

- **前端**：零构建静态 HTML/CSS/原生 JavaScript（ES5/ES6 兼容现代 Chromium），无 React/TypeScript/Vite/pnpm 运行时；`work.html` 为规范入口，`src/*.js` 为共享脚本，`vendor/` 为内置第三方（xterm 等）。
- **后端**：Python 3.9 标准库（`bridge.py` / `orchestration.py` / `runner.py` / `code_workspace.py` / `remote_hosts.py` / `handoff.py` / `local_agents.py` / `serve.py`），无 pip 依赖。
- **测试**：Python `unittest` + Chromium 浏览器自检（`scripts/browser_suite.py`）+ S1–S9 发布门禁。
- **目标/参考技术栈（仅在用户确认架构迁移后启用）**：React 18 + TypeScript + Vite + pnpm + Zustand（与 Orca 同类桌面/Web 架构）；未获确认前不得擅自引入构建链或替换现有零构建运行时。

### 目录结构

```
work.html                  # 规范用户入口：Orca 风格三栏会话工作区（禁止再另起孤立页面）
board.html / workbench.html / index.html / dev-*.html   # 兼容入口与浏览器自检页
src/                       # 前端脚本模块（session.js / workbench.js / …；重构后新增 src/workspace/ 等）
bridge.py / orchestration.py / runner.py / code_workspace.py / remote_hosts.py / handoff.py
serve.py                   # 静态服务与本地入口
scripts/                   # orchctl、check.sh、browser_suite.py、release-gate.sh、sync-local.sh 等
tests/                     # Python 单元/集成/bridge 测试（unittest）
docs/                      # 产品/架构/开发计划/验收文档（含 ORCA_ANATOMY.md、ORCA_ALIGNMENT_PLAN.md）
vendor/                    # 内置前端依赖（xterm 等，零构建）
```

## 2. 开发环境

### 包管理器

- **当前**：无 npm/pnpm 运行时依赖（零构建）；Python 仅用 3.9 标准库，不引入 pip 包。
- **若架构迁移获批**：使用 **pnpm**（版本与 Orca 对齐 `pnpm@12.18` 或项目确定版本），锁文件必须提交；不得混用 npm/yarn。

### 启动 / 构建 / 测试命令

| 用途 | 当前命令（零构建） | 迁移后目标命令（待确认） |
|---|---|---|
| 启动 | `./start.sh` 或分别运行 `python3 bridge.py --port 8787` 与 `python3 serve.py 5173` | `pnpm dev` |
| 静态检查 | `bash scripts/check.sh` | `pnpm lint` / `pnpm tc` |
| 单元测试 | `python3 -m unittest discover -s tests` | `pnpm test` |
| 浏览器/集成测试 | `CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium python3 scripts/browser_suite.py --chrome "$CHROME_BIN" --pages dev-session.html,dev-work-board.html`（全量去掉 `--pages`） | `pnpm test:e2e` |
| 发布门禁 | `ROUNDS=3 CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium bash scripts/release-gate.sh` | 同左（叠加 pnpm build/test） |
| 构建 | 无构建步 | `pnpm build` |

### 环境变量与密钥

- 本地开发环境文件若引入 Node 工具链使用 **`.env.local`**（绝不提交）；当前 Python 运行时的本地配置放 `~/.agent-office/`（目录 0700）。
- Provider 密钥只允许存放在 `~/.agent-office/providers.json`（0600）或由运行环境注入；**禁止**硬编码、打印、写入日志/测试/文档/截图/Git。
- 测试必须使用临时 `BRIDGE_STATE_DIR`、临时仓库与临时端口；不得修改真实 `~/.agent-office` 的任务、providers、uploads、bridge 状态。
- 可调运行参数（如 `AO_COORDINATOR_TIMEOUT`、`AO_RUNNER_HEARTBEAT_SEC`、`BRIDGE_STATE_DIR`）只通过环境变量覆盖，不写死到业务逻辑。

## 3. 代码规范

### 风格

- **Python**：PEP 8，4 空格缩进；标准库优先；函数短小、纯逻辑优先；公共逻辑放模块函数/`utils` 等价区域（如 `log_events.py`、`handoff.py`、`remote_hosts.py`）。
- **JavaScript**：2 空格缩进、**单引号**、语句末尾分号与现有文件一致；新代码优先放入 `src/` 模块，**禁止**继续往 `work.html` 追加内联补丁脚本或 monkey-patch `window.fetch`。
- **TypeScript（仅在迁移获批后）**：ESLint/Prettier（或项目确定的 oxlint/oxfmt）必须通过；接口优先用 `interface`，`type` 次之；严格类型，禁止 `any` 泛滥。
- 缩进/引号/格式统一由工具或 `check.sh` 检查；不得提交带语法错误或未格式化的大段代码。

### 架构

- **前端**：函数组件/纯视图函数；状态集中在单一 store（迁移后使用 Zustand；当前为模块级 store 对象 + 纯函数 action）；工具函数放 `src/utils/`（新建）或既有共享模块；视图不直接持有业务状态；API 访问统一走一个 client 层。
- **后端**：按领域拆分（orchestration / workspace / runner / hosts / handoff / review / workflows / integrations），领域对象与状态机可单测；禁止继续在 `bridge.py` 堆叠无关逻辑；兼容层保留，先迁移调用方再考虑移除旧实现（删除文件需授权）。
- **禁止**：多套增强脚本同时改同一 DOM；以 `innerHTML` 拼接无转义的用户/模型输出；绕过服务端校验；在测试之外修改真实用户状态。

### 命名

- 前端组件：**PascalCase**（如 `RunSidebar`、`Composer`）；函数：**camelCase**；常量：**UPPER_SNAKE_CASE**。
- 文件：JavaScript/TypeScript 模块用 kebab-case（如 `run-store.js`、`diff-view.js`）；Python 模块 snake_case；测试文件对应 `tests/test_*.py` 或 `*.test.*`。
- Python 类 PascalCase、函数/变量 snake_case、常量 UPPER_SNAKE_CASE；API 字段保持既有 camelCase 兼容。

## 4. 工作流程

### 分支与提交

- 分支模型：**`feature/xxx` → `dev` → `main`**；`main` 只接受来自 `dev` 的发布合并并打 tag。
- 现状例外：当前仓库集成分支为 `feat/mission-delivery`（历史遗留）；迁移到 `dev` 属于关键变更，需用户确认后执行（见计划 §关键确认）。
- 提交信息：Conventional Commits 中文/英文均可，类型小写，例如 `feat: 登录页`、`fix: 修复队列恢复`、`docs: …`、`test: …`、`refactor: …`；一次提交只做一件事。
- 禁止直接向 `main` 提交功能代码；禁止提交密钥、真实用户数据、临时目录、调试输出。

### 测试

- **单元测试必须覆盖**：解析器、状态机、权限/路径/安全边界、持久化/迁移、并发/恢复逻辑必须单测；修复 bug 必须带回归测试。
- **集成测试**：关键用户流程必须用真实 bridge/浏览器（或迁移后的 `pnpm test:e2e`）验证；发布前必须跑 `ROUNDS=3` 的 S1–S9 release gate。
- 禁止用“单测通过”冒充功能完成；未做真实运行/浏览器验证的能力必须如实标注未完成。
- 测试必须确定性：禁止依赖真实时间窗口、外部网络、真实用户状态；异步 UI 等待使用明确状态条件，不用裸 `sleep` 赌时序。

### 安全

- 禁止硬编码密钥、token、个人路径/真实数据到代码、测试、文档与截图。
- 敏感信息只用环境变量或 0600 本机密钥文件；日志/transcript/错误信息必须递归脱敏（`[redacted]`）。
- 远程/配对/移动端访问必须 scoped、可撤销、默认 loopback；新增网络面必须显式授权设计并经测试。
- 不删除用户文件/不覆盖未授权代码；worktree 清理必须保留未合并改动与可恢复路径。

## 5. 边界与沟通

### 禁止（未获用户明确授权）

1. **重构未授权代码**：不得借功能任务顺手重构无关模块或公共接口。
2. **升级主版本**：不得擅自升级产品主版本（如 v1.x → v2.0）或框架/运行时主版本（如 React 17→18 之外的跨主版本、Node 24→更高主版本等）；发布版本号由发布计划决定。
3. **删除文件**：不得删除入口页、旧兼容实现、文档、测试或用户数据；清理仅在明确授权与可回滚前提下进行。
4. 其他关键变更：技术栈迁移（如零构建 → React/TS/Vite/pnpm）、数据格式破坏性变更、入口/权限/安全边界改动、分支/发布流程变更，必须先确认。

### 沟通

- **中文回复**；内容简洁、结构化，先给结论与证据（命令输出/测试结果），不夸大、不把部分完成说成全部完成。
- **复杂任务先出计划**：先写清目标、范围、非目标、步骤、验收标准与风险，再执行；计划变更要同步更新文档。
- **关键变更确认**：涉及上面“关键变更”时先向用户说明选项与推荐方案并获得确认；日常技术实现细节自主决策并汇报。
- **问题带方案**：汇报问题时同时给出原因、影响与可执行修复方案；不把技术测试/验证工作丢给用户。
- **可追溯**：重要决定写入 `docs/` 或提交信息；每步有可复验的验收标准与记录。

---

## 6. 规则落地检查清单（每个任务/PR）

- [ ] 改动只涉及授权范围与文件；未删除文件、未升级主版本、未做未授权重构
- [ ] 命名/缩进/引号/模块边界符合本规则（新前端代码不写入 `work.html` 内联补丁）
- [ ] 单元测试覆盖新增/修复逻辑；关键流程有浏览器或真实 bridge E2E
- [ ] 无硬编码密钥/真实数据；日志/transcript 已脱敏；测试用临时 state
- [ ] 复杂改动先有计划并同步文档；关键变更已确认
- [ ] 验收证据（测试输出、截图/DOM、真实运行记录）真实可复现；部分完成如实标注
