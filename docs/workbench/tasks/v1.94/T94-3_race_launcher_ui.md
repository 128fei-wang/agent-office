# T94-3 · 同题竞速启动器前端（RaceLauncher / raceUtils）

## 目标
在 `web/src/components/worktrees/` 下新建「同题竞速」启动器：输入一句 prompt，勾选 2–4 个已就绪 Agent，可选模型/effort/权限，一次调用后端 `launchRace` 创建并行 worktree Worker，并展示每个 Agent 的启动结果与错误。**不修改任何共享文件**，不直接 import `api`（全部通过 props 注入）。

## 现有基础（先读）
- `web/src/components/modal/Modal.tsx`（`ModalProps`：open/onClose/labelledBy/initialFocusRef/testId/overlayTestId）。
- `web/src/components/mainsession/QuickAskPanel.tsx` + `quickAsk.css`（弹窗/表单/tokens 风格）。
- `web/src/components/mainsession/WorkerDispatchPanel.tsx` 与 `workerDispatchUtils.ts`（Agent 选择、模型/effort/权限选项、中文错误与表单校验写法，可参考但不要改）。
- `web/src/api/types.ts` 的 `AgentRuntimeInfo`（字段：id/name/state/available/reason/supportsModel/supportsEffort/supportedEfforts/permissionModes）。

## 文件白名单
- 新建：`web/src/components/worktrees/raceUtils.ts`、`RaceLauncher.tsx`、`raceUtils.test.ts`、`RaceLauncher.test.tsx`
- 禁止：改白名单外任何文件（不改 client/types/App/WorkspaceNav；不依赖 T94-2 的 `worktreeUtils.ts`——并行开发，两套类型各自独立）；commit/push。

## 接口契约（类型都放在 `raceUtils.ts`，供 T94-4 接线）
```ts
export const RACE_MIN_AGENTS = 2;
export const RACE_MAX_AGENTS = 4;
export const RACE_PROMPT_MAX = 8000;
export interface RaceAgentOption {
  id: string; name: string; ready: boolean; reason?: string; state?: string;
  supportsModel?: boolean; supportsEffort?: boolean; supportedEfforts?: string[];
  permissionModes?: string[];
}
export interface RaceAgentDraft { agentKind: string; model?: string; effort?: string; permissionMode?: string; }
export interface RaceRequest { workspaceId: string; prompt: string; agents: RaceAgentDraft[]; }
export interface RaceResultItem { agentKind?: string; agentName?: string; status?: string; taskId?: string; dispatchId?: string; codeRunId?: string; error?: string; }
export interface RaceResult { run?: { id?: string; objective?: string; status?: string }; items?: RaceResultItem[]; count?: number; }
export function raceComboKey(agent: RaceAgentDraft): string; // `${agentKind}|${model||''}|${effort||''}|${permissionMode||''}`
export function validateRaceDraft(input: { workspaceId?: string; prompt: string; agents: RaceAgentDraft[] }): string;
// 中文错误或 ''：未选工作区「请选择工作区」；prompt 去空白为空「请填写竞速题目」；>8000「题目不能超过 8000 个字符」；
// agents <2「请至少选择 2 个 Agent」；>4「最多选择 4 个 Agent」；组合重复「同一 Agent 组合不能重复」；未选任何可用 Agent 同上
export function buildRaceRequest(input: { workspaceId: string; prompt: string; agents: RaceAgentDraft[] }): RaceRequest; // trim prompt，省略空 model/effort，permissionMode 缺省 'auto-edits'
export function summarizeRaceResult(result: RaceResult): string; // 例：「已启动 2 个竞速 Worker」；有失败项：「已启动 1 个竞速 Worker，1 个启动失败」；0 成功：「竞速未启动」；附 run.id 摘要
export function raceErrorMessage(error: unknown): string; // Error.message / {error} / 兜底「启动竞速失败，请重试」
```
`RaceLauncher.tsx`：
```ts
export interface RaceLauncherProps {
  open: boolean;
  onClose: () => void;
  workspaces: { id: string; name: string }[];
  defaultWorkspaceId?: string;
  loadAgents: (refresh?: boolean) => Promise<RaceAgentOption[]>; // T94-4 把 api.listAgentSessionAgents 映射过来
  launchRace: (body: RaceRequest) => Promise<RaceResult>;
  onLaunched?: (result: RaceResult) => void;
}
```
- `<Modal open={open} onClose={onClose} ... testId="race-launcher" overlayTestId="race-overlay">`，标题「同题竞速」，副标题说明「同一题目在各自 worktree 并行走 2–4 个 Agent，对比 diff 后择优验收」。
- `open` 变 true 时调用 `loadAgents(false)`；加载中显示 `data-testid="race-agents-loading"`；失败显示中文错误（`raceErrorMessage`）+ 重试按钮 `data-testid="race-agents-retry"`（调用 `loadAgents(true)`）。
- 表单：
  - 工作区 `<select data-testid="race-workspace">`（默认 `defaultWorkspaceId` 或首个）。
  - 题目 `<textarea data-testid="race-prompt">`，显示字数 `x/8000`。
  - Agent 列表：每个 option 一个 checkbox `data-testid={`race-agent-${id}`}`（label 显示 name + 就绪状态；`!ready` 时 disabled 并显示 `未就绪：${reason}`；默认不勾选）。
  - 已勾选 Agent 的「高级选项」折叠（按钮 `data-testid="race-advanced-toggle"`，默认折叠）：勾选后显示——`supportsModel` 时模型输入 `data-testid={`race-model-${id}`}`；`supportsEffort && supportedEfforts?.length` 时 effort 下拉 `data-testid={`race-effort-${id}`}`；权限下拉 `data-testid={`race-permission-${id}`}`（`supervised` 监督模式 / `auto-edits` 自动编辑，默认 `auto-edits`）。
  - 提交按钮 `data-testid="race-submit"`（busy 时禁用并显示「正在启动…」）：先 `validateRaceDraft`，不通过把中文错误显示在 `data-testid="race-error"`（role="alert"）且不调用 launchRace；通过则 `launchRace(buildRaceRequest(...))`。
- 结果：成功后显示 `data-testid="race-result"`（`summarizeRaceResult(result)` + 每个 item 一行：agentName/agentKind、`已启动` 或中文 `error`，并列出 `codeRunId`/`taskId`，如有 `run.id` 显示），调用 `onLaunched(result)`；失败显示 `race-error`（中文），保留输入可重试。关闭按钮 `data-testid="race-close"` 调 onClose；切换 `open` 为 false 后重新打开保留上次输入但清除错误/结果（或重置结果，测试固定一种即可）。
- 测试：`raceUtils.test.ts`（校验/构建/去重/摘要/错误映射全分支）；`RaceLauncher.test.tsx`（loadAgents 成功与失败重试；未就绪 Agent 禁用+原因；表单校验（空题、1 个 Agent、>4、重复）；高级选项展开与提交 body 正确（含 permissionMode/model/effort、缺省 auto-edits）；成功展示结果并调 onLaunched；失败显示中文错误并可重试）。样式只用 tokens 变量（可在 `RaceLauncher.tsx` 引入 `./worktrees.css`？**不要**——该文件归 T94-2；本任务只用内联 className，样式由 T94-4 统一在 worktrees.css 补，或使用已有通用 `ao-modal-*` 类）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项（props 与类型导出）。
