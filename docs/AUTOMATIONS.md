# 本机自动化（Automations / Webhooks，S6-2）

`automations.py` 提供仅依赖 Python 3.9 标准库的本机自动化层：把一个**触发器**绑定到一个**安全动作**，并记录有界的执行审计。

## 模型

```text
automation = {
  id: "auto-...",
  name, description, enabled,
  trigger: { type: "interval", everySeconds: 1..604800 }
         | { type: "webhook" },   # 每个自动化独立 token
  action:  { type: "start_workflow", workflowId, payload? }
         | { type: "create_run", workspaceId, baseBranch?, objective? }
}
```

- `start_workflow`：调用 Durable Workflows 启动工作流；触发 payload 会合并到 `action.payload`（同名键覆盖），并透传 `Idempotency-Key` 作为工作流启动幂等键。
- `create_run`：创建 **board 模式** Orchestration Run（不自动派发、不自动 push/merge）；`objective` 支持 `{{field}}` 顶层 payload 标量占位符替换，上限 4000 字符。
- 定义、Webhook token、幂等缓存与执行审计保存在 `$BRIDGE_STATE_DIR/automations.json`（原子写、权限 `0600`、线程锁；文件损坏时备份为 `.corrupt-*` 并重置）。

## 触发器

- **interval**：后台线程按秒检查 `lastTriggeredAt + everySeconds`；同一秒不会重复触发；重启后按持久化时间继续。
- **webhook**：`POST /automations/webhook/<token>`（无需浏览器会话，token 即凭据）。请求体必须是 ≤64KB 的 JSON；支持 `Idempotency-Key` 请求头或请求体 `requestId`/`idempotencyKey`：同一自动化 + 同一个 key 重放返回首次结果（`existing: true`，HTTP 200），不会重复执行。错误 token 返回 404；禁用返回 409。
- **manual**：`POST /automations/<id>/run-now`（浏览器会话）。

## 浏览器 API（需浏览器会话）

```text
GET    /automations
POST   /automations                     { name, description?, enabled?, trigger, action }
GET    /automations/<id>
PATCH  /automations/<id>                { name?, description?, enabled?, trigger?, action? }
DELETE /automations/<id>
POST   /automations/<id>/run-now
POST   /automations/<id>/rotate-webhook   -> { automation, webhookUrl }
GET    /automations/runs?automationId=&limit=
```

- 创建 webhook 自动化或轮换 token 的响应会返回一次 `webhookUrl`（`/automations/webhook/<token>`）；列表/详情只显示 `webhookConfigured: true`，不返回 token；日志中的 webhook token 会被替换为 `[redacted]`。
- 审计记录保留最近 200 条（`status: ok|failed`、动作结果摘要或脱敏截断后的错误）；动作失败不会使触发器崩溃。
- 所有响应与错误统一递归脱敏；payload 不写入日志。

## 安全边界与已知限制

- 动作只允许 `start_workflow` 与 `create_run`（服务端构造安全请求体），不接受任意 shell 命令或 `agentCmd` 注入。
- `create_run` 仅创建 board Run，不自动建任务/派发 Worker。
- 工作台内管理面板已提供：Header「更多操作 → 生态中心…」的「自动化」分区（见 `docs/ECOSYSTEM.md`）。
- 尚未接入：PR 看护/检查失败事件作为自动化触发器、Slack/Linear/GitHub Bot 连接器、Markdown 记忆（SOUL/MEMORY）注入。
- 并发与执行是单 bridge 进程内同步调用，不是跨主机分布式队列；webhook 重复投递无 key 时会重复执行。

## 测试

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_s6_automations -v
```
