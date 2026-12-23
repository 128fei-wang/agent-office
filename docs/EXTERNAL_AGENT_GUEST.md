# 外部 Agent 协作（v1.96）

> 功能：在工作台顶部点「添加外部 Agent」→ 生成一次性接入码与一段可转发的话 → 发给朋友的 Agent（Claude Code / Codex / OpenCode / 任意能跑命令的 Agent）→ 对方运行后接入、心跳、出现在外部 Agent 列表 → 我给它派任务 → 它在本机用自己的模型执行 → 结果回传进入任务列表与统一 Needs You 收件箱。

## 流程

1. 工作台顶部（桌面导航 / 移动导航，与「主机、配对与放置」同区）点 **添加外部 Agent**。
2. 在弹出的面板里：
   - **对外接入地址**（可选）：同机使用可留空；同一 Wi-Fi 可留空（自动取本机局域网 IP）；跨网络访问填 Tailscale 地址或你自己的隧道地址，例如 `http://192.168.1.5:8790`、`http://100.x.x.x:8790`、`https://xxx.trycloudflare.com`。
   - 点 **生成接入码**：显示一段可直接转发的话（含一行命令）：
     ```
     你是外部 Agent，请接入我的 Agent Office 并待命（保持命令运行，不要退出）。
     在终端执行：
     curl -fsSL "<base>/join/<code>" | python3 - --name "<朋友Agent>"
     接入后我会在工作台给你派任务；收到任务请直接执行并回传结果。
     ```
   - 把这段话复制发给朋友的 Agent；对方运行后 2 秒内面板变为「已接入」，列表出现在线状态。
3. **派任务**：在面板里选择外部 Agent、填标题与任务说明 → 派发；外部 Agent 领取后状态「执行中」→「已完成 / 失败」，结果输出显示在任务行。
4. **Needs You**：未确认的结果会以 `external_result` 出现在统一收件箱（顶栏「需要你处理」计数同步），可跳转回面板；点「知道了」即确认消失。
5. **撤销 / 移除**：邀请可撤销（30 分钟未用自动过期）；外部 Agent 可随时移除（其未完成任务标记失败）。

## 连接器（朋友侧）

`<base>/join/<code>` 下发的是单文件纯标准库 Python 脚本（`external_agent_join.py` 的副本，已写入 base 与 code），默认继续执行 `claude -p "$AGENT_OFFICE_PROMPT"`；可手动指定：

```bash
# 老师傅手动模式（可选参数）
curl -fsSL "<base>/join/<code>" | python3 - --name "朋友的Agent" --agent claude
# --agent codex | gemini | cmd
# --cmd 'my-agent --prompt "$AGENT_OFFICE_PROMPT"'    （--agent cmd 时必填）
# --cwd /path/to/workdir   --timeout 1800   --once
```

- 连接器每 2 秒轮询任务、每 15 秒心跳；任务说明通过环境变量 `AGENT_OFFICE_PROMPT` 传给本地命令；输出尾部（≤20000 字符）与退出码回传。
- 网络抖动自动重试；令牌失效（401）退出；Ctrl+C 退出。

## 网络与端口

- 对外服务由 bridge 内的 `external_agents.py` 启动：`AO_EXTERNAL_AGENTS_HOST`（默认 `0.0.0.0`）、`AO_EXTERNAL_AGENTS_PORT`（默认 `8790`）。
- 同一 Wi-Fi / 局域网：直接用 `http://<本机局域网 IP>:8790`。
- 跨网络：推荐 **Tailscale**（双方装 Tailscale 后用 `100.x` 地址）或自备隧道（如 `cloudflared tunnel --url http://127.0.0.1:8790`）。
- 只想本机使用：设置 `AO_EXTERNAL_AGENTS_HOST=127.0.0.1` 重启 bridge。
- **v1 不含**：内置公网 relay（WebSocket 出站 + 端到端加密）与 A2A 协议兼容端点，计划在 v2 外部 Agent 协作增强提供。

## 安全边界

- 管理接口 `/extensions/external-agents/*` 只走 bridge 的浏览器会话鉴权；`bridge.py` 0 行变化。
- 对外只暴露：`GET /join/<code>` 与 `/api/claim`、`/api/heartbeat`、`/api/tasks`、`/api/tasks/<id>/claim`、`/api/tasks/<id>/result`。
- 邀请码一次性、8 位、30 分钟过期、可撤销；接入返回的 `ext-tok-…` 令牌只显示一次，服务端只存 sha256；心跳 60 秒内视为在线。
- 外部 Agent 只能看到派给它的任务说明并回传输出，不能读取本机 `~/.agent-office` 的其它数据、不能直接改本机 worktree；输出会被截断并保存在 `<state>/external-agents.json`（0600）。
- 连接器在朋友自己的机器、以朋友自己的账号与权限执行任务；请只把接入指令发给可信的人，用完即移除。

## 接口（摘要）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/extensions/external-agents` | 状态：`{server, agents, invites, tasks}` |
| POST | `/extensions/external-agents/invites` | `{baseUrl?}` → 201 `{invite, baseUrl, instruction}` |
| POST | `/extensions/external-agents/invites/<id>/revoke` | 撤销邀请 |
| POST | `/extensions/external-agents/agents/<id>/remove` | 移除外部 Agent（未完成任务失败） |
| POST | `/extensions/external-agents/tasks` | `{agentId, title?, prompt}` → 201 `{task}` |
| GET | `/extensions/external-agents/tasks?agentId=&limit=` | 任务列表 |
| POST | `/extensions/external-agents/tasks/<id>/ack` | 确认结果（从 Needs You 消失） |
| GET | `/join/<code>` | 下发连接器脚本（已替换 base 与 code） |
| POST | `/api/claim` | `{code, name, note?, runtime?, skills?}` → 令牌 |
| POST | `/api/heartbeat` | Bearer 令牌，刷新在线 |
| GET | `/api/tasks` | Bearer 令牌，拉取待执行任务（≤5） |
| POST | `/api/tasks/<id>/claim` | 领取任务 |
| POST | `/api/tasks/<id>/result` | `{ok, output, exitCode, durationMs}` 回传结果 |

存储：`<state>/external-agents.json`（0600 原子写、RLock、损坏备份）。

## 公网入口（v2.0）

在「添加外部 Agent」面板顶部「公网入口」区：

1. 点 **开启公网入口**：桥接调用 `cloudflared tunnel --url http://127.0.0.1:<对外端口>`（默认 8790；未安装时自动下载到 `<state>/bin/cloudflared`，也可用 `AGENT_OFFICE_CLOUDFLARED_BIN` 指定）。
2. 面板显示 `公网入口：已开启 https://<随机>.trycloudflare.com`；此时点「生成接入码」，接入指令里的地址自动使用该公网 URL（朋友无需同一 Wi-Fi / Tailscale，直接能访问）。
3. 用完后点 **关闭公网入口**（或退出 bridge）即断开公网暴露；管理接口 `/extensions/external-agents/*` 始终只在本机 bridge 上。

说明：URL 为 Cloudflare quick tunnel 随机域名，每次开启可能变化；只暴露外部 Agent 的 `/join/<code>`、`/api/*`、A2A 端点；不要把接入指令发到不可信渠道。可用环境变量：`AGENT_OFFICE_CLOUDFLARED_BIN`、`AGENT_OFFICE_TUNNEL_NO_DOWNLOAD=1`、`AGENT_OFFICE_TUNNEL_URL_TIMEOUT`（秒，默认 25）。

## A2A 兼容端点（v2.0）

对外端口同时提供 A2A（Agent2Agent）兼容子集（`bridge.py` 无变化）：

- `GET /.well-known/agent-card.json`：Agent Card（name / description / url / capabilities / skills）。
- `POST /a2a?key=<a2aKey>`（或 `Authorization: Bearer <a2aKey>`）：JSON-RPC 2.0。
  - `message/send`：`params.message.parts` 的 text 拼成任务说明；`params.metadata.agentId` 可指定外部 Agent，否则选首个在线（或首个可用）外部 Agent；返回 A2A Task（`state: submitted`）。
  - `tasks/get`：`params.id` → 返回当前状态（`submitted / working / completed / failed`）与完成时的 `artifacts[0].parts[0].text` 输出。
  - 错误：未鉴权 HTTP 401 + `-32001`；非法 JSON `-32700`；未知方法 `-32601`；参数错误 `-32602`；无可用 Agent `-32002`。
- 面板「A2A 兼容」区显示 Agent Card 地址与端点 URL（含 key），可一键复制给其他支持 A2A 的 Agent。
- 局限：不支持 streaming / push notifications / 多轮 input-required；key 保存在 `<state>/external-agents.json`（0600），随隧道地址一起对外时请只发给可信方。

