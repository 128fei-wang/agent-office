# v2.21.0 工作台作业证据（2026-12-25）

- 工作台：本机 Agent Office 2.20.0 基线 → 瘦身 S1/S2（retention 旧 agent 日志归档：按数量 120 + 按天数 14，先 tar.gz 校验再移除原文件）→ 同步部署 2.21.0；开发主会话 `ags-6aca9e97759b`（分支 `feature/v2.21.0-log-archive`，基线 `dev` `1c7055c`）。
- 任务（Claude Code Worker）：
  - T2210-1 后端 `retention.py` / `retention_service.py` / `docs/RETENTION.md` / 测试：新增 `archive_old_logs(log_dir, archive_dir, keep_files=120, archive_days=14, patterns=("*.log",), now=None, dry_run=False)` 与策略键 `logKeepFiles` / `logArchiveDays`（别名 + 校验）；归档写 `<state_dir>/archive/logs-<UTC stamp>.tar.gz`（`*.tmp` + `os.replace`、0600、`arcname` 仅文件名），写入后重开校验成员数/名称/size，通过后才 `os.unlink` 原文件；写入/校验失败不删原文件并清 tmp；单文件删除失败记录错误并继续；`apply_retention` 挂 `logs[i].archive` 并汇总 `logsArchived` / `logsWouldArchive` / `logsArchivedBytes` / `logsWouldArchiveBytes` / `logArchivePath` / `logArchiveBytes`；`retention_service` env `AO_RETENTION_LOG_KEEP_FILES` / `AO_RETENTION_LOG_ARCHIVE_DAYS` 与 `/data/retention` 字段。（`disp-27f361337308` → `a06e001`，5 文件 +1214 -11，35 项 retention 测试通过）
  - 主线程自查修正：`apply_retention` 顶层 `logArchiveBytes` = 实际归档文件大小（tar.gz），`_summary_report` 在显式提供该键时不再回退为归档原字节数。（`0c098b1`）
- 独立复验（提交 `305aa9e` 的干净 worktree）：`python3 -m unittest discover -s tests` 1258 项 OK（651.167s）；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1661 项 Vitest、lint 0 error / 0 warning、format:check、build、mock E2E + 20 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。
- 发布门禁（提交 `840b13a`）：`ROUNDS=3 ... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.21.0)` **3/3 轮**一次通过（12:40–13:28 约 46.3 分钟；S1 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1258 项 OK 638.754s；S2 隔离 bridge 3/3 页面 1.9s；S5 安装副本 3/3 页面 1.8s；S6 三轮 1258 项 OK 636.208s / 637.499s / 610.049s + 45/45 浏览器自检页 50.1s / 53.2s / 137.1s；S8 health version=2.21.0 bootId=2e203900；S9 通过）。
- 部署（2026-12-25）：`--no-ff` 合入 `dev`（`407eae6`）；`scripts/sync-local.sh` 同步 2.21.0 到安装副本；重启 bridge（pid 14338）/ serve（pid 14341）；`/health` `version=2.21.0 bootId=fcf5af807bc2f24f`，根页面 200。
- 真实入口走查（部署后）：
  - `GET /data/retention`：`policy.logKeepFiles=120`、`logArchiveDays=14`；`enabled=true`、`threadAlive=true`。
  - `POST /data/retention/run {dryRun:true}`：`ok=true`、`logsWouldArchive=321`、`logsWouldArchiveBytes=135226197`、`logArchivePath=""`（不写入）。
  - `POST /data/retention/run {confirm:true}`：`ok=true`、`logsArchived=321`、`logsArchivedBytes=135226197`、`logArchiveBytes=25266210`、`logArchivePath=~/.agent-office/archive/logs-20261225T052843Z.tar.gz`、`errors=[]`。
  - 文件系统：`code/logs` 507.3 MB / 478 文件 → **378.4 MB / 157 文件**（保留 120 个最新 `.log` + 37 个 `.log.1` 轮转备份）；归档 `logs-20261225T052843Z.tar.gz` 24.1 MB（`gzip -t` 通过、成员 321、抽样内容可读）；保留日志如 `cr-50813b482f-*.log`、`cr-aacee1aa5d-agent.log.1` 仍在；`/health` 2.21.0 正常、根页面 200。
  - 轮转备份（37 个 `.log.1` / 329.6 MB）不在 `*.log` 匹配范围 → 由 v2.21.1 跟进处理。
- 发布证据：`docs/ACCEPTANCE.md` §2.21.0、`docs/GLOBAL_CHECK.md` §2.21.0；机器可读摘要 `workers.json`（脱敏）。
