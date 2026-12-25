# 数据与日志瘦身（retention.py）

本地优先工作台长期运行后，`~/.agent-office/orchestration.json` 与 `~/.agent-office/code/logs/*.log`（及其 `*.log.N` 轮转备份）会持续变大。`retention.py` 提供一套标准库模块：state 只归档不丢行，日志先轮转、旧日志先打包校验再移除原文件，用于有界地控制磁盘占用，同时保证仍在使用中的 Run / 任务引用完整。

## 公开函数

| 函数 | 作用 |
|---|---|
| `archive_orchestration_state(state_dir, policy=None, dry_run=False, now=None)` | 读取 `<state_dir>/orchestration.json`，把超出保留策略的旧已结束/已归档/已移除 Run 及其独占的 tasks / dispatches / messages / gates / queue / handoffs 行归档到 `<state_dir>/archive/orchestration-<timestamp>.json`（0600、原子写、目录 0700）；主文件原子替换，活跃 Run 及其引用完整保留；损坏 JSON 不改动并抛出 `CorruptOrchestrationError`；`dry_run=True` 不写任何文件，只返回报告。 |
| `rotate_log_file(path, max_bytes, backups=3)` | 对单个普通日志文件做有界轮转（`.1` / `.2` / `.3`），保持 0600 权限；未超过上限、缺失、空文件、符号链接均安全跳过；原子 rename。 |
| `prune_log_dir(log_dir, max_bytes, backups=3, patterns=("*.log",))` | 遍历日志目录（仅普通文件，跳过符号链接/目录，最多 `MAX_LOG_FILES=500` 个），逐个调用轮转并返回报告。 |
| `archive_old_logs(log_dir, archive_dir, *, keep_files=120, archive_days=14, patterns=("*.log",), now=None, dry_run=False)` | 按数量 + 天数把旧普通日志及其数字轮转备份（`*.log.1` / `.log.2` …）打包为 `<archive_dir>/logs-<UTC>.tar.gz`；写入 `*.tmp`、重新打开校验成员数量/名称/字节大小通过后才 `unlink` 原文件；`dry_run=True` 只给出 `wouldArchive` / `wouldArchiveBytes` / `plannedArchivePath`，不创建目录、不写文件、不删文件。 |
| `apply_retention(state_dir, log_dir=None, policy=None, now=None, dry_run=False)` | 组合 state 归档 + 日志轮转 + 旧日志归档；单步失败写入 `errors` 不阻断其它步骤，归档校验失败时绝不删除原日志。 |

## 默认策略（`DEFAULT_POLICY`）

- `keepRuns`: 80 —— 保留最近 80 个 Run；仅归档已结束/已归档/已移除且没有活跃协调器或运行中派发的 Run。
- `keepTasks`: 2000，`keepDispatches`: 2000，`keepMessages`: 5000，`keepQueue`: 5000。
- 引用完整性：被保留任务引用的 dispatch、被保留派发引用的 task、消息的 `taskId` / `dispatchId` / `threadId` / `parentMessageId` 等引用如无法判定安全，会保守保留并计入 `skipped` / `skipReasons`，不会产生悬空引用。
- 日志：`logMaxBytes`: 5 MiB，`logBackups`: 3，`maxLogFiles`: 500。
- 旧日志归档：`logKeepFiles`: 120，`logArchiveDays`: 14。`logKeepFiles=0` 关闭按数量归档，`logArchiveDays=0` 关闭按天数归档；两者都为 0 时不归档（与 v2.20.0 行为一致）。别名 `log_keep_files` / `logArchiveKeep` 与 `log_archive_days` / `logMaxAgeDays` 也可用。

## 旧日志归档

`~/.agent-office/code/logs` 中 `cr-*-agent.log` 等单个 Run 日志通常在 1–5 MB，低于 `logMaxBytes=5MB` 所以不会被轮转，长期累积；超过 `logMaxBytes` 的日志会被轮转成 `*.log.1` / `.log.2` … 备份。`archive_old_logs` 提供独立的归档通道，归档候选 = 匹配 `logPatterns`（默认 `*.log`）的普通日志 + 它们的数字轮转备份（`*.log.1` / `.log.2` …）；默认保留最新 **120** 个候选，并额外把 `mtime` 早于 `now - 14 天` 的候选（即使在前 120 个内）纳入归档：

- 排序规则：`mtime` 降序，同一 `mtime` 按文件名升序。前 `logKeepFiles` 个为保留，其余归档；`logArchiveDays > 0` 且 `mtime < now - logArchiveDays * 86400` 的候选也归档。
- 候选匹配：文件名匹配任一 `logPatterns`，**或** 形如 `<base>.<正整数>` 且 `<base>` 匹配任一 pattern（等价于切出最后一个 `.` 后其后缀全为 ASCII 数字且 `int(suffix) >= 1`）。因此 `cr-x-agent.log.1` / `.log.2` 等轮转备份会被纳入归档；`.log.0`、`.log.tmp`、`.log.bak`、`.log.1.gz` 不算。符号链接、目录、非普通文件与不匹配文件仍跳过。
- 轮转函数本身不变：`prune_log_dir` / `rotate_log_file` 仍只作用于匹配 `logPatterns` 的文件，不会把 `.log.1` 再轮转成 `.log.1.1`。
- 归档位置：`<state_dir>/archive/logs-<UTC YYYYMMDDTHHMMSSZ>.tar.gz`（默认即 `~/.agent-office/archive/logs-<stamp>.tar.gz`，同秒重名递增 `-1` / `-2` 后缀）；归档目录 0700、文件 0600。
- 安全流程：先写同目录 `*.tmp`，`tarfile.open(..., "w:gz")` 且 `arcname` 仅用文件名（防路径穿越）；关闭后**重新打开归档校验**：成员数量 == 预期文件数、成员名集合一致、每个成员为普通文件且 `size == 原文件 lstat().st_size`。校验通过后才 `os.replace` 原子落盘并逐个 `os.unlink` 原文件。
- 失败安全：写入或校验失败时不删除任何原文件，清理残留 `*.tmp`，返回 `ok=False` 与 `errors` / `errorDetails`（`stage: "log_archive"`，`code: "log_archive_failed"` 或 `"log_archive_verify_failed"`）。单个原文件删除失败时继续删除其余已校验文件，并在 `errors`、`errorDetails`（`log_archive_unlink_failed`）及 `files[].removed` 中如实反映。
- `dry_run=True`：不创建归档目录、不写 tar、不删文件；返回 `wouldArchive`、`wouldArchiveBytes`、`plannedArchivePath`（以及 `files[].action = "would_archive"`）。`apply_retention` 顶层汇总为 `logsArchived` / `logsWouldArchive` / `logsArchivedBytes` / `logsWouldArchiveBytes` / `logArchivePath`，且 `totalBytesBefore` 计入待归档/已归档原文件字节、`totalBytesAfter` 计入实际生成的 tar.gz 大小（dry_run 不计）。
- `apply_retention` 中每个日志目录先执行原轮转（`_prune_log_dir_impl`），再执行归档；归档报告挂在 `logs[i].archive`，异常被隔离到顶层 `errors` / `errorDetails`，不阻断 state 归档与轮转。
- 环境变量（`retention_service`）：`AO_RETENTION_LOG_KEEP_FILES`（默认 120）、`AO_RETENTION_LOG_ARCHIVE_DAYS`（默认 14），`0` 可分别关闭对应规则；`lastReport` / `/data/retention` 返回 `logsArchived`、`logsWouldArchive`、`logArchiveBytes`、`logArchivePath`。

### 恢复方法

归档文件是标准 gzip 压缩 tar，直接解包回日志目录即可（建议先解到临时目录确认）；tar 内成员名保持原文件名（轮转备份同样是 `cr-example-agent.log.1`、`.log.2` 这样的原名，不会改名或合并）：

```bash
# 预览归档内容
tar -tzf ~/.agent-office/archive/logs-20261218T120000Z.tar.gz
# 恢复到日志目录（按需挑选成员，避免覆盖正在写入的同名日志）
mkdir -p /tmp/ao-logs-restore
tar -xzf ~/.agent-office/archive/logs-20261218T120000Z.tar.gz -C /tmp/ao-logs-restore
cp -n /tmp/ao-logs-restore/cr-example-agent.log ~/.agent-office/code/logs/
cp -n /tmp/ao-logs-restore/cr-example-agent.log.1 ~/.agent-office/code/logs/
```

在确认 tar 内容无误之前，不要手动删除归档文件；原文件只有在归档校验通过后才会被移除。

## 接线说明（主线程 / 后续）

`retention.py` 及调度封装 `retention_service.py` 已交付并带临时目录单测；`bridge.py` 在抽出 timeline HTTP 路由后腾出行预算，启动时会自动启动后台调度线程（默认初始延迟 300s、每 21600s 一次，默认启用，可用 `AO_RETENTION_ENABLED=0` 关闭；默认策略 keepRuns=80 对当前真实 state 不会产生归档）。同时提供浏览器会话鉴权接口：`GET /data/retention` 查看配置/存储体积/上次报告，`POST /data/retention/run` `{dryRun?: true}` 预览或 `{confirm: true}` 执行归档/轮转（在 `ORCHESTRATION.lock` 内执行并在 `changed` 时重新加载状态）。早期接线说明保留如下：

```python
import retention

def _retention_loop():
    while True:
        time.sleep(interval_seconds)
        if not ORCHESTRATION:
            continue
        with ORCHESTRATION.lock:
            report = retention.apply_retention(
                STATE_DIR, STATE_DIR / "code" / "logs", policy=policy)
            if report.get("state", {}).get("changed"):
                ORCHESTRATION.data = ORCHESTRATION._load()
                ORCHESTRATION._save_version += 1
```

- 在 `ORCHESTRATION.lock` 内执行 state 归档并在 `changed` 时重新加载，避免运行中的 bridge 用内存旧数据覆盖归档结果。
- 建议环境变量：`AO_RETENTION_ENABLED=0` 关闭；`AO_RETENTION_DRY_RUN=1` 只做干跑；`AO_RETENTION_INTERVAL_SEC=21600` 控制周期；其余 `AO_RETENTION_KEEP_RUNS` / `..._KEEP_TASKS` / `..._KEEP_DISPATCHES` / `..._KEEP_MESSAGES` / `..._KEEP_QUEUE` / `..._LOG_MAX_BYTES` / `..._LOG_BACKUPS` / `..._MAX_LOG_FILES` / `..._LOG_KEEP_FILES` / `..._LOG_ARCHIVE_DAYS` 覆盖默认策略。旧 agent 日志默认保留最新 120 个 / 14 天，其余归档到 `<state_dir>/archive/logs-<UTC>.tar.gz`；升级后首次执行前建议先 `POST /data/retention/run` `{dryRun: true}` 预览会归档哪些文件。
- 在自动接线之前，可以在 bridge 停止时手动对临时副本或真实状态先跑 `dry_run=True` 预览收益，再决定是否执行。

## 验证

```bash
python3 -m py_compile retention.py retention_service.py \
  tests/test_retention.py tests/test_retention_service.py
python3 -m unittest tests.test_retention tests.test_retention_service -v
bash scripts/check.sh
```
