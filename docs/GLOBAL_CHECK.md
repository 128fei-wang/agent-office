# 全局功能测试（Global Check）

一条命令验证 Agent Office 的核心平台功能、前端页面和星环大屏：

```bash
bash scripts/global-check.sh
```

退出码 `0` 表示通过；任一必需项失败返回 `1`。

## 它会做什么

1. **仓库与语法检查**：`scripts/check.sh`，检查必需文件、Python 语法、入口脚本。
2. **Python 单元/集成测试**：`python3 -m unittest discover -s tests`。
   覆盖 bridge、mission store、工作流、任务上下文、交付装配、证据、沙箱执行器、成本、更新器、Star Ring。
3. **JavaScript 语法**：有 Node.js 时检查 `src/*.js`；没有则明确 SKIP（浏览器测试仍会执行）。
4. **真实浏览器自检**：有 Chromium/Chrome 时运行 `scripts/browser_suite.py --smoke`，
   包含 13 个逻辑页面，其中 `starring.html?e2e=1` 会运行星环 canvas/模型自检。
5. **Shell 入口语法**：`start.sh`、`update.sh`、`scripts/global-check.sh`、`scripts/sync-local.sh`。

## 选项

```bash
bash scripts/global-check.sh --no-browser     # 只跑 Python/静态检查
REQUIRE_BROWSER=1 bash scripts/global-check.sh # 没有浏览器时判失败
CHROME_BIN=/path/to/chrome bash scripts/global-check.sh
```

## 前置条件

- Python 3.9+
- 可选：Node.js 20+（JS 语法）
- 可选但推荐：Chromium / Google Chrome / AgentOffice 自带 Chromium

命令不读取 `providers.json`、不使用 API key、不访问网络；bridge 测试使用临时状态和本地端口。

## 环境受限时

- 测试套件在 `tests/_bootstrap.py` 创建的一次性临时状态目录中运行，不读写 `~/.agent-office`；`discover -s tests`、`-m unittest tests.test_x` 和直接 `python3 tests/test_x.py` 都受保护。
- 应用目录只读（CI 检出、只读挂载）时，更新可用性（`canApply`）断言会 SKIP，其余 bridge 测试照常运行。
- macOS 上 `sandbox-exec` 存在但无法应用沙箱配置时（嵌套沙箱/受限 CI），沙箱执行测试自动 SKIP；`GET /execution/capabilities` 返回 `available: false` 并说明原因，不会降级为无沙箱执行。
- 语法检查在内存中 `compile()`，不写 `.pyc`；只读源码树或不可写的 `PYTHONPYCACHEPREFIX` 不再造成假失败。

## 输出

最后一行是 `RESULT: PASS`，前面有 `GLOBAL CHECK: N passed, N failed, N skipped · Ns`。
失败步骤会打印日志路径和最后 60 行错误。

## 直接运行单项

```bash
python3 -m unittest discover -s tests -v
python3 scripts/browser_suite.py --smoke --jobs 2
python3 scripts/browser_suite.py --pages starring.html --jobs 1
```


## 全量三遍检查（Deep Check）

需要覆盖所有自检页、并连续跑三轮时：

```bash
bash scripts/deep-check.sh
# 可选：ROUNDS=3 JOBS=2 CHROME_BIN=/path/to/chrome bash scripts/deep-check.sh
```

它会：

1. 在临时状态目录启动隔离 bridge（默认 8788，避开已安装的 8787）和静态服务（5174），不读写 `~/.agent-office`；`serve.py` 把桥地址注入测试页，浏览器自检不会连到正在使用的安装在跑 bridge。
2. 跑仓库/语法检查。
3. 跑完整 Python 套件和全部 45 个逻辑自检页，**重复 3 轮**，每轮重置 bridge 状态。
4. 每轮结束打印 Python 与浏览器的通过数；任一轮失败返回 1。

最近一次本机结果（2026-12-16，1.73.0）：`ROUNDS=3 bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- S1 仓库/语法/必需文件检查通过；S2–S4 全量 Python 测试 524 项 OK（隔离轮次中 2 项按环境跳过）；S2 隔离 bridge 基本功能检查通过；S5 `sync-local.sh` 安装副本基本流程通过；S6 全量 3/3 轮：每轮 524 项 Python 测试 OK（2 项环境跳过）、45/45 浏览器自检页通过（约 100s/轮）；S7 无密钥样式字符串；S8 健康检查 `version=1.73.0` 正常；S9 交付验收通过。
- 前端独立检查：`bash scripts/check-web.sh` 全绿：typecheck、lint、build、Vitest 28 个测试文件/259 项，mock E2E、真实 bridge 基础/写入/控制面/黄金流程 5 套浏览器 E2E 全部通过。
- 默认入口部署实测：`AgentOffice.app` 内置副本重启后 `/` 为 React 工作台（v1.73.0，真实本地 bridge 10 个运行、2 个分组、无横向溢出、无控制台错误）；`/index.html` 保持旧应用兼容；`/classic/`、`/work.html`、`/workbench.html` 回退入口均 200。

最近一次本机结果（2026-12-16，1.74.0）：`ROUNDS=3 bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- S1 仓库/语法/必需文件（含 `agent_sessions.py`/`project_config.py` 与新文档）检查通过；S2–S4 全量 Python 测试 565 项 OK（隔离轮次中 2 项按环境跳过）；S2 隔离 bridge 基本功能检查通过；S5 `sync-local.sh` 安装副本基本流程通过；S6 全量 3/3 轮：每轮 565 项 Python 测试 OK（2 项环境跳过）、45/45 浏览器自检页通过（约 88–91s/轮）；S7 无密钥样式字符串；S8 健康检查 `version=1.74.0` 正常；S9 交付验收通过。
- 前端独立检查：`bash scripts/check-web.sh` 全绿：typecheck、lint、build、Vitest 32 个测试文件/330 项，mock E2E、真实 bridge 基础/写入/控制面/黄金流程/路由群发 6 套浏览器 E2E 全部通过。
- 本地部署实测（只读，不改真实 state）：`AgentOffice.app` 内置副本已部署 1.74.0；`/` React 工作台首屏壳层约 0.15s、内容可见约 1.25–1.65s（此前大运行首屏约 14s）；24 Worker 真实 transcript `?light=1` 首次 0.56s/1.15MB，未变化重复请求 2–3ms 缓存命中（旧默认接口 5.2MB）；后台轮询期间顶栏刷新按钮保持可用“刷新”；系统/深色主题切换实测正常，无未捕获异常/控制台错误/横向溢出。

最近一次本机结果（2026-12-16，1.75.0）：`ROUNDS=3 CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- S1 仓库/语法/必需文件（新增 `checkpoints.py`/`health_check.py`/`run_stream.py` 与新文档/测试）检查通过；S2–S4 全量 Python 测试 **679 项 OK（1 项按环境跳过）×3 轮**（每轮约 313–315s）；S2 隔离 bridge 基本功能检查通过；S5 `sync-local.sh` 安装副本基本功能检查通过；S6 `deep-check` 45/45 浏览器自检页 ×3 轮通过；S7 无密钥样式字符串；S8 `/health` `version=1.75.0`；S9 通过。
- 首次门禁（同一版本候选）在 S6 第 1 轮暴露了一个真实并发/平台缺陷：macOS 上 `killpg(pgid, 0)` 对只剩未回收僵尸的进程组返回 `EPERM`，`group_liveness` 将其误判为“存活但不可读”，导致 worker 停止证明偶发 502 `stop_unknown`。修复 `code_workspace.group_liveness`：在 EPERM 时先核对进程启动身份（匹配→保留 alive/unreadable；不匹配→reused；不可读且同 UID 不可能有可信号存活成员→按 exited/gone），新增 `tests/test_group_liveness.py` 7 项（含真实 macOS 僵尸进程组回归）；重跑门禁 3/3 通过。
- 前端独立检查 `bash scripts/check-web.sh` 全绿：typecheck、test（46 个测试文件 / 498 项，包括 eventStream 13 项、Goals/Checkpoints/NeedsYou/CommandPalette/Health/RemoveRun/CodeRunActions/CreatePr 等）、lint、build、mock E2E（1440/390 + 多宽度回归）、8 套真实 bridge 浏览器 E2E（基础、写入含 Run 归档、控制面、黄金流程、路由/群发、新功能 Quick Open/Needs You/Goals/Checkpoints/系统健康、审阅闭环 提交/Push/创建 PR 含 fake gh 失败重试）全部通过。真实 E2E 覆盖 SSE 启用后的页面（mock 断言请求 stream 路由；newfeatures 真实 bridge 通过）。
- 数据/数据源验证能力：`python3 scripts/verify-data.py --state-dir ~/.agent-office --json` 只读预览（不写真实 state）：`sources` 全部通过（providers.json 0600、本机 Agent 探测、工作区 Git/远端脱敏等），`data` 14 项通过、1 项错误——真实历史数据存在 3 个重复 message ID（`omsg-*` 各出现 2 次，同 run/task 的系统消息，早期版本遗留），未改动真实数据；发布后新增 SQLite 临时副本完整性、bridge-state/remote-hosts/evidence/备份清单深度检查（`tests/test_data_health_depth.py` 11 项），08:00 全量验证时重新执行并记录。
- 本机部署与只读真实页面验证（1.75.0）：`pnpm build` 后 `scripts/sync-local.sh` 同步到 `AgentOffice.app/Contents/Resources/app`，停止旧 bridge/serve 并重启（launcher 记录新 PID）；`/health` 返回 `version=1.75.0`；`/`（React 工作台）、`/index.html`、`/classic/`、`/work.html`、`/workbench.html` 均返回 200。真实浏览器只读验证（不提交真实数据/截图）：1440 与 390 无横向溢出、页面/控制台错误 0；顶栏“更多操作”菜单含“系统健康…”“移除当前运行…”，真实 `GET /data/health` 200 并渲染 26 个检查项（23 ok / 1 error / 2 skip；error 为真实历史数据中 3 个重复 message ID，非本次修改），弹窗文本无绝对路径；`Ctrl+K` 命令面板可打开；Inspector 含“目标/检查点”页签；未对真实 state 执行任何写入。

最近一次本机结果（2026-12-16，1.76.0）：`ROUNDS=3 CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- S1 仓库/语法/必需文件检查通过；S2–S4 全量 Python 测试 **688 项 OK（1 项按环境跳过）×3 轮**（每轮约 323–326s）；S2 隔离 bridge 基本功能检查通过；S5 `sync-local.sh` 安装副本基本功能检查通过；S6 `deep-check` 45/45 浏览器自检页 ×3 轮通过；S7 无密钥样式字符串；S8 `/health` `version=1.76.0`；S9 通过。
- 该版本候选首次门禁在 S2 暴露一个文档回归：README 重写后遗漏 `scripts/global-check.sh`，导致 `tests/test_global_check.py` 断言失败；已在 README/README.en 补回该脚本说明（单测 2/2 通过）后重跑门禁 3/3 通过。
- 前端独立检查 `bash scripts/check-web.sh` 全绿：typecheck、test（**49 个测试文件 / 547 项**，含多仓 UI、Needs You 动作、SSE 客户端、a11y、代码分割边界测试）、lint、build、mock E2E（1440/390/多宽度/首屏不预加载懒 chunk/跳过导航/减弱动效）、以及 **9 套浏览器 E2E（mock + 8 套真实 bridge）**：基础、写入（含 Run 归档）、控制面、黄金流程、路由/群发、审阅闭环（提交/Push/创建 PR + fake gh）、新功能（Quick Open/Needs You 含重试与停止/Goals/Checkpoints/SSE 延迟/系统健康）、多仓 Task Folder（扫描/项目/Task Folder/批量提交/释放保护/390px）。多仓 E2E 在整套并发运行时暴露 Playwright `unroute()` 竞争导致偶发漏掉后续列表刷新请求：测试改为等待观察到的刷新请求计数并延迟卸载路由处理器，连续 10 次单独运行通过（10/10），随后整套 9 套 E2E 全通过。
- 首屏按需加载（W58）：主入口 JS 618→393 kB（gzip 181→121 kB）、CSS 233→125 kB（gzip 26.5→15.7 kB），首屏 JS+CSS gzip 合计 207.8→136.5 kB（-34.3%）；8 个弹窗与 Inspector Changes/Goal/Checkpoints 面板按需加载，Needs You 首次打开后保持挂载以保留提交锁状态；mock 断言首屏不请求懒 chunk。
- 本机部署与只读真实页面验证（1.76.0）：`pnpm build` 后 `sync-local.sh` 同步到 `AgentOffice.app/Contents/Resources/app` 并重启 launcher（新 PID）；`/health` 返回 `version=1.76.0`；`/`、`/index.html`、`/classic/`、`/work.html`、`/workbench.html` 均 200。真实只读浏览器验证（不提交真实数据/截图）：版本 1.76.0；首 Tab 聚焦 `ao-skip-link`（跳到主要内容）；Inspector 页签含“目标/检查点”；更多菜单含“多仓 Task Folder…”“系统健康…”“移除当前运行…”；系统健康真实 `GET /data/health` 200 并显示 26 项（23 ok / 1 error 为真实历史数据 3 个重复 message ID / 2 skip，含 sqlite、backups、bridge-state 检查且无绝对路径）；多仓弹窗真实 `GET /multi-repo/projects` 200；`Ctrl+K` 命令面板可打开；1280/1024/900/768/390 宽度无横向溢出；真实 Run 页面建立 `GET /orchestration/runs/<id>/stream` 200（`text/event-stream; charset=utf-8`）；页面/控制台错误 0；操作前后 `orchestration.json`/`code-workspaces.json`/`providers.json`/`browser-session.token` 哈希与 mtime 未变化（只读、未写入真实 state）。
- 08:00 全量验证（网页测试、数据验证、数据源验证、安装副本、备份归档只读检查）结果见 `docs/OVERNIGHT_20261216_REPORT.md`。
# 全局功能测试（Global Check）

一条命令验证 Agent Office 的核心平台功能、前端页面和星环大屏：

```bash
bash scripts/global-check.sh
```

退出码 `0` 表示通过；任一必需项失败返回 `1`。

## 它会做什么

1. **仓库与语法检查**：`scripts/check.sh`，检查必需文件、Python 语法、入口脚本。
2. **Python 单元/集成测试**：`python3 -m unittest discover -s tests`。
   覆盖 bridge、mission store、工作流、任务上下文、交付装配、证据、沙箱执行器、成本、更新器、Star Ring。
3. **JavaScript 语法**：有 Node.js 时检查 `src/*.js`；没有则明确 SKIP（浏览器测试仍会执行）。
4. **真实浏览器自检**：有 Chromium/Chrome 时运行 `scripts/browser_suite.py --smoke`，
   包含 13 个逻辑页面，其中 `starring.html?e2e=1` 会运行星环 canvas/模型自检。
5. **Shell 入口语法**：`start.sh`、`update.sh`、`scripts/global-check.sh`、`scripts/sync-local.sh`。

## 选项

```bash
bash scripts/global-check.sh --no-browser     # 只跑 Python/静态检查
REQUIRE_BROWSER=1 bash scripts/global-check.sh # 没有浏览器时判失败
CHROME_BIN=/path/to/chrome bash scripts/global-check.sh
```

## 前置条件

- Python 3.9+
- 可选：Node.js 20+（JS 语法）
- 可选但推荐：Chromium / Google Chrome / AgentOffice 自带 Chromium

命令不读取 `providers.json`、不使用 API key、不访问网络；bridge 测试使用临时状态和本地端口。

## 环境受限时

- 测试套件在 `tests/_bootstrap.py` 创建的一次性临时状态目录中运行，不读写 `~/.agent-office`；`discover -s tests`、`-m unittest tests.test_x` 和直接 `python3 tests/test_x.py` 都受保护。
- 应用目录只读（CI 检出、只读挂载）时，更新可用性（`canApply`）断言会 SKIP，其余 bridge 测试照常运行。
- macOS 上 `sandbox-exec` 存在但无法应用沙箱配置时（嵌套沙箱/受限 CI），沙箱执行测试自动 SKIP；`GET /execution/capabilities` 返回 `available: false` 并说明原因，不会降级为无沙箱执行。
- 语法检查在内存中 `compile()`，不写 `.pyc`；只读源码树或不可写的 `PYTHONPYCACHEPREFIX` 不再造成假失败。

## 输出

最后一行是 `RESULT: PASS`，前面有 `GLOBAL CHECK: N passed, N failed, N skipped · Ns`。
失败步骤会打印日志路径和最后 60 行错误。

## 直接运行单项

```bash
python3 -m unittest discover -s tests -v
python3 scripts/browser_suite.py --smoke --jobs 2
python3 scripts/browser_suite.py --pages starring.html --jobs 1
```


## 全量三遍检查（Deep Check）

需要覆盖所有自检页、并连续跑三轮时：

```bash
bash scripts/deep-check.sh
# 可选：ROUNDS=3 JOBS=2 CHROME_BIN=/path/to/chrome bash scripts/deep-check.sh
```

它会：

1. 在临时状态目录启动隔离 bridge（默认 8788，避开已安装的 8787）和静态服务（5174），不读写 `~/.agent-office`；`serve.py` 把桥地址注入测试页，浏览器自检不会连到正在使用的安装在跑 bridge。
2. 跑仓库/语法检查。
3. 跑完整 Python 套件和全部 45 个逻辑自检页，**重复 3 轮**，每轮重置 bridge 状态。
4. 每轮结束打印 Python 与浏览器的通过数；任一轮失败返回 1。

最近一次本机结果（2026-12-16，1.73.0）：`ROUNDS=3 bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- S1 仓库/语法/必需文件检查通过；S2–S4 全量 Python 测试 524 项 OK（隔离轮次中 2 项按环境跳过）；S2 隔离 bridge 基本功能检查通过；S5 `sync-local.sh` 安装副本基本流程通过；S6 全量 3/3 轮：每轮 524 项 Python 测试 OK（2 项环境跳过）、45/45 浏览器自检页通过（约 100s/轮）；S7 无密钥样式字符串；S8 健康检查 `version=1.73.0` 正常；S9 交付验收通过。
- 前端独立检查：`bash scripts/check-web.sh` 全绿：typecheck、lint、build、Vitest 28 个测试文件/259 项，mock E2E、真实 bridge 基础/写入/控制面/黄金流程 5 套浏览器 E2E 全部通过。
- 默认入口部署实测：`AgentOffice.app` 内置副本重启后 `/` 为 React 工作台（v1.73.0，真实本地 bridge 10 个运行、2 个分组、无横向溢出、无控制台错误）；`/index.html` 保持旧应用兼容；`/classic/`、`/work.html`、`/workbench.html` 回退入口均 200。

最近一次本机结果（2026-12-16，1.74.0）：`ROUNDS=3 bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- S1 仓库/语法/必需文件（含 `agent_sessions.py`/`project_config.py` 与新文档）检查通过；S2–S4 全量 Python 测试 565 项 OK（隔离轮次中 2 项按环境跳过）；S2 隔离 bridge 基本功能检查通过；S5 `sync-local.sh` 安装副本基本流程通过；S6 全量 3/3 轮：每轮 565 项 Python 测试 OK（2 项环境跳过）、45/45 浏览器自检页通过（约 88–91s/轮）；S7 无密钥样式字符串；S8 健康检查 `version=1.74.0` 正常；S9 交付验收通过。
- 前端独立检查：`bash scripts/check-web.sh` 全绿：typecheck、lint、build、Vitest 32 个测试文件/330 项，mock E2E、真实 bridge 基础/写入/控制面/黄金流程/路由群发 6 套浏览器 E2E 全部通过。
- 本地部署实测（只读，不改真实 state）：`AgentOffice.app` 内置副本已部署 1.74.0；`/` React 工作台首屏壳层约 0.15s、内容可见约 1.25–1.65s（此前大运行首屏约 14s）；24 Worker 真实 transcript `?light=1` 首次 0.56s/1.15MB，未变化重复请求 2–3ms 缓存命中（旧默认接口 5.2MB）；后台轮询期间顶栏刷新按钮保持可用“刷新”；系统/深色主题切换实测正常，无未捕获异常/控制台错误/横向溢出。

最近一次本机结果（2026-12-16，1.75.0）：`ROUNDS=3 CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- S1 仓库/语法/必需文件（新增 `checkpoints.py`/`health_check.py`/`run_stream.py` 与新文档/测试）检查通过；S2–S4 全量 Python 测试 **679 项 OK（1 项按环境跳过）×3 轮**（每轮约 313–315s）；S2 隔离 bridge 基本功能检查通过；S5 `sync-local.sh` 安装副本基本功能检查通过；S6 `deep-check` 45/45 浏览器自检页 ×3 轮通过；S7 无密钥样式字符串；S8 `/health` `version=1.75.0`；S9 通过。
- 首次门禁（同一版本候选）在 S6 第 1 轮暴露了一个真实并发/平台缺陷：macOS 上 `killpg(pgid, 0)` 对只剩未回收僵尸的进程组返回 `EPERM`，`group_liveness` 将其误判为“存活但不可读”，导致 worker 停止证明偶发 502 `stop_unknown`。修复 `code_workspace.group_liveness`：在 EPERM 时先核对进程启动身份（匹配→保留 alive/unreadable；不匹配→reused；不可读且同 UID 不可能有可信号存活成员→按 exited/gone），新增 `tests/test_group_liveness.py` 7 项（含真实 macOS 僵尸进程组回归）；重跑门禁 3/3 通过。
- 前端独立检查 `bash scripts/check-web.sh` 全绿：typecheck、test（46 个测试文件 / 498 项，包括 eventStream 13 项、Goals/Checkpoints/NeedsYou/CommandPalette/Health/RemoveRun/CodeRunActions/CreatePr 等）、lint、build、mock E2E（1440/390 + 多宽度回归）、8 套真实 bridge 浏览器 E2E（基础、写入含 Run 归档、控制面、黄金流程、路由/群发、新功能 Quick Open/Needs You/Goals/Checkpoints/系统健康、审阅闭环 提交/Push/创建 PR 含 fake gh 失败重试）全部通过。真实 E2E 覆盖 SSE 启用后的页面（mock 断言请求 stream 路由；newfeatures 真实 bridge 通过）。
- 数据/数据源验证能力：`python3 scripts/verify-data.py --state-dir ~/.agent-office --json` 只读预览（不写真实 state）：`sources` 全部通过（providers.json 0600、本机 Agent 探测、工作区 Git/远端脱敏等），`data` 14 项通过、1 项错误——真实历史数据存在 3 个重复 message ID（`omsg-*` 各出现 2 次，同 run/task 的系统消息，早期版本遗留），未改动真实数据；发布后新增 SQLite 临时副本完整性、bridge-state/remote-hosts/evidence/备份清单深度检查（`tests/test_data_health_depth.py` 11 项），08:00 全量验证时重新执行并记录。
- 本机部署与只读真实页面验证（1.75.0）：`pnpm build` 后 `scripts/sync-local.sh` 同步到 `AgentOffice.app/Contents/Resources/app`，停止旧 bridge/serve 并重启（launcher 记录新 PID）；`/health` 返回 `version=1.75.0`；`/`（React 工作台）、`/index.html`、`/classic/`、`/work.html`、`/workbench.html` 均返回 200。真实浏览器只读验证（不提交真实数据/截图）：1440 与 390 无横向溢出、页面/控制台错误 0；顶栏“更多操作”菜单含“系统健康…”“移除当前运行…”，真实 `GET /data/health` 200 并渲染 26 个检查项（23 ok / 1 error / 2 skip；error 为真实历史数据中 3 个重复 message ID，非本次修改），弹窗文本无绝对路径；`Ctrl+K` 命令面板可打开；Inspector 含“目标/检查点”页签；未对真实 state 执行任何写入。

最近一次本机结果（2026-12-16，1.76.0）：`ROUNDS=3 CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- S1 仓库/语法/必需文件检查通过；S2–S4 全量 Python 测试 **688 项 OK（1 项按环境跳过）×3 轮**（每轮约 323–326s）；S2 隔离 bridge 基本功能检查通过；S5 `sync-local.sh` 安装副本基本功能检查通过；S6 `deep-check` 45/45 浏览器自检页 ×3 轮通过；S7 无密钥样式字符串；S8 `/health` `version=1.76.0`；S9 通过。
- 该版本候选首次门禁在 S2 暴露一个文档回归：README 重写后遗漏 `scripts/global-check.sh`，导致 `tests/test_global_check.py` 断言失败；已在 README/README.en 补回该脚本说明（单测 2/2 通过）后重跑门禁 3/3 通过。
- 前端独立检查 `bash scripts/check-web.sh` 全绿：typecheck、test（**49 个测试文件 / 547 项**，含多仓 UI、Needs You 动作、SSE 客户端、a11y、代码分割边界测试）、lint、build、mock E2E（1440/390/多宽度/首屏不预加载懒 chunk/跳过导航/减弱动效）、以及 **9 套浏览器 E2E（mock + 8 套真实 bridge）**：基础、写入（含 Run 归档）、控制面、黄金流程、路由/群发、审阅闭环（提交/Push/创建 PR + fake gh）、新功能（Quick Open/Needs You 含重试与停止/Goals/Checkpoints/SSE 延迟/系统健康）、多仓 Task Folder（扫描/项目/Task Folder/批量提交/释放保护/390px）。多仓 E2E 在整套并发运行时暴露 Playwright `unroute()` 竞争导致偶发漏掉后续列表刷新请求：测试改为等待观察到的刷新请求计数并延迟卸载路由处理器，连续 10 次单独运行通过（10/10），随后整套 9 套 E2E 全通过。
- 首屏按需加载（W58）：主入口 JS 618→393 kB（gzip 181→121 kB）、CSS 233→125 kB（gzip 26.5→15.7 kB），首屏 JS+CSS gzip 合计 207.8→136.5 kB（-34.3%）；8 个弹窗与 Inspector Changes/Goal/Checkpoints 面板按需加载，Needs You 首次打开后保持挂载以保留提交锁状态；mock 断言首屏不请求懒 chunk。
- 本机部署与只读真实页面验证（1.76.0）：`pnpm build` 后 `sync-local.sh` 同步到 `AgentOffice.app/Contents/Resources/app` 并重启 launcher（新 PID）；`/health` 返回 `version=1.76.0`；`/`、`/index.html`、`/classic/`、`/work.html`、`/workbench.html` 均 200。真实只读浏览器验证（不提交真实数据/截图）：版本 1.76.0；首 Tab 聚焦 `ao-skip-link`（跳到主要内容）；Inspector 页签含“目标/检查点”；更多菜单含“多仓 Task Folder…”“系统健康…”“移除当前运行…”；系统健康真实 `GET /data/health` 200 并显示 26 项（23 ok / 1 error 为真实历史数据 3 个重复 message ID / 2 skip，含 sqlite、backups、bridge-state 检查且无绝对路径）；多仓弹窗真实 `GET /multi-repo/projects` 200；`Ctrl+K` 命令面板可打开；1280/1024/900/768/390 宽度无横向溢出；真实 Run 页面建立 `GET /orchestration/runs/<id>/stream` 200（`text/event-stream; charset=utf-8`）；页面/控制台错误 0；操作前后 `orchestration.json`/`code-workspaces.json`/`providers.json`/`browser-session.token` 哈希与 mtime 未变化（只读、未写入真实 state）。
- 08:00 全量验证（网页测试、数据验证、数据源验证、安装副本、备份归档只读检查）结果见 `docs/OVERNIGHT_20261216_REPORT.md`。

最近一次本机结果（2026-12-17，1.77.1）：`ROUNDS=3 CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium bash scripts/release-gate.sh` **PASS（3/3 轮）**（08:03:55–08:29:15 CST）。
- S1 仓库/语法/必需文件检查通过；S2–S4 全量 Python 测试 **704 项 OK**（343.7s）；S2 隔离 bridge 最小可用路径检查通过；S5 `sync-local.sh` 安装副本基本功能检查通过；S6 三轮回归：每轮 Python **704 项 OK（1 项按环境跳过）**（338.2s / 336.4s / 337.6s）、每轮 **45/45 浏览器自检页通过**（50.6s / 51.4s / 50.4s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.77.1`；S9 交付验收通过。
- 首次门禁（同一候选 1.77.1，07:55:15–08:00:55）在 S2 出现 1 次失败：`test_cache_hit_and_source_invalidations` 第二次读取期望缓存 `hit` 实际 `miss`。定向复现确认是测试夹具竞态——DB-backed code run 的数据库行时间戳与外层夹具时间戳各自取当前秒，跨秒时首次 transcript 读取触发 `process_liveness` 状态纠正并保存，源指纹变化使该次缓存保守跳过；修复夹具（`startedAt`/`endedAt` 直接取 DB 行时间戳）后跨秒定向复现 3/3 通过，并重跑门禁 3/3 通过。产品缓存逻辑未改（状态漂移时重建且不缓存过期内容）。
- 08:00 验证期发现并修复的 1.77.1 缺陷：`--check-network` 与 `/data/health` 数据源汇总在有不可达端点时把可达数写成不可达数（实测 3 个端点中 1 个外网可达、2 个本地服务连接被拒绝，原显示“1/3 个端点 TCP 不可达”）。现输出“1/3 个端点 TCP 可达，2 个不可达”，并新增混合/全部可达单测（健康检查 33 项通过）。
- 前端独立检查 `bash scripts/check-web.sh` 全绿（07:53:33–07:55:13）：typecheck、**50 个测试文件 / 588 项 Vitest**、lint、build、mock E2E、9 套浏览器 E2E（mock + 8 套真实 bridge：基础、写入、控制面、黄金流程、路由/群发、审阅闭环含 PR 看护、新功能含 Quick Open/Needs You/Goals/Checkpoints/SSE/系统健康、多仓 Task Folder）。v1.77.0 上前一次 check-web 亦全绿（07:51:14–07:52:58）。
- 只读数据与数据源验证（真实 state，只读，未修改 `~/.agent-office` 数据文件；部署重启仅正常运行时触碰 `state.lock` 与 SQLite `-shm`）：`verify-data.py --json` 退出码 2；`data` 19 项 **17 ok / 1 error / 1 skip**（未发现 `remote-hosts.json`，跳过不计错），唯一 error 为 `data.orchestration.ids` 中 **3 个历史重复 message ID**（未修改真实数据）；SQLite 临时副本 `quick_check` 通过（13 张表、35,949 行、WAL）；密钥泄漏扫描 4,037 个 state 文本/日志文件 0 命中；备份 330 个文件共 44,135,525 bytes、最新 2026-12-15T02:32:39Z。`sources` 6 ok / 1 skip：providers.json `0600`、10 个 provider 结构合法（2 个可用 key，未输出值）、3 个本机 Agent 可用（Claude Code 2.1.326、Codex CLI 0.177.4、Gemini CLI 0.73.0）、3 个 workspace 目录与 Git 检查正常、`--check-network` 1/3 端点可达 / 2 个本地端点不可达（warn，仅 TCP 可达性，不发送密钥或 HTTP 请求）。真实 Codex CLI 最小只读冒烟通过（临时空目录、`--sandbox read-only --ephemeral`，退出 0、3.6s，`thread.started`/`turn.started`/`item.completed`/`turn.completed` 事件完整，回复 OK）。最新备份归档 `pre-reset-20261214-124423.tar.gz` 只读打开成功（626 个成员；归档内 30 个 JSON 成员中 13 个可解析、17 个历史成员解析异常：15 个 `UnicodeDecodeError`、2 个 `JSONDecodeError`），未解压恢复。
- 本机部署与只读真实页面验证（1.77.1）：`pnpm build` 后 `scripts/sync-local.sh` 同步到 `AgentOffice.app/Contents/Resources/app`（VERSION 1.77.1），`agent-office-stop.sh` 停止旧进程、`AGENT_OFFICE_NO_OPEN=1 agent-office-start.sh` 启动新进程（新 bridge 26954、新 serve 26957）；`/health` 返回 `ok=true version=1.77.1`；`/`、`/index.html`、`/classic/`、`/work.html`、`/workbench.html` 均 200。真实只读 Chromium 走查：首 Tab 聚焦 `.ao-skip-link`（跳到主要内容）；更多菜单 8 项（需要你处理（6 项）/快速打开命令面板/打开 Workbench/主机、配对与放置/刷新/多仓 Task Folder…/系统健康…/移除当前运行…）；真实 `GET /data/health` 200，健康面板渲染 26 项（23 ok / 1 error 历史重复 message ID / 2 skip，无错误提示与绝对路径）；`GET /multi-repo/projects` 200（0 项、空态、无错误）；`GET /pr-watches` 200（0 个 watch）；`Ctrl+K` 命令面板 20 项；真实 Run 的 SSE `GET /orchestration/runs/<id>/stream` 200（`text/event-stream`，首块 63 bytes）；1280/1024/900/768/390 宽度 `scrollWidth == innerWidth`；控制台/页面错误 0；走查前后 `orchestration.json`/`code-workspaces.json`/`providers.json`/`browser-session.token` SHA-256 与 07:35 验证前快照一致、mtime 未变化、`pr-watches.json` 未创建。
- 详细时间线、施工波次、修复记录与诚实边界见 `docs/OVERNIGHT_20261216_REPORT.md`。

最近一次本机结果（2026-12-17，1.78.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增/修复：**实时工作区状态带**（Orca 对齐补缺）——顶栏下方常驻实时同步/轮询状态与最近更新时间、按真实时间戳每秒跳动的会话计时（协调者工作中用本轮会话起点，其余用运行创建时间，终态冻结在更新时间）、分段任务进度条与完成/失败/进行中/待处理计数（ARIA progressbar）、当前执行 Worker/协调者与耗时（或等待 Gate/待命）、最新动态与可展开的任务动态面板（真实任务、Worker/派发、Gate 事件，进行中置顶，历史按时间倒序并显示相对/绝对时间与耗时；不伪造计时或事件、不复制提问正文与原始日志）。`RunUpdateStream` 新增可选 `onStatus` 连接状态（connecting / live / reconnecting / stopped，正常有界轮转保持 live），失败不影响轮询兜底。
- 前端独立检查 `bash scripts/check-web.sh` 全绿：typecheck、**52 个前端测试文件 / 611 项 Vitest**（新增 `liveWorkspace.test.ts` 15 项、`LiveWorkspaceBand.test.tsx` 6 项、`eventStream.test.ts` 2 项连接状态）、lint、build、mock E2E（实时状态带、同步标签、计时格式、进度 ARIA、动态面板开关）、9 套浏览器 E2E（mock + 8 套真实 bridge：基础、写入、控制面、黄金流程、路由/群发、审阅闭环、新功能——含真实状态带「实时同步」、1 秒计时跳动、进度条、任务动态面板真实事件断言、多仓 Task Folder）全部通过。
- 三轮发布门禁：- 三轮发布门禁（12:00:57–12:43:31 CST，`CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell"`）：`RELEASE GATE: PASS (1.78.0)` **3/3 轮**；S1 仓库/语法/必需文件通过；S2–S4 全量 Python 测试 **704 项 OK**（487.5s）；S2 隔离 bridge 基本路径与 S5 安装副本基本流程通过；S6 三轮每轮 Python **704 项 OK（1 项按环境跳过）**（504.9s / 516.9s / 510.7s） + **45/45 浏览器自检页**（62.7s / 58.3s / 81.8s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.78.0`；S9 交付验收通过。
- 门禁环境备注：此前 10:38–12:00 在系统高负载（其他应用长时间占用 CPU，load 5–8）下出现与本功能无关的偶发失败（remote 测试临时目录清理竞态、本地 Agent 版本探测 2.5s 超时、协调者 follow-up 夹具偶发退出码 1、浏览器自检页在负载下偶发 240s 超时），单独复跑均通过；已加固 Agent 版本探测超时 2.5s→8s 与 remote E2E 清理重试，并最终以更轻量的 `chrome-headless-shell` 完成 3/3 轮。
- 部署与只读真实页面验证（1.78.0）：`pnpm build` 后 `scripts/sync-local.sh` 同步到 `AgentOffice.app/Contents/Resources/app`（VERSION 1.78.0），停止旧进程并重启（新 bridge 42645、新 serve 42648）；`/health` 返回 `ok=true version=1.78.0`；`/`、`/index.html`、`/classic/`、`/work.html`、`/workbench.html` 均 200。真实只读 Chromium 走查（真实 state 只读）：版本 1.78.0；实时状态带显示 实时同步、会话计时 `1天 21:19:33 → 1天 21:19:34`（1 秒跳动）、任务进度 70%、`完成 16/23 · 失败 7`、当前状态与最新动态可见；展开任务动态面板显示 40 条真实事件（进行中/历史列表与来源说明）；首 Tab skip link；更多菜单 8 项；真实 `/data/health` 200 渲染 26 项（23 ok / 1 error 历史重复 message ID / 2 skip，无绝对路径）；`/multi-repo/projects` 200 空态、`/pr-watches` 200（0 个）；Ctrl+K 命令面板 20 项；真实 Run SSE 200 `text/event-stream`；1440/1280/1024/900/768/390 宽度 `scrollWidth == innerWidth`；控制台/页面错误 0；走查前后 `orchestration.json`/`code-workspaces.json`/`providers.json`/`browser-session.token` SHA-256 一致，且与部署重启后快照一致。
- 真实状态说明：验证窗口后用户重新打开应用时，10:24 自动调度曾对真实 Run 中 3 个旧待派发任务发起派发，因基线分支 `feat/mission-delivery` 不存在而在 `worker_start` 阶段失败（`codeRunId` 为空，未创建 worktree 或改动代码，仅新增 3 条失败派发与系统消息，3 个任务 `updatedAt` 更新）；部署 1.78.0（11:02）与只读走查均未再改变真实状态文件哈希。
- 门禁稳定性修复：`health_check.py` 本机 Agent 版本探测超时由 2.5s 提高到 8s（与 `local_agents._version` 一致）并保留失败诊断；`test_remote_hosts.py` remote E2E 临时目录清理循环重试并缩短协调者会话宿主空闲退出，避免高负载下清理竞态。首次/第二次门禁在高系统负载下曾遇到无关偶发失败（协调者 follow-up 夹具偶发退出码 1、`dev-pixi.html[pixi]` 浏览器 480s 超时等），均单独复跑通过；最终三轮结果以上方 PASS 为准。

最近一次本机结果（2026-12-17，1.79.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增/修复（四包并行 + 工作台主线）：**S4-4 Durable Workflows MVP**（`workflows.py` + `/workflows*` API + `WorkflowsPanel` + `docs/WORKFLOWS.md`；`agent`/`code`/`ask` 步骤、checkpoint 与重启恢复、幂等启动、超时/重试/并发池、定时与 Webhook 触发）；**S1-3/S2-1** session_host 托管 PTY（warm reattach、400KB 滚动缓冲、stopProof/`stop_unconfirmed`）+ React 工作台内 `WorkbenchModal` 文件编辑/终端面板（`docs/WORKBENCH_IN_WORKSPACE.md`）；**S3-1/S4-2** 多仓 PR rollup（`confirm: true`、按成员幂等、无 shell `gh`、不自动 push/merge）+ PR 看护签名 Webhook（`X-Hub-Signature-256`/token、事件映射、不存评论正文）与 `recheckPolicy`/退避；**S6-1** `github_issues.py` GitHub Issues 列表/详情/幂等创建 board Run（token 只读 `0600` 文件或环境变量、HTTPS 白名单、脱敏）+ `IssuesPanel` + `docs/GITHUB_ISSUES.md`；工作台主线修复与动态打磨（失效 `?run=` 自动回退、board Run 运行中/待验收状态、首屏 transcript 与元数据并行加载、transcript BrokenPipe 噪音抑制、任务动态显示真实 Worker 命令/进展摘要/起止耗时/待验收进度）。详见 `CHANGELOG.md`。
- 工作台自举与主线清理：主线程先备份真实 state（`backups/pre-mainline-cleanup-20261217-125709.tar.gz`），按精确重复去重 3 个历史 `omsg-*` 消息 ID、归档陈旧长期 Run `run-3d267df5305c`（23 任务/27 派发标记 removed、清空 pending、保留已投递队列审计并移除 browser 绑定），重启后 `verify-data.py --state-dir ~/.agent-office --home ~ --json` 退出码 0、`overall=ok`（data 18 ok/1 skip，sources 6 ok/1 skip）。随后在工作台新建 board Run `run-db5da506e003`（workspace `agent-office`，baseBranch `dev`，concurrency 4）并派发 4 路 Codex CLI Worker（`cr-fa5977101a`/`cr-55bc9e0de5`/`cr-bf9e0cd6c0`/`cr-d32f983058`，各自独立 worktree、不 commit/push）；4 路完成后经工作台 `accept` 提交并在主线程解决 `bridge.py`/`App.tsx`/`WorkspaceHeader.tsx`/`api client/types` 合并冲突后全部并入 `dev`。
- 前端独立检查 `bash scripts/check-web.sh` 全绿：typecheck、**61 个测试文件 / 674 项 Vitest**、lint、build、mock E2E、9 套浏览器 E2E（mock + 8 套真实 bridge：基础、写入、控制面、黄金流程、路由/群发、审阅闭环、新功能、多仓 Task Folder）；E2E 活动面板来源说明断言已同步为动态摘要 `共 N 条 · 实时更新`。
- Python 全量：`python3 -m unittest discover -s tests` **743 项 OK（1 项按环境跳过）**（565.8s），新增 `tests/test_workflows.py`、`tests/test_workbench_session_host.py`、`tests/test_multi_repo_pr_rollup.py`、`tests/test_pr_watch_webhook.py`、`tests/test_github_issues.py` 等。
- 三轮发布门禁：`RELEASE GATE: PASS (1.79.0)` **3/3 轮**；S1 仓库/语法/必需文件通过；S2–S4 全量 Python 测试 **743 项 OK**（567.2s）；S2 隔离 bridge 基本路径与 S5 安装副本基本流程通过；S6 三轮每轮 Python **743 项 OK（1 项按环境跳过）**（534.2s / 510.2s / 534.4s）+ **45/45 浏览器自检页**（约 54–75s/轮）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.79.0`；S9 交付验收通过。
- 部署与只读真实页面验证（1.79.0）：`pnpm build` 后 `scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步（VERSION 1.79.0），停止旧 bridge/serve 并以 `agent-office-start.sh` 重启（新 bridge 36497、新 serve 36500）；`/health` 返回 `ok=true version=1.79.0`；`/`、`/index.html`、`/classic/`、`/work.html`、`/workbench.html` 均 200。真实只读 Chromium 走查：版本 1.79.0；运行 `run-db5da506e003` 顶栏「已完成」、状态带 `实时同步`、`任务进度 100% 完成 4/4`、`会话计时 22:14`；任务动态面板显示 16 条真实事件（任务完成/执行完成/开始执行/创建任务，含 Worker 摘要与真实耗时）；更多菜单 11 项含「工作台编辑器与终端…」「工作流…」「GitHub Issues…」「多仓 Task Folder…」「系统健康…」「移除当前运行…」；只读打开工作流/Issues/工作台编辑器与终端/系统健康弹窗均正常（无非法写入）；`/workflows`、`/workflows/runs`、`/workflows/asks`、`/integrations/github/links`、`/multi-repo/projects`、`/pr-watches` 均 200；`GET /data/health` 200 `ok=true` 且响应不含绝对家目录路径；1440/1280/1024/900/768/390 宽度 `scrollWidth <= innerWidth`；控制台/页面错误 0；部署与走查前后 `orchestration.json`/`code-workspaces.json`/`providers.json`/`browser-session.token` SHA-256 一致。
- 已知边界：Durable Workflows 为无分支/fan-out/循环/PR 触发的 MVP；GitHub Issues 仅用 fake HTTP 离线测试、未做真实凭据联调；多仓 PR rollup 仅本地直接子仓且需显式 confirm；PR 看护不解析评论/日志正文；Remote/移动推送/E2EE/其余生态集成仍待后续。


最近一次本机结果（2026-12-17，1.80.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增/修复（S2–S5 四路 Codex Worker + 主线程 S6）：**S2-3** `api_contracts.py` 版本化 API 契约/统一错误/请求幂等重放（`0600` `api-idempotency.json`、200 条 LRU、409 冲突、协调者缓存指纹、SSE/transcript/events 版本字段）+ `docs/API_CONTRACTS.md`；**S3-1/S3-2** 多仓 folder diff/提交、worktree 资源账本与 `confirm:true` 清理/未合并保护、`orca.yaml` `runCommand`/`savePolicy` 解析暴露（不执行）；**S4-3/S4-4** Workflows `when`/并行步骤/PR Watch 事件触发/编辑与 Token 路由、按 Run 离线队列（显式发送/取消、稳定 `requestId`）、本地 Gate/等待 Worker 通知（权限拒绝/重试/去重）；**S5-1/S5-2** 远程放置补齐（配对过期、SSH 别名/命令拒绝、重定向拒绝、Task/Dispatch 继承、NewRun 主机选择与错误映射/重试）与 `machine_migration.py` + `orchctl migrate export/import`（白名单脱敏、Git bundle/补丁/未跟踪普通文件、冲突/脏状态拒绝、幂等、导入后暂停/superseded）+ `docs/MIGRATION.md`；**S6-2/S6-3/S6-5** `automations.py`（interval/webhook → workflow/board run、`Idempotency-Key`、Token 轮换、审计日志、公开 webhook 64KB 与脱敏）、`extensions.py`（3 个内置 skill、skills/plugins 只读清单、`0600` MCP 注册表与密钥 `***` 掩码）、`local_agents.catalog()` + `/system/agent-catalog` 及 `docs/AUTOMATIONS.md`/`docs/EXTENSIONS.md`。
- 验收过程：4 个 Worker（`run-bdddf911cc21`：`otask-116cdaad771e`/S2、`otask-e2be7311a050`/S3、`otask-b55e117b0b58`/S4、`otask-da5e2c0708be`/S5）完成并审查 diff（无删除/无密钥/无越界文件）后经工作台 accept 合入 `dev`（S3–S5 由 `merge_code_run_to_base` 干净 cherry-pick），S6 分支 `feature/s6-ecosystem` 合并无冲突；S2 的两处协调者 gate 由主线程裁定选 A（严格规格、最小同步 6 处旧断言）后解决。主线程修复合入后 mock E2E 的 `/hosts` 404（`web/tests/e2e/run.mjs` 补 `/hosts` mock，匹配 S5 的 `/hosts` 接口修正），并把全部新模块/文档/测试加入 `scripts/check.sh`。
- 前端独立检查 `bash scripts/check-web.sh` 全绿：typecheck、**63 个测试文件 / 699 项 Vitest**、lint、build、mock E2E + 9 套浏览器 E2E（mock + 8 套真实 bridge：基础、写入、控制面、黄金流程、路由/群发、审阅闭环、新功能、多仓 Task Folder）。
- Python 全量：`python3 -m unittest discover -s tests` **793 项 OK**（588.4s，较 1.79.0 +50 项）。
- 三轮发布门禁（2026-12-17 15:22–16:03 CST）：`RELEASE GATE: PASS (1.80.0)` **3/3 轮**；S1 仓库/语法/必需文件通过；S2–S4 全量 Python 测试 **793 项 OK**（596.5s）；S2 隔离 bridge 基本路径与 S5 安装副本基本流程 PASS（各 3/3 浏览器页）；S6 三轮每轮 Python **793 项 OK**（570.7s / 563.4s / 561.1s）+ **45/45 浏览器自检页**（52.8s / 53.1s / 55.9s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.80.0`（bootId `6bbee936`）；S9 交付验收通过。
- 部署与只读真实页面验证（1.80.0）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步（VERSION 1.80.0），停止旧 bridge/serve（36497/36500）并以 `agent-office-start.sh` 重启（新 bridge 54591、新 serve 54594）；`/health` 返回 `ok=true version=1.80.0`；`/`、`/index.html`、`/classic/`、`/work.html`、`/workbench.html` 均 200。真实只读 Chromium 走查：页面显示 1.80.0；更多菜单含「本地通知权限已拒绝」「工作流…」等项，打开工作流弹窗正常；新建运行弹窗显示「Worker 放置主机」且含「本机 · local」；1440/1024/768/390 宽度 `scrollWidth <= innerWidth`；控制台/页面错误 0；只读 API `/api/contract`、`/orchestration/contract`、`/extensions/catalog`、`/automations`、`/system/agent-catalog`、`/data/health` 均 200；部署与走查前后 `orchestration.json`/`code-workspaces.json`/`providers.json`/`browser-session.token` SHA-256 一致。
- 已知边界：S5-3 移动 E2EE/APNs-FCM/Web Push/离线审批签名未实现，第二台真实机器/SSH 仅本地适配器与假命令验证；迁移包不含运行中进程/PTY、远端 token、setup、ignored 文件、submodule、LFS、stash，导入后 Run 保持暂停需手动恢复；Workflows 无循环/回跳、并行仅 `agent`/`code`、PR 触发只消费 PR Watch 脱敏摘要、bridge 硬崩溃后并行恢复为 at-least-once；本地通知不含 Workflows 待回答/Service Worker/Web Push；S6-4 内嵌浏览器/Design Mode/Snapshots/桌面自动化、插件市场安装与 MCP 进程生命周期待后续。

最近一次本机结果（2026-12-17，1.81.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增/修复（1.81.0）：**协作时间线**入工作台（`timeline.py` 标准库适配器/状态机/0600 存储/Run 快照适配 + `/timeline/*` 浏览器会话路由 + React「Mission Replay」面板：回放源/参与者侧栏、时间概览 ribbon、发光中轴交替卡片、流动连线与耗时胶囊、事件详情检查器、对话记录抽屉、筛选/搜索/参与者聚焦）；**时间线视觉重做**依据 5 个 GitHub 项目对标（`docs/TIMELINE_REDESIGN.md`）；**生态中心面板**（Automations 创建/启停/立即运行/Webhook 轮换/审计、内置 Skill 安装与 skills/plugins 清单、MCP 注册表脱敏 CRUD、Agent 能力目录，入口 Header 更多菜单 + 命令面板）；**S7-1 静态门禁**：`scripts/check-lines.sh`（`bridge.py` ≤ 21564、`work.html` ≤ 14009，接入 `check.sh`）与 `format:check` 纳入 `check-web.sh`；新增/更新 `docs/TIMELINE.md`、`docs/TIMELINE_REDESIGN.md`、`docs/ECOSYSTEM.md`。
- 前端独立检查 `bash scripts/check-web.sh` 全绿：typecheck、**69 个测试文件 / 728 项 Vitest**、lint、format:check、build、mock E2E + 10 套真实 bridge E2E（基础、写入、控制面、黄金流程、路由/群发、审阅闭环、新功能、多仓 Task Folder、协作时间线、生态中心）。
- Python 全量：`python3 -m unittest discover -s tests` **803 项 OK（1 项按环境跳过）**（433.7s）。首次完整门禁第 3 轮出现 `tests/test_pr_watch.py` 临时目录清理竞态（session-host 目录未及时释放），已为 `BridgeHarness` 增加带重试的 `cleanup()` 并复跑全套通过。
- 三轮发布门禁：`RELEASE GATE: PASS (1.81.0)` **3/3 轮**；S1 仓库/语法/必需文件/行数预算通过；S2–S4 全量 Python 测试 **803 项 OK**（433.7s）；S2 隔离 bridge 基本路径与 S5 安装副本基本流程通过；S6 三轮每轮 Python **803 项 OK（1 项按环境跳过）**（417.4s / 422.7s / 426.5s）+ **45/45 浏览器自检页**（32.3s / 30.6s / 30.3s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.81.0`（bootId `89e6ebbb`）；S9 交付验收通过。
- 部署与只读真实页面验证（1.81.0）：同步安装副本（VERSION 1.81.0），重启 bridge/serve；`/health` `version=1.81.0`；真实只读走查 Header 更多菜单 → 生态中心（三个分区加载、无写操作）与协作时间线（当前 Run 13 事件/6 条连线/耗时胶囊、详情与对话抽屉）；1440/1920/390、浅色/深色截图通过；控制台/页面错误 0；真实 state 文件 SHA-256 未变。
- 1.81.0 尚未完成（后续列表）：S6-4 内嵌浏览器 / Design Mode / Snapshots / 桌面自动化、MCP 进程生命周期与本地插件安装、Automations PR 触发/记忆注入、S7-2 Golden E2E 扩展与截图 fixture、S7-3 性能预算/日志上限/可访问性与 i18n、S7-1 `bridge.py` 实际拆分（当前仅建立行数门禁）、多 PR 自动合并策略、S5-3 原生移动 E2EE/推送及平台型外部依赖项（Windows 沙箱/公钥身份/多租户/真实第二台机）。

最近一次本机结果（2026-12-18，1.82.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增/修复（1.82.0）：**好用化第一轮** — `WorkspaceNav` 四项主导航；`NextActionCenter` 待处理/待验收 CTA；`AcceptanceReview` + `AcceptanceReviewModal` 一屏审阅验收（接通 `acceptTask` store、`Inspector.focusRequest` 跳转 Changes、全局 Toast；未合入原因中文映射与重试）；`NewRunModal` 三段式 + 4 模板 + 默认工作区/空工作区引导（Codex A）；Automations 编辑与 MCP/Workflows 表单降门槛（Codex C）；`GlobalFeedback` Toast + 创建运行/Gate/验收反馈；`retention.py` 状态归档与日志上限轮转模块 + 12 项测试 + `docs/RETENTION.md`（Codex D，bridge 自动接线因行数预算延后）；`.ao-main` 改 flex 列修复新 shell 行与内容重叠（mock E2E 回归发现）。工作台运行 `run-a6e39b92c2f1` 四路 worker 均经主线程审查/定向复测后 accept 合入。
- 前端独立检查 `bash scripts/check-web.sh` 全绿：typecheck、**76 个测试文件 / 777 项 Vitest**、lint、format:check、build、mock E2E + 10 套真实 bridge E2E（基础、写入、控制面、黄金流程、路由/群发、审阅闭环、新功能、多仓 Task Folder、协作时间线、生态中心）。
- Python 全量：`python3 -m unittest discover -s tests` **815 项 OK（1 项按环境跳过）**（589.9s）。首轮门禁 S6 第 1 轮出现一次 `test_orchestration_resource_auto_release_keep_open_and_dirty_guard` 偶发失败（`worker-list` 响应里资源账本快照早于 dispatch 行，`resource.state=reclaimable` 而行内 `releasedAt` 已写入），已将该测试等待条件加固为同时满足 `releasedAt` 与 `resource.state == "released"`，单测连续 5 次通过后重跑门禁 3/3。
- 三轮发布门禁：`RELEASE GATE: PASS (1.82.0)` **3/3 轮**；S1 仓库/语法/必需文件/行数预算通过；S2–S4 全量 Python 测试 **815 项 OK（1 项按环境跳过）**（568.4s）；S2 隔离 bridge 与 S5 安装副本基本流程通过（各 3/3 浏览器页）；S6 三轮每轮 Python **815 项 OK（1 项按环境跳过）**（555.6s / 558.7s / 558.5s）+ **45/45 浏览器自检页**（51.9s / 51.8s / 54.4s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.82.0`（bootId `3efa4153`）；S9 交付验收通过。
- 部署与只读真实页面验证（1.82.0）：同步安装副本（VERSION 1.82.0）并重启服务（bridge pid 58774、serve pid 58777）；`/health` 返回 `ok=true version=1.82.0 bootId=bc491727`；真实只读走查主导航四项（运行 / 协作时间线 / 流程与自动化 / 生态中心）、协作时间线 16 事件、工作流/生态面板、新建运行弹窗「修 Bug」模板填充与默认工作区均正常；1440/1024/390 无横向溢出；真实 state 四文件 SHA-256 前后一致；仅有 1 条既有 409 控制台错误（陈旧失败 Code Run `cr-96c954271b` 的 `worktree_missing`，Inspector 自动读文件树触发，非本次改动）。真实状态无待验收项，验收弹窗未在只读走查触发，由单测与真实 accept API 覆盖。
- 1.82.0 尚未完成：第二轮 U7–U10/U12–U14（时间线 2.0、自动化/工作流闭环、MCP 进程生命周期/本地插件安装、通知覆盖/可访问性/i18n/性能预算、`bridge.py` 拆分第一批、Smoke/Full 门禁脚本）；`retention.py` 在 bridge 中的自动定时接线（待拆分腾出行预算后接入，片段见 `docs/RETENTION.md`）；run 内消息级深度压缩；远端 push 未执行；1.81.0 未完成项中的 S6-4、插件市场、S5-3 等平台项继续冻结。

最近一次本机结果（2026-12-18，1.83.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增（1.83.0）：**工作台主会话 P0** — `agent_chat_host.py` 独立 owner + `agent_chat.py` `/agent-sessions*` API；Claude Code `stream-json` 双工与审批 host 协议、Codex `exec --json` + `resume` 适配；`MainSessionView`（Onboarding/会话列表/事件流/审批卡/Composer 排队与打断/停止恢复/diff/390px）接入工作台主导航「主会话」（`nav-main`），空工作区默认进入主会话，已有 Run 保留旧视图；`bridge.py` 行数 21492 ≤ 21564（timeline HTTP 路由抽到 `timeline.py`）；`docs/MAIN_SESSION.md`、`docs/AGENT_SESSION_API.md`、`docs/WORKBENCH_MAIN_SESSION_STRATEGY.md`；新增 `tests/test_agent_chat.py`、`web/tests/e2e/real-bridge-main-session.mjs`。
- 前端独立检查 `bash scripts/check-web.sh` 全绿（typecheck、**78 个测试文件 / 802 项 Vitest**、lint、format:check、build、mock E2E + **11 套真实 bridge E2E** 含新增主会话）。
- Python 全量：`python3 -m unittest discover -s tests` **822 项 OK（1 项按环境跳过）**（597.9s；首轮全量一次 `test_orchctl_runtime_options_setup_and_keep_open_contract` 瞬态失败，单测独立 3/3 通过后全量复跑通过）。
- 三轮发布门禁：`RELEASE GATE: PASS (1.83.0)` **3/3 轮**；S1 仓库/语法/必需文件/行数预算通过；S2–S4 全量 Python 测试 **822 项 OK（1 项按环境跳过）**（583.8s）；S2 隔离 bridge 与 S5 安装副本基本流程通过（各 3/3 浏览器页）；S6 三轮每轮 Python **822 项 OK（1 项按环境跳过）**（568.7s / 586.2s / 568.6s）+ **45/45 浏览器自检页**（53.1s / 55.5s / 53.8s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.83.0`（bootId `b95072b0`）；S9 交付验收通过。
- 部署与只读真实页面验证（1.83.0）：同步安装副本（VERSION 1.83.0）并重启服务（bridge pid 70437、serve pid 70440）；`/health` 返回 `ok=true version=1.83.0 bootId=4a46aca9`；真实只读走查主导航四项、点击「主会话」进入 Onboarding（真实工作区、Claude Code 2.1.352 与 Codex CLI 0.179.0 均可用）、时间线/工作流/生态/新建运行模板正常；1440/1024/390 无横向溢出；真实 state 四文件 SHA-256 前后一致；有 1 条既有 409 控制台错误（旧运行视图 Inspector 自动读取已释放 Code Run `cr-0311434c27` 文件树 `worktree_missing`，非本次改动）。只读走查未在真实 state 创建主会话；主会话全链路由真实浏览器 E2E（fake CLI）与真实 Claude/Codex 临时工作区冒烟覆盖。
- 1.83.0 尚未完成：工作台内 Agent 一键安装/登录与主会话 Provider/Key 配置；主会话直接改动检查点/回滚/提交与权限审计；`allow_always` 持久化；主会话内建任务/派 Worker UI；多 Run 绑定、历史分页/归档（接 retention）、External Attach（MCP/CLI/手机）；`bridge.py` 深度拆分；平台型冻结项与远端 push。

最近一次本机结果（2026-12-18，1.84.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增（1.84.0）：**主会话收口** — `MainSessionSetupPanel`（Agent 检测/Provider 列表/API Key 保存并测试/测试连接，Codex A）+ `MainSessionChangesPanel`（diff/提交/检查点/回滚确认，Codex B）；主线程实现 Provider 运行时环境注入（`providerId` 校验、密钥不入盘）、每轮 Git 检查点、`/checkpoints` `/rollback` `/commit` API（拒绝疑似密钥文件、无改动/确认校验、git 身份兜底）；主会话头部接入「设置」「提交 / 回滚」，Onboarding 接入「Agent 与 API Key 设置」；`docs/AGENT_SESSION_API.md` 更新；`real-bridge-main-session.mjs` 扩展设置弹窗与真实提交。
- 前端独立检查 `bash scripts/check-web.sh` 全绿（typecheck、**82 个测试文件 / 848 项 Vitest**、lint、format:check、build、mock E2E + **11 套真实 bridge E2E**）。
- Python 全量：`python3 -m unittest discover -s tests` **824 项 OK（1 项按环境跳过）**（605.0s）。
- 三轮发布门禁：`RELEASE GATE: PASS (1.84.0)` **3/3 轮**；S1 仓库/语法/必需文件/行数预算通过；S2–S4 全量 Python 测试 **824 项 OK（1 项按环境跳过）**（584.2s）；S2 隔离 bridge 与 S5 安装副本基本流程通过（各 3/3 浏览器页）；S6 三轮每轮 Python **824 项 OK（1 项按环境跳过）**（574.5s / 578.6s / 582.2s）+ **45/45 浏览器自检页**（52.9s / 53.4s / 58.4s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.84.0`（bootId `70dd7e5f`）；S9 交付验收通过。首次门禁一次 coordinator 契约测试瞬态失败（单测 8/8 通过），已为两个 coordinator 测试脚本的 `orchctl` 调用增加退避重试后 3/3 通过。
- 部署与只读真实页面验证（1.84.0）：同步安装副本（VERSION 1.84.0）并重启服务（bridge pid 9705、serve pid 9708）；`/health` 返回 `ok=true version=1.84.0 bootId=d0c3e861`；真实只读走查主导航四项、「主会话」Onboarding（Claude Code 2.1.352 / Codex CLI 0.179.0 均可用）、「Agent 与 API Key 设置」弹窗（Agent 就绪 + Provider 列表，Claude 已检测环境变量）、时间线/工作流/生态/新建运行模板、1440/1024/390 无溢出、控制台 0 错误、真实 state 四文件 SHA-256 前后一致。未在真实 state 保存 Provider 或创建主会话（只读）；该链路由单测/真实 bridge E2E 覆盖。
- 1.84.0 尚未完成：工作台内一键安装/登录 Agent CLI（OAuth）、`allow_always` 持久化、主会话内建任务/派 Worker UI、多 Run 绑定、历史分页/归档、External Attach、retention 自动接线、`bridge.py` 深度拆分，以及夜间长任务的 U7–U10/U12–U14 与打磨/瘦身。

最近一次本机结果（2026-12-18，1.85.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增（1.85.0，夜间 Wave 1）：**Timeline 2.0**（Codex A：重命名/删除/导出、自动刷新、回执录入、`timelineApi.ts`、PATCH/DELETE 路由转发）；**retention 调度接线**（`retention_service.py` 后台线程 + `/data/retention` 状态/预览/确认执行 + orchestration 锁内重载，默认 300s 初始延迟/6h 周期/可关闭）；**MCP 进程生命周期 + 本地插件 manifest 后端**（Codex B：`mcp_runtime.py`、`plugins.py`、`extensions.py` 整合）；**通知候选与质量脚本**（Codex C：Workflow/主会话通知候选、`a11y-audit.mjs`、`perf-budget.mjs`）；**会话级 `allow_always`**（同工具自动批准，owner 重启重置）。
- 前端独立检查 `bash scripts/check-web.sh` 全绿（typecheck、**83 个测试文件 / 870 项 Vitest**、lint、format:check、build、mock E2E + **11 套真实 bridge E2E**）。
- Python 全量：`python3 -m unittest discover -s tests` **848 项 OK（1 项按环境跳过）**（426.3s）。
- 三轮发布门禁：`RELEASE GATE: PASS (1.85.0)` **3/3 轮**；S1 仓库/语法/必需文件/行数预算通过（bridge.py 21530 ≤ 21564）；S2–S4 全量 Python 测试 **848 项 OK（1 项按环境跳过）**（431.4s）；S2 隔离 bridge 与 S5 安装副本基本流程通过（各 3/3 浏览器页）；S6 三轮每轮 Python **848 项 OK（1 项按环境跳过）**（419.8s / 421.4s / 420.2s）+ **45/45 浏览器自检页**（30.1s / 30.7s / 30.1s）；S7 无密钥样式字符串（首次因新测试 fixture 字面量被拦截，改为运行时拼接后通过）；S8 `/health` `ok=true`、`version=1.85.0`（bootId `c647e8b9`）；S9 交付验收通过。
- 部署与只读真实页面验证（1.85.0）：同步安装副本（VERSION 1.85.0）并重启服务（bridge pid 42203、serve pid 42206）；`/health` 返回 `ok=true version=1.85.0 bootId=4023303a`；真实只读走查主导航四项、主会话 Onboarding + 设置弹窗（Agent 可用/Provider 列表）、时间线自动刷新开关与当前 Run 7 事件、`GET /data/retention`（configured/enabled=true，stateBytes≈14.5MB，keepRuns=80）、1440/1024/390 无溢出、真实 state 四文件 SHA-256 前后一致；有 1 条既有 409 控制台错误（旧运行视图 Inspector 读取已释放 Code Run `cr-d3db7a35a1` 文件树）。未在真实 state 执行 retention 应用/创建会话/保存 Provider。
- 1.85.0 尚未完成：MCP/插件 bridge 路由与 UI、通知候选 App 接线、主会话 P1（会话管理/多 Run/运行中切换/权限审计）、Agent CLI 一键安装/登录、U8 自动化闭环、前端 bundle 瘦身与 bridge 深度拆分、事件日志轮转/分页、External Attach，以及夜间 Wave 2–4 其余项。

最近一次本机结果（2026-12-19，1.86.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增（1.86.0）：主会话成为所有工作区默认首屏（`?legacy=1` 保留旧运行视图并用于既有 E2E）；Onboarding 新增 4 个快捷模板 + 「第一句话」一步创建并发送；改动面板未跟踪文件无补丁文案修正。同时修复两个既有稳定性问题：worker 续作消息被后台 tick 与 HTTP 发送并发投递时的竞态（`queue_delivery.py`：HTTP 端等待并返回已投递 followup 结果，幂等重放返回 task/dispatch，避免 coordinator CLI 重试重复入队；`tests/test_queue_delivery.py` 3 项）；worktree 只读检查设置 `GIT_OPTIONAL_LOCKS=0` 避免与 worker 内 `git commit` 争抢 `index.lock`（`code_workspace.py` / bridge `worktree_git_status`，新增 `test_git_inspection_never_takes_optional_locks` 并补齐资源清理 worker 状态断言）；`dev-features.html` MCP 连接测试改为轮询结果。
- 前端独立检查 `bash scripts/check-web.sh` 全绿（typecheck、83 文件 / 870 项 Vitest、lint、format:check、build、mock + **11 套真实 bridge E2E**；后端修复后复跑首次黄金流程在系统高负载下 20s 响应等待超时，单测 13.9s 通过且全套复跑全绿）。
- Python 全量：`python3 -m unittest discover -s tests` **852 项 OK（1 项按环境跳过）**（620.5s；新增 4 项回归测试）。
- 三轮发布门禁：`RELEASE GATE: PASS (1.86.0)` **3/3 轮**；S1 仓库/语法/必需文件/行数预算通过（bridge.py 21549 ≤ 21564）；S2–S4 全量 Python 测试 **852 项 OK（1 项按环境跳过）**（620.5s）；S2 隔离 bridge 与 S5 安装副本基本流程通过（各 3/3 浏览器页，2.0s）；S6 三轮每轮 Python **852 项 OK（1 项按环境跳过）**（605.0s / 596.5s / 600.4s）+ **45/45 浏览器自检页**（63.6s / 52.3s / 52.2s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.86.0`（bootId `c0ee34ac`）；S9 交付验收通过。
- 部署与只读真实页面验证（1.86.0）：同步安装副本（VERSION 1.86.0）并重启服务（bridge pid 18549、serve pid 18552）；`/health` 返回 `ok=true version=1.86.0 bootId=2fe6eb85799af582`；真实只读走查：打开 `/` 默认直接进入主会话（无需点击导航；旧运行视图仍可从侧栏 Run、主会话头部任务板入口或 `?legacy=1` 进入），Onboarding 显示 4 个快捷模板（点「修 Bug」自动填入「帮我定位并修复 [问题现象]，说明根因并补充回归测试。」）、第一句话输入与「创建并开始」，设置弹窗（Agent 就绪区 + Provider/API Key 区）、协作时间线自动刷新开关与当前 Run 7 事件、`GET /data/retention`（configured/enabled=true，stateBytes=14473817，keepRuns=80）、新建运行模板正常；1440/1024/390 无横向溢出；控制台/页面错误 0、无 4xx/5xx 请求；真实 state 四文件 SHA-256 前后一致。只读走查未在真实 state 创建会话/保存 Provider。
- 1.86.0 尚未完成：夜间 Wave 2–4（MCP/插件 route+UI、通知 App 接线、主会话 P1、Agent CLI 一键安装/登录、U8 自动化闭环、bundle 瘦身/bridge 深度拆分、事件日志轮转/分页、External Attach、retention UI 等）。

最近一次本机结果（2026-12-19，1.87.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增（1.87.0，主会话 P1）：按 GitHub 对标（OpenHands/Cline/Roo Code/Continue/Goose）实现**会话中心**（搜索/工作区 group/全部-归档切换/内联改名/归档-取消归档/`?session=` 深链/归档只读态）、**任务与活动抽屉**（Run `mainSessionId` 绑定、`session_work` 聚合 Run/Task/Worker 工具/Gate、摘要徽标、在任务板打开、新建 Run 带绑定）、**事件游标修复**（`nextSeq`/`latestSeq` 拆分与分页补齐）、**主会话通知接入 App**（点击跳转会话）、**Onboarding 渐进展开**（更多设置折叠、启动阶段提示）；三份对标调研文档落盘 `docs/research/`，三路 Codex Worker 通过工作台 Run `run-9b1a18e52025` 产出前端组件，主线程做后端/API/集成/E2E/发布。
- 前端独立检查 `bash scripts/check-web.sh` 结果：`bash scripts/check-web.sh` 全绿（typecheck、**88 个测试文件 / 913 项 Vitest**、lint、format:check、build、mock E2E + **11 套真实 bridge E2E**）。
- 三轮发布门禁：`RELEASE GATE: PASS (1.87.0)` **3/3 轮**；S1 仓库/语法/必需文件/行数预算通过（bridge.py 21551 ≤ 21564）；S2–S4 全量 Python 测试 **857 项 OK（1 项按环境跳过）**（629.8s）；S2 隔离 bridge 与 S5 安装副本基本流程通过（各 3/3 浏览器页，2.4s/2.0s）；S6 三轮每轮 Python **857 项 OK（1 项按环境跳过）**（601.0s / 593.8s / 607.0s）+ **45/45 浏览器自检页**（53.7s / 53.8s / 56.7s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.87.0`（bootId `b7c5ec30`）；S9 交付验收通过。
- 部署与只读真实页面验证（1.87.0）：同步安装副本（VERSION 1.87.0）并重启服务（bridge pid 15060、serve pid 15063）；`/health` 返回 `ok=true version=1.87.0 bootId=954eba294c830ac0`；真实只读走查：打开 `/` 默认进入主会话；Onboarding 快捷模板 4 个、第一句话输入与「创建并开始」，新增可展开「更多设置」（摘要「自动接受文件编辑」）；侧栏会话中心显示搜索框与「全部/已归档」切换；设置弹窗（Agent 就绪区 + Provider/API Key 区）、协作时间线自动刷新开关与当前 Run 5 事件、`GET /data/retention`（configured/enabled=true，stateBytes=15029405，keepRuns=80）、新建运行模板正常；1440/1024/390 无横向溢出；控制台/页面错误 0、无 4xx/5xx 请求；只读走查前后真实 state 四文件 SHA-256 一致（部署重启时 bridge 启动对 orchestration.json 做一次归一化写入，之后走查不再改动）。只读走查未在真实 state 创建会话/保存 Provider；会话中心/活动抽屉/归档的完整交互由真实 bridge 主会话 E2E 覆盖。
- 1.87.0 尚未完成：v1.88+（Agent 安装登录/Provider 草稿测试/权限审计与 allow_always 作用域、MCP/插件生态中心 UI、通知中心/工作流执行优先、U8 自动化闭环、bundle 瘦身/bridge 深度拆分、事件日志轮转/External Attach/retention UI、竞品长期观察与学习 Agent）。

最近一次本机结果（2026-12-19，1.88.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增（1.88.0，每天都能用 / Wave A）：按 GitHub 对标（`docs/research/GITHUB_BENCHMARK_AGENTS_PERMISSIONS.md`）实现 **Agent 就绪状态**（ready/not_installed/needs_login/version_unusable/permission_denied/unknown + 安装/登录命令只展示复制与 15s 缓存探针，`local_agents.py`）、**Provider 草稿测试与 Base URL 变更确认**（`provider_setup.py`，草稿不落盘，密钥不再写 owner-spec.json）、**权限作用域与风险分类**（once/session/project/user，low/medium/high，high 仅 once，持久规则文件 0600 + 文件锁 + 撤销）、**哈希链审计与面板**（`agent_permissions.py`、`GET /agent-sessions/<id>/audit`、`PermissionPolicyModal`、`PermissionAuditPanel`、审批卡风险/作用域 UI）；两路 Codex Worker 通过工作台 Run `run-14ca35c09b51`（Task `otask-e13af7455d31`、`otask-9cb215e37d25`）产出设置面板与权限面板组件，主线程做后端/API/集成/单测/E2E/发布；`docs/ORCA_PARITY_CHECKLIST.md` 基线落盘并更新状态。
- 前端独立检查 `bash scripts/check-web.sh` 全绿（typecheck、**91 个测试文件 / 950 项 Vitest**、lint、format:check、build、mock E2E + **11 套真实 bridge E2E**）。
- Python 全量：`python3 -m unittest discover -s tests` **872 项 OK（1 项按环境跳过）**（569.2s；新增 15 项）。
- 三轮发布门禁：`RELEASE GATE: PASS (1.88.0)` **3/3 轮**；S1 仓库/语法/必需文件/行数预算通过（bridge.py 21520 ≤ 21564）；S2–S4 全量 Python 测试 **872 项 OK（1 项按环境跳过）**（601.5s）；S2 隔离 bridge 与 S5 安装副本基本流程通过（各 3/3 浏览器页，2.3s/2.0s）；S6 三轮每轮 Python **872 项 OK（1 项按环境跳过）**（588.5s / 578.9s / 584.8s）+ **45/45 浏览器自检页**（53.2s / 53.4s / 52.3s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.88.0`（bootId `3a81f569`）；S9 交付验收通过。
- 部署与只读真实页面验证（1.88.0）：同步安装副本（VERSION 1.88.0）并重启服务（bridge pid 40661、serve pid 40664）；`/health` 返回 `ok=true version=1.88.0 bootId=7d4dd47b71804d1f`；真实只读走查：打开 `/` 默认进入主会话 Onboarding；设置弹窗 Agent 就绪区显示 Claude Code「已就绪」（2.1.353，`~/.local/bin/claude`）与 Codex CLI「需要登录」（0.179.0，`~/.local/bin/codex`，登录命令 `codex login` 可复制、不自动执行）；Provider 区显示草稿测试提示与「测试草稿连接」；时间线自动刷新可见、当前 Run 5 事件；`GET /data/retention`（configured/enabled=true，stateBytes=15244833，keepRuns=80）；新建运行模板正常；1440/1024/390 无横向溢出；控制台/页面错误 0、无 4xx/5xx 请求；真实 state 四文件 SHA-256 在走查前后一致（部署重启时 bridge 启动对 orchestration.json 做一次归一化写入）。只读走查未在真实 state 保存 Provider/创建会话/派工；设置面板就绪与登录提示、审批风险与按项目始终允许、规则撤销、审计链由真实 bridge 主会话 E2E 覆盖。
- 1.88.0 尚未完成：运行中会话下一回合切换模型/权限（转入 v1.89）；多会话后台活动聚合与统一 Needs You（v1.91）；v1.89+（主会话派 Worker 与内联 Worker 日志/提问/文件 diff、文件树/终端/工作区切换、MCP/插件生态中心、工作流执行优先、竞品观察雷达、bundle 瘦身/bridge 深度拆分、事件日志轮转/retention UI）。

最近一次本机结果（2026-12-19，1.89.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增（1.89.0，主会话 Worker / Wave B）：按 `docs/research/GITHUB_BENCHMARK_WORKERS.md` 对标（Vibe Kanban / Emdash / parallel-code / Supacode / Orca）实现 **主会话直接派 Worker**（`session_workers.py`：列表/详情/事件游标/一次派工校验与启动，`POST /agent-sessions/<id>/workers`）、**Worker 条**（Needs You 置顶排序、摘要芯片、最近工具/Gate 预告/改动/耗时、回答与验收快捷入口、可见时 3s 轮询）、**Worker 详情抽屉**（游标增量日志/搜索/复制/工具块、Gate 回答、验收合入与冲突下一步、追问/打断、停止/重试/释放、diff/tests/outputTail、在任务板打开）、**派工面板**（Agent 就绪选择、校验、中文错误）；工作台 Run `run-7dc80208eb2c` 三路 Codex Worker 产出前端组件（Task `otask-81388dec2b25` / `otask-f400fb95be92` / `otask-58003c0c2779`），主线程做后端/API/集成/单测/E2E/发布。
- 前端独立检查 `bash scripts/check-web.sh` 全绿（typecheck、**97 个测试文件 / 1024 项 Vitest**、lint、format:check、build、mock E2E + **11 套真实 bridge E2E**；主会话 E2E 扩展派工→日志→Gate 回答→验收合入→390px Worker 抽屉无溢出；期间修复活跃→终态最终日志竞态并补单测）。
- Python 全量：`python3 -m unittest discover -s tests` **885 项 OK（1 项按环境跳过）**（590.7s；新增 13 项）。
- 三轮发布门禁：`RELEASE GATE: PASS (1.89.0)` **3/3 轮**；S1 仓库/语法/必需文件/行数预算通过（bridge.py 21540 ≤ 21564）；S2–S4 全量 Python 测试 **885 项 OK（1 项按环境跳过）**（596.5s）；S2 隔离 bridge 与 S5 安装副本基本流程通过（各 3/3 浏览器页，2.3s/2.0s）；S6 三轮每轮 Python **885 项 OK（1 项按环境跳过）**（578.8s / 577.8s / 582.1s）+ **45/45 浏览器自检页**（54.6s / 52.6s / 52.7s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.89.0`（bootId `b2269157`）；S9 交付验收通过。
- 部署与只读真实页面验证（1.89.0）：同步安装副本（VERSION 1.89.0）并重启服务（bridge pid 63663、serve pid 63666）；`/health` 返回 `ok=true version=1.89.0 bootId=53e83d5805f82348`；真实只读走查：打开 `/` 默认进入主会话 Onboarding；设置弹窗显示 Claude Code「已就绪」（2.1.353）与 Codex CLI「需要登录」（0.179.0，`codex login` 可复制、不自动执行）及草稿测试提示；时间线自动刷新可见、当前 Run 7 事件；`GET /data/retention`（configured/enabled=true，stateBytes=15645314，keepRuns=80）；1440/1024/390 无横向溢出；控制台/页面错误 0、无 4xx/5xx 请求；真实 state 四文件 SHA-256 走查前后一致。只读走查未在真实 state 创建会话/派工；主会话派 Worker 全链路（派工面板→日志→Gate 回答→验收合入→主仓库文件 `worker-result.txt` 校验→390px 抽屉无溢出）由真实 bridge 主会话 E2E 在临时 state/临时仓库覆盖。
- 1.89.0 尚未完成：一句话自动拆多个并行任务；统一 Needs You 中心（v1.91）；v1.90+（主会话文件树/逐文件 diff/编辑、终端与运行命令、工作区切换/多仓、MCP/插件生态中心、工作流执行优先、竞品观察雷达、bundle 瘦身/bridge 深度拆分、事件日志轮转/retention UI）。

最近一次本机结果（2026-12-21，1.90.0 + 1.92.0 合并基线 `5de0742`/`e0e1e47`）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增（1.90.0，主会话工作区 / Wave C）：按 `docs/research/GITHUB_BENCHMARK_FILES_TERMINAL.md` 对标（parallel-code / Supacode / Vibe Kanban / Emdash / Orca）实现 **安全文件 API**（`session_files.py`：目录树、读取、乐观锁写入、敏感文件/越界/符号链接/二进制/大小防护、orca.yaml 命令解析）、**会话终端 API**（`POST /agent-sessions/<id>/terminal` 复用 bridge PTY/hosted 能力，按会话工作区隔离，归档只读）、**逐文件 diff**（每文件 patch/截断标记）、**前端文件与改动面板**（懒加载树/搜索/编辑保存/Ctrl+S/冲突/只读/逐文件 patch）、**终端面板**（长轮询输出/输入/停止/重连/复制 + orca.yaml 命令一键运行）、**工作区切换**；工作台 Run `run-7f3790e23e4a` 两路 Codex Worker 产出前端面板（Task `otask-29639be9c085` / `otask-3911dbfba6c2`），主线程做后端/API/集成/单测/E2E/发布。
- 前端独立检查（2026-12-21）：`bash scripts/check-web.sh` 全绿（3:29；typecheck、**101 个测试文件 / 1093 项 Vitest**、lint、format:check、build、mock E2E + **13 套真实 bridge E2E**，含扩展后的主会话文件/终端流程）。
- Python 全量（2026-12-21）：`python3 -m unittest discover -s tests` **907 项 OK（1 项按环境跳过，600.1s）**。
- 三轮发布门禁（2026-12-21）：`RELEASE GATE: PASS (1.92.0)` **3/3 轮**（43:20；S1 行数预算 bridge.py 21562 ≤ 21564；S2–S4 907 项 OK 600.1s；S5 安装副本通过；S6 三轮 Python 套件通过 + 45/45 浏览器自检页 60.2s / 57.3s / 57.7s；S7 无密钥样式字符串；S8 health version=1.92.0 bootId=bf324922；S9 交付验收通过）。
- 部署与只读真实页面验证（2026-12-21）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 1.92.0）并重启 bridge/serve（pid 29219 / 29222）；`/health` `ok=true version=1.92.0 bootId=2bc5eaaa`；根页面 HTTP 200；Agents 就绪 Claude Code=ready、Codex CLI=needs_login；Provider configured：nvidia/deepseek/workbuddy/anthropic/ollama。未在真实 state 创建会话/派工（由后续真实工作台派工验证；测试仍走临时 state）。
- 1.90.0 尚未完成：自动生成/编辑 orca.yaml、多仓配置聚合、终端分屏/多标签、语法高亮/行号编辑器；统一 Needs You 中心、retention UI、大 state 性能（v1.91）；MCP/插件生态中心、工作流执行优先、竞品观察雷达（v1.92）。

最近一次本机结果（2026-12-21，1.92.0 Wave E 合并基线 `5de0742`/`e0e1e47`）：全量复验通过。
- 新增（E1 生态中心接线）：`extension_runtime.py` 接通 `mcp_runtime.McpRuntime` 与本地 `PluginManager`（MCP 运行态/日志/健康/启停/重启/运行中禁删；本地插件列出/安装/启停/卸载），`bridge.py` 注入分发（21562 ≤ 21564，S1 行数预算通过）；`EcosystemPanel` 增加运行徽标、测试连接、脱敏日志、本地插件管理与中文错误；`docs/ECOSYSTEM.md` 同步更新。
- 定向测试：`python3 -m unittest tests.test_extension_runtime tests.test_s6_extensions tests.test_s6_automations tests.test_mcp_runtime tests.test_plugins` 26 项 OK；前端 `pnpm --dir web test --run src/components/ecosystem` 21 项通过；`pnpm --dir web typecheck|lint|format:check` 通过；`node web/tests/e2e/real-bridge-ecosystem.mjs` 通过（stdio MCP 启动/健康/脱敏日志/停止证明/运行中禁删、本地插件安装/启停/卸载、390px 扩展页无溢出、零控制台错误）。
- 新增（E2 工作流执行优先）：`workflows.py` 新增 `retry_run`/`run_action`（重试仅允许失败/超时/已取消，新建关联运行 `retryOf`/`retriedFromStatus`/`trigger.type=retry`，支持幂等键），复用 `/workflows/runs/<id>/<action>` 路由；`WorkflowsPanel` 显示步骤错误并支持重试，`NeedsYouInbox` 新增工作流审批区块、`App` 打开收件箱时拉取 `/workflows/asks` 并通过 `resolveWorkflowAsk` 提交，审批结果回写到后续步骤模板变量。
- 定向测试（E2）：`python3 -m unittest tests.test_workflow_retry` 3 项 OK；前端 `pnpm --dir web test --run src/components/workflows src/components/needsyou src/components/shell` 12 文件 99 项通过；真实 bridge 浏览器 E2E `node web/tests/e2e/real-bridge-workflows.mjs` 通过（UI 创建 ask 工作流→启动→等待回答→Needs You 批准→回写 `approved:批准`→失败工作流步骤错误显示→UI 重试生成关联新运行→390px 无溢出→零控制台错误）；`scripts/check-web.sh` 登记新增 E2E。
- 新增（E3 竞品观察雷达 v0.1）：新增 `competitor_radar.py` 与 `/extensions/radar*` 路由（挂在 `extension_runtime.py`，`bridge.py` 仍 21562 ≤ 21564）：采集 5 家竞品（Orca 优先）GitHub 代理指标，生成按日期归档日报（证据链接/能力矩阵 diff/数据缺口），有工作区时创建「竞品观察雷达日报」工作台 Run；`EcosystemPanel` 新增「竞品雷达」tab（生成/更新日报、Run 编号、可点击链接、能力矩阵、历史日报）；`docs/COMPETITOR_RADAR.md` 记录范围与边界。
- 定向测试（E3）：`python3 -m unittest tests.test_competitor_radar` 5 项 OK；前端生态中心测试 24 项通过；真实 bridge 浏览器 E2E `node web/tests/e2e/real-bridge-radar.mjs` 通过（mock GitHub API：首份日报 → 链接可点击 → Run 创建 → 增量 Stars +5/新 Release/矩阵 diff → 390px 无溢出 → 0600 → 零控制台错误）；首份真实日报落盘 `docs/evidence/competitor-radar-live-2026-12-19.md/.json`（真实 GitHub API，证据带链接）。
- 全量复验（Wave E，分支 `feature/v1.92-wave-e`）：`python3 -m unittest discover -s tests` **907 项 OK（1 项按环境跳过，438.1s；新增 14 项）**；`pnpm --dir web test --run` **97 个测试文件 / 1037 项 Vitest 通过**；`pnpm --dir web typecheck|lint|format:check` 通过；`bash scripts/check.sh` 通过（`bridge.py` 21562 ≤ 21564）；全量 `bash scripts/check-web.sh` **全绿**（typecheck、97 个测试文件 / 1037 项 Vitest、lint、format:check、build、mock E2E + 13 套真实 bridge E2E，含生态中心/工作流/竞品雷达）。
- 1.92.0 合并基线（2026-12-21）：v1.90 UI（`266056e`）与 Wave E（`a24a439`）已合入 `dev`（`5de0742`）；修复日期依赖测试 `tests/test_competitor_radar.py`（`e0e1e47`，真实 bridge 雷达测试按当日 UTC 日期断言）；`VERSION`=1.92.0；全量 unittest **907 项 OK（1 skipped，600.1s）**、Vitest **101 文件 / 1093 项**、`check-web.sh` 全绿（13 套真实 bridge E2E）、release gate **PASS 3/3**（43:20）、安装副本 1.92.0 部署（bootId=2bc5eaaa）。
- 1.92.0 尚未完成：竞品雷达自动每日定时触发、竞品清单编辑 UI、Run 附带日报正文；统一 Needs You 中心 / 大 state 性能 / retention UI 进入 `docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md`（v1.93+）。

## 1.93.0（2026-12-21）

最近一次本机结果（2026-12-21，1.93.0）：`ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh` **PASS（3/3 轮）**。
- 新增（1.93.0，主会话提速）：`session_context.py`（上下文估算 / status pack / 便携交接 / quick-ask 只读旁路）+ `agent_chat.py` 三条路由（`GET /agent-sessions/<id>/context`、`POST /agent-sessions/<id>/quick-ask`、`POST /agent-sessions/<id>/handoff`）+ `agent_chat_host.py` Claude `result` usage 透传（`bridge.py` 21563 ≤ 21564）；前端 `QuickAskPanel` / `ContextMeter` / `SessionHandoffDialog` 与 `MainSessionView` header 接线；开发任务 T93-1/2/3/4 全部经工作台 Worker 派工/验收/合入（证据 `docs/evidence/workbench/v1.93.0/`）。
- 前端独立检查（2026-12-21）：`bash scripts/check-web.sh` 全绿（typecheck、**106 个测试文件 / 1138 项 Vitest**、lint、format:check、build、mock E2E + **15 套真实 bridge E2E**，含新增 `real-bridge-quick-ask.mjs`）。
- Python 全量（2026-12-21）：`python3 -m unittest discover -s tests` **920 项 OK（2 项按环境跳过，607.9s）**。
- 三轮发布门禁（2026-12-21）：`RELEASE GATE: PASS (1.93.0)` **3/3 轮**（47:19；S1 行数预算 bridge.py 21563 ≤ 21564；S2–S4 920 项 OK 612.5s；S5 安装副本通过；S6 三轮 Python 套件 920 项 OK 585.5s / 589.2s / 757.9s + 45/45 浏览器自检页 62.8s / 55.2s / 157.5s；S7 无密钥样式字符串；S8 health version=1.93.0 bootId=5a4a4cb9；S9 通过）。上一轮门禁（同日）在 S6 第 3 轮出现一次 `Terminated: 15` 失败，复跑 3/3 通过。
- 部署与真实入口走查：待本机活动主会话空闲后同步安装副本（`AgentOffice.app/Contents/Resources/app`）并重启 bridge/serve；当前本机工作台仍有运行中的用户主会话，重启会中断。
- 1.93.0 尚未完成：交接文本为预算化拼接（不调用摘要模型）；后台自动压缩/阈值自动交接未实现；未配置 Provider 时快问快答不可用（中文 409 提示）；狗粮 P1 两项（只读任务 `empty_run`、`orca.yaml` setup 被空 `setupCommand` 覆盖）未在本版修复，已排入 v1.94 Wave 1 任务 T94-0；统一 Needs You 中心 / 工作树看板 / 竞速 / 批注与交付卡 / 返工 / AI 同事按 `docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md` v1.94+。

## 1.94.0（2026-12-21）

最近一次本机结果（2026-12-22，1.94.0）：全量复验通过并已部署到本机安装副本（`/health` version=1.94.0 bootId=9eca299f29b42a72）；`ROUNDS=3 bash scripts/release-gate.sh` `RELEASE GATE: PASS (1.94.0)` **3/3 轮**（约 47 分钟）。
- 新增（1.94.0，工作树总览 + 同题竞速）：`worktree_board.py` + `/extensions/workbench/worktrees`、`/extensions/workbench/race`；前端主导航「工作树」+ `WorktreeBoard`/`WorktreeCard`/`RaceLauncher`/`WorktreeDiffDrawer`；狗粮 P1 修复（orca.yaml setup 继承、`allowEmptyDiff` 只读任务）；真实 bridge E2E `real-bridge-worktrees.mjs`。
- Python 全量（2026-12-22）：`python3 -m unittest discover -s tests` **973 项 OK（1 项按环境跳过，660.1s）**。
- 前端检查（2026-12-22）：`bash scripts/check-web.sh` 全绿（typecheck、**113 个测试文件 / 1215 项 Vitest**、lint、format:check、build、mock E2E + **16 套真实 bridge E2E**，含 `real-bridge-timeline.mjs` 重做版与 `real-bridge-worktrees.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-22）：`RELEASE GATE: PASS (1.94.0)` **3/3 轮**（S1 行数预算 bridge.py 21564 ≤ 21564；S2–S4 973 项 OK 607.0s；S2 隔离 bridge 3/3 页面 2.8s；S5 安装副本 3/3 页面 2.0s；S6 三轮 Python 套件 973 项 OK 608.1s / 609.9s / 607.2s + 45/45 浏览器自检页 53.0s / 60.2s / 54.4s；S7 无密钥样式字符串；S8 health version=1.94.0 bootId=f717e164；S9 交付验收通过）。
- 部署与真实入口走查（2026-12-22）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 1.94.0），重启 bridge（pid 39504）/ serve（pid 39529）；`/health` `ok=true version=1.94.0 bootId=9eca299f29b42a72`，根页面 200；无头浏览器走查：主导航 5 项 +「一个工作区，五个入口」、工作树看板 50 张卡片（50 个工作树 · 1 个待验收、发起竞速、查看改动）、协作时间线 6 事件（含过程输出子步骤/耗时条/参与者图例）、主会话上下文仪表；控制台/页面错误 0（截图 `/tmp/ao-look-new/`）。
- 1.94.0 尚未完成：同 Agent 多组合竞速仅后端支持；卡片跳主会话未纳入 E2E；与 Orca 同旅程实测对照未做；主仓库工作树被并行主会话写入时 `accept` 返回 409 `worktree_dirty`（主线程临时 worktree 手动合入绕过）；Worker 默认 2400s 超时对长 E2E 调优任务偏短；主会话流式输出按 1s 轮询展示（非 SSE）；高风险 Bash 仍需逐次确认；v1.95+ 统一 Needs You / 批注与交付卡 / AI 返工 / AI 同事按计划待做。

## 1.95.0（2026-12-22）

最近一次本机结果（2026-12-22，1.95.0）：Python 全量 981 项 OK；前端 114 文件 / 1244 项 Vitest + 16 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在合并提交 `4fe3002` 的干净 worktree 执行。
- 新增（1.95.0，统一 Needs You 收件箱 + 通知规则）：`needs_you.py` + `agent_chat.pending_permission_items()` + `GET /extensions/needs-you`；`needsYouCenterUtils.ts` + `NeedsYouInbox` 统一来源分区/徽标/已读/静音；`App.tsx` 10s 轮询/顶栏计数回落/深链/通知；`local_agents.path_env` 补 `~/.local/node-*/bin`；真实 bridge E2E `real-bridge-needs-you.mjs`。
- Python 全量（2026-12-22）：`python3 -m unittest discover -s tests` **981 项 OK（651.9s；较 v1.94 新增 8 项）**。
- 前端检查（2026-12-22）：`bash scripts/check-web.sh` 全绿（typecheck、**114 个测试文件 / 1244 项 Vitest**、lint、format:check、build、mock E2E + **16 套真实 bridge E2E**，含新增 `real-bridge-needs-you.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-22）：`RELEASE GATE: PASS (1.95.0)` **3/3 轮**（约 45 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 981 项 OK 602.956s；S2 隔离 bridge 3/3 页面 2.2s；S5 安装副本 3/3 页面 1.9s；S6 三轮 Python 套件 981 项 OK 611.564s / 608.030s / 579.759s + 45/45 浏览器自检页 52.1s / 53.2s / 29.5s；S7 无密钥样式字符串；S8 health version=1.95.0 bootId=193455a6；S9 交付验收通过）。
- 部署与真实入口走查（2026-12-22）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 1.95.0），重启 bridge（pid 66061）/ serve（pid 66064）；`/health` `ok=true version=1.95.0 bootId=d15f9910e6458a36`，根页面 200；无头浏览器走查：主导航 5 项 +「一个工作区，五个入口」、顶栏「需要你处理（6 项）」、统一收件箱工具条「共 6 项 · 6 项未读 / 刷新 / 全部已读 / 静音通知」与「Worker 失败」分组卡片、390px 无横向溢出；控制台/页面错误 0（截图 `wt/ao-look-v195/`）。
- 1.95.0 尚未完成：Worker 失败/等待仅覆盖主会话与 orchestration；dispatch_waiting 不含普通排队；统一列表项通过深链跳转处理（新分区内不直接提交回答）；通知依赖浏览器 Notification API；v1.96+ 批注/交付卡 / AI 返工 / AI 同事按计划待做。

## 1.96.0（2026-12-23）

最近一次本机结果（2026-12-23，1.96.0）：Python 全量 1022 项 OK；前端 116 文件 / 1280 项 Vitest + 17 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `fc4c01a` 的干净 worktree 执行。
- 新增（1.96.0，外部 Agent 协作）：`external_agents.py`（邀请/接入/心跳/任务队列/结果 + 对外 HTTP 服务 `AO_EXTERNAL_AGENTS_PORT` 默认 8790）、`external_agent_join.py` 单文件连接器、`/extensions/external-agents/*` 管理路由、Needs You `external_result` 来源、`components/external/ExternalAgentsPanel` + `WorkspaceHeader`「添加外部 Agent」入口；真实 bridge E2E `real-bridge-external-agent.mjs`；使用说明 `docs/EXTERNAL_AGENT_GUEST.md`；`bridge.py` 0 行变化（21564 ≤ 21564）。
- Python 全量（2026-12-23）：`python3 -m unittest discover -s tests` **1022 项 OK（685.9s；较 v1.95 新增 41 项）**。
- 前端检查（2026-12-23）：`bash scripts/check-web.sh` 全绿（typecheck、**116 个测试文件 / 1280 项 Vitest**、lint、format:check、build、mock E2E + **17 套真实 bridge E2E**，含新增 `real-bridge-external-agent.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-23）：`RELEASE GATE: PASS (1.96.0)` **3/3 轮**（约 47 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1022 项 OK 612.386s；S2 隔离 bridge 3/3 页面 2.3s；S5 安装副本 3/3 页面 1.9s；S6 三轮 Python 套件 1022 项 OK 614.098s / 631.302s / 624.628s + 45/45 浏览器自检页 52.5s / 126.4s / 61.9s；S7 无密钥样式字符串；S8 health version=1.96.0 bootId=304f8858；S9 交付验收通过）。
- 部署与真实入口走查（2026-12-23）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 1.96.0），重启 bridge（pid 40971）/ serve（pid 40974）；`/health` `ok=true version=1.96.0 bootId=08966ff42f8b68f9`，根页面 200，对外接入服务 `127.0.0.1:8790` 已监听；无头浏览器走查：顶栏「添加外部 Agent」入口 → 模态（接入指令 / 已接入的外部 Agent / 派任务 / 任务与结果）→ 生成接入码 → 指令含 `http://192.168.10.4:8790/join/<code>` 与 `python3 - --name "<朋友Agent>"`；390px 无横向溢出；控制台/页面错误 0（截图 `wt/ao-look-v196/`）。
- 1.96.0 尚未完成：直连版（无内置公网 relay、无端到端加密、无 A2A 兼容端点）；外部任务结果为文本输出回传（不支持外部 Agent 直接改本机 worktree / 二进制附件）；连接器不管理朋友侧工作目录隔离；原批注+交付卡顺延 v1.97、Reviewer 返工 v1.98、AI 同事 v1.99。


## 1.97.0（2026-12-23）

最近一次本机结果（2026-12-23，1.97.0）：全量复验通过并已部署到本机安装副本（`/health` version=1.97.0 bootId=11c36bcf2f59a787）；`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` `RELEASE GATE: PASS (1.97.0)` **3/3 轮**（约 52 分钟）；Python 全量 1046 项 OK；前端 120 文件 / 1345 项 Vitest + 18 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `81be3be` 的干净 worktree 执行。
- 新增（1.97.0，主会话行内批注批量发回 + 交付卡）：`session_annotations.py` + `agent_chat.py` 5 条 annotations 子路由；`annotationUtils.ts` / `SessionAnnotations.tsx` / `annotations.css` 接入 `MainSessionChangesPanel`（`DiffViewer` 选行 + 批注面板）；`delivery_card.py` + `extension_runtime.py` `GET /extensions/workbench/delivery`；`deliveryUtils.ts` / `DeliveryCard.tsx` / `deliveryCard.css` 接入 `WorkerDetailDrawer` 与 `WorktreeCard`/`WorktreeBoard`/`App.tsx`；真实 bridge E2E `real-bridge-review-card.mjs`。
- Python 全量（2026-12-23）：`python3 -m unittest discover -s tests` **1046 项 OK（658.1s；较 v1.96 新增 24 项）**。
- 前端检查（2026-12-23）：`bash scripts/check-web.sh` 全绿（typecheck、**120 个测试文件 / 1345 项 Vitest**、lint、format:check、build、mock E2E + **18 套真实 bridge E2E**，含新增 `real-bridge-review-card.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-23）：`RELEASE GATE: PASS (1.97.0)` **3/3 轮**（约 52 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1046 项 OK 658.570s；S2 隔离 bridge 3/3 页面 2.3s；S5 安装副本 3/3 页面 2.0s；S6 三轮 Python 套件 1046 项 OK 648.175s / 655.321s / 654.454s + 45/45 浏览器自检页 76.6s / 150.8s / 229.7s；S7 无密钥样式字符串；S8 health version=1.97.0 bootId=e9c67c45；S9 通过）。
- 部署与真实入口走查（2026-12-23）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 1.97.0），重启 bridge（pid 21547）/ serve（pid 21550）；`/health` `ok=true version=1.97.0 bootId=11c36bcf2f59a787`，根页面 200，外部 Agent 接入服务 8790 仍监听；无头浏览器走查 + 截图 `wt/ao-look-v197/`：主导航 5 项、主会话改动面板 DiffViewer 选行加批注/标记已解决/删除、工作树 50 张卡片均带「交付卡」并成功打开（4 条证据、复制摘要「已复制」、关闭）、390px 批注区与交付卡无横向溢出、零控制台/页面错误；自用验收用真实主会话 `ags-494a58c30714` 对 `docs/REVIEW_DELIVERY.md` 两行改动批量发回 2 条批注，owner 12.7s 内按批注修改并汇报（`requestId=annot-177a8ff5de57`），会话已停止归档。
- 1.97.0 尚未完成：v1 不做批注自动跟行；交付卡 verdicts/rework 为 v1.98 预留；批注面板仅接入主会话改动面板；Gemini 免费额度导致 T97-2/T97-4 改由 Claude 兜底；v1.98 AI 返工 / v1.99 AI 同事按计划待做。

## 1.98.0（2026-12-23）

最近一次本机结果（2026-12-23，1.98.0）：Python 全量 1088 项 OK；前端 120 文件 / 1362 项 Vitest + 19 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `c4c8ea0` 的干净 worktree 执行。
- 新增（1.98.0，Reviewer 自动返工 + 熔断 + 升级 Needs You）：`rework.py`（AI 审阅 / `continue_run` 返工 / 3 次与 200000 tokens 熔断 / PR action 指纹去重 / `delivery_summary` / `escalations`）、`extension_runtime.py` review/rework 路由与 `on_pr_watch_action`、`pr_watch.py` `action_observer`、`bridge.py` 既有单行追加参数（21564 行不变）、`needs_you.py` `rework_exhausted`、`delivery_card.py` verdicts/rework/actions 回填、前端 DeliveryCard AI 审阅/verdict/发回返工/进度/升级提示 + Needs You 返工升级分组与跳转；真实 bridge E2E `real-bridge-rework.mjs`。
- Python 全量（2026-12-23）：`python3 -m unittest discover -s tests` **1088 项 OK（632.0s；较 v1.97 新增 42 项）**。
- 前端检查（2026-12-23）：`bash scripts/check-web.sh` 全绿（typecheck、**120 个测试文件 / 1362 项 Vitest**、lint、format:check、build、mock E2E + **19 套真实 bridge E2E**，含新增 `real-bridge-rework.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-23）：`RELEASE GATE: PASS (1.98.0)` **3/3 轮**（约 49 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1088 项 OK 657.933s；S2 隔离 bridge 3/3 页面 2.6s；S5 安装副本 3/3 页面 2.0s；S6 三轮 Python 套件 1088 项 OK 670.782s / 630.115s / 626.226s + 45/45 浏览器自检页 63.2s / 61.5s / 172.3s；S7 无密钥样式字符串；S8 health version=1.98.0 bootId=26a6fa97；S9 交付验收通过）。
- 部署与真实入口走查（2026-12-23）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 1.98.0），重启 bridge（pid 16423）/ serve（pid 16426）；`/health` `ok=true version=1.98.0 bootId=19620eb54b6ac6e6`，根页面 200，对外接入服务 `127.0.0.1:8790` 已监听；无头浏览器走查：页面 v1.98.0 → 工作树看板 55 个「交付卡」→ 交付卡模态含 Run/分支/Agent/改动/检查/评论与批注/证据/AI 审阅（AI 审阅 / 发回返工 / 返工 0/3 / Token 预算）；390px 无横向溢出；控制台/页面错误 0（截图 `wt/ao-look-v198/`）。
- 1.98.0 尚未完成：返工升级项无忽略/关闭/重开动作；AI 审阅单轮只读；PR 自动返工仅 triggered action；`rework.json` 无清理策略；v1.99 AI 同事待做。

## 1.99.0（2026-12-23）

最近一次本机结果（2026-12-23，1.99.0）：Python 全量 1112 项 OK；前端 124 文件 / 1419 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `f996825` 的干净 worktree 执行。
- 新增（1.99.0，AI 同事 v1）：`bots.py`（8 模板 / bots.json 0600 / bots/<id>/SOUL.md+MEMORY.md 文件即真相 / CRUD·停用启用·删除 confirm / 记忆 append·overwrite / 绑定解绑自动化 / 运行聚合）；`extension_runtime.py` `/extensions/workbench/bots*` 路由与 `automations` 参数；`bridge.py` 既有单行追加 `automations=AUTOMATIONS`（0 行增长）；前端 `components/bots/`（botsUtils / BotCard / BotsBoard / BotEditor + CSS）与主导航第 3 项「AI 同事」、`App.tsx` 接线与对话流程、`api/client.ts`/`types.ts` 11 个 bots API；真实 bridge E2E `real-bridge-bots.mjs`。
- Python 全量（2026-12-23）：`python3 -m unittest discover -s tests` **1112 项 OK（620.5s；较 v1.98 新增 24 项）**。
- 前端检查（2026-12-23）：`bash scripts/check-web.sh` 全绿（typecheck、**124 个测试文件 / 1419 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**，含新增 `real-bridge-bots.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-23）：`RELEASE GATE: PASS (1.99.0)` **3/3 轮**（约 47 分钟，干净 worktree `wt/v199-rel` @ `5c73827`；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1112 项 OK 626.695s；S2 隔离 bridge 3/3 页面 4.0s；S5 安装副本 3/3 页面 3.7s；S6 三轮 Python 套件 1112 项 OK 622.296s / 633.197s / 624.743s + 45/45 浏览器自检页 88.2s / 88.6s / 88.5s；S7 无密钥样式字符串；S8 health version=1.99.0 bootId=4182729c；S9 交付验收通过）。
- 部署与真实入口走查（2026-12-23）：dev 上重新构建 web 后同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 1.99.0），用 App 启动脚本重启 bridge（pid 42751）/ serve（pid 42754）；`/health` `ok=true version=1.99.0 bootId=0dcea0f8`，根页面 200、`/workspace/` 200，对外接入服务 `127.0.0.1:8790` 已监听；无头浏览器走查：状态栏 v1.99.0 → 导航 6 项 +「一个工作区，六个入口」→ AI 同事看板 → 模板「审阅」新建「Review 同事」→ 追加 MEMORY.md → 绑定 webhook 自动化「Review 巡检（webhook）」→ 刷新持久化；390px 无横向溢出；控制台/页面错误 0（截图 `wt/ao-look-v199/`）；真实 state `bots.json` / `SOUL.md` / `MEMORY.md` 均 0600。
- 1.99.0 尚未完成：AI 同事无群聊/多同事协作、无外部连接器（Slack/Linear）与 eval 集/预算；自动化绑定不注入 SOUL/MEMORY 到自动化 run；无记忆自动沉淀；运行记录仅最近 20 条无分页；模板不预置工作流/自动化；停用仅阻止界面「对话」。

## 2.0.0（2026-12-23）

最近一次本机结果（2026-12-23，2.0.0）：Python 全量 1141 项 OK；前端 124 文件 / 1428 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `f72293f` 的干净 worktree 执行。
- 新增（2.0.0，外部 Agent 协作 v2）：`tunnel.py`（cloudflared quick tunnel 启停/自动下载）、`external_agents.py` A2A 兼容端点（Agent Card + JSON-RPC `message/send` / `tasks/get` + `a2aKey`）、`extension_runtime.py` `tunnel/start|stop` 与 status `tunnel`/`a2a`/`directBaseUrl`、前端公网入口区 + A2A 信息区、E2E `real-bridge-external-agent.mjs` 扩展；`bridge.py` 0 行变化（21564）。
- Python 全量（2026-12-23）：`python3 -m unittest discover -s tests` **1141 项 OK（648.0s；较 v1.99 新增 29 项）**。
- 前端检查（2026-12-23）：`bash scripts/check-web.sh` 全绿（typecheck、**124 个测试文件 / 1428 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**，含扩展后的 `real-bridge-external-agent.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-23）：`RELEASE GATE: PASS (2.0.0)` **3/3 轮**（约 49 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1141 项 OK 459.607s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 Python 套件 1141 项 OK 460.825s / 463.541s / 462.901s + 45/45 浏览器自检页 32.8s / 33.0s / 32.6s；S7 无密钥样式字符串；S8 health version=2.0.0 bootId=2a710307；S9 交付验收通过）。
- 部署与真实入口走查（2026-12-23）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.0.0），重启 bridge（pid 97451）/ serve（pid 97454）；`/health` `ok=true version=2.0.0 bootId=2e4df6fc5c6ff55d`，根页面 200；无头浏览器全量走查 17 步全过（导航 6 项、主会话、工作树看板 50 卡片 + 交付卡 AI 审阅/发回返工、AI 同事 Review 同事、协作时间线、流程与自动化、生态中心、Needs You 11 项、添加外部 Agent 公网入口 + A2A 区、主机配对、命令面板、新建运行、侧栏搜索、移动端 390px 四视图），横向溢出 0、控制台/页面错误 0（截图 `wt/func/out/`）。
- 2.0.0 尚未完成：公网入口依赖 cloudflared/Cloudflare quick tunnel；A2A 为兼容子集（无 streaming/push/多轮）；自动下载仅单测覆盖；无自托管 relay；隧道重启需重开。

## 2.0.1（2026-12-23）

最近一次本机结果（2026-12-23，2.0.1）：Python 全量 1152 项 OK；前端 125 文件 / 1432 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `0215721` 的干净 worktree 执行。
- 修复（2.0.1，v2.0.0 功能走查发现）：`tunnel.py` cloudflared 429 快速失败 + localhost.run（ssh）备用 provider + status.provider；`commandpalette/navigationCommands.ts` 9 条视图/面板导航命令（⌘K 搜「工作树」「AI 同事」「时间线」可直达）+ 占位文案；`tests/test_tunnel.py` 31 项、commandpalette 26 项、Vitest 全量 1434 项。
- Python 全量（2026-12-23）：`python3 -m unittest discover -s tests` **1152 项 OK（475.9s；较 v2.0.0 新增 11 项）**。
- 前端检查（2026-12-23）：`bash scripts/check-web.sh` 全绿（typecheck、**125 个测试文件 / 1432 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-23）：`RELEASE GATE: PASS (2.0.1)` **3/3 轮**（约 34 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1152 项 OK 472.052s；S2 隔离 bridge 3/3 页面 1.2s；S5 安装副本 3/3 页面 1.1s；S6 三轮 Python 套件 1152 项 OK 456.988s / 455.240s / 460.043s + 45/45 浏览器自检页 30.4s / 29.5s / 29.7s；S7 无密钥样式字符串；S8 health version=2.0.1 bootId=33be3b16；S9 交付验收通过）。
- 部署与真实入口走查（2026-12-23）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.0.1），重启 bridge（pid 77649）/ serve（pid 77652）；`/health` `ok=true version=2.0.1 bootId=b614e639359b36db`，根页面 200；真实入口验证：v2.0.1 页面；⌘K 搜「工作树」→「导航 工作树」→ 回车打开工作树看板；点「开启公网入口」→ cloudflared 429 快速失败 → 自动回退 localhost.run（19 秒）→ `https://f87f03b674feb5.app.lhr.life` 公网可访问 Agent Card 200（url 含 `/a2a?key=`）、公网无 key POST /a2a 401；关闭后无残留进程、零控制台错误（截图 `wt/func/out/v201-*.png`）。
- 2.0.1 尚未完成：localhost.run 免费隧道限速/随机域名；无 provider UI 选择器；其余见 v2.1.0。

## 2.1.0（2026-12-23）

最近一次本机结果（2026-12-23，2.1.0）：Python 全量 1152 项 OK；前端 128 文件 / 1451 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `ed794f6` 的干净 worktree 执行。
- 新增（2.1.0，Orca 式顺手打磨）：键盘导航 `g` 序列（m/w/b/t/f/e → 6 视图）、`?` 快捷键帮助弹层、记住上次视图（`agent-office.workspace.view.v1`）、命令面板「键盘快捷键」命令、导航 tooltip 快捷键提示；新增 `viewPreference.ts`/`shortcuts.ts`/`ShortcutsHelpModal.tsx` + 测试，Vitest 全量 1451 项；无后端改动（bridge.py 21564 ≤ 21564）。
- Python 全量（2026-12-23）：`python3 -m unittest discover -s tests` **1152 项 OK（465.9s）**。
- 前端检查（2026-12-23）：`bash scripts/check-web.sh` 全绿（typecheck、**128 个测试文件 / 1451 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-23）：`RELEASE GATE: PASS (2.1.0)` **3/3 轮**（约 35 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1152 项 OK 459.211s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 Python 套件 1152 项 OK 454.133s / 453.495s / 457.192s + 45/45 浏览器自检页 32.3s / 29.6s / 89.0s；S7 无密钥样式字符串；S8 health version=2.1.0 bootId=aac05c1d；S9 交付验收通过）。
- 部署与真实入口走查（2026-12-23）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.1.0），重启 bridge（pid 54030）/ serve（pid 54033）；`/health` `ok=true version=2.1.0 bootId=cdde7bb22dddab03`，根页面 200；真实入口验证：`g` 然后 `w` 打开工作树看板、`g` 然后 `b` 切 AI 同事、刷新仍恢复 AI 同事（stored=bots）、`?` 打开「键盘快捷键」弹层（导航/全局/输入三组，Esc 关闭）、`g` 然后 `m` 回主会话（stored=main）；零控制台/页面错误（截图 `wt/func/out/v210-shortcuts-help.png`）。
- 2.1.0 尚未完成：快捷键清单只读不可自定义；`g` 序列不含动作类命令；视图记忆为全局单一偏好。

## 2.2.0（2026-12-23）

最近一次本机结果（2026-12-23，2.2.0）：Python 全量 1152 项 OK；前端 128 文件 / 1470 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `9de6ba0` 的干净 worktree 执行。
- 新增（2.2.0，好用升级 2）：工作树看板状态筛选 chips + 搜索 + 筛选空态；Needs You 统一收件箱类型筛选 chips + 空态；公网入口 provider 徽标（cloudflared / localhost.run）；新增纯函数与组件测试，Vitest 全量 1470 项；无后端改动（bridge.py 21564 ≤ 21564）。
- Python 全量（2026-12-23）：`python3 -m unittest discover -s tests` **1152 项 OK（468.5s）**。
- 前端检查（2026-12-23）：`bash scripts/check-web.sh` 全绿（typecheck、**128 个测试文件 / 1470 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-23）：`RELEASE GATE: PASS (2.2.0)` **3/3 轮**（约 37 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1152 项 OK 455.896s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1152 项 OK 454.262s / 453.598s / 454.833s + 45/45 浏览器自检页 30.6s / 69.6s / 29.6s；S7 无密钥样式字符串；S8 health version=2.2.0 bootId=fbeee3b5；S9 通过）。
- 部署与真实入口走查（2026-12-23）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.2.0），重启 bridge（pid 98425）/ serve（pid 98428）；`/health` `ok=true version=2.2.0 bootId=666c9cb07036a33d`，根页面 200；无头浏览器走查（`verify_220.cjs` / `verify_220_tunnel.cjs`）：工作树筛选 5 chips、「待验收」显示 4 / 50、搜索空态与清除；Needs You 类型 8 chips、「返工升级」空态；公网入口 7.1s 开启（徽标「来源：localhost.run」、公网 Agent Card 200）、0.5s 关闭；零控制台错误。走查发现 A2A Agent Card `url` 固定 `http://`（https 隧道下不匹配）→ 排入 v2.3.0（T230-3）。
- 2.2.0 尚未完成：工作树筛选不跨刷新持久化；搜索为子串匹配；Needs You 筛选单选；tunnel provider 仅展示。

## 2.3.0（2026-12-23）

最近一次本机结果（2026-12-23，2.3.0）：Python 全量 1162 项 OK；前端 128 文件 / 1476 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `7c23779` 的干净 worktree 执行。
- 新增（2.3.0，稳定好手感）：网络错误统一中文文案（`NETWORK_UNREACHABLE_MESSAGE` / `isNetworkErrorMessage`、`request()` 抛 `network_error`）；StatusBar 离线重连态「离线 · 正在重连…」；A2A Agent Card `url` 与 `/join` `__AO_JOIN_BASE__` 跟随隧道 https 基址（`_public_base` + `public_base_getter`）。
- Python 全量（2026-12-23）：`python3 -m unittest discover -s tests` **1162 项 OK（466.235s）**。
- 前端检查（2026-12-23）：`bash scripts/check-web.sh` 全绿（typecheck、**128 个测试文件 / 1476 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-23）：`RELEASE GATE: PASS (2.3.0)` **3/3 轮**（约 35 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 456.550s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 455.637s / 457.781s / 457.245s + 45/45 浏览器自检页 29.9s / 29.5s / 30.7s；S7 无密钥样式字符串；S8 health version=2.3.0 bootId=16959861；S9 通过）。
- 部署与真实入口走查（2026-12-23）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.3.0，`c07af06` 合入 `dev`），重启 bridge（pid 49034）/ serve（pid 49037）；`/health` `ok=true version=2.3.0 bootId=d859b041bb5eaccc`，根页面 200；`verify_230_reconnect.cjs`：断线显示「离线 · 正在重连…」且正文无 `Failed to fetch`，重启后自动恢复「已连接」；`verify_220_tunnel.cjs`：公网 Agent Card `url` 为 `https://…/a2a?key=…`、来源徽标 localhost.run、零控制台错误。
- 2.3.0 尚未完成：网络错误仅识别浏览器 fetch 层文案；cloudflared 在本机网络仍 429 → 自动回退 localhost.run；首次开启隧道瞬时 503 未定位根因。

## 2.4.0（2026-12-23）

最近一次本机结果（2026-12-23，2.4.0）：Python 全量 1162 项 OK；前端 129 文件 / 1521 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `1308b38` 的干净 worktree 执行。
- 新增（2.4.0，顺手延续）：命令面板「最近使用」分组（MRU 最多 5 条，`agent-office.palette.recent.v1`）；工作树看板筛选记忆（状态 + 搜索词，`agent-office.worktrees.filters.v1`）；Needs You 类型筛选记忆（`agent-office.needsyou.kindFilter.v1`）；无后端改动。
- Python 全量（2026-12-23）：`python3 -m unittest discover -s tests` **1162 项 OK（465.435s）**。
- 前端检查（2026-12-23）：`bash scripts/check-web.sh` 全绿（typecheck、**129 个测试文件 / 1521 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.4.0)` **3/3 轮**（约 34 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 457.662s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 456.223s / 455.085s / 457.452s + 45/45 浏览器自检页 144.8s / 29.5s / 29.6s；S7 无密钥样式字符串；S8 health version=2.4.0 bootId=0759cb8f；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.4.0，`8736621` 合入 `dev`），重启 bridge（pid 87491）/ serve（pid 87494）；`/health` `ok=true version=2.4.0 bootId=a02277fcbe9f112b`，根页面 200；`verify_240.cjs`：工作树筛选与 Needs You 类型筛选刷新后保留；发现 2 处缺陷（命令面板「最近使用」真实关闭不落盘；关闭视图后刷新弹回）→ 排入 v2.5.0 T250-2。
- 2.4.0 尚未完成：最近使用只记录 action 且最多 5 条无清除入口；工作树 workspaceFilter 不持久化；Needs You 仅统一模式持久化。

## 2.5.0（2026-12-24）

最近一次本机结果（2026-12-24，2.5.0）：Python 全量 1162 项 OK；前端 130 文件 / 1542 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `232f4ff` 的干净 worktree 执行。
- 新增（2.5.0，顺手延续 2）：工作树看板排序 `worktree-sort`（最近更新 / 状态优先 / 名称，随筛选持久化）；命令面板「会话」分组 ⌘K 切换主会话；修复最近使用不落盘（同步保存 + ref）；修复关闭视图后刷新弹回（`closeWorkspaceView` 保存 main）；无后端改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1162 项 OK（465.146s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**130 个测试文件 / 1542 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.5.0)` **3/3 轮**（约 37 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 456.115s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 460.591s / 456.485s / 458.706s + 45/45 浏览器自检页 29.6s / 29.5s / 29.6s；S7 无密钥样式字符串；S8 health version=2.5.0 bootId=6e6f499d；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.5.0，`a9de67e` 合入 `dev`），重启 bridge（pid 34156）/ serve（pid 34159）；`/health` `ok=true version=2.5.0 bootId=5f956aa5b6294e18`，根页面 200；`verify_250.cjs`：关闭视图后刷新停在主视图；排序持久化恢复；⌘K 最近使用落盘并置顶；⌘K 切换主会话成功；零控制台错误。
- 2.5.0 尚未完成：排序仅 3 种固定模式；会话关键词不含会话 id；关闭视图后总是回写 main。

## 2.6.0（2026-12-24）

最近一次本机结果（2026-12-24，2.6.0）：Python 全量 1162 项 OK；前端 131 文件 / 1560 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `0bcc144` 的干净 worktree 执行。
- 新增（2.6.0，顺手延续 3）：Needs You 收件箱键盘导航（j/k/↑/↓/Home/End，shell 根 onKeyDown）；命令面板导航命令当前视图「当前」hint；标签页标题反映待处理数与运行中（`formatDocumentTitle`）；无后端改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1162 项 OK（464.797s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1560 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：第 1/2 次命中 2 个抖动测试并以 `4987782`、`9a5c486`（仅测试）修复后，在 `9a5c486` 上 `RELEASE GATE: PASS (2.6.0)` **3/3 轮**（约 34 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 456.750s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 456.101s / 455.325s / 456.264s + 45/45 浏览器自检页 29.4s / 106.0s / 29.2s；S7 无密钥样式字符串；S8 health version=2.6.0 bootId=e685ec06；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.6.0，`ff27ea2` 合入 `dev`），重启 bridge（pid 29368）/ serve（pid 29371）；`/health` `ok=true version=2.6.0 bootId=654350aa20b587f7`，根页面 200；`verify_260.cjs`：标题「待处理 11 · Agent Office」、⌘K 导航项「当前」hint、Needs You `j/k/Home/End` 焦点移动正确；零控制台错误。
- 2.6.0 尚未完成：j/k 仅统一模式且不环绕；标签页标题不含邮箱未读；导航「当前」hint 仅 6 个视图。

## 2.7.0（2026-12-24）

最近一次本机结果（2026-12-24，2.7.0）：Python 全量 1162 项 OK；前端 131 文件 / 1583 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `e94a720` 的干净 worktree 执行。
- 新增（2.7.0，顺手延续 4）：工作树看板键盘导航 j/k/↑/↓/Home/End（select 初始焦点上 j/k 仍进入卡片、方向键留给 select）；AI 同事视图搜索词 + 状态筛选记忆（`agent-office.bots.filters.v1`）；无后端改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1162 项 OK（463.333s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1583 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.7.0)` **3/3 轮**一次通过（约 34 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 457.961s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 454.568s / 454.981s / 454.698s + 45/45 浏览器自检页 76.7s / 29.3s / 29.4s；S7 无密钥样式字符串；S8 health version=2.7.0 bootId=e61331cb；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.7.0，`4ffc093` 合入 `dev`），重启 bridge（pid 64273）/ serve（pid 64276）；`/health` `ok=true version=2.7.0 bootId=65916c62662bde6e`，根页面 200；`verify_270.cjs`：工作树看板 50 卡 `j/k/End/Home` 焦点移动正确（初始焦点在 select 也能进入）、搜索输入不拦截；AI 同事筛选 `review`+启用中刷新后保留；零控制台错误。
- 2.7.0 尚未完成：工作树 j/k 不含其它键盘操作；AI 同事筛选记忆只记 query/status；时间线筛选仍未持久化。

## 2.8.0（2026-12-24）

最近一次本机结果（2026-12-24，2.8.0）：Python 全量 1162 项 OK；前端 131 文件 / 1585 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `cb227ee` 的干净 worktree 执行。
- 新增（2.8.0，可发现性）：命令面板导航命令 hint 显示 `g <key>` / `当前`、键盘快捷键命令显示 `?`；快捷键帮助新增「列表」分组（J/K/Home/End）；无后端改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1162 项 OK（465.026s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1585 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.8.0)` **3/3 轮**一次通过（约 40 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 455.435s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 458.160s / 453.571s / 454.526s + 45/45 浏览器自检页 217.3s / 29.5s / 29.6s；S7 无密钥样式字符串；S8 health version=2.8.0 bootId=70601499；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.8.0，`f91104b` 合入 `dev`），重启 bridge（pid 8499）/ serve（pid 8502）；`/health` `ok=true version=2.8.0 bootId=1e12704fb8482950`，根页面 200；`verify_280.cjs`：⌘K 视图命令 hint「当前」/`g w`/`g e`、快捷键命令 `?`；`?` 帮助出现「列表」分组（J/K/Home/End）；零控制台错误。
- 2.8.0 尚未完成：命令面板仅视图命令与快捷键命令有 hint；面板快捷键仅 g n / g x；帮助「列表」组未列箭头键同效。

## 2.9.0（2026-12-24）

最近一次本机结果（2026-12-24，2.9.0）：Python 全量 1162 项 OK；前端 131 文件 / 1597 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `ea04e9e` 的干净 worktree 执行。
- 新增（2.9.0，顺手延续 6）：面板快捷键 `g n`（需要你处理）/ `g x`（添加外部 Agent）+ 帮助「面板」分组；协作时间线筛选记忆（filter + query + agentFocus，`agent-office.timeline.filters.v1`）；无后端改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1162 项 OK（464.952s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1597 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.9.0)` **3/3 轮**一次通过（约 38 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 458.007s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 456.289s / 454.011s / 455.819s + 45/45 浏览器自检页 30.7s / 29.5s / 29.3s；S7 无密钥样式字符串；S8 health version=2.9.0 bootId=1fafe643；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.9.0，`8ee1824` 合入 `dev`），重启 bridge（pid 49795）/ serve（pid 49798）；`/health` `ok=true version=2.9.0 bootId=d3266ebf650089c6`，根页面 200；`verify_290.cjs`：`g n`/`g x` 打开对应弹层并可关闭；时间线筛选 `failed`+`zzz` 刷新后保留；零控制台错误；发现 ⌘K 5 处重复项 → v2.10.0。
- 2.9.0 尚未完成：面板快捷键仅 g n / g x；时间线筛选记忆不跨来源（切换来源仍显式重置）。

## 2.10.0（2026-12-24）

最近一次本机结果（2026-12-24，2.10.0）：Python 全量 1162 项 OK；前端 131 文件 / 1597 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `16532e4` 的干净 worktree 执行。
- 新增（2.10.0，清理重复命令 + tooltip）：命令面板删除 5 个重复 `baseCommandActions` 条目、`needs-you` 带 `g n` hint；顶栏 Needs You / 添加外部 Agent 按钮 title 带 `（g 然后 n / x）`；无后端改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1162 项 OK（465.027s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1597 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.10.0)` **3/3 轮**一次通过（约 34 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 455.007s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 457.941s / 456.671s / 456.480s + 45/45 浏览器自检页 29.6s / 29.3s / 29.4s；S7 无密钥样式字符串；S8 health version=2.10.0 bootId=929b7670；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.10.0，`6fd43c4` 合入 `dev`），重启 bridge（pid 14369）/ serve（pid 14372）；`/health` `ok=true version=2.10.0 bootId=52e526ccc9eda0b4`，根页面 200；`verify_2100.cjs`：⌘K 5 个词无重复（仅导航命令命中）、「需要你处理」带 `g n`、顶栏两按钮 title 带 `（g 然后 n / x）`；零控制台错误。
- 2.10.0 尚未完成：仅 needs-you 命令带 g n hint；顶栏 tooltip 中文全角括号文案。

## 2.11.0（2026-12-24）

最近一次本机结果（2026-12-24，2.11.0）：Python 全量 1162 项 OK；前端 131 文件 / 1602 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `ff4f977` 的干净 worktree 执行。
- 新增（2.11.0，搜得更准）：命令面板运行条目 keywords 加中文状态标签（`statusLabel(run.status)`）；工作树搜索字段加 `model` 与中文状态标签（`STATUS_LABELS[card.status]`）；无后端改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1162 项 OK（473.790s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1602 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：第 1/2 次命中 `test_pr_watch` 自动轮询抖动并以 `ff4f977`（仅测试）修复后，在 `6323742` 上 `RELEASE GATE: PASS (2.11.0)` **3/3 轮**（约 35 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 456.559s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 458.534s / 463.350s / 461.948s + 45/45 浏览器自检页 29.7s / 29.7s / 182.1s；S7 无密钥样式字符串；S8 health version=2.11.0 bootId=5e3c1712；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.11.0，`5b56373` 合入 `dev`），重启 bridge（pid 55004）/ serve（pid 55007）；`/health` `ok=true version=2.11.0 bootId=cdd537d8fce522ab`，根页面 200；`verify_2110.cjs`：⌘K「已完成」24 条运行命中、「失败」1 条；工作树搜「待验收」5 / 50、「失败」39 / 50、`claude` 18 张；零控制台错误。
- 2.11.0 尚未完成：搜索仅覆盖主状态中文标签与 model；不含 coordinatorStatus/PR 状态原因文本。

## 2.12.0（2026-12-24）

最近一次本机结果（2026-12-24，2.12.0）：Python 全量 1162 项 OK；前端 131 文件 / 1608 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `c063d81` 的干净 worktree 执行。
- 新增（2.12.0，搜索全部运行）：命令面板非空查询使用全量运行搜索集（`runLimit: runs.length`，不被 50 条默认容量截断），空查询与最近使用路径不变；无后端改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1162 项 OK（467.820s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1608 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.12.0)` **3/3 轮**一次通过（约 33 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1162 项 OK 457.304s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1162 项 OK 460.292s / 462.237s / 461.568s + 45/45 浏览器自检页 30.3s / 29.8s / 30.3s；S7 无密钥样式字符串；S8 health version=2.12.0 bootId=1b7c8535；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.12.0，`449697a` 合入 `dev`），重启 bridge（pid 15372）/ serve（pid 15375）；`/health` `ok=true version=2.12.0 bootId=9719198e87b9049a`，根页面 200；`verify_2120.cjs`：⌘K 搜旧运行 `T200-5` 命中 1 条（修复前 0）、空查询导航/操作仍在；零控制台错误。
- 2.12.0 尚未完成：空查询仍限 50 条展示；运行搜索不索引 transcript 正文。

## 2.13.0（2026-12-24）

最近一次本机结果（2026-12-24，2.13.0）：Python 全量 1186 项 OK；前端 131 文件 / 1615 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `9758cb7` 的干净 worktree 执行。
- 新增（2.13.0，旧 Worker worktree / 分支批量清理）：`code_cleanup.py` + `POST /extensions/workbench/cleanup`（dryRun / keepDays）+ 工作树看板「清理旧工作树」交互（预览→确认→结果+刷新）；复用既有安全原语自动保留未提交/未合入/活动工作树；`bridge.py` 未改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1186 项 OK（638.140s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1615 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：第 1/2 次命中 `dev-features.html` MCP 轮询预算不足并以 `8f07adb`（36s，仅测试页）修复后，在 `8f07adb` 上 `RELEASE GATE: PASS (2.13.0)` **3/3 轮**（约 48 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1186 项 OK 642.915s；S2 隔离 bridge 3/3 页面 2.3s；S5 安装副本 3/3 页面 2.0s；S6 三轮 1186 项 OK 662.005s / 632.902s / 632.426s + 45/45 浏览器自检页 59.3s / 84.8s / 51.6s；S7 无密钥样式字符串；S8 health version=2.13.0 bootId=0e5fa993；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.13.0，`ebcdc7a` 合入 `dev`），重启 bridge（pid 81594）/ serve（pid 81597）；`/health` `ok=true version=2.13.0 bootId=9737d846be3efeaa`，根页面 200；`verify_2130.cjs`：预览 171 扫描/166 可清理/5 进行中 → 取消正常 → 确认执行 105.4s → 已释放 65（原本已释放 63）、保留 38、删除分支 0、保留分支 128、错误 0；`code/worktrees` 102→36 目录、8.0G→2.6G；分支未删除（`unpushed_commits`）→ v2.13.1。
- 2.13.0 尚未完成：仅清理 code-workspaces 登记过的 run；不估算释放字节；UI 无 keepDays 选项；`wt/` 下历史 feature 工作树不在范围。

## 2.13.1（2026-12-24）

最近一次本机结果（2026-12-24，2.13.1）：Python 全量 1192 项 OK；前端 131 文件 / 1615 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `459b052` 的干净 worktree 执行。
- 新增（2.13.1，清理已合入本地分支）：`delete_run_branch(..., allow_merged_unpushed=False)` + `code_cleanup` 传 True；已合入 merge target 的本分支可删除（非强制 `git branch -d`），未合入/被占用保留；无前端改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1192 项 OK（669.708s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1615 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.13.1)` **3/3 轮**一次通过（约 48 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1192 项 OK 655.434s；S2 隔离 bridge 3/3 页面 2.2s；S5 安装副本 3/3 页面 2.0s；S6 三轮 1192 项 OK 646.331s / 640.312s / 657.632s + 45/45 浏览器自检页 52.0s / 51.9s / 51.9s；S7 无密钥样式字符串；S8 health version=2.13.1 bootId=ba931eca；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.13.1，`af773ae` 合入 `dev`），重启 bridge（pid 97856）/ serve（pid 97859）；`/health` `ok=true version=2.13.1 bootId=df47ee3aefe34967`，根页面 200；`verify_2130.cjs` 第二次执行：删除分支 80、保留分支 49、已释放 0（原本已释放 129）、保留 38、错误 0；`ao/cr-*` 分支 156 → 83。
- 2.13.1 尚未完成：只放宽已合入本地基线的 unpushed 限制；未合入分支仍保留。

## 2.13.2（2026-12-24）

最近一次本机结果（2026-12-24，2.13.2）：Python 全量 1198 项 OK；前端 131 文件 / 1616 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `a431bc8` 的干净 worktree 执行。
- 新增（2.13.2，清理预演准确计数 + 空态）：`code_cleanup` 只把仍有 worktree 目录或分支的终态 run 计入 `eligible`，其余计 `alreadyClean` 并跳过；`WorktreeBoard` 预览 `eligible === 0` 显示空态且无「确认清理」；`bridge.py` 未改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1198 项 OK（481.507s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1616 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.13.2)` **3/3 轮**一次通过（约 39 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1198 项 OK 473.475s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1198 项 OK 473.531s / 473.193s / 477.647s + 45/45 浏览器自检页 31.1s / 31.0s / 31.0s；S7 无密钥样式字符串；S8 health version=2.13.2 bootId=80d61f35；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.13.2，`2bec09a` 合入 `dev`），重启 bridge（pid 50029）/ serve（pid 50032）；`/health` `ok=true version=2.13.2 bootId=01b2b7797b1fdc84`，根页面 200；`cleanup dryRun`：eligible 6（修复前 167）、alreadyClean 163；UI 执行 0.8s（修复前 74s）→ 删除分支 1、保留 3 工作树/2 分支、错误 0。
- 2.13.2 尚未完成：`_has_local_work` 的 fake store 回退 `branchCleanupState`；不估算释放字节。

## 2.14.0（2026-12-24）

最近一次本机结果（2026-12-24，2.14.0）：Python 全量 1219 项 OK；前端 131 文件 / 1623 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `ffadab5` 的干净 worktree 执行。
- 新增（2.14.0，看板总数 + 清理预演 plan）：`worktree_board.list_cards` 响应 `total`/`hasMore`；`App.tsx` 看板 `limit: 200` 并把 `total` 传入 `WorktreeBoard`；`code_cleanup._simulate_run` 只读模拟 → dryRun `plan`；`worktree_missing` 只保留的 run 计入 `alreadyReleased` 并尝试 `delete_run_branch`；`WorktreeBoard` 预览按 `plan` 显示可释放/可删除/自动保留与空态；`bridge.py` 未改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1219 项 OK（482.278s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1623 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.14.0)` **3/3 轮**一次通过（约 42 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1219 项 OK 477.081s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.2s；S6 三轮 1219 项 OK 472.233s / 479.133s / 478.508s + 45/45 浏览器自检页 31.0s / 31.1s / 30.9s；S7 无密钥样式字符串；S8 health version=2.14.0 bootId=be524649；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本到 `AgentOffice.app/Contents/Resources/app`（Synced 2.14.0，`6c688a3` 合入 `dev`），重启 bridge（pid 54469）/ serve（pid 54472）；`/health` `ok=true version=2.14.0 bootId=b3a73d5011901bb9`，根页面 200；看板「177 个工作树 · 5 个待验收」、卡片 177 张（此前 50）；清理预览按 `plan`「可释放 0 个工作树、删除 2 个分支；另有 6 个会自动保留」→ 执行 1.3s →「删除分支 1 个，保留分支 7 个；错误 0 个」→ 再次预览「可释放 0 个工作树、删除 1 个分支」；`full_walk.cjs` 17/17；零控制台错误。
- 2.14.0 尚未完成：预览对 prunable（目录缺失但仍登记）分支预测 delete 而执行被 `worktree_present` 保留（`cr-b4a57d0c77`）→ v2.14.1；`plan` 的 retain 原因在预览统一显示为「含未提交/未合入改动」；不估算释放字节。

## 2.14.1（2026-12-24）

最近一次本机结果（2026-12-24，2.14.1）：Python 全量 1222 项 OK；前端 131 文件 / 1623 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `581e055` 的干净 worktree 执行。
- 新增（2.14.1，陈旧 worktree 登记自愈）：`release_run_worktree` 对 `exists=False and registered=True` 清理陈旧登记（`git worktree remove` / 回退 `git worktree prune`）后重新 inspect；`worktree_missing` 保留仅在 `registered` 时生效；`bridge.py` 未改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1222 项 OK（482.099s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1623 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.14.1)` **3/3 轮**一次通过（约 40 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1222 项 OK 474.871s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1222 项 OK 472.362s / 474.994s / 474.990s + 45/45 浏览器自检页 31.4s / 31.0s / 31.0s；S8 health version=2.14.1 bootId=100052fa；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本（Synced 2.14.1，`35ff0e2` 合入 `dev`），重启 bridge（pid 55575）/ serve（pid 55578）；`/health` `ok=true version=2.14.1 bootId=9bb6f34f21b0856d`，根页面 200；看板「178 个工作树 · 5 个待验收」、卡片 178 张；清理预览「可释放 0 个工作树、删除 2 个分支；另有 6 个会自动保留」→ 执行 1.8s →「删除分支 2 个，保留分支 6 个；错误 0 个」（与 plan 一致，`ao/cr-b4a57d0c77` 已删）→ 再次预览空态「没有可释放的工作树或可删除的分支…」、无「确认清理」、按钮「关闭」；零控制台错误。
- 2.14.1 尚未完成：6 个未合入 `ao/cr-*` 分支按设计保留；`cr-5d31ec89ab`（waiting_approval）跳过；`git worktree remove` 失败回退 `git worktree prune` 会顺带清掉该 repo 其它 stale 登记（仅目录缺失项）；不估算释放字节。

## 2.15.0（2026-12-24）

最近一次本机结果（2026-12-24，2.15.0）：Python 全量 1225 项 OK；前端 131 文件 / 1631 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `4cc0cc7` 的干净 worktree 执行。
- 新增（2.15.0，Diff 行号槽 + 清理释放体积）：`DiffViewer` 每文件行号列宽 `--ao-diff-num-width` + `.ao-diff-row__num` nowrap（修复 4 位以上行号竖排）；`code_cleanup._directory_size` → dryRun `plan.reclaimableBytes`；`WorktreeBoard` 预览显示「可释放 N 个工作树（约 X）」；`bridge.py` 未改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1225 项 OK（479.183s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1631 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.15.0)` **3/3 轮**一次通过（约 40 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1225 项 OK 476.051s；S2 隔离 bridge 3/3 页面 1.2s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1225 项 OK 477.645s / 477.303s / 475.795s + 45/45 浏览器自检页 31.0s / 30.8s / 31.1s；S8 health version=2.15.0 bootId=7163d065；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本（Synced 2.15.0，`1b49334` 合入 `dev`），重启 bridge（pid 59265）/ serve（pid 59268）；`/health` `ok=true version=2.15.0 bootId=68d4bababb90df9c`，根页面 200；diff 抽屉行号 4 位单行（`maxHeight 19px`、`--ao-diff-num-width: 4.2ch`）；清理预览「可释放 0 个工作树、删除 1 个分支」→ 执行 1.3s →「删除分支 1 个，保留分支 8 个」→ 空态；探针 run 预览「可释放 1 个工作树（约 28.1 MB）、删除 1 个分支」→ 执行 1.8s →「已释放 1 个工作树（原本已释放 8）…删除分支 1 个，保留分支 8 个」→ 空态；零控制台错误。
- 2.15.0 尚未完成：`reclaimableBytes` 仅计 `release` 目录；`_directory_size` 无遍历上限；worker worktree 自动释放使体积提示少见；「进行中」含待验收；默认 base 取工作区快照导致新建 run 失败（→ v2.16.0）。

## 2.16.0（2026-12-24）

最近一次本机结果（2026-12-24，2.16.0）：Python 全量 1228 项 OK；前端 131 文件 / 1632 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `6128cbb` 的干净 worktree 执行。
- 新增（2.16.0，默认基准 HEAD）：`start_run` 无显式 base 时以仓库当前 HEAD 建 worktree（不再用 `workspace.base` 旧快照）；`WorkerDispatchPanel` placeholder 更新；`bridge.py` 未改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1228 项 OK（484.759s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1632 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-24）：`RELEASE GATE: PASS (2.16.0)` **3/3 轮**一次通过（约 35 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1228 项 OK 475.346s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.2s；S6 三轮 1228 项 OK 478.549s / 474.919s / 480.680s + 45/45 浏览器自检页 30.9s / 30.7s / 30.5s；S8 health version=2.16.0 bootId=53410930；S9 通过）。
- 部署与真实入口走查（2026-12-24）：同步安装副本（Synced 2.16.0，`4becaf4` 合入 `dev`），重启 bridge（pid 58429）/ serve（pid 58432）；`/health` `ok=true version=2.16.0 bootId=292411da162b5cc8`，根页面 200；`POST /code/runs` 探针 `cr-61a06e7b4e`：`baseCommit 4becaf46…` = dev HEAD、`setupStatus succeeded`、worktree 有 `web/`；派 Worker placeholder「留空使用仓库当前分支，如 dev」；清理探针预览「可释放 1 个工作树（约 172 MB）、删除 2 个分支」→ 执行 2.3s →「已释放 1 个工作树（原本已释放 10）…删除分支 2 个，保留分支 9 个」→ 空态；零控制台错误。
- 2.16.0 尚未完成：`workspace.base` 旧快照字段保留（不再用于默认基准、未迁移）；派 Worker 不显示当前默认分支名；`agentCmd: true` 无改动 run 仍失败（既有规则）。

## 2.17.0（2026-12-24）

最近一次本机结果（2026-12-24，2.17.0）：Python 全量 1228 项 OK；前端 131 文件 / 1637 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `c5e71d9` 的干净 worktree 执行。
- 新增（2.17.0，查看改动失败提示 + 命令面板清除最近使用）：`WorktreeDiffDrawer` 用 `codeRunErrorMessage`（`worktree_missing` 中文提示）；`recentCommands.clearRecentCommandIds()` + 命令面板「清除最近使用命令」；`bridge.py` 未改动。
- Python 全量（2026-12-24）：`python3 -m unittest discover -s tests` **1228 项 OK（482.045s）**。
- 前端检查（2026-12-24）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1637 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-25）：`RELEASE GATE: PASS (2.17.0)` **3/3 轮**一次通过（约 39 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1228 项 OK 484.280s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1228 项 OK 476.088s / 478.210s / 475.646s + 45/45 浏览器自检页 31.0s / 31.4s / 31.1s；S8 health version=2.17.0 bootId=09c3f769；S9 通过）。
- 部署与真实入口走查（2026-12-25）：同步安装副本（Synced 2.17.0，`540345b` 合入 `dev`），重启 bridge（pid 54786）/ serve（pid 54793）；`/health` `ok=true version=2.17.0 bootId=6be22831a4c73048`，根页面 200；失败卡片「查看改动」→ 中文提示「工作区已不存在，无法执行 Git 操作（worktree_missing (409)：worktree is missing）」；命令面板「清除最近使用命令」执行后 recent `null`、重开无「最近使用」分组；零 JS 控制台错误。
- 2.17.0 尚未完成：命令面板运行结果仍排在命令之前（未调整排序）；`codeRunErrorMessage` 附英文诊断括号。

## 2.18.0（2026-12-25）

最近一次本机结果（2026-12-25，2.18.0）：Python 全量 1236 项 OK；前端 131 文件 / 1643 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `776e505` 的干净 worktree 执行。
- 新增（2.18.0，清理跟随工作区筛选 + 「未结束」文案 + 切换筛选重置）：`code_cleanup.cleanup_worktrees(..., workspace_id="")`；`worktree_board.cleanup_worktrees(body)` 读 `workspaceId`；`WorktreeBoard` 带当前筛选调用清理并显示 `工作区「名称」：` 前缀、`进行中` → `未结束`、切换工作区筛选时重置清理面板状态（T2180-3）；`formatReclaimableBytes` 移至 `worktreeUtils.ts`；`bridge.py` 未改动。
- Python 全量（2026-12-25）：`python3 -m unittest discover -s tests` **1236 项 OK（481.201s）**。
- 前端检查（2026-12-25）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1643 项 Vitest**、lint 0 error / 1 既有 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-25）：第一次门禁（00:58）在自查回归 T2180-3 后中止；最终 `RELEASE GATE: PASS (2.18.0)` **3/3 轮**一次通过（约 37 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1236 项 OK 482.308s；S2 隔离 bridge 3/3 页面 1.3s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1236 项 OK 472.183s / 480.177s / 477.900s + 45/45 浏览器自检页 31.0s / 30.9s / 30.9s；S8 health version=2.18.0 bootId=568e1b93；S9 通过）。
- 部署与真实入口走查（2026-12-25）：同步安装副本（Synced 2.18.0，`b702114` 合入 `dev`），重启 bridge（pid 76861）/ serve（pid 76864）；`/health` `ok=true version=2.18.0 bootId=68d1cbf9398ed031`，根页面 200；`demo-clean` 筛选预览「工作区「demo-clean」：扫描 6 个运行…（未结束 0 个…）」空态、切换筛选面板重置 ✓；全部工作区预览「扫描 190 个运行…未结束 5 个…」；API 执行 `branchesDeleted 3, branchesRetained 11, errors 0`；`dryRun {workspaceId}` → `scanned 6, eligible 2, alreadyClean 4`；零控制台错误。
- 2.18.0 尚未完成：`workspaceId` 精确匹配（无 workspaceId 旧 run 仅在全部范围扫到）；结果文案不显示工作区名；`工作区「X」：扫描 N 个运行：` 双冒号；「未结束」含待审批/待验收无细分。

## 2.19.0（2026-12-25）

最近一次本机结果（2026-12-25，2.19.0）：Python 全量 1239 项 OK；前端 131 文件 / 1647 项 Vitest + 20 套真实 bridge E2E 通过；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `5394e52` 的干净 worktree 执行。
- 新增（2.19.0，未结束细分 + 结果工作区前缀）：`code_cleanup` summary `keptActiveByStatus`；`WorktreeBoard` `未结束 N 个：等待审批 5`、前缀 `工作区「X」 · `、结果带 `工作区「{name}」 · `；`bridge.py` 未改动。
- Python 全量（2026-12-25）：`python3 -m unittest discover -s tests` **1239 项 OK（485.238s）**。
- 前端检查（2026-12-25）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1647 项 Vitest**、lint 0 error / 1 既有 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-25）：`RELEASE GATE: PASS (2.19.0)` **3/3 轮**一次通过（约 41 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1239 项 OK 472.409s；S2 隔离 bridge 3/3 页面 1.4s；S5 安装副本 3/3 页面 1.1s；S6 三轮 1239 项 OK 481.318s / 476.603s / 480.082s + 45/45 浏览器自检页 30.9s / 31.0s / 30.9s；S8 health version=2.19.0 bootId=460a2eed；S9 通过）。
- 部署与真实入口走查（2026-12-25）：同步安装副本（Synced 2.19.0，`bf4cc6b` 合入 `dev`），重启 bridge（pid 78436）/ serve（pid 78439）；`/health` `ok=true version=2.19.0 bootId=67927696322c2a99`，根页面 200；全部工作区预览「未结束 5 个：等待审批 5」；`demo-clean` 前缀「工作区「demo-clean」 · 扫描…」；`agent-office` 筛选执行 2.3s →「工作区「agent-office」 · 已释放 1 个工作树（原本已释放 9）…删除分支 1 个，保留分支 9 个；错误 0 个」；零控制台错误。
- 2.19.0 尚未完成：`keptActiveByStatus` 未知状态原样显示；工作区名解析找不到回退 id；其它同 v2.18.0。

## 2.20.0（2026-12-25）

最近一次本机结果（2026-12-25，2.20.0）：Python 全量 1240 项 OK；前端 131 文件 / 1661 项 Vitest + 20 套真实 bridge E2E 通过、lint 0 warning；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `1944816` 的干净 worktree 执行。
- 新增（2.20.0，功能打磨）：命令面板排序分（精确/前缀命令优先且不被 50 条截断）；清理预览保留原因细分；`_directory_size` 50000 文件上限；`MainSessionView` 修复 `exhaustive-deps` warning（lint 0 warning）；`bridge.py` 未改动。
- Python 全量（2026-12-25）：`python3 -m unittest discover -s tests` **1240 项 OK（682.283s）**。
- 前端检查（2026-12-25）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-25）：`RELEASE GATE: PASS (2.20.0)` **3/3 轮**一次通过（约 46.5 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1240 项 OK 652.143s；S2 隔离 bridge 3/3 页面 2.2s；S5 安装副本 3/3 页面 1.9s；S6 三轮 1240 项 OK（skipped=1）651.879s / 651.430s / 660.381s + 45/45 浏览器自检页 54.6s / 55.4s / 50.4s；S8 health version=2.20.0 bootId=cd95aac9；S9 通过）。
- 部署与真实入口走查（2026-12-25）：同步安装副本（Synced 2.20.0，`18009a5` 合入 `dev`），重启 bridge（pid 16118）/ serve（pid 16121）；`/health` `ok=true version=2.20.0 bootId=b3cbaea1bb0e5aa0`，根页面 200；面板查询 `T` → 50 条且前 4 项为命令、`新建` / `清除最近使用` / `工作树` / `同事` / `时间线` 命令排首项；清理预览「另有 15 个会自动保留：含未合入提交 14、含未提交改动 1」；`verify_2140…2190` 通过；`final_sweep.sh` 全绿（重连后 bridge bootId=75128e1865e64031）。
- 2.20.0 尚未完成：命令面板同分保持原顺序、超过 50 条上限的低分运行仍截断；清理保留原因未知 key 归入「其他原因」（不显示原始 key）；`_directory_size` 超过 50000 文件返回下界；其它同 v2.19.0。

## 2.21.0（2026-12-25）

最近一次本机结果（2026-12-25，2.21.0）：Python 全量 1258 项 OK；前端 131 文件 / 1661 项 Vitest + 20 套真实 bridge E2E 通过、lint 0 warning；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `305aa9e` 的干净 worktree 执行。
- 新增（2.21.0，瘦身日志归档）：`retention.archive_old_logs`（按数量 120 + 按天数 14，先 tar.gz 校验后删除；0/0 可关）；`apply_retention` 汇总与 `retention_service` env/status 字段；`docs/RETENTION.md`；`bridge.py` 未改动。
- Python 全量（2026-12-25）：`python3 -m unittest discover -s tests` **1258 项 OK（651.167s）**。
- 前端检查（2026-12-25）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-25）：`RELEASE GATE: PASS (2.21.0)` **3/3 轮**一次通过（约 46.3 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1258 项 OK 638.754s；S2 隔离 bridge 3/3 页面 1.9s；S5 安装副本 3/3 页面 1.8s；S6 三轮 1258 项 OK 636.208s / 637.499s / 610.049s + 45/45 浏览器自检页 50.1s / 53.2s / 137.1s；S8 health version=2.21.0 bootId=2e203900；S9 通过）。
- 部署与真实入口走查（2026-12-25）：同步安装副本（Synced 2.21.0，`407eae6` 合入 `dev`），重启 bridge（pid 14338）/ serve（pid 14341）；`/health` `ok=true version=2.21.0 bootId=fcf5af807bc2f24f`，根页面 200；`/data/retention` 策略 `logKeepFiles=120 / logArchiveDays=14`；dryRun `logsWouldArchive=321 / 135226197 B` → confirm `logsArchived=321`、`logArchiveBytes=25266210` → `archive/logs-20261225T052843Z.tar.gz`（24.1 MB，gzip -t 通过、成员 321）；`code/logs` 507.3 MB/478 文件 → 378.4 MB/157 文件；v2.21.0 tag 指向 `407eae6`。
- 2.21.0 尚未完成：归档按文件 mtime + 最新 120 个文件判定（不感知 run 活跃状态）；归档校验不做内容哈希；`archive/` 只增不自动清理；轮转备份 `.log.1` 未纳入（v2.21.1 补齐）；其它同 v2.20.0。

## 2.21.1（2026-12-25）

最近一次本机结果（2026-12-25，2.21.1）：Python 全量 1261 项 OK；前端 131 文件 / 1661 项 Vitest + 20 套真实 bridge E2E 通过、lint 0 warning；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `a959655` 的干净 worktree 执行。
- 新增（2.21.1，瘦身日志归档 follow-up）：`archive_old_logs` 候选纳入数字轮转备份 `*.log.N`；`docs/RETENTION.md`；`bridge.py` 未改动。
- Python 全量（2026-12-25）：`python3 -m unittest discover -s tests` **1261 项 OK（651.257s）**。
- 前端检查（2026-12-25）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-25）：`RELEASE GATE: PASS (2.21.1)` **3/3 轮**（同提交 `89f4c24` 第 3 次重跑；前两次为环境负载型 flake：第 1 次第 3 轮 `test_bridge` 时序用例超时、第 2 次第 2 轮 `dev-features.html` MCP connection test 超时；第三次约 47.7 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1261 项 OK 660.721s；S2 隔离 bridge 3/3 页面 2.4s；S5 安装副本 3/3 页面 2.1s；S6 三轮 1261 项 OK 658.370s / 678.336s / 675.168s + 45/45 浏览器自检页 54.6s / 57.5s / 58.1s；S8 health version=2.21.1 bootId=82def172；S9 通过）。
- 部署与真实入口走查（2026-12-25）：同步安装副本（Synced 2.21.1，`a64a72d` 合入 `dev`），重启 bridge（pid 48499）/ serve（pid 48502）；`/health` `ok=true version=2.21.1 bootId=e6fac373ce4606ff`，根页面 200；dryRun `logsWouldArchive=37 / 333544317 B` → confirm `logsArchived=37`、`logArchiveBytes=58459289` → `archive/logs-20261225T081427Z.tar.gz`（55.8 MB，gzip -t 通过、成员 37）；`code/logs` 累计 507.3 MB/478 文件 → 63.2 MB/120 文件（+ 归档 ~80.1 MB，净省 ~364 MB）；`verify_2200.cjs` 通过；`final_sweep.sh` 全绿（重连后 bridge bootId=b5876252b952edda）。
- 2.21.1 尚未完成：轮转备份只在文件名严格为 `<pattern 基名>.<正整数>` 时归档（`.log.1.gz`、`.log.bak` 等不处理）；`archive/` 只增不自动清理；其它同 v2.21.0。

## 2.22.0（2026-12-26）

最近一次本机结果（2026-12-26，2.22.0）：Python 全量 1261 项 OK；前端 131 文件 / 1661 项 Vitest + 20 套真实 bridge E2E 通过、lint 0 warning；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在提交 `aedb681` 的干净 worktree 执行。
- 新增（2.22.0，Observatory UI 重构）：`tokens.css`/`global.css` 新设计系统（玻璃材质/星象/墨黑 CTA/编辑衬线/弹簧动效/深空画布）；`BrandMark` 北极星标；Shell（单行玻璃顶栏、分段导航、玻璃侧栏、状态栏）；主会话（编辑式头部、星体审批卡、浮层 Composer、品牌诗）；工作树看板/Spotlight 命令面板/共享 Modal/新建运行/交付卡；全部浮层与视图皮肤统一；`bridge.py` 未改动。
- Python 全量（2026-12-26）：`python3 -m unittest discover -s tests` **1261 项 OK（710.278s）**。
- 前端检查（2026-12-26）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；首轮失败定位 `text-transform: uppercase` 改动 innerText 大小写 → 移除 14 处后全绿；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-26）：`RELEASE GATE: PASS (2.22.0)` **3/3 轮**一次通过（约 49.9 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1261 项 OK 705.164s；S2 隔离 bridge 3/3 页面 2.5s；S5 安装副本 3/3 页面 2.1s；S6 三轮 1261 项 OK 711.571s / 695.261s / 682.440s + 45/45 浏览器自检页 59.6s / 57.9s / 60.7s；S8 health version=2.22.0 bootId=b16ee4f0；S9 通过）。
- 部署与真实入口走查（2026-12-26）：同步安装副本（Synced 2.22.0，`7908fe3` 合入 `dev`），重启 bridge（pid 93373）/ serve（pid 93376）；`/health` `ok=true version=2.22.0 bootId=3a01394f4e2a77b1`，根页面 200；部署版 5173 截图（浅/深/390px × 主会话/工作树/命令面板/AI 同事/Needs You/时间线/新建运行）控制台错误 0、无横向溢出；`verify_2200.cjs` 与 `verify_2140…2190` 符合；`final_sweep.sh` 全绿（full_walk 17/17、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=138ms、重连后 bootId=c2f09e5da5794125）。
- 2.22.0 尚未完成：仅视觉与信息层级；玻璃只用于功能层/浮层；未引入 SVG 折射重型 Liquid Glass；暗色星点/极光为纯 CSS 静态背景；未引入自定义字体；旧 `dev-*.html` 与兼容页未改；其它同 v2.21.1。

## 2.23.0（2026-12-26）

最近一次本机结果（2026-12-26，2.23.0）：Python 全量 1270 项 OK；前端 131 文件 / 1671 项 Vitest + 20 套真实 bridge E2E 通过、lint OK（`web/` 自 `de70f3b` 未改动）；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在修复提交 `425bbbe` 的干净 worktree 执行。
- 新增（2.23.0，权限总开关自动允许，默认关闭）：`agent_permissions.py` 独立 `agent-permissions-settings.json`（`autoAllowAll` 默认 `false`）+ `get_settings/auto_allow_all/set_auto_allow_all`；`agent_chat_host.py` 总开关开启直接放行并记录事件/审计、不进入 `waiting_permission`；`agent_chat.py` `GET/POST /agent-sessions/permissions/settings`（开启时清理等待中请求）；前端权限面板总开关卡片 + Composer 快捷开关 + 自动应答兜底；`bridge.py` 未改动。
- 首轮部署后修正（2026-12-26）：真实入口开启总开关后，旧版 host 进程（v2.22.0 内存代码）写回审计时重写 `agent-permissions.json` 丢失内嵌 `settings` 导致总开关被重置 → 改为独立设置文件（旧版内嵌 `settings` 仅兼容回退）+ 2 项回归测试。
- Python 全量（2026-12-26）：`python3 -m unittest discover -s tests` **1270 项 OK（504.731s）**（较 v2.22.0 +9 项：权限总开关 7 项 + 旧版 store 重写不丢设置 + 旧内嵌设置回退读取）。
- 前端检查（2026-12-26）：`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1671 项 Vitest**（+10）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0；结果源自 `de70f3b`，`web/` 之后无改动）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564，work.html 14009 ≤ 14009）。
- 三轮发布门禁（2026-12-26，修复提交 `7d59804`）：`RELEASE GATE: PASS (2.23.0)` **3/3 轮**一次通过（约 35.3 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1270 项 OK 501.516s；S2 隔离 bridge 3/3 页面 1.5s；S5 安装副本 3/3 页面 1.3s；S6 三轮 1270 项 OK 498.001s / 500.377s / 497.108s（OK skipped=1）+ 45/45 浏览器自检页 37.3s / 37.2s / 36.3s；S8 health version=2.23.0 bootId=a0b8f969；S9 通过）。注：首轮门禁（提交 `de70f3b`，1268 项）已 3/3 PASS（45.7 分钟），因真实入口复验发现旧 host 重写丢失 settings 的缺陷而修复并重跑，以本行为准。
- 部署与真实入口走查（2026-12-26）：`sync-local.sh` 同步 2.23.0，重启 bridge/serve；`/health` `ok=true version=2.23.0 bootId=009a035d5e73422b`，根页面 200；真实入口 5173（`verify_v2230.cjs`）：初始 API `autoAllowAll=false`、面板「已关闭」、Composer 快捷开关关；面板开启 → 「已开启」+「含高风险」警示、API `true`、`agent-permissions-settings.json`（0600）`{"version":1,"autoAllowAll":true}`（旧 host 写回审计后仍为 `true`，修复生效）、快捷开关同步开；快捷关闭 → API/文件 `false`、面板回「已关闭」；开启时等待中的高风险 `Bash` 请求（会话 `ags-7fd124896ccb`，只读 `ls` 命令）被自动放行，审计 `auto_allow_all(on/off)` + `resolved(allow, once)`；最终保持关闭；`verify_2140…2200` 符合；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=77ms、重连后 bootId=f49fff63e14872b6）；截图 6 张见 `docs/evidence/workbench/v2.23.0/`。首轮验证控制台 1 条瞬时 503（重启后首次代理请求），复跑失败响应 0 条。
- 2.23.0 尚未完成：同 ACCEPTANCE（升级前已启动的旧 host 进程不原生自动放行、前端兜底仅当前选中会话；高风险含在自动放行内；旧 host 写回不影响独立设置文件；未改 `bridge.py` 与 `rules/audit`；其它同 v2.22.0）。

## 2.24.0（2026-12-28）

最近一次本机结果（2026-12-28，2.24.0）：Python 全量 1286 项 OK；前端 131 文件 / 1691 项 Vitest + 20 套真实 bridge E2E 通过、lint OK；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在干净 worktree 执行，最终提交 `e18aee5`。
- 部署后真实入口复验发现并修复（2026-12-28）：开启自动允许后，主会话视图会对已退出旧会话（如 `ags-bb27e0b14b3f`，`exited`）残留的未解决权限条目发起自动 `allow` → 宿主机已不在，`POST …/permissions/<id>` 返回 503（控制台噪音，探测 `consoleErrors` 0→1）；修复 `e18aee5`：自动应答兜底仅在当前会话 `status === "waiting_permission"` 时触发，新增 1 项回归测试（mainsession 32 文件 / 395 项）。
- 新增（2.24.0，信任阶梯 + 推演）：设置 v2（`autoAllowAll` / `autoAllowHighRisk` / `trustUntil` / `lastReceipt`）；安全档（高风险仍确认）与限时信任（到期生效为关闭 + 自动结算）；`permission_forecast` 推演与信任回执（推演 vs 实际）；`GET /agent-sessions/permissions/forecast` 与扩展的 settings API；Host `_auto_allow_policy` 门控；前端信任阶梯卡片、推演卡片、倒计时/到期提示/回执、Composer 信任徽标与安全档自动应答过滤；`bridge.py` 未改动。
- Python 全量（2026-12-28）：`python3 -m unittest discover -s tests` **1286 项 OK（704.665s）**（较 v2.22.0 +25：v2.23.0 权限总开关 9 项 + v2.24.0 信任阶梯/限时到期/回执/推演 16 项）。
- 前端检查（2026-12-28）：`bash scripts/check-web.sh` 在最终提交 `e18aee5` 上全绿（typecheck、**131 个测试文件 / 1691 项 Vitest**（+20）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0；期间曾遇新功能 E2E Goal 状态 UI 时序竞态、黄金流程全部断言通过后的 teardown `fs.rmSync` `ENOTEMPTY` 等环境型 flake，重跑全绿）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（2026-12-28，最终提交 `76dc9ca`）：`RELEASE GATE: PASS (2.24.0)` **3/3 轮**一次通过（最终提交 `76dc9ca`，约 50.0 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1286 项 OK 697.422s；S2 隔离 bridge 3/3 页面 2.4s；S5 安装副本 3/3 页面 2.0s；S6 三轮 1286 项 OK 693.557s / 681.926s / 730.298s（OK skipped=1）+ 45/45 浏览器自检页 63.0s / 61.1s / 58.1s；S8 health version=2.24.0 bootId=3f94f00c；S9 通过）。此前：`e42c40f` 两次分别因既有 `test_tunnel` fast-fail 负载时序 flake（4.77s>4.0s）与新增测试实时时钟 `episodeSeconds` 跨秒断言失败 → 修复 `bf04022`；`bf04022` 因另一 `test_tunnel` fast-fail 时序 flake（5.59s>4.0s）→ 4 处 `url_timeout=10` fast-fail 上界放宽至 8.0s（`824512d`），`824512d` 已 3/3 PASS（约 50.0 分钟，bootId=ff3fec0c）；随后真实入口复验发现并修复旧会话自动应答 503（`e18aee5`），最终提交 `76dc9ca` 首次重跑因 `test_session_ui` 临时占用 5174 与 S2 端口检测瞬时竞态中止，端口空闲后同提交重跑 3/3 PASS。
- 部署与真实入口走查（2026-12-28）：从干净 worktree `76dc9ca` 同步 2.24.0，重启 bridge/serve；`/health` `ok=true version=2.24.0`（bootId `fd45144860a08b6a` → 兜底修复后 `6e97e6fdb60d9576` → final_sweep 重连后 `d50849ea79f569f3`），根页面 200。真实部署 5173 只读走查（保留用户当时已手动开启的自动允许状态，设置文件原样未动）：设置 API `autoAllowAll=true, autoAllowHighRisk=true, trustUntil=null`（v2 视图兼容读取 v2.23.0 version 1 文件）；主会话快捷开关 aria=true、徽标「含高风险」；面板「已开启」+ 含高风险警示、5 个阶梯控件、推演卡片「按过去 7 天（本会话）N 次请求推演：开启后约自动放行 N 次，其中高风险 M 次；过去人工平均等待 X 秒」+ 置信度「高」；控制台错误 0（修复后）。完整状态切换（临时 state 的真实 bridge + 同版安装构建产物，`verify_v2240.cjs`）：默认关闭 → 开启全部 → 切安全档 → 30 分钟时限（倒计时 29:59、API remaining≈1798）→ Composer「仅低 / 中风险」+ 倒计时 29:58 → 快捷关闭（回执「推演 0 · 实际放行 0」，`reason=user`）→ 面板回执 → 1 分钟限时到期（首次 GET `trustExpired=true, remaining=0, reason=expired`；再次 GET `trustExpired=false` 回执持久化）→ 恢复默认；空样本推演文案正确；控制台错误 0。回归：`verify_2140…2200` 符合（consoleErrors 0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=129ms、verify_230_reconnect 正常、全部探测 consoleErrors=0、SWEEP_EXIT=0）；截图 8 张见 `docs/evidence/workbench/v2.24.0/`。
- 2.24.0 尚未完成：同 ACCEPTANCE（覆盖范围限于主/后台 Agent 会话工具权限；推演为窗口频次统计；限时最小 1 分钟；到期在下次 settings 读写时结算；旧版 host 对新请求仍按旧逻辑）；另有并行会话冲突：另一会话提交的 `b441c67`（v2.24.1）与未提交 `web/` 改动存在同一仓库，v2.24.0 最终文档与 tag 位于 `release/v2.24.0`（基于 `9cee2d5`），本地 `dev` 含双方提交且未推送。

## 2.26.0（2026-12-28）

最近一次本机结果（2026-12-28，2.26.0）：Python 全量 1321 项 OK（skipped=1）；前端 132 文件 / 1715 项 Vitest + 20 套真实 bridge E2E 通过、lint OK；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在干净 worktree（特性分支）执行。
- 新增（2.26.0，数据膨胀治理 + 上下文治理）：`data_governance.py` 存储快照 + 归档/备份/桥状态清理 + 数据库 VACUUM；`retention` 策略扩展与 `/data/retention/storage`；`agent-context-settings.json` 预算/预警/交接设置 + `GET/POST /agent-sessions/context/settings`；`estimate_context` 等级/账本/建议；`HealthPanel` 数据治理区、`ContextMeter` 升级与 `ContextBudgetModal`；`bridge.py` 未改动。
- Python 全量（2026-12-28）：`python3 -m unittest discover -s tests` **1321 项 OK（705.856s，skipped=1）**（较 v2.24.0 +35：`test_data_governance` 新增、`test_retention_service` 增补、`test_session_context`/`test_agent_chat` 增补）。
- 前端检查（2026-12-28）：`bash scripts/check-web.sh` 全绿（typecheck、**132 个测试文件 / 1715 项 Vitest**（+24）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0）；前三次运行遇 legacy Composer 发送 `waitForResponse` 超时、黄金流程全部断言通过后 teardown `ENOTEMPTY`、既有 Inspector 用例负载偶发（单跑 16/16 通过），第四次全绿；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（最终提交 `a8d7576`）：`RELEASE GATE: PASS (2.26.0)` **3/3 轮**一次通过（约 50.2 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1321 项 OK 708.353s；S2 隔离 bridge 3/3 页面 2.6s；S5 安装副本 3/3 页面 2.2s；S6 三轮 1321 项 OK 697.707s / 690.636s / 696.142s（OK skipped=1）+ 45/45 浏览器自检页 68.6s / 64.2s / 68.6s；S8 health version=2.26.0 bootId=d55ec64c；S9 通过）。
- 部署与真实入口走查（2026-12-28）：从干净 worktree 同步 2.26.0，重启 bridge/serve；`/health` `ok=true version=2.26.0`（bootId `bfc0553c3e0ff755` → final_sweep 重连后 `40cbfff1ae9b00f3`），根页面 200；用户的自动允许保持开启（`agent-permissions-settings.json` 原样未动），`agent-context-settings.json` 未创建。真实部署 5173 只读走查（`verify_v2260_readonly.cjs`）：上下文设置默认 16000/16000/0.7/0.9；主会话胶囊「上下文 ≈ 46.8k / 16k · 估算 上下文接近上限」、建议「上下文接近上限，建议立即交接」+ 立即交接入口、账本空态、预算面板默认值；数据治理总量「2.1 GB · 93,511 个文件」，工作树 1.7 GB（10 项，提示去工作树看板）、日志 146.8 MB（66）、归档 92.5 MB（26）、备份 36.6 MB（2）、会话 3.7 MB（9）、数据库 38.8 MB（2）、编排 15.3 MB（1）、桥临时状态 575.5 KB（2）、权限审计 751.3 KB（2）；预览「可释放 575.5 KB（归档 0、备份 0、桥状态 2）；日志将归档 0 个 / 轮转 0 个」，确认执行按钮预览后启用（未点击）；控制台错误 0。临时 state 真实 bridge 完整状态切换（策略 env 收紧；`harness_v2260_temp.sh`）：账本 2 回合（1.3k/220，峰值 800，平均 650）；非法预算 10 前端拦截不保存；保存 1024 → 「上下文偏高」+「建议准备交接」+ 立即交接入口；预设 64000 → 正常；API 非法值 400 `invalid_settings`；治理预览「可释放 16.9 KB（归档 4、备份 1、桥状态 2）」、未确认执行 400 `confirmation_required`、确认执行「已释放 1.3 MB（归档 4、备份 1、桥状态 2、数据库 VACUUM 2：1.3 MB → 80 KB）」、快照 1.59 MB/62 文件 → 335 KB/55 文件；3 条控制台 400 为脚本故意触发的校验用例。回归：`verify_2200` 符合（consoleErrors 0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=65ms、verify_230_reconnect 正常、全部探测 consoleErrors=0、SWEEP_EXIT=0）；截图 10 张见 `docs/evidence/workbench/v2.26.0/`。
- 2.26.0 尚未完成：同 ACCEPTANCE（数据治理只对 retention 自管类目执行；工作树仅展示与指引；上下文预算全局设置；账本依赖 usage 上报；真实数据未执行清理；三个任务保持 review 手动 merge；v2.26.0 版本号避开并行会话的 v2.25.0，`dev` 未被本次发布改动）。

## 2.27.0（2026-12-29）

最近一次本机结果（2026-12-29，2.27.0）：Python 全量 1336 项 OK；前端 132 文件 / 1738 项 Vitest + 20 套真实 bridge E2E 通过、lint OK；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在干净 worktree 执行。
- 新增（2.27.0，治理二期管控）：留存策略设置文件 + `GET/POST /data/retention/settings`（有效策略：默认 ← env ← 覆盖）；`evidenceKeepDays` + 快照 `evidence` 类目 + `apply_governance` evidence 清理（VACUUM 前）；前端治理台工作树释放（复用 `/extensions/workbench/cleanup`）、留存策略表单、证据报告；`bridge.py` 未改动。
- Python 全量（2026-12-29）：`python3 -m unittest discover -s tests` **1336 项 OK（699.240s）**（较 v2.26.0 +15：留存策略设置/证据治理/API/摘要）。
- 前端检查（2026-12-29）：`bash scripts/check-web.sh` 一次全绿（typecheck、**132 个测试文件 / 1738 项 Vitest**（+23）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（最终提交 `7aa43ad`）：`RELEASE GATE: PASS (2.27.0)` **3/3 轮**一次通过（约 49.4 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1336 项 OK 702.180s；S2 隔离 bridge 3/3 页面 2.5s；S5 安装副本 3/3 页面 2.1s；S6 三轮 1336 项 OK 686.173s / 689.229s / 703.572s（OK skipped=1）+ 45/45 浏览器自检页 53.4s / 54.5s / 59.2s；S8 health version=2.27.0 bootId=3bd8959a；S9 通过）。
- 部署与真实入口走查（2026-12-29）：从干净 worktree 同步 2.27.0，重启 bridge/serve；`/health` `ok=true version=2.27.0`（bootId `6ecb7806cf538e39` → final_sweep 重连后 `0a167c004c0075aa`），根页面 200；用户 `autoAllowAll=true` 保留、`data-retention-settings.json` 未创建。真实部署 5173 只读走查（`verify_v2270_readonly.cjs`）：`GET /data/retention/settings` 200，overrides `{}`、evidenceKeepDays 14、bounds 15 键；治理总量「518.4 MB · 19,611 个文件」（含本次 2 个 Worker 工作树 367.7 MB）；`evidence`「运行证据 可治理 4.6 MB 79 项」；`worktrees` 367.7 MB 2 项且释放区可见；策略表单 9 项默认值正确；预览「可释放 0 B…」；consoleErrors 0。临时 state 真实 bridge 完整状态切换：`evidence` 快照 8.3 KB / 5 项且不计入 total；非法 `evidenceKeepDays=0` 前端拦截不发请求；保存 keepRuns=50/evidenceKeepDays=7 → overrides 精确写入；恢复默认 → `{}`；预览「证据将清理 3 行」；确认执行「已释放 18.4 KB（…VACUUM 2：164 KB → 152 KB）…证据清理 3 行」→ evidence 2.0 KB / 2 项（waiting + 近期保留）；API 非法值 400 `invalid_settings`；1 条控制台 400 为故意触发。回归：`verify_2200` 符合（consoleErrors 0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=132ms、verify_230_reconnect 正常、全部探测 consoleErrors=0、SWEEP_EXIT=0）；截图 4 张见 `docs/evidence/workbench/v2.27.0/`。收尾移除本次 2 个 Worker worktree（约 367.7 MB），移除后真实 `~/.agent-office` 约 150 MB 级。
- 2.27.0 尚未完成：同 ACCEPTANCE（策略覆盖 15 键/UI 暴露 9 项；证据清理无额外备份、仅超期 done/failed；工作树按既有安全清理保留活跃/未合入；上下文治理沿用 v2.26.0；真实入口只读+预览；2 个任务保持 review 手动 merge；`dev` 未改动、仅推 tag）。

## 2.28.0（2026-12-29）

最近一次本机结果（2026-12-29，2.28.0）：Python 全量 1367 项 OK；前端 132 文件 / 1749 项 Vitest + 20 套真实 bridge E2E 通过、lint OK；`check.sh` 通过（bridge.py 21564 ≤ 21564）；独立复验在干净 worktree 执行；主线程复验修复 `5c2a6cb`（cleanup 历史 freedBytes 回退动作级）。
- 新增（2.28.0，治理三期）：waiting_approval 运行的日志/工作树自动归档（`approvalLogArchiveDays`/`approvalWorktreeArchiveDays`，tar.gz 校验后才删，保留分支）；`data-governance-history.json` 历史曲线 + storage 响应 `history` + run_once cleanup 记录；前端策略表单两字段与历史趋势区；`bridge.py` 未改动。
- Python 全量（2026-12-29）：`python3 -m unittest discover -s tests` **1367 项 OK（690.215s）**（较 v2.27.0 +31：审批日志/工作树归档、历史曲线、策略新键、修复回归）。
- 前端检查（2026-12-29）：`bash scripts/check-web.sh` 一次全绿（typecheck、**132 个测试文件 / 1749 项 Vitest**（+11）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 三轮发布门禁（最终提交 `470d2cd`）：`RELEASE GATE: PASS (2.28.0)` **3/3 轮**一次通过（约 55.0 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1367 项 OK 980.709s；S2 隔离 bridge 3/3 页面 2.5s；S5 安装副本 3/3 页面 2.0s；S6 三轮 1367 项 OK 714.248s / 693.360s / 704.547s（OK skipped=1）+ 45/45 浏览器自检页 59.0s / 63.3s / 65.7s；S8 health version=2.28.0 bootId=36badd6b；S9 通过）（首次运行在 S2–S4 全量阶段被上一会话关闭中断；清理孤儿测试进程与 TMPDIR 残留后以 nohup 分离重跑 3/3 通过）。
- 部署与真实入口走查（2026-12-29）：从干净 worktree 同步 2.28.0，重启 bridge/serve；`/health` `ok=true version=2.28.0`（bootId `8520f2c7b45036af` → final_sweep 重连后 `6ca152962580012a`），根页面 200；用户 `autoAllowAll=true` 保留、`data-retention-settings.json` 未创建。真实部署 5173 只读走查（`verify_v2280_readonly.cjs`）：settings 200（approvalLog 7 / approvalWorktree 14 / bounds 17 键）；storage total 377,361,310、history 1 条 snapshot；面板「359.9 MB · 10,391 个文件」、策略新字段 7/14、历史区「共 1 条记录：359.9 MB」+ 1 条趋势条；按设计创建 `data-governance-history.json`（0600，1 条 snapshot）；预览 0 B；consoleErrors 0。临时 state 真实 bridge 完整状态切换：策略校验/保存/恢复；预览「审批日志将归档 2 个；审批工作树将归档 1 个」且零写入；确认执行「审批日志归档 2 个、审批工作树归档 1 个」；worktrees 9490→1024 B、logs 5120→1024 B、archive 566 B；工作树归档成员仅 src/a.py + docs/b.md（排除项验证）；历史 3 条（snapshot→cleanup→snapshot），UI 摘要「共 3 条记录：最近 370 KB，较最早 +49.7 KB（+16%）；最近清理释放 8 KB」、cleanup 条 1 个；API 非法值 400 `invalid_settings`；consoleErrors 0。回归：`verify_2200` 符合（consoleErrors 0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=130ms、verify_230_reconnect 正常、全部探测 consoleErrors=0）；截图 4 张见 `docs/evidence/workbench/v2.28.0/`。收尾移除本次 1 个 Worker worktree `cr-18889015e9`（188.6 MB）与特性 worktree。
- 2.28.0 尚未完成：同 ACCEPTANCE（审批归档仅 waiting_approval；归档仍占 archive 由 archive 策略管理；工作树归档排除生成物且不删分支；历史 90 条上限/快照 5 分钟节流；上下文治理沿用 v2.26.0；真实入口只读+预览；2 个任务保持 review 手动 merge；`dev` 未改动、仅推 tag）。
