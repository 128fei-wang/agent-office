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

## 关键陷阱（前一次尝试已踩坑，务必避免）
`storeSelectedSessionId = useMainSessionActivityStore((s) => s.selectedSessionId)`（约 234 行）；它上面的 effect（约 444 行）会在 `selectedSessionId` 变化时把本地选择写回 store。
若简单把 `selectSession`（`useCallback([selectedSessionId])`）与 `selectedSessionId` 加进该 effect 依赖：
- 用户点击切换会话 A（原为 B）→ 本次渲染 `selectedSessionId=A`、`storeSelectedSessionId` 仍是 B；effect 顺序执行：先写 store=A，再跑同步 effect（闭包里 store 仍是 B）→ `B !== A` 且 B 存在 → `selectSession(B)` 切回 B → 下一次渲染 store=A、local=B → 再切到 A … **无限回弹（Maximum update depth exceeded）**，既有「增量轮询…切换」用例（约 944-1010 行）会挂。
- 正确做法：在同步 effect 内读取「最新」值再比较，而不是闭包旧值。例如：
  ```ts
  useEffect(() => {
    const target = useMainSessionActivityStore.getState().selectedSessionId;
    if (!target || target === selectedSessionId) return;
    if (!sessions.some((item) => item.id === target)) return;
    selectSession(target);
  }, [selectSession, selectedSessionId, sessions, storeSelectedSessionId]);
  ```
  （或保持原依赖 `[storeSelectedSessionId]`，用 latest-ref 持有 `selectedSessionId / sessions / selectSession` 并在 effect 里读 `ref.current`；两种都能让 eslint 满意且不改变原语义。）
  验证语义：①用户点击 -> 只切到点击目标，不回弹、不重复拉 events；②外部（activity store）改 `selectedSessionId` 为已存在会话 -> 切换过去；不存在 -> 不动。

## 要求
1. 用根治方式消除 warning：推荐「同步 effect 内读取 store 最新值（`getState()`）+ 补全依赖」，或 latest-ref 方案；禁止 `eslint-disable`。
2. 确保用户点击切换会话不回弹、不循环、不重复拉 events（现有「增量轮询使用 since=lastSeq…切换/卸载后清理定时器」用例必须通过）。
3. 回归测试（`MainSessionView.test.tsx`，如已有该路径用例则确认并补充断言）：
   - 在 activity store 中设置一个存在于 `sessions` 的 `selectedSessionId` → 视图切到该会话、不报错、不循环；设置不存在的 id → 不切换。
   - 用户点击会话项切换 → 停在点击目标；再快速点击另一项也正确。
   - 现有全部用例保持通过。
4. 其它行为不变。

## 验收命令
- `pnpm --dir web typecheck`
- `pnpm --dir web lint`（输出必须 0 problems / 0 warnings）
- `pnpm --dir web format:check`（必要时先 `pnpm --dir web format` 只格式化白名单文件）
- `pnpm --dir web test --run src/components/mainsession`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出（含 lint 输出）/ 实现方式说明 / 未完成与风险 / 需主线程接线事项。
