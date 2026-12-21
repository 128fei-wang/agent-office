# 生态中心（Ecosystem Center）

工作台内的一站式生态管理面板，把已有的 S6-2/S6-3/S6-5 后端能力接到界面：

- 入口：Header「更多操作 → 生态中心…」或命令面板（⌘K / Ctrl+K）「生态中心」。
- 统一「Mission Replay」视觉语言：极光/点阵表面、轨道徽标、统计瓦片、tokens.css 变量、浅色/深色自适应；≤860px 单列布局。

## 四个分区

### 1. 自动化（Automations）
- 列表/状态徽标、定时/Webhook 触发与动作摘要、触发次数与最近触发时间。
- 新建自动化：定时（间隔秒数）或 Webhook；动作支持 `create_run`（选择工作区、可选基线与 `{{field}}` 目标模板）或 `start_workflow`（工作流 ID）。
- 单卡操作：启用/停用、立即运行、轮换 Webhook（新地址仅显示一次，可复制）、两步确认删除。
- 最近执行记录（`/automations/runs`，显示 ok/failed、触发方式、动作类型、错误）。
- 所有请求走 `web/src/api/client.ts` 的浏览器会话 API；Webhook token 不会在列表回显。

### 2. 扩展与 MCP（Extensions）
- 内置 Skills 卡片：显示版本/描述/安装状态，一键安装到工作台 `state/skills/<id>/SKILL.md`（不写全局 `~/.claude`）。
- 已安装 Skills（只读清单，含来源）与 Plugins（名称/版本/启用状态）。
- 本地插件（工作台 `state/plugins`）：填写本机目录或 zip 路径安装带 `agent-office-plugin.json` 清单的插件（`PluginManager`：manifest 校验、安全复制/解压、符号链接/路径穿越拒绝，不联网、不自动执行）；卡片显示名称/版本/描述/入口/Skills/权限/来源（目录或 zip）/启用状态；支持停用/启用与两步确认卸载；注册表 `state/plugins/registry.json` 权限 `0600`。
- MCP 服务器注册表：列表显示传输方式、作用域/工作区生效标记、URL 或 stdio 命令摘要、密钥 key 名（值恒为 `***`）。
- 新增 MCP：HTTP（URL）或 stdio（命令 + 每行一个参数），支持全局/工作区覆盖；Headers（每行 `Name: Value`）与 Env（每行 `KEY=VALUE`）只提交给后端保存，响应回显 `***`。
- MCP 运行态（`mcp_runtime.McpRuntime`）：stdio 服务器卡片显示运行徽标（未启动/运行中/已停止/已退出/启动失败）、PID 或失败原因；支持启动/停止/重启（停止带 `stopProof` 证明）、测试连接（stdio 进程存活 / HTTP 仅本机回环探测）、查看脱敏日志（末尾 80 行，密钥显示 `***`/`[redacted]`）与刷新；运行中禁止停用和删除，后端删除接口也会以 409 `server_running` 拒绝；运行态文件 `state/mcp-runtime/state.json` 与日志权限 `0600`。
- 启用/停用、两步确认删除；状态文件 `mcp-servers.json` 权限 `0600`。
- 路由（`extension_runtime.py` 注册到 `bridge.py` 的 `/extensions/*`，浏览器会话必需）：`GET /extensions/mcp-runtime`、`GET /extensions/mcp-servers/<id>/status|logs|health`、`POST /extensions/mcp-servers/<id>/start|stop|restart|test`、`GET /extensions/plugins`、`GET|DELETE /extensions/plugins/<id>`、`POST /extensions/plugins/install`、`POST /extensions/plugins/<id>/enable|disable`。

### 3. Agent 目录（Agent Catalog）
- 来自 `GET /system/agent-catalog` 的本机 Agent 卡片：可用/未安装/不可用与失败原因。
- 展示适配器（结构化流式格式、resume、终端回退）与能力标记（模型/effort/权限模式）。

### 4. 竞品雷达（Competitor Radar v0.1 · E3）
- 按 Orca 优先采集 5 家竞品（`stablyai/orca`、`cline/cline`、`n8n-io/n8n`、`langgenius/dify`、`All-Hands-AI/OpenHands`）的 GitHub 代理指标：Stars/Forks/未关闭 Issues、最近 Releases、Commits、Issues。
- 「生成今日日报 / 更新今日日报」按钮调用 `POST /extensions/radar/refresh`：按 `radar-YYYY-MM-DD` 生成日报（指标概览、每日动态、能力矩阵 diff、数据缺口、证据说明），所有动态带 GitHub 原始链接并在界面渲染为可点击 `<a>`；同一天重复生成替换当日日报，历史最多 14 份。
- 首次生成是基线；后续生成相对上一份快照计算 `ΔStars/ΔForks/ΔIssues`、新 Release/提交/Issue/关闭 Issue，并显示能力矩阵从旧状态到新状态的 diff（带证据链接）。
- 能力矩阵：5 竞品 × 8 项能力，状态 `支持/部分支持/不支持/未知`；默认 Orca 已有依据 `docs/ORCA_ANATOMY.md` 的基线证据，其余初始为未知，可通过 `POST /extensions/radar/matrix` 更新（证据必须为 http(s) URL）。
- 生成日报时在有可用工作区的情况下调用 `ORCHESTRATION.create_run` 创建「竞品观察雷达日报 <日期>」工作台 Run，并在日报卡片显示 Run 编号；无工作区时仍保存日报并注明原因。
- 历史日报可在「历史日报」区切换查看（`GET /extensions/radar/reports/<id>`）。状态文件 `state/competitor-radar.json` 权限 `0600`。详见 `docs/COMPETITOR_RADAR.md`。

## 前端与测试

- 组件：`web/src/components/ecosystem/EcosystemPanel.tsx`、`ecosystemUtils.ts`、`ecosystem.css`。
- 单测：`EcosystemPanel.test.tsx` 16 项、`ecosystemUtils.test.ts` 6 项、`EcosystemHeaderEntry.test.tsx` 2 项（2026-12-19 v1.92 Wave E 后共 24 项）。
- 后端单测：`tests/test_extension_runtime.py` 6 项（路由、stdio 启停/日志脱敏/健康/停止证明/运行中禁删、插件安装/启停/卸载、真实 bridge HTTP 路由）；`tests/test_competitor_radar.py` 5 项（雷达路由、基线/次日 diff/矩阵 diff/Run 创建、失败降级、令牌不落盘、真实 bridge + mock GitHub HTTP）。
- 真实 bridge 浏览器 E2E：`web/tests/e2e/real-bridge-ecosystem.mjs`（创建/运行自动化与审计落盘、安装内置 Skill、创建 MCP 并验证 `***` 脱敏与 0600 状态、stdio MCP 启动→运行状态→健康探测→脱敏日志→停止证明→运行中禁删→删除、本地插件安装→manifest 展示→停用/启用→卸载、Agent 目录、390px 扩展页无溢出）；`web/tests/e2e/real-bridge-radar.mjs`（mock GitHub API：首份日报/链接/能力矩阵/Run 创建/增量 diff/390px/0600/零错误）。

## 已知边界

- 自动化动作仍只支持 `start_workflow` 与 `create_run`；PR 看护/检查失败触发、Bot 连接器与 SOUL/MEMORY 注入仍在后续列表。
- MCP 运行态只托管 stdio 进程；HTTP MCP 由外部提供，健康探测仅允许本机回环地址（非回环返回 `non_loopback`，UI 给出中文说明）。
- 本地插件是 manifest 校验 + 安全落盘 + 启停/卸载的本地注册表，不联网市场、不自动执行插件入口文件。
- 竞品雷达 v0.1 需手动点击「生成今日日报」或调用刷新 API，自动每日定时触发未实现；竞品清单固定 5 家；能力矩阵为人工维护基线，不自动推断。
- 自动化仅支持新建，暂未提供编辑表单（可通过 API PATCH）。
- 不提供跨工作区切换器；工作区下拉只列出当前已加载工作区。
