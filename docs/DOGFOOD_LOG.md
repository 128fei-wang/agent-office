# DOGFOOD_LOG · 自用反馈日志

> 用 Agent Office 工作台管理 Agent Office 开发时遇到的所有摩擦/缺陷。规则见 [`docs/workbench/README.md`](workbench/README.md) §7。
> 级别：P0 阻塞（当版 1 个工作日内修/绕过）· P1 明显影响效率（当版或下版 Wave 1 修）· P2 建议（进 backlog）。

| 日期 | 场景 / 步骤 | 现象 | 期望 | 级别 | 处理版本 | 状态 | 证据 |
|---|---|---|---|---|---|---|---|
| 2026-12-21 | S0 收口：检查本机工作台 | 运行中的安装副本为 1.89.0（`/health`），落后 v1.92 基线 | 同步安装副本并重启到 v1.92.0 后再开始派工 | P1 | S0 | 已处理（同步并重启，`/health version=1.92.0 bootId=2bc5eaaa`） | `/health version=1.89.0` → `1.92.0` |
| 2026-12-21 | M2 冒烟 Worker（只读任务 T93-0）：派工 → 等待完成 | Worker 实际正确完成（agentLog 有 3 行摘要，exit 0，无文件改动），但状态为 `failed: empty_run`——runner 把无 diff 视为失败 | 只读/调研型任务应能标记成功，或派工时可选任务类型 | P1 | v1.94 Wave 1（T94-0） | 已排期（`docs/workbench/tasks/v1.94/T94-0_dogfood_fixes.md`）；workaround：实现类任务都有文件改动 | `~/.agent-office/code/logs/cr-46439cadd1-agent.log`；Worker 详情 `errors=empty_run` |
| 2026-12-21 | M2 冒烟 Worker（worktree 依赖）：新 worktree 跑前端测试 | worktree 内存在 `orca.yaml` 且 `project_config` 解析出 `setupCommand`，但 run 的 `setupStatus=not_configured`：orchestration 派工 body 显式带 `setupCommand: ""`（桥接 `_start_orchestration_worker`）覆盖了 `orca.yaml` 默认值，新 worktree 无 `web/node_modules` | 派工未显式指定 setup 时应继承 `orca.yaml` 的 `setup` | P1 | v1.94 Wave 1（T94-0） | 已排期（`docs/workbench/tasks/v1.94/T94-0_dogfood_fixes.md`）；workaround：任务单要求 Worker 先 `pnpm --dir web install --frozen-lockfile` | `cr-46439cadd1` run `setupStatus=not_configured`；`project_config.load_project_config(repo)` 返回 `setupCommand` |
| 2026-12-21 | v1.94 派工验收（Worker accept 合入 base）：主仓库工作树有并行主会话未提交改动 | `accept` 把任务标为 done 但 `mergedToBase=false`，`baseMerge={status:409, code:'worktree_dirty'}`（`merge_code_run_to_base` 要求项目检出干净）；主线程降级为干净临时 worktree `git merge --no-ff ao/cr-*` 手动合入 feature 分支 | 主会话在主仓库的并行编辑不阻塞 Worker 验收合入（或明确提示先处理未提交改动） | P1 | 待排（建议 v1.95+） | 已绕过（T94-0/1/2 均由主线程干净 worktree 手动合入；任务单 T94-4 仍可继续） | `orchestration.json` 中 otask-7a8d21f2fbb5 / otask-a12ef2fe8f80 baseMerge；`git log feature/v1.94-worktree-board` |
| 2026-12-21 | 主会话执行开发任务（auto-edits）：逐条审批 Bash 命令 | 每条 Bash 命令都弹审批卡；点「始终允许（本会话/本项目）」后换一条命令仍继续询问（规则按精确命令哈希 `Bash:cmd:<hash>` 匹配；本机审计 24 条规则 / 0 次自动放行，`ags-277ea9355c9e` 53 次审批中 19 次 allow_always） | 「始终允许」对 Bash 按作用域生效：后续低/中风险命令自动放行，高风险仍逐次确认 | P1 | v1.93 补丁 | 已修复（`agent_permissions.py` 工具级规则 `Bash:*` + `agent_chat_host.py` 风险门控；新增单测 3 项） | `agent-permissions.json`；`~/.agent-office/agent-sessions/ags-277ea9355c9e/events.jsonl` |
| 2026-12-21 | M2 冒烟 Worker（Claude CLI）：读取 agentLog | agentLog 出现 `[claude-code:unrecognized_model] {"model":"deepseek-flash[1m]"}`（anthropic Provider 默认模型被带入 Claude CLI 环境）；任务仍正常完成 | Worker 使用与 CLI 兼容的模型名，或不产生误导性警告 | P2 | 观察 | 待观察（若影响编码质量再升级） | `~/.agent-office/code/logs/cr-46439cadd1-agent.log` |

## 开工前预判观察项（重点验证，未发生不记入上表）

1. 主会话派 Worker 一次只建一个 Run（无跨任务依赖）——波次管理是否够顺手；v1.94 工作树看板能否缓解。
2. Worker 详情抽屉里的日志 / diff / tests / 耗时是否足以审查，验收合入是否顺畅。
3. Gate 提问 / 审批是否容易漏（v1.95 前分散在各 Worker 抽屉；v1.95 后看统一收件箱与顶栏计数）。
4. 审阅 Worker 产出是否方便（v1.96 前靠 diff 与口述；v1.96 后看批注与交付卡）。
5. 长开发主会话的上下文问题（v1.93 快问快答 / 交接是否真的更快、是否少爆窗）。
6. worktree 依赖是否自动装好（`orca.yaml` setup）、测试是否跑得动。
