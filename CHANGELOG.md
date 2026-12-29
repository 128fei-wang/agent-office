# Changelog

## [2.28.0] - 2026-12-29

### 治理三期：待验收/审批资源自动归档 + 治理历史曲线（v2.28.0）

- **待验收/审批资源自动归档**：策略新增 `approvalLogArchiveDays`（默认 7，0..365，0=关闭）与 `approvalWorktreeArchiveDays`（默认 14，0..365，0=关闭）；仅针对 `runs.status = 'waiting_approval'` 且 `started_at` 超期的运行：① 其日志（`<worktree>-*`）打包为 `archive/logs-<stamp>.tar.gz`，校验成员与大小一致后才删除原日志；② 其工作树（仅限 `code/worktrees/` 之下）打包为 `archive/worktrees-<stamp>.tar.gz`（排除 `node_modules`/`__pycache__`/`.vite`/`dist`/`.git`/符号链接），校验通过后才移除目录，不删 git 分支、不调用 git；`dryRun` 零写入零删除；`apply_retention` 报告新增 `approval.{logs,worktrees}`，摘要新增 `approvalLogsArchived/…/approvalFreedBytes/approvalWouldFreeBytes/approval*ArchivePath`；`categories=["approval"]` 可单独执行、显式其它 categories 时跳过。
- **治理历史曲线**：新增 `data-governance-history.json`（v1，0600，上限 90 条）；`GET /data/retention/storage` 节流记录 `snapshot` 条目（≥300s 或上次非 snapshot）并在响应返回 `history`（最近 30 条升序）；`run_once`（非 dryRun）在有变化时前后快照对比追加 `cleanup` 条目（`freedBytes`、清理后 `totalBytes/totalFiles`、`categories`）；dryRun 不写历史，历史写失败不影响清理。
- **前端治理台**：策略表单新增两项（`retention-policy-approvalLogArchiveDays` / `retention-policy-approvalWorktreeArchiveDays`）；新增治理历史区（`data-governance-history-section`：摘要 + 最近 12 条迷你趋势条，cleanup 条目高亮并在 title 标注清理释放；空态）；报告文案追加审批日志/工作树归档数量；`bridge.py` 未改动。
- **开发作业**：T2280-1、T2280-2 由 Claude Code Worker 并行完成；主线程在独立 worktree 复核并手动 merge。
- **验证（2.28.0）**：干净 worktree 独立复验——`python3 -m unittest discover -s tests` **1367 项 OK（690.215s）**（较 v2.27.0 +31）；`bash scripts/check-web.sh` 一次全绿（typecheck、**132 个测试文件 / 1749 项 Vitest**（+11）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）；主线程复验修复 `5c2a6cb`（清理后总量被无关增长抵消时，历史 `cleanup` 条目的 `freedBytes` 回退为动作级释放之和：状态节省 + 治理释放 + 审批归档释放，含 1 项回归测试）；三轮发布门禁（最终提交 `470d2cd`）：`RELEASE GATE: PASS (2.28.0)` **3/3 轮**一次通过（约 55.0 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1367 项 OK 980.709s；S2 隔离 bridge 3/3 页面 2.5s；S5 安装副本 3/3 页面 2.0s；S6 三轮 1367 项 OK 714.248s / 693.360s / 704.547s（OK skipped=1）+ 45/45 浏览器自检页 59.0s / 63.3s / 65.7s；S8 health version=2.28.0 bootId=36badd6b；S9 通过）；部署与真实入口走查见 `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`。

## [2.27.0] - 2026-12-29

### 治理二期：管控（v2.27.0）

- **留存策略可调**：新增 `data-retention-settings.json`（v1，0600，`overrides` 覆盖 15 个策略键：`keepRuns`/`keepTasks`/`keepDispatches`/`keepMessages`/`keepQueue`/`logKeepFiles`/`logArchiveDays`/`archiveKeepCount`/`archiveMaxAgeDays`/`backupKeepUpdater`/`backupKeepOthers`/`backupMaxAgeDays`/`bridgeStateMaxAgeDays`/`evidenceKeepDays`/`vacuumDatabases`）；`retention_service` 有效策略 = 默认 ← 环境变量 ← 设置覆盖，`run_once` 每次重读即时生效，`status_payload()["policy"]` 返回有效策略；`GET/POST /data/retention/settings`（严格校验 400 `invalid_settings`，`overrides: {}` 清除覆盖）。
- **运行证据治理**：`evidenceKeepDays`（默认 14 天，1..3650）；存储快照新增 `evidence` 类目（从 `agent-office.db` 的 `run_evidence` 统计行数/字节，不计入 `totalBytes` 避免与 `databases` 重复）；`apply_governance` 新增 `evidence` 动作（清理 `done/failed` 且超期的运行证据，保留 `waiting_approval`，孤儿证据行（run 不存在）也可清理；排在 `databases` VACUUM 之前，同一轮回收空间）；报告/摘要新增 `evidence` 段与 `evidenceWouldPrune`/`evidencePruned`。
- **前端治理台管控**：`HealthPanel` 数据治理区新增 ① 工作树释放（复用既有 `/extensions/workbench/cleanup`：预览可释放 → 确认释放 → 刷新快照，testid `data-governance-worktrees*`）；② 留存策略设置表单（9 个字段、校验、仅提交差异、恢复默认、保存/失败提示，`retention-policy-*`）；③ 报告文案追加证据清理行数；沿用 v2.26 全部 testid/文案；`bridge.py` 未改动。
- **开发作业**：T2270-1（`disp-…`）、T2270-2（`disp-…`）由 Claude Code Worker 并行完成；主线程在独立 worktree 复核并手动 merge。
- **验证（2.27.0）**：干净 worktree 独立复验——`python3 -m unittest discover -s tests` **1336 项 OK（699.240s）**（较 v2.26.0 +15）；`bash scripts/check-web.sh` 一次全绿（typecheck、**132 个测试文件 / 1738 项 Vitest**（+23）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）；三轮发布门禁（最终提交 `7aa43ad`）：`RELEASE GATE: PASS (2.27.0)` **3/3 轮**一次通过（约 49.4 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1336 项 OK 702.180s；S2 隔离 bridge 3/3 页面 2.5s；S5 安装副本 3/3 页面 2.1s；S6 三轮 1336 项 OK 686.173s / 689.229s / 703.572s（OK skipped=1）+ 45/45 浏览器自检页 53.4s / 54.5s / 59.2s；S8 health version=2.27.0 bootId=3bd8959a；S9 通过）；部署与真实入口走查见 `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`。

## [2.26.0] - 2026-12-28

### 数据膨胀治理 + 上下文治理（v2.26.0；任务编号沿用 T2250-*，版本号避开并行会话的 v2.25.0）

- **数据治理快照**：新增 `data_governance.py` 与 `GET /data/retention/storage`，按类目统计 `~/.agent-office` 占用（worktrees / logs / archives / backups / sessions / uploads / deliveries / orchestration / databases / bridgeState / permissions / other），标注可治理项与提示（如工作树指向「工作树看板 → 清理旧工作树」）。
- **留存扩展**：`retention.DEFAULT_POLICY` 新增 `archiveKeepCount` / `archiveMaxAgeDays` / `backupKeepUpdater` / `backupKeepOthers` / `backupMaxAgeDays` / `bridgeStateMaxAgeDays` / `vacuumDatabases`；`apply_governance` 按保守规则清理归档 / 备份 / 过期桥状态并 VACUUM 数据库；`/data/retention/run` 支持 `categories` 过滤、dryRun 零破坏、报告新增 `governanceFreedBytes` / `governanceWouldFreeBytes` / 归档·备份·桥状态·数据库明细。
- **上下文预算设置**：新增 `agent-context-settings.json`（0600，`budgetTokens` 1024..2000000 默认 16000、`handoffBudgetTokens` 1024..200000 默认 16000、`warnRatio` 0.1..0.95 默认 0.7、`criticalRatio` 0.15..1.0 默认 0.9 且 > warnRatio）；`GET/POST /agent-sessions/context/settings`；`estimate_context` 读取设置并新增 `level`（ok/warn/critical）、`recommendedAction`、`ledger`（回合数、输入/输出/总 tokens、累计费用、峰值/平均/最近输入、最近 12 回合历史）；`_session_handoff` 默认用 `handoffBudgetTokens`。
- **前端**：`HealthPanel` 新增「数据治理」区（占用总量、类目列表与提示、刷新、预览清理、确认执行、报告与错误）；`ContextMeter` 新增等级徽标/进度条分级、用量账本与历史条、建议动作与交接高亮、预算设置入口；新增 `ContextBudgetModal`（预设 16K/32K/64K/128K/200K、保存校验、刷新账本）；`bridge.py` 未改动。
- **开发作业**：T2250-1（`disp-be9f68f2f85a`）、T2250-2（`disp-4d461561846a`）、T2250-3（`disp-91d8c9fb0c07`）由 Claude Code Worker 并行完成；主线程在独立 worktree 复测合并。
- **验证（2.26.0）**：干净 worktree 独立复验——`python3 -m unittest discover -s tests` **1321 项 OK（705.856s，skipped=1）**；`bash scripts/check-web.sh` 全绿（typecheck、**132 个测试文件 / 1715 项 Vitest**（+24）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**；前三次运行分别遇 legacy Composer 发送 `waitForResponse` 超时、黄金流程全部断言通过后的 teardown `ENOTEMPTY`、既有 Inspector 用例负载下偶发（单独重跑 16/16 通过），第四次全绿）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）；三轮发布门禁（最终提交 `a8d7576`）：`RELEASE GATE: PASS (2.26.0)` **3/3 轮**一次通过（约 50.2 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1321 项 OK 708.353s；S2 隔离 bridge 3/3 页面 2.6s；S5 安装副本 3/3 页面 2.2s；S6 三轮 1321 项 OK 697.707s / 690.636s / 696.142s（OK skipped=1）+ 45/45 浏览器自检页 68.6s / 64.2s / 68.6s；S8 health version=2.26.0 bootId=d55ec64c；S9 通过）；部署与真实入口走查见 `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`。

## [2.24.1] - 2026-12-28

### 工程级复核修复（审批/worktree 一致性、评测可复算、更新包校验）

- **审批与 worktree 互斥**：`_inspect_worktree_locked` 对「`waiting_approval` 且未 accept/未 merge/未释放」的 run 追加保留原因 `pending_approval`，释放路径返回 `retained`，不再删掉合并源；新增 `CodeWorkspaceStore.expire_orphan_approvals()` 启动对账，把「待审批 + worktree 不存在 + 无存活 runner + 未 accept/merge」的 run 幂等置为 `failed`，写 `failReason=worktree_released_before_approval`、`approvalExpiredAt/approvalExpiredReason`。真实状态副本验证：只修复 5 条（`cr-5d31ec89ab`/`cr-99e41b154d`/`cr-63549d3fc7`/`cr-fc8d39bb62`/`cr-82a080e260`），201 条已释放历史 run 不受影响。
- **黑盒评测脚本**：`scripts/eval_phase1.py` 区分 `PY`（原始解释器路径，供 `args=[...]`）与 `PYSH`（`shlex.quote` 后供 shell 命令），15 处 `-c` 命令改用 `PYSH`；修复解释器路径含空格时 12 例假失败（`exit_code=126`）。同一代码分别用含空格的沙箱解释器与 `/usr/bin/python3` 运行：**34/34 通过**。
- **更新包字节校验**：`fetch_latest_release` 读取 GitHub release asset 的 `digest: sha256:…`，有摘要时优先下载该 asset，并由 `verify_archive_digest` 在解包前校验；不匹配 → `bad_archive` 502。无摘要的旧发布保持原行为（HTTPS + 大小 + 结构校验）。
- **测试确定性**：`tests/test_api_contracts.py` 停机等待改为 `terminate → wait(5) → kill → wait(10)`，信号被忽略/负载高时不再把环境问题当产品失败。
- **新增测试**：`tests/test_worktree_approval_guard.py` 4 项（待审批保留、释放后到期、worktree 存在不误伤、终态不触碰）；`tests/test_updater.py` +1 项（摘要命中/缺失/不匹配）。
- **验证**：`bash scripts/check.sh` 通过（`bridge.py 21564 ≤ 21564`）；定向回归 12 模块 **187 项 OK（72.105s）**；全量 `discover -s tests` 在本机沙箱为 **1291 项 / 4 失败 / 6 错误**，失败项全部落在依赖 SIGTERM 的停机用例，同一批用例在未修改的 dev 基线快照上同样失败——本机执行沙箱把 SIGTERM 设为 ignore 且全量 signal 屏蔽（`signal.getsignal(SIGTERM)=SIG_IGN`、`pthread_sigmask` 全屏蔽），属环境限制，不是本批次回归；干净宿主上的基线为 1286 项 OK（704.665s，v2.24.0）。
- **未完成（如实列出）**：`bridge.py` 仍为 21564 行单文件（结构调整需独立批次）；App 仍 ad-hoc 签名，对外分发需 Developer ID + 公证；本版本未打 tag。



## [2.24.0] - 2026-12-28

### 信任阶梯 + 推演（v2.24.0）

- **信任阶梯**：总开关升级三档——关闭 / 仅低·中风险（`autoAllowHighRisk=false`，高风险仍人工确认）/ 全部（含高风险，默认）；支持限时信任（`ttlMinutes` 0/30/60…1..1440；到期生效为关闭并自动结算）。
- **设置 v2**：`agent-permissions-settings.json` `{"version":2,"autoAllowAll":false,"autoAllowHighRisk":true,"trustUntil":null,"lastReceipt":null}`（独立文件设计保留；字段容错回退；专用文件缺失时兼容旧内嵌 `settings.autoAllowAll`）。`PermissionStore` 新增/升级 `get_settings(now)`、`auto_allow_policy(now)`、`auto_allow_all(now)`、`set_auto_allow_all(..., allow_high_risk, ttl_minutes, forecast, now)`、`expire_trust_if_due(now)`、`permission_forecast(session_id, window_days, now)`。
- **推演**：`permission_forecast` 从审计只读聚合（窗口 1..90 天默认 7；会话样本 ≥3 用本会话否则全部；请求/高风险/允许/拒绝/自动放行、按工具分布、人工平均等待秒、置信度、全部档与安全档两种预测）。
- **信任回执**：开启时把推演写入 `auto_allow_all on` 审计（`riskScope`、`trustUntil`、`forecastRequests/forecastHighRisk`、变更时 `updated`）；手动关闭或到期结算写 `auto_allow_all off` 审计（`reason=user|expired`、`actualAutoAllowed/actualHighRisk/episodeSeconds`）并持久化 `lastReceipt`（`predicted*`/`actual*`/`byTool`/`durationSeconds`）；哈希审计链保持通过。
- **API**：`GET /agent-sessions/permissions/settings`（先 `expire_trust_if_due`；6 字段设置视图）；`GET /agent-sessions/permissions/forecast?sessionId=&windowDays=`；`POST /agent-sessions/permissions/settings` 扩展 body（`autoAllowHighRisk?`、`ttlMinutes?` 0..1440、`sessionId?`、`windowDays?`；非布尔/越界 → 400 `invalid_settings`），开启时按策略清理等待中请求（安全档跳过高风险），返回 `settings/resolvedPending/forecast/receipt`。
- **Host**：`_auto_allow_policy()` 每次请求现读 `enabled && (allowHighRisk || risk != "high")`；安全档下高风险请求走既有规则/人工确认。
- **前端**：权限面板「信任阶梯」卡片（关闭/仅低中风险/全部含高风险、不限时/30 分钟/1 小时、倒计时、到期提示、推演卡片 `permission-forecast*`、信任回执 `permission-trust-receipt`）；主会话 Composer 快捷开关 + 信任徽标 `main-session-trust-mode`、倒计时 `main-session-trust-countdown`、到期提示 `main-session-trust-notice`、回执 `main-session-trust-receipt`；自动应答兜底在安全档跳过高风险。
- **开发作业**：T2240-1（`disp-a1d35ff97838` → `3a23802`，5 文件 +1591 -66）、T2240-2（`disp-0baf8ea641c6` → `819c5ea`，10 文件 +2128 -41）由 Claude Code Worker 并行完成，主线程复测 accept。
- **验证（2.24.0）**：干净 worktree 独立复验（提交 `9f77c42`）——`python3 -m unittest discover -s tests` **1286 项 OK（704.665s）**（较 v2.23.0 +16）；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1690 项 Vitest**（+19）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**；前两次运行分别遇 Goal UI 状态时序竞态与黄金流程全部断言通过后的临时目录清理 `ENOTEMPTY`，均与本次权限改动无关，第三次全绿）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）；三轮发布门禁在最终提交 `824512d` 上 `RELEASE GATE: PASS (2.24.0)` **3/3**（约 50.0 分钟；此前三次分别因既有 `test_tunnel` fast-fail 负载时序 flake 与新增测试实时时钟跨秒断言失败 → 主线程测试稳定性修复 `bf04022`/`824512d`，不改产品代码）；部署与真实入口走查见 `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`。

## [2.23.0] - 2026-12-26

### 权限总开关「自动允许」（默认关闭）（v2.23.0）

- **总开关存储**：独立文件 `agent-permissions-settings.json`（0600，`{"version": 1, "autoAllowAll": false}`，默认关闭，全局持久化、跨窗口/后台会话/重启生效；不放在 `agent-permissions.json` 内，避免升级前已启动的旧版 host 进程重写该文件时把总开关静默重置；旧版内嵌 `settings` 仅在专用文件缺失时兼容读取）；`agent_permissions.PermissionStore` 新增 `get_settings` / `auto_allow_all` / `set_auto_allow_all`（仅值变化时向 `agent-permissions.json` 审计链追加 `auto_allow_all`，`verify_chain` 保持通过）。
- **Host 自动放行**：`agent_chat_host.py` 处理 `can_use_tool` 时先记录 `permission_request` 与 `requested` 审计；若总开关开启 → 直接写 `control_response` 放行，追加 `permission_resolved`（`decision: "allow"`, `auto: true`, `autoAllowAll: true`）与审计 `resolved`（`decision: "auto_allow"`, `scope: "auto_allow_all"`），**不进入 `waiting_permission`、不创建持久规则**；写响应失败回退既有待审批流程；总开关优先于规则与风险等级（含高风险）；关闭后恢复逐项确认。
- **API**：`GET /agent-sessions/permissions/settings` → `{"ok": true, "settings": {"autoAllowAll": false}}`；`POST /agent-sessions/permissions/settings` body `{"autoAllowAll": true|false}`（非布尔 → 400 `invalid_settings`）；开启时把当前所有等待中的权限请求以 `allow/once` 自动处理并返回 `resolvedPending`。
- **前端**：权限面板（`PermissionPolicyModal`）顶部新增「自动允许所有权限请求」总开关卡片（默认关闭；开启时琥珀警示「含高风险」）；主会话 Composer 底部新增「自动允许」快捷开关（与面板同步、开启琥珀高亮、失败内联提示）；总开关开启时前端对当前会话未解决权限请求做一次自动 `allow` 兜底（`requestId` 去重防循环）。
- **测试**：`tests/test_agent_permissions.py` + `tests/test_agent_chat.py` 新增 9 项（默认关闭 / 开启自动放行含高风险 / 关闭恢复等待 / 开启清理等待中请求 / 非布尔校验 / 审计 / 持久化 / 旧版 store 重写不丢设置 / 旧内嵌设置回退读取）；`tests.test_agent_permissions + test_agent_chat + test_agent_chat_v187 + test_needs_you` 43 项通过；`mainsession` 32 文件 / 375 项通过（+10）。
- **部署后真实入口复验发现并修复**：首轮部署（`4c4a145`）后在真实入口开启总开关，旧版 host 进程（v2.22.0 内存代码，会话 `ags-7fd124896ccb`）写回权限审计时用旧 `_load/_save` 重写 `agent-permissions.json`、丢失内嵌 `settings`，总开关被静默重置为关闭；修复为独立设置文件（旧版写主文件不再影响总开关），并补 2 项回归测试。旧 host 进程对新请求仍按旧逻辑弹确认（前端总开关开启时对当前会话有自动 `allow` 兜底），会话重启/新会话由新 host 直接自动放行。
- **开发作业**：T2230-1（`disp-208e498ca9c6` → `2bc6fc7`，5 文件 +342 -0）、T2230-2（`disp-622c8a405ae8` → `d996629`，8 文件 +777 -27）由 Claude Code Worker 并行完成，主线程复测 accept。
- **验证（2.23.0）**：干净 worktree 独立复验（修复提交 `425bbbe`）——`python3 -m unittest discover -s tests` **1270 项 OK（504.731s）**；`bash scripts/check-web.sh` 全绿（`web/` 未改动，结果同 `de70f3b`：typecheck、**131 个测试文件 / 1671 项 Vitest**、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）；三轮发布门禁与部署见 `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`。

## [2.22.0] - 2026-12-26

### Observatory UI 重构：苹果风格 · 星穹观测台（v2.22.0）

- **设计基础（T1）**：`tokens.css` 全套新 token（保留全部旧名：圆角 9/13/20/28/pill、双层柔影、玻璃 `--ao-glass-*`、星象 `--ao-gold`/`--ao-gradient-accent`、墨黑 CTA `--ao-ink/--ao-on-ink/--ao-on-accent`、编辑衬线 `--ao-font-display`、弹簧动效 `--ao-ease-spring`）；`global.css` 瓷白/深空极光星点画布、选区、细滚动条、`.ao-glass/.ao-display/.ao-kbd` 与 sheet/星体动效；`theme.ts` 深色 theme-color `#07080c`。
- **Shell（T2220-1）**：新 `BrandMark` 四芒北极星徽标；顶栏变 56px 单行玻璃指挥条（标题+状态星点，常用工具统一圆形图标钮、⌘K 搜索胶囊、墨黑「新建运行」主 CTA）；导航变 Apple 分段玻璃控件；侧栏玻璃材质 + 两行星体列表 + 选中行星线；状态栏半透明细条。
- **主会话（T2220-2）**：编辑式大标题头部、quiet 工具栏（墨黑主按钮）；审批决策卡从橙框改为实底「任务控制卡」（琥珀星线 + 风险胶囊 + 代码块 + 强调允许/文字拒绝）；空气感对话与工具卡；浮层玻璃 Composer；空态品牌诗「星辰记录过去，而我推倒重演。」；修复审批卡在滚动 flex 列中被压缩（`flex-shrink: 0`）。
- **工作树/面板（T2220-3）**：玻璃工作树 sheet + 画廊卡片（状态星线、hover 上浮、分段筛选、搜索 pill、墨黑「发起竞速」/「创建运行」）；Spotlight 玻璃命令面板（⌘K 键帽、分组、品牌页脚）；共享 Modal 浮影/模糊遮罩/sheet 入场动画；交付卡统一。
- **浮层皮肤（T2220-4 / T2220-5）**：AI 同事、Needs You、邮箱、外部 Agent、主机、多仓、Issues、健康、Inspector；时间线、工作流、生态中心、历史、Live、归档、审阅、Stream、Gates、Threads、Queue、Retry、Goals、Checkpoints 统一实底卡片/玻璃功能层/编辑式标题/星点空态语言。
- **开发作业**：T2220-1（`disp-ea492668918f` → `90f366c`）、T2220-2（`disp-bcae0798cc5f` → `c331acd`）、T2220-3（`disp-eb9dc5b38a4c` → `a4b476d`）、T2220-4（`disp-bda158683cef` → `0fbcaf2`）、T2220-5（`disp-767b6469c9f8` → `753ab99`）由 Claude Code Worker 并行完成，主线程复测 accept；主线程 QA 修复审批卡 flex 压缩（`2cc03e7`）。设计功课与计划：`docs/workbench/UI_REDESIGN_OBSERVATORY.md`。
- **验证（2.22.0）**：在提交 `aedb681` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1261 项 OK（710.278s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。首轮 check-web 发现 Worker 皮肤的 `text-transform: uppercase` 使 `innerText` 变为「外部 AGENT 结果」导致 external-agent E2E 失败 → 移除 14 处大写变换后全绿。

## [2.21.1] - 2026-12-25

### 瘦身 follow-up：旧日志归档纳入轮转备份 `*.log.N`（v2.21.1）

- **轮转备份归档**：`retention.archive_old_logs` 候选匹配扩展为「匹配 `logPatterns`（默认 `*.log`）的文件 + 其数字轮转备份 `<base>.<正整数>`」（如 `cr-x-agent.log.1` / `.log.2`）；`.log.0` / `.log.tmp` / `.log.bak` / `.log.1.gz` 不匹配；`_log_archive_name_matches` 抽为内部辅助；其余（mtime + 最新 `logKeepFiles` / `logArchiveDays`、先 tar.gz 校验再删除、失败不清原文件、dry_run）语义不变；`prune_log_dir` / `rotate_log_file` 轮转规则不变（不轮转 `.log.1`）。
- **文档**：`docs/RETENTION.md` 更新候选规则与恢复说明（tar 成员名保持原文件名如 `cr-x-agent.log.1`）。
- **测试**：`tests/test_retention.py` 新增轮转备份纳入 / 天数阈值 / 非数字后缀与符号链接跳过用例；`tests/test_retention.py` + `tests/test_retention_service.py` 38 项通过。
- **开发作业**：T2211-1（`disp-8c12d2829a02` → `5677478`，3 文件 +183 -21）由 Claude Code Worker 完成，主线程复测后 accept。
- **验证（2.21.1）**：在提交 `a959655` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1261 项 OK（651.257s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。

## [2.21.0] - 2026-12-25

### 瘦身：retention 旧 agent 日志归档（按数量 + 按天数，先归档校验再移除）（v2.21.0）

- **旧日志归档**：`retention.py` 新增 `archive_old_logs(log_dir, archive_dir, keep_files=120, archive_days=14, patterns=("*.log",), now=None, dry_run=False)`：按 `mtime` 降序（同 mtime 文件名升序）排序，前 `logKeepFiles`（默认 120）保留，其余归档；`logArchiveDays`（默认 14）天的文件即使在前 N 个也归档；`0/0` 关闭；跳过符号链接/目录/非匹配文件。
- **先归档后删除（失败安全）**：归档写 `<state_dir>/archive/logs-<UTC stamp>.tar.gz`（`*.tmp` + `os.replace` 原子落盘、0600、`arcname` 仅文件名）；写入后重新打开校验成员数/成员名/每成员 size；校验通过才 `os.unlink` 原文件；写入或校验失败不动任何原文件并清理 tmp，返回 `ok=False` + `errorDetails`；单文件删除失败记录错误并继续。
- **接线**：`apply_retention` 在每个日志目录轮转之后执行归档，报告挂 `logs[i].archive`；顶层新增 `logsArchived` / `logsWouldArchive` / `logsArchivedBytes` / `logsWouldArchiveBytes` / `logArchivePath` / `logArchiveBytes`（实际 tar.gz 大小）；`totalBytesBefore/After` 计入归档前后；状态归档或轮转失败不互相阻断。
- **服务与配置**：`retention_service` 新增 `AO_RETENTION_LOG_KEEP_FILES` / `AO_RETENTION_LOG_ARCHIVE_DAYS` 环境变量；`/data/retention` 与 `lastReport` 增加 `logsArchived` / `logsWouldArchive` / `logArchiveBytes` / `logArchivePath`；`docs/RETENTION.md` 补「旧日志归档」与恢复方法。
- **测试**：`tests/test_retention.py` + `tests/test_retention_service.py` 35 项通过（保留最新 N 并按名 tie-break、天数阈值、dry_run、符号链接/目录/非匹配跳过、0/0 无操作、写入失败/校验失败不删原文件、单文件 unlink 失败继续、apply_retention 组合/隔离、env 策略/status/summary）。
- **开发作业**：T2210-1（`disp-27f361337308` → `a06e001`，5 文件 +1214 -11）由 Claude Code Worker 完成并经主线程复测 accept；主线程自查修正 `logArchiveBytes` 为实际归档文件大小（`0c098b1`）。
- **验证（2.21.0）**：在提交 `305aa9e` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1258 项 OK（651.167s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。

## [2.20.0] - 2026-12-25

### 功能打磨：命令面板命令优先 + 清理保留原因细分 + 目录遍历上限 + 主会话 lint warning（v2.20.0）

- **命令面板排序**：`filterCommandItems` 在 query 非空时对命令（action）与运行（run）计算排序分（精确 0 / 前缀 1 / 包含 2 / 全 token 命中 label 3 / 仅 keyword 命中 4 / 运行 5），稳定排序后再按 50 条上限截断 → 查询 `T`/`t` 不再把「多仓 Task Folder」挤出；「新建」「清除最近使用」「时间线」等命令排在运行之前；空 query 与最近使用行为不变。
- **清理保留原因**：`cleanupConfirmMessage` 使用 `plan.retainWorktreeReasons`/`plan.retainBranchReasons` 合并计数并映射中文标签（含未提交改动 / 含未合入提交 / 共享工作树 / 文件夹项目 / 工作区缺失 / 释放失败 / 分支保留；未知归「其他原因」），按数量降序展示 `N 个会自动保留：含未合入提交 12`；原因表为空/缺失保持旧文案。
- **目录遍历上限**：`code_cleanup._directory_size(path, max_files=_DIRECTORY_SIZE_MAX_FILES=50000)`，达到上限即停止并返回已统计下界；`max_files=None/≤0` 不限制；清理预演 `reclaimableBytes` 调用不变。
- **主会话 lint warning**：`MainSessionView` 用 `useMainSessionActivityStore.subscribe` + `getState()` 同步 activity store 选择，`selectSession` 改为 `useCallback([selectedSessionId])`，`pnpm --dir web lint` 0 error / 0 warning（原 1 条 `exhaustive-deps`）；新增「外部切换不循环 / 用户点击不回弹」回归用例。
- **测试**：`tests/test_worktree_cleanup.py` 等 75 项通过；`commandpalette` 84 项；`worktrees` 195 项；`mainsession` 365 项。
- **开发作业**：T2200-1（`disp-80b8c85c86aa` → `2fd4b0a`，3 文件 +144 -13）、T2200-2（`disp-3602d90c8e52` → `424fe55`，2 文件 +202 -2）、T2200-3（`disp-19ecdf12e729` → `08dddb1`，2 文件 +47 -4）、T2200-4（`disp-e7312937bea4` → `6f677ed`，2 文件 +141 -17；首次 `disp-59e08426aa6a` 因 effect 回弹循环排查超时停止后修订任务单重新派发）由 Claude Code Worker 并行完成，主线程复测后 accept。
- **验证（2.20.0）**：在提交 `1944816` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1240 项 OK（682.283s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1661 项 Vitest**、lint 0 error / 0 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009）。

## [2.19.0] - 2026-12-25

### 清理预览「未结束」按状态细分 + 执行结果带工作区名 + 前缀分隔符（v2.19.0）

- **未结束细分**：`code_cleanup.cleanup_worktrees` summary 新增 `keptActiveByStatus`（非终态 run 按原始状态计数，如 `{"waiting_approval": 5}`，随 `workspace_id` 过滤）；`WorktreeBoard` 预览「未结束 N 个」后附 `：等待审批 5`（`statusLabel` 中文映射，按数量降序、同数按 key 字典序）；无 breakdown 时保持 `未结束 N 个`。
- **工作区前缀**：预览/空态前缀改为 `工作区「X」 · `（原 `：`）；执行结果（`worktree-cleanup-result`）在 `workspaceId` 非空时也带 `工作区「{name}」 · ` 前缀（按 `workspaces` 解析名称，缺省回退 id）。
- **测试**：`tests/test_worktree_cleanup.py` 等 74 项通过（新增 `keptActiveByStatus` 计数 / 全终态空 / workspace 过滤用例）；`WorktreeBoard.test.tsx` worktrees 189 项通过（未结束细分、结果前缀、` · ` 分隔、id 回退）。
- **开发作业**：T2190-1（`disp-81af325ab5bb` → `5f97b7e`，2 文件 +57 -0）、T2190-2（`disp-86bd62914b57` → `55c8bb1`，3 文件 +154 -10）并行，由 Claude Code Worker 完成，主线程复测后 accept。
- **验证（2.19.0）**：在提交 `5394e52` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1239 项 OK（485.238s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1647 项 Vitest**、lint 0 error / 1 既有 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。发布走查：`docs/ACCEPTANCE.md` §2.19.0、`docs/GLOBAL_CHECK.md` §2.19.0。

## [2.18.0] - 2026-12-25

### 清理旧工作树跟随工作区筛选 + 预览「进行中」→「未结束」（v2.18.0）

- **按工作区清理**：`code_cleanup.cleanup_worktrees(..., workspace_id="")` 新增可选参数——只统计 `run["workspaceId"] == workspace_id` 的 run（`scanned`/`eligible`/`plan`/各执行计数都只算该工作区），summary 回显 `workspaceId`；`WorktreeBoard.cleanup_worktrees(body)` 读取 `workspaceId`（`_text(..., 120)`）并传入。`POST /extensions/workbench/cleanup` body 新增可选 `workspaceId`。
- **前端跟随筛选**：`WorktreeCleanupRequest.workspaceId?` / `WorktreeCleanupResponse.workspaceId?`；`WorktreeBoard` 在选了工作区时清理请求带 `workspaceId`（全部工作区时不带该键、请求体与之前一致）；预览/空态文案最前面显示 `工作区「名称」：`（无筛选不显示）。
- **文案「未结束」**：预览各分支里 `进行中 N 个` 改为 `未结束 N 个`（非终态 run 含待审批/待验收，本机 5 个全是 `waiting_approval`）。
- **切换筛选重置清理状态 + lint 清理**：`WorktreeBoard.handleFilterChange` 切换工作区时重置清理阶段/预览/结果/错误（修复「预览打开时切到另一工作区 → 面板仍是旧工作区数字、点确认却按新工作区清理」）；`formatReclaimableBytes` 移至 `worktreeUtils.ts` 导出（消除 `react-refresh/only-export-components` warning，lint 回到 1 个既有 warning / 0 error）。
- **测试**：`tests/test_worktree_cleanup.py` 等 71 项通过（新增按工作区过滤 / plan 范围 / board 传参 / 路由透传）；`WorktreeBoard.test.tsx` worktrees 185 项通过（筛选带 workspaceId、无筛选不带、工作区名前缀、未结束文案、切换筛选重置预览/结果）。
- **开发作业**：T2180-1（`disp-e35458f9f904` → `3949f7f`，3 文件 +182 -2）、T2180-2（`disp-d6b416024b52` → `45351ee`，3 文件 +192 -15）、T2180-3（`disp-bcdf0535a838` → `7166637`，3 文件 +152 -16，自查回归修复 + lint）由 Claude Code Worker 完成，主线程复测后 accept。
- **验证（2.18.0）**：在提交 `776e505` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1236 项 OK（481.201s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1643 项 Vitest**、lint 0 error / 1 既有 warning、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。发布走查：`docs/ACCEPTANCE.md` §2.18.0、`docs/GLOBAL_CHECK.md` §2.18.0。

## [2.17.0] - 2026-12-24

### 「查看改动」失败提示中文化 + 命令面板「清除最近使用命令」（v2.17.0）

- **查看改动失败提示**：`WorktreeDiffDrawer` 改用 `codeRunErrorMessage(err)`（`codeRunErrors.ts` 既有映射）——`worktree_missing` 显示「加载改动失败：工作区已不存在，无法执行 Git 操作（worktree_missing (409)：worktree is missing）」（此前为原始英文 `加载改动失败：worktree_missing (409)：worktree is missing`）；无 code 的普通错误文案不变（如「加载改动失败：网络中断」）。
- **命令面板清除最近使用**：`recentCommands.clearRecentCommandIds()`（移除 `localStorage['agent-office.palette.recent.v1']`）；`App.tsx` `baseCommandActions` 新增「清除最近使用命令」（keywords clear/recent/history/palette/清除/清空/最近使用）——执行后关闭再开面板不再出现「最近使用」分组。
- **测试**：`WorktreeDiffDrawer.test.tsx` 新增 worktree_missing 中文映射用例（worktrees 179 项）；`recentCommands.test.ts` + `CommandPalette.test.tsx` 新增清除用例（commandpalette 78 项）。
- **开发作业**：T2170-1（`disp-a09224d45b1b` → `514c760`，2 文件 +29 -2）、T2170-2（`disp-e8444aed3914` → `0d1120c`，4 文件 +94 -1）并行，由 Claude Code Worker 完成，主线程复测后 accept。
- **验证（2.17.0）**：在提交 `c5e71d9` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1228 项 OK（482.045s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1637 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。发布走查：`docs/ACCEPTANCE.md` §2.17.0、`docs/GLOBAL_CHECK.md` §2.17.0。

## [2.16.0] - 2026-12-24

### 新建 code run 默认基准改为仓库当前分支 HEAD（不再用过期的工作区快照 `workspace.base`）（v2.16.0）

- **默认基准 = 仓库当前 HEAD**：`code_workspace.start_run` 在无 `baseBranch`/`base_branch`、无项目配置 `baseBranch`、无 `body["base"]` 时用 `_resolve_base(repo, "HEAD")` 建 worktree（此前取 `add_workspace` 时记录的分支快照 `workspace.base`——本机为 12/15 的 `feat/mission-delivery`，停在 12/16 旧提交 `8558293` 且无 `web/`，导致 setup `pnpm --dir web install` 失败 `No such file or directory`）；与 `_merge_target_ref` 回退的当前分支一致。`body["base"]` 与显式 `baseBranch` 仍优先；`workspace.base` 字段保留不动。
- **派 Worker 提示同步**：`WorkerDispatchPanel` Base 分支 placeholder →「留空使用仓库当前分支，如 dev」+ title 说明。
- **测试**：新增 `tests/test_default_base_head.py`（真实临时 git 仓库 + `CodeWorkspaceStore`：默认取当前分支而非旧快照 / 显式 `baseBranch` 仍生效 / `body.base` 仍生效）；相关 83 项 Python 测试 + mainsession 363 项 Vitest 通过。
- **开发作业**：T2160-1（`disp-dd0baf577bc0` → `0c22d3c`，2 文件 +118 -2）、T2160-2（`disp-a2b5d92856f5` → `399c8e1`，2 文件 +12 -1）并行，由 Claude Code Worker 完成，主线程复测后 accept。
- **验证（2.16.0）**：在提交 `6128cbb` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1228 项 OK（484.759s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1632 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。发布走查：`docs/ACCEPTANCE.md` §2.16.0、`docs/GLOBAL_CHECK.md` §2.16.0。

## [2.15.0] - 2026-12-24

### Diff 行号槽换行修复 + 清理预演显示可释放体积（v2.15.0）

- **Diff 行号槽换行修复**：`review.css` `.ao-diff-row__num` 改为 `width: var(--ao-diff-num-width, 3.2ch)` + `white-space: nowrap`；`DiffViewer.tsx` 按每个文件最大行号位数在 `.ao-diff__scroll` 上设置 `--ao-diff-num-width: ${max(3, digits) + 0.2}ch`（3 位以内仍 3.2ch、4 位 4.2ch、5 位 5.2ch，同一文件行号列宽一致）——修复工作树「查看改动」/ 审阅验收 / 主会话改动面板里 1000 行以上文件行号逐位竖排、行高被撑到 4 倍的问题。
- **清理预演估算释放空间**：`code_cleanup._directory_size(path)`（`os.walk` 不跟随符号链接、只累计普通文件 `st_size`、异常吞掉）；dryRun 对 `worktree == "release"` 的 run 累加 → `plan.reclaimableBytes`；`WorktreeCleanupPlan.reclaimableBytes?: number`；`WorktreeBoard` 预览 actionable 文案显示「可释放 N 个工作树（约 1.5 MB）、删除 M 个分支」（`formatReclaimableBytes`：B/KB/MB/GB/TB，>=100 取整否则 1 位小数；0/缺失时不显示）。
- **测试**：`tests/test_worktree_cleanup.py` 等 63 项通过（新增 `_directory_size` / reclaimableBytes 用例）；`review` + `worktrees` 284 项 Vitest 通过（DiffViewer 大行号 4.2ch / 多文件分别计算 / CSS 静态断言；`formatReclaimableBytes` 单测 + 预览字节文案用例）。
- **开发作业**：T2150-1（`disp-98c692b37123` → `ac0b686`，3 文件 +162 -95）、T2150-2（`disp-67d3beeb625b` → `7892436`，2 文件 +92 -0）、T2150-3（`disp-43d36f9027e6` → `0aff4e8`，3 文件 +147 -2）3 个任务并行，由 Claude Code Worker 完成，主线程复测后 accept。
- **验证（2.15.0）**：在提交 `4cc0cc7` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1225 项 OK（479.183s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1631 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。发布走查：`docs/ACCEPTANCE.md` §2.15.0、`docs/GLOBAL_CHECK.md` §2.15.0。

## [2.14.1] - 2026-12-24

### 陈旧 worktree 登记自愈（prunable）——预览与执行一致、已合入分支可删（v2.14.1）

- **陈旧登记自愈**：`code_workspace.release_run_worktree` 在 `exists=False` 且 `registered=True`（目录已删但 Git 仍登记为 prunable，非 folder 项目）时先清理登记：`git worktree remove <path>`（失败回退 `git worktree prune`）后重新 inspect，再走既有 reasons 判断 → 走「已释放（already）」并允许 `delete_run_branch` 继续；`_inspect_worktree_locked` 的 `worktree_missing` 保留原因改为仅在 `registered` 为 True 时添加（目录已缺失且不在登记中不再永久保留）。
- **效果**：v2.14.0 真机执行发现「预览可删 2 个分支 → 实际只删 1 个，`cr-b4a57d0c77` 被 `worktree_present` 保留」——v2.14.1 部署后该类 run 的陈旧登记被清掉，已合入分支正常删除；预览 `plan` 与执行一致。
- **测试**：新增 `tests/test_stale_worktree_cleanup.py`（真实临时 git 仓库 + `CodeWorkspaceStore`，3 项：prunable 缺失 → 释放并删已合入分支 / 未注册缺失 → 标记已释放 / 未合入分支保留 `unmerged_commits` 且登记已清）；`python3 -m unittest tests.test_stale_worktree_cleanup tests.test_code_workspace tests.test_merged_branch_cleanup tests.test_worktree_cleanup tests.test_resource_cleanup_policy` 77 项 OK。
- **开发作业**：T2141-1（`disp-d311a08e98f1` → `d3566be`，2 文件 +237 -1）由 Claude Code Worker 完成，主线程复测后 accept。
- **验证（2.14.1）**：在提交 `581e055` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1222 项 OK（482.099s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1623 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。发布走查：`docs/ACCEPTANCE.md` §2.14.1、`docs/GLOBAL_CHECK.md` §2.14.1。

## [2.14.0] - 2026-12-24

### 工作树看板显示全部工作树 + 清理预演如实显示可释放/可删除/自动保留（v2.14.0）

- **工作树看板不再截断**：`App.tsx` 加载看板改为 `limit: 200`（后端上限）并回传 `total`；`worktree_board.list_cards` 响应新增 `total`（切片前总数）与 `hasMore`；`WorktreeBoard` 摘要支持「200 / 205 个工作树 · 5 个待验收（仅显示前 200 个）」的截断提示——本机 174 个 code run 全部可见（此前只显示 50 个，摘要「50 个工作树」，125 个已完成只见 2 个）。
- **清理预演如实**：`code_cleanup.cleanup_worktrees` dryRun 对每个候选 run 做只读模拟（`_simulate_run`：`_find_run` 取 live run + `_inspect_worktree_locked`，不写状态），summary 新增 `plan`（`inspected`/`unknown`/`releaseWorktrees`/`alreadyReleasedWorktrees`/`retainWorktrees`/`deleteBranches`/`retainBranches`/`absentBranches` + 原因计数）；`WorktreeBoard` 预览按 plan 显示「可释放 X 个工作树、删除 Y 个分支；另有 N 个含未提交/未合入改动会自动保留」，无真正可操作项时显示空态且不出现「确认清理」；无 `plan` 时回退 v2.13.2 旧文案。
- **worktree_missing 不再卡死分支清理**：`release_run_worktree` 返回 `retained` 且 reasons 仅为 `["worktree_missing"]`（目录已不在）时计入 `alreadyReleased` 并照常尝试 `delete_run_branch`（其自带安全检查）——本机 `ao/cr-b4a57d0c77`（已合入 main）可被删除。
- **测试**：`tests/test_worktree_cleanup.py` + `test_merged_branch_cleanup.py` 57 项、`tests/test_worktree_board.py` 35 项通过（新增 `SimulateRunTest` / `DryRunPlanTest` / 真实 store 集成 `RealStoreCleanupIntegrationTest`）；`WorktreeBoard.test.tsx` worktrees 173 项通过。
- **开发作业**：T2140-1（`disp-0eaff3b25628` → `3557f22`，2 文件 +653 -4）、T2140-2（`disp-58b93a169a20` → `0359a74`，2 文件 +32 -2）、T2140-3（`disp-9444dfdd7c1f` → `2db036e`，4 文件 +334 -21）3 个任务并行，由 Claude Code Worker 完成，主线程复测后 accept。
- **验证（2.14.0）**：在提交 `ffadab5` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1219 项 OK（482.278s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1623 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。发布走查：`docs/ACCEPTANCE.md` §2.14.0、`docs/GLOBAL_CHECK.md` §2.14.0。

## [2.13.2] - 2026-12-24

### 功能测试修复：清理预演只统计真正还有本地对象的 run + 预览空态（v2.13.2）

- **清理预演/执行准确计数**：`code_cleanup.py` 新增 `_has_local_work(store, run, branch_cache)`——worktree 目录存在（`os.path.isdir`）或分支仍存在（真实 store 按 repo 缓存一次 `git for-each-ref refs/heads/` 探测；fake store 回退 `branchCleanupState not in ('deleted','absent')`）才算有待清理对象；没有本地对象的终态 run 计入新字段 `alreadyClean` 并跳过（不再计入 `eligible`、不再调用 `release_run_worktree`/`delete_run_branch`）。修复清空后仍显示「可清理 167 个」并空跑 74 秒的问题。
- **预览空态**：`WorktreeBoard` 预览面板在 `eligible === 0` 时显示「没有需要清理的旧工作树或分支（进行中 N 个、保留期内 M 个会跳过）」且不渲染「确认清理」按钮（取消按钮在此状态文案为「关闭」）；`api/types.ts` `WorktreeCleanupResponse` 增加 `alreadyClean?: number`。
- **测试**：`tests/test_worktree_cleanup.py` + `tests/test_merged_branch_cleanup.py` 36 项通过（含真实目录 / fake `_workspace_repo_for_run`+`_git` 分支探测 / 缓存只查一次）；worktrees 166 项通过。
- **开发作业**：T2132-1（`disp-ac87fe0d2f69` → `284f149`，2 文件 +178 -0）、T2132-2（`disp-b6af07e07719` → `434df48`，3 文件 +85 -17）2 个任务并行，由 Claude Code Worker 完成，主线程复测后 accept；任务单 `docs/workbench/tasks/v2.13.2/`。
- **验证（2.13.2）**：在提交 `a431bc8` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1198 项 OK（481.507s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1616 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**；首次运行真实 bridge 黄金流程等待 20s 响应超时并残留 5174 端口进程，清理后单独重跑通过）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.13.1] - 2026-12-24

### 批量清理可删除已合入的本地分支（无需远端推送）（v2.13.1）

- **已合入本地分支可清理**：`code_workspace.py` `delete_run_branch(run_id, released_by="", allow_merged_unpushed=False)` 新增可选参数（默认 False，行为不变）；为 True 且 `branch_resource["merged"]` 为 True（分支 HEAD 已包含在 merge target 中）时忽略 `unpushed_commits` 这一条保留原因（`unmerged_commits` / `base_branch_protected` / `shared_worktree` / `worktree_present` / `branch_in_use` 等其它保留原因照常生效；仍用 `git branch -d` 非强制删除，失败则 `branch_delete_failed` 保留）。
- **批量清理解锁**：`code_cleanup.py` 调用 `store.delete_run_branch(run_id, released_by=released_by, allow_merged_unpushed=True)`——v2.13.0 首次真机清理时 128 个 `ao/cr-*` 分支因从未 push 全部被保留（删除 0），本版后已合入本地 `dev` 的分支会被删除，未合入/被占用的继续保留。
- **测试**：新增 `tests/test_merged_branch_cleanup.py`（真实临时 git 仓库 + CodeWorkspaceStore：默认保留、`allow_merged_unpushed=True` 已合入删除、未合入保留 `unmerged_commits`、被 worktree 占用保留）；`tests/test_worktree_cleanup.py` FakeStore 签名更新 + 断言清理传入 `allow_merged_unpushed=True`。
- **开发作业**：T2131-1（`disp-e3de55792627`，后端）由 Claude Code Worker 完成，主线程复测后 accept；任务单 `docs/workbench/tasks/v2.13.1/`。
- **验证（2.13.1）**：在提交 `459b052` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1192 项 OK（669.708s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1615 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.13.0] - 2026-12-24

### 旧 Worker worktree / 分支批量清理（dry-run 预览 → 确认执行）（v2.13.0）

- **后端批量清理**：新增 `code_cleanup.py` `cleanup_worktrees(store, dry_run, keep_days, now)`——遍历 `CodeWorkspaceStore.list_runs()`，仅终态 run（`done`/`failed`/`cancelled`/`canceled`/`stopped`/`timeout`/`timed_out`；其它计 `keptActive`；`keep_days>0` 时保留期内计 `keptRecent`）为候选；`dryRun` 不调用任何写原语只出统计；执行时逐个调用既有安全原语 `release_run_worktree(run_id, reason="cleanup", released_by="cleanup")`（内置安全检查：未提交改动/未合入提交/活动运行时自动 `retained` 并给出 `retainReasons`）与 `delete_run_branch(run_id)`（仅删已合入安全分支），汇总 `released`/`alreadyReleased`/`retained`/`retainReasons`/`branchesDeleted`/`branchesRetained`/`branchesAbsent`/`errors`/`errorSamples`；单个 run 失败不中断。
- **API**：`POST /extensions/workbench/cleanup`（body `{dryRun?: bool, keepDays?: int 0–3650}`，经既有浏览器会话+Origin 鉴权）→ `WorktreeBoard.cleanup_worktrees(body)`（`bad_keep_days` 400 / `workbench_unavailable` 503 / `cleanup_failed` 500）；`bridge.py` 不改（行数 21564 ≤ 21564）。
- **工作树看板 UI**：头部新增「清理旧工作树」按钮（`worktree-cleanup-open`）→ `dryRun:true` 预览面板（`worktree-cleanup-panel` 显示 scanned/eligible/keptActive/keptRecent）→ 确认（`worktree-cleanup-confirm`）/取消（`worktree-cleanup-cancel`）→ 结果（`worktree-cleanup-result`：已释放/原本已释放/保留/删除分支/保留分支/错误）并刷新卡片；错误 `worktree-cleanup-error`（中文 errorMessage）；`api/types.ts` 新增 `WorktreeCleanupRequest/Response`，`api/client.ts` 新增 `cleanupWorkbenchWorktrees`。
- **测试**：`tests/test_worktree_cleanup.py` 24 项（假 store 调用轨迹/保留原因/继续执行/校验/路由）+ `tests.test_worktree_board` 35 项通过；worktrees 165 项（新增清理 UI 用例）通过。
- **开发作业**：T2130-1（`disp-5caaf363f70b` → `34cd5b3`，4 文件 +854 -0）、T2130-2（`disp-51db9ef0919a` → `17ae51b`，6 文件 +573 -0）2 个任务并行（后端 + 前端），由 Claude Code Worker 完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.13/`。
- **验证（2.13.0）**：首次门禁 round 1 命中 `dev-features.html`「MCP connection test」轮询预算不足（12s）→ 测试页改为 36s（`8f07adb`，仅测试页）；在提交 `9758cb7` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1186 项 OK（638.140s）**（+24 项：`tests/test_worktree_cleanup.py`）；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1615 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.12.0] - 2026-12-24

### 命令面板可搜到全部运行（突破 50 条默认容量截断）（v2.12.0）

- **命令面板搜索全部运行**：`commandItems.ts` `buildCommandItems` 新增可选 `BuildCommandItemsOptions { runLimit?: number }`——不传时与旧行为一致（运行容量 = `MAX_COMMAND_ITEMS(50) - actionItems.length`，末尾 `slice(0, 50)`）；传 `runLimit` 时按该数量生成运行条目且不做 50 条总截断。`CommandPalette.tsx` 新增全量搜索集 `searchItems = buildCommandItems(runs, actions, selectedRunId, { runLimit: runs.length })`：**非空查询**用 `searchItems` 过滤（`filterCommandItems` 仍按 50 条截断结果），空查询仍走原路径（`allItems` + `applyRecentCommands`），空态展示与导航/操作可见性不变。修复本机 80 条运行时 ⌘K 搜旧运行（如 `T200-5`）无结果的问题。
- **测试**：commandpalette 74 项通过（新增 60 条运行搜索第 55 条、空查询仍含导航/操作、`runLimit` 边界用例）。
- **开发作业**：T2120-1（`disp-fa76c34a55b4` → `8b059a7`，4 文件 +163 -9）由 Claude Code Worker 完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.12/`。
- **验证（2.12.0）**：在提交 `c063d81` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1162 项 OK（467.820s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1608 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。（首次 check-web 与 unittest 并行时 `real-bridge-writes` 等桥接响应 20s 超时并残留 5174 端口进程；清理残留后单独重跑 `check-web.sh` 全绿 20 套 E2E。）

## [2.11.0] - 2026-12-24

### 搜得更准：命令面板运行可按中文状态搜 + 工作树搜索含中文状态标签与模型（v2.11.0）

- **命令面板运行中文状态**：`commandItems.ts` `buildRunItem` keywords 增加 `statusLabel(run.status)`（`run.status` 非空时；`已完成`/`运行中`/`失败`/`等待审批` 等中文状态可命中运行），英文原值保留。
- **工作树搜索扩展**：`worktreeUtils.ts` `filterWorktreeCards` 字段增加 `card.model` 与 `STATUS_LABELS[card.status]`（`待验收`/`失败`/`已完成`/`进行中`/`需处理`/`空闲` 可搜索命中，模型名亦可命中），状态 chip 过滤不变。
- **测试**：commandpalette 68 项、worktrees 158 项通过。
- **开发作业**：T2110-1（`disp-e83cf35b77d3` → `ae0580c`，2 文件 +66 -2）、T2110-2（`disp-69a43ca09296` → `a18cbe3`，2 文件 +60 -1）2 个前端任务并行，由 Claude Code Worker 完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.11/`。
- **验证（2.11.0）**：首次独立复验命中 `test_pr_watch.PrWatchAutopollTest.test_autopoll_triggers_without_manual_check_and_stops_cleanly` 抖动（1s 自动轮询间隔下第二轮 `duplicate` 轮询在状态读取前覆盖 `lastActionInfo.reason`）→ 测试把 `AO_PR_WATCH_INTERVAL` 改为 60s（首次到期检查仍 ~1s 内发生，`ff4f977`，仅测试；连跑 3 次 OK）；在提交 `ff4f977` 的干净 worktree 复验：`python3 -m unittest discover -s tests` **1162 项 OK（473.790s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1602 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.10.0] - 2026-12-24

### 清理重复命令 + 顶栏按钮 tooltip 快捷键提示（v2.10.0）

- **命令面板去重**：`App.tsx` `baseCommandActions` 删除与 `buildNavigationCommands` 重复的 5 个旧条目（`remote`、`workflows`、`timeline`、`ecosystem`、`bots`）——此前 ⌘K 搜索「生态中心 / 协作时间线 / 工作流 / AI 同事 / 主机」各出现 2 条重复项；导航命令成为唯一来源（统一走 `selectWorkspaceView` / `setRemoteOpen`，保留视图偏好保存）。
- **「需要你处理」命令 hint**：`baseCommandActions` 的 `needs-you` 条目增加 `hint: 'g n'`（与 v2.9.0 面板快捷键一致）。
- **顶栏按钮 tooltip**：`WorkspaceHeader.tsx` Needs You 按钮 title 追加 `（g 然后 n）`、直显与溢出菜单「添加外部 Agent」按钮 title 追加 `（g 然后 x）`（`aria-label` 与 `data-testid` 不变）；`WorkspaceHeader.test.tsx` 增补 title 断言。
- **测试**：commandpalette + shell 135 项通过；`pnpm --dir web build` 通过；无后端改动。
- **开发作业**：T2100-1（`disp-1ac28b93130e` → `f06322d`，1 文件 +1 -35）、T2100-2（`disp-63ac7eb99c48` → `d0c3c5e`，2 文件 +7 -3）由 Claude Code Worker 并行完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.10/`。
- **验证（2.10.0）**：首次独立复验命中 `test_workflows.WorkflowStoreTests.test_schedule_and_webhook_trigger_deduplication` 抖动（旧 `store` 实例的过期快照在新实例后台定时运行结束前覆写状态文件，webhook 定义丢失）→ 测试改为等 `restarted` 实例运行落盘稳定后统一用同一实例写 webhook 定义（`16532e4`，仅测试）；在提交 `16532e4` 的干净 worktree 复验：`python3 -m unittest discover -s tests` **1162 项 OK（465.027s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1597 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.9.0] - 2026-12-24

### 顺手延续 6：面板快捷键 `g n` / `g x` + 协作时间线筛选记忆（v2.9.0）

- **面板快捷键**：`shell/shortcuts.ts` 新增 `PANEL_SHORTCUT_KEYS = { needsyou: 'n', external: 'x' }`、`PanelShortcut`、`matchPanelChord(key)`；`App.tsx` 全局 keydown `chordPendingRef` 分支在 `matchChordView` 未命中时匹配 `matchPanelChord`：`g` 然后 `n` 打开「需要你处理」收件箱、`g` 然后 `x` 打开「添加外部 Agent」弹层（`preventDefault` + 关命令面板）；`SHORTCUT_GROUPS` 新增「面板」分组（`G 然后 N` 需要你处理 / `G 然后 X` 添加外部 Agent），顺序 导航 → 列表 → 面板 → 全局 → 输入。
- **协作时间线筛选记忆**：`timelineUtils.ts` 新增 `TIMELINE_FILTER_STORAGE_KEY = 'agent-office.timeline.filters.v1'`、`TimelineFilterState { filter, query, agentFocus }`、`defaultTimelineFilterState` / `normalizeTimelineFilterState`（filter 五值校验、query 截断 200、agentFocus 截断 120）/ `loadTimelineFilterState` / `saveTimelineFilterState`；`TimelinePanel` 初始状态与每次打开从存储恢复 filter/query/agentFocus（`loadSource('__demo__')` 的显式重置保留），变更写回。
- **测试**：shell 70 项（`matchPanelChord`、`PANEL_SHORTCUT_KEYS`、分组顺序与面板组）、timeline 45 项通过。
- **开发作业**：T290-1（`disp-ea073c1282f3` → `badc039`，3 文件 +67 -2）、T290-2（`disp-e13bd4870843` → `56b0aaa`，4 文件 +357 -8）2 个前端任务并行，由 Claude Code Worker 完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.9/`。
- **验证（2.9.0）**：在提交 `ea04e9e` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1162 项 OK（464.952s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1597 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.8.0] - 2026-12-24

### 可发现性：命令面板导航命令显示快捷键 + 快捷键帮助新增「列表」分组（v2.8.0）

- **命令面板快捷键提示**：`navigationCommands.ts` 6 个视图命令 hint 改为——当前视图 `'当前'`，其余显示 `g <key>`（`g m` / `g w` / `g b` / `g t` / `g f` / `g e`，取 `VIEW_SHORTCUT_KEYS`）；`键盘快捷键` 命令加 `hint: '?'`；其它命令不变。
- **快捷键帮助「列表」分组**：`shell/shortcuts.ts` `SHORTCUT_GROUPS` 在「导航」与「全局」之间新增 `列表` 组：`J` 下一项（Needs You 收件箱 / 工作树看板）、`K` 上一项、`Home` 第一项、`End` 最后一项；`ShortcutsHelpModal` 按现有逻辑自动渲染（4 组）。
- **测试**：commandpalette 65 项、shell 67 项通过（`navigationCommands.test.ts` / `shortcuts.test.ts` / `ShortcutsHelpModal.test.tsx` 按新行为更新并增补）。
- **开发作业**：T280-1（`disp-afa644f0126a` → `baa1471`，2 文件 +61 -37）、T280-2（`disp-755b3f7b8164` → `171e1e2`，3 文件 +34 -3）2 个前端任务并行，由 Claude Code Worker 完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.8/`。
- **验证（2.8.0）**：在提交 `cb227ee` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1162 项 OK（465.026s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1585 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.7.0] - 2026-12-24

### 顺手延续 4：工作树看板键盘导航（j/k）+ AI 同事筛选记忆（v2.7.0）

- **工作树看板键盘导航**：`.ao-worktree-board` 根节点 `onKeyDown`（`boardRef`）：无修饰键、非输入目标时 `j`/`J`/`ArrowDown` 聚焦下一张卡的打开按钮（`worktree-card-open-<id>`）、`k`/`K`/`ArrowUp` 上一张、`Home`/`End` 首尾，不环绕，`preventDefault` + `scrollIntoView({block:'nearest'})`；焦点列表只取当前筛选/搜索/排序后的可见卡片。主线程补丁 `0c05943`：弹层打开时初始焦点在工作区下拉 `<select>`（`isEditableTarget(select)` 为 true）→ 焦点在 select 上时 `j`/`k` 仍进入卡片导航，方向键 / Home / End 留给 select 自身。
- **AI 同事筛选记忆**：`botsUtils.ts` 新增 `BOTS_FILTER_STORAGE_KEY = 'agent-office.bots.filters.v1'`、`BotsFilterState { query, status }`、`defaultBotsFilterState` / `normalizeBotsFilterState` / `loadBotsFilterState` / `saveBotsFilterState`（query trim 截断 200，status 校验 all/enabled/disabled）；`BotsBoard` 打开时改为从存储恢复 `query` + `statusFilter`（其余 selectedId/runs 等仍每次重置），变更写回。
- **测试**：worktrees 156 项（新增 8 条键盘导航用例）、bots 72 项通过；新增 `botsUtils` 存储读写用例与 `BotsBoard` 恢复/写回用例。
- **开发作业**：T270-1（`disp-517fdf8300da` → `33079de`，2 文件 +325 -4；主线程补丁 `0c05943`）、T270-2（`disp-204cd7f9430e` → `ac1c4c9`，4 文件 +378 -3）2 个前端任务并行，由 Claude Code Worker 完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.7/`。
- **验证（2.7.0）**：在提交 `e94a720` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1162 项 OK（463.333s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1583 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.6.0] - 2026-12-24

### 顺手延续 3：Needs You 收件箱键盘导航（j/k）+ 导航命令「当前」提示 + 标签页标题反映待处理/运行中（v2.6.0）

- **Needs You 键盘导航**：统一模式收件箱主体新增 `data-testid="needs-you-body"`；`needsyou-shell` 根节点 `onKeyDown`（仅统一模式生效）：无修饰键且非输入目标时，`j`/`J`/`ArrowDown` 聚焦下一项主操作按钮、`k`/`K`/`ArrowUp` 上一项（从外部进入时 j→第一项、k→最后一项）、`Home`/`End` 首尾项，不环绕（越界停住），`preventDefault` 防滚动并 `scrollIntoView({block:'nearest'})`；按钮列表取当前类型筛选后的可见项且跳过 disabled。主线程复测补丁 `d7801bc`：handler 挂到 shell 根（而非 body）——弹层打开时焦点在关闭按钮（body 外），挂 body 时真实路径按 `j` 不生效；补「焦点在关闭按钮也能导航」用例。
- **导航命令「当前」提示**：`navigationCommands.ts` `NavigationHandlers.activeView`（`NavigationView`），6 个视图命令中对应当前视图的一条带 `hint: '当前'`；`App.tsx` 把 `workspaceView` 声明上移到 `commandActions` 之前（避免 TDZ）并传入 `activeView`。
- **标签页标题**：新增 `utils/documentTitle.ts`（`APP_DOCUMENT_TITLE = 'Agent Office'`、`formatDocumentTitle({ pendingNeedsYou, running, appTitle })`：`运行中 · 待处理 N · Agent Office` / `待处理 N · Agent Office` / `运行中 · Agent Office` / `Agent Office`）；`App.tsx` effect 按 `needsYouCount` 与 `selectedRun?.status === 'running'` 设置 `document.title`。
- **测试**：needsyou 77 项（新增 5 条键盘导航用例）、commandpalette + utils 16 文件 / 194 项通过；新增 `documentTitle.test.ts`。
- **开发作业**：T260-1（`disp-a3068d466512` → `31a7794`，2 文件 +172 -2；主线程补丁 `d7801bc`，2 文件 +16 -7）、T260-2（`disp-02bec24cb3c1` → `24baab9`，5 文件 +199 -16）由 Claude Code Worker 并行完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.6/`。
- **验证（2.6.0）**：在提交 `0bcc144` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1162 项 OK（464.797s）**；`bash scripts/check-web.sh` 全绿（typecheck、**131 个测试文件 / 1560 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.5.0] - 2026-12-24

### 顺手延续 2：工作树看板排序（持久化）+ 命令面板切换主会话 + 2 处实机缺陷修复（v2.5.0）

- **工作树看板排序**：`worktreeUtils.ts` 新增 `WorktreeSortMode`（`recent` 最近更新 / `status` 状态优先 / `title` 名称）、`WORKTREE_SORT_OPTIONS`、`WORKTREE_STATUS_PRIORITY`（review → blocked → failed → working → idle → done）与 `sortWorktreeCards`（稳定排序；`title` 用 `localeCompare('zh-Hans-CN', { numeric: true })`，空标题靠后；未知模式原样拷贝）；筛选存储 `WorktreeFilterState` 增加 `sort`（旧存储缺省/非法回退 `recent`）；`WorktreeBoard` 筛选栏新增 `worktree-sort` 下拉，排序结果随筛选一起持久化。
- **命令面板「会话」分组**：新增 `components/commandpalette/sessionCommands.ts`（`MAX_SESSION_COMMANDS = 20`、`SESSION_COMMAND_PREFIX = 'session:'`、`buildSessionCommands`：跳过归档/空 id，`hint` 当前会话为「当前」，keywords 含标题/工作区/Agent/模型/状态）；`App.tsx` 并入 `commandActions`，执行时关闭面板 → 写 store `selectedSessionId` → `selectWorkspaceView('main')`；`MainSessionView` 订阅 store `selectedSessionId`，外部改写且会话存在时调用 `selectSession(id)`。
- **修复（v2.4.0 实机走查）①**：命令面板「最近使用」不落盘——`CommandPalette.executeItem` 改为同步 `recordRecentCommandId(recentIdsRef.current, actionId)` + 写回 + `saveRecentCommandIds`（不再放进 `setRecentIds` updater，真实父组件 `onClose()` 卸载后也能持久化）。
- **修复（v2.4.0 实机走查）②**：关闭视图后刷新又弹回——`App.tsx` 新增 `closeWorkspaceView()`（`saveViewPreference('main')` + 关闭所有视图标志），WorktreeBoard / BotsBoard / TimelinePanel / WorkflowsPanel / EcosystemPanel 的 `onClose` 统一走它；视图仍打开时刷新仍恢复该视图。
- **测试**：worktrees 149 项；commandpalette + mainsession 37 文件 / 422 项通过；新增 `sessionCommands.test.ts`、`CommandPalette.test.tsx` 真实卸载回归用例。
- **开发作业**：T250-1（`disp-8fa14aef9c2b` → `1be56d9`，5 文件 +532 -45）、T250-2（`disp-e5a34a44a493` → `3c56bcb`，6 文件 +401 -18）2 个前端任务并行，由 Claude Code Worker 完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.5/`。
- **验证（2.5.0）**：在提交 `232f4ff` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1162 项 OK（465.146s）**；`bash scripts/check-web.sh` 全绿（typecheck、**130 个测试文件 / 1542 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.4.0] - 2026-12-23

### 顺手延续：命令面板最近使用 + 工作树筛选记忆 + Needs You 类型筛选记忆（v2.4.0）

- **命令面板「最近使用」（MRU）**：新增 `components/commandpalette/recentCommands.ts`（`RECENT_COMMANDS_KEY = 'agent-office.palette.recent.v1'`、`MAX_RECENT_COMMANDS = 5`、`loadRecentCommandIds` / `saveRecentCommandIds` / `recordRecentCommandId` / `applyRecentCommands`）；`CommandPalette` 空查询时把最近执行过的命令以「最近使用」分组置顶（从原分组移除避免重复），执行 action 时记录并持久化；输入查询时保持普通过滤顺序。
- **工作树看板筛选记忆**：`worktreeUtils.ts` 新增 `WORKTREE_FILTER_STORAGE_KEY`、`defaultWorktreeFilterState` / `normalizeWorktreeFilterState` / `loadWorktreeFilterState` / `saveWorktreeFilterState`；`WorktreeBoard` 初始状态读取存储（状态 chip + 搜索词），变更写回；损坏/非法存储回退「全部」+ 空搜索。
- **Needs You 类型筛选记忆**：`needsYouCenterUtils.ts` 新增 `NEEDS_YOU_FILTER_STORAGE_KEY`、`normalizeNeedsYouKindFilter` / `loadNeedsYouKindFilter` / `saveNeedsYouKindFilter`；`NeedsYouInbox` 统一模式 `kindFilter` 初值读取存储、变更写回；非法值回退 `all`。
- **测试**：新增 `recentCommands.test.ts` 及 `CommandPalette.test.tsx`、`WorktreeBoard.test.tsx`、`worktreeUtils.test.ts`、`NeedsYouInbox.test.tsx`、`needsYouCenterUtils.test.ts` 增补。
- **开发作业**：T240-1（`disp-3112f807ec25` → `4011d5f`）、T240-2（`disp-8e902cca8cf2` → `e46164f`）、T240-3（`disp-b25dc746000f` → `5d74310`）3 个前端任务并行，由 Claude Code Worker 完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.4/`。
- **验证（2.4.0）**：在提交 `1308b38` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1162 项 OK（465.435s）**；`bash scripts/check-web.sh` 全绿（typecheck、**129 个测试文件 / 1521 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.3.0] - 2026-12-23

### 稳定好手感：离线/断线中文提示 + StatusBar 离线重连态 + A2A Card 基址跟随 https 隧道（v2.3.0）

- **网络错误统一中文文案**：`utils/format.ts` 新增 `NETWORK_UNREACHABLE_MESSAGE`（「无法连接本机服务，请确认 Agent Office 正在运行后重试」）与 `isNetworkErrorMessage`；`api/client.ts` `request()` 对 `Failed to fetch` / `Load failed` / `NetworkError` / `ERR_CONNECTION_REFUSED` 等浏览器网络异常统一抛出中文 `ApiError`（code `network_error`，status 0）；`errorMessage` / `describeWorkerError` / `changesUtils` / `workflowUtils` / `BotEditor` / `TimelinePanel` 遇网络错误统一输出中文，不再把英文 `Failed to fetch` 透传给用户。
- **StatusBar 离线重连态**：断线期间显示红点 +「离线 · 正在重连…」（`data-testid="statusbar-offline"`，`role="status"`），非网络错误仍显示原错误文本；恢复后自动回「已连接」（`statusbar-connected`）。
- **A2A Agent Card / 连接器脚本基址跟随隧道**：`external_agents.py` 新增 `_public_base()`：优先使用 hostname 与当前请求 Host 匹配的隧道公网地址（`public_base_getter`，由 `extension_runtime` 注入 `_external_tunnel_base`），其次 `X-Forwarded-Proto`，最后回退 `http://`；`/.well-known/agent-card.json` 的 `url` 与 `/join` 脚本 `__AO_JOIN_BASE__` 在 https 隧道下给出 `https://` 地址（修复 v2.2.0 走查发现的 `http://` 写死问题）。
- **测试**：`format` / `workerDetailUtils` / `changesUtils` / `workflowUtils` / `BotEditor` / `TimelinePanel` / `StatusBar` 相关 Vitest 增补；`tests/test_external_a2a.py`、`tests/test_external_tunnel_routes.py` 新增 `X-Forwarded-Proto`、getter 匹配/不匹配/异常回退、路由接线用例。
- **开发作业**：T230-1（`disp-013b21d96c43` → `e08b690`）、T230-3（`disp-640b7ec618cd` → `48b7f83`）并行，T230-2（`disp-b5d95f6be36a` → `ddbe0b7`）在 T230-1 合入后派工；均由 Claude Code Worker 完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.3/`。
- **验证（2.3.0）**：在提交 `7c23779` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1162 项 OK（466.235s）**（较 v2.2.0 +10 项：A2A Card 基址 / 隧道路由 / 转发协议等）；`bash scripts/check-web.sh` 全绿（typecheck、**128 个测试文件 / 1476 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.2.0] - 2026-12-23

### 好用升级 2：工作树看板筛选/搜索 + Needs You 类型筛选 + 公网入口来源标识（v2.2.0）

- **工作树看板筛选/搜索**：`WorktreeBoard` 新增状态筛选 chips（全部 / 待验收 / 进行中（含 blocked/idle）/ 失败 / 已完成，带数量）、搜索框（标题 / 分支 / Agent 名与类型，大小写不敏感）、与工作区下拉叠加；筛选无结果显示「没有符合筛选条件的工作树」+ 清除筛选；`worktreeUtils` 新增 `WORKTREE_STATUS_FILTERS`/`matchesWorktreeStatus`/`countWorktreeStatuses`/`filterWorktreeCards`。
- **Needs You 类型筛选**：统一收件箱新增类型 chips（全部 / 审批 / Gate / 失败 / 等待 / 工作流 / 外部结果 / 返工升级，带数量）；过滤后按分区渲染，工具条总数/未读仍基于全部；筛选无结果显示「没有该类型的待处理项」+ 查看全部；旧 transcript/workflowAsks 模式不受影响；`needsYouCenterUtils` 新增 `NEEDS_YOU_KIND_FILTERS`/`countNeedsYouKinds`/`filterNeedsYouItems`。
- **公网入口来源标识**：`ExternalTunnelStatus` 增加 `provider`，`tunnelProviderLabel` 映射 `cloudflared` / `localhost.run`，面板公网入口状态行在运行中显示来源徽标（`external-tunnel-provider`）。
- **测试**：worktrees 124 项、needsyou 62 项、external 45 项通过；Vitest 全量 1470 项通过；无后端改动（bridge.py 21564 ≤ 21564）。
- **开发作业**：T220-1（`disp-0e2ef0272a5f` → `dec4070`）、T220-2（`disp-5cdeb18cd4a1` → `ad16c5d`）、T220-3（`disp-2bbb75f92e45` → `265d28e`）3 个前端任务并行，由 Claude Code Worker 完成，主线程复测后 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.2/`。
- **验证（2.2.0）**：在提交 `9de6ba0` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1152 项 OK（468.5s）**；`bash scripts/check-web.sh` 全绿（typecheck、**128 个测试文件 / 1470 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.1.0] - 2026-12-23

### 好用升级：键盘导航 + 快捷键帮助 + 记住上次视图（v2.1.0，Orca 式顺手）

- **键盘导航**：非输入状态下按 `g` 再按 `m / w / b / t / f / e` 直达 主会话 / 工作树 / AI 同事 / 协作时间线 / 流程与自动化 / 生态中心（第二键 1.5 秒内有效；输入框/文本域/contenteditable 中不触发）；实测视图切换延迟 80–110ms。
- **快捷键帮助**：按 `?`（Shift+/）打开「键盘快捷键」弹层（分组：导航 / 全局 / 输入，`<kbd>` keycap，Esc 或关闭按钮关闭）；命令面板新增「键盘快捷键」命令（关键词 shortcut/keyboard/help/快捷键/帮助）。
- **记住上次视图**：localStorage `agent-office.workspace.view.v1` 保存/恢复上次视图（刷新/重开回到上次视图；非法值或无存储回退主会话；`selectWorkspaceView` 自动保存）。
- **可发现性**：导航项 tooltip 追加「（g 然后 x）」提示；命令面板占位文案「搜索视图、运行或命令…」。
- **测试**：新增 `web/src/utils/viewPreference.test.ts`、`components/shell/shortcuts.test.ts`、`ShortcutsHelpModal.test.tsx` 及 `navigationCommands` / `WorkspaceNav` 测试增补（相关 98 项），Vitest 全量 1451 项通过；无后端改动（bridge.py 21564 ≤ 21564）。
- **开发作业**：T210-1 由 Claude Code Worker 完成（`disp-f092421f19ad` → `cr-a953a1add0` → `1a9a178`），主线程复测 accept（`mergedToBase=true`）；任务单 `docs/workbench/tasks/v2.1/`。
- **验证（2.1.0）**：在提交 `ed794f6` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1152 项 OK（465.9s；与 v2.0.1 相同，无后端改动）**；`bash scripts/check-web.sh` 全绿（typecheck、**128 个测试文件 / 1451 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**；同步更新 `real-bridge-worktrees.mjs` 以适配导航快捷键提示与「记住上次视图」刷新后保持工作树视图）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.0.1] - 2026-12-23

### 功能测试即时修复：公网入口备用隧道 + 命令面板视图导航（v2.0.1）

- **公网入口备用 provider（`tunnel.py`）**：实测 `cloudflared` quick tunnel 在本机网络返回 429（`quick tunnel provisioning failed with status 429`）→ 现在 cloudflared 输出明显失败/退出时立即判定失败（不再等满 25s 超时）并自动回退到 `localhost.run`（`ssh -R 80:127.0.0.1:<port> nokey@localhost.run`，解析 `*.lhr.life` 域名，去 ANSI 控制符）；`AGENT_OFFICE_TUNNEL_PROVIDER=auto|cloudflared|localhost_run` 可固定 provider，`AGENT_OFFICE_SSH_BIN` 可指定 ssh；`status()` 增加 `provider`；全部失败时中文错误信息含各 provider 摘要（≤200 字）。
- **命令面板视图导航（⌘K）**：新增 `commandpalette/navigationCommands.ts`（`buildNavigationCommands`）并在 `App.tsx` 接入 9 条导航命令：主会话 / 工作树 / AI 同事 / 协作时间线 / 流程与自动化 / 生态中心 / 添加外部 Agent / 主机、配对与放置 / 切换主题；支持中英文关键词（worktree / bots / timeline / workflow / ecosystem / external / host / theme 等）；占位文案改为「搜索视图、运行或命令…」。
- **测试**：`tests/test_tunnel.py` 扩至 31 项（localhost.run 假 ssh、auto 回退快速失败 <4s、双失败摘要、provider 固定）；`navigationCommands.test.ts` + CommandPalette 共 26 项，Vitest 全量 1434 项通过；E2E 保持 20 套通过。
- **开发作业**：F1（`disp-90eccbd3da0e` → `1c3c879`）、F2（`disp-b2a5d100e8aa` → `a261aa7`）由 Claude Code Worker 完成，主线程复测后 accept；来源为 v2.0.0 部署后全量功能走查 + 深挖探测（`docs/DOGFOOD_LOG.md`）。
- **验证（2.0.1）**：在提交 `0215721` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1152 项 OK（475.9s；较 v2.0.0 新增 11 项）**；`bash scripts/check-web.sh` 全绿（typecheck、**125 个测试文件 / 1432 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [2.0.0] - 2026-12-23

### 外部 Agent 协作 v2：一键公网入口 + A2A 兼容端点（v2.0）

- **公网入口（tunnel.py）**：新增 `TunnelManager`：一键启动/停止 `cloudflared tunnel --url http://127.0.0.1:<对外端口>` quick tunnel 并解析 `https://xxx.trycloudflare.com`；未安装 cloudflared 时自动下载对应平台 release 到 `<state>/bin/cloudflared`（`AGENT_OFFICE_CLOUDFLARED_BIN` 指定路径、`AGENT_OFFICE_TUNNEL_NO_DOWNLOAD=1` 禁止下载、`AGENT_OFFICE_TUNNEL_URL_TIMEOUT` 默认 25s）；进程退出自动置 stopped，RLock 线程安全。
- **A2A 兼容端点**：`external_agents.py` 对外服务新增 `GET /.well-known/agent-card.json`（Agent Card：name/description/url=`<base>/a2a?key=<a2aKey>`/capabilities/skills）；`POST /a2a?key=<a2aKey>`（或 Bearer）JSON-RPC 2.0：`message/send`（把 `message.parts` 文本拼成任务派给 `metadata.agentId` 指定或首个在线/可用外部 Agent，返回 A2A Task `submitted`）、`tasks/get`（queued→submitted / running→working / completed→completed / failed→failed，完成时返回 artifacts 文本输出）；未知方法 -32601、非法参数 -32602、无 Agent -32002、未鉴权 401/-32001；`a2aKey` 32 位 hex 持久化于 `external-agents.json`。
- **管理路由**：`extension_runtime.py` 构造 `TunnelManager`；新增 `POST /extensions/external-agents/tunnel/start|stop`；`GET /extensions/external-agents` 返回 `tunnel`、`a2a{enabled,key,cardUrl,endpointUrl}`、`server.directBaseUrl`；隧道运行时 `server.baseUrl` 与新建邀请指令默认使用隧道 URL（仍可显式 baseUrl 覆盖）；`bridge.py` 0 行变化（21564 ≤ 21564）。
- **工作台 UI**：`ExternalAgentsPanel` 新增「公网入口」区（状态「未开启 / 已开启 URL」、开启/关闭公网入口、复制公网地址、未检测到 cloudflared 提示、错误展示）与「A2A 兼容」区（Agent Card 地址、端点 URL 含 key、复制按钮）；`App.tsx` 接线 `startExternalAgentTunnel` / `stopExternalAgentTunnel` 与 tunnel/a2a 状态；`api/client.ts` / `types.ts` 新增类型与方法。
- **测试**：后端新增 `tests/test_tunnel.py` 20 项、`tests/test_external_a2a.py`（与 `test_external_agents` 合计 33 项通过）、`tests/test_external_tunnel_routes.py`；前端 external 2 文件 40 项，Vitest 全量 1428 项通过；真实 bridge 浏览器 E2E `real-bridge-external-agent.mjs` 扩展（假 cloudflared 开启公网入口 → 显示隧道地址与 A2A Card/端点 → 关闭回直连；A2A Agent Card 200、无 key 401 -32001、message/send → 连接器 fake claude 执行 → tasks/get completed 且 artifacts 含 `EXTERNAL_AGENT_DONE`；390px、零错误）。
- **开发作业**：T200-1/2（W1 并行）、T200-3/4（W2 并行）、T200-5（W3）均由 Claude Code Worker 完成，主线程复测后 `accept`（`mergedToBase=true`）：任务单 `c6f1e64`，合并 `2c6cb15`（T200-2）、`69f540f`（T200-1）、`e308821`（T200-3）、`aad6dd6`（T200-4）、`e60fbdc`（T200-5）。证据见 `docs/evidence/workbench/v2.0.0/`。
- **验证（2.0.0）**：在提交 `f72293f` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1141 项 OK（648.0s；较 v1.99 新增 29 项）**；`bash scripts/check-web.sh` 全绿（typecheck、**124 个测试文件 / 1428 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**，含扩展后的 `real-bridge-external-agent.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [1.99.0] - 2026-12-23

### AI 同事 v1（模板 Bot + 灵魂/记忆文件 + 自动化绑定 + 运行记录）（v1.99）

- **AI 同事后端**：新增 `bots.py`（`BotStore`）：`<state>/bots.json`（0600 原子写、RLock、损坏备份 `bots.json.corrupt-<ts>`，仅存 record 元数据）+ `<state>/bots/<id>/SOUL.md`、`MEMORY.md`（目录 0700、文件 0600 原子写；**文件即真相**，每次读取磁盘内容）；8 个内置模板（`fix-ci` 修 CI / `release` 发布 / `watch` 巡检 / `research` 调研 / `daily-brief` 每日简报 / `review` 审阅 / `tests` 补测试 / `docs` 文档，各带中文 purpose + SOUL 草稿，不创建工作流/自动化）；创建/查询/更新/停用/启用/删除（`confirm:true` 二次确认，只删 bot 与自身目录，不触碰 automation）、记忆写入（append/overwrite，结果 ≤20000 字符）、绑定/解绑已有自动化（`bind` 校验 automation 存在、去重；`unbind` 幂等）、最近运行聚合（绑定 automation 的 `list_runs` 合并去重按 `createdAt` 倒序取 ≤20 条）；校验错误码 `bad_name/bad_purpose/bad_avatar/bad_template/bad_agent/bad_permission_mode/bad_model/bad_workspace/bad_memory_mode/memory_too_large/soul_too_large/confirm_required/too_many_bots/bad_automation`、`not_found/automation_not_found`、`bots_unavailable/automations_unavailable`。
- **路由与接线**：`extension_runtime.py` 新增 `automations` 构造参数与 `BotStore` 初始化、`BotError` 异常映射、`_dispatch_bots` 处理 `/extensions/workbench/bots*`（列表 200/创建 201/详情/更新/停用/启用/删除/记忆/绑定解绑/运行记录，方法不匹配 405、未知 404）；`bridge.py` 在既有 `EXT_RUNTIME` 单行末尾追加 `, automations=AUTOMATIONS`（保持 21564 行）。
- **前端**：新增 `web/src/components/bots/`：`botsUtils.ts`（BotRecord/BotTemplate/BotDraft 等类型 + `buildBotIntroMessage` / `validateBotDraft` / `filterBots` / `boundAutomations` / 状态与时间格式化等纯函数）、`BotCard.tsx`（头像/状态徽标/职责/绑定数/对话/停用启用）、`BotsBoard.tsx`（Modal「AI 同事」：搜索、状态筛选、计数、卡片列表、详情 SOUL/MEMORY 预览、绑定自动化、最近运行记录、编辑/停用启用/删除二次确认、刷新、错误与空态，编辑器通过 `editorComponent` 槽注入）、`BotEditor.tsx`（模板选择、名称/头像/职责/工作区/Agent/模型/权限/SOUL.md、编辑模式 MEMORY 追加/覆盖与自动化勾选绑定、校验与提交）、`bots.css` / `botsEditor.css`（仅 `--ao-*` 变量，窄屏单列）。
- **导航与 App 接线**：`WorkspaceNav` 新增第 3 项「AI 同事」（`nav-bots`，文案「一个工作区，六个入口」）；`App.tsx` 懒加载 `BotsBoard` 与 `BotEditor`（内层 Suspense `BotEditorSlot`），`botsOpen` 接入 `workspaceView` / `selectWorkspaceView` / `modalOpen` / 主会话 active，命令面板新增「AI 同事」，`handleBotChat` 调 `api.createAgentSession`（bot 的工作区/Agent/模型/权限，标题「AI 同事 · <name>」）+ `api.sendAgentSessionMessage` 发送首条注入消息（`你是 <name>（<purpose>）。\n\n<SOUL.md>\n\n<MEMORY.md>\n\n请先自我介绍并等待任务。`）并跳到主会话该会话；`api/client.ts` / `types.ts` 新增 bots 类型与 11 个 API 方法（`listBots/createBot/getBot/updateBot/disableBot/enableBot/deleteBot/writeBotMemory/bindBotAutomation/unbindBotAutomation/listBotRuns`）；同步 `real-bridge-worktrees.mjs` 导航 6 项断言。
- **测试**：后端新增 `tests/test_bots.py` 24 项（模板/创建校验/文件即真相/更新/停用启用/记忆/绑定解绑/运行聚合/删除/损坏备份/路由 200/201/400/404/405/503）；前端新增 `botsUtils.test.ts`、`BotCard.test.tsx`、`BotsBoard.test.tsx`、`BotEditor.test.tsx` 共 56 项；真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-bots.mjs`（导航 6 项 → 空态 → 模板 fix-ci 新建「修 CI 的同事」→ 临时 state 校验 bots.json/SOUL.md/MEMORY.md 0600 → 编辑 MEMORY 追加并绑定 webhook 自动化 → run-now 成功 → 运行记录显示成功 → 停用/启用 → 对话创建主会话并校验首条注入消息事件与页面 → 390px 无横向溢出、零错误），已登记 `scripts/check-web.sh`（20 套真实 E2E）。
- **开发作业**：T99-1/2/3/4/5 全部由 Claude Code Worker 完成并 accept（T99-2/T99-3 原计划 Gemini，因 Gemini 当日免费额度耗尽改派 Claude 同一任务单）；主线程在 accept 后于 `feature/v1.99-ai-colleagues` worktree 逐个 `git merge --no-ff` 合入并复测。证据见 `docs/evidence/workbench/v1.99.0/`。
- **验证（1.99.0）**：在提交 `f996825` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1112 项 OK（620.5s；较 v1.98 新增 24 项）**；`bash scripts/check-web.sh` 全绿（typecheck、**124 个测试文件 / 1419 项 Vitest**、lint、format:check、build、mock E2E + **20 套真实 bridge E2E**，含新增 `real-bridge-bots.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [1.98.0] - 2026-12-23

### Reviewer 自动返工 + 熔断 + 升级 Needs You（v1.98）

- **返工与审阅核心**：新增 `rework.py`（`ReworkManager`）：`<state>/rework.json`（0600 原子写、RLock、损坏备份；链 key = root codeRunId：`attempts / maxAttempts=3 / budgetTokens=200000 / spentTokens / history / verdicts / escalated / escalatedAt` + `fingerprints` 去重表）；`review(code_run_id, body)` 解析 `continuedBy` 链尾（优先 branch diff，回退 turn/uncommitted，截断 40k）+ 任务说明 + 测试输出尾部 + 批注 → `provider_chat_fn`（`REVIEWER_SYSTEM` 要求纯 JSON `{verdict, summary, findings}`，去 fence 取 JSON；非法 → 502 `review_failed`；无 Provider → 409 `provider_not_configured`）；`request_rework`：达 3 次 / 预算耗尽 → 置 escalated 并 409 `rework_limit_reached` / `rework_budget_exhausted`，否则 `code_workspace.continue_run(tail_id, {feedback})` 在同一 worktree 续作并 `attempts+1` 记 history（启动失败不计次，502 `rework_start_failed`）；`handle_pr_action` 仅 `triggered` 且指纹未处理时自动返工（成功/达上限后记指纹，异常全部吞掉）；`delivery_summary` / `escalations` 查询。
- **后端接线**：`pr_watch.PrWatchStore` 新增 `action_observer`（仅 triggered action 入队成功后回调，异常不影响轮询）；`bridge.py` 在既有单行追加 `action_observer=lambda *a, **k: EXT_RUNTIME and EXT_RUNTIME.on_pr_watch_action(*a, **k)` 与 `provider_ids_fn=lambda: _configured_providers()`（21564 行不变）；`extension_runtime.py` 构造 `ReworkManager`（`code_workspaces`、`provider_chat_fn`、`provider_ids_fn`）、新增 `POST /extensions/workbench/review` 与 `POST /extensions/workbench/rework`、`on_pr_watch_action`，并把 `rework` 接入 `DeliveryCard` 与 `NeedsYouCollector`。
- **Needs You 升级源 + 交付卡回填**：`needs_you.py` 新增来源 `rework_exhausted`（`id: rework:<chainId>`、`deepLink:{view:'worktrees', codeRunId, open:'delivery'}`、detail 含 attempts / 原因 / tokens）；`delivery_card.py` 回填 `verdicts`、`rework`（`budgetTokens / spentTokens / escalated / escalatedAt` 等）与 `actions`（`ai_review` / `request_rework`）。
- **前端**：`DeliveryCard` 新增「AI 审阅」按钮、verdict 卡片（徽标 / summary / findings / provider / model / tokens / 时间）、「发回返工」+ `n/3` + token 预算 / 历史 + 升级提示；`needsYouCenterUtils` 新增 `rework_exhausted`（标签「返工升级」、徽标「返工」、分组「返工升级」、深链文案「查看交付卡」）；`App.tsx` 交付卡接线 review / rework（取已配置 Provider）+ Needs You `worktrees + open:'delivery'` 跳转直达交付卡；`api/client.ts` / `types.ts` 新增 `reviewWorkbenchDelivery` / `requestWorkbenchRework` 与类型。
- **测试**：后端新增 `tests/test_rework.py` 28 项、`tests/test_rework_routes.py`（含 PR observer 等，共 30 项测试随 T98-3 通过）及 `tests/test_needs_you.py`、`tests/test_delivery_card.py`、`tests/test_pr_watch.py` 增补；前端 DeliveryCard / deliveryUtils / needsYouCenterUtils 等 11 文件 172 项，Vitest 全量 120 文件 / 1362 项通过；真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-rework.mjs`（mock Provider AI 审阅 request_changes → 交付卡 verdict / findings；假 gh 连续 4 次失败检查 → 自动返工 1/2/3 次同 worktree 续作 → 第 4 次熔断 → Needs You「返工升级」→ 跳转交付卡显示 3/3 与升级提示；390px、零错误），已登记 `scripts/check-web.sh`。
- **开发作业**：T98-1/2/3/4 由 Claude Code Worker 完成并 accept（T98-2/T98-4 原计划 Gemini，因 Gemini 当日免费额度耗尽改派 Claude）；T98-5 Worker 写完 E2E 并跑通 `check-web.sh`（19 套真实 E2E 全绿）后因等待另一会话的 release-gate 进程占用 5174 端口触发 2400s 超时，主线程在其 worktree 复跑 typecheck/lint/format/build/全量 Vitest/E2E 后收口提交 `d4bef18`。证据见 `docs/evidence/workbench/v1.98.0/`。
- **验证（1.98.0）**：在提交 `c4c8ea0` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1088 项 OK（632.0s；较 v1.97 新增 42 项）**；`bash scripts/check-web.sh` 全绿（typecheck、**120 个测试文件 / 1362 项 Vitest**、lint、format:check、build、mock E2E + **19 套真实 bridge E2E**，含新增 `real-bridge-rework.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [1.97.0] - 2026-12-23

### 主会话行内批注批量发回 + 交付卡（v1.97）

- **行内批注后端**：新增 `session_annotations.py`（`<state>/agent-sessions/<sessionId>/annotations.json` 0600 原子写 + 模块级 `RLock` + 损坏 JSON 备份为 `.corrupt-<ts>` 后按空处理；annotation `{id:'ann-'+12hex,file,line,lineEnd,lineContent,body,status,createdAt,sentAt,requestId}`；`file` 仅工作区相对路径且拒绝绝对路径/盘符/`..`，`body` 1..2000，≤100 条/会话（409 `annotation_limit`）；`list_annotations`/`add_annotation`/`resolve_annotation`/`delete_annotation`/`send_annotations`；发送按 `file`、`line` 排序拼消息（编号 + `file:line[-lineEnd]` + 行内容 + 批注 + 汇总），以 `queue` 模式经 `send_fn` 发回主 Agent，成功后才标 `sent`/`sentAt`/`requestId`，失败不改状态）；`agent_chat.py` 新增 5 条 annotations 子路由（GET / POST 201 / `resolve` / `delete` / `send`；归档 409 `session_archived`、owner 未运行 409 `session_not_running`、无 open 400 `no_open_annotations`），`bridge.py` 0 行变化（仍 21564 ≤ 21564）。
- **行内批注面板前端**：新增 `web/src/components/mainsession/annotationUtils.ts`（`SessionAnnotation` 等类型、状态标签/tone、倒序排序、计数、正文校验、锚点格式化、发送按钮文案）与 `SessionAnnotations.tsx` + `annotations.css`（待发送/已发送/已解决计数与状态徽标、diff 行锚点添加、校验中文错误、删除、标记已解决、批量发送、loading/error+重试/空态、390px 无横向溢出、仅用 tokens 变量）。
- **交付卡只读聚合后端**：新增 `delivery_card.py`（`DeliveryCard.get(codeRunId)` 沿 `continuedBy` 最多 20 跳解析链尾并做循环保护；`target/diff/checks/comments/annotations/verdicts/rework/evidence/actions` 全字段；`diff` 先 `turn` 再在 0 文件时回退 `uncommitted`（files ≤50）；`checks` 含 `mergeCommit`→`checkpointCommit`、PR Watch 按 tail 匹配取 `updatedAt` 最新、测试输出尾部 4000 字；`annotations.count` 直接读取主会话 `annotations.json`；`evidence` 固定 4 条、`actions` 固定 `copy_summary`/`open_worker` 且有 PR 时 `open_pr`；依赖缺失/异常自动降级为空，不 500；缺 `codeRunId` 400 `bad_request`、未知 run 404 `not_found`）；`extension_runtime.py` 挂载 `GET /extensions/workbench/delivery`（非 GET 405，浏览器会话鉴权 + 脱敏），`bridge.py` 0 行变化。
- **交付卡前端组件**：新增 `web/src/components/worktrees/deliveryUtils.ts`（`DeliveryData` 等类型、`normalizeDelivery`、`buildDeliverySummary`、状态/scope 标签、`shortSha`/`formatTail`）与 `DeliveryCard.tsx` + `deliveryCard.css`（头部标题/状态/关闭、摘要、改动、检查（含 PR 看护与 `pre` 测试输出）、评论与批注、证据、操作；`copy_summary` 默认剪贴板 + 文本域 `execCommand` 降级并显示「已复制」约 2 秒；`open_pr` / `open_worker` 回调；loading/error+重试/空态）。
- **接线 + 真实 bridge E2E**：`MainSessionChangesPanel` 在 diff 非空时改用 `DiffViewer`（点击行产生 `draftAnchor`）并在下方挂 `SessionAnnotations`（新增/解决/删除/发送走 API 后刷新，错误面板内显示，提交/回滚/检查点逻辑不变）；`WorkerDetailDrawer` 头部「交付卡」按钮 → 弹层；`WorktreeCard`「交付卡」按钮 → `WorktreeBoard.onOpenDelivery` → `App.tsx` `WorktreeDeliveryDialog`（懒加载 `DeliveryCard`）；`api/client.ts`/`types.ts` 新增 6 个方法与类型；新增 `web/tests/e2e/real-bridge-review-card.mjs` 并登记 `scripts/check-web.sh`（DiffViewer 选 2 行加批注 → 批量发送 → 主会话事件新增 1 条 `user_message` 同时含两条 `文件:行` 与正文（fake agent 收到）→ 刷新后仍为已发送 → 工作树卡片打开交付卡显示改动/证据/操作、复制摘要出现「已复制」、关闭恢复 → 390px 无横向溢出、零控制台/页面错误）。
- **开发作业**：T97-1（Claude，`disp-b04cc8fa6efd` → `5d5de9f`）、T97-2（Gemini 首次因免费额度 429 在 60s 内 `non_zero_exit` `disp-0f7229ae7f17` → 按计划同一任务单改派 Claude `disp-45c3e892a826` → `d0ffe23`）、T97-3（Claude，`disp-618f0ac11664` → `555fbab`）、T97-4（Gemini 配额失败 `disp-f5f3ba7737e5` → 改派 Claude `disp-bee213ae9e76` → `fe72767`）、T97-5（Claude，`disp-d3cf8e5fd890` → `43a7f76`）；证据见 `docs/evidence/workbench/v1.97.0/`，设计与接口见 `docs/REVIEW_DELIVERY.md`。
- **测试**：后端新增 `tests/test_session_annotations.py`（9 项）与 `tests/test_delivery_card.py`（15 项）；前端新增 `annotationUtils.test.ts`/`SessionAnnotations.test.tsx`（27 项）、`deliveryUtils.test.ts`/`DeliveryCard.test.tsx`（30 项）并扩展 `MainSessionChangesPanel`/`WorkerDetailDrawer`/`WorktreeCard`/`WorktreeBoard` 接线测试；`pnpm --dir web test --run` 全量 118 文件 / 1309 项通过；`bash scripts/check-web.sh` 全绿（mock E2E + **17 套真实 bridge E2E**，含新增 `real-bridge-review-card.mjs`）。
- **验证（1.97.0）**：在提交 `81be3be` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1046 项 OK（658.1s；较 v1.96 新增 24 项）**；`bash scripts/check-web.sh` 全绿（typecheck、**120 个测试文件 / 1345 项 Vitest**、lint、format:check、build、mock E2E + **18 套真实 bridge E2E**，含新增 `real-bridge-review-card.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
## [1.96.0] - 2026-12-23

### 外部 Agent 协作：添加外部 Agent + 派活 + 结果回传（v1.96）

- **后端核心**：新增 `external_agents.py`（`ExternalAgentStore` + `ExternalAgentServer`）：一次性邀请码（8 位、30 分钟、可撤销、`ext-inv-*`）；外部 Agent 接入（`ext-agt-*`，令牌 `ext-tok-*` 只在接入时返回一次、落盘 sha256，心跳 60s 在线窗口，可移除并让未完成任务失败）；任务队列（`queued→running→completed/failed`，`result.output` ≤20000，`acknowledgedAt` 确认）；`<state>/external-agents.json` 0600 原子写、RLock、损坏备份；内置标准库 HTTP 服务（`AO_EXTERNAL_AGENTS_HOST` 默认 `0.0.0.0`、`AO_EXTERNAL_AGENTS_PORT` 默认 `8790`）只暴露 `GET /join/<code>` 与 `/api/claim|heartbeat|tasks|tasks/<id>/claim|result`，不打印邀请码/令牌。`bridge.py` 0 行变化。
- **连接器**：新增 `external_agent_join.py`（单文件纯标准库）：`curl -fsSL "<base>/join/<code>" | python3 - --name "朋友的Agent"` 即可接入；`/join/<code>` 下发时替换 `__AO_JOIN_BASE__`/`__AO_JOIN_CODE__`；每 2s 轮询、每 15s 心跳；`--agent claude|codex|gemini|cmd`（`$AGENT_OFFICE_PROMPT` 环境变量传任务说明）、`--cwd`、`--timeout`、`--once`；输出尾部与退出码回传，网络错误重试。
- **管理路由 + Needs You**：`extension_runtime.py` 启动对外服务并挂 `/extensions/external-agents`（状态）、`/invites`、`/invites/<id>/revoke`、`/agents/<id>/remove`、`/tasks`（POST/GET）、`/tasks/<id>/ack`（浏览器会话鉴权）；baseUrl 可由请求体覆盖或按 Host/局域网 IP 推导；`needs_you.py` 新增来源 `external_result`（未确认的 completed/failed 任务，`deepLink:{view:'external', agentId, taskId}`，ack 后消失）。
- **工作台 UI**：新增 `components/external/ExternalAgentsPanel.tsx`、`externalAgentsUtils.ts`、`externalAgents.css`（添加外部 Agent 模态：生成/复制接入指令、等待/已接入状态、撤销邀请、外部 Agent 在线列表与移除、派任务表单、任务与结果列表与「知道了」确认）；`WorkspaceHeader.tsx` 新增「添加外部 Agent」入口（桌面 + 移动）；`App.tsx` 打开时 2s 轮询、API 状态、Needs You 跳转 `external`；`api/client.ts`/`types.ts` 新增 7 个外部 Agent 方法与类型；`needsyou/needsYouCenterUtils.ts` 新增 `external_result`（标签「外部结果」、徽标「外部」、分组「外部 Agent 结果」、`查看结果`）。
- **测试**：后端新增 `tests/test_external_agents.py` 25 项、`tests/test_external_agent_join.py` 13 项、`tests/test_external_agents_routes.py` 16 项；前端新增 `externalAgentsUtils.test.ts` + `ExternalAgentsPanel.test.tsx`（31 项）及 Needs You / WorkspaceHeader 测试增补，Vitest 全量 116 文件 / 1280 项通过；真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-external-agent.mjs`（入口 → 生成接入码 → 连接器真实接入 → 派任务 → fake claude 执行回传 → 顶栏 Needs You 计数与「外部 Agent 结果」分组 → 知道了 归零 → 撤销/移除 → 390px、零控制台错误），已登记 `scripts/check-web.sh`。
- **开发作业**：T96-1/3/5 由 Claude Code Worker 完成；T96-2/T96-4 Gemini Worker 遇 503/429（免费额度 20 请求/天）后由主线程把同一任务单改派 Claude Worker 完成；T96-5 Worker 完成全部改动后在全量 check-web 时 API 网络错误（ENOTFOUND）退出，主线程在 Worker worktree 复跑 typecheck/lint/format/Vitest 116 文件 1280 项/build/新 E2E 后收口提交 `da4d081`。证据见 `docs/evidence/workbench/v1.96.0/`。
- **验证（1.96.0）**：在提交 `fc4c01a` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **1022 项 OK（685.9s；较 v1.95 新增 41 项）**；`bash scripts/check-web.sh` 全绿（typecheck、**116 个测试文件 / 1280 项 Vitest**、lint、format:check、build、mock E2E + **17 套真实 bridge E2E**，含新增 `real-bridge-external-agent.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [1.95.0] - 2026-12-22

### 统一 Needs You 收件箱 + 通知规则（v1.95）

- **统一 Needs You 后端**：新增 `needs_you.py`（`NeedsYouCollector.collect()` 只读聚合四源：① 主会话待审批权限 → `permission`；② orchestration 未解决 Gate → `gate`；③ 失败 Worker `dispatch_failed` / 等待人工的 Worker `dispatch_waiting`（沿用 `attention.ts` 规则成为后端单一真相：已关联 open Gate 的等待 Worker 不重复；同一 task 重试链只保留最新 failed dispatch）；④ 工作流 pending ask → `workflow_ask`）。统一 item `{id, kind, source, workspaceId, title, detail, createdAt, actions, risk, options, deepLink}`，按 `createdAt` 倒序，`counts:{total, byKind}`；单来源异常/依赖缺失自动跳过，不落盘、不存已读。`agent_chat.pending_permission_items()` 读取 owner `/status` 的 `pendingPermissions`，owner 不可用回退事件扫描（`permission_request` 无对应 `permission_resolved`）。`extension_runtime.py` 挂 `GET /extensions/needs-you`（浏览器会话鉴权 + 脱敏；`bridge.py` 0 行变化，仍 21564 ≤ 21564）。
- **收件箱统一来源前端**：新增 `web/src/components/needsyou/needsYouCenterUtils.ts`（`normalizeNeedsYouItem`/`normalizeNeedsYouResponse`、`kindLabel`/`kindBadge`/`kindTone`、`groupNeedsYouItems`（permission → gate → dispatch_waiting → dispatch_failed → workflow_ask）、`riskLabel`、`deepLinkLabel`/`actionLabel`、`isSeen`/`unseenCount`）；`NeedsYouInbox.tsx` 新增可选 props `items, loading, error, seenIds, muted, onRefresh, onMarkAllRead, onToggleMute, onJump`，统一模式下按来源分区渲染（徽标/风险/选项 chips/未读圆点/时间/主按钮跳转）、工具条（刷新/全部已读/静音开关）与加载/错误重试/空态；`items === undefined` 时保持旧 transcript/workflowAsks 渲染与交互兼容。
- **计数、深链与通知**：`App.tsx` 接入 `api.getNeedsYou()`（挂载即拉取 + 每 10s 轮询、不重叠；打开收件箱立即刷新），失败时回落旧 `collectAttention(transcript)` 计数；顶栏「需要你处理（N 项）」= 统一 `counts.total`；`handleNeedsYouJump` 按 `deepLink.view` 跳主会话（写 `agent-office.main-session.selected` + `?session=` 重挂载选中）/工作树看板/工作流面板；`agent-office.needs-you-seen.v1`（已读 id，≤300）与 `agent-office.needs-you-mute.v1` 持久化；`utils/notifications.ts` 新增统一候选构建 `collectNeedsYouNotificationCandidates`（kind 映射 `session_permission`/`gate`/`workflow_ask`/`waiting`），通知仅在页面隐藏/失焦且未静音时发送；`api/client.ts`/`types.ts` 新增 `getNeedsYou()` 与 `NeedsYou*` 类型。
- **狗粮修复（P1）**：`local_agents._path_dirs()` 追加 `~/.local/node-*/bin`，修复 `orca.yaml` `setup` 钩子（`pnpm --dir web install --frozen-lockfile`）在最小 PATH 启动时 `pnpm: command not found` 导致派工失败的问题。
- **测试**：后端新增 `tests/test_needs_you.py`（7 项：四源聚合/去重/容错/`pending_permission_items` 回退/真实 bridge 路由 401/200/405）；前端新增 `needsYouCenterUtils.test.ts`、`NeedsYouInbox.test.tsx` 扩展（needsyou 3 文件 49 项）、`notifications.test.ts` 扩展，`pnpm --dir web test --run` 全量 114 文件 / 1244 项通过；真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-needs-you.mjs`（主会话审批 + 工作流 ask + 失败 Worker 同时存在 → 顶栏「需要你处理（3 项）」→ 统一收件箱 3 类分区/徽标/未读/全部已读与静音 localStorage → 深链跳转三处并处理 → 10s 轮询归 0 → 390px 无溢出、零控制台错误），已登记 `scripts/check-web.sh`。
- **开发作业**：T95-1 / T95-2（Wave 1 并行）与 T95-3（Wave 2 接线 + E2E）均由工作台 Worker 完成并 `accept` 合入 `feature/v1.95-unified-needs-you`（`mergedToBase=true`：`93e46b4` / `9c831ed` / `4fe3002`）；证据见 `docs/evidence/workbench/v1.95.0/`。
- **验证（1.95.0）**：在合并提交 `4fe3002` 的干净 worktree 独立复验：`python3 -m unittest discover -s tests` **981 项 OK（651.9s；较 v1.94 新增 8 项）**；`bash scripts/check-web.sh` 全绿（typecheck、**114 个测试文件 / 1244 项 Vitest**、lint、format:check、build、mock E2E + **16 套真实 bridge E2E**，含新增 `real-bridge-needs-you.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。

## [1.94.0] - 2026-12-22

### 工作树总览 + 同题多 Agent 竞速（v1.94）

- **工作树后端**：新增 `worktree_board.py`（`derive_status` 单一状态 resolver：`working / blocked / review / done / failed / idle` + `reason`，全分支映射见 `docs/WORKTREE_BOARD.md`；`WorktreeBoard.list_cards(workspace_id, limit)` 聚合 Code Run + Orchestration Run/Task/Dispatch + PR Watch + open Gate，按状态权重与更新时间排序；`launch_race(body)` 校验 workspace / prompt / 2–4 个 Agent / 组合去重 / readiness 与 hooks 后创建 1 个 Run + N 个 Task/Dispatch 并逐项启动，单项启动失败不阻塞其余项）。
- **接口**：`extension_runtime.py` 新增 `/extensions/workbench/worktrees`（GET）与 `/extensions/workbench/race`（POST），沿用浏览器会话鉴权与脱敏；`bridge.py` 仅改 `EXT_RUNTIME = ...` 单行注入依赖（21564 ≤ 21564）。
- **前端**：主导航新增「工作树」第 2 项（一个工作区，五个入口）；`components/worktrees/` 新增 `WorktreeBoard`（按工作区分组、3s 轮询、隐藏暂停、筛选、空/加载/错误态、发起竞速）、`WorktreeCard`（状态字形/原因、Agent、分支、PR 摘要、批注数、时间、查看改动）、`RaceLauncher`（题目 + 2–4 个就绪 Agent + 模型/effort/权限高级选项 + 结果/中文错误）、`WorktreeDiffDrawer`（只读 diff，`DiffViewer`）、`worktreeUtils.ts`/`raceUtils.ts`/`worktrees.css`；`client.ts`/`types.ts` 新增 `listWorkbenchWorktrees`/`launchWorkbenchRace` 与 `Workbench*` 类型；卡片有 `sessionId` 时跳主会话，否则打开只读 diff 抽屉。
- **狗粮修复（P1 ×2）**：`orca.yaml` setup 继承（`_start_orchestration_worker` 不再显式传空 `setupCommand`，新 worktree 自动执行仓库 `setup`）；只读/调研任务 `allowEmptyDiff: true`（派工 → Run/Task/Dispatch → CodeRun → `runner.py --allow-empty-diff`，空 diff 且 exit 0 走 `waiting_approval` / `no_change_allowed`，可正常验收合入且不改 base HEAD），`scripts/workbench_dev.py dispatch` 新增 `--allow-empty-diff`。
- **测试**：后端新增 `tests/test_worktree_board.py`（35 项）、`tests/test_dogfood_fixes.py`（9 项，含真实 bridge 派工/setup 继承/空 diff 验收合入）、`tests/test_workbench_routes.py`（路由与竞速真实 bridge）；前端新增 `worktreeUtils`/`WorktreeCard`/`WorktreeBoard`/`raceUtils`/`RaceLauncher`/`WorktreeDiffDrawer` 测试（合计 6 文件，Vitest 全量 112 文件 / 1210 项）；真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-worktrees.mjs`（已登记 `scripts/check-web.sh`）。
- **开发作业**：T94-0/1/2/3 由工作台 Worker 完成并合入；T94-4 接线 + E2E 由 Worker 完成改动，因迭代 E2E 触发 2400s Worker 超时，主线程在 Worker worktree 复跑验收命令（Python 7+44 项、typecheck/lint/format、Vitest 112 文件/1210 项、build、真实 bridge E2E）后收口合入。
- **权限审批提速（狗粮修复）**：`agent_permissions.PermissionStore.match_rule` 支持工具级规则（`Bash:*`）并按风险门控——在会话/项目范围点「始终允许」后，后续低/中风险 Bash 命令自动放行，高风险命令仍需逐次确认；`agent_chat_host` 对 Bash 的 allow_always 写入工具级规则、legacy always_allow 仅对非高风险生效。
- **协作时间线重做（Trace Viewer）**：参考 GitHub `evilmartians/agent-prism` Trace Viewer，把时间线改为中性 trace 表格：左侧回放源/参与者、共享时间轴 + 每行迷你耗时区间条、因果层级缩进（回复/子会话/工具步骤挂在父节点下）、可点击时间概览、右侧事件详情检查器与对话记录抽屉；390px 响应式。当前运行时间线 `adapt_run_timeline` 新增 Worker 活动步骤（`workerEvents` → `tool`/`step` 子节点，单 Run 最多 80 步），`/timeline/runs/<id>` 由 bridge 传入 `_worker_events` 解析器。
- **主会话流式输出**：Claude 主会话启用 `--include-partial-messages`，`agent_chat_host` 把 `stream_event` 文本增量合并为 `assistant_delta` 事件（约 40 字/200ms 批次），前端 `SessionThread` 显示「主 Agent · 生成中…」实时预览，最终 `assistant_text` 到达后自动替换；增量不占用可见事件窗口。
- **Worker 实时动态**：Claude Worker 命令模板改用 `--output-format stream-json --verbose`，`_worker_events` 解析出工具/文本步骤；`session_workers.list_workers` 对运行中 Worker 附加最近工具调用（`toolCalls`）与输出摘要，Worker 条/详情抽屉在运行中可见动态。
- **测试（修复）**：后端 `tests/test_agent_permissions.py`、`test_agent_chat.py`（工具级 Bash 规则、高风险不自动放行、流式 `assistant_delta` 先于 `assistant_text`）、`test_session_workers.py`（运行中 Worker 实时活动）、`test_timeline.py`（Worker 活动步骤/上限/容错）、`test_local_agents.py`（stream-json Worker 模板与识别）；前端 `SessionThread.test.tsx`（流式预览/边界/替换）、`timelineUtils.test.ts`（工具调用/过程输出标签）、`TimelinePanel.test.tsx`/`real-bridge-timeline.mjs` 更新并通过。
- **验证（1.94.0）**：`python3 -m unittest discover -s tests` 973 项 OK（1 项按环境跳过，660.1s）；`bash scripts/check-web.sh` 全绿（113 个测试文件 / 1215 项 Vitest、mock E2E + 16 套真实 bridge E2E）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）；已部署到本机安装副本（`/health` version=1.94.0 bootId=9eca299f29b42a72）；`ROUNDS=3 bash scripts/release-gate.sh` `RELEASE GATE: PASS (1.94.0)` 3/3 轮（约 47 分钟）。

## [1.93.0] - 2026-12-21

### 主会话提速（v1.93）：快问快答、上下文仪表与新会话交接

- **快问快答旁路（只读）**：新增 `session_context.py`（上下文估算、status pack 预算化、便携交接文本、quick-ask）；`agent_chat.py` 新增 `GET /agent-sessions/<id>/context`、`POST /agent-sessions/<id>/quick-ask`、`POST /agent-sessions/<id>/handoff`（`configure` 注入 `provider_chat`）；只把状态摘要 + 最近消息/工具结果发给已配置 Provider，**不读完整历史、不写主会话事件、不调用 owner**；未配置 Provider 返回中文 409 `provider_not_configured`。`agent_chat_host.py` 的 Claude `result` 事件透传 `usage` 到 `turn_complete`（Codex 已有）；`bridge.py` +1 行（21563 ≤ 21564）。
- **上下文仪表**：`ContextMeter` 显示估算 / 最近一轮 Provider 用量、预算、占比与最近一轮耗时/费用；随会话事件刷新；提供「生成交接」入口。
- **快问快答面板**：`QuickAskPanel`（问题 → 答案 / 耗时 / 模型 / tokens、只读提示、错误重试、Escape 关闭）。
- **新会话交接**：`SessionHandoffDialog`（预算 1024–64000、交接预览与统计、复制、用交接新建会话；新会话复用 `createAgentSession` + 首条 queue 消息发送交接文本并自动选中；原会话不修改）。
- **测试**：后端 `tests/test_session_context.py` 15 项 + `tests/test_agent_chat.py` 增补 Claude usage 透传（合计 23 项通过）；前端新增 `quickAskUtils`（4）、`QuickAskPanel`（7）、`ContextMeter`（8）、`handoffUtils`（8）、`SessionHandoffDialog`（15）与 `MainSessionView` 增补 3 项（mainsession 29 文件 / 325 项通过）；真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-quick-ask.mjs`（200+ 事件长历史 → mock Provider 收到预算内状态摘要且不含中段标记 → 主会话事件不变 → 交接新建会话首条消息含原请求关键句 → 390px、零控制台错误），已登记 `scripts/check-web.sh`。
- **开发作业**：本版 4 个实现任务全部在 Agent Office 工作台里派工/验收/合入（证据：`docs/evidence/workbench/v1.93.0/`）；狗粮发现见 `docs/DOGFOOD_LOG.md`。
- **验证（1.93.0）**：`python3 -m unittest discover -s tests` 920 项 OK（2 项按环境跳过，607.9s）；`bash scripts/check-web.sh` 全绿（106 个测试文件 / 1138 项 Vitest、mock E2E + 15 套真实 bridge E2E）；`ROUNDS=3 bash scripts/release-gate.sh` `RELEASE GATE: PASS (1.93.0)` 3/3 轮（47:19）；安装副本同步与重启待本机活动会话空闲后执行。

## [1.92.0] - 2026-12-21（Wave E + v1.90 合并基线）

### Ecosystem & automation (Wave E): wire MCP runtime and local plugins into the Ecosystem Center

- **E1 生态中心接线**：新增 `extension_runtime.py`，把 `mcp_runtime.McpRuntime`（stdio 进程启动/停止/重启/状态/日志/健康/对账）与本地 `PluginManager`（`agent-office-plugin.json` 清单校验、目录/zip 安全安装、启停、卸载）接到浏览器会话路由：`GET /extensions/mcp-runtime`、`GET /extensions/mcp-servers/<id>/status|logs|health`、`POST /extensions/mcp-servers/<id>/start|stop|restart|test`、`GET /extensions/plugins`、`GET|DELETE /extensions/plugins/<id>`、`POST /extensions/plugins/install`、`POST /extensions/plugins/<id>/enable|disable`；运行中的 MCP 服务器删除返回 409 `server_running`；响应经桥接脱敏，日志密钥显示 `***`/`[redacted]`；`bridge.py` 仅注入导入、初始化与分发（21562 ≤ 21564）。
- **前端**：`EcosystemPanel` 增加 stdio 运行状态徽标/PID/失败原因、启动/停止/重启、测试连接（中文健康结果，HTTP 仅本机回环探测）、脱敏日志面板与刷新、运行中禁用停用/删除；新增「本地插件」区（目录/zip 路径安装、manifest 信息卡片、停用/启用、两步确认卸载、中文错误映射）；`client.ts`/`types.ts` 增加对应 API 与类型，`ecosystemUtils.ts` 增加运行状态/健康/错误文案。
- **测试**：后端 `tests/test_extension_runtime.py` 6 项（含真实 bridge HTTP 路由）；前端生态中心 3 个测试文件 21 项；真实 bridge 浏览器 E2E `real-bridge-ecosystem.mjs` 扩展 stdio MCP 启动→健康→脱敏日志→停止证明→运行中禁删→删除、本地插件安装/启停/卸载与 390px 扩展页检查并通过。
- **E2 工作流执行优先**：`workflows.py` 新增 `retry_run`（失败/超时/已取消运行可重试，新建复制 payload 与步骤的运行，`trigger.type="retry"`、`retryOf`、`retriedFromStatus`，支持 `idempotencyKey` 幂等；活动运行 409 `run_not_terminal`，成功 409 `run_not_retryable`）与 `run_action`（cancel/retry 共用分支，`bridge.py` 行数不增）；运行详情公开重试关联字段。前端 `WorkflowsPanel` 内联显示失败步骤错误、提供「重试运行」按钮与中文错误/重试来源；`workflowUtils` 增加 `canRetryWorkflowRun` 与重试错误文案。`NeedsYouInbox` 新增工作流审批区块（选项/自定义回答/必填理由校验/错误提示/统一计数），`App` 打开收件箱时拉取 `/workflows/asks` 并调用 `resolveWorkflowAsk` 提交后移除；`ask` 审批结果回写到后续步骤模板变量。
- **测试（E2）**：后端 `tests/test_workflow_retry.py` 3 项（store + 真实 bridge HTTP：ask 审批→结果回写 `approved:批准`→重试幂等/拒绝状态/取消兼容）；前端 workflows/needsyou/shell 12 文件 99 项通过；新增真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-workflows.mjs` 并在 `scripts/check-web.sh` 登记，覆盖 UI 创建工作流→启动→Needs You 审批→回写结果→失败步骤错误→UI 重试→390px 无溢出。
- **E3 竞品观察雷达 v0.1**：新增 `competitor_radar.py`（`CompetitorRadar`）并在扩展中心路由下提供 `/extensions/radar`、`/extensions/radar/refresh`、`/extensions/radar/matrix`、`/extensions/radar/reports/<id>`（`bridge.py` 行数不增）：默认 5 家竞品（Orca 优先：`stablyai/orca`、`cline/cline`、`n8n-io/n8n`、`langgenius/dify`、`All-Hands-AI/OpenHands`），只读采集 Stars/Forks/未关闭 Issues、最近 Releases/Commits/Issues（过滤 PR），生成按日期归档日报（指标概览、每日动态 Δ 与带链接的 Release/提交/Issue、能力矩阵基线与变更 diff、数据缺口、证据说明），最多保留 14 份；有可用工作区时调用 `ORCHESTRATION.create_run` 创建「竞品观察雷达日报 <日期>」工作台 Run 并记录 `runId`；状态文件 `competitor-radar.json` 0600 原子写入与损坏备份；令牌仅来自 `GITHUB_TOKEN`/`GH_TOKEN` 不落盘；`AO_RADAR_GITHUB_API` 可覆盖 API 地址（测试 mock）。前端 `EcosystemPanel` 新增「竞品雷达」tab：生成/更新今日日报、摘要芯片、Run 编号、分行渲染的可点击证据链接（仅 http(s)）、能力矩阵卡片、历史日报切换与中文错误；`docs/COMPETITOR_RADAR.md`、`docs/ECOSYSTEM.md` 更新。
- **测试（E3）**：后端 `tests/test_competitor_radar.py` 5 项（路由/错误映射、基线/次日 diff/矩阵 diff/Run 创建/重载、部分与全部失败/缺工作区、网络错误/令牌不落盘/损坏备份、真实 bridge + 本地 mock GitHub HTTP 路由）；前端生态中心 3 文件 24 项；新增真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-radar.mjs` 并在 `scripts/check-web.sh` 登记（首份日报 → 证据链接可点击 → 工作台 Run → 增量 Stars +5/新 Release v1.2/能力矩阵 diff → 390px 无溢出 → 零控制台错误）；首份真实日报落盘 `docs/evidence/competitor-radar-live-2026-12-19.md`（真实 GitHub API，证据全部带链接）。
- **验证（2026-12-21 合并基线，dev `5de0742` + `e0e1e47`）**：`python3 -m unittest discover -s tests` **907 项 OK（1 项按环境跳过，600.1s）**；`pnpm --dir web typecheck|lint|format:check` 通过，`pnpm --dir web test --run` **101 个测试文件 / 1093 项 Vitest 全通过**；`bash scripts/check.sh` 通过（`bridge.py` 21562 ≤ 21564）；`bash scripts/check-web.sh` 全绿（3:29；mock E2E + 13 套真实 bridge E2E）；`ROUNDS=3 bash scripts/release-gate.sh` **RELEASE GATE: PASS (1.92.0) 3/3 轮**（43:20；S2–S4 907 项 OK 600.1s；S6 三轮 Python 套件通过 + 45/45 浏览器自检页 60.2s / 57.3s / 57.7s；S8 health version=1.92.0）；同步安装副本并重启（bridge pid 29219、serve pid 29222；`/health` `ok=true version=1.92.0 bootId=2bc5eaaa`）。合并时修复 1 项日期依赖测试 `tests/test_competitor_radar.py`（真实 bridge 雷达测试按当日 UTC 日期断言，`e0e1e47`）。
- **尚未完成**：竞品雷达自动每日定时触发、竞品清单编辑 UI、Run 附带日报正文；统一 Needs You 中心 / 大 state 性能 / retention UI 等转入后续版本计划（docs/DEVELOPMENT_PLAN_v4_INTEGRATED.md v1.93+）。

## [1.90.0] - 2026-12-19

### Main session workspace (Wave C): file tree, per-file diff, safe editing, terminal & run/test commands

- **对照 GitHub 对标（`docs/research/GITHUB_BENCHMARK_FILES_TERMINAL.md`）**：调研 parallel-code（`TaskShellSection.tsx` 终端工具栏/命令书签/退出徽标/输出回灌 Agent、ChangedFilesList/CanvasEditor）、Supacode（per-worktree 终端与自定义 scripts）、Vibe Kanban/Emdash（workspace 同屏 review diff）与 Orca（Source Control 逐文件 diff、orca.yaml 命令、设计令牌/快捷键），落地主会话内文件/改动/终端闭环。
- **安全文件 API（`session_files.py`）**：`GET /agent-sessions/<id>/files?path=&depth=`（懒加载目录树，跳过 `.git`/`node_modules`/`dist`/`.ssh` 等，符号链接逃逸过滤，目录优先排序，limit 400/truncated）、`GET /agent-sessions/<id>/file?path=`（工作区相对路径、拒绝 `..`/绝对路径/符号链接逃逸、敏感文件 `.env*`/`providers.json`/`*.pem`/`*.key`/`.ssh` 403 `protected_file`、二进制/非 UTF-8 415、>512KB 413、返回 content/hash/language）、`POST /agent-sessions/<id>/file`（`expectedHash` 乐观锁 409 `file_changed`、敏感文件与归档会话拦截、父目录必须存在、临时文件 + fsync + 原子替换、≤512KB）、`GET /agent-sessions/<id>/commands`（解析 `orca.yaml` 的 `testCommand`/`runCommand`，配置无效 fail-closed 并返回 errors/errorMessage）。
- **会话终端**：`POST /agent-sessions/<id>/terminal` 支持 `start/list/attach/read/input/resize/stop`，经 bridge 注入回调复用 `_workbench_terminal_*`（hosted/PTY），`cwd` 强制为会话工作区、run key 为会话 id；归档会话禁止 start/input/resize/stop（可只读 list/read）；`terminal_unsupported` 501 等错误透传；`bridge.py` hooks 追加 8 个终端回调（21548 ≤ 21564）。
- **逐文件 diff**：`GET /agent-sessions/<id>/diff` 为每个改动文件补充 `patch`（已跟踪文件 `git diff` / staged 回退；未跟踪文件生成新建伪 diff 或二进制提示；单文件 ≤60KB、标记 `patchTruncated`）。
- **前端**：`MainSessionFilesPanel`（文件树懒加载/搜索、查看/编辑/保存/Ctrl+S/放弃/重新加载、未保存切换确认、`file_changed` 冲突保留编辑并提示重载、只读/受保护/大文件错误中文、改动 tab 逐文件 patch 与 +/- 行数）；`MainSessionTerminalPanel`（打开自动启动或 attach、递归长轮询增量输出/ANSI 解码、orca.yaml 命令按钮一键写入终端、输入发送、停止二次确认、重连/启动失败重试、复制输出、只读提示）；主会话头部新增「文件」「终端」入口与工作区切换（已有活跃会话直接跳转，否则进入带入工作区的创建面板）；前端 API/类型新增 files/file/commands/terminal 方法与 `AgentSessionDiffFile.patch`。
- **测试**：后端 `tests/test_session_files.py` 8 项（树过滤/越界、读取错误矩阵、写入创建/冲突/保护/原子、orca.yaml 合法/无效/缺失、路由与归档读写、终端操作作用域/不可用 503/501）；前端新增 6 个测试文件（sessionFilesUtils/MainSessionFilesPanel/terminalPanelUtils/MainSessionTerminalPanel）与 `MainSessionView` 集成测试；真实 bridge 主会话 E2E 扩展文件树 → 编辑保存 `notes.txt` → 逐文件 diff → 终端运行 `orca.yaml` 测试命令 → 交互输入 → 390px。
- **Verification (1.90.0 · 2026-12-21 合并基线 v1.92.0)**: 与 v1.92 Wave E 合并入 `dev` 后统一复验：Python **907 项 OK（1 skipped，600.1s）**；Vitest **101 文件 / 1093 项通过**（v1.90 新增 4 个测试文件 / 56 项）；`bash scripts/check-web.sh` 全绿（3:29，13 套真实 bridge E2E，含主会话文件树 → 编辑保存 → 逐文件 diff → 终端运行 orca.yaml 命令流程）；`ROUNDS=3 release-gate.sh` **PASS (1.92.0) 3/3**；安装副本同步并重启（`/health version=1.92.0 bootId=2bc5eaaa`）。

## [1.89.0] - 2026-12-19

### Main session works (Wave B): dispatch Workers directly and manage them inline

- **对照 GitHub 对标（`docs/research/GITHUB_BENCHMARK_WORKERS.md`）**：调研 Vibe Kanban、Emdash、parallel-code、Supacode、Orca 的真实结构与源码（`next-attention-task.ts`、`AttentionTray.tsx`、`DelegationPanel.tsx` 等），蒸馏出任务隔离、Needs You 置顶、就地日志/提问/验收、追问与失败下一步等能力，并加入主会话即指挥台与双入口兜底。
- **直接派 Worker**：主会话头部新增「派 Worker」；`WorkerDispatchPanel` 选择就绪的本机 Agent（Claude Code/Codex，显示就绪徽标，未就绪不可选）、填写任务标题/说明、权限模式、可选模型/Base 分支；一次提交调用 `POST /agent-sessions/<id>/workers` 创建绑定 `mainSessionId` 的 board Run + Task + Dispatch，并在独立 worktree 中启动（复用 bridge 现有校验、启动与失败记录逻辑）。
- **主会话 Worker 条**：`MainSessionWorkerBar` 轮询 `GET /agent-sessions/<id>/workers`（可见时 3s，页面隐藏暂停），按「等待你 → 待验收 → 失败 → 运行中/待派发 → 已完成 → 其他」排序；卡片显示状态徽标、Agent、标题、最近工具/输出、Gate 问题预览、改动统计与耗时，提供「回答」「验收」快捷入口；摘要芯片展示待处理/运行中/待验收/失败/完成数量。
- **Worker 详情抽屉**：`WorkerDetailDrawer` 宽屏右侧抽屉/窄屏覆盖层，整合：游标分页日志（自动补齐历史最多 10 页、活跃 Worker 增量轮询、搜索、复制、工具块展开与截断提示）、Needs You Gate 回答（选项回填/输入/提交/错误与成功提示）、验收并合入（`acceptTask`，成功显示短哈希，冲突/脏工作区/分支不一致给出中文下一步）、追问/打断（运行中 `interrupt`、空闲 `immediate`）、停止/重试（已验收任务隐藏重试）/释放（证明退出后二次确认）、改动文件/diff/tests/outputTail 与元信息，并可跳转旧任务板。
- **后端 Worker API（`session_workers.py`）**：`GET /agent-sessions/<id>/workers`（绑定 Run/Task/Dispatch/Gate 聚合、摘要、脱敏与事件裁剪）、`GET /agent-sessions/<id>/workers/<dispatchId>`（完整明细、codeRun、diff 文件、outputTail ≤ 8000）、`GET /agent-sessions/<id>/workers/<dispatchId>/events?cursor=&limit=`（worker-read 语义游标分页与 liveness/observation）、`POST /agent-sessions/<id>/workers`（中文校验：标题/说明长度、Agent 可用与登录态、Provider 就绪、权限模式、归档会话与缺工作区拦截；启动失败/并发上限/冲突映射中文错误）；`/agent-sessions/agents` 增加 `command` 字段供派工选择；`bridge.py` 仅注入回调（21540 ≤ 21564）。
- **前端 API**：`web/src/api/types.ts` 增加 Worker 汇总/Gate/事件/详情/派工类型；`client.ts` 增加 `listAgentSessionWorkers`、`dispatchAgentSessionWorker`、`getAgentSessionWorker`、`getAgentSessionWorkerEvents`、`releaseOrchestrationWorker`。
- **测试**：后端 `tests/test_session_workers.py` 13 项（排序与摘要、游标分页与事件裁剪、详情文件/outputTail、越权/不存在 404、派工校验、归档/缺工作区、登录态要求、并发与启动失败映射、路由 helper/503）；前端新增 6 个测试文件（workerUtils 11、MainSessionWorkerBar 9、workerDetailUtils 12、WorkerDetailDrawer 18、workerDispatchUtils 11、WorkerDispatchPanel 10），`MainSessionView.test.tsx` 扩到 27 项；真实 bridge 主会话 E2E 扩展「派 Worker → 日志 → Gate 回答 → 验收合入 → 主仓库文件校验 → 390px 抽屉无溢出」。
- **Verification (1.89.0)**: `bash scripts/check-web.sh` green (typecheck, 97 test files / 1024 Vitest tests, lint, format:check, build, mock E2E + 11 real-bridge E2E suites; main-session E2E extended with direct worker dispatch → live log → gate answer → accept & merge → repo file check → 390px drawer overflow); `python3 -m unittest discover -s tests` 885 OK (1 skipped, 590.7s; 13 new tests); `ROUNDS=3 bash scripts/release-gate.sh` PASS 3/3 (885 tests and 45/45 browser pages each round; S8 health version=1.89.0; 578.8s / 577.8s / 582.1s python rounds); installed copy synced/restarted at 1.89.0 with read-only walkthrough (setup modal Claude ready 2.1.353 / Codex needs login 0.179.0 with copyable command, retention stateBytes=15645314 keepRuns=80, 1440/1024/390 no overflow, 0 console errors, state hashes unchanged). Details in `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`.
## [1.88.0] - 2026-12-19

### Daily usability (Wave A): agent readiness, provider draft test, scoped permissions & audit trail

- **Agent 就绪状态（对标 GitHub Benchmark B / Orca onboarding）**：`local_agents.readiness()` 返回 `state`（`ready`/`not_installed`/`needs_login`/`version_unusable`/`permission_denied`/`unknown`）+ 中文原因 + `login` 命令信息（Claude `claude auth login`、Codex `codex login`）+ `install` 命令信息（官方安装命令与来源链接，只展示/复制，不自动执行）；探测结果 15s 缓存，`GET /agent-sessions/agents?refresh=1` 强制刷新；已配置 Provider key 的 Agent 直接视为 ready。设置面板显示就绪徽标、安装/登录命令与一键复制，运行中禁用重复复制。
- **Provider 草稿测试与 Base URL 变更确认**：`POST /providers/<id>/test` 支持草稿字段 `{apiKey?, baseUrl?, model?, clearKey?, useEnvironment?, confirmBaseUrlChange?}`（`provider_setup.py`），用未保存输入做一次最小模型调用，返回 `{ok, provider, model, text, tokensIn, tokensOut, durationMs, draft: true, saved: false}`，**不写入** `providers.json`/`owner-spec.json`/会话记录；草稿切换 Base URL host 时返回 409 `base_url_change_confirmation_required`（消息只含 host，不含 query/key），用户确认后带 `confirmBaseUrlChange: true` 重试；设置面板新增「测试当前输入（未保存）」、草稿提示与确认条。Provider 密钥不再写入 owner spec 文件，仅在 `_spawn_owner` 时注入子进程环境变量。
- **权限作用域 + 风险分类**：`agent_permissions.py` 对每次审批请求做确定性分类 `{toolKey, resourceKey, resourceLabel, risk, allowedScopes}`：low（只读工具）可 `once/session/project/user`；medium（Edit/Write 等）不可 `user`；high（工作区外/敏感文件 `.env`/`providers.json`/`*.pem`/`*.key`、危险 Bash 如 `rm -rf`/`sudo`/`curl|bash`/`git push --force`）仅 `once`。`POST /agent-sessions/<id>/permissions/<requestId>` 新增 `scope`（`once/session/project/user`）；后端校验 scope 必须在 `allowedScopes` 内（否则 400 `scope_not_allowed`），非法 scope 400 `bad_scope`；`allow_always` 为 allowedScopes 中作用域创建持久规则（high/越权时回退 `once` 或旧行为）。
- **持久规则与审计链**：规则存储 `<state>/agent-permissions.json`（0600、`fcntl` 文件锁 + 线程锁、原子写入），支持按 session / project(workspace) / user 匹配，去重并记录撤销；哈希链审计（`prevHash`/`hash`）记录 `requested`、`resolved`（`decision=auto_allow`/用户决策）、`rule_created`、`rule_revoked`，`GET /agent-sessions/<id>/audit?limit=&cursor=` 按 seq 倒序分页并返回 `chain/chainValid/brokenAt`；新 API：`GET /agent-sessions/permissions/rules?sessionId=&workspaceId=`、`POST /agent-sessions/permissions/rules/<ruleId>/revoke`。
- **前端权限体验**：`SessionThread` 审批卡显示中文风险徽标与资源摘要，可持久化时显示作用域下拉（本会话/本项目/全局），高风险仅允许一次并禁用「始终允许」；`MainSessionView` 头部新增「权限」「审计」入口；`PermissionPolicyModal`（按作用域分组规则、撤销、刷新/重试/空态）与 `PermissionAuditPanel`（事件筛选、风险/作用域标签、游标加载更多、链校验状态与损坏提示）由工作台 Run `run-14ca35c09b51` 的 Codex Worker 产出，主线程审查修复 `safeNextCursor` 分页判断并接入。
- **对标文档**：`docs/ORCA_PARITY_CHECKLIST.md` 12 条 Orca 用户旅程基线（v1.87）落盘，本版更新 2/3/5/6 项状态。
- **Verification (1.88.0)**: `bash scripts/check-web.sh` green (typecheck, 91 test files / 950 Vitest tests, lint, format:check, build, mock E2E + 11 real-bridge E2E suites; main-session E2E extended with readiness badges/login copy, risk + project-scoped allow, rule revoke, audit chain); `python3 -m unittest discover -s tests` 872 OK (1 skipped, 569.2s; 15 new tests); `ROUNDS=3 bash scripts/release-gate.sh` PASS 3/3 (872 tests and 45/45 browser pages each round; S8 health version=1.88.0; 588.5s / 578.9s / 584.8s python rounds); installed copy synced/restarted at 1.88.0 with read-only walkthrough (setup modal shows Claude Code ready 2.1.353 and Codex CLI needs login 0.179.0 with copyable `codex login`, draft-test hint visible, retention configured/enabled, 1440/1024/390 no overflow, 0 console errors, state hashes unchanged). Details in `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`.

## [1.87.0] - 2026-12-19

### Main session P1: session center, work & activity drawer, cursor fix, notifications

- **会话中心**（基于 `docs/research/GITHUB_BENCHMARK_SESSIONS.md` 对标 OpenHands/Cline/Roo Code/Continue/Goose）：侧栏搜索（标题/工作区/Agent）、全部/已归档切换、按工作区分组、更多菜单内联重命名（Enter 保存 / Escape 取消 / 失败保留草稿重试）、归档/取消归档、已归档只读线程与取消归档提示；`?session=<id>` 深链恢复，URL → 当前 → localStorage → 首项优先级。
- **会话元数据 API**：`agent_chat.py` 新增 `POST /agent-sessions/<id>/rename|archive|unarchive`、`GET /agent-sessions/<id>/work`，`GET /agent-sessions` 支持 `includeArchived`、`query`；会话记录增加 `archivedAt`；运行中会话归档返回 409 `session_active`；归档/改名/取消归档幂等并持久化。
- **任务与活动抽屉**：`orchestration.py` Run 新增 `mainSessionId` 绑定与只读 `session_work(session_id, limit)` 聚合（绑定 Run、Task 状态、Worker 最近工具调用、Gate 等待、Worker 完成/失败，活动 500 字截断，统一脱敏）；`MainSessionWorkPanel` 宽屏右抽屉/窄屏覆盖层展示汇总芯片、绑定 Run、活动时间线、工具详情展开、在任务板打开与新建 Run（带入 `mainSessionId`/`workspaceId`）；头部「任务与活动」按钮显示待处理/运行中/失败摘要徽标。
- **事件游标修复**：`agent_chat_host.py` / `agent_chat.py` 拆分 `nextSeq`（本轮最后事件序号）与 `latestSeq`（最新序号）；`MainSessionView` 初始加载按 `nextSeq` 逐页补齐（最多 10 页）并仅按已合并事件推进轮询游标，超过 1000 条历史不再跳过中间事件。
- **主会话通知接线**：`App.tsx` 改为 `collectAllLocalNotificationCandidates({ transcript, mainSessions, sessionEvents, maxCandidates: 5 })`，点击主会话通知跳转 `/?view=main&session=<id>`；`mainSessionActivityStore` 同步 sessions/events 供通知候选。
- **Onboarding 渐进展开**：首屏前置「工作区 / Agent / 第一句话与快捷模板」，标题/模型/推理强度/权限移入可展开「更多设置」；创建中显示「创建工作区会话 → 启动 Agent → 发送第一句话」阶段提示。
- **对标文档**：`docs/research/GITHUB_BENCHMARK_SESSIONS.md`（A）、`GITHUB_BENCHMARK_AGENTS_PERMISSIONS.md`（B）、`GITHUB_BENCHMARK_WORKFLOWS_MCP.md`（C）落盘，含固定提交链接、源码路径与实现计划。
- **Verification (1.87.0)**: `bash scripts/check-web.sh` green (typecheck, 88 test files / 913 Vitest tests, lint, format:check, build, mock E2E + 11 real-bridge E2E suites; main-session E2E extended with search/rename/work drawer/bound run/archive read-only & unarchive/390px drawer); `python3 -m unittest discover -s tests` 857 OK (1 skipped, 629.8s); `ROUNDS=3 bash scripts/release-gate.sh` PASS 3/3 (857 tests and 45/45 browser pages each round; S8 health version=1.87.0); installed copy synced/restarted at 1.87.0 with read-only walkthrough (default home main session, progressive onboarding, session search/archive controls, setup modal, timeline auto-refresh 5 events, retention configured/enabled ~15MB, 1440/1024/390 no overflow, 0 console errors, walkthrough state hashes unchanged). Details in `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`.

## [1.86.0] - 2026-12-19

### Visible UX: main session is now the default home, one-step first task, clearer changes copy

- **主会话成为默认首屏**：无论工作区是否已有 Run，打开工作台先进入「主会话」；旧运行视图保留在侧栏 Run 点击、主会话头部「任务板 / Run…」或 `?legacy=1` 参数，11 套真实 E2E 与 mock E2E 已显式走 legacy 参数保持覆盖。
- **Onboarding 一步开始**：创建主会话面板新增「第一句话（可选）」输入与 4 个快捷模板（修 Bug/加功能/补测试/调研）；点模板填入、可直接改，创建后自动发送给主 Agent（按钮变为「创建并开始」），不用创建后再输入一次；发送失败显示逐会话错误可重试。
- **改动面板文案**：仅含未跟踪文件/无文本补丁时不再显示「工作区暂无未提交改动」，改为说明「当前改动没有文本补丁（例如仅涉及未跟踪文件）；可直接填写说明提交。」
- **Worktree 只读检查不再抢 Git 可选锁**：`code_workspace.py` 的 `_git` / `_git_diff_text` 与 bridge `worktree_git_status` 统一设置 `GIT_OPTIONAL_LOCKS=0`，避免轮询 worker 详情/文件时 `git status` 刷新索引与 worker 在 worktree 内 `git commit` 争抢 `index.lock`；资源清理测试补充每次 dispatch 必须 `completed` 的断言与失败诊断信息。
- **后台 tick 与 HTTP 发送的队列投递竞态修复**：同一 Worker 续作消息被 `_orchestration_tick` 与 HTTP 发送并发投递时，HTTP 端现在等待并返回实际已投递的 followup 结果（含 task/dispatch），不再返回误导性的 409/queued（否则 coordinator CLI 重试会重复入队）；幂等重放同样返回已投递的 followup 结果。新增 `queue_delivery.py` 与 `tests/test_queue_delivery.py`（3 项），coordinator 契约测试脚本的写操作带 `--request-id`。
- **Verification (1.86.0)**: `bash scripts/check-web.sh` green (83 files / 870 Vitest + mock + 11 real-bridge E2E suites; main-session E2E covers the new quick-prompt + first-message one-step create); `python3 -m unittest discover -s tests` 852 OK (1 skipped, 620.5s); `ROUNDS=3 bash scripts/release-gate.sh` PASS 3/3 (852 tests and 45/45 browser pages each round; S8 health version=1.86.0); installed copy synced/restarted at 1.86.0 with read-only walkthrough (default home is the main session, quick-prompt prefill, setup modal, timeline auto-refresh 7 events, `GET /data/retention` configured/enabled with ~14.5MB state, 1440/1024/390 no overflow, 0 console errors, real state hashes unchanged). Details in `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`.

## [1.85.0] - 2026-12-18

### Overnight Wave 1: timeline 2.0, retention scheduler, MCP runtime/plugins backend, quality baseline

- **Timeline 2.0 (Codex A)**: `timeline.py` gained session management (`rename_session`, `delete_session`, `export_session` JSON/Markdown with redaction) and HTTP routes `PATCH/DELETE /timeline/sessions/<id>`, `GET /timeline/sessions/<id>/export`, `POST /timeline/sessions/<id>/receipt`; `bridge.py` now forwards PATCH/DELETE for `/timeline/*`. `TimelinePanel` adds auto-refresh (2s, toggle `timeline-auto-refresh`, pauses on hidden/cleanup, keeps filters/selection), session rename/delete/export UI, receipt entry for stored broker sessions; new `timelineApi.ts`; tests: `tests/test_timeline.py` 14, timeline Vitest 33.
- **Retention scheduler wired (main thread)**: new `retention_service.py` wraps `retention.apply_retention` with orchestration lock + reload on change, env policy/flags (`AO_RETENTION_ENABLED`, `AO_RETENTION_DRY_RUN`, `AO_RETENTION_INTERVAL_SEC`, `AO_RETENTION_INITIAL_DELAY_SEC`, keep/log overrides), background daemon started at bridge startup (default initial delay 300s, every 6h, enabled), browser-session API `GET /data/retention` (config/storage size/last report) and `POST /data/retention/run` (`{dryRun:true}` preview or `{confirm:true}` apply); never deletes; tests `tests/test_retention_service.py` 5.
- **MCP process lifecycle + local plugin manifest backend (Codex B)**: new `mcp_runtime.py` (`McpRuntime`: start/stop/restart/status/logs/reconcile for stdio servers, bounded redacted logs 0600, process-group stop proof, PID identity checks, loopback HTTP health probe, refuses unknown servers) and `plugins.py` (manifest `agent-office-plugin.json` validation, safe zip/directory install under `<state>/plugins/<id>/<version>`, path-traversal/symlink/size guards, list/enable/uninstall, 0600 registry, never auto-executes); `extensions.py` integration; tests `test_mcp_runtime.py` + `test_plugins.py` + updated `test_s6_extensions.py` (17). Bridge routes and ecosystem UI for these modules remain wiring work.
- **Notification coverage + quality baseline (Codex C)**: `notifications.ts` adds workflow-ask and main-session permission notification candidate collectors (`collectWorkflowAskNotificationCandidates`, `collectMainSessionNotificationCandidates`, `collectAllLocalNotificationCandidates`) with dedupe/limit/sanitization (App wiring pending); new zero-dependency scripts `web/scripts/a11y-audit.mjs` (a11y/copy/hardcoded-color scan with `--json`) and `web/scripts/perf-budget.mjs` (dist JS/CSS/gzip/lazy chunk budget report), current baseline passes budgets with 0 errors / 6 warnings.
- **Session-scoped `allow_always` (main thread)**: `allow_always` approval now auto-approves later requests for the same tool within the same owner session (`permission_resolved` with `auto: true`); resets on owner restart/resume; test added (`tests/test_agent_chat.py` 10).
- **Verification (1.85.0)**: `bash scripts/check-web.sh` green (typecheck, 83 test files / 870 Vitest tests, lint, format:check, build, mock E2E + 11 real-bridge E2E suites); `python3 -m unittest discover -s tests` 848 tests OK (1 skipped, 426.3s); `ROUNDS=3 bash scripts/release-gate.sh` PASS 3/3 (848 tests and 45/45 browser pages each round; S8 health version=1.85.0; literal secret-like test fixtures replaced before the clean gate). Installed copy synced/restarted at 1.85.0 with read-only walkthrough (main-session onboarding + setup modal, timeline auto-refresh, `GET /data/retention` configured/enabled with ~14.5MB state, 390px no overflow, state hashes unchanged). Details in `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`.

## [1.84.0] - 2026-12-18

### Main-session finish line: setup panel, checkpoints/rollback/commit, provider runtime

- **Provider/API-key setup in the workbench (P0-4)**: new `MainSessionSetupPanel` (`web/src/components/mainsession/MainSessionSetupPanel.tsx`, Codex A) reachable from onboarding「Agent 与 API Key 设置」and session header「设置」— shows Claude Code / Codex CLI readiness/version/reason with refresh, lists providers (`/providers`, Claude/OpenAI first, others optional) with masked status, lets users save+test API key/base URL/model via existing `/providers/<id>/configure` (0600 `providers.json`, keys never echoed/cleared after save) and test connection via `/providers/<id>/test`, with Chinese validation/errors and 390px layout.
- **Provider-aware main session**: `POST /agent-sessions` accepts optional `providerId` (`anthropic`→`claude`, `openai`→`codex`; rejects mismatch/unconfigured); API key/base URL injected only through child process env (`ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL` with `/v1` root normalization for Claude; `OPENAI_API_KEY`/`OPENAI_BASE_URL` for Codex), never persisted to `session.json`/events; empty model falls back to provider model; setup panel remembers the selected provider per agent in localStorage and new sessions send `providerId`.
- **Direct-edit finish line: checkpoints / rollback / commit**: owner captures a Git checkpoint before each turn (`checkpoint` event, internal snapshot hash never exposed); `GET /agent-sessions/<id>/checkpoints`, `POST /agent-sessions/<id>/rollback` (`confirm: true` required; restores tracked files to the checkpoint state, removes untracked files created after it inside the workspace, reports counts/removed), `POST /agent-sessions/<id>/commit` (message validation, refuses suspected secret files like `.env`/`providers.json`/`*.pem`/`*.key` with 400 `protected_files`, 409 `no_changes`, git identity fallback, returns hash/shortHash/subject/files). New `MainSessionChangesPanel` (`MainSessionChangesPanel.tsx`, Codex B) from header「提交 / 回滚」— diff summary/files/patch, commit form with success/error, checkpoint list, two-step rollback confirmation, refresh/retry, 390px.
- **Wiring/tests**: `MainSessionView` opens both panels; `real-bridge-main-session.mjs` now also verifies setup modal (agent detection + provider list), changes panel + real commit; `tests/test_agent_chat.py` 9 tests (checkpoints/rollback/commit/protected files/provider env/validation + bridge API); MainSessionSetupPanel 15 + setupUtils 11 + MainSessionChangesPanel 14 + changesUtils 6 tests.
- **Docs**: `docs/AGENT_SESSION_API.md` updated with checkpoint/rollback/commit/provider endpoints; `docs/MAIN_SESSION.md` boundaries updated.
- **Verification (1.84.0)**: `bash scripts/check-web.sh` green (typecheck, 82 test files / 848 Vitest tests, lint, format:check, build, mock E2E + 11 real-bridge E2E suites); `python3 -m unittest discover -s tests` 824 tests OK (1 skipped, 605.0s; coordinator contract test scripts now retry transient orchctl failures after one first-round flake); `ROUNDS=3 bash scripts/release-gate.sh` PASS 3/3 (824 tests + 45/45 browser pages each round; S8 health version=1.84.0). Installed copy synced/restarted at 1.84.0 with read-only walkthrough (main-session onboarding ready with both agents, setup modal shows Agent readiness + Provider list, zero console errors, state hashes unchanged). Details in `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`.

## [1.83.0] - 2026-12-18

### Workbench main session (P0): talk to a persistent main agent inside the workbench

- **Main-session runtime**: new `agent_chat_host.py` owner process (detached per session, holds the agent stdin/stdout, normalized event log `events.jsonl` with seq in 0600 session dirs, loopback Bearer-token control API, survives bridge restarts) and `agent_chat.py` bridge manager (`/agent-sessions*` APIs for agents detection, session create/list/get, incremental events, messages queue/immediate/interrupt, permission responses, interrupt, stop, resume, workspace diff; browser-session auth + redaction). `bridge.py` mounts the routes thinly; the `/timeline` HTTP handler was extracted to `timeline.py` to stay inside the line budget (21492 ≤ 21564).
- **Claude Code adapter (real CLI 2.1.352 verified)**: persistent duplex `-p --input-format stream-json --output-format stream-json --verbose --permission-mode <manual|acceptEdits|auto> --permission-prompt-tool stdio --append-system-prompt <AO guide> [--model] [--effort] [--resume]`; real `can_use_tool` permission requests become in-workbench approval cards (allow/allow_always/deny → control_response), echoed tool use/results are normalized, stop/resume continues the same agent session id.
- **Codex CLI adapter (real CLI 0.179.0 verified)**: per-turn `codex exec --json --sandbox workspace-write -c sandbox_workspace_write.network_access=true [resume <thread>] -` with stdin prompt; parses thread.started/item.completed/turn.completed; two-turn real smoke passed.
- **Workbench MainSessionView** (`web/src/components/mainsession/`, Codex worker + main wiring): onboarding/create session (workspace, detected agents with readiness/reason, model/effort/permission, title), session list rail with status/pending markers, streaming event thread (user/assistant Markdown, tool cards with expandable input, paired tool results, pending permission cards, turn divider, error/exited states, restore), composer (Enter/Shift+Enter, queue while running, interrupt-after-send toggle, interrupt button), stop with confirm, resume, diff panel, 390px layout. Default for fresh workspaces with no Runs; existing workspaces keep the legacy run workspace and reach main session via the primary nav「主会话」(`nav-main`) or the session header「任务板 / Run…」toggle.
- **Global product surface**: `WorkspaceNav` first entry renamed to 主会话; `App.tsx` lazy-loads MainSessionView in `.ao-main-session-slot`; all legacy runs/acceptance/timeline/workflows/ecosystem flows unchanged (mock E2E still green).
- **Tests**: `tests/test_agent_chat.py` 7 tests (fake Claude/Codex protocols, permissions allow/deny, queue/interrupt, stop/resume, file modes 0600/0700, workspace diff, real bridge routes + bridge-restart continuity); MainSessionView 18 + sessionUtils 7 Vitest; new real-bridge browser E2E `real-bridge-main-session.mjs` (fresh workspace onboarding → create → message → approval → diff → 390px → stop, zero console errors).
- **Verification (1.83.0)**: `bash scripts/check-web.sh` green (typecheck, 78 test files / 802 Vitest tests, lint, format:check, build, mock E2E + 11 real-bridge E2E suites including the new main-session browser flow); `python3 -m unittest discover -s tests` 822 tests OK (1 skipped, 597.9s; a first full run hit one transient coordinator-contract failure that passed 3/3 standalone and on rerun); `ROUNDS=3 bash scripts/release-gate.sh` PASS 3/3 (822 tests and 45/45 browser self-check pages each round; S8 health version=1.83.0). Installed copy synced and restarted at 1.83.0 with read-only walkthrough (main session onboarding shows real workspace and both Claude Code 2.1.352 / Codex CLI 0.179.0 ready, timeline/workflows/ecosystem, 1440/1024/390 no overflow, real state hashes unchanged). Details in `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`.

## [1.82.0] - 2026-12-18

### Usability round 1 (P0): primary nav, next-action center, review/accept, templates, global feedback

- **Workspace primary navigation (`WorkspaceNav`, U1)**: fixed top-level entries 运行 / 协作时间线 / 流程与自动化 / 生态中心 using `tokens.css` variables; active view reflects the open panel, switching closes the other panels and the mobile sidebar, and the header menu stays available for secondary actions.
- **Next-action center (`NextActionCenter`, U3)**: surfaces the highest-priority pending item above the workspace — open gates/attention items ("有 N 项需要你处理") first, then tasks awaiting acceptance ("有 N 个任务待验收") — with a one-click CTA into Needs You or the acceptance surface; hidden when nothing needs the user.
- **One-screen review & acceptance (`AcceptanceReview` + `AcceptanceReviewModal`, U4)**: Codex B delivered pending-item detection (review tasks / completed dispatches), diff/test summary, candidate divergence hints, busy state, expandable details, and defensive result mapping ("已验收并合入 <branch>" / "已验收，但未合入" with Chinese reason + advice for `worktree_dirty`, `merge_conflict`, `base_mismatch`, `folder_not_git`, and failure + retry). Main thread wired it to the modal launched from NextActionCenter, the `acceptTask` store action, `Inspector` Changes focus (`focusRequest` jumps to the matching worker/code run), and the `查看改动` action.
- **New-run guidance & templates (U2)**: Codex A rebuilt `NewRunModal` into three visible sections (目标 / 项目与执行 / 校验与交付) with four quick templates (修 Bug / 加功能 / 补测试 / 调研) that only fill the objective and preserve user selections; added default first-workspace selection, empty-workspace guidance, and kept every existing `data-testid`, validation and advanced route toggle.
- **Lower-friction forms & automation editing (U5)**: Codex C added the Automations edit form (`PATCH /automations/<id>`, prefilled, Chinese validation, cancel, webhook URL never re-shown), plain-language trigger/action options with `{{title}}` help, create-run default workspace, MCP transport explanations and line-numbered key/value parse errors, collapsible advanced MCP settings (fields stay visible to existing E2E), and clearer workflow copy/errors.
- **Global feedback (U6)**: `GlobalFeedback` toast stack plus store feedback for run creation, gate resolution and acceptance (success / not-merged warning / failure), auto-dismiss, manual close, accessible live regions, max 4 items, 390px full-width layout.
- **Retention module (U11)**: Codex D delivered `retention.py` (state archival under `archive/` with 0600 atomic writes and reference-integrity guards, bounded log rotation, `dry_run`, combined `apply_retention` with error isolation) and `tests/test_retention.py` (12 tests). Documented in `docs/RETENTION.md`; bridge auto-wiring is deferred because `bridge.py` is at its 21564-line budget (wiring snippet included in the doc).
- **Layout fix**: `.ao-main` switched from a fixed 4-row grid to a flex column so the two new shell rows (nav + next-action) never overlap the live band/content; caught by the mock E2E `live-activity-toggle` pointer-interception check.
- **Tests**: new/updated `WorkspaceNav.test.tsx`, `NextActionCenter.test.tsx`, `AcceptanceReviewModal.test.tsx`, `GlobalFeedback.test.tsx`, `Inspector.test.tsx` focus test, `workspaceStore.test.ts` acceptance/feedback tests, `NewRunModal.test.tsx` + `runTemplates.test.ts`, `AcceptanceReview.test.tsx` + `acceptanceUtils.test.ts`, `EcosystemPanel`/`ecosystemUtils`/`WorkflowsPanel`/`workflowUtils` tests, `tests/test_retention.py`.
- **Verification (1.82.0)**: `bash scripts/check-web.sh` green (typecheck, 76 test files / 777 Vitest tests, lint, format:check, build, mock E2E + 10 real-bridge E2E suites including the golden path on rerun after one transient composer-send timeout); `python3 -m unittest discover -s tests` 815 tests OK (1 skipped, 589.9s); the first release-gate S6 round exposed a pre-existing race in `test_orchestration_resource_auto_release_keep_open_and_dirty_guard` (same response could mix a pre-release resource ledger with a post-release dispatch row); the test now waits for both `releasedAt` and `resource.state == "released"` before asserting, matching durable released state; `ROUNDS=3 bash scripts/release-gate.sh` PASS 3/3 (815 tests and 45/45 browser self-check pages each round; S8 health version=1.82.0). Installed copy synced and restarted at 1.82.0 with read-only walkthrough (nav, timeline 16 events, workflows/ecosystem panels, new-run template, 1440/1024/390 no overflow, real state hashes unchanged). Details in `docs/ACCEPTANCE.md` / `docs/GLOBAL_CHECK.md`.

## [1.81.0] - 2026-12-17

### Ecosystem center, timeline visual redesign and static gates

- **Ecosystem Center panel (`web/src/components/ecosystem/`)**: React panel opened from Header "更多操作 → 生态中心…" and the command palette, built on the existing S6-2/S6-3/S6-5 APIs. Automations tab: list/status, create (interval/webhook → `start_workflow` or `create_run` with `{{field}}` template), enable/disable, run-now, one-time webhook URL rotation with copy, two-step delete and recent run audit; Extensions tab: built-in skill install, installed skills/plugins inventory, MCP server registry create (HTTP/stdio, global/workspace, masked headers/env), toggle and delete; Agent Catalog tab: availability/reason, adapter (structured stream/resume/terminal fallback) and capability summary. Uses the same aurora/dot-grid/orbit token-only visual language; ≤860px single-column.
- **Collaboration timeline visual redesign ("Mission Replay")**: after a five-project GitHub cross-compare (`docs/TIMELINE_REDESIGN.md`: AgentPrism, React Flow, Langfuse, react-chrono, vis-timeline) rebuilt the timeline surface with source/participant rail, time ribbon, glowing alternating cards, animated edge flow with duration pills, event inspector and raw-chat drawer, search + participant focus. See `docs/TIMELINE.md`.
- **S7-1 static gates**: `scripts/check-lines.sh` enforces legacy line budgets (`bridge.py` ≤ 21564, `work.html` ≤ 14009) and runs inside `scripts/check.sh`; `pnpm format:check` is now part of `scripts/check-web.sh`.
- **Tests/docs**: `EcosystemPanel.test.tsx` (6), `ecosystemUtils.test.ts` (3), `EcosystemHeaderEntry.test.tsx` (2), `web/tests/e2e/real-bridge-ecosystem.mjs` added to `scripts/check-web.sh`; `docs/ECOSYSTEM.md`; timeline tests updated (10 panel / 6 utils / 2 header). Known limits: automation edit form, webhook/PR triggers, MCP process lifecycle and plugin marketplace install are still future work.

### Collaboration timeline in the workspace

- **Timeline backend (`timeline.py`)**: ported the standalone multi-agent timeline suite to the Python standard library — Claude Code / Codex JSONL adapters, `outbound/delivered/reply/failed/inbound` receipt state machine with durations and edges, per-session `0600` atomic `timeline.json` store (50 sessions / 2000 nodes / 4000 edges bounds, corrupt-file backup), and a read-only `adapt_run_timeline()` adapter that turns an orchestration run snapshot (objective, coordinator/user messages, dispatches, gates, child dispatches) into timeline nodes/edges. Browser-session routes: `GET /timeline/sessions`, `GET /timeline/sessions/<id>/timeline`, `GET /timeline/sessions/<id>/events?since=ms`, `GET /timeline/runs/<runId>`, `POST /timeline/sessions/import`, `POST /timeline/broker/<event>`; ingress/response redaction and browser-session auth replace the original unauthenticated `CORS *` Node server.
- **Timeline panel (`web/src/components/timeline/`)**: React "Mission Replay" modal opened from Header "更多操作 → 协作时间线…" and the command palette, redesigned after a five-project GitHub cross-compare (`docs/TIMELINE_REDESIGN.md`: AgentPrism, React Flow, Langfuse, react-chrono, vis-timeline). Aurora + dot-grid surface, orbit mark, stat tiles, source/participant rail, glass time ribbon with clickable agent-coloured dots, glowing central spine with alternating tinted cards, animated edge flow with duration pills, event inspector and raw-chat drawer, filter + search + participant focus, JSONL import (1MB cap) and refresh. Uses `tokens.css` variables only and React text rendering (no `innerHTML`).
- **Tests/docs**: `tests/test_timeline.py` (10), `TimelinePanel.test.tsx` (10), `timelineUtils.test.ts` (6), `TimelineHeaderEntry.test.tsx` (2), `web/tests/e2e/real-bridge-timeline.mjs` added to `scripts/check-web.sh`; `docs/TIMELINE.md`, `docs/TIMELINE_REDESIGN.md`. Known limits: JSONL adapters only Claude/Codex, broker API has no UI form, no automatic polling, no session delete/rename UI.

- **Verification (1.81.0)**: `python3 -m unittest discover -s tests` 803 tests OK (1 skipped, 433.7s); `bash scripts/check-web.sh` green (typecheck, 69 test files / 728 Vitest tests, lint, format:check, build, mock E2E + 10 real-bridge E2E suites including collaboration timeline and ecosystem center); `ROUNDS=3 bash scripts/release-gate.sh` PASS 3/3 (803 tests and 45/45 browser self-check pages in every round; a flaky PR-watch temp-cleanup race was hardened before the clean rerun). Installed copy synced and restarted at 1.81.0 with read-only walkthrough.

## [1.80.0] - 2026-12-17

### S2–S5 closeout: API contracts, multi-repo/resource policy, workflow branching/offline queue, remote placement and migration

- **API contracts and idempotency (S2-3)**: new `api_contracts.py` defines `contractVersion=1`/`schemaVersion=1`, unified error shape, key-route validation/normalization, versioned SSE/transcript/event helpers, and a thread-safe bounded LRU replay cache persisted to `0600` `api-idempotency.json`. `bridge.py` wires `GET /api/contract` & `/orchestration/contract`, `X-Agent-Office-Request-Id`/`X-Orchestration-Request-Id`/`Idempotency-Key`/body `requestId` extraction, 2xx success caching with replay of the first status/body, 409 payload conflicts, in-flight serialization, coordinator cache fingerprinting and `schemaVersion`/`contractVersion` additive fields. Terminal host compatibility tests confirm `/code/runs/<id>/terminal*` and the React Workbench share the hosted path; docs in `docs/API_CONTRACTS.md`. Minimal sync of 6 legacy assertions for strict replay/versioned SSE.
- **Multi-repo folder diff, resource ledger and cleanup policy (S3-1/S3-2)**: multi-repo Task Folder now exposes per-member/combined folder diff fields and folder commit behaviour; worktree resource ledger records branches/reclaim state and a confirmed cleanup API enforces unmerged-commit protection (`confirm:true`). `orca.yaml` parses/validates and exposes `runCommand` and save policy (`manual|on_accept|never`) without executing or auto-committing. Tests `tests/test_multi_repo_folder_diff.py`, `tests/test_resource_cleanup_policy.py`; docs updated.
- **Workflow branching/PR trigger and offline queue/notifications (S4-3/S4-4)**: `workflows.py` adds `when` conditions, parallel steps (agent/code), PR Watch event triggering via authenticated internal callback, workflow edit/token routes and UI; frontend adds per-run offline message queue with explicit enqueue/send/cancel and stable `requestId`, plus opt-in local notifications for open Gates/waiting Workers with permission retry and dedup. Tests `tests/test_workflow_branching.py`, `tests/test_workflow_pr_trigger.py`, `web/src/utils/offlineQueue.test.ts`, `web/src/utils/notifications.test.ts`.
- **Remote placement and machine migration (S5-1/S5-2)**: `remote_hosts.py` hardens pairing expiry checks, SSH alias/command credential rejection, timeouts, redirect refusal and redaction; Run/Task/Dispatch host placement is validated, persisted and inherited, with NewRun host selector/error mapping/retry. New `machine_migration.py` + `orchctl migrate export/import` export whitelisted redacted state with Git bundle/patches/untracked files and preflight import validation (conflicts/dirty state refused, idempotent replay, imported runs paused and active dispatches superseded). Tests `tests/test_remote_placement.py`, `tests/test_migration.py`; docs `docs/MIGRATION.md` + pairing/orchestration updates. S5-3 mobile E2EE/push/offline approval is not implemented.

### S6 ecosystem groundwork: automations, extension catalog and agent capability catalog

- **Automations / webhooks (S6-2)**: `automations.py` binds interval or per-automation webhook triggers to safe actions (`start_workflow`, board `create_run` with `{{field}}` objective templates), persists `0600` state, supports `Idempotency-Key` webhook replay, token rotation, enable/disable and a bounded 200-entry audit log; browser-session CRUD API `/automations*` plus public `/automations/webhook/<token>` with 64KB body cap and redacted logs.
- **Extension catalog and MCP registry (S6-3)**: `extensions.py` ships three versioned built-in skill guides (installable to `state/skills`), read-only inventory of `~/.claude/skills`, project skills and installed plugins metadata, and a `0600` MCP server registry with global/workspace override resolution and masked header/env secrets (`***` preserves on update). Browser-session API `/extensions/*`.
- **Agent capability catalog (S6-5)**: `local_agents.catalog()` + `GET /system/agent-catalog` expose installed/missing agents, model/effort/permission capabilities, structured resume support vs terminal fallback metadata and failure reasons.
- **Tests/docs**: `tests/test_s6_automations.py`, `tests/test_s6_extensions.py`, `docs/AUTOMATIONS.md`, `docs/EXTENSIONS.md`. S6-4 (embedded browser / Design Mode / snapshots / desktop automation), plugin marketplace install, MCP process lifecycle and UI panels remain future work.

- **Verification (1.80.0)**: `python3 -m unittest discover -s tests` 793 tests OK (588.4s); `bash scripts/check-web.sh` green (typecheck, 63 test files / 699 Vitest tests, lint, build, mock E2E + 8 real-bridge E2E suites); `ROUNDS=3 bash scripts/release-gate.sh` PASS 3/3 (793 tests and 45/45 browser self-check pages in every round); installed copy synced and restarted at 1.80.0 with read-only real-state walkthrough (no console errors, no horizontal overflow, state hashes unchanged). Boundaries are listed in `docs/ACCEPTANCE.md` and `docs/GLOBAL_CHECK.md`.

## [1.79.0] - 2026-12-17

### Four-package parallel delivery: Durable Workflows, Workbench editor/terminal, PR rollup/webhooks and GitHub Issues

- **Durable Workflows MVP (S4-4)**: new standard-library `workflows.py` persists workflow definitions, runs and asks to an atomic `0600` `workflows.json` (corrupt-file backup, thread lock). Steps support `agent` (local agent command template with prompt via env), `code` (explicit argv, bounded cwd, timeout/output cap) and `ask` (options, required reason); runs support idempotency keys, per-step checkpoints, restart recovery, cancel, timeouts, retries, global/per-workflow concurrency pools, interval scheduling and per-definition Webhook tokens with payload variables. Browser-session-authenticated `/workflows*` API plus a lazy React `WorkflowsPanel` (definitions, runs, start/cancel, pending asks with option/custom answer, 390px) wired into Header More menu and Quick Open; see `docs/WORKFLOWS.md`. Tests: `tests/test_workflows.py` 11 cases + 3 frontend test files.
- **Workbench editor and terminal inside the React workspace + PTY in session_host (S1-3/S2-1)**: interactive PTY sessions are now owned by a `terminal.py` `_pty_host` launched/registered through `session_host.py` with start/input/resize/read/stop/attach/list, warm reattach across bridge or host restarts, a 400 KB bounded scrollback, identity-checked `stopProof` (502 `stop_unconfirmed` when unverifiable) and explicit bad-session errors; terminals start only in the persisted code-run worktree and ignore caller `cwd`. File save reuses `write_run_file` with path-traversal/symlink/binary/1 MiB guards. New lazy `WorkbenchModal` (`web/src/components/code/`) offers a file tree, editor with draft retention/retry/⌘S save, and a dependency-free ANSI terminal panel (input, Ctrl+C, resize, stop, reconnect), opened from Header More menu, Inspector and Quick Open; old `/workbench.html` stays untouched. See `docs/WORKBENCH_IN_WORKSPACE.md` and updated `docs/SESSION_HOST.md`. Tests: `tests/test_workbench_session_host.py` 7 real-process cases plus session_host/terminal regressions and 13+ frontend tests.
- **Multi-repo PR rollup and PR watch webhook/recheck policy (S3-1/S4-2)**: `GET/POST /multi-repo/task-folders/<id>/pr-rollup` reports per-repo branch/dirty/ahead/commits/remote/change stats and creates per-repo PRs via `gh` only with explicit `confirm: true`, no shell, minimal env, timeout and redaction; records are `0600` atomic and idempotent per `(taskFolderId, member, branch, head)`; never auto-pushes or merges. PR watch adds token/HMAC-SHA256 webhook ingestion (`/pr-watches/webhook[/<watchId>]`, `X-Hub-Signature-256`, ping, body-size limits, per-watch `0600` secret or env/file secret) mapping pull_request/check_run/check_suite/issue_comment/review/status/workflow_run events into existing fingerprint/queue/wake handling without storing bodies or logs, plus configurable `recheckPolicy` (immediate failure recheck, periodic forced recheck, recovery reset, exponential backoff). `MultiRepoModal` and `PrWatchPanel` expose rollup and webhook/policy status; see updated `docs/MULTI_REPO.md` and `docs/PR_WATCH.md`. Tests: `tests/test_multi_repo_pr_rollup.py`, `tests/test_pr_watch_webhook.py` and extended UI tests.
- **GitHub Issues → Run integration (S6-1)**: new `github_issues.py` reads the token only from `0600` `github.json` or `GITHUB_TOKEN`/`GH_TOKEN`, enforces an HTTPS host allowlist, timeouts, response-size caps and redaction, lists/searches issues with pagination hints, sanitizes untrusted issue text and creates board-mode Orchestration Runs with idempotent issue↔run links; `POST /integrations/github/issues/<number>/run` validates inputs and uses server-side worker presets only. Lazy `IssuesPanel` is wired into Header More menu and Quick Open; see `docs/GITHUB_ISSUES.md`. Tests: `tests/test_github_issues.py` 14 offline fake-HTTP cases plus UI tests; no real GitHub credentials were exercised.
- **Workbench mainline and live activity polish**: stale `?run=` links now auto-fall back to the first active run (polling/404 recovery, URL rewrite, SSE waits for list confirmation); manually dispatched board runs show 运行中 while workers execute and 待验收 when idle with review tasks; initial transcript fetch runs in parallel with slow metadata probes (~0.6s first activity); transcript write `BrokenPipeError` noise is suppressed; task activity now surfaces real worker tool commands/prose progress, message-derived worker start/end timestamps and durations, completion summaries, a separate 待验收 count/segment in task progress, snippets in the activity panel and a richer latest-activity ticker.
- **Verification**: `scripts/check-web.sh` passes with 61 frontend test files / 674 Vitest tests, mock E2E and eight real-bridge browser E2E suites; `python3 -m unittest discover -s tests` passes **743 tests (1 environment skip)**; `release-gate.sh` **PASS 3/3** (743 Python tests per round, 45/45 browser pages per round, `/health` `version=1.79.0`); deployment to `AgentOffice.app` 1.79.0 and a read-only real-browser walkthrough (activity feed with 16 real events, new Workflows/Issues/Workbench/Health modals, six widths without overflow, zero errors, unchanged state hashes) recorded in `docs/GLOBAL_CHECK.md`.
- **Parallel delivery during self-hosting**: the four packages were dispatched as four Codex CLI workers inside a board-mode Run in the local Agent Office workbench (`run-db5da506e003`), each in its own worktree from `dev`; main thread archived the stale long-running run, de-duplicated three historical message IDs, reviewed/merged all four packages (resolving shared `bridge.py`/frontend conflicts), and verified the combined tree. Known boundaries: workflows MVP has no conditional branches/fan-out/loops/PR trigger; multi-repo rollup covers local direct-child members only; PR watch still relies on polling plus webhook ingress without comment-body/log parsing; GitHub Issues integration was tested offline with fake HTTP only; workbench terminal uses a lightweight dependency-free renderer rather than xterm.

## [1.78.0] - 2026-12-17

### Live workspace status band: real-time sync, session timer, task progress and activity feed

- **Orca-style live status band**: new persistent band below the workspace header shows (1) live connection state — 实时同步 while the SSE stream is connected, 正在连接 / 重连中 · 轮询兜底 on reconnects, 轮询同步 when SSE is off, and 连接异常 · 轮询中 when the bridge reports an error — plus relative last-updated time; (2) a 1s ticking session timer anchored only to real backend timestamps: 本轮计时 from `coordinatorSessionStartedAt` while the coordinator is working/waking, otherwise 会话计时 from the run `createdAt`, frozen at `updatedAt` for terminal runs; (3) a segmented 任务进度 bar with done/failed/active counts, percent and ARIA progressbar semantics computed from real task statuses; (4) current work with active Worker/coordinator and elapsed time, open-gate count, or honest 待命 state; (5) a latest-activity ticker and a 任务动态 toggle that expands a chronological feed of real task/worker/gate events (in-progress items pinned with live elapsed, history sorted newest-first with relative/absolute times and durations, capped at 60 while reporting the total). No fabricated timers or events; question bodies and raw logs are not copied into the feed.
- **SSE connection status**: `RunUpdateStream` now accepts an optional `onStatus` observer and reports `connecting` → `live` on valid `ready`/`update` events → `reconnecting` on transport/HTTP failures → `stopped`; normal bounded stream rotation keeps the live state. Observer errors are swallowed and polling fallback is unchanged. App wires the status into the band.
- **Tests and E2E**: 15 pure-logic tests (`liveWorkspace.test.ts`), 6 component tests (`LiveWorkspaceBand.test.tsx`, fake-timer ticking, terminal freeze, coordinator session timer, progress ARIA, live/history feed, open-gate state, no-run empty state), 2 SSE status tests; mock E2E and real-bridge newfeatures E2E assert the band, live sync label, ticking timer, progressbar, activity panel and zero overflow. Full `check-web.sh` passes with 52 test files / 611 Vitest tests and 9 browser suites.
- **Gate stability under load**: local-agent version probe timeout in `health_check.py` raised from 2.5s to 8s (matching `local_agents._version`) with failure diagnostics kept in the test; `tests/test_remote_hosts.py` temporary-directory cleanup now retries briefly and sets coordinator session-host idle exit to 1s so a lingering daemon cannot race `rmtree`. The final 3/3 gate ran with the lighter `chrome-headless-shell` binary after full Chromium pages timed out intermittently under unrelated system CPU load; individual reruns of each timed-out page passed.
- **Verification**: `release-gate.sh` **PASS 3/3** (704 Python tests and 45/45 browser self-check pages per round), local deployment to `AgentOffice.app` 1.78.0 and read-only real-data browser verification (live band: 实时同步, ticking 会话计时, 70% / 完成 16/23 · 失败 7, activity panel 40 real events, six widths without overflow, zero errors, unchanged state hashes) recorded in `docs/GLOBAL_CHECK.md`.
- **Known boundaries**: the band is derived from the existing authenticated transcript/run fields and the client clock; worker/coordinator durations are elapsed wall-clock time since recorded start timestamps, not model billing time or token usage. Activity history covers tasks, workers/dispatches and gates (not every message or raw log line); stream/connection state reflects the browser SSE connection to the local bridge only.


## [1.77.1] - 2026-12-17

### Accurate network-probe summary for data-source validation

- **Fix**: `scripts/verify-data.py --check-network` (and the `/data/health` sources section) previously reported the reachable count as the unreachable count when any provider endpoint refused or timed out — for example “1/3 个端点 TCP 不可达” when 1 of 3 endpoints was reachable and 2 were not. The warning summary now reads “X/Y 个端点 TCP 可达，Z 个不可达” with the correct counts; the all-reachable wording is unchanged. Endpoint probing still only performs a ≤3s TCP connection and never sends keys or HTTP requests.
- **Test**: new `test_network_check_summary_reports_reachable_and_unreachable_counts` covers mixed reachable/unreachable and all-reachable summaries; health-check tests 33/33 pass.
- **Test fixture stability**: `tests/test_transcript_cache.py` now mirrors the runner DB row's `started_at`/`ended_at` on DB-backed code-run fixtures. Previously the DB row and the outer fixture each sampled the current second, so a second-boundary crossing let the first transcript read reconcile and save workspace state, changing the source fingerprint and legitimately skipping that cache fill — making `test_cache_hit_and_source_invalidations` flaky (`miss` instead of `hit`) under the full suite. Product cache behavior is unchanged (a state drift during a read still rebuilds and does not cache stale content). Deterministic boundary-crossing reproduction passes 3/3 after the fix.
- **Verification**: patch release re-verified with the full 08:00 checks — `scripts/check-web.sh` (50 files / 588 Vitest tests + 9 browser suites), `release-gate.sh` **PASS 3/3** (704 Python tests per round, 45/45 self-check pages per round), read-only data/data-source validation, and installed-app read-only browser walkthrough; evidence recorded in `docs/GLOBAL_CHECK.md` / `docs/OVERNIGHT_20261216_REPORT.md`.

## [1.77.0] - 2026-12-16

### PR watch: poll PR checks/conflicts/comments and wake the coordinator

- **PR watch backend (S4-2b)**: new stdlib `pr_watch.py` + browser-session-authenticated `/pr-watches` API (create/list/get/toggle/delete/check; `pr-watches.json` atomic `0600` with per-watch locking; PR URLs restricted to https `…/pull/<number>` without userinfo/query/fragment; `codeRunId` ownership/prUrl validation; duplicate `(runId, prUrl)` creation returns the existing watch). Polling runs `gh pr view <url> --json …` without a shell under a 30s timeout with a minimal environment and redacted, truncated errors; it parses CheckRun/StatusContext rollups into passing/failing/pending/skipped counts and failing-check names, plus state/mergeable/mergeStateStatus/reviewDecision/comment+review counts (never comment bodies or check logs).
- **Actionable notifications with de-duplication**: failing checks, merge conflicts (`CONFLICTING`/`DIRTY`), `CHANGES_REQUESTED`, and increases in comment count are converted into a bounded fingerprint. Unchanged fingerprints do not re-notify; a return to healthy clears the fingerprint so a recurrence triggers again; transition states are handled explicitly. When actionable, the watcher queues one high-priority coordinator message with request-id idempotency (`prwatch:<watchId>:<hash>`) and wakes the coordinator; paused watches, paused/removed/non-coordinator runs are recorded with explicit reasons without notifying, and can trigger after re-enabling. Background autopoll starts at bridge startup (`AO_PR_WATCH_AUTOPOLL=0/false/off` disables; `AO_PR_WATCH_INTERVAL` 1–3600s, default 120s) and stops cleanly on shutdown. It never auto-pushes or merges PRs. See `docs/PR_WATCH.md`.
- **Review-pane PR watch UI**: once a PR link exists, `PrWatchPanel` inside `CodeRunActions`/ChangesPane can start watching, show watch state (enabled/paused, PR state, conflict/changes-requested summary, check counts, failing check names, comments/reviews counts, last poll/action, redacted errors), check now, refresh local watch state, pause/resume, and stop watching after a two-step confirmation; Chinese error mappings for backend codes with server diagnostics; text-only rendering; 390px layout with ≥40px buttons. 32 dedicated panel tests plus extended CodeRunActions/ChangesPane tests; mock E2E covers start/check/pause/delete failure-retry and mobile states.
- **Real E2E extension**: `real-bridge-review.mjs` now also drives the real PR watch flow with a controllable fake `gh` (`pr view` healthy/failing/error fixtures): start watching against the real bridge, failing-check display and privacy redaction (comment body and planted secret never leak), error clearing on recovery, local refresh without extra `gh` calls, pause/resume, two-step delete, and 390px checks; run twice consecutively successfully.
- **Verification**: frontend `pnpm test` 50 files / 588 tests; `scripts/check-web.sh` passes with mock + eight real-bridge browser E2E suites; backend suite adds 15 PR-watch tests on top of 688 (703 total expected in the gate); README/README.en updated with PR watch capability and boundaries; S1–S9 release gate 3/3 and local deployment/verification evidence recorded in `docs/GLOBAL_CHECK.md` / `docs/OVERNIGHT_20261216_REPORT.md`.
- **Known boundaries**: PR watch works only with GitHub/Enterprise GitHub PRs reachable by the locally installed and logged-in `gh` CLI; polling only (no webhooks, no comment/log semantic parsing); it reminds the coordinator rather than editing code, and never auto-pushes, auto-merges or rolls up PRs; the 30s production timeout shares the same termination path verified with short-timeout tests rather than an actual 30s wait; multi-repo PR rollup, durable workflows, PTY hosting in the session daemon and third-party integrations remain future work.


## [1.76.0] - 2026-12-16

### Evening polish wave: multi-repo Task Folders, actionable Needs You inbox, accessibility and real-time UX

- **Multi-repo projects and Task Folders (S3-1a MVP)**: new `multi_repo.py` + authenticated `/multi-repo/*` API store multi-repo projects (`multi-repos.json`, atomic 0600 writes) built from a parent directory scan of direct Git repositories and non-Git member folders. Creating a Task Folder creates per-repo worktrees on the same branch under a shared `0700` root, symlinks non-Git members, pre-checks `branch_in_use`/`branch_exists`/`base_branch_missing` with clean rollback on failure, resolves base commits, and registers the root as an existing folder-mode Code Workspace so runs can start there immediately. New inspect (clean/dirty/ahead/diffStat per member, read-only), batch commit (`confirm: true` required, git identity preflight before any commit, per-member results, honest partial-failure reporting) and safe release (`confirm: true`, never discards dirty changes even with `force`, protects unmerged commits unless `force: true`, removes worktrees/symlinks, keeps branches and user-added root files). React Header “多仓 Task Folder…” modal (scan/select/create project, create Task Folder with workspace receipt, member inspection, commit/release confirmations with Chinese error mappings, delete-project guard) and command-palette entry. See `docs/MULTI_REPO.md`.
- **Actionable Needs You inbox**: failed Workers can be retried from the inbox (`POST /orchestration/dispatches/<id>/retry` via new store `retryDispatch`), and waiting, local, active Workers can be stopped with an inline two-step confirmation (`stopDispatch` verifies `stopProof.confirmed === true` and `status === stopped` before success, never claiming an unverified stop). Per-dispatch busy/confirm/error state, duplicate-submit protection, in-flight promise sharing/rejection in the store, Gate-not-auto-resolved warning, and real-bridge E2E coverage for real failed-worker retry and real waiting-worker stop proof.
- **SSE live updates for the workspace**: `GET /orchestration/runs/<id>/stream` (browser-session auth, CORS, `ready`/`update`/`end` events with runId/seq/timestamp only, heartbeat comments, bounded duration, disconnect-safe, read-only) and fetch-based `RunUpdateStream` client with incremental SSE parser, capped backoff reconnect, visibility pause and cleanup wired to the polling scheduler as a fallback. Real-browser E2E confirms stream 200 and near-instant refresh (typically 30–120 ms vs 4 s idle polling). See `docs/EVENT_STREAM.md`.
- **Accessibility and responsive polish**: “跳到主要内容” skip link on first Tab with tokenized focus style and `main#ao-main-content`; global `prefers-reduced-motion` reduction; `aria-current` on the selected run; command-palette input raised to 40px on mobile; 13-width responsive audit (350–1440) fixed intermediate-width header crowding (1024px title width restored from 0 to ~240px, 821px action overflow removed) with mock E2E multi-width assertions.
- **Verification**: 49 frontend test files / 547 Vitest tests, mock E2E, real-bridge E2E suites now include an eighth real-bridge script `real-bridge-multirepo.mjs` (scan/project/Task Folder/commit/release guards/390px, 2/2 consecutive passes; 9 browser suites including mock) alongside newfeatures (Needs You retry/stop, SSE stream + latency, system health) and the existing seven; backend tests include run stream (12), multi-repo (9), data health depth (11), group liveness (7); S1–S9 release gate 3/3 and local deployment recorded in `docs/GLOBAL_CHECK.md` / `docs/OVERNIGHT_20261216_REPORT.md`.
- **Known boundaries**: multi-repo Task Folders are local parent-directory direct children only (no recursion/submodules/remote cloning/PR rollup/auto-merge); folder-mode runs do not produce single-repo Code Workspace diff/commit/merge; released branches are kept so reusing the same branch name is rejected until handled; SSE notifies state changes only (clients still fetch transcript) and the 25s `end`/reconnect path is covered by backend/unit tests rather than waiting in browser E2E; Needs You stop is conservative to local active top-level waiting workers; full WCAG/screen-reader/Windows verification remains future work; durable workflows, PR babysitting, PTY in session host and third-party integrations remain planned.


## [1.75.0] - 2026-12-16

### Overnight polish wave: Goals, checkpoints, Codex resume, review closure, data health and real E2E coverage

- **Run Goals completion criteria (S4-5)**: runs accept an optional `goal` (`criteria`, optional `verifyCommand`, `maxIterations` 1–20 default 5, `iterations`, `status` active/met/max_reached/paused/cleared, bounded `lastCheck`/`history`). After a coordinator turn the goal is evaluated by running `verifyCommand` in the coordinator worktree (`/bin/sh -c`, timeout 120s via `AO_GOAL_VERIFY_TIMEOUT` 1–600s, process-group kill, redacted and truncated evidence) or by an exclusive `GOAL_MET` line when no command is set. Unmet goals queue at most one auto-continuation message (criteria + evidence summary) until `maxIterations`, then finish as `max_reached`; pause cancels/rolls back undelivered continuations, resume queues one when applicable, clear keeps audit history. `/goal`, `/goal/pause`, `DELETE /goal` APIs, recovery across bridge restart, and the Inspector “目标” tab (form/validation, status, iteration counter, last check/history, edit, pause/resume, clear confirmation). See `docs/RUN_GOALS.md`.
- **Run checkpoints and safe restore (S3-3)**: new `checkpoints.py` snapshots a run worktree (tracked changes, deletions, untracked non-ignored files) into private `refs/agent-office/checkpoints/<runId>/<cpId>` commits using a temporary index without touching the real index, worktree, `HEAD` or branch. Restore keeps branch/`HEAD`, first saves a `safety` checkpoint (“恢复前自动保存”) whenever current state differs, cleans post-snapshot untracked files with no-follow protections, refuses active runs (`run_busy`), shared worktrees (`worktree_shared`), missing refs, ignored-file conflicts and path traversal, and records bounded audit entries; up to 30 checkpoints per run. `GET/POST/DELETE /orchestration/runs/<id>/checkpoints` and `/restore`, CLI semantics documented in `docs/CHECKPOINTS.md`, and the Inspector “检查点” tab with create/restore/delete confirmations and safety receipts.
- **Codex coordinator persistent resume + JSONL display (S2-2b)**: `agent_sessions.py` now enables Codex resume: extracts `thread_id` from `thread.started`, validates ids, rewrites `codex exec` commands into safe `codex exec ... resume ... -- <id> <prompt>` forms preserving model/effort/sandbox/JSON flags, treats `no rollout found` as invalid-session and retries once fresh, keeps sessions across ordinary failures/interrupts and warm reattach; verified with fake CLI tests and a minimal real Codex CLI first-turn + resume smoke. `log_events.py` parses Codex JSONL for coordinator/worker display (`agent_message` final text, command/file/tool events, bounded size) instead of showing raw JSON lines. Claude behavior unchanged. See `docs/AGENT_SESSIONS.md`.
- **Review closure in React workspace (S4-2a)**: Changes pane now shows code-run stages with “审核通过并提交” (confirm dialog; calls existing `/code/runs/<id>/commit`, displays mergeCommit, refreshes diff/commits), “Push…” via the existing PushConfirm (`onPushed` refresh), and “创建 PR…” dialog (title/body/base/draft, client validation, calls `/pr`, success receipt with safe http(s) PR link persisted after reload, Chinese mappings for `not_stopped`, `worktree_not_frozen`, `base_mismatch`, `worktree_modified`, `folder_not_git`, `not_committed`, `not_pushed`, `gh_missing`, `pr_failed`). Covered by new real-bridge E2E with a fake `gh` (failure → retry → success) and 390px checks.
- **Needs You inbox and Quick Open command palette (S4-1/S1-2 polish)**: Header “待处理” button with count badge opens the Needs You inbox listing unresolved gates (option buttons, free-text answer, reject with confirmation for push gates — same resolution conventions as GateCard), waiting workers and failed dispatches, with busy/duplicate-submit protection and pure `collectAttention` helpers. `Ctrl/⌘+K` or the “快速打开” button opens a grouped, searchable command palette (runs + actions; arrow/Home/End/Enter/Escape navigation; focus trap; 50-item cap) wired to switch runs, open review/mailbox/hosts/Needs You/health, refresh, open Workbench/classic.
- **Run archiving/removal UX (S4-1)**: Header overflow menu now available on desktop and mobile with “移除当前运行…” and a confirmation dialog; active runs (coordinator working/waking or active dispatches) are blocked with a warning; removal calls `DELETE /orchestration/runs/<id>`, switches to the next remaining run (or clears selection/binding), keeps 404 idempotent, clears persisted current binding, and surfaces failures without losing state. Covered by real-bridge writes E2E.
- **Composer offline drafts and reconnect (S4-3 partial)**: per-run drafts (text/target/mode/priority) persist in localStorage (`agent-office.composer-drafts.v1`, ≤50 runs, ≤20k chars, corrupt/quota-safe) with 350ms debounce, immediate save on failure, flush on unmount, clear on success/empty, and restore on run switch with prefill precedence. Offline state blocks sending with an inline status banner while keeping drafts editable; reconnect shows a notice and never auto-sends.
- **System health validation (data + data sources)**: read-only stdlib `health_check.py` + `scripts/verify-data.py` CLI validate orchestration state (IDs, references, statuses, timestamps, coordinator bindings, handoffs incl. the `coordinator-thread` sentinel), code-workspace state/process liveness/orphan/worktree references, secret-leak scans without printing secrets, provider permissions/structure (empty `baseUrl` allowed; placeholder keys counted, warned only when no usable key), local agent detection, git workspaces/remotes (sanitized), optional TCP-only network checks and bridge health. Authenticated `GET /data/health` returns a strict allow-listed, path/secret-redacted report (401 without browser session, `{ok:true, report}`, `network=1` opt-in), and the Header “更多操作 → 系统健康…” panel shows overall status, per-section counts, checks with plain-text summaries and optional sanitized details, refresh/error/empty states and 390px layout. Docs in `docs/DATA_VALIDATION.md`.
- **Markdown and UI polish**: safe Markdown now renders GFM tables (alignment, escaped pipes, column normalization, horizontally scrollable wrapper) and http(s)-only images (`loading="lazy"`, `referrerPolicy="no-referrer"`, alt/title; other protocols fall back to text) without `dangerouslySetInnerHTML`; centralized status mappings localize backend codes such as `superseded` (raw code preserved in `data-status`/title); the flaky remote-device refresh wait in writes E2E was replaced with deterministic UI terminal-state waiting while keeping all write/persistence assertions.
- **SSE run event stream (latency)**: optional `GET /orchestration/runs/<runId>/stream` (browser-session auth, CORS, bounded 25s by default via `AO_RUN_STREAM_SECONDS`, heartbeat comments, `ready`/`update`/`end` events with only runId/seq/timestamp payloads, read-only, redacted and disconnect-safe) plus a fetch-based `RunUpdateStream` client (`web/src/utils/eventStream.ts`, incremental SSE parser, 1s→10s capped backoff reconnect, stop/abort cleanup, hidden-tab pause) wired into the workspace refresh scheduler. Polling fallback remains; `docs/EVENT_STREAM.md` documents the contract. Real endpoint tests cover auth/404, change updates, heartbeat/end, disconnect and secret-free payloads; mock E2E asserts the browser requests the stream route.
- **Deeper read-only data health**: `health_check.py` additionally validates `agent-office.db` SQLite integrity (`quick_check`, table/row counts via a bounded temporary copy of the DB plus WAL/SHM sidecars — never opening state files for write), `bridge-state.json`/`remote-hosts.json` parse & top-level shape, backup inventory counts/latest timestamp (no filenames), and evidence file presence/JSON parse; all new details pass the strict `browser_report` allow-list. 11 new depth tests assert unchanged file list/size/mtime/SHA-256 before/after and redaction of planted secrets/paths.
- **Stop-proof robustness**: fixed a macOS process-group liveness edge where `killpg(pgid, 0)` returns `EPERM` for a group containing only unreaped zombies; `code_workspace.group_liveness` now verifies the expected start identity and treats an unreadable/unpermitted group as exited instead of a live unreadable worker group, removing a flaky 502 `stop_unknown` under load (7 new regression tests incl. a real zombie-group case).
- **Verification**: frontend `pnpm test` (46 files / 498 tests), mock E2E, and eight real-bridge browser E2E suites (basic, writes incl. run archive, controls, golden, routing, new features incl. Goals/Checkpoints/Needs You/Quick Open/system health, review commit-push-PR); backend full Python suite (679 tests incl. goal/checkpoint/data-health/data-depth/run-stream/group-liveness/Codex tests, 1 environment skip); release gate S1–S9 3/3 and local deployment/verification evidence recorded in `docs/GLOBAL_CHECK.md` and `docs/OVERNIGHT_20261216_REPORT.md`.
- **Known boundaries**: multi-repo Task Folders (S3-1), durable workflows, PR babysitting/check-run polling, PTY/Workbench terminals in the session daemon, SSE event streaming, remote worker placement dispatch, and third-party integrations remain future work; checkpoints bind to the run's latest local worktree and do not pack multiple dispatch worktrees; real Claude/Codex model resume smoke is minimal; `verifyCommand` runs locally with the bridge user's permissions and outputs are redacted/truncated; offline drafts stay in the current browser origin and are not synced.


## [1.74.0] - 2026-12-16

### Polish wave: persistent coordinator sessions, project config, large-transcript performance, routing and appearance

- **Coordinator persistent Agent session resume (S2-2a)**: new `agent_sessions.py` adapter parses Claude `stream-json` session ids, builds shell-safe resume commands for built-in coordinator commands, detects conservative invalid-session errors, and rejects unsafe stored ids. Coordinator turns persist `coordinatorAgentSessionId` plus kind/provider/model/effort metadata; compatible turns resume the same session, provider/model/effort changes start fresh, invalid resume automatically retries once with a fresh session without double-counting turns, and ordinary failures/interrupts keep the session. Works with `session_host` warm reattach across bridge restarts. Codex resume stays explicitly disabled until its JSONL/resume contract is verified; workers remain one-shot sessions; real model APIs are not called by tests (fake CLI only). See `docs/AGENT_SESSIONS.md`.
- **Project config (`orca.yaml`) + `.worktreeinclude` (S3-2a)**: new stdlib-only `project_config.py` parses a safe flat `orca.yaml` subset (`setup`/`setupCommand`, `setupMode`, `baseBranch`, `testCommand`, `readinessCommand`, `readinessTimeout`, `allowedPaths`, `worktreeInclude`) and applies defaults when explicit run/task fields are absent. On creation of a new Git worktree, `.worktreeinclude` patterns copy only explicitly listed **git-ignored** files/directories from the project root; tracked/unignored files, symlinks, path traversal, `.git`, oversized files and existing targets are skipped with reasons; file contents never enter logs/return payloads. Reuse/folder modes do not copy. See `docs/PROJECT_CONFIG.md`.
- **Large-transcript performance**: SessionStream now windows the default DOM to the latest 40 messages, 12 workers (keeping active/open-thread/retry-selected workers mounted) and 20 resolved gates with “显示更早” pagination and counts; open gates always render; large task lists cap cleanly; cards are memoized. App polling uses an adaptive single-flight scheduler (`utils/polling.ts`): ~1.5s active, 4s idle, 8s while a modal is open, paused when hidden with immediate refresh on return; modal close triggers refresh. New `?light=1` transcript mode drops worker `diff` blobs while keeping events/logs/tasks/gates/queue; legacy `/transcript` default remains complete for `work.html`. Fixture measurement: 524KB → 34.6KB (~15× smaller, 41.5ms → 26.9ms).
- **Composer explicit routing and group send**: route selector supports `@all` (all live workers), `@idle` (idle live workers), `@agent:<name>` and `@worktree:<branch-or-path>`, disabling the single-target selector for broadcasts, validating empty/whitespace inputs client-side without issuing requests, resetting route state on success/run switch and preserving it on failure. Store payload omits `target`/`dispatchId` when a route is set and builds per-target delivery receipts (success/queued/partial-failure/all-failed) in notice/error summaries. New real-bridge routing E2E covers all four selectors, no-match errors, success reset, cross-run switch and 390px layout.
- **Appearance theme**: system/light/dark preference (`utils/theme.ts`), persisted in localStorage, cycle toggle in the status bar, responds to `prefers-color-scheme` changes and cross-tab `storage` events, applies `data-theme`/`color-scheme`/theme-color with a tiny first-paint inline script in `web/index.html`; CSS variables support explicit light/dark and system modes.
- **Transcript server cache + silent polling**: transcript responses are cached in-process by `(run, light)` with a source fingerprint (orchestration state, code workspace state/DB, coordinator logs, live process state; bounded LRU, thread-safe, secret-redaction verified, source-change invalidation tested). Live local 24-worker run: light transcript first request 0.56s/1.15MB, unchanged repeat 2–3ms (cache hit), vs 5.2MB default for legacy UI. Background polling now calls a silent refresh path that never toggles visible `loadingTranscript`/`loadingRuns` or disables the Header refresh button; manual refresh shows loading, stale responses cannot overwrite newer refreshes, and `selectRun` is no longer blocked by background refresh.
- **Verification**: web `pnpm test` 32 files / 330 tests; six browser E2E suites (mock, real bridge basic, writable, controls, golden, routing); Python suite 565 tests (1–2 environment skips) and S1–S9 release gate results recorded in `docs/GLOBAL_CHECK.md`.
- **Known boundaries**: PTY/Workbench terminals still not hosted by the session daemon; multi-repo Task Folders, checkpoints, PR babysitting, durable workflows, Goals, remote/mobile approvals and integrations (Step 3–7 beyond `orca.yaml`/`.worktreeinclude`) remain future work; Codex persistent resume not enabled; real Claude/Codex model resume not exercised against live APIs.

## [1.73.0] - 2026-12-16

### Orca-style React workspace reaches default-entry usable shape (dev → main)

- **New default entry**: `serve.py` serves the built React workspace (`web/dist`) at `/` with the same session/bridge/version injection as before, rewriting Vite asset URLs safely through the guarded `/workspace/assets/` route. If `web/dist` has not been built, `/` falls back to the legacy `index.html`. `/index.html` stays on the legacy app so old `dev-*.html` self-check pages, bookmarks and the S1–S9 gate keep working; the previous workspace remains available at `/work.html`, `/workbench.html`, `/classic/`, and `/workspace/` remains as a debug alias. See `docs/ENTRY_SWITCH.md`.
- **React workspace modules (waves 1–5)**: shell/statusbar, run sidebar (search, workspace grouping with real workspace names, run unread badges, current-bridge-run strip, version, 经典版 fallback link, mobile drawer with focus trap), stream (safe Markdown rendering with code blocks/copy and protocol allowlist, task dependency DAG view, worker failure-stage/stop-proof details, retry entry, child threads, Gate cards with push focus handling), Composer (target/mode/priority, provider/model/effort routing, reply context prefilling `threadId`/`parentMessageId`), NewRun modal with `permissionModes` capability guard, Inspector (files/turn diff/commits/comments), PushConfirm two-step confirmation, Queue panel (edit/cancel/send-now/filters), RetryDialog, HistoryModal, Remote hosts/pairing/devices/project setups, multi-run Mailbox (threads, priority, unread, mark-read, run switch, reply). A shared accessible `Modal` now provides portal, focus trap, stacked Escape handling, scroll lock and focus restore for all dialogs.
- **Mobile & accessibility**: mobile Inspector drawer with header toggle; 40–44px touch targets across shell/components at narrow widths; long-content wrapping and internal scrolling for code/diffs/logs; responsive 390px flows verified by E2E.
- **Session/process foundation (`docs/SESSION_HOST.md`)**: new standalone stdlib `session_host.py` daemon (loopback token auth, detached wrapper process groups, durable exit evidence, SIGTERM→SIGKILL stop proofs, release proofs, request-id idempotency, log cursor/limit, no env persistence). Coordinator turns now run through the session host and survive a bridge `SIGKILL` by warm reattach on the next bridge without duplicate execution or duplicate message delivery; interrupts only confirm when the host proves the stop. Worker execution (`runner.py` + `code_workspace.py`) now reconciles across bridge restarts using recorded PID start identities and reports verified stop proofs instead of trusting bare `os.kill(pid, 0)`.
- **Verification**: 524 Python tests OK (1–2 environment skips across runs), 28 frontend test files / 259 Vitest tests, and five browser E2E suites (mock smoke; real bridge read/basic flow; real bridge writable queue/retry/mailbox/remote; real bridge controls pause/stop/push/comments; real bridge golden markdown/reply-context/sidebar/mobile). Fixes include `session_host` libproc initialization race / procStart format mismatch, wrapping of draining sessions as non-terminal, and sidebar current-run binding via persisted store state (no empty-binding `/current` 404 noise). S1–S9 release gate passed 3/3 rounds (`RELEASE GATE: PASS (1.73.0)`) and deployment was verified locally; details in `docs/GLOBAL_CHECK.md`.
- **Known boundaries**: PTY/Workbench terminals are not yet hosted by the session daemon; structured Claude/Codex session persistence/resume (S2-2) is not wired yet; remote pairing code expiry timing, worker placement dispatch, group-send routing, mobile approvals/push/offline, and full Step 3–7 Orca parity remain future work.

## [1.72.0] - 2026-12-15

### P2: single-machine Orca productivity parity + T3 workflows distilled into work.html

- **Permission modes, approval bubbling and push confirmation (P2-6)**: four modes `supervised` / `auto-edits` / `auto` / `full`, enforced by rewriting built-in Claude/Codex commands (`local_agents.permission_command`) with child ≤ parent ≤ run caps (`permission_escalation` 409), capability-aware errors for agents such as Gemini, and a `work.html` permission selector. Workers request approval through `POST /orchestration/dispatches/<id>/approval` (long-poll); question/approval/push gates carry `kind`, `agentName`, `parentDispatchId` and `depth` and render as cards with worker name and lineage. `POST /code/runs/<id>/push` requires strict `confirm: true` (409 `push_confirmation_required` otherwise) and records `pushConfirmedAt`; resolving a push gate never pushes by itself. `work.html` adds a two-step push confirmation modal.
- **Queue / steer and keep-open (P2-4)**: persisted run message queue (`queue` / `immediate` / `interrupt`) with edit, cancel, send-now, restart recovery, coordinator queue events, `orchctl queue-list|edit|cancel|send-now`, and keep-open checkpoint continuation; `work.html` composer target/mode selector and queue panel.
- **Placement, models and parallel governance (P2-3)**: `model`/`effort` really passed into Claude/Codex commands (unsupported combinations reported, not dropped), `setupCommand` executed once per setup key, `--base-branch`, existing/child worktree reuse, readiness probes, expanded local agent detection (Claude, Codex, Gemini, opencode, etc.) with capabilities, `start-group` batch dispatch for 2–4 workers, server concurrency default 4 with persisted `queuedForSlot`, and folder-mode projects that skip Git merge and reject push/PR.
- **Cross-provider switching and Portable Handoff (P2-5)**: `handoff.py` records bounded 16,000-token handoffs with key constraints and evidence, never truncates the new instruction, and keeps omitted history previewable, full-text searchable and locatable by character offset. Retry, follow-up and continuation can switch provider/model (Claude ↔ Codex); `work.html` shows provider/model routing, handoff cards, omitted-history preview/search/locate, and retry/switch dialogs.
- **Task / Run API alignment (P2-2)**: `task-add --parent`, `run list/current/use/show/remove --removed`, `--from` audit, idempotent compatibility for old records, and task result/note display in worker cards.
- **Turn-level diff, inline review comments and find (P2-7)**: `work.html` switches diff scope between turn, uncommitted, branch and commits; hide-whitespace and find/jump; select a line or range to write a review comment routed to the worker or coordinator with delivery/reply receipts; mobile diff drawer.
- **Child agent threads and timeline (P2-8)**: `/spawn` children render as child threads with lineage, read-only timeline dialog, follow-up delivery with receipts, parent stop cascade (never claiming stopped when unverified), and child permission cap ≤ parent.
- **Coordinator speed and reliability**: coordinator prompt boundary/speed rules (no repo source crawling, ≤5 Bash commands per turn, 1–2 orchctl commands on user messages), tail-read/compact transcript (polling 1.2s) and idle `待命` status; `accept` now commits the worker branch and attempts `merge_code_run_to_base`, returning `mergedToBase` / `baseMerge` so the coordinator only claims merged when it is true; `mergedToBase=false` reports `worktree_dirty` / `merge_conflict`; thread summaries never fall back to raw stream-json. Runner heartbeat thread removes false `orphaned` restarts; default worker timeout raised to 40 minutes. New-run provider errors render immediately instead of waiting for rAF.
- **Verification**: 449 Python tests (1 skipped), 45 browser pages, S1–S9 release gate 3/3 rounds; real composite run with a real Claude coordinator and Codex worker (two dependent tasks, mid-course user message, approval gates resolved, review comment follow-up with reply receipt, and a real Codex→Claude provider switch with Portable Handoff and passing tests); real `work.html` entry screenshot checked against the Orca-style three-pane target.

## [1.71.5] - 2026-12-15

### work.html is now the Orca-style session workspace (old kanban moved to board.html)
- The route users actually open — `work.html` (“任务板”/“会话”) — now serves the three-pane Orca-style workspace instead of the four-column kanban board: runs sidebar, live coordinator/Worker tool stream, composer/statusbar, worktree file tree and Files/Changes tabs.
- The old kanban coordinator board moved to `board.html` (legacy secondary view; dev-work-board self-check points there).
- `session.html` is now a redirect alias to `work.html` preserving query strings.
- Add an in-workspace **新建运行** modal (objective, workspace select/folder picker, coordinator, Worker, Worker command, concurrency, test command, allowed paths) wired to `POST /orchestration/runs` and `/system/local-agents`; the workspace no longer sends users to the old board to start a run.
- Navigation/serve allowlist/checks/sync/Pages lists include `work.html`, `board.html`, `session.html`; browser selftest covers the new-run modal opening/closing.
- Verified screenshot of `work.html?run=run-a77d4cfb00ff`; 359 Python tests, 45 browser pages, 3/3 S1–S9 gate.

## [1.71.4] - 2026-12-15

### P2 progress: worker follow-up/steer, read cursor and task API
- Coordinator CLI/API adds `send --dispatch <id> --text "…" [--interrupt]`: finished workers get a follow-up task that carries the original spec, follow-up instruction and previous result summary (depending on the accepted task when done); running workers can be interrupted with verified stop and restarted with the steering instruction appended.
- `worker-read --dispatch <id> [--cursor] [--limit]` returns parsed Worker events with cursor/liveness and `observation.waitingOnHuman` (open gate or approval/input prompt in log); `worker-list`/`worker-show` include observation/events.
- Task/Run API alignment: `task-list --ready --brief`, `task-update --status/--result/--note` (completed routes through accept), `request-show`, `run-current`.
- Server-side concurrency limit enforced for dispatch and follow-up (409 concurrency_limit).
- Tests: follow-up/steer bridge E2E and store task-update/follow-up tests; counts 359 Python tests, 45 browser pages.

## [1.71.3] - 2026-12-15

### Live streaming coordinator events and transcript redaction
- Claude coordinator runs with `--output-format stream-json --verbose`; the bridge reads stdout line by line and writes the coordinator log live during the turn instead of waiting until the process exits.
- `log_events.py` parses Claude stream-json (assistant text/tool_use, paired tool_result output, final result) and `parse_coordinator_output` normalizes stream or plain output for logs and thread summaries.
- `GET /orchestration/runs/<runId>/transcript` returns `coordinatorEvents` / `coordinatorText` and recursively redacts the coordinator token and all dispatch tokens from logs, events, thread summaries and worker fields (`[redacted]`).
- Session workspace renders the coordinator execution as live tool/text blocks alongside Worker tool blocks; verified with a real Claude coordinator + Codex worker docs run (`run-a77d4cfb00ff`) and screenshot.
- Add stream-json parser, coordinator output and token-redaction tests; counts: 357 Python tests, 45 browser pages.

## [1.71.2] - 2026-12-15

### Parsed tool blocks and Changes tab in the session workspace
- Add `log_events.py`: best-effort parser turning raw Codex/Claude worker logs into meta, prose text and tool events (`Bash` command/output/duration, `Edit`/apply_patch output), hiding prompt boilerplate and bounded for safety.
- `GET /orchestration/runs/<runId>/transcript` now returns parsed `events` for every worker alongside the raw log tail; the session stream renders text paragraphs and collapsible tool blocks (green dot, command preview, duration, output) instead of one raw log wall.
- Right pane gains **文件 / Changes** tabs; Changes lists each worker's diffStat and diff.
- Add `tests/test_log_events.py` covering Codex/Claude logs and fallbacks; counts: 356 Python tests, 45 browser pages.

## [1.71.1] - 2026-12-15

### Orca-style session workspace
- Add `session.html` as the primary Orca-like work surface: left sidebar with search and run/session list, center live session stream (objective, coordinator messages, tool/event blocks, worker logs, open gates with answer buttons, coordinator log), bottom composer + status bar, and right worktree file explorer with lazy directories and file preview.
- Add `GET /orchestration/runs/<runId>/transcript` (browser-session protected) returning run/tasks/messages/gates plus per-worker worktree, status, log tail and coordinator log/thread files; public responses keep tokens hidden.
- The session stream renders real coordinator/worker output as collapsible tool-style blocks with status dots, worker branch/diffStat/test/attempt/failure chips and inline gate answering; polling refreshes live progress every 1.6s.
- Wire **会话** into the main topbar/rail and task board; add `dev-session.html` browser self-check for three-pane shell, empty/loaded states, composer and mobile layout.
- Counts: 354 Python tests (1 skipped), 45 browser self-check pages.

## [1.71.0] - 2026-12-15

### P1: coordinator reliability, ask/reply gates and worker lifecycle
- **Default worker callbacks now actually work**: the Claude worker keeps `--restricted` and adds controlled file tools + Bash (`--tools "Bash,Read,Edit,Write,Glob,Grep" --allowedTools "Bash"`); the Codex worker adds `-c sandbox_workspace_write.network_access=true`. Verified with real local agents hitting a local callback URL and with a real Claude coordinator + Codex worker run where the worker called `/ask`, the coordinator resolved the gate, the worker wrote the answer, recorded `/tool`, and was accepted.
- **Bidirectional ask/reply and decision gates**: worker `/ask` long-polls for an answer (default 300s, max 600s, back-compatible immediate mode with `wait: false`/`waitSeconds: 0`); coordinator CLI/API gains `gate-create`, `gate-list`, `gate-resolve`, `task-cancel`, `state`, `worker-list`, `worker-show`. The task board renders open gate cards with option buttons and custom answers; resolving a gate from the board wakes the coordinator; `gateOpen` blocks ready/dispatch/accept.
- **Durable coordinator state**: FIFO `coordinatorEvents` queue replaces the single pending reason; a per-run thread summary feeds later turns; full state is written to `<state>/orchestration-coordinator/<runId>-state.json` and the prompt truncation points to `state`/`inbox`; bridge boot clears stale working/waking status and resumes queued/running turns (verified by killing the bridge mid-turn and recovering).
- **Idempotency and finish guard**: coordinator mutations accept a request id (`--request-id` / `requestId` / `X-Orchestration-Request-Id`) and replay the first successful result; `finish` returns `409 unfinished_tasks` or `409 active_workers` instead of silently leaving orphan work; unused tasks can be cancelled with `task-cancel`.
- **Worker lifecycle proof**: `stop` returns `stopProof` and reports `stop_unknown` instead of settling an unproven stop; retry chains record `attempt`, `retryOf`, `startFailures`; three consecutive start failures trip a circuit breaker and fail the task; failures record `failedStage`/`residualResources`; `worker-list`/`worker-show` expose liveness and output tail; the task inspector shows attempt, failed stage and circuit breaker.
- **CLI/tooling**: `orchctl.py` adds `state`, `task-cancel`, `gate-create`, `gate-list`, `gate-resolve`, `worker-list`, `worker-show`, `--request-id`, `--spec-file`, and JSON-array `--deps`.
- **Self-hosted development**: P1-1a/P1-1b and a docs update were developed by running Agent Office's own coordinator (Claude Code) + worker (Codex CLI) on the `agent-office` workspace; the docs run created exactly one task and finished cleanly.

## [1.70.0] - 2026-12-15

### Orca-style coordinator-driven runs
- New runs on the task board are **coordinator-driven by default**: no pre-generated task list and no auto scheduler. A coordinator agent (Claude Code by default) owns the run, creates tasks on demand, dispatches workers (Codex CLI by default) into isolated worktrees, and is woken by worker completion/failure/question events and user messages.
- Add `scripts/orchctl.py` (stdlib CLI) and `/orchestration/coordinator/<runId>/<action>` (`task-add`, `task-list`, `inbox`, `dispatch`, `accept`, `retry`, `stop`, `say`, `finish`) protected by a per-run token that never appears in public run responses.
- Coordinators wake through a coalescing wake queue; each turn runs a one-shot agent process with `AGENT_OFFICE_PROMPT` and a log at `<state>/orchestration-coordinator/<runId>.log`.
- Coordinator-aware lifecycle: accepting a task no longer closes the run before the coordinator finishes; retry releases rejected worktree reservations and supersedes the rejected dispatch; finish/accept/stop/user follow-ups wake the coordinator; finished runs can be reopened by a follow-up message.
- Local agent detection adds `coordinatorCommand`: Claude Code gets `--restricted --tools Bash --allowedTools Bash` (Bash only, so the coordinator drives `orchctl.py` but does not edit code); Codex gets workspace-write with loopback network access.
- Task board (`work.html`) shows the coordinator thread, status and message composer above the dynamic task columns; worker dispatch evidence now records a diff stat and test tail for the coordinator inbox.
- Verified with a real local run (Claude Code coordinator + Codex CLI worker, temp repo): the coordinator created one task, dispatched it, reviewed the diff and 3 passing unittest tests, accepted it, and the accepted branch merged cleanly into the project (`2 files changed, +13 -0`).

### Fixes
- Remove duplicate "Dispatch queued" system messages.
- Retrying a completed task now marks the rejected dispatch `superseded` and releases its path reservation.

## [1.69.0] - 2026-12-15

### Dependent tasks build on accepted predecessors
- When a dependent task is dispatched, its new worktree starts from the accepted predecessor's committed head commit (single dependency or a head that contains all dependencies).
- Independent/conflicting predecessors still fall back to the repository base; no silent merge is invented.
- Added a real bridge E2E: task A creates seed.txt, task B depends on A and creates child.txt; B's diff contains only child.txt.

## [1.68.0] - 2026-12-14

### Merge accepted work into the project
- Add `POST /code/runs/<id>/merge-to-base` and a **合入项目** button on completed tasks.
- Fast-forwards the project branch when possible; otherwise tries a clean cherry-pick and aborts on conflict, leaving the project untouched.
- Refuses dirty projects, detached HEAD, mismatched bases and uncommitted runs.

## [1.67.2] - 2026-12-14

### Accept commits the winning run
- Accepting a task now commits the winning worktree (`merge_run`) before marking it done; a failed commit rejects acceptance instead of reporting a false completion.
- The committed runner run releases its expected-path reservation, so sequential tasks can use the same files.
- Verified with two real sequential tasks in the same workspace and paths: A added multiply, B added divide; both reviewed, accepted and committed.

## [1.67.1] - 2026-12-14

### Real-task fixes
- Support glob patterns in `allowedPaths` (`tests/**`, `src/**`, `*.py`) instead of literal prefix matching only.
- Release a run's path reservation when an out-of-scope diff fails the dispatch, so a retry no longer reports `expected_paths_conflict`.
- Verified with a real local task: Codex added `multiply(a,b)` plus a unit test in a demo repo; the runner matched both files, 2 tests passed, the task was accepted and the run finished.

## [1.67.0] - 2026-12-14

### Task board and goal-to-DAG
- Add `work.html`: a Vibe Kanban-style board (待办 / 进行中 / 待验收 / 已完成) with the selected task workspace on the right, real orchestration data, dispatches, diff, tools, tests and accept/retry/stop actions.
- Add `POST /orchestration/runs/<id>/plan`: a configured model returns a task DAG that is validated for unique keys, known deps, cycles and size before any task is created.
- New runs can auto-plan; an empty run offers **AI 拆任务**; the board and Workbench hand off to each other.
- Add `docs/OPEN_WORK.md` and `docs/UI_DIRECTION.md`; ship the task board as the primary work surface direction.

### Parallel lanes
- Codex delivered the board page and the worktree editor; Claude delivered goal-to-DAG planning and review.

## [1.66.0] - 2026-12-14

### Worktree file editor (Codex lane)
- FILES preview can now edit, save and cancel text files, with an unsaved badge, switch guard, Cmd/Ctrl+S and Escape.
- New atomic write endpoint confined to the run worktree; traversal, symlinks, `.git`, binary files, >1 MB and anonymous writes are rejected.
- Adds backend, UI, static and real-browser regression coverage.

### Parallel working model
- `docs/OPEN_WORK.md` defines the lane/branch/acceptance rules used by Claude and Codex workers.
- `docs/UI_DIRECTION.md` sets the next UI direction: a Vibe Kanban-style board with the selected task workspace on the right; the pixel office becomes a secondary Live view.

## [1.65.1] - 2026-12-14

### Codex as a first-class parallel worker
- Add **Use Codex** to the orchestration form: detect the local Codex CLI and fill the race command in one click.
- Add **Claude + Codex in parallel** to the Workbench empty state; it opens orchestration, the project picker and the Codex preset.
- Document the rule: one task filled with two commands uses **Compare 2** and two worktrees; different tasks run in parallel up to four workers.
- Verified end to end with the local Codex CLI: it produced a real diff and entered review.

## [1.65.0] - 2026-12-14

### Apple-style navigation and layout
- Rework the main window around a 236px source list with **浏览 / 管理** groups, a selected Office row, and a hide/show sidebar control (⌘\).
- Group the toolbar around brand, status, simulation controls and one prominent **＋ 开始** action; move secondary actions into a ⋯ menu.
- Bring the Workbench chrome in line with macOS: SF-style tab bar and source list, system blue accent, iMessage-style user bubbles, rounded composer, and sheet-style dialogs.
- Restyle the guide, settings, real-mode sheet and empty states as neutral grouped cards; keep the pixel office and terminal as content.
- Keep the project picker and **＋ 登记项目** on one row.
- Verified: 322 Python tests, 150 Workbench checks, 73 real-bridge E2E, 42/42 browser pages, 3/3 clean-worktree rounds.

### Data reset
- No product data change in this release. The local test workspace was reset separately with a timestamped backup; see the delivery note.

## [1.64.1] - 2026-12-14

### Make the empty orchestration form actionable
- Split the previous combined error into "write an objective" and "no code project yet".
- Add **＋ 登记项目** next to the project picker, so a user can select and register a local Git repository without first starting a code session.
- Keep the rest of 1.64.0 unchanged.

## [1.64.0] - 2026-12-14

### Per-dispatch tool contract and ledger
- **Declared tool policy**: runs/dispatches can set `allowedTools`; token-authenticated workers report calls through `/tool`. A tool outside the list returns 403 and is recorded as blocked.
- **Ledger**: each dispatch keeps the last 100 tool records (name, args, result, allowed/blocked); the Workbench shows the count and an expandable list.
- **Honest boundary**: this is a cooperative worker contract plus audit, not an OS-level sandbox. File scope remains hard-enforced by the runner expected-paths gate.
- **Verified**: 318 Python tests; 149 Workbench checks; 73 real-bridge E2E; 42/42 browser pages; 3/3 clean-worktree rounds.
- **Remaining**: remote/SSH/mobile, Slack/Linear/GitHub bots.

## [1.63.0] - 2026-12-14

### Nested workers and file-scope policy
- **Nested workers**: dispatches carry parent/depth; a worker can spawn a helper through the token-authenticated `/spawn` endpoint; depth is capped at 2. Stopping a parent dispatch cascades to its children, and the Workbench shows the nested level.
- **File-scope policy**: runs/dispatches can declare `allowedPaths`; the runner's expected-paths gate is enforced, and an out-of-scope diff fails the dispatch instead of entering review.
- **Verified**: 316 Python tests; 149 Workbench checks; 73 real-bridge E2E; 42/42 browser pages; 3/3 clean-worktree rounds.
- **Remaining**: per-dispatch tool-call ledger, remote/SSH/mobile, Slack/Linear/GitHub bots.

## [1.62.0] - 2026-12-14

### Worker callbacks, race and gates
- **Explicit worker reports**: each dispatch gets a one-time token injected as `AGENT_OFFICE_ORCH_TOKEN`; workers can POST `done` (succeeded/failed) or `ask` (opens a decision gate). If they do not report, the runner/code-run settlement remains the fallback.
- **Race**: a run can store a second agent command; a task can start two dispatches in separate worktrees, inspect each diff, and accept one result; losers are superseded and stopped.
- **Gate UI**: worker questions render on the task card; accepting is blocked until the gate is resolved.
- **Stop/diff**: active dispatches can be stopped; completed diffs are expandable in the panel.
- **Verified**: 314 Python tests; 149 Workbench checks; 73 real-bridge E2E; 42/42 browser pages; 3/3 clean-worktree rounds.
- **Remaining**: nested workers, remote/mobile, per-dispatch tool policy, tool-call ledger.

## [1.61.0] - 2026-12-14

### Multi-agent orchestration P0
- **Run / Task / Dispatch / Inbox**: a local orchestration store with strict task states, dependencies, dispatches, messages and gates. Each dispatch runs in its own Code Workspace worktree; the scheduler starts only dependency-ready tasks.
- **Parallel workers**: default 2, configurable 1–4; a successful worker moves the task to review and waits for a human accept before unlocking downstream tasks. Failed workers can be retried; accepting a race stops the losing runs.
- **Workbench panel**: create runs, add tasks with dependencies, start/pause scheduling, inspect dispatch branch/diff size, open the code session, accept tasks and read the inbox.
- **Storage**: `orchestration.json` with atomic generation-checked saves; API is browser-session-only.
- **Verified**: 313 Python tests; 149 Workbench checks; 73 real-bridge E2E checks; 42/42 browser pages; 3/3 clean-worktree rounds.
- **Not yet**: explicit worker_done/ask callbacks, side-by-side race diff UI, nested workers, remote/mobile, per-dispatch tool policy.

## [1.60.0] - 2026-12-10

### People ↔ assistant confirmation gate
- **Team page**: `team.html` lists person→assistant bindings, pending/expired handoffs, and one-time confirmation-code entry. It reads the injected bridge URL and browser session, and computes pending counts from handoffs.
- **Completion gate**: `PATCH /mission-tasks/<id>` blocks both `completed` and `done` while a handoff is pending/expired. The three automatic-run completion paths now block the task instead of writing `done`.
- **TTL**: `resolve_handoff` rejects expired handoffs; `can_complete`, `who`, `list_handoffs` and `issue_code` expire them automatically. No manual sweep is required.
- **Agent edits propagate**: persona, provider, autoReply and name changes update existing conversation member snapshots. Automatic group replies skip managed agents with `autoReply:false`; explicit @mentions and direct chats still work.
- **Read boundary**: people, binding, handoff, who and confirmation reads require a browser session or agent identity.
- **Hygiene**: people tests/page added to `scripts/check.sh`, CI syntax and Pages; duplicate `src/team.html` and the people backup are removed.
- **Verified**: 304 Python tests; 143 Workbench checks; 73 real-bridge E2E checks; 42/42 browser pages; 3/3 clean-worktree rounds.

## [1.59.3] - 2026-12-10

### Stale snapshots cannot win
- **Generation-checked saves**: bridge state, missions and code-workspace JSON now tag each save. If an older snapshot is still writing when a newer save starts, the older temp file is discarded instead of replacing the newer document. This closes the lost-update window introduced by writing outside the lock.
- **Verified**: 279 Python tests; 143 Workbench checks; 73 real-bridge E2E checks; 41/41 browser pages; 3/3 clean-worktree rounds.

## [1.59.2] - 2026-12-10

### Concurrency hardening
- **Idempotency is atomic**: `POST /missions` and `POST /messages` reserve the `Idempotency-Key` before doing any write. Concurrent retries now return 409 instead of creating duplicate missions/messages; a later retry receives the cached response.
- **Monotonic read receipts**: out-of-order `readSeq` PATCHes can no longer move a conversation back to unread.
- **Atomic JSON saves**: missions and code-workspace stores use a unique temp file and fsync instead of a shared `.tmp`; a concurrent save can no longer remove the file another thread is replacing.
- **State locks**: `save_state()` snapshots under the state lock, `ensure_provider_agent()` is serialized, and `find_agent()` reads under the lock.
- **Stale frontend responses**: `loadAll`, `loadDetail`, `loadConversation` and approval loads carry sequence tokens, so an older response cannot overwrite newer state. Template creation and team import have busy guards.
- **Verified**: 279 Python tests; 143 Workbench checks; 73 real-bridge E2E checks; 41/41 browser pages; 3/3 clean-worktree rounds.

## [1.59.1] - 2026-12-10

### PTY stop safety
- **Never signal PID 0**: `_tree_pids()` now returns no PIDs when a session has an invalid PID, and every kill loop rejects PID 0 and the bridge's own PID. Previously an invalid session could enumerate most of the system and signal the bridge's process group while stopping a terminal.
- **Regression test** `test_tree_pids_never_returns_pid_zero` reproduces the 500+ PID list and asserts the empty result. Fixes the v1.59.0 CI terminal-stop `RemoteDisconnected`.
- **Verified**: 276 Python tests; 143 Workbench checks; 73 real-bridge E2E checks; 41/41 browser pages; 3/3 clean-worktree rounds.

## [1.59.0] - 2026-12-10

### Workbench preferences and first-run path
- **Preferences modal**: font size (small / standard / large), density (comfortable / compact), default right view (Terminal / Changes / Tests), split reset and a keyboard-shortcut list. Preferences are local to the browser and apply immediately.
- **First-run path**: the empty state now shows the three-step path (create agents from a template → create a group → send the first message), and My Team has a “use these agents to create a group” action.
- **Shortcuts**: `?` opens the preferences/shortcut sheet; Escape closes it first.

### Verified
- Python **275 tests**; `dev-workbench.html` **143 checks**; real-bridge E2E **73 checks**; **41/41** browser pages; clean-worktree 3/3 rounds.
- Not claimed: a measured five-minute first-run usability test; P1-3 stays open.

## [1.58.1] - 2026-12-10

### CI and stop hardening
- **Never kill the bridge with the run**: `kill_run` rejects a recorded pgid that matches the bridge's own PID or process group, and catches stop/DB errors to return a JSON 500 instead of closing the connection.
- **Regression**: fixes the v1.58.0 CI `RemoteDisconnected` in `test_code_run_interactive_terminal`. Clean-worktree full check remains **3/3 rounds**, each with **275** Python tests and **41/41** browser pages.

## [1.58.0] - 2026-12-10

### My Team is real now
- **Agent Studio in Workbench**: create, edit and delete custom agents with name, role, avatar, initials/colour, skills, persona, default provider and auto-reply. Saves go to the bridge state, survive reload and restart, and show up immediately in group creation and the mission agent directory.
- **Persona reaches the model**: group replies now put the agent's persona, skills and default provider into the model system prompt instead of borrowing only a name. Deleting an agent that is still in a group or bound to a company role returns a clear 409.
- **Group identity and behaviour**: group settings now store an announcement, avatar initials/colour, reply mode (auto / mentions only / off) and a memory switch. Reply mode and memory are enforced by the bridge, and the sidebar shows the group avatar.
- **Templates and portability**: dev, content and research templates create a starter team in one click. Team JSON export contains agents and non-mission groups without secrets; import reuses agents by name and restores group settings.
- **Honest entry points**: the office “Create Agent” action now opens Workbench; the old demo hire is labelled as a demo and no longer implies a real agent. Settings links to My Team, Workbench and model setup.

### Verified
- Python: **275 tests**, `OK (skipped=1)` — includes new agent CRUD/persona/provider and group customisation/reply-mode integration tests.
- `dev-workbench.html` → **137 checks**; real-bridge `dev-merge-e2e.html` → **70 checks**, including custom agent, template and export/import paths.
- Browser: **41/41** logical pages in a clean worktree; `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**, each with 275 Python tests.
- Orca gaps that remain: message branching/revision comparison, group member roles, arbitrary pane trees, and PTY persistence across bridge restarts. P1-3 first-run timing is not yet measured.

## [1.57.1] - 2026-12-10

### Fixed from the real-data audit
- **Long text/URLs no longer overflow**: conversation Markdown, user text, links and inline code now wrap anywhere, so long GitHub links and reports stay inside the chat pane on desktop and mobile.
- **Narrow layouts no longer keep the desktop split grid**: the mobile grid collapse is enforced in CSS, so resizing a desktop Workbench below 1020px or opening it on a phone does not leave a clipped half-width chat pane.
- **Clearing the global search returns to the latest message**: after jumping to an old search result, emptying the sidebar search clears the focus window instead of leaving the chat stranded.
- **Rail unread badge verified against a real bridge**: the single 工作台 entry reads real unread counts with the browser session; the test now covers an actual unread group.

### New real-bridge E2E
- `dev-merge-e2e.html` drives the actual office → Workbench click path with an isolated bridge: create groups, send, edit, react, reload, tombstone-delete, cross-conversation search, group rename/member save, deep links (`?new`, `?dm`, `?conv&msg`), Mission Control → Workbench and mobile width. **46 checks**.
- `dev-workbench.html` → **134 checks**, adding long-URL wrapping and single-column mobile grid assertions.
- Browser suite → **41 logical pages**; the new page is classified as a serial bridge page.

### Verified
- Python: **273 tests**, `OK (skipped=1)`.
- Full browser: **41/41** logical pages; `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**.
- CI now annotates failing test names and tracebacks, after a flaky PTY test made the v1.57.0 build red.

### Still not Orca-complete
- Message branching/revision comparison, group avatar/announcement and member roles remain open.

## [1.57.0] - 2026-12-10

### One function: group messages + Workbench
- **Single entry**: the left rail now has one 工作台 entry with the group-chat unread badge. The separate 沟通 rail section and its flyout are gone.
- **All routes lead to Workbench**: the feature drawer, Mission Control group/DM buttons, conversation rows, command-palette conversation/message results and `?chat=group|direct` URLs now open Workbench instead of a second chat hub.
- **Deep links**: `workbench.html?new=group|direct` opens the new-chat modal in the right mode; `?dm=<agentId>` finds or creates a direct chat; `?conv=<id>&msg=<messageId>` opens the conversation and scrolls to that message.
- **Removed the duplicate surface**: ChatHub is no longer mounted, `src/chat-hub.js` and `chat-v2.css` are retired, and the QQ/WeChat chat-style setting is removed. Group/DM reading, sending, files, approvals, search and management all live in Workbench.
- **Naming**: the rail label, mission header button and drawer actions use 工作台; group creation is 新建群聊 and direct chat is 私聊.

### Verified
- `dev-workbench.html` → **132 checks**, adding `?new=direct`, `?conv&msg` focus and mixed chat/code deep-link checks.
- `dev-chat.html` → rewritten as a single-workbench check: no chat-hub root/object, one rail entry, and group chats + code sessions render in the same Workbench page.
- `dev-features.html` / `dev-missions.html` → assert Workbench URLs instead of the removed hub.
- Python: **273 tests**, `OK (skipped=1)`; index/shell tests assert the chat hub is not mounted.
- Browser: **40/40** logical pages; `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**.

### Still not Orca-complete
- Message branching/revision comparison, group avatar/announcement and member roles remain open.
- The old chat-hub code path is removed; any external script that imported `AO.ChatHub` directly must move to Workbench.

## [1.56.0] - 2026-12-09

### Message revisions and reactions
- **Edit own messages**: boss text messages expose a pencil action. Editing keeps up to 20 internal revisions, sets `editedAt`, updates the text in place and shows 已编辑. Agents’ and system messages are immutable, so reports and approvals cannot be rewritten after the fact.
- **Delete as tombstone**: boss text messages can be deleted with a two-step confirm. The message becomes a 消息已删除 tombstone; text, meta, attachments and reactions are no longer returned by the API. Search skips deleted messages. Deleting is not a physical rewrite of agent history.
- **Reactions**: messages render emoji reaction chips with counts and a mine state. The `☺` action opens a reaction picker; clicking a chip toggles the boss reaction. Messages without reactions keep a clean layout.
- **Direct chats**: the new-conversation modal now has 群聊 / 私聊 modes. Direct mode enforces exactly one agent and lets the title stay empty, using the agent name.
- **API**: `PATCH/DELETE /conversations/<id>/messages/<messageId>` and `POST /conversations/<id>/messages/<messageId>/react`. All are browser-session writes; only boss text messages can be edited or deleted.

### Verified
- `dev-workbench.html` → **128 checks**, adding edit box/save + 已编辑 marker, tombstone, reaction picker/chip, direct-mode single select and direct-chat create/delete.
- Python: `python3 -m unittest discover -s tests` → **273 tests**, `OK (skipped=1)`; added message revision, tombstone search skip and reaction assertions.
- Browser: **40/40** logical pages (deep-check rounds).
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **273** Python tests and **40/40** logical browser pages.

### Still not Orca-complete
- Group avatar/announcement, member role permissions and message branching are not implemented; edit history is stored for audit but not shown as a revision UI.
- Reactions are boss-only; agents cannot react via MCP yet.

## [1.55.0] - 2026-12-09

### Group management, inside the Workbench
- **Group settings drawer**: the conv top bar now has a `⋯` control that opens a drawer with rename, pin/mute, the member list, search, new group and delete. It works on mobile too, where the right info pane is hidden.
- **Create group**: the sidebar 群聊 header `＋` and the drawer’s 新建群聊 button open a modal with a name and agent checkboxes. Creation calls `POST /conversations` and opens the new typed tab immediately.
- **Member management**: ad-hoc group members can be added or removed with checkboxes; saving sends `memberIds` through `PATCH /conversations/<id>`. Mission groups stay read-only because their members follow task assignment; imported/unresolved members are preserved server-side when a group is saved.
- **Cross-conversation search**: typing in the sidebar search now also queries `GET /conversations/search?q=`, returning snippets from all readable conversations with highlighted matches. Clicking a result opens that conversation and scrolls to the message, including messages older than the normal last-80 window.
- **Upload without the picker**: drag files onto the chat or paste files/images into the composer; both use the existing 6-file / 25 MB attachment flow. A compact emoji picker inserts emoji at the cursor.
- **Delete**: ad-hoc groups can be deleted with a two-step confirm; mission groups refuse deletion (they are deleted with the mission).

### Verified
- `dev-workbench.html` → **116 checks**, adding group settings drawer, editable members + save payload, group creation, group deletion, cross-conversation search + jump, emoji insertion, drag-and-drop upload and the mobile-safe run return.
- Python: `python3 -m unittest discover -s tests` → **273 tests**, `OK (skipped=1)`; added search and member PATCH assertions.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **273** Python tests and **40/40** logical browser pages.

### Still not Orca-complete
- Message edit/delete and reactions are not added: rewriting or removing a message changes the agents’ shared context, so it needs revision/tombstone semantics rather than a destructive button.
- Native window chrome, a full code editor and arbitrary pane trees remain out of scope.

## [1.54.0] - 2026-12-09

### Group chat, fully in the Workbench
- **Attachments**: the conversation composer has an attach control (up to 6 files, 25 MB each). Files upload to `/files` with the conversation/mission headers, show as removable chips, send through `attachmentIds`, and render as image previews or download links in the transcript.
- **Quote reply**: hovering a message exposes copy/quote actions. Quote shows a preview above the composer, sends `meta.quote`, and renders the quoted sender/text inside the message.
- **Approvals**: `approval` messages render as approval cards. Pending gates can be approved or rejected inline through `/approvals/<id>/resolve`; decision gates show their option buttons and send `optionId`, and the card immediately shows 已批准/已驳回 while the members panel shows the pending count.
- **Pin / mute**: the conversation info panel toggles `pinned` / `muted` via `PATCH /conversations/<id>`. Pinned chats sort first, and pin/mute marks plus muted unread badges show in the sidebar.
- **Message search**: the top-bar search control filters the rendered transcript, highlights hits, dims the rest, reports the hit count and jumps to the first match; Esc closes it.
- **Composer behavior**: send enables with files even without text, disables while uploading, and clears quote/attachments after a successful send. Group chat is no longer read/send-text-only.

### Verified
- `dev-workbench.html` → **98 checks**, adding quote render/preview/send payload, attachment upload chip/payload/render, approval card/resolve, pin/mute PATCH, message search and quote/attachment cleanup.
- Python: `python3 -m unittest discover -s tests` → **273 tests**, `OK (skipped=1)`.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **273** Python tests and **40/40** logical browser pages.

### Still not Orca-complete
- Group creation/member management, message edit/delete, emoji/reactions and cross-conversation search remain in the 沟通 chat hub.
- Native window chrome, code editor and arbitrary pane trees remain out of scope.

## [1.53.0] - 2026-12-09

### Unified
- **Group chat and Workbench are one tool**: the sidebar now lists real group/DM conversations alongside project code sessions. Clicking either opens a typed session tab; tabs persist and can mix runs and chats.
- **Conversation surface**: boss/agent/system messages render in the Orca-style chat pane with Markdown, sender avatars, roles, timestamps, attachments and a members panel on the right. Sending a message uses the existing `/conversations/<id>/messages` bridge endpoint; agent replies arrive by polling and read state is patched back.
- **Linked work**: when a run and a conversation share a `missionId`, the top bar exposes a `#` button to jump between the task group chat and the code session; the info panel also offers opening/creating a code session.
- **Real first open**: with 34 real conversations and no code runs, Workbench opens the first group chat instead of a blank/demo page; demo is only used when there are no conversations, no workspaces and no runs.
- **Primary entry**: the left rail 群消息 shortcut now opens Workbench; the 沟通 section keeps the richer chat hub for attachments, approvals and group management.

### Verified
- `dev-workbench.html` → **83 checks**, adding group-chat section, conversation open, members, related run, send payload, rendered message, agent reply and jump-to-run.
- Real read-only check: 34 conversations loaded, first chat rendered with messages and members.
- Python: `python3 -m unittest discover -s tests` → **273 tests**, `OK (skipped=1)`.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **273** Python tests and **40/40** logical browser pages.

### Still not Orca-complete
- Attachments, approvals, pin/mute and advanced group controls remain in the dedicated chat hub; this pane covers reading and sending text.
- Native window chrome, code editor and arbitrary pane trees remain out of scope.

## [1.52.0] - 2026-12-09

### Refined
- **Composer matches Orca's two-row form**: the gray card now has the input row (`›` + `Ask Claude Code to do anything`) and a meta block below with the agent/model name in amber, a green `~`, `...`, and the `⏎ for agents · ? for shortcuts` line in monospace. The placeholder no longer has a trailing ellipsis, and the send arrow appears only when there is text.
- **Session tabs use colored rounded icons** (blue running / amber review / green done / red failed) instead of plain dots, closer to Orca's tab strip.

### Verified
- `dev-workbench.html` → **74 checks**, adding the composer model/shortcut row.
- Python: `python3 -m unittest discover -s tests` → **272 tests**, `OK (skipped=1)`.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **272** Python tests and **40/40** logical browser pages.

### Still not Orca-complete
- Native macOS window chrome, a full code editor and arbitrary pane trees remain out of scope.
- PTY sessions do not survive a bridge restart; Chat polls instead of streaming.

## [1.51.0] - 2026-12-09

### Fixed
- **First open is no longer a blank Workbench**: when there are no code workspaces/runs (or the bridge is unreachable), Workbench now opens a clearly labelled **demo session** using the self-test fixtures, so the Orca-style sidebar, session tabs, Chat transcript, Terminal and file tree are visible immediately.
- The demo banner offers **新建真实会话** and **退出演示**; creating a session leaves demo mode and uses the real bridge. The empty state also has a **先看演示** button. Demo data is never written to the real `~/.agent-office` store.
- **Orca-style composer**: the input is now a filled gray rounded bar with a left `›` and a monospace `Ask Claude Code to do anything…` placeholder (agent-aware; running runs show a waiting hint). The extra hint/model line below the input was removed.

### Verified
- `dev-workbench.html` → **73 checks**, adding demo-banner visibility, demo transcript/Markdown, demo terminal/files, exit-to-empty, reopen-demo and the Orca-style composer placeholder.
- Python: `python3 -m unittest discover -s tests` → **272 tests**, `OK (skipped=1)`.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **272** Python tests and **40/40** logical browser pages.

### Still not Orca-complete
- Native macOS window chrome, a full code editor and arbitrary pane trees remain out of scope.
- PTY sessions do not survive a bridge restart; Chat polls instead of streaming.

## [1.50.0] - 2026-12-09

### Rebuilt
- **Workbench matches Orca's working layout**: a light, three-column IDE surface — project/session sidebar on the left, session tabs over a Chat + right-pane split in the center, and a worktree file explorer on the right. Dark theme is one click away. This replaces the previous dark tabbed page rather than restyling it.
- **Chat is a real transcript**: the conversation follows the `continue` chain, renders safe Markdown (headings, bold, lists, code, quotes), keeps Orca's user chevrons, `Worked for … · HH:MM` rows and Recap blocks, and keeps the composer at the bottom.
- **Session tabs**: open runs appear as Orca-style tabs with status dots and close buttons; tabs persist locally, and the sidebar groups sessions by project with search and collapse.
- **File explorer**: the selected run's worktree is listed with folders, files, sizes and Git status; folders expand lazily, files open in a preview pane, and refreshes stay inside the run's sandbox.

### Added
- `GET /code/runs/<id>/files?path=…` and `GET /code/runs/<id>/file?path=…` with browser-session auth and worktree path containment.
- `parentRunId` and `feedback` on continued runs, so the transcript can render every turn.

### Verified
- Live end-to-end with a temporary bridge and real worktree: prompt, PTY echo, file tree expansion, file preview, split divider and theme toggle — **15/15 checks**.
- `dev-workbench.html` → **63 checks** covering the three-column layout, tabs, Markdown transcript, Recap, PTY tabs, Changes/Tests, file tree/preview, split drag/reset, theme, new session and mobile.
- Python: `python3 -m unittest discover -s tests` → **272 tests**, `OK (skipped=1)`.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **272** Python tests and **40/40** logical browser pages.

### Still not Orca-complete
- Native macOS window chrome and a full code editor are not cloned; the file panel previews text instead of editing.
- Four shells per run and a single Chat + view split; there is no arbitrary pane tree or per-pane tab strip.
- PTY sessions do not survive a bridge restart, and Chat still polls the run instead of streaming tokens.

## [1.49.0] - 2026-12-09

### Added
- **Terminal tabs**: each Workbench run now supports up to four independent shells. `＋` starts another PTY, tabs switch without losing the other shell, the close button stops just that process tree, and switching back replays the session buffer.
- **Draggable split**: the Chat + current-view split now has a 6 px separator. Drag it with the pointer or use the arrow keys; the 28–72% ratio persists locally, resizes xterm live, and hides itself below 1000 px.
- **Multi-PTY control plane**: `TerminalManager` keys sessions by terminal id and exposes list/start/input/resize/stop with `terminalId`; a request without an id resolves to the run's newest live shell. Per-run and global caps stay bounded.
- **Isolated full check**: deep-check now runs its bridge on 8788 and `serve.py` injects that URL into test pages, so the three-round suite no longer requires stopping the installed app's 8787 bridge.

### Fixed
- Terminal tabs now use valid, keyboard-operable markup (a `tab` with a real close button); `Enter`/`Space` switches tabs and the close button no longer triggers a switch.
- `terminalId` list includes `exitCode`, so reloaded tabs show how a shell exited.
- The per-run cap prunes the oldest shell instead of leaving stale sessions; `stop_all()` now waits briefly and force-kills any surviving process tree on bridge exit.
- The split divider supports double-click to restore the 50% ratio, and the ratio is clamped and persisted on both pointer and keyboard changes.

### Verified
- Live end-to-end with a temporary bridge and two real PTYs: create both, run `printf` in each, switch back to replay the first, close the second, enable split and change the ratio — **10/10 checks**.
- `dev-workbench.html` → **51 checks**, adding terminal tabs, add/switch/close, input routing per tab, split handle visibility, keyboard ratio and pointer drag.
- Python: `python3 -m unittest discover -s tests` → **272 tests**, `OK (skipped=1)`.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **272** Python tests and **40/40** logical browser pages.

### Still not Orca-complete
- Four shells per run is the cap; there is no pane tree or per-pane tab strip, so the layout is still Chat + one view.
- Terminal sessions live in the bridge process and do not survive a restart; no remote/mobile runtime.
- Chat still polls the run; continue forks a child run rather than steering in place.

## [1.48.0] - 2026-12-09

### Added
- **Real interactive terminal**: the Workbench Terminal tab is now a live POSIX PTY running an interactive shell in the selected run's worktree, rendered with vendored xterm.js. Typing goes to the shell (stdin), output streams back incrementally with colors and cursor control, and resizing the pane sends the new terminal size.
- **Split view**: a split toggle shows Chat and the current view side by side on wide screens (`Chat + Terminal`, `Chat + Changes`, `Chat + Tests`). It persists locally, falls back to a single pane below 1000 px, and keeps the chat composer active.
- **Terminal lifecycle**: one reusable shell per run, explicit stop, session cleanup on bridge exit, and an honest fallback to the agent log when the host has no PTY. `terminal.py` is stdlib-only; xterm.js 5.5.0 and addon-fit 0.11.0 are vendored (MIT, integrity-checked).
- **Security boundary**: terminal endpoints are browser-session-only and only for a known code run; the shell starts in that run's worktree with a minimal environment, never an arbitrary caller-supplied path or command.

### Verified
- `dev-workbench.html` → **39 checks**, including PTY mount, start size, live output, input payload, split layout, split pane switching, chat-exits-split and mobile split hiding.
- Live end-to-end: a temporary bridge + real PTY ran `printf 'AO_LIVE_TERM\n'` and `pwd` inside the run worktree (`cr-…`), with xterm mounted and split mode on.
- Python: `python3 -m unittest discover -s tests` → **271 tests**, `OK (skipped=1)`.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **271** Python tests and **40/40** logical browser pages.

### Still not Orca-complete
- One shell per run and no terminal tabs; split is Chat + one view, not arbitrary draggable panes.
- Terminal sessions live in the bridge process and do not survive a bridge restart; there is no remote/mobile runtime.
- Chat still polls the run; continue forks a child run rather than steering in place.

## [1.47.0] - 2026-12-09

### Added
- **Orca-style Workbench**: a new `workbench.html` session surface where one code run is the workspace. The left rail lists worktrees/sessions; the main area has **Chat / Terminal / Changes / Tests** tabs bound to the same run, plus status, stop, commit and a continue composer.
- **Chat and terminal are two views of one agent session**: Chat shows the user goal, agent prose, a work row (`Worked for …`, diff ready) and feedback composer; Terminal shows the raw agent log. Changes renders a colored diff and Tests shows the test output.
- **New session inside the workbench**: native macOS folder picker or recent project, local Claude Code / Codex or model, prompt, isolated worktree and review gate. Quick Start's **改代码** now lands in the matching Workbench run.
- **Continue / stop / commit**: continue creates a child run from the checkpoint and switches to it; stop and commit use the existing bridge endpoints.

### Verified
- `dev-workbench.html` → **29 checks**: sessions, four tabs, chat, continue payload, terminal, diff file count, tests, new-session modal, native picker, agent choice, CLI payload and mobile sidebar.
- Python: `python3 -m unittest discover -s tests` → **264 tests**, `OK (skipped=1)`.
- Browser: **40/40** logical pages; Star Ring **43/43**; chat **75/75**.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **264** Python tests and **40/40** logical browser pages.

### Still not 9.8
- Terminal is the runner log, not an interactive PTY; there are no split panes, embedded browser preview, mobile approvals or remote runtime.
- Chat polls the run and continue forks a child run; it is not token-level streaming or in-place steering.

## [1.46.0] - 2026-12-09

### Added
- **Local agents are first-class executors**: the bridge detects installed Claude Code and Codex with a version probe (`GET /system/local-agents`), and Quick Start's **改代码** tab lets the user pick one instead of requiring an API key. Claude Code runs with `--restricted --permission-mode acceptEdits`; Codex runs with `exec --sandbox workspace-write`; both still go through the isolated worktree, diff, tests and `review` commit gate.
- **Native project picker**: `POST /system/pick-folder` opens the macOS folder chooser from the local bridge (browser-session only; cancellation is normal). Recent projects are remembered locally.
- **Competitive baseline**: added `docs/PRODUCT_STRATEGY.md` with a dated comparison of OpenHands, Cline, cc-haha, openbot, ekko-studio, omnigent, Kun and Maka, the chosen wedge, and the next priorities.

### Verified
- Live end-to-end: a temporary Git repo + the local Claude Code agent produced a new `hello.txt` (`OK`); the run reached `waiting_approval` with the diff present and no automatic commit.
- Python: `python3 -m unittest discover -s tests` → **260 tests**, `OK (skipped=1)`.
- Browser: **39/39** logical pages; `dev-start.html` now **44 checks** including executor choice, native picker, CLI payload and native-provider fallback. Star Ring **43/43** and chat **75/75** remain green.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **260** Python tests and **39/39** logical browser pages.

### Still not 9.8
- The native folder picker is macOS-only; Windows/Linux still paste a path.
- Codex needs Node; Gemini/Goose/Cursor are not detected yet.
- Code runs still lack checkpoint/resume and per-file undo.

## [1.45.0] - 2026-12-09

### Added
- **Quick Start as the default entry**: the first screen asks one plain-language question — “今天想让 AI 完成什么？” — instead of dropping a new user into the office control panel. A goal creates a mission with automatic team selection, task splitting, `autoRun` execution and the normal approval/report/evidence flow; the topbar **＋ Start** button reopens it at any time.
- **One-screen code path**: switching to **改代码** adds only a repository path. The same goal becomes a native code run in an isolated worktree with `review` permission, then opens the run detail.
- **Actionable readiness**: the button reflects whether a model is ready. Missing model, missing bridge, invalid repository, expired session and network errors all produce short, plain-language guidance while keeping the typed goal.
- **Demo escape hatch**: **先看演示** enters the existing simulation immediately for people who do not want to configure a model first.

### Changed
- The old first-run guide no longer stacks behind Quick Start; opening Quick Start marks the guide as seen. Deep-linked views, tests and returning users do not get the overlay.
- Quick Start is a local component with no new dependency or remote asset; its mobile layout is full-screen at 430 px with no horizontal overflow.

### Verified
- Python: `python3 -m unittest discover -s tests` → **255 tests**, `OK (skipped=1)`.
- Browser: **39/39** logical pages pass, including the new `dev-start.html` (**36 checks**) covering first open, mode switch, example prompts, remembered close, 430 px overflow, AI-setup handoff, mission payload (`autoRun` / `providerId`) and code payload (`native` / `review`). Star Ring **43/43** and chat **75/75** remain green.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **255** Python tests and **39/39** logical browser pages.

### Still not 9.8
- Quick Start cannot produce a real result with neither a model nor the demo; it routes the user to AI setup instead of hiding the requirement.
- The code path still asks for a pasted absolute repository path; a native folder picker and local CLI auto-detection are not implemented yet.

## [1.44.0] - 2026-12-09

### Added
- **ADD REPOSITORY in LAUNCH RUN**: the Star Ring's launch console now expands an `＋ ADD REPOSITORY` row with a local Git path and optional name. `ADD` calls the existing `POST /code/workspaces`, lets the bridge validate the repository, refreshes the workspace list and selects the new workspace for an immediate run.
- **Orca-inspired chat surface**: after studying [stablyai/orca](https://github.com/stablyai/orca)'s native chat (MIT, ~166k stars), the chat main column was rebuilt as one calm conversation: a larger 1200×820 near-black window, plain left-aligned agent prose instead of bubbles/avatars, compact right-aligned dark user pills, inline report/approval/proposal work rows with a status dot, and an Orca-style composer with attachment, `/` quick menu, emoji, @ mention and a circular send button.
- **Quiet composer**: quick actions (progress / decision / files / local reply) now live behind the `/` control instead of a permanent row; typing `/` in an empty composer opens the same menu and Esc closes it. The placeholder reads “发消息给团队… @ 提及，/ 快捷指令”. The sidebar new-group buttons were reduced to quiet outline actions.
- **Role deduplication**: agent message headers no longer print the same text twice when the role label equals the name (e.g. “总协调 总协调”).

### Fixed
- **Own messages align right**: the Orca override now resets the inherited `row-reverse` flex direction, so the user pill sits at the right edge; `dev-chat.html` asserts the bubble's right edge against the message pane.
- **Pages demo CSS**: the Pages staging step now includes `chat-v2.css`, `memory.css` and `usage.css`, so the public demo no longer loads the chat shell without its skin.

### Verified
- Python: `python3 -m unittest discover -s tests` → **251 tests**, `OK (skipped=1)`.
- Browser: `starring.html?e2e=1` → **43 checks PASS**, including the ADD REPOSITORY controls; `dev-chat.html` → **75 checks PASS**, including the `/` menu, composer bounds, mobile 430×900, Markdown, quote, attachments, drafts, unread and SSE.
- Live probes with temporary state: a temporary Git repository was added through the Star Ring UI, appeared selected in the workspace list, and a run started; the isolated chat fixture rendered the new Orca surface. Real `~/.agent-office` state was not touched.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **251** Python tests and **38/38** logical browser pages.

### Still not 9.8
- The chat still has no token-level streaming, message branching/editing or voice; it keeps the local bridge and existing approval/report semantics.
- The Star Ring still cannot edit missions; PR creation still depends on a local authenticated `gh`.

## [1.43.0] - 2026-12-08

### Added
- **BOSS GATES bulk approval**: pending non-decision approvals in the left queue now have checkboxes, `ALL` selection and `APPROVE` / `REJECT` bulk actions. Selected approvals are resolved sequentially through the same `POST /approvals/<id>/resolve` endpoint, then the LIVE model refreshes and the toast reports `BULK DONE // done/total`.
- **Decision safeguards**: `decision` approvals stay single-select with a `DECIDE` state and a visible `DECISION 审批需单独处理` hint; bulk actions filter them out so a specific option is never skipped.
- **Queue capacity**: the BOSS GATES queue scrolls and can show up to six pending approvals without pushing the rest of FLIGHT OPS out of view. Demo mode keeps every new control disabled with a read-only note.

### Fixed
- **Flaky MCP signed-report test**: the forged-signature case forced the last two hex chars to `00`, which could accidentally reproduce the valid signature when it already ended in `00` (1/256). The test now flips the first nibble, so it deterministically sends a different signature.

### Verified
- Python: `python3 -m unittest discover -s tests` → **250 tests**, `OK (skipped=1)`.
- Browser: `starring.html?e2e=1` → **43 checks PASS**, including the bulk bar, bulk checkboxes and demo read-only state.
- Live probe with temporary state: two spend approvals plus one decision approval; `ALL` selected the two spend gates, bulk approval resolved both to `approved`, the decision stayed `pending`, and the toast showed `BULK DONE // 2/2`. Real `~/.agent-office` state was not touched.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **250** Python tests and **38/38** logical browser pages.

### Still not 9.8
- The ring cannot add workspaces, edit missions, or batch-resolve decision approvals that require a specific option.
- PR creation still depends on a locally installed and authenticated `gh`.

## [1.42.0] - 2026-12-08

### Added
- **LAUNCH RUN console**: the Star Ring can now start a code run without leaving the big screen. A `＋ LAUNCH RUN` button opens a focused console with workspace, prompt, executor (built-in model or Agent CLI), provider or agent command, optional test command and commit policy. The run is linked to the current mission and starts in an isolated worktree.
- **Start feedback**: on success the console closes, the LIVE model refreshes and the new run is selected automatically; on failure the bridge error is shown and the form stays open for correction.
- **Read-only demo**: the launch button is disabled in DEMO ORBIT, including during initial page load, so a demo screen never opens a writable form.

### Safety
- Launch uses `POST /code/runs` with the browser session header; the bridge still creates a separate worktree and enforces the same workspace/path/test-command rules.
- The star ring does not add workspaces or confirm filesystem paths; those stay in Code Workspace. The console only selects an existing workspace.
- `Escape`, `CANCEL` and clicking the overlay close the console without starting anything.

### Verified
- Python: `python3 -m unittest discover -s tests` → **249 tests**, `OK (skipped=1)`.
- Browser: `starring.html?e2e=1` → **41 checks PASS**, including the launch console wiring and demo disabled state.
- Live probe with temporary state: a temporary Git repo + isolated bridge; the UI opened `LAUNCH RUN`, selected the workspace, used Agent CLI and created a real run that reached `starting → waiting_approval` and was selected in the Star Ring. Real `~/.agent-office` state was not touched.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **249** Python tests and **38/38** logical browser pages.

### Still not 9.8
- The ring cannot add a workspace, resolve approvals in bulk, edit missions or replace the Code Workspace diff/review surface.
- PR creation still depends on a locally installed and authenticated `gh`.

## [1.41.0] - 2026-12-08

### Added
- **Push and PR from the Star Ring**: a committed run now offers `PUSH BRANCH` (`POST /code/runs/<id>/push`, remote `origin`); after a push it offers `OPEN PR` (`POST /code/runs/<id>/pr`, bridge invokes `gh pr create`); once a PR exists the panel shows an `OPEN PR ↗` link instead of a duplicate action.
- **Commit / push / PR status line**: the code detail now states `COMMITTED · <merge> · NOT PUSHED`, `PUSHED · <branch> · PR READY` or `PR OPEN · <url>`, so the delivery stage is visible without opening the Code Workspace.
- **Honest PR failure**: if `gh` is not installed or not authenticated, the bridge error is surfaced as an action failure toast; the UI never marks a PR created locally.

### Safety
- Push uses the workspace's `origin`; the bridge still requires the run to be committed and pushes the run branch from the isolated worktree.
- PR creation only runs after a successful push and validates the resulting `https://…/pull/<n>` URL before exposing it as a link.
- Demo mode keeps the new actions disabled with the same read-only note.

### Verified
- Python: `python3 -m unittest discover -s tests` → **248 tests**, `OK (skipped=1)`.
- Browser: `starring.html?e2e=1` → **40 checks PASS**, including the push action affordance and demo read-only state.
- Live probe with temporary state: a real run was approved and committed through the Star Ring UI, `PUSH BRANCH` produced the branch on a real bare remote, and `OPEN PR` surfaced the missing-`gh` error instead of a fake success. Real `~/.agent-office` state was not touched.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **248** Python tests and **38/38** logical browser pages.

### Still not 9.8
- The ring cannot start a new run, resolve approvals in bulk, edit missions or replace the Code Workspace diff/review surface.
- PR creation depends on a locally installed and authenticated `gh`; without it, the star ring can push but not open the PR.

## [1.40.0] - 2026-12-08

### Added
- **BOSS GATES queue**: the left FLIGHT OPS column now lists up to three pending approvals with type, amount/task and WAIT state. Clicking a row selects the approval and opens the same action panel as the Approval Ring, so operators no longer have to hunt for a hexagon on the canvas.
- **Continue from checkpoint with feedback**: `review` and `blocked` code runs now offer a feedback field and `CONTINUE`. The action calls `POST /code/runs/<id>/continue`, creates a child run from the checkpoint, includes the feedback and existing inline comments in the prompt, and selects the child run after refresh.
- **Stop active runs**: `running` and `queued` code runs now offer `STOP RUN`; the action calls `POST /code/runs/<id>/stop` and lets the bridge/runner report the real final state.
- **Short-screen HUD scrolling**: at `max-height: 820px` the left and right HUD columns scroll as a whole instead of clipping the mission list, selected detail or signal feed; the 1440×900 and 1920×1080 layouts are unchanged.

### Safety
- Continue/stop use the same browser session header and status checks as Code Workspace; demo mode keeps every control disabled with an explicit read-only note.
- Continue feedback is capped at the bridge's 6000-character feedback budget and the child run still inherits the parent's worktree policy, test command and approval binding.
- Stop terminates the real runner process; the UI never marks a run stopped locally before the bridge confirms it.

### Verified
- Python: `python3 -m unittest discover -s tests` → **247 tests**, `OK (skipped=1)`.
- Browser: `starring.html?e2e=1` → **39 checks PASS**, including the BOSS GATES queue and continue/stop action affordances in demo read-only state.
- Live probes with temporary state: a real `waiting_approval` run was continued through the UI with feedback; the child run reached `waiting_approval` with the feedback in its prompt. A second `sleep` run was stopped through the UI and the runner reported `killed`. Real `~/.agent-office` state was not touched.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **247** Python tests and **38/38** logical browser pages.

### Still not 9.8
- The ring cannot start a new run, push a branch, open a PR, resolve approvals in bulk or edit missions.
- It remains a local Canvas 2D view: no WebGL/VR, historical replay or video export.

## [1.39.0] - 2026-12-08

### Added
- **Star Ring control actions**: in LIVE ORBIT, select a pending approval in the Approval Ring to approve or reject it with an optional note and decision option; select a `waiting_approval` code run to run **APPROVE & COMMIT**. Both actions use the same bridge authorization as Mission Control, show an in-flight toast, and reload the mission + code layers after success.
- **Demo stays read-only**: DEMO ORBIT shows the same affordances as disabled buttons with an explicit note, so the screen never pretends a demo approval changed real state.
- **Deep-linkable nodes**: `?select=<id>` selects an approval, code run, task or agent after load; useful for linking from Mission Control or a specific review.

### Safety
- Approval actions call `POST /approvals/<id>/resolve` with the browser session header; decision options keep their real ids.
- Code commit calls `POST /code/runs/<id>/commit`; the bridge re-checks the frozen worktree, base/head and diff hash inside `MERGE_LOCK` before merging. A drift returns an error and the UI shows it instead of optimistically marking the run done.
- Actions never mutate local demo data or the real `~/.agent-office` state in tests.

### Verified
- Python: `python3 -m unittest discover -s tests` → **246 tests**, `OK (skipped=1)`.
- Browser: `starring.html?e2e=1` → **36 checks PASS**, including the approval and commit action affordances and their read-only state in demo.
- Live action probe: an isolated bridge with temporary state, a real pending spend approval and Chromium DevTools clicked `APPROVE`; the approval moved from `pending` to `approved`. Real user state was not touched.
- `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **246** Python tests and **38/38** logical browser pages.

### Still not 9.8
- The ring can resolve approvals and commit waiting code runs, but cannot start, continue or stop runs, edit missions, or resolve approvals in bulk.
- It is still a local Canvas 2D view: no WebGL/VR, historical replay or video export.

## [1.38.0] - 2026-12-08

### Changed
- **Star Ring 2.0 / Deep-Space Observatory**: rebuilt the big screen around one protagonist, three semantic colors, a density budget and on-demand labels. The core is the only maximum-brightness object; agents, couriers, tasks, approvals and cargo recede into instrument steel until they carry state.
- **GitHub cross-comparison first**: studied the top five public works in the category — builderz-labs/mission-control, yeahhe365/Prisma, wickedapp/openclaw-office, jefferysha0627/agent-office-3d and jaredrhod/ai-visualizer — and recorded what was borrowed, what was rejected and where it landed in `docs/STAR_RING.md`. `agentbox` was excluded because it is a desktop GUI/board, not a full-screen visual work.
- **Calm crew rendering**: all eight-armed octopuses share a steel-blue body; identity colors stay in HUD dots and the detail panel. Arms are now Verlet chains with matching segment length, resampled through Catmull-Rom into smooth tapered ribbons instead of angular line segments.
- **Density budget**: web reduced from 16×6 to 12×4, outer event dots from 8 to 4, orbit motes from 28 to 18; completed tasks and shipped code runs collapse into small ticks; the queen crawler and delivery spiders are smaller, and task color survives only on the courier's document packet.
- **On-demand labels**: auto-focus still fills `SYNAPSE DETAIL` but no longer stamps a label across the ring; labels appear on hover/click, and mobile shows only the selected agent's label.
- **Crisp readout after bloom**: the core percentage, `MISSION CORE` and `DATA FLOW` readout are drawn after the bloom pass, so the glow no longer blurs the number.
- **Cooled palette**: HUD identity dots, task tones, gates, nebula, star field and CSS tokens moved from saturated teal/amber/pink/purple to a narrower steel/ice/amber/red system; scanlines stay at `0.045` and the star-ring test now tracks that value.

### Verified
- Python: `python3 -m unittest discover -s tests` → **245 tests**, `OK (skipped=1)`.
- Browser: `starring.html?e2e=1` → **34 checks PASS**; `python3 scripts/browser_suite.py --pages starring.html` → PASS.
- Screenshot: `docs/screenshots/star-ring.png` regenerated from the 1.38 demo view at 1440×900.
- Demo data only; real missions, providers, uploads and code workspaces are not modified.

### Still not 9.8
- The Star Ring remains a read-only situational view: it cannot approve, commit a code run or edit a mission from the canvas.
- It is still Canvas 2D, with no WebGL/VR, historical replay or video export; the live bridge is local-only.

## [1.37.0] - 2026-12-08

### Added
- **Star Ring control-plane layers**: Code Workspace runs now appear as `</>` engineering capsules on a CODE ORBIT, connected to their task/agent with directional uplinks; comments orbit as amber motes, checkpoints appear as ice diamonds, and testing status is shown in the selected run detail.
- **Approval Ring and Cargo Belt**: pending boss approvals become amber hexagonal sentinels with scan lines; mission artifacts become rotating cargo shards on an outer belt. Both are selectable and feed the same HUD as tasks and agents.
- **FLIGHT OPS HUD**: code runs, review count, comment count, cargo count, checkpoint count and a selectable run list are now visible alongside the existing mission telemetry. The signal feed and ticker include code and approval events.
- **Live Star Ring auth fix**: the big screen now sends `X-Agent-Office-Session` with bridge requests, so LIVE ORBIT actually reaches `/missions/overview`, `/missions/<id>` and the Code Workspace endpoints instead of silently falling back to demo.

### Verified
- Python: `python3 -m unittest discover -s tests -v` → **244 tests**, `OK (skipped=1)`.
- Browser: `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round ran **244** Python tests and **38/38** browser pages. `starring.html?e2e=1` runs **34** checks covering code/approval/cargo nodes, HUD rows, live model normalization and all three detail views.
- Demo data only; real missions, providers and uploads are not modified.

### Still not 9.8
- The Star Ring is a read-only situational view: it cannot approve, commit a code run or edit a mission from the canvas.
- It remains Canvas 2D, with no WebGL/VR, historical replay, or video export; the live bridge is local-only.

## [1.36.0] - 2026-12-08

### Added
- **Inline diff review comments**: click an added, deleted or context line in a Code Workspace diff to attach a comment anchored to `file:line` and the old/new side. Comments render under their line, can be deleted, and are stored per run in `~/.agent-office/code-workspaces.json`.
- **Comments feed Continue**: `POST /code/runs/<id>/continue` now includes every inline comment in the child run prompt, after the free-form review feedback, while keeping the prompt within the 12 KB budget. The UI shows the comment count and warns that comments are included.

### Verified
- Python: `python3 -m unittest discover -s tests -v` → **243 tests**, `OK (skipped=1)`; the bridge test covers comment creation, path-escape rejection, prompt inclusion and deletion.
- Browser: `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **38/38** browser pages, including `dev-code.html` line anchors, rendered comment, composer and comment submission.

### Still not 9.8
- Inline comments are local, per-run notes, not threaded GitHub review comments with replies/resolution or multi-user identity.
- There is still no per-tool rewind, interactive PTY, app preview, remote/mobile, multi-repo or workflow DSL.

## [1.35.0] - 2026-12-08

### Added
- **Checkpoint / continue for Code Workspace**: a waiting or failed run can be snapshotted into a hidden Git ref (`refs/agent-office/checkpoints/<run>`) without staging the real index or changing the approval hashes. The operator can add review feedback and start a new run from that checkpoint; the new run shows only the incremental diff and keeps the same mission/task, executor, test command and permission policy.
- **Review feedback in the run drawer**: the Code Workspace detail now exposes a feedback box and **Continue with feedback** action. The backend stores the checkpoint commit/ref and links the parent run to its continuation.

### Fixed
- **Live output now appears while the agent is still running**: the runner reads with `read1()` instead of `read(4096)`, so a small first line is not held until 4 KB or process exit makes the “LIVE OUTPUT” panel look dead.
- **Review feedback is no longer truncated away**: continuation reserves the feedback budget before trimming a long parent prompt, so a 12 KB task brief cannot silently drop the operator's requested change.
- **Continued auto-policy runs still auto-commit**: `/code/runs/<id>/continue` passes the auto-commit callback through, matching the policy shown in the UI.
- **Checkpoint/continue works after an agent commits its own work**: a clean worktree with `HEAD` ahead of the run base is treated as checkpointable instead of returning `no_changes`.

### Verified
- Python: `python3 -m unittest discover -s tests -v` → **243 tests**, `OK (skipped=1)`; the bridge test covers live-log timing, checkpoint creation, feedback preservation with a 12 KB parent prompt, continuation after an agent commit, and auto-policy inheritance.
- Browser: `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; each round **38/38** browser pages, including `dev-code.html` feedback/continue and the mobile chat layout check.
- The checkpoint uses a throw-away Git index, so the original run's real index, porcelain and approval hashes stay unchanged.

### Still not 9.8
- Checkpoints are per review step, not per native tool turn; there is still no interactive PTY, inline line comments, app preview, remote/mobile, multi-repo or workflow DSL.

## [1.34.0] - 2026-12-08

### Added
- **Live agent output in Code Workspace**: `runner.py` now tees the agent subprocess output to a per-run log while still collecting the same bytes as `agent_output` evidence. `GET /code/runs/<id>` returns `logTail`, and the run detail panel polls it while the run is active, showing the actual agent/tool output before the run finishes instead of only a status spinner.
- **Bounded live-log safety**: the endpoint returns only the last 24 KB, the UI caps rendering at 24 KB, and the evidence copy remains capped at 160 KB; logs live under the run directory and never enter the repository.

### Verified
- Python: `python3 -m unittest discover -s tests -v` → **243 tests**, `OK (skipped=1)`; the bridge test asserts `logTail` contains the agent output.
- Browser: `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; **243** tests and **38/38** logical pages per round; `dev-code.html` verifies the live-output block.
- No provider keys or real `~/.agent-office` state are used by the tests.

### Still not 9.8
- Live output is a polled tail, not a PTY/terminal with stdin, resize, or command approval. App preview, inline diff comments, checkpoint/rewind, remote/mobile, multi-repo and workflow DSL remain open.

## [1.33.0] - 2026-12-08

### Added
- **Mission ↔ Code Workspace loop**: task drawers now expose **Code run**; the run carries `missionId/taskId`, moves the task to in-progress, and after commit/push writes a structured report back to the task and moves it to review. The operator still accepts the task in Mission Control, so code execution and the existing approval gate share one source of truth. Code Workspace runs also show the task context and refresh the mission after actions.

### Verified
- Python: `python3 -m unittest discover -s tests -v` → **243 tests**, `OK (skipped=1)`; the bridge integration test now asserts the code run writes a review report back to its task.
- Browser: `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; **243** tests and **38/38** logical pages per round.
- `scripts/check.sh` and smoke suite pass; no provider keys or real `~/.agent-office` state are used.

### Still not 9.8
- The mission loop is now connected. Live terminal, app preview, inline diff comments, checkpoint/rewind, remote/mobile, multi-repo and workflow DSL remain open; 9.8 is still the target.

## [1.32.0] - 2026-12-08

### Added
- **Built-in real code generation**: Code Workspace now has a native executor that does not require an installed coding-agent CLI. `native_coder.py` calls the configured OpenAI-compatible model (NVIDIA NIM by default) in a bounded tool loop with `list_files`, `read_file`, `search`, `write_file`, `run_tests` and `finish`; it edits only the isolated worktree, then the existing runner collects the real diff, agent output and test evidence. The UI lets users choose **Built-in model** or **Custom agent CLI** per run.
- **Native generation tests**: unit tests verify real file writes and path-escape rejection against a fake provider; a bridge integration test starts a native run, generates `native.txt`, captures agent output and stops at human review. A real NVIDIA NIM run was also exercised locally to create `hello.py` in a throw-away worktree.
- **Productivity gap review**: compared Vibe Kanban, Claude Squad, OpenHands Agent Canvas, goose, Cline and T3 Code; documented adopted capabilities and remaining gaps in `docs/CODE_WORKSPACE.md` (live terminal, app preview, inline diff comments, checkpoints, remote/mobile, multi-repo, workflow DSL, source-host integrations).

### Fixed
- **Code Workspace required a CLI before it could generate anything**: the previous version could orchestrate an Agent command but could not edit code on a machine with only a model key. The native executor closes that dead end while keeping the same evidence and approval gates.
- **Agent output was missing from run evidence**: `runner.py` now stores bounded agent stdout as `run_evidence(agent_output)`, and the Code Workspace detail shows it beside the diff and test output.

### Verified
- Python: `python3 -m unittest discover -s tests -v` → **243 tests**, `OK (skipped=1)`; new native-coder and bridge integration tests pass.
- Browser: `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; every round ran **243** Python tests and **38/38** logical browser pages, including `dev-code.html` and feature-drawer entry.
- `scripts/check.sh` and the shell/Python syntax checks include `native_coder.py`, `runner.py`, `agentdb.py`, `code_workspace.py` and the new test.
- Real provider smoke: configured NVIDIA NIM generated `hello.py` with an `add(a, b)` function in a temporary worktree; no API key was written to the repository or logs.

### Still not 9.8
- Built-in generation is a bounded tool loop, not a full IDE agent: no live PTY terminal, app preview browser, inline diff comments, checkpoint/rewind, multi-repo projects, remote/mobile clients, source-host account integrations or T3-style workflow scripts. 9.8 remains the target, not a claim.

## [1.31.0] - 2026-12-08

### Added
- **Code Workspace**: a local Git worktree control plane for coding agents, inspired by the best parts of T3 Code. Register an absolute local repo path, run a configurable agent command in an isolated `ao/cr-*` worktree, review the diff and test evidence, then commit, push the feature branch, or open a GitHub PR when `gh` is authenticated. Every run keeps the source checkout untouched; the existing runner remains the authority for the four gates, receipt hashes and worktree freeze. The new panel exposes workspace/run lists, prompts, command/test fields, diff and test output, review/auto-commit policies, stop, commit, push and PR actions. Added `code_workspace.py`, `src/code-workspace.js`, `code-workspace.css`, `dev-code.html`, `docs/CODE_WORKSPACE.md` and bridge/UI tests.
- **T3 Code comparison**: documented the capabilities adopted and the remaining gaps (remote/mobile clients, multi-repo projects, embedded terminal/browser, workflow DSL, source-host account integrations and per-provider native permission protocols) in `docs/CODE_WORKSPACE.md`, so the product does not claim parity it has not built.

### Fixed
- **Worktree runs no longer lack an operation surface**: `runner.py` already collected worktree evidence and `merge_run` could commit, but there was no browser path to register a repo, start a run, inspect the diff, push the branch or open a PR. The Code Workspace endpoint and panel now connect those pieces without changing the evidence rules.

### Verified
- Python: `python3 -m unittest discover -s tests -v` → **240 tests**, `OK (skipped=1)`; new bridge tests cover worktree isolation, diff and agent-output evidence, review commit, auto-commit and push to a local bare remote.
- Browser: `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; every round ran **240** Python tests and **38/38** logical browser pages, including the new `dev-code.html`.
- `bash scripts/check.sh` passes with the new module, panel, CSS, docs and self-check page; no provider keys or real `~/.agent-office` state are used by the tests.

### Still not 9.8
- The Code Workspace closes the local worktree/diff/commit/push/PR gap. Remote/mobile control, multi-repo projects, embedded terminal/browser, T3-style workflow scripts, native per-provider permission protocols and source-host account integrations remain open. 9.8 is still the target, not a claim.

## [1.30.0] - 2026-12-07

### Added
- **NVIDIA NIM as the default model**: a first-class OpenAI-compatible provider at `https://integrate.api.nvidia.com/v1` with `minimaxai/minimax-m3.1-flash`, `NVIDIA_API_KEY` / `NVIDIA_NIM_API_KEY` / `NVAPI_KEY` detection, a Default badge, first-run default-model card, and preferred selection in AI setup, onboarding and real-mode local-AI missions. Keys remain in the local `~/.agent-office/providers.json` (0600) and are never committed or returned to the browser.
- **ClawChat history and identity migration**: `migrate-clawchat.sh` and `clawchat_migrate.py` import ClawChat groups, DMs, members and full message history with original ids and timestamps; create stable `cc-*` external-agent profiles; adopt an imported profile with a one-time pairing code so the same agent returns to its original conversations; expose `agent_office_read_messages` over MCP for incremental reads; and keep imported chats from automatically answering under an agent name. `agent_office_connect.py` provides an optional heartbeat/poll loop that never fabricates replies. Import is idempotent and reads only the local ClawChat mirror, never access tokens, balances or keys. Documented in `docs/CLAWCHAT_MIGRATION.md`.
- **10-second promo video**: `docs/media/agent-office-10s.mp4` (1920×1080, H.264 + AAC stereo, 30 fps, 10.00 s) with an original synthesized soundtrack, four camera beats, kinetic lower-thirds, a courier-growth telemetry card and a local poster. Embedded at the top of both READMEs. It uses demo Star Ring data only; no real mission or agent data is recorded.
- **Full three-round check**: `scripts/deep-check.sh` starts an isolated bridge, runs the repository checks, all 238 Python tests and every one of the 37 logical browser self-check pages, resets state between rounds, and repeats three times. `scripts/browser_suite.py` can now target an already-running app origin, and `serve.py` exposes dev pages plus session-aware fetches only under `AGENT_OFFICE_DEV=1`. Added `dev-onboarding.html` to exercise the real first-run guide and sample task.
- **Workflow ownership regression test**: standby scopes now include the task key, and a unit test keeps two idle agents with the same standby title from producing duplicate file-ownership scopes.

### Fixed
- **False “bridge offline” in Tools after launch**: the local bridge serialises state behind one lock; a populated mission/event store can make `/agents` take longer than the old 2.6s timeout. External requests now allow 12s, a successful `/health` keeps the bridge marked online even if one data request is slow, and the Tools panel auto-retries and offers a “重新连接” action instead of staying on a stale error. Homepage and company SSE streams now include the browser session token, removing repeated 401s.
- **Mission snapshots could race autorun**: `MissionStore.get_mission` now takes the store lock, so a poll cannot return `autoRun=done` with a task still showing `review`. This was exposed by the third full-check round under load.
- **First-run onboarding was too complex to finish**: the auto-opened guide was an eight-card wall of technical terms, direct-opening `index.html` silently left the bridge offline, and AI setup failed with a bare “Failed to fetch”. The guide is now three primary steps with one-click “send a sample task”; direct file mode shows a persistent “本地文件 · 仅演示” chip, an offline card with the exact `./start.sh` command, and a “先用演示” path. AI setup explains the missing bridge instead of failing silently. Real mode now offers “用本机 AI 开始”: a configured model becomes a managed local agent, opens the mission form, and real-only mission creation no longer dead-ends on “connect an external agent first”. External agents remain optional and advanced. README and `docs/GUIDE.md` now state that direct-open is demo-only and local AI is the recommended first real path.
- **Promo was silent and effectively one shot**: the first promo shipped without an audio track and with a single continuous Star Ring capture. It is now re-cut into four scenes with an original 120 BPM cue (no samples, no licensing), animated progress/telemetry, and a verified AAC track. Chrome's decoder reports decoded audio bytes and 300 video frames; `tests/test_promo_media.py` fails if a future replacement drops either track or breaks fast-start metadata.

### Verified
- Python: `python3 -m unittest discover -s tests -v` → **238 tests**, `OK (skipped=1)`; the skipped test is environment-dependent. This includes the new ClawChat import/adoption and connector tests.
- Browser: `ROUNDS=3 JOBS=2 bash scripts/deep-check.sh` → **3/3 rounds passed**; every round ran **238** Python tests and **37/37** logical browser pages (34 dev pages with `dev-pixi` expanded, plus Star Ring), including `dev-onboarding.html`. The run uses a temporary state directory and a separate bridge/static server.
- No API keys, provider config, real `~/.agent-office` state or real ClawChat conversations are used by the automated tests; test state is created in throw-away directories.

### Still not 9.8
- This release improves first-run usability, the default model path and conversation migration. It does not claim 9.8: public-key/third-party identity, a native Windows sandbox, remote multi-tenant identity, independent load/security review and the remaining roadmap items are still open.


## [1.29.1] - 2026-12-01

### Fixed
- **Static version badge**: the baked fallback in `index.html` now matches the release (`v1.29.1`); `serve.py` already injects the runtime version, but static hosting and offline opening no longer show the old `v1.28.0` badge. Asset cache queries are bumped with it.

## [1.29.0] - 2026-12-01

### Added
- **Mission delivery package**: artifact assembly now normalizes paths, chooses the newest/substantial version per path, skips secrets/traversal, separates boss source files and the workflow contract, and generates `DELIVERY.md` / `MANIFEST.json` plus run hints. Mission Control shows ready/partial/empty, file/task/agent/code counts, entry points and warnings; `GET /missions/<id>/delivery.zip` streams the assembled project. Browser download links now append the session token so they no longer return 401.
- **Corrected the product boundary**: the e-commerce sample was mistakenly surfaced as a left-rail/command-palette/feature-drawer module with a bridge launcher. It is now unlisted and documented as a standalone sample deliverable, not an Agent Office capability. Also fixed the guide’s outdated “Token cap” copy, clarified legacy missions as `LEGACY · V2.0 OFF`, and formatted old JSON-in-string report risks/evidence as readable text.
- **Shop Ops sample deliverable (not a platform feature)**: a standalone local web app under `examples/ecommerce-ops/` with SQLite persistence, selection scoring, 5-screen detail editor/live preview, content drafts, campaign planning, first-week review + CSV, price approvals, callback retry, SHA-256 audit chain and read-only reconciliation. Start: `python3 shop-ops/server.py --open` → `http://127.0.0.1:8790`.
- **Rejected spend gates no longer stop the mission**: rejected spend/login/authorization approvals mark only the dependent task blocked and continue the remaining auto-run with a fallback instruction (spend → zero-budget/organic). A rejected decision still pauses for a new direction. Added `test_rejected_spend_gate_continues_other_tasks`.
- **Star Ring cinematic pass**: offscreen two-layer bloom; three tilted gyro rings, vertical light axis, moving nebula/aurora, foreground bokeh and orbital trails; accretion disk, radar sweep, glass agent shells, tapered tentacles with sucker rings, gradient links, arrival flares, and a larger spider queen; HUD panels get layered corner/edge lighting. References: DataV, iDataV, 3d-force-graph, Vanta, WebGL-Fluid-Simulation and three.js UnrealBloomPass (design only, no new runtime dependency).
- **Star Ring motion and light pass**: four crawling spiders with an 8-leg alternating gait, draglines and soft glow; the agent hybrid legs now animate with task status; multi-packet comet trails on every link, 16 spoke streams, 6 web rings, 3 inner orbit lanes and a visible `DATA FLOW N PKT` counter; ambient light volume, core halo/waves, rotating ring light and soft sweep; scanlines/vignette softened for a calmer read. Updated demo screenshot and added self-test checks.
- **Default Multi-Agent Workflow v2.0**: every new mission now gets G0–G8 stages, task cards (goal/inputs/outputs/A-B-C permissions/success/non-goals/stop conditions), a downloadable contract, dependency waves (≤ 5 per wave), file ownership, a non-author verifier per task, G0–G8 gates and standard checks. The bridge injects the standard into execution prompts, enriches verification with author/verifier identity, and writes each task's deliverables into `uploads/task-<taskId>/`. Mission Control shows the standard panel, task cards, stages, waves and verifier; legacy missions are marked as not migrated. Added `workflow.py`, `docs/WORKFLOW.md` and `tests/test_workflow.py`.

- **Star Ring biological simulation**: each Agent is now an octopus with eight Verlet-constrained tentacle chains (distance constraints, muscle-wave targets, tapered segments, sucker rings, mantle breathing and chromatophore pulses). Spider couriers use an alternating-tetrapod central pattern generator with stance/swing foot planting and two-bone IK; they carry glowing document packets, grow longer legs/body and speed up with mission completion. Hover/click shows the from/to Agents, size and speed multipliers. The screenshot and `docs/STAR_RING.md` were updated; `starring.html?e2e=1` now runs **21** checks.
- **One-command global check**: `scripts/global-check.sh` runs repository/syntax checks, the full Python suite, `src/*.js` syntax (auto-detects user-local Node), a 13-page browser smoke including Star Ring E2E, and shell entrypoint syntax. `--no-browser` and `REQUIRE_BROWSER=1` are supported; the command never uses provider keys or network.
- **Delivery verification surface**: the delivery package summary, `MANIFEST.json`, `DELIVERY.md` and Mission Control now show task verification and automated-test counts instead of only file counts. Reruns merge previous artifacts so a partial repair cannot delete the rest of the project; frontend/deploy prompts receive the backend's real `/api` paths.

### Fixed
- **Mission overview text collapsed into a vertical column**: the copy-message icon reused the `.mission-copy` class, whose 17×17 button rule overrode the overview paragraph style. The button is now `.mission-copy-btn`, so goals, acceptance, non-goals and constraints render normally.
- **Node 22+ test output was ignored**: `execution._parse_counts` and `runner.parse_test_output` only recognised the TAP reporter (`# tests` / `# pass`); Node 22+ and Node 26 print the spec reporter (`ℹ tests` / `ℹ pass`), so counts were empty and the G3 "a real test case passed" gate rejected a green suite. Both parsers now accept TAP and spec output, covered by `tests/test_runner.py` and the executor tests.
- **The test suite wrote into the real `~/.agent-office`**: `bridge` resolves `STATE_DIR` / `PROVIDERS_FILE` / `MISSION_STORE` at import time, and several test modules imported it before any isolation env existed, so provider temp files and missions landed in the live state directory (and any write-restricted environment failed). `tests/_bootstrap.py` now creates one throw-away state directory before the first bridge import; leaked `MISSION_STORE` overrides are restored, and `tests/test_isolation.py` guards the invariant.
- **macOS sandbox availability was overstated**: `execution.available()` only checked that `/usr/bin/sandbox-exec` exists, so a nested sandbox failed with `sandbox_apply: Operation not permitted` instead of reporting `unavailable`. A functional seatbelt preflight now gates availability and capabilities, still without an unsandboxed fallback.
- **Syntax check no longer writes `.pyc`**: `scripts/check.sh` compiles in memory, so read-only checkouts and an unwritable `PYTHONPYCACHEPREFIX` no longer turn a passing syntax check into `PermissionError`.
- **Provider override writes stay on one filesystem**: the atomic temp file now lives next to `PROVIDERS_FILE`, so an overridden providers path cannot break `os.replace` across filesystems or leak into `STATE_DIR`.
- **Update check on a read-only app root**: the `canApply` assertion moved to its own test that skips when the app directory is not writable; the bad-token and manual-update assertions still run.

### Added
- **Star Ring big screen**: `starring.html` is a full-screen mission view that combines octopus arms, spider silk and a neural web around a rotating mission core. Agent nodes are octopus/spider hybrids; tasks, dependencies, approvals and recent activity become orbital nodes and flowing synapses.
- **Open or demo data**: the page reads `/missions/overview` and `/missions/<id>` when the local bridge is available and falls back to an explicitly labelled demo orbit. A topbar toggle switches source; mission list selects a live mission. Screenshots and browser checks use demo data only.
- **Interaction and resilience**: click agents/tasks/gates, drag to orbit, wheel zoom, pause, reset, fullscreen, keyboard shortcuts, responsive HUD, reduced-motion static rendering, `?e2e=1` self-test and `?still=1` screenshot mode. No external image, font or CDN request.

### Verified
- `tests/test_starring.py`: **8** checks (page/source files, local-only assets, app entry links, model exports, serve allowlist, self-test hook, delivery-courier wiring, Star Ring biological simulation).
- `starring.html?e2e=1`: **21/21** checks PASS (model, agents, tasks, links, HUD, canvas pixels, source label, octopus tentacle chains, delivery spiders, silk routes; no runtime exception); browser suite `--pages starring.html` PASS.
- Live validation used a temporary bridge and state clone; original missions were not modified. Demo screenshot is in `docs/screenshots/star-ring.png`.
- Star Ring-specific tests pass; the full local suite still includes the slow Pixi fallback browser test and was not re-run as a single claim in this change.
- Test isolation + parser fixes: **220** Python tests pass; `REQUIRE_BROWSER=1 bash scripts/global-check.sh` → **5 passed / 0 failed / 0 skipped** (`RESULT: PASS`); the real `~/.agent-office` stayed byte-identical before and after the suite.
- Read-only checkout: bridge tests **50/50** pass with the `canApply` check skipped; `PYTHONPYCACHEPREFIX=/dev/null/nope bash scripts/check.sh` exits **0**.
- Local release gate on 2026-12-01: Node **v26.13.1**, Chromium **160.0.8156.0**, **220** Python tests pass, **13/13** browser smoke pages pass, `REQUIRE_BROWSER=1 bash scripts/global-check.sh` → **5 passed / 0 failed / 0 skipped** (`RESULT: PASS`).

### Still not 9.8
- This is a local Canvas 2D big screen, not WebGL/VR or a video wall. No historical replay/recording, no remote multi-tenant display, and live data requires the local bridge/session and allowed 5173/5174 origin.

## [1.28.0] - 2026-11-28

### Added
- **Product mark and complete install identity**: a new pixel mark — a teal A-shaped office roof, three agent pixels at a desk, an amber crossbar and a completion check — plus a pixel wordmark and the line **SEE THE TEAM. SHIP THE WORK.** All artwork is bundled locally; the runtime makes no external image or font request.
- **Every install surface**: SVG favicon + 16/32/48 PNG + `favicon.ico`; 180px Apple touch icon; PWA `site.webmanifest` with 192/512 `any` and 512 `maskable` icons, plus a network-only service worker so the manifest is installable without caching stale UI; 1200×630 Open Graph/Twitter card; macOS `AppIcon.icns` and a 10-size iconset; Windows ICO; `agent-office-logo.svg` / PNG lockup.
- **Header and boot branding**: the top-left 3×3 block placeholder is replaced by the 36px mark, and the boot sequence now opens with the 64px mark. Both respect reduced-motion settings; the mark is scoped to the header so external-agent glyph styling is untouched.
- **macOS installed-app icon**: Chromium-based bundles can keep using their `Assets.car` `AppIcon` when `CFBundleIconName` is set. `scripts/install-macos-icon.sh` writes a unique `AgentOfficeIcon.icns`, sets `CFBundleIconFile=AgentOfficeIcon`, removes `CFBundleIconName`, re-signs ad-hoc and refreshes LaunchServices/Dock. Runtime `NSWorkspace` icon was verified after the change.
- **Brand guide and build pipeline**: `docs/BRAND.md` documents the concept, palette, clear-space/size rules, install surfaces and replacement steps. `scripts/build-icons.sh` + `scripts/render-svg.py` regenerate every raster/ICNS/ICO asset on macOS with Chromium; generated assets are committed, so users need no build step.
- **Verification**: `tests/test_branding.py` checks 19 brand/install files, PNG dimensions, manifest icon resolution, index favicon/Apple/PWA/OG/Twitter metadata, root favicon parity, remote-reference absence, ICNS/ICO containers and iconset sizes. `dev-brand.html` is a new browser self-check included in the smoke suite. Both READMEs now show the lockup.

### Verified
- Python: **139** tests pass (1 Node test skipped because Node.js is not installed on this machine).
- Browser: **29/29** pages pass, including the new `dev-brand.html`; smoke subset **6/6**. The `dev-ai-setup` UI check was made deterministic when the shared bridge has no real provider configured.
- `scripts/check.sh` passes; header and boot screenshots verified in night and day themes at 1440px and 520px widths; icon sizes verified 16–1024; installed macOS icon verified through `NSWorkspace` after removing the stale asset-catalog override.

### Still not 9.8
- This release closes the missing product identity/install surfaces, not the production gaps: public-key identity, native Windows sandbox, multi-tenancy, streaming/durable checkpoints, bridge modularization, accessibility/load/security audits, automatic vendor price updates and independent evaluation remain open. The current self-score remains **8.8 console / 7.7 production**; 9.8 is the target, not a claim.

## [1.27.0] - 2026-11-28

### Added
- **Provider price tables and real cost accounting**: AI setup can store optional input/output prices per 1M tokens and a currency per provider. The bridge computes cost from the provider's actual token counts after each response and stores it on the model-call ledger. DeepSeek ships a preset checked 2026-11-28 from the official page: Flash/Pro cache-hit, cache-miss, output, peak/off-peak windows; cached tokens are parsed from provider usage. Usage shows cost statistics/rows/details; mission evaluation shows model cost, per-task cost and per-agent actual cost. Missing price tables render `—`, not zero; mixed currencies render `MIXED`.
- **Signed MCP requests**: agents receive a one-time 32-byte signing secret on creation/claim. `X-Agent-Timestamp` + `X-Agent-Signature` sign the exact JSON-RPC body with HMAC-SHA256. Valid signatures mark evidence receipts `identityBasis: agent-hmac` and `identityVerified: true`; missing signatures remain self-declared, while invalid/expired/replayed signatures are rejected. Secrets can be rotated with `POST /agents/<id>/signing-key`; the UI exposes a signing-key action and never puts the secret in public agent data, browser storage or exports.
- **Linux sandbox preflight**: bubblewrap is tested with a real namespace probe; if user namespaces are unavailable the result is `unavailable`, not a fake test failure or unsandboxed fallback.
- **State hardening**: `bridge-state.json` is now written atomically with mode `0600` because it contains per-agent signing secrets.
- **Validation fixes**: real pytest execution exposed a venv-symlink runtime-root bug; GitHub Actions Python 3.11 exposed unittest absolute-path/hyphenated-workspace issues; Linux bubblewrap exposed a writable `/tmp`. All are fixed with regression coverage.
- **Restart recovery**: bridge startup marks auto-run/discussion states left `running`/`queued` as interrupted instead of leaving the UI stuck. Model work is not blindly restarted (to avoid duplicate spend); the mission can be resumed explicitly.
- **Real validation**: a temporary state clone ran one real provider task (512/5165 tokens, 10 artifacts), produced a valid evidence receipt with a validation price table cost of 0.010842 USD (DeepSeek Flash official reference: 0.0031758 off-peak / 0.0063516 peak, cache-miss), and a real pytest sandbox run found 3 passed / 3 failed model-generated tests. See `docs/VALIDATION_1.27.md`.

### Verified
- Python: **129** tests pass (1 Node test skipped because Node.js is not installed on this machine).
- **CI green**: full Python 129 tests; Linux bubblewrap 19 tests (including Node `node --test`, `/tmp` read-only); Windows compatibility; browser smoke. Locally `dev-missions.html`: **134** checks, `dev-demo-mode.html`: 88 checks, browser runner: 28/28 pages.
- Cost is user-supplied and does not include cache/batch discounts or taxes. Replay protection is in-memory and resets on bridge restart.
- Still not 9.8: HMAC is not public-key/real-world identity, whole-file evidence rollback is not prevented, Windows has no sandbox backend, Linux is not exercised on this machine, and model prices are not fetched automatically.

## [1.26.0] - 2026-11-28

### Added
- **Cross-platform test executor**: `execution.py` now requires a real sandbox backend (macOS `sandbox-exec`, Linux `bubblewrap`) and reports `unavailable` instead of silently running unsandboxed. It supports Python `unittest`, Python `pytest` when installed, Node `node --test` (Node >= 18), and an allowlisted custom test command. Network is denied, home reads are denied, only a throw-away workspace is writable, host secrets are stripped, output is bounded, and the process group is killed on timeout.
- **Sandbox escape tests**: real tests attempt outbound connections, home-directory reads, `/tmp` writes, host-secret inheritance, traversal names, symlinks, oversized output and timeouts; all are blocked or bounded as expected.
- **Evidence receipts**: every report creates an HMAC-SHA256-signed receipt with the report hash, artifact SHA-256s/sizes, sequence number, previous hash and key id. `evidence.py` verifies the payload, signature, hash chain, log head, current report and current files. The UI adds **证据回执 / 验证回执 / 导出 JSON** and labels the result honestly: local tamper evidence, not external identity and not rollback-proof.
- **MCP deliverables**: `agent_office_upload_deliverable` lets an external MCP agent attach a text file to its task; `agent_office_report_task` accepts `artifactIds`, and the evidence receipt hashes them. External identity remains self-declared (`mcp-header`, not verified).
- **Executor UI**: task cards show the sandbox backend, runner, command, timeout/truncation flags and a custom test-command field. `POST .../run-tests` accepts an optional `command`.
- **Capabilities endpoint**: `GET /execution/capabilities` exposes backend/runtime/limits and why a runner is unavailable.

### Changed
- Evidence and verification are separate: a task can be file-verified but have no receipt, or have a valid receipt with a changed report; both are shown independently.
- Discussion thread shutdown is defensive when a mission is deleted while a model call is in flight; `set_discussion` is lock-protected.

### Verified
- Python: **114** tests pass (1 Node test skipped because Node.js is not installed on this machine), including evidence-chain tamper tests and executor isolation tests.
- `dev-missions.html`: **132** checks pass; `dev-demo-mode.html`: 88 checks pass; browser runner: **28/28** pages.
- macOS seatbelt execution was exercised on this machine. Linux bubblewrap is implemented but not exercised on real Linux here; Windows returns `unavailable`.
- Still not 9.8 and still not an external-attestation platform: external identity signatures, rollback-proof evidence, model price/cost accounting, multi-tenancy and bridge modularization remain.

## [1.25.0] - 2026-11-28

### Added
- **Cinematic real-mode transitions**: mission start, boss-approval pause and mission-complete now play a stage briefing with crew logos, task progress and a scanline overlay. The first demo load plays a Sprint 01 briefing with the product promise.
- **Live collaboration network**: real agents draw routed, animated data links to the whiteboard/meeting room/boss office, with flowing beads and status-coloured nodes; the current agent gets a moving floor spotlight.
- **Office ambience**: dust, light shafts, pendant lamps, monitor bloom, coffee steam, screen chart animation, whiteboard scanline, room-state pulses, a roaming cleaner robot and character-held props (laptop, paper, cup, tablet, warning badge, celebration sparks).
- **Real artifact diffs**: task runs now compute actual added/modified/removed files and line counts from previous artifacts, storing unified diff previews; Mission Control renders the evidence.
- **Opt-in sandboxed tests**: a task can run generated Python `unittest` suites under macOS `sandbox-exec` with network denied, home-directory reads denied and a temporary workspace. Exit code, duration and output are stored as evidence; it is never automatic and is not a general-purpose sandbox.
- **Task completion pulse**: completed tasks trigger a +N TASK stage pulse and a short lighting wash.
- **Positioning**: "看见 AI 团队，把事做完。" is used on the boot screen, topbar, real-mode cover and page title, with the proof line "谁在干 · 干到哪 · 交付了什么".
- **Next action**: when no mission is active, the real board shows a next-step card with the latest mission, progress, open/new-mission actions and an AI setup shortcut when needed.

### Changed
- Stage whiteboard and meeting screen now show real mission state; the wall clock follows local time in real mode.
- Delivery verification now clears stale evidence when a task is rerun, and attaches fresh evidence before the completion gate.
- The “重新交付” action is wired to the existing rerun endpoint and refreshes task evidence.

### Verified
- Python: 82 tests pass, including artifact-diff, verification-engine and sandbox-execution tests.
- `dev-missions.html`: 125 checks pass, including verification, diff and test-run UI.
- `dev-demo-mode.html`: 88 checks pass, including cinema, collaboration web, spotlight, ambience and completion states.
- Browser E2E runner: 28/28 `dev-*.html` pages pass.
- Still not a general sandboxed code-execution platform and not externally attested; the opt-in Python test sandbox is deliberately narrow.

## [1.24.0] - 2026-11-28

### Added
- **Positioning line**: the product now says what it is on first paint and in the topbar: **“看见 AI 团队，把事做完。”** (“Watch an AI team get work done.”), with the proof line “谁在干 · 干到哪 · 交付了什么”. The boot screen, real-mode cover and page title use the same promise.
- **Delivery verification**: `verification.py` produces local evidence for generated task files — existence, size, SHA-256, placeholder rejection, JSON parsing, Python compilation, JavaScript syntax (`node --check` or macOS JavaScriptCore), Shell (`bash -n`), HTML parsing and CSS brace checks. The result is shown in Mission Control and can be run on existing tasks with `POST /missions/<id>/tasks/<taskId>/verify`.
- **Honest completion gate**: auto-run now stops and blocks a task when verification fails; it never marks a task done with missing, empty, placeholder or syntactically invalid deliverables. Passed/presence-only tasks are labelled instead of being presented as fully verified.
- **Browser E2E runner**: `scripts/browser_suite.py` serves the repo, runs the `dev-*.html` pages in headless Chromium in parallel, parses PASS/CLEAN/TRACE/DEBUG results and returns a non-zero exit on failure. CI now runs a no-bridge smoke subset via `browser-actions/setup-chrome`.
- **Remote trust boundary**: non-loopback bridge binding is refused unless `BRIDGE_ALLOW_REMOTE=1` and `BRIDGE_TOKEN` are set. Remote clients must send the token; loopback keeps zero-config. Host/Origin gates remain. Optional `BRIDGE_TLS_CERT`/`BRIDGE_TLS_KEY` enables TLS 1.2+ for remote deployments.

### Fixed
- **“重新交付” button**: the UI called `rerunTask`, which did not exist. It now calls the existing `/missions/<id>/tasks/<taskId>/rerun` endpoint, shows progress/failure, and refreshes the task.
- **External provenance**: task verification panels explicitly label external-agent reports as self-reported until locally checked.
- **Trace honesty**: Trace Lab is labelled `DEMO TELEMETRY`.

### Verified
- Python: 78 tests pass, including 6 verification-engine tests and verification persistence/revision.
- `dev-missions.html`: 123 checks pass (verification UI/endpoint and rerun method included).
- `dev-demo-mode.html`: 83 checks pass (positioning line and real panel promise included).
- Browser E2E runner: all 28 `dev-*.html` pages pass; CI smoke subset passes with no bridge running.
- Delivery verification on the existing “实现与技术方案” task: 21 syntax checks passed, 3 runtime/presence checks skipped, 0 failed; the UI records hashes and the “tests not executed” limitation.

## [1.23.0] - 2026-11-27

### Added
- **Real business event feed**: `GET /missions/overview` now returns up to 60 real office events built from task status changes, approvals, deliverables, discussions and model calls. Deleted/archived missions are excluded. The real-mode LIVE FEED renders them with kind filters (全部/任务/交付/模型/审批), real timestamps, actors and deep links.
- **Real mission focus board**: an active mission now fills the REAL BOARD with 进行中 / 评审中 / 待开始 / 已完成 groups, assignees and per-task progress. Recent deliverables are listed below the mission list with direct Mission Control links.
- **Real office choreography**: external agents now share the demo character visual language (aura, ring, badge, nametag, logo, paper speech bubble, progress bar) and a full state machine: routed walking, work typing, review, coffee, group-message replies, whiteboard/deck checks, meeting seats, boss approvals, ship-it celebration and confetti.
- **Idle life**: when no mission is running, agents rotate between desk review, coffee, lounge, quiet corners and office patrol. Bubbles use real completed task titles, artifact names and delivery context instead of fabricated chat.
- **Live presence**: real mode shows a local LIVE clock, "可调度" instead of a dead "0 在线", full-brightness ready agents, and per-agent task/status in the team rail.

### Changed
- Real-mode stage whiteboard now shows the focused real mission, completion count, live day marker and progress instead of the demo scenario.
- The redundant stage note is suppressed once real missions exist; the topbar Real panel and Mission Center remain available.
- Real agent movement uses the same obstacle/hub path graph as the demo so characters route through aisles instead of walking through furniture.
- Real feed header is now LIVE FEED with a real-event subtitle; the demo-off clock pill is kept and shows local time.
- Version 1.23.0 cache-busts all CSS/JS assets.

### Verified
- `dev-demo-mode.html`: 80 checks, including real working bubble/progress, mission focus board, meeting speaker, waiting-boss state, celebration confetti and idle life.
- Python: 71 tests pass, including real activity feed extraction and archived-mission exclusion.
- Browser: all 28 `dev-*.html` pages pass (24 PASS, 2 CLEAN, trace and path debug).

## [1.22.0] - 2026-11-27

### Added
- **Token estimate plan**: new missions no longer ask for a token cap. The form shows the per-task estimate plan, and Mission Control’s Eval tab shows estimated input, output, total and per-task estimates.
- **Context insight**: each mission detail now reports base brief/acceptance chars, files and chars, memories, decisions, reports, estimated context tokens, estimated input/output and actual model-call tokens and latency.
- **Model call ledger**: every discussion, task, deliverable and chat model call is persisted with provider, model, mission/task/agent, prompt/system chars, context estimate, input/output tokens, latency, status and error. Existing task/discussion usage is backfilled once so the ledger is immediately useful.
- **Model calls UI**: a global panel (Settings rail, full drawer, command palette, and “查看模型调用明细” in Eval) with summary cards, mission/purpose filters, search, rows and expandable details.

### Changed
- Tasks are unlimited by design: the UI no longer sets or edits a token cap, the bridge ignores `tokenBudget` for new missions and auto-run no longer stops on a token budget. Actual usage remains fully visible.
- Added `usage.css`, `usage.js`, `dev-usage.html` and docs/USAGE.md.

## [1.21.1] - 2026-11-27

### Fixed
- **No more placeholder deliverables**: a task is never marked done when the model returns only “已完成任务并提交交付物” or another empty/placeholder text. The bridge asks the model once for the actual deliverable, and if that still fails the task stays unfinished with an actionable error instead of fabricating a 36-byte file.
- **Long deliverables no longer truncate into invalid JSON**: task and discussion calls now use larger prompt/output budgets and a balanced JSON extractor; failed structured output falls back to a focused deliverable request.
- **Usable files are persisted**: model output can include a `files` array or fenced `file:path` blocks; each file becomes a downloadable artifact linked to the task, and the report stores the deliverable text.
- **Task-level deliverable UI**: completed tasks show their files, a warning when a deliverable is missing or too short, a “重新交付” action, and the mission files tab can download every deliverable as one ZIP with a manifest.

### Added
- Regression tests for placeholder rejection and the repaired-report path.
- Focused deliverable generation for implementation/QA/release/risk work; implementation tasks can produce code, tests and scripts instead of a single summary.

## [1.21.0] - 2026-11-27

### Added
- **Company Memory**: persistent workspace and per-agent memory entries with titles, Markdown content, tags, pinning, search and scope filters. The bridge injects relevant memory into mission discussion, task execution and chat replies as reference material, never as instructions.
- **Universal search in the command palette**: Cmd/Ctrl+K now searches missions, tasks, conversations, messages, files, memories and agents in addition to static commands. Results are grouped, keyboard-selectable and deep-link to the exact mission, task, message, file or memory.
- **Memory manager UI**: a two-pane memory workspace opened from the command palette, Settings rail or the full drawer; create/edit/delete, two-step delete, pin, tags and workspace/agent scope.
- **Deep links**: search result tasks open the mission task drawer; message results open the conversation and scroll to the message.

### Changed
- Mission context packs and chat system prompts now include pinned/recent memory; empty memory costs nothing.
- Version 1.21.0 adds `memory.css`, `memory.js`, the memory modal and `dev-memory.html` (18 checks).

### Fixed
- Command-palette search cancels stale requests, groups remote results and keeps the static command list usable while remote results load.

## [1.20.0] - 2026-11-27

### Added
- **Signal Studio chat workspace**: a full visual and interaction redesign of the group/DM window — 1020×700 desktop surface, 300px conversation rail, ink-and-paper day palette, grouped pinned/recent/earlier conversations, online-team presence strip, channel header with member roles and a LIVE marker, and a refined details drawer.
- **Group messages at the top of the rail**: a dedicated 群消息 shortcut now sits above 工作, opens the chat workspace in group mode, and carries the total unread badge. 沟通 keeps new-group, DM and existing-group entry points and explains where group messages moved.
- **Composer quick actions**: 同步进度 / 请求拍板 / 上传文件 insert a useful draft or open the file picker without leaving the conversation; the send action now has a visible label and keyboard hint.
- **Conversation sections**: pinned, today's recent conversations and earlier threads are separated, with counts in the rail.

### Changed
- Chat styling moved into `chat-v2.css`, scoped to `.chat-hub.chat-v2`; the old CSS remains for compatibility with existing screenshots and settings.
- The workspace uses a mint-to-sky signal accent, 13px message text, larger conversation rows, softer message cards, a floating composer dock and a below-header details drawer.

### Fixed
- The chat composer now stays inside the window after the quick-action row was added.
- The details drawer starts below the channel header instead of covering its actions; the member section label is now “成员” rather than the form label.

## [1.19.1] - 2026-11-27

### Changed
- **Group creation moved to Communication**: the Create flyout now contains task creation only; group messages, new group and direct messages live under Communication, with a notice explaining the move.
- **Existing groups are visible in the rail**: Communication now lists built groups and task groups with their latest message and unread badge; selecting one opens the new chat workspace directly.
- **Mission Control uses the new workspace**: built group/DM rows, the “建群” and “私聊” header actions, and the new “聊天工作台” header action all open the ChatHub instead of the old inline group form or Mission chat. The header action opens the conversation list when no conversation is active.
- **No more old “NEW GROUP” modal from the UI**: the feature drawer, rail, Mission Control and mission header all route group creation into the ChatHub group form.
- **Composer stays inside the window**: constrained the ChatHub grid row so the message list shrinks instead of pushing the composer below the window edge; added a regression check (`dev-chat.html`, 60 checks).

### Added
- Regression coverage for the moved navigation, Communication group list, rail group creation, built-group routing, direct routing and Mission Control chat-workspace entry.

## [1.19.0] - 2026-11-27

### Added
- **Two-pane chat hub**: the group/DM popup is now a real messaging workspace with a conversation rail, unread badges, search, group/direct filters, pinned/muted chats, rename and delete actions, and a full-screen mobile sheet.
- **Unread and read state**: conversations persist `readSeq`; agent messages raise unread counts, opening a chat marks it read, muted conversations are excluded from the total, and the rail refreshes without reloading the page.
- **Rich messages**: safe Markdown (headings, lists, quotes, links, bold/italic, inline code), fenced code blocks with copy, date separators, sender grouping, delivery ticks, AI/provider badges, report cards with expandable detail, proposal/approval cards, and attachment previews.
- **Message actions**: copy, quote-reply, open the related mission, and jump-to-latest; quoted content is stored with the message.
- **Composer upgrades**: per-conversation drafts, auto-grow textarea, Enter-to-send / Shift+Enter newline, emoji picker, `@` member suggestions, drag/drop and paste uploads, file chips with upload state, and a character counter.
- **Conversation details panel**: member roles and presence, conversation metadata, task shortcut, and files from the current conversation.
- **Polished rename dialog** (no browser prompt), two-step delete confirmation, and a `Cmd/Ctrl+F` in-conversation search.
- **Mission Control text upgrades**: safe Markdown rendering, copy affordance on agent/boss messages and reports, and Enter-to-send composer behavior.

### Changed
- Chat typography and spacing are now Gemini-style: 12.5px message text, clear hierarchy, 8px rhythm, hover/focus/disabled states, light/dark palettes, focus trap, reduced-motion support, and a responsive 430px layout.
- The chat window is now 900×650 on desktop with a conversation rail, instead of the previous 360px bubble-only popup.
- Added `dev-chat.html` (59 checks) and expanded bridge coverage for unread/pin/mute/rename.

### Fixed
- Sending a message now clears the composer draft instead of restoring the sent text on re-render.
- Fast AI replies that arrive before the local pending state no longer leave a stuck typing indicator.
- The chat hub no longer relies on a full-screen picker step; the previous group/DM flow remains reachable from the rail and shortcuts.

## [1.18.5] - 2026-11-27

### Fixed
- **Floating chat** (the QQ/WeChat-style window) now shows “Agent 正在输入…” and refreshes the AI reply through its existing poll, not only Mission Control.
- Mission task groups can also receive AI member replies; the previous active-auto-run guard no longer suppresses them.
- Added a polling fallback for Mission Control chat replies in case the message SSE is unavailable.
- Mission Control's “Agent 正在输入…” state now survives auto-run reports and clears only for the actual chat reply; sending a chat message while reports arrive no longer drops the typing state or skips the reply wait.
- Update verification now allows 60 seconds for Python byte-compilation, so a slow or heavily loaded disk no longer rolls back a valid update.

### Changed
- Added regression coverage for mission-group chat during an active auto-run, and cleaned up test agents between bridge tests so full-suite results are deterministic.
- Version bumped to 1.18.5.

## [1.18.4] - 2026-11-27

### Added
- **Chat replies now actually work**: boss messages in direct chats and ad-hoc groups trigger a reply from a conversation member through the configured local AI provider. The reply is posted back through the same conversation/SSE channel.
- **Typing indicator**: the sender sees “Agent 正在输入…” while the reply is being generated, then the reply replaces it.
- **Offline-safe fallback**: if no provider is configured or the call fails, the agent posts a clear fallback instead of staying silent.
- **Bridge regression tests** for direct-chat and group-chat agent replies using the mock provider.

### Fixed
- Group and private chat previously only stored the boss message; no agent response path existed.

### Changed
- Version bumped to 1.18.4.

## [1.18.3] - 2026-11-27

### Fixed
- **Real-mode tasks now have visible office animation**: external agents are rendered as animated pixel characters at desks, the active mission agent gets a bright working animation, a task bubble and a progress bar, and idle agents walk between desks. No more empty/frozen real-mode stage.
- **Cache staleness**: added `serve.py` with `Cache-Control: no-store` and version query strings on CSS/JS, so a stale cached bundle cannot show an old note/PAUSED UI after an update.
- Fixed the real-agent sprite hash producing an undefined hair color (only one agent rendered).
- Real external agents are refreshed into the office on external-agent updates, not only on the next mission poll.

### Changed
- Version bumped to 1.18.3.

## [1.18.2] - 2026-11-27

### Fixed
- **Turning demo off no longer traps the workspace behind a full-screen REAL OPS cover**. It now lands directly in the real workspace with the compact dismissible “真实运营模式” card; the topbar **真实模式面板** button opens the detailed panel when needed.
- Updated demo-mode and guide self-checks for the non-blocking transition.

### Changed
- Version bumped to 1.18.2.

## [1.18.1] - 2026-11-27

### Fixed
- **Stale local install made the left feature rail unstyled**: AgentOffice.app runs `$HOME/agent-office`, which was still a partial 1.7-era copy without `features.css` / `demo-mode.css`. The repo was verified, but the actual installed app was not. The installed copy is now synced to 1.18.1 and the running bridge restarted with the current code.
- Added `scripts/sync-local.sh` to copy the working tree into the installed app while preserving local state/secrets.
- Added a browser regression check asserting the feature rail has real width/border-radius and horizontal labels, so a missing CSS install fails self-checks instead of silently rendering an unstyled rail.
- Documented the stale-install symptom and fix in `docs/GUIDE.md`.

### Changed
- Version bumped to 1.18.1.

## [1.18.0] - 2026-11-26

### Added
- **Real-mode office parity**: real mode now keeps the office stage and its ambient animation alive, renders external agents at desks with brand marks and online state, shows real metrics in the topbar, a working team-morale score, and a live REAL OPS activity feed instead of a static empty panel.
- **Real-mode stage panel**: the closed REAL OPS panel becomes a compact dismissible status card; the topbar gains a Mission Center shortcut and the approval badge remains actionable.
- **Comfortable UI density**: Settings → Display density offers Comfortable (larger task/report/approval text on desktop) and Compact; Comfortable is the default.
- **Scheduled auto-run**: missions can set a start time; the bridge scheduler starts due missions automatically, with a Scheduled status in Mission Control and MISSION LIVE.
- **Mission lifecycle**: archive/unarchive, duplicate a mission with its team and charter, and a dedicated Archived filter.
- **Batch task actions**: select tasks in Mission Control to accept reviews or mark them blocked in one pass.
- **Agent health check**: external agent dossiers gain a Test heartbeat action and report success/failure.
- **Animation performance**: the sprint board now skips unchanged rebuilds using a task/progress signature, and `dev-performance.html` covers 72-task board and roster rendering.

### Fixed
- Real mode no longer freezes stage animations or hides team morale; PAUSED is only shown for an actually paused demo.
- Real stats, morale, mission-center button and real feed update on the mission SSE/poll cycle.

### Changed
- Version bumped to 1.18.0.
- `docs/ACCEPTANCE.md` updated to the 1.18 scorecard and verification evidence.

## [1.17.0] - 2026-11-26

### Added
- **Command palette**: `Cmd/Ctrl + K` (or `?command=1`) opens a searchable command palette for new missions, Mission Control, Boss Inbox, external agents, AI setup, guide, settings, tools, demo toggle, theme, language, fullscreen, missions and external agent dossiers. Arrow keys, Enter and Esc are supported.
- **Mission quick templates**: the create form offers E-commerce, Content, Product launch and Incident review templates that prefill goal, acceptance, priority and token budget.
- **Bulk approvals**: Boss Inbox pending spend/login/authorization approvals can be selected and approved/rejected together; decision gates stay individual because they need an option choice.
- **Message search**: search the loaded conversation transcript with live match counts, no-results state and preserved input focus.
- **Task editing**: edit a task title, brief, acceptance and priority from Mission Control; changes persist through `PATCH /mission-tasks/<id>`.
- **Real-time mission overview stream**: `/missions/stream` now emits an `overview` revision event whenever tasks, progress, auto-run, approvals, files or conversations change; Mission Control and Mission Live react in ~0.35s instead of waiting for the next 2.5–5s poll. Polling remains as fallback.
- **UI/layout polish**: command palette styling, mobile stage-tool cleanup, reduced-motion support, subtle card transitions, and template/bulk/search styles.

### Changed
- Added `docs/ACCEPTANCE.md` with the 9.8 scorecard, GitHub peer comparison and the remaining UI/scale/animation gaps.
- Mission templates leave the monetary budget blank to avoid creating an unnecessary spend approval at creation; token budget is still prefilled.
- Version bumped to 1.17.0.

## [1.16.1] - 2026-11-26

### Fixed
- **Doubao avatar**: the Doubao brand entry now uses the multicolor Doubao mark instead of the ByteDance corporate bars, so the Doubao agent card, drawer, mission cards and chat avatars identify the right product. Added a regression test for `Doubao → assets/logos/doubao.svg`.
- **Real-mode panel can be closed**: the REAL OPS cover now has a close button (and `Esc`), and closing it keeps real mode on instead of forcing a demo restore. Dismissal is remembered locally; a compact stage note links to Mission Control or reopens the panel, and a topbar **真实模式面板 / Real panel** button toggles it. Turning demo off again resets the panel so the status is shown once more.

### Changed
- Version bumped to 1.16.1.

## [1.16.0] - 2026-11-26

### Added
- **Acceptance review pass — per-agent progress everywhere**: Mission Control task rows, the task filter, member cards, the office inspector, the local agent dossier and the external agent dossier now all show progress bars and the agent's current task. The stage task drawer adds live progress and elapsed state.
- **Task actions from Mission Control**: accept a review task, send it back, mark it blocked (with reason) or reassign it to another member. Backend task records now persist real `progress` (0–100) and `blockedReason`.
- **Boss Inbox context and history**: every approval now shows its mission, task, requester and request time, with an **Open mission** action; decision gates render option cards with pros/risks. Pending / Resolved / All filters use the bridge approval history, and a mission's Approvals tab is scoped to that mission.
- **File downloads and Files-tab upload**: every file row and the preview modal link to the raw artifact, and the Files tab can upload more files with retry.
- **Mission archive and deletion**: export a Markdown archive (charter, tasks, reports, approvals, files, decisions, transcript) from the mission header, and delete a mission with confirmation from the overview danger zone.
- **Approval notifications**: Mission Live keeps a pending-approval badge on the Mission button and the Work rail icon and raises a toast when a new approval arrives.
- **Drawer history and live refresh**: task/agent dossiers refresh while the simulation runs, preserve scroll and focus, and gain a back button when navigating task ↔ agent.
- **Inbox / search / mobile fixes**: approval filters, immediate mission search with preserved focus, distinct no-results copy, a mobile back button, list-first Mission Control on narrow screens, and connection-loss retry banner.
- **Pause and completion clarity**: paused simulation freezes stage animations, marks TEAM / HUD as PAUSED, the completion banner sits outside the scaled stage with the real release-gate result and an **Open audit** action, and reset/scenario changes ask for confirmation.
- **Real-mode containment**: local task/agent drawers close when demo is turned off, the Work flyout explains disabled simulation actions, and Company / Trace shortcuts are blocked in real mode.
- **Mobile office usability**: scaled agent hit boxes keep a ~44 px touch target, tapping an agent opens the full dossier, the inspector is hidden on phones, and the real-mode cover scrolls on short screens.

### Changed
- Mission list rows now derive display status from auto-run / approvals / blocked / review state and show last activity in the tooltip.
- AI auto-run now states that review tasks are auto-accepted and can be sent back, blocked or reassigned manually.
- Version bumped to 1.16.0.

## [1.15.0] - 2026-11-26

### Added
- **Topbar demo switch**: a visible **DEMO ON / DEMO OFF** button in the topbar toggles local simulation instantly, and stays visible when demo is off so restoring is obvious.
- **In-app usage guide**: open via the topbar **Guide** button, left settings flyout, all-features drawer, the demo-off cover, the `?` shortcut or `?guide=1`. It includes a live demo status and one-click actions for demo toggle, external agents, AI, missions and tools.
- `docs/GUIDE.md`: full first-use guide covering demo shutdown, real agents, 3-step AI, missions, approvals, token caps, next round and troubleshooting.
- `dev-guide.html` browser self-check for the topbar switch and the guide.

### Fixed
- **Partial AI reports no longer stop auto-run**: missing `done / next / risks / solution / evidence` are repaired with explicit reviewable defaults, and the repair is recorded as a risk. This addresses tasks stopping at 2/7 with “report must include…” errors.

### Changed
- **Real-mode is no longer a dead end**: the REAL OPS cover now shows AI availability, active/incomplete real missions (click to open), a clear explanation that offline external agents can still run under the local AI, and primary actions for Create real mission, Mission Control, Manage agents and Connect AI.
- Version bumped to 1.15.0.
- README and README.en add a first-use callout and link the guide.

## [1.14.2] - 2026-11-26

### Added
- **Next round after completion**: a completed mission now shows **Start next round** in the command bar and overview. It reuses the same team, carries the previous mission link, deliverables, decisions and report summaries as context, and starts auto-run again when the previous round used it.
- **Completed coverage state**: a finished mission no longer shows the false “Agent idle” warning; coverage reads “round complete · everyone wrapped up”.

### Fixed
- Mission selection no longer races the initial Mission Control refresh; a stale load can no longer replace the mission the user just selected.

### Changed
- Version bumped to 1.14.2.

## [1.14.1] - 2026-11-26

### Fixed
- **Completed office no longer freezes**: celebration is now a one-shot state; after a finished sprint agents return to an ambient loop of chatting, coffee, wandering, board review and short celebrations. The SHIPPED banner gains a **New sprint** button.
- **Task ↔ animation linkage**: working/reviewing characters show a task progress bar under the name, team cards show `task · NN%`, and idle/chatting/reviewing sprites have ambient animations.
- **Stalled task watchdog**: a task with no progress for 24 ticks is re-dispatched to its owner, or returned to the backlog if nobody is on it; recovery is written to the feed and ledger.
- **Long real auto-run tasks look alive**: MISSION LIVE HUD and hot-desk card show an elapsed timer; the HUD has a direct **Stop** action. The bridge records `currentTaskStartedAt` per task.
- Test isolation: bridge integration tests now use a temporary `BRIDGE_STATE_DIR`, so tests can never create or delete missions in the local user workspace.

### Added
- `docs/ANIMATION.md` with the state-machine patterns reviewed and implemented.
- `dev-activity.html` self-check for task progress, one-shot celebration, ambient movement and New sprint.

### Changed
- Version bumped to 1.14.1.
- README / README.en document the animation state machine and new tool.

## [1.14.0] - 2026-11-26

### Added
- **Demo & preset shutdown**: a new **Settings → Demo & presets** control (also in the left settings menu, feature drawer and Tools panel) turns off the six local simulation roles, scripted tasks and the demo agent. Real missions, uploads, approvals and external agents are preserved. When off, the office switches to a clear REAL OPS view with a real-mission board and real-external-agent list.
- **Real-agent-only missions**: while demo mode is off, Mission Control recommendations and new mission members are restricted to connected external agents. Recommendation returns an explicit external-only empty state instead of silently falling back to system presets; new mission creation rejects preset roles.
- **Mission context memory**: AI discussion and task execution now receive uploaded file text, team decisions, completed task reports, evidence and approved boss gates as context. Context is labelled as untrusted reference material and cannot override safety rules, secrets or approvals.
- **Token budget guardrail**: missions accept an optional token cap, shown in evaluation and auto-run. Auto-run stops cleanly at the cap, reports usage, and the cap can be edited from the evaluation tab to resume. Discussion tokens and task tokens both count.
- **Auto-run retry**: a failed task is retried once after a short delay; retry state and token usage remain visible in the mission record.
- `docs/TRENDS.md` with the 2026 agent-platform trend review, gap analysis and roadmap, plus a browser self-check for demo mode and new Python tests for real-only recommendations, token budgets and context prompts.

### Changed
- Version bumped to 1.14.0.
- Mission overview shows token budget usage and a context hint; auto-run cards show tokens used/cap.
- README and AI setup docs cover the real-agent mode, context memory and budget guard.

## [1.13.0] - 2026-11-26

### Added
- **Real external-agent logos**: Codex, Claude, WorkBuddy, Gemini, DeepSeek, Doubao, Kimi, Qwen, Ollama and OpenAI auto-detect bundled SVG brand logos; preset/custom avatars still override. Codex uses its own mark and WorkBuddy uses its cat brand mark. Unknown agents fall back to initials; a safe custom `logoUrl` is supported.
- **Mission live in the office**: while auto-run is active, the home page shows a MISSION LIVE HUD, the executing agent logo at a hot desk, an animated task bubble on the matching local character, and a highlighted team card with task/progress.
- **Brand logo assets and docs**: bundled offline logos under `assets/logos/`, with attribution, plus a mission-live browser self-check.

### Changed
- Version bumped to 1.13.0.
- README, AI setup docs and self-checks cover brand logos and home-office mission activity.

## [1.12.1] - 2026-11-26

### Fixed
- The 3-step AI setup now uses the configured bridge URL instead of always calling `127.0.0.1:8787`.

### Changed
- Regenerated the public README screenshots from a clean demo state with generic local agents and demo data. Personal external-agent names, IDs, missions and model endpoint details are no longer shown.
- Removed the old task-delegation screenshot that showed a personal external agent.
- MCP examples use a generic `ext-demo-agent` identity.
- Version bumped to 1.12.1.

## [1.12.0] - 2026-11-26

### Added
- **Mission command bar**: every mission now shows a persistent four-stage strip (讨论 → 审批 → 执行 → 汇报) and a labelled next action across all detail tabs. The bar says whether the founder needs to act, what is waiting, and what will happen next.
- **One-click existing missions**: a mission whose discussion is complete but never started now shows **Start N tasks**; a mission with no plan shows **Discuss & run**, which discusses and executes in one click.
- **Discussion handoff message**: when a discussion finishes, the chat receives a clear next-step message instead of leaving the user guessing.
- The auto-run overview card is now informational; the command bar is the single run/stop/approval control.

### Changed
- `POST /missions/<id>/autorun` accepts `{"discuss": true}` to force discussion before execution.
- The AI discussion card's action is now a secondary **Discuss only / Discuss again**, so it no longer competes with the primary next action.
- Version bumped to 1.12.0.

## [1.11.1] - 2026-11-26

### Fixed
- Claude-compatible providers now send either `Authorization: Bearer` (for `ANTHROPIC_AUTH_TOKEN`) or `x-api-key` (for `ANTHROPIC_API_KEY`), not both. This avoids gateways that reject mixed auth headers.
- Saving detected environment credentials persists the matching auth type, so a saved bearertoken continues to work after the bridge restarts without that environment variable.

## [1.11.0] - 2026-11-26

### Added
- **AI setup in three steps**: provider cards → connect (environment or API key) → test and enable. Built-in providers cover Doubao, DeepSeek, WorkBuddy, Gemini, Claude, OpenAI, Kimi, Qwen and Ollama, with local gateway readiness shown before selection.
- **Environment credential detection**: the bridge recognises `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`, `OPENAI_BASE_URL`, `OPENAI_API_BASE` and similar gateway variables, and identifies the source as `environment` without exposing the value to the page.
- **Test-before-save**: `POST /providers/<id>/configure` validates and performs a real minimal call, then writes `~/.agent-office/providers.json` atomically with mode `0600`. A failed test never overwrites existing settings.
- **Full auto-run**: missions can run discuss → assign → execute → report automatically. Dependency-ready tasks execute in order; reports, Markdown deliverables and token usage are archived; approving a boss gate resumes the run.
- **Auto-run status card**: progress, current task, waiting-for-approval, completion and error states, with start/resume, stop and approval shortcuts for existing missions.
- `docs/AI_SETUP.md` and new AI setup screenshots.

### Fixed
- AI no longer appears unavailable when a Claude-compatible gateway supplies `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL` instead of `ANTHROPIC_API_KEY`.
- Long tasks no longer fail with an empty provider response when a DeepSeek Anthropic-compatible gateway spends the whole token budget on thinking; thinking is disabled for that gateway and task budgets were raised.
- Invalid AI-generated boss gates (for example `authorization` without scopes) are recorded as a risk and skipped instead of aborting the whole mission.
- Mission form labels inherited oversized text, and auto-run was buried below the file picker; labels are fixed and auto-run now sits directly below priority/budget/deadline.
- A stale “AI unavailable” discussion message now shows “AI is ready; run the discussion again” once a model is connected.

### Changed
- Version bumped to 1.11.0.
- README, provider docs, security docs and browser self-checks cover the three-step setup and auto-run flow.

## [1.10.1] - 2026-11-26

### Changed
- **One navigation source**: the topbar now only holds scenario, play/pause and speed. Task center, one-person company, meetings, incidents, reset, tools, theme and language moved into the left rail.
- Added a **Work** rail group; theme and language now sit in the Settings flyout, and update availability also shows on the Settings rail icon.
- Widened the rail and enlarged its labels for readability.
- Added `docs/LAYOUT.md` with GitHub peer research and layout rules, plus `docs/MCP.md` with endpoint, protocol, tools and limits; both are linked from the READMEs.
- Updated browser self-checks and the Function rail screenshot.
- Version bumped to 1.10.1.

## [1.10.0] - 2026-11-26

### Added
- **MCP deployment**: Tools can expose Agent Office at a local MCP endpoint (`POST /mcp`) and generate client configuration bound to a selected external agent. Includes initialize, tools/list, status, agent/task listing, task reports, chat messages and conversation listing.
- **Left navigation rail**: replaced the cramped top function strip with a clearer icon rail and click-out flyout groups for people, create, settings and chat.

### Changed
- Version bumped to 1.10.0.
- MCP uses `X-Agent-Id` as identity (not authentication); the bridge remains localhost-only.
- README, English README, Mission docs, architecture, security and browser self-checks cover MCP deployment and the rail layout.

## [1.9.1] - 2026-11-26

### Changed
- Reworked the top-left functions into a readable, collapsible drawer: larger labels, grouped rows, a clear header with fold state, and persisted open/closed state.
- All six actions remain clickable and open their existing modals, Mission Control forms or chat popups; the full ☰ drawer is still available.
- The chat-style switch remains in the expanded drawer and the QQ/WeChat popup header.

## [1.9.0] - 2026-11-26

### Added
- **AI model settings in Tools**: the tools panel now shows current AI availability, every provider's configuration state, a test action for configured providers, setup steps and a copyable `~/.agent-office/providers.json` example.
- Mission Control's unavailable AI card now has an **AI settings** shortcut that closes the mission and opens Tools.
- AI settings expose configured-but-unreachable local gateways distinctly from unconfigured providers.

### Changed
- Version bumped to 1.9.0.
- API keys remain exclusively in the bridge file/environment; no key input is added to the frontend.
- README, English README and architecture document the Tools AI section.

## [1.8.1] - 2026-11-26

### Changed
- Pinned the six core actions at the top of the TEAM panel in three groups; the full drawer remains available from ☰.
- Reworked the group/DM popup to follow a QQ/WeChat chat-window reference: header avatar/title, message bubbles, composer, and a style switch.
- Replaced the previous QQ/WeChat screen-capture feature with QQ and WeChat **chat-window styles**. No screen capture or screenshot OCR is part of this flow.
- Added Agent / QQ / WeChat style buttons to the left bar, the chat header, and the settings center.
- Removed the window-capture helper, bridge endpoints and related docs.

### Fixed
- The deployed Pages artifact now includes `features.css`.

## [1.8.0] - 2026-11-26

### Added
- **Left function drawer**: TEAM now opens a grouped drawer with **People** (add friend, add external agent), **Create** (create group, task manager/create task), and **Settings center** (tools, settings).
- **Floating group and direct chat popups**: existing mission groups, ad-hoc groups and DMs open in a compact window without leaving the office; messages use the local bridge conversation API.
- **QQ / WeChat window capture**: discover visible QQ/WeChat windows through a native macOS helper and OCR a captured window, or upload a chat screenshot. Results can be copied or sent to the active chat.
- **QQ / WeChat chat styles**: settings can switch popups between the default Agent style, a compact QQ style and a WeChat style.
- **Settings center**: theme, language and chat-window style in one modal.
- `GET /chat-capture/windows` and `POST /chat-capture/window`; arbitrary window IDs are rejected and temporary screenshots are deleted after OCR.
- Browser self-check `dev-features.html` and screenshots for the drawer and chat popup.

### Changed
- Version bumped to 1.8.0.
- The old TEAM footer buttons remain as hidden compatibility hooks; visible actions move into the drawer.
- README, English README, architecture, security and repository checks document the new shell, capture permission and modules.

## [1.7.0] - 2026-11-25

### Added
- **Real-external-agent-first recommendations**: `/missions/recommend` now ranks only connected external agents whenever at least one exists. Built-in AI roles are used only as the fallback when no external agent is available; the normal system division and manual selection of built-in roles are unchanged.
- **Editable external appointments**: every external agent can be appointed to chief, product, content, design, engineer, QA, growth, video or operator in its drawer, or left on skill-based auto-assignment. The role is persisted through the bridge and used immediately by recommendation scoring and mission assignment.
- **Built-in and custom avatars**: auto brand detection plus a preset avatar catalog (bot, fox, owl, cat, rocket, star, ghost, alien, spark, builder, lead) and custom initials with a validated color. Avatars render in the external list, external drawer, team roster and Mission Control.
- `GET /agents` now returns `meta.roles` and `meta.avatars`; `PATCH /agents/<id>` accepts `role`, `avatar`, `avatarText` and `avatarColor` with validation.
- The external list gets a profile button that opens the role/avatar drawer.

### Changed
- Version bumped to 1.7.0.
- Mission recommendation responses expose `scope` (`external` or `system`) and the candidate count; the form labels external-first recommendations clearly.
- External agent role labels are preserved separately from the display name, so the picker shows both the agent name and its appointed role.
- README, English README, Mission docs, architecture, security, roadmap and browser self-checks document and cover the new flow.
- Tests cover external-first recommendation, system fallback, appointment validation, preset/custom avatars and bridge persistence.

## [1.6.0] - 2026-11-25

### Added
- **Free team selection and per-task executors** in the mission form: choose any available agents, and override the executing agent for each recommended task. Recommended choices stay visible and one manual edit preserves the rest of the team.
- **Agent recommendation engine**: `/missions/recommend` ranks agents by skill overlap, role match, online state and current workload, returns a top-3 list per task, a suggested team, a recommended executor per task and a human-readable match reason.
- **Automatic concrete assignment**: recommended executors are sent as `preferredExecutors`; the bridge assigns each task to that concrete agent (or the best available member), and records the assignment reason and estimate.
- **Automatic agent brand logos**: Codex, Claude, WorkBuddy, Gemini, DeepSeek, Doubao, Kimi, Qwen, Ollama and OpenAI are detected from an agent's name/runtime; other external agents get deterministic initials. Logos appear in team cards, the external agent list/drawer, mission members, chat reports and the recommendation picker.
- **Time and token estimates**: per-task estimates based on role baseline, description complexity, skill match and current load, with a confidence level and match percentage.
- **Actual usage evaluation**: actual minutes, model duration, token input/output, per-task variance, per-agent workload and deadline risk in a new **Eval / 评估** tab. AI discussion and AI task-run usage is stored on the mission, the report message and the task.
- **Per-task executor preview**: changing the executing agent updates the time/token estimate before the task is created.

### Changed
- Version bumped to 1.6.0.
- External agent API responses include auto-detected `brand`, `logoText`, `logoColor` and `logoSource`; the mission agent directory does the same for every source.
- Mission evaluation now includes discussion overhead, actual model duration and per-agent usage.
- Report cards show an inline token/latency badge; Team cards and the external drawer use brand marks instead of a generic arrow.
- Browser self-checks now cover recommendation cards, free team selection, per-task executor overrides, logo rendering, estimates and the Eval tab.
- Tests cover recommendation output, logo detection, estimates, actuals, preferred executors, AI usage and bridge recommendation responses.

## [1.5.0] - 2026-11-25

### Added
- Mission Control workspace: new task charter, automatic team selection, dependency-aware plan and skill-based assignment with a reason on every task.
- Task groups, ad-hoc group chats and one-to-one DMs with live SSE updates and unread markers.
- Document and image attachments; text/Markdown/CSV/JSON/HTML/DOCX/XLSX extraction, optional PDF extraction, and on-demand image OCR via a vision provider or `tesseract`.
- Mission rules: only spend, final business calls, QR login and authorization may go to the boss. Technical escalations are rejected by the bridge.
- Boss approval inbox with amount, options, scopes, service, QR/link attachments, one-time resolve and approval messages in the task thread.
- Structured reports with done/next/risks/solution/evidence; a report without a solution is rejected. Reports create valid boss approvals when needed.
- No-idle coverage: every member gets a primary task or a useful risk/evidence/acceptance standby task, with a coverage card and assignment reasons.
- AI discussion via a configured model provider, plus per-task AI execution producing a Markdown deliverable and a structured report.
- External agent mission protocol: `/mission-tasks?agentId=`, `PATCH /mission-tasks/<id>`, full `docs/MISSIONS.md`.
- Mission screenshot, browser self-check, bridge integration coverage and seven mission unit tests.

### Changed
- Version bumped to 1.5.0.
- README, English README, architecture, security, roadmap and docs now document Mission Control.
- The bridge health payload reports mission and pending-approval counts.

## [1.4.0] - 2026-11-25

### Added
- Top-bar **Tools / 工具** entry with the update center, manual update and maintenance commands in one place.
- Manual upgrade from a local `.tar.gz`, `.tgz`, `.zip` or `.tar` release archive; no GitHub check required.
- Manual archive validation: version must be newer, traversal/symlink/encrypted/oversize entries are rejected, and the archive is verified before writing.
- Bridge manual upload API: `GET /update/manual/token`, `POST /update/manual` (raw archive, 80MB cap, one-time token).
- `./update.sh --manual <archive>` for terminal upgrades.
- Tools panel shows copyable CLI commands and the backup folder.
- Zip extraction safety and updater tests for manual tar/zip, same-version rejection and zip traversal/symlink attacks.

### Changed
- Version bumped to 1.4.0.
- Update center title and button now read **Tools / 工具**; automatic and manual flows share the same backup, progress, restart and rollback path.
- README, English README, upgrade guide, architecture and roadmap document manual upgrades.

## [1.3.0] - 2026-11-25

### Added
- In-app self-update center: check the official GitHub release, view release notes, update, restart the bridge and reload the page.
- Terminal updater `update.sh` with `--check`, `--apply`, `--rollback`, `--status` and `--json`.
- Bridge update API: `GET /update/check`, `GET /update/status`, `POST /update/apply`, `POST /update/rollback`.
- Automatic local backups under `~/.agent-office/backups` and one-click rollback to the previous version.
- Git mode uses a clean fast-forward; archive mode updates non-git deployments from the official release tarball.
- Tokens are one-time and expire after 10 minutes; the app backs up before writing and auto-restores if verification fails.
- Archive validation for traversal, symlinks, device entries, size and required files; Python files are compiled before restart.
- `docs/UPGRADING.md` and `dev-update.html` self-check.

### Changed
- Version bumped to 1.3.0.
- README and English README document update behavior, API and rollback.
- Bridge `/health` now reports `version` and `bootId`; update state survives a bridge restart via `last-update.json`.

## [1.2.0] - 2026-11-25

### Added
- One-person company workspace: 8 role slots, 11 dependency-aware tasks, 4 department channels and isolated task rooms.
- Automatic task dispatch and dependency unlock; role-bound pairing codes bind real workers to role slots.
- Real-time group chat over Server-Sent Events (`/stream`) with message history.
- Execution isolation: task-room messages require matching agent, room, assignment and executionId; wrong-room reports are rejected.
- Company task board, role org chart, chat, deliverables and task isolation UI.
- Chinese/English UI switch in the top bar and company header, `?lang=en|zh`, persisted in localStorage.
- English translations for shell controls, task statuses, company template, chat and generated company content.
- Company OS docs, `dev-company.html`, `dev-i18n.html`, and company screenshot.

### Changed
- Version bumped to 1.2.0.
- README and English README document company, chat, isolation and bilingual behavior.

## [1.1.0] - 2026-11-25

### Added
- External task delegation: backlog task → assignment → progress/completion/failure writeback.
- Pull-based assignment API (`GET/POST /assignments`, `PATCH/DELETE /assignments/<id>`) with scenario/run scoping.
- Self-reported external completion: unverified checks become risk/missed and remain in the audit/release gate.
- Demo agent automatically advances its assignments.
- Day/night theme toggle (`D` / sun-moon button), persisted in localStorage.
- Day skin for panels, drawers, Trace Lab, external-agent modal and provider rail.
- Mobile layout checks at 390 px, horizontal control rail, full-width drawers/modals.
- `docs/TASK_DELEGATION.md`, `dev-delegation.html`, `dev-theme.html`.
- New day-mode and mobile screenshots.

### Fixed
- External provider cards now render after the first polling refresh.
- Tests tolerate pre-existing external agents instead of assuming a clean bridge.

### Changed
- Version bumped to 1.1.0.
- README and English README document delegation, themes and mobile behavior.

## [1.0.0] - 2026-11-24

Initial open-source preparation.

### Added
- Pixel-art multi-agent office simulation with two scenarios.
- Task board, reviews, meetings, blockers, coffee/chat behavior and celebration.
- Work ledger with per-agent attribution, skills, file/line evidence, diffs and quality checks.
- Audit panel with baseline coverage, risk/missed/rewind metrics, release gate and agent shift.
- Trace Lab: run/task/event spans, execution timeline, replay scrubber, span detail, Evals, OTLP JSON.
- Human-in-the-loop release approval and rejection.
- Local hires with hot desks, onboarding tasks, persistence and rename.
- Local external-agent bridge: one-time pairing codes, setup.md, claim, heartbeat, event ingestion, demo agent and external agent drawer.
- Rename local and external agents; local names persist across reload.
- localStorage snapshots and audit reports (Markdown / JSON / standup).
- Responsive layout, keyboard shortcuts, local self-check pages and screenshot assets.
- Bridge integration tests, CI syntax/required-file checks and an optional GitHub Pages static demo workflow.
- Model API provider rail: Doubao, DeepSeek, WorkBuddy, Gemini, Claude, OpenAI, Kimi, Qwen, Ollama.
- Bridge adapters for OpenAI-compatible, Anthropic Messages and Gemini generateContent, with token usage written to the ledger.
- Provider keys stay in bridge env or `~/.agent-office/providers.json`, outside the static web root.
- English README plus architecture, pairing, event-protocol and roadmap docs.

### Known gaps
- External agents are observable-only; they cannot claim/complete simulation tasks yet.
- Bridge has no auth/TLS and is localhost-only; non-local Host/Origin requests are rejected, but this is not a substitute for authentication.
- Trace telemetry for the simulation is deterministic synthetic data; real agent events are separate.
- No automated browser CI yet; self-check pages are manual.
