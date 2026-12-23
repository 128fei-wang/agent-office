# T98-4 · Needs You 升级源 + 交付卡回填（Wave 2，依赖 T98-1 已合入）

## 目标
1) `needs_you.py` 新增 `rework_exhausted` 来源：`rework.escalations()` 中的熔断链进入统一收件箱，跳转交付卡；2) `delivery_card.py` 回填 `verdicts`、`rework`（budget/spent/escalated）与 `actions`（AI 审阅 / 发回返工）。只改这两个后端文件及各自测试。

## 现有基础（先读）
- `rework.py`（T98-1）：`delivery_summary(code_run_id)` → `{attempts, max, maxAttempts, budgetTokens, spentTokens, history, verdicts, escalated, escalatedAt}`；`escalations()` → `[{chainId, codeRunId, attempts, maxAttempts, budgetTokens, spentTokens, reason, escalatedAt}]`。
- `needs_you.py`：`NeedsYouCollector.__init__(state_dir, *, orchestration=None, workflows=None, agent_chat_module=None, workspaces=None, external_agents=None)`（T96-3 已加 external_agents）；`collect()` 来源循环；`_collect_workflow_asks` 的 item 结构（统一 item：`id/kind/source/workspaceId/title/detail/createdAt/actions/risk/options/deepLink`）。
- `delivery_card.py`：`DeliveryCard(state_dir, *, code_workspaces=None, orchestration=None, pr_watches=None, rework=None, session_annotations=None)`；`get()` 里 `"verdicts": []`、`"rework": self._build_rework(requested)`；`_build_rework` 调用 `rework.delivery_summary(code_run_id)`（兼容返回带 `"rework"` 包装或扁平两种）；`_build_actions(pr_url)` 返回 `copy_summary` / `open_worker` /（有 prUrl 时）`open_pr`。
- `tests/test_needs_you.py`、`tests/test_delivery_card.py`：现有 fake 写法。

## 文件白名单
- 改 `needs_you.py`（构造参数 + `_collect_rework_escalations()` + 接入来源循环）
- 改 `delivery_card.py`（`get` / `_build_rework` / `_build_actions`）
- 改 `tests/test_needs_you.py`、`tests/test_delivery_card.py`（只增补/更新相关用例）
- 不改 `extension_runtime.py`、`bridge.py`、前端

## 接口契约
### needs_you.py
- `NeedsYouCollector.__init__(..., rework=None)`：`self.rework = rework`。
- `collect()` 来源循环加入 `self._collect_rework_escalations`。
- `_collect_rework_escalations()`：`self.rework is None` 或 `escalations` 不可调用 → `[]`；遍历 `escalations()`（异常跳过该条/整体）：每条生成 item：
  ```
  {"id": "rework:" + chainId,
   "kind": "rework_exhausted",
   "source": "rework",
   "workspaceId": "",
   "title": "返工升级：" + (title 或 chainId)（≤120 字；title 由 escalations 提供则用，没有用 "返工已达上限"）,
   "detail": "已自动返工 {attempts}/{maxAttempts} 次 · 原因：{reason 中文：返工次数达上限 / token 预算耗尽} · 已用 {spentTokens}/{budgetTokens} tokens",
   "createdAt": escalatedAt,
   "actions": [{"id": "view", "label": "查看交付卡"}],
   "risk": "medium",
   "deepLink": {"view": "worktrees", "codeRunId": codeRunId, "open": "delivery"}}
  ```
  单条异常跳过；不落盘。

### delivery_card.py
- `get()`：`verdicts` 与 `rework` 由 `self._build_rework_with_verdicts`（或复用 `_build_rework` 返回）统一取：
  - 若 `self.rework` 无 `delivery_summary`：`verdicts=[]`，`rework={"attempts":0,"max":3,"history":[],"budgetTokens":0,"spentTokens":0,"escalated":False,"escalatedAt":""}`。
  - 否则 summary = `rework.delivery_summary(requested)`（异常按默认）；若返回 `{"rework": {...}}` 包装则取内层（兼容旧契约），否则用扁平 dict。
  - `delivery["verdicts"]` = summary 中的 `verdicts`（list，元素原样保留；缺省 []）。
  - `delivery["rework"]` = `{"attempts": n, "max": max(maxAttempts, max), "history": [...], "budgetTokens": n, "spentTokens": n, "escalated": bool, "escalatedAt": str}`（全部字段存在）。
- `_build_actions(pr_url)`：当 `self.rework is not None` 时在现有 actions 之后追加 `{"id":"ai_review","label":"AI 审阅"}`、`{"id":"request_rework","label":"发回返工"}`（顺序：copy_summary, open_worker, open_pr?, ai_review, request_rework）；`self.rework is None` 时保持原 actions。
- 其余字段/降级逻辑不变。

## 验收命令
- `python3 -m unittest tests.test_needs_you tests.test_delivery_card`
- `python3 -m unittest tests.test_external_agents_routes`
- `bash scripts/check.sh`

## 测试要求
- `tests/test_needs_you.py` 增补：fake rework 返回 1 条 escalation → `collect()` 含 1 条 `kind=="rework_exhausted"`、`id=="rework:<chainId>"`、title/detail/deepLink `{view:'worktrees', codeRunId, open:'delivery'}` 正确、`counts.byKind.rework_exhausted == 1`；rework None / escalations 抛异常 → 不影响其它来源。
- `tests/test_delivery_card.py` 更新/增补：fake rework.delivery_summary 返回 verdicts + budget/spent/escalated → `delivery["verdicts"]` 与 `delivery["rework"]` 全字段正确；actions 含 `ai_review`/`request_rework`；rework=None（或 delivery_summary 抛异常）→ 默认值且无 ai_review/request_rework；旧返回带 `{"rework": {...}}` 包装也兼容。
- 现有用例全部保持通过。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
