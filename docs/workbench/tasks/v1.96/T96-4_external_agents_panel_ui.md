# T96-4 · 外部 Agent 面板前端（ExternalAgentsPanel / externalAgentsUtils，只新建文件）

## 目标
独立实现「添加外部 Agent」模态面板（纯展示 + props 回调）：生成/复制接入指令、等待接入、已接入外部 Agent 列表（在线/离线、移除）、派任务、查看任务结果并确认（ack）。T96-5 负责接线到 App / API。

## 现有基础（先读）
- `web/src/components/worktrees/DeliveryCard.tsx`（若存在）/ `web/src/components/needsyou/NeedsYouInbox.tsx`：弹层、按钮、状态徽标的既有写法
- `web/src/styles/tokens.css`（CSS 只用变量）；函数组件 + `interface` props + 2 空格单引号分号；`*.test.tsx` 用 Vitest + Testing Library

## 文件白名单（只新建，不改任何已有文件）
- `web/src/components/external/externalAgentsUtils.ts`
- `web/src/components/external/ExternalAgentsPanel.tsx`
- `web/src/components/external/externalAgents.css`
- `web/src/components/external/externalAgentsUtils.test.ts`
- `web/src/components/external/ExternalAgentsPanel.test.tsx`

## 接口契约
### externalAgentsUtils.ts（导出）
```ts
export interface ExternalServerStatus { running: boolean; host?: string; port?: number; baseUrl?: string; }
export interface ExternalAgentInvite { id: string; status: 'pending' | 'claimed' | 'expired' | 'revoked'; createdAt: string; expiresAt: string; usedAt?: string; agentId?: string; }
export interface ExternalAgentInfo { id: string; name: string; note?: string; status: 'online' | 'offline'; capabilities?: string[]; lastSeenAt?: string; createdAt?: string; pendingTasks?: number; }
export interface ExternalAgentResult { ok: boolean; output: string; exitCode?: number; durationMs?: number; }
export interface ExternalAgentTask { id: string; agentId: string; title: string; prompt: string; status: 'queued' | 'running' | 'completed' | 'failed'; createdAt: string; claimedAt?: string; completedAt?: string; result?: ExternalAgentResult | null; acknowledgedAt?: string; }
export interface ExternalTaskDraft { agentId: string; title: string; prompt: string; }
```
- `taskStatusLabel(status)`：queued 排队中 / running 执行中 / completed 已完成 / failed 失败（未知原样）
- `agentStatusLabel(status)`：online 在线 / offline 离线
- `inviteStatusLabel(status)`：pending 等待接入 / claimed 已接入 / expired 已过期 / revoked 已撤销
- `validateTaskDraft(draft)` → 中文错误或 ''：无 agentId「请选择外部 Agent」；prompt 去空白为空「任务说明不能为空」；prompt >8000「任务说明不能超过 8000 字」；title >120「任务标题不能超过 120 字」
- `pendingAckTasks(tasks)` → completed/failed 且 `acknowledgedAt` 为空的列表（createdAt 倒序）
- `sortTasksDesc(tasks)`（createdAt 倒序，同刻按 id）
- `agentNameById(agents, id)` → 名称或 `未知 Agent`
- `formatTaskTime(value)` → 空返回 ''；否则取 `YYYY-MM-DD HH:mm`（直接字符串替换 T 即可）

### ExternalAgentsPanel.tsx
```ts
export interface ExternalAgentsPanelProps {
  open: boolean;
  status: ExternalServerStatus | null;
  agents: ExternalAgentInfo[];
  invites: ExternalAgentInvite[];
  tasks: ExternalAgentTask[];
  instruction: string;
  activeInvite: ExternalAgentInvite | null;
  loading?: boolean;
  error?: string;
  busy?: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onGenerateInvite: (baseUrl?: string) => void | Promise<void>;
  onRevokeInvite: (id: string) => void | Promise<void>;
  onRemoveAgent: (id: string) => void | Promise<void>;
  onDispatchTask: (draft: ExternalTaskDraft) => void | Promise<void>;
  onAckTask: (id: string) => void | Promise<void>;
  copyText?: (text: string) => Promise<void> | void;
}
export function ExternalAgentsPanel(props: ExternalAgentsPanelProps): JSX.Element | null
```
- `open === false` 返回 null。打开时渲染遮罩 + 模态（`data-testid="external-agents-modal"`，role="dialog"，aria-modal="true"）：
  - 头部：标题「添加外部 Agent」+ 关闭按钮（`aria-label="关闭外部 Agent 面板"`，调 onClose）+ 说明「生成一段接入指令发给朋友的 Agent，接入后就能给它派任务。」
  - 加载：`loading && !agents.length && !invites.length` → `加载中…`；error → 错误文本 +「重试」（onRefresh）。
  - 未运行提示：`status && !status.running` → 「对外接入服务未启动（端口可能被占用，请检查 AO_EXTERNAL_AGENTS_PORT）」。
  - **接入指令区**：输入框（placeholder「对外接入地址（可选，如 http://192.168.1.5:8790 或你的隧道地址）」）+「生成接入码」按钮（点击 `onGenerateInvite(输入去空白或 undefined)`；busy 时禁用）；有 `instruction` 时：`<pre data-testid="external-agents-instruction">` 显示指令 +「复制指令」按钮（调 `copyText(instruction)`，复制后按钮文字变「已复制」约 2 秒，`copyText` 缺省用 navigator.clipboard 降级不抛）+ 当前邀请状态行（`等待接入…`/`已接入`/`已过期`/`已撤销` + expiresAt）+「撤销」按钮（仅 pending 时，调 onRevokeInvite(activeInvite.id)）。
  - **已接入的外部 Agent**：列表 `data-testid="external-agent-row"`：名称、在线/离线徽标（data-testid="external-agent-status"）、备注/能力、最近心跳时间、「移除」按钮（调 onRemoveAgent(id)）；空态「还没有外部 Agent 接入」。
  - **派任务**：`<select aria-label="选择外部 Agent">`（选项为 agents；默认第一个；无 agents 时空选项）、标题输入（placeholder「任务标题（可选）」）、说明 textarea（maxLength 8000，placeholder「任务说明：告诉对方 Agent 要做什么…」）、校验错误（中文，来自 validateTaskDraft）、「派发任务」按钮（busy/无 agents/校验失败禁用；成功 await 后清空标题与说明）。
  - **任务与结果**：`sortTasksDesc(tasks)`，每条 `data-testid="external-task-row"`：标题、外部 Agent 名称、状态徽标（data-testid="external-task-status"）、时间；`result` 存在时 `<pre data-testid="external-task-output">`（`result.output`）；completed/failed 且未确认时显示「未确认」徽标 +「知道了」按钮（调 onAckTask(id)）；空态「还没有任务」。
- 样式 `externalAgents.css` 只用 `tokens.css` 变量；模态最大宽 720px、窄屏全宽；390px 无横向溢出（`min-width:0`、`overflow-wrap:anywhere`、`pre { overflow:auto }`）。

## 验收命令
- `pnpm --dir web typecheck`
- `pnpm --dir web lint`
- `pnpm --dir web test --run src/components/external/externalAgentsUtils.test.ts src/components/external/ExternalAgentsPanel.test.tsx`
- `pnpm --dir web format:check`（如报格式：`pnpm --dir web exec prettier --write` 只改你这 5 个文件）

## 测试要求
- utils：每个函数正常/边界（labels、validateTaskDraft 各错误、pendingAckTasks 过滤/排序、sortTasksDesc、agentNameById、formatTaskTime）。
- 面板：open=false 返回空；loading / error+重试 / 服务未运行提示；点击「生成接入码」调用 onGenerateInvite（含/不含 baseUrl）；显示 instruction 并复制（copyText 被调用、出现「已复制」）；pending 邀请「撤销」；agent 列表在线/离线与移除；派任务校验与成功回调、清空表单；任务结果渲染、未确认「知道了」调用 onAckTask；关闭按钮。
- 不联网、不依赖真实 bridge，不改白名单外文件。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
