# T99-3 · AI 同事编辑器前端（BotEditor.tsx + botsEditor.css）
## 目标
新建 `BotEditor.tsx`（表单面板，非 Modal，内嵌在 BotsBoard Modal 主体里）与 `botsEditor.css` + Vitest：模板选择、名称/头像/职责/工作区/Agent/模型/权限/SOUL.md 编辑、MEMORY.md 追加/覆盖、绑定/解绑已有自动化、校验与提交。纯受控回调，不直接调用 `api`。
## 现有基础（先读）
- `web/src/components/bots/botsUtils.ts`（T99-2 已建，先读）：导出类型 `BotTemplate, BotRecord, BotRunRow, AutomationLite, WorkspaceLite, BotDraft, BotEditorComponentProps`；常量 `BOT_AGENT_KINDS, BOT_PERMISSION_MODES`；函数 `emptyBotDraft, draftFromBot (若不存在用 bot 字段自行组装), draftFromTemplate, validateBotDraft, memoryPreview, formatBotTime`。
- `web/src/components/bots/BotsBoard.tsx`（T99-2）：在 Modal 主体里渲染 `<BotEditor ...>` 并传入 `BotEditorComponentProps` 全部回调；`open=false` 时应返回 null。
- `web/src/styles/tokens.css`：CSS 只用 `--ao-*` 变量（如 `--ao-surface/--ao-surface-raised/--ao-border/--ao-text/--ao-text-2/--ao-muted/--ao-accent/--ao-accent-soft/--ao-danger/--ao-radius-md/--ao-space-*`）。
- 测试参考 `web/src/components/workflows/WorkflowsPanel.test.tsx`（RTL + fireEvent/userEvent；纯组件不 mock api）。
## 文件白名单
- 新建 `web/src/components/bots/BotEditor.tsx`
- 新建 `web/src/components/bots/botsEditor.css`
- 新建 `web/src/components/bots/BotEditor.test.tsx`
- 只新建文件；不改任何既有文件/后端/脚本；不 commit/push；不联网
## 接口契约
### 组件签名
```ts
import type { BotEditorComponentProps } from './botsUtils';
export function BotEditor(props: BotEditorComponentProps) { ... }
```
`props`：`open, mode:'create'|'edit', bot:BotRecord|null, templates, workspaces, automations, busy?, error?, onClose, onSubmit(draft), onWriteMemory?(mode,content), onBindAutomation?(aid), onUnbindAutomation?(aid)`。
### 结构与行为
- 根：`open` 为 false 返回 `null`；否则 `<section className="ao-bot-editor" data-testid="bot-editor" aria-label={mode==='create' ? '新建 AI 同事' : '编辑 AI 同事'}>`。
- 头部：标题（`新建 AI 同事` / `编辑 <bot.name>`）、关闭按钮 `data-testid="bot-editor-close"`（调 onClose）。保留一个「取消」按钮 `bot-editor-cancel`（调 onClose）。
- 草稿状态：`useState<BotDraft>`，在 `open/mode/bot?.id/templates` 变化时初始化：create → `emptyBotDraft(templates)`；edit → 由 `bot` 组装 BotDraft（`soul: bot.soul` 等，缺字段用空串/默认值）。本地错误 `localError`（props.error 与 localError 任一非空即显示 `data-testid="bot-editor-error"`，优先显示 localError || error）。
- 模板区（仅 create）：网格 `data-testid="bot-editor-templates"`，每个模板按钮 `data-testid="bot-editor-template-<template.id>"`（显示 name + description；选中加 `is-selected` 与 `aria-pressed`）；点击 → `setDraft((prev) => draftFromTemplate(template, prev))`（填 `templateId/purpose/soul`）。edit 模式显示当前模板名（只读），不允许改模板。
- 表单字段（label 用 htmlFor + id，input/textarea 用 `data-testid` 如下）：
  - `bot-editor-name`（input，名称，maxLength 80，占位 `例如：修 CI 的同事`）
  - `bot-editor-avatar`（input，头像 emoji/字，maxLength 8）
  - `bot-editor-purpose`（textarea，职责，maxLength 600）
  - `bot-editor-workspace`（select：`不绑定工作区` value '' + workspaces `{id,name||id}`）
  - `bot-editor-agent`（select：BOT_AGENT_KINDS）
  - `bot-editor-model`（input，可空，占位 `留空使用默认模型`）
  - `bot-editor-permission`（select：BOT_PERMISSION_MODES）
  - `bot-editor-soul`（textarea，SOUL.md 内容，rows≥8）
- 编辑模式追加（仅 `mode==='edit' && bot`）：
  - MEMORY.md 区：当前内容预览 `bot-editor-memory-view`（`bot.memory || '（空）'`，max-height 滚动）；输入 `bot-editor-memory-input`（textarea）；按钮 `bot-editor-memory-append`「追加到 MEMORY.md」与 `bot-editor-memory-overwrite`「覆盖 MEMORY.md」：内容 trim 为空或 busy 或对应回调缺失时 disabled；点击 `await onWriteMemory?.(mode, text)`，成功清空输入框，异常把 `error.message` 写 localError。
  - 自动化绑定区 `bot-editor-bindings`：列出 `automations`，每项 checkbox `data-testid="bot-editor-automation-<automation.id>"`（label 显示 name + enabled/停用）；`checked = bot.automationIds.includes(id)`；切换时 `checked ? await onUnbindAutomation?.(id) : await onBindAutomation?.(id)`（busy 或无回调 disabled）；`automations` 为空显示 `暂无自动化，请先在「生态中心 → 自动化」创建`。
- 提交：按钮 `data-testid="bot-editor-submit"`，文字 `创建同事` / `保存修改`，`busy` 时 disabled；点击：`const err = validateBotDraft(draft, templates); if (err) { setLocalError(err); return; }` 然后 `try { await onSubmit(draft); } catch (e) { setLocalError(e?.message || '保存失败，请重试'); }`。注意提交的 draft：create 用当前 draft；edit 的 `templateId` 保持 bot.templateId。
- 受控更新：所有字段 onChange 更新 draft 对应字段并清空 localError。
### botsEditor.css
- 只 `.ao-bot-editor*` 类 + `--ao-*` 变量；两列表单网格，窄屏（`@media (max-width:720px)`）单列；`max-height: 70vh; overflow:auto`；按钮/输入框焦点可见（`--ao-focus-ring`）。
## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/bots`
## 测试要求（BotEditor.test.tsx，纯 RTL）
1. `open=false` 不渲染；create 渲染标题与模板网格；点模板 `template-review` 后 purpose/soul 输入框值被填入。
2. 校验：名称空点提交显示 `请填写同事名称（1–40 字）` 且 onSubmit 未被调用；填好必填后点提交以正确 draft 调用 onSubmit（含 name/avatar/purpose/templateId/agentKind/model/permissionMode/soul）。
3. edit 模式：初始值来自 bot；改名称后提交 draft.name 更新；不显示模板选择器；onClose 由关闭/取消触发。
4. 编辑模式 MEMORY：输入后点追加 → `onWriteMemory('append', text)` 且输入框清空；覆盖 → `onWriteMemory('overwrite', text)`；空内容按钮禁用；onWriteMemory 抛错显示错误。
5. 绑定：已绑定勾选、点击未绑定调 `onBindAutomation(id)`、点击已绑定调 `onUnbindAutomation(id)`；无 automations 文案；busy 时提交/绑定按钮 disabled。
6. onSubmit 抛错显示 error；props.error 显示。
7. 不改白名单外文件；不联网、不接真实 bridge。
## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
