# Agent Office — 项目规则（强制）

完整版本：`docs/DEVELOPMENT_RULES.md`；已同步到 `docs/DEVELOPMENT_PLAN_P1_P4.md` §8.1；Orca 产品解剖/计划：`docs/ORCA_ANATOMY.md`、`docs/ORCA_ALIGNMENT_PLAN.md`。用户最新指示优先于旧文档。

- **项目概述**：本地优先的多 Agent 编排工作台，协调者调度 Claude Code / Codex 等 Worker 在隔离 worktree 中完成任务并支持审批、队列、重试/Handoff、审阅与合入。当前栈：**React 18 + TypeScript + Vite + pnpm + Zustand（`web/`：`src/api`、`src/store`、`src/components`、`src/utils`、`src/styles`，测试 `*.test.tsx`，`web/tests/e2e`）+ Python 3.9 标准库后端**（`bridge.py`/`orchestration.py`/`session_host.py`/`runner.py`/`code_workspace.py`/`agent_sessions.py`/`project_config.py`/`serve.py` 等）。旧 `work.html`/`index.html`/`workbench.html` 等保留兼容，不删除；`/` 默认新工作台。
- **开发环境**：只用 pnpm（`web/package.json` 固定 `pnpm@12.21.0`，提交 lock）；命令 `cd web && pnpm dev|build|typecheck|lint|format:check|test|test:e2e`；`bash scripts/check-web.sh`（6 套真实 bridge E2E）；`python3 -m unittest discover -s tests`；`bash scripts/check.sh`；发布 `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh`；`web/.env.local` 不提交；密钥只用 `~/.agent-office/providers.json`（0600）或环境变量；测试只用临时 `BRIDGE_STATE_DIR`/临时端口/临时仓库，不碰真实 `~/.agent-office`。
- **代码规范**：ESLint + Prettier，2 空格、单引号、分号，TypeScript strict，**interface 优先 `type` 次之**；函数组件 + 单一 Zustand store + `utils/`，API 走 `src/api/client.ts`；组件 PascalCase、函数 camelCase、常量 UPPER_SNAKE_CASE；CSS 只用 `tokens.css` 变量；Python PEP 8（4 空格，3.9 语法）；禁止继续往 `work.html` 堆内联补丁脚本或新增 `window.fetch` 包装。
- **工作流程**：`feature/xxx` → `dev` → `main`（main 仅发布合并/打 tag）；Conventional Commits（如 `feat: 登录页`）；**单元测试必须覆盖新增/修复，关键流程必须真实 bridge/浏览器 E2E**；禁止硬编码密钥、日志/transcript 必须脱敏、测试用临时 state。
- **边界与沟通**：未获授权禁止重构无关代码、升级主版本、删除文件；中文回复；复杂任务先出计划（目标/范围/非目标/文件边界/步骤/验收/风险）；关键变更（技术栈/数据格式/入口·权限·安全边界/分支发布/大范围重构）先确认；问题带解决方案；不把测试丢给用户；部分完成如实说明；并行 worker 只改自己文件、不 commit/push，由主线程审查/复测/收口。
