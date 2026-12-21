# Durable Workflows（持久工作流 MVP）

## 目标

`workflows.py` 提供一个仅依赖 Python 3.9 标准库的本机持久工作流子系统：

- 保存工作流定义、运行与人工问题；bridge 重启后继续未完成运行。
- `agent`、`code`、`ask`、`parallel` 四种步骤，步骤/子步骤完成后写入 checkpoint。
- 条件跳过、显式 `next`/`onFailure` 分支跳转，以及有界 `parallel` 子步骤组。
- 手动启动、定时间隔、每定义独立 Webhook token，以及 PR 事件过滤触发。
- 幂等启动、运行超时、步骤超时、重试上限、取消、全局与工作流级并发池。
- 浏览器 API 与最小 React 面板；所有写操作均走现有浏览器会话鉴权。

本模块不引入第三方依赖，不执行未经鉴权的定义写入，不保存原始环境变量，不返回
列表/详情响应中的 Webhook token；token 只能通过鉴权的专用端点读取或轮换。PR
看护仍由独立的 `pr_watch.py` 提供，工作流仅消费其去重后的脱敏事件元数据。

## 文件与模块

| 文件 | 职责 |
|---|---|
| `workflows.py` | 定义校验、原子状态文件、运行状态机、执行器、触发、恢复、后台 tick |
| `bridge.py` | `/workflows*` 路由、Webhook 64KB 前置限流、鉴权、启动/关闭生命周期 |
| `tests/test_workflows.py` | 直接 store 测试 + 临时真实 bridge API 集成测试 |
| `tests/test_workflow_branching.py` | 条件跳转、`onFailure`、并行组、超时/取消级联与恢复测试 |
| `tests/test_workflow_pr_trigger.py` | PR 事件过滤/幂等、PR Watch 观察钩子、token 轮换测试 |
| `web/src/components/workflows/*` | 懒加载面板、纯函数工具、组件与入口测试 |
| `web/src/api/client.ts` / `types.ts` | 统一前端 API 客户端与类型契约 |

## 状态存储

状态保存在：

```text
<BRIDGE_STATE_DIR>/workflows.json
```

顶层结构：

```json
{
  "version": 1,
  "definitions": [],
  "runs": [],
  "asks": []
}
```

存储约束：

- 文件通过同目录临时文件 + `fsync` + `os.replace` 原子替换，最终权限为 `0600`；
  状态目录权限为 `0700`。
- store 使用 `RLock` 保护定义、运行、问题和调度状态；慢速子进程执行不持有 state
  锁，子进程通过独立进程组管理。
- 损坏的 JSON 或版本不匹配文件会先重命名为
  `workflows.json.corrupt-<时间戳>[-序号]`（`0600`），随后以空状态继续启动，不会
  直接覆盖原始损坏内容。
- bridge 的 `state.lock` 单实例保护仍负责跨进程边界；禁止两个 bridge 共享同一
  `BRIDGE_STATE_DIR`。
- 为避免状态无限增长，运行保留最近 2000 条，问题保留最近 4000 条；空间不足时
  仅清理最旧的终态记录，不清理活动运行或待回答问题。

## 工作流定义模型

创建/更新请求字段：

```json
{
  "name": "发布前检查",
  "description": "人工确认后运行检查脚本",
  "workspace": "/absolute/path/to/workspace",
  "maxConcurrency": 1,
  "timeoutSeconds": 3600,
  "everySeconds": null,
  "steps": [
    {
      "id": "confirm",
      "type": "ask",
      "question": "确认 payload：{{payload.change}}？",
      "options": ["继续", "停止"],
      "requiredReason": true
    },
    {
      "id": "verify",
      "type": "code",
      "argv": ["python3", "-m", "unittest"],
      "cwd": ".",
      "timeoutSeconds": 120,
      "maxRetries": 1
    }
  ]
}
```

通用约束：

- `name` 必填，最长 120 字符；`description` 最长 2000 字符。
- `steps` 必须是 1–50 个对象（并行子步骤也计入总数）；步骤 `id` 只允许
  `[A-Za-z0-9._:-]`，最长 64 字符；全局 ID 不可重复，未提供时自动生成
  `step-1`、`step-2`。
- `maxConcurrency` 为 1–16，默认 `1`。
- `timeoutSeconds` 为整个运行的总时限，默认 `3600`，范围 `0.05`–`604800` 秒。
- `everySeconds` 可省略或为 `null`；提供时为 `0.05`–`604800` 秒的正数。定时首次
  触发时间为创建/修改时间加上该间隔。
- `prTrigger` 可省略；对象形态见下文“PR 触发定义”，缺省为关闭。
- `workspace` 可省略。提供时必须是本机已存在目录，会解析为绝对路径；未提供时
  每个 code/agent 步骤使用 `<state>/workflow-tmp/<runId>/` 临时目录。
- 每个步骤可配置 `timeoutSeconds`、`maxRetries`（0–10）和
  `maxOutputBytes`（64–65536，默认 16384）。
- 每次启动都会复制当前定义步骤作为运行快照；之后修改定义不会改变既有运行。

### `agent` 步骤

```json
{
  "id": "review",
  "type": "agent",
  "providerId": "codex",
  "command": "codex exec --sandbox workspace-write \"$AGENT_OFFICE_PROMPT\"",
  "prompt": "检查变更并汇报 {{payload.change}}",
  "cwd": ".",
  "timeoutSeconds": 120,
  "maxRetries": 0
}
```

- 未配置 `command` 时，通过 `local_agents.probe_agent()` 探测
  `providerId`（默认 `codex`）并复用其本机命令模板；不可用则步骤失败并返回明确的
  `agent_unavailable`。
- 配置 `command` 时按模板执行；在 POSIX 上由 `/bin/sh -c` 执行该模板。模板来自
  已鉴权的流程定义，不会把 payload 或 prompt 拼入命令文本。
- 渲染后的 prompt 只通过环境变量 `AGENT_OFFICE_PROMPT` 注入；子进程还收到
  `AO_WORKFLOW_PAYLOAD`、`AO_WORKFLOW_RUN_ID`、`AO_WORKFLOW_WORKFLOW_ID`、
  `AO_WORKFLOW_STEP_ID` 和 `AO_WORKFLOW_TRIGGER`。
- 为让本机 Agent CLI 正常使用其既有登录态，agent 进程继承 bridge 进程环境；该
  环境不会写入状态文件、不会进入 API 响应，输出中的已知敏感环境值会脱敏。

### `code` 步骤

```json
{
  "id": "test",
  "type": "code",
  "argv": ["python3", "-m", "unittest", "tests.test_app"],
  "cwd": ".",
  "timeoutSeconds": 120,
  "maxRetries": 1
}
```

- 必须提供非空 `argv` 字符串数组（最多 100 项）；不接受 `command` shell 字符串，
  不拼接 payload 到 shell。
- `argv` 每一项以及 agent prompt/ask 问题与选项都支持下表的模板变量；最终直接作为
  进程参数传递，不经过 shell。
- `cwd` 必须是相对工作区路径且不能包含 `..`；若定义有 `workspace`，绝对 `cwd`
  只有在解析后仍位于工作区内时才允许并会归一化为相对路径。
- code 进程使用最小环境白名单（`PATH`、`HOME`、`TMPDIR`、`LANG` 等）加上
  `AO_WORKFLOW_*` 元数据，不继承 provider token 等完整 bridge 环境。
- 子进程运行在独立会话/进程组中；超时、取消和关闭时会先发送 `SIGTERM`，再以
  `SIGKILL` 清理整个进程组。

### 模板变量

支持的占位符：

| 变量 | 含义 |
|---|---|
| `{{payload.foo}}` | Webhook/手动 payload 的字段；嵌套对象序列化为 JSON |
| `{{run.id}}` | 当前运行 ID |
| `{{workflow.id}}` | 工作流 ID |
| `{{workflow.name}}` | 工作流名称 |
| `{{steps.<stepId>.answer}}` | 已完成 ask 步骤的回答 |
| `{{steps.<stepId>.output}}` | 已完成步骤的脱敏输出 |

缺失变量渲染为空字符串；未知命名空间保持字面量。agent 步骤的 `command` 模板不做
变量替换，只替换 `prompt` 并通过环境变量传入，以避免 payload 进入 shell。

### `ask` 步骤

```json
{
  "id": "approve",
  "type": "ask",
  "question": "是否继续？",
  "options": ["继续", "停止"],
  "requiredReason": true
}
```

- `options` 可选，最多 20 个非空唯一字符串；API 允许选项之外的任意自定义回答。
- 执行到该步骤时会创建 `pending` 问题，运行进入 `waiting_ask` 并释放并发槽，不
  持有子进程或工作线程。
- `requiredReason=true` 时，解决接口缺少非空 `reason` 返回 `400 reason_required`。
- 已回答的问题不能以不同内容再次提交；重复提交返回 `409 ask_not_pending`。
- ask 可使用整体运行 `timeoutSeconds`；若步骤显式配置 `timeoutSeconds`，该问题也
  会在等待超时后使运行进入 `timed_out`，问题标记为 `expired`。

### 条件与分支控制

顶层步骤可选配置 `when`、`next` 和 `onFailure`，未配置时保持顺序执行：

```json
{
  "id": "verify",
  "type": "code",
  "argv": ["python3", "-m", "unittest"],
  "when": {
    "path": "payload.mode",
    "operator": "equals",
    "value": "full"
  },
  "next": "release",
  "onFailure": "recover"
}
```

- `when` 是声明式条件，不执行用户代码或表达式：
  - `path` 支持 `payload`、`payload.<field>...`，以及
    `steps.<stepId>.output|answer|status|exitCode`；步骤引用只能指向之前已定义的
    顶层步骤。
  - `operator` 支持 `equals`、`notEquals`、`contains`、`notContains`、`exists`、
    `truthy`、`falsy`、`in`、`gt`、`lt`。
  - 除 `exists`/`truthy`/`falsy` 外必须提供 `value`；`in` 的 `value` 为数组，
    `gt`/`lt` 的 `value` 为数字，值最大 4096 字节。
  - 条件为假时该步骤持久化为 `skipped`，`skipReason="when_false"`，然后继续执行
    该步骤配置的 `next` 或顺序后继。
- `next` 在步骤成功或条件跳过后指定下一个顶层步骤 ID；`"end"` 立即正常结束，
  中间未走到的步骤记为 `skipped` / `skipReason="branch_not_taken"`。
- `onFailure` 在步骤重试耗尽后把运行路由到指定顶层步骤继续；目标为 `"end"` 或
  未配置时保持失败终态。运行级超时、取消不会走 `onFailure`。
- 静态控制图包含顺序边、`next` 和 `onFailure`；任意环或自跳转在定义写入时返回
  `400 workflow_cycle`。循环不是本版本能力。
- 曾走过失败步骤但被 `onFailure` 恢复的运行最终可为 `succeeded`，同时
  `partialFailure=true`，失败步骤仍保留在 `stepStates` 中。

### `parallel` 并行子步骤组

```json
{
  "id": "checks",
  "type": "parallel",
  "maxConcurrency": 2,
  "failureMode": "collect",
  "timeoutSeconds": 120,
  "steps": [
    {
      "id": "lint",
      "type": "code",
      "argv": ["python3", "-m", "compileall", "."]
    },
    {
      "id": "test",
      "type": "code",
      "argv": ["python3", "-m", "unittest"],
      "maxRetries": 1
    }
  ]
}
```

- 并行组一次计入 1 个顶层步骤，子步骤 1–20 个，总步骤数仍不超过 50；子步骤只
  支持 `agent`/`code`，可带 `when`，不支持 `ask`、嵌套 `parallel`、`next` 或
  `onFailure`。
- `maxConcurrency` 为 1–16，默认 `min(4, 子步骤数)`，由组内有界线程池执行；
  子步骤继承工作流 workspace、运行总超时与 `maxOutputBytes` 上限。
- `failureMode`：
  - `failFast`（默认）：任一子步骤重试耗尽后取消尚未完成的兄弟进程，组失败；
  - `collect`：等待全部子步骤收敛并保留成功/失败/跳过输出，只要有失败则组失败。
- 每个子步骤独立维护 `attempts`、`maxRetries`、`output` 与错误；父步骤的
  `children` 返回子步骤状态，`result` 汇总 `total`、`succeeded`、`failed`、
  `skipped`、`cancelled`；后续步骤可通过 `{{steps.<childId>.output}}` 引用子步骤
  输出。
- 组超时、运行超时和用户取消会终止组内所有子进程组；子步骤进程以
  `<runId>:parallel:<childId>` 登记，`cancel` 与关闭时统一级联清理。
- 桥重启恢复时，已成功/跳过的子步骤 checkpoint 直接复用；中断时正在运行的子
  步骤按各自重试预算重置为 `pending` 并增加 `recoveryCount`。任一子步骤预算
  耗尽且未被 `onFailure` 接管时，运行以失败收敛。

### PR 触发定义

```json
{
  "prTrigger": {
    "enabled": true,
    "events": ["pull_request", "check_run"],
    "actions": [],
    "signals": ["failure", "update", "recovery"],
    "repositories": ["acme/demo"],
    "branches": ["main"]
  }
}
```

- `events` 支持 `pull_request`、`check_run`、`check_suite`、`issue_comment`、
  `pull_request_review`、`pull_request_review_comment`、`status`、
  `workflow_run`；空数组或 `"*"` 表示任意事件。
- `actions` / `signals` / `repositories` / `branches` 均可为空（任意）；`signals`
  仅允许 `update`、`failure`、`recovery`。
- 命中定义时创建 `trigger.type="pr"` 的运行，payload 只包含白名单元数据：
  `payload.pr.event`、`payload.pr.action`、`payload.pr.signal`、
  `payload.pr.repo`、`payload.pr.number`、`payload.pr.numbers`、
  `payload.pr.branch`、`payload.pr.branches`、`payload.pr.deliveryId` 与
  `payload.pr.fingerprint`；不会保存原始 Webhook payload、评论正文或检查日志。
- 去重键使用 `pr:<workflowId>:delivery:<deliveryId>`；缺少 delivery ID 时使用
  `pr:<workflowId>:event:<fingerprint>`。重复投递返回同一运行，不重复执行，
  响应含 `matched/created/existing/runs`。

## 运行状态机

```text
queued ──调度──> running ──所有步骤成功──> succeeded
                    │
                    ├── ask 步骤 ──> waiting_ask ──回答──> queued
                    ├── 步骤重试耗尽/非零退出 ──> failed
                    ├── cancel ──> cancelled
                    └── 运行/步骤超时 ──> timed_out（运行级）
```

步骤状态：

```text
pending -> running -> succeeded
                    ├-> retrying -> running
                    ├-> failed
                    └-> waiting_ask -> succeeded（回答后）
pending -> skipped（when=false / branch_not_taken）
parallel: running -> waiting children -> succeeded | failed（含 children/result）
```

运行终态：`succeeded`、`failed`、`cancelled`、`timed_out`。终态写入
`finishedAt`；每一步开始、重试、完成、等待和失败都会更新
`stepStates[*]` 与 `lastCheckpointAt` 并持久化。

重试语义：

- `maxRetries=N` 表示首次执行之外最多再重试 N 次，总尝试次数上限为 `N + 1`。
- 步骤级超时和非零退出码会消耗尝试次数；运行级总超时立即终止，不再重试。
- `cancel` 幂等：已处于终态的取消请求直接返回当前运行，不重复写状态。

## 并发与调度

- 全局并发由 `AO_WORKFLOW_MAX_CONCURRENCY` 控制，默认 `4`，限制在 1–32。
- 工作流级并发由定义 `maxConcurrency` 控制，默认 `1`，限制在 1–16。
- 调度器按运行创建顺序填充空槽；同一运行同一时刻只会有一个 worker 线程。
- `waiting_ask` 不占用执行槽；运行超时仍由 tick 统一检查。
- bridge 后台 tick 默认开启，间隔 `0.5s`；可通过以下环境变量调整：
  - `AO_WORKFLOWS_AUTOTICK=0|false|off` 关闭后台 tick（测试/维护用）。
  - `AO_WORKFLOWS_TICK_INTERVAL` 设置 `0.05`–`60` 秒间隔。
- `WORKFLOWS.stop_background()` 会停止 tick、终止活动子进程并 join 工作线程；
  bridge 关闭时调用，测试中也直接验证无残留线程。

## 触发模型

### 手动启动与幂等

`POST /workflows/<workflowId>/start`

```json
{
  "idempotencyKey": "ui-start-2026-12-17-001",
  "payload": {
    "change": "release-42"
  }
}
```

- `idempotencyKey` 可省略，最长 200 字符；提供时按“工作流 + key”去重。
- 重复提交同一个 key 返回同一运行（HTTP `200`，响应含 `"existing": true`），不会
  再次执行步骤；首次创建返回 `201`。
- 幂等键与 payload 一同在创建运行前原子写入状态文件。

### 定时间隔

- 定义 `everySeconds` 后，bridge 后台 tick 扫描到期定义。
- tick 发现多个错过的周期时只补触发一次，并把 `scheduleNextAt` 推进到下一次严格
  晚于当前时间的周期，避免长时间停机后触发风暴。
- 定时运行使用确定性的去重键 `schedule:<workflowId>:<原计划时间>`；即使进程在
  写入前后崩溃，重启后的重复扫描也只会返回同一运行。
- 定时触发的运行 payload 为 `{"scheduledFor": "<ISO 时间>"}`。

### Webhook

公开入口：

```text
POST /workflows/webhook/<token>
```

该端点不需要浏览器会话，但仍经过 bridge 的 localhost Host/Origin 检查，且请求体
上限为 64KB（`413 payload_too_large`）。每个定义创建时生成一个 64 位十六进制
token；token 保存在 `0600` 状态文件中，定义列表/详情与错误/verbose 请求日志均
不返回 token。只有鉴权的专用 token 端点可显式读取或轮换。

请求支持两种形态：

```json
{
  "payload": {
    "change": "release-42"
  },
  "idempotencyKey": "deploy-event-1"
}
```

或直接发送任意 JSON 对象作为 payload，并通过请求头传幂等键：

```text
Idempotency-Key: deploy-event-1
```

`Idempotency-Key` 请求头优先于 body 中的 `idempotencyKey`。提供幂等键时，同一
workflow + key 的重复 Webhook 返回同一运行（首次 `202`，重复 `200` 且
`"existing": true`）；未提供时每次都创建新运行。无效/未知 token 统一返回
`404 invalid_webhook`，不泄露定义是否存在。

### PR 事件触发与 PR 看护交叉

- `pr_watch.py` 的 Webhook 在通过 HMAC/token 鉴权并完成原始事件归类后，通过可选
  `webhook_observer` 回调把以下脱敏字段交给 `WorkflowsStore.trigger_pr_event()`：
  `event`、`action`、`signal`、`repo`、`prNumbers`、`branches`、`deliveryId`、
  `fingerprint`。不传原始 JSON、评论正文、检查输出或 secret。
- 观察钩子异常不会使 PR 看护 Webhook 失败；当前 PR Watch 的匹配与提醒逻辑保持
  独立、不自动 push/merge。
- 另提供鉴权内部入口 `POST /workflows/pr-events`，请求体字段与上述事件模型一致，
  供测试或已鉴权本地集成回调使用；它与 PR Watch 钩子共享同一过滤和幂等逻辑。
- PR 事件只创建并调度工作流运行，不执行外部 GitHub 请求；`deliveryId` 优先用于
  重放去重，无 `deliveryId` 时使用事件内容指纹。

## Bridge API

下列 `/workflows*` 端点（Webhook 除外）均要求浏览器会话：
`X-Agent-Office-Session` 请求头或 `session` 查询参数。未授权返回：

```json
{"error": "browser session required", "code": "unauthorized"}
```

HTTP 状态码 `401`。错误体统一为扁平 `{"error": "...", "code": "..."}`。

| 方法与路径 | 说明 | 成功状态 |
|---|---|---|
| `GET /workflows` | 定义列表 | `200 {"workflows":[...]}` |
| `POST /workflows` | 创建定义并生成 Webhook token | `201 {"workflow":{...}}` |
| `PATCH /workflows/<id>` | 局部更新定义；修改 `everySeconds` 时重置下次定时 | `200 {"workflow":{...}}` |
| `DELETE /workflows/<id>` | 删除无活动运行的定义；历史运行保留 | `200 {"ok":true,"removed":true}` |
| `GET /workflows/<id>/webhook-token` | 鉴权读取当前 Webhook token | `200 {"webhook":{...}}` |
| `POST /workflows/<id>/webhook-token/rotate` | 生成新 token，旧 token 立即失效 | `200 {"webhook":{...}}` |
| `POST /workflows/<id>/start` | 幂等创建并调度手动运行 | `201` / `200 {"run":...}` |
| `GET /workflows/runs` | 运行列表，支持 `workflowId`、`status`、`limit` | `200 {"runs":[...]}` |
| `GET /workflows/runs/<runId>` | 运行详情（含步骤输出摘要） | `200 {"run":{...}}` |
| `POST /workflows/runs/<runId>/cancel` | 取消运行并终止活动进程组 | `200 {"run":{...}}` |
| `POST /workflows/runs/<runId>/retry` | 为 `failed` / `timed_out` / `cancelled` 运行创建重试运行（可带 `idempotencyKey`） | `201` / `200 {"run":...,"existing":true}` |
| `GET /workflows/asks` | 问题列表，默认 `status=pending`，支持 `status=all` 与 `workflowId` | `200 {"asks":[...]}` |
| `POST /workflows/runs/<runId>/ask/<stepId>/resolve` | 回答问题并继续运行 | `200 {"ask":...,"run":...}` |
| `POST /workflows/pr-events` | 鉴权本地 PR 事件回调（白名单字段、过滤 + 幂等） | `202`（新运行）/ `200`（已有运行） |
| `POST /workflows/webhook/<token>` | 无会话 Webhook 触发 | `202` / `200 {"run":...}` |

`GET /workflows/runs` 只返回运行摘要，不包含完整步骤输出；详情端点才包含
`stepStates[*].output`、并行 `children[*].output` 与 `result` 汇总。定义列表/
详情与运行响应不会返回 `webhookToken`、完整进程环境或原始敏感 payload 值；匹配
敏感键名的 payload 字段统一显示为 `[redacted]`。专用 token 端点只在浏览器会话
鉴权通过后返回 token，不写日志。

删除存在 `queued`、`running` 或 `waiting_ask` 运行的定义返回
`409 workflow_active`。

### 运行重试（E2）

`POST /workflows/runs/<runId>/retry`

- 仅终态且可重试的运行（`failed`、`timed_out`、`cancelled`）可重试；活动运行返回
  `409 run_not_terminal`，`succeeded` 返回 `409 run_not_retryable`。
- 重试会按当前定义新建一条运行：复制原运行的 payload 与定义步骤（全新
  `stepStates`/checkpoint），`trigger.type="retry"`，并带
  `retryOf=<原运行 id>` 与 `retriedFromStatus=<原状态>`；`ask` 步骤会重新等待审批。
- 支持 `idempotencyKey`（body 或 `Idempotency-Key` 头）：同一原运行 + key 重复提交
  返回同一重试运行（`200 {"existing":true}`），不会重复执行。
- 前端工作流面板的失败/超时/已取消运行卡片显示「重试运行」，步骤失败原因直接显示
  在步骤行内；重试运行卡片显示「重试自 <原运行 id>（原状态）」。

### Needs You 收件箱中的工作流审批（E2）

- `NeedsYouInbox` 新增可选 `workflowAsks` / `onResolveWorkflowAsk` 属性：打开收件箱时
  工作台通过 `GET /workflows/asks` 拉取待回答审批，统一汇总计数并展示「工作流审批」
  区块（问题、选项、自定义回答、必填理由校验、本地错误提示）；提交调用
  `POST /workflows/runs/<runId>/ask/<stepId>/resolve`，成功后从列表移除并由上层
  刷新。工作流面板自身仍保留「需要你回答」区块作为兜底。

## 重启与恢复

bridge 每次启动都会调用 `WORKFLOWS.recover_runs()` 后再启动后台 tick：

1. `waiting_ask` 运行保持不变，pending 问题与回答表单持续可用。
2. `queued` 运行重新进入调度器。
3. `running` 运行中已成功步骤的 checkpoint 会被复用，不会重复执行。
4. 若中断时某步骤处于 `running`（结果未知）：
   - 若 `attempts < 1 + maxRetries`，将该步骤重置为 `pending` 并增加
     `recoveryCount`，在剩余重试预算内安全重跑。
   - 若重试预算已耗尽，则运行以 `failed` / `step_interrupted: retry budget
     exhausted after restart` 收敛，避免无界重试。
5. 并行组恢复时逐个检查 `children`：成功的子步骤直接复用，运行中的子步骤按各自
   重试预算重置或判定耗尽；父步骤回退为 `pending` 重入调度，不重复已完成子步骤。
6. 正常关闭时 `stop_background()` 会终止活动进程组并保留 `running` checkpoint，
   下一次启动按以上规则恢复。

## 安全边界

- **鉴权**：定义 CRUD、启动、取消、问题处理、查询、token 读取/轮换与 PR 内部回调
  均要求现有浏览器会话。公共 Webhook 以每定义独立 token 作为 bearer 等价凭据；
  列表/详情/运行/错误/日志不返回 token，仅鉴权 token 端点显式返回。
- **输入校验**：定义、步骤、payload、回答、理由与 idempotency key 均有类型、
  长度、范围与路径边界校验；非法请求返回 4xx。
- **命令注入**：code 步骤只接受 `argv` 且 `shell=False`；payload 仅渲染到 argv
  元素或环境变量。agent prompt 只通过环境变量传递，不拼接到命令模板。
- **目录边界**：code/agent 的 `cwd` 必须位于定义 workspace 或系统临时运行目录内，
  禁止 `..` 和绝对路径逃逸。
- **输出与错误**：标准输出和错误在写入状态前截断并按常见凭据模式、已知敏感环境
  值与 payload 敏感键值脱敏；公开响应再次递归脱敏。
- **环境隔离**：code 进程只获得安全环境白名单；agent 进程为兼容本机 CLI 登录态
  会继承 bridge 环境，但环境内容不落盘、不返回。
- **停止边界**：超时/取消/正常关闭会终止整个子进程组；不发送外部网络请求。
- **PR 触发边界**：只接收 PR Watch 鉴权后的事件摘要或浏览器会话鉴权的内部回调；
  不保存原始 Webhook body，不自动 push/merge，不调用 GitHub API。

## 移动离线队列与本地通知边界

- Composer 在断网或发送失败后除保留草稿外，还提供显式“加入离线队列”动作。
  队列按 Run 保存在 `localStorage`（`agent-office.offline-send-queue.v1`），每个
  Run 最多 20 条、单条最多 20000 字符，最多保留 50 个 Run；损坏 JSON、非法字段
  与不可写存储均安全降级并显示错误。
- 重连后不会自动发送；待发送列表逐条提供“发送/取消”（队列为空时不生成任何
  假记录）。发送沿用入队时生成的 `requestId`，重复点击被禁用，失败保留同一条目
  并可原 `requestId` 重试，成功或取消后立即从本地移除并触发既有会话刷新。
- 浏览器本地通知默认关闭，只有用户在顶部“更多操作”中显式开启、浏览器权限为
  `granted` 且页面 `visibilityState === "visible"` 时，才为当前 transcript 中新
  出现的 open Gate 或未关联 Gate 的等待 Worker 发送 Notification。正文只包含
  通用提示，不带 Gate 问题原文或日志；已通知键持久化去重，权限拒绝、API 不存在、
  页面不可见或构造失败均不伪造通知。
- 这不是完整 Web Push：没有服务端推送基础设施、Service Worker 后台唤醒、移动
  原生推送或跨设备订阅；页面关闭/隐藏后不会补发系统通知。

## 已知限制

- 不支持循环或回跳；`when` 只引用之前顶层步骤，不能引用同一并行组内并发执行的
  兄弟步骤结果。`parallel` 子步骤不支持 `ask`，也不支持嵌套并行。
- 工作流 PR 触发不替代 PR 看护：它只按脱敏事件元数据调度工作流，不查询 PR 权威
  状态、不投递协调者提醒、不自动修代码或合并。
- 浏览器本地通知仅覆盖当前已加载的 Run transcript 中的 open Gate 与等待人工的
  Worker；Workflows 面板中的待回答项与 Web Push/后台推送不在本模块通知范围内。
- 运行中的步骤在 bridge 硬崩溃（如 `SIGKILL`）时，旧子进程可能继续运行；恢复
  逻辑只依赖持久化 checkpoint 与重试预算，不做跨重启 PID 身份接管。因此含外部
  副作用的 code 步骤应设计为幂等，或在无法安全重试时设置 `maxRetries=0`。
- 恢复重试语义为 at-least-once；无法确认崩溃瞬间子进程是否已产生副作用。
- 并发池是单 bridge 进程内限制，不是跨主机分布式队列。
- 输出截断以字节读取上限后解码并脱敏，脱敏后的字符串长度可能略有变化。

## 验证

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest \
  tests.test_workflows \
  tests.test_workflow_branching \
  tests.test_workflow_pr_trigger \
  tests.test_workflow_retry -v

export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH"
cd web
pnpm typecheck
pnpm exec vitest run src/components/workflows/workflowUtils.test.ts \
  src/components/workflows/WorkflowsPanel.test.tsx \
  src/components/workflows/WorkflowsHeaderEntry.test.tsx \
  src/components/needsyou/NeedsYouInbox.test.tsx \
  src/utils/offlineQueue.test.ts \
  src/components/composer/Composer.test.tsx \
  src/utils/notifications.test.ts
# 真实 bridge 浏览器 E2E：UI 创建带 ask 节点的工作流 → Needs You 审批 → 结果回写 → 失败重试
node web/tests/e2e/real-bridge-workflows.mjs
```

后端测试使用临时 `BRIDGE_STATE_DIR`、临时 HOME/工作区、临时端口和真实 bridge
子进程，不访问真实 `~/.agent-office`、真实模型 API 或外部网络。
