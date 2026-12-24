# T2160-2 · 「派 Worker」Base 分支留空提示改为「仓库当前分支」（配合默认基准改为 HEAD）

## 背景
后端 v2.16.0 T2160-1 把新建 code run 的默认基准从「工作区创建时快照 `workspace.base`（常常过期）」改为仓库当前分支 HEAD；`WorkerDispatchPanel` 的 Base 分支输入框 placeholder 仍写「留空使用工作区默认分支，如 dev」，与新行为不符。

## 文件白名单
- `web/src/components/mainsession/WorkerDispatchPanel.tsx`
- `web/src/components/mainsession/WorkerDispatchPanel.test.tsx`

## 要求
1. `WorkerDispatchPanel.tsx`：`data-testid="worker-dispatch-base-branch"` 输入框
   `placeholder` 改为 `留空使用仓库当前分支，如 dev`，并加 `title="留空时以仓库当前分支（HEAD）为基准创建 worktree"`。
   其它行为/校验/文案不变。
2. `WorkerDispatchPanel.test.tsx`：新增 1 个用例断言该输入框的 `placeholder` 为 `留空使用仓库当前分支，如 dev`（`toHaveAttribute('placeholder', ...)`）；现有用例全部保持通过。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/mainsession`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
