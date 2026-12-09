# Workbench：Orca 式 Agent 工作区（1.49）

1.44 只把聊天窗口做成了 Orca 的视觉风格；1.47 补的是 Orca 真正的**工作模式**：会话不是一条消息流，而是一个绑定项目/worktree 的工作区，Chat、Terminal、Changes、Tests 都是同一个 Agent run 的视图。1.48 把 Terminal 从“日志”升级成**真实交互式 PTY**，并加上 Chat + 当前视图的分屏；1.49 补上**终端多页签**和**可拖拽分隔条**。

## 参考 Orca 的核心模型

Orca（[stablyai/orca](https://github.com/stablyai/orca)，MIT，约 16.7 万 stars）不是普通聊天工具，而是 **Agent IDE**：

- 左侧是 workspaces / sessions，每个会话绑定一个 worktree。
- 中间可以是 **Chat UI**，也可以是原始终端；同一个 Agent 会话在两种视图间切换。
- 顶部是工作区页签；右侧/下方是 diff、测试、浏览器、审阅。
- 一个目标可以启动 agent，agent 再启动 worker agents，结果回到同一会话。
- 审阅 diff、按行评论、把评论发回 Agent，再提交/推送/PR。

这解释了为什么只换聊天皮肤不够：**聊天、终端、改动和审批必须围绕同一个 run**。

## Agent Office Workbench

入口：`workbench.html`。Quick Start 的「改代码」完成后直接进入对应 run；办公室顶栏也有「工作台」。

### 布局

- **左栏**：workspaces 下挂 sessions，显示 run 标题、状态、分支、Agent/模型、最近活跃时间。
- **顶部**：当前会话标题、workspace/branch、状态、Worked for、执行者、worktree 路径；停止/提交/回办公室。
- **页签**：`Chat` / `Terminal` / `Changes` / `Tests`，全部来自同一个 `code run`。
- **分屏**：宽屏点 `▥`，左侧固定 Chat，右侧跟当前页签（Terminal / Changes / Tests）；中间 6px 分隔条可拖动或用方向键调整（28%–72%），比例保存在本机；窄于 1000px 自动回到单栏。
- **Chat**：用户目标右侧 pill、Agent 正文、工作行（等待审核 / diff ready / Worked for），底部 composer。
- **Terminal**：真实交互式 PTY，同一个 run 最多 4 个页签。每个页签是独立 shell（zsh/bash/sh），xterm.js 渲染 ANSI、光标和颜色；`＋` 新建、切换保留各自会话、`×` 只停止当前进程树，切回页签会回放缓冲区。没有 PTY 的主机会明确回退到 agent log。
- **Changes**：diff，新增/删除/文件头着色。
- **Tests**：测试输出。

### 终端实现

- 后端 `terminal.py` 只用标准库：`pty.fork()` 启动 shell，读线程把输出写入有界缓冲区，`GET /code/runs/<id>/terminal?terminalId=…&cursor=N&wait=8` 增量读取，`POST /code/runs/<id>/terminal` 用 `{op: list|start|input|resize|stop, terminalId}` 控制。
- 每个 run 最多 4 个 shell、全局最多 12 个；bridge 退出时统一清理。缓冲区上限 400 KB，单次读取 64 KB，输入 64 KB，尺寸限制 20–400 × 4–200。
- 安全边界：只接受浏览器会话（serve.py 注入的随机 token）且只针对已存在的 code run；shell 的初始目录必须是该 run 的 worktree；环境变量是最小集合，不继承 bridge 的任意密钥。
- 前端 xterm.js 5.5.0 + fit addon 0.11.0 以 MIT 许可内置在 `vendor/xterm/`，tarball 的 SHA-512 与 npm 元数据一致；没有 npm 运行时依赖。

### 真实动作

- **新会话**：选项目文件夹（macOS 原生选择器或最近项目）、选本机 Claude Code / Codex 或模型、写目标；bridge 创建 workspace + 独立 worktree + run。
- **继续**：在 Chat 里发反馈，调用 `/code/runs/<id>/continue`，从检查点新建子 run，并切换到子会话。
- **停止**：`/code/runs/<id>/stop`。
- **提交**：`waiting_approval` 时 `/code/runs/<id>/commit`，仍走原有 bridge 复核。
- 所有路径仍然是本地 bridge、浏览器会话、隔离 worktree；没有新增远程服务。

## 与 Orca 的差距（明确不做假）

- **每个 run 最多 4 个终端**；分屏只有两个 pane（Chat + 一个视图），没有任意 pane 树或每个 pane 独立的页签。
- **没有内置浏览器/预览**：Changes/Tests 之外还没有 Design Mode 或页面预览。
- **PTY 不跨 bridge 重启**：会话随 bridge 进程结束；没有远程/手机 runtime。
- **没有移动端审批**：仍是本机浏览器。
- **Chat 不是 token 级流式**：轮询 run 状态与日志；continue 会新建子 run，不是原地 steer。

这些是下一阶段的优先级，不在本版伪装成已实现。

## 验收

- `dev-workbench.html`：51 项检查，覆盖侧栏会话、四个页签、聊天、continue payload、PTY 挂载/尺寸/输出/输入、多终端新增/切换/关闭、输入路由、分屏布局、分隔条键盘/指针拖动、Chat 退出分屏、diff 文件数、tests、新会话 modal、原生选文件夹、Agent 选择、CLI payload、移动端侧栏和分屏隐藏。
- 真实端到端：临时 bridge + 两个真 PTY，两个 shell 分别执行 `printf`，切回第一个回放输出，关闭第二个，开启分屏并用方向键调整比例；10/10 通过。
- 真实 bridge：`/workspaces` 为空时正确显示空态；有 run 时加载详情、日志、diff、测试。

## 验证命令

```bash
python3 -m unittest discover -s tests
python3 scripts/browser_suite.py --base-url http://127.0.0.1:5174 \
  --chrome /Applications/Chromium.app/Contents/MacOS/Chromium
```
