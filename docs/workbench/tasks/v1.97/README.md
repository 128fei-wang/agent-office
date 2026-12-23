# v1.97 · 主会话行内批注批量发回 + 交付卡（任务单）

> 上游计划：[`docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md`](../../../DEVELOPMENT_PLAN_v4_INTEGRATED.md) §3.4；基线 `dev`（含 v1.95.0）；分支 `feature/v1.97-review-delivery-card`。执行通道：**Claude + Gemini**（每波 2 路并行）。

> 说明：本目录原为 v1.96 任务单（派工时编号 T96-1..5）；v1.96 插队「外部 Agent 协作」后批注+交付卡顺延为 v1.97，任务单改号 T97-1..5；证据中的派工/合并编号保留原始记录。

## 波次

| 波次 | Task | 文件 | 执行 | 依赖 | 说明 |
|---|---|---|---|---|---|
| W1 | T97-1 | [T97-1_session_annotations_backend.md](T97-1_session_annotations_backend.md) | Claude | 契约 | `session_annotations.py` + `agent_chat.py` 5 条 annotations 路由 |
| W1 | T97-2 | [T97-2_session_annotations_ui.md](T97-2_session_annotations_ui.md) | Gemini | 契约 | `SessionAnnotations.tsx` / `annotationUtils.ts` / `annotations.css` + 测试（只新建文件） |
| W2 | T97-3 | [T97-3_delivery_card_backend.md](T97-3_delivery_card_backend.md) | Claude | 契约 | `delivery_card.py` + `extension_runtime.py`（delivery 分支） |
| W2 | T97-4 | [T97-4_delivery_card_ui.md](T97-4_delivery_card_ui.md) | Gemini | 契约 | `DeliveryCard.tsx` / `deliveryUtils.ts` / `deliveryCard.css` + 测试（只新建文件） |
| W3 | T97-5 | [T97-5_review_delivery_wiring_e2e.md](T97-5_review_delivery_wiring_e2e.md) | Claude | T97-1..4 已合入 | 接线（改动面板 / Worker 详情 / 工作树卡片）+ `client.ts`/`types.ts` + 真实 bridge E2E `real-bridge-review-card.mjs` + `check-web.sh` |

## 跨任务约定

- 批注存储：`<state>/agent-sessions/<sessionId>/annotations.json`（0600 原子写），`{"version":1,"annotations":[...]}`；annotation `{id:'ann-'+12hex, file, line, lineEnd, lineContent, body(≤2000), status:'open'|'sent'|'resolved', createdAt, sentAt, requestId}`；≤100 条/会话。
- 批注接口：`GET /agent-sessions/<id>/annotations`；`POST /agent-sessions/<id>/annotations`（201）；`POST /agent-sessions/<id>/annotations/<aid>/resolve`；`POST /agent-sessions/<id>/annotations/<aid>/delete`；`POST /agent-sessions/<id>/annotations/send`（409 `session_archived` / `session_not_running`；400 `no_open_annotations`）。
- 交付卡接口：`GET /extensions/workbench/delivery?codeRunId=` → `{ok:true, delivery:{target, diff, checks, comments, annotations, verdicts, rework, evidence, actions}}`；未知 run 404 `not_found`；缺 codeRunId 400 `bad_request`；非 GET 405。
- 共享文件（`MainSessionChangesPanel.tsx`、`WorkerDetailDrawer.tsx`、`WorktreeCard.tsx`、`WorktreeBoard.tsx`、`App.tsx`、`client.ts`、`types.ts`、`check-web.sh`）**只由 T97-5 修改**；T97-1 不改前端/不改 `bridge.py`；T97-2/T97-4 只新建文件；T97-3 只改 `delivery_card.py`、`tests/test_delivery_card.py`、`extension_runtime.py`。
- 前端类型：T97-2 在 `annotationUtils.ts` 导出 `SessionAnnotation` 等；T97-4 在 `deliveryUtils.ts` 导出 `DeliveryData` 等；T97-5 在 `api/types.ts` 定义同名结构并映射。
- Worker 不 commit/push、不改白名单外文件；测试用临时 state/目录。Gemini 任务请批量化：先一次读完所需文件，再一次写完，最后一条命令跑验收，减少来回。
- 任务单对 Agent 中立：Gemini 遇 429/空输出/超时，主线程把同一任务单改派 Claude Worker。

## 验收（T97-5 之后主线程执行）

- `python3 -m unittest discover -s tests`、`bash scripts/check-web.sh`、`bash scripts/check.sh`
- `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` 3/3 → 合并 `dev`、tag `v1.97.0`、证据导出 `docs/evidence/workbench/v1.97.0/`、`DOGFOOD_LOG.md` 状态更新、部署到本机安装副本、自用验收（在开发主会话改动上用一次批注批量发回）。
