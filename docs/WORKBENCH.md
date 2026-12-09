# Workbench：Orca 式 Agent 工作区（1.55）

1.44 只把聊天窗口做成了 Orca 的视觉风格；1.47 补上“会话 = worktree run”的工作模式；1.48 把 Terminal 变成真实 PTY；1.49 加了多终端和可拖拽分屏。1.50 按 Orca 的实际界面**重建工作台**：浅色三栏、项目/会话侧栏、会话页签、Chat + 右侧视图、worktree 文件树，而不是在旧深色页面上继续改。1.51 修正首次打开空白的落差：没有真实会话时自动展示带标识的演示会话。1.52 把输入框精修成 Orca 的两行结构。1.53 把**群聊消息与工作台合并**：侧栏同时列出群聊/私聊和代码会话，页签可混合两种会话，任务群聊与对应 run 可以互相跳转。1.54 把群聊的**附件、引用、审批、置顶/静音和消息搜索**搬进同一个 Workbench，群聊不再只是“能读能发文字”。1.55 把**群管理**也收进来：群设置抽屉、建群、增删成员、删除群、跨群消息搜索、拖放/粘贴上传和表情；「沟通」不再是完成日常群聊的必经入口。

## 参考 Orca 的界面模型

Orca（[stablyai/orca](https://github.com/stablyai/orca)，MIT）是一个 **Agent IDE**：

- 左侧是项目、会话、搜索。
- 顶部是打开的会话页签。
- 中间是 Agent Chat 与终端的分屏；Chat 是完整的多轮对话，不是一条日志。
- 右侧是当前 worktree 的文件树。
- 聊天、终端、diff、文件都围绕同一个会话。

1.50 按这个布局和操作习惯重建了 Agent Office Workbench。

## 界面

入口：`workbench.html`。Quick Start 的「改代码」完成后直接进入对应 run；办公室顶栏也有「工作台」。

### 三栏布局

- **左栏**：搜索（项目、会话标题和跨群消息）、项目（workspace + 代码会话）、群聊（真实 conversations，置顶/未读/最近排序，`＋` 新建群聊）。办公室左侧「群消息」主入口现在也直接进入这里；「沟通」保留新建私聊、任务快捷动作、会话文件/详情面板等更重的操作。
- **群聊视图**：点击群聊打开 `conv:` 页签，聊天区显示老板/Agent/系统消息（Markdown、头像、角色、时间、附件），右侧是群成员、置顶/静音/搜索/关联会话操作；composer 发送到该群聊，Agent 回复通过轮询进入。
- **顶栏**：混合页签（`run:` 代码会话 / `conv:` 群聊）、新会话、运行状态、停止/提交、任务群聊 `#`、消息搜索 ⌕、群设置 ⋯、分屏、文件、主题。
- **中间**：
  - **Chat**：用户消息使用 Orca 的 `›` 行内样式；Assistant 正文渲染安全 Markdown（标题、粗体、列表、代码、引用），每轮带 `Worked for … · HH:MM`，有摘要时显示 Recap；底部是 composer。
  - **右侧视图**：默认 Terminal，可切 Changes / Tests；Chat 与右侧视图之间有 6px 可拖拽分隔条（方向键可调，双击恢复 50%）。
- **右栏**：当前 run 的 worktree 文件树；目录懒加载、显示 Git 状态、文件点击预览、可刷新/过滤/收起。
- **主题**：默认浅色（与 Orca 截图一致），右上角 ◐ 切深色，选择保存在本机。
- **移动端**：单栏 + Chat/Terminal/Changes/Tests 切换，侧栏和文件树变成抽屉。

### Chat 是完整对话

- `continue` 创建的子 run 带 `parentRunId` 和 `feedback`；Workbench 沿父链把每轮用户消息、Agent 输出、工作行和 Recap 串起来。
- 不再是“只显示最后一段 logTail”，也不再只是一个 run 的一张卡片。
- Markdown 渲染先转义再解析，不允许原始 HTML；链接只接受 http(s)。

### 群聊高级操作（1.54）

- **附件**：composer 的「＋ 附件」最多 6 个文件、单个 25 MB；以 `POST /files` 上传并带上 `X-Mission-Id` / `X-Conversation-Id`，发送时传 `attachmentIds`。消息里图片显示缩略图，文档显示文件名/大小和下载链接；上传中显示进度占位，可逐个移除。
- **引用**：消息悬停出现复制/引用按钮；引用在 composer 上方显示预览，发送时写入 `meta.quote`，消息内显示被引用的发送者和文本。Esc 取消引用。
- **审批**：`type=approval` 的消息渲染成审批卡，读取 `/approvals` 显示 pending/已批准/已驳回；pending 时可直接「批准 / 驳回」，决策类审批直接选选项（发送 `optionId`），统一调用 `POST /approvals/<id>/resolve`，右侧摘要同步待审批数量。
- **置顶 / 静音**：右侧信息栏通过 `PATCH /conversations/<id>` 切换 `pinned` / `muted`；置顶会话排在最前，侧栏显示 ⇧ / ◌ 标记，静音会淡化未读角标。
- **消息搜索**：顶栏 ⌕ 打开搜索条，匹配当前已加载的最近 80 条消息；命中高亮、其余变淡、显示命中数并滚到第一条，Esc 关闭。
- 发送按钮在只有附件、没有文字时也可用；上传期间禁用；发送成功后清空引用和附件。

### 群管理（1.55）

- **群设置抽屉**：顶栏 `⋯` 打开，包含群名称、置顶/静音、成员列表、搜索消息、新建群聊和删除。窄屏/手机上同样可用；任务群成员只读，私聊成员固定。
- **建群**：侧栏群聊标题的 `＋` 或抽屉里的「新建群聊」打开建群弹窗；填名称、勾选 Agent，调用 `POST /conversations`，成功后直接打开新页签。
- **成员管理**：非任务群可通过复选框增删成员，保存时发送完整 `memberIds`，走 `PATCH /conversations/<id>`；bridge 用当前 Agent 目录解析，并保留已不在目录中的历史成员，避免导入群丢人。
- **删除群**：非任务群可删；第一次点击变成「再次点击确认删除」，4 秒内再点才真正调用 `DELETE /conversations/<id>`。任务群随任务删除，接口会拒绝单独删除。
- **跨群消息搜索**：侧栏搜索输入 2 个字符后调用 `GET /conversations/search?q=…&limit=…`，返回所有可读会话的最新匹配及发送者/摘要；点击结果打开该会话并滚动到目标消息（会临时渲染目标附近的消息窗口，关闭搜索回到最新）。
- **拖放 / 粘贴 / 表情**：文件拖到聊天区或粘贴进 composer 都进入同一套 6 个文件 / 25 MB 上传流程；`☺` 提供常用表情，插入到光标位置。

### 会话页签

- 打开的 run 进入顶栏页签，最多 8 个；状态点区分 running / review / done / failed。
- 页签关闭后切到下一个；列表保存在 `localStorage`，刷新后恢复。
- 从侧栏点击会话会打开/切换到对应页签。

### 文件树

- `GET /code/runs/<id>/files?path=…`：目录优先，返回名称、类型、大小、隐藏标记和 `git status`。
- `GET /code/runs/<id>/file?path=…`：返回文本内容；二进制、超大文件明确提示或截断。
- 只接受浏览器会话；路径 `resolve()` 后必须仍在 run 的 worktree 内，越界直接 403；`.git` 不显示。

## 真实动作

- **新会话**：选项目文件夹（macOS 原生选择器 / 最近项目）、本机 Claude Code / Codex 或模型、写目标；bridge 创建 workspace + 独立 worktree + run。
- **继续**：在 Chat 里发反馈，调用 `/code/runs/<id>/continue`，从检查点新建子 run，并切换到子会话；对话链保留上一轮。
- **停止**：`/code/runs/<id>/stop`。
- **提交**：`waiting_approval` 时 `/code/runs/<id>/commit`，仍走原有 bridge 复核。
- **终端**：每个 run 最多 4 个 PTY 页签，新增/切换/关闭/回放；真实 shell 在该 run 的 worktree 内。

## 与 Orca 的差距（明确不做假）

- **没有克隆 macOS 原生窗口 chrome 和完整代码编辑器**：文件树只做文本预览，不能编辑。
- **每个 run 最多 4 个终端**；分屏只有两个 pane（Chat + 一个视图），没有任意 pane 树或每个 pane 独立页签。
- **PTY 不跨 bridge 重启**：会话随 bridge 进程结束；没有远程/手机 runtime。
- **Chat 不是 token 级流式**：轮询 run 状态与日志；continue 会新建子 run，不是原地 steer。
- **消息编辑/删除和表情回应（reaction）未做**：改写或删除消息会改变 Agent 共享上下文，需要 revision / tombstone 语义，不能只加一个删除按钮；当前仍保留复制、引用和新增消息。
- **建私聊、群头像/公告、成员角色权限**尚未进入 Workbench；任务群成员按任务分配而不是手动维护。

这些是下一阶段的优先级，不在本版伪装成已实现。

## 验收

- `dev-workbench.html`：116 项检查，覆盖三栏布局、混合页签、群聊打开/成员/发送/回复/跳转 run、Markdown 对话、Recap、引用渲染与发送 payload、附件上传/发送/渲染、审批卡与批准、置顶/静音 PATCH、群设置抽屉、成员保存、建群/删群、跨群搜索与跳转、表情、拖放上传、当前会话搜索、终端多页签、Changes/Tests、文件树/预览、分屏拖动/重置、主题、新建会话、移动端、演示模式与 Orca 两行输入框。
- 真实端到端：临时 bridge + 真实 worktree，加载 run、终端执行命令、展开目录、预览文件、拖分隔条、切深色主题；15/15。

## 验证命令

```bash
python3 -m unittest discover -s tests
python3 scripts/browser_suite.py --base-url http://127.0.0.1:5174 \
  --chrome /Applications/Chromium.app/Contents/MacOS/Chromium
```
