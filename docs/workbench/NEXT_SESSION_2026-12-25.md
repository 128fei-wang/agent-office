# 交接 · 新会话（2026-12-25 白天）— 今天的工作：功能打磨测试 + 瘦身

> 用户 2026-12-25 09:50 指示：「主要在功能打磨测试，瘦身就是今天的工作，做这些之前先做新开窗口迁移」。
> 本文件给新窗口的新会话作为第一入口；上一个会话（夜间 2026-12-24 18:20 → 2026-12-25 03:05）已完成清理 + GitHub 更新 + v2.13.2 → v2.19.0 共 8 个版本。

## 一、现状（核对时间：2026-12-25 09:50）

- 仓库：`~/Desktop/claude-work/agent-office`，分支 `dev`，HEAD `27a73af`（已推送 origin，工作树干净）。
- 部署版：**v2.19.0**，`/health` → `ok=true version=2.19.0 bootId=4cc0e7415fc906ff`；工作台 http://127.0.0.1:5173/ → 200；bridge 8787 / serve 5173。
- 最新 tag：`v2.19.0`（`v2.13.0` … `v2.19.0` 均在 origin）。
- 晨报 / 夜间证据：`docs/evidence/workbench/OVERNIGHT_2026-12-25_MORNING.md`；每版证据 `docs/evidence/workbench/<version>/`。
- 自用工作台会话：`ags-6aca9e97759b`（`python3 scripts/workbench_dev.py health|list|show|dispatch|accept ags-6aca9e97759b ...`）。
- 状态数据：`code/worktrees` 0 个目录；`git worktree list` 5（主 + 4 旧顶层）；`ao/cr-*` 未合入分支 9 个；`~/.agent-office/code-workspaces.json` 192 个 code run；`orchestration.json` 83 runs / 113 dispatches / 105 tasks。

### 启动检查（先做）

```bash
cd ~/Desktop/claude-work/agent-office
python3 scripts/workbench_dev.py health ags-6aca9e97759b
curl -s http://127.0.0.1:8787/health
# 若 bridge/serve 没在运行：
AGENT_OFFICE_NO_OPEN=1 bash "$HOME/Applications/AgentOffice.app/Contents/Resources/bin/agent-office-start.sh"
```

## 二、今天的工作（顺序：先功能打磨测试，再瘦身）

### A. 功能打磨测试（主要）

已就绪的探针（`wt/func/`，浏览器探针需 `NODE_PATH=~/Desktop/claude-work/agent-office/web/node_modules`、`CHROME_BIN=~/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell`、`PATH=~/.local/node-v24.22.3-darwin-arm64/bin:~/.local/bin:$PATH`）：

- `bash wt/func/final_sweep.sh`：全量回归探针（full_walk 17 步、deep_probe ×2、verify_240…2120、explore_flows、dark_walk、perf_measure、ux_audit、verify_220、verify_230_reconnect）。上次在 v2.18.0 / v2.19.0 各跑一次全绿。
- `wt/func/verify_2140.cjs … verify_2190.cjs`：近几版功能探针（`AO_CLEANUP_EXECUTE=1` 才真正执行清理）。
- 截图与输出：`wt/func/out/`。
- 真机走查可随时 `curl`：`TOKEN=$(cat ~/.agent-office/browser-session.token)` + `Origin: http://127.0.0.1:5173` + `X-Agent-Office-Session: $TOKEN`。

流程（v2.13–v2.19 已验证，每版 1–1.5 小时）：

1. 从 `dev` 切 `feature/xxx` → 写任务单 `docs/workbench/tasks/<ver>/`（每份 ≤8000 字符）→ commit。
2. `python3 scripts/workbench_dev.py dispatch ags-6aca9e97759b --task-file docs/workbench/tasks/<ver>/Txxx.md --agent claude --base-branch feature/xxx --title "..."`；轮询 `show` 至 `status=completed taskStatus=review`；在 worker worktree（`~/.agent-office/code/worktrees/cr-<codeRunId>`）复测。
3. 主仓库在 feature 分支且干净：`python3 scripts/workbench_dev.py accept <taskId> --dispatch <dispatchId>`。
4. 文档骨架（`VERSION`、`CHANGELOG.md`、`docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md`，写「待回填」占位）→ commit → 干净 worktree `wt/<ver>-rel`（`git worktree add --detach <HEAD>`；`ln -sfn .../web/node_modules web/node_modules`；`pnpm --dir web build`）→ `python3 -m unittest discover -s tests` → 单独跑 `bash scripts/check-web.sh`（不要和 unittest 并行）→ 回填数字 → `ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh`（约 35–45 分钟，需 `RELEASE GATE: PASS (<ver>)` 3/3）。
5. `git checkout dev && git merge --no-ff feature/xxx` → `pnpm --dir web build` → `bash scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` → pkill bridge/serve → `agent-office-start.sh` → 核对 `/health` 版本/bootId → 跑真实入口探针 → 写证据（`docs/evidence/workbench/<ver>/README.md` + `workers.json`）、`docs/DOGFOOD_LOG.md` 行 → commit + `git tag -a <ver>` → `git worktree remove --force wt/<ver>-rel` → `git push origin dev` + `git push origin <ver>`。

注意：`workbench_dev.py list ags-6aca9e97759b --json` 的 workers 字段可用来生成 `workers.json` 证据；`docs/GLOBAL_CHECK.md` 每次在文件末尾追加新版本段（合入 dev 时如同处追加可能冲突，手工保留两段）。

### B. 瘦身（功能打磨测试之后做；先盘点出方案，逐项确认安全再动手）

候选清单（数字为 2026-12-25 09:50 盘点）：

1. **`~/.agent-office/code/logs`：490 MB / 460 个文件**（`cr-*-agent.log` 及 `.1` 轮转）——最大头；建议加「按天数/数量清理旧 agent 日志」（保留最近 run 的日志），或先备份归档再清。
2. **`~/.agent-office` 其它**：`agent-office.db` 62 MB、`backups/` 49 MB、`orchestration.json` 15 MB（83 runs / 113 dispatches / 105 tasks）、`clawchat-migration/` 9.3 MB、`archive/` 6.1 MB、`code-workspaces.json` 2.6 MB（192 runs）。
3. **仓库根目录 161 项**（`ls | wc -l`）：大量历史 `dev-*.html`、旧 `work.html` / 旧页面——规则是「旧页面保留兼容，不删除」；若要动先确认哪些真是死文件，且必须用户授权。
4. **`docs/` 21 MB / 100 项**；`docs/evidence/workbench/` 33 个版本目录；`docs/workbench/tasks/` 31 个 → 旧证据/任务单可归档或压缩（注意验收文档引用）。
5. **前端 bundle**：`web/dist` 6.5 MB，`pnpm build` 有 chunk size warning（backlog 项「bundle 体积」）。
6. **`bridge.py` 21564 行**（行数预算固定不得增长；「深度拆分」是长期 backlog，动前先和用户确认）。
7. **9 个未合入 `ao/cr-*` 分支**（按设计保留）；`web/node_modules` 大小等。
8. `/tmp` 探针残留、`wt/` 下旧日志/截图、`~/.agent-office/bin` 38 MB 等。

瘦身原则：先「盘点 + 方案 + 影响评估」清单；机器上真实数据删除前先备份（如 `~/.agent-office/backups/` 或 `wt/` 备份文件）并逐项确认；涉及产品功能的（日志清理、归档）走上面同一套发布流程（任务单 → Worker → 复测 → 门禁 → 部署 → 证据），每版保持全量测试 + gate 3/3 绿。

## 三、纪律提醒（CLAUDE.md）

- 中文回复；问题带方案；不把测试丢给用户；复杂任务先出计划（目标/范围/非目标/文件边界/步骤/验收/风险）。
- 测试只用临时 `BRIDGE_STATE_DIR`/临时端口/临时仓库；不硬编码密钥；日志/transcript 脱敏。
- 行数预算：`bridge.py` ≤ 21564、`work.html` ≤ 14009（不得增长）。
- Worker 只改白名单文件、不 commit/push；主线程审查、复测、accept。
- 未授权禁止删除文件/重构无关代码；每次发布都要完整门禁 + 部署 + 证据 + tag；如实说明部分完成项。
- 记忆：`~/.claude/projects/-Users-hashmai-Desktop-claude-work/memory/`（`overnight-20261224.md` 有夜间全过程，`handoff-20261225-day.md` 为今天交接）。
