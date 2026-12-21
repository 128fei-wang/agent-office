# 竞品观察雷达 v0.1（Competitor Radar · E3）

工作台「生态中心 → 竞品雷达」里的只读 GitHub 观察面板：按 Orca 优先采集 5 家竞品的代理指标，生成按日期归档的每日日报（Markdown，所有动态带 GitHub 原始链接），记录能力矩阵及其 diff，并在有工作区时把日报创建为可见的工作台 Run。

## 覆盖竞品（默认，按优先级）

| 竞品 | GitHub 仓库 | 说明 |
|---|---|---|
| Orca（优先对标） | `stablyai/orca` | 默认能力矩阵有依据 `docs/ORCA_ANATOMY.md` 的基线证据链接 |
| Cline | `cline/cline` | 能力矩阵初始为「未知」，等待运营/后续采集补证据 |
| n8n | `n8n-io/n8n` | 同上 |
| Dify | `langgenius/dify` | 同上 |
| OpenHands | `All-Hands-AI/OpenHands` | 同上 |

## 采集指标（GitHub REST API，只读）

- 仓库：Stars、Forks、未关闭 Issues 数、pushed_at、html_url（`GET /repos/{owner}/{repo}`）。
- Releases：最近 5 条 tag / published_at / html_url。
- Commits：最近 5 条 sha / 首行 message / 日期 / html_url。
- Issues：最近 5 条非 PR Issue（过滤 `pull_request`）/ state / html_url。
- 令牌只从 `GITHUB_TOKEN` 或 `GH_TOKEN` 环境变量读取，不落盘、不回显；未配置令牌时匿名调用（每小时 60 次配额）。API 基础地址可用 `AO_RADAR_GITHUB_API` 覆盖（测试用本地 mock）。
- 单个竞品失败不阻塞整体：写入日报「数据缺口」并记录 `code`（`rate_limited` / `repo_not_found` / `network_error` / `github_error` / `bad_github_response`）；全部失败返回 `502 radar_collect_failed`。

## 每日摘要与能力矩阵 diff

- 每日一份按 `radar-YYYY-MM-DD` 命名的日报；同一天重复生成会替换当日日报，历史日报最多保留 14 份。
- 首次生成：输出「首次采集基线」（Stars/Forks/Issues + 最新 Release/最近提交链接）与「首次记录能力矩阵基线」。
- 后续生成：相对上一份快照输出 `ΔStars`、`ΔForks`、`Δ未关闭 Issues`、新 Release、新提交、新 Issue、新关闭 Issue，全部带 `html_url` 链接；能力矩阵变化输出「竞品 · 能力：旧状态 → 新状态（证据链接）」。
- 能力矩阵默认 5 竞品 × 8 项能力（并行 Agent、隔离 worktree、审批与权限、文件/编辑器/终端、MCP/插件、工作流与自动化、通知与移动端、开源仓库），状态取值 `yes/partial/no/unknown`；可通过 `POST /extensions/radar/matrix` 更新单个单元格（证据必须是 http(s) URL）。
- 证据来自 GitHub API 返回的 `html_url`；指标是代理值，不代表产品质量结论。

## 作为工作台 Run 可见

- 生成日报时调用 `ORCHESTRATION.create_run({ objective: "竞品观察雷达日报 <date>：…", workspaceId })`，工作区优先取请求体 `workspaceId`，否则取已有工作区的第一个；创建的 Run 出现在工作台运行列表，日报中显示 Run 编号并写入磁盘 `competitor-radar.json`。
- 没有可用工作区或 Run 服务时仍生成日报，`runId=""` 并在 `runError` 与日报中注明原因。

## API（浏览器会话必需，挂在 `/extensions/radar*`）

| 方法与路径 | 说明 | 成功状态 |
|---|---|---|
| `GET /extensions/radar` | 当前状态：竞品、能力矩阵行、历史日报摘要、最新日报全文 | `200 {"radar":{...}}` |
| `POST /extensions/radar/refresh` | 采集并生成今日日报；body 可带 `{"workspaceId":"ws-..."}` | `200 {"report":{...},"radar":{...}}` |
| `POST /extensions/radar/matrix` | 更新能力矩阵：`{"changes":[{"competitorId","capabilityId","status","evidence"}]}` | `200 {"matrix":[...],"updated":N,"radar":{...}}` |
| `GET /extensions/radar/reports/<reportId>` | 读取历史日报全文（`radar-YYYY-MM-DD`） | `200 {"report":{...}}` |

错误体沿用扩展中心的 `{"error","code"}`：`bad_matrix`、`invalid_id`、`not_found`、`radar_collect_failed`、`rate_limited` 等；前端 `ecosystemErrorText` 映射为中文提示。

## 存储与安全

- 状态文件 `<state>/competitor-radar.json`（`0600`，原子替换；损坏时重命名备份并以默认配置启动），包含竞品、能力矩阵、最近 14 份日报、上一次快照与上一次矩阵。
- 路由位于 `extension_runtime.py` 的扩展中心分发内（`bridge.py` 行数不增，21562 ≤ 21564），复用浏览器会话校验与响应脱敏；`extension_runtime` 初始化时把 `ORCHESTRATION` 与 `CODE_WORKSPACES` 回调传入雷达，用于创建工作台 Run。
- 测试只使用临时 state / 临时端口 / 本地 mock GitHub HTTP 服务，不访问真实 `~/.agent-office` 与真实 GitHub；真实采集只在生成首份日报证据时显式执行一次。

## 首份真实日报与验证

- 首份真实日报（2026-12-19，真实 GitHub API，5 家竞品）：
  - `docs/evidence/competitor-radar-live-2026-12-19.md`
  - `docs/evidence/competitor-radar-live-2026-12-19.json`
- 后端测试：`tests/test_competitor_radar.py` 5 项（路由、基线/次日 diff/矩阵 diff/Run 创建/重载、部分/全部失败与缺工作区、网络错误映射/令牌不落盘/损坏备份、真实 bridge + mock GitHub HTTP 路由）。
- 前端：`EcosystemPanel.test.tsx` 雷达 UI 用例 + `ecosystemUtils.test.ts` 链接解析/能力色调用例。
- 真实 bridge 浏览器 E2E：`web/tests/e2e/real-bridge-radar.mjs`（mock GitHub API：生成首份日报 → 证据链接可点击 → 读写 0600 状态 → 工作台 Run 创建并显示 Run 编号 → 更新矩阵与增量数据 → Stars +5 / 新 Release v1.2 链接 / 矩阵 diff → 390px 无溢出 → 零控制台/页面错误）。

## v0.1 已知边界

- 每日摘要按日期归档，但**自动定时触发未实现**：v0.1 需在工作台点击「生成今日日报」或调用 `POST /extensions/radar/refresh`；自动每日调度、通知推送留待后续。
- 竞品清单固定为默认 5 家（Orca 优先），暂不提供新增/删除竞品的 UI 或 API。
- 能力矩阵是人工维护的基线（默认只有 Orca 有证据填充），不自动推断其他竞品能力；diff 仅反映经 `POST /extensions/radar/matrix` 的显式更新。
- 仅采集 GitHub 公开代理指标；不采集私有仓库、Discord/Slack、定价页或非 GitHub 渠道。
- 工作台 Run 只有 objective 摘要，不附带完整日报正文（正文保存在雷达状态文件中；后续可把 markdown 写入 Run 上下文/工件）。
