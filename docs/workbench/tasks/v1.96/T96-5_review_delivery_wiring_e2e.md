# T96-5 · v1.96 接线 + 真实 bridge E2E（Wave 3，依赖 T96-1..4 已合入）

## 目标
把批注后端/面板与交付卡后端/组件接进主会话改动面板、Worker 详情抽屉与工作树卡片；新增真实 bridge 浏览器 E2E `real-bridge-review-card.mjs` 并登记 `check-web.sh`。

## 现有基础（先读）
- `web/src/components/mainsession/MainSessionChangesPanel.tsx`（当前 diff 区 `<pre className="ao-changes-patch" data-testid="changes-diff-patch">`；提交 / 回滚 / 检查点逻辑不动）及 `MainSessionChangesPanel.test.tsx`、`changesPanel.css`
- `web/src/components/review/DiffViewer.tsx`：props `{diffText, loading?, error?, truncated?, selection?, onSelectionChange?, onRetry?}`；`DiffSelection {file, line, lineEnd, side, lineContent, rowIds, anchorRowId}`
- `web/src/components/mainsession/SessionAnnotations.tsx`、`annotationUtils.ts`（T96-2 产物）
- `web/src/components/worktrees/DeliveryCard.tsx`、`deliveryUtils.ts`（T96-4 产物）
- `web/src/components/mainsession/WorkerDetailDrawer.tsx`（已有 `codeRunId` 变量）
- `web/src/components/worktrees/WorktreeCard.tsx`（props `{card, onOpen, onOpenDiff}`）、`WorktreeBoard.tsx`、`App.tsx`（`worktreeDiffCard` 状态与 `LazyWorktreeDiffDrawer` 挂载）
- `web/src/api/client.ts` / `types.ts`（参考 `getNeedsYou` / `listWorkbenchWorktrees` 的请求与类型写法）
- `web/tests/e2e/real-bridge-needs-you.mjs`（fake agent 可执行文件 + 临时 bridge state + 浏览器写法）、`scripts/check-web.sh`（E2E 登记处）

## 文件白名单
- 改 `web/src/components/mainsession/MainSessionChangesPanel.tsx`、`MainSessionChangesPanel.test.tsx`、`changesPanel.css`（diff 区用 `DiffViewer` + 底部 `<SessionAnnotations>`）
- 改 `web/src/components/mainsession/WorkerDetailDrawer.tsx`（头部「交付卡」按钮 + 内嵌 `DeliveryCard` 弹层/抽屉，自挂）及受影响的 `WorkerDetailDrawer.test.tsx`
- 改 `web/src/components/worktrees/WorktreeCard.tsx`（可选 `onOpenDelivery?: (codeRunId: string) => void` + 「交付卡」按钮）、`WorktreeBoard.tsx`、`App.tsx`（交付卡打开/关闭状态与挂载，可 Lazy import）+ 受影响测试
- 改 `web/src/api/client.ts`、`web/src/api/types.ts`
- 新建 `web/tests/e2e/real-bridge-review-card.mjs`；改 `scripts/check-web.sh` 登记

## 接线契约
- 批注 API（T96-1）：`GET /agent-sessions/<id>/annotations` → `{ok, annotations, counts}`；`POST /agent-sessions/<id>/annotations` `{file,line,lineEnd?,lineContent?,body}` → 201 `{ok, annotation}`；`POST .../annotations/<aid>/resolve` → `{ok, annotation}`；`POST .../annotations/<aid>/delete` → `{ok, deleted}`；`POST .../annotations/send` → `{ok, sentAt, requestId, annotations, counts}`。
- 交付卡 API（T96-3）：`GET /extensions/workbench/delivery?codeRunId=` → `{ok, delivery:{target,diff,checks,comments,annotations,verdicts,rework,evidence,actions}}`。
- client.ts 方法（命名可微调但需一致）：`listSessionAnnotations(sessionId)`、`createSessionAnnotation(sessionId, input)`、`resolveSessionAnnotation(sessionId, id)`、`deleteSessionAnnotation(sessionId, id)`、`sendSessionAnnotations(sessionId)`、`getWorkbenchDelivery(codeRunId)`；types.ts 增加同名类型并映射到 `SessionAnnotation` / `DeliveryData`。
- `MainSessionChangesPanel`：diff 文本非空时用 `DiffViewer`（`onSelectionChange` 更新 `draftAnchor = {file,line,lineEnd,lineContent}`），非 git/空态与摘要保持原样；下方渲染 `SessionAnnotations`，`onAdd/onResolve/onDelete/onSend` 调 API 后刷新列表与 counts（发送成功后刷新）；错误用面板内文本/error prop，不弹 alert；改动面板提交/回滚/检查点逻辑与测试保持通过。
- 交付卡入口：
  - `WorkerDetailDrawer` 头部「交付卡」按钮（`codeRunId` 存在时）→ 打开 `DeliveryCard`（调 `getWorkbenchDelivery`，含 loading/error 重试）。
  - `WorktreeCard` 有 `codeRunId` 时显示「交付卡」按钮 → `onOpenDelivery(codeRunId)` → `WorktreeBoard`/`App` 挂载 `DeliveryCard`（模态或抽屉，实现自定，关闭恢复）。
  - 复制摘要走 `DeliveryCard` 默认 `copyText`（无 clipboard 时要有降级，E2E 能断言出现「已复制」或 clipboard 文本）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run`
- `export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH" && pnpm --dir web build`
- `CHROME_BIN=... AO_SKIP_WEB_BUILD=1 node web/tests/e2e/real-bridge-review-card.mjs`
- `bash scripts/check-web.sh`（全绿，含新 E2E）
- `bash scripts/check.sh`

## 新 E2E 断言（real-bridge-review-card.mjs：真实 bridge + 临时 state + 临时 git 仓库 + fake agent + 浏览器）
1. 主会话改动面板显示 DiffViewer 中的 diff（临时仓库放未提交改动；fake claude/owner 写法参考 `real-bridge-needs-you.mjs`）→ 点击 2 个不同行各添加 1 条批注（正文不同）→ 列表出现 2 条「待发送」→ 点「发送给主 Agent（2 条）」→ 列表变「已发送」；主会话事件新增 1 条 `user_message` 且文本同时含两条批注的 `文件:行` 与正文（fake agent 收到 /send 记录到文件或事件可查）。
2. 刷新页面后 2 条批注仍在且为已发送。
3. 打开工作树看板的「交付卡」（或 Worker 详情抽屉的交付卡）：显示改动摘要 / 证据 / 操作；点击「复制摘要」→ 出现「已复制」；关闭。
4. 390px：批注区与交付卡无横向溢出；全程零 console/page error；截图输出目录用于证据。
5. 测试结束清理临时 bridge/state；不触碰 `~/.agent-office`。

## 环境准备（worktree）
`export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH" && pnpm --dir web install --frozen-lockfile`（不改 lockfile）。

## 交付格式
变更文件清单 / 各验收命令输出 / E2E 关键断言摘要 / 未完成与风险。
