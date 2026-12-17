# 工作台内编辑器与终端（Workbench in Workspace）

## 1. 范围与入口

React 工作台内置了轻量的「编辑器 / 终端」面板，面向当前选中运行中 Worker 对应的 code run（或显式指定 `codeRunId`）：

- **Header 更多菜单**：打开右上角「更多操作」后点击「编辑器与终端…」；
- **Inspector**：当选中 Worker 已有 `codeRunId` 时，点击 Inspector 标题栏的「工作台」按钮，会携带该 code run 打开弹窗；
- **命令面板**：搜索「工作台编辑器与终端」也可打开。

入口使用现有共享 `Modal` 与懒加载边界，继承焦点陷阱、Escape 关闭、滚动锁、关闭后焦点归还和移动端 390px 响应式布局。旧 `/workbench.html`、`/classic/` 与 `src/workbench.js` 保持不变，仍可独立访问。

弹窗内可选多个 Worker 的 code run，并在两个页签间切换：

- **编辑器**：当前 code run 的文件树、懒加载目录、文本文件打开、编辑、保存、失败保留草稿与重试；支持 `⌘S` / `Ctrl+S` 保存。
- **终端**：启动交互式 PTY、发送输入、显示增量输出、清理基础 ANSI 转义、停止与断线重连；容器尺寸变化时通过 `ResizeObserver` 尽力同步 `cols/rows`。

## 2. 后端接口

### 2.1 文件路径

现有 code run 文件接口继续复用，不新增平行文件 API：

| 方法与路径 | 说明 |
|---|---|
| `GET /code/runs/{id}/files?path=dir` | 列出 worktree 中的目录项（懒加载） |
| `GET /code/runs/{id}/file?path=file` | 读取文本预览、大小、二进制/截断标记 |
| `POST /code/runs/{id}/file?path=file` | 保存 UTF-8 文本，body 为 `{"content": "..."}` |

保存复用 `bridge.write_run_file`，保持以下边界：

- 路径必须落在对应 code run 的 worktree 内；拒绝 `..`、绝对路径、盘符路径、空路径、组合后越界与 `.git` 内部路径；
- 父目录或目标为符号链接、解析后逃出 worktree 时返回 403 `path_outside_worktree` / `symlink_not_writable`；
- 内容必须是字符串、无 NUL、可编码为 UTF-8，超过 1 MiB 返回 413 `content_too_large`；
- 既有二进制文件、非普通文件返回 400（`binary_file` / `not_a_file`），不覆盖原文件；
- 写入使用同目录临时文件、fsync 与原子替换，并保留已有权限模式；读取预览仍复用原有大小/截断限制。

前端对 `binary` 或 `truncated` 文件显示提示并保持只读，避免把截断预览保存回原文件造成数据损失。

### 2.2 终端路径

bridge 的旧响应字段保持兼容：

| 方法与路径 | 说明 |
|---|---|
| `POST /code/runs/{id}/terminal` | `op`: `start` / `list` / `attach` / `read` / `input` / `resize` / `stop` |
| `GET /code/runs/{id}/terminal?cursor=N&wait=W&terminalId=...` | 增量读取输出，返回 `{"terminal": ...}` |
| `GET /code/runs/{id}/terminals` | 列出该 code run 仍可接管的终端 |

`start` 只从持久化 code run 解析 worktree，并忽略请求体里的 `cwd`，因此不能借终端接口在任意目录启动 shell。返回字段包括：

- 终端描述：`id`、`runId`、`cwd`、`shell`、`cols`、`rows`、`alive`、`exitCode`、`createdAt`、`status`、`hostedBy`、`attached`；
- 读取块：`cursor`、base64 `data`、`reset`、`alive`、`exitCode`、`cols`、`rows`、`shell`、`cwd`；
- `stop`：`ok`、`alive`、`stopped`、`stopProof`、`stopProofs`、`terminals`。只有在进程退出得到确认后才返回 `alive: false`；无法确认时返回 502 `stop_unconfirmed` 和未确认的 `stopProof`。

主要错误码与前端提示：

| 错误码 | 含义 |
|---|---|
| `terminal_not_started` | 当前 code run 没有运行中的终端 |
| `terminal_not_found` | terminal id 不存在或不属于该 run |
| `terminal_stopped` / `terminal_exited` | 终端已停止或进程已退出，需要重新启动 |
| `terminal_lost` | PTY owner 已消失，无法恢复原 shell |
| `stop_unconfirmed` | 停止无法验证，不能视为已停止 |
| `daemon_unavailable` / `timeout` | 宿主暂不可用或请求超时，前端进入断线态并允许重连 |
| `terminal_unsupported` | 当前平台或运行环境不支持 POSIX PTY |
| `worktree_missing` | code run worktree 不存在或不是目录 |

## 3. 会话宿主与重连

Workbench PTY 由 `session_host.py` 托管，具体协议与证明语义见 [SESSION_HOST.md](./SESSION_HOST.md) 第 10.6 节：

1. 每个终端由独立 `terminal.py _pty_host` owner 进程持有 PTY、滚动缓冲和每会话随机 token；session-host daemon 只做控制面代理与元数据对账。
2. bridge 重启后重新访问同一状态目录，可接管仍存活的 daemon 或拉起新 daemon 扫描 PTY 元数据；owner 与 shell 不随 bridge/daemon 退出。前端重新打开终端页签时先 `list` 再 `attach`，从 cursor 0 重放有界滚动缓冲（最多 400000 字节）并继续增量读取。
3. bridge 优雅关闭不会终止仍存活的终端；只有终端主动停止或 owner 消失后，daemon 才不再因该终端保持活跃。
4. 停止时 owner 向捕获的 shell/后代进程发送 `SIGTERM`，超过宽限后升级 `SIGKILL`，并校验 PID 启动身份与读取线程均消失；确认后写入快照与 `stopProof`。无法确认时元数据保持非 `stopped`，不会伪装成功。
5. PTY 子进程只接收最小环境（`PATH`、`HOME`、`SHELL`、终端类型、语言与临时目录等），不继承 bridge 的任意环境变量或密钥，也不落盘密钥。

## 4. 前端实现说明

- 目录：`web/src/components/code/`
  - `WorkbenchModal.tsx`：共享 Modal 内的 code run 选择、编辑器/终端页签与快捷键/焦点行为；
  - `WorkbenchFilePanel.tsx`：文件树、预览、文本编辑器、保存与错误处理；
  - `WorkbenchTerminalPanel.tsx`：轻量终端输出、输入、停止、断线重连与尺寸同步；
  - `terminalText.ts`：基础 ANSI/OSC/控制字符清理、UTF-8 base64 解码、输出上限和错误映射；
  - `codeRunOptions.ts`：从 transcript 的 Worker/Dispatch 聚合 code run；
  - `workbench.css`：只使用 `tokens.css` 变量，适配明暗主题与 390px 宽屏。
- 工作台不引入 xterm 或其他新 npm 依赖，使用 `<pre>` 文本输出 + 输入框 + `Ctrl+C` 按钮，实现可测试、可用的轻量终端。
- API 调用统一走 `web/src/api/client.ts`：
  - `writeRunFile`；
  - `listRunTerminals` / `startRunTerminal` / `attachRunTerminal` / `readRunTerminal` / `sendRunTerminalInput` / `resizeRunTerminal` / `stopRunTerminal`。
- 用户可见四态：
  - 启动/发送/保存/停止/重连按钮在点击后立即进入处理中状态（文案变化、`disabled`、`aria-busy`），并由 ref 防重复提交；
  - 成功终态更新文件内容基线、保存提示、终端状态、输出或停止提示；
  - 失败保留草稿/终端状态，显示 `role="alert"` 错误与重试入口；
  - 读取中断显示断线提示；终端丢失/停止无法确认有独立错误映射，不谎报成功。

## 5. 已知边界

- **非完整终端模拟器**：不模拟完整屏幕光标、分页、鼠标事件、色块渲染或字符宽高；ANSI 清理是基础实现，适合查看命令输出与基础交互。
- **轮询而非推送**：输出使用带最长 10 秒等待的增量 `read`，没有 SSE/WebSocket。
- **前端输出上限**：终端面板最多保留 240000 字符，后端滚动缓冲为 400000 字节；重连从后端缓冲起点回放，若输出极快会裁剪最旧内容。
- **截断/二进制文件只读**：不会保存截断预览，二进制文件不提供文本编辑。
- **编辑器草稿不跨刷新持久化**：未保存内容在当前弹窗会话内按文件路径保留（切换文件后可恢复），关闭弹窗或刷新页面后丢失。
- **resize 为尽力同步**：没有 `ResizeObserver` 的环境（如部分 jsdom 测试或旧浏览器）使用启动时尺寸，不保证每次窗口变化都发送 resize。
- **owner 丢失不可恢复**：若 PTY owner 自身被杀，宿主返回 `terminal_lost` 并需要重新启动终端，不会尝试把未知 shell 绑定到新 owner。
- **平台范围**：交互式 PTY 仅支持 POSIX（macOS/Linux）；Windows 返回 `terminal_unsupported`。Linux 当前未作为本机运行验证目标。
- **runner 未整体迁入**：本任务只将 Workbench PTY 接入 session host；Worker runner 的普通命令执行仍是既有路径。

## 6. 验证

```bash
# 后端：Workbench PTY / bridge 重启接管 / 文件写边界（真实临时进程与临时 state）
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_workbench_session_host -v

# 后端回归：session host 既有能力与终端兼容
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_session_host -v
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_terminal -v

# 前端类型检查与新增/相关 Vitest
export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$HOME/.local/bin:$PATH"
cd web
pnpm typecheck
pnpm exec vitest run \
  src/components/code/WorkbenchModal.test.tsx \
  src/components/code/terminalText.test.ts \
  src/components/shell/WorkspaceHeader.test.tsx \
  src/components/inspector/Inspector.test.tsx

# 工作树空白检查
git diff --check
```
