# 数据与日志瘦身（retention.py）

本地优先工作台长期运行后，`~/.agent-office/orchestration.json` 与 `~/.agent-office/code/logs/*.log` 会持续变大。`retention.py` 提供一套只归档、轮转、绝不删除文件的标准库模块，用于有界地控制磁盘占用，同时保证仍在使用中的 Run / 任务引用完整。

## 公开函数

| 函数 | 作用 |
|---|---|
| `archive_orchestration_state(state_dir, policy=None, dry_run=False, now=None)` | 读取 `<state_dir>/orchestration.json`，把超出保留策略的旧已结束/已归档/已移除 Run 及其独占的 tasks / dispatches / messages / gates / queue / handoffs 行归档到 `<state_dir>/archive/orchestration-<timestamp>.json`（0600、原子写、目录 0700）；主文件原子替换，活跃 Run 及其引用完整保留；损坏 JSON 不改动并抛出 `CorruptOrchestrationError`；`dry_run=True` 不写任何文件，只返回报告。 |
| `rotate_log_file(path, max_bytes, backups=3)` | 对单个普通日志文件做有界轮转（`.1` / `.2` / `.3`），保持 0600 权限；未超过上限、缺失、空文件、符号链接均安全跳过；原子 rename。 |
| `prune_log_dir(log_dir, max_bytes, backups=3, patterns=("*.log",))` | 遍历日志目录（仅普通文件，跳过符号链接/目录，最多 `MAX_LOG_FILES=500` 个），逐个调用轮转并返回报告。 |
| `apply_retention(state_dir, log_dir=None, policy=None, now=None, dry_run=False)` | 组合 state 归档 + 日志轮转；单步失败写入 `errors` 不阻断其它步骤，绝不删除文件。 |

## 默认策略（`DEFAULT_POLICY`）

- `keepRuns`: 80 —— 保留最近 80 个 Run；仅归档已结束/已归档/已移除且没有活跃协调器或运行中派发的 Run。
- `keepTasks`: 2000，`keepDispatches`: 2000，`keepMessages`: 5000，`keepQueue`: 5000。
- 引用完整性：被保留任务引用的 dispatch、被保留派发引用的 task、消息的 `taskId` / `dispatchId` / `threadId` / `parentMessageId` 等引用如无法判定安全，会保守保留并计入 `skipped` / `skipReasons`，不会产生悬空引用。
- 日志：`logMaxBytes`: 5 MiB，`logBackups`: 3，`maxLogFiles`: 500。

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
- 建议环境变量：`AO_RETENTION_ENABLED=0` 关闭；`AO_RETENTION_DRY_RUN=1` 只做干跑；`AO_RETENTION_INTERVAL_SEC=21600` 控制周期；其余 `AO_RETENTION_KEEP_RUNS` / `..._KEEP_TASKS` / `..._KEEP_DISPATCHES` / `..._KEEP_MESSAGES` / `..._KEEP_QUEUE` / `..._LOG_MAX_BYTES` / `..._LOG_BACKUPS` / `..._MAX_LOG_FILES` 覆盖默认策略。
- 在自动接线之前，可以在 bridge 停止时手动对临时副本或真实状态先跑 `dry_run=True` 预览收益，再决定是否执行。

## 验证

```bash
python3 -m py_compile retention.py tests/test_retention.py
python3 -m unittest tests.test_retention -v
```
