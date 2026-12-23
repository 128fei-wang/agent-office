# T96-2 · 外部 Agent 连接器脚本（external_agent_join.py，单文件 stdlib）

## 目标
新建 `external_agent_join.py`：朋友的 Agent 运行一行命令 `curl -fsSL "<base>/join/<code>" | python3 - --name "<名字>"` 后，这个单文件脚本负责接入（claim）、心跳、轮询任务、调用本机 Agent CLI 执行任务并把结果回传。只用 Python 3 标准库，可被 T96-1 的 `GET /join/<code>` 读取并替换占位符后下发。

## 现有基础（先读）
- `local_agents.py`（claude / codex / gemini 的命令模板与 `$AGENT_OFFICE_PROMPT` 约定，~第 60-160 行）
- 本任务单的接口契约（T96-1 的 `/api/*` 见 `README.md` 与 `T96-1_external_agents_backend.md`）
- 测试风格参考 `tests/test_needs_you.py`（unittest，临时目录）。

## 文件白名单
- 新建 `external_agent_join.py`
- 新建 `tests/test_external_agent_join.py`
- 不改任何其它文件（不要改 `local_agents.py` / `bridge.py`）

## 接口契约（必须以 T96-1 的服务端为准）
- 文件顶部包含两个占位符常量（T96-1 下发时做字符串替换）：
  ```python
  JOIN_BASE = "__AO_JOIN_BASE__"
  JOIN_CODE = "__AO_JOIN_CODE__"
  ```
- 命令行参数（argparse，`python3 - --name X` 与 `python3 external_agent_join.py ...` 都可运行）：
  - `--name`（默认 `外部 Agent`）、`--base`（覆盖 JOIN_BASE）、`--code`（覆盖 JOIN_CODE）
  - `--agent` ∈ `claude|codex|gemini|cmd`（默认 `claude`）
  - `--cmd`（`--agent cmd` 必填；shell 命令模板，包含 `$AGENT_OFFICE_PROMPT`）
  - `--cwd`（任务执行目录，默认当前目录；不存在则回退当前目录并在输出里提示）
  - `--once`（只处理一个任务后退出；测试用：若无任务则退出 0）
  - `--poll-interval`（默认 2.0 秒）、`--heartbeat-interval`（默认 15.0 秒）、`--timeout`（单任务秒数，默认 1800）
- 默认命令模板（用 `subprocess.run(cmd, shell=True, cwd=..., env=env, stdout=PIPE, stderr=STDOUT, text=True, timeout=...)`，env 加 `AGENT_OFFICE_PROMPT=<task.prompt>`）：
  - claude：`claude -p "$AGENT_OFFICE_PROMPT"`
  - codex：`codex exec --sandbox workspace-write "$AGENT_OFFICE_PROMPT"`
  - gemini：`gemini --prompt "$AGENT_OFFICE_PROMPT" --sandbox --approval-mode auto_edit`
  - cmd：`--cmd` 原样
- 流程：
  1. 打印 `[ao-join] 连接 <base> …`；`POST <base>/api/claim` `{code, name, runtime:"python-connector", skills:[agent]}` → 取 `token`、`agent.id`、`pollInterval`/`heartbeatInterval`（服务端提供时覆盖默认）；失败打印中文错误并以非 0 退出（HTTP 错误体里的 `error` 字段优先）。
  2. 打印 `[ao-join] 已接入：<name>（<agentId>）。等待任务…（Ctrl+C 退出）`。
  3. 主循环（每轮 flush）：按 `--heartbeat-interval` 发 `POST /api/heartbeat`；`GET /api/tasks`（`Authorization: Bearer <token>`）→ `{ok, tasks:[{id,title,prompt}]}`；对每个任务：`POST /api/tasks/<id>/claim` → 成功后执行本地命令（见上），`output` 取 stdout+stderr 尾部 ≤20000 字符，`ok = (returncode == 0)`，超时 → `ok=False`、`output="任务执行超时（N 秒）"`；`POST /api/tasks/<id>/result` `{ok, output, exitCode, durationMs}`；打印 `[ao-join] 任务完成：<title>` / `[ao-join] 任务失败：<title>`。`--once` 时处理完这一条即退出 0。
  4. 网络错误/5xx：打印一行中文提示并 sleep pollInterval 后重试（不崩溃）；401（token 无效）：打印并退出 1；KeyboardInterrupt：打印 `[ao-join] 已退出` 退出 0。
- 所有 HTTP 用 `urllib.request`（build_opener + ProxyHandler({}) 防代理干扰）；JSON 解析失败按网络错误处理；不得打印 token 明文（打印时省略）。

## 验收命令
- `python3 -m unittest tests.test_external_agent_join`
- `bash scripts/check.sh`

## 测试要求（tests/test_external_agent_join.py，自包含；用临时 stub HTTP 服务，不依赖 T96-1 文件）
1. 用 `http.server` 起临时 stub（实现 claim / heartbeat / tasks / claim / result，记录请求 payload）：
   - `--once --agent cmd --cmd 'echo "DONE:$AGENT_OFFICE_PROMPT"'`：stub 返回 1 个任务 → 断言 claim 请求含 code/name、结果请求 `ok=True`、`output` 含 `DONE:` 与任务 prompt、`exitCode=0`。
   - 失败命令（`exit 3`）→ `ok=False`、`exitCode=3`、output 含 stderr。
   - 超时（`--timeout 0.5` + `sleep 5`）→ `ok=False`、output 含「超时」。
   - 无任务 + `--once` → 退出 0。
   - claim 失败（stub 返回 410 + error）→ 非 0 退出并打印中文错误。
   - 401 时退出 1。
2. 占位符常量存在：文件文本含 `JOIN_BASE = "__AO_JOIN_BASE__"` 与 `JOIN_CODE = "__AO_JOIN_CODE__"`。
3. 只允许标准库 import（ast 检查 import 列表都在标准库/空）。
4. 不联网（只连 127.0.0.1 临时端口）。测试结束关闭 stub 线程。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
