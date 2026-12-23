# T200-4 · 外部 Agent 面板：公网入口卡片 + A2A 信息 + 接线（ExternalAgentsPanel / App / client / types）

## 目标
在「添加外部 Agent」面板加入公网入口（一键开启/关闭 cloudflared 隧道、显示公网 URL、可复制）与 A2A 兼容信息（Agent Card 地址、端点 URL 含 key、可复制）；App 接线新 API 并把 `tunnel`/`a2a` 从状态接口传入面板。

## 现有基础（先读）
- `web/src/components/external/externalAgentsUtils.ts`（`ExternalServerStatus{ running, host?, port?, baseUrl? }`、`ExternalAgentInvite/Info/Task`、format helpers）与测试
- `web/src/components/external/ExternalAgentsPanel.tsx`：props `{open, status, agents, invites, tasks, instruction, activeInvite, loading?, error?, busy?, onClose, onRefresh, onGenerateInvite(baseUrl?), onRevokeInvite, onRemoveAgent, onDispatchTask, onAckTask, copyText?}`；现有「接入指令区」含 baseUrl 输入 + 生成接入码 + instruction + 复制指令 + 邀请状态/撤销；样式 `externalAgents.css`（只用 tokens 变量）
- `web/src/api/client.ts`：`getExternalAgentsStatus()`（`/extensions/external-agents`）、`createExternalAgentInvite`、`revokeExternalAgentInvite`、`removeExternalAgent`、`dispatchExternalAgentTask`、`listExternalAgentTasks`、`ackExternalAgentTask`；`web/src/api/types.ts`：`ExternalServerStatus/ExternalAgentsStatusResponse/...`
- `web/src/App.tsx`：`externalAgents*` 状态（473-490 行）、`refreshExternalAgentsRef.current`（~649 行，设置 `status/agents/invites/tasks`）、面板渲染处

## 文件白名单
- 改 `web/src/components/external/externalAgentsUtils.ts`、`ExternalAgentsPanel.tsx`、`externalAgents.css`、`externalAgentsUtils.test.ts`、`ExternalAgentsPanel.test.tsx`
- 改 `web/src/App.tsx`（仅 externalAgents 相关状态/回调）、`web/src/api/client.ts`、`web/src/api/types.ts`（及若受影响的既有测试）
- 不改后端文件；不改其它组件

## 接口契约
### 后端状态/接口（T200-3 产物）
- `GET /extensions/external-agents` → 既有字段 + `server.directBaseUrl`（直连地址）+ `tunnel: {running, url, port, pid, startedAt, binary, available}` + `a2a: {enabled, key, cardUrl, endpointUrl}`（base 在隧道运行时为隧道 URL）。**`server.baseUrl` 在隧道运行时 = 隧道 URL**。
- `POST /extensions/external-agents/tunnel/start` → 200 `{ok:true, tunnel, baseUrl, a2a}`；失败 `{error, code}`（503 `tunnel_unavailable` / 409 `external_server_not_running` / 503 `tunnel_binary_unavailable` / 503 `tunnel_timeout`）。
- `POST /extensions/external-agents/tunnel/stop` → 200 `{ok:true, tunnel}`。

### externalAgentsUtils.ts
- `ExternalServerStatus` 增加 `directBaseUrl?: string;`。
- 新增导出：
  ```ts
  export interface ExternalTunnelStatus { running: boolean; url: string; port: number; pid?: number; startedAt?: string; binary?: string; available: boolean; }
  export interface ExternalA2AInfo { enabled: boolean; key: string; cardUrl: string; endpointUrl: string; }
  ```
- 新增 `tunnelStatusLabel(tunnel?: ExternalTunnelStatus | null): string` → `未开启` / `已开启`；`tunnelDisplayUrl(tunnel)` → running 时 url，否则 ''。

### ExternalAgentsPanel.tsx
- props 新增可选：`tunnel?: ExternalTunnelStatus | null; a2a?: ExternalA2AInfo | null; tunnelBusy?: boolean; tunnelError?: string; onStartTunnel?: () => void | Promise<void>; onStopTunnel?: () => void | Promise<void>;`
- 新区域「公网入口」（放在「接入指令」区最上面）：
  - 状态行 `data-testid="external-tunnel-status"`：`公网入口：未开启` / `公网入口：已开启 <url>`；开启中显示 `开启中…`（`tunnelBusy`）。
  - 按钮 `data-testid="external-tunnel-start"` 文字「开启公网入口」（`tunnelBusy` 或已 running 时禁用；`onStartTunnel` 缺省不渲染该按钮）→ 调 `onStartTunnel()`；按钮在 running 时隐藏或禁用均可。
  - 按钮 `data-testid="external-tunnel-stop"` 文字「关闭公网入口」（仅 running 时显示，`tunnelBusy` 禁用）→ 调 `onStopTunnel()`。
  - `tunnelError` 显示中文错误（`data-testid="external-tunnel-error"`）；`tunnel && tunnel.available === false` 时提示「未检测到 cloudflared，点击开启会自动下载（或设置 AGENT_OFFICE_CLOUDFLARED_BIN）」。
  - running 时显示公网 URL 与「复制公网地址」按钮（调 `copyText(tunnel.url)`）。
  - 提示文案：「开启后接入指令自动使用公网地址，朋友无需同一网络；关闭即断开公网入口（管理接口仍仅本机可用）」。
- 新区域「A2A 兼容」（`a2a?.enabled` 且 `onStartTunnel`/`tunnel` 存在时展示即可）：`data-testid="external-a2a-info"` 显示 `Agent Card：<cardUrl>` 与 `端点：<endpointUrl>`，各带复制按钮（调 `copyText`，复制后按钮短暂显示「已复制」）；说明「其他支持 A2A 的 Agent 可用此 Card 调用已接入的外部 Agent」。
- 样式加入 `externalAgents.css`（只用 tokens 变量；390px 无横向溢出，长 URL `overflow-wrap:anywhere`）。

### App.tsx / client.ts / types.ts
- `types.ts`：`ExternalServerStatus` 加 `directBaseUrl?: string`；新增 `ExternalTunnelStatus`、`ExternalA2AInfo`、`ExternalTunnelResponse { ok: boolean; tunnel: ExternalTunnelStatus; baseUrl?: string; a2a?: ExternalA2AInfo }`；`ExternalAgentsStatusResponse` 增加 `tunnel?: ExternalTunnelStatus; a2a?: ExternalA2AInfo`。
- `client.ts`：`startExternalAgentTunnel: () => request<ExternalTunnelResponse>('/extensions/external-agents/tunnel/start', { method: 'POST', body: {}, timeoutMs: 60000 })`（注意超时 60s：首次可能下载 cloudflared）；`stopExternalAgentTunnel: () => request<ExternalTunnelResponse>('/extensions/external-agents/tunnel/stop', { method: 'POST', body: {}, timeoutMs: 15000 })`。
- `App.tsx`：新增 state `externalAgentsTunnel`、`externalAgentsA2A`、`externalAgentsTunnelBusy`、`externalAgentsTunnelError`；`refreshExternalAgents` 里保存 `response?.tunnel ?? null`、`response?.a2a ?? null`；新增 `handleStartExternalTunnel` / `handleStopExternalTunnel`：置 busy、清 error → 调 api → 成功后刷新状态（或直接把返回的 tunnel/a2a 写入）→ 失败把 `errorMessage(err)` 写入 `externalAgentsTunnelError` → finally busy false；把新 props 传给 `<ExternalAgentsPanel ... />`。
- `onGenerateInvite` 现有逻辑不变（后端在 baseUrl 为空时已自动优先隧道 URL）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/external`
- `bash scripts/check.sh`

## 测试要求
- utils：`tunnelStatusLabel`（未开启/已开启/空）、`tunnelDisplayUrl`。
- Panel：无 tunnel prop 时兼容旧渲染；未开启显示「未开启」与「开启公网入口」，点击调 onStartTunnel；tunnelBusy 时按钮禁用/显示「开启中…」；已开启显示「已开启 + url」+「关闭公网入口」，点击调 onStopTunnel；tunnelError 显示；available=false 提示；A2A info 显示 cardUrl/endpointUrl 且复制按钮调用 copyText 并出现「已复制」；原有测试全部保持通过。
- 不联网、不依赖真实 bridge。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
