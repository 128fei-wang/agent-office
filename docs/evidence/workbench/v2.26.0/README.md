# v2.26.0 工作台作业与验收证据（2026-12-28）

**主题**：数据膨胀治理 + 上下文治理。把「数据越用越大」和「上下文越聊越满」变成可见、可预览、可执行、可调节的治理能力。
版本号说明：并行会话使用 v2.25.0（Apple Window Orbit），本次发布定为 **v2.26.0** 避开 tag 冲突；任务编号沿用派发时的 T2250-*。

## 实现摘要

- **数据治理快照**（`data_governance.py` + `GET /data/retention/storage`）：12 类目存储统计（worktrees / logs / archives / backups / sessions / uploads / deliveries / orchestration / databases / bridgeState / permissions / other），每项含 bytes/files/count/actionable/hint（worktrees 指向「工作树看板 → 清理旧工作树」）。
- **留存扩展**（`retention.py` / `retention_service.py`）：策略新增 `archiveKeepCount=20`、`archiveMaxAgeDays=60`、`backupKeepUpdater=1`、`backupKeepOthers=3`、`backupMaxAgeDays=14`、`bridgeStateMaxAgeDays=7`、`vacuumDatabases=true`；`apply_governance` 归档/备份/桥状态按「超个数且超龄」保守清理、updater 最新回滚备份永不删、数据库 VACUUM；`/data/retention/run` 支持 `categories` 过滤与 dryRun 零破坏；报告新增 `governanceFreedBytes`/`governanceWouldFreeBytes`/archives/backups/bridgeStates/databases 明细；`bridge.py` 未改动。
- **上下文预算设置**（`session_context.py` + `agent_chat.py`）：`agent-context-settings.json`（0600）`budgetTokens`(1024..2000000, 默认 16000)、`handoffBudgetTokens`(1024..200000, 16000)、`warnRatio`(0.1..0.95, 0.7)、`criticalRatio`(0.15..1.0, 0.9 且 > warnRatio)；`GET/POST /agent-sessions/context/settings`；`estimate_context` 新增 `level` / `recommendedAction` / `ledger`（回合数、输入/输出/总 tokens、费用、峰值/平均/最近、最近 12 回合历史）；`_session_handoff` 默认使用 `handoffBudgetTokens`。
- **前端**：`HealthPanel` 内「数据治理」区（总量、类目+hint、预览 → 报告 → 确认执行 → 重载快照）；`ContextMeter` 等级徽标/进度条、用量账本与历史条、建议动作与交接高亮；新增 `ContextBudgetModal`（预设 16K/32K/64K/128K/200K、前端校验、保存后刷新）；CSS 仅用 `var(--ao-*)`。

## 工作台作业（workers.json）

| 任务 | 派发 | Worker | 改动 | 合并 |
|---|---|---|---|---|
| T2250-1 后端数据治理 | `disp-be9f68f2f85a` / `run-b642409dd859` | Claude Code (`cr-4d7e436bba`) | 6 文件 +2050 -5（`data_governance.py` 新、`retention.py`、`retention_service.py`、`scripts/check.sh`、2 个测试文件） | `ao/cr-4d7e436bba` → 手动 merge `449f720` |
| T2250-2 后端上下文治理 | `disp-4d461561846a` / `run-e7374bfddaa7` | Claude Code (`cr-71f745c258`) | 4 文件 +990 -3（`session_context.py`、`agent_chat.py`、2 个测试文件） | `ao/cr-71f745c258` → 手动 merge `011c26f` |
| T2250-3 前端治理与上下文 | `disp-91d8c9fb0c07` / `run-5b0580e47e53` | Claude Code (`cr-5f844fcd32`) | 12 文件 +2439 -63（api、`HealthPanel`、`ContextMeter`、`ContextBudgetModal`、CSS、测试） | `ao/cr-5f844fcd32` → 手动 merge `2968197` |

说明：并行会话占用共享主仓库（未提交改动 / 主仓库检出 dev），bridge 的自动 base 合入会报 `worktree_dirty` 且在干净 dev 上可能误快进 dev，因此主线程在各 Worker worktree 复核并提交其 `ao/cr-*` 分支，再在自己的独立 worktree（`feature/v2.25.0-data-context-governance`，基于 dev `0977f97`）手动 merge；三个任务在工作台保持 review 状态（未调用 accept 以避免改动主仓库 dev）。

## 验证

- **Worker 复测**：T2250-1 `test_data_governance + test_retention + test_retention_service` 61 项 OK；T2250-2 `test_session_context + test_agent_chat + test_agent_chat_v187 + test_needs_you` 58 项 OK；T2250-3 `health + mainsession` 35 文件 / 440 项 OK；合并后目标后端测试 119 项 OK、类型检查与构建通过。
- **独立复验（干净 worktree）**：`python3 -m unittest discover -s tests` **1321 项 OK（705.856s，skipped=1）**（较 v2.24.0 +35）；`check.sh` OK；`check-web.sh` 全绿（第 4 次运行）：typecheck、**132 文件 / 1715 项 Vitest**（+24）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**。前三次运行遇环境型 flake：legacy Composer 发送 `waitForResponse` 超时、黄金流程全部断言通过后 teardown `ENOTEMPTY`、既有 Inspector 用例负载偶发（单跑 16/16 通过）。
- **发布门禁**：最终提交 `a8d7576` 上 `RELEASE GATE: PASS (2.26.0)` **3/3 轮**一次通过（约 50.2 分钟；S2–S4 1321 项 OK 708.353s；S6 三轮 1321 项 OK 697.707 / 690.636 / 696.142s + 45/45 浏览器自检页 68.6 / 64.2 / 68.6s；S8 bootId=d55ec64c）。
- **部署**：从干净 worktree 同步 2.26.0；重启后 `/health` `version=2.26.0`（bootId `bfc0553c3e0ff755` → final_sweep 重连后 `40cbfff1ae9b00f3`）；用户的自动允许保持开启（`agent-permissions-settings.json` 原样未动）、`agent-context-settings.json` 未被真实入口验证创建。
- **真实部署 5173 只读走查（`verify_v2260_readonly.cjs`，未写任何文件）**：
  - 上下文设置默认 `{budgetTokens:16000, handoffBudgetTokens:16000, warnRatio:0.7, criticalRatio:0.9}`；主会话胶囊「上下文 ≈ 46.8k / 16k · 估算 上下文接近上限」、等级「上下文接近上限」、建议「上下文接近上限，建议立即交接」+ 立即交接入口（handoff CTA 1 个）；账本「暂无用量账本（等待首个回合上报 usage）」（该会话事件未带 provider usage）；预算面板加载 16000/16000/0.7/0.9。
  - 数据治理总量「2.1 GB · 93,511 个文件」：工作树 1.7 GB（10 项，提示去工作树看板清理）、运行日志 146.8 MB（66）、归档包 92.5 MB（26）、备份 36.6 MB（2）、会话记录 3.7 MB（9）、数据库 38.8 MB（2）、编排状态 15.3 MB（1）、桥临时状态 575.5 KB（2）、权限审计 751.3 KB（2）。预览报告「预览：可释放 575.5 KB（归档 0、备份 0、桥状态 2）；日志将归档 0 个 / 轮转 0 个」，预览后确认执行按钮启用（未点击）；控制台错误 0。
- **完整状态切换（临时 state 的真实 bridge + 同版安装构建产物，`harness_v2260_temp.sh` + `verify_v2260_temp.cjs`）**：
  - 上下文：种子 2 回合（input 500/800、output 100/120）→ 账本「回合 2 · 输入 1.3k · 输出 220 · 峰值输入 800 · 平均输入 650」；非法预算 10 → 前端拦截「预算不合法：budgetTokens 需为 1024–2000000 的整数」且不保存；保存 1024 → API 持久化、胶囊「上下文 ≈ 800 / 1k · 上下文偏高」、详情建议「上下文偏高，建议准备交接」+ 立即交接入口；预设 64000 保存 → 设置 64000、胶囊「上下文 ≈ 800 / 64k」、等级徽标消失；API 非法值 400 `invalid_settings`、非法 JSON 400 `bad_request`。
  - 数据治理（temp bridge 环境变量策略：archiveKeepCount=1/archiveMaxAgeDays=30/backupKeepOthers=1/backupMaxAgeDays=7/bridgeStateMaxAgeDays=7）：快照 1.59 MB / 62 文件；预览「可释放 16.9 KB（归档 4、备份 1、桥状态 2）」；未确认执行 400 `confirmation_required`；确认执行「已释放 1.3 MB（归档 4、备份 1、桥状态 2、数据库 VACUUM 2：1.3 MB → 80 KB）」；执行后快照 335 KB / 55 文件（归档 20 KB→8 KB 仅留最新/未超龄，备份 33.8 KB→29.6 KB，桥状态 33 B→11 B，数据库 1.2 MB→267 KB）。控制台 3 条 400 均为脚本故意触发的校验用例。
- **回归**：`verify_2200` 符合（consoleErrors=0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=65ms、verify_230_reconnect 正常、全部探测 consoleErrors=0、SWEEP_EXIT=0）。
- 日志：`wt/v2260-unittest.log`、`wt/v2260-checkweb4.log`、`wt/v2260-gate.log`、`wt/v2260-sweep.log`。

## 截图

- `live-context.png` / `live-context-budget.png` — 真实部署 5173：上下文胶囊/建议与预算面板（只读）
- `live-governance.png` / `live-governance-preview.png` — 真实部署：数据治理类目与预览报告（未执行）
- `temp-context-warn.png` / `temp-context-ok.png` / `temp-context-budget.png` — 临时 state：偏高等级+建议、64K 后恢复、预算面板
- `temp-governance-before.png` / `temp-governance-preview.png` / `temp-governance-after.png` — 临时 state：治理前快照、预览、确认执行后

## 说明与边界

- 数据治理只对 retention 自管的类目执行删除/VACUUM（归档、备份、桥临时状态、数据库）；工作树由既有工作树看板清理流程管理（治理台仅展示占用与指引）；会话/上传/交付物/权限审计只展示不自动删除。
- 上下文账本基于 `turn_complete.usage` 上报；未上报 usage 时仅显示文本估算（source=estimate）与空账本提示；预算与比例是全局设置（不按会话单独配置）。
- 真实入口验证未改动用户设置；临时 state 全部在 `/tmp/ao-v2260-state.*` 并已清理。
- 并行会话：另一会话在 `feature/v2.25.0-apple-window-orbit` 工作（使用 v2.25.0 名）；本地 `dev` 未被本次发布改动，v2.26.0 tag 在 `feature/v2.25.0-data-context-governance`（基于 dev `0977f97`）。
