## Agent Office v2.13.1

**看见 AI 团队，把事做完。** 本地优先的多 Agent 编排工作台：协调者拆解与验收、Worker 在隔离 worktree 中执行真实改动，人类只处理「需要你处理」。

### 本次更新（自 v1.78.0 → v2.13.1）

- **键盘优先**：`g` 然后 `m / w / b / t / f / e` 切六个视图，`g n` 打开「需要你处理」，`g x` 打开「添加外部 Agent」，`?` 打开快捷键帮助（导航 / 列表 / 面板 / 全局 / 输入）；Needs You 收件箱与工作树看板支持 `j / k`（↑ / ↓）、`Home / End`、`Enter`；记住上次视图。
- **命令面板（⌘/Ctrl+K）**：视图 / 会话 / 运行 / 操作分组；导航命令显示 `g w` 等快捷键与「当前」提示；最近使用置顶；中文状态搜索（「已完成」「失败」「运行中」）；可搜索全部运行（不受 50 条默认容量截断）。
- **外部 Agent 协作 v2**：一键「开启公网入口」（cloudflared quick tunnel 自动下载；429 限流自动回退 localhost.run，并显示来源徽标），公网邀请指令与邀请码；内置 **A2A 兼容端点**（`/.well-known/agent-card.json`、`POST /a2a?key=…` 的 `message/send` / `tasks/get` JSON-RPC），Card 基址跟随 https 隧道；外部 Agent 结果进入统一「需要你处理」。
- **Needs You 统一收件箱与 AI 同事**：审批 / Gate / 失败 Worker / 等待 / 工作流 / 外部结果 / 返工升级集中处理（类型筛选 chips + 记忆、`j/k` 键盘导航）；AI 同事（模板 Bot + SOUL/MEMORY + 自动化绑定 + 运行记录）。
- **离线与可发现性**：断线时状态栏显示「离线 · 正在重连…」与中文「无法连接本机服务…」文案（不再出现英文 `Failed to fetch`），恢复后自动回到「已连接」；标签页标题显示「待处理 N · Agent Office」/「运行中」。
- **筛选记忆与搜索**：工作树看板状态 / 搜索 / 排序（最近更新 / 状态优先 / 名称）、Needs You 类型、AI 同事搜索 + 状态、协作时间线类型 + 搜索 + Agent 聚焦均在刷新后保留；工作树搜索支持中文状态标签与模型名。
- **资源清理**：工作树看板「清理旧工作树」批量释放已结束运行的旧 Worker worktree 与分支（dry-run 预览 → 确认 → 结果 + 刷新；未提交改动 / 未合入提交 / 被占用的自动保留；已合入本地基线的分支无需推送即可删除）。
- **其他**：工作树看板、行内批注 + 交付卡、Reviewer 自动返工 + 熔断 + 升级、时间线 / 工作流 / 生态中心等（详见 `CHANGELOG.md` 与 `docs/ACCEPTANCE.md`）。

### 质量与验证

- 每版独立复验：`python3 -m unittest discover -s tests` **1192 项 OK**；`bash scripts/check-web.sh` 全绿（**131 个测试文件 / 1615 项 Vitest** + mock E2E + **20 套真实 bridge E2E**）；`bash scripts/check.sh` 通过。
- 发布门禁：`ROUNDS=3 bash scripts/release-gate.sh` → `RELEASE GATE: PASS (2.13.1)` 3/3 轮（S1–S9）。
- 证据：`docs/ACCEPTANCE.md`、`docs/GLOBAL_CHECK.md`、`docs/evidence/workbench/<version>/`、`CHANGELOG.md`。

### 已知边界

- 早期开源原型，不是生产级可观测平台或硬化沙箱；本地优先，公网访问依赖隧道（cloudflared / localhost.run）。
- 公网入口的端到端链路已在本地 E2E 与真实隧道可达性上验证，尚未在第二台机器上做完整实测。
