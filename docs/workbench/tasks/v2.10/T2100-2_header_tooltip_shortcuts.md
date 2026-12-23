# T2100-2 · 顶栏按钮 tooltip 提示面板快捷键：「待处理」加 `（g 然后 n）`、「添加外部 Agent」加 `（g 然后 x）`

## 背景
v2.9.0 新增面板快捷键 `g` 然后 `n`（打开需要你处理收件箱）/ `g` 然后 `x`（打开添加外部 Agent 弹层），但只在 `?` 帮助与快捷键列表里能看到；导航项 tooltip 已有「（g 然后 w）」这类提示（v2.1.0），顶栏对应按钮的 `title` 还没有。Orca 式顺手：鼠标悬停即可发现。

## 目标
`WorkspaceHeader.tsx`：
- Needs You 按钮（`data-testid="open-needsyou"`）的 `title` 在末尾追加 `（g 然后 n）`：`${needsYouLabel}：Gate 审批、等待输入与失败 Worker（g 然后 n）`；`aria-label` 保持 `needsYouLabel` 不变。
- 「添加外部 Agent」直显按钮（`data-testid="open-external-agents"` 直显那一个）`title` 改为 `添加外部 Agent（g 然后 x）`；`aria-label` 保持 `添加外部 Agent` 不变（现有测试断言 aria-label，勿改）。
- 溢出菜单里的「添加外部 Agent」菜单项：如已有 `title` 则同样追加 `（g 然后 x）`；没有 `title` 就新增 `title="添加外部 Agent（g 然后 x）"`（`aria-label` 仍为 `添加外部 Agent`）。
- 不改其它按钮的 `title`/`aria-label`/`data-testid`。

## 现有基础（先读）
- `web/src/components/shell/WorkspaceHeader.tsx`：`needsYouLabel = normalizedNeedsYou > 0 ? `需要你处理（${normalizedNeedsYou} 项）` : '需要你处理'`（~387）；Needs You 按钮 `aria-label={needsYouLabel}`、`title={`${needsYouLabel}：Gate 审批、等待输入与失败 Worker`}`（~585-590）；直显外部 Agent 按钮 `aria-label="添加外部 Agent" title="添加外部 Agent"`（~638-648）；溢出菜单内 `data-testid="open-external-agents"` 菜单项（~849 一带，`aria-label="添加外部 Agent"`）。
- `web/src/components/shell/WorkspaceHeader.test.tsx`（断言 `open-external-agents` 的 `aria-label` 为 `添加外部 Agent`、textContent 等；如有 `title` 精确断言需按新值更新）。

## 文件白名单
- 改 `web/src/components/shell/WorkspaceHeader.tsx`、`WorkspaceHeader.test.tsx`
- 不改其它文件

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/shell`
- `bash scripts/check.sh`

## 测试要求（`WorkspaceHeader.test.tsx` 增补/更新）
- `open-needsyou` 的 `title` 以 `：Gate 审批、等待输入与失败 Worker（g 然后 n）` 结尾，`aria-label` 仍为 `需要你处理` 或 `需要你处理（N 项）`。
- 直显 `open-external-agents` 的 `title` 为 `添加外部 Agent（g 然后 x）`，`aria-label` 仍为 `添加外部 Agent`。
- 溢出菜单内 `open-external-agents`（`within(menu)`）`title` 含 `（g 然后 x）`，`aria-label` 仍为 `添加外部 Agent`。
- 其它按钮断言保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
