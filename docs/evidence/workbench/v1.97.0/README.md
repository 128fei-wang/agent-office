# v1.97.0 工作台作业证据（2026-12-23）

- 工作台：本机 Agent Office（开发期 1.95.0 → 发布后 1.97.0）；开发主会话 `ags-6aca9e97759b`；`scripts/workbench_dev.py dispatch` 从任务单派工（派工时编号 T96-1..5，v1.96 插队后顺延改号 T97-1..5），Worker 在独立 worktree 运行；主线程审查/复测后 `accept`（`mergedToBase=true` 自动合入原分支 `feature/v1.96-review-delivery-card`（现 `feature/v1.97-review-delivery-card`））。
- 任务：
  - T97-1 主会话行内批注后端（Claude）：`disp-b04cc8fa6efd` → `cr-12634019d2` → merge `5d5de9f`（3 files，+873）。
  - T97-2 主会话行内批注面板前端：Gemini 首次 `disp-0f7229ae7f17` → `cr-ee377ac7f8` 在 60s 内 `failed: non_zero_exit`（免费 key 5 请求/分钟 `RetryableQuotaError`，只产出 4 文件 +679 缺 `SessionAnnotations.test.tsx`）；按任务单约定同一任务单改派 Claude `disp-45c3e892a826` → `cr-d41803d707` → merge `d0ffe23`（5 files，+1288）。
  - T97-3 交付卡只读聚合后端（Claude）：`disp-618f0ac11664` → `cr-21e3db99fe` → merge `555fbab`（3 files，+1573）。
  - T97-4 交付卡前端组件：Gemini `disp-f5f3ba7737e5` → `cr-523725efe0` 在 57s 内 `failed: non_zero_exit`（`RetryableQuotaError`，只产出 `deliveryUtils.ts` +271）；改派 Claude `disp-bee213ae9e76` → `cr-04c4ae3d6f` → merge `fe72767`（5 files，+2228）。
  - T97-5 接线 + 真实 bridge E2E（Claude）：`disp-d3cf8e5fd890` → `cr-74119e39b7` → merge `43a7f76`（14 files，+1690 -27）。
- Gemini 额度（实测）：免费 key `gemini-3-flash-preview` 5 请求/分钟 / 20 请求/天，超限在 Worker 60s 窗口内表现为 `non_zero_exit`；已记入 `docs/DOGFOOD_LOG.md`。
- 审查/复测记录（主线程）：
  - T97-1：worktree 内 `tests.test_session_annotations` + `tests.test_agent_chat` 22 项 OK；核对路由 `parts` 匹配、发送失败不改状态、0600 原子写/损坏备份。
  - T97-2：worktree 内 typecheck / lint / format:check 通过；`annotationUtils.test.ts` 16 项 + `SessionAnnotations.test.tsx` 11 项通过；核对锚点/校验/状态操作/390px 样式。
  - T97-3：worktree 内 `tests.test_delivery_card` + `tests.test_extension_runtime` + `tests.test_worktree_board` 56 项 OK；核对链尾解析/降级/PR Watch/评论计数/evidence/actions。
  - T97-4：worktree 内 typecheck / lint / format:check 通过；`deliveryUtils.test.ts` 12 项 + `DeliveryCard.test.tsx` 18 项通过；核对复制降级与摘要文本。
  - T97-5：合并 v1.96.0（外部 Agent，`46920a5`）到 v1.97 分支（`81be3be`）后，`bash scripts/check-web.sh` 全绿（typecheck、120 测试文件 / 1345 项 Vitest、lint、format:check、build、mock E2E + 18 套真实 bridge E2E，含新增 `real-bridge-review-card.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 独立复验（2026-12-23，提交 `81be3be` 的干净 worktree）：`python3 -m unittest discover -s tests` **1046 项 OK（658.1s；较 v1.96 新增 24 项）**；`pnpm --dir web test --run` **120 个测试文件 / 1345 项 Vitest 通过**；typecheck / lint / format:check / build 通过；`bash scripts/check-web.sh` 全绿（mock E2E + 18 套真实 bridge E2E，含新增 `real-bridge-review-card.mjs`）；`bash scripts/check.sh` 通过（bridge.py 21564 ≤ 21564）。
- 发布门禁（2026-12-23，提交 `19e7c13`）：`ROUNDS=3 CHROME_BIN=... bash scripts/release-gate.sh` → `RELEASE GATE: PASS (1.97.0)` **3/3 轮**（约 52 分钟；S1 行数预算 bridge.py 21564 ≤ 21564、work.html 14009 ≤ 14009；S2–S4 1046 项 OK 658.570s；S2 隔离 bridge 3/3 页面 2.3s；S5 安装副本 3/3 页面 2.0s；S6 三轮 Python 套件 1046 项 OK 648.175s / 655.321s / 654.454s + 45/45 浏览器自检页 76.6s / 150.8s / 229.7s；S7 无密钥样式字符串；S8 health version=1.97.0 bootId=e9c67c45；S9 通过）。
- 部署与自用验收（2026-12-23）：`scripts/sync-local.sh "$HOME/Applications/AgentOffice.app/Contents/Resources/app"` 同步 1.97.0，重启 bridge（pid 21547）/ serve（pid 21550）；`/health` `ok=true version=1.97.0 bootId=11c36bcf2f59a787`，根页面 200，外部 Agent 接入服务 8790 仍监听；无头浏览器走查（截图 `wt/ao-look-v197/`：desktop-home / desktop-annotations / desktop-delivery / desktop-selfuse-sent / mobile-annotations / mobile-delivery）：主导航 5 项、开发主会话改动面板 DiffViewer 选行 → 加批注（待发送 1）→ 标记已解决（已解决 1）→ 删除（归 0）、工作树 50 张卡片均带「交付卡」→ 交付卡显示改动/4 条证据/操作、复制摘要出现「已复制」、关闭、390px 批注区与交付卡均无横向溢出（scrollWidth=390）、零控制台/页面错误；自用验收：真实主会话 `ags-494a58c30714`（项目工作区，真实 Claude owner）对 `docs/REVIEW_DELIVERY.md` 两行未提交改动添加 2 条批注 → 发送给主 Agent（2 条）→ 已发送 2、主会话新增 1 条含 `docs/REVIEW_DELIVERY.md:90/91` 与正文的 `user_message`（`requestId=annot-177a8ff5de57`），owner 12.7s 内按批注修改两行并汇报；会话已停止并归档，临时改动已还原。
- 发布证据：`docs/ACCEPTANCE.md` §1.97.0、`docs/GLOBAL_CHECK.md` §1.97.0、`docs/REVIEW_DELIVERY.md`；机器可读摘要 `workers.json`（脱敏：无 token/密钥）。
