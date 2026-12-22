# T94-2 · 工作树看板前端（WorktreeBoard / WorktreeCard / worktreeUtils / worktrees.css）

## 目标
在 `web/src/components/worktrees/` 下新建只依赖 props 的工作树看板：按工作区分组展示 worktree 卡片、3s 轮询（隐藏/非激活暂停）、空/加载/错误态，以及单一状态 resolver 的前端工具函数与样式（只用 tokens.css 变量）。**不修改任何共享文件**（client.ts/types.ts/App.tsx/WorkspaceNav.tsx/MainSessionView.tsx 由 T94-4 接线）。

## 现有基础（先读）
- `web/src/components/ecosystem/EcosystemPanel.tsx`（全屏面板用 `Modal` + `open/onClose` + testId 模式）、`web/src/components/modal/Modal.tsx`（`ModalProps`：open/onClose/labelledBy/dialogClassName/overlayClassName/testId/overlayTestId）。
- `web/src/components/mainsession/QuickAskPanel.tsx` 与 `quickAsk.css`（tokens 用法、`data-testid`、RTL 测试风格）。
- `web/src/styles/tokens.css`（只允许用其中的 `--ao-*` 变量）。
- `web/src/components/ecosystem/EcosystemPanel.test.tsx`（RTL + fake timers 写法）。

## 文件白名单
- 新建：`web/src/components/worktrees/worktreeUtils.ts`、`WorktreeCard.tsx`、`WorktreeBoard.tsx`、`worktrees.css`、`worktreeUtils.test.ts`、`WorktreeCard.test.tsx`、`WorktreeBoard.test.tsx`
- 禁止：改白名单外任何文件（不改 client/types/App/WorkspaceNav/MainSessionView/store）；不直接 import `api`（数据通过 props 注入）；commit/push。

## 接口契约
### `worktreeUtils.ts`
```ts
export type WorktreeStatus = 'working' | 'blocked' | 'review' | 'done' | 'failed' | 'idle';
export interface WorktreePrChecks { total?: number; passing?: number; failing?: number; pending?: number; skipped?: number; }
export interface WorktreePrInfo { url?: string; state?: string; mergeable?: string; reviewDecision?: string;
  checks?: WorktreePrChecks | null; failingChecks?: { name?: string; status?: string; conclusion?: string }[];
  watchId?: string; updatedAt?: string; }
export interface WorktreeCardData {
  id: string; codeRunId: string; runId?: string; dispatchId?: string; taskId?: string;
  workspaceId: string; workspaceName?: string; title: string; branch?: string; worktree?: string;
  agentName?: string; agentKind?: string; model?: string; status: WorktreeStatus; statusReason?: string;
  prUrl?: string; pr?: WorktreePrInfo | null; commentsCount?: number; sessionId?: string;
  createdAt?: string; updatedAt?: string; endedAt?: string;
}
export interface WorktreeWorkspaceOption { id: string; name: string; }
export interface WorktreeWorkspaceGroup { workspaceId: string; workspaceName: string; cards: WorktreeCardData[]; }
export function isWorktreeStatus(value: string): value is WorktreeStatus;
export function statusLabel(status: WorktreeStatus): string;   // working 进行中 / blocked 需处理 / review 待验收 / done 已完成 / failed 失败 / idle 空闲
export function statusReasonLabel(reason?: string): string;    // 映射后端 reason（gate_open 等待回答 / queued 排队中 / starting 启动中 / running 运行中 / dispatch_failed 启动或运行失败 / accepted 已验收 / awaiting_acceptance 等待验收 / pr_checks_failing 检查失败 / pr_conflict 合并冲突 / pr_changes_requested 要求修改 / pr_merged 已合并 / waiting|waiting_input|waiting_approval 等待输入 / run_failed 运行失败 / stopped 已停止 / no_change_allowed 只读任务无改动 等，未知返回 ''）
export function prSummary(card: WorktreeCardData): string;     // 如 "检查 2/3 通过"、"检查 1 项失败"、"有冲突"、"要求修改"、"已合并"、"PR 已创建"、"已关闭"，无 PR 返回 ''
export function sortCards(cards: WorktreeCardData[]): WorktreeCardData[]; // blocked(0) review(1) working(2) failed(3) done(4) idle(5)，同权重按 updatedAt||createdAt 倒序，不修改入参
export function groupCardsByWorkspace(cards: WorktreeCardData[], workspaces?: WorktreeWorkspaceOption[]): WorktreeWorkspaceGroup[]; // 组按 workspaces 顺序（未传/未知放最后），组内用 sortCards
export function formatWorktreeTime(iso?: string, now?: number): string; // 刚刚 / N 分钟前 / N 小时前 / N 天前；无效或空返回 ''
```
`WorktreeCard.tsx`：
```ts
export interface WorktreeCardProps { card: WorktreeCardData; onOpen?: (card: WorktreeCardData) => void; onOpenDiff?: (card: WorktreeCardData) => void; }
```
- 根 `<article className="ao-worktree-card" data-testid={`worktree-card-${card.id}`} data-status={card.status}>`。
- 主按钮 `data-testid={`worktree-card-open-${card.id}`}`（onClick → onOpen(card)）：状态字形 + `statusLabel`（`data-testid="worktree-card-status"`）+ `statusReasonLabel`、标题、Agent（`agentName` 与 `model`）、分支 `branch`、`prSummary(card)`（有 http(s) prUrl 时渲染可点击外链，点击 stopPropagation）、`commentsCount > 0` 时显示 `N 条批注`（`data-testid="worktree-card-comments"`）、`formatWorktreeTime(updatedAt || createdAt)`。
- `onOpenDiff` 存在时显示次级按钮 `data-testid={`worktree-card-diff-${card.id}`}` 文案「查看改动」（stopPropagation 后调 onOpenDiff(card)）。
`WorktreeBoard.tsx`：
```ts
export interface WorktreeBoardProps {
  open: boolean;
  onClose: () => void;
  active?: boolean;              // 轮询开关，默认 true
  workspaces?: WorktreeWorkspaceOption[];
  loadCards: (workspaceId: string) => Promise<WorktreeCardData[]>; // '' = 全部工作区
  onOpenCard?: (card: WorktreeCardData) => void;
  onOpenDiff?: (card: WorktreeCardData) => void;
  onOpenRace?: () => void;       // 提供则显示「发起竞速」
  pollMs?: number;               // 默认 3000
  refreshKey?: number;           // 变化时立即刷新
}
```
- 用 `<Modal open={open} onClose={onClose} ... testId="worktree-board" overlayTestId="worktree-overlay">`；header：标题「工作树」、工作区筛选 `<select data-testid="worktree-workspace-filter">`（选项「全部工作区」+ 各工作区；变更后以 workspaceId 重新 loadCards）、摘要 `data-testid="worktree-summary"`（如「2 个工作树 · 1 个待验收」）、`onOpenRace` 时的按钮 `data-testid="worktree-race-open"`「发起竞速」、刷新按钮 `data-testid="worktree-refresh"`、关闭按钮 `aria-label="关闭工作树"`。
- 状态：首次加载 `data-testid="worktree-loading"`（「正在加载工作树…」）；错误 `data-testid="worktree-error"` + 「重试」按钮（`data-testid="worktree-retry"`）；空 `data-testid="worktree-empty"`（「还没有工作树」+ 提示可用「发起竞速」或到主会话派 Worker）；有数据时分组渲染（组头 workspaceName + 数量）与 `WorktreeCard`，卡片回调透传。
- 轮询：`open && active` 且 `!document.hidden` 时每 `pollMs` 调 `loadCards(当前筛选 workspaceId)`；监听 `visibilitychange`；`open` 变 false 或 `active` 变 false 时停止；请求进行中不重复发；卸载清理；首次加载完成前不发轮询；`refreshKey` 变化立即刷新。错误时保留已有卡片并展示错误条。
- 测试（`WorktreeBoard.test.tsx`、`WorktreeCard.test.tsx`、`worktreeUtils.test.ts`）：覆盖工具函数全部分支；卡片状态/原因/分支/PR/批注/时间与两个回调；看板首次加载→分组渲染、3s 轮询（fake timers）、active=false 暂停、空态、错误+重试、工作区筛选触发重新 loadCards、`worktree-race-open` 回调。样式 `worktrees.css` 仅用 `var(--ao-*)` 且 390px 无横向溢出。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项（props 对接说明）。
