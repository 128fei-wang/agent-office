# T2230-2 · 前端：权限总开关「自动允许」（权限面板 + Composer 快捷开关，默认关闭）

先读 `docs/workbench/tasks/v2.23.0/README.md` 的「契约」，以及 `web/src/components/mainsession/PermissionPolicyModal.tsx`、`MainSessionView.tsx`（`respondPermission` 约 958-990 行、Composer 底部 hint 约 2068 行、`permissionsOpen` 渲染约 2233 行）、`SessionThread.tsx`/`sessionUtils.ts`（`extractPermissionEntries`）、`permissionPanels.css`、`mainsession.css`（末尾有 `/* ---- Observatory skin (v2.22.0) ---- */` 段，新样式追加在文件末尾即可）。

## 文件白名单
- `web/src/api/types.ts`、`web/src/api/client.ts`
- `web/src/components/mainsession/PermissionPolicyModal.tsx`、`PermissionPolicyModal.test.tsx`
- `web/src/components/mainsession/MainSessionView.tsx`、`MainSessionView.test.tsx`
- `web/src/components/mainsession/permissionPanels.css`、`mainsession.css`

不改其它文件；不新增 hex/rgba（只用 `var(--ao-*)` 或 `color-mix`）；Keep 全部既有 `data-testid`、可访问名、文案语义与既有行为。

## 要求

### 1. API 层
- `types.ts`：新增
  ```ts
  export interface AgentPermissionSettings { autoAllowAll: boolean; }
  export interface AgentPermissionSettingsResponse { ok: boolean; settings: AgentPermissionSettings; resolvedPending?: number; }
  ```
- `client.ts`：`api.getPermissionSettings()` → `request<AgentPermissionSettingsResponse>('/agent-sessions/permissions/settings')`；`api.setPermissionSettings(body: { autoAllowAll: boolean })` → POST 同路径，`{ method: 'POST', body, timeoutMs: 15000 }`。

### 2. `PermissionPolicyModal`：权限面板顶部「总开关」卡片
- 打开时与规则并行加载 `api.getPermissionSettings()`（**失败不阻塞规则列表**；看下方 mock 注意项）。State：`autoAllowAll`（默认 `false`）、`autoLoading`、`autoSaving`、`autoError`。
- 在 `.ao-permission-body` 顶部（notice 之后、loading/规则列表之前，**即使无规则/加载中也显示**）新增卡片：
  ```tsx
  <section className="ao-permission-auto" data-testid="permission-auto-allow" aria-label="自动允许总开关">
    <div className="ao-permission-auto__copy">
      <span className="ao-permission-eyebrow">总开关</span>
      <h3>自动允许所有权限请求</h3>
      <p>开启后，主会话与后台 Agent 的「需要你确认」会直接自动放行，不再弹出等待确认；关闭后恢复逐项确认。</p>
      {autoAllowAll ? <p className="ao-permission-auto__warn" role="status">已开启：所有工具请求（含高风险）都会自动放行，请仅在信任的本地任务期间使用。</p> : null}
      {autoError ? <p className="ao-permission-auto__error" role="alert" data-testid="permission-auto-allow-error">{autoError}</p> : null}
    </div>
    <button type="button" role="switch" aria-checked={autoAllowAll} aria-label="自动允许所有权限请求"
      className={`ao-switch${autoAllowAll ? ' is-on' : ''}`}
      data-testid="permission-auto-allow-switch"
      disabled={autoLoading || autoSaving}
      onClick={() => void toggleAutoAllow()}>
      <span className="ao-switch__knob" aria-hidden="true" />
    </button>
  </section>
  ```
  （可加可见的状态文字 `data-testid="permission-auto-allow-state"`「已开启 / 已关闭」。）
- `toggleAutoAllow`：`next = !autoAllowAll`；`setPermissionSettings({ autoAllowAll: next })`；成功用响应 `settings.autoAllowAll` 更新本地状态并调用可选回调 `onAutoAllowAllChange?.(value)`；失败 `autoError = '切换失败，请重试'`（不清空原状态）。保存中禁用开关。
- Props 增加可选：`autoAllowAll?: boolean; onAutoAllowAllChange?: (value: boolean) => void;`（若传入 `autoAllowAll` 则作为初始/受控显示值来源：当 prop 变化时同步本地状态；不传则自行加载）。
- **测试 mock 注意**：`PermissionPolicyModal.test.tsx` 的 `vi.mock('../../api/client')` 目前只 mock 了 `listPermissionRules` / `revokePermissionRule`。必须给 apiMocks 增加 `getPermissionSettings`（默认 `mockResolvedValue({ ok: true, settings: { autoAllowAll: false } })`）与 `setPermissionSettings`，并在 `beforeEach` 重置默认；新增用例：
  - 默认关闭：开关存在、`aria-checked="false"`、无警示文案；
  - 点击开启：调用 `setPermissionSettings({autoAllowAll:true})`，开关 `aria-checked="true"`，显示「已开启」警示；再次点击关闭调用 `{autoAllowAll:false}`；
  - 保存失败：开关保持原状态且显示错误（`permission-auto-allow-error`）；
  - 加载 settings 失败：规则列表仍正常显示，开关默认关闭且不崩。
  - 既有断言（标题/描述/加载/空态/列表/错误/撤销等）全部保持通过。

### 3. `MainSessionView`：快捷开关 + 自动应答兜底
- 状态：`autoAllowAll`（默认 `false`）、`autoAllowBusy`、`autoAllowError`；挂载/切会话时调用 `api.getPermissionSettings()`（**防御**：`if (typeof api.getPermissionSettings !== 'function') return;` + try/catch；失败静默按 `false`，不打断主流程）。
- Composer 底部 hint（`权限：… · 模型：…` 这次 span 之前/旁边）加入快捷开关：
  ```tsx
  <span className="ao-main-session-auto-allow">
    <span>自动允许</span>
    <button type="button" role="switch" aria-checked={autoAllowAll} aria-label="自动允许所有权限请求"
      className={`ao-switch ao-switch--compact${autoAllowAll ? ' is-on' : ''}`}
      data-testid="main-session-auto-allow-switch"
      disabled={autoAllowBusy}
      onClick={() => void toggleAutoAllowAll()}>
      <span className="ao-switch__knob" aria-hidden="true" />
    </button>
  </span>
  ```
  （保持原 `权限：{formatPermissionMode(...)} · 模型：…` 文本节点不变，现有 `toHaveTextContent('权限：自动接受文件编辑')` 必须仍通过。）`toggleAutoAllowAll`：调用 `api.setPermissionSettings({ autoAllowAll: !autoAllowAll })`，成功用返回值更新状态并清错；失败设置 `autoAllowError`（可在同一区域用 `role="alert"` 小字显示，`data-testid="main-session-auto-allow-error"`）。
- 传给 `PermissionPolicyModal`：`autoAllowAll={autoAllowAll}`、`onAutoAllowAllChange={(v) => setAutoAllowAll(v)}`（模态内切换后快捷开关同步）。
- **自动应答兜底（仅当总开关开启）**：新增一个 effect（依赖 `autoAllowAll`、`events`、`selectedSessionId`）：若 `autoAllowAll` 为真，用 `extractPermissionEntries(events)` 取当前会话未解决（无 `resolved`）的权限请求，对尚未自动提交过的 `requestId`（用 `useRef<Set<string>>` 去重，调用前先加入）调用 `respondPermission(requestId, 'allow')`；错误静默（`catch(() => {})`，不要移除去重记录以避免循环）。关闭开关时不自动提交任何请求。
- **测试 mock 注意**：`MainSessionView.test.tsx` 的 `apiMocks` 增加 `getPermissionSettings`、`setPermissionSettings`，`beforeEach` 默认 `getPermissionSettings.mockResolvedValue({ ok: true, settings: { autoAllowAll: false } })`、`setPermissionSettings.mockResolvedValue({ ok: true, settings: { autoAllowAll: true } })`；确保既有用例全绿。新增用例：
  - 默认关闭：`main-session-auto-allow-switch` 存在且 `aria-checked="false"`；
  - 点击开启：调用 `setPermissionSettings({autoAllowAll:true})`，`aria-checked="true"`；再点关闭调用 `{autoAllowAll:false}`；
  - 总开关开启（settings 返回 true）+ 存在未解决 `permission_request` 事件 → 自动调用 `respondAgentSessionPermission(sessionId, requestId, {decision:'allow'})` 一次，不重复；开关关闭时不自动调用，卡片保持可点；
  - 打开权限面板切换 → 快捷开关状态同步（可通过设置 mock 返回值/回调断言）。
  - 既有权限卡/快捷键/会话切换等全部用例保持通过。

### 4. 样式
- 在 `permissionPanels.css`、`mainsession.css` 末尾追加（Observatory 风格，token-only）：
  - `.ao-switch`：`position: relative; width: 42px; height: 25px; border-radius: var(--ao-radius-pill); border: 1px solid var(--ao-border-soft); background: var(--ao-surface-muted); padding: 0; transition: background var(--ao-dur-fast) var(--ao-ease-spring), border-color …;`；`.ao-switch__knob`：20px 圆 knob `background: var(--ao-surface-raised)` + `var(--ao-shadow-sm)`，`transform: translateX(2px)`；`.ao-switch.is-on`：`background: var(--ao-warning)`（琥珀警示）+ `border-color: transparent`，knob `transform: translateX(17px)`；`focus-visible` 用 `var(--ao-focus-ring)`；disabled opacity .55；`--compact` 38×22（knob 18px / 位移 16px）；颜色只用 `var(--ao-*)`。
  - `.ao-permission-auto`：实底卡片 `var(--ao-surface-muted)` / radius `var(--ao-radius-md)` / hairline / padding 14px 16px / flex 两端对齐 gap 16px；`h3` 14px/650；`p` 12.5px `var(--ao-muted)`；`__warn` `var(--ao-warning)` + `var(--ao-warning-soft)` 小胶囊/提示；`__error` `var(--ao-danger)`；移动端换行不溢出。
  - `.ao-main-session-auto-allow`：inline-flex，gap 6px，align center，12px `var(--ao-muted)`，开关开启时文字/开关琥珀；不影响 composer hint 行换行。
- 不改其它组件样式；不破坏 390px 布局（不新增横向溢出）。

## 验收命令
- `pnpm --dir web format`（仅白名单文件）
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/mainsession`
- `pnpm --dir web build`

## 交付格式
变更文件清单 / 验收命令与输出 / UI 交互与文案要点 / 测试是否改动（mock/断言）及原因 / 未完成与风险。
