# T200-5 · 真实 bridge E2E 扩展：公网入口启停 UI + A2A 全链路（real-bridge-external-agent.mjs）

## 目标
扩展现有真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-external-agent.mjs`：验证「公网入口」开启/关闭 UI 与 A2A 兼容端点（Agent Card、鉴权、`message/send` → 连接器执行 → `tasks/get` completed + artifacts 文本）；保留原有直连接入/派任务/Needs You/撤销移除断言全部通过。

## 现有基础（先读）
- `web/tests/e2e/real-bridge-external-agent.mjs`（现有 534+ 行：temp state、bridge 环境 `AO_EXTERNAL_AGENTS_HOST=127.0.0.1`、`AO_EXTERNAL_AGENTS_PORT=<空闲>`、fake `claude` 可执行文件、`connector` 子进程、面板 `open-external-agents`、`external-agents-instruction`、`external-agent-row`、`external-task-row` 等断言）
- `web/src/components/external/ExternalAgentsPanel.tsx`（T200-4 新增 testid：`external-tunnel-status`、`external-tunnel-start`、`external-tunnel-stop`、`external-tunnel-error`、`external-a2a-info`）
- `external_agents.py`（T200-2：`GET /.well-known/agent-card.json`、`POST /a2a?key=<a2aKey>` JSON-RPC `message/send`/`tasks/get`）、`extension_runtime.py`（T200-3：`tunnel/start|stop`、状态 `tunnel`/`a2a`）

## 文件白名单
- 改 `web/tests/e2e/real-bridge-external-agent.mjs`
- 改 `scripts/check-web.sh`（仅当需要调整该 E2E 环境变量/超时；通常不需要）
- 不改产品代码；若发现产品 bug，在交付里如实写明（最小修复建议），由主线程处理

## E2E 扩展断言
在现有 bridge 启动环境变量基础上新增：
- `AGENT_OFFICE_CLOUDFLARED_BIN=<临时假 cloudflared 脚本>`：脚本 `#!/bin/sh` 向 stderr 输出 `INF |  https://fake-tunnel-test.trycloudflare.com  |` 然后 `sleep 120`（可执行位 0755）
- `AGENT_OFFICE_TUNNEL_NO_DOWNLOAD=1`
- `AGENT_OFFICE_TUNNEL_URL_TIMEOUT=8`
流程（在原有用例中段合理插入，保证前后状态一致）：
1. **公网入口**：打开面板 → `external-tunnel-status` 文本含「未开启」→ 点击 `external-tunnel-start` → 等待状态含「已开启」与 `https://fake-tunnel-test.trycloudflare.com`（≤10s）→ `external-a2a-info` 可见且含 `/.well-known/agent-card.json` 与 `/a2a?key=`（Card URL 以隧道 URL 开头）→ 点击 `external-tunnel-stop` → 状态回到「未开启」（≤10s）；再确认 `a2a-info` 的 URL 回到直连 base（或仍显示但以 `http://127.0.0.1:` 开头）。截图一张（`external-agent-tunnel.png`）。
2. 继续原有流程：在接入指令地址清空/填直连 `http://127.0.0.1:<extPort>` 生成接入码 → 指令含 `/join/<code>` → 后台运行连接器（fake claude 输出含 `EXTERNAL_AGENT_DONE` 与 prompt）→ 面板显示已接入 + 在线 → 原有派任务/完成/Needs You 断言保持不变并全部通过。
3. **A2A 全链路**（Node 内置 `http`/`fetch` 直连 `http://127.0.0.1:<extPort>`，或从 bridge 状态接口拿 `a2a.key`）：
   - `GET /.well-known/agent-card.json` → 200，`name` 为 `Agent Office External Agent`、`url` 含 `/a2a?key=`、`skills[0].id == "external-agent-task"`。
   - `POST /a2a`（无 key）→ HTTP 401，JSON-RPC `error.code === -32001`。
   - `POST /a2a?key=<key>` JSON-RPC `message/send`：`params = {message:{role:"user", messageId:"a2a-msg-1", parts:[{kind:"text", text:"A2A 测试：请回复 A2A_OK"}]}, metadata:{agentId}}`（agentId 取 UI 已接入选中的外部 Agent id 或状态接口 `agents[0].id`）→ 返回 `result.id`（即任务 id）、`result.status.state === "submitted"`、`result.kind === "task"`。
   - 轮询 `tasks/get` `params:{id}` 每 300ms，≤20s：状态从 submitted/working → `completed`；`artifacts[0].parts[0].text` 含 `EXTERNAL_AGENT_DONE` 且含 `A2A 测试`；`contextId` 与 message/send 返回一致。
   - 等 UI 任务列表出现该任务（2s 轮询内）且文本为「已完成」。
4. 390px 面板（含公网入口区）无横向溢出；全程零 console/page error；结束后 kill 连接器、bridge 与假 cloudflared 子进程并清理临时目录；不触碰 `~/.agent-office`。

## 验收命令
- `export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH"`
- `pnpm --dir web install --frozen-lockfile`（worktree 若无依赖）
- `pnpm --dir web build`
- `CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" AO_SKIP_WEB_BUILD=1 node web/tests/e2e/real-bridge-external-agent.mjs`
- `bash scripts/check-web.sh`（全绿）
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 各验收命令输出 / E2E 关键断言摘要 / 未完成与风险。
