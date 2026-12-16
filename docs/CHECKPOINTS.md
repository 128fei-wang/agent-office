# Run 检查点与回溯（S3-3）

## 概述

检查点功能为 orchestration Run 的当前工作树保存完整快照，并允许在不改变分支和 `HEAD` 的前提下恢复到任一保留的检查点。快照只写入私有 Git 引用，不生成可见分支提交；恢复前如当前状态与目标不同，会先自动保存 `safety` 检查点，避免未提交改动丢失。

- 后端模块：`checkpoints.py`
- 接入端点：`bridge.py` 中 `/orchestration/runs/<runId>/checkpoints` 路由
- 持久化文件：`<BRIDGE_STATE_DIR>/checkpoints.json`（原子写、进程内锁、权限 `0600`）
- 私有引用格式：`refs/agent-office/checkpoints/<runId>/<cpId>`
- 仅支持本地 Git worktree；不提供 UI（由前端检查点页面另行接入）

## Worktree 选择规则

orchestration Run 可能包含多个 dispatch，本后端按以下确定性规则选出 Run 的“当前 worktree”：

1. 从该 Run 未移除的 dispatch 中倒序查找；
2. 跳过远程 dispatch 和 folder 模式 dispatch；
3. 取最近一个带有本地 worktree 路径的 dispatch（如 dispatch 自身没有路径，则读取其 `codeRunId` 对应的 Code Workspace run）。

该路径会经过 realpath 解析和 Git 校验：必须是绝对路径、不能是符号链接、必须是已注册的 Git worktree 根目录、与 Run 所属 workspace 的 `git-common-dir` 一致，且存在可解析的 `HEAD` 提交。

> 多 dispatch 并行、各自拥有独立 worktree 的 Run，不会把所有 worktree 打包成一个检查点；检查点绑定上述规则选出的单一 worktree。该限制见文末。

## 快照语义

创建检查点时使用临时 `GIT_INDEX_FILE` 执行：

1. `git read-tree HEAD` 初始化临时 index；
2. `git add -A` 捕获工作树内容；
3. `git write-tree` 生成目标 tree；
4. `git commit-tree <tree> -p HEAD` 生成快照 commit；
5. `git update-ref refs/agent-office/checkpoints/<runId>/<cpId> <commit>` 保存私有引用。

包含：

- 已跟踪文件的修改、删除、新增；
- 未跟踪且未被 Git 忽略规则排除的文件；
- 文件权限位与符号链接本身（Git 以符号链接对象保存，不跟随目标）。

不包含/不修改：

- 被 `.gitignore` 或 Git exclude 忽略的文件不会进入快照；
- 不修改真实 index、工作区、`HEAD` 或当前分支；
- 不创建可见分支提交；
- 空目录不进入 Git tree（Git 不跟踪空目录）；
- `.git` 元数据不进入快照，也不会被恢复流程触碰。

### 元数据

`checkpoints.json` 中每条检查点记录以下公开字段：

| 字段 | 说明 |
|---|---|
| `id` | 检查点 ID（`cp-<12位十六进制>`） |
| `runId` | 所属 orchestration Run ID |
| `label` | 用户标签，trim 后最长 120 字符；省略或空白时为 `手动检查点` |
| `kind` | `manual` 或 `safety` |
| `createdAt` | UTC ISO 时间 |
| `head` | 创建检查点时的 `HEAD` commit |
| `commit` | 快照 commit（父提交为 `head`） |
| `branch` | 创建时的当前分支（detached HEAD 时为空串） |
| `ref` | 私有引用全名 |
| `fileCount` | 相对 `head` 的变更文件总数 |
| `files` | 变更摘要数组（最多 200 项），每项含 `path` 与 `status`（`added`、`modified`、`deleted`、`typechanged` 之一） |
| `restoredAt` | 最近一次成功恢复时间；未恢复时为空串 |

每个 Run 最多保留 30 个检查点。超出时按创建顺序裁剪最旧记录并删除对应私有引用；audit 记录仍保留（audit 自身上限 200 条，超出时裁剪最旧记录）。

### Audit

`GET` 列表响应附带当前 Run 的按时间顺序排列的 audit 记录：

```json
{
  "at": "2026-12-16T09:00:00Z",
  "action": "restore",
  "runId": "run-0123456789ab",
  "checkpointId": "cp-abcdef123456",
  "kind": "manual",
  "source": "browser",
  "safetyCheckpointId": "cp-123456abcdef"
}
```

`action` 包括 `create`、`restore`、`delete`、`prune`。`source` 会经过凭据形态脱敏并截断。

## 恢复语义

恢复时：

1. 校验 Run 空闲（详见 `run_busy`）、worktree 可用且未被其他活动 Run 共享；
2. 校验私有 ref 存在且指向元数据记录的 commit；
3. 预检当前被忽略文件是否与目标树存在路径冲突（例如目标树有文件 `foo`，当前有被忽略的 `foo/secret.log`）；存在冲突时返回 `409 worktree_conflict`，不覆盖忽略文件；
4. 比较当前 `HEAD`、当前工作树 tree、真实 index tree 与目标检查点 tree；
5. 如存在任一差异（包括仅 `HEAD` 不同、仅 index 不同、未提交修改、未跟踪新增文件），先以 `kind=safety`、`label=恢复前自动保存` 自动创建检查点；
6. 执行 `git read-tree --reset -u <checkpointCommit>`，让真实 index 和工作区更新为目标 tree，但不移动 `HEAD` 和分支；
7. 列出当前未跟踪且未被忽略的文件并逐个安全删除，确保没有快照后新增的未跟踪文件残留；
8. 验证真实 index tree 与目标 tree 一致、`git diff --quiet` 为空；
9. 更新目标检查点的 `restoredAt` 并写入 `restore` audit。

恢复后的内容表现为相对当前 `HEAD` 的未提交差异；当前分支和 `HEAD` 保持不变。

### 清理与符号链接安全

- 清理只处理 `git ls-files --others --exclude-standard -z` 返回的文件，不删除被 `.gitignore` 忽略的文件；
- 不触碰 `.git`，也不进入内含 `.git` 的嵌套仓库目录；
- 中间路径逐级使用 `lstat`/`O_NOFOLLOW`/`dir_fd` 校验，遇到符号链接目录直接跳过，不跟随越界；
- 未跟踪符号链接本身可以删除，但只 `unlink` 链接，不解析或删除其指向的外部文件；
- 不删除目录，只删除未跟踪文件/符号链接；空目录不属于 Git tree，保持原样。

如果在创建 `safety` 检查点之后恢复中途失败，`safety` 仍会保留，可用于回退；接口返回 `checkpoint_restore_failed`（500）。

## 忙碌与共享判断

### `run_busy`

以下情况创建或恢复返回 `409 run_busy`：

- Run 存在状态为 `queued`、`starting`、`running` 且未移除/未放弃的本地或远程 Worker dispatch；
- 对应 Code Workspace run 的进程仍存活或状态无法证明已退出；
- Run 处于协调者模式且 `coordinatorSessionActive=true`，或 `coordinatorStatus` 为 `working`/`waking`。

已完成、失败、停止、被取代（`completed`/`failed`/`stopped`/`superseded`）的 dispatch 不视为活跃。若 dispatch 状态尚未结算，但对应 Code Workspace run 已确认退出且为终态，也不阻塞检查点操作。

### `worktree_shared`

恢复前还会检查目标 worktree 是否被**其他活动 Run** 使用：

- 其他未移除的 Run 处于忙碌状态，且有 dispatch 指向同一 realpath；
- 或其他活动 Code Workspace run 使用同一 realpath（排除目标 Run 自己的 code run）。

存在共享写入风险时返回 `409 worktree_shared`，不执行恢复。

## API

以下示例使用占位 token，实际调用需替换为本机 bridge 的 browser-session token：

```bash
TOKEN='<browser-session-token>'
BASE='http://127.0.0.1:8787'
RUN='<runId>'
CP='<checkpointId>'
```

### 列表

```bash
curl -sS "$BASE/orchestration/runs/$RUN/checkpoints" \
  -H "Origin: http://127.0.0.1:5173" \
  -H "X-Agent-Office-Session: $TOKEN"
```

响应 `200`：

```json
{
  "runId": "run-0123456789ab",
  "checkpoints": [
    {
      "id": "cp-abcdef123456",
      "runId": "run-0123456789ab",
      "label": "手动检查点",
      "kind": "manual",
      "createdAt": "2026-12-16T09:00:00Z",
      "head": "<40位HEAD>",
      "commit": "<40位快照commit>",
      "branch": "ao/cr-0123456789",
      "ref": "refs/agent-office/checkpoints/run-0123456789ab/cp-abcdef123456",
      "fileCount": 3,
      "files": [
        {"path": "README.md", "status": "modified"},
        {"path": "new.txt", "status": "added"}
      ],
      "restoredAt": ""
    }
  ],
  "limits": {"max": 30, "labelMax": 120},
  "audit": []
}
```

列表按由新到旧排序；未知 Run 返回 `404 not_found`。

### 创建检查点

```bash
curl -sS -X POST "$BASE/orchestration/runs/$RUN/checkpoints" \
  -H "Origin: http://127.0.0.1:5173" \
  -H "X-Agent-Office-Session: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"label":"实现完成"}'
```

响应 `201`：

```json
{"checkpoint": {"id": "cp-abcdef123456", "kind": "manual", "label": "实现完成"}}
```

省略 `label` 或传空白字符串时为 `手动检查点`；类型非字符串或 trim 后超过 120 字符返回 `400 bad_label`。

### 恢复检查点

```bash
curl -sS -X POST "$BASE/orchestration/runs/$RUN/checkpoints/$CP/restore" \
  -H "Origin: http://127.0.0.1:5173" \
  -H "X-Agent-Office-Session: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

请求体可为 `{}` 或省略。响应 `200`：

```json
{
  "restored": {"id": "cp-abcdef123456", "restoredAt": "2026-12-16T09:05:00Z"},
  "safetyCheckpoint": {"id": "cp-654321abcdef", "kind": "safety", "label": "恢复前自动保存"},
  "head": "<当前分支HEAD，保持不变>"
}
```

当前状态已与目标检查点一致时，`safetyCheckpoint` 为 `null`。

### 删除检查点

```bash
curl -sS -X DELETE "$BASE/orchestration/runs/$RUN/checkpoints/$CP" \
  -H "Origin: http://127.0.0.1:5173" \
  -H "X-Agent-Office-Session: $TOKEN"
```

响应 `200`：

```json
{"deleted": true}
```

删除会移除私有 ref 和元数据；未知 Run 或检查点返回 `404 not_found`。

## 错误码

错误响应沿用 bridge 既有格式：`{"error": "说明", "code": "错误码"}`；`run_busy` 和 `worktree_shared` 额外带 `details`。

| HTTP | `code` | 场景 |
|---:|---|---|
| 400 | `bad_id` | `runId`/`checkpointId` 不符合白名单（含路径穿越字符） |
| 400 | `bad_label` | label 非字符串、超过 120 字符或包含 NUL |
| 404 | `not_found` | 未知 Run 或检查点 |
| 409 | `run_busy` | 有活动 Worker dispatch 或协调者轮次 |
| 409 | `worktree_unavailable` | Run 无可用 worktree、worktree 缺失、非 Git、folder 模式、无 HEAD、路径不安全 |
| 409 | `worktree_shared` | 目标 worktree 被其他活动 Run 共享 |
| 409 | `worktree_conflict` | 恢复会覆盖/删除被忽略文件，预检拒绝 |
| 409 | `checkpoint_missing` | 私有 ref 缺失、与元数据不匹配或 commit/tree 不存在 |
| 500 | `checkpoint_create_failed` / `checkpoint_restore_failed` / `checkpoint_delete_failed` / `checkpoint_git_failed` | Git 或文件系统错误（错误消息已截断并脱敏） |

## 安全边界

- `runId`、`checkpointId` 使用白名单正则 `^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$`，禁止 `/`、`.`、`..` 和控制字符；
- 所有 Git 调用使用参数列表、`shell=False`、固定超时（默认 30 秒）；
- Git 子进程只接收最小环境变量集合（`PATH`、指向 state 目录的 `HOME`、locale、`GIT_CONFIG_NOSYSTEM`、`GIT_TERMINAL_PROMPT`、必要时 `GIT_INDEX_FILE`），不继承 provider/token 环境变量；
- 错误消息经过常见凭据形态脱敏和长度限制；audit 的 `source` 同样脱敏；
- label 不参与 ref 名、shell 命令或 Git 提交消息，后端只按 JSON 文本返回，不拼接 HTML；提交消息固定为 `agent-office checkpoint manual` 或 `agent-office checkpoint safety`；
- 引用名中的 Run/检查点 ID 经过白名单校验，私有引用不会移动分支。

## 验证范围与限制

- 自动化验证：`python3 -m unittest tests.test_checkpoints -v`，覆盖真实临时 Git 仓库、真实 bridge 进程、快照不变性、恢复与 safety 往返、活动 Worker/协调者拒绝、共享 worktree 拒绝、30 条裁剪、缺失引用、ID/路径穿越、忽略文件与符号链接安全。
- 未验证/不在本次范围：前端检查点 UI（W36 另行接入）；远程主机 worktree；Windows 平台符号链接语义；并行多 worktree 的整包快照；跨越不同 Git 仓库恢复。
- 已知限制：safety 快照捕获工作树内容，不单独保存“仅 staged 且与工作树内容不同”的部分暂存差异；恢复会把 index 重置为目标检查点 tree。
- 已知限制：每个 Run 的检查点只绑定最近一个本地 dispatch worktree；若该 worktree 被释放或删除，创建/恢复会返回 `worktree_unavailable`，不会静默切换到其他 worktree。
