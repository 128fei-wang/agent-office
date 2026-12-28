# v2.24.1 — 工程级复核后的修复批次（worktree/审批一致性 + 评测与更新链路可验证）

本批次来自 2026-12-28 的第三方工程复核（主线程 + 独立复核，非 Worker 派发）。复核结论是「工程级能力成立，但状态一致性、结构、分发可验证性未到 9.8」。这里只落**复核中可复现、可判定**的三类缺陷，不做范围外改动。

## 1. 审批与 worktree 生命周期互斥（数据一致性）

**缺陷（实测）**：`/data/health` 报 `data.code-workspaces.worktrees: error`，5 个 run 停留在 `waiting_approval`，但其 worktree 已被 `auto-release` / `manual-cleanup` 释放：

- `cr-5d31ec89ab`、`cr-99e41b154d`、`cr-63549d3fc7`、`cr-fc8d39bb62`、`cr-82a080e260`
- 这些 run 的 `headCommit == baseCommit`（空 diff），审批队列里永远无法完成合并。

**修复**：

- `code_workspace.CodeWorkspaceStore._inspect_worktree_locked`：`waiting_approval` 且未 accepted / 未 merged / 未释放的 run 追加保留原因 `pending_approval`，释放路径因此返回 `retained`，不再删掉合并源。
- `CodeWorkspaceStore.expire_orphan_approvals()`：启动时对账，把「状态为待审批、worktree 目录不存在、无存活 runner、未 accepted/merged」的 run 置 `failed`，写 `failReason=worktree_released_before_approval`、`approvalExpiredAt/Reason`，幂等。
- 修复在状态副本上验证：`/tmp/repair-check`（`code-workspaces.json` 副本）只有上述 5 条被改，201 条已释放的历史 run 不受影响。

## 2. 黑盒评测脚本的环境脆弱性（可复算性）

**缺陷（实测）**：`scripts/eval_phase1.py` 把 `sys.executable` 裸拼进 shell 命令，解释器路径含空格时 34 例里 12 例假失败（`exit_code=126`）。

**修复**：区分 `PY`（原始路径，供 `args=[...]`）与 `PYSH`（`shlex.quote` 后的 shell 形态），15 处 `-c` 命令改用 `PYSH`。

**验证**：同一份代码，分别用含空格的沙箱解释器与 `/usr/bin/python3` 跑 `scripts/eval_phase1.py`，均 **34/34 通过**。

## 3. 更新包与测试的确定性

- **更新包**：`updater.fetch_latest_release` 读取 GitHub release asset 的 `digest: sha256:…`；有摘要时优先下载该 asset 并用 `verify_archive_digest` 校验字节，不匹配 → `bad_archive` 502。无摘要的旧版本保持原行为（HTTPS + 大小 + 结构校验）。
- **测试**：`tests/test_api_contracts.py` 停机等待 5s 超时改为 `terminate → wait(5) → kill → wait(10)`，机器负载不再被当成产品失败。

## 验证记录

- `bash scripts/check.sh`：通过（`bridge.py 21564 ≤ 21564`、`work.html 14009 ≤ 14009`）。
- 定向回归 12 个模块：**187 项 OK（72.105s）**。
- 新增 `tests/test_worktree_approval_guard.py` 4 项：待审批保留、释放后到期、存在 worktree 不误伤、终态不触碰。
- `tests/test_updater.py` +1 项：摘要命中/缺失/不匹配三态。

## 仍未完成（如实列出）

- `bridge.py` 仍是 21564 行单文件（行预算贴顶），结构调整需要独立批次与分批抽取，不在本批次范围。
- App 仍是 ad-hoc 签名，对外分发需 Developer ID + 公证。
- v2.24.1 未打 tag（待发布门禁回填）。
