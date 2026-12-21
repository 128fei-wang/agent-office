# T93-2 · 快问快答面板与上下文仪表前端组件

## 目标
在主会话前端新增「快问快答」面板与「上下文仪表」两个**自包含**组件（通过 props 注入 API 回调，不依赖尚未合并的接线改动），配套纯函数工具、CSS 与 Vitest 测试。

## 现有基础（先读）
- `web/src/components/mainsession/`：组件风格、`mainsession.css`、`Modal.tsx`（`web/src/components/modal/Modal.tsx`）看是否可复用或自建 dialog。
- `web/src/styles/tokens.css`：**CSS 只能用其中的变量**（颜色/间距/圆角/字号），不得硬编码颜色 px 值（间距可用 var）。
- 测试风格：`web/src/components/mainsession/sessionUtils.test.ts`、`PermissionPolicyModal.test.tsx` 等（Testing Library + Vitest）。

## 文件白名单
- 新建（全部在 `web/src/components/mainsession/`）：
  - `quickAskUtils.ts`、`quickAskUtils.test.ts`
  - `QuickAskPanel.tsx`、`QuickAskPanel.test.tsx`
  - `ContextMeter.tsx`、`ContextMeter.test.tsx`
  - `quickAsk.css`
- 禁止：改 `api/client.ts`、`api/types.ts`、`MainSessionView.tsx`、`MainSessionView.test.tsx`、`mainsession.css` 及任何其他文件；不要 import 尚不存在的 api 方法；不要新增依赖。

## 契约（本地类型放 `quickAskUtils.ts`，与后端 JSON 结构兼容）

```ts
export interface SessionContextView {
  estimatedTokens: number; budgetTokens: number; usageRatio: number;
  source: 'provider' | 'estimate';
  lastTurn?: { usage?: Record<string, unknown>; costUsd?: number; durationMs?: number } | null;
  eventCount: number; scannedEvents: number;
}
export interface QuickAskResultView {
  answer: string; model?: string; provider?: string;
  tokensIn?: number; tokensOut?: number; durationMs?: number;
  pack?: { estimatedTokens?: number; eventCount?: number };
}
```

### `QuickAskPanel.tsx`
```ts
export interface QuickAskPanelProps {
  open: boolean;
  sessionId: string;
  sessionTitle?: string;
  ask: (sessionId: string, question: string) => Promise<QuickAskResultView>;
  onClose: () => void;
}
```
- `role="dialog" aria-modal="true"`；标题「快问快答」；提示「只读取状态摘要，不读取完整历史，不写入主对话」。
- textarea（maxLength 2000）+ 提交按钮（空/发送中禁用）+ 关闭按钮；Escape 关闭；发送中显示「正在思考…」。
- 成功：展示回答文本与元信息（耗时 ms、模型/Provider、tokens 可选、pack 估算）；清空/保留问题按下方测试要求。
- 失败：中文错误框 + 「重试」；保留用户问题。
- 必填 `data-testid`：`quick-ask-panel`、`quick-ask-input`、`quick-ask-submit`、`quick-ask-answer`、`quick-ask-error`、`quick-ask-close`、`quick-ask-notice`。

### `ContextMeter.tsx`
```ts
export interface ContextMeterProps {
  sessionId: string;
  loadContext: (sessionId: string) => Promise<SessionContextView>;
  onOpenHandoff?: () => void;
  refreshKey?: number;
}
```
- 挂载及 `sessionId`/`refreshKey` 变化时调用 `loadContext`；组件卸载/切换后忽略过期结果。
- 胶囊按钮显示 `上下文 ≈ 12.3k / 16k · 估算`（或 `· 最近一轮` 当 `source==='provider'`）；`data-testid="context-meter"`；加载中显示「上下文 …」；失败时按钮显示「上下文 ?」且点开有错误与「重试」。
- 点击展开详情（`data-testid="context-meter-detail"`）：estimatedTokens / budgetTokens / 占比 % / source 中文标签 / eventCount / 最近一轮 costUsd 与 durationMs（有则显示）；按钮「刷新」（`data-testid="context-meter-refresh"`）与「生成交接」（`data-testid="context-meter-handoff"`，调用 `onOpenHandoff`）；Escape 或点击外部收起。

### `quickAskUtils.ts` 纯函数
`formatTokens(n)`（如 `12345 → 12.3k`）、`formatCostUsd`、`contextSourceLabel(source)`、`quickAskErrorMessage(error, fallback)`（中文兜底）、`validateQuestion(text)`（返回错误文案或空串）。

### `quickAsk.css`
只使用 `var(--...)` 设计令牌；布局在 390px 宽度下不横向溢出（对话框 `max-width: min(560px, 100%)`，`max-height: 80vh` 可滚动）。

## 验收命令
- `pnpm --dir web test --run src/components/mainsession/quickAskUtils.test.ts src/components/mainsession/QuickAskPanel.test.tsx src/components/mainsession/ContextMeter.test.tsx`
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`

## 测试要求（至少）
- `quickAskUtils.test.ts`：formatTokens 边界（<1000、1.2k、12.3k）、错误映射、空问题校验。
- `QuickAskPanel.test.tsx`：打开渲染提示与对话框 role；提交调用 `ask(sessionId, question)` 并显示回答与元信息；空问题不调用；拒绝时显示中文错误、保留问题、可重试成功；Escape 调用 onClose。
- `ContextMeter.test.tsx`：加载并显示 `12.3k / 16k · 估算`；provider source 显示「最近一轮」；失败显示 `上下文 ?` 并可重试；打开详情、点击「生成交接」触发 `onOpenHandoff`；`refreshKey` 变化重新加载。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项（props 名称、testid 清单）。

## 环境准备（W1 worktree，重要）
- 本 worktree 初始没有 `web/node_modules`（工作台当前不会自动执行 `orca.yaml` 的 setup）；跑前端测试前先执行：`export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH" && pnpm --dir web install --frozen-lockfile`（共享 pnpm store，不要修改 lockfile 或 package.json）。
- 仅改后端/测试的任务可忽略此步。
