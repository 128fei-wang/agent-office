# API Contracts（v1）

本文档描述 Agent Office bridge 的版本化 API 契约、统一错误形状、请求幂等重放与事件版本字段。当前契约版本为 `contractVersion = 1`，事件 schema 版本为 `schemaVersion = 1`。契约由 `api_contracts.py` 定义，bridge 在启动时加载其持久化重放缓存。

## 1. 只读契约端点

以下端点需要浏览器会话鉴权（`X-Agent-Office-Session` 或 EventSource `session` 查询参数），返回内容不含 token：

| 方法与路径 | 说明 |
|---|---|
| `GET /api/contract` | 返回当前契约版本、错误码摘要、幂等头与事件版本说明 |
| `GET /orchestration/contract` | 同义别名，便于编排客户端发现 |

响应示例（节选）：

```json
{
  "ok": true,
  "apiVersion": "v1",
  "contractVersion": 1,
  "schemaVersion": 1,
  "errorShape": {
    "required": ["error", "code"],
    "optional": ["details", "requestId"]
  },
  "idempotency": {
    "headers": [
      "X-Agent-Office-Request-Id",
      "X-Orchestration-Request-Id",
      "Idempotency-Key"
    ],
    "bodyFields": ["requestId", "idempotencyKey"],
    "scope": "caller+method+route+requestId",
    "cacheOnlyStatus": "2xx",
    "conflictStatus": 409,
    "maxEntries": 200,
    "persisted": true,
    "stateFile": "api-idempotency.json",
    "credentialsPersisted": false
  }
}
```

## 2. 统一错误形状

契约写接口的错误响应至少包含：

```json
{
  "error": "human-readable message",
  "code": "stable_machine_code",
  "details": {"optional": "context"},
  "requestId": "optional-request-id"
}
```

- `error` 与 `code` 始终存在。
- `details` 仅在需要机器可读上下文时出现。
- 请求携带幂等 id 时，错误响应回显 `requestId`，不会回显凭据或 token。
- 既有领域响应可以保留额外只增字段（如 `failedStage`、`tasks`、`dispatches`），但不能移除 `error` 或 `code`。
- 常见 4xx 错误码：`bad_request`、`invalid_request_id`、`unauthorized`、`forbidden`、`not_found`、`idempotency_conflict`、`idempotency_in_progress`、`objective_required`、`workspace_required`、`title_required`、`answer_required`、`text_required`、`bad_mode`、`bad_name`、`bad_run_id`、`bad_enabled`。完整摘要由 `GET /api/contract` 返回。

## 3. 请求幂等重放

### 3.1 请求 id 来源

幂等 id 按以下顺序提取第一个非空值：

1. 请求头 `X-Agent-Office-Request-Id`
2. 请求头 `X-Orchestration-Request-Id`
3. 请求头 `Idempotency-Key`
4. 请求体 `requestId`
5. 请求体 `idempotencyKey`

id 最长 160 字符，不允许换行或控制字符；非法值返回 HTTP 400 `invalid_request_id`。请求体里的 id 字段不参与 payload 指纹，因此同一请求可以从请求体 id 迁移到请求头 id 而仍视为同一幂等键。

### 3.2 重放与冲突语义

- 作用域：`调用方 + HTTP 方法 + 实际路由路径 + requestId`。
- 调用方只以不可逆摘要参与缓存键，原始 session/coordinator token 不写入缓存文件或响应。
- 首次成功（任意 2xx）后，缓存首次 HTTP 状态码与响应 JSON。
- 同作用域、同 payload 重放：直接返回首次成功状态码与响应体，不重复执行副作用。
- 同作用域、同 requestId、不同 payload：返回 HTTP 409 `idempotency_conflict`，不重复执行。
- 同 requestId 的并发请求由进程内条件变量串行化；首请求仍在处理中时，后续同 payload 请求等待其完成并重放，超时则返回 HTTP 409 `idempotency_in_progress`；不同 payload 立即返回 409。
- 非 2xx 响应不进入成功缓存，请求失败后可用同一 id 重试。
- 缓存为有界 LRU，最多保留 200 条；写入 `<BRIDGE_STATE_DIR>/api-idempotency.json`（0600，原子替换），bridge 重启后仍可重放。

### 3.3 覆盖路由

浏览器写接口：

- `POST /orchestration/runs`
- `POST /orchestration/runs/<id>/use`
- `POST /orchestration/runs/<id>/start | pause`
- `POST /orchestration/runs/<id>/tasks`
- `POST /orchestration/runs/<id>/messages | send | queue`
- `POST /orchestration/tasks/<id>/dispatch | accept`
- `POST /orchestration/gates/<id>/resolve`
- `POST /orchestration/dispatches/<id>/stop | retry`
- `POST /pr-watches`、`POST /pr-watches/<id>/toggle | policy | check | webhook-secret`、`DELETE /pr-watches/<id>`（及 webhook-secret）
- `POST /multi-repo/task-folders/<id>/commit | release | pr-rollup`
- `POST /workflows`、`PATCH /workflows/<id>`、`POST /workflows/<id>/start`

协调者写接口 `POST /orchestration/coordinator/<runId>/<action>` 继续使用 `orchestration.json` 中既有的 `coordinatorRequests` 持久化缓存，不重复写入第二份缓存。新条目记录调用方摘要、路由、payload 指纹和请求 id，并执行同样的 2xx 缓存、200 条上限与 409 冲突检测；旧的无指纹条目仍可兼容重放。

### 3.4 成功结构兼容

除幂等层外，本任务不改变既有成功响应结构。新增字段（如契约版本、`requestId`、错误 `details`）均为只增字段；客户端必须忽略未知字段。

## 4. 事件版本字段

以下响应的顶层或其事件 JSON 顶层增加只增字段：

```json
{
  "schemaVersion": 1,
  "contractVersion": 1
}
```

覆盖范围：

- `GET /orchestration/runs/<id>/stream` 的 `ready`、`update`、`end` SSE 事件；
- `GET /orchestration/runs/<id>/transcript` 顶层；
- `GET /events` 响应顶层与返回的全部核心事件对象（历史事件在读取时补齐只增字段，新写入事件同时持久化）。

原有字段（如 SSE 的 `runId`、`seq`、`updatedAt`、`reason`，transcript 的 `run`、`tasks`、`workers`，事件对象的 `id`、`agentId`、`kind`）保持不变。旧客户端应忽略未知字段；若客户端需要严格判别，可读取 `contractVersion`。

## 5. 字段校验与迁移规则

- `api_contracts.validate_route_request()` 负责关键路由的公共字段校验与轻量规范化（去除必填文本首尾空白、校验依赖数组、消息模式、PR 看护布尔字段、Task Folder 布尔字段、Workflow 名称与安全路径 id）；领域存储继续执行更深的业务校验。
- v1 内允许新增字段、错误码与路由；不得删除或重命名字段，不得改变已有字段类型。
- 破坏性变更必须提升 `contractVersion`，并在文档中给出版本迁移说明；旧版本客户端应通过 `GET /api/contract` 或响应字段发现版本。
- 错误和响应不得包含 session token、coordinator token、dispatch token、Webhook secret 或 Provider 密钥。
