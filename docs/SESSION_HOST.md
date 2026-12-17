# Session Host（`session_host.py`）

## 1. 目标与边界

`session_host.py` 是 Agent Office 的独立本地会话/进程宿主，目标是把 Agent 与普通命令进程从 bridge 生命周期中解耦：

- daemon 只负责 loopback HTTP 控制面、鉴权、持久元数据与后台维护；
- 每个会话由独立 wrapper 进程监督，daemon 被 `SIGKILL` 后命令继续运行；
- 命令退出后仍会留下日志与 `exit.json`，重启后的 daemon 可以接管（warm reattach）；
- `stop` 与 `release` 都有明确证明，无法证明停止时绝不谎报成功；
- 超时在 daemon 存活时由 daemon 触发，在 daemon 失联时由 wrapper 兜底。

**当前接入范围（S2-1b + Workbench PTY）**：`bridge.py` 的协调者轮次（`_run_coordinator_turn`）已通过本模块执行，并在 bridge 被杀死/重启后对仍在运行或已终态的协调者会话执行 warm reattach；Workbench 交互式 PTY 也已由 session host 托管，每个 PTY 由独立 owner 进程持有，bridge 或 session-host daemon 重启后均可 warm reattach。worker runner 的普通命令调度尚未迁移到本模块；结构化 Agent 会话 resume 属于 S2-2，尚未实现。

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
  D <-->|"loopback HTTP + 每会话 token"| P["PTY owner\nterminal.py _pty_host"]
  P -->|"pty.fork()\n独立会话"| S["交互 shell"]
  D <-->|"发现 / 对账 0600"| PM["pty/<terminalId>.json"]
```

进程关系如下：

1. 客户端通过 `ensure_daemon()` 或 CLI 确保 daemon 在线；daemon 只监听 `127.0.0.1` 的临时端口。
2. daemon 写一个 0600 的临时 spec，并以新会话启动 wrapper；wrapper 读取后立即 `unlink` spec，再执行 `/bin/sh -c <command>`。
3. 命令运行在**自己的新会话/进程组**中，元数据里的 `pid` 与 `pgid` 指向该命令组首进程（`pgid == pid`）。wrapper 仍在独立会话中，因此停止命令组不会误杀负责写 `exit.json` 的 wrapper。
4. 日志读取、状态查询和等待由 daemon 提供；daemon `SIGTERM`/`SIGINT` 退出时只关闭监听、维护线程和自身文件，不向子进程发信号。
5. Workbench PTY 由 daemon 启动独立 owner 进程持有；owner 直接监听自身的 loopback 鉴权端点，daemon 只负责发现、代理与状态对账。daemon 或 bridge 退出都不会终止 owner 与其 shell。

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
├── sessions/
│   ├── <sessionId>.json                  0600  持久公开元数据
│   └── <sessionId>/
│       ├── ready.json                    0600  启动握手文件，写入元数据后删除
│       ├── exit.json                     0600  退出证据（wrapper 原子写）
│       └── log-state.json                0600  日志达到上限时的截断标记
└── pty/
    ├── <terminalId>.json                 0600  PTY 元数据（含 owner 连接 token，API 绝不返回）
    └── specs/
        └── <terminalId>-<rand>.json      0600  极短命 PTY owner spec，owner 读取后立即删除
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
6. PTY owner 不依赖旧 daemon 线程存活；新 daemon 在查询 `/pty/*` 时读取 `pty/*.json` 并重新连接 owner，完整滚动缓冲与输入通道均保留。

### 5.3 daemon 优雅退出

`SIGTERM`、`SIGINT` 或认证后的 `POST /shutdown` 只停止 HTTP 监听、维护线程与 daemon 自有文件，不终止任何 wrapper 或命令。之后重新启动 daemon 会执行上述接管流程。

## 6. HTTP API

除 `GET /health` 和 `POST /shutdown` 也要求鉴权外，所有 `/sessions*` 与 `/pty*` 路径都必须带以下任一凭据，并使用常量时间比较：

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
| `POST /pty/start` | 启动由独立 owner 持有的 PTY，body 包含 `runId`、`cwd`、`cols`、`rows`、可选 `terminalId` |
| `POST /pty/list` | 列出指定 `runId` 仍可接管的终端（也支持 `GET /pty/list?runId=...`） |
| `POST /pty/attach` | 校验 run 归属并重新接管仍存活的 PTY |
| `POST /pty/read` | 按字节 `cursor` 增量读取 PTY 输出，支持 `wait` 最长 20 秒 |
| `POST /pty/input` | 向 PTY 写入 UTF-8 输入，单次上限 65536 字节 |
| `POST /pty/resize` | 调整 PTY 尺寸（20–400 列、4–200 行） |
| `POST /pty/stop` | 停止 PTY 并返回经校验的 `stopProof`；无法确认时返回 502 |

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
ensure_daemon(state_dir=None, autostart=None, timeout=10.0,
              idle_exit_seconds=None)
start_session(command, cwd=None, env=None, label="", request_id="",
              timeout=None, state_dir=None, autostart=None,
              idle_exit_seconds=None)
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

`--idle-exit-seconds <秒>` 或环境变量 `AGENT_OFFICE_SESSION_HOST_IDLE_EXIT_SECONDS` 可启用空闲自动退出：daemon 在没有任何 active session 或存活进程组达到指定时间后优雅退出，不终止会话；默认关闭（`0`），bridge 启动协调者宿主时传入较短的空闲退出时间以清理废弃 daemon。

## 10. Bridge 协调者接入（S2-1b）

### 10.1 单轮调用流程

1. `_run_coordinator_turn` 继续校验 run、解析 provider/model/effort 覆盖并 `update_run`，生成 `_coordinator_prompt`、`cwd=workspace` 与原有环境变量（包括 `PATH`、`AGENT_OFFICE_PROMPT`、`BRIDGE_URL`、run/token、provider/model/effort）。
2. 写入 `<STATE_DIR>/orchestration-coordinator/<runId>.log` 的 `== time · reason ==` 头，并先把本轮请求幂等键、原因及待投递消息 id 持久化到 run；随后调用：

```python
session_host.start_session(
    command=coordinator_command,
    cwd=cwd,
    env=env,
    label="coordinator:" + run_id,
    request_id=request_id,
    timeout=_COORDINATOR_TIMEOUT,
    state_dir=Path(STATE_DIR) / "session-host",
    idle_exit_seconds=_COORDINATOR_SESSION_IDLE_EXIT_SECONDS,
)
```

3. 返回的 session id 立即写入 run 的 `coordinatorSessionId`；bridge 在内存 `_COORDINATOR_PROCS[run_id]` 保存 `{sessionId, requestId, stopping}`，供打断和去重使用。
4. bridge 每轮用一个跟随循环短轮询 `read_session_log` / `wait_session(timeout_seconds=0.5)`，把宿主机日志增量同步回旧的协调者日志文件，并流式脱敏（包含 coordinatorToken、dispatch token 与远程宿主机 secret）。协调者原始输出在内存中同样脱敏并限制为不超过 600000 字符。
5. 终态后再次读取宿主机完整日志完成脱敏与日志一致性校正，调用 `log_events.parse_coordinator_output`，追加 `orchestration-coordinator/<runId>-thread.md`，并把 `coordinatorTurns += 1`、`coordinatorStatus` 置回 `idle`。
6. 错误映射保持兼容：正常退出码 0 无错误；正整数非零退出为 `coordinator exited with code N`；宿主机超时/`timedOut` 为 `coordinator timed out`；`exited_unknown` 或缺退出码为 `coordinator exited with unknown code`；启动失败为 `coordinator failed to start: ...`。经确认的协调者打断不写错误。

`AO_COORDINATOR_TIMEOUT` 仍可覆盖轮次超时（默认 120 秒，允许 1–300 秒；未设置时保持原默认）。超时由宿主机/wrapper 独立执行，并以 `stopProof` 确认。

### 10.2 Run 上新增的持久字段

这些字段属于非敏感公开协调者状态，可出现在 run API payload 中；`coordinatorToken` 和 `coordinatorRequests` 仍在 `public_run` 中移除，响应继续脱敏。

| 字段 | 含义 |
|---|---|
| `coordinatorSessionId` | 当前/最近一次协调者轮次的宿主 session id |
| `coordinatorSessionStartedAt` / `EndedAt` | 会话开始/结束时间 |
| `coordinatorSessionReason` | 本轮唤醒原因 |
| `coordinatorSessionMessageId` | 本轮若由队列消息触发，关联的 message id |
| `coordinatorSessionRequestId` | 启动前写入的幂等键，用于在 session id 尚未回写时仍能按 requestId 找回会话 |
| `coordinatorSessionStatus` | 宿主终态或进行中状态（如 `starting`、`running`、`exited`、`stopped`、`exited_unknown`） |
| `coordinatorSessionExitCode` / `TimedOut` | 最后观测到的退出码与超时标志 |
| `coordinatorSessionActive` | 是否存在尚未收尾的宿主轮次 |
| `coordinatorSessionLogCursor` | 收尾时同步到的宿主机日志字节偏移 |

### 10.3 Bridge 重启与状态机

bridge 启动时在开始 HTTP 服务和 orchestration tick 前执行 `_recover_coordinators()`：

1. 先调用 `ORCHESTRATION.recover_message_queue()` 修复被中断的队列投递；协调者消息会回到 `queued` 并重挂事件。
2. 仅对 `coordinatorStatus` 为 `working`/`waking` 或 `coordinatorSessionActive=true` 的 run 查询 session_host，且以 `autostart=False` 查询 `STATE_DIR/session-host`：
   - 有 `coordinatorSessionId` 时直接 `get_session`；
   - 只有 `coordinatorSessionRequestId` 时用 `list_sessions(includeReleased=True)` 按 requestId 找回会话。
3. **活跃会话（starting/running/running_unverified/stopping）**：为该 run 启动唯一恢复线程，继续等待同一个 session，不启动新轮次。日志从宿主机完整读取后与已有 bridge 日志做前缀对账，只追加缺失部分；若旧日志不是当前脱敏输出的前缀则用正确脱敏内容重建。终态后执行与普通轮次相同的解析、thread 追加、`coordinatorTurns += 1`、`idle` 和错误收尾。
4. **终态会话（exited/stopped/exited_unknown/released）**：直接按当前 `session`/`stopProof` 收尾，不重新执行本轮。若该轮关联队列消息，先在 `recover_message_queue` 后按 `coordinatorSessionMessageId` 撤销重复的 recovered 事件、恢复为 `delivering`，终态成功后 `complete_queue_delivery`，失败则 `fail_queue_message`。完成后再由 coordinator loop 处理其余 pending events。
5. **无 sessionId、宿主无记录或 daemon 不可达**：保留旧恢复逻辑，将 stale `working/waking` 重置为 `idle`、写入 `recovered after bridge restart`，没有待处理事件时 enqueue `recovered` 并重新走 coordinator turn。

同一 run 通过 `_COORDINATOR_ACTIVE` 保证只有一个 coordinator loop/恢复 watcher；恢复期间新到的队列事件留在 `coordinatorEvents`，等待当前接管轮结束后按顺序处理。`coordinatorTurns` 只在终态收尾时增加一次，因此 bridge 在轮次运行中反复崩溃重启也不会重复计数或重复启动会话。

兼容旧测试的窄特例：若 bridge 重启时发现协调者会话被外部信号终止（负 `exitCode`）、没有 `stopProof`、且没有任何 pending 事件，则先按 interrupted 收尾并 enqueue `recovered`，让 durable loop 重跑；普通正整数非零退出与宿主确认的超时仍直接记录错误，不自动重跑。

### 10.4 打断与停止证明

`_interrupt_coordinator_turn(run_id)` 不再直接向 Popen 发信号：

1. `_COORDINATOR_PROCS` 中没有活跃 session，或 `get_session` 已显示终态时，返回 `{confirmed: True, signaled: False, reason: "no_active_turn"}`。
2. 否则调用 `stop_session(session_id, reason="coordinator_interrupt", grace_seconds=1.0)`。宿主执行 `SIGTERM → grace → SIGKILL` 并验证整个进程组消失。
3. 只有 `stopProof.confirmed == true` 才返回 `{confirmed: True, signaled: True, reason: "signaled", pid, sessionId, stopProof}`，并将 `(run_id, sessionId)` 写入 `_COORDINATOR_INTERRUPTED`；该轮收尾时识别为 interrupted，不写 `coordinatorError`。
4. 若 `stop_session` 返回 `stop_unverified`、daemon 不可达或其他失败，返回 `{confirmed: False, signaled: ..., reason: "stop_unknown", detail, stopProof}`，不设置 interrupted 标记，也不让调用方误以为已停止。并发重复调用会返回 `stop_unknown`，不会重复发信号。

### 10.5 清理策略

- bridge 的 SIGTERM/SIGINT 优雅退出只关闭自身 HTTP 服务，不停止任何正在运行的协调者 session；因此 bridge 重启后仍可由新进程接管。
- bridge 正常关闭时检查 session_host：若仍有 active status 或存活进程组则保留 daemon；若没有 active session，则尽力调用 `shutdown_daemon()`，避免普通测试/重启遗留 daemon。
- bridge 启动 daemon 时通过 `AO_SESSION_HOST_IDLE_EXIT` 传入空闲退出秒数（默认 5 秒，设为 `0` 关闭）。daemon 自身在无 active session 且无存活进程组达到阈值后退出；这只关闭 daemon，不杀子进程。下一次 `start_session` 会按需重新拉起 daemon。

### 10.6 Workbench PTY 接入（S1-3 / S2-1）

Workbench 终端通过 `session_host.py` 的 `/pty/*` 控制面与客户端库（`start_pty`、`list_pty`、`attach_pty`、`read_pty`、`write_pty`、`resize_pty`、`stop_pty`）接入：

1. `start_pty(run_id, cwd, cols, rows)` 在 `<state-dir>/pty/specs/` 写入 0600 临时 spec，启动独立 `terminal.py _pty_host` owner。owner 读取 spec 后立即删除，使用 `pty.fork()` 启动最小环境的交互 shell，并在自身随机 loopback 端口上提供鉴权控制端点。
2. daemon 只代理请求并维护 `<state-dir>/pty/<terminalId>.json` 元数据；owner 的端口和 token 仅保存在 0600 元数据中，`pty` 公共响应、错误体和 `terminals` 列表均不返回这些字段。
3. 输出以 UTF-8 字节流保存在 owner 的有界滚动缓冲中（最多 400000 字节）。`read_pty` 返回 `cursor`、base64 `data`、`reset`、`alive`、`exitCode`、`cols`、`rows`、`shell`、`cwd` 等字段，与旧 `terminal.py` 响应兼容；单次最多返回 65536 字节，`wait` 最长 20 秒。若调用方 `cursor` 已被滚动缓冲淘汰，`reset: true` 且游标推进到当前缓冲起点。
4. `stop_pty` 由 owner 捕获 shell 及其仍挂在进程树下的后代（深后台任务），依次发送 `SIGTERM → grace → SIGKILL`，再校验 shell、捕获的 PID 身份（防 PID 复用）与读取线程均已消失。只有全部确认后返回 `stopProof.confirmed: true` 和 `status: stopped`；否则返回 HTTP 502 `stop_unconfirmed`，不返回 `alive: false` 冒充成功。
5. 已确认停止时，owner 把最后滚动缓冲快照写入元数据后退出；`list_pty` 不再列出该终端，显式读取返回 409 `terminal_stopped`，不指定终端读取返回 409 `terminal_not_started`。尚未主动停止但 shell 自然退出的 owner 仍会存活，以便读取残留输出与接管状态。
6. **warm reattach**：bridge 重启后，新 bridge 重新通过 session host 访问同一 state 目录。若 daemon 仍存活则直接使用；若 daemon 已被 `SIGKILL` 或优雅退出，新 daemon 扫描 `pty/*.json` 并重新连接仍存活的 owner。`attach_pty`/`list_pty` 是幂等的，不会新建 shell；前端可用 cursor=0 重放有界缓冲并继续输入。bridge 的优雅关闭只在没有活跃协调者与 PTY 时关闭 daemon，不发送信号给 owner；`pty_has_active()` 会让 daemon 保留。
7. **坏会话与边界**：未知或不属于该 run 的 terminal id 返回 404 `terminal_not_found`；已停止返回 409 `terminal_stopped`；owner 已消失返回 409 `terminal_lost`（不会自动伪造一个新 shell）；终端已退出时写入返回 409 `terminal_exited`；不存在或非目录的 worktree 返回 409 `worktree_missing`。bridge 的启动路由只使用已持久化的 code run worktree，忽略请求体里的 `cwd`，因此不能借终端 API 在任意目录启动 shell。
8. **环境**：owner 使用最小环境（`PATH`、`HOME`、`TMPDIR`、`LANG`、`PYTHONDONTWRITEBYTECODE`），交互 shell 由 `terminal._minimal_env` 再构造最小环境；调用方环境中的 API key/token 不会传入 PTY，也不会落盘。

bridge 对外的兼容接口保持原路径：

| 方法与路径 | 行为 |
|---|---|
| `POST /code/runs/{id}/terminal` | body `op`: `start`、`list`、`attach`、`read`、`input`、`resize`、`stop`；旧响应字段 `terminal`、`terminals`、`cols`、`rows`、`alive` 保持 |
| `GET /code/runs/{id}/terminal?cursor=N&wait=W&terminalId=...` | 增量读取；响应 `{"terminal": ...}` 与旧接口兼容 |
| `GET /code/runs/{id}/terminals` | 列出仍可接管的终端 |

旧 `workbench.html` 与 React Workbench 共用上述 `/code/runs/{id}/terminal*` 路由，bridge 内部统一经 `_workbench_terminal_*` 适配层：只要 `session_host.py` 与 POSIX PTY 可用，`start/list/attach/read/input/resize/stop` 全部走 session host 托管路径，不因调用的是旧入口还是新入口而分叉。仅在 `session_host.py` 缺失或平台不支持 PTY 时才回退旧 `terminal.TerminalManager`；已经托管过的终端若 owner 丢失会明确返回 `terminal_lost`，不会静默降级成新的非托管 shell。

所有终端路径仍只接受浏览器会话，且位于 code run 路由下。`stop` 在宿主无法确认停止时返回 502 `stop_unconfirmed` 并附 `stopProof`；旧字段成功响应仍包含 `ok: true` 与 `alive: false`。`tests/test_workbench_session_host.py` 覆盖托管生命周期与 bridge/session-host 重启 reattach，`tests/test_workbench_terminal_compat.py` 额外覆盖旧接口统一托管及 session host 不可用时的 `TerminalManager` 回退。

**reattach 边界**：

- bridge 或 session-host daemon 的重启/崩溃不影响仍存活的 PTY owner，warm reattach 成立；
- 若 owner 本身被杀死（例如管理员清理或崩溃），shell 可能仍在也没有控制端点，宿主会将元数据标为 `lost` 并返回 `terminal_lost`，不会谎称已接管；
- 停止证明会检查停止瞬间仍能沿父子关系捕获的 shell 后代；若后代已主动脱离进程树（例如 shell 退出后由系统重新托管或自行 `setsid`），宿主无法保证发现或清理它。此限制与普通命令会话的进程组边界一致。

## 11. 安全边界

- **仅 loopback + token**：daemon 与每个 PTY owner 都只绑定 `127.0.0.1`；除健康/关闭外所有 `/sessions*`、`/pty*` 与 owner 控制端点强制鉴权，使用 `hmac.compare_digest`。本模块不提供远程 TLS/多租户认证，远程暴露必须由上层另行封装。
- **私有状态目录**：目录 0700，连接信息、锁、元数据、日志、退出证据、临时 spec 均 0600；PTY owner 的每次会话 token 只存于对应 `pty/<terminalId>.json`，不进入公开响应、日志或错误体。
- **token 不扩散**：daemon token 只存 `daemon.json`；PTY owner token 只存 0600 元数据；两者均不会出现在 daemon.log、HTTP JSON、会话元数据公开字段、CLI 输出或 `ensure_daemon()` 返回中。
- **env 不持久化**：请求中的 `env` 仅用于该次命令进程；daemon 会把请求 `env` 合并到子进程基础环境上，但不会写入 `sessions/*.json`、`daemon.log` 或 HTTP 状态。启动瞬间的 spec 可能含 `env`，权限为 0600，wrapper 在启动命令前立即 `unlink`；测试会断言 `specs/` 被清空。
- **原始命令不落盘**：元数据只保存 `sha256` 摘要 `commandPreview`，不保存原始 command。
- **请求边界**：最大 1 MiB JSON 体；无效 JSON 返回 400；`cwd` 必须是目录；未知会话返回 404；无效/越权请求不写 daemon.log。
- **命令输出由子进程控制**：日志记录子进程 stdout/stderr；调用方仍应避免让子进程主动打印密钥。
- **本地调用方信任边界**：session host 的通用 `/pty/start` 接受任意已存在目录 `cwd`；Workbench 的 worktree 约束由 bridge 在启动前用持久化 code run 解析并覆盖 `cwd` 实施。能读取状态目录中 0600 凭据的同 OS 用户即可控制宿主，因此它不能替代操作系统账户隔离。

## 12. 测试

测试全部使用 `tempfile` 临时状态目录，自动结束 daemon 与会话进程，不访问默认 `~/.agent-office`。

```bash
# 宿主单测（覆盖鉴权、并发 ensure、增量 UTF-8 日志、幂等、stop/release、
# SIGKILL 恢复、daemon 宕机超时、敏感 env、PID 复用防护、CLI 等）
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_session_host -v

# bridge 协调者真实进程测试（session_host 执行、SIGKILL warm reattach、
# delivering 队列恢复、停止证明、旧数据回退、非零退出/超时）
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_coordinator_session_host -v

# Workbench PTY / bridge 重启接管 / 文件写边界真实进程测试
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_workbench_session_host -v

# Python 3.9 语法检查（把 pyc 放到临时缓存，避免污染工作树）
PYTHONPYCACHEPREFIX=/tmp/ao-session-host-pycache \
  python3 -m py_compile session_host.py tests/test_session_host.py \
  tests/test_coordinator_session_host.py terminal.py \
  tests/test_workbench_session_host.py

# 仓库既有门禁（不修改既有文件）
bash scripts/check.sh
```

## 13. 已知限制

- **Worker runner 尚未整体迁入**：`bridge.py` 的 `_run_coordinator_turn` 与 Workbench PTY 已使用本模块；worker runner 的普通命令执行仍按既有 runner/code workspace 路径运行。
- **仅 POSIX**：macOS 使用 `libproc`，Linux 使用 `/proc/<pid>/stat`，`ps` 为兜底；当前验证环境为 macOS，Linux/Windows 未作为运行验证目标。
- **PTY 仍为轮询读取**：Workbench PTY 支持输入、resize、有界滚动缓冲与 `read`/`wait` 长轮询，但尚无 SSE/WebSocket 推送；普通命令会话的 stdin 仍为 `/dev/null`。
- **无结构化 Agent resume（S2-2）**：每轮协调者仍是新进程，通过 `AGENT_OFFICE_PROMPT` 与 handoff 重建上下文；尚未实现 provider 原生 session resume/续聊。
- **日志上限策略保留头部**：超过 4 MiB 后丢弃后续字节并设置 `logTruncated`，不是滚动保留尾部；`eof` 是当前文件末尾而非会话终态。
- **协调者原始输出上限**：bridge 内存中用于解析/thread 的脱敏输出上限沿用 600000 字符；完整宿主机日志可保留至 4 MiB，但 transcript 展示仍受现有读取窗口限制。
- **`exited_unknown` 不可逆推出退出码**：缺失 `exit.json` 时只能诚实给出 `null`；即使 `stop` 后续确认进程已不在，也不会编造退出码。
- **脱离进程组的后代**：停止以命令的 `pgid` 为单位并轮询确认该组消失；若后代自行调用 `setsid` 脱离该进程组，宿主无法保证发现或清理它。
- **PTY 停止后元数据保留**：停止后的终端快照与 `stopProof` 保留在 `pty/<terminalId>.json` 供对账；当前没有自动清理/归档，长期使用会持续增长。
- **PID 身份读取依赖平台接口**：若 `procStart` 无法读取，会保守标记 `running_unverified` 并拒绝进行不可验证的停止，不会猜 PID 归属。
- **daemon 不可达时回退旧恢复**：若 bridge 重启时 session_host daemon 不在且未自动启动，协调者恢复按旧路径重新入队，无法从仍存盘的 metadata 接管；对运行中会话属于保守回退，不保证不重复执行。
- **无会话删除/压缩 API**：`release` 只隐藏并从默认列表过滤，不删除日志和证明；状态目录会持续增长，需要上层另行制定归档策略。
- **无内置重试/熔断/编排语义**：任务依赖、恢复策略、Agent 结构化会话与模型续聊不在本模块范围内。
