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
