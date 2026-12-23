# T240-3 · Needs You 收件箱类型筛选记忆：选中的 kind 跨刷新持久化

## 背景
v2.2.0 Needs You 统一收件箱新增类型筛选 chips（审批 / Gate / 失败 / 等待 / 工作流 / 外部结果 / 返工升级），但刷新/重开收件箱总是回到「全部」。Orca 式顺手：上次看的类型，回来还在。

## 目标
在 `needsYouCenterUtils.ts` 增加纯函数（校验/读写 localStorage），`NeedsYouInbox` 统一模式下的 `kindFilter` 初值从存储读取、变更时写回；非法/无存储回退 `'all'`。

## 现有基础（先读）
- `web/src/components/needsyou/NeedsYouInbox.tsx`：`const [kindFilter, setKindFilter] = useState<NeedsYouKindFilter>('all');`（~279 行）、`filteredUnifiedItems = useMemo(() => filterNeedsYouItems(unifiedItems, kindFilter), …)`、chips 渲染 `needs-you-kind-chip-<id>`、空态 `needs-you-filter-empty` / `needs-you-filter-empty-clear`（点击「查看全部」会 setKindFilter('all')）。
- `web/src/components/needsyou/needsYouCenterUtils.ts`：`NeedsYouKindFilter` 类型、`NEEDS_YOU_KIND_FILTERS` 常量（id: all / permission / gate / dispatch_failed / dispatch_waiting / workflow_ask / external_result / rework_exhausted）。
- `NeedsYouInbox.test.tsx`、`needsYouCenterUtils.test.ts` 现有测试。

## 文件白名单
- 改 `web/src/components/needsyou/needsYouCenterUtils.ts`、`needsYouCenterUtils.test.ts`
- 改 `web/src/components/needsyou/NeedsYouInbox.tsx`、`NeedsYouInbox.test.tsx`
- 不改其它文件

## 接口契约（`needsYouCenterUtils.ts`）
```ts
export const NEEDS_YOU_FILTER_STORAGE_KEY = 'agent-office.needsyou.kindFilter.v1';
export function normalizeNeedsYouKindFilter(value: unknown): NeedsYouKindFilter;
// 必须是 NEEDS_YOU_KIND_FILTERS 里的 id 字符串，否则 'all'
export function loadNeedsYouKindFilter(storage?: Storage): NeedsYouKindFilter;
// 默认 window.localStorage（typeof window === 'undefined' / 访问异常 / getItem 抛错 → 'all'；存的是 JSON 字符串或裸字符串都接受：先 JSON.parse 失败则按原字符串；须过 normalize）
export function saveNeedsYouKindFilter(filter: NeedsYouKindFilter, storage?: Storage): void;
// 写 JSON 字符串（JSON.stringify(normalize(filter))）；异常静默忽略
```
`NeedsYouInbox.tsx`（只影响统一模式，旧 transcript/workflowAsks 模式逻辑不变）：
- `const [kindFilter, setKindFilter] = useState<NeedsYouKindFilter>(() => loadNeedsYouKindFilter());`
- `useEffect(() => { saveNeedsYouKindFilter(kindFilter); }, [kindFilter]);`（或点击 chip 时写回，二选一但需保证初始加载不覆盖已有存储值：若用 effect，初始化后写入的是刚读出的同值，OK）。
- 不改 DOM/testid/过滤逻辑。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/needsyou`
- `bash scripts/check.sh`

## 测试要求
- `needsYouCenterUtils.test.ts`：`normalizeNeedsYouKindFilter`（全部 8 个合法 id 原样返回；非法字符串/数字/null/undefined → 'all'）；`loadNeedsYouKindFilter`（无数据 → all；`JSON.stringify('permission')` → permission；裸 `'gate'` → gate；非法 JSON 字符串 → all；getItem 抛错假 storage → all）；`saveNeedsYouKindFilter`（写入 JSON、非法 filter 归一化为 all 后写入、setItem 抛错不抛异常）。测试间清理 localStorage。
- `NeedsYouInbox.test.tsx`：预置 localStorage 为 `'gate'`（JSON 字符串）→ 挂载统一模式后 `needs-you-kind-chip-gate` active、仅显示 gate 项；点击 `needs-you-kind-chip-permission` → localStorage 更新为 permission；点击「查看全部」/清空 → 存储为 all；存储非法 → 正常渲染（all）。现有测试保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
