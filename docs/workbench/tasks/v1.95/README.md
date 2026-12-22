# v1.95 · 统一 Needs You 收件箱 + 通知规则（任务单）

> 上游计划：[`docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md`](../../../DEVELOPMENT_PLAN_v4_INTEGRATED.md) §3.3；基线 `dev`（含 v1.94.0 `b1e00b0`）；分支 `feature/v1.95-unified-needs-you`。

## 波次

| Task | 文件 | 依赖 | 说明 |
|---|---|---|---|
| T95-1 | [T95-1_needs_you_backend.md](T95-1_needs_you_backend.md) | 无 | `needs_you.py` 聚合 4 源 + `agent_chat.pending_permission_items()` + `GET /extensions/needs-you` |
| T95-2 | [T95-2_needs_you_inbox_ui.md](T95-2_needs_you_inbox_ui.md) | 无 | `needsyou/needsYouCenterUtils.ts` + `NeedsYouInbox.tsx` 统一来源分区/徽标/已读/静音（旧渲染兼容） |
| T95-3 | [T95-3_needs_you_wiring_e2e.md](T95-3_needs_you_wiring_e2e.md) | T95-1/2 已合入（Wave 2） | `App.tsx` 轮询/顶栏计数回落/深链/通知/seen·mute localStorage；`client.ts`/`types.ts`；真实 bridge E2E `real-bridge-needs-you.mjs` + `check-web.sh` |

## 跨任务约定

- 接口：`GET /extensions/needs-you` → 200 `{ok, items, counts:{total, byKind}, generatedAt}`；非 GET 405；未鉴权 401。
- item：`{id, kind, source, workspaceId, title, detail, createdAt, actions:[{id,label}], risk?, options?, deepLink}`；kind ∈ `permission | gate | dispatch_failed | dispatch_waiting | workflow_ask`；source ∈ `main_session | orchestration | workflows`；deepLink `{view:'main'|'worktrees'|'workflows', ...}`（见 T95-1）。
- 共享文件（`App.tsx`、`client.ts`、`types.ts`、`utils/notifications.ts`、`check-web.sh`）只由 T95-3 修改；T95-1 不改前端、不改 bridge.py；T95-2 不改共享前端文件。
- 前端类型：T95-2 在 `needsYouCenterUtils.ts` 导出 `NeedsYouItem/NeedsYouResponse` 等；T95-3 在 `api/types.ts` 定义同名结构并映射。
- Worker 不 commit/push、不改白名单外文件；测试用临时 state/目录。

## 验收（T95-3 之后主线程执行）

- `python3 -m unittest discover -s tests`、`bash scripts/check-web.sh`、`bash scripts/check.sh`
- `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` 3/3 → 合并 `dev`、tag `v1.95.0`、证据导出 `docs/evidence/workbench/v1.95.0/`、`DOGFOOD_LOG.md` 状态更新、部署到本机安装副本。
