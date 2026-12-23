# T230-1 · 网络错误统一中文文案（消除 `Failed to fetch` 透传）

## 背景（实测）
bridge 断开期间，状态栏与 Worker 面板出现英文 `Failed to fetch`（浏览器 `fetch` TypeError 透传）；刷新/加载失败时也可能把 `Load failed`/`NetworkError` 等原文给用户看。

## 目标
在共享工具 `web/src/utils/format.ts` 定义网络错误识别与友好文案；`api/client.ts` 的 `request()` 在网络异常时抛出中文 `ApiError`；各错误格式化函数遇到网络错误时统一输出中文，不再出现英文网络错误原文。

## 现有基础（先读）
- `web/src/utils/format.ts`：`errorMessage(err)`（现直接返回 err.message）与 `format.test.ts`。
- `web/src/api/client.ts`：`request<T>()`（~204 行）：`fetch` 抛错时 `catch (err)`：`ApiError` 重抛、`AbortError` → `ApiError('请求超时', 0, 'timeout')`、其余原样 `throw err`（网络错误原文由此透传）。
- `web/src/components/mainsession/workerDetailUtils.ts`：`describeWorkerError(error, fallback)`（~748 行）。
- `web/src/components/mainsession/changesUtils.ts`：`formatChangesError/formatLoadError/formatCommitError/formatRollbackError`。
- `web/src/components/workflows/workflowUtils.ts`：`workflowErrorText`（已有部分 `Failed to fetch` 处理，参考其写法）。
- `web/src/components/bots/BotEditor.tsx`：本地 `errorMessage(err, fallback)`（~25 行）。
- `web/src/components/timeline/TimelinePanel.tsx`：本地 `errorMessage(error)`（~102 行）。
- 相关测试：`format.test.ts`、`workerDetailUtils.test.ts`（如存在）、`changesUtils.test.ts`、`workflowUtils.test.ts`、`BotEditor.test.tsx`、`TimelinePanel.test.tsx` 等（按实际存在为准）。

## 文件白名单
- 改 `web/src/utils/format.ts`、`web/src/utils/format.test.ts`
- 改 `web/src/api/client.ts`（如存在 `web/src/api/client.test.ts` 可增补）
- 改 `web/src/components/mainsession/workerDetailUtils.ts`（+ 对应测试）
- 改 `web/src/components/mainsession/changesUtils.ts`（+ `changesUtils.test.ts`）
- 改 `web/src/components/workflows/workflowUtils.ts`（+ `workflowUtils.test.ts`）
- 改 `web/src/components/bots/BotEditor.tsx`、`web/src/components/timeline/TimelinePanel.tsx`（+ 对应测试按需）
- 不改其它文件（特别是 `StatusBar.tsx` 由 T230-2 负责）

## 接口契约
### `utils/format.ts`
```ts
export const NETWORK_UNREACHABLE_MESSAGE = '无法连接本机服务，请确认 Agent Office 正在运行后重试';
export function isNetworkErrorMessage(message: unknown): boolean;
// 匹配（大小写不敏感）：failed to fetch | load failed | networkerror | network request failed | err_connection_refused | err_network | err_internet_disconnected | fetch failed | networkerror when attempting to fetch
export function errorMessage(err: unknown): string;
// 现有行为保留；若从 err（message 或 String(err)）识别为网络错误 → 返回 NETWORK_UNREACHABLE_MESSAGE（不返回英文原文）；
```
### `api/client.ts` `request()`
- `catch (err)`：`ApiError` 重抛；`AbortError` 同现在「请求超时」；若 `isNetworkErrorMessage(err?.message || String(err))` → `throw new ApiError(NETWORK_UNREACHABLE_MESSAGE, 0, 'network_error', {})`；其它原样抛出（注意 `request` 在浏览器 `window` 环境；不要在模块顶层访问 window）。
### 其它错误格式化
- `describeWorkerError(error, fallback)`：若错误文本是网络错误 → 返回 `NETWORK_UNREACHABLE_MESSAGE`（不拼英文/不返回 fallback）；其它行为不变。
- `changesUtils` 的 `format*Error`：内部调用 `errorMessage` 或用 `isNetworkErrorMessage`，网络错误 → `NETWORK_UNREACHABLE_MESSAGE`（可加前缀如「加载改动失败：」+ 中文原因，但不得含英文原文）；已有非网络错误行为保持。
- `workflowErrorText`：保持现有中文映射（已是中文的可不改）；如仍可能透传英文网络错误则统一为 `NETWORK_UNREACHABLE_MESSAGE`。
- `BotEditor.tsx` / `TimelinePanel.tsx` 的本地 `errorMessage`：网络错误 → `NETWORK_UNREACHABLE_MESSAGE`，其它保持原逻辑（有中文 fallback 的行为不变）。
- 不改变任何成功路径、不改变 HTTP 错误（`ApiError` 带 status/code）的文案格式。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/utils/format.test.ts src/components/mainsession src/components/workflows src/components/bots src/components/timeline src/api`
- `pnpm --dir web test --run`（全量回归）
- `bash scripts/check.sh`

## 测试要求
- `format.test.ts`：`isNetworkErrorMessage` 各关键词（Failed to fetch / Load failed / NetworkError / ERR_CONNECTION_REFUSED / 普通中文错误 false / 空 false）；`errorMessage(new TypeError('Failed to fetch')) === NETWORK_UNREACHABLE_MESSAGE`；普通 Error 仍返回原文；非 Error 输入行为保持。
- `client.ts`（如有测试）：`fetch` mock reject `TypeError('Failed to fetch')` → 抛 `ApiError` code `network_error`、message 为中文；AbortError 仍为「请求超时」。
- `describeWorkerError` / `changesUtils` / workflow / BotEditor / Timeline 对应测试：喂 `new TypeError('Failed to fetch')` 输出中文 `NETWORK_UNREACHABLE_MESSAGE`（或含中文原因的文案，且断言不含 `Failed to fetch`）。
- 现有测试全部保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
