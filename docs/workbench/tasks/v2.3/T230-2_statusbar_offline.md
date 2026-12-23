# T230-2 · StatusBar 离线重连态：断线时显示「离线 · 正在重连…」而不是英文/错误原文

## 背景（实测）
杀掉 bridge 后页面底部状态栏变成红点 + `Failed to fetch`（英文原文）；bridge 重启后轮询自动恢复「已连接」（App 的 error 清空）。需要离线时给出明确、安心的中文状态（Orca 式稳定感）。

## 目标
`StatusBar` 收到 `error` prop 时：若为网络/离线错误（`isNetworkErrorMessage(error)` 或等于 `NETWORK_UNREACHABLE_MESSAGE`）→ 显示红点 + `离线 · 正在重连…`（`title` 保留具体原因，可加 `data-testid="statusbar-offline"`）；非网络错误保持现有错误文本显示。恢复后（error 为空）显示现有 `已连接`。

## 现有基础（先读）
- `web/src/components/shell/StatusBar.tsx`：`StatusBar({run, transcript, error, ...theme})`；connection 区：`error ? <span className="ao-statusbar-connection is-error" title={error}><span className="ao-statusbar-dot is-danger"/><span className="ao-statusbar-error" role="alert" title={error}>{error}</span></span> : <span className="ao-statusbar-connection" title="本地 bridge 已连接">…已连接</span>`。
- `web/src/components/shell/StatusBar.test.tsx` 现有断言；`web/src/components/shell/shell.css`（tokens 变量）。
- T230-1 在 `web/src/utils/format.ts` 导出 `isNetworkErrorMessage` 与 `NETWORK_UNREACHABLE_MESSAGE`（并行开发；若合入顺序在后，import 路径按契约写，测试时可先按契约假定导出存在——主线程会在两者都合入后全量验证；如你合入前对方文件尚未出现导致 typecheck 失败，可等待/在交付说明，但不要自己改 format.ts）。

## 文件白名单
- 改 `web/src/components/shell/StatusBar.tsx`、`StatusBar.test.tsx`、`shell.css`
- 不改其它文件

## 接口契约
- `import { isNetworkErrorMessage, NETWORK_UNREACHABLE_MESSAGE } from '../../utils/format';`
- `const offline = Boolean(error) && (error === NETWORK_UNREACHABLE_MESSAGE || isNetworkErrorMessage(error));`
- 渲染：
  - `error && offline`：`<span className="ao-statusbar-connection is-error is-offline" title={error} data-testid="statusbar-offline"><span className="ao-statusbar-dot is-danger" aria-hidden="true" /><span className="ao-statusbar-offline-text" role="status">离线 · 正在重连…</span></span>`（不得出现英文 `Failed to fetch` 文本；title 可以是 error）。
  - `error && !offline`：保持现结构（`ao-statusbar-error` role=alert 显示 error）。
  - 无 error：保持「已连接」（可加 `data-testid="statusbar-connected"` 便于测试，保持原文本）。
- `shell.css` 新增 `.ao-statusbar-offline-text` 等样式（tokens only，红色/橙色提示清晰，不破 390px 布局）。
- 其余部分（run 信息、counts、主题按钮）不动。

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/shell`
- `bash scripts/check.sh`

## 测试要求（StatusBar.test.tsx）
- `error="Failed to fetch"` → 出现 `statusbar-offline` 且文本「离线 · 正在重连…」，页面不出现 `Failed to fetch` 文本。
- `error={NETWORK_UNREACHABLE_MESSAGE}`（从 `utils/format` 导入，或在测试中构造同文案）→ 同样进入离线态。
- 普通错误（如「保存失败」）→ 保留 `ao-statusbar-error` 文本、不显示离线文案。
- 无 error → 显示「已连接」、无 offline。现有测试保持通过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
