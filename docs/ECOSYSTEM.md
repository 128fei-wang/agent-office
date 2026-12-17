# 生态中心（Ecosystem Center）

工作台内的一站式生态管理面板，把已有的 S6-2/S6-3/S6-5 后端能力接到界面：

- 入口：Header「更多操作 → 生态中心…」或命令面板（⌘K / Ctrl+K）「生态中心」。
- 统一「Mission Replay」视觉语言：极光/点阵表面、轨道徽标、统计瓦片、tokens.css 变量、浅色/深色自适应；≤860px 单列布局。

## 三个分区

### 1. 自动化（Automations）
- 列表/状态徽标、定时/Webhook 触发与动作摘要、触发次数与最近触发时间。
- 新建自动化：定时（间隔秒数）或 Webhook；动作支持 `create_run`（选择工作区、可选基线与 `{{field}}` 目标模板）或 `start_workflow`（工作流 ID）。
- 单卡操作：启用/停用、立即运行、轮换 Webhook（新地址仅显示一次，可复制）、两步确认删除。
- 最近执行记录（`/automations/runs`，显示 ok/failed、触发方式、动作类型、错误）。
- 所有请求走 `web/src/api/client.ts` 的浏览器会话 API；Webhook token 不会在列表回显。

### 2. 扩展与 MCP（Extensions）
- 内置 Skills 卡片：显示版本/描述/安装状态，一键安装到工作台 `state/skills/<id>/SKILL.md`（不写全局 `~/.claude`）。
- 已安装 Skills（只读清单，含来源）与 Plugins（名称/版本/启用状态）。
- MCP 服务器注册表：列表显示传输方式、作用域/工作区生效标记、URL 或 stdio 命令摘要、密钥 key 名（值恒为 `***`）。
- 新增 MCP：HTTP（URL）或 stdio（命令 + 每行一个参数），支持全局/工作区覆盖；Headers（每行 `Name: Value`）与 Env（每行 `KEY=VALUE`）只提交给后端保存，响应回显 `***`。
- 启用/停用、两步确认删除；状态文件 `mcp-servers.json` 权限 `0600`。

### 3. Agent 目录（Agent Catalog）
- 来自 `GET /system/agent-catalog` 的本机 Agent 卡片：可用/未安装/不可用与失败原因。
- 展示适配器（结构化流式格式、resume、终端回退）与能力标记（模型/effort/权限模式）。

## 前端与测试

- 组件：`web/src/components/ecosystem/EcosystemPanel.tsx`、`ecosystemUtils.ts`、`ecosystem.css`。
- 单测：`EcosystemPanel.test.tsx` 6 项、`ecosystemUtils.test.ts` 3 项、`EcosystemHeaderEntry.test.tsx` 2 项。
- 真实 bridge 浏览器 E2E：`web/tests/e2e/real-bridge-ecosystem.mjs`（创建/运行自动化与审计落盘、安装内置 Skill、创建 MCP 并验证 `***` 脱敏与 0600 状态、删除、Agent 目录、390px）。

## 已知边界

- 自动化动作仍只支持 `start_workflow` 与 `create_run`；PR 看护/检查失败触发、Bot 连接器与 SOUL/MEMORY 注入仍在后续列表。
- MCP 注册表不启动进程；插件市场安装/卸载未接入（只读清单）。
- 自动化仅支持新建，暂未提供编辑表单（可通过 API PATCH）。
- 不提供跨工作区切换器；工作区下拉只列出当前已加载工作区。
