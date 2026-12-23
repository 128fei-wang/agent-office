# v1.98 · Reviewer 自动返工 + 熔断 + 升级 Needs You（任务单）

> 上游计划：[`docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md`](../../../DEVELOPMENT_PLAN_v4_INTEGRATED.md) §3.5（原 v1.97，顺延为 v1.98）；基线 `dev`（含 v1.97.0 交付卡 + 批注）；分支 `feature/v1.98-reviewer-rework`；任务编号 T98-1..5（对应计划 §3.5 的 T97-1..5）。执行通道：**Claude + Gemini**。

## 用户流程

1. 在工作树看板 / Worker 详情打开某 Code Run 的**交付卡**（v1.97）。
2. 点「AI 审阅」→ `POST /extensions/workbench/review {codeRunId, providerId?}` → 独立 Reviewer（已配置 Provider）给 JSON verdict（`approve | request_changes | comment`）+ findings → 交付卡显示 verdict 卡片、findings、「发回返工」按钮与 `n/3` 进度、token 预算、历史。
3. 手动「发回返工」或 PR 看护失败检查/冲突/要求修改/新评论自动触发 → `rework.py` 调 `code_workspace.continue_run` 在同一 worktree 续作（继承原 Agent/模型，不升权）→ 每次 `attempts+1`、记 history、累加 tokens；链尾自动解析到新 run（交付卡沿 `continuedBy` 看最新）。
4. 熔断：`attempts ≥ 3` 或 `spentTokens ≥ budgetTokens` → 拒绝再次返工（409），置 `escalated`，Needs You 出现 `rework_exhausted` 升级项（跳转交付卡）。PR 看护 action 按 fingerprint 去重，不重复触发。

## 波次

| 波次 | Task | 文件 | 执行 | 依赖 | 说明 |
|---|---|---|---|---|---|
| W1 | T98-1 | [T98-1_rework_core.md](T98-1_rework_core.md) | Claude | 契约 | 新建 `rework.py`（审阅 / 返工 / 熔断 / PR 去重 / 升级查询）+ `tests/test_rework.py` |
| W1 | T98-2 | [T98-2_review_rework_frontend.md](T98-2_review_rework_frontend.md) | Gemini | 契约 | 改 `DeliveryCard.tsx`/`deliveryUtils.ts`、`NeedsYouInbox`/`needsYouCenterUtils.ts`、`WorktreeBoard.tsx`、`App.tsx`、`client.ts`/`types.ts` + Vitest（原 T97-3） |
| W2 | T98-3 | [T98-3_backend_wiring.md](T98-3_backend_wiring.md) | Claude | T98-1 | 改 `pr_watch.py`（action_observer）、`bridge.py`（PR_WATCHES/EXT_RUNTIME 单行参数，0 行增长）、`extension_runtime.py`（review/rework 路由 + 回调 + 构造 ReworkManager）；新建 `tests/test_rework_routes.py` |
| W2 | T98-4 | [T98-4_escalation_delivery_fill.md](T98-4_escalation_delivery_fill.md) | Gemini | T98-1 | 改 `needs_you.py`（`rework_exhausted` 来源）、`delivery_card.py`（verdicts / rework 字段 / actions 回填）；补 `tests/test_needs_you.py`、`tests/test_delivery_card.py` |
| W3 | T98-5 | [T98-5_rework_e2e.md](T98-5_rework_e2e.md) | Claude | T98-1..4 已合入 | 新建 `web/tests/e2e/real-bridge-rework.mjs` + `scripts/check-web.sh` |

## 跨任务约定

- 接口：
  - `POST /extensions/workbench/review` `{codeRunId, providerId?, model?}` → 200 `{ok, verdict, rework}`；未配置 Provider 409 `provider_not_configured`；审阅失败/非法 JSON 502 `review_failed`；未知 run 404 `not_found`。
  - `POST /extensions/workbench/rework` `{codeRunId, feedback?, verdictId?, source?}` → 200 `{ok, attempt, codeRunId, rework}`；达上限 409 `rework_limit_reached`；预算耗尽 409 `rework_budget_exhausted`；启动失败 502 `rework_start_failed`。
  - `GET /extensions/workbench/delivery?codeRunId=` 的 `verdicts` / `rework` / `actions` 由 T98-3/T98-4 接 `rework.py` 回填。
- 存储：`<state>/rework.json`（0600 原子、RLock、损坏备份）`{version:1, chains:{<rootCodeRunId>:{attempts, maxAttempts:3, budgetTokens:200000, spentTokens, history:[...], verdicts:[...], escalated, escalatedAt}}, fingerprints:{<fp>: <iso>}}`。
- Needs You：`kind: "rework_exhausted"`，`id: "rework:<chainId>"`，`deepLink: {view:"worktrees", codeRunId, open:"delivery"}`（codeRunId 为升级时的链尾 run；ack 不适用——修复/重开由后续版本处理，v1.98 只要链上 `escalated` 为真且未清除就持续显示）。
- 共享文件只由 T98-2（前端）与 T98-3/T98-4（后端）修改，彼此不重叠：T98-2 仅改前端 + client/types + App；T98-3 改 `pr_watch.py`/`bridge.py`/`extension_runtime.py` + 新测试；T98-4 改 `needs_you.py`/`delivery_card.py` + 既有测试增补；T98-1 只新建 `rework.py` + `tests/test_rework.py`；T98-5 只新建 E2E + `check-web.sh`。
- Worker 不 commit/push、不改白名单外文件；测试用临时 state/端口；Gemini 任务批量化工具调用，遇 429/503 主线程改派 Claude 同一任务单。
- `bridge.py` 行数预算 21564 ≤ 21564：只能在既有单行追加参数（0 行增长），`bash scripts/check.sh` 验证。

## 验收（T98-5 之后主线程执行）

- `python3 -m unittest discover -s tests`、`bash scripts/check-web.sh`、`bash scripts/check.sh`
- `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` 3/3 → 合并 `dev`、tag `v1.98.0`、`docs/evidence/workbench/v1.98.0/`、`DOGFOOD_LOG.md`、部署到本机安装副本、自用验收（用「AI 审阅」预检一个 Worker 交付）。
