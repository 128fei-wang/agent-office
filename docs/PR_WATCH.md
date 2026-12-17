# PR 看护后端（PR Watch）

## 目的

PR 看护用于跟踪已经创建的 GitHub Pull Request。后台线程、手动检查或经过认证的
Webhook 触发检查后，通过 `gh pr view` 读取权威 PR 状态；当出现以下需要修复的
情况时，向对应 Orchestration Run 的协调者投递一条去重后的高优先级队列消息，
并唤醒协调者派 Worker 修复：

- 失败检查（`statusCheckRollup` 中存在失败项）
- 合并冲突（`mergeable=CONFLICTING` 或 `mergeStateStatus` 为 `DIRTY` / `CONFLICTING`）
- 审阅要求修改（`reviewDecision=CHANGES_REQUESTED`）
- 新增评论（评论数量比已观察数量增加）

PR 看护只提醒协调者，不直接修改代码，不自动 `push`，不自动 `merge`，也不解析
评论正文或保存原始 payload、检查日志与 `gh` 输出。Webhook 只做鉴权、事件归类
与触发检查/入队，不信任 payload 直接改状态。

## 状态文件

状态保存在：

```text
<BRIDGE_STATE_DIR>/pr-watches.json
```

文件使用原子替换写入（同目录临时文件 + `fsync` + `os.replace`），最终权限为
`0600`。store 内使用 `RLock` 保护状态，另为每个 watch 使用独立 check 锁，保证
同一 watch 的并发检查串行执行；执行慢速 `gh` 子进程时不持有 state 锁。bridge
单实例状态锁（`state.lock`）继续保护跨进程边界。

顶层结构：

```json
{
  "version": 1,
  "watches": [
    {
      "id": "pw-<12位hex>",
      "runId": "run-...",
      "codeRunId": "cr-...",
      "prUrl": "https://github.com/owner/repo/pull/123",
      "branch": "feature/example",
      "enabled": true,
      "createdAt": "2026-12-16T00:00:00Z",
      "updatedAt": "2026-12-16T00:00:00Z",
      "lastPollAt": "",
      "polls": 0,
      "commentsSeen": -1,
      "lastStatus": {
        "state": "",
        "mergeable": "",
        "mergeStateStatus": "",
        "reviewDecision": "",
        "checks": {
          "total": 0,
          "passing": 0,
          "failing": 0,
          "pending": 0,
          "skipped": 0
        },
        "failingChecks": [],
        "commentsCount": 0,
        "reviewsCount": 0
      },
      "lastFingerprint": "",
      "lastActionFingerprint": "",
      "lastActionAt": "",
      "lastActionInfo": {
        "triggered": false,
        "reason": "",
        "messageId": "",
        "fingerprint": ""
      },
      "lastError": "",
      "lastErrorCode": "",
      "recheckPolicy": {
        "failureImmediate": true,
        "periodicSeconds": 120,
        "recoveryReset": true,
        "backoffSeconds": 5,
        "backoffMultiplier": 2,
        "maxBackoffSeconds": 300
      },
      "nextCheckAt": "2026-12-16T00:02:00Z",
      "consecutiveFailures": 0,
      "actionBackoffLevel": 0,
      "lastWebhookAt": "",
      "lastWebhookEvent": "",
      "lastWebhookAction": "",
      "lastWebhookSignal": "",
      "lastWebhookStatus": "",
      "history": []
    }
  ]
}
```

Webhook secret 不写入 `pr-watches.json` 的公开 watch 记录：

- 全局 secret：优先读取环境变量 `AO_PR_WATCH_WEBHOOK_SECRET`，否则读取
  `<BRIDGE_STATE_DIR>/pr-watch-webhook.secret`（读取时强制 `0600`，取首行）；
- 每 watch secret：保存在
  `<BRIDGE_STATE_DIR>/pr-watch-webhook-secrets.json`（`0600` 原子替换）；
- 所有公开响应只返回 `webhook.configured`、`hasWatchSecret`、
  `hasGlobalSecret`、`endpoint` 与鉴权方式，不返回 secret 本身。

约束：

- `history` 仅保留最近 20 条，每次检查追加一条摘要，条目包含 `at`、`ok`、
  可选 `status`、`actionTriggered` 和可选 `error`。
- `polls` 在每次实际执行轮询时递增，包括 `gh` 失败、超时或非法 JSON；`lastPollAt`
  同步更新。
- `commentsSeen` 初始为 `-1`。首次成功轮询初始化为当前评论数且不触发新增评论；
  之后只有处于可处理状态的检查才推进评论水位，暂停或 run 不可用时不会吞掉新增评论。
- 只保存评论和审阅数量，不保存评论/审阅正文、检查日志正文、`gh` 原始 stdout、
  完整 stderr、token 或环境变量。错误文本脱敏后截断到 300 字符。
- `lastFingerprint` 是最近一次成功观测的摘要指纹（不用于提醒去重）。
- `lastActionFingerprint` 仅在实际成功投递后更新；无可执行动作时重置为空字符串。
- `lastActionInfo.reason` 可能是：`notified`、`duplicate`、`no_action`、
  `watch_paused`、`run_missing`、`run_removed`、`run_paused`、
  `run_not_coordinator`、`notify_failed` 或 `gh_*` 错误码。

## API 契约

除 `/pr-watches/webhook` 与 `/pr-watches/webhook/<watchId>`（使用 HMAC/token
鉴权）外，所有 `/pr-watches` 管理端点都要求浏览器会话
（`X-Agent-Office-Session` 或 `session` 查询参数）。管理端点未授权返回：

```json
{"error": "browser session required", "code": "unauthorized"}
```

HTTP 状态码为 `401`。错误体统一为扁平结构 `{"error", "code"}`，并沿用 bridge
现有 CORS 头。预检 `OPTIONS` 由通用 bridge 路由处理，不需要会话令牌。

以下 `curl` 示例使用占位浏览器会话令牌，不要把真实令牌写入脚本或日志：

```bash
BASE=http://127.0.0.1:8787
SESSION='<browser-session-token>'
ORIGIN=http://127.0.0.1:5173

curl -sS -H "Origin: $ORIGIN" \
  -H "X-Agent-Office-Session: $SESSION" \
  "$BASE/pr-watches?runId=run-..."

curl -sS -X POST -H "Origin: $ORIGIN" \
  -H "X-Agent-Office-Session: $SESSION" \
  -H "Content-Type: application/json" \
  -d '{"runId":"run-...","prUrl":"https://github.com/acme/demo/pull/123"}' \
  "$BASE/pr-watches"

curl -sS -X POST -H "Origin: $ORIGIN" \
  -H "X-Agent-Office-Session: $SESSION" \
  -H "Content-Type: application/json" -d '{}' \
  "$BASE/pr-watches/pw-0123456789ab/check"
```

### 创建

`POST /pr-watches`

请求体：

```json
{
  "runId": "run-...",
  "prUrl": "https://github.com/owner/repo/pull/123",
  "codeRunId": "cr-...",
  "recheckPolicy": {
    "failureImmediate": true,
    "periodicSeconds": 120,
    "recoveryReset": true,
    "backoffSeconds": 5,
    "backoffMultiplier": 2,
    "maxBackoffSeconds": 300
  }
}
```

- `runId` 必填，且必须匹配安全标识符白名单；不存在返回 `404 not_found`。
- 已删除或归档的 run 返回 `409 run_removed`。
- 若提供 `codeRunId`：必须存在（否则 `404 not_found`），必须属于该 run
  （遍历 Orchestration dispatches 的 `codeRunId` 或 run 记录匹配，不匹配返回
  `409 code_run_mismatch`），并从 code run 读取 `prUrl`、`branch` 元数据。
- 若同时提供 `codeRunId` 和 `prUrl`，且与 code run 的 `prUrl` 不一致，返回
  `400 pr_url_mismatch`。
- 若 code run 尚无 PR 且请求体也未提供 `prUrl`，返回 `409 pr_not_created`。
- `prUrl` 必须满足：
  - `https://`
  - 无 username/password、无 query、无 fragment、无空白或控制字符
  - hostname 非空，支持 GitHub 与企业 GitHub 主机
  - path 精确匹配 `/<owner>/<repo>/pull/<正整数>`
  - 总长度不超过 500

非法 URL 返回 `400 bad_pr_url`。

`recheckPolicy` 可选；字段校验见“复检策略”小节，非法值返回
`400 bad_recheck_policy`。每次公开 watch 都会返回完整 `recheckPolicy` 与
`webhook` 状态，不返回任何 secret。

成功创建返回 `201 {"watch": {...}}`。若同一 `runId` 与完全相同的
`prUrl` 已存在（无论其 `enabled` 是 true 还是 false），返回
`200 {"watch": {...}, "existing": true}`，不创建重复记录。去重键固定为
`(runId, prUrl)`；同一个 PR 可以被不同 run 分别看护。暂停中的已有 watch
需要调用 toggle 恢复，而不是重复创建。

### 列表与详情

- `GET /pr-watches?runId=<runId>`：`runId` 可选，返回
  `{"watches": [...]}`，按 `createdAt` 倒序，必要时按 `id` 倒序打破同秒并列。
- `GET /pr-watches/<id>`：返回 `{"watch": {...}}`；未知 id 返回 `404 not_found`。

### 启用/暂停

`POST /pr-watches/<id>/toggle`

```json
{"enabled": false}
```

- `enabled` 必须是 JSON boolean，否则 `400 bad_enabled`。
- 暂停后后台自动轮询跳过该 watch；手动 `check` 仍可执行并更新
  `lastStatus`、`polls`、`history`，但不投递消息、不唤醒协调者，动作原因固定为
  `watch_paused`。
- 暂停不会清除 `lastActionFingerprint`，但恢复后只有尚未处理的动作才触发；
  暂停期间发现的新评论不会推进 `commentsSeen`，恢复后可触发。

### 删除

`DELETE /pr-watches/<id>`

成功返回 `200 {"ok": true, "removed": true}`。未知或已删除的 id 按固定契约返回
`404 not_found`（不是幂等成功）。

### 立即检查

`POST /pr-watches/<id>/check`，请求体可为 `{}`。

成功（指 HTTP 请求本身）返回 `200`：

```json
{
  "watch": {"...": "更新后的 watch"},
  "check": {
    "ok": true,
    "observed": {"...": "lastStatus 摘要"},
    "action": {
      "triggered": true,
      "reason": "notified",
      "fingerprint": "0123456789abcdef",
      "messageId": "qmsg-..."
    }
  }
}
```

`gh` 不可用、返回非零、超时或输出非法 JSON 时仍返回 HTTP `200`，但
`check.ok=false`，带 `code` 与脱敏后的 `error`，同时更新
`watch.lastError` / `lastErrorCode`，不投递、不唤醒。下次成功轮询会清除
`lastError` / `lastErrorCode`。`check.action` 中 `fingerprint`、`messageId`
按是否有值省略。`check.observed` 是不含评论正文的状态摘要。

常见错误码：`gh_missing`、`gh_timeout`、`gh_failed`、`gh_invalid_json`、
`gh_output_too_large`、`notify_failed`。

同一 watch 的多个并发 `check`（HTTP 手动检查或 autopoll）由 per-watch 锁串行，
每次都会完成一次真实轮询并递增 `polls`；只有首个观察到新动作的检查会投递，
后续同状态检查返回 `reason=duplicate`，不会重复写队列。

### 复检策略

`POST /pr-watches/<id>/policy`（浏览器会话鉴权）接受以下任意字段的局部更新，
未知字段忽略，未提供字段保持当前值：

```json
{
  "failureImmediate": true,
  "periodicSeconds": 120,
  "recoveryReset": true,
  "backoffSeconds": 5,
  "backoffMultiplier": 2,
  "maxBackoffSeconds": 300
}
```

- `failureImmediate`、`recoveryReset`：严格 JSON boolean；
- `periodicSeconds`：`0..3600`，`0` 表示关闭周期强制复检；
- `backoffSeconds`、`maxBackoffSeconds`：`1..3600`，且
  `maxBackoffSeconds >= backoffSeconds`；
- `backoffMultiplier`：`1..10`。

非法值或空对象返回 `400 bad_recheck_policy`；成功返回
`{"watch": {...}}`。策略字段同样可在创建 watch 时提供。

后台 tick 只执行 `enabled=true` 且 `nextCheckAt <= now` 的 watch；手动 `check`
忽略到期时间并总是执行。每次成功检查后按结果重排 `nextCheckAt`：

- `gh` 失败、解析失败、通知失败：`consecutiveFailures` 递增，延迟为
  `min(maxBackoffSeconds, backoffSeconds * backoffMultiplier^(n-1))`（若周期
  开启则不超过 `periodicSeconds`）；
- 检测到待处理动作（含重复检查）：`actionBackoffLevel` 类似递增，避免持续失败
  时高频轮询；
- 无可执行动作或收到恢复结果：两个计数清零；若 `recoveryReset=true`，重置退避
  与动作恢复状态，并按 `periodicSeconds` 安排下一次周期强制复检。

`run_check` 在 `no_action` 时始终清空 `lastActionFingerprint`；`recoveryReset=true`
时，`pull_request` 的 `synchronize` / `reopened` / `ready_for_review` Webhook 也会
立即清空该指纹，使新提交后的同一故障可以再次提醒。`nextCheckAt`、计数与最近
Webhook 摘要属于公开 watch 字段，不含正文或密钥。

### Webhook 状态与 secret 配置

以下端点要求浏览器会话：

- `GET /pr-watches/<id>/webhook`：返回 `{"webhook": {...}}`，其中 `configured`
  表示存在全局或 watch secret；`hasWatchSecret` / `hasGlobalSecret` 区分来源；
  `endpoint` 是推荐接收路径；`authMethods` 固定为 `["hmac-sha256", "token"]`；
  `events` 列出支持的事件名。不会返回 secret。
- `POST /pr-watches/<id>/webhook-secret`，请求体
  `{"secret":"<16..256个可打印字符>"}`：保存单 watch secret 到
  `<BRIDGE_STATE_DIR>/pr-watch-webhook-secrets.json`（`0600` 原子写），返回
  `{"watch": {...}, "webhook": {...}}`；secret 不进入响应、日志或
  `pr-watches.json`。
- `DELETE /pr-watches/<id>/webhook-secret`：清除单 watch secret，返回同样的
  `watch` + `webhook` 状态；全局 secret 仍可继续使用。

全局 secret 只能通过环境或 `0600` 文件配置：

```text
AO_PR_WATCH_WEBHOOK_SECRET=<secret>
或
<BRIDGE_STATE_DIR>/pr-watch-webhook.secret
```

两者都存在时环境变量优先；文件读取时会强制权限为 `0600`。全局 secret 未配置
且 watch 未配置时，公开响应显示 `configured=false`，轮询功能仍正常工作。

### Webhook 接收

Webhook 接收端点不要求浏览器会话，但仍经过 bridge 的 Host/Origin 校验：

```text
POST /pr-watches/webhook              # 全局 secret，按 payload 匹配多个 watch
POST /pr-watches/webhook/<watchId>    # 优先使用该 watch secret，也接受全局 secret
```

鉴权方式（任选其一，常量时间比较）：

- GitHub HMAC：`X-Hub-Signature-256: sha256=<hex>`，对原始请求字节计算
  HMAC-SHA256；
- Token：`X-Agent-Office-Webhook-Token: <secret>` 或
  `Authorization: Bearer <secret>`。

无签名、错签名、无 token 或错误 token 统一返回
`401 {"error":"missing or invalid webhook authentication","code":"webhook_unauthorized"}`；
请求体超过 256 KiB 返回 `413 webhook_body_too_large`；空/非法 JSON 返回
`400 bad_webhook_payload`；缺少或非法 `X-GitHub-Event` 返回
`400 bad_webhook_event`。鉴权通过后未知 watch 返回 `404 not_found`。

`X-GitHub-Event: ping` 在鉴权通过后返回
`200 {"ok":true,"event":"ping","pong":true,"matched":0,"queued":0}`，不保存
`zen` 等 payload 文本，也不触发轮询。

支持并归类以下事件（其他合法事件名返回 `202 matched=0`）：

- `pull_request`：`synchronize` / `reopened` / `ready_for_review` 归类为
  `recovery` 且设置恢复重置标记；其他动作归类为 `update`；
- `check_run` / `check_suite` / `workflow_run`：失败结论归为 `failure`，
  成功/跳过结论归为 `recovery`，其余归为 `update`；
- `issue_comment`：仅当 `issue.pull_request` 存在时匹配 PR，归类为 `update`；
- `pull_request_review`：`CHANGES_REQUESTED` 归为 `failure`，`APPROVED` 归为
  `recovery`，其余归为 `update`；`pull_request_review_comment` 归为 `update`；
- `status`：失败/错误归为 `failure`，成功归为 `recovery`，其余归为 `update`。

匹配目标只读取 `repository.full_name`、PR 编号（`pull_request.number`、
`issue.number`、`check_run.pull_requests[].number`、PR URL 中的
`/pull/<n>`）与分支名，再与 watch 的 `prUrl` 路径和 `branch` 精确比对；不会把
payload 当作权威 PR 状态。

匹配后，后端只在 watch 中更新白名单元数据
`lastWebhookAt` / `lastWebhookEvent` / `lastWebhookAction` /
`lastWebhookSignal` / `lastWebhookStatus`，随后按策略将 `nextCheckAt` 置为立即
（`failureImmediate=true` 的失败事件或更新/恢复事件）或按周期/退避延后。立即
触发会唤醒后台 autopoll；autopoll 未启用时由有界 daemon 队列
`ao-pr-watch-webhook` 串行执行 `run_check`。`run_check` 继续使用既有的
状态判定、动作指纹、`commentsSeen`、去重、恢复重置、`enqueue_message` 幂等
`requestId` 与协调者唤醒逻辑。

接收响应只包含事件归类计数，例如
`202 {"ok":true,"event":"check_run","action":"completed","signal":"failure","matched":1,"queued":1}`；
不返回 payload、评论正文、检查日志或 secret。Webhook 永远不会自动 push、merge
或修改仓库。

### Workflows PR 事件钩子

`PrWatchStore` 支持可选的 `webhook_observer` 回调。Webhook 通过 HMAC/token
鉴权并完成事件归类后，会把仅含白名单字段的事件摘要交给回调：
`event`、`action`、`signal`、`repo`、`prNumbers`、`branches`、
`deliveryId`（`X-GitHub-Delivery`，若提供）与内容 `fingerprint`。原始请求体、
评论正文、检查输出、secret 与认证头不会传入。

- bridge 将回调接到 `WorkflowsStore.trigger_pr_event()`，按工作流 `prTrigger`
  过滤器匹配；`deliveryId` 优先作为幂等键，无 delivery ID 时使用内容指纹。
- 回调异常被隔离并忽略，不影响 PR 看护 Webhook 接收、状态保存或后续 `gh`
  复检；工作流运行仍由自身持久状态与错误记录负责。
- 该钩子不改变 PR 看护的“只提醒协调者、不自动 push/merge”边界，也不把原始
  GitHub payload 持久化到 `workflows.json`。

## 轮询与解析

### 执行方式

默认从 `shutil.which("gh")` 查找可执行文件；测试或高级部署可通过
`AO_GH_BIN` 覆盖。调用不使用 shell，参数列表固定为：

```text
[gh, "pr", "view", pr_url, "--json",
 "state,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,comments,reviews,headRefName"]
```

超时为 30 秒；stdout 最多读取 2 MiB，超出直接失败；stderr 仅保留最多 16 KiB
用于生成脱敏错误，最终错误文本截断到 300 字符。子进程只接收白名单环境变量
（`HOME`、`PATH`、`GH_CONFIG_DIR`、`XDG_CONFIG_*`、代理与 CA 变量等）和
`GH_PROMPT_DISABLED=1`，不显式传递 `GH_TOKEN`、`GITHUB_TOKEN` 或任何
provider token。

### 状态解析

`statusCheckRollup` 同时兼容：

- `CheckRun`：`name`、`status`、`conclusion`
- `StatusContext`：`context`、`state`

检查名称去除 HTML 标签和控制字符后截断到 120 字符；`status` / `conclusion`
只保存白名单枚举值。失败项最多保存 40 条，计数仍覆盖全部检查。

分类规则：

- `failing`：`FAILURE`、`ERROR`、`TIMED_OUT`、`ACTION_REQUIRED`、
  `STARTUP_FAILURE`、`PAGE_ERROR`、`CANCELLED`
- `pending`：状态为 `IN_PROGRESS`、`QUEUED`、`PENDING`、`WAITING`、
  `REQUESTED`、`EXPECTED`，或 `COMPLETED` 但无结论，或未知结论
- `skipped`：`SKIPPED`、`NEUTRAL`
- `passing`：`SUCCESS`
- 未知形状保守归入 `pending`，不误判为通过

`state`、`mergeable`、`mergeStateStatus`、`reviewDecision` 使用白名单字符串；
未知值保存为 `UNKNOWN`（`reviewDecision` 可为空字符串/`UNKNOWN`）。
`commentsCount` 与 `reviewsCount` 只取数组长度，评论/审阅正文不会被保存。

## 动作判定、指纹与去重

可执行动作集合：

- `failing`：`checks.failing > 0`
- `conflict`：`mergeable == "CONFLICTING"` 或 `mergeStateStatus` 为
  `DIRTY` / `CONFLICTING`
- `changes_requested`：`reviewDecision == "CHANGES_REQUESTED"`
- `new_comments`：非首次轮询且 `commentsCount > commentsSeen`，差值为新增评论数

动作摘要指纹为以下内容的 canonical JSON 的 SHA-256 前 16 位 hex：

```text
failing              排序后的失败检查名称
failingCount         失败检查总数
conflict             布尔值
changesRequested     布尔值
commentsSeen         当前/候选评论水位
```

`commentsSeen` 纳入指纹使“持续失败 + 新增评论”不会在下一次轮询时来回震荡：
新增评论会改变水位并触发一次，之后水位保持不变，同一状态判为 duplicate。
当没有可执行动作时，`lastActionFingerprint` 重置为空字符串，使将来复发可以再次
触发。

判定顺序：

1. 无可执行动作：`no_action`，重置 `lastActionFingerprint`。
2. watch 被暂停：`watch_paused`，不投递、不更新 `lastActionFingerprint`。
3. 检查 run 状态：
   - 不存在：`run_missing`
   - 已 removed/archived：`run_removed`
   - 不是 coordinator mode：`run_not_coordinator`
   - paused/done 或 `auto` 不是 true：`run_paused`

   这些状态均不投递、不更新 `lastActionFingerprint`，恢复后可重新触发；
   `lastActionInfo` 记录阻塞原因。
4. 指纹等于 `lastActionFingerprint`：`duplicate`，不投递。
5. 满足条件后，通过
   `ORCHESTRATION.enqueue_message(run_id, ...)` 投递：

```json
{
  "target": "coordinator",
  "mode": "queue",
  "priority": "high",
  "text": "...",
  "createdBy": "pr-watch",
  "source": "pr-watch",
  "requestId": "prwatch:<watchId>:<16位hash>"
}
```

`enqueue_message` 会同时写入 coordinator event；入队成功后 bridge 调用
`_spawn_coordinator_thread(run_id)` 唤醒协调者。若协调者正在运行，事件留在
持久队列中；若 run 暂时不可用则不投递。

### 幂等键说明

`requestId` 格式固定为 `prwatch:<watchId>:<16位hash>`。其中 16 位 hash 由
**动作指纹 + 当前 `polls` 序号**派生：

- 进程在入队后、保存 watch 状态前崩溃时，`polls` 尚未落盘，重试会生成同一个
  `requestId`，由 `enqueue_message` 重放保护阻止重复消息。
- 状态恢复后再出现相同故障时，`lastActionFingerprint` 已被重置，且新的
  `polls` 序号会产生新的 `requestId`，从而真正投递第二条提醒。

同一动作指纹在未恢复期间始终相同，直接返回 `duplicate`，即使有人故意重复调用
也不会重复写队列。

### 消息模板

消息只包含 PR 元数据和动作摘要，不包含评论正文、检查日志或密钥：

```text
PR 看护提醒：
PR：<prUrl>
分支：<branch>（若有）
需要处理：失败检查（N）：名称1、名称2；合并冲突；审阅要求修改；新增评论 N 条。
请不要自动合并 PR；请通过任务派 Worker 修复并 push 更新 PR，处理后简短汇报。
```

失败检查名称最多展示 12 个，超出时附带总数；消息总长度不超过 4000 字符。

## 后台自动轮询

bridge 启动时创建一个 daemon 线程，线程名为 `ao-pr-watch-autopoll`。每轮只选取
`enabled=true` 且 `nextCheckAt` 已到期的 watch 执行 `run_check`，随后根据策略
计算下一次唤醒时间；新建/恢复 watch 与 Webhook 请求会立即唤醒该线程。没有
watch 时不执行 `gh`，只等待停止事件或新的唤醒。

环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `AO_PR_WATCH_AUTOPOLL` | 开启 | 值为 `0`、`false` 或 `off`（忽略大小写）时不启动线程 |
| `AO_PR_WATCH_INTERVAL` | `120` 秒 | 轮询间隔，限制在 `1..3600` 秒 |
| `AO_PR_WATCH_RECHECK_INTERVAL` | 回退到 `AO_PR_WATCH_INTERVAL` | 新 watch 的默认 `periodicSeconds` |
| `AO_PR_WATCH_FAILURE_IMMEDIATE` | `true` | 失败 Webhook 是否立即复检 |
| `AO_PR_WATCH_RECOVERY_RESET` | `true` | 恢复后是否重置退避/动作恢复状态 |
| `AO_PR_WATCH_BACKOFF_SECONDS` | `5` | 退避基数（秒） |
| `AO_PR_WATCH_BACKOFF_MULTIPLIER` | `2` | 退避倍数（1..10） |
| `AO_PR_WATCH_MAX_BACKOFF_SECONDS` | `300` | 最大退避（秒） |
| `AO_PR_WATCH_WEBHOOK_SECRET` | 空 | 全局 Webhook HMAC/token secret；优先于本地 secret 文件 |
| `AO_GH_BIN` | `gh` | 可选 gh 路径或命令名，仅测试/高级部署使用 |

bridge 退出时在 `main` 的 `finally` 中设置 stop event、唤醒 autopoll 与
Webhook worker，并短暂 `join`，避免正常终止时残留线程。`gh` 报错和后台异常只
记录脱敏后的错误摘要，不会让 bridge 崩溃。手动 `check` 不使用 `nextCheckAt`
做跳过判断，也不受 `AO_PR_WATCH_AUTOPOLL=0` 影响；Webhook 仍会在 autopoll 关闭
时按需启动一次性检查 worker。

## 安全与边界

- **鉴权**：所有 `/pr-watches` 管理端 GET/POST/DELETE（含 policy 与
  webhook-secret 配置）都必须通过现有浏览器会话校验；未授权统一 401。只有
  `/pr-watches/webhook` 与 `/pr-watches/webhook/<watchId>` 接收端使用
  HMAC-SHA256 或 token 校验。
- **不调用真实 GitHub 测试**：测试全部使用临时 `BRIDGE_STATE_DIR`、临时仓库、
  随机端口、空 providers 和假 `gh` 脚本，不访问真实网络，不读写真实
  `~/.agent-office`。
- **不自动合并或推送**：本模块不执行 `git push`、不调用合并 API，也不修改
  代码；它只投递提醒，由协调者按现有权限与审批流程派 Worker 处理。
- **不解析内容**：刻意不保存评论正文、审阅正文、检查日志正文或 `gh` 原始
  stdout；只保存计数、枚举状态和检查名称。
- **Webhook 最小化**：请求体上限 256 KiB；仅保留事件名、动作、信号和计数；
  payload、`zen`、评论正文、检查输出与 token 不写入状态文件、错误或日志。
- **secret 存储**：全局 secret 只来自环境变量或 `0600` 文件；每 watch secret
  保存在独立 `0600` 原子写文件；公开响应仅暴露“是否配置”和鉴权方式。
- **脱敏**：错误文本递归/模式脱敏（URL 凭据、Bearer、常见 token 前缀、
  `token=...` 等），并截断到 300 字符；bridge 响应仍通过既有
  `_redact_secrets` 做兜底。
- **并发与重复操作**：同一 watch 的检查串行；状态写入原子且 0600；队列消息
  带幂等 `requestId`；重复检查、并发检查和自动轮询不会重复投递同一动作。
- **范围限制**：仅支持 GitHub CLI `gh` 可访问的 GitHub / 企业 GitHub PR URL；
  Webhook 认证后仍通过 `gh pr view` 获取权威状态，只提醒协调者，不直接修代码。

## 已知限制

- 需要本机已安装并登录 `gh`。未登录、无权限或网络失败时会如实返回
  `gh_failed` / `gh_missing` 等错误，不会伪造 PR 状态。
- 单次 `gh pr view` 超时为 30 秒，超时会杀掉子进程并记录 `gh_timeout`；测试用
  短超时覆盖同一逻辑，不会等待真实 30 秒。
- Webhook 触发检查仍依赖本机已登录的 `gh`；离线或未认证时只记录脱敏错误，不会
  根据 payload 猜测最终 PR 状态。
- Webhook 入口仍受 bridge 的 Host/Origin 与部署入口约束；跨公网必须经既有本地
  隧道/远程入口转发并配置 secret，本模块不提供 TLS 终止或公网监听。
- 评论正文语义分析、检查日志正文解析与自动修复/合并不在本模块范围内。
- 状态文件按单 bridge 进程的 `RLock` 保护，跨进程依赖 bridge 的单实例
  `state.lock`；不要把同一状态目录同时交给多个 bridge 实例。
- 只投递提醒，不验证 Worker 是否实际修复；后续状态由下一次轮询继续上报。

## 测试

```bash
python3 -m unittest tests.test_pr_watch -v
python3 -m unittest tests.test_pr_watch_webhook -v
```

测试覆盖：全部端点鉴权与 CORS、run/codeRun/URL 校验、CRUD 与重复创建、健康/
失败/冲突/要求修改/新增评论、评论正文与假密钥不落盘、协调者真实唤醒、恢复后
同指纹再触发、暂停 watch 与 paused/removed/非 coordinator run、`gh` 非零与非法
JSON 脱敏、`gh_missing`、30 秒超时逻辑的短超时验证、并发 HTTP check 去重、
后台 autopoll 与关闭清理；Webhook 测试额外覆盖 HMAC/令牌、ping、超大请求体、
per-watch secret `0600` 存储、`pull_request` / `check_run` / `issue_comment` /
`pull_request_review` 映射、去重与恢复重置、payload/评论正文不落盘，以及伪时钟
下的周期复检、恢复和指数退避。
