# v2.27.0 工作台作业与验收证据（2026-12-29）

**主题**：治理二期 · 管控 —— 留存策略可调 + 运行证据治理 + 工作树释放进治理台。数据治理从「能看能清」升级为「能调、能管」。

## 实现摘要

- **留存策略可调**：`data-retention-settings.json`（v1，0600，`overrides` 覆盖 15 个策略键：`keepRuns`/`keepTasks`/`keepDispatches`/`keepMessages`/`keepQueue`/`logKeepFiles`/`logArchiveDays`/`archiveKeepCount`/`archiveMaxAgeDays`/`backupKeepUpdater`/`backupKeepOthers`/`backupMaxAgeDays`/`bridgeStateMaxAgeDays`/`evidenceKeepDays`/`vacuumDatabases`）；`retention_service.effective_policy()` = 默认 ← 环境变量 ← 设置覆盖，`run_once` 每次重读（保存后下次清理立即生效），`status_payload()["policy"]` 返回有效策略；`GET/POST /data/retention/settings`（严格校验 400 `invalid_settings`；`overrides: {}` 恢复默认；非法 JSON 400 `bad_request`）。
- **运行证据治理**：`evidenceKeepDays`（默认 14 天，1..3650，env `AO_RETENTION_EVIDENCE_KEEP_DAYS`）；存储快照新增 `evidence` 类目（`run_evidence` 行数/字节，**不计入 `totalBytes/totalFiles`**，避免与 `databases` 重复）；`apply_governance` 新增 `evidence` 动作（`done/failed` 超期行 + 无 run 行的孤儿证据；保留 `waiting_approval`；排在 `databases` VACUUM 之前）；报告/摘要新增 `evidence` 段与 `evidenceWouldPrune`/`evidencePruned`。
- **前端治理台**：`HealthPanel` 数据治理区新增 ① 工作树释放（存在工作树占用时显示；预览 → 确认 → 刷新，复用既有 `/extensions/workbench/cleanup`）；② 留存策略设置（8 个数值字段 + VACUUM 复选框、前端校验、仅提交差异并保留服务端其它覆盖、恢复默认、保存/失败提示）；③ 报告文案追加「证据将清理 / 证据清理 N 行」；CSS 仅用 `var(--ao-*)`；沿用 v2.26 全部 testid；`bridge.py` 未改动。

## 工作台作业（workers.json）

| 任务 | 派发 | Worker | 改动 | 合并 |
|---|---|---|---|---|
| T2270-1 后端·管控 | `disp-dbe3986fae49` / `run-3456d889f69d` | Claude Code (`cr-38934a72ab`) | 6 文件 +1308 -23（`data_governance.py`、`retention.py`、`retention_service.py`、3 个测试文件） | `ao/cr-38934a72ab` → 手动 merge `97fe5ad` |
| T2270-2 前端·治理台管控 | `disp-7a1e6fb4705a` / `run-4cb6e4f80ddb` | Claude Code (`cr-8fe5f57530`) | 7 文件 +1707 -6（`api/types.ts`、`api/client.ts`、`HealthPanel`、`healthUtils`、`health.css`、2 个测试文件） | `ao/cr-8fe5f57530` → 手动 merge `03e1cd1` |

主线程：各 Worker worktree 复核并提交 `ao/cr-*` 分支，在独立 worktree（`feature/v2.27.0-governance-controls`，基于 v2.26.0 tag `7497f8e`）手动 merge；主仓库由并行会话共享，未调用 accept 以免改动 `dev`。

## 验证

- **Worker 复测**：T2270-1 `test_data_governance + test_retention + test_retention_service` 76 项 OK；T2270-2 `health + mainsession` 35 文件 / 463 项 OK；合并后目标后端测试 119 项 OK、`check.sh` OK、类型检查与构建 OK。
- **独立复验（干净 worktree）**：`python3 -m unittest discover -s tests` **1336 项 OK（699.240s）**（较 v2.26.0 +15）；`check.sh` OK；`check-web.sh` 一次全绿（typecheck、**132 文件 / 1738 项 Vitest**（+23）、lint OK、format:check、build、mock E2E + **20 套真实 bridge E2E**、EXIT=0）。
- **发布门禁（最终提交 `7aa43ad`）**：`RELEASE GATE: PASS (2.27.0)` **3/3 轮**一次通过（约 49.4 分钟；S2–S4 1336 项 OK 702.180s；S6 三轮 1336 项 OK 686.173 / 689.229 / 703.572s（OK skipped=1）+ 45/45 浏览器自检页 53.4 / 54.5 / 59.2s；S8 bootId=3bd8959a）。
- **部署**：从干净 worktree 同步 2.27.0，重启后 `/health` `version=2.27.0`（bootId `6ecb7806cf538e39`；final_sweep 重连后见下）；用户 `autoAllowAll=true` 设置原样保留，`data-retention-settings.json` 未被真实入口验证创建。
- **真实部署 5173 只读走查（`verify_v2270_readonly.cjs`，未写任何文件）**：
  - `GET /data/retention/settings` 200，`overrides={}`、`evidenceKeepDays=14`、`bounds` 15 键；
  - 数据治理总量「518.4 MB · 19,611 个文件」（其中含本次 2 个 Worker 工作树 367.7 MB；收尾时移除，见下）；`evidence` 类目「运行证据 可治理 4.6 MB 79 项」；`worktrees` 类目「工作树 367.7 MB 2 项」，**工作树释放区可见**；策略设置表单回填 9 项默认值（keepRuns 80、logKeepFiles 120、logArchiveDays 14、archiveKeepCount 20、archiveMaxAgeDays 60、backupMaxAgeDays 14、bridgeStateMaxAgeDays 7、evidenceKeepDays 14、vacuumDatabases=true）；预览「可释放 0 B（归档 0、备份 0、桥状态 0）；日志将归档 0 个 / 轮转 0 个」；控制台错误 0。
- **完整状态切换（临时 state 的真实 bridge + 同版安装构建产物，`harness_v2270_temp.sh` + `verify_v2270_temp.cjs`；种子 5 行 `run_evidence`：done 旧×2、failed 旧×1、waiting_approval 旧×1、done 新×1）**：
  - 快照：`evidence` 8.3 KB / 5 项，总量 318.1 KB（不含 evidence 字节）；策略表单初始 keepRuns 80 / evidenceKeepDays 14 / vacuum=true；
  - 非法输入 `evidenceKeepDays=0` → 前端拦截「运行证据保留天数 不合法（需为 1–3650 的整数）」，未发请求（overrides 仍 `{}`）；
  - 保存 keepRuns=50、evidenceKeepDays=7 → 「策略已保存，下次清理生效」、API `overrides={"keepRuns":50,"evidenceKeepDays":7}`、effective 同步；「恢复默认」→ `overrides={}`、effective 回到 80/14；
  - 预览 → 「预览：可释放 6.4 KB（归档 0、备份 0、桥状态 0）；日志将归档 0 个 / 轮转 0 个；**证据将清理 3 行**」；
  - 确认执行 → 「已释放 18.4 KB（归档 0、备份 0、桥状态 0、数据库 VACUUM 2：164 KB → 152 KB）；日志归档 0 个、轮转 0 个、**证据清理 3 行**」；执行后 `evidence` 2.0 KB / 2 项（= waiting_approval 旧行 + done 新行），DB 实查剩余 2 行；API 非法值 400 `invalid_settings`；控制台 1 条 400 为脚本故意触发的 API 校验。
- **回归**：`verify_2200` 符合（consoleErrors 0）；`final_sweep.sh` 全绿（full_walk 17/17 errors=0、ux_audit 13 界面 unnamed=0/overflow=0、perf tNav=132ms、verify_230_reconnect 正常、全部探测 consoleErrors=0、SWEEP_EXIT=0；重连后 bridge bootId `0a167c004c0075aa`）。
- 日志：`wt/v2270-unittest.log`、`wt/v2270-checkweb.log`、`wt/v2270-gate.log`、`wt/v2270-sweep.log`。

## 截图

- `live-governance-controls.png` — 真实部署 5173：数据治理区 + 工作树区 + 策略设置表单（只读，未保存）
- `temp-policy-saved.png` — 临时 state：保存策略后（keepRuns 50 / evidenceKeepDays 7）提示
- `temp-evidence-preview.png` — 预览：证据将清理 3 行
- `temp-evidence-after.png` — 确认执行后：证据清理 3 行 + 释放报告

## 说明与边界

- 策略覆盖范围：15 个键（8 个数字字段 + VACUUM 复选框在 UI 暴露；其余键可经 API 设置）；`evidenceKeepDays` 仅清理 `done/failed` 超期且非 `waiting_approval` 的证据；证据删除按留存策略直接执行（不另做备份，先 dryRun 预览、确认后执行）。
- 工作树释放复用既有安全清理（仅释放已终结运行的工作树，保护活跃运行与含未合入提交的分支）；本次 2 个 Worker 工作树属 review 中任务（`waiting_approval`），清理接口按设计保留，收尾由主线程手动移除。
- 真实入口只读 + 预览，未保存策略、未执行清理；临时 state 全部在 `/tmp/ao-v2270-state.*` 并已清理。
- 收尾清理：移除本次 2 个 Worker worktree（`cr-38934a72ab`、`cr-8fe5f57530`，约 367.7 MB）与特性 worktree；`dev` 未被本次发布改动（`origin/dev` 仍 258d999），v2.27.0 tag 位于 `feature/v2.27.0-governance-controls`（基于 v2.26.0 tag）。
