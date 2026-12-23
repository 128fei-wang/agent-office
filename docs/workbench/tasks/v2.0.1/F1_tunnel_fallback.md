# F1 · 公网隧道备用 provider：cloudflared 失败时回退 localhost.run（ssh）+ 429 快速失败

## 背景（实测）
- v2.0.0 部署后点击「开启公网入口」：`cloudflared` 自动下载成功，但 quick tunnel 请求返回 `quick tunnel provisioning failed with status 429`，`TunnelManager` 等满 `url_timeout`（25s）后报 `tunnel_timeout (503)：…`，UI 里错误文案混着 raw 日志。
- 同一机器 `ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes -R 80:127.0.0.1:8790 nokey@localhost.run` 15 秒内返回可用 `https://<id>.app.lhr.life`（输出带 ANSI 控制符，域名可能不带 `https://` 前缀）。

## 目标
`tunnel.py` 支持两个 provider：`cloudflared`（现有 quick tunnel）与 `localhost_run`（ssh 反向隧道）；默认 `auto` 顺序尝试并自动回退；`cloudflared` 输出明显失败（如 `failed with status 429` / 进程退出）时立即失败并切换，不再等满超时；错误信息简洁中文（去 ANSI/控制符，≤200 字）；`status()` 增加 `provider`。对外接口（`start/stop/status/TunnelError` 等）保持兼容，`extension_runtime.py` 无需改动。

## 现有基础（先读）
- `tunnel.py`：`TUNNEL_URL_RE`、`TunnelError`、`TunnelManager.__init__(state_dir, *, binary=None, env=None, popen=None, now=None, url_timeout=None, download_timeout=60.0)`、`_spawn_reader/_read_output/_wait_for_url`、`start(port)`、`stop()`、`status()`、`_terminate_process`、`_tail_text_locked`、`ensure_binary` 等。
- `tests/test_tunnel.py`（现有假 cloudflared 脚本写法，全部临时 state）。

## 文件白名单
- 改 `tunnel.py`
- 改 `tests/test_tunnel.py`
- 不改其它文件（`extension_runtime.py`/`external_agents.py`/前端均不动）

## 接口契约
- 新常量：`LOCALHOST_RUN_URL_RE = re.compile(r"(?:https?://)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.lhr\.life)")`、`ANSI_ESCAPE_RE`（去 ANSI 颜色/控制序列与 `\r`）；`DEFAULT_LOCALHOST_RUN_HOST = "nokey@localhost.run"`。
- provider 选择：`env.get("AGENT_OFFICE_TUNNEL_PROVIDER")`，取值 `auto`（默认）/`cloudflared`/`localhost_run`；其他值按 `auto`。
  - `cloudflared`：仅 cloudflared（行为同现在：无二进制 → `ensure_binary()`，可下载；失败抛 `tunnel_binary_unavailable`）。
  - `localhost_run`：仅 ssh 隧道（找 `env.get("AGENT_OFFICE_SSH_BIN")` 否则 `shutil.which("ssh")`；找不到 → `TunnelError("未找到 ssh，无法使用 localhost.run 隧道（macOS/Linux 自带）", "tunnel_binary_unavailable", 503)`）。
  - `auto`：先 cloudflared（若 `ensure_binary()` 失败也**不抛**、记录错误继续），失败后尝试 `localhost_run`；全部失败 → `TunnelError("公网隧道启动失败：<各 provider 错误摘要，≤200 字>", "tunnel_timeout", 503)`。
- `localhost_run` 启动命令（用注入的 `popen`）：
  `[ssh, "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "LogLevel=ERROR", "-R", "80:127.0.0.1:%d" % port, "nokey@localhost.run"]`
  输出逐行去 ANSI/控制符后用 `LOCALHOST_RUN_URL_RE` 取第一个/最新域名（若匹配到多个取最后出现的），URL 规范成 `https://<host>`；成功后同样用守护线程持续读输出并在进程退出时置 stopped；超时/提前退出 → 失败（终止子进程）。
- cloudflared 提前失败：读取输出时若 `TUNNEL_URL_RE` 未命中且该行（去 ANSI 后）匹配 `r"failed with status|provisioning failed|status 429|ERR|error"`（不区分大小写；忽略 Cloudflare 介绍性 `INF Thank you...` 行）或子进程已退出 → 立即判定该 provider 失败并终止子进程（不等到 `url_timeout`），错误摘要取最后一行非空输出（≤120 字）。
- `start(port)`：端口校验同现在；已 running 直接返回 `status()`；按 provider 顺序尝试；成功记录 `self.provider`（`"cloudflared"` 或 `"localhost_run"`）；`stop()`/进程退出后 `provider` 清空。异常信息不含 token；输出不打印到 stdout。
- `status()`：原字段不变，新增 `"provider": "cloudflared"|"localhost_run"|""`；`"available"` = `bool(解析到 cloudflared 可执行或可用 ssh)`。`binary_info()` 不变。
- 保持 `TunnelError.code` 兼容（E2E/现有测试：超时 → `tunnel_timeout`；无二进制且指定 cloudflared 或 NO_DOWNLOAD → `tunnel_binary_unavailable`；端口非法 → `bad_port`）。

## 验收命令
- `python3 -m unittest tests.test_tunnel`
- `bash scripts/check.sh`

## 测试要求（tests/test_tunnel.py 增补；全部临时 state / 假脚本；`AGENT_OFFICE_TUNNEL_NO_DOWNLOAD=1`；不联网）
1. 现有用例全部保持通过（fake cloudflared 输出 `https://fake-relay-123.trycloudflare.com` → auto 首选 cloudflared，status.provider=="cloudflared"）。
2. fake ssh 脚本（输出带 ANSI 颜色码的 `8d3169ad537600.app.lhr.life` 与 “free tier is busy” 文字后 `sleep 30`）：`env={"AGENT_OFFICE_SSH_BIN": fake_ssh, "AGENT_OFFICE_TUNNEL_PROVIDER": "localhost_run"}` → `start(8790)` 返回 `url == "https://8d3169ad537600.app.lhr.life"`、`status()["provider"]=="localhost_run"`；`stop()` 后 running False。
3. auto 回退 + 快速失败：fake cloudflared 打印 `ERR | quick tunnel provisioning failed with status 429` 后 `sleep 30`；fake ssh 输出 lhr URL 并 `sleep 30`；`url_timeout=10` → `start(8790)` 在 **< 4 秒**内返回 lhr URL、provider=="localhost_run"；错误场景（两者都失败/无 ssh）→ `TunnelError` code `tunnel_timeout` 且 message 含两个 provider 摘要、无 ANSI 转义符。
4. 无 ssh 且 provider=localhost_run → `tunnel_binary_unavailable`；`AGENT_OFFICE_TUNNEL_PROVIDER=cloudflared` 时不会尝试 ssh。
5. provider 为空时 status 的 provider == ""；`start` 幂等不重复起进程。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
