# T97-4 · 交付卡前端组件（DeliveryCard / deliveryUtils）

## 目标
只读交付卡组件：展示一个 Code Run 的交付摘要（目标 / 改动 / 检查 / 评论 / 证据 / 操作），支持复制摘要文本与打开 PR；供 T97-5 接入 WorkerDetailDrawer 与 WorktreeCard。

## 现有基础（先读）
- `web/src/components/worktrees/WorktreeCard.tsx`、`WorktreeDiffDrawer.tsx`、`WorktreeCard.test.tsx`（风格参考，不改）
- `web/src/styles/tokens.css`（CSS 只用变量）；函数组件 + `interface` props + 2 空格单引号分号

## 文件白名单（只新建）
- `web/src/components/worktrees/deliveryUtils.ts`
- `web/src/components/worktrees/DeliveryCard.tsx`
- `web/src/components/worktrees/deliveryCard.css`
- `web/src/components/worktrees/deliveryUtils.test.ts`
- `web/src/components/worktrees/DeliveryCard.test.tsx`

## 接口契约
### deliveryUtils.ts（导出）
- `export interface DeliveryDiff { scope: string; files: string[]; filesChanged: number; additions: number; deletions: number; truncated: boolean; }`
- `export interface DeliveryPrWatch { id: string; prUrl: string; enabled: boolean; lastActionAt: string; lastActionInfo: Record<string, unknown>; lastError: string; }`
- `export interface DeliveryData { target: { codeRunId: string; workspaceId: string; title: string; agentKind: string; model: string; status: string; branch: string; worktree: string; createdAt: string; endedAt: string; mainSessionId: string; }; diff: DeliveryDiff; checks: { commit: string; pushedAt: string; pushedRemote: string; prUrl: string; prWatch: DeliveryPrWatch | null; tests: { command: string; outputTail: string; }; }; comments: { total: number; open: number; sent: number; }; annotations: { count: number; }; verdicts: unknown[]; rework: { attempts: number; max: number; history: unknown[]; }; evidence: { id: string; label: string; value: string; }[]; actions: { id: string; label: string; url?: string }[]; }`
- `normalizeDelivery(raw: unknown): DeliveryData | null`（缺失/垃圾字段安全降级）
- `buildDeliverySummary(data: DeliveryData): string`（纯文本多行）：
  ```
  交付卡 · <title>
  Run: <codeRunId> · 分支 <branch> · 状态 <status>
  改动：<filesChanged> 个文件 +<additions> -<deletions>
  测试：<command 或 "未记录测试命令">
  Commit：<commit 或 "未提交">
  PR：<prUrl 或 "未创建 PR">
  评论：共 N · 待处理 O · 已送达 S
  批注：<annotations.count> 条
  ```
- `deliveryStatusLabel(status)`：review 待验收 / done 已完成 / failed 失败 / waiting_approval 待验收 / working 进行中 / blocked 已阻塞 / idle 空闲（未知原样）
- `shortSha(value)`（≥8 位取前 8 位）；`formatTail(text, max = 1200)`；`deliveryScopeLabel(scope)`（turn 本轮改动 / uncommitted 未提交 / branch 分支 / commit Commit）

### DeliveryCard.tsx
```
export interface DeliveryCardProps {
  delivery: DeliveryData | null;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onClose?: () => void;
  onOpenWorker?: (codeRunId: string) => void;
  onOpenPr?: (url: string) => void;
  copyText?: (text: string) => Promise<void> | void;
}
export function DeliveryCard(props: DeliveryCardProps): JSX.Element
```
- 有数据时渲染（根节点 `data-testid="delivery-card"`）：
  - 头部：标题「交付卡」+ `target.title` + 状态徽标 + 关闭按钮（`aria-label="关闭交付卡"`，onClose 存在时）
  - 摘要：codeRunId、分支、Agent（agentKind/model）
  - 改动区：`N 个文件 +A -D`、scope 中文、文件列表（≤50，等宽）、truncated 时提示「改动过大，仅显示摘要」
  - 检查区：Commit（shortSha 或 未提交）、推送到（pushedRemote / pushedAt）、PR 链接按钮（有 prUrl：点击 `onOpenPr(prUrl)`，无 onOpenPr 时 `window.open(prUrl, '_blank', 'noopener,noreferrer')`）、PR 看护（有 prWatch 时显示 enabled/lastActionAt/lastError）、测试命令与 outputTail（`pre` 限高滚动）
  - 评论与批注：`评论 N · 待处理 O · 已送达 S`；`批注 N 条`
  - 证据区：evidence 逐条 `label：value`
  - 操作区：按 actions 渲染——`copy_summary` 点击调用 `copyText(buildDeliverySummary(delivery))`（默认 `navigator.clipboard.writeText`，不可用/失败时降级文本域 + `document.execCommand('copy')` 或静默成功不抛）并显示「已复制」约 2 秒；`open_pr` 同上；`open_worker` 调用 `onOpenWorker(codeRunId)`
- 状态：loading →「加载交付卡…」；error → 错误文本 +「重试」（onRetry）；非 loading/error 且无数据 →「暂无交付信息」。
- 样式 `deliveryCard.css` 只用 tokens 变量；390px 无横向溢出（`min-width: 0`、`overflow-wrap: anywhere`、`pre { overflow: auto }`）。

## 验收命令
- `pnpm --dir web typecheck`
- `pnpm --dir web lint`
- `pnpm --dir web test --run src/components/worktrees/deliveryUtils.test.ts src/components/worktrees/DeliveryCard.test.tsx`
- `pnpm --dir web format:check`（若报格式：`pnpm --dir web exec prettier --write` 只改你这 5 个文件）

## 测试要求
- deliveryUtils：normalizeDelivery（缺字段/垃圾输入）；buildDeliverySummary 全字段与缺省文案；shortSha；formatTail；状态/scope 标签。
- DeliveryCard：loading / error+重试 / 空态；完整数据渲染各区块与证据；点击复制调用 copyText 并出现「已复制」；PR 按钮 onOpenPr；查看 Worker 详情 onOpenWorker；关闭按钮；truncated 提示。
- 不联网、不依赖真实 bridge，不改白名单外文件。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
