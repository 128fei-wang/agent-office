# T98-1 · 返工与审阅核心（rework.py：AI 审阅 / 自动返工 / 熔断 / PR 去重 / 升级查询）

## 目标
新增 `rework.py`（~420 行）：独立 Reviewer 对 Code Run 链尾出 JSON verdict；`request_rework` 调 `code_workspace.continue_run` 在同一 worktree 续作并计数/累加 tokens；达上限（3 次）或预算（200000 tokens）熔断并升级；PR 看护 action 回调按 fingerprint 去重自动返工；提供 `delivery_summary` / `escalations`。纯逻辑 + 可注入依赖，不接路由。

## 现有基础（先读）
- `code_workspace.py`：`get_run(run_id)`（public run 含 `id/prompt/testCommand/status/parentRunId/continuedBy/reviewComments/testOutput/diff`）、`get_diff(run_id, scope="turn"|"uncommitted"|"branch")`（→ `{ok, diff, stats, truncated}`）、`continue_run(run_id, {"feedback": ...})`（→ `{"run": created, "parentId": run_id}`；`created["id"]`）。
- `bridge.provider_chat(provider_id, prompt, system="", max_tokens=512, settings=None, max_prompt=4000, max_system=2000)` → 返回 dict 含 `text`、`tokensIn`、`tokensOut`；未配置/未知 provider 抛异常。ExtensionRuntime 拿到的是 `provider_chat_fn=lambda *a, **k: provider_chat(*a, **k)`。
- `agent_permissions.py` / `needs_you.py`：0600 原子写、RLock、损坏备份写法。

## 文件白名单
- 新建 `rework.py`
- 新建 `tests/test_rework.py`
- 不改任何其它文件

## 接口契约
### 存储 `<state>/rework.json`
- `{"version":1, "chains":{...}, "fingerprints":{...}}`；0600 原子写；实例 RLock；损坏备份 `rework.json.corrupt-<ts>` 当空。
- chain（key = root codeRunId）：
  `{"attempts":0,"maxAttempts":3,"budgetTokens":200000,"spentTokens":0,"history":[{"fingerprint","at","reason","verdictId","fromCodeRunId","newCodeRunId","tokensIn","tokensOut","error"}],"verdicts":[{"id":"verdict-"+12hex,"verdict","summary","findings":[{"severity","file","line","body"}],"provider","model","tokensIn","tokensOut","createdAt"}],"escalated":false,"escalatedAt":""}`
- `ReworkError(message, code="bad_request", status=400)`；`DEFAULT_MAX_ATTEMPTS=3`、`DEFAULT_BUDGET_TOKENS=200000`；`REVIEWER_SYSTEM`：中文 Reviewer 系统提示（只输出 JSON `{verdict, summary, findings}`；verdict ∈ `approve|request_changes|comment`；findings ≤20 条 `{severity ∈ info|minor|major|critical, file, line, body}`）。

### `class ReworkManager(state_dir, *, code_workspaces=None, provider_chat_fn=None, provider_ids_fn=None, now=None)`
- `_chain(code_run_id)`：`get_run` 沿 `parentRunId` 上溯到 root（≤20 跳防环），沿 `continuedBy` 下溯到 tail（≤20 跳）；返回 `(root_id, tail_run, all_runs)`；未知 run → 404 `not_found`。
- `delivery_summary(code_run_id)` → `{"attempts","max","maxAttempts","budgetTokens","spentTokens","history","verdicts","escalated","escalatedAt"}`；无记录返回 attempts 0 / max 3 / 空列表（不抛）。
- `escalations()` → `[{"chainId","codeRunId","attempts","maxAttempts","budgetTokens","spentTokens","reason","escalatedAt"}]`（仅 escalated；reason ∈ `rework_limit_reached|rework_budget_exhausted`）。
- `review(code_run_id, body=None)`：
  - body `{providerId?, model?}`。Provider：`provider_id = providerId`；若 `provider_ids_fn` 可调用且返回列表且 provider_id 不在列表 → 409 `provider_not_configured`；providerId 空 → 取 `provider_ids_fn()` 第一个；仍无或 `provider_chat_fn` 不可调用 → 409 `provider_not_configured`。
  - prompt：`任务说明:\n<tail.prompt ≤8000>` + `\n\n改动 diff（最多 40000 字符）:\n<diff>`（`get_diff(tail_id, "branch")`，空则 `turn`，再空 `uncommitted`，异常安全）+ `\n\n测试输出尾部:\n<(tail.testOutput or "")[-3000:] 或 无>` + `\n\n行内批注:\n<tail.reviewComments 的 file:line body 摘要 ≤3000 或 无>`。
  - 调用 `provider_chat_fn(provider_id, prompt, system=REVIEWER_SYSTEM, max_tokens=1200, max_prompt=max(4000,len(prompt)), max_system=len(REVIEWER_SYSTEM))`；`model` 非空时尝试加 `settings={"model": model}`（TypeError 回退不带）。任何异常 → 502 `review_failed`（中文含摘要）。
  - 解析返回 `text`：去 ```json 围栏，取首个 `{` 到最后一个 `}` 的 JSON；要求 `verdict ∈ approve|request_changes|comment`、`summary` str ≤2000、`findings` 缺省 []（≤20 条，逐条规范 severity/file/line/body，非法跳过）。非法 JSON/形状 → 502 `review_failed`。
  - 成功：verdict（id=`verdict-`+12hex，provider、model、tokensIn/tokensOut 取返回值非负整数缺省 0）入链 `verdicts`，`spentTokens += tokensIn+tokensOut`，保存；返回 `{"ok":True,"verdict":verdict,"rework":delivery_summary(code_run_id)}`。
- `request_rework(code_run_id, body=None)`：
  - body `{feedback?, verdictId?, source?, fingerprint?}`。
  - `attempts >= maxAttempts` → 置 `escalated=True`、`escalatedAt=now`、记 reason `rework_limit_reached` 与 codeRunId，保存后抛 409 `rework_limit_reached`；`spentTokens >= budgetTokens` → 同理置 escalated（reason `rework_budget_exhausted`）抛 409。
  - feedback：body.feedback 优先；否则 `verdictId` 在 `verdicts` 找到（找不到 404 `verdict_not_found`）拼 `summary` + findings（`- [severity] file:line body`）；否则默认「请根据审阅意见修改并重试。」。
  - 调 `code_workspaces.continue_run(tail_id, {"feedback": feedback})`；异常 → history 追加 `{fingerprint, at, reason, verdictId, fromCodeRunId: tail_id, newCodeRunId:"", tokensIn:0, tokensOut:0, error: str(exc)[:300]}`（**attempts 不变**）保存后抛 502 `rework_start_failed`。
  - 成功：`new_id = (result.get("run") or {}).get("id")`；`attempts += 1`；history 追加 `{fingerprint, at, reason, verdictId:"", fromCodeRunId: tail_id, newCodeRunId: new_id, tokensIn:0, tokensOut:0, error:""}`；保存；返回 `{"ok":True,"attempt":attempts,"codeRunId":new_id,"rework":delivery_summary(code_run_id)}`。
- `handle_pr_action(watch, observed, action)`（**异常全部吞掉**）：仅 `action.get("triggered")` 为真且 `watch.get("codeRunId")` 非空；`fingerprint = action.get("fingerprint") or ""`，空则 return；fingerprint 已在 `data["fingerprints"]` 或链 history 已有同值 → return；从 `observed` 容错组装失败摘要（失败检查名/冲突/changes requested/新评论数，≤800 字，无则用 `action.reason`）→ `request_rework(code_run_id, {"feedback":"PR 看护触发返工："+摘要,"source":"pr_watch","fingerprint":fingerprint})`；成功或抛 `rework_limit_reached`/`rework_budget_exhausted` → 记 `data["fingerprints"][fp]=now` 保存；其它异常（如 `rework_start_failed`）不记指纹。
- `now` 可注入。

## 验收命令
- `python3 -m unittest tests.test_rework`
- `bash scripts/check.sh`

## 测试要求（tests/test_rework.py，fake code_workspaces / fake provider_chat_fn，临时 state）
1. 链解析 root→child→grandchild tail；环保护；未知 run 404。
2. review 成功（```json 围栏）：verdict/findings 规范、入链、spentTokens 累加、返回 shape；approve 与 request_changes 均可。
3. review 失败：无 provider（None / 不在 provider_ids_fn / 空列表）409 `provider_not_configured`；provider 抛错 / 非 JSON / verdict 非法 → 502 `review_failed`。
4. request_rework：feedback 优先；verdictId 拼 findings；未知 verdictId 404；成功 attempts+1 + history newCodeRunId；continue_run 抛错 → 502 且 attempts 不变；3 次后 409 `rework_limit_reached` + escalated + `escalations()` 含该链；预算耗尽 409 `rework_budget_exhausted` + escalated。
5. handle_pr_action：triggered False / 空 codeRunId 跳过；触发一次；同 fingerprint 第二次跳过；达上限后 action 不重复调用 continue_run；continue 抛错不记指纹；异常不外抛。
6. 存储 0600、损坏 JSON 备份；`check.sh` 通过。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
