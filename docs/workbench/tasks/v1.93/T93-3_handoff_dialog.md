# T93-3 · 新会话交接对话框前端组件

## 目标
新增自包含的「交接并新建会话」对话框：按预算生成可移植交接文本 → 预览/复制 → 用新会话继续（UI 层调用注入的回调；真正创建会话/发首条消息由 Wave 2 接线完成）。

## 现有基础（先读）
- `web/src/components/mainsession/` 现有组件与测试风格；`web/src/components/modal/Modal.tsx` 可参考/复用。
- `web/src/styles/tokens.css`：CSS 只用变量，不得硬编码颜色/字号。
- 后端契约（T93-1 提供）：`POST /agent-sessions/<id>/handoff {budgetTokens}` → `{ok, handoff:{text, estimatedTokens, budgetTokens, included:{userMessages, assistantMessages, toolResults}, omitted:{userMessages, assistantMessages, toolResults}, sourceSeq:{from,to}}}`。

## 文件白名单
- 新建（全部在 `web/src/components/mainsession/`）：
  - `handoffUtils.ts`、`handoffUtils.test.ts`
  - `SessionHandoffDialog.tsx`、`SessionHandoffDialog.test.tsx`
- 禁止：改 `api/client.ts`、`api/types.ts`、`MainSessionView.tsx`、`MainSessionView.test.tsx`、`mainsession.css` 及其他任何文件；不新增依赖；不调用尚不存在的 api 方法（全部通过 props 注入）。

## 契约

```ts
// handoffUtils.ts
export interface HandoffView {
  text: string; estimatedTokens: number; budgetTokens: number;
  included: { userMessages: number; assistantMessages: number; toolResults: number };
  omitted: { userMessages: number; assistantMessages: number; toolResults: number };
}
export interface HandoffSessionInfo {
  workspaceId: string; agentKind: string; title?: string;
  model?: string; effort?: string; permissionMode?: string; providerId?: string;
}
export interface HandoffNewSessionInput extends HandoffSessionInfo {
  title: string; handoffText: string;
}

// SessionHandoffDialog.tsx
export interface SessionHandoffDialogProps {
  open: boolean;
  sessionId: string;
  session: HandoffSessionInfo;
  buildHandoff: (sessionId: string, budgetTokens: number) => Promise<HandoffView>;
  newSession: (input: HandoffNewSessionInput) => Promise<{ sessionId: string }>;
  onClose: () => void;
  onCreated?: (sessionId: string) => void;
}
```

- 打开（或 sessionId 变化）时以默认预算 16000 自动调用 `buildHandoff`；加载中显示状态；失败显示中文错误 + 「重试」。
- 预算输入（number，1024..64000，非法时禁用生成并提示「预算需在 1024–64000 之间」）+「生成交接」按钮（`data-testid="handoff-generate"`）。
- 结果：只读 textarea/预格式化区显示 `handoff.text`（`data-testid="handoff-text"`）；统计行：估算 tokens / 预算、included 与 omitted 各类计数；提示「原请求已保留，省略内容留引用」。
- 「复制」（`data-testid="handoff-copy"`）：`navigator.clipboard.writeText`，成功提示「已复制交接文本」，不可用/失败提示「复制失败，请手动选择文本」。
- 「用此交接新建会话」（`data-testid="handoff-create-session"`）：调用 `newSession({...session, title: buildNewSessionTitle(session.title), handoffText: handoff.text})`；成功 → 显示 `已创建新会话 <id>`、调用 `onCreated(sessionId)`；失败 → 显示中文错误并保留已生成的交接文本；发送中禁用按钮。
- `role="dialog" aria-modal="true"`；Escape 关闭（发送中不关闭）；390px 不溢出。
- 必填 `data-testid`：`handoff-dialog`、`handoff-budget`、`handoff-generate`、`handoff-text`、`handoff-copy`、`handoff-create-session`、`handoff-error`、`handoff-notice`、`handoff-close`。
- `handoffUtils.ts`：`validateBudget(value)`（1024..64000 整数校验）、`buildNewSessionTitle(title)`（如 `原标题.slice(0,100) + ' · 续'`，空标题兜底 `新会话 · 续`）、`formatIncludedOmitted` 等纯函数。

> 注意：**本对话框不会修改原会话，也不会向原会话发送任何消息**；新建会话后由 `newSession` 回调（Wave 2 接线）用交接文本作为首条消息发送。

## 验收命令
- `pnpm --dir web test --run src/components/mainsession/handoffUtils.test.ts src/components/mainsession/SessionHandoffDialog.test.tsx`
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`

## 测试要求（至少）
- `handoffUtils.test.ts`：预算校验边界（1023/1024/64000/64001/非数字）、标题生成截断与兜底。
- `SessionHandoffDialog.test.tsx`：打开自动调用 `buildHandoff(sessionId, 16000)` 并展示文本与统计；改预算后重新生成传新预算；`buildHandoff` 拒绝显示错误并可重试；复制成功/失败提示；点击新建调用 `newSession`（含 handoffText 与原 session 信息）并调用 `onCreated(sessionId)`；`newSession` 拒绝显示错误并保留文本；发送中禁用按钮；Escape 调用 onClose（发送中不调用）。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项（props、testid、注意 `newSession` 内先创建再发送首条消息）。

## 环境准备（W1 worktree，重要）
- 本 worktree 初始没有 `web/node_modules`（工作台当前不会自动执行 `orca.yaml` 的 setup）；跑前端测试前先执行：`export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH" && pnpm --dir web install --frozen-lockfile`（共享 pnpm store，不要修改 lockfile 或 package.json）。
- 仅改后端/测试的任务可忽略此步。
