# T99-2 · AI 同事看板/卡片前端（BotsBoard / BotCard / botsUtils / bots.css）
## 目标
新建 AI 同事看板：`botsUtils.ts`（类型+纯函数）、`BotCard.tsx`、`BotsBoard.tsx`（Modal 自取数，编辑器通过 props 槽注入）、`bots.css` + Vitest。编辑器本体由 T99-3 新建 `BotEditor.tsx`，App 接线由 T99-4 做。
## 现有基础（先读）
- `components/modal/Modal.tsx`（`open,onClose,dialogClassName?,overlayClassName?,testId?,ariaBusy?` 等；参考 `workflows/WorkflowsPanel.tsx` 的 `<Modal>` 与 `workflows.css`）。
- `api/client.ts`（已冻结）：`listBots/createBot/getBot/updateBot/disableBot/enableBot/deleteBot/writeBotMemory/bindBotAutomation/unbindBotAutomation/listBotRuns/listWorkspaces/listAutomations`；错误 `ApiError`（`.message/.code/.status`）。
- `api/types.ts`：`Bot, BotTemplate, BotInput, BotMemoryInput, BotRun, Workspace, Automation`（`Automation.trigger` 形如 `{type:'webhook'}` 或 `{type:'interval',everySeconds}`）。
- `styles/tokens.css`：CSS 只用 `--ao-*` 变量，禁止硬编码色值。测试参考 `workflows/WorkflowsPanel.test.tsx`（vi.mock + RTL）。
## 文件白名单
- 新建 `web/src/components/bots/{botsUtils.ts,BotCard.tsx,BotsBoard.tsx,bots.css,botsUtils.test.ts,BotCard.test.tsx,BotsBoard.test.tsx}`
- 只新建文件；不改任何既有文件/后端/脚本；不 commit/push；不联网、Vitest 全 mock api
## 接口契约
### botsUtils.ts（导出名逐字一致）
```ts
export interface BotTemplate { id: string; name: string; description: string; purpose: string; soul: string; }
export interface BotRecord { id: string; name: string; avatar: string; purpose: string; templateId: string; workspaceId: string; agentKind: string; model: string; permissionMode: string; automationIds: string[]; soul: string; memory: string; soulFile: string; memoryFile: string; enabled: boolean; disabledAt: string; createdAt: string; updatedAt: string; }
export interface BotRunRow { id: string; automationId: string; automationName: string; trigger: string; status: string; actionType: string; result: unknown; error: string; createdAt: string; finishedAt: string; }
export interface AutomationLite { id: string; name: string; enabled?: boolean; description?: string; trigger?: { type?: string; everySeconds?: number }; }
export interface WorkspaceLite { id: string; name: string; }
export interface BotDraft { name: string; avatar: string; purpose: string; templateId: string; workspaceId: string; agentKind: string; model: string; permissionMode: string; soul: string; }
export interface BotEditorComponentProps {
  open: boolean; mode: 'create' | 'edit'; bot: BotRecord | null;
  templates: BotTemplate[]; workspaces: WorkspaceLite[]; automations: AutomationLite[];
  busy?: boolean; error?: string;
  onClose: () => void;
  onSubmit: (draft: BotDraft) => void | Promise<void>;
  onWriteMemory?: (mode: 'append' | 'overwrite', content: string) => void | Promise<void>;
  onBindAutomation?: (automationId: string) => void | Promise<void>;
  onUnbindAutomation?: (automationId: string) => void | Promise<void>;
}
```
- 常量：`BOT_AGENT_KINDS=[{id:'claude',label:'Claude Code'},{id:'codex',label:'Codex'},{id:'gemini',label:'Gemini CLI'}]`；`BOT_PERMISSION_MODES=[{id:'supervised',label:'每步确认'},{id:'auto-edits',label:'自动改文件'},{id:'auto',label:'自动执行'}]`；`BOT_STATUS_FILTERS=[{id:'all',label:'全部'},{id:'enabled',label:'启用中'},{id:'disabled',label:'已停用'}]`。
- `emptyBotDraft(templates?, templateId?)`：`{name:'',avatar:'',purpose:'',templateId:'',workspaceId:'',agentKind:'claude',model:'',permissionMode:'auto-edits',soul:''}`；给了有效 templateId 则填 `templateId,purpose,soul`。
- `draftFromBot(bot)` → BotDraft（soul 取 bot.soul）。`draftFromTemplate(template, base?)` → 在 base（缺省 emptyBotDraft()）上设 `templateId,purpose,soul`。
- `validateBotDraft(draft, templates): string`（通过 `''`）：名空/超 40 `请填写同事名称（1–40 字）`/`名称不能超过 40 字`；职责空/超 500 `请填写职责（1–500 字）`/`职责不能超过 500 字`；avatar>8 `头像最多 8 个字符`；templateId 非空且未知 `请选择有效的模板`；agentKind 非法 `Agent 类型无效`；permissionMode 非法 `权限模式无效`；model>60 `模型名称不能超过 60 个字符`；soul>20000 `SOUL.md 不能超过 20000 个字符`。
- `buildBotIntroMessage(bot)`：严格输出 `你是 ${name}（${purpose}）。\n\n${soul||'（SOUL.md 为空）'}\n\n${memory||'（MEMORY.md 为空）'}\n\n请先自我介绍并等待任务。`（soul/memory 先 trim）。
- `botAvatarText(bot)`：avatar trim 非空用之，否则 name 首字符，否则 `AI`。
- `botStatusLabel(bot)` → `启用中`/`已停用`；`botStatusTone(bot)` → `'ok'|'muted'`。
- `filterBots(bots, query, status:'all'|'enabled'|'disabled')`：query 小写匹配 name/purpose/templateId + 状态过滤。
- `botCounts(bots)` → `{total,enabled,disabled}`。
- `boundAutomations(bot, automations)`：按 bot.automationIds 顺序解析，缺失忽略。
- `automationTriggerText(trigger?)`：webhook `Webhook 触发`；interval `每 ${everySeconds||0} 秒`；否则 `未配置触发`。
- `runStatusLabel(status)`：succeeded/ok `成功`；failed `失败`；running `运行中`；queued/pending `排队中`；否则 `未知`。`runStatusTone(status)` → `'ok'|'danger'|'active'|'muted'`。
- `memoryPreview(memory, limit=120)`：压缩空白，超 limit 截断加 `…`，空 `''`。`formatBotTime(iso)`：非法/空 `''`，否则本地 `MM-DD HH:mm`。
### BotCard.tsx
```ts
export interface BotCardProps { bot: BotRecord; templateName?: string; automations: AutomationLite[]; selected: boolean; busy?: boolean; onSelect: () => void; onToggle: () => void | Promise<void>; onChat: () => void | Promise<void>; }
```
- 根 `<button type="button" data-testid="bot-card" data-bot-id={bot.id} aria-pressed={selected}>`，类 `ao-bot-card`（选中 `is-selected`，停用 `is-disabled`），点击 onSelect。
- 内容：头像、名称、状态徽标 `bot-card-status`、职责、模板名、Agent+模型、绑定自动化数/前 2 名（空 `未绑定自动化`）。
- 按钮（stopPropagation）：`bot-card-chat`「对话」（`!bot.enabled||busy` disabled）；`bot-card-toggle`「停用」/「启用」（busy disabled）。
### BotsBoard.tsx
```ts
export interface BotsBoardProps { open: boolean; onClose: () => void; onStartChat?: (bot: BotRecord) => void | Promise<void>; editorComponent?: ComponentType<BotEditorComponentProps>; }
```
- `<Modal open={open} onClose={onClose} dialogClassName="ao-bots-dialog ao-modal--lg" overlayClassName="ao-bots-overlay" testId="bots-board" ariaBusy={busy||undefined}>`；标题「AI 同事」，副标题「从模板创建 AI 同事，绑定自动化并一键对话」。
- `open` 变 true 时 `Promise.allSettled([api.listBots(), api.listWorkspaces(), api.listAutomations()])`；bots/templates 失败显示 `bots-error`；workspaces/automations 失败降级 `[]`；`bots-refresh` 刷新。
- 左列：搜索 `bots-search`、筛选 `bot-filter-<id>`、计数 `bots-counts`（`共 N 位 · 启用 A · 停用 B`）、卡片列表。右列：`bot-detail`；无选中显示 `bots-empty`（无同事：`还没有 AI 同事，点击「新建同事」开始` 且含 `bots-empty-create`；有同事未选：`选择一位同事查看详情`）。
- 顶部 `bots-create`「新建同事」；未传 `editorComponent` 时 disabled。
- 详情：`bot-detail-name`、职责、模板名、Agent/模型/权限、`bot-soul`、`bot-memory`（空 `（空）`）、`bot-detail-automations`（空 `未绑定自动化`）。
- 运行记录：选中/刷新时 `api.listBotRuns(bot.id)`；`bot-runs` 每条 `bot-run`（状态+tone、formatBotTime(createdAt)、automationName、error）；空 `暂无运行记录`；失败 `bot-runs-error` 不阻塞。
- 操作：`bot-detail-chat`「对话」（`!bot.enabled||busy||!onStartChat` disabled，`await onStartChat(bot)` 失败显示错误）；`bot-detail-edit`「编辑」（无 editorComponent disabled）；`bot-detail-toggle`「停用/启用」→ `api.disableBot/enableBot` 替换；`bot-detail-delete`「删除」→ 确认态（`bot-delete-confirm`「确认删除」/`bot-delete-cancel`「取消」）→ `api.deleteBot(id)` 成功后移除并清选中。
- 编辑器槽：editor 状态 `{mode:'create'|'edit', bot: BotRecord|null}` 非空时，Modal 主体两列区改为只渲染 `<Editor open mode bot templates workspaces automations busy error onClose onWriteMemory onBindAutomation onUnbindAutomation />`（用 props 变量渲染，不要静态 import BotEditor；保留 Modal 外壳与标题）：
  - create `api.createBot(draft)` → 新 bot 置首、选中、关编辑器、拉运行记录；edit `api.updateBot(bot.id, draft)` → 替换并关；`onWriteMemory(mode,content)` → `api.writeBotMemory` 替换；`onBindAutomation/unbind` → 对应 api 替换；
  - api 失败把 `ApiError.message`（兜底 `操作失败，请重试`）写入 editorError/error，不崩溃；390px 无横向溢出；`open=false` 不崩。
### bots.css
- `.ao-bots-*`/`.ao-bot-*` 类；只用 `--ao-*` 变量；列表可滚动；两列 grid；`@media (max-width:720px)` 单列；`ao-bots-dialog` 宽 `min(1100px, calc(100vw - 24px))`。
## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/bots`
## 测试要求
- botsUtils：empty/draft/validate 各错误/buildBotIntroMessage 精确串（含空占位）/avatar/过滤/计数/绑定/trigger/run/memoryPreview/formatBotTime。
- BotCard：渲染、aria-pressed、onSelect、stopPropagation、停用 bot 对话禁用。
- BotsBoard（mock api + stub editorComponent）：取数/错误/空态、创建、编辑、停用启用、删除二次确认、MEMORY、绑定解绑、运行记录、搜索筛选、无 editor 新建禁用、对话 disabled 与 onStartChat。
## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
