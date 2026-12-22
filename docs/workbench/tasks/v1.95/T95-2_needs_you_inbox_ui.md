# T95-2 · Needs You 收件箱统一来源前端（needsYouCenterUtils / NeedsYouInbox）

## 目标
让 `NeedsYouInbox` 支持后端统一 Needs You 数据（`GET /extensions/needs-you` 的 items）：新增纯函数工具 `needsYouCenterUtils.ts`（kind → 分区/文案/深链/徽标），`NeedsYouInbox` 新增可选 props（items/loading/error/seenIds/muted/onRefresh/onMarkAllRead/onToggleMute/onJump）并按来源分区渲染、显示来源徽标与风险/选项/未读；`items === undefined` 时保持旧 `transcript`/`workflowAsks` 行为完全兼容。不修改 App.tsx / client.ts / types.ts。

## 现有基础（先读）
- `web/src/components/needsyou/NeedsYouInbox.tsx`（1321 行）：现有 props `{open, transcript, busyGateId?, error?, onResolveGate, onRetryDispatch?, onStopDispatch?, workflowAsks?, onResolveWorkflowAsk?, onClose}`；已有区块（Gate 确认 / 等待 Worker / 失败 Worker / 工作流待回答）；`Modal`；`needsyou.css`。
- `NeedsYouInbox.test.tsx`（RTL + `makeGate/makeWorker` 辅助）、`attention.ts`（不要改）。
- T95-1 后端契约：`GET /extensions/needs-you` → `{ok, items, counts:{total, byKind}, generatedAt}`；item = `{id, kind, source, workspaceId, title, detail, createdAt, actions:[{id,label}], risk?, options?, deepLink}`；kind ∈ `permission | gate | dispatch_failed | dispatch_waiting | workflow_ask`；deepLink：permission `{view:"main",sessionId,requestId}`；gate `{view:"worktrees",runId,taskId,dispatchId,gateId}`；dispatch_* `{view:"worktrees",runId,taskId,dispatchId}`；workflow_ask `{view:"workflows",workflowRunId,stepId,workflowId}`。

## 文件白名单
- 新建：`web/src/components/needsyou/needsYouCenterUtils.ts`、`needsYouCenterUtils.test.ts`
- 修改：`web/src/components/needsyou/NeedsYouInbox.tsx`、`NeedsYouInbox.test.tsx`、`needsyou.css`（只用 tokens.css 变量）
- 禁止：改其他任何文件（不改 App.tsx / client.ts / types.ts / attention.ts）；不直接 import `api`（数据全走 props）；commit/push。

## 接口契约
### `needsYouCenterUtils.ts`
```ts
export type NeedsYouKind = 'permission' | 'gate' | 'dispatch_failed' | 'dispatch_waiting' | 'workflow_ask';
export type NeedsYouSource = 'main_session' | 'orchestration' | 'workflows';
export interface NeedsYouAction { id: string; label: string; }
export interface NeedsYouDeepLink { view: 'main' | 'worktrees' | 'workflows'; [key: string]: string | undefined; }
export interface NeedsYouItem {
  id: string; kind: NeedsYouKind; source: NeedsYouSource; workspaceId?: string;
  title: string; detail?: string; createdAt?: string; actions?: NeedsYouAction[];
  risk?: string; options?: string[]; deepLink?: NeedsYouDeepLink;
}
export interface NeedsYouCounts { total: number; byKind: Partial<Record<NeedsYouKind, number>>; }
export interface NeedsYouResponse { ok?: boolean; items: NeedsYouItem[]; counts: NeedsYouCounts; generatedAt?: string; }
export function normalizeNeedsYouItem(value: unknown): NeedsYouItem | null;
export function normalizeNeedsYouResponse(value: unknown): NeedsYouResponse; // 非法 → 空 items/counts
export function kindLabel(kind: NeedsYouKind): string;  // permission 主会话审批 / gate Worker 提问 / dispatch_waiting Worker 等待 / dispatch_failed Worker 失败 / workflow_ask 工作流提问 / 兜底 待处理
export function kindBadge(kind: NeedsYouKind): string;  // 审批 / 提问 / 等待 / 失败 / 工作流
export function kindTone(kind: NeedsYouKind): 'accent' | 'warn' | 'danger' | 'neutral' | 'success';
export function groupNeedsYouItems(items: NeedsYouItem[]): { kind: NeedsYouKind; label: string; items: NeedsYouItem[] }[];
// 组顺序：permission, gate, dispatch_waiting, dispatch_failed, workflow_ask；组内 createdAt 倒序（无效时间排后）；空组不返回
export function riskLabel(risk?: string): string;        // low 低风险 / medium 中风险 / high 高风险 / 其他 ''
export function deepLinkLabel(item: NeedsYouItem): string; // main 打开主会话 / worktrees 查看 Worker / workflows 去工作流 / 兜底 去处理
export function actionLabel(item: NeedsYouItem): string;   // actions[0]?.label || deepLinkLabel(item)
export function isSeen(item: NeedsYouItem, seenIds?: readonly string[]): boolean;
export function unseenCount(items: NeedsYouItem[], seenIds?: readonly string[]): number;
```
### `NeedsYouInbox.tsx` 新可选 props（保持旧 props 不变）
```ts
items?: NeedsYouItem[]; loading?: boolean; error?: string;
seenIds?: string[]; muted?: boolean;
onRefresh?: () => void; onMarkAllRead?: () => void; onToggleMute?: () => void;
onJump?: (item: NeedsYouItem) => void;
```
渲染规则：
- **统一模式**（`items !== undefined`）：
  - 顶部工具条：刷新（`onRefresh`，`data-testid="needs-you-refresh"`）、全部已读（`onMarkAllRead`，`data-testid="needs-you-mark-all-read"`；未传或未读数为 0 时禁用）、静音开关（`muted` + `onToggleMute`，`aria-pressed={!!muted}`，文案 `已静音` / `静音通知`，`data-testid="needs-you-mute-toggle"`）。
  - `loading && items.length === 0` → `data-testid="needs-you-loading"` 「正在加载需要你处理的事项…」；`error` → `role="alert"` 错误条（`data-testid="needs-you-error"`）+ 重试按钮（`data-testid="needs-you-retry"`，调用 `onRefresh`）；`items.length === 0` → `data-testid="needs-you-empty"` 「现在没有需要你处理的事项」。
  - 否则按 `groupNeedsYouItems(items)` 分区（`data-testid={`needs-you-group-${kind}`}`，组标题 `label` + 数量）：每项 `data-testid={`needs-you-item-${item.id}`}` 显示 kind 徽标（`kindBadge` + tone，`data-testid="needs-you-item-badge"`）、标题、详情（≤2 行省略）、`riskLabel`（有 risk 时）、选项 chips（有 options 时最多 6 个）、时间、未读圆点（`!isSeen(item, seenIds)` 时显示 `data-testid={`needs-you-item-unread-${item.id}`}`）、行内主按钮（文案 `actionLabel(item)`，点击调用 `onJump(item)`；整行点击也调用 `onJump(item)`）。
- **兼容模式**（`items === undefined`）：完全保留现有 transcript / workflowAsks 渲染与交互（旧测试全绿）；`loading/error` 新 props 在兼容模式下不改变旧行为。
- 新样式只用 `var(--ao-*)` tokens，390px 无横向溢出。
- 测试：`needsYouCenterUtils.test.ts` 覆盖 normalize（非法/缺字段/未知 kind）、kindLabel/kindBadge/kindTone、分组顺序与组内排序、riskLabel、deepLinkLabel/actionLabel、isSeen/unseenCount、normalizeNeedsYouResponse；`NeedsYouInbox.test.tsx` 追加：统一 items 分区渲染（3 kind）、徽标/风险/选项/未读、点击项与按钮 `onJump(item)`、全部已读回调、静音开关 aria-pressed 与回调、加载/错误+重试/空态；原有全部用例保持通过。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/needsyou`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项（props 说明）。
