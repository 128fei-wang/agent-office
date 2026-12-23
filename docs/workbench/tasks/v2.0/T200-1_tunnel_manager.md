# T200-1 · 公网隧道管理器（tunnel.py：cloudflared quick tunnel 生命周期 + 自动下载）

## 目标
新增 `tunnel.py`（~260 行）：管理一个 cloudflared quick tunnel 子进程，把本机端口（外部 Agent 对外服务，默认 8790）映射成公网 `https://xxx.trycloudflare.com`；未安装 cloudflared 时自动下载到 `<state>/bin/cloudflared`。纯标准库，供 `extension_runtime.py`（T200-3）调用。

## 现有基础（先读）
- `external_agents.py` 的 `ExternalAgentServer` / `ExternalAgentStore`（端口与状态写法）
- `agent_permissions.py` / `needs_you.py`：原子写、RLock 风格
- 测试风格：`tests/test_external_agents.py`（临时 state / 临时端口）

## 文件白名单
- 新建 `tunnel.py`
- 新建 `tests/test_tunnel.py`
- 不改任何其它文件（不接路由、不改前端；`bridge.py`/`extension_runtime.py` 留给 T200-3）

## 接口契约
- `class TunnelError(RuntimeError)`：`__init__(self, message, code="tunnel_failed", status=503)`，属性 `message/code/status`。
- `class TunnelManager(state_dir, *, binary=None, env=None, popen=None, now=None, url_timeout=None, download_timeout=60.0)`：
  - `env`：默认 `os.environ`（测试可注入）；`popen`：默认 `subprocess.Popen`（可注入）；`now` 可注入（返回 datetime/ISO/时间戳）；`url_timeout` 默认取 `AGENT_OFFICE_TUNNEL_URL_TIMEOUT` 或 25.0 秒。
  - 二进制解析顺序：参数 `binary` → `env["AGENT_OFFICE_CLOUDFLARED_BIN"]` → `<state_dir>/bin/cloudflared`（可执行文件）→ `shutil.which("cloudflared")` → 无。
  - `binary_info()` → `{"available": bool, "binary": str, "source": "arg"|"env"|"state"|"path"|"missing"}`。
  - `ensure_binary()` → 返回可执行路径：
    - 已存在 → 直接返回；不存在且 `env["AGENT_OFFICE_TUNNEL_NO_DOWNLOAD"] == "1"` → 抛 `TunnelError("未安装 cloudflared…", "tunnel_binary_unavailable", 503)`。
    - 否则按平台下载 GitHub release 最新资产到 `<state_dir>/bin/`（`darwin arm64 → cloudflared-darwin-arm64.tgz`；`darwin x64 → cloudflared-darwin-amd64.tgz`；`linux x64 → cloudflared-linux-amd64`；`linux arm64 → cloudflared-linux-arm64`；`win32 x64 → cloudflared-windows-amd64.exe`），`urllib.request` + `User-Agent: agent-office`，超时 `download_timeout`；`.tgz` 用 `tarfile` 解出 `cloudflared`；写临时文件后 `os.replace`，`chmod 0o755`；任何失败 → `TunnelError("下载 cloudflared 失败：…", "tunnel_binary_unavailable", 503)`。下载实现要有可注入的 opener/urlopen（测试用 monkeypatch 或参数，不访问外网）。
  - `start(port)`：
    - `port` 校验 1..65535，非法 → `TunnelError("无效端口", "bad_port", 400)`。
    - 已 running → 直接返回 `status()`。
    - `binary = ensure_binary()`；执行 `popen([binary, "tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:%d" % port], stdout=PIPE, stderr=STDOUT, text=True, bufsize=1)`。
    - 读取输出直到匹配 `https://[a-z0-9-]+\.trycloudflare\.com`（正则 `TUNNEL_URL_RE`）；超过 `url_timeout` 或进程提前退出 → 终止子进程 → 抛 `TunnelError("公网隧道启动超时/失败：…", "tunnel_timeout", 503)`（消息带最后几行输出 ≤200 字）。
    - 成功后记录 `url/port/pid/startedAt`，启动守护线程持续读取输出（防管道阻塞）并在进程退出时把状态置为 stopped；返回 `status()`。
  - `stop()`：terminate → 最多等 3 秒 → kill；清理线程/状态；幂等。
  - `status()` → `{"running": bool, "url": str, "port": int, "pid": int, "startedAt": str, "binary": str, "available": bool}`。
  - 全程 `threading.RLock`；不打印/记录凭据；子进程退出时回收（`wait`）避免僵尸。
  - 模块常量：`TUNNEL_URL_RE`、`DEFAULT_URL_TIMEOUT = 25.0`、`TUNNEL_HOST = "https://github.com/cloudflare/cloudflared/releases/latest/download/"`。

## 验收命令
- `python3 -m unittest tests.test_tunnel`
- `bash scripts/check.sh`

## 测试要求（tests/test_tunnel.py，全部临时 state / 假脚本；不联网）
1. 假 cloudflared 脚本（`#!/bin/sh` 输出 `INF |  https://fake-relay-123.trycloudflare.com  |` 到 stderr 然后 `sleep 30`）：`TunnelManager(tmp, binary=script, url_timeout=5).start(8790)` → `status()` running True、url 正确、port 8790、pid > 0；`stop()` 后 running False 且进程已退出。
2. 超时：脚本只 `sleep 5` 不输出 → `url_timeout=0.4` → 抛 `TunnelError` code `tunnel_timeout`，子进程被终止，status running False。
3. 进程提前退出：脚本 `exit 1` → 抛 `TunnelError` `tunnel_timeout`（或 `tunnel_failed`，统一 `tunnel_timeout`）且不泄露 running。
4. 无二进制：`binary=""` 且 env `AGENT_OFFICE_CLOUDFLARED_BIN=""`、`AGENT_OFFICE_TUNNEL_NO_DOWNLOAD=1`（并把 state_dir 放临时目录）→ `binary_info()["available"] is False`、`start(8790)` 抛 `tunnel_binary_unavailable`。
5. 自动下载（monkeypatch 下载函数/opener，不联网）：模拟 tar.gz/二进制写入 → `ensure_binary()` 返回 `<state>/bin/cloudflared`、文件可执行、权限 0o755；下载失败 → `tunnel_binary_unavailable`。
6. 端口校验（0 / 70000 → `bad_port`）；`start` 幂等（二次调用返回同一 url 不重复起进程）；`stop` 幂等。
7. 不触碰真实 `~/.agent-office`（全部用 `tempfile.mkdtemp`）。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项（方法与字段说明）。
