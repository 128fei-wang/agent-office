# T98-3 · 后端接线：review/rework 路由 + PR 看护回调（Wave 2，依赖 T98-1 已合入）

## 目标
把 T98-1 的 `ReworkManager` 接进 `ExtensionRuntime`（`POST /extensions/workbench/review`、`POST /extensions/workbench/rework`、`on_pr_watch_action`）与 `PrWatchStore`（`action_observer`）；`bridge.py` 只在既有单行追加参数（0 行增长，保持 21564 行）。

## 现有基础（先读）
- `rework.py`（T98-1）：`ReworkManager(state_dir, *, code_workspaces=None, provider_chat_fn=None, provider_ids_fn=None, now=None)`、`review(code_run_id, body)`、`request_rework(code_run_id, body)`、`handle_pr_action(watch, observed, action)`、`ReworkError(message, code, status)`。
- `extension_runtime.py`：`__init__(..., provider_chat_fn=None)`；`self.delivery_card` 构造（`delivery_card.DeliveryCard(state_dir, code_workspaces=workspaces, orchestration=orchestration, pr_watches=pr_watches)`）；`self.needs_you = NeedsYouCollector(...)` 构造；`handles(method, path)` / `handle(...)` / `_dispatch`（参考 `/extensions/workbench/worktrees`、`/extensions/workbench/delivery`、`DeliveryCardError` 的映射写法）。
- `pr_watch.py`：`PrWatchStore.__init__(..., webhook_observer=None)`；`run_check` 中 `watch["lastActionInfo"] = {"triggered": True, ...}` / `action = {"triggered": True, "reason": "notified", "fingerprint": action_fp, "messageId": message_id}` 的分支（约 1930-1965 行）；`action = {"triggered": False, ...}` 的重复/失败分支。
- `bridge.py`：`PR_WATCHES = pr_watch.PrWatchStore(...)`（约 407-414 行，最后参数行 `webhook_observer=_forward_pr_event_to_workflows,`）；`EXT_RUNTIME = extension_runtime.ExtensionRuntime(...)`（第 484 行，单行，行尾 `provider_chat_fn=lambda *a, **k: provider_chat(*a, **k))`）；`_configured_providers()`（约 1565 行，返回已配置 provider id 列表）。
- `tests/test_extension_runtime.py` / `tests/test_needs_you.py`：临时 state + 真实 bridge HTTP 写法。

## 文件白名单
- 改 `pr_watch.py`（`action_observer` 参数与调用，约 +8 行）
- 改 `bridge.py`（仅在既有单行追加关键字参数，**0 行增长**）
- 改 `extension_runtime.py`（构造 ReworkManager + 路由 + 回调 + 传给 DeliveryCard）
- 新建 `tests/test_rework_routes.py`；可增补 `tests/test_pr_watch.py`
- 不改 `needs_you.py`、`delivery_card.py`（T98-4 负责；不要在本任务里改）

## 接口契约
### 1) `pr_watch.py`
- `PrWatchStore.__init__` 新增 `action_observer=None`（callable 才保存）。
- `run_check`：仅在 `action.get("triggered")` 为真且消息入队成功后（`triggered: True, reason: "notified"` 分支，在 `watch["lastActionInfo"]` 与 `action` 组装之后、`result` 返回前），`try: self.action_observer(watch, status, action) except Exception: pass`（`status` 为本次 observed 快照；`action` 为已组装的 action dict）。`triggered: False`/duplicate/失败分支**不调用**。不改轮询/指纹/消息格式/策略。

### 2) `extension_runtime.py`
- `__init__` 新增参数 `provider_ids_fn=None`，保存。
- 构造 `self.rework`（在 `delivery_card` 之前/之后均可，try/except 失败打印 `Rework disabled: ...` 置 None）：
  `rework.ReworkManager(state_dir, code_workspaces=workspaces, provider_chat_fn=provider_chat_fn, provider_ids_fn=provider_ids_fn)`。
- `self.delivery_card = delivery_card.DeliveryCard(..., rework=self.rework)`（在既有构造调用加一个关键字参数；DeliveryCard 已支持 `rework=None`）。
- Needs You 接线（避免与 T98-4 并行冲突）：在 `self.needs_you` 构造成功后执行 `try: self.needs_you.rework = self.rework except Exception: pass`（T98-4 的 `NeedsYouCollector` 会定义 `self.rework = rework`（默认 None）并读取它）。
- 路由（`handles()` 认识两个路径；`POST` 才允许，非 POST 405 `method_not_allowed`）：
  - `POST /extensions/workbench/review`：body `{codeRunId, providerId?, model?}` → `self.rework.review(codeRunId, body)` → 200 `{ok:true, verdict, rework}`。
  - `POST /extensions/workbench/rework`：body `{codeRunId, feedback?, verdictId?, source?}` → `self.rework.request_rework(codeRunId, body)` → 200 `{ok:true, attempt, codeRunId, rework}`。
  - `ReworkError` → `{error: str(exc), code: exc.code}` + `exc.status`；`self.rework is None` → 503 `{error:"返工服务不可用", code:"rework_unavailable"}`；缺 body/Invalid JSON 沿用现有 `_dispatch` 行为；未知子路径 404。
- 回调方法：`on_pr_watch_action(self, watch, observed=None, action=None)`：`if self.rework is None: return`；`try: self.rework.handle_pr_action(watch, observed, action) except Exception: pass`。

### 3) `bridge.py`（0 行增长；`bash scripts/check.sh` 必须仍显示 21564 ≤ 21564）
- `PR_WATCHES = pr_watch.PrWatchStore(` 的既有 `webhook_observer=_forward_pr_event_to_workflows,` 同一行尾追加：
  `action_observer=lambda *a, **k: EXT_RUNTIME and EXT_RUNTIME.on_pr_watch_action(*a, **k),`
  （lambda 在调用时解析全局 `EXT_RUNTIME`，`PR_WATCHES` 先于 `EXT_RUNTIME` 定义没问题）。
- 第 484 行 `EXT_RUNTIME = extension_runtime.ExtensionRuntime(...)` 行尾 `provider_chat_fn=lambda *a, **k: provider_chat(*a, **k))` 改为在同一行追加 `, provider_ids_fn=lambda: _configured_providers()`（保持一行）。
- 其它 0 改动。

## 验收命令
- `python3 -m unittest tests.test_rework_routes tests.test_extension_runtime tests.test_pr_watch`
- `bash scripts/check.sh`（bridge.py ≤ 21564）

## 测试要求（tests/test_rework_routes.py + 可增补 tests/test_pr_watch.py；临时 state，不联网）
1. `PrWatchStore`：注入 fake `action_observer`，用 fake runner 走一次触发 action 的 run_check → observer 收到 `(watch, observed, action)` 且 `action["triggered"] is True`；observer 抛异常不影响 run_check 结果；未触发（duplicate / 无变化）时不调用。参考 `tests/test_pr_watch.py` 现有 fake runner 写法。
2. `ExtensionRuntime`（用 fake provider_chat_fn/provider_ids_fn + fake code_workspaces，直接调用路由处理或真实 bridge HTTP 均可）：
   - `POST /extensions/workbench/review` 成功 200 `{ok, verdict, rework}`；无可用 provider → 409 `provider_not_configured`；provider 抛错 → 502 `review_failed`；GET → 405；未知 codeRunId → 404 `not_found`。
   - `POST /extensions/workbench/rework` 成功 200 `{ok, attempt, codeRunId, rework}`；达上限 → 409 `rework_limit_reached`。
   - `on_pr_watch_action(watch, observed, action)` 能驱动返工（fake continue_run 被调一次），重复 fingerprint 第二次不重复调用。
3. 真实 bridge HTTP（临时 `BRIDGE_STATE_DIR` + 空闲端口）：无浏览器会话 POST `/extensions/workbench/review` → 401；带会话 POST 空 body → 400 或 404 `not_found`（按实现）；GET review → 405。
4. `delivery_card` 拿到的 `rework` 非 None（可断言 `runtime.delivery_card.rework is runtime.rework`）。
5. `bash scripts/check.sh` 通过且 bridge.py 行数未增加。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
