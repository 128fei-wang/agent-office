# 主会话行内批注 + 交付卡（v1.97）

> 批注后端：`session_annotations.py`、`agent_chat.py`（5 条 annotations 子路由）。
> 批注前端：`web/src/components/mainsession/annotationUtils.ts`、`SessionAnnotations.tsx`、`annotations.css`，接入 `MainSessionChangesPanel.tsx`（`DiffViewer` + 底部批注面板）。
> 交付卡后端：`delivery_card.py`、`extension_runtime.py`（`GET /extensions/workbench/delivery`）。
> 交付卡前端：`web/src/components/worktrees/deliveryUtils.ts`、`DeliveryCard.tsx`、`deliveryCard.css`，接入 `WorkerDetailDrawer.tsx`（头部「交付卡」按钮）与 `WorktreeCard.tsx` → `WorktreeBoard.tsx` → `App.tsx`（工作树卡片「交付卡」按钮）。

## 1. 批注存储与接口

存储：`<state>/agent-sessions/<sessionId>/annotations.json`（权限 0600、临时文件 + `os.replace` 原子写、模块级 `RLock`；损坏 JSON 备份为 `annotations.json.corrupt-<ts>` 并按空处理）。

```json
{
  "version": 1,
  "annotations": [
    {
      "id": "ann-0123456789ab",
      "file": "web/src/App.tsx",
      "line": 12,
      "lineEnd": 12,
      "lineContent": "…",
      "body": "≤2000 字",
      "status": "open | sent | resolved",
      "createdAt": "2026-12-23T02:00:00Z",
      "sentAt": "",
      "requestId": ""
    }
  ]
}
```

- `file` 必须是工作区相对路径（≤500 字符，拒绝绝对路径、盘符、`..` 段、以 `/` 开头）；`line ≥ 1`；`lineEnd ≥ line`（缺省 = `line`）；`lineContent ≤ 500`；`body` 去首尾空白后 1..2000；每会话最多 100 条（409 `annotation_limit`）。
- 接口（均先校验会话存在，未知会话 404 `not_found`）：
  - `GET /agent-sessions/<id>/annotations` → `{ok, annotations, counts:{total,open,sent,resolved}}`（createdAt 倒序）
  - `POST /agent-sessions/<id>/annotations` `{file,line,lineEnd?,lineContent?,body}` → 201 `{ok, annotation}`；400 `invalid_file` / `invalid_line` / `empty_body` / `body_too_long`
  - `POST /agent-sessions/<id>/annotations/<aid>/resolve` → `{ok, annotation}`（404 `not_found`）
  - `POST /agent-sessions/<id>/annotations/<aid>/delete` → `{ok, deleted}`（404 `not_found`）
  - `POST /agent-sessions/<id>/annotations/send` → 200 `{ok, sentAt, requestId, annotations, counts}`；归档 409 `session_archived`；owner 未运行 409 `session_not_running`；无 open 400 `no_open_annotations`
- 发送：取全部 `open` 批注按 `file`、`line` 排序，拼成一条消息（`1. <file>:<line>[-<lineEnd>] / 行内容 / 批注` + 汇总），以 `queue` 模式经 `agent_chat._send_message` 发回主 Agent，`requestId = annot-<12hex>`；成功后才把本次批注标 `sent` + `sentAt` + `requestId`，发送失败不改状态。
- 前端：`SessionAnnotations` 为纯展示 + 回调组件（待发送/已发送/已解决、计数、批量发送、删除、标记已解决、校验文案、390px 无横向溢出）；`MainSessionChangesPanel` 用 `DiffViewer` 替换 `<pre>` 补丁区（`onSelectionChange` 提供 `draftAnchor`），下方挂 `SessionAnnotations`，所有操作走 `api.*SessionAnnotation*` 后刷新列表；提交/回滚/检查点逻辑不变。
- v1 不做自动跟行：重载 diff 后按行文本人工核对（不一致视为锚点可能漂移）。

## 2. 交付卡接口

`GET /extensions/workbench/delivery?codeRunId=<id>`（浏览器会话鉴权；仅 GET，其它 405；`bridge.py` 0 行）

```json
{
  "ok": true,
  "delivery": {
    "target": {"codeRunId","workspaceId","title","agentKind","model","status","branch","worktree","createdAt","endedAt","mainSessionId"},
    "diff": {"scope","files","filesChanged","additions","deletions","truncated"},
    "checks": {
      "commit","pushedAt","pushedRemote","prUrl",
      "prWatch": null,
      "tests": {"command","outputTail"}
    },
    "comments": {"total","open","sent"},
    "annotations": {"count"},
    "verdicts": [],
    "rework": {"attempts": 0, "max": 3, "history": []},
    "evidence": [{"id","label","value"}],
    "actions": [{"id","label","url"?}]
  }
}
```

- 只读聚合，不落盘；缺失依赖/字段降级为 `null / "" / [] / 0`，不 500。缺 `codeRunId` 400 `bad_request`；未知 run 404 `not_found`。
- 链尾解析：从 `codeRunId` 沿 `continuedBy` 最多 20 跳（循环保护），交付字段取链尾 run，标题反查 orchestration task/run 再回退 prompt 首行（≤120 字）→ `codeRunId`。
- `diff`：`get_diff(tail, "turn")`，改动为 0 时回退 `uncommitted`（`files` ≤50）。
- `checks`：`commit = mergeCommit or checkpointCommit`；`prWatch` 匹配 `codeRunId == 链尾 id`（多条取 `updatedAt` 最新）；`tests.outputTail` 取尾部 4000 字符。
- `comments`：`list_comments(tail)`：`sent = deliveryStatus=="delivered"`，`open = total - sent - cancelled`。
- `annotations.count`：读 `<state>/agent-sessions/<mainSessionId>/annotations.json` 的批注总数（不存在/损坏按 0）。
- `evidence` 固定 4 条：`diff`（`N 个文件 +A -D`）、`tests`（命令或「未记录测试命令」）、`commit`（sha 或「未提交」）、`pr`（PR 链接或「未创建 PR」）。
- `actions` 固定 `copy_summary`（复制摘要）、`open_worker`（查看 Worker 详情），有 `prUrl` 追加 `open_pr`（打开 PR）。
- `verdicts` / `rework` 为 v1.98（AI 审阅 + 自动返工）预留；v1.97 默认为空。

## 3. 交付卡前端

- `deliveryUtils.ts`：`DeliveryData` 等类型、`normalizeDelivery`、`buildDeliverySummary`（纯文本多行摘要）、`deliveryStatusLabel`、`shortSha`、`formatTail`、`deliveryScopeLabel`。
- `DeliveryCard.tsx`：只读卡片（头部标题/状态/关闭、摘要、改动、检查含 PR 看护、评论与批注、证据、操作）；加载/错误+重试/空态；`copy_summary` 调 `copyText`（缺省剪贴板 + 降级文本域复制）并显示「已复制」约 2 秒；`open_pr` / `open_worker` 回调。
- 接入点：`WorkerDetailDrawer` 头部「交付卡」按钮（有 `codeRunId` 时）→ 弹层；`WorktreeCard`「交付卡」按钮 → `WorktreeBoard.onOpenDelivery` → `App.tsx` `WorktreeDeliveryDialog`（懒加载 `DeliveryCard`）。

## 4. 验证

- 后端单测：`tests/test_session_annotations.py`、`tests/test_delivery_card.py`；`tests/test_agent_chat.py`、`tests/test_extension_runtime.py`。
- 前端单测：`annotationUtils.test.ts`、`SessionAnnotations.test.tsx`、`deliveryUtils.test.ts`、`DeliveryCard.test.tsx`，以及接线后的 `MainSessionChangesPanel.test.tsx`、`WorkerDetailDrawer.test.tsx`、`WorktreeCard.test.tsx`、`WorktreeBoard.test.tsx`。
- 真实 bridge E2E：`web/tests/e2e/real-bridge-review-card.mjs`（已登记 `scripts/check-web.sh`）：DiffViewer 选 2 行加批注 → 批量发送 → 主会话事件新增 1 条含两条批注的 `user_message`（fake agent 收到）→ 刷新后仍为已发送 → 工作树卡片打开交付卡显示改动/证据/操作、复制摘要出现「已复制」→ 390px 无横向溢出、零控制台/页面错误。
