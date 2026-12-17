# External Agent Pairing

The add-agent flow is inspired by ClawChat's "copy a one-time connect code + setup instructions to an agent" model. The agent does the setup itself; the app does not ask the user to hand-fill a long connection form.

```mermaid
sequenceDiagram
  participant U as User
  participant App as Agent Office
  participant B as bridge.py
  participant A as External Agent
  U->>App: click Generate connection code
  App->>B: POST /pair/code
  B-->>App: code + setupUrl + message
  App-->>U: show code / copy message / waiting card
  U->>A: paste the setup message
  A->>B: GET /pair/<code>/setup.md
  A->>B: POST /pair/<code>/claim
  B-->>A: agentId + bridge URL
  B-->>B: create greeting event
  App->>B: GET /pairs + /agents + /events?since=N
  B-->>App: claimed pair, agent, greeting
  App-->>U: card changes from WAITING to CONNECTED
```

## Rules

- Code format: 8 chars from an unambiguous alphabet.
- Code is one-time, expires after 30 minutes.
- Every generation creates a new code; older codes remain valid until their own expiry.
- A claim creates an agent identity and a greeting event. The claim response also returns `signingSecret` (shown once) for optional HMAC-signed MCP requests; store it in the agent process, never in the browser.
- The UI shows a `WAITING FOR AGENT` card while pending and a `CONNECTED` card after claim.
- There is no hard cap on the number of external agents.
- Each agent needs its own code and profile; do not reuse one code for two agents.
- `adoptAgentId` is only accepted from an authenticated browser when generating the code. It lets a ClawChat-imported profile reclaim its existing id and conversations; the claiming agent cannot choose or override the id in its claim body.

## API

```http
POST /pair/code
  { adoptAgentId? }            # browser-only; reuse an imported/archived profile
=> { pair, setupUrl, message }

GET /pair/<code>
GET /pair/<code>/setup.md
POST /pair/<code>/claim
  { name, runtime, endpoint, skills, note }
DELETE /pair/<code>          # cancel a pending/expired code; claimed codes return 409
GET /pairs
```

The bridge accepts only local Host and Origin headers. The app should be served from `http://127.0.0.1:5173` (or another localhost port). Direct `file://` usage is blocked unless `BRIDGE_ALLOW_FILE_ORIGIN=1` is set.

The setup document contains exact curl examples for claim, heartbeat, events, and assignment polling. Task delegation is described in [TASK_DELEGATION.md](TASK_DELEGATION.md).

## Diagnostics

The external agent drawer has a "diagnose" action. It copies a repair prompt containing the bridge URL, agentId, heartbeat endpoint and a safe test event. It does not delete the identity.

## Security

- The bridge is loopback-only and has no auth/TLS.
- A connect code is like an invite, not a password. Do not post it publicly.
- The setup URL contains the code; treat the copied message as sensitive until claimed.
- Real agent credentials stay in the external agent process, never in the browser.

## Remote host pairing（S5-1）

远程 Worker 主机配对与上面的外部 Agent 连接码是两套独立机制。主机配对只在 `/remote/config` 被本机浏览器或 coordinator token 显式开启后可用；关闭时配对与中继端点返回 `remote_disabled`。

### 一次性载荷与生命周期

- `POST /remote/pairing-codes`（CLI：`orchctl host pairing-code`）生成 `ao_pair_*` 一次性码和 `agent-office://pair?...` QR/URI 载荷。
- 载荷包含主机 ID、环境、transport、endpoint、允许 scope、SSH 命令（如已配置）与 `expiresAt`；默认 300 秒有效，可配置 1–3600 秒。
- 服务端只保存码哈希。首次 claim 即消费；重复使用、过期、未知分别返回 `pairing_code_used`、`pairing_code_expired`、`pairing_code_invalid`。
- 客户端从 QR/载荷发起 `host pair` 时先检查载荷 `expiresAt`，过期返回 `pairing_payload_expired`；服务端 claim 仍会再次校验，不能只信任客户端时钟。
- claim 返回的 `pollToken` 只保存于本机 0600 state，不进入浏览器响应、错误或日志。设备审批后兑换 30 天 session token，服务端同样只存哈希。

### Scope、撤销与传输

- scope 顺序：`read < supervised < full`。远程 Worker 放置和停止至少需要 `supervised`；`full` 额外允许读取 `/remote/admin/status`；配对码签发、设备审批/撤销与开关仍只允许本机浏览器或 coordinator token。
- 设备状态为 `pending → approved → revoked`。撤销后该设备的所有 session 立即失效，后续 Dispatch 明确返回 `remote_session_revoked` / `remote_unauthorized` / `remote_scope_denied`，不会回退本机执行。
- `lan` / `tailscale` 仅接受不含路径、查询、用户信息的 HTTP(S) origin URL；非 loopback 的明文 HTTP 只允许私有 LAN、`.local` 或 Tailscale 地址，其他地址必须 HTTPS。
- `ssh` 通过显式 `transportConfig.command` 调用，请求 JSON（含 bearer token）从 stdin 传入，token 不出现在 argv；命令与 SSH 别名拒绝空白、危险参数形态和凭据值。HTTP/SSH 传输均不跟随重定向，已知 token 在错误详情与响应中递归脱敏。

### S5-3 当前边界

本仓库没有移动端 E2EE 或系统推送实现，也不伪造相关能力：

- 配对码、session token 与迁移包不是端到端加密载荷；二维码/载荷在 claim 前按敏感材料处理，跨不可信网络应使用 HTTPS 或受信传输。
- 未实现移动设备密钥对、前向保密、推送服务（APNs/FCM/Web Push）、离线审批签名或重放缓存设备端持久化。
- 当前安全控制是：默认关闭、一次性码与过期、服务端哈希存储、设备审批/撤销、scoped session、显式传输校验、停止证明与日志脱敏。
