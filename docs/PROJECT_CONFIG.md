# 项目配置：orca.yaml 与 .worktreeinclude

`project_config.py` 为每个 Git 仓库根目录提供轻量的项目级默认配置：

- `orca.yaml`：声明 setup、base branch、测试与 readiness 等默认值。
- `.worktreeinclude`：声明新建 worktree 时需要从源仓库复制的 gitignored 共享文件或目录。

实现只使用 Python 3.9 标准库，不依赖 PyYAML，也不会执行 YAML 标签、锚点或任意对象构造。配置文件不存在时不改变现有行为。

## 优先级与失败策略

### 默认值优先级

从高到低：

1. 本次 run/task 请求中显式传入的 body 字段（即使显式传入空字符串或空列表，也视为覆盖默认值）。
2. 仓库根目录 `orca.yaml` 中的项目默认值。
3. `code_workspace.py` 现有默认逻辑（例如工作区注册时的 `base`、`HEAD`、30 秒 readiness timeout、`setupMode=run`）。

| 运行字段 | body 显式字段 | `orca.yaml` 字段 | 说明 |
|---|---|---|---|
| `setupCommand` | `setupCommand` | `setup` 或 `setupCommand` | `setup` 与 `setupCommand` 在同一个文件中不能同时出现 |
| `setupMode` | `setupMode` 或现有别名 `setup` | `setupMode` | 合法值：`run`、`inherit`、`skip`；`reuse` 不是当前合法值 |
| `baseBranch` | `baseBranch` 或 `base_branch` | `baseBranch` | 显式值始终优先；配置默认只用于新建、非 folder、非复用既有 worktree 的 run |
| `runCommand` | `runCommand` | `runCommand` | 仅解析、校验并暴露在 Code Workspace run 中，不执行 shell |
| `savePolicy` | `savePolicy` | `savePolicy` | 合法值：`manual`、`on_accept`、`never`；默认 `manual`，当前仅暴露，不触发自动保存或合入 |
| `testCommand` | `testCommand` | `testCommand` | |
| `readinessCommand` | `readinessCommand` 或 `readyCommand` | `readinessCommand` | |
| `readinessTimeout` | `readinessTimeout` 或 `readyTimeout` | `readinessTimeout` | 0.1–600 秒 |
| `allowedPaths` | `allowedPaths` 或 `expectedPaths` | `allowedPaths` | 未显式提供 `expectedPaths` 时，会同时作为 runner 的 `--expected-paths` 默认值 |
| `worktreeInclude` | 无独立 body 覆盖字段 | `worktreeInclude` | 与 `.worktreeinclude` 合并 |

`concurrency`（1–4）会在 `orca.yaml` 中校验并返回，但 `CodeWorkspaceStore` 不调度并发；并发限制仍由 orchestration 层负责。

### 无效配置

`load_project_config(root)` 始终返回：

```python
{
    "config": {...},       # 校验失败时为空 {}
    "errors": [{"code": "...", "message": "..."}],
    "unknownKeys": ["..."],
}
```

- 文件不存在：`config`、`errors`、`unknownKeys` 均为空。
- 未知顶层键：不执行，但按出现顺序记录在 `unknownKeys`。
- 语法、类型、范围、大小、UTF-8 或安全特性错误：`config` 必须为空，绝不应用“部分配置”。
- `CodeWorkspaceStore.start_run` 在创建 run/key、日志目录、安装 marker 或 worktree 之前拒绝带错误的配置，返回 `CodeWorkspaceError`：`code=project_config_invalid`、`stage=project_config`、`status=400`。

这是 fail-closed 策略：修复 `orca.yaml` 后再启动 run，不会在后台悄悄跳过错误配置。

## `orca.yaml` 安全子集

### 支持语法

- 顶层扁平的 `key: value`；不允许顶层缩进或嵌套映射。
- 空行、整行 `#` 注释、值后的 `#` 注释。
- 单引号、双引号字符串（双引号支持常见转义和 `\x`/`\u`/`\U` Unicode 转义）以及裸字符串。
- 裸值中的 `true`/`false`、整数和定点/科学计数浮点数。
- 块列表：

  ```yaml
  allowedPaths:
    - src
    - tests
  ```

- 行内列表：`allowedPaths: [src, tests]`。
- 字面块字符串：`key: |`（同时支持 `|-`、`|+` 裁剪/保留尾随换行）。

### 明确拒绝

- YAML 标签（如 `!!python/object`）、锚点/别名（`&name`、`*name`）。
- 嵌套映射、嵌套列表、流式映射 `{...}`、折叠块 `>`、多文档 `---`/`...`、`%` 指令。
- Tab 缩进、重复顶层键、`setup` 与 `setupCommand` 冲突。
- 文件超过 256 KiB、非法 UTF-8、`orca.yaml` 或 `.worktreeinclude` 为符号链接/非普通文件。

解析器只保存字符串、布尔、数字和列表，不会执行配置中的任何标签或 Python 构造。错误信息只包含行号、字段和错误码，不包含配置原文。

### 字段表

| 字段 | 类型 | 约束与语义 |
|---|---|---|
| `setup` / `setupCommand` | 字符串或字符串列表 | 两者互为别名但不能并存；单行字符串原样交给现有 `/bin/sh -c`；列表合并为换行脚本；`|` 块和包含换行的脚本前置 `set -e`，使简单多命令序列在第一个失败处停止 |
| `setupMode` | 字符串 | `run`、`inherit`、`skip`；`skip` 不执行 setup；`inherit` 在当前 `code_workspace.py` 的新建 worktree 路径中按非 skip 处理，继承语义由上层 orchestration 使用 |
| `baseBranch` | 字符串 | 与 `code_workspace._safe_branch_name` 相同的安全字符和 Git 分支规则，最大 200 字符；仅在未显式提供且非 folder/复用既有 worktree 时应用 |
| `runCommand` | 字符串 | 最大 4000 字符，拒绝 NUL；只作为声明式运行命令暴露给 `CodeWorkspaceStore` 的 run 结果，不自动交给 shell，也不替代 `agentCmd` |
| `savePolicy` | 字符串 | `manual`、`on_accept`、`never` 三选一，大小写归一化为小写；默认 `manual`。当前只解析并暴露在 run 上，不自动提交、合入或改变现有审批/提交门 |
| `testCommand` | 字符串 | 最大 600 字符 |
| `readinessCommand` | 字符串 | 最大 4000 字符 |
| `readinessTimeout` | 数字 | 0.1–600 秒；拒绝字符串和布尔值；归一化到 3 位小数 |
| `allowedPaths` | 字符串列表 | 最大 200 项、单项最大 500 字符；由后续 expected-paths 逻辑使用 |
| `worktreeInclude` | 字符串列表 | 最大 200 项、单项最大 500 字符；作为 `.worktreeinclude` 的内联补充 |
| `concurrency` | 整数 | 1–4；在 `CodeWorkspaceStore` 层仅校验并保留，不调度并发 |

### 多行 setup 示例

```yaml
setup: |
  npm ci
  npm run build
```

归一化为：

```sh
set -e
npm ci
npm run build
```

列表写法：

```yaml
setup:
  - npm ci
  - npm run build
```

同样归一化为单个 `/bin/sh -c` 脚本并前置 `set -e`。单个 shell 命令（无论字符串还是单元素列表）保持原文，不额外改变 shell 语义；`set -e` 也遵循 shell 自身在条件表达式等场景下的例外。

## `.worktreeinclude`

### 语法

- 每行一个模式，去除首尾空白。
- 空行、整行 `#` 注释忽略；行内以空白开始的 `#` 也作为注释。
- `\#` 表示字面量 `#`；反斜杠统一按 `/` 处理，拒绝绝对路径和 `..` 段。
- 以 `/` 结尾表示目录模式；已存在的目录模式即使不带尾斜杠也递归处理。
- 支持 `*`（不跨 `/`）、`?`（单个非 `/` 字符）、`**`（可跨 `/`）。
- 所有模式都相对仓库根目录匹配，不是任意目录下的 gitignore 基名匹配。
- 模式匹配到目录时，会递归收集其内普通文件。
- `.worktreeinclude` 中的模式先加入，再追加 `orca.yaml` 的 `worktreeInclude`；按首次出现去重并保持顺序。

限制：

- `.worktreeinclude` 最大 256 KiB。
- 合并后的唯一模式最多 200 个，单个模式最多 500 字符。
- 遍历最多 50,000 个目录项，候选普通文件最多 10,000 个。

### 复制规则

只在**新建物理 Git worktree** 时复制：

- `new-top-level`、`new-child`，以及 `reuse` 请求因分支没有既有 worktree 而实际执行 `git worktree add` 的路径。
- 已有 worktree 的 reuse 路径不复制，避免覆盖其中已有文件。
- folder 项目不复制（项目本身在原地运行）。
- 复制发生在 `git worktree add` 成功之后、setup/readiness/worker 启动之前，因此 setup 可以读取共享文件。
- 源仓库根是 `CodeWorkspaceStore` 注册的项目根，不是新建的 worktree 目录。

每个模式解析出的路径必须满足：

1. 是仓库根下的普通文件；目录递归处理。
2. 通过 `git -C <root> check-ignore --stdin -z --` 判定为被 Git 忽略。
3. 不是符号链接，不跟随链接目标；目标中已有的同名文件/目录不覆盖。
4. 目标路径经解析后仍位于 target 目录内；目标父目录中的符号链接会被拒绝。
5. 路径段不含 `..`，不访问 `.git` 及其任何子路径。

文件复制使用 `O_NOFOLLOW`/`O_EXCL`（平台支持时）打开源和目标，写入完成后复制普通权限位（`rwx`）和时间戳。不会复制符号链接、设备、FIFO、空目录、扩展属性或所有者。

大小和数量限制：

- 单文件上限 5 MiB，超过记为 `too_large`，不读取内容。
- 单次总复制上限 50 MiB，超过记为 `total_too_large`。
- 单次最多复制 2,000 个被忽略文件，超过记为 `too_many`。

`git check-ignore` 缺失、仓库异常或返回错误时，不复制任何候选文件，并将候选项记录为 `git_check_failed`。

### 不泄漏内容

- 跳过判断（类型、大小、gitignore、symlink、路径边界）都发生在读取内容之前。
- 不读取符号链接目标或被拒绝的外部路径。
- 返回值和持久化状态只包含相对路径、数量、原因和错误码，不包含文件内容。
- 不会输出文件内容到日志。显式列出的 `.env*` 等项目共享文件可以复制，这是项目自身声明；请不要在 `orca.yaml` 或 `.worktreeinclude` 中提交密钥，复制结果本身也不适合作为秘密存储。

### 返回与持久化字段

`copy_worktree_includes(root, target, patterns=None)` 返回：

```python
{
    "copied": ["shared/config.txt", ".env.local"],
    "skipped": [
        {"path": "README.md", "reason": "tracked_or_not_ignored"},
        {"path": "shared/link.txt", "reason": "symlink"},
    ],
    "count": 2,
}
```

常见跳过原因：

- 路径/安全：`absolute_path`、`path_traversal`、`null_byte`、`git_metadata`、`symlink`、`unsafe_target`、`search_limit`。
- 匹配/类型：`empty_pattern`、`unsupported_pattern`、`not_found`、`not_directory`、`not_regular_file`、`unreadable`。
- Git/目标：`tracked_or_not_ignored`、`git_check_failed`、`exists`、`write_failed`、`copy_failed`。
- 限额：`too_large`、`total_too_large`、`too_many`。

绝对路径模式在 `skipped` 中记为 `<absolute>`；路径穿越等无效相对模式保留其原始相对形式用于排查，不返回真实绝对 home 路径。

`CodeWorkspaceStore` 在 run 中持久化并公开以下字段：

```json
{
  "worktreeIncludeApplied": true,
  "worktreeInclude": {
    "copiedCount": 2,
    "skippedCount": 1,
    "copied": ["shared/config.txt", ".env.local"],
    "skipped": [{"path": "shared/link.txt", "reason": "symlink"}]
  },
  "worktreeIncludeError": ""
}
```

`copied`/`skipped` 列表各最多持久化 100 项，`copiedCount`/`skippedCount` 保留完整计数。解析或复制发生顶层错误时，不中止 run（共享文件是可选辅助），但 `worktreeIncludeError` 记录通用错误、`worktreeIncludeApplied` 为 `false`，不会把失败报告为成功。

## 示例

`orca.yaml`：

```yaml
# 新建 worktree 时自动执行
setup:
  - npm ci
  - npm run build
setupMode: run
baseBranch: main
runCommand: npm run dev
savePolicy: on_accept
testCommand: npm test
readinessCommand: curl -fsS http://127.0.0.1:3000/health
readinessTimeout: 15
allowedPaths:
  - src
  - tests
worktreeInclude:
  - .env.local
concurrency: 2
```

`.worktreeinclude`：

```text
# 共享的本地配置与缓存（必须被 .gitignore 忽略）
shared/
.env.local
```

优先级行为：

1. 请求 `body` 未提供 `setupCommand` 时，使用 `orca.yaml` 的两条 setup 命令；若提供 `body.setupCommand`，它完全覆盖配置。
2. 请求未提供 `expectedPaths`/`allowedPaths` 时，runner 收到 `--expected-paths '["src","tests"]'`；显式提供时以 body 为准。
3. 请求未提供 `runCommand`/`savePolicy` 时，run 记录继承 `npm run dev` 与 `on_accept`；它们只供调用方读取，不会执行 `runCommand` 或自动保存/合入。
4. 新建 worktree 后先复制 `shared/` 下被忽略的普通文件和 `.env.local`，再执行 setup。
5. reuse 既有 worktree 或 folder 项目不执行文件复制；`orca.yaml` 的 setup/test/readiness 与声明式策略默认值仍可用于新 run。

## 当前限制

- 不支持任意 YAML 特性（嵌套映射、flow mapping、锚点/别名、标签、多文档）；不支持 PyYAML。
- 不支持多仓 Task Folder 的跨仓配置聚合与同步复制：每个成员仓自己的 `orca.yaml` 不会被合并或复制到 Task Folder 根目录；Code Workspace 只读取当前工作区根目录的 `orca.yaml`（Task Folder 模式下即 Task Folder 根），不会递归读取成员仓或子目录中的配置。
- `runCommand` 与 `savePolicy` 只做安全解析、校验和 run 字段暴露；不执行 `runCommand`，不自动 commit/merge/accept，也不替换现有显式审批与保存门。
- folder 项目忽略 `baseBranch` 的新建 worktree 语义，不执行 `.worktreeinclude` 复制；`setup/test/readiness` 与声明式字段仍按根配置暴露。
- `reuse` 已有 worktree、folder 项目不复制 `.worktreeinclude`；worktree 内部的子目录不作为源根。
- 不做 CLI/UI 配置管理，不在编辑器中生成或修改 `orca.yaml`。
- `concurrency` 仅在配置层校验；并发调度仍由 orchestration 负责。
- 不提供秘密内容检测或加密；只复制项目明确列出且被 Git 忽略的普通文件。
- `code_workspace.py` 的 setup 仍以现有项目 shell 执行，不是沙箱隔离；`set -e` 只提供多命令顺序脚本的失败即停语义。
