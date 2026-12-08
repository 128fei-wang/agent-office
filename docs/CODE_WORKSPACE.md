# 代码工作区（Code Workspace）

参考 [T3 Code](https://github.com/pingdotgg/t3code) 的「本地编码 Agent 控制面」：在独立 Git worktree 里运行 Agent，
先看 diff 和测试，再决定提交、推送分支或开 PR。Agent Office 原来的 runner
已经能采证、跑测试、冻结 worktree；这一版把缺少的操作面补齐了。

## 快速使用

1. 打开左侧功能抽屉 → **代码工作区**，或访问 `?code=1`；也可以从任务抽屉点 **代码执行**，自动带入 mission/task 和任务描述。
2. 添加一个本机 Git 仓库的**绝对路径**。只接受真实 Git 仓库，不会改动当前工作区。
3. 选择执行方式：
   - **内置模型（无需安装 CLI）**：使用本机已配置的模型服务（默认 NVIDIA NIM），
     由 `native_coder.py` 通过 list/read/search/write/run_tests/finish 工具循环
     真实读写 worktree 文件；没有 API Key 时才需要改用自定义 CLI。
   - **自定义 Agent CLI**：填命令，任务描述通过 `$AGENT_OFFICE_PROMPT` 注入，例如：

     ```bash
     claude -p "$AGENT_OFFICE_PROMPT"
     # 或
     codex exec "$AGENT_OFFICE_PROMPT"
     ```

4. 可选填测试命令（runner 只接受 unittest / pytest / Node test / npm test /
   make test 等允许列表）和基线 ref（默认仓库当前分支）。内置模型模式会在
   `run_tests` 工具中复用同一个测试命令。
5. 选择提交策略：
   - **审核后提交**：Agent 和测试结束后停在待审核，人工看 diff 后点提交。
   - **门禁通过后自动提交**：四道门禁通过且无需人工复核时，bridge 自动提交
     worktree 分支；不会自动 push。
6. 在 diff 的任意新增/删除/上下文行上点击，可以写一条行级评论；评论按
   `file:line` 和新/旧侧保存。点「带反馈继续」时，评论会与反馈一起进入新
   run 的 prompt。
7. 提交后可以 **推送分支**；安装并登录 GitHub CLI (`gh auth login`) 后可以
   **创建 PR**。没有 `gh` 时，按钮会明确报错，不会假装成功。

## 它实际做什么

- **独立 worktree**：每个 run 从固定 base commit 创建分支 `ao/cr-*`，源仓库
  当前 checkout 不变；失败或实验不会污染主工作区。
- **两种真实执行方式**：内置模型用本机 provider API 直接生成/修改文件；
  自定义 CLI 运行 Claude Code/Codex 等已安装的 Agent。两者都由 `runner.py`
  采集 diff、测试输出、退出码和 receipt，Agent 自报不作为通过依据。
- **四道门禁**：退出码、非空 diff、测试真实通过、文件范围/测试钉扎；需要
  人工时停在 `waiting_approval`。
- **提交流程**：审核通过后由 bridge 在 worktree 中 `git add -A` + `git commit`，
  记录 `mergeCommit`；不会把 commit 塞进用户当前分支。
- **推送**：`git push -u <remote> <branch>`，只推送 `ao/cr-*` 分支。
- **PR**：`gh pr create --head <branch>`；只在用户点击时执行。
- **状态可观测**：面板显示队列/执行/待审核/失败/已提交，diff 文件统计、
  测试输出、Agent 终端输出、**运行中实时日志**、失败原因和 review reason。
- **任务闭环**：从任务抽屉启动的 run 会写回任务：开始时任务进入进行中，提交/推送后自动生成结构化汇报并把任务置为待验收；最终仍由 Boss Inbox/任务抽屉验收。
- **Checkpoint / Continue**：待审核或失败的 run 可生成隐藏 checkpoint（`refs/agent-office/checkpoints/<run>`），在审阅框里写反馈后从该状态继续；新 run 只显示 checkpoint 之后的增量 diff，不会把上一轮改动重复算进去。
- **Inline diff 评论**：点击 diff 行即可锚定到 `file:line` 和 new/old 侧写评论，评论显示在对应行下方并可删除；继续时自动拼入子 run prompt。评论保存在本机 run 元数据里，不会写进仓库。

## 同类工具扫描（2026-12-08）

| 工具 | 值得借鉴的能力 | Agent Office 当前状态 |
| --- | --- | --- |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | kanban issue、每 workspace branch/terminal/dev server、inline diff 评论、内置 app preview、PR/merge | 已有任务板、worktree、diff、行内评论、PR；**缺**内嵌终端、dev server、app preview |
| [Claude Squad](https://github.com/smtg-ai/claude-squad) | tmux 会话、auto-accept、独立 git workspace、review/checkout/push | worktree/审核/推送已有；**缺** PTY/tmux 交互会话 |
| [OpenHands Agent Canvas](https://github.com/OpenHands/OpenHands) | 本地/远程/云 backend、automations、多 Agent、任意 LLM | 本地模型/CLI 与 MCP 已有；**缺**远程/云 backend、可视化 automation builder |
| [goose](https://github.com/block/goose) | MCP 工具、85+ provider、ACP、可扩展 runtime | providers/MCP/工具循环已有；**缺** ACP 接入与完整工具生态 |
| [Cline](https://github.com/cline/cline) | 项目级编辑、实时命令输出、checkpoint/undo、diff review、定时 routines | diff/命令输出/测试/checkpoint continue 已有；**缺** 逐工具 rewind 与可视化 routine |
| [T3 Code](https://github.com/pingdotgg/t3code) | 每 thread worktree、diff/PR、权限模式、桌面/Web/手机、workflow | worktree/diff/commit/push/PR、内置模型已有；**缺**远程/手机、workflow DSL、PTY 终端/浏览器预览 |

取舍：不直接嵌这些运行时（它们需要 Node/Rust/Docker 或云端服务），而是把最能提升「真实交付」的原语做成本地零依赖版本；没有做的能力在 UI 里不放空按钮。

## 与 T3 Code 的差异（已补齐 / 仍未补齐）

| T3 Code 能力 | Agent Office 1.31 | 说明 |
| --- | --- | --- |
| 每个 thread 独立 worktree | ✅ 已补齐 | 每次 Code Workspace run 独立 worktree + 分支 |
| diff 审阅 | ✅ 已补齐 | 文件统计、增删行、统一 diff 视图 |
| 一键 commit / push / PR | ✅ 部分补齐 | commit + push 为真实操作；PR 依赖本机 `gh` 登录 |
| Supervised / Auto 权限 | ✅ 部分补齐 | 审核后提交 / 门禁通过后自动提交；尚未映射每种 Agent 的原生权限协议 |
| 多 Agent / 多 provider | ✅ 已有 | 任务/外部 Agent/本机模型已存在；Code run 用可配置命令驱动 CLI |
| MCP 给外部 Agent 使用 | ✅ 已有 | `/mcp` 工具可领取任务、发消息、读会话 |
| 手机 / 远程控制 | ⚠️ 部分 | bridge 支持非 loopback 绑定 + token；没有 T3 Connect 中继、手机 App 或配对 UI |
| 多仓库项目、终端、浏览器预览 | ❌ 未补齐 | 没有内嵌终端/浏览器和多 repo 切换；runner 会采集并展示一次性 Agent 输出 |
| 定时 workflow DSL | ❌ 未补齐 | 有一人公司/任务调度，但没有 T3 workflow 脚本运行时 |
| GitHub/GitLab/Bitbucket 等账号集成 | ❌ 未补齐 | push 走本机 Git 凭据；PR 只支持 `gh` |

## 边界与安全

- 仓库路径、Agent 命令和测试命令都由**浏览器会话**提交；外部 Agent 不能通过
  raw REST 修改 Code Workspace 配置。
- Agent 命令是用户显式配置的本地 shell 命令，拥有该用户权限；Code Workspace
  不是 OS 级恶意 Agent 沙箱。runner 的 git shim 会拦截配合型 Agent 的
  `push` / `reset --hard` / `update-ref` 并留痕。
- 内置模型的写文件工具只接受 worktree 内相对路径，拒绝 `.git` 和路径逃逸；它只能执行用户配置的 allowlist 测试命令，不能任意 shell。
- 行内评论只接受相对仓库路径、有限行号和 2 KB 文本；评论保存在本机 run 元数据，不会写进仓库或作为 PR 评论自动发布。
- 测试命令受 runner allowlist 限制；0 个测试通过不算通过。
- 推送和 PR 永远需要单独点击，不会在 Agent 结束时自动执行。
- Code Workspace 元数据保存在 `~/.agent-office/code-workspaces.json`（0600）；
  worktree 在 `~/.agent-office/code/worktrees/`，可手动清理。
- 不自动 merge 用户当前分支；需要合并时，推送分支后在 GitHub/GitLab 走正常
  review/merge。

## API

浏览器会话 + `Origin: http://127.0.0.1:5173`：

```text
GET  /code/workspaces
POST /code/workspaces              { path, name? }
GET  /code/runs?workspaceId=...
POST /code/runs                    { workspaceId, prompt,
                                     executor: "native"|"cli", providerId?,
                                     agentCmd?, testCommand?, base?,
                                     permission: "review"|"auto" }
GET  /code/runs/<id>
POST /code/runs/<id>/commit
POST /code/runs/<id>/push          { remote? }
POST /code/runs/<id>/pr            { title?, body?, base?, draft? }
POST /code/runs/<id>/comments      { file, line, side?, body }
DELETE /code/runs/<id>/comments/<commentId>
POST /code/runs/<id>/continue      { feedback?, prompt?, agentCmd?, ... }
POST /code/runs/<id>/stop
```

## 测试

- `tests/test_bridge.py` 覆盖：worktree 隔离、diff/Agent 输出采集、运行中实时日志、
  行内评论创建/路径拒绝/继续带入/删除、checkpoint/继续、长 prompt 中保留审阅反馈、
  Agent 自行 commit 后继续、auto 策略继承、审核提交、自动提交、推送到本地 bare
  remote；`tests/test_native_coder.py` 覆盖内置模型写文件与路径逃逸。
- `dev-code.html` 用 mock API 验证面板的仓库列表、启动表单、run 详情、diff、
  测试输出、审核按钮、返回和关闭。
- 全量检查仍使用 `scripts/deep-check.sh`；它会使用临时 state，不读写真实
  `~/.agent-office`。
