# 结构化 Agent 会话适配（Coordinator Resume）

## 1. 目标与范围

本模块让同一个 Coordinator 在连续轮次中复用 Agent 自身的持久会话，减少每轮重新注入完整对话历史的上下文与 token 成本。

实现分为两层，必须区分：

- **session_host 会话**：`coordinatorSessionId` 表示 `session_host.py` 为某一轮协调者进程创建的宿主会话，用于日志跟随、超时、停止证明与 bridge 重启后的 warm reattach。
- **Agent 会话**：`coordinatorAgentSessionId` 表示 Claude Code / Codex 等 Agent CLI 自身持久化的对话 session id，用于后续轮次恢复同一段对话。

当前接入范围：

- **Claude Coordinator：已启用并验证**。内置 `coordinatorCommand` 不再携带 `--no-session-persistence`，每轮读取 `--output-format stream-json --verbose` 输出，捕获 session id，并在 provider/model/effort 一致时 resume。
- **Claude Worker：未启用**。worker 的内置 `command` 保留 `--no-session-persistence`，避免 worker 持久会话堆积。
- **Codex Coordinator：已启用并完成最小真实 CLI 验证**。内置 `coordinatorCommand` 使用 `--json` 输出 JSONL，捕获 `thread.started` 的 `thread_id`，并在 provider/model/effort 一致时以 `codex exec ... resume <id> ...` 恢复。见第 3 节。
- **其他 Agent / 自定义命令：不尝试 resume**，命令文本不被改写，也不会崩溃。

## 2. Claude 适配协议

### 2.1 真实 CLI 参数

本机 `claude --help`（只读检查）确认支持：

- `-p, --print`
- `-r, --resume [value]`
- `--output-format stream-json`
- `--verbose`
- `--no-session-persistence`（仅 print 模式生效）

内置 Coordinator 命令模板保持原有受限工具集合：

```sh
claude -p "$AGENT_OFFICE_PROMPT" \
  --restricted --tools "Bash" --allowedTools "Bash" \
  --permission-mode acceptEdits --permission-prompts none \
  --output-format stream-json --verbose
```

resume 时由 `agent_sessions.build_resume_command()` 在 `-p "$AGENT_OFFICE_PROMPT"` 之后插入：

```sh
--resume <shlex.quote(session_id)>
```

`"$AGENT_OFFICE_PROMPT"` 保持原样，不做 `shlex.join` 全量重写，因此 shell 环境变量展开与 `local_agents._builtin_agent_kind()` 的内置形态识别都保持有效。

### 2.2 session id 提取

Claude 使用 stream-json 行格式。提取器逐行解析 JSON，忽略非 JSON 噪声、不完整行和超长行，接受以下事件的顶层 `session_id`：

```json
{"type":"system","subtype":"init","session_id":"..."}
{"session_id":"..."}
{"type":"result","session_id":"...","result":"..."}
```

处理规则：

- 只接受字符串类型；
- id 必须匹配 `^[A-Za-z0-9._:-]{4,200}$`，且至少包含一个字母或数字；
- 空串、空白、控制字符、`$`、引号、分号、空白 shell 元字符一律拒绝；
- 给定旧 id 时优先返回第一个与旧 id 不同且合法的新 id；若只有旧 id，则返回旧 id；无合法 id 返回空串；
- 输入最多扫描 4,000,000 字符、50,000 行，单行超过 512,000 字符时跳过，避免超大输出拖垮进程；
- 未知 kind 返回空串，不猜测。

### 2.3 命令改写与注入防护

`build_resume_command(kind, command, session_id)` 仅在以下条件全部满足时返回改写后的命令，否则返回空串让 bridge 走 fresh 会话：

- `kind == "claude"` 且 `resume_supported("claude")` 为真；
- `session_id` 通过严格白名单；
- `command` 是 `local_agents.agent_kind(..., allow_coordinator=True)` 识别出的内置 Claude Coordinator 形态；
- 命令包含 stream-json 输出格式与 `$AGENT_OFFICE_PROMPT`；
- 原命令中不存在 `--resume`、`-r` 或 `--session-id`。

session id 通过正则后仍由 `shlex.quote()` 放入命令，fake CLI 在 argv 中会收到独立的 `--resume` 与 `<id>` 两个参数。已存恶意值（例如 `$(touch ...)`、`; rm`）会在进入命令构造前被拒绝，不触发 shell 执行。

### 2.4 会话失效识别

`session_invalid_error(kind, output)` 使用保守短语集合，大小写不敏感：

- Claude：`No conversation found`、`session not found`、`session does not exist`、`Invalid session`、`conversation not found`、`cannot/could not/unable to/failed to resume ...`、`resume failed`、`--resume failed` 等；
- Codex 对应 `session/thread/conversation not found`、`no rollout found`、`invalid session/thread` 等。

普通任务失败、权限不足、测试失败、超时、用户打断不会命中这些短语。

## 3. Codex 适配协议

### 3.1 真实 CLI 参数与命令形态

本机 `codex-cli 0.177.4` 的帮助检查确认：

- `codex exec --json` 输出 JSONL 事件；
- `codex exec resume --help` 的语法为：

```text
codex exec resume [OPTIONS] [SESSION_ID] [PROMPT]
```

- resume 子命令支持 `--json`、`-m/--model`、`-c/--config`、`--skip-git-repo-check`、`--dangerously-bypass-approvals-and-sandbox` 等选项；
- resume 子命令 **不接受** `--sandbox`；该参数必须放在父级 `codex exec` 与 `resume` 之间，例如 `codex exec --sandbox workspace-write resume ...`。

内置 Codex Coordinator 基础命令为：

```sh
codex exec --json --sandbox workspace-write \
  -c sandbox_workspace_write.network_access=true \
  "$AGENT_OFFICE_PROMPT"
```

模型与 effort 继续由 `local_agents.apply_model_effort()` 注入 `-m/--model` 与 `-c 'model_reasoning_effort="..."'`。resume 时由 `agent_sessions.build_resume_command()` 生成：

```sh
codex exec --sandbox workspace-write resume \
  -c 'model_reasoning_effort="low"' \
  --model gpt-5-codex \
  --json \
  -c sandbox_workspace_write.network_access=true \
  --skip-git-repo-check \
  -- <shlex.quote(session_id)> "$AGENT_OFFICE_PROMPT"
```

上述 `--skip-git-repo-check` 是可选保留项：内置模板默认不增加该参数；若基础命令原本包含它，恢复时会原样保留。

命令改写规则：

- 父级专有选项（`-s/--sandbox`、`-p/--profile`、`-C/--cd`、`--add-dir`、`--color`、`--oss`、`--local-provider`、`--approve-for-me`）保留在 `resume` 之前；
- resume 支持的选项（`--json`、`-m/--model`、`-c/--config`、`--skip-git-repo-check`、`--dangerously-bypass-approvals-and-sandbox`、`--ephemeral` 等）移到 `resume` 之后、`[SESSION_ID] [PROMPT]` 之前；
- `--worktree`、`--last`、`--all` 与显式 resume 冲突或不被该子命令支持，遇到时拒绝改写并退回 fresh；
- 只有 `local_agents.agent_kind(..., allow_coordinator=True)` 识别出的内置 Codex Coordinator 命令才会被改写；自定义命令、未知参数形态以及已含 `resume` 的命令返回空串；
- session id 必须先通过严格白名单，再由 `shlex.quote()` 写入命令；选项与位置参数之间加入 `--`，防止以 `-` 开头的 id 被 CLI 解释为选项；`$AGENT_OFFICE_PROMPT` 继续保留 shell 展开语义。

### 3.2 session id 提取

Codex 使用 JSONL 行格式，主提取来源为真实首行事件：

```json
{"type":"thread.started","thread_id":"<uuid>"}
```

提取器逐行解析 JSON，忽略非 JSON 噪声、不完整行和超长行；为兼容已有记录，也会在 `thread.started` 与普通顶层 JSON 对象中接受 `thread_id`、`session_id`、`conversation_id` 及嵌套 `thread.id`/`thread.thread_id`，但每个候选值都必须通过同一严格白名单：

- 只接受字符串；
- 必须匹配 `^[A-Za-z0-9._:-]{4,200}$`，且至少包含一个字母或数字；
- 空串、空白、控制字符、`$`、引号、分号、shell 元字符、超长值一律拒绝；
- 输入上限沿用 Claude 适配器的 4,000,000 字符、50,000 行、单行 512,000 字符限制；
- 给定旧 id 时优先返回第一个与旧 id 不同且合法的新 id；若只出现旧 id，则返回旧 id；无合法 id 返回空串；
- 多行、截断、非法 id 与合法 id 混合时，忽略坏行并继续扫描合法事件；未知 kind 返回空串。

Claude 提取器与请求参数行为保持不变。

### 3.3 会话失效识别

`session_invalid_error("codex", output)` 使用保守短语集合，大小写不敏感，覆盖：

- `session not found`、`thread not found`、`conversation not found`；
- `no rollout found`（真实 `codex-cli 0.177.4` 恢复不存在的 thread 时输出 `no rollout found for thread id ...`）；
- `no such session`、`invalid session/thread`；
- `cannot/could not/unable to/failed to resume/error resuming session/thread`。

普通任务失败、权限不足、测试失败、超时与用户打断不会命中这些短语。

### 3.4 真实 CLI 最小验证

已使用本机 `codex-cli 0.177.4` 在临时 git 目录与独立临时 `CODEX_HOME` 中调用真实 CLI；认证只通过子进程环境变量传递，未写入仓库或日志，临时目录结束后自动清理。观测结果：

- 首轮 JSONL 首行为 `thread.started`，成功提取合法 `thread_id`；
- 事件类型包含 `thread.started`、`turn.started`、`item.completed`、`turn.completed`；
- 使用生成的结构化恢复命令：

```text
codex exec --sandbox workspace-write resume -c 'model_reasoning_effort="<effort>"' --model <model> --json -c sandbox_workspace_write.network_access=true --skip-git-repo-check -- <session_id> <prompt>
```

- 第二轮返回码为 0，输出的 `thread_id` 与首轮一致；
- 使用一个不存在的合法 UUID 执行恢复命令时，CLI 返回码为 1，并输出包含 `no rollout found` 的错误，现已命中 `session_invalid_error("codex", ...)`。

真实 CLI 证据只记录事件类型、脱敏 session id 与命令结构，不记录模型对话内容。

## 4. Run 持久字段

所有字段由服务端写入，属于非敏感公开元数据，可出现在 `public_run` 中；不包含 prompt、env、token 或原始命令。

| 字段 | 类型 / 上限 | 含义 |
|---|---|---|
| `coordinatorAgentSessionId` | string / 200 | 当前可 resume 的 Agent 会话 id；空串表示无可用会话 |
| `coordinatorAgentSessionKind` | string / 20 | Agent 类型，当前 `claude` 与 `codex` 均会实际启用 resume |
| `coordinatorAgentSessionProviderId` | string / 80 | 捕获该会话时的规范化 provider id（小写） |
| `coordinatorAgentSessionModel` | string / 200 | 捕获时的模型名（去首尾空白） |
| `coordinatorAgentSessionEffort` | string / 20 | 捕获时的 effort（小写） |
| `coordinatorAgentSessionUpdatedAt` | string / 80 | 最近一次元数据捕获/清理时间（UTC ISO） |
| `coordinatorAgentSessionResumed` | boolean | 最近一次启动尝试是否使用 resume；失效回退后最终为 `false` |

这些字段在 `_run_defaults()` 中提供迁移默认值，旧 run 加载时会自动补齐；`create_run` 初始化为空，仅 `set_coordinator` 允许协调者运行路径更新。`public_run` 再次做长度与类型归一化。

## 5. 每轮执行流程

`bridge._run_coordinator_turn` 的流程：

1. 按既有逻辑解析 provider/model/effort，更新 `coordinatorCmd` 与 `coordinatorRuntimeOptions`。
2. 用 `agent_sessions.detect_kind()` 识别当前 Coordinator 命令。
3. 读取 run 上已存的 `coordinatorAgentSession*` 元数据。
4. 满足第 6 节全部条件时，构造恢复命令（Claude 为 `--resume`，Codex 为 `exec ... resume <id> ...`）并持久化 `coordinatorAgentSessionResumed=true`。
5. 通过 `session_host.start_session()` 启动本轮（仍是每轮一个宿主会话，不改变 session_host 核心）。
6. 等待、读取并脱敏日志。若本轮为 resume 且失败并命中会话失效短语，执行第 7 节的单次 fresh 回退。
7. 仅在本轮最终 attempt 结束后调用一次 `_coordinator_finalize_turn()`，因此 `coordinatorTurns` 只加 1，`coordinatorError` 只反映最终结果。
8. 从最终 attempt 的脱敏输出解析 Agent session id，并更新第 4 节字段。

日志中会写入不含 session id 的固定标记，例如：

```text
[agent-session] fallback=fresh reason=session_invalid
[agent-session] resumed=yes
```

日志脱敏、`ERROR:` 记录、session_host 日志对账、thread.md 输出、队列单次投递和 stopProof 语义保持不变。

## 6. Resume 适用条件

同时满足以下条件才会实际构造恢复命令：

1. 当前命令识别为受支持的 Coordinator kind，且 `resume_supported(kind)` 为真（当前为 Claude、Codex）；
2. `coordinatorAgentSessionId` 合法；
3. 已存 `coordinatorAgentSessionKind` 与当前 kind 一致；
4. provider 规范化值一致（去空白、转小写；`claude` 与 `anthropic` 等别名切换视为不同 provider，保守开新会话）；
5. model 去首尾空白后精确一致；
6. effort 去空白、转小写后一致；
7. 存在已捕获的 provider/model 元数据或 `coordinatorAgentSessionUpdatedAt`，避免对只有 id、没有来源元数据的旧记录盲目 resume。

任一条件不满足时使用 base command 开 fresh 会话。fresh 成功后：

- 若输出含合法新 id，则用新 id 与当前元数据覆盖旧值；
- 若输出没有合法 id，则清空旧 id，并记录当前 kind/provider/model/effort 与新时间戳，防止旧 provider/model 的 id 在以后被误用。

## 7. 失效自动回退

仅当本轮确实以 resume 方式启动、最终失败且输出命中 `session_invalid_error()` 时：

1. 立即清空 `coordinatorAgentSessionId/Kind/ProviderId/Model/Effort`，更新时间戳；
2. 在协调者日志追加固定回退原因（`session_invalid`），不记录敏感内容；
3. 将 `coordinatorSessionRequestId` 改为带 `:fresh` 后缀的新幂等键，避免 session_host 重放失败的旧会话；
4. 将 `coordinatorAgentSessionResumed` 置为 `false`；
5. 使用不带恢复参数的 base command 在同一轮内重试 **一次**；
6. 最多额外启动一次 CLI 进程，不会无限循环；
7. 重试成功则本轮成功、`coordinatorTurns` 只加 1、新 session id/元数据落盘；
8. 重试仍失败则按最终 attempt 的原有错误语义写入 `coordinatorError`（例如 `coordinator exited with code 7`、`coordinator timed out`）。

不同失败类型的处理：

| 场景 | 自动重试 | 旧 Agent session id |
|---|---|---|
| resume 失败且命中失效短语（Claude/Codex） | 是，同轮 fresh 一次 | 先清理；成功后保存新 id |
| 普通任务失败（如 exit 7） | 否 | 保留；若输出捕获到新合法 id 则更新 |
| 超时 | 否 | 保留；若输出捕获到合法 id 则更新 |
| 用户打断（stopProof 确认） | 否 | 保留，不轮换元数据 |
| resume 成功但输出未重复 init/session_id | 否 | 保留原 id，元数据不降级 |
| 未 resume 且 fresh 失败 | 否 | 不清理旧值；若输出捕获到新合法 id 则更新 |

## 8. 与 session_host warm reattach 的关系

两层 session id 独立工作：

1. bridge 被 `SIGKILL` 时，正在运行的 `session_host` 进程继续执行；新 bridge 通过 `_recover_coordinators()` 按 `coordinatorSessionId` / `coordinatorSessionRequestId` 接管宿主会话，复用同一份日志与退出证明。
2. 恢复线程仍通过 `_coordinator_finalize_turn()` 收尾；它读取已持久化的 `coordinatorAgentSessionResumed`，从完整宿主机日志解析 Agent session id 并更新字段。
3. 若 bridge 在首轮完成后被杀，Agent session id 已落盘；新 bridge 在下一轮直接读取 run 字段并发起对应的恢复命令，不依赖上一轮进程内存。
4. 若恢复的 active 会话本身以 resume 启动并失败为“会话失效”，恢复收尾会清理无效 id，但不会在恢复路径里重新跑一整轮；下一次协调者唤醒使用 fresh 会话。
5. Codex 在首轮执行中被 `SIGKILL` bridge 后，新 bridge 通过 session_host 接管仍在运行的宿主进程，从完整 JSONL 日志解析并持久化 `thread_id`；下一轮直接发起 `codex exec ... resume <id> ...`。该路径已由集成测试覆盖。

## 9. 安全与脱敏

- session id 进入 shell 命令前必须通过严格白名单，并使用 `shlex.quote()`；
- 只改写内置 Claude/Codex Coordinator 模板；自定义命令、未知 CLI、未知 Codex 参数、worker 命令不改写；
- Codex 命令只允许受支持选项组合；`--sandbox` 固定在 `resume` 前，避免被 resume 子命令拒绝；ID 严格校验后仍经 `shlex.quote()`；
- run 只保存 session id 与非敏感配置元数据，不保存 prompt、env 或 token；
- `coordinatorToken` 与 `coordinatorRequests` 继续在 `public_run` 中移除；
- 协调者日志、thread 与 transcript 继续走原有 `_redact_secrets`；
- 新增日志标记只包含 `resumed=yes/no` 与固定回退原因，不主动写 session id；
- 纯函数模块不访问文件系统、网络或环境密钥。

## 10. 限制与未验证边界

- **未接 Worker 持久会话**：worker 仍是一次性命令并保留 `--no-session-persistence`。
- **Codex JSONL 展示尚未拆分**：`log_events.parse_coordinator_output()` 目前仍只结构化解析 Claude stream-json；Codex JSONL 在协调者 thread/transcript 中按纯文本回退展示。此边界不影响 `agent_sessions` 从原始输出独立提取 `thread_id` 与执行 resume；本次未修改未授权的 `log_events.py`。
- **真实 CLI 仅做最小验证**：已用独立临时 `CODEX_HOME` 完成 Codex 首轮提取与一次真实 resume，但未覆盖长期多轮、所有模型/provider 或复杂工作区；自动测试仍全部使用临时 PATH 中的 fake CLI 与临时 state，不读写 `~/.agent-office`。
- **fake CLI 与真实 CLI 存在差异**：自动测试对 JSONL 事件、argv 顺序、失效回退、普通失败、warm reattach 与重启恢复做了确定性覆盖，但不能替代所有真实模型行为。
- **提示词仍每轮发送**：resume 复用 Agent 对话历史，但 `_coordinator_prompt()` 中的当前目标、状态和 handoff 文本仍随本轮发送；token 节省来自减少历史重放，不等于消除全部提示词 token。
- **严格配置匹配**：provider 别名变化也会保守开新会话，可能牺牲部分可复用机会。
- **无会话清理机制**：Agent CLI 自身保存的会话文件由 CLI 管理，本模块不提供压缩、删除或归档 API。
- **恢复路径不重试**：bridge 重启后恢复的已终态失效 resume 只清理 id，不在恢复线程中同轮重试，下一次唤醒走 fresh。

## 11. 验证入口

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest \
  tests.test_coordinator_session_resume \
  tests.test_coordinator_session_host \
  tests.test_local_agents \
  tests.test_orchestration -v

PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_session_host -v
```

本次已执行并通过：

- `python3 -m unittest tests.test_coordinator_session_resume -v`：21/21 通过（保留原有 14 项 Claude/基础用例，新增 7 项 Codex 用例）；
- `python3 -m unittest tests.test_coordinator_session_host -v`：7/7 通过；
- `python3 -m unittest tests.test_local_agents -v`：15/15 通过；
- `python3 -m unittest tests.test_orchestration -v`：47/47 通过；
- 仓库当前不存在 `tests/test_agent_sessions.py`，未执行该模块。

测试使用真实 `bridge.py` 子进程、真实 `session_host` 与临时 PATH 中的 fake `claude`/`codex` 进程。Codex 用例输出真实结构的 JSONL `thread.started`、`turn.started`、`item.completed` 与 `turn.completed`，覆盖首轮提取、`exec resume` 参数与顺序、模型/effort 变化 fresh、`no rollout found` 失效单次 fresh 回退、普通失败保留、恶意 id 拒绝、bridge 执行中 SIGKILL 后 warm reattach 回填 id 并继续 resume，以及跨重启 resume；Claude 原有用例全部回归通过。
