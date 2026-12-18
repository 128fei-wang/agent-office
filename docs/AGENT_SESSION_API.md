# Agent Session（主会话）API 契约（v1，P0）

所有接口仅接受浏览器会话（`X-Agent-Office-Session` + `Origin`，由 `web/src/api/client.ts` 的 `request()` 自动携带；主线程处理鉴权），返回 JSON；错误 `{error, code}` + 4xx/5xx。

## 接口

| 方法 | 路径 | Body / Query | 响应 |
|---|---|---|---|
| GET | `/agent-sessions?workspaceId=` | — | `{ok, sessions: AgentSessionSummary[]}`（按 `updatedAt` 降序；stopped/exited 仍列出以便查看历史） |
| GET | `/agent-sessions/agents?refresh=1` | — | `{ok, agents: AgentRuntimeInfo[], defaultAgentKind}`（本机 Claude Code / Codex CLI 就绪状态） |
| POST | `/agent-sessions` | `CreateAgentSessionInput` | 201 `{ok, session: AgentSessionSummary}` |
| GET | `/agent-sessions/<id>` | — | `{ok, session}` |
| GET | `/agent-sessions/<id>/events?since=<seq>` | — | `{ok, session, events: AgentEvent[], nextSeq, hasMore?}`：返回 `seq > since` 的事件；`nextSeq` 为最新事件 seq（无事件时为 0 或 `since`） |
| POST | `/agent-sessions/<id>/messages` | `{text, mode?: 'queue'|'immediate'|'interrupt', requestId?}` | `{ok, accepted, session, event?}`：空闲时立即发给 Agent；运行中排队（`mode: 'interrupt'` 会请求打断当前回合后发送）；空闲排队消息在回合结束后自动继续发送 |
| POST | `/agent-sessions/<id>/permissions/<requestId>` | `{decision: 'allow'|'allow_always'|'deny', reason?}` | `{ok, session}` |
| POST | `/agent-sessions/<id>/interrupt` | `{}` | `{ok, session}` |
| POST | `/agent-sessions/<id>/stop` | `{}` | `{ok, session}`（终止会话进程，status=`stopped`） |
| POST | `/agent-sessions/<id>/resume` | `{}` | `{ok, session}`（owner 存活则尝试重启 Agent 进程并 `resume` 同一个 `agentSessionId`；owner 已退出则重新拉起） |
| GET | `/agent-sessions/<id>/diff` | — | `{ok, diff: AgentSessionDiff}`（工作区当前 `git status` / `git diff`；非 git 目录返回空 diff 不报错） |

## 类型（`web/src/api/types.ts`）

```ts
type AgentPermissionMode = 'supervised' | 'auto-edits' | 'auto';
type AgentSessionStatus = 'starting'|'idle'|'running'|'waiting_permission'|'exited'|'failed'|'stopped';

interface AgentSessionSummary {
  id: string; workspaceId: string; workspaceName?: string; workspacePath?: string;
  title: string; agentKind: string; agentName: string;
  model?: string; effort?: string; permissionMode: string;
  status: string; agentSessionId?: string; lastSeq: number; queuedCount?: number;
  lastError?: string; ownerAlive?: boolean; createdAt: string; updatedAt: string;
}

interface AgentEvent { seq: number; ts: string; type: string; [key: string]: unknown }
```

### 事件 `type` 约定（`events` 按 `seq` 升序）

| type | 字段 | 用途 |
|---|---|---|
| `session_ready` | `agentSessionId?`, `model?`, `cwd?`, `permissionMode?` | Agent 进程已启动/恢复 |
| `status` | `status` (idle/running/waiting_permission/exited/failed/stopped) | 会话状态变化（`session.status` 也会同步） |
| `user_message` | `text`, `requestId?`, `queued?` | 用户消息已接收/发送（UI 可直接渲染为右侧用户气泡） |
| `assistant_text` | `text` | 助手文本消息（Markdown 文本，可能一次回合多条） |
| `tool_use` | `toolUseId?`, `name`, `input` (object) | 工具调用（Bash/Edit/Write/Read/Glob/Grep…） |
| `tool_result` | `toolUseId?`, `content` (string), `isError?` | 工具结果（截断后的文本） |
| `permission_request` | `requestId`, `toolName`, `input`, `description?`, `suggestions?` | 等待用户审批（会话同时进入 `waiting_permission`） |
| `permission_resolved` | `requestId`, `decision` | 审批已处理（`allow`/`allow_always`/`deny`） |
| `turn_complete` | `subtype?`, `isError?`, `resultText?`, `durationMs?`, `costUsd?` | 一轮结束 |
| `error` | `message`, `code?` | 可读错误（启动失败/进程异常等），UI 显示并允许重试/恢复 |
| `exited` | `code?`, `signal?` | Agent 进程退出（非 `stopped` 时用户可点「恢复会话」） |

待审批项推导：存在 `permission_request` 且没有对应 `permission_resolved`（requestId 相同）的，即为当前待处理审批；通常同一时刻最多一个。

## 前端组件边界（`web/src/components/mainsession/*`）

主线程负责 `App.tsx`、`WorkspaceNav.tsx`、store 与全局接线；worker 只新建 `web/src/components/mainsession/` 下文件（组件、`mainsession.css`、工具函数与测试）。组件自行通过 `api` 管理主会话数据（不要求修改 store），props 尽量少：

```ts
interface MainSessionViewProps {
  workspaces: Workspace[];
  onOpenLegacyRun?: () => void;   // 可选：跳转到原有运行/任务板视图
  active?: boolean;               // 可选：当前是否可见（不可见时暂停轮询）
}
export function MainSessionView(props: MainSessionViewProps): JSX.Element
```
