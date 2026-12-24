# T2130-1 · 旧 Worker worktree / 分支批量清理：后端（`code_cleanup.py` + `POST /extensions/workbench/cleanup`）

## 背景
`~/.agent-office/code/worktrees/` 堆积 100+ 个 Worker 工作树（约 7.8GB）。已有安全原语：`CodeWorkspaceStore.release_run_worktree(run_id, reason, released_by, extra_retain_reasons)`（内置 `_inspect_worktree_locked` 安全检查，含未提交改动 / 未合入提交 / 活动运行等 `retainReasons` 时自动保留）与 `delete_run_branch(run_id, released_by)`（仅删已合入且安全的分支）。缺的是**批量清理入口**：扫描已结束的 code run，逐个调用上述原语并汇总结果；先 `dryRun` 预览再执行。

## 现有基础（先读）
- `code_workspace.py`：`CodeWorkspaceStore.list_runs(workspace_id="", reconcile=True)` 返回 public run dict 列表（字段含 `id`、`status`、`worktree`、`branch`、`createdAt`/`startedAt`/`endedAt`、`mergeCommit`、`worktreeReleasedAt`、`worktreeState`、`workspaceId`）；`release_run_worktree` 返回 `{ok, released, already, retained, state, reason, reasons?, detail?, ...}`；`delete_run_branch` 返回 `{ok, deleted, already, retained, state, reason, reasons?, ...}`。状态值：`starting` / `queued` / `running` / `waiting_approval` / `done` / `failed`（另可能有 `cancelled`/`canceled`/`stopped`/`timeout`/`timed_out`）。
- `worktree_board.py`：`WorktreeBoard.__init__(state_dir, *, orchestration=None, workspaces=None, ...)`，`self.workspaces` 即 CodeWorkspaceStore；`list_cards()` 里用 `self.workspaces.list_runs(workspace_id)` 的写法可参考；`WorktreeBoardError(message, code, status)` 见文件头部。
- `extension_runtime.py`：`_dispatch_workbench(self, method, parts, qs, body)`（~718 行起），`parts[2]` 为 action（现有 `worktrees`/`delivery`/`race`/`review`/`rework`/`bots`）；现有 GET→405 用 `_method_not_allowed()`；`handle()` 已捕获 `worktree_board.WorktreeBoardError` 转成 `{error, code}` + status。鉴权已由既有 `/extensions/workbench/*` 浏览器会话规则覆盖，无需改鉴权。
- `tests/test_worktree_board.py`：`FakeWorkspaces`（~89 行）与 `WorktreeBoard(...)` 构造方式；`tests/test_external_tunnel_routes.py` 的 `ExternalTunnelPublicBaseTest` 展示了用临时 state 构造 `ExtensionRuntime` 的方式。
- **`bridge.py` 行数预算固定 21564，本任务不得改 `bridge.py`。**

## 文件白名单
- 新增 `code_cleanup.py`、`tests/test_worktree_cleanup.py`
- 改 `worktree_board.py`、`extension_runtime.py`
- 不改其它文件

## 接口契约

### `code_cleanup.py`
```python
TERMINAL_RUN_STATUSES = frozenset({"done", "failed", "cancelled", "canceled", "stopped", "timeout", "timed_out"})

def cleanup_worktrees(store, *, dry_run=False, keep_days=0, now=None, released_by="cleanup"):
    """Sweep terminal code runs: release worktree (safety-checked) then delete safe branch."""
```
规则：
- `now`：UTC epoch 秒（float/int，测试可注入）；None → `time.time()`。
- 遍历 `store.list_runs()`（异常/非列表 → 向上抛或返回 errors 计数，按你的判断写清）。对每个 run（dict）：
  - `status = str(run.get("status") or "").strip().lower()`；不在 `TERMINAL_RUN_STATUSES` → `keptActive += 1`，跳过。
  - `keep_days > 0`：取 `endedAt or createdAt`，解析（ISO 8601，`Z` 结尾按 UTC）为时间戳；若成功解析且 `ts >= now - keep_days*86400` → `keptRecent += 1`，跳过（解析失败视为够旧）。
  - 其余为候选：`eligible += 1`（包含已经释放过 worktree、但分支可能残留的 run——`release_run_worktree` 对缺失 worktree 会返回 `released=True, already=True`，随后仍会尝试 `delete_run_branch`）。
- `dry_run=True`：**不调用** `release_run_worktree` / `delete_run_branch`、不修改 store；只返回统计（`scanned`、`eligible`、`keptActive`、`keptRecent`、`byStatus: {done: n, failed: n, ...}`）。
- `dry_run=False`：对每个候选 run id：
  1. `rel = store.release_run_worktree(run_id, reason="cleanup", released_by=released_by)`（用 try/except 包住；异常 → `errors += 1` + 记录 `errorSamples`（≤5 条，每条 ≤200 字符，去控制字符/脱敏可选），继续下一个）。
  2. 若 `rel.get("released")` 为真：`already = bool(rel.get("already"))` → `alreadyReleased += 1` if already else `released += 1`；然后 `br = store.delete_run_branch(run_id, released_by=released_by)`（同样 try/except → errors）：
     - `br.get("deleted")` → `branchesDeleted += 1`
     - 否则若 `br.get("already")` 或 `br.get("state") == "absent"` → `branchesAbsent += 1`
     - 否则若 `br.get("retained")` → `branchesRetained += 1`，`reason = br.get("reason") or (br.get("reasons") or ["branch_retained"])[0]` → `branchRetainReasons[reason] += 1`
     - 否则 → `branchesAbsent` 或计入 retained（择一，保持一致）。
  3. 若 `rel.get("retained")` 为真：`retained += 1`；`reason = rel.get("reason") or (rel.get("reasons") or ["retained"])[0]` → `retainReasons[reason] += 1`（此分支不调用 `delete_run_branch`）。
  4. 若 `rel.get("ok")` 为 False：`errors += 1`（并尽量记录 `rel.get("reason")`）。
- 返回 dict：
```python
{
  "ok": True, "dryRun": bool(dry_run), "keepDays": int(keep_days),
  "scanned": int, "eligible": int, "keptActive": int, "keptRecent": int,
  "byStatus": {"done": n, ...},              # 候选（eligible）按 status 计数
  "released": int, "alreadyReleased": int, "retained": int,
  "retainReasons": {reason: count, ...},
  "branchesDeleted": int, "branchesRetained": int, "branchesAbsent": int,
  "branchRetainReasons": {reason: count, ...},
  "errors": int, "errorSamples": [str, ...],
}
```
（`dry_run=True` 时 release/branch 相关字段均为 0 / 空 dict，`byStatus` 仍给出。）

### `worktree_board.py`
```python
def cleanup_worktrees(self, body=None) -> Dict[str, Any]:
```
- `self.workspaces is None` → `raise WorktreeBoardError("工作树服务暂不可用", "workbench_unavailable", 503)`。
- `body = body if isinstance(body, dict) else {}`；`dry_run = body.get("dryRun") is True`（非 bool 视为 False，或接受 truthy? 用 `bool(body.get("dryRun"))` 即可）。
- `raw_days = body.get("keepDays", 0)`：必须能转为 int 且非 bool、`0 <= keepDays <= 3650`，否则 `raise WorktreeBoardError("keepDays 必须是 0-3650 的整数", "bad_keep_days", 400)`（字符串数字可接受如 `"3"`？——请只接受 int/数字字符串，拒绝 bool/负数/小数/超界）。
- 调 `code_cleanup.cleanup_worktrees(self.workspaces, dry_run=dry_run, keep_days=keep_days)`；其它异常 → `raise WorktreeBoardError("清理旧工作树失败", "cleanup_failed", 500)`。
- 返回该 summary dict。

### `extension_runtime.py` `_dispatch_workbench`
在 `action = parts[2]` 的分支里新增（位置紧邻 `worktrees` 分支之后即可）：
```python
if action == "cleanup":
    if method != "POST":
        raise _method_not_allowed()
    if self.worktree_board is None:
        raise _extensions.ExtensionError("工作树服务暂不可用", "workbench_unavailable", 503)
    return {"ok": True, **self.worktree_board.cleanup_worktrees(body)}, 200
```
（其它行为不变；不改鉴权/路由匹配规则。）

## 验收命令
- `python3 -m unittest tests.test_worktree_cleanup tests.test_worktree_board -v`（或先去 `-v`）
- `bash scripts/check.sh`（确认 `bridge.py` 21564 ≤ 21564）

## 测试要求（`tests/test_worktree_cleanup.py`，只用临时目录/内存假对象，不碰真实 `~/.agent-office`）
- `cleanup_worktrees` 用内存 FakeStore（记录调用、可配置每个 run 的返回/抛错）：
  - 终态 done/failed/cancelled 候选；`waiting_approval`/`running`/`queued` 计入 `keptActive` 且**不调用** release；
  - `keep_days=7` + 注入 `now`：7 天内 `keptRecent`，更早 eligible（endedAt 缺失回退 createdAt；时间戳非法视为够旧）；
  - `dry_run=True`：零调用、不 mutate；返回 scanned/eligible/keptActive/keptRecent/byStatus；
  - 执行：`released` 后调用 `delete_run_branch`；`retained`（带 reasons）计入 `retainReasons` 且**不调用** delete branch；`release_run_worktree` 抛异常 → `errors=1` 且继续处理后续 run；`delete_run_branch` 返回 `deleted/absent/retained` 分别计数；`already=True` 计入 `alreadyReleased`。
- `WorktreeBoard.cleanup_worktrees`：`workspaces=None` → 503 `workbench_unavailable`；`keepDays` 非法（-1、3651、1.5、True、"abc"）→ `bad_keep_days` 400；合法 `keepDays: 3` 传给 store 逻辑；summary 原样返回。
- 路由：构造最小 ExtensionRuntime 或直接调用 `_dispatch_workbench("POST", ["extensions","workbench","cleanup"], {}, {"dryRun": True})`（把 `ext_runtime.worktree_board` 换成带 `cleanup_worktrees` 的假对象）：POST 返回 200 且 `ok=True dryRun=True`；GET → 405；不存在 action → 404。若构造 ExtensionRuntime 过重，可只测试 `_dispatch_workbench` 逻辑（说明即可）。
- 现有 `tests.test_worktree_board` 全过；不联网。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
