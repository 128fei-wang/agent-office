# Agent Session（主会话）API 契约（v1，P0）

所有接口仅接受浏览器会话（`X-Agent-Office-Session` + `Origin`，由 `web/src/api/client.ts` 的 `request()` 自动携带；主线程处理鉴权），返回 JSON；错误 `{error, code}` + 4xx/5xx。

## 接口

| 方法 | 路径 | Body / Query | 响应 |
|---|---|---|---|
| GET | `/agent-sessions?workspaceId=` | — | `{ok, sessions: AgentSessionSummary[]}`（按 `updatedAt` 降序；stopped/exited 仍列出以便查看历史） |
| GET | `/agent-sessions/agents?refresh=1` | — | `{ok, agents: AgentRuntimeInfo[], defaultAgentKind}`（本机 Claude Code / Codex CLI 就绪状态；每项含 `state`、`login`、`install` 与中文原因，见下） |
| POST | `/agent-sessions` | `CreateAgentSessionInput` | 201 `{ok, session: AgentSessionSummary}` |
| GET | `/agent-sessions/<id>` | — | `{ok, session}` |
| GET | `/agent-sessions/<id>/events?since=<seq>` | — | `{ok, session, events: AgentEvent[], nextSeq, hasMore?}`：返回 `seq > since` 的事件；`nextSeq` 为最新事件 seq（无事件时为 0 或 `since`） |
| POST | `/agent-sessions/<id>/messages` | `{text, mode?: 'queue'|'immediate'|'interrupt', requestId?}` | `{ok, accepted, session, event?}`：空闲时立即发给 Agent；运行中排队（`mode: 'interrupt'` 会请求打断当前回合后发送）；空闲排队消息在回合结束后自动继续发送 |
| POST | `/agent-sessions/<id>/permissions/<requestId>` | `{decision: 'allow'|'allow_always'|'deny', reason?, scope?: 'once'|'session'|'project'|'user'}` | `{ok, session}`；非法 scope 400 `bad_scope`，scope 不在 `allowedScopes` 内 400 `scope_not_allowed` |
| POST | `/agent-sessions/<id>/interrupt` | `{}` | `{ok, session}` |
| POST | `/agent-sessions/<id>/stop` | `{}` | `{ok, session}`（终止会话进程，status=`stopped`） |
| POST | `/agent-sessions/<id>/resume` | `{}` | `{ok, session}`（owner 存活则尝试重启 Agent 进程并 `resume` 同一个 `agentSessionId`；owner 已退出则重新拉起） |
| GET | `/agent-sessions/<id>/diff` | — | `{ok, diff: AgentSessionDiff}`（工作区当前 `git status` / `git diff`；非 git 目录返回空 diff 不报错） |
| GET | `/agent-sessions/<id>/checkpoints` | — | `{ok, checkpoints: AgentCheckpoint[]}`（按 `seq` 倒序，最新在前；不返回内部 snapshot 哈希） |
| POST | `/agent-sessions/<id>/rollback` | `{checkpointId?, confirm: true}` | `{ok, session, restored: {tracked, removed[], checkpointId}}`：恢复已跟踪文件到检查点状态并移除检查点后新建的未跟踪文件；`confirm` 必须为 `true`，否则 400 `confirmation_required`；无检查点 404；非 Git 400 `not_git` |
| POST | `/agent-sessions/<id>/commit` | `{message}` | `{ok, session, commit: {hash, shortHash, subject, files[]}}`：提交当前工作区全部未提交改动；空说明/超 200 字 400 `invalid_commit_message`；无改动 409 `no_changes`；检测到 `.env`/`providers.json`/`*.pem`/`*.key` 等疑似密钥文件 400 `protected_files` 并拒绝 |
| GET | `/providers`（已有） | — | `{providers: ProviderInfo[]}`（Provider 列表，密钥不回显） |
| POST | `/providers/<id>/configure`（已有） | `{apiKey?, baseUrl?, model?, useEnvironment?, clearKey?, confirmBaseUrlChange?}` | 测试并保存 Provider 配置到 0600 `providers.json`，密钥不回显 |
| POST | `/providers/<id>/test`（已有） | `{}` 或草稿 `{apiKey?, baseUrl?, model?, clearKey?, useEnvironment?, confirmBaseUrlChange?, prompt?}` | 无草稿字段时测试已保存配置；带草稿字段时测试未保存输入，返回 `{ok, provider, model, text, tokensIn, tokensOut, durationMs, draft: true, saved: false}`，不落盘。草稿切换 Base URL host 且未确认返回 409 `base_url_change_confirmation_required`（只含 host）；未配置密钥 409 `provider_not_configured`；调用失败 400 `provider_test_failed` |
| GET | `/agent-sessions/permissions/rules?sessionId=&workspaceId=` | — | `{ok, rules: PermissionRule[]}`（未撤销的持久自动放行规则） |
| POST | `/agent-sessions/permissions/rules/<ruleId>/revoke` | `{}` | `{ok, rule}`；未知或已撤销 404 `rule_not_found` |
| GET | `/agent-sessions/<id>/audit?limit=50&cursor=<seq>` | — | `{ok, entries, nextCursor, chain: {ok, count, brokenAt}, chainValid, brokenAt}`（按 `seq` 倒序分页，`cursor` 为上一页最后 `seq`） |

主会话创建（`POST /agent-sessions`）可选 `providerId`：仅接受能映射到所选 Agent 的 Provider（`anthropic`→`claude`、`openai`→`codex`），且必须已配置（否则 400 `provider_not_configured`）；配置的 API Key/Base URL 只通过子进程环境变量注入，不写入 `session.json` 或事件日志；`model` 留空时默认采用 Provider 配置的模型。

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
| `permission_request` | `requestId`, `toolName`, `input`, `description?`, `suggestions?`, `toolKey?`, `resourceLabel?`, `risk?` (`low`/`medium`/`high`), `allowedScopes?` | 等待用户审批（会话同时进入 `waiting_permission`）；旧事件可能缺风险字段，前端需兼容 |
| `permission_resolved` | `requestId`, `decision`, `scope?`, `ruleId?`, `toolKey?`, `risk?`, `resourceLabel?`, `auto?` | 审批已处理（`allow`/`allow_always`/`deny`）；`auto: true` 为持久规则或会话内自动放行 |
| `turn_complete` | `subtype?`, `isError?`, `resultText?`, `durationMs?`, `costUsd?` | 一轮结束 |
| `error` | `message`, `code?` | 可读错误（启动失败/进程异常等），UI 显示并允许重试/恢复 |
| `exited` | `code?`, `signal?` | Agent 进程退出（非 `stopped` 时用户可点「恢复会话」） |
| `checkpoint` | `checkpointId`, `snapshot`, `untracked[]`, `hasChanges`, `summary` | 回合开始前的 Git 检查点（内部事件，`snapshot` 不返回给浏览器；供检查点/回滚接口使用） |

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

## v1.87 会话管理与工作绑定契约

- `GET /agent-sessions?workspaceId=&includeArchived=1&query=`：默认不返回已归档；`query` 对标题/工作区名/Agent 名做大小写不敏感匹配；先过滤再刷新 owner。
- `POST /agent-sessions/<id>/rename` `{title}`：1..120 字符，去首尾空白；同名幂等；空/超长返回 400 `invalid_title`。
- `POST /agent-sessions/<id>/archive` `{}`：`starting/running/waiting_permission` 返回 409 `session_active`；已归档幂等；写入 `archivedAt` 并更新 `updatedAt`。
- `POST /agent-sessions/<id>/unarchive` `{}`：清空 `archivedAt`；未归档幂等。
- `GET /agent-sessions/<id>/work?limit=60`：`limit` 夹在 20..200；返回 `{ ok, sessionId, runs: [{id, objective, status, taskCount, activeCount, reviewCount, updatedAt}], activity: [{id, kind, runId, taskId, dispatchId, label, detail, status, at}], summary: {activeRuns, activeWorkers, waitingGates, failedWorkers} }`；活动 detail 截断 500 字符，不返回 token/diff/原始密钥；编排不可用返回 503 `orchestration_unavailable`。
- 事件游标：`GET /agent-sessions/<id>/events?since=` 返回 `{events, nextSeq, latestSeq, hasMore}`；`nextSeq` 是本页最后事件序号（无事件时回退为 `since`），`latestSeq` 是全局最新序号，仅用于展示；前端必须按 `nextSeq` 继续补页。
- Run 绑定：`POST /orchestration/runs` 可传 `mainSessionId`（`[A-Za-z0-9._:-]{1,120}`），`public_run` 返回该字段；`OrchestrationStore.session_work(session_id, limit)` 只读聚合该主会话绑定的 Run/Task/Worker 工具/Gate 活动。

## v1.88 就绪/权限/审计契约

- `GET /agent-sessions/agents` 每项增加 `state: 'ready'|'not_installed'|'needs_login'|'version_unusable'|'permission_denied'|'unknown'`、`login: {supported, commandLabel, command}`、`install: {kind, command, sourceUrl} | null`；`state === 'ready'` 时 `available` 为 `true`；`unknown`（探针无法判定）保留二进制可用；已通过环境变量或 Provider 配置密钥的 Agent 直接为 `ready` 且不执行登录探针（15s 缓存，`refresh=1` 强制刷新）。命令只展示/复制，不自动执行。
- 权限分类：`agent_permissions.classify_request(tool_name, tool_input, workspace_path)` 返回 `{toolKey, resourceKey, resourceLabel, risk, allowedScopes}`。规则：low（只读/搜索类）允许 `once/session/project/user`；medium（Edit/Write 等写操作）允许 `once/session/project`；high（工作区外或敏感路径、危险 Bash）仅 `once`。
- 作用域：`once` 仅本次；`session` 当前会话；`project` 当前工作区；`user` 全局。`decision: 'allow_always'` 未带 `scope` 时旧行为为会话内放行；带 `scope` 且合法时创建持久规则（`scope: 'once'` 不创建规则）。**Bash 规则（工具级）**：对 `Bash` 选择 `session`/`project` 的 `allow_always` 时，规则 `resourceKey` 写为 `Bash:*`（`agent_permissions.tool_scope_resource_key`），同作用域内后续低/中风险 Bash 请求自动放行；`match_rule(..., risk=请求风险)` 仅在请求风险不高于规则风险时命中通配规则，高风险请求始终回到审批卡。精确资源规则优先于工具级规则；其他工具与 `user` 作用域仍为精确匹配。规则文件 `<state>/agent-permissions.json`（0600），审计为追加式哈希链（`prevHash`/`hash`），事件：`requested`、`resolved`、`rule_created`、`rule_revoked`。`auto_allow` 也会写 `resolved` 审计。
- Provider 密钥不写入 `owner-spec.json`/`session.json`/事件；仅 `_spawn_owner` 时注入子进程 env。`POST /providers/<id>/configure` 同样对 Base URL host 变更要求 `confirmBaseUrlChange: true`（409 `base_url_change_confirmation_required`）。

## v1.89 主会话 Worker 契约

- `GET /agent-sessions/<id>/workers`：`{ok, sessionId, runs: [{id, objective, status, taskCount, workers, updatedAt, createdAt}], workers: AgentSessionWorkerSummary[], gates: AgentSessionWorkerGate[], summary: {total, active, waiting, review, failed, done}}`。仅聚合 `mainSessionId == <id>` 且未移除的 Run；每个 Task 取最新 Dispatch（无 Dispatch 时 `status: "pending"`、`dispatchId: ""`）；`workers` 排序：等待你（open gate）→ 待验收 → 失败 → 运行中/待派发 → 已完成 → 其他，同组按创建时间倒序；`changedFiles` 从 diff 解析（≤20），`toolCalls` 最近 5 条，`outputTail` ≤2000 字符。
- `GET /agent-sessions/<id>/workers/<dispatchId>`：`{ok, worker, detail: {dispatch, codeRun, outputTail, resource, helpers, liveness, observation, files}, events, cursor, nextCursor, total, liveness, observation}`；`detail.dispatch` 含 diff/tests；`detail.outputTail` ≤8000；不属于当前会话已绑定 Run 的 dispatch 返回 404 `worker_not_found`。
- `GET /agent-sessions/<id>/workers/<dispatchId>/events?cursor=<n>&limit=<1..100>`：`{ok, dispatchId, runId, taskId, events, cursor, nextCursor, total, liveness, observation}`；`cursor` 为本页之后的下一位置，`nextCursor` 在无更多时为 `null`；单个事件字段字符串裁剪到 8000 字符、嵌套深度 6、列表 ≤50 项。
- `POST /agent-sessions/<id>/workers`：`{title, spec, agentKind?, model?, effort?, permissionMode?, baseBranch?, concurrency?}` → 201 `{ok, sessionId, run: {id, objective, status, mainSessionId, workspaceId, createdAt}, task: {id, title, status}, dispatch, codeRun}`。校验：标题 1..120、说明 1..8000、权限模式 `supervised|auto-edits|auto|full`、Agent 必须本机可用（`not_installed`/`version_unusable`/`permission_denied` → 400 `agent_unavailable`，`needs_login` 且无 Provider 密钥 → 400 `agent_needs_login`）、归档会话 409 `session_archived`、缺工作区 400 `workspace_required`、并发满 409 `concurrency_limit`、启动失败 502 `worker_start_failed`。Run 默认带 `source: "main-session"`、`mainSessionId`、`agentName`、`agentCmd`、`permissionMode`，Provider 就绪时映射 `claude→anthropic`/`codex→openai` 注入 Provider 渠道。
- `GET /agent-sessions/agents` 响应条目增加 `command`（可执行命令模板，供派工选择/提示；非本机路径泄露以外的敏感信息）。
- Worker 动作沿用现有接口：`POST /orchestration/runs/<runId>/messages`（`{target: dispatchId, text, mode: 'interrupt'|'immediate'}` 追问/打断）、`POST /orchestration/gates/<gateId>/resolve`、`POST /orchestration/dispatches/<dispatchId>/stop|retry|release`、`POST /orchestration/tasks/<taskId>/accept`。

## v1.90 主会话文件、命令与终端契约

- `GET /agent-sessions/<id>/files?path=&depth=`：`{ok, sessionId, path, entries: [{path, name, kind: 'dir'|'file', size?}], truncated, limit}`；目录优先、名称大小写不敏感排序；`depth` 1..3（默认 1，前端懒加载）；跳过 `.git`、`node_modules`、`dist`、`build`、`__pycache__`、`.venv`、`.next`、`.pnpm-store`、`.ssh` 等，过滤指向工作区外的符号链接；单次最多 400 条并标记 `truncated`。
- `GET /agent-sessions/<id>/file?path=`：`{ok, sessionId, file: {path, content, size, hash, language}}`；错误：400 `bad_path`/`is_directory`/`workspace_required`，403 `protected_file`（`.env*`、`providers.json`、`credentials.json`、`*.pem/*.key/*.p12/*.pfx/*.keystore/*.jks`、`.ssh`、`.git`），404 `not_found`/`workspace_missing`，413 `too_large`（>512KB），415 `binary_file`（含 NUL 或非 UTF-8）。
- `POST /agent-sessions/<id>/file`：`{path, content, expectedHash?}` → `{ok, sessionId, file: {path, size, hash}}`；`expectedHash` 非空时校验当前文件哈希，不一致 409 `file_changed`；归档会话 409 `session_archived`；敏感文件 403 `protected_file`；父目录不存在 400 `missing_parent`；>512KB 413 `too_large`；临时文件 + fsync + `os.replace` 原子写入。
- `GET /agent-sessions/<id>/commands`：`{ok, sessionId, source: 'orca.yaml'|'none', configFile: 'orca.yaml', commands: [{id: 'test'|'run', label, command}], errors, errorMessage, unknownKeys, setupCommand}`；仅暴露已解析的 `testCommand`/`runCommand`，不自动执行；`orca.yaml` 无效时 `commands: []` 且 `errorMessage` 以「orca.yaml 配置无效」开头。
- `POST /agent-sessions/<id>/terminal`：`{op: 'start'|'list'|'attach'|'read'|'input'|'resize'|'stop', terminalId?, cols?, rows?, cursor?, wait?, data?, graceSeconds?}`；响应与 `/code/runs/<id>/terminal` 同形（`start`: `{ok, terminal, terminals}`；`list`: `{ok, terminals}`；`attach`: `{ok, terminal, terminals}`；`read`: `{ok, terminal: {cursor, data(base64), reset, alive, exitCode, ...}}`；`input`: `{ok}`；`resize`: `{ok, cols, rows}`；`stop`: `{ok, alive, stopped, terminals, ...}`）。`cwd` 固定为会话工作区，terminal run key 为 `<sessionId>`；归档会话仅允许 `list`/`read`/`attach`，其它 409 `session_archived`；不支持 PTY 时 501 `terminal_unsupported`；未知 op 400 `bad_op`。
- `GET /agent-sessions/<id>/diff`：`diff.files[]` 每项新增 `patch` 与 `patchTruncated`；已跟踪文件取 `git diff -- <path>`（空时回退 `--cached`），未跟踪文件生成新建伪 diff（二进制只给提示），单文件截断 60000 字符。
