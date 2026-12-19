# GitHub 对标调研与 v1.87 体验打磨计划

主题：MCP / 插件生态中心、工作流自动化与通知闭环

- 调研日期：2026-12-19
- Agent Office 本地基线：`1a8abfcdf5aa2893567804fafb88055ea134bf24`（`ao/cr-9bb5d8de93`，当前文档记录为 v1.86.0）
- 调研方式：用 `git clone --depth 1 --filter=blob:none --no-checkout` 获取公开仓库当前默认分支，再用 `git show` 读取真实目录和关键源码；GitHub 链接全部固定到本次读取的提交。
- 适用范围：只做文档调研与实现规划，不改 Agent Office 代码，不提交，不推送。
- 证据口径：本文写到“未发现”时，指在列出的查看路径范围内没有看到对应实现，不代表该仓库全仓绝对不存在。各项目的功能成熟度不同，未把某个项目的长项硬套到所有项目上。

## 0. 结论先行

1. **生态中心必须拆成三层：目录 / 安装状态 / 运行健康。** Cline、Dify、OpenHands 都把“有哪些条目”“本机是否安装”“当前能否连接”分开表达。Agent Office 现在把 `extensions.py` 的注册表、`plugins.py` 的本地插件、`mcp_runtime.py` 的进程监管和 `EcosystemPanel.tsx` 混在一个平面上，用户容易把“已启用配置”误认为“服务已运行且健康”。
2. **健康状态要明确证明强度，不能只给一个绿色圆点。** OpenHands 区分 `unchecked / checking / healthy(connectivity-only 或 verified) / failed`，且不持久化旧健康结论；Cline 区分 `connected / connecting / disconnected` 并提供错误与重试。Agent Office 应分别显示“配置启用”“进程运行”“HTTP 可达”“MCP 能力已验证”，不要把单次探测说成完整健康。
3. **安装和启停要有独立、可观察的操作状态。** Dify 使用异步安装任务并在 UI 里展示 `readyToInstall -> installing -> installed/failed`；Goose 在测试按钮上展示 `Testing connection... / Connection successful / Sign-in required / failed`；OpenHands 用内存 `checkId` 防止旧探测覆盖新结果。Agent Office 现有 RPC 已有不少 `busy` 与错误文案，可以沿用同一模式补齐 MCP 运行时和本地插件。
4. **工作流 UI 要从“定义管理”转为“执行优先”。** Agent Office 的 `workflows.py` 已经有持久运行、条件分支、并行、重试、ask、PR 触发和恢复；`WorkflowsPanel.tsx` 仍以 JSON 文本区和扁平列表为主。n8n 的执行列表、Dify 的节点日志、OpenHands 的活动日志折叠都说明：运行状态、当前步骤、错误/输出和“下一步操作”应放在定义编辑之前。
5. **Inbox 应做“来源注册 + 部分失败 + 去重计数”，而不是一个不断增长的数组。** n8n 的 `InboxSourceRegistry` 并行读取 `workflow_review / self_healing_result / promotion_review`，通过 `Promise.allSettled` 容忍单源失败，返回 `partial / failedSources / disabledSources`，部分失败时不返回不可信总数。Agent Office 的 `attention.ts` 已有当前 Run 的去重，但还没有统一多来源模型。
6. **“通知”与“待处理”是两件事。** n8n 用 Inbox 承载持久待办，用浏览器通知承载瞬时触达，并在 Toast 层做统一抑制；OpenHands 只在状态迁移到等待用户、完成或等待确认时发声；Cline 对审批和提问做 `seen` 去重、窗口聚焦抑制和事件级偏好。Agent Office 的浏览器通知只应在统一待办源去重后触发，不应按每个面板各自发。
7. **人工审批节点应同时提供一次性、会话内和服务端持久状态。** n8n 的审批卡有 `allow once / always allow / deny`、参数展开和键盘快捷键；Dify 的 Human Input v2 把收件人、渠道、表单、超时、首次成功提交和恢复任务持久化；Goose 有 `allow_once / always_allow / deny_once`。Agent Office 当前 `NeedsYouInbox` 对 Gate 的“提交中 / 已提交 / 失败重试”做得较完整，缺的是与工作流 ask、主会话权限的统一入口和更清晰的长期记忆边界。
8. **v1.87 应优先打通“看得见、点得动、状态真实、可回归”的闭环。** 不建议在本版本引入远程插件市场、任意插件代码执行、Web Push、分布式队列或可视化 DAG 编辑器。先把已有后端模块接线，并把工作流运行、待处理事项和通知串成一条可验证链路。

## 1. 调研样本与基线

| 项目 | 本次提交 | 默认分支 / 提交时间 | 主要观察价值 |
|---|---|---|---|
| [Cline](https://github.com/cline/cline/tree/9989d14323e87ca176c90916100e9437751b9129) | `9989d14323e87ca176c90916100e9437751b9129` | `main` / 2026-12-16 | MCP 配置热更新、连接错误与重试、工具权限、Marketplace 安装状态、cron/event 自动化 schema |
| [Continue](https://github.com/continuedev/continue/tree/5522c6f44ca0ac3528b37244818fbfa39b5af470) | `5522c6f44ca0ac3528b37244818fbfa39b5af470` | `main` / 2026-07-20 | 配置即代码的 MCP schema、JSON 兼容转换、连接状态与警告、每工具权限策略 |
| [Goose](https://github.com/block/goose/tree/d7dcf763dfddd8e2fe123320fcee593c555406e6) | `d7dcf763dfddd8e2fe123320fcee593c555406e6` | `main` / 2026-12-18 | 扩展 / 插件发现与安装、会话级启停、连接测试、定时 Recipe、人工审批、分组加载 Toast |
| [n8n](https://github.com/n8n-io/n8n/tree/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a) | `4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a` | `master` / 2026-12-19 | 持久执行模型、节点重试、Wait / Form / Webhook 人工等待、MCP 权限、统一 Inbox、审批卡与通知降噪 |
| [Dify](https://github.com/langgenius/dify/tree/59de75c46f122b7939644932ebed538227f1f58b) | `59de75c46f122b7939644932ebed538227f1f58b` | `main` / 2026-12-19 | 插件声明与 Marketplace、Plugin Daemon 安装任务、工作流持久化重试历史、Human Input v2 与多渠道通知 |
| [OpenHands](https://github.com/All-Hands-AI/OpenHands/tree/4e5ed2c921d359e05252a5673d521d269f55142a) | `4e5ed2c921d359e05252a5673d521d269f55142a` | `main` / 2026-12-19 | MCP 探测与健康状态机、插件市场与本地插件管理、Automations 数据契约与运行日志、状态迁移通知 |

选择原因：

- Cline、Continue、Goose 是代码 Agent 侧最贴近“工具 / 扩展生态”的样本；
- n8n、Dify 覆盖了更完整的持久化工作流、人工节点和运行观测；
- OpenHands 同时具备 MCP、插件、Automations 和 Agent 状态通知，是 Agent Office 最接近的端到端形态。

---

## 2. Cline

仓库链接：[cline/cline](https://github.com/cline/cline/tree/9989d14323e87ca176c90916100e9437751b9129)

查看目录与文件：

- [apps/vscode/src/services/mcp/McpHub.ts](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/services/mcp/McpHub.ts)
- [apps/vscode/src/shared/mcp.ts](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/shared/mcp.ts)
- [apps/vscode/webview-ui/src/components/mcp/configuration/tabs/installed/server-row/ServerRow.tsx](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/webview-ui/src/components/mcp/configuration/tabs/installed/server-row/ServerRow.tsx)
- [apps/cline-hub/src/server/marketplace.ts](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cline-hub/src/server/marketplace.ts)
- [apps/cline-hub/src/server/approvals.ts](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cline-hub/src/server/approvals.ts)
- [apps/cline-hub/src/webview/src/components/views/marketplace-view.tsx](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cline-hub/src/webview/src/components/views/marketplace-view.tsx)
- [sdk/packages/core/src/cron/store/cron-schema.ts](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/sdk/packages/core/src/cron/store/cron-schema.ts)
- [sdk/packages/core/src/cron/events/cron-event-ingress.ts](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/sdk/packages/core/src/cron/events/cron-event-ingress.ts)
- [apps/examples/desktop-app/webview/lib/desktop-notifications.ts](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/examples/desktop-app/webview/lib/desktop-notifications.ts)

### 2.1 MCP 与插件 / 扩展

**数据模型**

- `McpServer` 的核心字段是 `name`、序列化后的 `config`、`status`、`error`、`disabled`、`timeout`、`oauthRequired`、`oauthAuthStatus`，以及 `tools / resources / resourceTemplates / prompts`；状态只有 `connected | connecting | disconnected`，见 [shared/mcp.ts L16-L31](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/shared/mcp.ts#L16-L31)。
- 工具层记录 `description / inputSchema / autoApprove / annotations`。`annotations` 保留 MCP 的 `readOnlyHint / destructiveHint / idempotentHint / openWorldHint`，注释明确“缺失 hint 不等于安全”，见 [shared/mcp.ts L35-L52](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/shared/mcp.ts#L35-L52)。
- Marketplace 条目按 `type: mcp | skill | plugin` 分类，安装输入包含命令、参数、必填环境变量说明和 notes，见 [marketplace.ts L33-L66](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cline-hub/src/server/marketplace.ts#L33-L66)。

**接口与状态流**

- `McpHub` 在构造时监听 MCP 配置文件并初始化连接；写文件后通过配置指纹跳过自身触发的重复事件，见 [McpHub.ts L155-L168](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/services/mcp/McpHub.ts#L155-L168)、[L292-L371](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/services/mcp/McpHub.ts#L292-L371)。
- 读取配置时先展开 `${env:...}`，再用 Zod 校验；校验错误按 server 和字段聚合后展示，不会默默加载半套配置，见 [McpHub.ts L201-L285](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/services/mcp/McpHub.ts#L201-L285)。
- `connectToServer` 先进入 `connecting`，成功切 `connected`，OAuth 401 切成 `oauthRequired` 并保留 `authProvider`，普通异常保留 `disconnected` 条目和错误文本，避免失败服务从列表消失，见 [McpHub.ts L662-L817](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/services/mcp/McpHub.ts#L662-L817)。
- 连接成功后并行获取 tools、resources、resource templates、prompts；单项失败不阻断其余能力加载，见 [McpHub.ts L824-L845](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/services/mcp/McpHub.ts#L824-L845)。
- 配置变更时仅对连接相关字段重启；`autoApprove`、`timeout` 等 Cline 自有设置在内存更新，减少不必要重启，见 [McpHub.ts L1298-L1435](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/services/mcp/McpHub.ts#L1298-L1435)。
- Marketplace 安装委托 CLI：MCP 走 `cline mcp install`，skill 走 skills CLI，plugin 走 `cline plugin install`；输出统一脱敏并截断。Skill 和官方 Plugin 在命令成功后再检查本地目录 / 清单，MCP 则依赖 CLI 退出码及返回的 JSON details，见 [marketplace.ts L752-L896](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cline-hub/src/server/marketplace.ts#L752-L896)。

**前端组件与 IA**

- MCP 配置页有“新增远程 / 配置已安装”两个页签，见 [McpConfigurationView.tsx](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/webview-ui/src/components/mcp/configuration/McpConfigurationView.tsx)。
- 已安装 Server 卡片用绿 / 黄 / 红点表达 `connected / connecting / disconnected`；有错误时优先显示错误、`Authenticate` 或 `Retry Connection`，无错误时才展开 Tools / Resources / Prompts、单工具 auto-approve、timeout 和 Restart / Delete，见 [ServerRow.tsx L276-L411](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/webview-ui/src/components/mcp/configuration/tabs/installed/server-row/ServerRow.tsx#L276-L411)。
- Marketplace 将“已安装”和“目录中未安装”分组显示，按类型、过滤词、标签过滤；每个条目独立保存 `installing / uninstalling / error / installed` 状态，`installedStatusReady` 未就绪前禁用安装，见 [marketplace-view.tsx L618-L1001](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cline-hub/src/webview/src/components/views/marketplace-view.tsx#L618-L1001)。

### 2.2 工作流、自动化与人工审批

**数据模型**

- Cline 的自动化在 SDK 中以 Markdown frontmatter 定义在 `.cline/cron/*.md`，不是通用 DAG。`cron_specs` 保存 `one_off | schedule | event`、cron、timezone、event 类型、filters、debounce、dedupeWindow、cooldown、maxParallel、timeout、tools、extensions 等；`cron_runs` 保存 `queued | running | done | failed | cancelled`、claim、attemptCount、sessionId、reportPath；事件日志单独持久化，见 [cron-schema.ts L11-L118](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/sdk/packages/core/src/cron/store/cron-schema.ts#L11-L118)。
- `automation.ts` 把 CronService 暴露给插件扩展上下文，允许插件 `ingestEvent`，但 run 仍由统一 Cron Runner 创建，见 [automation.ts L49-L75](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/sdk/packages/core/src/cline-core/automation.ts#L49-L75)。

**状态流**

- 事件先原子写入 `cron_event_log`，再匹配 spec、应用 filter、debounce、dedupe window、cooldown，最后为命中 spec 排队；抑制原因显式返回 `duplicate_event / filter_mismatch / dedupe_window / cooldown`，见 [cron-event-ingress.ts L184-L291](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/sdk/packages/core/src/cron/events/cron-event-ingress.ts#L184-L291)、[L294-L359](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/sdk/packages/core/src/cron/events/cron-event-ingress.ts#L294-L359)。
- 审批是工具调用边界而非工作流节点：Hub 把审批请求放入 `pendingToolApprovals`，默认 10 分钟超时；没有已连接 Webview 或会话断开会自动拒绝，见 [approvals.ts L29-L104](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cline-hub/src/server/approvals.ts#L29-L104)。

### 2.3 Needs You / Inbox / 通知

- 在本次查看路径中未发现独立 Inbox 页面。Cline 的取法是把“审批需处理”和“问题需回答”做成事件订阅，并由桌面示例应用统一转成系统通知。
- Desktop 示例维护 `seenApprovalRequests`、`seenQuestionRequests` 和 session 级终态表；`notify` 只有在对应事件偏好开启、主窗口不在前台、权限 `granted` 时才发原生通知，见 [desktop-notifications.ts L268-L310](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/examples/desktop-app/webview/lib/desktop-notifications.ts#L268-L310)。
- 有排队用户消息时不发“任务完成”通知，避免马上又被用户输入打断造成误报，见 [desktop-notifications.ts L312-L343](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/examples/desktop-app/webview/lib/desktop-notifications.ts#L312-L343)。
- 审批、提问、完成、失败分别有稳定事件类型；`tool_approval_state` 和 `ask_question_requested` 均按 requestId 去重，见 [desktop-notifications.ts L404-L458](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/examples/desktop-app/webview/lib/desktop-notifications.ts#L404-L458)。

### 2.4 可借鉴、不适用与 Agent Office 映射

| 可借鉴 | 不适用 / 注意 | 映射到 Agent Office |
|---|---|---|
| MCP 列表永远保留失败条目并带错误和重试；配置指纹避免自触发重启 | VS Code 事件总线和 Webview 状态模型比单机浏览器 bridge 复杂，不必照搬 gRPC | `mcp_runtime.py` 已保留 `failed/unknown/stopped` 行；缺 `bridge.py` 路由和 `EcosystemPanel.tsx` 健康展示 |
| `connectivity-only` 与真正工具调用验证分开；OpenHands 做得更明确 | Cline 的单绿点不足以表达“可达但未验证” | `McpRuntime.health()` 已区分 stdio 身份核验和 HTTP loopback 探测，应在 UI 明示证明强度 |
| Marketplace 条目级 `installing/uninstalling/error` 与 installed 分组 | Cline 安装执行 npm/npx CLI；Agent Office 当前策略是本地路径 / zip 安装，不应在 v1.87 引入任意远程执行 | `plugins.py` manifest 校验和安全解压可复用，`EcosystemPanel.tsx` 需新增 Local Plugins 管理区 |
| 事件去重、冷却和抑制原因可解释 | Cline cron 是 Markdown spec，不是工作流 DAG，不能替代 `workflows.py` | `workflows.py` 的 `dedupeKey` 与 `automations.py` 的 `webhookIdempotency` 可补充统一抑制原因显示 |
| 通知按事件偏好、前台抑制、request 去重 | 示例应用不是完整待办中心，不能照搬成 Inbox | `web/src/utils/notifications.ts` 的 `seenKeys`、脱敏与权限策略可继续复用 |

---

## 3. Continue

仓库链接：[continuedev/continue](https://github.com/continuedev/continue/tree/5522c6f44ca0ac3528b37244818fbfa39b5af470)

查看目录与文件：

- [packages/config-yaml/src/schemas/mcp/index.ts](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/packages/config-yaml/src/schemas/mcp/index.ts)
- [packages/config-yaml/src/schemas/mcp/json.ts](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/packages/config-yaml/src/schemas/mcp/json.ts)
- [packages/config-yaml/src/schemas/mcp/convertJson.ts](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/packages/config-yaml/src/schemas/mcp/convertJson.ts)
- [core/context/mcp/MCPConnection.ts](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/context/mcp/MCPConnection.ts)
- [core/context/mcp/MCPManagerSingleton.ts](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/context/mcp/MCPManagerSingleton.ts)
- [extensions/cli/src/ui/MCPSelector.tsx](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/ui/MCPSelector.tsx)
- [extensions/cli/src/ui/components/ToolPermissionRequest.tsx](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/ui/components/ToolPermissionRequest.tsx)
- [gui/src/pages/config/components/ToolPoliciesGroup.tsx](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/gui/src/pages/config/components/ToolPoliciesGroup.tsx)
- [gui/src/pages/config/components/ToolPolicyItem.tsx](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/gui/src/pages/config/components/ToolPolicyItem.tsx)

### 3.1 MCP 与插件 / 扩展

**数据模型**

- MCP 配置以 YAML schema 为源，区分 stdio 与 SSE / HTTP；字段包含 `name`、`serverName`、`faviconUrl`、`connectionTimeout`、`command/args/env/cwd` 或 `url/apiKey/requestOptions`，见 [schemas/mcp/index.ts L4-L41](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/packages/config-yaml/src/schemas/mcp/index.ts#L4-L41)。
- 另定义 Claude Desktop / Claude Code 风格 JSON schema，并提供双向转换。转换时会保留 `warnings`，例如 JSON `envFile`、YAML `cwd` 或不支持的 request option 会被忽略并提示，见 [convertJson.ts L49-L200](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/packages/config-yaml/src/schemas/mcp/convertJson.ts#L49-L200)。
- `MCPConnection` 持有 `status`、`errors[]`、`infos[]`、`prompts`、`tools`、`resources`、`resourceTemplates`、`isProtectedResource`；状态包含 `not-connected / connecting / connected / error / disabled`，见 [MCPConnection.ts L63-L120](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/context/mcp/MCPConnection.ts#L63-L120)。

**接口与状态流**

- 连接默认 20 秒超时；对同一连接已有 in-flight promise 时等待同一 promise，避免重复连接；刷新前 abort 旧连接并清空 capabilities，见 [MCPConnection.ts L122-L206](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/context/mcp/MCPConnection.ts#L122-L206)。
- 按 server capability 分别加载 resources / templates / tools / prompts。单项读取失败只追加到 `errors`，其余能力继续；最终失败时包含 stdio 的 stdout/stderr 片段，见 [MCPConnection.ts L289-L410](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/context/mcp/MCPConnection.ts#L289-L410)、[L607-L612](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/context/mcp/MCPConnection.ts#L607-L612)。
- `MCPManagerSingleton` 以 id 管理连接；配置变化或 `setEnabled` 时关闭旧连接并刷新。连接比对比较 transport、command/args/env 或 url，单纯改名不会重启连接，见 [MCPManagerSingleton.ts L23-L175](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/context/mcp/MCPManagerSingleton.ts#L23-L175)。

**前端组件与 IA**

- CLI 的 `MCPSelector` 用状态图标展示每个 server：`connected` 无警告为绿色，有 warning 标成 `connected (with warnings)`，`connecting` 黄色，`error` 红色；显示工具和 prompt 数量，提供单 server Restart / Stop、Restart all / Stop all，以及错误、warning、prompt 和 tool 列表，见 [MCPSelector.tsx L16-L207](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/ui/MCPSelector.tsx#L16-L207)。
- IDE GUI 更偏配置和工具策略：工具按 group 折叠，组级开关 + 每工具 `Automatic / Ask First / Excluded` 下拉，展开后显示参数 schema；重复工具名会给出冲突提示，见 [ToolPoliciesGroup.tsx L22-L118](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/gui/src/pages/config/components/ToolPoliciesGroup.tsx#L22-L118)、[ToolPolicyItem.tsx L29-L197](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/gui/src/pages/config/components/ToolPolicyItem.tsx#L29-L197)。

### 3.2 工作流、自动化与人工审批

- 在本次查看的 `core/`、`packages/config-yaml/`、`gui/` 和 `extensions/vscode/` 路径中，未发现通用持久工作流 / DAG / 重试调度器；Continue 的 OSS 客户端重点是配置、上下文、工具权限与会话，Hub 中的 Assistants / Workflows 更偏服务端配置编排，不能直接对应 `workflows.py`。
- 人工边界主要是工具权限：CLI 的 `ToolPermissionRequest` 展示工具名、首个参数摘要和 `y/n`；一旦响应就设置 `responded` 并隐藏控件，防止重复回答，见 [ToolPermissionRequest.tsx L11-L82](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/ui/components/ToolPermissionRequest.tsx#L11-L82)。
- 工具策略支持按组启停、每工具 `Automatic / Ask First / Excluded`，并会因当前 mode 或 group 关闭而整体禁用，见 [ToolPolicyItem.tsx L55-L70](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/gui/src/pages/config/components/ToolPolicyItem.tsx#L55-L70)。

### 3.3 Needs You / Inbox / 通知

- 在本次查看路径中未发现统一 Inbox、未读分组或任务级通知中心；仅找到 CLI 的 `UpdateNotification`、工具权限请求和配置层 warning。Continue 把“待处理”主要留在当前会话的工具权限流里。
- 这里可以借鉴的是：警告和错误要随 server 状态一起显示；同一请求响应后立刻锁定，避免重复操作。

### 3.4 可借鉴、不适用与 Agent Office 映射

| 可借鉴 | 不适用 / 注意 | 映射到 Agent Office |
|---|---|---|
| MCP 配置 schema 与兼容转换时返回明确 warnings | Continue 以 YAML/JSON 文件为第一入口，不提供完整本地 MCP 管理器 | `extensions.py` 已做注册表校验；可在 `EcosystemPanel.tsx` 的编辑/导入路径展示 field warning |
| 单连接 in-flight promise 去重与 `disabled` 状态 | 内存连接管理器不如 `mcp_runtime.py` 的跨进程 PID / stopProof 严格 | 给 `mcp_runtime.py` 外层 UI 增加“同一操作仅允许一个 in-flight”保护 |
| 每工具 `Automatic / Ask First / Excluded` | Agent Office 目前是 Gate 决议，不是工具策略编辑器；不要把权限编辑器塞进 v1.87 首屏 | 可作为 v1.88 的 MCP 工具授权面板，v1.87 先显示 manifest/tool 元信息与只读权限 |
| 警告不要静默丢弃 | 没有工作流引擎，不能作为 v1.87 调度参考 | `workflows.py` 的 skipReason / partialFailure / recoveryCount 应在 UI 显式展示 |

---

## 4. Goose

仓库链接：[block/goose](https://github.com/block/goose/tree/d7dcf763dfddd8e2fe123320fcee593c555406e6)

查看目录与文件：

- [crates/goose/src/config/extensions.rs](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/config/extensions.rs)
- [crates/goose/src/plugins/discovery.rs](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/plugins/discovery.rs)
- [crates/goose/src/plugins/formats/open_plugins.rs](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/plugins/formats/open_plugins.rs)
- [crates/goose/src/agents/extension_manager/mod.rs](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/agents/extension_manager/mod.rs)
- [crates/goose/src/scheduler/full.rs](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/scheduler/full.rs)
- [crates/goose/src/agents/state_machine/tool_approval.rs](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/agents/state_machine/tool_approval.rs)
- [ui/desktop/src/components/settings/extensions/modal/ExtensionConnectionTest.tsx](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/settings/extensions/modal/ExtensionConnectionTest.tsx)
- [ui/desktop/src/components/GroupedExtensionLoadingToast.tsx](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/GroupedExtensionLoadingToast.tsx)
- [ui/desktop/src/components/ToolApprovalButtons.tsx](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/ToolApprovalButtons.tsx)
- [ui/desktop/src/components/schedule/SchedulesView.tsx](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/schedule/SchedulesView.tsx)
- [ui/desktop/src/components/schedule/ScheduleDetailView.tsx](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/schedule/ScheduleDetailView.tsx)

### 4.1 MCP 与插件 / 扩展

**数据模型**

- 扩展配置支持 `Platform`、`Builtin`、`External`（stdio / streamable HTTP）等形态，持久层 `extensions` map 中每条有 `enabled` 与配置，见 [config/extensions.rs L15-L20](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/config/extensions.rs#L15-L20)、[L263-L331](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/config/extensions.rs#L263-L331)。
- Open Plugins adapter 识别 `.goose-plugin/plugin.json`、`.plugin/plugin.json`、`plugin.json`，以及 `hooks/hooks.json`、`commands`、`agents`、`.mcp.json` 组件标记；manifest 结构支持 `name / version / skills / mcpServers`，见 [open_plugins.rs L14-L33](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/plugins/formats/open_plugins.rs#L14-L33)、[L155-L190](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/plugins/formats/open_plugins.rs#L155-L190)。
- Plugin discovery 同时扫描用户级安装目录与项目级 `.agents/plugins`，再按配置 `plugins[path].enabled` 和 `settings.json` 的 `enabledPlugins / disabledPlugins` 过滤；项目 scope 优先于用户 scope，见 [plugins/discovery.rs L52-L102](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/plugins/discovery.rs#L52-L102)、[L113-L185](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/plugins/discovery.rs#L113-L185)。

**接口与状态流**

- 安装 Open Plugins 时先校验 name、skill 目录、MCP manifest / config，复制到临时 staging，写入来源和 auto-update 元数据，再原子 rename 到安装目录；不会先写正式路径，见 [open_plugins.rs L68-L128](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/plugins/formats/open_plugins.rs#L68-L128)。
- `ExtensionManager` 把扩展分为 session 选择与 runtime lease。`enable` 先启动扩展且成功后才写入 session selection；`disable` 从 session selection 移除，真正的进程停止发生在 lease 全部释放后，见 [extension_manager/mod.rs L249-L382](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/agents/extension_manager/mod.rs#L249-L382)。
- 与 Agent Office `extensions.py` 的 global/workspace 覆盖不同，Goose 的优先级由 `project -> user` 与 settings scope 决定；它没有“同名覆盖”字段，而是按插件根路径和名称去重。

**前端组件与 IA**

- 扩展编辑弹窗提供 Test connection：`Testing connection...` 时禁用按钮，结果区分 `Connection successful (MCP 版本)`、`Sign-in required`、`Connection failed`；失败可复制原始错误，见 [ExtensionConnectionTest.tsx L25-L82](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/settings/extensions/modal/ExtensionConnectionTest.tsx#L25-L82)。
- 批量加载扩展时只保留一个 `toastId = "extension-loading"`，初始显示 `Loading N extensions...`，完成后变 `Successfully loaded N` 或 `Loaded X/N`；展开后逐项显示 loading/success/error，并提供 `Ask goose` 修复提示与 `Copy error`，见 [GroupedExtensionLoadingToast.tsx L63-L225](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/GroupedExtensionLoadingToast.tsx#L63-L225)。

### 4.2 工作流、自动化与人工审批

**数据模型与状态流**

- Scheduler 基于 `tokio_cron_scheduler` 执行 Recipe。创建/更新 schedule 前会校验 Recipe 内容，并把 Recipe 复制到 `scheduled_recipes`，避免源文件之后被替换；运行期间 `currently_running` 阻止再次触发、暂停和更新，但允许 Inspect / Kill。支持 Run now、Pause/Unpause、Kill、Inspect 与 Recent Sessions，见 [scheduler/full.rs L101-L250](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/scheduler/full.rs#L101-L250)、[L257-L390](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/scheduler/full.rs#L257-L390)、[L636-L826](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/scheduler/full.rs#L636-L826)。
- 启动时把遗留的 `currently_running` 清零并重新注册 cron task，属于“上一进程状态恢复”，不是 Agent Office 的 step checkpoint 恢复。Recipe manifest 只是本地 Recipe 文件清单，解析 sub_recipe 相对路径，见 [recipe/manifest.rs L11-L87](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/recipe/manifest.rs#L11-L87)。
- 工具审批 `GooseToolApproval` 先经过 permission inspector；不需要审批的直接 Allow，需要审批的返回 Ask，携带 prompt 和安全 finding 元数据，用户决定一次或持久写入 PermissionManager，见 [tool_approval.rs L44-L200](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/agents/state_machine/tool_approval.rs#L44-L200)。

**UI**

- Schedules 列表展示 running / paused、可读 cron、上次运行时间，提供 Pause / Unpause / Inspect / Kill；详情页单独展示 recipe source、current session、process started、Run Schedule Now、Inspect、Kill 和 recent sessions，运行中禁用修改/再次触发，见 [SchedulesView.tsx L97-L200](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/schedule/SchedulesView.tsx#L97-L200)、[ScheduleDetailView.tsx L282-L445](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/schedule/ScheduleDetailView.tsx#L282-L445)。
- 工具审批按钮为 `Allow Once / Always Allow / Deny`；选择后立即进入 `Allowed once / Always allowed / Denied` 状态；过期请求显示 `This approval request is no longer active.`，组件级 `globalApprovalState` 防止重复点击，见 [ToolApprovalButtons.tsx L46-L151](https://github.com/block/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/ToolApprovalButtons.tsx#L46-L151)。

### 4.3 Needs You / Inbox / 通知

- 在本次查看路径中未发现持久 Inbox 或未读列表。Goose 把“需要用户”分散在工具审批卡、Recipe 参数请求、连接测试和 Schedules 详情中。
- 最值得借鉴的是“分组加载 Toast”：批量操作聚合为一个可展开通知，失败项保留错误和恢复动作，成功项自动收起；这比每条扩展各弹一个 Toast 更安静。

### 4.4 可借鉴、不适用与 Agent Office 映射

| 可借鉴 | 不适用 / 注意 | 映射到 Agent Office |
|---|---|---|
| 扩展先 staging 再原子安装；enable 成功后才改变选择；disable 等 lease 释放后停进程 | Goose 是 Rust 单机桌面应用，session lease 模型比 Agent Office 更细；v1.87 不必引入 lease 系统 | `plugins.py` 已采用 staging + atomic rename；`mcp_runtime.py` 已有 stopProof，可在 bridge 路由中保持“先确认停，再改动配置” |
| 连接测试的完整按钮四态与可复制错误 | 连接测试只验证 connect / list capabilities，不等于完整业务健康 | `EcosystemPanel.tsx` 的 MCP card 可增加 `Test connection` 或 stdio `Start / Stop` + logs |
| 批量加载聚合 Toast 和单 toastId 更新 | Toast 只适合短期结果，不应代替可回看的运行记录 | `notifications.ts` 做全局通知去重；Ecosystem / Workflows 内保留独立操作反馈 |
| Schedules 详情页有 Run now、Pause、Kill、Inspect、Recent Sessions | Recipe 是 prompt 级长任务，不等于 Agent Office 的 step DAG | `WorkflowsPanel.tsx` 的运行详情、取消与历史列表可直接参考其动作层级 |
| 审批按钮的一次性 / 永久允许与失活提示 | Goose 的 Always Allow 持久化到 PermissionManager，Agent Office 当前 Gate 语义不同 | `NeedsYouInbox.tsx` 的 Gate 卡片可增加“仅本次 / 本会话”范围与更清晰的提交后状态 |

---

## 5. n8n

仓库链接：[n8n-io/n8n](https://github.com/n8n-io/n8n/tree/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a)

查看目录与文件：

- [packages/cli/src/modules/community-packages/community-packages.service.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/community-packages/community-packages.service.ts)
- [packages/cli/src/modules/community-packages/installed-packages.entity.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/community-packages/installed-packages.entity.ts)
- [packages/@n8n/instance-ai/src/mcp/mcp-client-manager.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/@n8n/instance-ai/src/mcp/mcp-client-manager.ts)
- [packages/@n8n/ai-utilities/src/agent-config/mcp-tool-permissions.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/@n8n/ai-utilities/src/agent-config/mcp-tool-permissions.ts)
- [packages/@n8n/db/src/entities/workflow-entity.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/@n8n/db/src/entities/workflow-entity.ts)
- [packages/@n8n/db/src/entities/execution-entity.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/@n8n/db/src/entities/execution-entity.ts)
- [packages/core/src/execution-engine/workflow-execute.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/core/src/execution-engine/workflow-execute.ts)
- [packages/nodes-base/nodes/Wait/Wait.node.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/nodes-base/nodes/Wait/Wait.node.ts)
- [packages/cli/src/modules/inbox/inbox.service.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/inbox/inbox.service.ts)
- [packages/cli/src/modules/inbox/inbox-source.registry.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/inbox/inbox-source.registry.ts)
- [packages/frontend/editor-ui/src/features/ai/shared/components/ToolApprovalCard.vue](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/features/ai/shared/components/ToolApprovalCard.vue)
- [packages/frontend/@n8n/design-system/src/components/N8nApprovalCard/ApprovalCard.vue](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/@n8n/design-system/src/components/N8nApprovalCard/ApprovalCard.vue)
- [packages/frontend/editor-ui/src/features/execution/executions/views/ExecutionsView.vue](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/features/execution/executions/views/ExecutionsView.vue)
- [packages/frontend/editor-ui/src/features/execution/executions/components/global/GlobalExecutionsListItem.vue](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/features/execution/executions/components/global/GlobalExecutionsListItem.vue)
- [packages/frontend/@n8n/stores/src/notifications.store.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/@n8n/stores/src/notifications.store.ts)
- [packages/frontend/editor-ui/src/app/composables/useBrowserNotifications.ts](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/app/composables/useBrowserNotifications.ts)

### 5.1 MCP 与插件 / 扩展

**数据模型与接口**

- 社区节点以 npm 包为单位：`InstalledPackages` 保存 `packageName / installedVersion / authorName / authorEmail`，`InstalledNodes` 保存 node `name / type / latestVersion`，见 [installed-packages.entity.ts L7-L23](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/community-packages/installed-packages.entity.ts#L7-L23)、[installed-nodes.entity.ts L6-L18](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/community-packages/installed-nodes.entity.ts#L6-L18)。
- 安装 / 更新 / 卸载共享一个进程内 `packageMutex`；先做 registry checksum / verification，失败时恢复旧目录和 `package.json` 依赖并重新加载旧版本；`withLoadStatus` 依据 `installedNodes` 是否在已知 node types 中计算 `failedLoading`，见 [community-packages.service.ts L87-L158](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/community-packages/community-packages.service.ts#L87-L158)、[L224-L240](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/community-packages/community-packages.service.ts#L224-L240)、[L551-L664](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/community-packages/community-packages.service.ts#L551-L664)。
- MCP 不是 Marketplace 条目，而是 Agent / Instance AI 的外部工具连接。`McpClientManager` 按配置哈希缓存工具清单和 in-flight promise，校验 HTTP(s) 与 SSRF；单个 server 连接失败会记录到 `connectionFailures` 并跳过其工具，剩余 server 继续，失败通过 `onConnectionFailed` 与 log 展示，不会打断整次运行，见 [mcp-client-manager.ts L185-L245](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/@n8n/instance-ai/src/mcp/mcp-client-manager.ts#L185-L245)、[L301-L356](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/@n8n/instance-ai/src/mcp/mcp-client-manager.ts#L301-L356)。
- MCP 工具权限先按 annotation（`readOnlyHint / destructiveHint`）分类，再按名称中的 read/write 动词兜底；支持每工具覆盖、`always_allow / require_approval / blocked` 与多策略取更严格值。没有 annotation 且只有非读写动词的工具默认按 write 处理，见 [mcp-tool-permissions.ts L65-L147](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/@n8n/ai-utilities/src/agent-config/mcp-tool-permissions.ts#L65-L147)。

### 5.2 工作流、自动化与失败重试

**数据模型**

- `WorkflowEntity` 持有 `nodes`、`connections`、`settings`、`staticData`、`pinData`、版本指针 `activeVersionId`、`versionCounter`、`triggerCount`、`testRuns` 等，见 [workflow-entity.ts L25-L138](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/@n8n/db/src/entities/workflow-entity.ts#L25-L138)。
- `ExecutionEntity` 持有 `status`、`retryOf`、`retrySuccessId`、`waitTill`、`resumeAttempts`、`deduplicationKey`、`workflowVersionId`、`startedById` 等；`deduplicationKey` 有唯一索引，用于 at-least-once 调度下去重，见 [execution-entity.ts L26-L155](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/@n8n/db/src/entities/execution-entity.ts#L26-L155)。

**执行与重试**

- 节点级重试预算由 `getRetryParams` 读取 `retryOnFail / maxTries / waitBetweenTries`，限制在 `[2,5]` 与 `[0,5000ms]`；取消后不再重试。`continueOnFail` / `continueErrorOutput` 会把错误转成继续输出，并且若 AI tool 未显式停止则默认继续，见 [workflow-execute.ts L1918-L1945](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/core/src/execution-engine/workflow-execute.ts#L1918-L1945)、[L2392-L2475](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/core/src/execution-engine/workflow-execute.ts#L2392-L2475)。
- 执行可持久化到 `waiting`，`resume` 时读取 checkpoint；引擎在 node stack 为空时把已满足输入的 waiting node 提升回执行栈，见 [workflow-execute.ts L1572-L1620](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/core/src/execution-engine/workflow-execute.ts#L1572-L1620)、[L1951-L2103](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/core/src/execution-engine/workflow-execute.ts#L1951-L2103)。
- 人工等待采用节点语义：`Wait` 支持 `timeInterval / specificTime / webhook / form`，Webhook / Form 可设置超时、认证、webhook suffix、form fields；等待时把 `resumeUrl` / `resumeFormUrl` 写入 execution metadata，并给出 waiting tooltip，见 [Wait.node.ts L316-L503](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/nodes-base/nodes/Wait/Wait.node.ts#L316-L503)、[L509-L637](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/nodes-base/nodes/Wait/Wait.node.ts#L509-L637)。
- `Wait` 的节点提示明确建议审批流优先使用 Slack / Email 的 `sendAndWait`，而不是把裸 Webhook URL 当审批入口，见 [Wait.node.ts L316-L323](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/nodes-base/nodes/Wait/Wait.node.ts#L316-L323)。这说明“等待结果”与“提供可靠审批入口”应拆开设计。

### 5.3 Needs You / Inbox / 通知

**Inbox 数据模型与聚合**

- `InboxItem` 由 `workflow_review / self_healing_result / promotion_review` 三类来源组成；状态是 `open | closed`，分类是 `waiting | authored`；来源状态含 `partial / failedSources / disabledSources`，见 [api-types/src/inbox.ts L7-L72](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/@n8n/api-types/src/inbox.ts#L7-L72)。
- `InboxSourceRegistry` 并行检查 `isEnabled`，把来源分为 `available / failedSources / disabledSources`；单个来源检查异常不影响其它来源，见 [inbox-source.registry.ts L28-L84](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/inbox/inbox-source.registry.ts#L28-L84)。
- `InboxService.list` 用 `Promise.allSettled` 并发拉各来源，合并后按 `updatedAt desc`、固定 sourceOrder 稳定排序；分页 cursor 绑定 state、category、source 列表和最后一条 `(updatedAt, type, id)`，避免跨源分页重复或遗漏。只要有来源失败，响应带 `partial: true` 和 `failedSources`；`getSummary` 在 partial 时把 `counts` 置为 `null`，不返回假装完整的数字，见 [inbox.service.ts L63-L160](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/inbox/inbox.service.ts#L63-L160)、[L171-L235](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/cli/src/modules/inbox/inbox.service.ts#L171-L235)。
- 本次查看的 `packages/frontend/` 路径只看到 Inbox 路由常量与图标，未看到完整 Inbox 页面组件；后端契约已经足够说明其 IA。

**审批卡与通知**

- `N8nApprovalCard` 支持 `allow once / always allow / deny`、折叠参数 JSON、自动聚焦、方向键与数字键选择；已决定后切换为只读 `allowed / denied` 状态，不再显示按钮，见 [ApprovalCard.vue L11-L75](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/@n8n/design-system/src/components/N8nApprovalCard/ApprovalCard.vue#L11-L75)、[L104-L202](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/@n8n/design-system/src/components/N8nApprovalCard/ApprovalCard.vue#L104-L202)。
- `ToolApprovalCard` 将工具名称、Agent 名称、任务标题、参数和浏览器域名/保存登录信息组合成情境化文案；`always-allow` 明确是 `scope: "session"` 而不是永久策略，见 [ToolApprovalCard.vue L36-L143](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/features/ai/shared/components/ToolApprovalCard.vue#L36-L143)。
- 全局 Toast 层可用 `areNotificationsSuppressed` 和 `allowErrorNotificationsWhenSuppressed` 临时抑制非关键通知，同时保留错误，见 [notifications.store.ts L12-L35](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/@n8n/stores/src/notifications.store.ts#L12-L35)。
- 浏览器通知权限有自己的冷却策略：用户 dismiss 后默认冷却 7 天、最多提示 3 次，权限被拒绝后不反复请求；`showNotification` 仅在 permission `granted` 时创建对象，见 [useBrowserNotifications.ts L57-L145](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/app/composables/useBrowserNotifications.ts#L57-L145)。

### 5.4 工作流 UI 与信息架构

- 执行列表页支持 workflow / status / project 过滤、耗时和触发信息、空态、加载态、错误 toast；列表项区分 `warning / waiting / running / new` 状态，并为等待执行显示超时时间，见 [ExecutionsView.vue L17-L184](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/features/execution/executions/views/ExecutionsView.vue#L17-L184)、[GlobalExecutionsListItem.vue L150-L356](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/features/execution/executions/components/global/GlobalExecutionsListItem.vue#L150-L356)。
- 失败执行有 `retrySaved`、`retryOriginal` 两种语义：按当前保存版本重跑，或按失败时原版本重跑；它使用 `retryOf / retrySuccessId` 串起重试链，而不是覆盖原记录，见 [GlobalExecutionsListItem.vue L35-L42](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/features/execution/executions/components/global/GlobalExecutionsListItem.vue#L35-L42)、[L121-L131](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/features/execution/executions/components/global/GlobalExecutionsListItem.vue#L121-L131)。
- MCP 工具设置页在连接不是 `connected` 时禁用权限编辑，并给出 service connection 状态；MCP 审批设置支持 `global` 与 `selected` 工具清单，选中模式可刷新工具列表并处理加载错误，见 [McpToolSettingsContent.vue L38-L137](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/features/shared/toolsConnection/McpToolSettingsContent.vue#L38-L137)、[AgentToolConfigMcpApprovalSetting.vue L48-L183](https://github.com/n8n-io/n8n/blob/4fb2ef3f7b5485b3d5f9dff0ba417d54358d067a/packages/frontend/editor-ui/src/features/agents/components/AgentToolConfigMcpApprovalSetting.vue#L48-L183)。

### 5.5 可借鉴、不适用与 Agent Office 映射

| 可借鉴 | 不适用 / 注意 | 映射到 Agent Office |
|---|---|---|
| MCP 单源失败不阻断其它源；缓存、in-flight promise 去重、SSRF 与工具权限分级 | n8n 是分布式服务与 TypeScript 执行引擎，不能直接搬其队列与数据库模型 | `mcp_runtime.py` 的 `reconcile/list_status` 已有多实例容错；可补按配置哈希缓存与“失败项保留”UI |
| 社区包安装/升级失败回滚、`failedLoading` 状态可见 | n8n 运行 npm 代码，Agent Office 当前不应执行插件代码 | `plugins.py` 安装安全校验可复用；v1.87 仅做 manifest 托管与启停展示，不引入执行器 |
| 节点级重试、受控 backoff、保留 `retryOf` 链与 waiting checkpoint | n8n 允许任意节点图与循环，Agent Office 明确禁止循环 | `workflows.py` 已有 `maxRetries`、`onFailure`、`attempts`；v1.87 补 run 级显式重试和运行详情，不做任意图 |
| 审批卡一次性 / 会话级允许、参数折叠、键盘快捷、终态只读 | n8n `ToolApprovalCard` 的 browser 语境不适用 | `NeedsYouInbox` 和 `WorkflowsPanel` 的 ask 组件可复用统一审批卡规范 |
| Inbox `partial` 状态、稳定 cursor、跨源排序和失败提示 | n8n Inbox 在服务端由数据库分源实现；Agent Office 可先在客户端做轻量聚合 | `web/src/components/needsyou/attention.ts` 可扩展源模型；`App.tsx` / `notifications.ts` 消费统一快照 |
| 执行列表按状态筛选、等待超时提示、失败重试原始/当前版本 | n8n 的“保存版本”与“执行快照”双轨比 Agent Office 复杂 | `workflows.py` 运行已有 steps 快照；v1.87 可先提供按原运行快照重试，避免误用修改后的定义 |

---

## 6. Dify

仓库链接：[langgenius/dify](https://github.com/langgenius/dify/tree/59de75c46f122b7939644932ebed538227f1f58b)

查看目录与文件：

- [api/core/plugin/entities/plugin.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/plugin/entities/plugin.py)
- [api/core/plugin/entities/marketplace.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/plugin/entities/marketplace.py)
- [api/core/plugin/impl/base.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/plugin/impl/base.py)
- [api/core/plugin/impl/plugin.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/plugin/impl/plugin.py)
- [api/services/plugin/plugin_permission_service.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/plugin/plugin_permission_service.py)
- [web/app/components/plugins/install-plugin/install-from-marketplace/steps/install.tsx](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/plugins/install-plugin/install-from-marketplace/steps/install.tsx)
- [web/app/components/plugins/install-plugin/base/check-task-status.ts](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/plugins/install-plugin/base/check-task-status.ts)
- [api/core/workflow/nodes/human_input_v2/entities.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/workflow/nodes/human_input_v2/entities.py)
- [api/core/workflow/nodes/human_input_v2/node.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/workflow/nodes/human_input_v2/node.py)
- [api/services/human_input_v2/runtime.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/human_input_v2/runtime.py)
- [api/services/human_input_v2/submission_service.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/human_input_v2/submission_service.py)
- [api/services/human_input_v2/delivery_service.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/human_input_v2/delivery_service.py)
- [api/domain/workflow/retry_history.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/domain/workflow/retry_history.py)
- [api/services/notification_service.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/notification_service.py)
- [web/app/components/base/chat/chat/answer/human-input-content/human-input-form.tsx](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/base/chat/chat/answer/human-input-content/human-input-form.tsx)

### 6.1 插件 / 扩展

**声明模型**

- `PluginDeclaration` 包含 `name`、`author`、`version`、`label`、`description`、`icon`、`resource`、`plugins`、`tags`、`repo`、`verified`、`meta.minimum_dify_version` 与各类 provider。`resource.permission` 覆盖 `tool / model / node / endpoint / storage`，并限制 storage 大小，见 [entities/plugin.py L26-L160](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/plugin/entities/plugin.py#L26-L160)。
- 类别由 provider 自动推导为 `tool / model / extension / agent-strategy / datasource / trigger`；安装记录保存 `tenant_id`、`source`、`plugin_unique_identifier`、`checksum`、`declaration`、runtime 与 active endpoints，见 [entities/plugin.py L61-L167](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/plugin/entities/plugin.py#L61-L167)。
- Marketplace 声明包含 `org / name / plugin_id`、i18n label/brief、resource、latest version / package、active/deleted 状态、deprecation 原因和替代插件，见 [marketplace.py L12-L66](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/plugin/entities/marketplace.py#L12-L66)。

**接口与状态流**

- API 侧把插件管理委托给独立 Plugin Daemon。`BasePluginClient` 使用 `PLUGIN_DAEMON_URL`、`X-Api-Key`、dispatch identity、traceparent 和统一错误转换；daemon 请求带默认超时与 path traversal 防护，见 [impl/base.py L53-L80](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/plugin/impl/base.py#L53-L80)、[L146-L221](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/plugin/impl/base.py#L146-L221)。
- `PluginInstaller` 通过 daemon 执行列表、按标识安装、上传 package/bundle、升级、卸载、查询 manifest、查安装任务、删除任务项与缺失依赖；安装接口返回 task，而不是阻塞到完成，见 [impl/plugin.py L115-L323](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/plugin/impl/plugin.py#L115-L323)。
- Workspace 级安装策略由 `TenantPluginInstallPermission` 控制：`EVERYONE` 或仅 admin/owner；这是“谁能安装”的独立权限层，不是 UI 按钮的本地状态，见 [plugin_permission_service.py L7-L40](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/plugin/plugin_permission_service.py#L7-L40)。

**前端组件与 IA**

- 安装弹窗用显式步骤机：`readyToInstall -> check installed -> installed/failed`；组件卸载时清理 `isInstalling`，成功后刷新插件列表，失败保留错误并进入可关闭的失败态，见 [install-from-marketplace/index.tsx L69-L175](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/plugins/install-plugin/install-from-marketplace/index.tsx#L69-L175)。
- 点击安装后先做版本兼容检查（`minimum_dify_version`）和安装数量限制；`isInstalling` 时按钮禁用、显示 spinner 和 `Installing`，并在开始前调用 `onStartToInstall`，让动画/任务栏立即反馈，见 [steps/install.tsx L84-L145](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/plugins/install-plugin/install-from-marketplace/steps/install.tsx#L84-L145)、[L147-L216](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/plugins/install-plugin/install-from-marketplace/steps/install.tsx#L147-L216)。
- 异步任务默认每 10 秒轮询，遇到 `pending/running` 继续、`failed` 返回 item.message、找不到插件返回 `Plugin package not found`；UI 不会把 task 已创建误报成安装成功，见 [check-task-status.ts L5-L52](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/plugins/install-plugin/base/check-task-status.ts#L5-L52)。

### 6.2 工作流、失败重试与人工节点

**数据模型**

- Workflow 图以 `nodes` 与 `edges` 保存，节点 `data` 已经是类型化的 `BaseNodeData`；触发节点包括 schedule 与 webhook，见 [graph_config.py L1-L46](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/workflow/graph_config.py#L1-L46)、[trigger_schedule_node.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/workflow/nodes/trigger_schedule/trigger_schedule_node.py)、[trigger_webhook/node.py](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/workflow/nodes/trigger_webhook/node.py)。
- Dify 在 `process_data["__dify_retry_history"]` 下持久化每次失败尝试：`retry_index`、输入、process_data、输出、error、elapsed_time、execution_metadata、created_at、finished_at；读取时容忍损坏条目，不让一条坏历史阻断节点执行，见 [retry_history.py L9-L110](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/domain/workflow/retry_history.py#L9-L110)。实际图调度器在 `graphon` 依赖中，本次未查看该依赖的执行器。
- Human Input v2 节点数据含 `recipients_spec`、`message_template`、`debug_mode`、`form_content`、`inputs`、`user_actions`、`timeout / timeout_unit`，见 [human_input_v2/entities.py L20-L134](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/workflow/nodes/human_input_v2/entities.py#L20-L134)。

**状态流**

- `HumanInputNode` 只消费持久化 form 结果：无 form 时返回 `PauseRequestedEvent(HitlRequired)` 让图暂停；已有 form 时按 status 选择 `submitted / timeout / expired` 分支，只有完成事件才触发后继边，见 [human_input_v2/node.py L73-L165](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/core/workflow/nodes/human_input_v2/node.py#L73-L165)。
- Runtime 第一次初始化时发送通知并记录每个 recipient 的 delivery / attempt；只有至少一次发送成功，或存在 Current Initiator 的 stream token，才允许暂停；若全部失败则节点失败而不是假暂停，见 [human_input_v2/runtime.py L37-L89](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/human_input_v2/runtime.py#L37-L89)、[delivery_service.py L142-L260](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/human_input_v2/delivery_service.py#L142-L260)。
- 提交服务在 run/form 锁下校验“运行仍在 pause、存在 active checkpoint、recipient 仍被授权、提交字段/action 合法、未被重复提交或过期”，然后在同一写事务里接受首次成功提交并另行 enqueue resume；已有相同 IM 重试只更新卡片/幂等恢复，不再重复执行，见 [submission_service.py L445-L544](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/human_input_v2/submission_service.py#L445-L544)、[L843-L869](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/human_input_v2/submission_service.py#L843-L869)。
- 错误码区分 `already_submitted / expired / workflow_not_active`；未知 token、他人 token、已终止 form 都会拒绝，且不会输出 form id。见 [submission_service.py L74-L90](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/human_input_v2/submission_service.py#L74-L90)、[L872-L877](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/human_input_v2/submission_service.py#L872-L877)。

### 6.3 Needs You / Inbox / 通知

- Console notification 是账号级持久通知，`get_active` 返回当前账号可见批次的本地化内容，只有调用 dismiss 才标记已读；`NotificationGateway` 是独立端口，便于按租户/账号实现。见 [notification_service.py L24-L55](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/services/notification_service.py#L24-L55)、[controllers/console/notification.py L45-L82](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/api/controllers/console/notification.py#L45-L82)。
- 任务级人工输入使用 outbound email / IM 渠道与 delivery/attempt 记录，不是单一浏览器未读列表；UI 的 `InSiteMessageNotification` 只取当前通知批次第一条，具有动作解析、隐藏页面路由和 dismiss mutation，见 [in-site-message/notification.tsx L37-L119](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/app/in-site-message/notification.tsx#L37-L119)。

### 6.4 前端组件与 IA

- Plugin Marketplace 有独立首页、搜索、标签、分类、排序、卡片、详情弹窗和安装入口；安装弹窗支持 marketplace、GitHub、bundle、本地 package 以及安装任务面板，见 [web/app/components/plugins](https://github.com/langgenius/dify/tree/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/plugins)。
- Human Input 表单有 `isSubmitting` 状态、错误 `role="alert"`、动作按钮 disabled、字段校验；过期提示单独显示剩余时间或已过期图标，见 [human-input-form.tsx L20-L93](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/base/chat/chat/answer/human-input-content/human-input-form.tsx#L20-L93)、[expiration-time.tsx L11-L39](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/base/chat/chat/answer/human-input-content/expiration-time.tsx#L11-L39)。
- Workflow logs 列表显示状态、运行时长、tokens、触发来源和详情入口，并区分空态与 loading placeholder，见 [workflow-log/list.tsx L54-L183](https://github.com/langgenius/dify/blob/59de75c46f122b7939644932ebed538227f1f58b/web/app/components/app/workflow-log/list.tsx#L54-L183)。

### 6.5 可借鉴、不适用与 Agent Office 映射

| 可借鉴 | 不适用 / 注意 | 映射到 Agent Office |
|---|---|---|
| 插件声明分开表达 identity、version compatibility、permissions、resource、provided capabilities | Dify 通过独立 Plugin Daemon 运行插件；Agent Office 当前 `plugins.py` 明确不执行代码，不能伪装成已执行 | `plugins.py` 的 `manifest` 可原样映射到 `EcosystemPanel` 的 Local Plugins 卡片；v1.87 不新增插件运行进程 |
| 安装任务异步化、10s 轮询、任务态而不是 HTTP 成功即完成 | 10 秒轮询对单机本地路径安装偏慢，可缩短并复用 `busy` 状态 | `EcosystemPanel.tsx` 已有 `busy` 字典，可新增 `plugin:<id>`、`mcp:<id>:health` 状态 |
| 暂停前先证明至少一个渠道送达；首次成功提交 + resume 解耦 | Dify 的 IM/邮件投递体系超出 v1.87 范围 | `workflows.py` 当前 ask 已持久化；`NeedsYouInbox` / `WorkflowsPanel` 可补“等待中 / 已提交 / 已过期”状态与防重复提交 |
| 失败尝试历史完整保存，不依赖当前 attempt 快照 | 图执行器在外部 `graphon`，不能声称已核对调度器 | `workflows.py` 的 `stepStates[*].attempts` 可扩展为有界 `attemptHistory`，或 v1.87 先只展示 attempts/error/output |
| 持久通知有 dismiss 与 should_show | Dify 的通知偏产品公告，不是任务 Inbox | `notifications.ts` 已有 seen keys；Inbox 与系统通知分开处理 |

---

## 7. OpenHands

仓库链接：[All-Hands-AI/OpenHands](https://github.com/All-Hands-AI/OpenHands/tree/4e5ed2c921d359e05252a5673d521d269f55142a)

查看目录与文件：

- [src/types/mcp-server.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/types/mcp-server.ts)
- [src/types/mcp-health.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/types/mcp-health.ts)
- [src/api/mcp-service/mcp-service.api.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/mcp-service/mcp-service.api.ts)
- [src/api/mcp-health/mcp-health-store.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/mcp-health/mcp-health-store.ts)
- [src/api/mcp-health/probe-mcp-server-health.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/mcp-health/probe-mcp-server-health.ts)
- [src/components/features/mcp-page/mcp-server-health.tsx](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/mcp-page/mcp-server-health.tsx)
- [src/api/plugins-service.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/plugins-service.ts)
- [src/api/plugins-management-service.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/plugins-management-service.ts)
- [src/api/marketplaces-service.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/marketplaces-service.ts)
- [src/types/automation.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/types/automation.ts)
- [src/api/automation-service/automation-service.api.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/automation-service/automation-service.api.ts)
- [src/components/features/automations/dashboard/automations-dashboard.tsx](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/automations/dashboard/automations-dashboard.tsx)
- [src/components/features/automations/detail/activity-log-section.tsx](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/automations/detail/activity-log-section.tsx)
- [src/components/features/automations/detail/run-logs-modal.tsx](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/automations/detail/run-logs-modal.tsx)
- [src/hooks/use-agent-notification.ts](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/hooks/use-agent-notification.ts)

### 7.1 MCP 与插件 / 扩展

**MCP 数据模型**

- `MCPServerConfig` 包含 `id / type / name / url / headers / timeout / command / args / env / auth / enabled`；`enabled` 缺省即 true，只有显式 false 才禁用，便于向后兼容旧配置，见 [types/mcp-server.ts L11-L29](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/types/mcp-server.ts#L11-L29)。
- Health 是严格 discriminated union：`unchecked / checking(checkId) / healthy(verification, toolCount, checkedAt) / failed(kind, error, checkedAt)`；healthy 还分 `verified` 与 `connectivity-only`，见 [types/mcp-health.ts L3-L27](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/types/mcp-health.ts#L3-L27)。

**探测与状态流**

- `McpService.testServer` 把配置转换为 agent-server / cloud test request，替换脱敏凭据，限制 timeout 最大 120 秒；OAuth 走 job 轮询，最多等待 120 秒，失败区分 authorization / timeout / unknown 等，见 [mcp-service.api.ts L27-L80](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/mcp-service/mcp-service.api.ts#L27-L80)、[L198-L227](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/mcp-service/mcp-service.api.ts#L198-L227)、[L236-L300](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/mcp-service/mcp-service.api.ts#L236-L300)。
- 结果在 display boundary 统一脱敏，并由 catalog credential validation 决定是否把“连接成功但只读探针失败”重分类为 `credentials`，见 [mcp-service.api.ts L83-L137](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/mcp-service/mcp-service.api.ts#L83-L137)。
- Health store 明确**不持久化**：刷新页面回到 unchecked，因为健康结论只和最近一次探测同样新鲜；`beginMcpHealthCheck` 生成递增 `checkId`，`resolveMcpHealthCheck` 只在条目仍是同一 in-flight check 时写入，旧探测不会覆盖新结果，见 [mcp-health-store.ts L7-L60](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/mcp-health/mcp-health-store.ts#L7-L60)。
- 预保存测试结果可以 seed 到新卡片，避免保存后重复探测；若存在同 shape 的多个 server，则跳过 seed，宁可重新 unchecked 也不误写健康，见 [probe-mcp-server-health.ts L114-L135](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/mcp-health/probe-mcp-server-health.ts#L114-L135)。

**插件与 Marketplace**

- `PluginsService` 把动态 Marketplace catalog、本地 Ambient plugin 与插件文件读取分开；catalog 正常响应带来源 `disabled` 标志，发生异常时降级为空列表且 `disabled: false`，不阻断页面；本地插件文件才允许读取内容，cloud 直接抛错，见 [plugins-service.ts L21-L166](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/plugins-service.ts#L21-L166)。
- `PluginsManagementService` 独立负责 list/install/enable/disable/refresh/uninstall，本地后端安装到 `~/.openhands/plugins/installed/`，cloud 返回空或直接拒绝 mutation，避免 UI 表面成功，见 [plugins-management-service.ts L13-L133](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/plugins-management-service.ts#L13-L133)。
- `MarketplacesService` 支持多来源 CRUD、refresh、getCatalog（包含每个入口与错误）和 installEntry；它把安装放在 agent-server trust check 之后，见 [marketplaces-service.ts L11-L56](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/marketplaces-service.ts#L11-L56)。

**UI**

- MCP 安装卡片由 registry card 与独立健康行组成：状态点用灰 / pulse / 绿 / 红，文案明确 `Verified (N tools)`、`Connectivity only`、`Unchecked` 或具体错误；操作随状态变化，提供 `Test connection / Retry`，凭据错误显示 `Update credentials`，OAuth 错误显示 `Reauthorize`，失败且 catalog 有 docsUrl 时显示 `View docs`，见 [mcp-server-health.tsx L23-L197](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/mcp-page/mcp-server-health.tsx#L23-L197)。
- 云端 stdio 检查被刻意隐藏，因为此时浏览器无法在 sandbox 启动前真实探测，组件拒绝把合成成功伪装成健康，见 [mcp-server-health.tsx L61-L81](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/mcp-page/mcp-server-health.tsx#L61-L81)。

### 7.2 Automations / 工作流

**数据模型**

- `AutomationTrigger` 支持 cron/schedule 与 event：`schedule / timezone`，或 `source / on / filter(JMESPath) / destination(dispatch_run 或 continue_conversation)`。`Automation` 还含 `state ACTIVE/INACTIVE/DRAFT`、disabled_reason/detail/at（含自动禁用与规则信息）、run_as、visibility、repos、plugins、agent profile、timeout、budget、tags、notification，见 [types/automation.ts L1-L207](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/types/automation.ts#L1-L207)。
- `AutomationRunStatus` 为 `PENDING / RUNNING / COMPLETED / FAILED / CANCELLED / SKIPPED`；`AutomationRun` 含 `conversation_id / bash_command_id / sandbox_id / error_detail / status_detail{phase,kind,detail,transient,source,operation,code,status_code} / cost / current_phase / timestamps`，见 [types/automation.ts L264-L354](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/types/automation.ts#L264-L354)。
- `AutomationPluginSpec` 把 source/ref/repo_path + config 关联到插件；`AutomationSpec` 支持脚本 bundle + entrypoint 或 prompt。插件 spec preflight 无副作用地返回 manifest 和 suggested_trigger，重复 template id 用幂等语义返回已有 automation，见 [types/automation.ts L61-L64](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/types/automation.ts#L61-L64)、[automation-service.api.ts L146-L207](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/automation-service/automation-service.api.ts#L146-L207)。

**接口边界**

- 前端通过 `/api/automation` 访问 Automation sidecar；文件注释指向 `scripts/dev-with-automation.mjs` 和 `OpenHands/automation`。在当前 OpenHands 仓库只看到 HTTP 契约、UI 和状态类型，未看到 sidecar 执行器源码，因此不能把该执行逻辑当作 OpenHands monorepo 已验证实现。
- 运行日志分为两段：`bash_command_id` 对应 agent-server 的 BashOutput，`sandbox_id` 用于云 sandbox 定位；脚本运行失败时区分 sandbox issue、system error、task outcome，见 [AutomationRun L301-L342](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/types/automation.ts#L301-L342)、[run-logs-modal.tsx L38-L197](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/automations/detail/run-logs-modal.tsx#L38-L197)。

**UI**

- Automations Dashboard 有搜索、状态过滤、tag 过滤、run-as/owner 过滤、排序、group by(status/tag/owner)、list/grid 视图、overview tiles、draft group、filters empty state 与 backend health 状态；多个筛选在后端支持时由服务器过滤 total，保持分页和计数一致，见 [automations-dashboard.tsx L341-L545](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/automations/dashboard/automations-dashboard.tsx#L341-L545)、[L926-L1081](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/automations/dashboard/automations-dashboard.tsx#L926-L1081)。
- 活动日志按天分组，每段连续成功运行只保留最近 5 条，其余折叠；折叠至少 2 条才出现，并有 deep-link `?run=` 自动展开/滚动；支持 JSON/CSV 导出，见 [activity-log-section.tsx L40-L150](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/automations/detail/activity-log-section.tsx#L40-L150)、[L163-L279](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/automations/detail/activity-log-section.tsx#L163-L279)。

### 7.3 Needs You / Inbox / 通知

- 在本次查看路径中未发现类似 n8n Inbox 的持久多源收件箱；OpenHands 通过 `AWAITING_USER_INPUT / FINISHED / AWAITING_USER_CONFIRMATION` 三个状态触发声音，且只在状态迁移进入这些状态时触发，避免同级 rerender 或设置变化重复播放，见 [use-agent-notification.ts L6-L48](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/hooks/use-agent-notification.ts#L6-L48)。
- 页面标题另由 `useAppTitle` 根据当前 Agent 状态加前缀；声音开关来自 settings 的 `enable_sound_notifications`，默认 false。见 [use-agent-notification.ts L12-L48](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/hooks/use-agent-notification.ts#L12-L48)。
- 运行失败有独立错误详情、任务 outcome 与 logs：`error_detail`、`status_detail`、`finish_tool_response`、`sandbox_id` 分开展示，避免把“任务完成但结果失败”混成系统错误，见 [run-logs-modal.tsx L102-L197](https://github.com/All-Hands-AI/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/automations/detail/run-logs-modal.tsx#L102-L197)。

### 7.4 可借鉴、不适用与 Agent Office 映射

| 可借鉴 | 不适用 / 注意 | 映射到 Agent Office |
|---|---|---|
| MCP health 显式 `unchecked / checking / healthy(connectivity-only/verified) / failed`，且不持久化旧结论 | OpenHands 能调用独立 agent-server 做协议级 test；`mcp_runtime.py` 对 stdio 只能证明进程身份和存活，不能伪装成“工具已验证” | `McpRuntime.health()` / `_public_row()` → 新增统一 `McpRuntimeView` 映射；UI 标签按实际证明强度写实 |
| checkId 防旧探测覆盖、预保存 seed、失败按 credentials/auth/catalog 分流 | 本地路径安装的 MCP 没有 OAuth state，不需要照搬全部分支 | `mcp_runtime.py` 可对外返回 `checkedAt`，前端为每次 probe 建 `checkId`；错误 action 按 `spawn_failed / identity_mismatch / not_running` 映射 |
| 插件 catalog 与 installed management 分层；local-only mutation 明确拒绝 cloud | Agent Office 当前只有本地 bridge，没有 cloud 分支；不能为了 future-cloud 多加抽象 | `plugins.py` 直接作为本地管理后端；`EcosystemPanel.tsx` 只显示本地托管状态 |
| Automation 的 status_badge、disabled_reason、activity log 按天折叠、run logs 分层、JSON/CSV 导出 | OpenHands Automation sidecar 不在本仓，且没有看见 run 级 retry API | `automations.py` 的 `runs`、`error`、`lastTriggeredAt` 可补详情折叠、失败筛选和 run-now；重试链可参考 n8n |
| 仅在状态迁移时播放提示音 | OpenHands 无持久 Inbox，不适合作为“待处理信息架构”的唯一参考 | `web/src/utils/notifications.ts` 的候选去重、`App.tsx` 的 visibility/permission 门控可保持；不能只靠声音表达待处理 |

---

## 8. 横向对比

| 维度 | Cline | Continue | Goose | n8n | Dify | OpenHands | 对 Agent Office 的直接结论 |
|---|---|---|---|---|---|---|---|
| MCP manifest / 配置 | JSON schema + 环境变量展开 | YAML + JSON 兼容转换 + warnings | ExtensionConfig + Open Plugins manifest + MCP config | Agent MCP config + SSRF / policy | Plugin Declaration + Plugin Daemon | MCPServerConfig + agent-server probe | 保留 `extensions.py` 现有模型；UI 补“配置启用 / 运行状态 / 探测健康”三列 |
| 安装 / 启停 | CLI install + 本地状态检测；配置热更新 | 配置文件 + connection manager | staging 原子安装、session enable / disable | npm 包互斥安装、回滚 | daemon 异步安装任务 | catalog / local management、local-only mutation | `plugins.py` + `mcp_runtime.py` 已有基础，缺 bridge 接线和 UI 操作态 |
| 健康 / 日志 | connected / error / OAuth，错误可重试 | status + errors / infos + stdio output on failure | Test connection 四态、分组加载 Toast | failedLoading + MCP per-server failures | install task status / message | health union + checkId + non-persisted freshness | 禁止绿色单点；分“进程存活 / HTTP 可达 / 协议验证”，日志与错误分开 |
| 工作流 / 触发 | `.cline/cron` + event log | 未发现 OSS 通用引擎 | Cron Recipe + run now / pause / kill | nodes/connections + schedule/webhook/error trigger | graph nodes + schedule/webhook trigger | schedule/event + external automation sidecar | Agent Office `workflows.py` 能力已领先 UI，v1.87 先补执行体验 |
| 失败重试 | attemptCount + event suppression | 仅工具策略 / retry util | 不强调 workflow retry；调度有恢复状态 | node retry / waiting resume / retryOf chain | retry history 结构；执行器在 graphon | run status / logs；未见 run retry | Agent Office 已有步骤 retry；补“显式重试为新 run + 原快照”即可 |
| 人工节点 / 审批 | Hub 工具审批 10 分钟超时 | 工具权限 y/n + Automatic / Ask / Excluded | ToolApprovalButtons + scheduler inspect/kill | Wait webhook/form + Slack/Email sendAndWait + ApprovalCard | Human Input v2 + recipient/channel/timeout/delivery/submission | awaiting states + sound | 统一 Gate / WorkflowAsk / SessionPermission 的卡片规范与防重提 |
| Inbox / 去噪 | 无独立 Inbox；通知去重 + 聚焦抑制 | 无统一 Inbox | 只做聚合 Toast | InboxSourceRegistry + partial + cursor | 账号通知 + 人工输入渠道 | 无持久 Inbox；状态迁移声音 | 在 Agent Office 建统一前端 attention snapshot，部分失败不能报假总数 |
| UI 信息架构 | MCP 配置页 + Marketplace 已安装/目录 | CLI MCP selector + 配置策略页 | Extensions / Schedules / Approval 分区 | Executions / Inbox / Agent approval / MCP settings | Plugin marketplace / 安装向导 / Workflow logs / HITL form | MCP page / Plugins & Marketplace / Automations dashboard+detail | 生态中心保留三 Tab，内部再做状态概览、子分组、详情抽屉与失败操作 |

---

## 9. Agent Office 现状盘点与映射

### 9.1 当前真实能力边界

以下判断以当前 worktree 的源码为准，不把旧文档中的边界描述沿用成现状：

| 模块 | 已实现 | 当前缺口 / 注意 |
|---|---|---|
| `mcp_runtime.py` | `McpRuntime` 已有 stdio 进程监管、原子状态文件、`reconcile`、日志上限 64KB、密钥脱敏、PID / command / process-start 身份核验、`stopProof`、`restart`、`status`、`logs`、`health`；测试已覆盖启动、脱敏、重复启动、停止证明、崩溃、日志截断和 HTTP loopback probe | `bridge.py` 当前没有导入 `mcp_runtime`，没有运行时 / 日志 / 健康 HTTP 路由；`EcosystemPanel.tsx` 也没有“运行中 / 停止 / 日志 / 健康”状态 |
| `plugins.py` | 本地 `agent-office-plugin.json` manifest 校验、目录 / zip 安全安装、symlink / path traversal / zip bomb / 文件数 / 大小限制、幂等安装、指纹冲突、启停、uninstall tombstone；不会执行插件代码 | `extensions.py` 的 `local_plugins` 委托已存在，`catalog()` 已返回 `localPlugins`，但 `bridge.py` 的 `handle_extensions` 没有 `/extensions/plugins*` 路由；前端 `ExtensionCatalogResponse` 和 `EcosystemPanel` 未消费 `localPlugins` |
| `extensions.py` | MCP 注册表支持 global / workspace 覆盖、HTTP / stdio、headers / env 脱敏、CRUD、状态文件 `0600`；内置 skills 与只读 Claude plugin / skill 扫描 | 注册表的 `enabled` 只是配置开关，不等于进程状态；`catalog()` 没有合并 `mcp_runtime` 状态 |
| `bridge.py` | `/extensions/catalog`、skills install、MCP server CRUD 已有；`/workflows/*` 与 `/automations/*` 已鉴权接入 | `/extensions/*` 没有插件安装/启停/卸载；没有 MCP runtime 路由；`handle_extensions` 在 `bridge.py:15598` 明确只处理 catalog / skill / mcp-servers |
| `workflows.py` | 持久定义 / 运行 / ask；agent / code / ask / parallel；条件分支、next / onFailure、重试、取消、超时、并发池、PR 触发、run 恢复、checkpoint、输出脱敏；`public_run(detail=True)` 已含 step output / error / recoveryCount / attempts | UI 仍以 JSON steps / JSON prTrigger 为主；`WorkflowsPanel.tsx` 默认加载 100 条扁平 run，每 2.5 秒刷新；运行摘要无详情抽屉，无法在界面展开单步 output/error；没有 run 级显式“重试原快照” |
| `automations.py` | interval / webhook / manual 触发，幂等 Webhook、动作 `start_workflow` / `create_run`、200 条审计、脱敏错误、后台 tick；`run_now` 与 CRUD 已接线 | run 只记 `ok / failed`，UI 只显示最近 20 条扁平信息；失败记录没有“重新运行”、筛选或按自动化归组；动作仍只有两种 |
| `web/src/components/ecosystem` | 三个 Tab：自动化 / 扩展与 MCP / Agent 目录；自动化 CRUD（含编辑）、立即运行、Webhook 轮换与复制、MCP CRUD、内置 Skill 安装、Agent 目录、局部 `busy` / `error` / `notice`、移动端单列样式 | `catalog.plugins` 只显示只读 Claude 插件 chip；`localPlugins` 未进入前端；MCP 卡片只有配置启用/停用和删除，没有运行时、健康、日志、重启；`mcpCount` 只统计注册表条目 |
| `web/src/utils/notifications.ts` | 候选类型含 `gate / waiting / workflow_ask / session_permission`；`collectAllLocalNotificationCandidates` 已能组合 transcript、workflow asks、main sessions；有 seen keys 持久化、通用正文、脱敏、权限 / visibility 门控 | `App.tsx` 当前只调用 `collectLocalNotificationCandidates(transcript)`，见 `web/src/App.tsx:319`；`collectWorkflowAskNotificationCandidates`、`collectMainSessionNotificationCandidates` 和 `collectAllLocalNotificationCandidates` 没有在生产入口消费 |
| `web/src/components/needsyou` | 当前 Run 的 open Gate、等待 Worker、失败 Dispatch 归集与去重；Gate 选项/文本回答/拒绝、Push Gate 二次确认；失败 Worker 重试；等待 Worker 两步停止并等待真实 stopProof；提交中防重复 | 数据源只有当前 `transcript`；没有 workflows asks、主会话权限或自动化失败；`NextActionCenter` 的“下一步”计数也只取当前 transcript；没有跨源 partial failure 或源筛选 |
| `web/src/components/workflows` | 创建/编辑、步骤模板、PR 规则、启动、取消、token 查看/轮换、待回答提交、运行步骤 badge、2.5s 轮询、错误重试 | 默认布局为定义 -> 运行 -> 待回答，缺少“先处理阻塞”优先级；没有状态筛选、按天分组、成功运行折叠、详情抽屉、单步输出查看、run 级重试 |

### 9.2 关键概念澄清

- `docs/MCP.md` 描述的是 **Agent Office 作为 MCP Server** 暴露给外部客户端（`POST /mcp`）；`mcp_runtime.py` 描述的是 **Agent Office 作为 MCP Client 监管外部 stdio/HTTP 服务**。两者不是同一个方向，不能因为 `/mcp` 路由存在就认为生态中心的 MCP runtime 已接线。
- `plugins.py` 的 `enabled` 是“托管清单里的插件是否启用”，不是“插件代码已经运行”。Plan 中 UI 必须保留这一语义，避免做出插件执行能力的假象。
- `workflows.py` 的 `ask` 是持久化的 `pending` 记录，`automations.py` 的 run 是一次触发审计，二者不同；统一 Inbox 应显示它们的共同“需要人工”属性，但不能合并写库。

---

## 10. 重点交互改进建议

以下 5 项按 v1.87 优先级排序，都是可直接落到现有组件的改动，不需要重写业务引擎。

### 改进 1：把 MCP 卡片改成“配置态 + 运行态 + 证明强度”三层

**问题**

- 当前 `EcosystemPanel` 的 MCP 卡片只有“已启用 / 已停用”和一个静态命令/URL。对有进程的 stdio server，用户看不到它是否真的起了、进程是否退出、日志是什么；对 HTTP server，用户不知道只是“注册了”还是能连上。

**对标**

- OpenHands `McpServerHealthSection`：状态点 + `Verified / Connectivity only / Unchecked / failed` + Test / Retry / Update credentials / View docs。
- Cline `ServerRow`：错误优先显示并给 Retry / Authenticate，无错误才展开 tools / resources / prompts。
- Goose `ExtensionConnectionTest`：按钮四态和可复制错误。

**交互规则**

1. 卡片第一行显示名称、transport、scope；第二行显示两个独立 chip：`配置：已启用 / 已停用`、`运行：运行中 / 已停止 / 失败 / 未启动`。HTTP 不显示“进程运行中”，显示 `探测：未检查 / 检查中 / HTTP 可达 / 失败`。
2. 主操作按 transport 分流：
   - stdio：`启动` / `停止` / `重启` / `查看日志`；停止必须确认并等待 `stopProof.confirmed`，未确认不显示成功态。
   - HTTP：`测试连接` / `重试` / `查看详情`；只对 loopback HTTP 执行探针，外部地址显示“该地址不在本机探测范围”而不是伪装失败。
3. 日志使用侧边/弹窗抽屉，显示 `tail`、截断提示、复制错误、刷新和关闭；仅显示已脱敏文本，不在 DOM 或 toast 中放原始 secret。
4. 每次操作只允许一个 in-flight：按钮立即变 `启动中… / 停止中… / 测试中…`，写 `aria-busy` 并禁用重复操作；失败显示可重试错误，成功后保留结果供查看，3 秒内不重复发同一请求。

**验收**

- 初始 `未检查 / 未启动`，点击后立即见 `检查中 / 启动中`，成功见 `HTTP 可达 / 运行中`，失败见错误与 `重试`；
- 停止中重复点击不重复发 stop；停止未确认时无绿色成功态；
- 日志文本、toast、DOM 中均不出现 env/header secret；390px 卡片不溢出。

### 改进 2：把工作流面板改成“待处理 -> 运行 -> 定义”的执行优先 IA

**问题**

- 当前 `web/src/components/workflows/WorkflowsPanel.tsx` 先呈现定义，再是运行记录和待回答；创建/编辑区是两块 JSON textarea。用户在故障或等待人工时，最需要看的“哪个运行卡住了、哪一步失败、输出是什么”埋在列表下方。

**对标**

- n8n `ExecutionsView` 的过滤、等待时间提示、失败重试链；
- OpenHands `ActivityLogSection` 的按天分组与连续成功折叠；
- Dify `workflow-log/list` 的状态、耗时与详情入口。

**交互规则**

1. 打开面板时按优先级选默认 Tab：有 pending ask -> `待处理`；否则有 active/failed run -> `运行`；否则 `定义`。Tab 上直接显示数量，不能把已完成数量混进“待处理”。
2. `运行` Tab 提供状态过滤（全部 / 运行中 / 等待回答 / 失败 / 成功）、按日期分组、默认将连续成功运行折叠为 `成功 N 条`（保留最近 5 条，失败永远展开），点击运行行打开详情抽屉，使用已有 `GET /workflows/runs/<runId>` 展示每个 step 的 `status / attempts / recoveryCount / startedAt / endedAt / exitCode / output / error / children`。
3. `待处理` Tab 复用 WorkflowsPanel 的 ask 表单逻辑并抽成共享 `WorkflowAskCard`，供 Workflows 面板和 Needs You 面板共同渲染；提交后立即锁定为 `提交中… -> 已提交，等待刷新`，失败保留原文和 `重试提交`。
4. 失败运行在详情抽屉提供二次确认后的 `重试运行`，明确写“将按本次运行的步骤快照重新执行，副作用步骤会再次执行”；新建 run 带 `retryOf`，不覆盖原失败记录。
5. 保留高级 JSON 编辑以兼容旧数据，但把 JSON 放到次级 collapsible `高级 JSON`，在定义列表用可读的步骤摘要展示类型、数量和下一步分支。

**验收**

- 有 pending ask 时首屏无需滚动即可处理；
- 运行状态过滤后计数与行数一致，成功折叠不会藏住失败；
- 详情抽屉每次只请求当前 run，404/超时不覆盖整个面板；失败后可以关闭抽屉回到原筛选；
- 重试确认前无请求，确认后按钮立即 `重试中…`，重复点击只产生一个 run，原 run 仍保留且两个 run 可通过 `retryOf` 关联。

### 改进 3：建立统一 Needs You 收件箱，而不是多个面板各自报数

**问题**

- 当前 `web/src/components/needsyou/NeedsYouInbox.tsx` 只接收当前 Run 的 `transcript`；工作流 ask 只在 WorkflowsPanel 出现，主会话权限只在主会话出现，自动化失败只在生态中心出现。顶部 `NextActionCenter` 和浏览器通知因此可能少报。
- `web/src/utils/notifications.ts` 已实现多源收集，但 `web/src/App.tsx` 的 effect 只调用 `collectLocalNotificationCandidates(transcript)`，这是明显的“逻辑已写、入口未接”缺口。

**对标**

- n8n `InboxSourceRegistry` + `InboxService` 的 source 状态、partial、去重和稳定 cursor；
- Cline 的 request 级 `seen` 去重和窗口聚焦抑制；
- Goose 的失败项可复制错误、可恢复提示。

**交互规则**

1. 定义纯函数 `collectAttentionItems`，输入 `{ transcript, workflowAsks, automationRuns, mainSessions, sessionEvents }`，输出 `{ items, sources[] }`；每项有稳定 `key / source / kind / title / reason / createdAt / target / action`。
2. `NeedsYouInbox` 顶部显示来源筛选（全部 / 当前 Run / 工作流 / 自动化 / 主会话）和每组数量；已关联 open Gate 的 waiting Worker 仍展示但汇总按同一 key 去重，延续当前 `countAttention` 规则。
3. 每个来源单独显示 `加载中 / 正常 / 部分失败`；任一来源失败时顶部显示明确告警和 `重试该来源`，不能把总数显示为 0。若所有来源都失败，保留错误态而不是空态。
4. 工作流 ask 在 Inbox 内直接回答；主会话权限给 `打开主会话` 深链（若找不到对应 API 就只做定位，不伪造批准动作）；自动化失败给 `打开自动化` 或 `重新运行`。
5. 浏览器通知改为消费同一 `collectAllLocalNotificationCandidates` 快照，使用已有 `seenKeys` 和通用正文；同一 `workflow-ask:<id>` 在 Workflow 面板和 Inbox 中只通知一次。
6. `NextActionCenter` 改用统一 `visibleAttentionCount`，CTA 永远打开 `NeedsYouInbox`，消除“下一步说有 3 项、收件箱只有 1 项”的不一致。

**验收**

- 模拟一个 source 失败：Inbox 仍显示其它来源，顶部有 partial 提示，总数不可信时不显示伪总数；
- 同一 Gate 关联等待 Worker 时只计一次；同一 WorkflowAsk 在 Inbox 和通知中不重复发；
- 在 Inbox 提交 ask：立即显示 `提交中…`，成功后行变 `已提交` 但不在本地删除，等待后端刷新；失败保留表单并允许重试；双击只发一次；
- 浏览器隐藏时既有策略不伪造通知，恢复可见后只补发未被 seen 的项。

### 改进 4：把本地插件区从只读 chip 改成可操作清单

**问题**

- `plugins.py` 已实现 manifest、zip 安全、幂等安装、启停和 tombstone，但 `EcosystemPanel.tsx` 的 Plugins 只显示来自 `catalog.plugins` 的只读 chips；`catalog.localPlugins` 根本未进入前端 state。
- 用户看不到插件权限、版本冲突、安装路径、安装失败原因，也无法在 UI 里安装或停用本地托管插件。

**对标**

- Cline Marketplace 的 installed / catalog 分组和条目级状态；
- Dify 安装向导的版本兼容、权限和任务态；
- OpenHands 插件管理层的 list / install / enable / disable / refresh / uninstall。

**交互规则**

1. 将 “Claude 工作台发现的 Skills / Plugins（只读）” 与 “Agent Office 本地托管插件（可管理）” 分成两个 subsection，避免把 `~/.claude/plugins` 和 `state/plugins` 混成同一列表。
2. 本地托管插件卡显示 `manifest.name / version / description / permissions / enabled / sourceKind / updatedAt`，操作 `启用 / 停用`、`卸载`；重装复用本地安装接口的同路径幂等语义，删除使用两步确认。
3. 新增“安装本地插件”抽屉/表单：输入本机目录或 zip 路径 -> 立即显示 `校验 manifest…` -> 成功显示 `已安装并启用`，失败显示 `invalid_manifest / path_traversal / version_conflict / archive_too_large` 的用户可读中文和原始 code，可重试。
4. 安装/启停操作沿用 `busy` key，按钮 `aria-busy`、重复点击直接返回；只改变当前卡片，不阻塞整个生态中心刷新；安装完成后局部更新清单。
5. 明确展示“仅托管 manifest，不执行插件代码”，用 metadata 标签或权限区说明，不添加单独的营销式说明段落。

**验收**

- 目录和 zip 各安装一次；重复安装同指纹返回幂等不重复写；不同版本/内容返回冲突且不覆盖原插件；
- path traversal、symlink、损坏 zip、超大包均在真实 bridge 上显示失败和可重试状态；
- 安装按钮点击后画面上立即出现“校验中…”，不在请求完成后才变；成功后卡片出现，停用/卸载后状态与持久化一致；
- 390px 宽度下权限 chips 换行不遮挡操作按钮。

### 改进 5：审批与失败重试统一成可预测的四态组件

**问题**

- 目前 Gate 已有提交中/成功/失败状态，但 WorkflowAsk、Worker 重试、MCP 停止、自动化失败各自有不同样式与文案；用户难以判断操作是否已发送、是否可撤销、失败后在哪里重试。

**对标**

- n8n `ApprovalCard` 的一次性 / 会话级允许、参数折叠、键盘支持、终态只读；
- Goose `ToolApprovalButtons` 的 `Allowed once / Denied` 终态和“请求已失活”处理；
- Dify `HumanInputForm` 的 `isSubmitting` 和过期提示。

**交互规则**

1. 抽出 `AttentionActionState = 'idle' | 'submitting' | 'submitted' | 'error'`，所有待处理卡片用同一状态机；`idle` 可操作，`submitting` 禁用且显示动作词，`submitted` 只显示“已提交，等待刷新”，`error` 保留原输入并显示 `重试`。
2. 审批选项区将参数/上下文放在可展开区域；对 Gate 选项显示明确标签，风险动作（push、删除、停止、重试）必须二次确认或说明“不会自动执行”。
3. 明确区分 `仅本次` 与 `本会话`；如果后端尚无“会话级永久允许”设置，v1.87 只展示现有 Gate 决策，不偷偷把结果永久化，避免跨任务权限泄漏。
4. 失败后不要自动重复提交；用户点击 `重试` 时才以同一个 `requestId` / idempotency key 再发，防止网络抖动产生重复记录。

**验收**

- 对 5 类操作分别用真实 bridge E2E 验证初始、处理中、成功、失败/重试四态；
- 处理中重复点击不产生第二次 HTTP 请求；成功后行不消失、不闪烁、不从列表错误跳到空态；
- 401/409/500 的错误文案可通过 `code` 区分，且不泄露 token、日志或 payload 中的敏感字段。

---

## 11. v1.87 可直接执行计划

### 11.1 目标

- **G1：让已有 MCP/插件后端能力变得可见、可操作、可解释。** 接入 `mcp_runtime.py` 与 `plugins.py`，Ecosystem Center 能查看运行状态、测试/启动/停止、读取脱敏日志、安装与管理本地插件。
- **G2：让工作流体验执行优先。** 把待处理、运行、定义重新排序；增加状态筛选、运行详情抽屉、步骤输出/错误、成功折叠和显式重试。
- **G3：打通通知闭环。** 统一当前 Run、WorkflowAsk、主会话权限、自动化失败等 attention 来源，Needs You、NextActionCenter 和浏览器通知使用同一个去重快照；单源失败可见。
- **G4：交付真实证据。** 每个新控件经过真实 bridge + 真实浏览器四态回归，留截图与测试日志；不以 mock handler 或静态断言替代页面结果。

### 11.2 非目标

- 不接远程插件 Marketplace / 在线下载安装；
- 不执行第三方插件代码，不引入插件沙箱或插件进程；
- 不实现 Web Push、Service Worker 后台唤醒、移动原生推送或跨设备同步；
- 不实现任意循环、嵌套并行、动态表达式或可视化 DAG 编辑器；
- 不重写 Orchestration、Workflows、Automations 的存储引擎或鉴权体系；
- 不把 n8n 的分布式队列、租约系统、SSO/权限模型搬进本地单 bridge 架构。

### 11.3 文件边界

#### 后端修改

| 文件 | 计划改动 |
|---|---|
| `bridge.py` | 导入 `plugins` 与 `mcp_runtime`；在启动时创建 `MCP_RUNTIME = mcp_runtime.McpRuntime(STATE_DIR)`；在 `handle_extensions` 增加 plugins 与 MCP runtime 路由；错误统一映射为 `PluginError / McpRuntimeError / ExtensionError` 的 code + status |
| `extensions.py` | 保持现有注册表逻辑；补充供 bridge 调用的薄委托方法（MCP runtime 不写进 `ExtensionStore` 内存）；确保 `localPlugins` 响应与新 API 一致 |
| `mcp_runtime.py` | 只做必要增补：公开 `status/logs/health` 所需字段已足够；补可选的 `managed` / `checkedAt` 统一视图或 `reconcile` 公开错误映射；不改变停止证明、PID 身份校验、日志脱敏语义 |
| `plugins.py` | 基本不改；如 UI 需要 `permissions` / `skills` 完整展示，沿用当前 `_public_record`；新增 `reinstall` 时复用 `install_from_path` 幂等语义，不增加远程下载 |
| `workflows.py` | 增加 `retry_run(run_id, body)`：仅允许 `failed` / `timed_out`，使用运行快照新建 run，不修改原 run；`public_run` 增补 `retryOf`；保持 `ask`、queue、恢复、并发与脱敏逻辑不变 |
| `web/src/api/types.ts` / `web/src/api/client.ts` | 增加 `LocalPluginInfo`、`McpRuntimeStatus`、`McpRuntimeLogs`、`McpHealth`、`AttentionSource`、`WorkflowRun.retryOf` 等类型和 API 方法；新增方法都带 15-30 秒超时和统一错误结构 |

#### 前端修改 / 新增

| 文件 | 计划改动 |
|---|---|
| `web/src/components/ecosystem/EcosystemPanel.tsx` | `catalog` state 接收 `localPlugins`；扩展分区新增本地托管插件区、安装表单；MCP 卡片显示配置态与运行态、启动/停止/重启/测试/日志；保持自动化已有编辑和行为不变 |
| `web/src/components/ecosystem/ecosystemUtils.ts` | 新增状态中文标签、MCP 运行/健康文案、插件错误 code 中文映射；复用现有 `ecosystemErrorText`，不要新造第二套错误解析 |
| `web/src/components/ecosystem/EcosystemPanel.test.tsx` | 覆盖 initial / busy / success / error-retry、重复点击、插件冲突、MCP 启动/停止/日志、390px 内容切换 |
| `web/src/components/ecosystem/McpRuntimeLogsModal.tsx`（新增） | 只负责日志展示、复制、刷新、空态/加载态/错误态；不直接调 API，由父组件传 props，便于复用和测试 |
| `web/src/components/workflows/WorkflowsPanel.tsx` | 改为待处理 -> 运行 -> 定义；状态筛选、成功折叠、运行详情抽屉、重试图层、步骤输出/错误展示 |
| `web/src/components/workflows/WorkflowsPanel.test.tsx` | 覆盖默认 Tab 选择、筛选计数、详情加载/404、重试确认与重复提交、ask 四态 |
| `web/src/components/needsyou/attention.ts` | 保留现有当前 Run 采集；导出可复用 helper，不改变已有关联去重语义 |
| `web/src/components/needsyou/attentionSources.ts`（新增） | 纯函数 source adapter + 去重 + source 状态；输入 transcript / workflowAsks / automationRuns / mainSessions；不直接发请求 |
| `web/src/components/needsyou/NeedsYouInbox.tsx` | 接收统一 source snapshot；来源筛选、partial 提示、WorkflowAsk 回答、主会话定位、自动化定位；复用现有 Gate/Worker 卡片状态机 |
| `web/src/components/needsyou/NeedsYouInbox.test.tsx` | 增加 workflow ask 提交四态、partial 来源、跨来源去重、重试不重复提交 |
| `web/src/components/shell/NextActionCenter.tsx` | 使用统一 attention 总数，CTA 统一打开 NeedsYouInbox |
| `web/src/App.tsx` | 新增统一 attention fetch / refresh 协调（可用新 hook）；传递 `workflowAsks` 等快照给 NeedsYou、NextActionCenter 与通知 effect；通知 effect 改用 `collectAllLocalNotificationCandidates` |
| `web/src/utils/notifications.ts` | 保持现有脱敏、seen keys、visibility/permission 门控；如新增来源只扩展 `NotificationKind` 与 collector，不把 UI 状态塞进通知模块 |
| `web/src/utils/notifications.test.ts` | 覆盖统一快照、同 key 跨面板只通知一次、partial 来源不影响其它候选、隐藏页面不伪造通知 |

#### 测试与文档（实现阶段）

- `tests/test_bridge_extensions_runtime.py`（新增）：临时 state + 真实 bridge 进程测试 MCP runtime / plugin 路由、鉴权、错误码、脱敏、停止证明。
- `tests/test_workflows.py`（扩展）：retry run 快照、幂等、非法状态、删除定义后仍可按快照重试、并发与取消。
- `tests/test_plugins.py` / `tests/test_mcp_runtime.py`：保留已有安全测试，补 route 层 happy path 与失败映射。
- `web/tests/e2e/real-bridge-ecosystem-runtime.mjs`（新增）：真实 bridge + 真实页面走完 MCP 启停/日志/测试与插件安装/启停/卸载四态，保存截图。
- `web/tests/e2e/real-bridge-workflows-attention.mjs`（新增）：真实浏览器验证工作流详情/重试、NeedsYou 多源与通知去重，保存桌面和 390px 截图。
- 实现完成后更新 `docs/ECOSYSTEM.md`、`docs/WORKFLOWS.md`、`docs/MCP.md`（本调研文档之外的用户文档，属于后续实现任务，不在本次 worker 的仅文档新增范围内）。

#### 明确禁止改动

- 不改 `plugins.py` 的安装安全边界去接受任意脚本或远程 URL；
- 不改 Gate 的 push 二次确认 / 不自动 push 语义；
- 不改 `workflows.py` 的循环禁用、命令注入防护、路径边界和脱敏规则；
- 不在当前任务提交/推送，也不修改本调研文件以外的文件。

### 11.4 分步实施顺序

#### 阶段 A：API 契约和运行时接线（先做）

1. 在 `bridge.py` 导入 `plugins` 与 `mcp_runtime`，创建单实例 `MCP_RUNTIME = mcp_runtime.McpRuntime(STATE_DIR)`。若模块不可用，相关路由返回 `503 mcp_runtime_unavailable / plugins_unavailable`，不破坏现有 catalog。
2. 在 `handle_extensions` 中新增以下浏览器会话鉴权路由：
   - `GET /extensions/plugins` -> `{plugins, count}`
   - `POST /extensions/plugins/install` body `{path}` -> 201 `{ok, idempotent, plugin}`；路径和 zip 由 `plugins.py` 校验，bridge 不自行拼接命令
   - `PATCH /extensions/plugins/<id>` body `{enabled}` -> `{ok, plugin}`
   - `DELETE /extensions/plugins/<id>` -> 200 `{ok, removed, alreadyRemoved, id}`（tombstone，不物理删除）
   - `GET /extensions/mcp-runtime` -> `MCP_RUNTIME.list_status()`
   - `GET /extensions/mcp-servers/<id>/runtime` -> `MCP_RUNTIME.status(id)`
   - `POST /extensions/mcp-servers/<id>/runtime/start` -> `MCP_RUNTIME.start(id)`
   - `POST /extensions/mcp-servers/<id>/runtime/stop` -> `MCP_RUNTIME.stop(id)`，返回 `stopProof`
   - `POST /extensions/mcp-servers/<id>/runtime/restart` -> `MCP_RUNTIME.restart(id)`
   - `GET /extensions/mcp-servers/<id>/health` -> `MCP_RUNTIME.health(id)`
   - `GET /extensions/mcp-servers/<id>/logs?tail=200` -> `MCP_RUNTIME.logs(id, tail)`
3. 对 MCP 配置写入 / 删除加一致性规则：
   - 仅对 `transport == "stdio"` 有进程的情况执行 stop；
   - 若 `stop` 返回 `stopProof.confirmed != true`，返回 `409 stop_unknown`，不把配置改成 `enabled=false`，不删除注册表行；
   - HTTP server 不尝试 spawn，也不把“注册成功”写成“运行中”；
   - 重复 start 的 `409 already_running` 在前端映射为“已在运行”并刷新状态，不作为未知错误弹窗。
4. 补 API 契约与错误 code 测试，先跑 `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_plugins tests.test_mcp_runtime tests.test_s6_extensions -v`。

#### 阶段 B：生态中心 UI（消费阶段 A 契约）

1. 在 `web/src/api/types.ts` / `client.ts` 增加上述类型与调用；保留旧后端降级：404/`no_extensions` 时隐藏新操作区并显示“当前 bridge 不支持运行时管理”，不要令整个面板加载失败。
2. 给 `EcosystemPanel` 增加 `runtimeByServerId`、`pluginBusy`、`pluginError`、`logsModal` 状态；将 `loadAll` 改为 `Promise.allSettled` 并逐源合成 `error`，避免 runtime 失败连带清空自动化/插件。
3. 重排扩展区：
   - 顶部状态摘要：已安装插件 / 已启用 MCP / 运行中 MCP / 异常 MCP；
   - 本地托管插件列表 + 安装表单；
   - MCP 卡片列表，按状态和 transport 显示操作；
   - 只读 Claude Skills / Plugins 降为“发现的工作台扩展”只读区，不与托管列表混淆。
4. 采用改进 1 和 4 的状态机；按钮立即进入 busy，成功后局部刷新；日志抽屉用 `McpRuntimeLogsModal`。
5. 写 `EcosystemPanel.test.tsx` 的真实组件状态测试，覆盖四态与重复点击，不在测试里调用真实 API。

#### 阶段 C：工作流运行详情与显式重试

1. 在 `workflows.py` 新增 `retry_run`：
   - 校验 run 存在且状态是 `failed` 或 `timed_out`；其它状态返回 `409 run_not_retryable`；
   - 从原 run 复制 `workflowId / workflowName / steps / workspace / timeoutSeconds / maxConcurrency / payload`，重新生成 `stepStates`；
   - `trigger.type = "retry"`，保留原 trigger 的安全元数据（repo / PR fields 等不复制敏感值），写 `retryOf = original.id`；
   - `dedupeKey = "retry:<original.id>:<idempotencyKey>"`，无 key 时每次确认只创建一个新 run；
   - 不修改原 run，不删除原步骤输出。
2. 在 `bridge.py` 增加 `POST /workflows/runs/<runId>/retry`；更新 `web/src/api/client.ts`，并在 `WorkflowsPanel.tsx` 的失败运行详情里增加确认层与 `retryOf` 链接。
3. `WorkflowsPanel` 改布局：
   - Tabs：`待处理(n)` / `运行(n)` / `定义(n)`；
   - 运行列表状态 chip、日期分组、成功折叠；
   - 点击运行打开 `WorkflowRunDrawer`（可先在 `WorkflowsPanel.tsx` 内实现，避免为 v1.87 过度拆文件）；请求 `api.getWorkflowRun(run.id)`，展示 step status、attempts、recoveryCount、exitCode、output、error、children；
   - 待处理 Tab 抽取共享 `WorkflowAskCard`，Inbox 也复用它。
4. 保留 `create/edit` 表单与 JSON 模式；将 JSON 区域降级为可展开高级区，不改变后端定义的校验规则。
5. 验收时用真实 bridge 创建 `ask -> code` 或 `code(fail)` 流程，在浏览器里验证待处理默认页、失败 run 详情、重试确认、新 run 的 `retryOf`。

#### 阶段 D：统一 Attention 与通知

1. 新建 `attentionSources.ts`，先只做纯数据转换：
   - `run` 来源：把 `collectAttention(transcript)` 映射为 `AttentionItem`；
   - `workflows` 来源：`listWorkflowAsks()` 映射为 `workflow_ask`；
   - `automations` 来源：`listAutomationRuns({limit:20})` 仅把 `status === 'failed'` 映射为 `automation_failure`；
   - `sessions` 来源：复用 `notifications.ts` 或抽出 `pendingPermissionRequestIds` 的公共实现，避免两份判断逻辑漂移。
2. 新建一个轻量 hook（例如 `web/src/hooks/useAttentionCenter.ts`）负责刷新这些只读源，`Promise.allSettled` 并把 `source / status / error` 返回给 App；轮询采用可见页面 10-15 秒或跟随现有 poll scheduler，不对每个 session 发无限请求。
3. `App.tsx` 将 `workflowAsks` 和 `attentionSnapshot` 传给 `NeedsYouInbox`、`NextActionCenter` 和通知 effect。通知 effect 替换为 `collectAllLocalNotificationCandidates`，并保留原有 `seenNotificationKeysRef`、`visibilityState === "visible"`、`permission === "granted"` 策略。
4. `NeedsYouInbox` 用 `sources` 分组和筛选；为 partial 添加来源级错误与 `重试`；WorkflowAsk 用现有 `api.resolveWorkflowAsk`；自动化失败只做“打开自动化/重新运行”，不自动重跑。
5. 先在单元测试中锁定“同 key 只通知一次”“partial 不显示伪总数”“隐藏页面不创建 Notification”，再做真实浏览器 E2E。

#### 阶段 E：验收与收尾

1. 单元 / 集成：
   - Python：新增 bridge runtime / plugin 路由测试、workflow retry 测试、automations 回归；
   - Vitest：生态中心、工作流、Needs You、notifications、NextActionCenter 的纯函数与组件四态测试。
2. 真实浏览器：
   - 启动临时 bridge，使用真实文件系统创建测试 MCP stdio 脚本与本地插件目录 / zip；
   - 真实页面执行：MCP 初始 stopped -> start（即时 loading、成功、重复点击无效）-> stop confirm（proof）-> 日志查看 -> 注入失败 -> retry；
   - 真实页面执行：插件安装成功/失败重试 -> 停用 -> 卸载 -> 再安装幂等；
   - 真实页面执行：Workflow 产生 ask 与失败 run -> Inbox 处理 / Workflows 详情 / retry -> 通知仅出现一次；
   - 视口：1440x1000、1024x768、390x844，检查无水平 overflow、文字不遮挡、状态点/按钮/抽屉可操作；
   - 截图保存到 `docs/screenshots/v1.87/`，并在测试报告中逐张记录路径、视口、状态和请求结果。
3. 常用回归命令（实现阶段执行，按项目当前环境为准）：

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -v

export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH"
cd web
pnpm typecheck
pnpm exec vitest run
node tests/e2e/real-bridge-ecosystem-runtime.mjs
node tests/e2e/real-bridge-workflows-attention.mjs
```

### 11.5 验收清单

#### 功能验收

- [ ] `GET /extensions/catalog` 仍返回原有 `mcpServers / skills / plugins`，新增字段不破坏旧客户端；
- [ ] `mcp_runtime.py` 的 start/stop/restart 路由只接受浏览器会话，stdio 失败/停止证明缺失时不假装成功；
- [ ] `plugins.py` 的安装/启停/卸载通过 bridge 可见，重复安装幂等，路径遍历、symlink、zip bomb 和版本冲突均被拒绝且 UI 可解释；
- [ ] MCP 状态与日志中不出现 env/header secret；日志截断仍不超过 64KB；
- [ ] 工作流 retry 只对 failed/timed_out 开放，按原 run 快照创建新 run，原记录保留，重复键不重复创建；
- [ ] Workflows 运行详情显示 step output/error/attempts/recoveryCount，长列表不会隐藏失败；
- [ ] NeedsYou 汇总 gate、waiting worker、workflow ask、automation failure、session permission 时跨源 key 去重；
- [ ] 任一 attention source 失败时 UI 明确显示 partial 和可重试入口，不把缺失来源算成 0；
- [ ] 浏览器通知与 Inbox 使用同一候选集合；同一 key 多面板出现时只发一次。

#### 四态与重复操作验收

对 MCP start/stop/test/log refresh、插件 install/toggle/uninstall、Workflow retry、WorkflowAsk submit、Gate resolve、Failed Worker retry 逐一验证：

1. 初始：可操作按钮可用，状态文字与真实后端一致；
2. 处理中：点击后立即出现按键级 `...中` / spinner / `aria-busy` / disabled，不等待刷新结束才变化；
3. 成功：文字、颜色/类名、状态徽标、列表/详情数据同步更新，成功态来自后端结果而非仅本地乐观假设；
4. 失败/重试：保留输入或上下文，显示脱敏错误和可点击 `重试`；重试以同一意图键发出，处理中重复点击不产生第二次请求或多条记录。

#### 证据验收

- [ ] Python 单元 + 真实 bridge 集成测试通过，记录完整命令与结果；
- [ ] Vitest 组件/纯函数测试通过，覆盖所有新状态和错误 code；
- [ ] 真实浏览器 E2E 使用生产页面和真实 bridge，不使用 mock handler 替代关键链路；
- [ ] 桌面 1440x1000、1024x768，移动 390x844 截图均有，且截图对应操作前后状态；
- [ ] 代码 diff 只落在 §11.3 文件边界内；如发现边界外文件必要，先更新计划并评审。

### 11.6 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 把 registry `enabled` 误当进程运行态 | 用户以为系统在运行，实际上没有进程；或停用后残留进程 | UI 分两列状态；stdio disable/delete 先 stop 再写配置；stopProof 不确认则 409 且不改配置 |
| MCP 健康证明被夸大 | “HTTP 200”或“PID alive”被标成“MCP 可用” | 文案按证明强度：`进程存活（身份已核验）` / `HTTP 可达`，不直接显示 `Verified`，除非未来真正完成 MCP initialize/tool test |
| 旧健康结果或慢请求覆盖新状态 | 错误显示绿色，用户操作错判 | 前端每次 probe 生成 `checkId`；后端返回 `checkedAt`；只在当前检查匹配时更新 |
| 插件安装安全边界被新 UI 绕过 | 任意路径/压缩包触发读写越界 | 路由只委托 `plugins.py` 的既有校验，不接受远程 URL/命令，不执行 `entry`；测试所有拒绝路径 |
| 工作流 retry 造成副作用重复 | 外部写操作被执行两次 | 只允许用户明确确认后执行；UI 明示“按原快照重新执行”；不接受自动 retry；后端记录 `retryOf` 与幂等键；对 code 步骤继续遵循原有 `maxRetries` / 幂等约束 |
| Inbox 来源多导致请求风暴或部分失败 | 页面卡顿、总数错误、漏报待处理 | `Promise.allSettled` + 单源短超时 + 可见页面轮询；partial 不报伪总数；按来源独立重试；设置最大 session/run 采样窗口 |
| 通知噪音与重复 | 用户关闭通知，真正阻塞被忽略 | 统一候选、seen keys、聚焦/dev 可见门槛、通用正文；按来源可过滤；重要阻塞优先显示在 Inbox 而非继续弹通知 |
| 真实浏览器测试受 LaunchServices 影响 | 浏览器崩溃，证据不可复核 | 遵守项目约定使用 `~/.local/bin/crshot` 或项目已有的真实浏览器 E2E 启动方式；不在沙箱里直接启动 `.app`；保存日志和截图路径 |
| 文档和实现再次漂移 | 生态中心边界说明与代码不一致 | 实现阶段同步更新 `docs/ECOSYSTEM.md`、`docs/WORKFLOWS.md`、`docs/MCP.md`；把 `localPlugins`、runtime 路由和 retry 契约写进验收示例 |

---

## 12. 最终建议

### v1.87 必须做

1. **生态中心接线**：MCP runtime 状态/健康/日志/启停与 local plugin 管理进入 `EcosystemPanel`；`bridge.py` 补齐路由；不扩展远程安装。
2. **工作流执行优先**：WorkflowsPanel 改 Tab 顺序、运行筛选/折叠/详情抽屉、WorkflowAsk 共享卡片、失败 run 显式 retry。
3. **统一 Needs You**：新增 `attentionSources` 聚合，NeedsYouInbox、NextActionCenter 和浏览器通知消费同一个去重后的 snapshot；`App.tsx` 从只监听 transcript 改为消费多源。
4. **真实四态回归**：每个新增/改造控件在真实浏览器 + 真实 bridge 上完成初始、处理中、成功、失败/重试验证，并留截图。

### 可以延后到 v1.88+

- MCP 工具级 `Automatic / Ask First / Excluded` 编辑；
- 插件远程 Marketplace、版本更新、签名源和插件执行沙箱；
- Workflow 可视化节点编辑器、任意表达式、循环和嵌套并行；
- Web Push / Service Worker / 邮件与 Slack 通知通道；
- 自动化 Webhook 的 PR / GitHub Actions / Linear 等外部连接器；
- 全局服务端 Inbox 分页 API（在本地页面多源聚合稳定后再做）。

### 一句话判断

Agent Office 不缺“能跑的底层模块”，缺的是把运行时真实状态、失败恢复和人工待办放到用户眼前的一致界面；v1.87 的价值应是把 `mcp_runtime.py`、`plugins.py`、`workflows.py` 和 `notifications.ts` 已经写好的能力接成一条可信的体验链路。
