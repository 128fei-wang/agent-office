# 统一 Needs You 收件箱（v1.95）

> 后端：`needs_you.py`（`NeedsYouCollector`）、`agent_chat.pending_permission_items()`、`extension_runtime.py`（`GET /extensions/needs-you`）。
> 前端：`web/src/components/needsyou/needsYouCenterUtils.ts`、`NeedsYouInbox.tsx`、`App.tsx`、`web/src/utils/notifications.ts`。

## 1. 接口

`GET /extensions/needs-you`（浏览器会话鉴权，响应经 `_redact_secrets` 脱敏；`bridge.py` 不新增行）

```json
{
  "ok": true,
  "items": [
    {
      "id": "gate:<gateId>",
      "kind": "permission | gate | dispatch_failed | dispatch_waiting | workflow_ask",
      "source": "main_session | orchestration | workflows",
      "workspaceId": "ws-...",
      "title": "Worker 提问：<task title>",
      "detail": "…",
      "createdAt": "2026-12-22T04:00:00Z",
      "actions": [{ "id": "answer", "label": "回答" }],
      "risk": "low | medium | high",
      "options": ["…"],
      "deepLink": { "view": "main | worktrees | workflows", "…": "…" }
    }
  ],
  "counts": { "total": 1, "byKind": { "gate": 1 } },
  "generatedAt": "2026-12-22T04:00:01Z"
}
```

非 GET → 405 `method_not_allowed`；collector 不可用 → 503 `needs_you_unavailable`。只读：不写任何文件，不存已读。

## 2. 四类来源与规则

| kind | source | 来源 | id | deepLink | 规则 |
|---|---|---|---|---|---|
| `permission` | `main_session` | `agent_chat.pending_permission_items()`（owner `/status` 的 `pendingPermissions`，owner 不可用回退事件扫描 `permission_request` 无 `permission_resolved`） | `permission:<sessionId>:<requestId>` | `{view:"main", sessionId, requestId}` | 未归档会话；title `主会话需要确认：<toolName>`；risk 透传 |
| `gate` | `orchestration` | 未 removed Run 的 `list_gates(run_id)` | `gate:<gateId>` | `{view:"worktrees", runId, taskId, dispatchId, gateId}` | 只取 open/非终态 Gate（终态集合沿用 `attention.ts`）；title `Worker 提问：<task title 或 agentName>` |
| `dispatch_failed` | `orchestration` | dispatch `status ∈ failed/error` | `dispatch_failed:<dispatchId>` | `{view:"worktrees", runId, taskId, dispatchId}` | 同一 task 重试链只保留最新 failed dispatch；task cancelled 跳过 |
| `dispatch_waiting` | `orchestration` | dispatch 等待人工（`waiting/waiting_human/waiting_input/waiting_approval/idle`，`queued` 仅在 `waitingOnHuman` 或 `task.gateOpen` 时算） | `dispatch_waiting:<dispatchId>` | `{view:"worktrees", runId, taskId, dispatchId}` | 已关联 open Gate（dispatchId 或 taskId）则跳过，避免与 gate 重复计数；普通排队不算 |
| `workflow_ask` | `workflows` | `workflows.list_asks(status="pending")` | `workflow_ask:<askId>` | `{view:"workflows", workflowRunId, stepId, workflowId}` | title `工作流需要回答：<workflowName>` |

- 排序：`createdAt` 倒序（同时间按 id 倒序）；`counts.byKind` 只含出现过的 kind；`total = len(items)`。
- 容错：任一来源抛异常 / 依赖为 None → 跳过该来源，不整体 500；全空 → `items: []`、`counts.total = 0`。

## 3. 前端行为

- **顶栏计数**：挂载即拉取 + 每 10s 轮询（不重叠）；打开收件箱立即拉一次；请求失败或首次未返回时回落旧的 `collectAttention(transcript)` 计数；成功后 `needsYouCount = counts.total`（与收件箱同源）。
- **收件箱**：`items !== undefined` 走统一模式：按 `groupNeedsYouItems` 分区（permission → gate → dispatch_waiting → dispatch_failed → workflow_ask），每项显示 kind 徽标/风险标签/选项 chips/未读圆点/时间与主按钮，点击行或按钮 `onJump(item)`；工具条含刷新、全部已读、静音开关；加载 / 错误重试 / 空态。`items === undefined` 保持旧 transcript / workflowAsks 渲染与交互。
- **深链**：`main` → 关闭收件箱、切主会话、写 `agent-office.main-session.selected` 与 URL `?session=` 并重挂载选中该会话；`worktrees` → 打开工作树看板；`workflows` → 打开流程与自动化面板。
- **已读 / 静音**：localStorage `agent-office.needs-you-seen.v1`（已读 item id 数组，上限 300）与 `agent-office.needs-you-mute.v1`（`'1'`/`'0'`）。
- **通知**：`collectNeedsYouNotificationCandidates(items, seenKeys)` 为未读未见的 item 生成候选（key `needs-you:<id>`；kind 映射 permission→`session_permission`、gate→`gate`、workflow_ask→`workflow_ask`、dispatch_failed/dispatch_waiting→`waiting`）；仅在 `document.hidden || !document.hasFocus()` 且未静音时发送；点击通知打开收件箱。

## 4. 测试

- 后端：`python3 -m unittest tests.test_needs_you`（四源聚合/去重/容错/`pending_permission_items` 回退/真实 bridge 路由 401/200/405）。
- 前端：`pnpm --dir web test --run src/components/needsyou`（`needsYouCenterUtils.test.ts` + `NeedsYouInbox.test.tsx`）与 `src/utils/notifications.test.ts`。
- 真实 bridge E2E：`node web/tests/e2e/real-bridge-needs-you.mjs`（已登记 `scripts/check-web.sh`）：主会话审批 + 工作流 ask + 失败 Worker 同时存在 → 顶栏「需要你处理（3 项）」→ 收件箱三类分区/徽标/未读/已读与静音 → 深链跳转处理 → 10s 轮询归 0 → 390px 无溢出、零错误。
