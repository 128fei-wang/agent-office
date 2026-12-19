# GitHub 对标调研 B：Agent 安装登录、Provider 配置、权限审批与审计

> 调研日期：2026-12-19（Asia/Shanghai）  
> 目标版本：Agent Office v1.87 体验打磨  
> 交付范围：只读调研 + 可执行实现计划；本文不修改产品代码

## 1. 结论摘要

1. **Agent Office 的基础实现并不落后**：已有真实 Provider 连通性测试、`0600` 配置落盘、界面密钥脱敏、主会话逐次审批、`allow_always`、检查点、恢复会话和提交前敏感文件拦截。v1.87 的重点不是重造一套 Agent，而是补齐“可理解、可撤销、可恢复、可审计”的体验闭环。
2. **最需要立即修的三处缺口**：
   - `测试连接` 当前只测已保存配置，不测表单里的草稿；修改 Base URL 时 UI 也没有提交 `confirmBaseUrlChange` 的明确确认入口。
   - `allow_always` 只按工具名写入内存集合（例如整个 `Bash` 或整个 `Edit`），范围过宽且不可查看、不可撤销、重启即丢失。
   - Provider API Key 会被写入 `owner-spec.json` 所在的会话启动链路；虽然文件是 `0600` 且启动后删除，但仍不应让长期密钥短暂落到会话目录。
3. **运行中切换模型/权限不能做成“看似切了”**：当前 `agent_chat_host.py` 的 Codex 路径没有使用所选 `permissionMode`，Claude 路径把权限和模型固化在子进程启动参数里。v1.87 应明确“下一回合生效”，绝不在回合中或等待审批时杀进程。
4. **`allow_always` 应改成有作用域的规则**：参考 Continue、Goose、Kilo Code，至少区分“本次 / 本会话 / 本项目 / 全局”，保存规范化后的资源范围，而不是裸工具名。敏感路径、工作区外访问、沙箱升级和不可稳定切分的 Shell 命令禁止持久化放行。
5. **审计必须独立于聊天事件**：6 个对标项目里没有一个同时提供完整的本地审批审计实现；Goose 的权限存储、Kilo Code 的 pending 恢复、Cline 的拒绝原因和 OpenHands 的完整 transcript 分页最值得组合借鉴，但 Agent Office 需要自己设计追加式权限审计。
6. **应用内安装/登录要做“可信引导”，不要伪造成功**：Cline 直接把安装命令放进终端；OpenHands/Goose/Kilo Code 的 OAuth 状态机更适合参考。v1.87 应先提供真实登录状态探测、显式确认的登录流程和官方安装入口；不执行不可见的 `curl | bash`，也不在检测失败时把状态写成“可用”。

## 2. 调研范围与方法

### 2.1 读取方式

- 通过 GitHub REST API 获取仓库默认分支、当前提交 SHA 与递归目录树。
- 通过 `raw.githubusercontent.com/<owner>/<repo>/<commit>/<path>` 按固定提交读取关键源码，避免调研期间默认分支移动导致引用漂移。
- 只把实际读过的源码路径写入本文；未读取的后端实现不根据目录名推断功能。
- GitHub API 自动跟随了两处仓库迁移：
  - `All-Hands-AI/OpenHands` -> `OpenHands/OpenHands`
  - `block/goose` -> `aaif-goose/goose`

### 2.2 项目与固定版本

| 项目 | GitHub 链接（固定提交） | 默认分支 SHA | 提交日期（UTC） | 结构特征 |
|---|---|---|---|---|
| OpenHands | https://github.com/OpenHands/OpenHands/tree/4e5ed2c921d359e05252a5673d521d269f55142a | `4e5ed2c921d359e05252a5673d521d269f55142a` | 2026-12-19 | React 前端 + Agent Server/ACP；连接、Profile、Secret 分层清楚 |
| Cline | https://github.com/cline/cline/tree/9989d14323e87ca176c90916100e9437751b9129 | `9989d14323e87ca176c90916100e9437751b9129` | 2026-12-16 | VS Code/CLI/Desktop + SDK；自动批准设置、OAuth、工具审批完整 |
| Roo Code | https://github.com/RooCodeInc/Roo-Code/tree/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16 | `b867ec9145750d0ae1ff7f02d35406e9bf2a0b16` | 2026-05-15 | Cline 系 VS Code 架构；配置 Profile、自动批准预算上限突出 |
| Continue | https://github.com/continuedev/continue/tree/5522c6f44ca0ac3528b37244818fbfa39b5af470 | `5522c6f44ca0ac3528b37244818fbfa39b5af470` | 2026-07-21 | IDE + CLI + Core；权限规则引擎、YAML 策略与模式切换最完整 |
| Goose | https://github.com/aaif-goose/goose/tree/d7dcf763dfddd8e2fe123320fcee593c555406e6 | `d7dcf763dfddd8e2fe123320fcee593c555406e6` | 2026-12-18 | Rust Core + ACP + Desktop；系统钥匙串、权限存储、安全检查与运行中切模型突出 |
| Kilo Code | https://github.com/Kilo-Org/kilocode/tree/70926543a6f5354e2205e538db49d630887af953 | `70926543a6f5354e2205e538db49d630887af953` | 2026-12-19 | 多 IDE/CLI 单一仓库；权限规则、受保护路径、pending 恢复与 stale 回复处理最细 |

## 3. Agent Office 现状基线

本节只基于当前工作树中实际读取的代码。

### 3.1 Agent 检测与启动

- `local_agents.py:63-160` 内置 Claude Code、Codex、Gemini CLI、OpenCode、Aider、Goose、Cursor Agent 的命令模板和能力表。
- `local_agents.py:756-775`、`local_agents.py:834-846` 仅通过 `--version` 探测可执行文件、版本和可运行性；没有读取登录状态，也没有安装或登录动作。
- `agent_chat.py:188-242` 只把 Claude Code 与 Codex CLI 暴露给主会话；未找到时返回固定的“请先安装并登录后点击刷新检查”，`installHint` 也只是说明文字。
- `web/src/components/mainsession/MainSessionSetupPanel.tsx:342-416` 展示“可用 / 不可用 / 未安装”、版本、脱敏路径和原因；明确写着“本面板不会执行安装或登录命令”。
- `web/src/components/mainsession/setupUtils.ts:130-160` 会把英文原因归为安装、登录、版本、权限四类，但后端本身并不提供结构化登录状态。

**判断**：当前是“二进制检测器”，不是“Agent 就绪管理器”。

### 3.2 Provider 配置与密钥边界

- `bridge.py:567-744` 定义 Provider 目录（NVIDIA、豆包、DeepSeek、OpenAI、Anthropic、Gemini、Kimi、Qwen、Ollama、WorkBuddy 等），记录协议、默认 Base URL、模型、环境变量和 `keyOptional`。
- `bridge.py:803-897` 合并文件配置、环境变量与默认值；`provider_public()` 删除 `apiKey`，只返回 `configured`、`keySource`、`detected` 等公开标志。
- `bridge.py:920-944` 以临时文件 + `fsync` + `os.replace` 原子写入，最终权限 `0600`；`bridge.py:959-1080` 先校验并发送真实 `Reply with exactly: OK` 请求，成功后才持久化。
- Base URL 安全闸门已存在：`bridge.py:1006-1017` 在“已存密钥且目标地址变化”时，要求 `confirmBaseUrlChange=true`，否则拒绝把密钥发往新主机；非 localhost 的 HTTP 地址也会被拒绝。
- 前端 `MainSessionSetupPanel.tsx:183-300` 有保存/测试的防重复状态、草稿输入、清空密钥确认和 `aria-busy`；`setupUtils.ts:390-432` 负责 Base URL 校验和掩码。
- 但 `handleTestConnection()` 调用 `api.testProvider(providerId, {})`，`bridge.py:20559-20575` 的 `/providers/<id>/test` 只读取已保存配置。草稿中的新 Key、新 Base URL 或新模型不会参与测试。
- `setupUtils.ts:414-430` 的 `buildConfigurePayload()` 不产生 `confirmBaseUrlChange`，所以 UI 遇到 Base URL 改动时只能显示“请确认目标地址或先清空密钥”，无法在表单内完成确认。
- `agent_chat.py:495-523` 的 `_build_spec()` 将 `_provider_env(record)` 放进 `owner-spec.json`；`agent_chat.py:525-563` 以 `0600` 写入并在启动后由宿主删除。密钥仍短暂地出现在会话目录文件中。

**判断**：服务端连接测试与写盘保护是优点；草稿测试、地址变更 UX 和会话启动链路的密钥落盘需要修。

### 3.3 权限模式与逐次审批

- `agent_chat.py:24-26` 主会话权限模式为 `supervised`、`auto-edits`、`auto`；`local_agents.py:673-702` 对 Worker 命令做权限重写，但 `agent_chat_host.py:306-350` 是主会话自身的启动参数。
- `agent_chat_host.py:306-334` 把 Claude 模式映射为 `manual` / `acceptEdits` / `auto`；`agent_chat_host.py:336-350` 的 Codex 参数固定使用 `--sandbox workspace-write`，没有根据 `self.permission_mode` 改写。这是“UI 选了但未真正应用”的风险。
- `agent_chat_host.py:635-673` 解析 Claude `control_request/can_use_tool`，生成 `permission_request` 事件；`171` 行 `always_allow` 是内存集合，`871-908` 行 `allow_always` 只把 `toolName` 加入该集合，因此会放行该工具之后的所有同类调用。
- `SessionThread.tsx:83-222` 的审批卡已经具备：处理中禁用、提交中文本、`aria-busy`、失败提示和重试、查看输入 JSON、已处理后的轻量状态行。`MainSessionView.tsx:660-685` 还有按 `sessionId:requestId` 的防重复集合。
- 审批事件和普通聊天/工具事件写入同一份 `events.jsonl`（`agent_chat_host.py:219-244`），最多保留 6000 条；事件会随会话恢复重新加载，但没有独立审计、哈希链、作用域或撤销记录。
- 现有 `allow_always` 没有任何“仅本次 / 本会话 / 本项目 / 全局”选择，也没有对 `.env`、密钥文件、工作区外路径或危险 Shell 命令的持久化禁令。

**判断**：逐次审批的基础交互不错；`allow_always` 过宽，恢复证据与审计不足，Codex 权限模式没有闭环。

### 3.4 运行中切换与恢复

- `agent_chat.py:813-879` 只有消息、审批、打断、停止、恢复；没有修改模型、Effort 或权限模式的接口。
- `MainSessionView.tsx:1360-1380` 和 `1560-1575` 仅以文本展示权限、模型和 Effort，不是可操作控件。
- `agent_chat_host.py:336-425` 的 Codex 每回合重新启动进程，理论上最容易应用下一回合设置；Claude 路径在 `353-377` 行启动长期进程，需要“回合间重启并 `--resume`”才能可靠切换。

**判断**：v1.87 应做“下一回合生效”的可操作切换，而不是伪装成热切换。

### 3.5 核心缺口

| 缺口 | 现有证据 | 用户影响 |
|---|---|---|
| 看不到真实登录状态 | `local_agents.py:756-775` 只查版本；`MainSessionSetupPanel.tsx:400-415` 只引导手动登录 | 用户反复刷新仍不知道是未安装、未登录还是权限错误 |
| 草稿不能测、地址变更不能就地确认 | `MainSessionSetupPanel.tsx:276-300`、`bridge.py:20559-20575` | 配置体验割裂，容易先清空密钥再重填 |
| `allow_always` 范围过宽 | `agent_chat_host.py:171, 871-905` | 一次放行 Bash 等于放行本会话所有 Bash |
| 运行中控制缺失 | `agent_chat.py:1173-1239` 无 settings 路由；UI 仅展示文本 | 用户必须停止/新建会话，破坏连续工作 |
| 权限审计与聊天事件耦合 | `agent_chat_host.py:219-244`、`agent_chat.py:969-997` | 无法按决策/规则/作用域查询，也无法可信解释自动放行 |
| Provider 密钥短暂进入会话文件 | `agent_chat.py:495-523, 525-563` | 扩大密钥暴露面，不利于“不落盘密钥”目标 |

## 4. 分项目对标

## 4.1 OpenHands

- 仓库：https://github.com/OpenHands/OpenHands
- 提交：`4e5ed2c921d359e05252a5673d521d269f55142a`
- 重点读取目录：`src/api/`、`src/components/features/settings/`、`src/components/features/backends/`、`src/components/features/onboarding/`、`src/components/features/chat/`、`src/hooks/mutation/`、`src/utils/`、`.agents/skills/verify-openhands/references/feature-map/`

关键文件：

- [`src/api/provider-connections-service/provider-connections-service.api.ts`](https://github.com/OpenHands/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/provider-connections-service/provider-connections-service.api.ts)
- [`src/components/features/settings/llm-profiles/provider-connection-modal.tsx`](https://github.com/OpenHands/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/settings/llm-profiles/provider-connection-modal.tsx)
- [`src/hooks/use-device-flow.ts`](https://github.com/OpenHands/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/hooks/use-device-flow.ts) 与 [`src/components/features/backends/device-flow-auth.tsx`](https://github.com/OpenHands/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/backends/device-flow-auth.tsx)
- [`src/api/secrets-service.ts`](https://github.com/OpenHands/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/api/secrets-service.ts)、[`src/components/features/settings/secrets-settings/secret-form.tsx`](https://github.com/OpenHands/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/features/settings/secrets-settings/secret-form.tsx)
- [`src/hooks/mutation/use-switch-llm-profile.ts`](https://github.com/OpenHands/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/hooks/mutation/use-switch-llm-profile.ts)
- [`src/components/shared/buttons/conversation-confirmation-buttons.tsx`](https://github.com/OpenHands/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/components/shared/buttons/conversation-confirmation-buttons.tsx)
- [`src/utils/transcript-export/load-complete-events.ts`](https://github.com/OpenHands/OpenHands/blob/4e5ed2c921d359e05252a5673d521d269f55142a/src/utils/transcript-export/load-complete-events.ts)

### 真实结构

**数据模型与接口**

- `ProviderConnection` 是共享凭据：`id`、`display_name`、`provider`、可选 `base_url`、`api_key_set`，不向浏览器返回密钥；多个 LLM Profile 通过 `connection id` 引用它，而不是每个模型复制一份 Key。
- `ProviderConnectionsService` 对本地 Agent Server 走 `/api/llm/provider-connections` 的 CRUD，对 Cloud 后端走组织级路径；这体现了“UI 不感知后端路由细节”的分层。
- 自定义 Secret 通过 `/api/settings/secrets` 管理；列表只返回名称和描述，`secrets-service.ts:28-45` 明确“names and descriptions only, no values”，更新时可省略 `value` 以保留旧值。
- 设备登录状态机是 `idle -> starting -> awaiting_authorization -> success/error`（`use-device-flow.ts:15-28`）；支持取消、错误码和用户码回退。
- 会话模型切换调用 Agent Server 的 `switchProfile(conversationId, profileName)`，成功后写入当前会话的模型切换消息并持久化 Profile 身份；失败时使用针对该次切换的 toast，不静默回退。

**前端组件与状态流**

- Provider 连接弹窗把名称、Provider、API Key、Base URL 分成独立字段；只有名称、Provider、Key 校验通过才允许提交，并显示提交中状态。
- 设备登录组件在 `awaiting_authorization` 时展示浏览器打开状态、用户码、取消按钮；弹窗或组件卸载时关闭临时窗口，成功只把 Key 传给父回调而不长期展示。
- Secret 表单把“值”作为密码输入；重新挂载时若保存仍在进行，通过外部 mutation key 保持保存按钮禁用，防止虚拟列表重挂载造成双写。
- 会话确认条不是独立弹窗：它固定取最后一条待确认 Agent Action，显示风险提示，用 `submittedEventIds` 防止重复提交，并支持 `Cmd/Ctrl+Enter` 确认和 `Shift+Cmd/Ctrl+Backspace` 拒绝。高风险 Action 会显示 `RiskAlert`。
- 审批 API 只传 `accept: boolean`，所以 OpenHands 的确认流没有 `allow_always`；它用“当前状态 + 风险 + 防重复”而不是扩权规则来保证安全。

**审计、恢复与安全**

- `redactCustomSecrets.ts` 在渲染前再次遮蔽 `<CUSTOM_SECRETS>` 块里未遮罩的值，作为后端遮罩失效时的防御性兜底。
- `loadCompleteTranscriptEvents()` 以事件 ID 去重，分页取历史并与 live store 合并；如果无法证明历史完整，会直接抛错而不是导出残缺 transcript。
- 仓库内的验证文档（`.agents/skills/verify-openhands/references/feature-map/F14-secrets.md`）记录了密文密钥与 `encryption-key` 不匹配时拒绝写入、旧值保持不变和 UI 保留表单重试的行为；本次直接核对的是前端/API 的“不返回密钥、值不回显、请求卡不把值写入事件”边界。

### 可借鉴

- “共享 Provider Connection”与“LLM Profile”分离，适合 Agent Office 后续把 API Key、Base URL 和模型配置解耦。
- 设备登录状态机与取消/回退策略可直接用于 Agent CLI 登录。
- 运行中切换成功后把一条人类可读的切换消息锚定到原事件位置，同时保留失败时的专项错误。
- Secret 请求卡在聊天内就地填写、保存后立即生效，且不把值写入事件；对“Agent 提示缺少密钥”的场景很合适。
- transcript 分页宁可明确失败也不悄悄导出不完整内容，可用于权限审计分页。

### 不适用或不应照抄

- OpenHands 的 Cloud/组织级 Provider Connection 需要账号体系，Agent Office 是本地单用户工具，不应为此引入云代理。
- 它的确认接口只有 `accept/deny`，没有可撤销的持久规则；Agent Office 已有 `allow_always` 需求，不能只照搬二元确认。
- 前端代码不负责密钥最终加密存储，Agent Office 不能据此假设“服务端已处理”而放松本地边界。

### 映射到 Agent Office

- `ProviderConnection` 的思路映射到 `bridge.py` 的 Provider 目录与 `provider_public()`：继续保留服务端解析密钥、公开视图只给标志。
- `useSwitchLlmProfile` 的“会话级切换 + 结果消息锚点”映射到新的 `agent_chat_host.py` runtime settings 流程和 `MainSessionView.tsx` 的头部控件。
- 设备登录状态机映射到 `MainSessionSetupPanel.tsx` 的 Agent 登录区和 `/agent-sessions/setup-jobs`。
- `loadCompleteTranscriptEvents` 的完整性思路映射到权限审计分页，而不是复用被截断的 `events.jsonl` 读取。

## 4.2 Cline

- 仓库：https://github.com/cline/cline
- 提交：`9989d14323e87ca176c90916100e9437751b9129`
- 重点读取目录：`apps/vscode/src/core/`、`apps/vscode/src/sdk/`、`apps/vscode/src/integrations/`、`apps/vscode/webview-ui/src/components/`、`apps/cli/src/`、`apps/examples/desktop-app/`、`sdk/packages/core/src/runtime/tools/`

关键文件：

- [`apps/vscode/src/core/controller/state/checkCliInstallation.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/core/controller/state/checkCliInstallation.ts) 与 [`installClineCli.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/core/controller/state/installClineCli.ts)
- [`apps/vscode/src/sdk/auth-service.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/sdk/auth-service.ts)、[`apps/vscode/src/integrations/openai-codex/oauth.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/integrations/openai-codex/oauth.ts)
- [`apps/vscode/src/core/controller/models/writeProviderConfig.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/core/controller/models/writeProviderConfig.ts)、[`readProviderConfig.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/core/controller/models/readProviderConfig.ts)、[`resolveProviderModels.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/core/controller/models/resolveProviderModels.ts)
- [`apps/vscode/src/core/storage/StateManager.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/core/storage/StateManager.ts)
- [`apps/vscode/src/shared/AutoApprovalSettings.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/shared/AutoApprovalSettings.ts)、[`updateAutoApprovalSettings.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/core/controller/state/updateAutoApprovalSettings.ts)
- [`apps/vscode/webview-ui/src/components/chat/auto-approve-menu/AutoApproveModal.tsx`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/webview-ui/src/components/chat/auto-approve-menu/AutoApproveModal.tsx)
- [`apps/examples/desktop-app/webview/components/views/chat/messages/tool-approval-panel.tsx`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/examples/desktop-app/webview/components/views/chat/messages/tool-approval-panel.tsx)
- [`apps/cli/src/acp/permissions.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/cli/src/acp/permissions.ts)、[`apps/vscode/src/sdk/tool-approval-denial.ts`](https://github.com/cline/cline/blob/9989d14323e87ca176c90916100e9437751b9129/apps/vscode/src/sdk/tool-approval-denial.ts)

### 真实结构

**数据模型与接口**

- `AutoApprovalSettings` 是“按动作的布尔配置”：`readFiles`、`editFiles`、`executeSafeCommands`、`useBrowser`、`useMcp`，带单调递增 `version`；`updateAutoApprovalSettings.ts:11-37` 只接受更高版本，并同时写入全局状态与当前 task 覆盖，避免两个 webview 并发更新互相覆盖。
- Cline 的 Provider 配置读写 API 通过 `toRedactedProviderConfigResponse()` 返回响应；模型列表由 `resolveModels` 向 Provider Catalog 动态解析，不在 webview 静态硬编码。
- Provider 状态与 Secret 分开持久化：`StateManager.ts:433-461` 按 `isSecretKey` 将 API 配置拆成 settings 与 secrets，`682-691` 单独批量写 secrets；TS 层不把密钥混进普通 global state 对象。
- OAuth（OpenAI Codex）使用 PKCE、`state`、固定本地回调端口 `1455`，对端口占用、超时和回调解析都有显式失败路径；刷新令牌用 `_refreshPromise` 做 single-flight，只有 `invalid_grant`/撤销类错误才清空凭据，瞬时网络错误保留凭据以便重试。
- 桌面审批 IPC 以 `sessionId + 规范化 requestId` 写请求/决策文件并轮询，默认 5 分钟超时，结束时清理文件；这是跨进程传输方式，不是长期规则存储。

**前端组件与状态流**

- 自动批准菜单按动作列出开关，点外部关闭；公共描述明确“这些动作不再询问批准”。没有把不安全的“全部允许”藏在默认流程里。
- 桌面 `ToolApprovalPanel` 以 `pendingActions[requestId]` 区分 approving/rejecting，以 `requestErrors[requestId]` 展示逐请求错误；`AgentApprovalCard` 在等待响应时显示对应状态，避免重复点击。
- `tool-approval-denial.ts:9-25` 对编辑类工具特别向模型说明“文件没有被修改”，并要求把用户反馈包装成 `<feedback>`，避免模型误以为编辑已生效并基于旧内容继续重试。
- ACP CLI 映射 `allow_once`、`allow_always`、`reject_once`（以及拒绝时的 `reject_always` 兼容）；在发出审批前先发 `tool_call_update(status: pending)`，决定后再更新为 `in_progress`/`failed`。

**审计、恢复与安全**

- OAuth 日志记录的是 token 哈希（`hashSecret(...)`），不打印原值；失败信息区分“刷新令牌失效”与“瞬时刷新失败”。
- CLI 安装只是由 Host 在终端执行 `npm install -g cline`，启动失败会弹错误；它没有后台安装进度、取消或重启恢复，属于“发起命令”而非完整安装管理。
- 没找到独立的权限审计日志模块；审批结果主要存在于 task 状态和 tool call 事件中，不是可查询的签名审计记录。

### 可借鉴

- 配置写入的 `version` 单调递增，适合 Agent Office 的 `autoApprovalSettings`、权限规则与 runtime settings 并发保护。
- Provider 配置响应强脱敏、模型列表动态解析，适合补强 `MainSessionSetupPanel.tsx` 的契约测试。
- OAuth single-flight 刷新与“区分永久失效/瞬时失败”的错误分类，适合 Agent 登录状态和 Provider 健康度。
- 逐请求 `pendingActions`/`requestErrors` 与“编辑被拒时明确告知文件未修改”的反馈文案。
- `allow_once` / `allow_always` 的 ACP 映射，便于统一 Claude、Codex 和未来 ACP Agent 的审批语义。

### 不适用或不应照抄

- 不把 `npm install -g cline` 这类直接执行模式复制到 Agent Office：Agent Office 需要先展示完整命令、来源与副作用，并处理无权限/网络失败/取消。
- 不采用文件轮询审批 IPC：Agent Office 已有 owner HTTP 通道，文件轮询会扩大状态一致性面。
- Cline 的自动批准默认值包含工具级宽泛放行（源码中 `executeAllCommands` 仍作为兼容字段），不能作为 Agent Office 的安全默认值。

### 映射到 Agent Office

- `AutoApprovalSettings.version` 映射到 `agent_permissions.py` 的规则版本和 `agent_chat.py` 的设置写入。
- `ToolApprovalPanel` 的逐请求状态映射到 `SessionThread.tsx` 的 `PermissionCard` 和 `MainSessionView.tsx` 的 pending 状态。
- `buildToolApprovalDenialReason()` 映射为 Agent Office 拒绝理由：编辑器拒绝必须明确“未写入”，并把用户可选反馈传给 Claude/Codex。
- 登录状态与 OAuth 错误分类映射到 `local_agents.py` 的新 `credentialState`，而不是仅靠“刷新检测”。

## 4.3 Roo Code

- 仓库：https://github.com/RooCodeInc/Roo-Code
- 提交：`b867ec9145750d0ae1ff7f02d35406e9bf2a0b16`
- 重点读取目录：`src/core/config/`、`src/core/auto-approval/`、`src/integrations/openai-codex/`、`packages/vscode-shim/src/storage/`、`webview-ui/src/components/chat/`、`webview-ui/src/components/settings/`、`webview-ui/src/context/`

关键文件：

- [`src/core/config/ProviderSettingsManager.ts`](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/src/core/config/ProviderSettingsManager.ts)
- [`webview-ui/src/components/settings/ApiConfigManager.tsx`](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/webview-ui/src/components/settings/ApiConfigManager.tsx) 与 [`webview-ui/src/components/chat/ApiConfigSelector.tsx`](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/webview-ui/src/components/chat/ApiConfigSelector.tsx)
- [`src/integrations/openai-codex/oauth.ts`](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/src/integrations/openai-codex/oauth.ts)
- [`packages/vscode-shim/src/storage/SecretStorage.ts`](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/packages/vscode-shim/src/storage/SecretStorage.ts)
- [`src/core/auto-approval/AutoApprovalHandler.ts`](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/src/core/auto-approval/AutoApprovalHandler.ts)
- [`webview-ui/src/components/chat/AutoApproveDropdown.tsx`](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/webview-ui/src/components/chat/AutoApproveDropdown.tsx)
- [`webview-ui/src/components/chat/BatchFilePermission.tsx`](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/webview-ui/src/components/chat/BatchFilePermission.tsx)
- [`webview-ui/src/context/ExtensionStateContext.tsx`](https://github.com/RooCodeInc/Roo-Code/blob/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/webview-ui/src/context/ExtensionStateContext.tsx)

### 真实结构

**数据模型与接口**

- `ProviderSettingsManager` 把多个 Provider Profile 存成一个 `providerProfiles` JSON，字段包括 `apiConfigs`、`currentApiConfigName`、`modeApiConfigs`、迁移版本；每个配置有稳定 `id`。
- `ProviderSettingsManager.ts:348-370` 保存前按 Provider 过滤字段，避免一个 Provider 的旧字段泄漏到另一个；`507-545` 导出前按当前 Provider Schema 过滤，并保留退役 Provider 的兼容字段。
- 读取/写入都经过 `context.secrets`（`secretsKey`，`569-659`），同时带文件锁；`activate()` 只改当前 Profile 名并返回配置，`modeApiConfigs` 把不同模式绑定到不同配置。
- `FileSecretStorage`（`packages/vscode-shim/src/storage/SecretStorage.ts:9-86`）是 VS Code 之外的 JSON 回退实现，文件权限收紧到仅用户可读；源码明确写着“**not encrypted like VSCode's SecretStorage**”，只适合开发或非关键密钥。生产宿主则应使用真实 Host `SecretStorage`。

**前端与状态流**

- `ApiConfigManager` 校验 Profile 名非空且不区分大小写去重；按组织 allow list 把不允许的 Provider/模型 Profile 禁用；仅剩一个 Profile 时禁止删除。
- `ApiConfigSelector` 在聊天区直接切换 Profile，支持搜索、置顶配置、当前项高亮和禁用状态；聊天和设置使用同一份 Profile 元数据。
- `AutoApproveDropdown` 把“总开关 + 每类动作 + 全选/全不选”放在一个弹层里；Trigger 会显示开启数量和全部/关闭状态，关闭总开关时子项不可操作。
- `AutoApprovalHandler` 在自动批准过程中检查 `allowedMaxRequests` 与 `allowedMaxCost`；达到阈值后调用 `askForApproval("auto_approval_max_req_reached", ...)` 请求用户放行，用户同意后从当前位置重置计数。
- `BatchFilePermission` 只负责将批量文件与可选的 `lineSnippet`/`isOutsideWorkspace` 展示为可点击路径；它接收 `onPermissionResponse` 但组件自身没有渲染确认按钮，实际响应由父级流程完成。不能把该文件误读为完整审批组件。

**审计、恢复与安全**

- OAuth 仍是 PKCE + `state` + 本地 1455 回调；刷新令牌 single-flight，只有明确的撤销/过期/invalid grant 才删除凭据；`FileSecretStorage` 明确标识非加密回退。
- 没找到独立权限审计模块；自动批准限流状态保存在 `AutoApprovalHandler` 实例字段中，重启会重置，不是审计日志。

### 可借鉴

- “Profile/模式绑定”思路可用于 Agent Office 的模型预设，但需避免把所有 Secret 混在一个大 JSON 中。
- Profile 名称唯一性、组织允许列表、不可删除最后一个配置等前端防错细节。
- `maxRequests`/`maxCost` 预算闸门非常适合 Agent Office 的 `auto` 模式：连续自动操作超过阈值时退回人工确认，而不是无限放行。
- 自动批准弹层的状态摘要（关闭/开启 N 项/全部）和全选/全不选交互，适合改进权限策略管理。

### 不适用或不应照抄

- 把整个 Provider Profile（包括所有 API Key）作为单个 secret blob 存储会降低可审计性和细粒度轮换能力；Agent Office 应把非密钥配置与密钥分开。
- `FileSecretStorage` 明文 JSON 只能作为非关键开发回退，不能作为 Agent Office 的密钥方案。
- 不应复制隐藏式自动批准默认值；预算阈值只是减速带，不是权限边界。

### 映射到 Agent Office

- `ProviderSettingsManager` 的 Profile/模式绑定可映射为 `bridge.py` 的 Provider Profile 列表及 `MainSessionSetupPanel.tsx` 的预设选择。
- `AutoApprovalHandler` 的请求数/成本阈值映射到 Agent Office 的新权限规则引擎：对 `auto-edits`/`auto` 会话增加“本次会话预算”或“连续自动批准上限”。
- Profile 校验与不允许项禁用可映射到 `setupUtils.ts` 的 Provider/Agent 能力过滤。

## 4.4 Continue

- 仓库：https://github.com/continuedev/continue
- 提交：`5522c6f44ca0ac3528b37244818fbfa39b5af470`
- 重点读取目录：`extensions/cli/src/`、`extensions/cli/src/permissions/`、`extensions/cli/src/services/`、`extensions/cli/src/ui/components/`、`extensions/vscode/src/stubs/`、`gui/src/components/OnboardingCard/`、`gui/src/context/`、`gui/src/pages/AddNewModel/`、`docs/cli/`

关键文件：

- [`extensions/cli/src/services/AuthService.ts`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/services/AuthService.ts)
- [`extensions/cli/src/onboarding.ts`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/onboarding.ts)
- [`gui/src/components/OnboardingCard/components/OnboardingProvidersTab.tsx`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/gui/src/components/OnboardingCard/components/OnboardingProvidersTab.tsx)
- [`extensions/vscode/src/stubs/SecretStorage.ts`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/vscode/src/stubs/SecretStorage.ts)
- [`extensions/cli/src/permissions/types.ts`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/permissions/types.ts)、[`permissionChecker.ts`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/permissions/permissionChecker.ts)、[`precedenceResolver.ts`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/permissions/precedenceResolver.ts)
- [`extensions/cli/src/permissions/policyWriter.ts`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/permissions/policyWriter.ts)、[`runtimeOverrides.ts`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/permissions/runtimeOverrides.ts)
- [`extensions/cli/src/services/ToolPermissionService.ts`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/services/ToolPermissionService.ts)
- [`extensions/cli/src/ui/components/ToolPermissionSelector.tsx`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/ui/components/ToolPermissionSelector.tsx)、[`ToolPermissionRequest.tsx`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/cli/src/ui/components/ToolPermissionRequest.tsx)
- [`docs/cli/tool-permissions.mdx`](https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/docs/cli/tool-permissions.mdx)

### 真实结构

**数据模型与接口**

- 权限只有三种基础结果：`allow`（直接运行）、`ask`（请求批准）、`exclude`（从 Agent 可见/可执行工具中排除），权限模式为 `normal` / `plan` / `auto`（`types.ts:3-31`）。
- 一条规则包含 `tool`（支持 `*`、`Bash(ls*)` 等模式）与可选 `argumentMatches`；`permissionChecker.ts:128-180` 按顺序匹配第一条规则，默认 `ask`；如果工具提供动态 `evaluateToolCallPolicy`，动态判定为 `disabled` 时具有绝对优先级，用户偏好不能覆盖。
- 权限来源优先级为：`--auto`/`--readonly` 模式覆盖 > CLI 参数 > `~/.continue/permissions.yaml` > 默认策略（`precedenceResolver.ts:33-59`）。
- `plan` 与 `auto` 是绝对模式覆盖：进入时保存 `originalPolicies`，切回 `normal` 再恢复用户策略（`ToolPermissionService.ts:283-357`）。
- `permissions.yaml` 是持久规则文件，由 TUI 的“Continue + don't ask again”写入；`policyWriter.ts:18-35` 对 Bash 仅取第一条命令并生成 `Bash(cmd*)`。

**前端与状态流**

- 审批选择器提供三项：`Continue`、`Continue + don't ask again`（创建策略）、`No, and tell Continue what to do differently`（拒绝并停止流，允许用户反馈）；支持 Tab / Shift+Tab / Esc / y / n 快捷键。
- 组件先展示工具名、参数预览和 `ToolPreview`；动态评估认为存在危险命令时显示“无论用户偏好如何，危险命令都会被阻止”的一次性提示。
- `ToolPermissionRequest` 在按键后立即把 `responded` 设为 `true` 并隐藏审批，先于回调执行，避免重复输入。
- 模式切换是 TUI 会话内操作；`ToolPermissionService` 明确区分模式规则与用户规则，避免切模式时丢掉自定义配置。

**Provider 与密钥**

- CLI 的 `AuthService` 当前是空实现：注释明确 `Hub/WorkOS auth has been removed`，`login()` 直接抛错，因此不能作为“应用内账号 OAuth”参考。
- CLI 首次引导会要求输入 Anthropic API Key、校验格式并写入 `~/.continue/config.yaml`，同时调用 `setConfigFilePermissions`；不是系统钥匙串。
- GUI Onboarding 只展示 OpenAI/Anthropic/Gemini 三个 Key 输入，任意一个非空即可点击 Connect；更多 Provider 走单独的 `AddModelForm`。
- VS Code 的 `SecretStorage` 采用 AES-256-GCM 加密本地缓存，加密密钥本身存放在 `vscode.SecretStorage`；这比明文 JSON 回退更安全，但仍不替代 OS keychain。
- 文档推荐配置通过 `${{ secrets.* }}` 引用密钥，而不是在模型配置里直接写明值；`providers.ts` 保存的是每类 Provider 的表单描述、模型包、Key 获取链接。

### 可借鉴

- `allow` / `ask` / `exclude` 三态与“动态安全判定不可被用户 allow 覆盖”是 Agent Office 的安全底层模型。
- 模式权限与用户权限分开保存，切回普通模式时恢复原策略，避免模式切换污染规则。
- “don't ask again”必须由后端从已展示的调用生成受控规则；不能再像当前 `policyWriter.ts` 那样把 `Bash(cmd args|pipe)` 直接放宽成 `Bash(cmd*)`。
- 拒绝时允许填写反馈并停止当前流，是比单纯 Deny 更好的恢复体验。

### 不适用或不应照抄

- CLI 的 Hub 登录已移除，且 Provider 引导把 API Key 直接写进 `config.yaml`；Agent Office 不应复制这种明文配置路径。
- `Bash(cmd*)` 规则过宽：只取命令首个 token 并匹配前缀，可能把未展示的后续参数/管道一起放行；Agent Office 保存规则时必须以规范化后的完整可执行模式为上限。
- 终端按键式交互和 ANSI 组件不能直接用于 React webview；应保留其状态机与规则模型，重做为可访问的 Web 控件。

### 映射到 Agent Office

- 三态结果映射为 `supervised` / `auto-edits` / `auto` 的底层策略，不直接把 `auto` 实现为“所有工具 allow”。
- 权限来源优先级映射到 `agent_permissions.py`：模式 > 会话规则 > 项目规则 > 用户规则 > 默认。
- `ToolPermissionSelector` 的三项交互映射到 `SessionThread.tsx`：允许一次 / 允许范围选择 / 拒绝并反馈。
- 动态危险命令不可覆盖的约束映射到 Agent Office 的 Shell 风险分类器；遇到无法切分的管道/重定向/命令替换时，不提供持久 allow。

## 4.5 Goose

- 仓库：https://github.com/aaif-goose/goose
- 提交：`d7dcf763dfddd8e2fe123320fcee593c555406e6`
- 重点读取目录：`crates/goose/src/config/`、`crates/goose/src/oauth/`、`crates/goose/src/providers/`、`crates/goose/src/permission/`、`crates/goose/src/agents/state_machine/`、`crates/oi-kit-agent/src/`、`crates/oi-kit-provider-types/src/`、`ui/desktop/src/`

关键文件：

- [`crates/goose/src/config/base.rs`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/config/base.rs)
- [`crates/goose/src/providers/provider_secrets.rs`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/providers/provider_secrets.rs)
- [`crates/goose/src/providers/provider_test.rs`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/providers/provider_test.rs)
- [`crates/goose/src/providers/oauth_device_flow.rs`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/providers/oauth_device_flow.rs)
- [`crates/goose/src/config/permission.rs`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/config/permission.rs)
- [`crates/goose/src/permission/permission_store.rs`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/permission/permission_store.rs)
- [`crates/goose/src/agents/state_machine/tool_approval.rs`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/agents/state_machine/tool_approval.rs)
- [`crates/goose/src/permission/permission_judge.rs`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/goose/src/permission/permission_judge.rs)
- [`crates/oi-kit-provider-types/src/request_log.rs`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/crates/oi-kit-provider-types/src/request_log.rs)
- [`ui/desktop/src/components/onboarding/ProviderConfigForm.tsx`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/onboarding/ProviderConfigForm.tsx)
- [`ui/desktop/src/components/settings/providers/modal/ProviderConfigurationModal.tsx`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/settings/providers/modal/ProviderConfigurationModal.tsx)
- [`ui/desktop/src/components/settings/models/subcomponents/SwitchModelModal.tsx`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/components/settings/models/subcomponents/SwitchModelModal.tsx)
- [`ui/desktop/src/acp/permissionRequests.ts`](https://github.com/aaif-goose/goose/blob/d7dcf763dfddd8e2fe123320fcee593c555406e6/ui/desktop/src/acp/permissionRequests.ts)

### 真实结构

**数据模型与接口**

- `Config` 的密钥存储采用系统钥匙串优先策略：`config/base.rs:82-96` 说明环境变量优先级高于系统 keyring，keyring 不可用或被 `GOOSE_DISABLE_KEYRING` 禁用时回退到 `secrets.yaml`；回退文件写入收紧到 `0600`，带进程锁和原子替换，解析符号链接目标后再落盘。
- `ProviderSecret` 公开模型包含 `provider`、`name`、`storage`、`expires_at`、`status`、`configured`、`has_secret`、`can_delete`、`can_configure`；不返回密钥值。拥有 refresh token 的 access token 不会被误判为“需重新登录”。
- `provider_test.rs:7-46` 真正创建 Provider 并发起一次流式请求，要求拿到首个事件；参数里还带一个示例只读工具，用来覆盖工具调用格式。
- 权限配置为 `always_allow` / `ask_before` / `never_allow` 三组工具名；`PermissionConfig.level()` 中 `never_allow` 优先级高于 `always_allow` 和 `ask_before`。配置以 YAML 持久化，带排他文件锁、临时文件 `fsync` 和原子替换。
- `ToolPermissionStore` 是另一层按“工具名 + 参数哈希”记录的轻量决策存储，包含 `allowed`、`context_hash`、`readable_context`、`timestamp`、可选 `expiry`；过期记录自动清理。这更接近审计数据模型，但仍是本地可变 JSON，不是不可篡改日志。
- `ToolApproval::check()` 先做工具安全检查，再分成 deny / allow / ask；对 `write` 工具在请求批准前先验证目标路径，无法验证时直接拒绝，而不是弹一个信息不完整的审批卡。
- `on_confirmation()` 把 `AlwaysAllow`/`AlwaysDeny` 落为 `PermissionLevel`；对内置 `write` 只在目标不变时保存“始终允许”，否则仍要求重新询问。

**前端与状态流**

- `ProviderConfigForm` 按 `uses_acp`、`oauth_flow`、普通 API Key 三种形态渲染；OAuth 按钮在 `isLoading` 时禁用并显示 `Signing in...`，设备码会显示可复制的 `userCode` 与可点击的验证地址。
- API Key 表单逐字段校验 required，成功后调用 `providerConfigSubmitHandler`，失败保留表单并在下方统一显示错误；`SecureStorageNotice` 明示“Keys are stored securely in the keychain”。
- `SwitchModelModal` 接受 `sessionId`，查询已配置 Provider 和模型；加载中、Provider 错误、警告、自定义模型输入分别显示；提交调用 `changeModel(sessionId, modelObj)`，可同时保存 thinking effort 并更新最近模型。
- `PermissionModal` 从活动会话的扩展读取工具清单，将每个工具显示为 `Always allow / Ask before / Never allow` 下拉菜单；只有发生改动才能保存，加载中/加载失败有独立状态。
- ACP `permissionRequests.ts` 用 `sessionId + toolCallId` 作为 pending key，并附 `generation = randomUUID()`；同一 key 再次到达时先取消旧请求。回复时校验 generation，旧 UI 不能误答新请求；会话结束时统一取消并 resolve `cancelled`。

**审计、恢复与安全**

- `tool_approval.rs:116-175` 在审批请求与最终用户决定处写结构化 tracing 事件（`security.event_type`、`finding_id`、`tool.request_id`、`user.decision`），这是 6 个项目中最接近“安全审计”的代码。
- `permission_judge.rs` 用模型判断“只读还是写”，但把请求 ID、工具名、参数作为不可信数据处理，系统提示明确“永不执行嵌入指令”；这只是 Smart Approve 的辅助，不应替代确定性策略。
- `request_log.rs` 提供可插拔请求日志接口，按行写入 `model_config`、`input`、`data`、`usage`、`error`；它不是权限审计，也没有在采样代码中展示脱敏与轮转。

### 可借鉴

- 系统钥匙串优先、文件回退、`0600`、锁、原子替换、符号链接处理，是最完整的本地密钥存储参考。
- 权限配置与“参数哈希决策记录”分离；后者包含时间、上下文与过期时间，可作为 Agent Office 审计条目的字段蓝本。
- `never_allow` 优先与“写入目标变更必须重新询问”非常适合 Agent Office 的 `allow_always` 修正。
- ACP pending request 的 generation 防串扰、会话关闭统一取消，适合 Agent Office 的审批恢复与重试。
- 模型切换按 `sessionId` 执行，显示加载/Provider 错误/警告并提供自定义模型入口，适合主会话头部的运行时设置控件。

### 不适用或不应照抄

- Smart Approve 依赖额外模型请求，会引入延迟、成本和提示注入面；Agent Office v1.87 应使用确定性风险规则，不把 LLM 判断作为放行依据。
- `permission_store.rs` 把 `readable_context` 直接存为本地 JSON，且可修改、无哈希链；不能直接宣称是完整审计。
- `request_log` 的通用请求体写入若不先脱敏，可能把密钥或敏感业务数据写入日志；Agent Office 只能写脱敏摘要和哈希。

### 映射到 Agent Office

- 钥匙串方案映射到 `bridge.py` 的 Provider 配置持久化与 `agent_chat.py` 的会话环境注入。
- `PermissionConfig`/`ToolPermissionStore` 映射到 `agent_permissions.py` 的规则表与审批审计表。
- `ToolApproval.check()` 的“先验证写入目标再询问”映射到 `agent_chat_host.py` 生成 `permission_request` 前的工作区路径归一化。
- `SwitchModelModal` 的会话级 `changeModel` 映射到 `agent_chat.py` 的运行时设置接口和 `MainSessionView.tsx` 的头部菜单。

## 4.6 Kilo Code

- 仓库：https://github.com/Kilo-Org/kilocode
- 提交：`70926543a6f5354e2205e538db49d630887af953`
- 重点读取目录：`packages/core/src/`、`packages/opencode/src/permission/`、`packages/opencode/src/kilocode/permission/`、`packages/kilo-vscode/src/kilo-provider/handlers/`、`packages/kilo-vscode/webview-ui/src/components/`、`packages/kilo-docs/pages/`

关键文件：

- [`packages/core/src/credential.ts`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/core/src/credential.ts)
- [`packages/core/src/credential/sql.ts`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/core/src/credential/sql.ts)
- [`packages/kilo-vscode/webview-ui/src/components/settings/ProviderConnectDialog.tsx`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/kilo-vscode/webview-ui/src/components/settings/ProviderConnectDialog.tsx)
- [`packages/kilo-vscode/webview-ui/src/components/settings/CustomProviderDialog.tsx`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/kilo-vscode/webview-ui/src/components/settings/CustomProviderDialog.tsx)
- [`packages/kilo-vscode/src/kilo-provider/handlers/auth.ts`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/kilo-vscode/src/kilo-provider/handlers/auth.ts)
- [`packages/opencode/src/permission/index.ts`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/opencode/src/permission/index.ts)
- [`packages/opencode/src/kilocode/permission/rule.ts`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/opencode/src/kilocode/permission/rule.ts)
- [`packages/kilo-vscode/src/kilo-provider/handlers/permission-handler.ts`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/kilo-vscode/src/kilo-provider/handlers/permission-handler.ts)
- [`packages/kilo-vscode/webview-ui/src/components/chat/PermissionDock.tsx`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/kilo-vscode/webview-ui/src/components/chat/PermissionDock.tsx)
- [`packages/kilo-vscode/webview-ui/src/components/settings/PermissionEditor.tsx`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/kilo-vscode/webview-ui/src/components/settings/PermissionEditor.tsx)
- [`packages/opencode/src/kilocode/permission/managed.ts`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/opencode/src/kilocode/permission/managed.ts)
- [`packages/kilo-docs/pages/customize/agent-permissions.md`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/kilo-docs/pages/customize/agent-permissions.md)
- [`packages/kilo-docs/pages/collaborate/enterprise/audit-logs.md`](https://github.com/Kilo-Org/kilocode/blob/70926543a6f5354e2205e538db49d630887af953/packages/kilo-docs/pages/collaborate/enterprise/audit-logs.md)

### 真实结构

**数据模型与接口**

- 凭据表 `CredentialTable` 包含 `id`、`integration_id`、`label`、`value(json)`、`connector_id`、`method_id`；`credential.ts:252-344` 支持进程级 `KILO_AUTH_CONTENT` 在 isolated workspace 覆盖宿主凭据且不持久化，写回兼容 `auth.json` 时使用 `0o600`。SQLite 表本身存 JSON 值，不是系统 keychain；与托管账号相关的高保护凭据通过 `protectedIntegration()` 排除在旧存储接口之外。
- 权限规则的数据模型是 `{permission, pattern, action: "allow" | "deny" | "ask"}`。`permission.ts:86-99` 和 `permission_index.ts:123-138` 都是“规则按配置顺序评估，**最后匹配者生效**，没有匹配时默认 `ask`”。
- `PermissionSaved` 按 `projectID` 持久化已记住的规则；`PermissionV2` 先看 agent/session 的硬规则，遇到显式 deny 直接阻止，否则再合并项目级 saved allow。
- Kilo 的 V1 扩展增加了受保护路径、`skillShell`、`sandboxEscalation`、组织/设备 managed policy 等 hardset：保护路径的 `allow` 会被改为 `ask`，`always` 会降级为 `once`；敏感 `skillShell`/`sandboxEscalation` 只在 `interactive === true` 且由真实人回答时才接受，非交互自动批准会被忽略。
- `permission_index.ts:394-424` 在接受前重新验证权限策略 revision/scope；策略在等待期间变化时会把 pending 请求标记为 stale 并拒绝，避免根据过期授权继续执行。

**前端与状态流**

- `ProviderConnectDialog` 以 phase 管理 `prompts` / `authorizing` / `connecting` / error；API Key 输入是 `type=password`、`autocomplete=off`、`spellcheck=false`；OAuth 自动模式会打开外部浏览器、显示用户码和 spinner，按钮在连接中禁用。
- `CustomProviderDialog` 对模型列表拉取做了 stale-response 取消：连接信息变化即作废旧请求；编辑已有 Provider 时只发送被改动的 Key，不把占位掩码误当新密钥。
- `PermissionDock` 展示命令、路径、MCP 输入、文件 diff、风险提示和可配置的规则行；拒绝采用两步：先显示可选反馈输入，再确认拒绝；所有按钮在 `responding` 时禁用。
- `PermissionEditor` 每个工具支持 `allow` / `ask` / `deny` 和逐 pattern 例外，并显示是否继承全局规则；这与“只选一个模式”相比更能解释最终生效原因。
- `permission-queue.ts` 按 permission id 做 upsert，窗口重连后不会为同一请求插入重复卡片。

**恢复与审计**

- `permission-handler.ts:55-91` 对一次性回复做有限重试；发送 `permission.reply` 成功还不算完成，必须用 `permission.list` 确认请求确实已消失。对找不到、暂时断网、规则已保存但回复丢失分别返回 `stale`/`error`，并在规则已落盘但回复未确认时不鼓励用户换答案重试。
- `fetchAndSendPendingPermissions()` 在 SSE 重连、加载会话消息和权限回复失败后，按工作目录向后台拉取 pending 列表，只转发属于当前 tracked session 且未在别处 claimed 的请求，并记录 directory/session 路由。
- 组织级审计文档只覆盖登录、成员、角色、模型/Provider/组织设置等企业管理事件；`packages/kilo-memory/src/storage/audit.ts` 是已移除记忆审计的兼容空壳。**工具审批没有独立可查审计日志**，只有 pending/reply 事件和客户端状态，这正好说明 Agent Office 不能只照抄 UI 而省略审计后端。

### 可借鉴

- 规则“最后匹配生效”、默认 `ask`、按项目持久化、受保护路径强制降级，是非常清晰的策略语义。
- 敏感操作不信任自动客户端，必须有 `interactive` 人工确认；这可以映射到 Agent Office 的浏览器审批来源校验。
- 断线后拉取 pending、回复后用 list 确认、stale/permission already resolved 的反馈，是恢复一致性的最佳参考。
- `PermissionDock` 的 diff/命令预览、拒绝反馈两步流和 `responding` 禁用，适合直接借鉴到 `SessionThread.tsx`。
- Provider 连接弹窗的 phase 状态、OAuth 自动模式、自定义模型拉取取消和“编辑时不回显 Key”适合 Provider 设置面板。

### 不适用或不应照抄

- SQLite 中直接存 `value(json)` 不应被当作“安全存储”范本；Agent Office 不应把 API Key 从 `providers.json` 搬进一个明文数据库。
- 多层规则引擎（V1/V2、agent/session/project/global/MDM）对当前单用户本地工作台过重；v1.87 只需要明确、可撤销的三层作用域。
- 组织审计是云端企业功能，不覆盖本地工具审批；不能据此实现 Agent Office 的审批审计。

### 映射到 Agent Office

- `evaluate` 的最后匹配规则与 `PermissionSaved` 的项目作用域映射到 `agent_permissions.py`。
- `permission-handler.ts` 的“回复后确认 + 重连恢复 pending + stale 反馈”映射到 `agent_chat_host.py` 与 `MainSessionView.tsx` 的审批恢复。
- `PermissionDock` 映射到 `SessionThread.tsx` 的审批卡；`PermissionEditor` 映射到新增的 `PermissionPolicyModal.tsx`。
- `ProviderConnectDialog` 的 phase 状态映射到 `MainSessionSetupPanel.tsx` 的 Provider 验证与 Agent 登录区。

## 5. 横向对比

### 5.1 Agent 检测、安装与登录

| 项目 | 检测 | 安装 | 登录 | 对 Agent Office 的启示 |
|---|---|---|---|---|
| OpenHands | ACP/Provider 配置与可用性 | 未在本次采样中看到 CLI 安装器 | 设备码状态机，含取消/错误/成功 | 状态必须显式，且登录过程可取消 |
| Cline | `isClineCliInstalled()` 返回布尔值，异常吞为 false | 终端执行 `npm install -g cline` | Cline/WorkOS、OpenAI Codex 等 OAuth | 不要把检测错误吞成“未安装”；安装需进度/失败/取消 |
| Roo Code | Profile 校验与组织允许列表 | 未在本次采样中看到 CLI 安装器 | OpenAI Codex PKCE + 刷新 | 区分“未安装/不允许/未登录/不可用” |
| Continue | CLI 首启/Profile 配置 | 文档提供安装说明 | Hub 登录已移除 | 不伪造账号系统；Provider Key 不能直接写明文配置 |
| Goose | Provider 就绪、`provider_test` 实际流式测试 | 文档提供安装说明 | OAuth + 设备码 + keyring 持久化 | 登录状态需与 Provider 能力、实际请求测试分开 |
| Kilo Code | Provider/模型目录与连接 phase | 文档提供安装说明 | 设备码/浏览器 OAuth、attempt generation 防串扰 | 登录回调必须绑定 attempt，旧回调不能覆盖新登录 |

### 5.2 Provider 配置与连接测试

| 项目 | 凭据模型 | 连接测试 | 密钥边界 |
|---|---|---|---|
| OpenHands | Provider Connection + LLM Profile + 独立 Secret | 本次读到连接 CRUD；模型使用前解析凭据 | `api_key_set` 布尔、Secret API 只回名称/描述、渲染前 redaction |
| Cline | Settings/Secrets 分离，Provider Catalog 动态模型 | `resolveModels`；连接状态与认证服务分离 | 响应脱敏、OAuth 刷新 single-flight、日志记录哈希 |
| Roo Code | Provider Profile 大 JSON 存入 `context.secrets` | Profile 校验/激活；未读到统一真实聊天探测 | 宿主 SecretStorage；shim 文件明确非加密 |
| Continue | `config.yaml` 模型 Profile + `${{ secrets.* }}` | Onboarding 表单校验；未见统一连接测试 | SecretStorage AES-GCM，密钥存于 VS Code SecretStorage |
| Goose | Provider Metadata + SecretStore + OAuth | `test_provider_configuration()` 发真实流并取首事件 | 系统 keyring 优先、env 优先、文件回退 `0600` + 锁 + 原子替换 |
| Kilo Code | Credential 表 + Provider 连接 phase + 自定义模型 | 自定义 Provider 拉模型清单；常规连接由后端确认 | 进程局部覆盖、写回 `0o600`、UI 不回显 Key、受保护托管凭据隔离 |

### 5.3 权限模式与审批

| 项目 | 模式/规则 | 逐次审批 | `allow_always` 范围 | 危险兜底 |
|---|---|---|---|---|
| OpenHands | 全局 `confirmation_mode` | `accept: boolean`；高风险 `RiskAlert`；快捷键；防重复 | 本次采样中无 | 高风险管理提示 |
| Cline | 按动作自动批准 + version 并发保护 + task 覆盖 | Allow once / Allow always / Reject；逐请求 pending/error | ACP `allow_always`；另有工具级自动批准 | 编辑拒绝说明“文件未修改” |
| Roo Code | 工具级自动批准 + 请求数/成本上限 | 审批卡由父流程管理；文件批量预览 | 工具级总开关/全选 | 达到 maxRequests/maxCost 后重新询问 |
| Continue | `allow/ask/exclude`，参数模式匹配，模式绝对覆盖 | Continue / Don't ask again / Deny+反馈 | 写入 `permissions.yaml`，但 Bash 规则偏宽 | 动态策略可强制 disabled |
| Goose | `always_allow/ask_before/never_allow`，`never_allow` 优先 | deny/ask/allow；写入目标验证；安全事件 | 工具级；内置 write 目标变更必须重问 | 写入路径无法验证即拒绝；Smart Approve 有注入防护 |
| Kilo Code | 多层规则，last-match wins；项目和会话作用域 | once/always/reject + 反馈 + 规则 per-row | 项目 saved rule、会话 allow、全局配置 | 保护路径强制 ask；敏感 skill/sandbox 要人工 interactive；managed policy 变化拒绝 stale |

### 5.4 恢复、审计与日志

| 项目 | Pending 恢复 | 过期/重复处理 | 审计强度 |
|---|---|---|---|
| OpenHands | 从事件流与当前 Agent 状态重建确认条 | `submittedEventIds` 防重复；历史分页完整性检查 | 无独立权限审计；有完整 transcript 与防御性 secret redaction |
| Cline | 桌面审批通过请求/决策文件与 5 分钟超时 | 逐请求 pending/error；ACP 状态更新 | 无独立权限审计；任务状态中保留部分审批结果 |
| Roo Code | 状态来自任务消息/扩展状态 | Profile/自动批准预算本地状态 | 无独立权限审计；预算计数重启重置 |
| Continue | 由 TUI 组件状态隐藏已响应项 | `responded` 防重复 | `permissions.yaml` 是策略，不是审批审计 |
| Goose | ACP pending map 带 generation，会话结束取消 | 旧 generation 失效；权限记录带 args hash/过期时间 | 结构化安全 tracing 最接近审计；请求日志可插拔但非权限审计 |
| Kilo Code | 重连后 `permission.list` 拉回；回复后用 list 确认 | claimed/seen 去重；stale/permission already resolved；策略 revision 重验 | 只有企业组织审计；本地工具审批没有独立审计；`MemoryAudit` 是空壳 |

## 6. 可复用模式与明确不借鉴项

### 6.1 应复用

1. **Provider 凭据与模型 Profile 分离**（OpenHands）：连接负责“认证 + 地址”，Profile 只引用连接，界面永远拿不到原值。
2. **密钥系统钥匙串优先、文件回退 `0600`**（Goose）：回退必须带锁、原子替换、符号链接检查，并在 UI 明示来源。
3. **三态规则 + 确定性兜底**（Continue/Goose）：`allow / ask / deny`，显式 deny 与安全规则优先，危险命令不受“总是允许”影响。
4. **按作用域保存审批**（Kilo Code/Goose）：本次、本会话、本项目；保存的是规范化资源，不是裸工具名。
5. **写操作先验证目标，再询问**（Goose）：路径不在工作区、无法解析或文件状态变化时，拒绝或重新询问。
6. **pending 恢复与 stale 检查**（Kilo Code/Goose）：请求带 generation/version，断线后从后端拉取；回复后用权威状态确认，不重复显示卡片。
7. **逐请求处理中/失败/重试状态**（Cline/Kilo Code）：按钮禁用、`aria-busy`、按请求显示错误，成功后显示已处理及作用域。
8. **拒绝理由可反馈给模型**（Cline/Kilo Code/Continue）：编辑类明确“未修改”；用户反馈只能作为下一轮输入，不能自动变成放行规则。

### 6.2 明确不借鉴

- 不在 Agent Office 中复制云端组织/企业 MDM 账号系统。
- 不把 API Key 混进 Provider Profile 大 JSON，或明文写进 SQLite/`config.yaml`。
- 不在按钮点击后静默执行 `curl | bash` 或任意用户输入 Shell。
- 不用 LLM 判断替代确定性放行边界，不把 Smart Approve 当成安全控制。
- 不把“工具名”当作长期 `allow_always` 的作用域。
- 不把权限审计写进可截断/可覆盖的普通聊天事件文件，也不承诺本地日志“不可篡改”；它只能做到可追溯、可校验、权限受控。

## 7. 与 Agent Office 现有代码的映射

| 目标能力 | 现有代码与行为 | v1.87 应改什么 |
|---|---|---|
| Agent 就绪检测 | `local_agents.py:756-775` 只跑 `--version`；`agent_chat.py:188-242` 拼安装提示；`MainSessionSetupPanel.tsx:342-416` 展示状态 | 增加结构化 `credentialState` 与安全登录探测；未确认时返回 `unknown`，不伪造“未登录” |
| Agent 安装/登录 | `local_agents.py:63-160` 只有命令模板；面板明确“不执行安装或登录” | 增加显式登录 job（仅固定 argv）与官方安装 handoff；全程可取消、可刷新、可重试 |
| Provider 草稿测试 | `MainSessionSetupPanel.tsx:276-300` 调 `testProvider(providerId,{})`；`bridge.py:20559-20575` 只读已保存配置 | 新增草稿 candidate 测试，不落盘；返回模型、延迟、测试时间 |
| Base URL 防误投 | `bridge.py:1006-1017` 要求 `confirmBaseUrlChange`；`setupUtils.ts:414-430` 未构造该字段 | 表单显示 old host -> new host 确认；确认前禁用保存/测试，确认后才发送 `confirmBaseUrlChange: true` |
| Provider 密钥边界 | `bridge.py:920-944` 以 `0600` 落盘、`provider_public()` 已脱敏；`agent_chat.py:495-523` 把密钥放进 `owner-spec.json` | `_build_spec()` 不再含密钥；由 `_spawn_owner()` 只通过子进程环境传递；增加“会话文件扫描”回归 |
| 权限模式 | `agent_chat.py:24-26, 590-660` 校验模式；`agent_chat_host.py:306-350` Claude 有映射，Codex 固定 `workspace-write` | 以真实主会话适配器产出 capability；Codex 未实现的模式在 UI 禁用；不出现“选了但未应用” |
| 逐次审批卡 | `agent_chat_host.py:635-705` 生成事件；`SessionThread.tsx:83-222` 有提交中/错误/重试；`MainSessionView.tsx:660-685` 防重复 | 增加 risk、resource 范围和 `requestVersion`；拒绝支持反馈；处理中继续锁定；成功显示作用域与撤销入口 |
| `allow_always` | `agent_chat_host.py:171, 871-908` 以工具名为 key；仅内存、重启丢失 | 新建 `agent_permissions.py`、`PermissionRule`、作用域与规范化资源；敏感/外目录/沙箱升级不可持久化 |
| Pending 恢复 | `agent_chat_host.py:261-288` 的 summary 包含 pending；`SessionThread.tsx:340-376` 会固定显示未决事件 | 增加 owner `GET /permissions` 和 `requestVersion`；重载/重连主动拉取；stale 409 后刷新而非重复提交 |
| 运行中切换 | `agent_chat.py:1173-1239` 无设置路由；`MainSessionView.tsx:1360-1380,1560-1575` 仅展示文本 | 新增 `PATCH /agent-sessions/<id>/settings`；界面提供模型/Effort/权限控件，并明确“本回合 / 下一回合生效” |
| 权限审计 | `agent_chat_host.py:219-244` 只写普通 `events.jsonl`；`agent_chat.py:969-997` 只读事件 | 创建独立追加式 JSONL、哈希链、索引 API 和 `PermissionAuditPanel.tsx`；不再从聊天事件推导审计 |
| 提交安全边界 | `agent_chat.py:940-995, 1104-1171` 已拦截 `.env`、`providers.json`、`credentials.json`、私钥等提交 | 保留并补充回归：审计/规则日志也不能写入会话改动或泄露密钥 |

## 8. v1.87 体验打磨实现计划

> **给执行者：** 按任务顺序执行。每个任务先写失败测试，再实现，再跑该任务的单测与真实 bridge/浏览器验证。所有用户可见控件必须覆盖初始态、处理中态、成功终态、失败/重试态，并留下截图。

**Goal:** 把 Agent Office 主会话从“能启动、能审批”提升为“设置可信、授权可控、恢复可靠、决策可追溯”的本地工作台。

**Architecture:** 在 bridge/owner 两层新增一个小而独立的 `agent_permissions.py`，负责权限规则、风险归一化、pending 版本和哈希链审计；Provider 草稿测试与 Agent 登录 job 仍由 `bridge.py`/`agent_chat.py` 编排。前端只展示服务端给出的 `allowedScopes`、`risk` 和 `appliesAt`，不自行推断权限或伪造 Agent 状态。

**Tech Stack:** Python 3.9 标准库（`unittest`、`ThreadingHTTPServer`、JSON/YAML 由现有实现处理）、React 18 + TypeScript + Vitest、现有 real-bridge E2E harness、`~/.local/bin/crshot` 截图/DOM 验收。

**Spec:** 本文第 3、6、7 节。

### 8.1 目标

- Provider 表单可测试未保存草稿；Base URL 变化有明确的人工确认。
- Agent 面板区分 `ready / not_installed / needs_login / version_unusable / permission_denied / unknown`，提供可信登录与官方安装入口。
- 审批支持 `once / session / project / user` 作用域；所有持久规则都有可读资源范围，可撤销，并受危险兜底约束。
- 运行中可修改模型、Effort、权限模式，但只在安全的回合边界生效，UI 明确显示生效时机。
- 每次权限请求、自动放行、用户决定、规则创建/撤销、stale 拒绝都写入独立权限审计，并在 UI 可筛选查看。
- Provider 密钥不再进入 `owner-spec.json`、会话记录、事件、日志或审计；浏览器始终拿不到原值。

### 8.2 非目标

- 不引入云端账号系统、组织级 MDM/管理策略或远程登录代理。
- 不做 LLM 自动判断审批；风险分类必须是确定性规则。
- 不把 Claude Code/Codex 替换成内置 Agent 运行时，也不扩展 Worker/Coordinator 权限模型。
- 不执行任意用户输入的安装/登录命令，不自动执行 `curl | bash`，不请求 `sudo`。
- 不改变现有 Git 提交保护、检查点回滚和 Worker 调度行为。
- 不把权限审计宣称为不可篡改；它只做本地追加、权限 `0600`、链式校验。

### 8.3 文件边界

| 文件 | 责任与改动 |
|---|---|
| `agent_permissions.py`（新建） | 权限规则模型、资源归一化、风险分类、作用域判断、规则存储、pending 版本、追加式审计与哈希校验 |
| `local_agents.py` | 增加主会话能力探测、登录状态只读探测、固定安装/登录能力描述；不执行用户输入命令 |
| `agent_chat.py` | 新 API：Provider 草稿测试、Agent 登录 job、权限 pending/rules、runtime settings、audit；`_build_spec()` 去除密钥 |
| `agent_chat_host.py` | 规则自动放行、requestVersion、拒绝反馈、pending 查询、下一回合运行时设置、审计 ID 事件 |
| `bridge.py` | 抽取 Provider candidate 解析与草稿测试，继续强制 Base URL 确认；将 `provider_env` 注入 owner 子进程环境 |
| `web/src/api/client.ts` / `types.ts` | 新 API 类型与方法；所有公开类型不含密钥原文 |
| `web/src/components/mainsession/MainSessionSetupPanel.tsx` / `setupUtils.ts` / `setupPanel.css` | Provider 草稿测试、Base URL 确认；Agent 就绪/登录/安装引导 |
| `web/src/components/mainsession/SessionThread.tsx` / `MainSessionView.tsx` / `sessionUtils.ts` | 审批作用域、风险摘要、拒绝反馈、pending 恢复、头部 runtime 控件、审计入口 |
| `web/src/components/mainsession/PermissionPolicyModal.tsx`（新建） | 查看/撤销会话、项目、用户规则；显示每条规则的来源与作用域 |
| `web/src/components/mainsession/PermissionAuditPanel.tsx`（新建） | 审计分页、筛选、链状态、空态/加载/错误/重试 |
| `tests/test_provider_setup.py`（新建） | 草稿测试不写盘、Base URL 确认、密钥传递与脱敏 |
| `tests/test_agent_permissions.py`（新建） | 规则匹配、作用域、风险降级、pending version、哈希链与脱敏 |
| `tests/test_agent_chat.py` / `tests/test_local_agents.py` | 登录探测/取消/刷新、设置更新、Codex capability 回归 |
| `web/src/components/mainsession/*.test.tsx` / `setupUtils.test.ts` | 四态 UI、防重复、作用域禁用、runtime 生效时机、审计分页 |
| `web/tests/e2e/real-bridge-main-session.mjs` | 用 Fake CLI 真实触发 Provider/Agent/审批/runtime/审计链路并截图 |
| `docs/AGENT_SESSIONS.md`、`docs/AGENT_SESSION_API.md`、`docs/MAIN_SESSION.md`、`docs/PROVIDERS.md`、`docs/THREAT_MODEL.md` | 实现后同步 API、状态机、权限边界与验收证据 |

**禁止越界**：不改 `missions.py`、`orchestration.py`、`code_workspaces` 业务语义；不新增 npm/Python 运行时依赖；不把密钥写入任何 `web/` 持久存储、URL、`localStorage` 或 telemetry。

### 8.4 共享接口与数据模型

以下是实现时先落地的类型契约；Python 侧可用 `dataclass`/`TypedDict`，前端与 API 保持一致字段。

```ts
type AgentReadinessState =
  | 'ready'
  | 'not_installed'
  | 'needs_login'
  | 'version_unusable'
  | 'permission_denied'
  | 'unknown';

interface AgentReadiness {
  id: 'claude' | 'codex';
  state: AgentReadinessState;
  version: string;
  path: string;
  reason: string;
  login: {
    supported: boolean;
    commandLabel: string;
  };
  install: {
    kind: 'homebrew' | 'official-handoff';
    command: string;
    sourceUrl: string;
  } | null;
}

type PermissionScope = 'once' | 'session' | 'project' | 'user';
type PermissionRisk = 'low' | 'medium' | 'high';

interface PermissionRule {
  id: string;
  scope: Exclude<PermissionScope, 'once'>;
  action: 'allow' | 'deny';
  toolKey: string;
  resourceKey: string;       // 规范化路径或命令摘要；不是展示文本
  resourceLabel: string;     // 脱敏后的可读摘要
  workspaceId?: string;
  sessionId?: string;
  risk: PermissionRisk;
  createdAt: string;
  expiresAt?: string;
  version: number;
}

interface PermissionDecisionRequest {
  decision: 'allow' | 'deny';
  scope: PermissionScope;
  requestVersion: string;    // 防 stale UI
  reason?: string;           // 拒绝反馈，最多 500 字
}

interface RuntimeSettingsPatch {
  model?: string;
  effort?: string;
  permissionMode?: 'supervised' | 'auto-edits' | 'auto';
  applyAt: 'next_turn';
}

interface PermissionAuditEntry {
  seq: number;
  ts: string;
  auditId: string;
  sessionId: string;
  workspaceId: string;
  event: 'requested' | 'resolved' | 'rule_created' | 'rule_revoked' | 'stale' | 'runtime_changed';
  requestId?: string;
  requestVersion?: string;
  toolKey?: string;
  risk?: PermissionRisk;
  resourceHash?: string;
  resourcePreview?: string;
  decision?: 'allow' | 'deny' | 'auto_allow' | 'stale' | 'expired';
  scope?: PermissionScope;
  ruleId?: string;
  permissionMode?: string;
  model?: string;
  prevHash: string;
  hash: string;
}
```

### Task 1：Provider 草稿验证、Base URL 确认与密钥离开会话文件

**Files:**
- Modify: `bridge.py`
- Modify: `agent_chat.py`
- Modify: `web/src/components/mainsession/MainSessionSetupPanel.tsx`
- Modify: `web/src/components/mainsession/setupUtils.ts`
- Modify: `web/src/components/mainsession/setupPanel.css`
- Test: `tests/test_provider_setup.py`（新建）、`tests/test_agent_chat.py`、`web/src/components/mainsession/MainSessionSetupPanel.test.tsx`、`web/src/components/mainsession/setupUtils.test.ts`

**Interfaces:**
- Consumes: `provider_settings()`, `provider_public()`, `configure_provider()`、现有 `_provider_env()`。
- Produces:
  - `POST /providers/<id>/test` 支持 candidate 字段 `{apiKey?, baseUrl?, model?, confirmBaseUrlChange?}`，返回 `{ok, provider, model, text, durationMs, testedAt}`。
  - `agent_chat._build_spec()` 不再包含 Provider Key；`_spawn_owner()` 把 `_provider_env(record)` 仅放入 `Popen(env=...)`。

- [ ] **Step 1：先写失败测试**

在 `tests/test_provider_setup.py` 增加：

```python
def test_draft_test_does_not_persist_provider_file(self):
    before = self.providers_file.read_bytes()
    fake_call = {"text": "OK", "model": "gpt-draft", "tokensIn": 1, "tokensOut": 1}
    with mock.patch.object(bridge, "provider_chat", return_value=fake_call):
        result = bridge.test_provider_draft("openai", {
            "apiKey": "draft-key",
            "baseUrl": "https://api.openai.com/v1",
            "model": "gpt-draft",
        })
    self.assertTrue(result["ok"])
    self.assertEqual(self.providers_file.read_bytes(), before)

def test_base_url_change_requires_explicit_confirmation(self):
    with self.assertRaises(bridge.ProviderCallError) as ctx:
        bridge.test_provider_draft("openai", {
            "baseUrl": "https://proxy.example.com/v1",
        })
    self.assertIn("confirmBaseUrlChange", str(ctx.exception))
```

在 `tests/test_agent_chat.py` 增加“会话启动前 spec 无密钥”断言：

```python
spec = agent_chat._build_spec(record, "owner-token")
self.assertNotIn("sk-test-provider-secret", json.dumps(spec))
```

- [ ] **Step 2：运行测试确认失败**

Run: `python3 -m unittest tests.test_provider_setup tests.test_agent_chat -v`  
Expected: `FAIL`，提示尚未提供 `test_provider_draft` 或 `owner-spec` 仍含密钥。

- [ ] **Step 3：后端抽取 candidate 解析并实现草稿测试**

在 `bridge.py` 中把 `configure_provider()` 前半段的合并、URL 校验、Base URL 变更确认抽成 `_resolve_provider_candidate(provider_id, body, overrides)`，供 `configure_provider()` 与 `test_provider_draft()` 共用。`test_provider_draft()` 只构造内存 `settings` 并发起一次 `provider_chat(..., max_tokens=64)`，不调用 `_write_provider_overrides()`。存在已保存文件 `apiKey` 且 Base URL 变化时，仅当 `body.get("confirmBaseUrlChange") is True` 才向新主机发请求；错误只返回 `oldHost`/`newHost`，不回显完整 URL 查询串或密钥。

处理 `/providers/<id>/test` 时允许读取 candidate 字段，但不把 candidate 写回 `overrides`；`durationMs` 与 `testedAt` 放入响应。

- [ ] **Step 4：修正会话密钥传递**

从 `agent_chat._build_spec()` 的 `env` 中删掉 `_provider_env(record)`，只保留 `PATH`、`AO_BRIDGE_URL`、`AO_AGENT_SESSION_ID`。在 `_spawn_owner()` 构造 `child_env = dict(os.environ)` 后合并 `_provider_env(record)`，并把 `child_env` 传给 `Popen(..., env=child_env)`。`agent_chat_host._agent_env()` 继续从自身进程环境继承并注入子 CLI，避免在 spec/events/owner.json 里出现任何 API Key。

- [ ] **Step 5：前端增加 Base URL 确认和草稿测试**

在 `setupUtils.ts` 新增 `needsBaseUrlConfirmation(provider, draftBaseUrl)` 与可选 `confirmBaseUrlChange` 参数；`buildConfigurePayload(draft)` 不改既有默认行为。`MainSessionSetupPanel.tsx`：

- 已保存文件密钥且 Base URL 的 host 发生变化：显示确认区“已保存密钥将从 `oldHost` 发送到 `newHost`”，并给出未勾选前不可用的保存/测试按钮。
- `handleTestConnection()` 发送 `{apiKey, baseUrl, model, confirmBaseUrlChange}`，测试成功状态显示模型、耗时、返回摘要和“未保存”标记（如果表单有改动）。
- 修改任意字段立即清空旧成功消息；用 `providerActionRef` 和 disabled/aria-busy 保持防重复；错误文案沿用 `formatSetupError()` 的中文归因。

- [ ] **Step 6：运行测试确认通过**

Run:
```bash
python3 -m unittest tests.test_provider_setup tests.test_agent_chat -v
cd web && pnpm test -- src/components/mainsession/MainSessionSetupPanel.test.tsx src/components/mainsession/setupUtils.test.ts
```

Expected: 全部 `PASS`；草稿测试后 `providers.json` 字节不变；未确认 Base URL 不产生网络请求；确认后只有新目标收到请求。

### Task 2：Agent 就绪状态、引导登录与官方安装入口

**Files:**
- Modify: `local_agents.py`
- Modify: `agent_chat.py`
- Modify: `web/src/components/mainsession/MainSessionSetupPanel.tsx`
- Modify: `web/src/components/mainsession/setupUtils.ts`
- Modify: `web/src/api/client.ts`
- Modify: `web/src/api/types.ts`
- Test: `tests/test_local_agents.py`、`tests/test_agent_chat.py`、`web/src/components/mainsession/MainSessionSetupPanel.test.tsx`

**Interfaces:**
- Produces `AgentReadiness`（见 8.4）随 `GET /agent-sessions/agents?refresh=1` 返回。
- Produces `POST /agent-sessions/agents/<id>/login` -> `{ok, jobId}`；`GET /agent-sessions/setup-jobs/<jobId>` -> `{state, stage, verificationUrl?, userCode?, error?, cancelable}`；`POST /agent-sessions/setup-jobs/<jobId>/cancel`。
- 安装动作只返回 `install` 描述（Homebrew 命令说明或官方安装文档 handoff）；v1.87 不在 bridge 内自动执行安装命令或 `curl | bash`。

- [ ] **Step 1：先写失败测试**

在 `tests/test_local_agents.py` 用临时 fake 可执行文件覆盖：

```python
def test_readiness_distinguishes_missing_login_and_unknown(self):
    # fake --version success, fake auth status returns {"loggedIn": false}
    self.assertEqual(probe_readiness(fake_claude)["state"], "needs_login")
    # fake 子命令不支持且输出无法解析
    self.assertEqual(probe_readiness(fake_unknown)["state"], "unknown")
```

在 `tests/test_agent_chat.py` 验证登录 job 四态：

```python
job = agent_chat._start_login_job("codex")
self.assertEqual(job["state"], "starting")
self.assertEqual(agent_chat._cancel_setup_job(job["jobId"])["state"], "cancelled")
```

- [ ] **Step 2：实现安全探测**

`local_agents.py` 新增 `probe_main_session_agent(item, path, version_ok)`：

- `--version` 失败时按错误分为 `permission_denied`、`version_unusable`、`not_installed`；
- 只在 `--help` 明确包含对应子命令时执行登录状态探测：Claude 支持时调用 `claude auth status --json`，Codex 支持时调用 `codex login status`；解析结果只取明确的布尔/退出状态，禁止把任意文本或邮件地址回传；
- 探测超时（5 秒）、解析失败或版本不支持 -> `unknown`，`reason` 说明“无法确认，可点击登录或刷新”，绝不能写成 `needs_login`；
- 返回 `login.supported` 与固定 `commandLabel`，不返回用户可控 argv。

- [ ] **Step 3：实现固定 argv 的登录 job**

在 `agent_chat.py` 增加一个线程安全的 setup job 表，状态为 `starting|awaiting_user|succeeded|failed|cancelled`。命令来自内部常量：

- Claude：仅当 `--help` 确认存在 `auth login` 时，使用 `[path, "auth", "login"]`；
- Codex：仅当 `--help` 确认存在 `login` 时，使用 `[path, "login", "--device-auth"]`；若设备码能力不可确认，退化为 `login.supported=false` 的终端 handoff，而不是猜参数。

job 从 stdout/stderr 只读取公开的 URL/设备码，日志尾部脱敏截断；登录进程启动后 UI 立刻看到 `starting`，收到验证信息后变 `awaiting_user`，退出 0 变 `succeeded`，非 0 保留错误并可重试；取消终止进程组。job 完成后自动调用一次检测，但失败不会把旧 `ready` 覆盖成假成功。

- [ ] **Step 4：实现安装 handoff**

在 `local_agents.py` 返回安装描述：macOS 且存在 `brew` 时给出
`brew install --cask claude-code` 或 `brew install --cask codex`；否则给出官方安装文档 URL 与只读命令字符串（例如 Claude `https://claude.ai/install.sh`、Codex `https://chatgpt.com/codex/install.sh`）。v1.87 前端只提供“复制命令 / 打开官方文档 / 刷新检测”，不自动执行远程脚本，也不把“已复制”显示成“已安装”。

- [ ] **Step 5：更新 Setup 面板**

`MainSessionSetupPanel.tsx` 的 Agent 卡片：

- `ready`：绿色状态，显示版本与路径；
- `not_installed`：展示安装入口和官方链接；刷新前不允许创建会话；
- `needs_login`：显示“登录”主按钮；点击后立刻禁用并显示“等待浏览器/设备码…”，显示用户码和验证链接，提供取消/重试；
- `version_unusable` / `permission_denied`：显示具体原因和“复制诊断/查看路径”，不显示无用登录按钮；
- `unknown`：显示“无法确认登录状态”，允许尝试登录或刷新，不伪装为已登录；
- 登录成功或取消后调用 `loadAgents(true)` 重新检测；如果检测请求出错，保留上一次成功状态并显示错误条，不无提示清空卡片。

- [ ] **Step 6：运行测试**

Run:
```bash
python3 -m unittest tests.test_local_agents tests.test_agent_chat -v
cd web && pnpm test -- src/components/mainsession/MainSessionSetupPanel.test.tsx
```

Expected: fake CLI 覆盖未安装、未登录、未知、登录中、取消、失败重试、成功刷新；`document.body.textContent` 不包含令牌或邮箱。

### Task 3：有作用域的权限规则与安全 `allow_always`

**Files:**
- Create: `agent_permissions.py`
- Modify: `agent_chat.py`
- Modify: `agent_chat_host.py`
- Modify: `web/src/api/client.ts`
- Modify: `web/src/api/types.ts`
- Modify: `web/src/components/mainsession/SessionThread.tsx`
- Modify: `web/src/components/mainsession/MainSessionView.tsx`
- Modify: `web/src/components/mainsession/sessionUtils.ts`
- Create: `web/src/components/mainsession/PermissionPolicyModal.tsx`
- Test: `tests/test_agent_permissions.py`、`tests/test_agent_chat.py`、`web/src/components/mainsession/MainSessionView.test.tsx`、`web/src/components/mainsession/sessionUtils.test.ts`

**Interfaces:**
- `PermissionRule` 与 `PermissionDecisionRequest` 见 8.4。
- `POST /agent-sessions/<id>/permissions/<requestId>` 兼容旧 `decision`，新请求必须带 `scope` 与 `requestVersion`；返回 `{ok, session, resolution:{decision, scope, ruleId?, auditId?}}`。
- `GET /agent-sessions/<id>/permissions/pending` 返回 `{pending: NormalizedPermissionRequest[]}`；`DELETE /agent-sessions/permissions/rules/<ruleId>` 撤销 project/user 规则。
- `agent_chat_host.py` 的 owner HTTP 增加 `GET /permissions` 与 `POST /permission` 的 `scope/requestVersion/reason`。

- [ ] **Step 1：先写规则与风险失败测试**

`tests/test_agent_permissions.py` 至少写以下断言：

```python
def test_bash_tool_name_never_becomes_persistent_rule():
    req = normalize_request("Bash", {"command": "rm -rf build && echo ok"}, self.workspace)
    self.assertEqual(allowed_scopes(req), ["once"])

def test_env_file_never_persists():
    req = normalize_request("Read", {"file_path": ".env"}, self.workspace)
    self.assertNotIn("project", allowed_scopes(req))
    self.assertNotIn("user", allowed_scopes(req))

def test_project_rule_requires_exact_resource(self):
    req = normalize_request("Edit", {"file_path": "src/a.ts"}, self.workspace)
    rule = make_rule(req.scope("project"), "allow")
    self.assertTrue(rule_matches(rule, req))
    other = normalize_request("Edit", {"file_path": "src/b.ts"}, self.workspace)
    self.assertFalse(rule_matches(rule, other))
```

- [ ] **Step 2：实现确定性风险与资源归一化**

`agent_permissions.py` 实现：

- 路径工具：对 Read/Edit/Write/Glob/Grep 解析 `file_path`/`path`，调用 `Path.resolve()` 后判断是否在 `workspace_root` 内；外目录、敏感文件（`.env`、`.env.*` 除 `.env.example`，以及现有 `PROTECTED_COMMIT_NAMES`/`PROTECTED_COMMIT_SUFFIXES`）标为 `high`。
- Bash/命令工具：只把单条、无管道/重定向/命令替换/后台符的命令视为可持久化候选；存在这些控制符、无法解析或未知 shell 片段时 `allowedScopes=["once"]`。即使命令简单，也只能保存精确规范化命令，不生成 `Bash(git*)` 这类前缀宽规则。
- 其他工具：`WebFetch`/外部 HTTP、MCP 写操作、浏览器与沙箱升级默认最多 `session`，敏感项最多 `once`；网络/外部目录绝不允许 `user`/`project`。
- 规则优先级：显式 `deny` > `session` > `project` > `user` > Agent 原生模式；作用域更具体优先，不需要用户理解“最后匹配”。
- 存储：`session` 规则保存在 owner 内存；`project` 规则 JSON 按 workspace 路径哈希分区，`user` 规则放全局状态文件；所有 JSON 以 `0600` 原子写，并带单调 `version`。旧 `allow_always` 只映射为 `session`，若 `allowedScopes` 不含 `session` 则返回 `409 scope_not_allowed`，不得伪装成“已记住”。

- [ ] **Step 3：替换宿主内存 `always_allow`**

在 `agent_chat_host.py` 中删除 `self.always_allow: set`。每次收到 `can_use_tool` 时：

1. 调 `agent_permissions.normalize_request()` 生成 `toolKey`、`resourceKey`、`risk`、`allowedScopes`、`requestVersion`（用 requestId + 规则版本哈希）；
2. 先查当前会话已加载的规则；命中则自动回 `allow`，写 `permission_resolved auto=true scope=... ruleId=...`；
3. 未命中则保存 normalized pending，并把 `risk/resourceSummary/allowedScopes/requestVersion` 写入 `permission_request` 事件；
4. `respond_permission()` 校验 `requestVersion` 与 pending 一致；stale 返回 409 `permission_stale`；规则持久化成功后才清理 pending；拒绝可把 `reason` 写入 `tool_result`/模型反馈；
5. owner 处理 `GET /permissions` 返回当前 pending（不包含密钥），供刷新/重连恢复。

- [ ] **Step 4：重做审批卡的交互**

`SessionThread.tsx` 的 `PermissionCard`：

- 顶部显示工具名、`低/中/高风险` 徽标、`resourceSummary`（路径或命令摘要）；保留可展开的输入 JSON，但 JSON 渲染前走现有脱敏；
- 主操作：`允许一次`、`允许范围…`、`拒绝`；
- `允许范围…` 打开菜单/弹出层，列出 `本会话`、`本项目`、`全局`；不在 `allowedScopes` 中的项禁用并说明原因（“敏感文件不能记住”“命令含管道，仅允许一次”）；
- `拒绝` 进入两步确认，显示可选反馈文本框（最多 500 字），确认后提交 `deny + reason`；
- 任一操作发起后立刻锁定全部按钮，`aria-busy`、文案 `提交中…`；失败保留卡片并显示错误和重试；`permission_stale` 不显示重试按钮，改为“状态已变化，正在刷新”并重新拉 pending；
- 已处理卡片显示“已允许一次 / 已允许（本会话）/ 已始终允许（本项目）/ 已拒绝”，对 project/user 规则显示撤销按钮。

`MainSessionView.tsx` 在会话状态为 `waiting_permission` 或页面重新可见时调用 `GET /agent-sessions/<id>/permissions/pending`，按 `requestId` 合并到现有事件，不重复创建卡片；`permissionInFlightRef` 保留，作为 UI 层第二道防重复。

- [ ] **Step 5：增加规则管理**

`PermissionPolicyModal.tsx` 列出当前 workspace 的 project 规则与全局 user 规则：作用域、工具、资源摘要、创建时间、最后使用时间（审计可查时）、撤销按钮。撤销需要二次确认并立即刷新；会话规则只在当前会话内存中显示“本会话结束即失效”。

- [ ] **Step 6：测试与真实链路**

Run:
```bash
python3 -m unittest tests.test_agent_permissions tests.test_agent_chat -v
cd web && pnpm test -- src/components/mainsession/MainSessionView.test.tsx src/components/mainsession/sessionUtils.test.ts
```

Expected: 覆盖 once/session/project/user 四类选择；高风险项无法持久化；同一 `requestId` 连点只产生一次回复；stale 后刷新 pending；拒绝反馈传给 Fake CLI；重启 owner 后已保存 project/user 规则仍生效，session 规则清空。

### Task 4：运行中模型、Effort 与权限模式的“下一回合生效”

**Files:**
- Modify: `local_agents.py`
- Modify: `agent_chat.py`
- Modify: `agent_chat_host.py`
- Modify: `web/src/api/client.ts`
- Modify: `web/src/api/types.ts`
- Modify: `web/src/components/mainsession/MainSessionView.tsx`
- Modify: `web/src/components/mainsession/sessionUtils.ts`
- Create: `web/src/components/mainsession/SessionRuntimeMenu.tsx`
- Test: `tests/test_agent_chat.py`、`tests/test_local_agents.py`、`web/src/components/mainsession/MainSessionView.test.tsx`

**Interfaces:**
- `PATCH /agent-sessions/<id>/settings` 接收 `RuntimeSettingsPatch`，返回 `{ok, session, pendingRuntime?: RuntimeSettingsPatch, effectiveFor: "next_turn"|"now"}`。
- `agent_chat_host.py` owner `POST /settings` 接收同一字段；`summary_locked()` 增加 `pendingRuntime` 与 `appliedRuntime`。
- `MainSessionView.tsx` 用 `SessionRuntimeMenu.tsx` 替换静态 meta 文本，菜单项 disabled 时写明原因。

- [ ] **Step 1：先写能力不匹配回归测试**

在 `tests/test_agent_chat.py` 扩展现有 `StubLocalAgents`（给它返回 Codex capability）后断言：

```python
def test_codex_main_session_does_not_advertise_unimplemented_permission_modes(self):
    entries = agent_chat._agent_entries(force=True)
    codex = next(row for row in entries if row["id"] == "codex")
    self.assertEqual(codex["permissionModes"], ["auto-edits"])

def test_patch_settings_rejects_unsupported_mode(self):
    with self.assertRaises(agent_chat.AgentChatError) as ctx:
        agent_chat._patch_session_settings(self.session_id, {
            "permissionMode": "supervised",
            "applyAt": "next_turn",
        })
    self.assertEqual(ctx.exception.code, "permission_mode_not_supported")
```

在 `agent_chat_host` 测试 fake CLI 参数：Codex 的 `exec` 必须按已验证的映射带上 `--sandbox workspace-write`；Claude 空闲时用新 `--model`/`--permission-mode` 与 `--resume` 重启，运行中不添加新参数。

- [ ] **Step 2：建立主会话能力真相**

在 `local_agents.py` 中分离“Worker 命令候选能力”和“主会话 host 实际支持能力”。主会话能力表以 `agent_chat_host` 实际会应用的参数为准：

- Claude：`supervised` -> `manual`，`auto-edits` -> `acceptEdits`，`auto` -> `auto`；`full` 不暴露；
- Codex：`agent_chat_host` 当前是 `codex exec` 非交互路径，v1.87 只暴露确实能运行的 `auto-edits`（`workspace-write`）；`supervised`/`auto` 在 UI 中禁用并标明“当前 Codex exec 不支持交互审批”。未来实现 app-server 或验证 `--ask-for-approval` 后再单独开启，不在本版本硬编码假映射。

`agent_chat._agent_entries()` 返回 `permissionModes` 时必须使用这张主会话能力表；`_create_session()` 也校验所选 `permissionMode` 在该列表中。

- [ ] **Step 3：实现设置 API 与原子更新**

`agent_chat._patch_session_settings()`：

1. 校验模型/Effort 仍用现有正则与候选值；权限模式用主会话能力表；
2. 用 session 级锁或 `_LOCK` 防并发 PATCH 覆盖；
3. 先把新值写入 session 记录并记录旧值，再调用 owner `POST /settings`；owner 接受后写入 `runtime_settings_applied` 事件（old/new/appliedFor/actor/auditId）；
4. owner 返回失败时回滚 record，并保留原运行配置；
5. 活动回合期间只记录 `pendingRuntime`，不清空消息队列。

- [ ] **Step 4：在 owner 中实现回合边界应用**

`agent_chat_host.SessionOwner.update_settings()`：

- Codex：更新 `self.model/self.effort`；若当前没有活动进程，下一次 `_spawn_codex_turn_locked()` 自动使用新值；若正在运行，只更新“下一回合”待应用值，当前进程不改；
- Claude：若 `status == idle` 且 `pending` 为空，先记录旧配置，再停止旧进程并以 `agent_session_id` 执行 `_spawn_claude_locked(resume_session_id)`；成功则提交新配置，失败则用旧配置尝试重新拉起并回滚 session 记录；若二次拉起也失败，写 `runtime_settings_failed` 并进入可重试的 `failed` 状态；
- Claude 若 `running` 或 `waiting_permission`：不杀进程，不打断当前回合；把新值追加到事件并标记 `appliesAt="next_turn"`，在 `turn_complete` 且 pending 为空、进程可安全重启时执行；
- 重启前必须确认 `pending` 为空且没有未决审批，避免丢失用户输入；如果恢复失败，保留旧进程或写明确失败状态，用户可重试。

- [ ] **Step 5：更新前端控件**

`SessionRuntimeMenu.tsx`：

- 在会话头部显示三个可点击 pill：模型、Effort、权限模式；显示当前生效值和 pending 值；
- 打开后只列出 `selectedAgent.permissionModes` 与 `supportedEfforts` 支持项；不支持的选项禁用并给原因；
- 提交后立即显示 `下一回合生效` 标签，按钮禁用并 `aria-busy`；成功后刷新 session summary；失败显示错误条与重试；
- 运行中或等待审批时文案固定为“本回合结束后生效”，不暗示已经热切换；若会话正在启动或失败，展示对应状态；
- 菜单关闭后结果仍写在会话头部，不依赖组件局部 state。

- [ ] **Step 6：测试**

Run:
```bash
python3 -m unittest tests.test_agent_chat tests.test_local_agents -v
cd web && pnpm test -- src/components/mainsession/MainSessionView.test.tsx
```

Expected: 空闲切换后 Fake CLI 的下一次参数包含新模型/模式；运行中切换不会终止当前回合，完成下一回合才生效；页面刷新后 pending/applied 状态仍可见；不支持的权限模式在 API 和 UI 两处均被拒绝。

### Task 5：独立权限审计、恢复确认与真实浏览器验收

**Files:**
- Modify: `agent_permissions.py`
- Modify: `agent_chat.py`
- Modify: `agent_chat_host.py`
- Modify: `bridge.py`（仅挂接与脱敏，不新增全局状态）
- Modify: `web/src/api/client.ts`
- Modify: `web/src/api/types.ts`
- Create: `web/src/components/mainsession/PermissionAuditPanel.tsx`
- Modify: `web/src/components/mainsession/MainSessionView.tsx`
- Modify: `web/src/components/mainsession/SessionThread.tsx`
- Test: `tests/test_agent_permissions.py`、`tests/test_agent_chat.py`、`web/src/components/mainsession/MainSessionView.test.tsx`
- Test: `web/tests/e2e/real-bridge-main-session.mjs`

**Interfaces:**
- 审计文件：`<sessionDir>/audit/permissions.jsonl`，目录 `0700`、文件 `0600`；每行是 `PermissionAuditEntry`，`seq` 单调递增，`prevHash` 指向上一行 `hash`，首行 `prevHash=""`。
- `GET /agent-sessions/<id>/audit?limit=100&cursor=<seq>&decision=&scope=&toolKey=` 返回 `{entries, nextCursor, hasMore, chainValid, brokenAt?}`；只有明确 `chainValid=false` 才提示，不静默丢弃坏行。
- `GET /agent-sessions/<id>/permissions/rules` 返回 `{rules:[...]}`；`DELETE /agent-sessions/permissions/rules/<id>` 写入 `rule_revoked` 审计并返回最新规则列表。
- owner 通过 `POST /audit`（仅进程内 owner token 可调用）追加事件；bridge 读取时只返回脱敏摘要。

- [ ] **Step 1：先写审计与哈希链失败测试**

在 `tests/test_agent_permissions.py`：

```python
def test_audit_is_append_only_and_chain_checks(self):
    first = append_audit(self.audit_dir, entry("allow", "pw-1"))
    second = append_audit(self.audit_dir, entry("deny", "pw-2"))
    self.assertEqual(second.prevHash, first.hash)
    self.assertTrue(verify_audit_chain(self.audit_dir)["valid"])
    rewrite_line(self.audit_dir, 0, "tampered")
    self.assertFalse(verify_audit_chain(self.audit_dir)["valid"])

def test_audit_never_contains_raw_command_secret(self):
    append_audit(self.audit_dir, entry(
        toolKey="Bash",
        resourcePreview="curl -H 'Authorization: Bearer sk-secret'"))
    raw = (self.audit_dir / "permissions.jsonl").read_text()
    self.assertNotIn("sk-secret", raw)
```

- [ ] **Step 2：实现追加、脱敏、轮转和查询**

`append_audit()` 在锁内打开文件 `O_APPEND`、`0600`，写入 `prevHash/hash` 后 `fsync`；单条 JSONL 超过 64 KiB 的 preview 截断；禁止写原始 `input` 和密钥字段。

`verify_audit_chain()` 顺序校验 `seq`、`prevHash` 和 `hash`；`GET` 查询按 `cursor` 分页，支持 `decision`、`scope`、`toolKey` 过滤；损坏时返回 `chainValid=false` 和 `brokenAt`，UI 显示“审计链异常，仍可查看原文”，不删除坏记录。

审计文件随会话目录一起管理；v1.87 不新增跨会话删除接口。写审计失败时不能撤销已发给 Agent 的权限决定，但必须返回 `auditWarning` 并让 UI 显示“决策已生效，审计写入失败”，同时保留内存重试队列（不阻塞消息循环）。

- [ ] **Step 3：在权限状态机中埋点**

对以下状态各写一条明确审计，字段固定使用 8.4 的 `event`：

- 生成待审批请求：`event="requested"`，写 `requestId/requestVersion/toolKey/risk/resourceHash/resourcePreview`，`decision` 省略；
- 自动命中规则：`event="resolved"`，`decision="auto_allow"`，并写 `scope/ruleId`；
- 用户允许/拒绝：`event="resolved"`，`decision="allow"|"deny"`，并写 `scope`；拒绝反馈只写“是否有反馈 + 脱敏摘要”，不写原文；
- pending 过期或 stale：`event="stale"`，`decision="stale"`（过期时 `"expired"`）；
- 规则创建/撤销：`event="rule_created"|"rule_revoked"`，写 `scope/ruleId/resourceHash`；
- 模型/权限运行设置变化：`event="runtime_changed"`，只写 `model/effort/permissionMode` 的新旧值摘要与 `applyAt`，不写 Key。

`permission_request` 事件只带 `auditId` 与 `requestVersion`，`MainSessionView` 解析后把审计 ID 传给已处理卡片的“审计详情”链接。

- [ ] **Step 4：实现审计面板与恢复**

`PermissionAuditPanel.tsx`：

- 空态：`暂无权限审计`；
- 加载态：骨架/`aria-busy`；
- 错误态：`审计加载失败，请重试` + 重试按钮，保留已加载页；
- 成功态：时间、工具、风险、决定、作用域、规则、脱敏资源摘要；可切换“当前会话 / 当前工作区”视图；
- 顶部显示 `chainValid=false` 的红色警示与 `brokenAt`，不把损坏数据假装正常；
- 每次分页请求携带 cursor，避免重复加载；筛选变化重置 cursor。

在 `MainSessionView.tsx` 的 header 增加“权限与审计”入口，打开 `PermissionPolicyModal` 和 `PermissionAuditPanel`；会话刷新/重连时调用 pending 接口和审计第一页，不等待历史全量回放。

- [ ] **Step 5：真实 DOM/浏览器回归与截图**

用现有 Fake CLI 在 `web/tests/e2e/real-bridge-main-session.mjs` 增加场景：

1. 初始打开 Setup，显示 Agent readiness 与 Provider 草稿；填写 Key/Base URL，点击“测试连接”，验证立即出现 `测试中…`、按钮禁用、结果明确标注“未保存”；点击保存，验证成功提示。
2. 改 Base URL 到另一个 host，确认前保存/测试禁用；勾选确认后才发出请求；取消后恢复原表单。
3. Fake CLI 发 `permission_request`：验证卡片显示风险与范围，点击“允许范围…”选择本会话，验证按钮立即禁用、卡片变为已允许；再次触发同资源请求命中规则自动放行并出现审计条目。
4. 触发 `.env` 路径请求：验证“本项目/全局”禁用，只有“允许一次/拒绝”；触发含管道 Bash：同样禁止持久化。
5. 点击拒绝并输入反馈：验证模型收到 `[feedback]`、审计记录为 `deny`；断线重载仍在等待的请求能重新显示一次且可提交。
6. 运行中修改模型/权限：验证 UI 显示“下一回合生效”且当前回合不中断；回合结束后 Fake CLI 参数变化。
7. 审计面板加载、空态、错误重试、分页、链损坏提示；保存桌面 1440px 与移动 390px 截图到 `work/v1.87/`，并用 `~/.local/bin/crshot` 复核页面 DOM 与关键文本。

浏览器取证按仓库全局约定执行：页面截图和渲染后 DOM 使用 `~/.local/bin/crshot`；需要真实点击时复用 `127.0.0.1:9222` 会话，或以 `require_escalated` 提交窗口化/交互式浏览器，不直接启动 `.app` 包内的 Chromium 二进制。

Run:
```bash
cd web && pnpm build
cd web && pnpm test -- src/components/mainsession/MainSessionView.test.tsx src/components/mainsession/MainSessionSetupPanel.test.tsx
python3 -m unittest tests.test_provider_setup tests.test_agent_permissions tests.test_agent_chat tests.test_local_agents -v
cd web && pnpm test:e2e
```

Expected: 所有单测、真实 bridge E2E 通过；四类控件都观察到初始/处理中/成功/失败重试状态；截图中没有密钥、邮箱、绝对用户路径或重叠/溢出。

### 8.5 验收矩阵

| 验收项 | 证据 | 通过条件 |
|---|---|---|
| Provider 草稿不落盘 | `tests/test_provider_setup.py` + 真实 bridge | 测试前后 `providers.json` 字节一致；错误不含 Key |
| Base URL 防误投 | 后端单测 + Setup 面板测试 + 截图 | 未确认不发请求；确认后只访问新 host；取消不改变配置 |
| 会话文件无 Provider Key | `tests/test_agent_chat.py` 文件扫描 | `owner-spec.json`、session JSON、`events.jsonl`、`owner.log`、审计文件均不含测试密钥 |
| Agent 状态真实 | Fake CLI 单测 + E2E | 6 种状态可区分；未知不伪装；登录取消/失败可重试；刷新后才展示 ready |
| 权限作用域安全 | `tests/test_agent_permissions.py` + E2E | 裸工具名不落盘；敏感/外目录/复杂 Shell 禁止 project/user；规则可撤销 |
| 审批四态与防重复 | `MainSessionView.test.tsx` + E2E | 点击后立即 busy/disabled；重复点击只发一次；失败可重试；成功显示作用域 |
| Pending 恢复/stale | owner 单测 + E2E | 重载/重连可见 pending；旧 requestVersion 返回 stale 并刷新，不重复执行 |
| 运行切换不破坏回合 | Fake CLI 参数断言 + E2E | 运行中不杀进程；下一回合参数变化；失败回滚旧设置 |
| 审计可信边界 | `test_agent_permissions.py` + UI 测试 | 每条决策有 seq/hash；篡改可检测；原始密钥不出现；分页不丢不乱 |
| 浏览器布局 | `~/.local/bin/crshot` DOM/截图 | 1440px/390px 无横向溢出、按钮文字不遮挡、无重叠；截图落在 `work/v1.87/` |

### 8.6 风险与缓解

| 风险 | 触发条件 | 缓解 |
|---|---|---|
| CLI 版本差异导致探测/登录参数失效 | Claude/Codex 升级后子命令改名 | 先检查 `--help` 再调用；只解析稳定字段；失败降级 `unknown` + 官方 handoff；测试用 fake CLI 不要求真实登录 |
| Claude 回合边界重启丢会话 | `--resume` 失败、审批未完成时重启 | 只在 idle 且 pending 为空时重启；新进程失败时按旧配置重新拉起并回滚记录；二次失败标记 `failed` 可重试；等待审批时只记录 next-turn |
| 规则放宽超过用户意图 | Bash 命令切分错误、路径 glob 过宽 | 只保存规范化精确资源；管道/重定向/命令替换/未知 shell 禁止持久化；显式 deny 优先；敏感文件强制 once |
| 密钥经错误日志/环境泄漏 | Provider HTTP 错误回显、owner 日志、审计 preview | 统一 `_redact_secrets`；candidate 结果只回 host；环境只传子进程；测试扫描所有 session 文件；日志不写请求头 |
| 审计形成虚假安全感 | 本地进程仍有权限改 JSONL | UI/文档明确“可校验、非不可篡改”；`0600` + 哈希链 + `chainValid` 提示；不把它当服务端合规证明 |
| 权限/审计拖慢主流程 | 全量历史重放、在审批提交前做重型扫描 | 审批回复只做 O(1) 规则匹配与单行追加；分页异步读取；审计失败不阻塞 Agent，只显示 warning |
| 多标签页/并发重试 | 两个页面同时响应同一 pending | owner 保存单一 pending + `requestVersion`；bridge `permissionInFlightRef`；重复提交返回 `permission_not_found`/`stale` 并刷新 |
| 旧测试/调用方依赖 `allow_always` | 现有测试与 API 只传决定 | 兼容字段本地映射到安全的 `session`；不满足 scope 时明确 409；更新所有测试与文档 |

## 9. 具体交互改进建议

1. **把主会话设置从“表单”改成“三步就绪条”**  
   在 `MainSessionSetupPanel.tsx` 顶部用三段状态：`1 Agent 就绪`、`2 Provider 连通`、`3 开始会话`。每段只保留一个主按钮（安装/打开终端、登录、测试连接、刷新检测），状态色与文案来自后端结构化字段。这样用户不需要猜“刷新检测”到底在检查什么，也避免未登录被误译成版本问题。

2. **“测试连接”明确测试草稿，并把 Base URL 变化做成可撤销确认**  
   测试按钮显示 `未保存草稿` 标记、模型、延迟和返回摘要；当存在已保存文件密钥且 Base URL 的 host 改变时，显示 `api.openai.com -> proxy.example.com` 的前后对照与“我确认将现有密钥发送到新主机”复选框，勾选前保存/测试都禁用。该交互直接复用现有 `confirmBaseUrlChange` 安全语义，同时消灭“只能清空密钥再改地址”的绕路。

3. **审批卡用“允许一次 / 允许范围… / 拒绝并说明”替代模糊的“始终允许”**  
   `允许范围…` 只列后端允许的范围（本会话、本项目、全局）；不可持久化时按钮禁用并写明原因。拒绝进入两步：先输入可选反馈，再确认拒绝。成功后卡片保留“已允许（本项目）”和撤销入口，让用户能看见授权到底影响了什么。

4. **运行中切换模型/权限显示“本回合生效”或“下一回合生效”，绝不假装热切换**  
   会话头部把静态的“模型：… · 权限：…”变成可点击 pill 菜单；运行中/等待审批时菜单选中后立即出现 `下一回合生效` 状态，当前消息和审批不被打断。回合结束由 owner 完成切换，失败则保留旧设置并给重试按钮。

5. **把断线恢复做成“后台拉 pending + 前端去重”，而不是只依赖事件轮询**  
   会话重新打开或页面从后台回来时，先请求 `pending`，再用 `permissionId` 去重合并；提交成功后不立即假定完成，以 bridge/owner 的权威结果为准；若收到 stale，就刷新 pending 并显示“已在其他窗口处理”，不鼓励用户换一个决定重复提交。

6. **审计入口做成可读时间线，而不是只给 JSON 下载**  
   在会话头部提供“权限与审计”，按时间显示风险、资源摘要、决定、作用域和规则来源；支持决定/工具/作用域筛选和分页，展开再复制原始 JSON。链校验失败时在顶部明确提示，避免用户把损坏日志当完整证据。

## 10. 执行顺序与提交边界

1. **先做安全底座**：Task 1 的密钥离开会话文件、Base URL 确认、草稿测试；Task 3 的 `agent_permissions.py` 规则/风险模块与审计写入。
2. **再做低频阻断问题**：Task 2 的 Agent 就绪与登录、Task 3 的审批卡、Task 4 的运行时设置。
3. **最后做可观测与回归**：Task 5 的审计面板、pending/stale 恢复、真实浏览器截图和文档同步。

每组改动保持独立可回滚；不要把 Provider、权限、运行时和 UI 重构揉进一个提交。提交前执行：

```bash
python3 -m unittest discover -s tests
cd web && pnpm typecheck && pnpm lint && pnpm test && pnpm build
cd web && pnpm test:e2e
```

并以 `~/.local/bin/crshot` 检查主页面的 1440px 与 390px 截图和 DOM，确保所有新控件具备真实可见变化与可复核证据。
