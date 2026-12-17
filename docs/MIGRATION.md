# 多机迁移与离线队列（S5-2 MVP）

> 模块：`machine_migration.py`。仓库中既有 `migration.py` 负责 Phase 1 的 `missions.json → SQLite` 数据迁移，两者职责不同，互不替代。

## 目标与边界

S5-2 MVP 提供单个 Run 的可移植迁移包：

- Run、任务、Dispatch、Gate、消息、线程与离线队列元数据；
- 相对于基线分支的未推送提交（Git bundle）；
- 已暂存与未暂存的二进制补丁；
- 未跟踪的非忽略普通文件。

实现是显式、离线的文件交换，不包含实时进程迁移、跨主机自动负载均衡、自动合入、自动 push 或移动端 E2EE/推送。目标机上的 Run 默认暂停，需用户显式恢复。

## 命令

迁移命令只操作显式传入的 `--state`、`--repo` 与包路径，不读取默认 `~/.agent-office`，也不依赖 bridge token。

```bash
# 导出（源机）
python3 scripts/orchctl.py migrate export \
  --state /tmp/ao-source-state \
  --run-id run-abc123 \
  --repo /tmp/repo \
  --out /tmp/run-abc123.aomig.json \
  --request-id export-20261217

# 目标机导入到临时 state 与干净仓库
python3 scripts/orchctl.py migrate import \
  --state /tmp/ao-target-state \
  --package /tmp/run-abc123.aomig.json \
  --repo /tmp/target-repo \
  --request-id import-20261217
```

`--no-git` 可只导出状态元数据；`--force` 仅用于显式覆盖已有导出文件。导入必须指向干净仓库；若目标 state 已登记同一 workspace，`--repo` 可省略并沿用该路径。

## 包结构

单个 JSON 文件，`schemaVersion = 1`：

- `schema` / `schemaVersion` / `migrationId` / `exportedAt`；
- `integrity`：对除自身外整包内容计算的 SHA-256；
- `manifest`：Run/workspace 标识、计数、Git 分支/提交摘要、脱敏字段摘要；
- `session.run`：白名单化的 Run 元数据与 `messageQueue`；
- `session.tasks` / `session.dispatches` / `session.gates`；
- `session.messages` / `session.queue` / `session.threads`；
- `session.workspace`：不含源机绝对路径的项目元数据；
- `session.git`：`branch`、`baseBranch`、`baseCommit`、`headCommit`、bundle、staged/unstaged patch、untracked 文件内容。

`migrationId` 由包内容摘要生成；重复导入同一包即使更换 `requestId` 也返回幂等结果。相同 `requestId` 指向不同包时返回 `migration_request_conflict`。

## 脱敏与日志边界

导出采用字段白名单，不包含：

- `coordinatorToken`、`token`、`sessionToken`、`pollToken`、认证头、API key、密码；
- `coordinatorRequests`、远程运行 token、远程 job/run token；
- Worker `diff`、测试原始输出、setup/readiness 原始输出、`remoteOutputTail`、`remoteEvents`、`remoteCodeRun`、tool calls；
- 源机绝对仓库路径。

字符串会递归脱敏已知凭据形态（`ao_pair_*`、`ao_poll_*`、`ao_sess_*`、`Bearer ...`、`token=...`、`password: ...` 等）。命令字段若被检测到凭据，会清空并记录 `*Redacted: true`，不会携带可泄露或不可执行的部分命令。

Git 内容另有高置信度凭据扫描：未推送提交、staged/unstaged patch 或未跟踪文本文件中命中密钥形态时拒绝导出（`migration_sensitive_history_detected` / `migration_sensitive_change_detected`），不会静默改写补丁导致仓库损坏。二进制文件不扫描内容，但不会进入消息/日志元数据。

## 导入校验与冲突

导入在修改目标 state 或 Git 工作树前完成以下检查：

1. 包大小、JSON、schema、版本与整包 SHA-256；
2. `requestId` / `migrationId` 幂等或冲突；
3. 目标 state 中 Run、任务、Dispatch、消息、Gate ID 冲突；
4. 目标仓库必须干净，否则 `migration_repo_dirty`；
5. 基线分支存在、`baseCommit` 存在于目标仓库且位于基线分支历史中；
6. bundle 头与 manifest 一致，`headCommit` 以 `baseCommit` 为祖先；
7. 目标分支不存在或已精确指向同一 `headCommit`；否则 `migration_branch_conflict`；
8. 补丁在临时 Git index 上预检可应用，未跟踪路径不与最终跟踪文件冲突。

主要错误码：

| code | 含义 |
|---|---|
| `migration_package_invalid` | 包结构或引用关系无效 |
| `migration_version_unsupported` | 包版本不在支持列表 |
| `migration_package_corrupt` | 校验和或内嵌摘要不一致 |
| `migration_repo_required` / `migration_repo_dirty` | 缺少仓库参数 / 目标仓库有未提交改动 |
| `migration_base_missing` / `migration_base_branch_missing` | 基线提交或分支不存在 |
| `migration_branch_conflict` | 目标分支已存在且不是同一导入结果 |
| `migration_run_conflict` / `migration_state_conflict` | 目标 state 已有冲突对象 |
| `migration_workspace_conflict` | workspace ID/路径与现有登记不一致 |
| `migration_request_conflict` / `migration_id_conflict` | 幂等键被不同包复用 |

任何校验失败都不会覆盖目标仓库现有文件或目标 state 数据。

## Git 导入语义

- 未推送提交以 `baseCommit..headCommit` 的 bundle 携带；导入时先 `git bundle verify`，再解包对象并创建/切换到迁移分支。
- 已暂存补丁用 `git apply --binary --index` 应用，保持 staged 状态。
- 未暂存补丁随后用 `git apply --binary` 应用，保持 unstaged 状态。
- 未跟踪普通文件以独占创建方式写入，拒绝符号链接、特殊文件、路径穿越和超限文件。
- 导入不会自动 commit、push 或 merge；分支保留为本地 `refs/heads/<branch>`。

## 离线队列恢复

队列消息的 `read`、`readAt`、`readBy`、`threadId`、`parentMessageId`、优先级、顺序和未读状态随包迁移。导入时：

- `delivering` 消息恢复为 `queued`，记录 `recoveredFromStatus` / `recoveredAt`，清空旧投递租约；
- Run 设置为 `paused`、`auto = false`，协调者事件队列清空；
- 迁移前处于 `queued` / `starting` / `running` 的 Dispatch 标为 `superseded`，不会重连旧远端 job；
- 未完成且原来处于 `dispatched` / `racing` 的任务回到 `ready` 或 `pending`。

因此恢复路径保留线程、未读与待发队列，但不会在导入动作或 bridge 重启时自动向协调者、Worker 或外部服务发送消息。用户确认环境与主机可用后再手动 `run` 恢复。

## 当前未实现（S5-3 边界）

- 不提供移动端 E2EE，不宣称配对码、HTTP 载荷或迁移包具备端到端加密；迁移包只做内容脱敏与完整性校验，传输时应由用户使用 SSH/受信本地介质或 HTTPS 等安全通道。
- 不提供系统推送、APNs/FCM、移动设备密钥轮换或离线审批签名。
- 不迁移正在运行的进程、PTY 会话、session-host daemon 或远端未完成任务；活动 Dispatch 只保留审计元数据并标为 `superseded`。
- 不包含 `.gitignore` 中的文件、Git submodule 指针之外的仓库、LFS 外部对象或已暂存补丁之外的 Git 元数据（stash、reflog、notes）。
- 不自动恢复远端主机注册、配对 token 或项目 setup；这些仍需在目标机通过 `orchctl host ...` / `project setup ...` 明确配置。

## 自动化验证

`tests/test_migration.py` 使用临时 state、临时 Git 仓库与显式路径覆盖：

- 元数据/队列/线程脱敏与日志排除；
- 未推送提交、staged/unstaged 补丁、未跟踪文件往返；
- 离线队列未读/线程与 `delivering → queued` 恢复；
- 导入后 Run 暂停、Dispatch 不自动恢复、无自动发送；
- 脏仓库、分支冲突、Run 冲突、缺基线、版本不支持、包损坏与 requestId 冲突拒绝；
- 同包重复导入幂等；
- `orchctl migrate export/import` 无 token 且仅使用显式路径。
