# Agent Office 开发工作台作业手册（Dogfooding）

> 适用周期：v1.93 → v1.98（2026-12-22 起）。完整计划见 [`docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md`](../DEVELOPMENT_PLAN_v4_INTEGRATED.md)。

## 1. 角色

| 角色 | 是谁 | 职责 |
|---|---|---|
| 产品负责人 | 用户 | 确认关键变更、处理 Needs You、验收发布 |
| 主协调者 / 主线程 | Claude Code 主线程 + 工作台「Agent Office 开发主会话」 | 冻结契约、提交任务单、派 Worker、审查/复测/验收合入、跑门禁与发布、维护 DOGFOOD 日志 |
| Worker | 真实 Claude Code / Codex CLI（由工作台在独立 worktree 启动） | 只改任务单白名单内文件；不 commit/push；自测并在交付里写明变更/测试/遗留 |

## 2. 作业载体

- 唯一主路径：工作台「主会话 + 派 Worker」（`POST /agent-sessions/<id>/workers`）。每次派工自动创建绑定主会话的 Run + Task + Dispatch，并在独立 worktree 启动 Worker。
- 主线程可用 UI 或 `scripts/workbench_dev.py` 驱动工作台；**聊天窗口只做决策、汇总和发布说明，不再直接派实现任务**。
- 工作台的 Worker 条 / Worker 详情抽屉用于查看日志、工具块、diff、tests、Gate；Needs You 统一收件箱用于处理 Gate/审批（v1.95 起）。
- 任务依赖用波次表达：Wave 1 并行 2–3 个独立任务；验收合入后再做 Wave 2 接线/E2E。

## 3. 任务单

位置：`docs/workbench/tasks/v1.9x/<TaskID>_<slug>.md`，由主线程在版本 feature 分支上先提交，再派工。

模板：

```markdown
# T93-1 · 短标题

## 目标
（1–3 句）

## 现有基础（先读）
（文件/方法/接口）

## 文件白名单
- 新建：...
- 修改：...
- 禁止：改白名单外文件 / 改旧接口语义 / commit/push / 删除文件 / 测试指向真实 ~/.agent-office

## 接口契约
（请求/响应/错误码/文案）

## 验收命令
（必须真实执行的命令）

## 交付格式
变更文件清单 / 每条验收命令与结果 / 未完成与风险 / 需主线程接线事项
```

任务单全文即 Worker 的 `spec`（工作台上限 8000 字符，超限请精简）。

## 4. 派工协议

1. 主线程在 `feature/v1.9x-...`（从 `dev` 切出）提交本版任务单与接口契约，确认 `bridge.py` 行数预算。
2. `workbench_dev.py dispatch <sessionId> --task-file <任务单> --agent claude|codex --base-branch feature/v1.9x-... [--permission-mode auto-edits]`；或 UI「派 Worker」填同样内容。
   - 标题自动取任务单首行（`<TaskID> · <标题>`），最多 120 字符；
   - 并发先 2–3 路；常规权限 `auto-edits`，涉及安全/发布用 `supervised`。
3. Worker 跑在独立 worktree（`orca.yaml` 的 `setup` 会自动 `pnpm --dir web install --frozen-lockfile`）。Worker 遇到不确定走 Gate（`/ask`）或在交付里列出。
4. 主线程审查：`workbench_dev.py list/show` 或 UI Worker 详情 → 看 diff/tests/error → 在独立检查环境复跑任务单验收命令 → 通过则 `workbench_dev.py accept <taskId>`（**必须确认 `mergedToBase=true`**；未合入按 `baseMerge.code` 处理）→ 不通过 `retry --feedback` 或追加消息。

## 5. 发布协议（每版由主线程执行）

1. 在 feature 分支复跑：`python3 -m unittest discover -s tests`、`pnpm --dir web typecheck && lint && format:check && test && build`、`bash scripts/check.sh`、`bash scripts/check-web.sh`。
2. `ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` 3/3。
3. feature → `dev` → `main` 并打 tag `vX.Y.0`；同步安装副本（`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"`）并重启本机 bridge/serve；`/health` 版本核对；真实入口只读走查。
4. 更新 `VERSION`、`CHANGELOG.md`、`docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md`、相关专题文档；导出工作台证据到 `docs/evidence/workbench/vX.Y.Z/`（`workbench_dev.py list <sessionId> --json` 脱敏摘要）。
5. 自用验收 + `docs/DOGFOOD_LOG.md` 分诊。

## 6. 降级通道

若工作台自身缺陷阻塞开发（派工 5xx、Worker 起不来、Gate 丢消息），主线程可临时用 `workbench_dev.py` 直调 bridge 或本地 git worktree 推进，但必须：

- 在 `docs/DOGFOOD_LOG.md` 记 P0；
- 1 个工作日内修复或给出绕过方案；
- 不得长期绕过工作台。

## 7. 自用反馈（DOGFOOD）

- 任何使用摩擦写进 `docs/DOGFOOD_LOG.md`：日期 / 场景 / 步骤 / 现象 / 期望 / 级别 / 处理版本 / 状态 / 证据。
- 分级：**P0** 阻塞（当版 1 个工作日内修/绕过）；**P1** 明显影响效率（当版收尾或下版 Wave 1 修）；**P2** 进 backlog。
- 每版双验收：产品验收（E2E + 门禁）+ 自用验收（用工作台完成本版开发闭环并记录）。
- 每版新能力从下一版起立即用于开发：v1.93 快问快答/交接 → v1.94 起用；v1.94 工作树看板 → v1.95 起用；v1.95 统一 Needs You → v1.96 起用；v1.96 批注/交付卡 → v1.97 起用；v1.97 AI 审阅/返工 → v1.98 起用。
