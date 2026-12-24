# T2170-1 · 工作树「查看改动」失败提示中文化（`worktree_missing` 等改用 `codeRunErrorMessage`）

## 背景（2026-12-24 晚间真机功能测试发现）
工作树看板 → 失败卡片（worktree 已被释放/缺失，如 `cr-7e5512f4ea`）点「查看改动」→ diff 抽屉显示原始技术错误：`加载改动失败：worktree_missing (409)：worktree is missing`。项目已有 `web/src/components/review/codeRunErrors.ts` 的 `codeRunErrorMessage(err)`（`worktree_missing` → `工作区已不存在，无法执行 Git 操作`，`CodeRunActions` / `CreatePrDialog` 已在用），但 `WorktreeDiffDrawer.tsx` 用的是通用 `errorMessage(err)`。

## 文件白名单
- `web/src/components/worktrees/WorktreeDiffDrawer.tsx`
- `web/src/components/worktrees/WorktreeDiffDrawer.test.tsx`

## 要求
- `WorktreeDiffDrawer.tsx`：`import { codeRunErrorMessage } from '../review/codeRunErrors';`；`.catch` 里改为
  `const detail = codeRunErrorMessage(err).trim(); setError(detail ? `加载改动失败：${detail}` : '加载改动失败，请重试');`
  （`errorMessage` import 若不再使用则删除）。
- 其它文案/行为不变。`codeRunErrorMessage` 对未知 code 返回原文（无 code 的普通错误如「网络中断」保持「加载改动失败：网络中断」）。

## 测试要求（`WorktreeDiffDrawer.test.tsx` 增补）
1. 现有用例保持通过（无 code 普通错误 → 「加载改动失败：网络中断」）。
2. 新增：`getRunDiff` reject 带 `code: 'worktree_missing'` 的错误（如 `Object.assign(new Error('worktree_missing (409)：worktree is missing'), { code: 'worktree_missing' })`，可参考 `src/components/review/CodeRunActions.test.tsx` 的构造）→ diff 区域文本含 `加载改动失败：` 与 `工作区已不存在，无法执行 Git 操作`，并含诊断 `worktree_missing`；`重试` 仍可用（点击后再次调用 `getRunDiff`）。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/worktrees`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
