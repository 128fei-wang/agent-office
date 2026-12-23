# T97-2 · 主会话行内批注面板前端（SessionAnnotations / annotationUtils）

## 目标
独立实现批注面板（纯展示 + props 回调）：列出批注（待发送 / 已发送 / 已解决）、按当前 diff 行锚点添加批注、删除、标记已解决、批量发送。T97-5 负责接线到改动面板与 API。

## 现有基础（先读）
- `web/src/components/review/DiffViewer.tsx`：`DiffSelection {file, line, lineEnd, side, lineContent, rowIds, anchorRowId}`
- `web/src/components/mainsession/changesPanel.css`、`web/src/styles/tokens.css`（样式只用 tokens 变量）
- 现有组件与测试风格：函数组件 + `interface` props + 2 空格单引号分号；`*.test.tsx` 用 Vitest + Testing Library

## 文件白名单（只新建，不改任何已有文件）
- `web/src/components/mainsession/annotationUtils.ts`
- `web/src/components/mainsession/SessionAnnotations.tsx`
- `web/src/components/mainsession/annotations.css`
- `web/src/components/mainsession/annotationUtils.test.ts`
- `web/src/components/mainsession/SessionAnnotations.test.tsx`

## 接口契约
### annotationUtils.ts（导出）
- `export interface SessionAnnotation { id: string; file: string; line: number; lineEnd: number; lineContent: string; body: string; status: 'open' | 'sent' | 'resolved'; createdAt: string; sentAt: string; requestId: string; }`
- `export interface AnnotationDraftInput { file: string; line: number; lineEnd?: number; lineContent?: string; body: string; }`
- `export interface AnnotationCounts { total: number; open: number; sent: number; resolved: number; }`
- `export const MAX_ANNOTATION_BODY = 2000;`
- `annotationStatusLabel(status)` → `待发送` / `已发送` / `已解决`
- `annotationStatusTone(status)` → `'open' | 'sent' | 'resolved'`（class 后缀）
- `sortAnnotations(items)` → createdAt 倒序（同刻按 id）
- `countAnnotations(items)` → `AnnotationCounts`
- `validateAnnotationBody(body)` → 中文错误文案或 `''`（空/仅空白、>2000 字）
- `formatAnnotationAnchor(a)` → `file:line` 或 `file:line-lineEnd`
- `buildSendLabel(openCount)` → open=0 时 `发送给主 Agent`，否则 `发送给主 Agent（N 条）`

### SessionAnnotations.tsx
```
export interface SessionAnnotationsProps {
  annotations: SessionAnnotation[];
  loading?: boolean;
  error?: string;
  busy?: boolean;
  draftAnchor?: { file: string; line: number; lineEnd?: number; lineContent?: string } | null;
  onAdd: (input: AnnotationDraftInput) => void | Promise<void>;
  onResolve: (id: string) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  onSend: () => void | Promise<void>;
  onRetry?: () => void;
}
export function SessionAnnotations(props: SessionAnnotationsProps): JSX.Element
```
- 顶部：标题「行内批注」+ 计数（待发送 / 已发送 / 已解决）+ 发送按钮「发送给主 Agent（N 条）」（open=0 或 busy 时禁用）。
- 添加区：显示锚点 `file:line`（无锚点提示「在 diff 行上点击选择要批注的位置」）；`textarea`（maxLength 2000，placeholder「写下这条批注…」）；校验失败显示中文错误且不调用 `onAdd`；「添加批注」按钮（无锚点或正文校验失败或 busy 时禁用）；成功后清空输入。
- 列表：每条显示锚点（等宽）、状态徽标、正文（保留换行）、创建时间（原字符串即可）；open 显示「删除」+「标记已解决」，sent 显示「删除」，resolved 显示「删除」；空态「还没有批注」；loading 显示「加载中…」；error 显示错误文本 +「重试」（onRetry 存在时）。
- 交互：不弹 `window.confirm`；回调不 await 也不影响禁用逻辑（由父组件传 busy）；390px 无横向溢出（flex-wrap、`min-width: 0`、`overflow-wrap: anywhere`）。
- 样式写进 `annotations.css`，只用 `tokens.css` 变量。

## 验收命令
- `pnpm --dir web typecheck`
- `pnpm --dir web lint`
- `pnpm --dir web test --run src/components/mainsession/annotationUtils.test.ts src/components/mainsession/SessionAnnotations.test.tsx`
- `pnpm --dir web format:check`（若报格式：`pnpm --dir web exec prettier --write` 只改你这 5 个文件）

## 测试要求
- annotationUtils：每个函数正常/边界（排序、计数、空/2000/2001 校验、锚点、发送按钮文案、状态标签）。
- SessionAnnotations：空态；有 draftAnchor 时添加调用 onAdd 且参数正确、空/超长正文不调用并显示错误；发送按钮计数与禁用、点击 onSend；resolve/delete 回调；loading/error+重试；列表徽标与状态操作；无锚点提示。
- 不联网、不依赖真实 bridge，不修改白名单外文件。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
