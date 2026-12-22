# DOGFOOD_LOG · 自用反馈日志

> 用 Agent Office 工作台管理 Agent Office 开发时遇到的所有摩擦/缺陷。规则见 [`docs/workbench/README.md`](workbench/README.md) §7。
> 级别：P0 阻塞（当版 1 个工作日内修/绕过）· P1 明显影响效率（当版或下版 Wave 1 修）· P2 建议（进 backlog）。

| 日期 | 场景 / 步骤 | 现象 | 期望 | 级别 | 处理版本 | 状态 | 证据 |
|---|---|---|---|---|---|---|---|
| 2026-12-21 | S0 收口：检查本机工作台 | 运行中的安装副本为 1.89.0（`/health`），落后 v1.92 基线 | 同步安装副本并重启到 v1.92.0 后再开始派工 | P1 | S0 | 已处理（同步并重启，`/health version=1.92.0 bootId=2bc5eaaa`） | `/health version=1.89.0` → `1.92.0` |
| 2026-12-21 | M2 冒烟 Worker（只读任务 T93-0）：派工 → 等待完成 | Worker 实际正确完成（agentLog 有 3 行摘要，exit 0，无文件改动），但状态为 `failed: empty_run`——runner 把无 diff 视为失败 | 只读/调研型任务应能标记成功，或派工时可选任务类型 | P1 | v1.94.0（T94-0） | 已修复：`allowEmptyDiff` 全链路（派工 → Dispatch/Run → CodeRun → `runner.py --allow-empty-diff`；空 diff + exit 0 → `waiting_approval` / `no_change_allowed`，可正常验收合入）；`tests/test_dogfood_fixes.py` | `~/.agent-office/code/logs/cr-46439cadd1-agent.log`；Worker 详情 `errors=empty_run` |
| 2026-12-21 | M2 冒烟 Worker（worktree 依赖）：新 worktree 跑前端测试 | worktree 内存在 `orca.yaml` 且 `project_config` 解析出 `setupCommand`，但 run 的 `setupStatus=not_configured`：orchestration 派工 body 显式带 `setupCommand: ""`（桥接 `_start_orchestration_worker`）覆盖了 `orca.yaml` 默认值，新 worktree 无 `web/node_modules` | 派工未显式指定 setup 时应继承 `orca.yaml` 的 `setup` | P1 | v1.94.0（T94-0） | 已修复：`_start_orchestration_worker` 不再显式传空 `setupCommand`，新 worktree 继承 `orca.yaml` 的 `setup`（显式值与 `setupMode=skip` 仍优先）；`tests/test_dogfood_fixes.py` | `cr-46439cadd1` run `setupStatus=not_configured`；`project_config.load_project_config(repo)` 返回 `setupCommand` |
| 2026-12-21 | v1.94 派工验收（Worker accept 合入 base）：主仓库工作树有并行主会话未提交改动 | `accept` 把任务标为 done 但 `mergedToBase=false`，`baseMerge={status:409, code:'worktree_dirty'}`（`merge_code_run_to_base` 要求项目检出干净）；主线程降级为干净临时 worktree `git merge --no-ff ao/cr-*` 手动合入 feature 分支 | 主会话在主仓库的并行编辑不阻塞 Worker 验收合入（或明确提示先处理未提交改动） | P1 | 待排（建议 v1.95+） | 已绕过（T94-0/1/2 均由主线程干净 worktree 手动合入；任务单 T94-4 仍可继续） | `orchestration.json` 中 otask-7a8d21f2fbb5 / otask-a12ef2fe8f80 baseMerge；`git log feature/v1.94-worktree-board` |
| 2026-12-21 | 主会话执行开发任务（auto-edits）：逐条审批 Bash 命令 | 每条 Bash 命令都弹审批卡；点「始终允许（本会话/本项目）」后换一条命令仍继续询问（规则按精确命令哈希 `Bash:cmd:<hash>` 匹配；本机审计 24 条规则 / 0 次自动放行，`ags-277ea9355c9e` 53 次审批中 19 次 allow_always） | 「始终允许」对 Bash 按作用域生效：后续低/中风险命令自动放行，高风险仍逐次确认 | P1 | v1.94.0 | 已修复并随 v1.94.0 发布：`agent_permissions.py` 工具级规则 `Bash:*` + `agent_chat_host.py` 风险门控（低/中风险自动放行，高风险仍逐次确认）；单测 3 项 + `tests/test_agent_chat.py` 审批用例 | `agent-permissions.json`；`~/.agent-office/agent-sessions/ags-277ea9355c9e/events.jsonl` |
| 2026-12-21 | v1.94 派工长任务（T94-4 接线 + 真实 bridge E2E）：派工 → 等待完成 | 改动已全部写齐（14 文件）且复跑全部验收命令通过，但 Worker 在迭代 E2E 时撞到默认 2400s 超时被判 `failed: timeout`，需主线程接管提交 | 长任务可设置更长超时，或 E2E 调试拆成独立任务/先交付再迭代 | P1 | 待排（建议 v1.95+） | 已绕过（主线程在 Worker worktree 复跑 Python 7+44 项、typecheck/lint/format、Vitest 112 文件/1210 项、build、真实 bridge E2E 全通过后收口 `ec1c41d` 并合入） | `disp-d98d98da11fd`；`web/tests/e2e/real-bridge-worktrees.mjs` |
| 2026-12-22 | 主会话执行开发任务：消息慢、看不到动态信息 | 主会话 Claude 未开 `--include-partial-messages`，回复只在整条消息完成后出现；Worker 用 `--output-format text` 日志无法解析工具步骤，运行中 Worker 条「最近活动」为空；部署副本仍是 1.92 旧界面 | 回复实时流式出现；运行中 Worker 可见最近工具调用与输出；新界面实际部署 | P1 | v1.94.0 | 已修复：主会话 `assistant_delta` 流式预览（`SessionThread` 生成中气泡）；Worker 改 `stream-json --verbose` + `list_workers` 解析运行中日志填充 `toolCalls`；v1.94.0 部署到本机安装副本 | `agent_chat_host.py`、`local_agents.py`、`session_workers.py`；`SessionThread.test.tsx`、`tests/test_session_workers.py` |
| 2026-12-22 | 协作时间线：打开当前运行时间线 | 只有 3 个节点（你 / 发给 Claude Code ×2）与横向虚线，没有数据流；且部署副本还是旧版卡片时间线 | 真实 Worker 过程（工具调用 / 输出）进入时间线，界面可读 | P1 | v1.94.0 | 已修复：Trace Viewer 重做（`TimelinePanel` / `timeline.css`）+ `adapt_run_timeline` 渲染 Worker 活动步骤（`tool`/`step` 子节点，单 Run ≤80 步）；`tests/test_timeline.py`、`timelineUtils.test.ts`、`real-bridge-timeline.mjs` | `docs/TIMELINE.md`；`timeline.py` |
| 2026-12-22 | v1.94 部署后派工（orca.yaml setup 生效）：新 worktree 执行 `setup` 钩子 | `worktree setup hook failed (exit 127): /bin/sh: pnpm: command not found`——setup env 的 PATH 来自 `local_agents.path_env()`，只含 `~/.local/bin`（有 node/npm 无 pnpm）与 nvm/homebrew，缺 `~/.local/node-*/bin`（pnpm 12 在这里） | 派工 setup 钩子能找到 pnpm（Finder/最小 PATH 启动也不失败） | P1 | v1.95.0 | 已修复：`local_agents._path_dirs()` 追加 `~/.local/node-*/bin`；单测 `test_path_env_includes_local_node_distribution_bins`；本次派工前先以完整 PATH 重启本机 bridge | `disp-b2824017e01c`/`disp-de8349ae51cd`；`~/.agent-office/code/logs/cr-2e6fffbaa7-runner.log` |
| 2026-12-21 | M2 冒烟 Worker（Claude CLI）：读取 agentLog | agentLog 出现 `[claude-code:unrecognized_model] {"model":"deepseek-flash[1m]"}`（anthropic Provider 默认模型被带入 Claude CLI 环境）；任务仍正常完成 | Worker 使用与 CLI 兼容的模型名，或不产生误导性警告 | P2 | 观察 | 待观察（若影响编码质量再升级） | `~/.agent-office/code/logs/cr-46439cadd1-agent.log` |

## 开工前预判观察项（重点验证，未发生不记入上表）

1. 主会话派 Worker 一次只建一个 Run（无跨任务依赖）——波次管理是否够顺手；v1.94 工作树看板能否缓解。
2. Worker 详情抽屉里的日志 / diff / tests / 耗时是否足以审查，验收合入是否顺畅。
3. Gate 提问 / 审批是否容易漏（v1.95 前分散在各 Worker 抽屉；v1.95 后看统一收件箱与顶栏计数）。
4. 审阅 Worker 产出是否方便（v1.96 前靠 diff 与口述；v1.96 后看批注与交付卡）。
5. 长开发主会话的上下文问题（v1.93 快问快答 / 交接是否真的更快、是否少爆窗）。
6. worktree 依赖是否自动装好（`orca.yaml` setup）、测试是否跑得动。
