# 多仓项目与 Task Folder（S3-1 / S3-2）

## 1. 目标与范围

本模块把父目录下的多个本地 Git 子仓与非 Git 成员目录组合为一个“多仓项目”，并支持创建共享同一分支的 Task Folder：

- 每个 Git 成员在 Task Folder 根目录下生成同分支 linked worktree；
- 每个非 Git 成员以符号链接接入 Task Folder 根目录，不复制文件；
- Task Folder 根目录自动注册为现有 Code Workspace 的 `projectMode="folder"` 工作区，使 NewRun、协调者与 Worker 可以直接在该目录运行；
- 提供统一的只读 inspect、跨仓 diff/统计、批量 commit、安全 release 与 PR rollup 后端能力；
- 将 folder 运行与 Task Folder 关联，并在资源账本中提供保守的自动释放策略和安全显式清理；
- `MultiRepoModal` 提供 PR rollup 查看、二次确认创建、逐仓结果与安全 PR 链接。

实现文件：

- `multi_repo.py`：状态存储、扫描、项目/Task Folder 生命周期、Git 操作与安全检查；
- `bridge.py`：`/multi-repo/*` 浏览器会话鉴权路由；
- `tests/test_multi_repo.py`：真实临时 Git 仓库 + 真实 bridge HTTP 集成测试。
- `tests/test_multi_repo_pr_rollup.py`：真实临时仓库、本地 bare remote、假 `gh` 与 bridge 的 PR rollup 集成测试。
- `tests/test_multi_repo_folder_diff.py`：Task Folder 跨仓 diff、rollup 统计一致性、folder run 关联与批量提交门禁测试。
- `tests/test_resource_cleanup_policy.py`：资源账本分支保护、`autoReleasePolicy`、显式清理幂等与 `orca.yaml` 新字段测试。

PR rollup 只创建 Pull Request，不自动 push、不自动 merge、不改写历史；跨仓
`orca.yaml` 配置同步仍在后续范围。

## 2. 概念

### 2.1 Multi-repo Project

项目绑定一个绝对路径的父目录 `root`，成员必须是 `root` 的直接子目录，不能通过路径分隔符或 `..` 逃逸。创建时只接受扫描结果中的成员：

- Git 成员：含 `.git` 目录或文件；
- 非 Git 成员：普通目录。

项目记录每个 Git 成员的 `baseBranch` 与 `remote`。`baseBranch` 默认取当前分支；detached HEAD 时记录为 `HEAD`，创建 Task Folder 时再解析为具体 commit。

### 2.2 Task Folder

Task Folder 是一次基于统一分支名的多仓隔离检查：

- 根目录：`<BRIDGE_STATE_DIR>/multi/<projectId>/<folderId>/`（目录权限 `0700`）；
- Git 成员：`git worktree add -b <branch> <root>/<memberName> <baseBranch>`；
- 非 Git 成员：`os.symlink(<member.path>, <root>/<memberName>)`；
- 共享根目录注册为 Code Workspace 的 folder 项目。

同一项目下，同一 branch 同时只能存在一个 `active` Task Folder。release 后分支保留，因此再次使用同名 branch 会触发 `branch_exists`，需要先明确处理旧分支。

### 2.3 Folder Workspace 复用

创建成功后，后端调用现有公开方法：

```python
CODE_WORKSPACES.add_workspace(
    str(root),
    name="<project.name> · <branch>",
    project_mode="folder",
)
```

Task Folder 记录返回的 `workspaceId`，同时响应返回公开 workspace。该 workspace 会出现在 `GET /code/workspaces` 中，现有 NewRun 可直接选择它。

folder workspace 的语义保持不变：

- 运行在 Task Folder 根目录原地进行，不再为单仓创建额外 worktree；
- 不产生 Code Workspace 单仓 merge/commit；
- 跨仓统一 diff/统计、批量提交与释放使用本文的 `/multi-repo/*` 接口；folder run 的现有 `/code/runs/<id>/diff` 会保留原字段并附带 `multiRepo` 汇总。

创建 Task Folder 的请求体可带可选 `name` 字段（若提供须为 trim 后 1..80 字符，当前仅作格式校验）；注册到 Code Workspace 的显示名固定为 `<project.name> · <branch>`，Task Folder 记录不持久化该字段。

## 3. 数据与状态

状态文件：`<BRIDGE_STATE_DIR>/multi-repos.json`

- 版本：`version: 1`；
- 权限：`0600`；
- 写入：临时文件 `fchmod(0600)` → `fsync` → `os.replace`；
- 并发：进程内 `RLock` 保护项目/Task Folder 状态读写，以及 Task Folder 创建、提交与释放流程。

顶层结构：

```json
{
  "version": 1,
  "projects": [],
  "taskFolders": [],
  "prRollups": []
}
```

`prRollups` 仅保存最近 100 条已确认的创建/检查记录，字段包含
`id`、`taskFolderId`、`branch`、`createdAt`、`completedAt` 和脱敏后的逐仓
`results`；不保存 PR 标题/正文、评论正文、检查日志或 `gh` 原始输出。

### 3.1 Project 记录

```json
{
  "id": "mp-0123456789abcdef0123456789abcdef",
  "name": "workspace-parent",
  "root": "/absolute/path/to/workspace-parent",
  "members": [
    {
      "name": "service-a",
      "path": "/absolute/path/to/workspace-parent/service-a",
      "kind": "git",
      "baseBranch": "main",
      "remote": "origin"
    },
    {
      "name": "shared-docs",
      "path": "/absolute/path/to/workspace-parent/shared-docs",
      "kind": "dir",
      "baseBranch": "",
      "remote": ""
    }
  ],
  "createdAt": "2026-12-16T09:00:00Z",
  "updatedAt": "2026-12-16T09:00:00Z"
}
```

公开输出额外包含 `activeTaskFolderCount`。所有路径均为绝对路径；API 会向本机调用方暴露本机路径，不应把响应转发给不受信任的远端。

### 3.2 TaskFolder 记录

```json
{
  "id": "tf-0123456789abcdef0123456789abcdef",
  "projectId": "mp-0123456789abcdef0123456789abcdef",
  "branch": "feature/multi-task",
  "path": "/absolute/state/multi/mp-.../tf-...",
  "workspaceId": "ws-0123456789",
  "status": "active",
  "createdAt": "2026-12-16T09:05:00Z",
  "updatedAt": "2026-12-16T09:05:00Z",
  "releasedAt": "",
  "lastCommitAt": "2026-12-16T09:10:00Z",
  "lastCommitMessage": "implement multi-repo task",
  "members": [
    {
      "name": "service-a",
      "kind": "git",
      "sourcePath": "/absolute/path/to/workspace-parent/service-a",
      "path": "/absolute/state/multi/mp-.../tf-.../service-a",
      "branch": "feature/multi-task",
      "baseBranch": "main",
      "baseCommit": "0123456789abcdef0123456789abcdef01234567",
      "remote": "origin"
    },
    {
      "name": "shared-docs",
      "kind": "dir",
      "sourcePath": "/absolute/path/to/workspace-parent/shared-docs",
      "path": "/absolute/state/multi/mp-.../tf-.../shared-docs",
      "branch": "",
      "baseBranch": "",
      "baseCommit": "",
      "remote": ""
    }
  ]
}
```

`status` 为 `active` 或 `released`。`lastCommitAt` 与 `lastCommitMessage` 只在实际成功创建至少一个 Git 提交后出现。release 后记录保留，用于历史审计。

## 4. 输入校验

- Project / Task Folder ID：`mp-`、`tf-` 加 32 位小写十六进制 UUID；路由先做白名单校验，非法形式返回 `400 bad_id`，合法但不存在返回 `404 not_found`。
- 成员名：`[A-Za-z0-9._-]{1,80}`，不能是 `.` 或 `..`，项目内唯一；
- 分支：长度 1..120，只允许 `[A-Za-z0-9._/-]`；禁止以 `-` 开头、以 `/` 或 `.` 结尾、以 `/` 或 `.` 开头、包含 `..`、`@{`、`//`、反斜杠、空白或控制字符；最终还会执行 `git check-ref-format --branch <branch>`；
- remote：显式值必须匹配 `[A-Za-z0-9_-]{1,80}`；
- project name：trim 后 1..80 个可打印字符；
- commit message：trim 后 1..500 字符，不能包含 NUL；
- 写操作 `confirm` 必须是 JSON 布尔值 `true`，不把字符串 `"true"` 或数字 `1` 当作确认。

Git 子进程全部使用参数列表，不使用 shell；每次调用设置 `timeout`，环境保留用户 Git 配置，同时设置 `GIT_TERMINAL_PROMPT=0` 与 `LC_ALL=C`。错误文本会移除常见凭据形态并截断到 300 字符以内。

## 5. HTTP API

所有 `/multi-repo/*` 端点都要求浏览器会话鉴权，并沿用 bridge 的 CORS 与 JSON 格式。以下示例中的 `TOKEN` 为占位符，实际值读取本机 `<BRIDGE_STATE_DIR>/browser-session.token`：

```bash
TOKEN='<browser-session-token>'
BASE='http://127.0.0.1:8787'
ORIGIN='http://127.0.0.1:5173'
```

无会话或错误会话返回 `401 {"error":"browser session required","code":"unauthorized"}`。未知子路径返回 `404 {"error":"not found","code":"not_found"}`。错误响应可能附带 `details`；批量提交与释放失败还会返回已执行结果。

### 5.1 扫描父目录

`POST /multi-repo/scan`

只扫描 `root` 的直接子目录，不递归、不跟随子目录符号链接；跳过 `.` 开头名称、`node_modules`、`__pycache__` 和普通文件；按名称排序后最多返回 100 个成员。扫描只读，不写入状态文件。

```bash
curl -sS -X POST "$BASE/multi-repo/scan" \
  -H "Origin: $ORIGIN" \
  -H "X-Agent-Office-Session: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"root":"/absolute/workspace-parent"}'
```

响应 `200`：

```json
{
  "root": "/absolute/workspace-parent",
  "members": [
    {
      "name": "service-a",
      "path": "/absolute/workspace-parent/service-a",
      "kind": "git",
      "baseBranch": "main",
      "remote": "origin"
    },
    {
      "name": "shared-docs",
      "path": "/absolute/workspace-parent/shared-docs",
      "kind": "dir",
      "baseBranch": "",
      "remote": ""
    }
  ]
}
```

`root` 必须为绝对路径：非绝对或不存在返回 `400 bad_path` / `404 bad_path`，存在但不是目录返回 `400 root_not_directory`。扫描中的 Git `baseBranch` 来自 `symbolic-ref --short -q HEAD`，读取失败（例如 detached HEAD）时为空串；`remote` 取 `git remote` 的首项。

### 5.2 创建项目

`POST /multi-repo/projects`

请求：

```bash
curl -sS -X POST "$BASE/multi-repo/projects" \
  -H "Origin: $ORIGIN" \
  -H "X-Agent-Office-Session: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "root": "/absolute/workspace-parent",
    "name": "my-multi-repo",
    "members": [
      {"name": "service-a", "kind": "git", "remote": "origin"},
      {"name": "shared-docs"}
    ]
  }'
```

- `members` 必须非空、无重复，每个成员必须存在于当前 scan 结果且是 `root` 的直接非符号链接子目录；
- `kind` 可省略；提供时必须是 `git` 或 `dir` 且与磁盘实际类型一致；
- Git 成员省略 `baseBranch` 时使用当前分支，detached HEAD 记录为 `HEAD`；必须可解析为 commit；
- Git 成员省略 `remote` 时优先 `origin`，否则取首个 remote，否则为空串；
- dir 成员忽略 `baseBranch` 与 `remote`。

响应 `201`：`{"project": {...}}`。

常见错误：`400 members_required`、`400 bad_member_name`、`400 duplicate_member`、`400 member_not_found`、`400 bad_kind`、`409 member_kind_mismatch`、`409 repo_unborn`、`409 base_branch_missing`、`409 state_write_failed`。

### 5.3 项目列表、详情与删除

```bash
curl -sS "$BASE/multi-repo/projects" \
  -H "Origin: $ORIGIN" -H "X-Agent-Office-Session: $TOKEN"

curl -sS "$BASE/multi-repo/projects/$PROJECT" \
  -H "Origin: $ORIGIN" -H "X-Agent-Office-Session: $TOKEN"

curl -sS -X DELETE "$BASE/multi-repo/projects/$PROJECT" \
  -H "Origin: $ORIGIN" -H "X-Agent-Office-Session: $TOKEN"
```

- `GET /multi-repo/projects` → `200 {"projects":[...]}`，按 `createdAt` 倒序；每项含 `activeTaskFolderCount`；
- `GET /multi-repo/projects/<id>` → `200 {"project":{...}}`；
- `DELETE /multi-repo/projects/<id>`：仅当该项目没有 `active` Task Folder 时删除记录，返回 `200 {"ok":true,"project":{...}}`。**不会删除任何源目录、文件或已 release 的 Task Folder 历史记录**；存在 active Task Folder 时返回 `409 project_has_active_task_folders`。

### 5.4 创建 Task Folder

`POST /multi-repo/projects/<id>/task-folders`

```bash
curl -sS -X POST "$BASE/multi-repo/projects/$PROJECT/task-folders" \
  -H "Origin: $ORIGIN" \
  -H "X-Agent-Office-Session: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"branch":"feature/multi-task"}'
```

成功返回 `201`：

```json
{
  "taskFolder": {"id": "tf-...", "status": "active"},
  "workspace": {"id": "ws-...", "projectMode": "folder"}
}
```

创建流程与保护：

1. 校验项目、分支与可选 `name` 格式；同项目已有 active Task Folder 使用同 branch 时返回 `409 task_folder_exists`；
2. 对每个 Git 成员按顺序检查：该分支是否已在某个 worktree 检出（`409 branch_in_use`，含 `details.member`）、该仓 `refs/heads/<branch>` 是否已存在（`409 branch_exists`）、项目记录的 `baseBranch` 是否仍可解析（`409 base_branch_missing`）；
3. 创建共享根目录与每个成员的 worktree / 符号链接；
4. 调用 `CODE_WORKSPACES.add_workspace(..., project_mode="folder")`；
5. 保存 Task Folder 记录。

任一步失败时，会回滚本次已经创建的 worktree（`git worktree remove --force <本次路径>`）、本次新建分支（`git branch -D <branch>`）、本次新建符号链接，并仅在目录为空时 `rmdir` 本次 Task Folder 根目录。不会删除用户既有 worktree、用户文件或源目录。清理失败会写入 `details.rollbackErrors`，原错误仍返回明确 code（如 `502 workspace_attach_failed`、`502 worktree_create_failed`）。

### 5.5 列表与详情（inspect）

```bash
curl -sS "$BASE/multi-repo/projects/$PROJECT/task-folders" \
  -H "Origin: $ORIGIN" -H "X-Agent-Office-Session: $TOKEN"

curl -sS "$BASE/multi-repo/task-folders/$FOLDER" \
  -H "Origin: $ORIGIN" -H "X-Agent-Office-Session: $TOKEN"
```

- 列表返回 active 与 released 历史，按 `createdAt` 倒序：`200 {"taskFolders":[...]}`；项目不存在返回 `404 not_found`。
- 详情返回 `200 {"taskFolder":{...},"inspect":{...},"runs":[...]}`。`runs` 列出该 Task Folder 的 folder workspace 下最近 50 个 Code Workspace run 摘要（`id`、`status`、`projectMode`、`worktreeMode`、`runnerRunId`、时间）；inspect 只读，不修改状态文件。

inspect 结构：

```json
{
  "taskFolderId": "tf-...",
  "branch": "feature/multi-task",
  "path": "/absolute/state/multi/mp-.../tf-...",
  "clean": false,
  "members": [
    {
      "name": "service-a",
      "kind": "git",
      "path": "/absolute/state/multi/.../service-a",
      "branch": "feature/multi-task",
      "baseBranch": "main",
      "baseCommit": "<40位commit>",
      "exists": true,
      "head": "abc1234",
      "dirty": true,
      "dirtyFiles": ["README.md", "new.txt"],
      "ahead": 1,
      "diffStat": "README.md | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)",
      "status": "worktree"
    },
    {
      "name": "shared-docs",
      "kind": "dir",
      "path": "/absolute/state/multi/.../shared-docs",
      "branch": "",
      "baseBranch": "",
      "baseCommit": "",
      "exists": true,
      "dirty": false,
      "dirtyFiles": [],
      "status": "linked"
    }
  ]
}
```

- Git 成员使用 `git status --porcelain=v1 -b` 获取未提交与未跟踪文件（最多返回 200 项 `dirtyFiles`），`git rev-parse --short HEAD` 获取 `head`，`git rev-list --count <baseCommit>..HEAD` 获取 `ahead`，`git diff --stat <baseCommit>` 获取 `diffStat`；
- `ahead` 表示 Task Folder 分支相对创建时 `baseCommit` 的提交数，用于 release 保护；
- 非 Git 成员仅在路径是符号链接且目标存在时 `status="linked"`、`exists=true`；否则 `status="missing"`；
- Git worktree 目录或 `.git` 不存在、或被替换为符号链接时标记 `status="missing"`；
- `clean` 仅在全部成员存在且 Git 成员无未提交/未跟踪改动时为 `true`；存在 `ahead` 提交仍可保持 `clean=true`。

### 5.6 批量提交

`POST /multi-repo/task-folders/<id>/commit`

```bash
curl -sS -X POST "$BASE/multi-repo/task-folders/$FOLDER/commit" \
  -H "Origin: $ORIGIN" \
  -H "X-Agent-Office-Session: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"confirm":true,"message":"implement multi-repo task"}'
```

语义：

1. `confirm` 必须严格为 `true`，否则 `409 confirmation_required`；已 release 返回 `409 task_folder_released`；
2. 消息省略时默认 `"Multi-repo task: <branch>"`；trim 后必须为 1..500 字符，否则 `400 bad_message`；
3. 先对每个有未提交改动的 Git 成员执行 `git var GIT_AUTHOR_IDENT` 与 `GIT_COMMITTER_IDENT`；任一失败返回 `409 git_identity_missing`，且不执行 `git add` 或 `git commit`；
4. 然后逐仓执行 `git add -A` 与 `git commit -m <message>`，不传 `--no-verify`，hooks 正常执行；
5. clean Git 成员标记 `skipped:"clean"`，非 Git 成员标记 `skipped:"non_git"`，缺失 worktree 标记 `skipped:"missing"`；
6. 任一仓提交失败时返回 `409 commit_failed`，响应带完整 `results` 与最新 `inspect`。已成功的提交不会回滚，失败仓的 error 会脱敏并截断；
7. 全部成功且至少产生一个提交时，更新 `lastCommitAt`、`lastCommitMessage`、`updatedAt` 并原子保存。

成功响应 `200`：

```json
{
  "taskFolder": {"id": "tf-...", "status": "active"},
  "results": [
    {"name": "service-a", "kind": "git", "committed": true, "sha": "<40位sha>"},
    {"name": "service-b", "kind": "git", "committed": false, "skipped": "clean"},
    {"name": "shared-docs", "kind": "dir", "committed": false, "skipped": "non_git"}
  ],
  "inspect": {"taskFolderId": "tf-...", "clean": true, "members": []}
}
```

### 5.7 安全释放

`POST /multi-repo/task-folders/<id>/release`

```bash
curl -sS -X POST "$BASE/multi-repo/task-folders/$FOLDER/release" \
  -H "Origin: $ORIGIN" \
  -H "X-Agent-Office-Session: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"confirm":true,"force":false}'
```

保护语义：

1. `confirm` 必须严格为 `true`，否则 `409 confirmation_required`；`force` 必须是布尔值，否则 `400 bad_force`；
2. 已 released 的 Task Folder 幂等返回 `200 {"released":true,"residual":...}`；
3. 任一 Git 成员有未提交或未跟踪改动时返回 `409 worktree_dirty`，`details.members` 列出成员；**即使 `force=true` 也绝不丢弃用户改动**；
4. 任一 Git 成员存在 `ahead > 0` 提交且 `force != true` 时返回 `409 unmerged_commits`，`details.members` 列出成员；`force=true` 允许释放，但**保留分支与全部提交**；
5. 全部预检通过后，逐个执行 `git -C <member.path> worktree remove <path>`，不加 `--force`；若中途失败返回 `502 release_failed`，状态保持 `active`，响应带 `removed` 与 `remaining`，并停止后续清理。已完成移除的 worktree 不会假装恢复，重试时可继续；
6. 非 Git 成员仅对确认仍是符号链接的路径执行 `os.unlink`；不删除链接目标。若用户已把链接替换成真实目录/文件，则不删除它，留作 residual；
7. 不删除 `refs/heads/<branch>`；不强制删除 Task Folder 根目录。释放后保留空根目录或用户新增文件，`residual` 表示根目录中是否仍有非预期条目；
8. 标记 `status="released"`、写入 `releasedAt` 与 `updatedAt` 后保存状态。

成功响应 `200`：

```json
{
  "taskFolder": {"id": "tf-...", "status": "released", "releasedAt": "2026-12-16T09:30:00Z"},
  "released": true,
  "residual": false
}
```

### 5.8 PR Rollup（查看与创建）

PR rollup 以 Task Folder 为单位检查所有成员仓库。只读查看：

```bash
curl -sS "$BASE/multi-repo/task-folders/$FOLDER/pr-rollup" \
  -H "Origin: $ORIGIN" -H "X-Agent-Office-Session: $TOKEN"
```

响应 `200 {"rollup": {...}}`。`rollup.members` 对每个成员返回：

- `kind`、`path`、`status`、`exists`、`branch`、`baseBranch`、`baseCommit`；
- `head`（短 SHA）、`headSha`（完整 SHA）、`ahead`、`commits`（最多 50 条，含
  `sha` / `shortSha` / `subject`）、`commitCount` 与 `commitsTruncated`；
- `dirty`、`dirtyFiles`（最多 200 项）、`remote`、`remoteStatus`、
  `remoteBranchExists`、`remoteHead`、`remoteMatchesHead`；
- `changedFiles` 与 `changedFilesTruncated`：与跨仓 diff 视图使用同一套有界路径聚合；
- `changes`：`git diff --numstat <baseCommit>` 与 `--stat` 解析出的
  `files` / `additions` / `deletions` / `binary` / `items` / `ignoredPaths` /
  `truncated` / `diffStat`；
- `prState` 为 `ready`、`existing`、`blocked`、`non_git` 或 `missing`，
  `createable` 为布尔值，`reason` 为稳定原因码，已有记录时附安全 `prUrl`。

只读检查使用参数列表调用 Git，不使用 shell；变更路径只用于展示，拒绝绝对路径、
`..` 穿越片段和控制字符，不读取未跟踪文件内容。`remoteStatus` 通过
`git ls-remote --heads <remote> refs/heads/<branch>` 读取，可能为 `present`、
`missing`、`unavailable`、`no_remote` 或 `no_branch`。只读请求不会调用 `gh`，
也不会写状态文件；已持久化的同分支/HEAD 成功记录会显示为 `existing`。
远端分支存在但与本地 HEAD 不一致时 `remoteMatchesHead=false`，按 `not_pushed`
阻断（创建请求仍会先用 `gh pr list` 检查该分支是否已有 PR）。

常见阻断原因：`dirty_worktree`、`detached_head`、`head_unresolved`、
`no_commits`、`same_as_base`、`no_remote`、`remote_unavailable`、`not_pushed`、
`existing_pr`、`non_git`、`missing`。顶部 `summary` 汇总成员数、Git/目录数、
脏工作树数、缺失数、可创建/已有/阻断数、提交数、`changedFiles` 及增删行统计；
每个成员的 `diffStat` 与跨仓 diff 视图一致。

创建 PR：

```bash
curl -sS -X POST "$BASE/multi-repo/task-folders/$FOLDER/pr-rollup" \
  -H "Origin: $ORIGIN" \
  -H "X-Agent-Office-Session: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"confirm":true,"title":"Implement multi-repo task"}'
```

请求体支持 `confirm`（必须严格为 JSON `true`，否则 `409 confirmation_required`）、
可选 `title`（1..160 单行字符）、`body`（1..8000 字符）与 `draft`（布尔值）。
已释放 Task Folder 返回 `409 task_folder_released`。

创建语义：

1. 非 Git、缺失工作树、未提交改动、detached HEAD、无新提交、与基线同分支、无
   remote、分支未 push 到远端（`not_pushed`）均逐仓记为 `skipped` 与原因；
   `remote_unavailable` 记为 `failed`，不会猜测远端状态。
2. 幂等键为已有 rollup 记录中的 `(taskFolderId, member, branch, head)`。同一
   folder/branch/head 重复请求且已有安全 PR URL 时直接返回 `existing` /
   `idempotent_replay`，不再调用 `gh`。
3. 无本地成功记录时先调用
   `gh pr list --head <branch> --state all --json url,state,headRefName,baseRefName,number --limit 10`
   检查已有 PR；找到安全 URL 时返回 `existing` / `existing_pr`，不重复创建。
   查询失败时记 `failed`，不会退回盲创建。
4. 可创建成员调用
   `gh pr create --title ... --body ... --head ... [--base ...] [--draft]`，不
   自动执行 `git push`、`git merge`、hook 或历史改写。`gh` 只接收最小环境变量
   白名单与 `GH_PROMPT_DISABLED=1`，不传递 `GH_TOKEN` / `GITHUB_TOKEN` 或
   provider 密钥；可通过 `AO_GH_BIN` 覆盖路径（测试/高级部署）。
5. 子进程无 shell、带 60 秒超时；stdout/stderr 有上限，错误脱敏后截断到 300
   字符。只接受无 userinfo、无 query/fragment、无控制字符的 `https` PR URL，
   路径必须为 `/<owner>/<repo>/pull/<正整数>`；不安全的输出记为
   `failed` / `unsafe_pr_url`，不回显或持久化危险链接。
6. 每个成员记录 `created` / `existing` / `failed` / `skipped`、原因、短/长 HEAD
   与安全 `prUrl`。结果写入 `prRollups`；任一失败时返回
   `409 pr_rollup_failed`，带完整 `results`、`record` 与 `rollup`，已成功的 PR
   不会回滚或重复创建。

成功响应示例：

```json
{
  "rollup": {"taskFolderId": "tf-...", "summary": {"createable": 0, "existing": 2}},
  "record": {
    "id": "prr-...",
    "taskFolderId": "tf-...",
    "branch": "feature/multi-task",
    "results": [
      {"name": "service-a", "status": "created", "prUrl": "https://github.com/acme/service-a/pull/41"},
      {"name": "shared-docs", "status": "skipped", "reason": "non_git"}
    ]
  },
  "results": [
    {"name": "service-a", "status": "created", "prUrl": "https://github.com/acme/service-a/pull/41"},
    {"name": "shared-docs", "status": "skipped", "reason": "non_git"}
  ]
}
```

前端 `MultiRepoModal` 在选中 Task Folder 后提供“查看 PR Rollup”，展示逐仓
分支/提交/统计/远端/阻断原因与安全链接；“创建 PR”需要再次确认，处理中禁用
重复提交，失败时保留逐仓失败原因并支持刷新重试。窄屏（含 390px）按钮与结果
列表换行，不依赖固定宽度。

### 5.9 Task Folder 跨仓只读 diff

```bash
curl -sS "$BASE/multi-repo/task-folders/$FOLDER/diff" \
  -H "Origin: $ORIGIN" -H "X-Agent-Office-Session: $TOKEN"
```

响应 `200` 为只读聚合，不写状态文件。顶层包含：

- `taskFolderId`、`projectId`、`branch`、`path`、`status`、`clean`、`runs`；
- `summary`：`total`、`git`、`dir`、`dirty`、`missing`、`commits`、
  `changedFiles`、`additions`、`deletions`、`binary`、`diffBytes`、
  `diffTruncated`、`changedFilesTruncated`；
- `members[]`：在 inspect 字段基础上增加 `changedFiles`、
  `trackedChangedFiles`、`untrackedFiles`、`changedFilesTruncated`、
  `changedFilesIgnored`、`stats`、`diff`、`diffTruncated`、`error`；
- `diff`：按成员加 `=== <member> (<branch>) ===` 标题拼接的有界 unified diff；
- `limits`：固定上限 `changedFilesPerRepo=200`、
  `diffBytesPerRepo=32768`、`diffBytesTotal=98304`。

实现使用真实 Git 命令（参数列表、无 shell、带超时）读取每个工作树的
`branch`、`status`、`dirty`、`ahead`、`changedFiles`、`diffStat` 与相对
`baseCommit` 的 diff。未跟踪文件只作为路径/脏文件展示，不读取内容；`diff`
按仓库与总量上限截断并设置 `diffTruncated=true`，所有 Git 输出在返回前脱敏；
路径拒绝绝对路径、`..` 穿越与控制字符。非 Git 成员、缺失或释放后的成员返回
空 diff 与对应状态。

folder run 关联与现有 review API 保持兼容：

- `GET /code/runs/<id>` 和 `/code/runs` 对 folder workspace 的 run 附带
  `taskFolderId` 与 `taskFolder` 摘要；
- `GET /code/runs/<id>/diff` 保留原有 `ok`、`scope`、`scopeLabel`、`diff`、
  `diffStat`、`stats`、`truncated` 等字段，同时增加 `taskFolderId` 与
  `multiRepo`（即本节响应）；
- 单仓 Git 模式的 `/code/runs/<id>/diff` 响应不增加 `multiRepo`，行为保持不变。

### 5.10 资源账本与显式清理（S3-2）

资源账本入口仍为：

```bash
curl -sS "$BASE/orchestration/runs/$RUN/resources" \
  -H "Origin: $ORIGIN" -H "X-Agent-Office-Session: $TOKEN"
```

除原有 `state`、`worktree`、`liveness`、`helpers`、`issues`、`consistent` 外，
每个资源条目增加：

- `autoReleasePolicy`、`autoReleasePolicySource`：`safe`（默认）或 `retain`；
  优先级为 dispatch > task > 重试/续作来源 > run > 默认；
- `reclaimable`：自动释放已启用且资源处于可回收状态；`cleanupEligible`：worker
  已结算退出且物理条件满足显式清理；`worktree.reclaimable`：按当前
  `autoReleasePolicy` 可自动移除工作树；
- `branchResource`：仅基于本地 `refs/heads/*` 与 `refs/remotes/*` 的离线盘点，
  不联网执行 `ls-remote`。包含 `name`、`exists`、`head`、`merged`、`pushed`、
  `unpushed`、`pushStatus`、`remote`、`remoteTrackingRef`、`aheadOfRemote`、
  `inUse`、`deleteSafe`、`reclaimable`、`retainReasons`；
- `summary` 增加 `reclaimable`、`cleanupEligible`、`reclaimableBranches`、
  `protectedBranches`。

`safe` 策略沿用现有保守行为：只在 worker 已结算并证明退出、工作树干净且分支
已合入 merge target、无共享引用时，自动释放可移除工作树；脏工作树、未合并提交、
活跃进程或共享 worktree 始终保留。`retain` 策略只释放运行时，不自动移除
worktree，并记录 `worktreeRetainReason="cleanup_policy_retain"`。两种自动策略
都**不会自动删除任何分支**。

显式批量清理入口：

```bash
curl -sS -X POST "$BASE/orchestration/runs/$RUN/resources/cleanup" \
  -H "Origin: $ORIGIN" \
  -H "X-Agent-Office-Session: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"confirm":true,"dispatchIds":["disp-..."],"deleteBranches":false}'
```

保护语义：

1. `confirm` 必须是 JSON 布尔 `true`，否则返回 `409 confirmation_required`；
   `deleteBranches` 必须是布尔值，省略时为 `false`；`dispatchIds` 可省略，
   省略时处理该 run 最多 200 个 dispatch，重复 ID 自动去重；
2. 活跃/live worker 与 `keepOpen` 资源不会被清理，返回 `409
   resource_cleanup_blocked` 与逐项 `worker_active` / `keep_open` 原因；
3. 脏工作树、未合并提交、共享 worktree、嵌套 helper worktree、folder 项目与
   远端 worktree 都不会被强删；运行时可释放，但保留路径、分支与用户文件，并在
   `results[]` 中如实返回 `worktreeReleased=false` 与 `retainReason`；
4. 只有显式 `deleteBranches:true` 且工作树已安全移除、分支已合入 merge target、
   HEAD 已包含在本地 remote-tracking ref（非 unpushed）、不是基线分支、无共享
   引用且未被其他 worktree 检出时，才执行非强制 `git branch -d`；绝不使用
   `git branch -D`，未合并/未推送/用户分支一律保留并返回原因；
5. 任一 Git 清理失败返回 `502 resource_cleanup_failed`，响应保留已完成项、
   失败原因、最新资源账本与 reconciliation；重复调用幂等，已释放资源返回
   `already:true`（分支已不存在时 `branch.already:true`）。

## 6. 安全、回滚与并发边界

- 所有端点要求浏览器会话；未认证统一返回 `401 unauthorized`；
- 所有 Git 调用不使用 shell、不存在 `shell=True`，参数以列表传递并使用超时；
- `gh` 调用同样不使用 shell，使用参数列表、60 秒超时、最小环境变量白名单与
  输出大小上限；`AO_GH_BIN` 只用于测试/高级部署覆盖；
- PR rollup 只读 diff/统计不读取未跟踪文件内容，路径只作为展示字段并过滤绝对
  路径、`..` 穿越与控制字符；
- 跨仓 diff 使用有界临时文件读取 Git 输出，单仓最多 32 KiB、总计最多 96 KiB、
  单仓最多 200 个变更路径；凭据形态在响应前替换为 `[redacted]`；
- 资源清理必须显式 `confirm:true`；自动释放默认保守且不删分支，显式分支清理
  只接受已合并且已推送、无共享/无占用、非基线的本地分支，使用非强制删除；
- 创建 PR 必须显式 `confirm:true`，不自动 push、不自动 merge、不改写历史、
  不执行仓库 hooks；已有 PR URL 与幂等记录避免重复建 PR；
- 只清理本次 Task Folder 新建的路径、worktree 与分支；源仓库、源目录、用户文件不会被递归删除；
- 创建失败的回滚是 best-effort：如果 worktree 被锁定或目录中出现并发用户文件，清理不会使用 `rmtree` 强删，而会在 `details.rollbackErrors` 中如实报告；
- Task Folder 创建与释放全程在该项目的 store 锁内串行执行，避免同一项目/分支并发创建重复 worktree；inspect 与 scan 不持有长时间写锁；
- release 中途失败不会标记 `released`，但已移除的 worktree 保持不可逆并反映在 `removed` 中；
- 错误、Git stderr、hook 输出不会回显 bridge 环境变量或 providers；错误文本移除常见 token/secret 形态并限制长度；
- 状态文件与目录权限分别为 `0600` / `0700`，测试只使用临时 state、临时仓库、临时端口与空 providers。

## 7. 已知限制

- PR rollup 以 Task Folder 为入口；未创建 Task Folder 的源项目不能直接跨仓建 PR；
- 不自动 merge、不自动 push；创建 PR 前必须由用户/现有流程把分支 push 到远端；
- 只读统计基于 `git diff <baseCommit>`，未跟踪文件只在 `dirtyFiles` 中列出，不计入
  `changes` 增删行；跨仓 diff 同样不读取未跟踪文件内容；PR 已有状态查询依赖本机 `gh` 登录与权限；
- 前端 PR rollup 面板属于 `MultiRepoModal`，真实浏览器截图/全站门禁由主线程收口时执行；
- release 后保留分支，因此同一项目再次创建同 branch 的 Task Folder 会被 `branch_exists` 拒绝，直到用户明确删除/处理该分支；
- folder 模式的 Code Workspace 运行不产生单仓 commit 或跨仓 merge；跨仓只读 diff/统计使用本文的 diff 端点（现有 run diff 同步附带），统一提交需调用本文的 commit 端点；
- folder run 的 `orca.yaml` 只读取 Task Folder 根目录（若存在），不会聚合或复制成员仓既有配置；各成员仓自身的 `orca.yaml` 不参与跨仓运行；
- `/orchestration/runs/<id>/resources/cleanup` 默认仅移除安全 worktree，保留分支；`deleteBranches:true` 也只在已合并且本地 remote-tracking ref 证明已推送时删除，不主动 fetch 或访问远端；
- 仅支持本机已存在的父目录与直接子目录；不克隆远端仓库、不扫描递归嵌套仓库、不发现 submodule；
- 扫描最多 100 个成员；隐藏目录、`node_modules`、`__pycache__` 与顶层符号链接目录不会成为项目成员；
- 非 Git 成员依赖符号链接，当前实现面向 macOS/Linux，Windows 符号链接行为未验证；
- Task Folder 根目录在 release 后不会被强制删除，空目录或用户新增文件会保留；`residual=true` 表示仍需人工检查；
- 创建失败时无法回滚已经成功写入 Code Workspace 注册表的极少数状态保存失败场景，因为 `code_workspace.py` 未提供公开的删除 workspace 方法；常规 Git/workspace 注册失败会回滚文件系统。
