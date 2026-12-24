# T2150-3 · 清理预览显示可释放体积（`plan.reclaimableBytes` → 「可释放 1 个工作树（约 1.5 MB）」）

## 背景
后端 v2.15.0 T2150-2 在 dryRun 的 `plan` 里新增 `reclaimableBytes`（将释放的 worktree 目录大小估算，字节）。前端清理预览应在「可释放 N 个工作树」后展示该体积，方便用户点「确认清理」前知道能腾出多少空间。

## 文件白名单
- `web/src/api/types.ts`（`WorktreeCleanupPlan` 增加一个可选字段）
- `web/src/components/worktrees/WorktreeBoard.tsx`
- `web/src/components/worktrees/WorktreeBoard.test.tsx`
- 不改其它文件。

## 契约（后端 v2.15.0）
```ts
export interface WorktreeCleanupPlan {
  ...现有字段...
  reclaimableBytes?: number; // 将释放的 worktree 目录大小估算（字节；无/未知时可能缺失或 0）
}
```

## 要求
1. `types.ts`：`WorktreeCleanupPlan` 增加 `reclaimableBytes?: number;`。
2. `WorktreeBoard.tsx`：
   - 新增模块级函数（导出以便测试可选）：
     ```ts
     export function formatReclaimableBytes(bytes: number | undefined): string
     ```
     规则：非有限数字 / `<= 0` / `undefined` → `''`；`< 1024` → `${Math.round(bytes)} B`；否则按 `KB/MB/GB/TB` 逐级除 1024：值 `>= 100` 取整，否则保留 1 位小数，如 `1.5 MB`、`128 MB`、`2.0 GB`。
   - `cleanupConfirmMessage` 的 plan + actionable 分支：`const size = formatReclaimableBytes(plan.reclaimableBytes);` 文案开头改为
     `扫描 ${preview.scanned} 个运行：可释放 ${release} 个工作树${size ? `（约 ${size}）` : ''}、删除 ${del} 个分支`，其余（`、N 个待检查`、`；另有 N 个含未提交/未合入改动会自动保留`、`（进行中 …）`）不变。
   - 非 actionable 空态、无 plan 回退文案、结果文案都不变。

## 现有基础（先读）
- `WorktreeBoard.tsx` `cleanupConfirmMessage`（~59-100 行）与 `WorktreeBoard.test.tsx` 的 plan 用例（~1416-1620 行，已有 `可释放 1 个工作树、删除 2 个分支` 等断言——现有 fixture 没有 `reclaimableBytes`，文案必须保持原样通过）。

## 测试要求（`WorktreeBoard.test.tsx` 增补）
1. `formatReclaimableBytes` 单测（或并入用例）：`undefined → ''`、`0 → ''`、`-1 → ''`、`512 → '512 B'`、`1572864 → '1.5 MB'`、`134217728 → '128 MB'`、`1536 → '1.5 KB'`、`2147483648 → '2.0 GB'`。
2. plan + actionable + `reclaimableBytes: 1572864`（releaseWorktrees 1, deleteBranches 2）→ 面板文本含 `可释放 1 个工作树（约 1.5 MB）、删除 2 个分支`，且确认清理仍可用。
3. `reclaimableBytes: 0` 或缺失 → 文本为 `可释放 1 个工作树、删除 2 个分支`（不出现 `（约`）。
4. actionable 为 0 的空态（但带 `reclaimableBytes: 99999` 之类）→ 不出现 `（约`。
5. 其余现有测试全部保持通过。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
