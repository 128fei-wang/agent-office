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

## 输出

最后一行是 `RESULT: PASS`，前面有 `GLOBAL CHECK: N passed, N failed, N skipped · Ns`。
失败步骤会打印日志路径和最后 60 行错误。

## 直接运行单项

```bash
python3 -m unittest discover -s tests -v
python3 scripts/browser_suite.py --smoke --jobs 2
python3 scripts/browser_suite.py --pages starring.html --jobs 1
```
