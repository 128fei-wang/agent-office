# T220-3 · 外部 Agent 面板：公网入口显示当前隧道来源（cloudflared / localhost.run）

## 背景
v2.0.1 起 `tunnel.py` 的 `status()` 返回 `provider`（`cloudflared` 或 `localhost_run`；v2.0.1 实测 cloudflared 429 自动回退 localhost.run 成功），但管理接口透传后前端未展示，用户不知道当前公网入口走的是哪条隧道。

## 目标
- 类型 `ExternalTunnelStatus` 增加 `provider?: string`（`externalAgentsUtils.ts` 与 `api/types.ts` 两处）。
- 工具函数 `tunnelProviderLabel(provider?: string | null): string`：`'cloudflared' → 'cloudflared'`、`'localhost_run' → 'localhost.run'`、其它/空 → `''`。
- `ExternalAgentsPanel` 公网入口状态行在隧道运行且 provider 非空时显示来源徽标 `data-testid="external-tunnel-provider"`（文本如 `来源：localhost.run` 或胶囊 `via localhost.run`），未运行时不显示；`available === false` 提示逻辑不变。
- 样式加进 `externalAgents.css`（tokens only）。

## 现有基础（先读）
- `web/src/components/external/externalAgentsUtils.ts`：`ExternalTunnelStatus { running, url, port, pid?, startedAt?, binary?, available }`、`tunnelStatusLabel`、`tunnelDisplayUrl` 及测试。
- `web/src/components/external/ExternalAgentsPanel.tsx`：公网入口区（`data-testid="external-tunnel-status"` / `external-tunnel-start` / `external-tunnel-stop` / `external-tunnel-error`）与 `externalAgents.css`、测试 `ExternalAgentsPanel.test.tsx`。
- `web/src/api/types.ts`：`ExternalTunnelStatus` 同名类型声明。

## 文件白名单
- 改 `web/src/components/external/externalAgentsUtils.ts`、`externalAgentsUtils.test.ts`、`ExternalAgentsPanel.tsx`、`ExternalAgentsPanel.test.tsx`、`externalAgents.css`
- 改 `web/src/api/types.ts`（仅 `ExternalTunnelStatus` 加 `provider?: string`）
- 不改其它文件

## 验收命令
- `pnpm --dir web typecheck && pnpm --dir web lint && pnpm --dir web format:check`
- `pnpm --dir web test --run src/components/external`
- `bash scripts/check.sh`

## 测试要求
- utils：`tunnelProviderLabel` 对 `cloudflared`/`localhost_run`/未知/空 的返回；类型兼容（旧数据无 provider 不报错）。
- Panel：tunnel running 且 `provider: 'localhost_run'` 时 `external-tunnel-provider` 文本含 `localhost.run`；`provider: 'cloudflared'` 含 `cloudflared`；未运行或无 provider 时不渲染该徽标；原有测试保持通过。
- 不联网；不改白名单外文件。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
