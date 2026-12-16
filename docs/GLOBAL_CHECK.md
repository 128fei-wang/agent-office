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
