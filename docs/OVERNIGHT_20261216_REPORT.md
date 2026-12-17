# Agent Office 夜间工作与 08:00 全量验证报告（2026-12-16 17:27 → 2026-12-17 09:30 CST）

本报告记录本次约 12 小时夜间自主打磨的计划执行、三个功能发布与一个补丁发布、施工波次、最终全量验证结果、修复记录与诚实边界。所有验证命令均由开发线程在本机执行；测试使用临时 state、临时端口、临时仓库与临时 HOME；真实 `~/.agent-office` 的数据文件未被写入或修改（部署重启服务时仅正常运行时触碰了 `state.lock`、SQLite `-shm` 与日志等运行时文件，JSON/数据库内容与校验前一致）。

## 一、结果摘要

- **发布**：夜间连续发布 `v1.75.0`（19:26）、`v1.76.0`（20:44）、`v1.77.0`（21:38），并在 08:00 验证期间发现并修复一个数据源探测汇总缺陷，发布补丁版 `v1.77.1`（2026-12-17）。
- **部署**：最终补丁版已同步安装到本机 `~/Applications/AgentOffice.app/Contents/Resources/app`，本机 bridge 与页面服务运行该版本。
- **网页测试**：`scripts/check-web.sh` 通过：typecheck、**50 个前端测试文件 / 588 项 Vitest**、lint、build、mock E2E 以及 **8 套真实 bridge 浏览器 E2E**（连同 mock 共 9 套）。
- **发布门禁**：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` 结果见第四节（S1–S9）。
- **数据验证**：只读检查 19 项中 17 通过、1 跳过（未启用远端主机）、**1 个历史遗留错误**——真实状态中存在 3 个重复的历史 message ID；未修改真实状态。数据源检查默认 6 通过、1 跳过，全部通过。
- **数据源验证**：`providers.json` 权限 `0600`、10 个 provider 结构合法、3 个本机 Agent 可执行、3 个 workspace 目录与 Git 状态正常；真实 Codex CLI 最小只读冒烟通过（3.6 秒）；备份归档只读可读（存在 17 个历史归档成员 JSON 解析异常，未做恢复验证）。
- **真实只读页面走查**：版本、首 Tab 跳转链接、真实 `/data/health`（26 项）、多仓弹窗、PR 看护空列表、Quick Open、SSE 事件流、5 个响应式宽度无横向溢出、0 控制台/页面错误、状态文件哈希前后一致。

## 二、发布与功能范围

| 版本 | 主题 | 主要内容 |
| --- | --- | --- |
| v1.75.0（19:26） | 目标、检查点、审阅闭环、数据健康与真实 E2E | Run Goals 完成标准（可选 `verifyCommand`、`maxIterations`、自动续跑与停止）；运行检查点与安全恢复（`checkpoints.py` + `docs/CHECKPOINTS.md`）；Codex 协调者持久恢复与 JSONL 事件展示；审阅面板“审核通过并提交 / 二次确认 Push / 创建 PR”闭环；Needs You 待处理收件箱与 Quick Open 命令面板；Composer 离线草稿；运行归档/移除对话框；只读数据与数据源校验 CLI + `/data/health` API + 系统健康面板 + SQLite 深度检查（临时副本，不改原库）、备份与密钥泄漏扫描；安全 Markdown 表格/图片与状态中文化；SSE 运行事件流后端与前端；无障碍与响应式打磨；停止证明对 macOS 仅剩僵尸进程组的 `EPERM` 修复。 |
| v1.76.0（20:44） | 多仓 Task Folder、可执行 Needs You、实时更新与加载优化 | 多仓项目与 Task Folder MVP（`multi_repo.py`、扫描/创建/检查/统一提交/安全释放与保护、`docs/MULTI_REPO.md`）；Needs You 收件箱新增失败 Worker 重试与等待 Worker 停止（两步确认）；SSE 实时更新接入工作区（真实浏览器 30–120 ms 刷新，带退避重连与轮询兜底）；首个 Tab skip link、`prefers-reduced-motion`、`aria-current`、移动端点击区域；中间宽度头部拥挤修复；React.lazy 拆分 8 个弹窗，首屏 JS+CSS gzip 约 207.8 → 136.5 kB（约 -34%）；README/README.en 更新。 |
| v1.77.0（21:38） | PR 看护 | `pr_watch.py` 与鉴权 `/pr-watches` API（创建/列表/切换/删除/立即检查）；仅轮询本机已登录 `gh pr view`（无 shell、30s 超时、环境最小化、错误脱敏截断）；失败检查/冲突/要求修改/新增评论数量指纹去重、恢复后重置、通过 requestId 幂等入队并唤醒协调者；暂停/已移除/非协调者运行只记录原因不提醒；审阅面板 `PrWatchPanel`（开启/检查/暂停恢复/刷新/二次确认删除、中文原因与错误映射、390px）；真实审阅 E2E 扩展假 `gh` 全流程（含隐私脱敏：评论正文与植入密钥不泄漏）；`docs/PR_WATCH.md`。 |
| v1.77.1（2026-12-17） | 验证期补丁 | 修复 `--check-network` 与 `/data/health` 数据源汇总在存在不可达端点时把“可达数”写成“不可达数”的文案缺陷（现为“X/Y 个端点 TCP 可达，Z 个不可达”），新增混合/全部可达两种单测；修复 transcript 缓存测试夹具跨秒导致首次读取触发状态纠正而误判缓存命中的测试不稳定问题（仅测试夹具，无产品行为变更）。 |

### 施工波次（并行 Codex Worker 与主线程收口）

- **W31–W51（v1.75.0）**：检查点后端、Goals 后端、Codex 恢复、数据健康 CLI 与深度检查、Markdown/状态本地化、Goals/检查点 UI、Needs You 收件箱、Quick Open、接线、Codex JSONL 展示、新功能真实 E2E、提交/Push/PR UI、离线草稿、审阅真实 E2E、运行归档 UI、`/data/health` API、健康面板、健康真实 E2E、响应式打磨、SSE 后端与前端。
- **W52–W59（v1.76.0）**：Needs You 重试/停止动作与 E2E、无障碍打磨、SSE 真实浏览器 E2E、多仓后端、多仓 UI、多仓真实 E2E、懒加载拆包、README 更新。
- **W60–W62（v1.77.0）**：PR 看护后端、PR 看护 UI 与测试、审阅真实 E2E 扩展。
- **主线程收口**：合并冲突处理（如 Goals 与检查点路由并存）、`group_liveness` 僵尸进程组修复、`openRun` 测试签名统一、Playwright `unroute` 竞态修复、README 套件数量/说明修正、`URLSearchParams` lint 导入、PR 看护原因中文化与断言同步、网络探测汇总修复、transcript 缓存测试夹具修复、各版本发布准备/门禁/部署/只读走查/文档记录。

## 三、最终产物与文件范围（主要）

- **后端新增/改动**：`checkpoints.py`、`health_check.py`、`run_stream.py`、`multi_repo.py`、`pr_watch.py`、`bridge.py`（Goals/检查点/API/SSE/审阅与 PR 看护/缓存/停止证明相关）、`orchestration.py`、`agent_sessions.py`、`log_events.py`、`code_workspace.py`、`scripts/verify-data.py`、`scripts/check.sh`。
- **前端新增/改动**：`web/src/components/health/`、`goals/`、`checkpoints/`、`needsyou/`、`commandpalette/`、`runarchive/`、`multirepo/`、`lazy/`、`review/PrWatchPanel.tsx` 等，`App.tsx`、`store/workspaceStore.ts`、`api/client.ts`、`api/types.ts`、`utils/eventStream.ts`、`utils/format.ts`、`utils/drafts.ts`、`components/shell/WorkspaceHeader.tsx` 等。
- **新增文档**：`docs/RUN_GOALS.md`、`docs/CHECKPOINTS.md`、`docs/AGENT_SESSIONS.md`、`docs/DATA_VALIDATION.md`、`docs/EVENT_STREAM.md`、`docs/MULTI_REPO.md`、`docs/PR_WATCH.md`、`docs/OVERNIGHT_20261216_PLAN.md`。
- **新增/扩展测试**：后端 `tests/test_checkpoints.py`、`test_run_goals.py`、`test_health_check.py`、`test_data_health_api.py`、`test_data_health_depth.py`、`test_run_stream.py`、`test_group_liveness.py`、`test_multi_repo.py`、`test_pr_watch.py`、`test_log_events.py`、`test_coordinator_session_resume.py` 等；前端新增各组件测试（合计 50 个测试文件 / 588 项）；真实 E2E `real-bridge-review.mjs` 扩展、新增 `web/tests/e2e/real-bridge-multirepo.mjs`。
- **记录文档**：`CHANGELOG.md`、`docs/GLOBAL_CHECK.md`、`docs/ORCA_ALIGNMENT_PLAN.md`、`docs/ACCEPTANCE.md`、`README.md`、`README.en.md`。

## 四、08:00 全量验证结果（最终版本 v1.77.1）

验证窗口于 07:51 开始（略早于 08:00），所有测试使用临时 state/端口/仓库/浏览器上下文；真实只读走查前记录状态文件哈希，走查后复核一致。

### 4.1 网页测试（`scripts/check-web.sh`）

| 检查项 | 结果 |
| --- | --- |
| typecheck | OK |
| Vitest | **50 个测试文件 / 588 项全部通过** |
| ESLint | OK |
| build | OK（首屏拆包生效） |
| mock E2E | OK（桌面 1440、移动 390、多宽度、懒加载、PR 看护/健康/多仓 mock 路由） |
| 真实 bridge E2E（8 套） | 基础、写入、控制面、黄金流程、路由/群发、审阅闭环（含提交/Push/创建 PR/PR 看护/390px）、新功能（Quick Open/Needs You/Goals/Checkpoints/SSE/系统健康）、多仓 Task Folder 全部 OK |
| 退出码 | 0 |

说明：首次于 v1.77.0 上运行的 `scripts/check-web.sh` 同样全绿（07:51:14–07:52:58）；补丁版 v1.77.1 于 07:53:33–07:55:13 复跑全绿。前端代码在补丁版未改动。

### 4.2 发布门禁（`ROUNDS=3 bash scripts/release-gate.sh`）

- 运行：2026-12-17 08:03:55–08:29:15 CST，`RELEASE GATE: PASS (1.77.1)`，退出码 0，**3/3 轮通过**。
- S1 仓库/语法/必需文件检查通过；S2–S4 全量 Python 测试 **704 项 OK**（343.7s）；S2 隔离 bridge 最小可用路径通过；S5 `sync-local.sh` 安装副本启动与基本流程通过；S6 三轮回归：每轮 Python **704 项 OK（1 项按环境跳过）**（338.2s / 336.4s / 337.6s）、每轮 **45/45 浏览器自检页通过**（50.6s / 51.4s / 50.4s）；S7 无密钥样式字符串；S8 `/health` `ok=true`、`version=1.77.1`；S9 交付验收通过。
- 首次门禁（候选 1.77.1，07:55:15–08:00:55）在 S2 失败一次：`test_cache_hit_and_source_invalidations` 读缓存得到 `miss` 而非 `hit`（根因与修复见第五节第 7 条）。修复测试夹具后重跑，以上为最终 PASS 结果。

### 4.3 数据验证（只读 CLI 与真实 `/data/health`）

- 命令：`python3 scripts/verify-data.py --state-dir "$HOME/.agent-office" --home "$HOME" --json`（只读）。
- 退出码 2，`overall=error`；唯一错误项是历史遗留数据问题，**不是本次运行引入**：
  - `data.orchestration.ids` error：发现 **3 个重复的历史 message ID**（同一 run 的 `messages` 中存在 3 个重复 ID）。除此之外 ID/顶层结构、引用完整性、状态与关联字段、时间戳、coordinator 字段形状、活跃 run 统计均通过。
- 数据项：19 项中 **17 ok / 1 error / 1 skip**（`remote-hosts.json` 未创建，跳过不计错）；重启前状态文件未修改。
- 深度结果：SQLite `quick_check` 通过（13 张表、共 35,949 行、`journal_mode=wal`，在临时副本上检查）；Code Workspaces 文件完整、worktree 无孤儿；`evidence.json` / `evidence.anchor` 可解析且 key 存在（仅结构检查，未验证签名）；密钥泄漏扫描 **4,037 个 state 文本/日志文件，未发现密钥值**；`browser-session.token` 与 state 目录权限符合建议；备份检查：330 个备份文件、44,135,525 bytes、最新 2026-12-15T02:32:39Z。
- 真实 `/data/health`（鉴权 API）：HTTP 200、`ok=true`，报告包含 **26 项检查**（data 19 项：17 ok / 1 error / 1 skip；sources 7 项：6 ok / 0 error / 1 skip），响应体与系统健康面板均**不包含绝对家目录路径**。

### 4.4 数据源验证

- **providers.json**：权限 `0600`（所在目录 `0700` 建议符合）、JSON 可解析、**10 个 provider 配置结构合法（2 个可用 key，未输出任何值）**；未回显密钥/令牌。
- **本机 Agent**：发现 3 个可用本机 Agent——Claude Code 2.1.326、Codex CLI 0.177.4、Gemini CLI 0.73.0；均在本机 `PATH` 可执行。
- **工作区 Git**：3 个 workspace 路径存在且为目录；`sources.git` 3 个 Git workspace 检查正常（只读探测远程/分支/worktree，细节不输出路径）。
- **端点可达性（`--check-network` 显式开启，仅 ≤3s TCP 连接，不发送密钥或 HTTP 请求）**：3 个已配置端点中 **1 个外网 API 可达（约 60 ms）、2 个本地服务端点不可达（连接被拒绝）**，结论为 `warn`：`1/3 个端点 TCP 可达，2 个不可达`。未运行本地服务时这是预期警告，不代表外网认证/模型可用性；默认关闭该探测时为 `skip`。
- **真实 Codex CLI 最小冒烟**：在临时空目录、`--sandbox read-only --ephemeral --skip-git-repo-check`、`codex exec --json` 下回复 `OK`；退出码 0、耗时 3.6 秒，事件类型 `thread.started`×1、`turn.started`×1、`item.completed`×1、`turn.completed`×1，`agentSaidOK=true`；未输出任何令牌。
- **备份归档只读检查**：`~/.agent-office/backups/` 下 1 个 `pre-reset-20261214-124423.tar.gz`（7,640,860 bytes，权限 `0644`），`tarfile` 只读打开成功，共 626 个成员（`.agent-office` 目录下 625、根级 1）；归档内 30 个 `.json` 成员中 13 个可解析、17 个解析失败（15 个 `UnicodeDecodeError`、2 个 `JSONDecodeError`，属于更早的归档载荷，未修改）。**未做解压恢复或恢复演练**。

### 4.5 安装副本与真实只读页面走查

- **部署**：`pnpm build` → `scripts/sync-local.sh` 同步到 `~/Applications/AgentOffice.app/Contents/Resources/app`（`VERSION=1.77.1`）→ `agent-office-stop.sh` 停止旧进程（旧 bridge 82494、旧 serve 82498 正常退出）→ `AGENT_OFFICE_NO_OPEN=1 agent-office-start.sh` 启动新进程（新 bridge 26954、新 serve 26957）；`/health` 返回 `ok=true version=1.77.1`；安装副本 `VERSION` 为 `1.77.1`。
- **路由**：`/`、`/index.html`、`/classic/`、`/work.html`、`/workbench.html` 均 HTTP 200；页面标题“Agent Office · 工作区”，`serve.py` 已注入浏览器会话令牌（脚本只检查存在性，不输出值）。
- **真实只读浏览器走查**（Chromium 无头，1280×900，`zh-CN`）：
  - 首 Tab 聚焦 `.ao-skip-link`（“跳到主要内容”）；页面含 `#ao-main-content`。
  - “更多操作”菜单 8 项：需要你处理（6 项）、快速打开命令面板、打开 Workbench、主机、配对与放置、刷新、多仓 Task Folder…、系统健康…、移除当前运行…。
  - 系统健康面板：真实 `GET /data/health` HTTP 200，渲染 **26 个检查项**，整体“发现问题”，无错误提示，面板文本与响应均无绝对家目录路径。
  - 多仓弹窗：真实 `GET /multi-repo/projects` HTTP 200（0 个项目、显示空态、无错误）；PR 看护：真实 `GET /pr-watches` HTTP 200（0 个 watch）。
  - `Ctrl+K` 打开命令面板（输入框存在，20 个可选项）；真实 Run 存在（`GET /orchestration/runs/current` 200）。
  - SSE：`GET /orchestration/runs/<id>/stream` HTTP 200，`content-type: text/event-stream`，首个事件块 63 bytes。
  - 响应式：1280/1024/900/768/390 宽度 `scrollWidth == innerWidth`，无横向溢出。
  - 控制台错误 0、页面异常 0。
- **只读证明**：走查前后 `orchestration.json`、`code-workspaces.json`、`providers.json`、`browser-session.token` 的 SHA-256 一致，且与 07:35 验证前快照完全一致；`orchestration.json` mtime 保持 12-16 19:25:51、`code-workspaces.json` 保持 12-15 21:03:19；`pr-watches.json` 仍未创建。真实状态 JSON/数据库内容全流程未被修改（仅服务重启/运行触碰 `state.lock` 与 SQLite `-shm` 运行时文件）。

## 五、验证期间发现并修复的缺陷

1. **v1.75.0 门禁首轮失败：macOS 僵尸进程组 `EPERM` 导致停止证明 `502 stop_unknown`**（`test_worker_stop_proves_runner_and_agent_groups_exited`）。修复 `code_workspace.group_liveness`：`os.killpg(pgid, 0)` 返回 `PermissionError`/`EPERM` 时检查 `process_start_identity(pgid)`；身份匹配判为存活但不可读，身份不匹配按 PID 复用处理，无期望身份时以 `group_unreadable_gone` 证明退出；新增 7 项 `tests/test_group_liveness.py`；门禁重跑 3/3 通过。
2. **v1.76.0 门禁首轮失败：README 重写漏列 `scripts/global-check.sh`**（`test_global_check_is_documented_and_listed`）。在 README/README.en 补充说明后门禁 3/3 通过。
3. **v1.76.0 前端真实 E2E 暴露三类问题**：`openRun` 测试签名不一致、多仓 E2E 中 Playwright `page.unroute` 与紧随 `DELETE` 的列表刷新请求竞态、新功能与多仓真实 E2E 合并后脚本未对齐；分别修正调用签名、限定路由匹配并在 80ms 后解除（以请求计数代替 `waitForResponse` 等待）、清理调试代码后整套 check-web 通过。
4. **v1.77.0 审阅 E2E 发现 PR 看护原因缺中文映射**：后端返回的 `run_not_coordinator` 等被原样显示英文；补充 `run_not_coordinator` / `run_missing` / `run_removed` 映射与 6 项测试，同步更新 E2E 断言。
5. **v1.77.0 check-web 首跑 ESLint `no-undef`**：`real-bridge-review.mjs` 未导入 `URLSearchParams`；从 `node:url` 导入后整套通过。
6. **v1.77.1 来源：08:00 数据源验证发现网络探测汇总文案计数错误**：`--check-network` 有不可达端点时把可达数写成不可达数（实测 1/3 可达、2 个本地端点拒绝，却显示“1/3 个端点 TCP 不可达”）。修复为“X/Y 个端点 TCP 可达，Z 个不可达”，新增单测覆盖混合与全部可达两种文案；以真实状态复验输出正确。
7. **v1.77.1 来源：门禁首轮失败 `test_cache_hit_and_source_invalidations`（`'miss' != 'hit'`）**：定向复现确认是测试夹具竞态——DB Worker 的 DB 行时间戳与 code-workspace 夹具时间戳分别取当前秒，跨秒时首次 transcript 读取触发 `process_liveness` 状态纠正并保存，源指纹变化使该次缓存保守跳过，导致第二次读取仍为 `miss`。修复夹具：DB Worker 的 `startedAt`/`endedAt` 直接取 DB 行时间戳；跨秒定向复现 3/3 通过、模块测试通过、三轮门禁重跑通过。产品缓存行为未改（状态漂移时首次读取重建、不缓存过期内容）。
8. **其他**：README 宣传视频标注补充“v1.72.0 录制”；改单套件数量表述（9 套浏览器 E2E = mock + 8 真实）；合并冲突与格式问题按主线程复测收口。

## 六、诚实边界与未完成项

- **真实状态历史重复消息 ID**：只读校验唯一 error 为 3 个历史重复 message ID；遵循“不修改真实 `~/.agent-office`”未修复，需后续在备份后执行数据修复/去重。
- **多仓 Task Folder（MVP）**：仅支持本地父目录的直接子目录（不递归、不含子模块、不克隆远端）；Task Folder 释放后保留分支；folder 模式暂无单仓 diff；无 PR rollup 与自动合并。
- **PR 看护**：仅通过本机已登录的 `gh` 轮询 GitHub/企业 GitHub PR；无 Webhook；不解析评论/检查日志正文；只提醒协调者而不直接改代码；不自动 push、合并或推进 PR；生产 30s 超时复用短超时单测验证的同逻辑终止路径，未真实等待 30s。
- **模型恢复真实冒烟有限**：Codex CLI 已做真实最小调用；Claude 真实恢复未对在线 API 完整演练（仅临时态/单元/集成测试）。数据源 `--check-network` 只探测 TCP 可达，不验证 TLS/认证/模型/业务接口。
- **备份恢复**：最新 `.tar.gz` 只读打开成功，但 17 个历史归档成员 JSON 无法解析；未进行真实解压恢复，不能宣称“可完整恢复”。
- **未完成的产品方向**：Durable Workflows、会话宿主内的 PTY/Workbench 终端、第三方集成（GitHub/Linear/MCP 深度集成）、移动推送与 E2EE/离线队列持久化、多仓 PR rollup/自动合并、完整 WCAG/读屏/Windows 验证；部分桌面小控件与移动端细节仍可打磨。
- **`--check-network` 两个本地端点未启动**：`warn` 仅表示本机对应服务未在监听；外网端点可达 ≠ 密钥或模型可用。
- **一次意外的真实只读 `gh` 调用**：W62 Worker 在 shell 检查中因 zsh 反引号引用意外执行了一次只读 `gh pr view`，未返回结果、未产生写入；仓库与 E2E 流程仍只使用假 `gh`。已记录在 Worker 日志中。
- **夜间定时器**：约 2 小时一档巡检（23:37、01:36、03:36、05:35 均通过）；最后一个计时器到后台时限被系统停掉，但已按计划在 07:35 写入唤醒输出，未影响任何验证或部署。

## 七、如何复现验证（开发侧）

```bash
# 网页测试（typecheck / Vitest / lint / build / 9 套浏览器 E2E）
bash scripts/check-web.sh

# 三轮发布门禁（S1–S9）
ROUNDS=3 CHROME_BIN=/Applications/Chromium.app/Contents/MacOS/Chromium bash scripts/release-gate.sh

# 数据与数据源只读校验
python3 scripts/verify-data.py --state-dir "$HOME/.agent-office" --home "$HOME" --json
python3 scripts/verify-data.py --state-dir "$HOME/.agent-office" --home "$HOME" --check-network --json
```

- 测试与真实校验只读约束：不写入真实 `~/.agent-office`；`scripts/verify-data.py` 仅读取并在临时副本上做 SQLite `quick_check`；发布门禁与 E2E 使用临时目录/端口/仓库。
- 证据日志位于本机 `/tmp/verify_*` 与 `/tmp/verify_final_1771_*`，关键结论已同步到 `docs/GLOBAL_CHECK.md` 与本节报告。
