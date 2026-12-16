# 夜间持续打磨与全量验证计划（2026-12-16 17:30 → 2026-12-17 09:30）

> 用户授权：不询问、持续工作到次日 09:30；次日 08:00 起做一次全量功能验证（网页测试、数据验证、数据源验证等）。遵守 `docs/DEVELOPMENT_RULES.md`：不删除文件、不升级主版本（v1.x 内发布 v1.75.0）、不碰真实 `~/.agent-office` 写入、测试用临时 state/端口/仓库、不输出密钥、真实数据不进入公开文档。

## 目标

1. 在 v1.74.0 基础上补齐 Orca 对齐计划中最高价值且可在夜间完成的功能：**检查点与回溯（S3-3）**、**Goals 完成标准（S4-5）**、**Codex 持久 resume（S2-2b）**、**多仓 Task Folder（S3-1 MVP）**、**Needs You 收件箱（S4-1 剩余）**、**安全 Markdown 表格/图片与状态中文化**。
2. 交付**可复用的数据/数据源验证**能力（CLI + 模块 + 测试），并在 08:00 对真实本地安装副本与只读真实 state 执行验证。
3. 所有新增/修复逻辑有单元测试；关键流程有真实 bridge/浏览器 E2E；发布 v1.75.0 并部署到本机 `AgentOffice.app` 副本；08:00–09:30 完成全量验证并写报告。

## 波次与文件所有权

### Wave 1（17:45–20:00，5 路并行）
- **W31 检查点后端**：新增 `checkpoints.py`、`docs/CHECKPOINTS.md`、`tests/test_checkpoints.py`；小幅接入 `code_workspace.py`/`bridge.py`（仅检查点端点与快照/恢复调用）。
- **W32 Goals 后端**：`orchestration.py`（goal 字段/状态机/校验）、`bridge.py`（goal API + 协调者轮次后评估/自动继续）、`docs/RUN_GOALS.md`、`tests/test_run_goals.py`。
- **W33 Codex 持久 resume**：`agent_sessions.py`、`local_agents.py`、`bridge.py`（仅启用 Codex 适配所需最小改动）、`docs/AGENT_SESSIONS.md`、`tests/test_coordinator_session_resume.py` 扩展。
- **W34 数据/数据源验证**：新增 `health_check.py`、`scripts/verify-data.py`、`docs/DATA_VALIDATION.md`、`tests/test_health_check.py`（不修改 `bridge.py`）。
- **W35 前端安全 Markdown 与打磨**：`web/src/utils/markdown.ts`、`MarkdownMessage.tsx` 及测试（表格/安全图片链接）、后端状态中文映射（`web/src/utils/statusMeta.ts`/相关组件与测试）、`web/tests/e2e/real-bridge-writes.mjs` 偶发等待不稳修复。

### Wave 2（20:00–23:30，4 路并行）
- **W36 检查点 UI**：`web/src/components/checkpoints/*` + `client.ts`/`store.ts`/`App.tsx`/Inspector 接入 + 单测 + mock 路由。
- **W37 Goals UI**：`web/src/components/goals/*` + `client.ts`/`store.ts`/NewRun/Inspector/Composer 接入 + 单测。
- **W38 多仓 Task Folder 后端 MVP**：新增 `multi_repo.py` + `code_workspace.py`/`bridge.py` 最小接入 + `docs/MULTI_REPO.md` + `tests/test_multi_repo.py`。
- **W39 Needs You 收件箱**：`web/src/components/needsyou/*` + Header/App 接入 + 单测 + mock 路由（基于既有 API/store）。
- **W40 新功能真实 bridge E2E**：`web/tests/e2e/real-bridge-newfeatures.mjs`（按契约 testid 编写 Goals/检查点/Needs You 流程），接入 `scripts/check-web.sh`；主线程合并后校准。

### Wave 3（23:30–05:00）
- 合并收口、冲突解决、真实 E2E 校准；多仓 UI/放置等剩余项视情况补位（仅在不破坏门禁前提下）。
- 文档/CHANGELOG/ACCEPTANCE 更新，版本升至 **v1.75.0**；`ROUNDS=3 bash scripts/release-gate.sh` 3/3；部署本机安装副本并重启；只读检查真实本地应用。

### 验证窗口（08:00–09:30）
1. `bash scripts/check-web.sh`（typecheck/test/lint/build + mock + 真实 bridge E2E 全套）。
2. `python3 -m unittest discover -s tests` 全量。
3. `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` 最终 3/3。
4. **网页测试**：安装副本真实浏览器打开 `/`、`/classic/`、`/work.html`、`/workbench.html`；桌面 1440 + 移动 390；新建/打开只读真实 Run；无控制台错误/横向溢出；新功能（Goals/Checkpoints/Needs You）真实操作；截图只放 `/tmp`。
5. **数据验证**：`python3 scripts/verify-data.py --state-dir ~/.agent-office --json`（只读）检查 orchestration/code-workspace 状态、引用完整性、队列/邮箱/Gate/任务、孤儿 worktree、密钥不泄露、权限；对临时真实 bridge 数据再跑一次写入后校验。
6. **数据源验证**：同脚本 `sources` 部分检查 providers.json 权限/结构（仅脱敏摘要）、本机 Agent 探测（Claude/Codex 版本）、工作区 git 仓库与 worktree、远端脱敏、可选真实 Codex/Claude 轻量冒烟（临时目录、最小输出）。
7. 证据写入 `docs/GLOBAL_CHECK.md` 与 `docs/OVERNIGHT_20261216_REPORT.md`；确认本机应用与运行服务为 v1.75.0、无残留测试进程/daemon。

## 验收基线
- 不破坏旧入口与 45 个浏览器自检页；不删除文件；不改真实 state。
- 新增功能均有单测 + 至少一条真实 bridge/浏览器验证；未完成/未验证项如实写入报告。
