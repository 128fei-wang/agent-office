# Session Host（`session_host.py`）

## 1. 目标与边界

`session_host.py` 是 Agent Office 的独立本地会话/进程宿主，目标是把 Agent 与普通命令进程从 bridge 生命周期中解耦：

- daemon 只负责 loopback HTTP 控制面、鉴权、持久元数据与后台维护；
- 每个会话由独立 wrapper 进程监督，daemon 被 `SIGKILL` 后命令继续运行；
- 命令退出后仍会留下日志与 `exit.json`，重启后的 daemon 可以接管（warm reattach）；
- `stop` 与 `release` 都有明确证明，无法证明停止时绝不谎报成功；
- 超时在 daemon 存活时由 daemon 触发，在 daemon 失联时由 wrapper 兜底。

**当前未接入范围**：本模块是独立组件，尚未接入 `bridge.py`、`orchestration.py`、`runner.py` 或现有 coordinator/worker 调度，也没有改变现有 PTY 生命周期。下一步可由 bridge 通过本模块的库函数或 HTTP API 启动/观察会话，再逐步补充 SSE、PTY 与结构化 Agent 适配。

实现仅使用 Python 3.9 标准库，当前面向 POSIX（macOS/Linux）；不支持 Windows。

## 2. 架构

```mermaid
flowchart LR
  CLI["CLI / bridge / 调用方"] <-->|"HTTP/1.1 JSON\n127.0.0.1 + Bearer token"| D["daemon\nsession_host.py serve"]
  D -->|"Popen(start_new_session=True)\n临时 0600 spec"| W["wrapper\nsession_host.py _worker"]
  W -->|"/bin/sh -c\n独立会话/进程组"| C["command"]
  C -->|"stdout + stderr 合并"| L["logs/<sessionId>.log"]
  W -->|"原子写 0600"| E["sessions/<sessionId>/exit.json"]
  D <-->|"原子读写 0600"| M["sessions/<sessionId>.json"]
```

进程关系如下：

1. 客户端通过 `ensure_daemon()` 或 CLI 确保 daemon 在线；daemon 只监听 `127.0.0.1` 的临时端口。
2. daemon 写一个 0600 的临时 spec，并以新会话启动 wrapper；wrapper 读取后立即 `unlink` spec，再执行 `/bin/sh -c <command>`。
3. 命令运行在**自己的新会话/进程组**中，元数据里的 `pid` 与 `pgid` 指向该命令组首进程（`pgid == pid`）。wrapper 仍在独立会话中，因此停止命令组不会误杀负责写 `exit.json` 的 wrapper。
4. 日志读取、状态查询和等待由 daemon 提供；daemon `SIGTERM`/`SIGINT` 退出时只关闭监听、维护线程和自身文件，不向子进程发信号。

## 3. 状态目录与权限

状态目录按以下优先级解析：

1. 显式 `--state-dir` 参数；
2. 环境变量 `AGENT_OFFICE_SESSION_HOST_DIR`；
3. 若设置了 `BRIDGE_STATE_DIR`，使用 `<BRIDGE_STATE_DIR>/session-host`；
4. 默认 `~/.agent-office/session-host`。

目录权限为 `0700`（POSIX）。测试必须显式传入临时状态目录，不触碰默认目录。

```text
<state-dir>/                              0700
├── daemon.json                           0600  当前 daemon 的连接信息（含 token）
├── daemon.lock                           0600  flock 单实例锁，文件内容不含 token
├── ensure.lock                           0600  ensure_daemon 启动串行化锁
├── daemon.log                            0600  生命周期日志，不记录 token/env/请求体
├── logs/
│   └── <sessionId>.log                   0600  命令 stdout+stderr，最多保留前 4 MiB
├── specs/
│   └── <sessionId>-<rand>.json           0600  极短命 spec，wrapper 读取后立即删除
└── sessions/
    ├── <sessionId>.json                  0600  持久公开元数据
    └── <sessionId>/
        ├── ready.json                    0600  启动握手文件，写入元数据后删除
        ├── exit.json                     0600  退出证据（wrapper 原子写）
        └── log-state.json                0600  日志达到上限时的截断标记
```

`daemon.json` 包含 `pid`、`port`、`token`、`startedAt`、`version` 等字段；token 由 `secrets.token_hex(32)` 生成。`daemon.json`、日志、HTTP 响应、CLI 输出、状态/列表和 `ensure_daemon()` 返回值均不会回显 token（token 只在 0600 的 `daemon.json` 中供本地客户端读取）。

`ensure.lock` 与 `daemon.lock` 均使用 `fcntl.flock`。`daemon.lock` 在进程异常退出后会留下普通文件，但内核锁随进程消失，新 daemon 可以重新加锁；存活 daemon 持有锁时，第二个 `serve` 会以 `daemon_already_running` 拒绝启动。daemon 正常退出时仅删除 inode 属于自己的 `daemon.json` 与 `daemon.lock`。

## 4. 会话状态、身份与证明语义

### 4.1 公开状态

| 状态 | 含义 |
|---|---|
| `starting` | 会话元数据已建立，但命令尚未完成 ready 握手 |
| `running` | 无退出证据，PID 存活且启动时间身份匹配 |
| `running_unverified` | PID 存活，但 `procStart` 不可读或缺失；不能确认它仍是原进程，故不谎报 `running` |
| `stopping` | `stop` 正在发送/等待信号，或进程组已消失但证明尚未落盘；非终态 |
| `exited` | 存在有效 `exit.json` 且不是超时/停止证明覆盖的终态 |
| `stopped` | 存在 `confirmed: true` 的 `stopProof`；`exitCode` 可能为 `null`（例如 `alreadyGone`） |
| `exited_unknown` | 无有效 `exit.json` 且进程已消失或身份不匹配；`verified: false`，`exitCode: null` |
| `released` | 已通过 `release` 释放；日志和退出证据仍保留 |

状态判定优先级：

1. `releaseProof` 存在则对外状态为 `released`；
2. `stopProof.confirmed: true` 则对外状态为 `stopped`；
3. 有效 `exit.json` 存在则以退出证据为准（超时且确认进程组消失时状态为 `stopped`）；
4. 停止操作进行中且没有最终证明（`stopInFlight` 内部标记）→ `stopping`，避免命令刚死、wrapper 尚未写 `exit.json` 的毫秒窗口被误报为 `exited_unknown`；
5. 无 `exit.json`、PID 存活且 `procStart` 匹配 → `running`；
6. 无 `exit.json`、PID 存活但身份不匹配 → `exited_unknown`；
7. 无 `exit.json`、PID 存活但身份不可读 → `running_unverified`；
8. 无 `exit.json`、PID 不存在 → `exited_unknown`（`verified: false`，不伪造退出码）。

`verified` 表示当前状态是否有可验证证据；`proof` 给出证据来源（`exit_json`、`stop_proof`、`release_proof`、`process_identity` 等）。`liveness` 是每次查询现场观测到的 PID/进程组存活、wrapper 存活（`wrapperAlive`）、身份匹配与 `checkedAt`，并且始终出现在 `status`、`list`、`read`、`wait` 返回的公开会话里。

`status` 会按上述优先级即时报告 `exited_unknown`；`wait` 额外利用 `liveness.wrapperAlive` 避开命令刚退出、wrapper 尚未写完 `exit.json` 的毫秒窗口：仅当 wrapper 也已退出且仍无退出证据时，`exited_unknown` 才作为 `wait` 的最终结果返回。

### 4.2 进程启动身份

为防止 PID 复用导致误判或误杀：

- Linux 读取 `/proc/<pid>/stat` 的 `starttime`（字段 22）；
- macOS 通过系统 `libproc.proc_pidinfo(PROC_PIDTBSDINFO)` 读取 `pbi_start_tvsec/pbi_start_tvusec`；
- 若原生读取不可用，再回退到 `ps -p <pid> -o lstart=`。

身份值保存在元数据的 `procStart`。`stop` 在 PID 存活但身份不匹配或不可读时不会向该 PID/进程组发信号，而是返回 HTTP 502 `stop_unverified`，避免把复用的 PID 当成原命令杀掉。

### 4.3 `stopProof`

成功停止时，证明字段包括：

```json
{
  "requestedAt": "2026-01-01T00:00:00Z",
  "endedAt": "2026-01-01T00:00:02Z",
  "reason": "timeout",
  "confirmed": true,
  "signaled": true,
  "signalSequence": ["SIGTERM", "SIGKILL"],
  "pgid": 12345,
  "exitCode": -9,
  "forced": true,
  "pidAlive": false,
  "groupAlive": false,
  "alreadyGone": false,
  "timedOut": true,
  "exitEvidence": true,
  "groupVerifiedGone": true,
  "descendantsChecked": true
}
```

`signalSequence` 记录实际发送给进程组的信号，按顺序使用数组元素 `SIGTERM`、`SIGKILL`。确认停止时会反复检查 `os.killpg(pgid, 0)` 与原 PID 身份，因此同进程组的孙进程也会反映在 `groupAlive` 中；`groupVerifiedGone: true` 表示已轮询确认该进程组不存在。

无法证明停止时（权限不足、身份不可读/不匹配、`SIGKILL` 后进程组仍存在等）返回 HTTP 502：

```json
{
  "error": "stop could not be verified",
  "code": "stop_unverified",
  "stopProof": {
    "confirmed": false,
    "pidAlive": true,
    "groupAlive": true,
    "signalSequence": ["SIGTERM", "SIGKILL"]
  }
}
```

此时元数据保留实际状态，绝不以 `confirmed: true` 或 `stopped` 掩盖失败。

对于已退出但缺少 `exit.json` 的会话，`stop` 可在确认 PID 与进程组都不存在后写入：

```json
{
  "confirmed": true,
  "alreadyGone": true,
  "signaled": false,
  "signalSequence": [],
  "exitCode": null,
  "exitEvidence": false,
  "groupVerifiedGone": true
}
```

这表示“已证明进程不在”，而不是“已知退出码”，所以 `exitCode` 仍为 `null`。

对已经 `exited`、`stopped` 或 `released` 且无须清理残留进程组的会话，重复 `stop` 返回 `alreadySettled: true`，不重复发信号，也不伪造新的停止证明。

### 4.4 `releaseProof`

`release` 只允许对 `exited`、`stopped`、`exited_unknown` 或 `released` 会话调用；对 `starting`、`running`、`running_unverified`、`stopping` 返回 HTTP 409 `session_active`。成功时写入：

```json
{
  "releasedAt": "2026-01-01T00:00:03Z",
  "statusAtRelease": "stopped",
  "confirmed": true,
  "logRetained": true
}
```

`release` 不删除日志、`exit.json` 或元数据，只把会话标成 `released` 并从默认 `list` 中隐藏。`list` 使用 `includeReleased=true` 或 CLI `--all` 仍可审计。

### 4.5 `requestId` 幂等

- `requestId` 为空时不做去重；
- 非空 `requestId` 在状态目录内全局去重，包括 `released` 会话；
- 重复 `start` 返回原会话并带 `replayed: true`，不会重复启动进程；
- 并发相同 `requestId` 由 daemon 内锁串行检查，只创建一个会话。

## 5. 超时、崩溃与恢复

### 5.1 daemon 存活时的超时

daemon 后台维护线程每约 150 ms 刷新非终态会话。`timeout` 到点后，daemon 对它执行与 `stop` 相同的 `SIGTERM → grace → SIGKILL` 流程，并在确认进程组消失后记录 `stopProof`、`timedOut: true`、`reason: "timeout"`。

wrapper 也在 spec 中保留 `timeout`、`stopGrace` 与 daemon PID/`procStart`。到点后它先检查 daemon 是否仍存活：

- daemon 活着：由 daemon 执行超时停止；
- daemon 已失联或被 `SIGKILL`：wrapper 自己执行 `SIGTERM → grace → SIGKILL` 并写 `exit.json`（`timedOut: true`、`reason: "timeout"`）。

因此即使 daemon 崩溃，超时仍会生效；新 daemon 启动后会读取 `exit.json` 并补全确认后的 `stopProof`。

### 5.2 daemon `SIGKILL` 恢复

1. 旧 daemon 被 `SIGKILL`；命令与 wrapper 继续运行，日志继续增长。
2. 下一次 `ensure_daemon()` 发现旧 `daemon.json` 的 `/health` 不可达，在 `ensure.lock` 内二次检查后启动新 daemon。
3. 新 daemon 在 `daemon.lock` 上取得锁（旧锁文件可存在，但内核 flock 已释放），扫描 `sessions/*.json`。
4. 对持久状态为非终态的会话设置 `adopted: true`；若启动阶段中断且 `ready.json` 仍在，则先合并握手信息。
5. 新 daemon 立即可返回仍运行的会话、完整日志与最终 `exit.json` 退出码；若子进程已在 daemon 宕机期间结束，也会对账为 `exited` 与正确 `exitCode`。

### 5.3 daemon 优雅退出

`SIGTERM`、`SIGINT` 或认证后的 `POST /shutdown` 只停止 HTTP 监听、维护线程与 daemon 自有文件，不终止任何 wrapper 或命令。之后重新启动 daemon 会执行上述接管流程。

## 6. HTTP API

除 `GET /health` 和 `POST /shutdown` 也要求鉴权外，所有 `/sessions*` 路径都必须带以下任一凭据，并使用常量时间比较：

```http
Authorization: Bearer <daemon.json 中的 token>
```

或：

```http
X-Agent-Office-Session-Host: <daemon.json 中的 token>
```

服务只绑定 `127.0.0.1`，请求体上限 1 MiB，响应为 HTTP/1.1 JSON，`Content-Type: application/json; charset=utf-8`。

### 6.1 端点

| 方法与路径 | 说明 |
|---|---|
| `GET /health` | 健康检查；返回 `ok`、`pid`、`version`、`protocolVersion`、`startedAt`、`uptimeSeconds` |
| `POST /shutdown` | 优雅退出 daemon（不杀会话） |
| `POST /sessions` | 创建会话，body 包含 `command`、可选 `cwd`、`env`、`label`、`requestId`、`timeout` |
| `GET /sessions` | 列出会话；默认排除 `released`，`?includeReleased=true` 或 `?all=true` 包含 |
| `GET /sessions/{id}` | 查询单个会话状态 |
| `GET /sessions/{id}/read?cursor=0&maxBytes=65536` | 增量读取日志（`/log` 为同义路径） |
| `POST /sessions/{id}/wait` | 等待终态，body 为 `{"timeoutSeconds": 10}`；也支持 `GET .../wait?timeoutSeconds=10` |
| `POST /sessions/{id}/stop` | 停止并验证，body 可选 `reason`、`graceSeconds` |
| `POST /sessions/{id}/release` | 释放终态会话 |

`cwd` 必须是已存在目录；`env` 必须是字符串到字符串的对象；`timeout` 必须为正数；`wait` 的 `timeoutSeconds` 最大钳制为 60 秒。通用错误体为 `{"error": "...", "code": "..."}`。

### 6.2 返回形状

`start` 返回公开会话对象本身，并附加 `"replayed": false|true`。`status`、`wait`、`stop`、`release` 也返回公开会话对象；`wait` 附加 `waitTimedOut`，重复 `stop` 附加 `alreadySettled`，重复 `release` 附加 `alreadyReleased`。

`list` 返回：

```json
{"sessions": [], "count": 0}
```

`read` 返回：

```json
{
  "session": {},
  "chunk": "解码后的文本",
  "nextCursor": 128,
  "eof": false,
  "totalBytes": 4096
}
```

公开会话对象包含：`id`、`pid`、`pgid`、`procStart`、`label`、`cwd`、`status`、`createdAt`、`startedAt`、`endedAt`、`exitCode`、`signal`、`timedOut`、`reason`、`requestId`、`commandPreview`、`logPath`、`exitPath`、`logTruncated`、`timeoutSeconds`、`stopProof`、`releaseProof`、`adopted`、`verified`、`liveness`、`proof`。不包含原始 command、env 或 token。

### 6.3 主要错误码

| HTTP | `code` | 场景 |
|---:|---|---|
| 400 | `invalid_json` / `bad_request` / `invalid_cwd` | JSON 语法错误、参数非法、cwd 不存在或不是目录 |
| 401 | `unauthorized` | 缺失或错误 token |
| 404 | `not_found` | 未知路径或未知会话 |
| 409 | `session_active` | 对运行中会话执行 `release` |
| 413 | `payload_too_large` | 请求体超过 1 MiB |
| 502 | `stop_unverified` | 无法证明进程已停止；响应包含 `stopProof` |
| 503 | `daemon_unavailable` | 客户端 `--no-autostart` 且 daemon 不可用 |

## 7. 日志读取与截断语义

- 命令的 stdout 与 stderr 合并写到同一日志文件（0600）。
- `cursor` 是**字节偏移**，`nextCursor` 是本次返回字节数之后的偏移；`totalBytes` 是当前磁盘日志文件大小。
- `maxBytes` 默认与上限均为 64 KiB。
- 从 0 开始的顺序读取会避免切在 UTF-8 多字节字符中间，因此 `chunk` 不会因正常分块产生替换字符；极端情况下 `maxBytes` 小于单个字符字节数时，会一次读完整字符，可能略超该值。若调用方显式从字符中间字节偏移开始读，则使用 `errors="replace"` 解码，非法片段显示为 `U+FFFD`。
- `eof` 表示本次读取已到**当前**日志文件末尾，不表示会话一定已经结束；会话结束后再次从末尾读取会得到 `eof: true`。
- 日志硬上限为 4 MiB：达到上限后继续读取并丢弃子进程后续输出（避免阻塞管道），保留开头 4 MiB，并把 `logTruncated` 置为 `true`。因此偏移在该上限内保持稳定，不会出现文件缩短导致旧 cursor 失效。
- `commandPreview` 只保存 `sha256:<hex>`，不落盘原始命令字符串；`cwd` 会以绝对路径保存，调用方应避免把秘密放进路径。

## 8. 客户端库

```python
import session_host as sh

info = sh.ensure_daemon("/tmp/ao-session-host")              # 可自动启动；返回不含 token
s = sh.start_session(
    "python3 -u worker.py",
    cwd="/tmp/work",
    env={"EXAMPLE_MODE": "test"},                           # 不持久化 env 值
    request_id="req-1",                                     # 可选幂等键
    timeout=30,
    state_dir="/tmp/ao-session-host",
)
sid = s["id"]

state = sh.get_session(sid, state_dir="/tmp/ao-session-host")
listing = sh.list_sessions(state_dir="/tmp/ao-session-host", include_released=True)
chunk = sh.read_session_log(sid, cursor=0, max_bytes=65536,
                            state_dir="/tmp/ao-session-host")
final = sh.wait_session(sid, timeout_seconds=10,
                        state_dir="/tmp/ao-session-host")
stopped = sh.stop_session(sid, reason="manual", grace_seconds=2.0,
                          state_dir="/tmp/ao-session-host")
released = sh.release_session(sid, state_dir="/tmp/ao-session-host")
shutdown = sh.shutdown_daemon("/tmp/ao-session-host")
```

主要库函数：

```text
ensure_daemon(state_dir=None, autostart=None, timeout=10.0)
start_session(command, cwd=None, env=None, label="", request_id="",
              timeout=None, state_dir=None, autostart=None)
get_session(session_id, state_dir=None, autostart=None)
list_sessions(state_dir=None, include_released=False,
              all_sessions=False, autostart=None)
read_session_log(session_id, cursor=0, max_bytes=65536,
                 state_dir=None, autostart=None)
wait_session(session_id, timeout_seconds=10.0,
             state_dir=None, autostart=None)
stop_session(session_id, reason="", grace_seconds=None,
             state_dir=None, autostart=None)
release_session(session_id, state_dir=None, autostart=None)
shutdown_daemon(state_dir=None)
get_health(state_dir=None, autostart=None)
```

所有错误统一使用 `SessionHostError(message, code, status, payload)`。

## 9. CLI

`--state-dir` 可放在子命令前或子命令后；未显式提供时按第 3 节的环境变量优先级解析。客户端命令默认会在 daemon 不可用时自动启动；`--no-autostart` 或 `AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART=1` 可禁用自动启动并返回 `daemon_unavailable`。

成功结果输出 JSON 到 stdout；错误输出 JSON 到 stderr 并非零退出。

```bash
# 前台运行 daemon（通常由 ensure_daemon 自动拉起）
python3 session_host.py serve --state-dir /tmp/ao-session-host

# 启动命令（推荐用 -- 传入 argv 列表，CLI 会用 shlex.join 拼接）
python3 session_host.py start --state-dir /tmp/ao-session-host \
  --cwd /tmp/work --label demo --request-id req-1 --timeout 30 \
  -- python3 -u worker.py

# 也支持直接给 shell 命令字符串
python3 session_host.py start --state-dir /tmp/ao-session-host \
  --command "printf hello"

# 状态、列表、增量读取、等待
python3 session_host.py status <session-id> --state-dir /tmp/ao-session-host
python3 session_host.py list --all --state-dir /tmp/ao-session-host
python3 session_host.py read <session-id> --cursor 0 \
  --max-bytes 65536 --state-dir /tmp/ao-session-host
python3 session_host.py wait <session-id> --timeout 10 \
  --state-dir /tmp/ao-session-host

# 停止（默认 grace 3 秒，可用环境变量或 --grace 覆盖）
python3 session_host.py stop <session-id> --reason manual --grace 2 \
  --state-dir /tmp/ao-session-host

# 释放终态会话；默认 list 不再返回
python3 session_host.py release <session-id> --state-dir /tmp/ao-session-host

# 健康检查与管理用优雅关闭
python3 session_host.py health --state-dir /tmp/ao-session-host
python3 session_host.py shutdown --state-dir /tmp/ao-session-host

# 无 daemon 时不自动启动，返回结构化 daemon_unavailable
python3 session_host.py status <session-id> \
  --state-dir /tmp/ao-session-host --no-autostart
```

`AGENT_OFFICE_SESSION_STOP_GRACE` 是 stop 的 grace 默认值兜底；请求中的 `graceSeconds`/`--grace` 优先。

## 10. 安全边界

- **仅 loopback + token**：HTTP 只绑定 `127.0.0.1`；除健康/关闭外所有 `/sessions*` 路由强制鉴权，使用 `hmac.compare_digest`。本模块不提供远程 TLS/多租户认证，远程暴露必须由上层另行封装。
- **私有状态目录**：目录 0700，连接信息、锁、元数据、日志、退出证据、临时 spec 均 0600。
- **token 不扩散**：token 只存 `daemon.json`；不会出现在 daemon.log、HTTP JSON、会话元数据、CLI 输出或 `ensure_daemon()` 返回中。
- **env 不持久化**：请求中的 `env` 仅用于该次命令进程；daemon 会把请求 `env` 合并到子进程基础环境上，但不会写入 `sessions/*.json`、`daemon.log` 或 HTTP 状态。启动瞬间的 spec 可能含 `env`，权限为 0600，wrapper 在启动命令前立即 `unlink`；测试会断言 `specs/` 被清空。
- **原始命令不落盘**：元数据只保存 `sha256` 摘要 `commandPreview`，不保存原始 command。
- **请求边界**：最大 1 MiB JSON 体；无效 JSON 返回 400；`cwd` 必须是目录；未知会话返回 404；无效/越权请求不写 daemon.log。
- **命令输出由子进程控制**：日志记录子进程 stdout/stderr；调用方仍应避免让子进程主动打印密钥。
- **本地调用方信任边界**：宿主接受任意已存在 `cwd`，不限制为某个仓库；能读取 `daemon.json` 的同 OS 用户即可控制宿主，因此它不能替代操作系统账户隔离。

## 11. 测试

测试全部使用 `tempfile` 临时状态目录，自动结束 daemon 与会话进程，不访问默认 `~/.agent-office`。

```bash
# 新增单测（覆盖鉴权、并发 ensure、增量 UTF-8 日志、幂等、stop/release、
# SIGKILL 恢复、daemon 宕机超时、敏感 env、PID 复用防护、CLI 等）
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_session_host -v

# Python 3.9 语法检查（把 pyc 放到临时缓存，避免污染工作树）
PYTHONPYCACHEPREFIX=/tmp/ao-session-host-pycache \
  python3 -m py_compile session_host.py tests/test_session_host.py

# 仓库既有门禁（不修改既有文件）
bash scripts/check.sh
```

## 12. 已知限制

- **尚未接入现有系统**：`bridge.py`、`orchestration.py`、`runner.py`、旧 coordinator/worker 与 `terminal.py` 仍按原逻辑运行；本模块尚未成为默认进程路径。
- **仅 POSIX**：macOS 使用 `libproc`，Linux 使用 `/proc/<pid>/stat`，`ps` 为兜底；当前验证环境为 macOS，Linux/Windows 未作为运行验证目标。
- **无 PTY / 无推送流**：命令 stdin 为 `/dev/null`，stdout/stderr 合并且仅支持轮询 `read`/`wait`；交互式 PTY、resize、SSE/WebSocket 事件流属于后续接入工作。
- **日志上限策略保留头部**：超过 4 MiB 后丢弃后续字节并设置 `logTruncated`，不是滚动保留尾部；`eof` 是当前文件末尾而非会话终态。
- **`exited_unknown` 不可逆推出退出码**：缺失 `exit.json` 时只能诚实给出 `null`；即使 `stop` 后续确认进程已不在，也不会编造退出码。
- **脱离进程组的后代**：停止以命令的 `pgid` 为单位并轮询确认该组消失；若后代自行调用 `setsid` 脱离该进程组，宿主无法保证发现或清理它。
- **PID 身份读取依赖平台接口**：若 `procStart` 无法读取，会保守标记 `running_unverified` 并拒绝进行不可验证的停止，不会猜 PID 归属。
- **无会话删除/压缩 API**：`release` 只隐藏并从默认列表过滤，不删除日志和证明；状态目录会持续增长，需要上层另行制定归档策略。
- **无内置重试/熔断/编排语义**：任务依赖、恢复策略、Agent 结构化会话与模型续聊不在本模块范围内。

后续接入只需在 bridge/orchestration 中以 `state_dir` 调用本模块库函数，将现有 worker 启动替换为 `start_session`，并把状态/日志查询映射到已有控制面；这不改变当前历史会话数据的兼容策略。
