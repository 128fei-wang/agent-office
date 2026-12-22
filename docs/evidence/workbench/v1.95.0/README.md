# v1.95.0 工作台作业证据（2026-12-22）

- 工作台：本机 Agent Office（开发期 1.94.0 → 发布后 1.95.0）；开发主会话 `ags-6aca9e97759b`；`scripts/workbench_dev.py dispatch` 从 `docs/workbench/tasks/v1.95/` 任务单派工，Worker 在独立 worktree 运行；主线程复跑验收命令后 `accept`（`mergedToBase=true` 自动合入 `feature/v1.95-unified-needs-you`）。
- 任务：
  - T95-0 Gemini Worker 冒烟（只读）：`disp-ce5dae682931` → `cr-63549d3fc7`（Gemini CLI / `gemini-3-flash-preview`），Worker 回复 `GEMINI_WORKER_OK`，`no_change_allowed`。
  - T95-1 统一 Needs You 后端：`disp-ae0220f46782` → `cr-0ee2a7a9ec` → merge `93e46b4`（4 files，+1604）。
  - T95-2 Needs You 收件箱统一来源前端：`disp-fb5ac900ee86` → `cr-00be0661f0` → merge `9c831ed`（5 files，+1983 -584）。
  - T95-3 计数 / 通知接线 + 真实 bridge E2E：`disp-bb25d98be731` → `cr-252c383632` → merge `4fe3002`（7 files，+1513 -16）。
- 狗粮修复：`37e618e` 把 `~/.local/node-*/bin` 加入 Worker PATH（修复 `orca.yaml` setup `pnpm: command not found`）。
- Gemini 能力探测（只读，均 `no_change_allowed`）：`disp-730f1b296f62`（`cr-fc8d39bb62`）、`disp-b47e9c93227d`（`cr-82a080e260`）— 确认 Gemini Worker 可在沙箱内执行命令；实测免费 key 额度 `gemini-3-flash-preview` 5 请求/分钟、20 请求/天（超限时 CLI 退出码 0 且 agentLog 无错误文本），`gemini-flash-lite-latest` 250k 输入 tokens/分钟；已记入 `docs/DOGFOOD_LOG.md`，v1.96 起按 Claude + Gemini 双通道、Gemini 只接自包含小任务并可降级 Claude。
- 独立复验（合并提交 `4fe3002` 干净 worktree）：`python3 -m unittest discover -s tests` 981 项 OK（651.9s）；`bash scripts/check-web.sh` 全绿（114 测试文件 / 1244 项 Vitest、mock E2E + 16 套真实 bridge E2E，含新增 `real-bridge-needs-you.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (1.95.0)` 3/3 轮（约 45 分钟；S2–S4 981 项 OK 602.956s；S2 隔离 bridge 3/3 页面 2.2s；S5 安装副本 3/3 页面 1.9s；S6 三轮 981 项 OK 611.564s / 608.030s / 579.759s + 45/45 浏览器自检页 52.1s / 53.2s / 29.5s；S7 无密钥样式字符串；S8 health version=1.95.0 bootId=193455a6；S9 通过）。
- 部署（2026-12-22）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 1.95.0；重启 bridge（pid 66061）/ serve（pid 66064）；`/health` `ok=true version=1.95.0 bootId=d15f9910e6458a36`，根页面 200；无头浏览器真实入口走查：主导航 5 项 +「一个工作区，五个入口」、顶栏「需要你处理（6 项）」、统一收件箱工具条「共 6 项 · 6 项未读 / 刷新 / 全部已读 / 静音通知」与「Worker 失败」分组卡片、390px 无横向溢出、零控制台/页面错误（截图 `wt/ao-look-v195/`）。
- 发布证据：`docs/ACCEPTANCE.md` §1.95.0、`docs/GLOBAL_CHECK.md` §1.95.0、`docs/NEEDS_YOU.md`；机器可读摘要 `workers.json`（脱敏：无 token/密钥）。
