# PR 看护后端（PR Watch）

## 目的

PR 看护用于跟踪已经创建的 GitHub Pull Request。后台线程或手动检查通过
`gh pr view` 读取 PR 状态；当出现以下需要修复的情况时，向对应 Orchestration
Run 的协调者投递一条去重后的高优先级队列消息，并唤醒协调者派 Worker 修复：

- 失败检查（`statusCheckRollup` 中存在失败项）
- 合并冲突（`mergeable=CONFLICTING` 或 `mergeStateStatus` 为 `DIRTY` / `CONFLICTING`）
- 审阅要求修改（`reviewDecision=CHANGES_REQUESTED`）
- 新增评论（评论数量比已观察数量增加）

PR 看护只提醒协调者，不直接修改代码，不自动 `push`，不自动 `merge`，也不解析
评论正文或保存检查日志。UI 由前端单独接入，本模块只提供后端 API 与状态。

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
      "history": []
    }
  ]
}
```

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

所有 `/pr-watches` 端点都要求浏览器会话（`X-Agent-Office-Session` 或
`session` 查询参数），与 bridge 现有浏览器鉴权一致。未授权返回：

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
  "codeRunId": "cr-..."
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

bridge 启动时创建一个 daemon 线程，线程名为 `ao-pr-watch-autopoll`。每轮读取
所有 `enabled=true` 的 watch，逐个调用 `run_check`。没有 watch 时只等待停止
事件，不执行 `gh`。

环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `AO_PR_WATCH_AUTOPOLL` | 开启 | 值为 `0`、`false` 或 `off`（忽略大小写）时不启动线程 |
| `AO_PR_WATCH_INTERVAL` | `120` 秒 | 轮询间隔，限制在 `1..3600` 秒 |
| `AO_GH_BIN` | `gh` | 可选 gh 路径或命令名，仅测试/高级部署使用 |

bridge 退出时在 `main` 的 `finally` 中设置 stop event 并短暂 `join` 线程，避免
正常终止时残留线程。`gh` 报错和自动轮询异常只记录脱敏后的错误摘要，不会让
bridge 崩溃。

## 安全与边界

- **鉴权**：所有 `/pr-watches` GET/POST/DELETE 端点都必须通过现有浏览器会话
  校验；未授权统一 401。
- **不调用真实 GitHub 测试**：测试全部使用临时 `BRIDGE_STATE_DIR`、临时仓库、
  随机端口、空 providers 和假 `gh` 脚本，不访问真实网络，不读写真实
  `~/.agent-office`。
- **不自动合并或推送**：本模块不执行 `git push`、不调用合并 API，也不修改
  代码；它只投递提醒，由协调者按现有权限与审批流程派 Worker 处理。
- **不解析内容**：刻意不保存评论正文、审阅正文、检查日志正文或 `gh` 原始
  stdout；只保存计数、枚举状态和检查名称。
- **脱敏**：错误文本递归/模式脱敏（URL 凭据、Bearer、常见 token 前缀、
  `token=...` 等），并截断到 300 字符；bridge 响应仍通过既有
  `_redact_secrets` 做兜底。
- **并发与重复操作**：同一 watch 的检查串行；状态写入原子且 0600；队列消息
  带幂等 `requestId`；重复检查、并发检查和自动轮询不会重复投递同一动作。
- **范围限制**：仅支持 GitHub CLI `gh` 可访问的 GitHub / 企业 GitHub PR URL；
  不提供 webhook，只做轮询；只提醒协调者，不直接修代码。

## 已知限制

- 需要本机已安装并登录 `gh`。未登录、无权限或网络失败时会如实返回
  `gh_failed` / `gh_missing` 等错误，不会伪造 PR 状态。
- 单次 `gh pr view` 超时为 30 秒，超时会杀掉子进程并记录 `gh_timeout`；测试用
  短超时覆盖同一逻辑，不会等待真实 30 秒。
- 只适合轮询；GitHub webhook、实时推送、评论正文语义分析不在本模块范围内。
- 状态文件按单 bridge 进程的 `RLock` 保护，跨进程依赖 bridge 的单实例
  `state.lock`；不要把同一状态目录同时交给多个 bridge 实例。
- 只投递提醒，不验证 Worker 是否实际修复；后续状态由下一次轮询继续上报。

## 测试

```bash
python3 -m unittest tests.test_pr_watch -v
```

测试覆盖：全部端点鉴权与 CORS、run/codeRun/URL 校验、CRUD 与重复创建、健康/
失败/冲突/要求修改/新增评论、评论正文与假密钥不落盘、协调者真实唤醒、恢复后
同指纹再触发、暂停 watch 与 paused/removed/非 coordinator run、`gh` 非零与非法
JSON 脱敏、`gh_missing`、30 秒超时逻辑的短超时验证、并发 HTTP check 去重、
后台 autopoll 与关闭清理。
