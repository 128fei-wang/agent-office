# T98-5 · 真实 bridge E2E（real-bridge-rework.mjs：AI 审阅 verdict + PR 失败自动返工 3 次 + 熔断升级 Needs You + 交付卡）（Wave 3，依赖 T98-1..4 已合入）

## 目标
新增真实 bridge 浏览器 E2E `web/tests/e2e/real-bridge-rework.mjs` 并登记 `scripts/check-web.sh`：验证 AI 审阅（mock Provider 返回 `request_changes` + findings）在交付卡展示；假 `gh` 连续 4 次失败检查触发 PR 看护自动返工 1/2/3 次（同 worktree `continue_run` 续作）→ 第 4 次达上限 → 熔断升级 → 顶栏 Needs You 出现 `rework_exhausted` 项 → 跳转打开交付卡显示 `3/3` 与升级提示。

## 现有基础（先读）
- `web/tests/e2e/real-bridge-needs-you.mjs`（真实 bridge + 临时 state + fake agent + Needs You 断言）、`web/tests/e2e/real-bridge-quick-ask.mjs`（`startMockProvider()` + `BRIDGE_PROVIDERS` 临时文件 + `POST /providers/<id>/configure` 把 openai/workbuddy 指向本地 mock；`console` 校验模式）、`web/tests/e2e/real-bridge-worktrees.mjs` / `real-bridge-review.mjs`（工作树/交付卡/假 `gh` 的既有写法）。
- `extension_runtime.py` 新增路由（T98-3）：`POST /extensions/workbench/review`、`POST /extensions/workbench/rework`；`GET /extensions/workbench/delivery`（v1.97）；`pr_watch`：`POST /pr-watches`、`POST /pr-watches/<id>/check`（或等价触发接口，按 `bridge.py` 实际路由）、`GET /pr-watches`。
- `web/src/components/worktrees/DeliveryCard.tsx`（T98-2 新增 `delivery-ai-review`、`delivery-verdict`、`delivery-request-rework`、`delivery-rework-progress`、`delivery-rework-escalated` 等 testid）与 App 的交付卡打开方式（`openWorktreeDelivery`/`WorktreeDeliveryModal`）。
- `scripts/check-web.sh`（E2E 登记处）。

## 文件白名单
- 新建 `web/tests/e2e/real-bridge-rework.mjs`
- 改 `scripts/check-web.sh`（登记新 E2E，放在外部 Agent / 交付卡相关 E2E 之后）
- 不改产品代码；若 E2E 暴露产品缺陷，在交付里如实写明并给最小修复建议（由主线程决定是否另派修复）

## E2E 场景与断言
环境：临时 `BRIDGE_STATE_DIR`、临时端口、`BRIDGE_PROVIDERS` 指向临时 providers 文件（0600）、`AO_EXTERNAL_AGENTS_PORT` 空闲端口、`AO_SKIP_WEB_BUILD=1`、临时 git 仓库（含一次提交与一个 worktree 运行所需的 fake Agent）。
1. **AI 审阅**：启动本地 mock Provider（OpenAI 兼容，`/v1/chat/completions` 返回 `{"choices":[{"message":{"content":"```json\n{\"verdict\":\"request_changes\",\"summary\":\"缺少边界测试\",\"findings\":[{\"severity\":\"major\",\"file\":\"src/a.js\",\"line\":3,\"body\":\"请补充空输入测试\"}]}\n```"}}]}`，并在请求体里记录收到的 prompt 长度/摘要供断言）；通过 `POST /providers/<id>/configure` 配置一个 Provider 指向 mock；准备一个带 diff 的 Code Run（fake Agent 在 worktree 写文件，等待完成或用 fake 存储 seed，参考现有 E2E）。
   - 在 UI 打开该 Code Run 的「交付卡」→ 点击「AI 审阅」按钮 `delivery-ai-review` → 等待 verdict 卡片 `delivery-verdict` 出现 → 文本含「需修改」「缺少边界测试」与 finding `[major] src/a.js:3 请补充空输入测试`；mock 收到的 prompt 含 diff/任务说明关键字。
2. **PR 看护自动返工 + 熔断**：用假 `gh` 脚本（可执行脚本按调用次数/环境文件决定返回失败检查；`pr checks`/`gh pr view` 等按 `pr_watch.py` 实际解析格式输出）与已有 Run/Code Run 创建 PR watch（或按现有 `real-bridge-review.mjs` 的假 gh 方案），连续触发 4 次检查（`POST /pr-watches/<id>/check` 或轮询）：
   - 前 3 次失败检查各触发一次自动返工：`POST /extensions/workbench/delivery?codeRunId=<root>` 或 `/extensions/workbench/rework` 数据里 `rework.attempts` 依次 1/2/3、`continuedBy` 链增长（每次新 Code Run 的 `parentRunId` 指向前一个、同 worktree/branch）；fake Agent 每次续作产生新的 run。
   - 第 4 次失败：`attempts` 不再增加（仍 3），链 `escalated=true`；Needs You 顶栏计数增加（≤12s 轮询）→ 打开统一收件箱看到「返工升级」分组项（`rework_exhausted`，标题含「返工升级」/「返工已达上限」）；
   - 点击该项跳转 → 工作树视图并自动打开该链的交付卡 → `delivery-rework-progress` 显示 `3/3`、升级提示 `delivery-rework-escalated` 可见、「发回返工」按钮禁用。
3. 手动「发回返工」按钮在未熔断的另一个 run 上可用（可选：如时间允许，点击触发一次 `attempt+1`）。
4. 390px：交付卡 / Needs You 收件箱无横向溢出；全程零 console/page error；截图目录用于证据。
5. 清理：关闭 mock Provider、bridge、临时目录；不触碰 `~/.agent-office`。

## 验收命令
- `export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH" && pnpm --dir web install --frozen-lockfile`
- `pnpm --dir web build`（或 `AO_SKIP_WEB_BUILD=1` 复用已构建 dist）
- `CHROME_BIN=... AO_SKIP_WEB_BUILD=1 node web/tests/e2e/real-bridge-rework.mjs`
- `bash scripts/check-web.sh`（全绿，含新 E2E）
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 各验收命令输出 / E2E 关键断言摘要 / 未完成与风险。
