# Agent Office 通宵打磨晨报（2026-12-23 18:35 → 2026-12-24 09:00）

> 工作台：**http://127.0.0.1:5173/**（安装副本已同步最新版本，bridge 8787 / serve 5173 均在运行）。
> 本轮夜间共发布 **v2.0.0 → v2.12.0** 共 14 个版本（全部 `--no-ff` 合入 `dev` 并打 annotated tag；每版均通过 3 轮 `release-gate` S1–S9、证据在 `docs/evidence/workbench/<版本>/`、验收在 `docs/ACCEPTANCE.md` §对应版本 与 `docs/GLOBAL_CHECK.md`）。

## 1. 现在打开就能用的顺手功能（速查）

- **键盘优先**：`g` 然后 `m / w / b / t / f / e` 切 主会话 / 工作树 / AI 同事 / 协作时间线 / 流程与自动化 / 生态中心；`g` 然后 `n` 打开「需要你处理」收件箱；`g` 然后 `x` 打开「添加外部 Agent」；`?` 打开「键盘快捷键」帮助（含 导航 / 列表 / 面板 / 全局 / 输入 五组）；`⌘K` 命令面板（视图、会话切换、运行搜索、操作命令、最近使用置顶；导航项显示 `g w` 等快捷键与「当前」提示）。
- **列表键盘导航**：Needs You 收件箱与工作树看板里 `j` / `k`（或 ↑ / ↓）在各项主操作/卡片间移动焦点，`Home` / `End` 首尾，`Enter` 打开；输入框内不拦截。
- **筛选记忆**：工作树看板（状态 chips + 搜索 + 排序：最近更新 / 状态优先 / 名称）、Needs You 类型 chips、AI 同事（搜索 + 状态）、协作时间线（类型 + 搜索 + Agent 聚焦）刷新/重开后保留；命令面板「最近使用」最多 5 条置顶；「记住上次视图」（关闭视图后刷新停在主视图）。
- **搜得更准**：⌘K 可直接搜中文状态（「已完成」「失败」「运行中」），且能搜到**全部**运行（不再被 50 条默认容量截断）；工作树搜索支持中文状态标签与模型名（如「待验收」「失败」「claude」）。
- **外部 Agent（公网 + A2A）**：面板一键「开启公网入口」（优先 cloudflared，自动下载，429 时限流自动回退 localhost.run，运行中显示「来源」徽标）、生成接入指令/邀请码、公网 Agent Card 与 A2A 端点（https 基址正确跟随隧道）。
- **离线/断线安心**：bridge 暂停时状态栏显示「离线 · 正在重连…」，页面不出现英文 `Failed to fetch`；bridge 恢复后自动回到「已连接」。标签页标题显示「待处理 N · Agent Office」/「运行中 · …」。
- **观感与可访问性**：浅色/深色/跟随系统、390px 移动端零横向溢出、全视图零无名称控件（`ux_audit` 13 个界面）。

## 2. 夜间发布版本一览

| 版本 | 主题 | 要点 |
|---|---|---|
| v2.0.0 | 外部 Agent 协作 v2 | 公网隧道管理器（cloudflared 自动下载）、A2A Agent Card / `/a2a` JSON-RPC、面板公网入口与 A2A 信息 |
| v2.0.1 | 功能测试即时修复 | cloudflared 429 快速失败 + localhost.run 备用隧道；⌘K 视图导航命令（中英文关键词） |
| v2.1.0 | 键盘导航 | `g` 序列切 6 视图、`?` 快捷键帮助弹层、记住上次视图、导航 tooltip 提示快捷键 |
| v2.2.0 | 好用升级 2 | 工作树看板状态筛选 chips + 搜索 + 空态；Needs You 类型筛选 chips；公网入口来源徽标 |
| v2.3.0 | 稳定好手感 | 网络错误统一中文文案（`NETWORK_UNREACHABLE_MESSAGE`）；StatusBar 离线重连态；A2A Card / `/join` 基址跟随 https 隧道 |
| v2.4.0 | 顺手延续 1 | 命令面板「最近使用」MRU；工作树筛选记忆；Needs You 类型筛选记忆 |
| v2.5.0 | 顺手延续 2 | 工作树排序（持久化）；⌘K 切换主会话；修复最近使用不落盘、关闭视图后刷新弹回 |
| v2.6.0 | 顺手延续 3 | Needs You 收件箱 `j/k/Home/End`；导航命令「当前」hint；标签页标题反映待处理/运行中；2 处门禁抖动测试修复 |
| v2.7.0 | 顺手延续 4 | 工作树看板 `j/k/Home/End`（含初始焦点在下拉时放行 j/k）；AI 同事筛选记忆 |
| v2.8.0 | 可发现性 | 命令面板导航命令显示 `g w` 等快捷键；快捷键帮助新增「列表」分组 |
| v2.9.0 | 顺手延续 6 | 面板快捷键 `g n` / `g x` + 帮助「面板」分组；协作时间线筛选记忆 |
| v2.10.0 | 清理重复命令 | ⌘K 删除 5 条重复命令、需要你处理带 `g n` hint；顶栏 tooltip 带 `（g 然后 n/x）`；workflow 测试竞争修复 |
| v2.11.0 | 搜得更准 | ⌘K 运行中文状态搜索；工作树搜索中文状态标签 + 模型；pr_watch 测试抖动修复 |
| v2.12.0 | 搜索全部运行 | ⌘K 非空查询用全量运行搜索集（不受 50 条默认容量截断），空查询与最近使用路径不变 |

（v2.0.0 之前同日已发布 v1.93–v1.99，见各自 ACCEPTANCE 段落。）

## 3. 全量功能测试与修复（2026-12-24 07:45–07:50 最终走查，针对 2.11.0 部署；2.12.0 另单独走查）

- `full_walk.cjs`：17/17 步通过，0 控制台错误（主会话/工作树/AI 同事/时间线/流程/生态/Needs You/外部 Agent/主机配对/⌘K/新建运行/侧栏搜索/移动端 390px 三屏）。
- `deep_probe.cjs`（主题切换、命令面板、AI 同事新建弹层、生态中心 4 tab、主机与配对 4 tab、时间线点击、工作流视图）：全部 ok，0 错误。
- `deep_probe2.cjs`：palette 运行搜索 / AI 同事编辑弹层 / 卡片选择 / 工作流交互 / Needs You + 外部 Agent 全部 ok，0 错误。
- 回归探针全部通过：`verify_240`（工作树/Needs You 筛选记忆）、`verify_250`（关视图刷新、排序持久化、⌘K 最近使用与切会话）、`verify_260`（标签页标题 `待处理 7 · Agent Office`、导航「当前」hint、Needs You `j/k/Home/End`）、`verify_270`（工作树 50 卡 `j/k/End/Home`、AI 同事筛选 `review`+启用中刷新恢复）、`verify_280`（⌘K `g w`/`?`、帮助 5 分组）、`verify_290`（`g n`/`g x`、时间线筛选 `failed`+`zzz` 刷新保留）、`verify_2100`（5 个搜索词无重复命令、`needs-you` 带 `g n`、顶栏 tooltip）、`verify_2110`（⌘K「已完成」24 条运行、「失败」1 条；工作树「待验收」5/50、「失败」39/50、模型 `claude` 18 张）、`explore_flows`（g 序列、帮助、卡片打开、会话切换刷新保留）。
- 真实隧道：UI 点开启公网入口 → 来源徽标「localhost.run」→ 公网 Agent Card 200（`url` 为 https）→ 关闭 0.5s 回到未开启，无残留进程。
- 断线重连（`verify_230_reconnect`）：kill bridge → `statusbar-offline`「离线 · 正在重连…」、正文无 `Failed to fetch`、出现「无法连接」中文文案 → 重启 → 自动恢复「已连接」；非网络控制台错误 0。
- 深色主题（`dark_walk`）0 错误；性能（`perf_measure`）：FCP 56ms、header 77ms、80 条运行渲染 78ms、视图切换 81–104ms；可访问性审计（`ux_audit`）13 个界面：未命名控件 0、横向溢出 0。
- 每版本独立复验：Python `unittest` 1162 项全过；前端 `check-web.sh` 131 个测试文件 / 1597–1602 项 Vitest + 20 套真实 bridge E2E；每版 3 轮 `release-gate` S1–S9 全 PASS。

### 走查发现并修复的缺陷（`docs/DOGFOOD_LOG.md`）

1. 断线时状态栏/Worker 面板显示英文 `Failed to fetch` → 统一中文错误 + StatusBar 离线重连态（v2.3.0）。
2. 公网入口 Agent Card / `/join` 基址写死 `http://`（https 隧道下不匹配）→ 跟随隧道公网地址 / `X-Forwarded-Proto`（v2.3.0）。
3. 命令面板「最近使用」在真实关闭（父组件卸载）时不落盘 → 同步 `recentIdsRef` 保存（v2.5.0）。
4. 关闭工作树/AI 同事/时间线/流程/生态视图后刷新又弹回 → `closeWorkspaceView()` 写回 `main`（v2.5.0）。
5. ⌘K 搜索「生态中心/协作时间线/工作流/AI 同事/主机」各出现 2 条重复项 → 删除 5 条重复 `baseCommandActions`（v2.10.0）。
6. ⌘K 搜不到超出默认容量（50 条）的旧运行 → 非空查询使用全量运行搜索集（v2.12.0）。
7. 门禁抖动测试 4 个：`test_tunnel_routes_and_status`（directBaseUrl 跨调用 LAN IP 变化）、`test_orchestration_permission_dispatch_validation_and_steer_inheritance`（60s 轮询在门禁加压下不够）、`test_schedule_and_webhook_trigger_deduplication`（两个 store 实例竞争写状态文件）、`test_autopoll_triggers_without_manual_check_and_stops_cleanly`（1s 轮询间隔下 `duplicate` 覆盖 `notified`）→ 均以仅测试改动修复并 3 次门禁 PASS 验证。

## 4. 已知限制 / 建议的下一步

- 移动端为响应式 Web，无原生 App/推送；远程访问需借助隧道或配对，未内建端到端加密中继。
- cloudflared quick tunnel 在本机网络常被 Cloudflare 限流（429），已自动回退 localhost.run（第三方隧道，稳定性取决于其服务）；如需稳定公网域名建议配置自有 cloudflared named tunnel 或反向代理。
- 时间线筛选记忆不跨来源（切换示例/其它会话时显式重置，属既有设计）；工作树排序 3 种固定模式；命令面板「最近使用」无手动清除入口。
- 主会话选中的 Provider/权限模型切换、bundle 体积、bridge 深度拆分等长期项仍在 backlog。

## 5. 如何复验

```bash
cd /Users/hashmai/Desktop/claude-work/agent-office
python3 -m unittest discover -s tests
bash scripts/check-web.sh
bash scripts/check.sh
ROUNDS=3 CHROME_BIN="$HOME/.local/lib/chrome-headless-shell-mac-arm64/chrome-headless-shell" bash scripts/release-gate.sh
# 部署后真实入口走查：wt/func/final_sweep.sh（日志 wt/func/final-sweep.log）
```
