# v1.99 · AI 同事 v1（模板 Bot + 灵魂/记忆文件 + 自动化绑定 + 运行记录）（任务单）

> 上游计划：[`docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md`](../../../DEVELOPMENT_PLAN_v4_INTEGRATED.md) §3.6；基线 `dev`（含 v1.98.0）；分支 `feature/v1.99-ai-colleagues`；任务编号 T99-1..5。执行通道：**Claude + Gemini**。

## 用户流程

1. 主导航第 3 项「AI 同事」打开同事看板（Modal）。
2. 「新建同事」→ 选 8 个模板之一（修 CI / 发布 / 巡检 / 调研 / 每日简报 / 审阅 / 补测试 / 文档）自动带出职责与 SOUL.md 草稿 → 填名称/头像/工作区/Agent/模型/权限模式 → 创建 → `<state>/bots/<id>/SOUL.md`、`MEMORY.md` 落盘。
3. 选中同事 → 看 SOUL.md / MEMORY.md、绑定自动化、最近 20 条运行记录；编辑可改资料与 SOUL、追加/覆盖 MEMORY、绑定/解绑已有自动化（只改 bot 的 `automationIds`，不动 automation 本身）。
4. 停用/启用（`disabledAt`，停用后不可对话）；删除需二次确认（`confirm:true`，只解绑不删 automation）。
5. 「对话」→ 用 bot 的工作区/Agent/模型/权限调用 `createAgentSession` + `sendAgentSessionMessage` 发首条注入消息（`你是 <name>（<purpose>）。\n\n<SOUL.md>\n\n<MEMORY.md>\n\n请先自我介绍并等待任务。`）→ 跳到主会话查看该会话。

## 波次

| 波次 | Task | 文件 | 执行 | 依赖 | 说明 |
|---|---|---|---|---|---|
| W1 | T99-1 | [T99-1_bots_core.md](T99-1_bots_core.md) | Claude | 契约 | 新建 `bots.py`、`tests/test_bots.py`；改 `extension_runtime.py`（bots 分支 + 构造参数）；`bridge.py` 单行追加 `automations=AUTOMATIONS`（0 行增长） |
| W1 | T99-2 | [T99-2_bots_board.md](T99-2_bots_board.md) | Gemini（失败改 Claude） | 契约 | 新建 `components/bots/BotsBoard.tsx`、`BotCard.tsx`、`botsUtils.ts`、`bots.css` + 测试（只新建文件） |
| W2 | T99-3 | [T99-3_bot_editor.md](T99-3_bot_editor.md) | Gemini（失败改 Claude） | 契约 + T99-2 | 新建 `components/bots/BotEditor.tsx`、`botsEditor.css` + 测试（只新建文件） |
| W2 | T99-4 | [T99-4_nav_wiring.md](T99-4_nav_wiring.md) | Claude | T99-1/2 | 改 `WorkspaceNav.tsx`（「AI 同事」第 3 项、文案「一个工作区，六个入口」）、`WorkspaceNav.test.tsx`、`App.tsx`（`botsOpen`、`LazyBotsBoard`、`handleBotChat`）、`web/tests/e2e/real-bridge-worktrees.mjs`（5→6 断言） |
| W3 | T99-5 | [T99-5_bots_e2e.md](T99-5_bots_e2e.md) | Claude | T99-1..4 已合入 | 新建 `web/tests/e2e/real-bridge-bots.mjs`、`scripts/check-web.sh` 登记 |

## 跨任务约定

- **契约冻结（主线程已提交）**：`web/src/api/types.ts` 增加 `BotTemplate / Bot / BotInput / BotMemoryInput / BotRun / BotsListResponse / BotResponse / BotDeleteResponse / BotRunsResponse`；`web/src/api/client.ts` 增加 `listBots / createBot / getBot / updateBot / disableBot / enableBot / deleteBot / writeBotMemory / bindBotAutomation / unbindBotAutomation / listBotRuns`。T99-2/3/4 直接用 `api.*`，不再改 `client.ts`/`types.ts`。
- 接口（全部 `/extensions/workbench/bots*`，`bridge.py` 0 行增长）：
  - `GET /extensions/workbench/bots` → 200 `{ok:true, bots:Bot[], templates:BotTemplate[], count}`（bots 按 createdAt 倒序）。
  - `POST /extensions/workbench/bots` `BotInput` → 201 `{ok:true, bot}`。
  - `GET /extensions/workbench/bots/<id>` → 200 `{ok:true, bot}`。
  - `POST /extensions/workbench/bots/<id>/update` `Partial<BotInput>` → 200 `{ok:true, bot}`。
  - `POST /extensions/workbench/bots/<id>/disable|enable` → 200 `{ok:true, bot}`。
  - `POST /extensions/workbench/bots/<id>/delete` `{confirm:true}` → 200 `{ok:true, deleted:<id>}`；无 confirm → 400 `confirm_required`。
  - `POST /extensions/workbench/bots/<id>/memory` `{mode:'append'|'overwrite', content}` → 200 `{ok:true, bot}`。
  - `POST /extensions/workbench/bots/<id>/bind-automation|unbind-automation` `{automationId}` → 200 `{ok:true, bot}`。
  - `GET /extensions/workbench/bots/<id>/runs` → 200 `{ok:true, runs:BotRun[], count}`（聚合绑定 automation 最近 ≤20 条，createdAt 倒序）。
  - 错误 `{error, code}`：400 `bad_name|bad_purpose|bad_avatar|bad_template|bad_agent|bad_permission_mode|bad_model|bad_workspace|bad_memory_mode|memory_too_large|soul_too_large|confirm_required|too_many_bots`；404 `not_found|automation_not_found`；503 `bots_unavailable|automations_unavailable`。
- 存储：`<state>/bots.json`（0600 原子、RLock、损坏备份 `bots.json.corrupt-<ts>`）`{"version":1,"bots":[record...]}`，record 含 `id/name/avatar/purpose/templateId/workspaceId/agentKind/model/permissionMode/automationIds/createdAt/updatedAt/disabledAt`（**不存 soul/memory**）；`<state>/bots/<id>/SOUL.md`、`MEMORY.md`（0600，文件即真相，每次读取磁盘内容）；bot id `bot-`+12hex。
- 模板 8 个（顺序固定）：`fix-ci` 修 CI、`release` 发布、`watch` 巡检、`research` 调研、`daily-brief` 每日简报、`review` 审阅、`tests` 补测试、`docs` 文档；每个含 `{id, name, description, purpose, soul}`，不自动创建工作流/自动化。
- 共享文件归属：T99-1 只动 `bots.py`、`tests/test_bots.py`、`extension_runtime.py`、`bridge.py`（单行）；T99-2 只新建 `components/bots/{BotsBoard.tsx,BotCard.tsx,botsUtils.ts,bots.css}` + 测试；T99-3 只新建 `components/bots/{BotEditor.tsx,botsEditor.css,BotEditor.test.tsx}`；T99-4 动 `WorkspaceNav.tsx`/`WorkspaceNav.test.tsx`/`App.tsx`/`real-bridge-worktrees.mjs`；T99-5 动 `real-bridge-bots.mjs`/`check-web.sh`。
- Worker 不 commit/push、不改白名单外文件；测试用临时 state/端口；Gemini 任务批量化工具调用，遇 429/503 主线程改派 Claude 同一任务单。
- `bridge.py` 行数预算 21564 ≤ 21564：只能改既有单行（0 行增长），`bash scripts/check.sh` 验证。

## 验收（T99-5 之后主线程执行）

- `python3 -m unittest discover -s tests`、`bash scripts/check-web.sh`、`bash scripts/check.sh`
- `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` 3/3 → 合并 `dev`、tag `v1.99.0`、`docs/evidence/workbench/v1.99.0/`、`DOGFOOD_LOG.md`、部署到本机安装副本、自用验收（创建一位「Review 同事」绑定仓库自动化试用）。
