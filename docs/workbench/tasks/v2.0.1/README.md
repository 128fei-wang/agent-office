# v2.0.1 · 功能测试即时修复：公网入口备用隧道 + 命令面板视图导航（任务单）

> 来源：2026-12-23 晚 v2.0.0 部署后全量功能走查发现（`docs/DOGFOOD_LOG.md` 同步记录）：
> 1. `cloudflared` quick tunnel 在本机网络返回 `429`（quick tunnel provisioning failed with status 429），一键公网入口直接失败（约 25s 超时）；实测 `ssh -R 80:127.0.0.1:<port> nokey@localhost.run` 可用（返回 `*.lhr.life`）。→ F1 给 `tunnel.py` 增加 localhost.run 备用 provider 与 429 快速失败。
> 2. ⌘K 命令面板搜「工作树」「AI 同事」「时间线」等没有结果（只索引运行与少量操作，缺视图导航命令）。→ F2 增加视图导航命令与中英文关键词。
> 分支：`fix/v2.0.1-tunnel-palette`（基线 `dev` `f206787`，v2.0.0）。

## 任务

| Task | 文件 | 执行 | 白名单 | 验收 |
|---|---|---|---|---|
| F1 | [F1_tunnel_fallback.md](F1_tunnel_fallback.md) | Claude | `tunnel.py`、`tests/test_tunnel.py` | `python3 -m unittest tests.test_tunnel` + `bash scripts/check.sh` |
| F2 | [F2_command_palette_nav.md](F2_command_palette_nav.md) | Claude | `web/src/App.tsx`、新建 `web/src/components/commandpalette/navigationCommands.ts` + `.test.ts`、`CommandPalette.tsx`（占位文案）及受影响测试 | `pnpm --dir web typecheck && lint && format:check` + `pnpm --dir web test --run src/components/commandpalette` + `bash scripts/check.sh` |

两个任务文件互不重叠，可并行。不改 `bridge.py`。Worker 不 commit/push；测试用临时 state/假脚本，不碰真实 `~/.agent-office`，不联网（假 ssh / 假 cloudflared 脚本）。

## 发布（主线程）

全量 unittest / `check-web.sh`（含扩展 E2E）/ `check.sh` → 干净 worktree `release-gate.sh` → 合并 `dev` → tag `v2.0.1` → 部署 → 真实入口验证（本地 cloudflared 429 时自动回退 localhost.run 拿到 `*.lhr.life`；⌘K 搜「工作树」能跳转）→ `docs/DOGFOOD_LOG.md`、`CHANGELOG.md`、`docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md`、`docs/evidence/workbench/v2.0.1/`。
