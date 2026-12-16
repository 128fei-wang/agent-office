# 数据与数据源验证

`health_check.py` 提供只读、可复用的数据验证与数据源验证能力，`scripts/verify-data.py` 是对应的命令行入口。入口面向日常排查、自动化测试与次日 08:00 全量验证，不会修改或创建 state 目录中的文件。SQLite 检查只在系统临时目录中的副本上执行，不直接打开原数据库。

## 使用方式

```bash
# 人类可读摘要
python3 scripts/verify-data.py --state-dir ~/.agent-office

# 纯 JSON，适合脚本与全量验证存档
python3 scripts/verify-data.py --state-dir ~/.agent-office --json

# 指定假 HOME / 临时 state（测试与隔离验证）
python3 scripts/verify-data.py \
  --state-dir /tmp/ao-state \
  --home /tmp/ao-home \
  --json

# 严格模式：存在 warn 时退出码为 1
python3 scripts/verify-data.py --state-dir ~/.agent-office --strict

# 跳过 Git 探测（仍检查 workspace 路径）
python3 scripts/verify-data.py --state-dir ~/.agent-office --skip-git

# 显式开启 provider 端点 TCP 可达性探测（默认关闭）
python3 scripts/verify-data.py --state-dir ~/.agent-office --check-network

# 可选：检查正在运行的 bridge
python3 scripts/verify-data.py \
  --state-dir ~/.agent-office \
  --bridge-url http://127.0.0.1:8787

python3 scripts/verify-data.py --help
```

`--bridge-url` 会请求 `GET <bridge-url>/health`，校验 `ok=true` 与 `version`。若环境变量 `AGENT_OFFICE_SESSION_TOKEN` 存在，会把它放入 `X-Agent-Office-Session` 请求头；值不会被打印或写入报告。没有 token 时仍会执行 `/health`。

回归测试：

```bash
python3 -m unittest \
  tests.test_health_check \
  tests.test_data_health_api \
  tests.test_data_health_depth -v
```

## 报告与退出码

顶层结构与 `health_check.collect_report()` 契约保持一致：

```json
{
  "generatedAt": "2026-12-16T00:00:00Z",
  "version": "1",
  "overall": "ok",
  "data": {
    "status": "ok",
    "checks": [],
    "counts": {"ok": 0, "warn": 0, "error": 0, "skip": 0, "total": 0},
    "summary": ""
  },
  "sources": {
    "status": "ok",
    "checks": [],
    "counts": {"ok": 0, "warn": 0, "error": 0, "skip": 0, "total": 0},
    "summary": ""
  }
}
```

每个检查项包含 `id`、`status`（`ok`/`warn`/`error`/`skip`）、`summary`，可选 `details`。`overall` 与分段 `status` 只取 `ok`/`warn`/`error`；全部为 `skip` 不算错误。

CLI 退出码：

- `0`：`overall=ok`；或非 `--strict` 模式下仅有 `warn`。
- `1`：`overall=warn` 且启用 `--strict`。
- `2`：`overall=error`、验证执行异常或参数用法错误。

`--json` 模式下 stdout 只有 JSON；诊断日志只写 stderr。`--help` 与参数错误由 argparse 输出到 stderr/stdout。

## 数据验证项

数据验证只读解析以下 state 文件：

- `<state-dir>/orchestration.json`（真实 orchestration store 路径）
- `<state-dir>/code-workspaces.json`（Code Workspace store）
- `<state-dir>/agent-office.db` 及存在的 `-wal`、`-shm`、`-journal`（仅复制到临时目录后检查）
- `<state-dir>/bridge-state.json`
- `<state-dir>/remote-hosts.json`
- `<state-dir>/evidence.json`、`evidence.anchor`、`evidence.key`（仅存在性与 JSON 解析）
- `<state-dir>/browser-session.token`（只用于权限检查与泄露扫描，值不输出）
- `<state-dir>/backups/`（信息性清单统计，不存在不报错）
- state 目录下的 JSON/文本/日志片段（泄露扫描，二进制数据库跳过）

检查包括：

1. **文件发现与解析**：文件不存在时返回 `skip`；JSON 损坏时返回 `error`，仅包含文件名、行列号与解析错误类型，不回显文件内容或密钥。
2. **Orchestration 完整性与不变量**
   - `runs`、`tasks`、`dispatches`、`messages`、`gates`、`handoffs` 及 queue 条目 ID 唯一。
   - Run 状态（当前代码为 `ready`/`running`/`paused`/`done`）、Task 状态、Dispatch 状态、Gate 状态与队列消息状态合法。
   - Task 的 `deps`/`parentTaskId`/`parentDispatchId`/`winnerDispatchId`/`dispatchIds`、Dispatch 的 `taskId`/`parentDispatchId`/`retryOf`/`continuedFromDispatchId`/`handoffId` 等引用存在且属于同一 Run。
   - 真实 schema 没有独立 `activeRun` 字段；当前 Run 由 `coordinatorBindings` 推导，因此校验 bindings 指向现有 Run。若文件额外带 `activeRun`，也做存在性校验。
   - 消息的 `parentMessageId`/`threadId`/任务与 Dispatch 引用合法；队列消息的 `target`（`coordinator` 或现有同 Run Dispatch）、`deliveryTaskId` 等引用合法。
   - Gate 的 `runId`/`taskId`/`dispatchId`/`parentDispatchId` 有效；`open` 不得带解决字段，`resolved` 必须有 `resolution`/`resolvedAt`/`resolvedBy`；Task 的 `gateOpen` 与 open gate 一致。
   - 非空时间戳字段（`*At`/`*_at`）可按 ISO-8601 或 Unix epoch 解析。
   - Coordinator session 字段形状：session ID、状态枚举、布尔值、退出码、游标、时间顺序等。
   - 活跃 runs/tasks/dispatches、队列消息与 open gates 只读计数。
3. **Code Workspace**
   - `workspaces`/`runs`/`setupRuns` ID 唯一，Run 的 `workspaceId`、`parentRunId` 与 setup marker 引用有效。
   - Run 状态、项目模式、worktree 模式、分支与基分支、时间戳合法。
   - worktree 路径为绝对路径；新建 worktree 应位于 AO 默认目录或其 children 目录，`reuse` 允许已有登记路径，folder 模式应与 workspace 路径一致。
   - 活跃运行进程 PID 仅做只读身份检查（复用 `code_workspace.pid_liveness` 的安全逻辑），不发送信号、不杀进程；进程已退出、PID 复用或身份不可读时告警。
   - 孤儿 worktree 目录检测复刻 `CodeWorkspaceStore.list_orphan_worktree_directories()` 的只读逻辑，检测 `code/worktrees` 与各 worktree 下 `.agent-office/children` 中未被 state 引用的目录。
   - 活跃 run 共用同一 worktree 或分支时告警。
4. **SQLite 数据库完整性**
   - `agent-office.db` 不存在时返回 `skip`。存在时先流式复制数据库及存在的 `-wal`、`-shm`、`-journal` 到 `tempfile.TemporaryDirectory()`（不位于 state 目录），再在临时副本上使用 `sqlite3` 连接、`PRAGMA query_only=ON`、5 秒 busy timeout 与最长 10 秒的查询进度超时执行 `PRAGMA quick_check`。
   - 输出 `journal_mode`、应用表数量（排除 `sqlite_*` 内部表）、所有应用表总行数、数据库大小、伴随文件数量与安全检查结果；不输出表名、列名、行内容、SQL 或原始异常信息。
   - 数据库及伴随文件总量超过 200 MiB 或校验超时返回 `warn` 并跳过；复制、打开、损坏或 `quick_check` 未通过返回 `error`。临时目录在正常返回和所有异常路径上都会清理。
   - 只验证 SQLite 文件结构完整性，不验证业务行含义、事件链或证据链。
5. **bridge-state.json**
   - 不存在时返回 `skip`；超过 50 MiB 时返回 `warn` 并跳过解析；非法 UTF-8、JSON 损坏或顶层不是对象时返回 `error`。
   - 正常时只报告 `sizeBytes`、顶层键数量与顶层值的类型计数（对象/数组/字符串/数字/布尔/null），不输出键名、值或业务内容，也不假定未知业务不变量。
6. **remote-hosts.json**
   - 不存在时返回 `skip`；超过 50 MiB 时返回 `warn`。JSON 损坏或顶层不是对象时返回 `error`。
   - 按 `remote_hosts.py` 的真实持久化形状检查可选字段：`version` 为整数、`server` 为对象、`pairingCodes`/`devices`/`sessions`/`hosts`/`pendingPairings` 为数组、`projectSetups`/`relayJobs` 为对象。未知字段允许存在，空对象也合法，不要求特定业务内容。
   - 已知字段类型不符时返回 `error`，只输出不符数量与顶层类型计数；不输出任何 token、URL、路径、主机详情、设备详情或密钥。
7. **evidence 文件**
   - 当 `evidence.json` 与 `evidence.anchor` 都不存在时返回 `skip`（bridge 启动时可能只预创建 `evidence.key`，不视为错误）。
   - 存在任一 JSON 文件时，只检查 `evidence.json`、`evidence.anchor` 是否为可解析的 JSON 对象，以及 `evidence.key` 是否为普通文件。缺失、损坏、超限或无法读取返回 `warn`，不返回 `error`。
   - 不读取或输出 `evidence.key` 内容，不验证 HMAC 签名、哈希链、序号、锚点一致性或证据业务含义。
8. **密钥泄露扫描**
   - 仅收集 `providers.json`、`browser-session.token`、`remote-hosts.json` 中的明文密钥值及环境变量中的 token，用于在 state 文本/日志文件中做存在性匹配；值不进入报告。
   - 发现匹配时仅报告脱敏后的文件路径与数量，状态为 `error`。
   - 不扫描 `providers.json`、`browser-session.token`、`remote-hosts.json` 本身，避免把应保存密钥的配置误报为泄露；跳过二进制文件、符号链接和超过 5 MiB 的文件。
9. **权限与备份**
   - `browser-session.token` 非 `0600` 或 state 目录权限宽于 `0700` 时告警。
   - `backups/` 不存在时返回 `skip`，不计入错误。存在时递归统计普通文件数量、总大小与最新修改时间（UTC），跳过符号链接；不读取备份内容，不输出文件名或路径。
   - `backups/` 不可读、部分遍历失败或不是目录时返回 `warn`。清单只用于提示，不验证备份可恢复性。

## 数据源验证项

### providers.json

路径规则与 bridge 实际布局一致：

1. 优先 `<state-dir>/providers.json`。
2. 若不存在，再回退 `<home>/.agent-office/providers.json`。
3. 不读取 `BRIDGE_PROVIDERS` 环境变量，也不猜测其他目录，避免临时 state 误读无关配置。

支持 bridge 实际接受的两种形状：直接以 provider id 为键的对象，或 `{"providers": {...}}`。检查：

- JSON 可解析、顶层与 provider 条目为对象；`baseUrl` 为空/省略是合法的（运行时由 bridge 回退内置目录或环境端点），非空时必须是 http(s) URL；`model`/`name` 若存在则为字符串。
- 文件权限必须为 `0600`（不符告警）；所在目录权限建议 `0700`（宽于建议告警）。
- 只输出 provider 数量、脱敏 id/名称与 `scheme://host[:port]`；不输出 API key、原始 baseUrl 路径/查询/userinfo。
- `apiKey` 为空或明显占位值计入 `placeholderKeyCount`，绝不打印值；仅当所有 provider 都没有可用 key 时告警。

### 本机 Agent

- 复用 `local_agents.py` 的候选列表与路径探测函数，只执行 `--version`（超时 2.5 秒），不启动模型、不发送 prompt。
- 输出发现的 agent 名称、命令路径、可执行性与版本；未找到任何 agent 返回 `skip`，不计错误。
- 找到但不可执行或版本探测失败返回 `warn`。

### 工作区与 Git

- 对 `code-workspaces.json` 中登记的 workspace 路径逐一检查存在且为目录。
- `projectMode=folder` 的非 Git 目录允许；`projectMode=git` 使用短超时（3 秒）只读执行 `git rev-parse --show-toplevel`、`git remote -v`、`git symbolic-ref`、`git worktree list --porcelain`，并设置 `GIT_OPTIONAL_LOCKS=0` 与 `GIT_TERMINAL_PROMPT=0`。
- 缺失路径：被活跃运行引用时为 `error`，否则为 `warn`。非 Git 目录但 workspace 模式为 `git` 时同样按是否被活跃运行引用分级。
- remote URL 会去除 userinfo、query 与 fragment；例如 `https://user:secret@example.com/repo.git` 只输出 `https://[redacted]@example.com/repo.git`。
- 输出当前分支、远端脱敏列表、Git worktree 数量与 state 对账结果；Git 中重复检出同一分支、活跃 run 的 worktree 未登记、AO 默认目录中的孤儿 worktree 都会告警。
- `--skip-git` 跳过所有 Git 命令，但仍检查 workspace 路径。

### 可选网络探测

- 默认不联网。`--check-network` 仅对从 providers 配置提取的 http(s) 端点做 DNS 解析与 TCP 连接，超时不超过 3 秒。
- 不发送 HTTP 请求、Authorization 或 API key；失败只产生 `warn`。
- 测试使用默认关闭或 localhost 临时端口，绝不访问真实外部网络。

### 可选 bridge 健康检查

- `--bridge-url` 请求 `GET /health`，校验 `ok=true` 与 `version`。HTTP 错误、连接失败或非法响应为 `error`；bridge 在线但返回 `stateError` 时为 `warn`。
- 不自动读取 `browser-session.token` 文件作为请求 token，只使用环境变量 `AGENT_OFFICE_SESSION_TOKEN`。

## 安全与脱敏承诺

- 工具本身对被检查的 state 目录、仓库和本机 Agent 完全只读；不创建文件、不写回 state、不修改或删除进程。
- SQLite 只以只读方式复制到系统临时目录，原数据库及 `-wal`/`-shm`/`-journal` 不会被 `sqlite3` 打开写入、`chmod` 或改动 mtime；临时副本通过 `TemporaryDirectory` 在返回或异常时自动清理。
- 深度 JSON 读取有显式字节上限（`bridge-state.json`、`remote-hosts.json`、`evidence.json`/`evidence.anchor` 为 50 MiB），超过上限时跳过解析并告警，不继续读取文件内容。
- 不导入 `bridge.py`，避免其模块级初始化或恢复逻辑写入真实 state。
- 报告与人类输出对已知密钥值、URL userinfo、查询串 token、Bearer/Authorization 形态做递归脱敏。
- 默认不显示 `providers.json`、`orchestration.json` 或日志原文；异常信息只保留文件名/行列号/异常类型。新增 SQLite、bridge-state、remote-hosts、backups 与 evidence 检查不输出绝对 state 路径、表名、行内容、备份文件名、token、URL 或主机详情。
- 测试仅使用 `tempfile`、假 HOME、假 PATH、临时 Git 仓库和 localhost 临时 HTTP server，不读取真实 `~/.agent-office`。

## 公开 API

```python
import health_check

report = health_check.collect_report(
    "/tmp/ao-state",
    home="/tmp/ao-home",
    check_network=False,
    workspace_root=None,
)
print(health_check.render_human(report))
```

- `collect_report(state_dir, home=None, check_network=False, workspace_root=None) -> dict`
  - `workspace_root` 可选：额外检查一个或多个工作区路径（API 扩展，不改变 state 内登记项）。
- `browser_report(report, max_checks=60, max_text=500) -> dict`：纯函数，将完整报告投影为浏览器可安全使用的脱敏结构，不读盘、不修改输入。
- `render_human(report) -> str`
- `collect_report_with_options(...)`：CLI 使用的扩展入口，支持 `skip_git`、`bridge_url`。
- `verify_bridge_health(bridge_url)`：可选 bridge `/health` 单项检查。
- `make_error_report(message)`：CLI 级异常时构造安全错误报告。
- `exit_code_for_report(report, strict=False)`：与 CLI 一致的退出码计算。

## 未覆盖与局限

- SQLite 检查只做 `quick_check` 与物理表/行计数，不验证业务行含义、事件/证据链或外键业务一致性。
- 在不持有 SQLite 写锁的前提下依次复制数据库与伴随文件；若 bridge 正在高频写入，副本可能对应非原子瞬时快照并出现误报，健康检查不会为此锁定或修改源文件。
- `bridge-state.json` 与 `remote-hosts.json` 只做 JSON 解析、顶层类型或已知字段容器形状检查，不深入校验全部业务不变量；remote-hosts 中的 token/URL/路径/主机详情不进入报告。
- `evidence.json`/`evidence.anchor` 只做存在性与 JSON 对象解析，不读取 `evidence.key` 内容，不验证 HMAC 签名、哈希链、锚点一致性或回执真实性。
- `backups/` 只统计文件数量、总大小与最新时间，不读取备份内容，也不验证备份可恢复性。
- 不验证 `missions.json`、`people.db` 或旧前端兼容状态。
- 不执行真实模型、Agent prompt 或桥接写操作；本工具不是功能 E2E。
- Git 分支占用检测依赖本机 `git` 与 3 秒短超时；仓库很大或网络文件系统很慢时可能跳过并给出告警，不会无限等待。
- `--check-network` 只验证 TCP 可达性，不代表 TLS、认证、模型或业务接口真实可用。
- PID 检查与进程运行之间存在天然竞态：检查瞬间退出可能产生 `warn`，不会改动任何进程状态。
- 泄露扫描按已知密钥值和文本文件进行；无法发现未知凭据、加密内容或二进制数据库中的密钥副本。

## 浏览器 API：GET /data/health

bridge 提供只读接口 `GET /data/health`，供系统健康面板和自动化验证使用。它与
`scripts/verify-data.py` 共用 `health_check.collect_report()` 的检查结果，但只返回经过
`health_check.browser_report()` 白名单投影后的脱敏报告。

### 鉴权与响应

该接口要求浏览器会话，与 `/code/workspaces` 一致。浏览器使用
`X-Agent-Office-Session` 请求头；`request_gate()` 也支持同一个
`browser-session.token` 的 `session` 查询参数。不要用公共 `/health` 的匿名方式调用。

```bash
curl -s \
  -H "Origin: http://127.0.0.1:5173" \
  -H "X-Agent-Office-Session: <browser-session-token>" \
  http://127.0.0.1:8787/data/health
```

- 无会话或错误会话：HTTP `401`，响应为
  `{"error":"browser session required","code":"unauthorized"}`。
- 检查执行成功但报告中有 `warn`/`error`：HTTP 仍为 `200`，`ok` 为 `true`；
  UI 应以 `report.overall`、`report.data.status`、`report.sources.status` 判断健康度。
- `health_check` 不可用或收集过程异常：HTTP `503`，扁平错误为
  `{"error":"data health check is unavailable","code":"data_health_unavailable"}`，
  不回传堆栈或本地路径。
- 公共 `GET /health` 行为不变，仍无需浏览器会话。

固定响应结构为 `{"ok": true, "report": {...}}`：

```json
{
  "ok": true,
  "report": {
    "generatedAt": "2026-12-16T00:00:00Z",
    "version": "1",
    "overall": "ok",
    "data": {
      "status": "ok",
      "checks": [
        {
          "id": "data.orchestration.file",
          "status": "ok",
          "summary": "orchestration.json JSON 可解析"
        }
      ],
      "counts": {
        "ok": 1, "warn": 0, "error": 0, "skip": 0, "total": 1
      },
      "summary": "共 1 项：1 通过，0 告警，0 错误，0 跳过"
    },
    "sources": {
      "status": "ok",
      "checks": [],
      "counts": {
        "ok": 0, "warn": 0, "error": 0, "skip": 0, "total": 0
      },
      "summary": "共 0 项：0 通过，0 告警，0 错误，0 跳过"
    }
  }
}
```

### 查询参数与只读语义

- 默认不联网。只有显式传入 `network=1` 或 `network=true`（不区分大小写）时，才运行
  provider 端点 TCP 可达性探测；每个端点最多等待 3 秒，不发送 HTTP 请求、`Authorization`
  或 API key。其他值按关闭处理。
- 接口只读：不创建、修改或删除 state 文件，也不写入日志内容；Git 检查继续设置
  `GIT_OPTIONAL_LOCKS=0` 与 `GIT_TERMINAL_PROMPT=0`；SQLite 复制检查同样只读源文件并在临时目录清理副本。
- `check_network` 默认关闭，本地 Agent 检查复用 `local_agents` 的候选路径并只执行短超时
  `--version` 探测，不启动模型或修改配置。

### 脱敏承诺

`browser_report()` 采用“默认拒绝未知字段”的白名单投影：

- 保留核心 `generatedAt`、`version`、`overall`、分段 `status`/`summary`/`counts`，
  以及每项的 `id`/`status`/`summary`；中文摘要会保留并清洗、截断。
- `details` 只允许受控白名单字段：已知计数字段（如 `count`、`usableKeyCount`、
  `placeholderKeyCount`、`scannedFiles`、`secretCount`、`sizeBytes`、
  `sidecarCount`、`tableCount`、`rowCount`、`keyCount`、`shapeIssueCount`、
  `totalBytes`、`presentCount`、`jsonValidCount`、`missingCount`、
  `invalidFileCount`）、SQLite `journalMode`/`quickCheck`/`oversized`、
  `topLevelTypes` 固定类型计数、`latestAt` 固定 UTC 时间格式、权限模式、provider
  `id`/`name`、agent `id`/`name`/`version`/`available`、workspace
  `id`/`name`/状态与路径存在性布尔值、bridge `version`/`ok`。原始 `path`、`searched`、
  `remotes`、`url`、`leaks`、`issues`、`warnings`、表名、备份文件名、主机详情、
  evidence 内容及任意未知嵌套对象一律丢弃。
- 不返回绝对路径、home 路径、Windows 路径、`file://`、`~/.agent-office`、含 userinfo
  的 URL、原始 remote URL、用户名、state 日志内容/摘要、命令输出片段或 Git 错误原文。
- 字符串会按启用值、Bearer/Authorization、`apiKey`/token/secret/password 赋值、常见
  token 形状与长 base64/hex 清洗为 `[redacted]`；HTTP(S) URL 最多保留
  `scheme://host[:port]`，非 HTTP(S) URL 整体替换为 `[redacted-url]`，其余细节用白名单
  过滤。
- 每个分段最多返回 `max_checks` 项（默认 60）检查；超过时截断并追加
  `<section>.checks.truncated` 说明（容量不足时写入该分段 `summary`）。文本默认截断到
  500 字符。

### 与 CLI 的关系与限制

`scripts/verify-data.py` 面向本机排查，使用完整报告（包含路径、脱敏后的 remote 与
原始检查详情），不应直接暴露给浏览器。`GET /data/health` 只返回脱敏投影，字段更少、
适合 UI 展示与自动化断言；二者对 `overall`/分段状态与检查项的核心结论保持一致。

该接口不执行 HTTP/TLS/认证或模型调用，`network=1` 仅验证 TCP 能否连接；也不深入验证
SQLite 业务行语义、历史 transcript 或旧前端状态，亦不验证 evidence 签名或备份可恢复性。
泄露扫描只能发现提供的已知密钥值与文本文件中的副本，不能发现未知凭据或二进制内容中的
密钥。检查项截断后，完整计数仍保留在 `counts` 中；需要全部检查项时请使用本机 CLI。
