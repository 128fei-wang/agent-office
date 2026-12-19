# GitHub 对标调研：文件树 / 逐文件 Diff / 安全编辑 / 终端与运行命令（v1.90）

> 调研日期：2026-12-19。目的：按开发纪律，在写 v1.90（Wave C）代码前先看 GitHub 同类产品对「工作区内文件/改动/终端/运行命令」的真实处理方式，再定实现边界。
> 快照沿用 v1.89 调研：parallel-code `03540da3`、Vibe Kanban `09576b3e`、Emdash `bd783fbc`、Supacode `2ad98d3a`，以及本机 Orca 1.4.310。

## 1. 样本做法

| 项目 | 文件 / 改动 | 终端与运行命令 | 可借鉴点 |
|---|---|---|---|
| parallel-code | `ChangedFilesList.tsx`、`TaskChangedFilesSection.tsx`、`TaskCanvasEditor.tsx`、`ChangeTour.tsx`；diff 审阅、行内评论 | `TaskShellSection.tsx`：底部终端工具栏（终端按钮 + 项目 command bookmarks + `TaskRunButtons` + 布局菜单），终端 `cwd` 绑定任务 worktree，退出徽标（exit code/signal），setup/run 脚本自动在终端执行，终端输出可「Send output to agent」写回 prompt | 终端与任务工作目录绑定；运行/测试命令作为一键按钮放在终端工具栏；脚本状态与退出码有明确徽标；终端输出可回灌 Agent |
| Supacode | 侧栏刷新分支/文件/PR 状态；文件预览 | 每个 worktree 独立真实终端（libghostty）；自定义 scripts（per-repo/global，命名为命令，可在 Script Menu/命令面板/快捷键/deeplink 触发）；仓库 setup/archive scripts | 命名命令按钮 + 快捷键入口；终端按 worktree 隔离；脚本在独立标签运行 |
| Vibe Kanban | workspace 内 review diff、行内评论发给 agent；内置 app preview | 每个 workspace 自带 branch、terminal、dev server | 「看改动 → 反馈 → 重跑」在同一工作区闭环 |
| Emdash | diff、PR checks、merge 同屏 | 自动探测 Agent CLI，hooks 跟踪运行状态 | 文件/改动/状态同屏，减少切窗口 |
| Orca（本机 1.4.310 + `docs/ORCA_ANATOMY.md`） | Source Control 右侧栏：多仓 diff、文件级勾选、批量 commit、commit message 草稿；Monaco 编辑器；文件树；Quick Open / 命令面板；orca.yaml 项目配置 | xterm 终端（可切分、scrollback 恢复）；自定义脚本；orca.yaml 的 setup/test/readiness/run 字段；命令面板与快捷键体系；设计令牌 | 改动文件逐文件查看；文件树/编辑器/终端作为同一工作区的面板；已解析的 orca.yaml 命令直接暴露为一键运行；快捷键与可访问性是门禁 |

## 2. 蒸馏结论

| 层次 | 能力 | v1.90 落地 |
|---|---|---|
| Table stakes | 主会话内看文件树与文件内容 | 后端新增会话工作区安全文件 API（列举/读取/写入、路径越界与符号链接拒绝、二进制/大小限制、敏感文件保护）；前端 `MainSessionFilesPanel` 懒加载目录树 + 文件查看/编辑 |
| Table stakes | 逐文件 diff | `GET /agent-sessions/<id>/diff` 为每个改动文件补充 `patch`（含未跟踪文件伪 diff，按文件/总量限长）；改动 tab 逐文件切换查看 |
| Table stakes | 安全编辑保存 | 编辑器带 dirty 状态、保存/放弃、`expectedHash` 乐观锁（409 `file_changed` 保留编辑内容并提示重新加载）、归档会话只读、Ctrl/Cmd+S 保存、保存后通知刷新 diff |
| Table stakes | 终端 + 一键运行/测试 | 会话工作区终端（复用 bridge 现有 `_workbench_terminal_*` PTY/hosted 能力，按 `sessionId` 隔离）；`GET /agent-sessions/<id>/commands` 解析 `orca.yaml` 的 `testCommand`/`runCommand` 暴露为命令按钮，点击写入终端执行；支持输入、停止、重连与退出/错误提示 |
| 150% | 终端输出与运行状态清晰 | 命令按钮显示完整命令 tooltip 与来源（orca.yaml）；终端 panel 显示连接状态、光标增量读取与 ANSI 清理；无 orca.yaml 时给出空态说明 |
| 150% | 工作区上下文切换 | 主会话头部工作区切换（已有会话优先跳转，否则带入预选工作区进入创建），多仓/文件夹工作区同一套列表 |
| 原创 20% | 与改动收口/Worker 联动 | 保存文件后可一键打开「查看改动」；终端与 Worker 工作流共处同一主会话；敏感文件与归档只读沿用 v1.88/v1.89 安全边界 |
| 原创 20% | 打磨基线 | 空态/加载骨架/错误重试/快捷键/焦点可见/390px 无横向溢出/性能预算纳入每版基线 |

## 3. 实现计划

### 3.1 后端（主线程）

- 新模块 `session_files.py`：
  - `list_tree(workspace, rel="", depth=1, limit=400)`：跳过 `.git`、`node_modules`、`dist`、`build`、`__pycache__`、`.venv`、`.next`、`.pnpm-store` 等；拒绝越界/符号链接逃逸；返回目录优先的有序条目 `{path, name, kind, size?}`。
  - `read_file(workspace, rel)`：拒绝绝对路径/`..`/越界/符号链接；拒绝敏感文件名（`.env*`、`providers.json`、`*.pem`、`*.key` 等，403 `protected_file`）；拒绝二进制（NUL）；超过 512KB 返回 `too_large`；返回 `{path, content, size, hash, language}`。
  - `write_file(workspace, rel, content, expected_hash="")`：同样路径与敏感文件校验；UTF-8 文本 ≤512KB；父目录必须已存在且在工作区内；原子写入（临时文件 + rename）；`expectedHash` 不匹配返回 409 `file_changed`（带 `currentHash`）；返回 `{path, size, hash}`。
  - `project_commands(workspace)`：调用 `project_config.load_project_config(workspace)`，返回 `{source, configFile, commands: [{id:'test', label:'运行测试', command}, {id:'run', label:'运行项目', command}], errors, unknownKeys}`；配置无效时 fail-closed（不返回任何命令并透出 errors）。
- `agent_chat.py` 路由：`GET /agent-sessions/<id>/files?path=&depth=`、`GET /agent-sessions/<id>/file?path=`、`POST /agent-sessions/<id>/file`、`GET /agent-sessions/<id>/commands`、`POST /agent-sessions/<id>/terminal`（`op: start|list|attach|read|write|resize|stop`，经 bridge 注入的 terminal 回调绑定 `sessionId` 与会话工作区 `cwd`；归档会话禁止 start/write）。`_session_diff` 为每个文件附 `patch`（tracked 用 `git diff -- <path>`，untracked 生成新建伪 diff，单文件 ≤60KB、总量限长并标记 truncated）。
- `bridge.py`：在既有 `_session_worker_hooks_bundle()` 中追加 terminal 回调（复用 `_workbench_terminal_*`），总行数保持 ≤21564。

### 3.2 前端（工作台 Workers + 主线程集成）

- Worker A：`MainSessionFilesPanel`（`MainSessionFilesPanel.tsx`、`sessionFilesUtils.ts`、`sessionFiles.css` + 测试）：文件树懒加载/搜索过滤、查看/编辑/保存/冲突/只读、改动 tab 逐文件 diff。
- Worker B：`MainSessionTerminalPanel.tsx`、`terminalPanelUtils.ts`、`terminalPanel.css` + 测试：会话终端输出/输入/停止/重连、orca.yaml 命令按钮、状态与错误提示。
- 主线程：`types.ts`/`client.ts` 新 API；`MainSessionView` 头部新增「文件」「终端」入口与工作区切换；面板打开时互斥布局、390px 抽屉/底部浮层；`MainSessionView.test.tsx` 集成测试；真实 bridge 主会话 E2E 扩展：打开文件树 → 编辑并保存新建/已有文件 → 查看逐文件 diff → 终端运行 orca.yaml 命令并看到输出 → 390px 无溢出 → 零控制台错误。

### 3.3 验收与风险

- 后端 `tests/test_session_files.py` 覆盖越界/符号链接/敏感文件/二进制/大小/乐观锁/原子写/orca.yaml 命令解析；前端 6 个测试文件 + 集成测试；全量 check-web、Python、release gate 3/3、部署只读走查（真实 state 只读）。
- 风险：PTY 在受限环境影响可用性（失败显示中文原因并可重试）；大目录树/大 diff 造成负载（懒加载 + 单文件与总量限长）；编辑覆盖用户未保存内容（dirty 提示 + expectedHash 冲突检测）；`bridge.py` 行数预算（新逻辑全部放模块，hooks 只追加少量行）。
