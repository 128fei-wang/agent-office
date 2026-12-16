# Run 事件流（SSE）

`GET /orchestration/runs/<runId>/stream` 为 React 工作台提供单条 Run 的只读近实时变更通知。事件流只说明“该 Run 的可观察状态可能已变化”；客户端收到 `ready` 或 `update` 后仍调用现有 transcript / refresh API 获取完整数据。轮询回退保留。

## 端点契约

### 请求

```http
GET /orchestration/runs/<runId>/stream
Origin: http://127.0.0.1:5173
X-Agent-Office-Session: <browser-session-token>
```

浏览器 `EventSource` 不能设置自定义请求头，因此可使用现有查询参数鉴权：

```text
GET /orchestration/runs/<runId>/stream?session=<url-encoded-token>
```

鉴权规则与 transcript GET 一致：请求必须带有效浏览器会话（`Origin` 白名单及 `http://127.0.0.1:5173` / `5174` 等规则沿用 bridge 现有 CORS）。`OPTIONS` 预检沿用现有响应头，允许 `X-Agent-Office-Session`。

`runId` 必须是长度不超过 80 的路径段，白名单为：

```regex
^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$
```

斜杠、编码斜杠、点、问号、百分号及超长值均不接受。

### 校验顺序与错误响应

以下校验都在发送 SSE 响应头之前完成：

1. 现有 Host / Origin 校验失败：沿用现有 `403`。
2. 无有效浏览器会话：`401`
   ```json
   {"error":"browser session required","code":"unauthorized"}
   ```
3. `runId` 非法或 Run 不存在/已移除：`404`
   ```json
   {"error":"run not found","code":"not_found"}
   ```
4. Orchestration 模块不可用：沿用现有 `503`（`code: "no_orchestration"`）。

### 成功响应头

```http
HTTP/1.0 200 OK
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
Connection: close
X-Accel-Buffering: no
Access-Control-Allow-Origin: http://127.0.0.1:5173
Vary: Origin
Access-Control-Allow-Methods: GET, POST, PATCH, DELETE, OPTIONS
Access-Control-Allow-Headers: ...
```

SSE 响应不使用普通 JSON API 的 `Cache-Control: no-store`。`Connection: close` 与处理线程的 `close_connection = True` 保证到达时长上限后关闭连接。

## 事件格式

所有行以 `\n` 结尾，帧之间以空行结束。`seq` 在单条连接内从 1 递增。

### 初始事件

```text
id: 1
event: ready
data: {"runId":"<runId>","seq":1}

```

`ready` 在每个连接启动时发送一次。服务端在发送前记录初始轻量签名，避免客户端在首帧与快照之间漏掉变化。

### 变更通知

轮询检测到该 Run 的可观察状态变化后发送：

```text
id: 2
event: update
data: {"runId":"<runId>","seq":2,"updatedAt":"2026-12-16T00:00:00Z"}

```

`update.data` 只包含 `runId`、`seq`、`updatedAt`；`updatedAt` 为 UTC ISO 时间（秒精度，`Z` 结尾）。不包含消息正文、任务标题/内容、token、文件路径、remote、日志或任何用户数据/密钥。

同一轮询间隔内的多次变化会合并为一次 `update`。事件流不是逐条事件明细，也不做历史补发。

### 心跳

每隔心跳间隔发送注释行：

```text
: ping

```

### 超时结束

达到连接时长上限后发送：

```text
event: end
data: {"runId":"<runId>","reason":"timeout"}

```

`end` 不携带 `id`。发送后服务端关闭连接；客户端自行重连。每次重连都是新连接，`seq` 重新从 1 开始，`ready` 也会重新发送。

## 环境变量

| 变量 | 默认值 | 范围 | 说明 |
|---|---:|---:|---|
| `AO_RUN_STREAM_HEARTBEAT_SEC` | `10` | `1..60` | `: ping` 间隔（秒） |
| `AO_RUN_STREAM_SECONDS` | `25` | `1..60` | 单连接时长上限（秒） |
| `AO_RUN_STREAM_POLL_SEC` | `0.4` | `0.1..2` | 轻量签名轮询间隔（秒）；别名 `AO_RUN_STREAM_POLL` |

非法、空或非有限数值回退默认值；超界数值夹紧到范围内。

## 变更检测

每次轮询只计算单条 Run 的轻量摘要，不构造完整 transcript，不在流生命周期内持有 Orchestration 锁：

- Orchestration 中该 Run 的完整行摘要：覆盖 Run 状态、目标、`messageQueue`、`coordinatorEvents`、`coordinatorRequests` 等字段。
- 该 Run 的 `tasks`、`dispatches`、最后 200 条 `messages`、`gates`、`handoffs` 行摘要。
- 该 Run 的 dispatch 关联到的 Code Workspace run 行摘要，以及相关 `agentLog` / `setupLog` / `readinessLog` 的 mtime、size、inode。
- `orchestration-coordinator/<runId>.log` 与 `<runId>-thread.md` 的 mtime、size、inode。
- SQLite 主库、`-wal`、`-journal` 的 mtime/size/inode；`-shm` 只跟踪存在性、size、inode，避免读连接触碰 mtime 造成误报。

文件 stat 与序列化均在短临界区外或仅短暂持有对应 store 锁；文件缺失或瞬时 I/O 错误不会中断连接，本轮签名计算失败时跳过该轮。Orchestration 状态按当前 Run 过滤，其他 Run 的普通写入不会触发通知；SQLite 文件是全局源，其他 Run 的数据库写入可能保守触发一次刷新。

签名只在 bridge 内存中比较，不会出现在事件数据中。

## 只读、脱敏与安全边界

- `GET` 事件流不修改 Run、任务、消息、门或工作区状态。
- 响应数据采用固定字段白名单，绝不携带业务内容或密钥；摘要只用于内部比较。
- 浏览器会话 token 不写入响应事件。`BRIDGE_VERBOSE` 开启时，日志中的 `session=` 查询参数会替换为 `[redacted]`。
- 非法 `runId` 在进入签名或文件路径拼接前即被拒绝。
- 无有效会话的请求不返回 SSE，不暴露 Run 是否存在。

## 并发、断开与重连

- bridge 使用现有 `ThreadingHTTPServer`；`daemon_threads` 已为 `True`。每个 SSE 连接占用一个请求线程，最长不超过 60 秒，不阻塞 `/health`、Run 快照或 transcript 等其他请求。
- 每次短暂打开对应 store 锁获取快照，随后释放；轮询休眠与网络写入期间不持锁。
- 客户端断开导致 `BrokenPipeError`、`ConnectionResetError` 或其他 `OSError` 时，处理线程静默退出，不输出未捕获异常堆栈。
- 服务进程退出或 `server_close()` 不等待 daemon 请求线程；现有服务器关闭路径无需额外阻塞。
- `end` 或网络断开后，客户端应延迟重连并重新拉取现有 transcript/refresh API。`Last-Event-ID` 不用于断点续传。
- 多个客户端或标签页会各自建立连接并各自轮询；前端应限制每个活动 Run 只保持一条流连接，并在不可用时保留轮询回退。
