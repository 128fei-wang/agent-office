# T2140-2 · 工作树看板 `list_cards` 返回截断前总数 `total` / `hasMore`

## 背景（2026-12-24 晚间功能测试发现）
工作树看板只显示 50 个工作树（「50 个工作树 · 5 个待验收」「全部 50」），而本机实际有 **174** 个 code run。后端 `worktree_board.WorktreeBoard.list_cards(workspace_id, limit=50)` 按 `STATUS_WEIGHT` 排序后切片（失败 43 全排在已完成前，125 个已完成里只显示 2 个），响应里的 `count` 是切片后的长度，前端无从知道被截断。

## 目标
只改 `worktree_board.py` 与 `tests/test_worktree_board.py`：`list_cards` 在按 `limit` 切片前记录总数，响应新增 `total`（截断前卡片总数）与 `hasMore`（`total > len(cards)`）。`count` 仍为返回卡片数；`cards`/`generatedAt` 不变。

## 现有基础（先读）
- `worktree_board.py` 约 542-663 行：`list_cards`；早退分支 `if self.orchestration is None or self.workspaces is None: return {"cards": [], "count": 0, "generatedAt": generated_at}`；结尾 `cards.sort(...)`、`cards = cards[:limit_value]`、`return {"cards": cards, "count": len(cards), "generatedAt": generated_at}`。
- `extension_runtime.py` 的 `/extensions/workbench/worktrees` 用 `{"ok": True, **self.worktree_board.list_cards(workspace_id, limit)}` 透传，**无需改**。
- `tests/test_worktree_board.py` 约 748-785 行有 limit/clamp 用例（`limit=3`、`limit=0`、`limit=-9`、205 个 run `limit=999` → 200）。

## 契约
- 排序后：`total = len(cards)`；切片 `cards = cards[:limit_value]`；返回
  `{"cards": cards, "count": len(cards), "total": total, "hasMore": total > len(cards), "generatedAt": generated_at}`。
- 早退分支返回 `{"cards": [], "count": 0, "total": 0, "hasMore": False, "generatedAt": generated_at}`。
- 不新增/修改参数；`limit` clamp 规则不变（`max(1, min(200, limit))`）。

## 测试要求（`tests/test_worktree_board.py` 增补）
- 现有 8 个 run 用例：默认 → `count == 8`、`total == 8`、`hasMore is False`；`limit=3` → `count == 3`、`total == 8`、`hasMore is True`；`limit=0`（clamp 为 1）→ `count == 1`、`total == 8`、`hasMore is True`。
- 205 个 run、`limit=999`（clamp 200）→ `count == 200`、`len(cards) == 200`、`total == 205`、`hasMore is True`；再加一个 `limit=205` → 同 200/total 205。
- workspace 过滤用例（如 `list_cards("ws-2")`）补 `total` 为过滤后总数；空看板（`orchestration`/`workspaces` 为 None）→ `total == 0`、`hasMore is False`。
- 现有断言全部保持通过。

## 验收命令
- `python3 -m unittest tests.test_worktree_board 2>&1 | tail -4`
- `bash scripts/check.sh`

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
