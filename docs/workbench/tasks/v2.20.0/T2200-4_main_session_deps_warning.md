# T2200-4 · 修复 MainSessionView 既有 `react-hooks/exhaustive-deps` warning（恢复 lint 0 warning）

## 背景
`pnpm --dir web lint` 当前 0 error / 1 warning：
`web/src/components/mainsession/MainSessionView.tsx:454` — `React Hook useEffect has missing dependencies: 'selectSession', 'selectedSessionId', and 'sessions'`。
位置（约 448-454 行）：
```ts
useEffect(() => {
  if (!storeSelectedSessionId || storeSelectedSessionId === selectedSessionId) return;
  if (!sessions.some((item) => item.id === storeSelectedSessionId)) return;
  selectSession(storeSelectedSessionId);
}, [storeSelectedSessionId]);
```
`selectSession` 是组件内函数（约 1166 行，内部读 `selectedSessionId`、`lastSeqRef`、调 `setEvents/setEventsLoading/setEventsError/setEventsReadyFor/setCreatingMode/setSelectedSessionId`）。晨报「建议的下一步」#4。

## 文件白名单
- `web/src/components/mainsession/MainSessionView.tsx`
- `web/src/components/mainsession/MainSessionView.test.tsx`

不改其它文件；禁止用 `eslint-disable` 压制来“修复”；不改该同步语义（activity store 的 `selectedSessionId` 变化且存在于 `sessions` 时切换到该会话；不存在/相同则不动）。

## 要求
1. 用根治方式消除 warning，二选一（以更稳、改动更小为准）：
   - 把 `selectSession` 定义改为稳定回调（如 `useCallback`，依赖 `selectedSessionId`）并调整定义位置到该 effect 之前，effect 依赖补全为 `[storeSelectedSessionId, selectedSessionId, sessions, selectSession]`；或
   - 用 ref 持有最新 `selectSession`，effect 依赖补全为 `[storeSelectedSessionId, selectedSessionId, sessions]` 并调用 `ref.current(...)`。
   确保不会造成每次渲染重复执行副作用导致死循环/多余请求（`selectSession` 后 `selectedSessionId === storeSelectedSessionId`，guard 应让后续渲染直接 return）。
2. 回归测试（`MainSessionView.test.tsx`，如已有该路径用例则确认并补充断言）：
   - 在 activity store 中设置一个存在于 `sessions` 的 `selectedSessionId` → 视图切到该会话、不报错、不循环；设置不存在的 id → 不切换。
   - 现有全部用例保持通过。
3. 其它行为不变。

## 验收命令
- `pnpm --dir web typecheck`
- `pnpm --dir web lint`（输出必须 0 problems / 0 warnings）
- `pnpm --dir web format:check`（必要时先 `pnpm --dir web format` 只格式化白名单文件）
- `pnpm --dir web test --run src/components/mainsession`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出（含 lint 输出）/ 实现方式说明 / 未完成与风险 / 需主线程接线事项。
