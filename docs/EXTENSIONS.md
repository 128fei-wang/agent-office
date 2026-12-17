# 扩展目录与 MCP 注册表（S6-3）+ 本机 Agent 能力目录（S6-5）

`extensions.py` 提供本机扩展清单（只读）和 MCP 服务器配置注册表；`local_agents.catalog()` 提供本机 Agent 能力目录。均为 Python 3.9 标准库实现。

## 扩展目录 API（浏览器会话鉴权）

```text
GET  /extensions/catalog?workspaceId=        # 内置 skills + 已安装 skills/plugins + 生效 MCP servers
GET  /extensions/skills/<id>                 # 内置版本化 skill 正文
POST /extensions/skills/<id>/install         # 把内置 skill 写入 state/skills/<id>/SKILL.md
GET  /extensions/mcp-servers?workspaceId=    # 生效列表（global + workspace 覆盖解析）
POST /extensions/mcp-servers                 # 创建
GET  /extensions/mcp-servers/<id>
PATCH /extensions/mcp-servers/<id>
DELETE /extensions/mcp-servers/<id>
```

### 内置 Skills

内置三份带版本的指南（`BUILTIN_SKILLS`）：`agent-office-orchestration`、`agent-office-workbench`、`agent-office-data-safety`。`install` 显式把正文原子写入 `$BRIDGE_STATE_DIR/skills/<id>/SKILL.md`（目录 `0700`、文件 `0600`），不会写入全局 `~/.claude/skills`。

### 已安装 Skills / Plugins（只读元数据）

- Skills：读取 `~/.claude/skills/*/SKILL.md` 与指定工作区 `<workspace>/.claude/skills/*/SKILL.md` 的 `name`/`description` 元数据；跳过符号链接，不返回内容或绝对家目录路径。
- Plugins：读取 `~/.claude/plugins/installed_plugins.json` 的插件名/版本/marketplace/enabled 有界清单；文件损坏时返回空列表。
- 当前只读；不提供安装/卸载 marketplace 插件（本地清单与权限边界）。

### MCP 服务器注册表

- 存储：`$BRIDGE_STATE_DIR/mcp-servers.json`（原子写、权限 `0600`、线程锁、损坏备份重置），最多 100 个。
- 每条记录：`id`、`name`、`description`、`scope: global|workspace`、`workspaceId`（workspace 必填）、`transport: http|stdio`、`enabled`、HTTP 的 `url` 或 stdio 的 `command`/`args`，以及 `headers`/`env`。
- **覆盖/继承**：查询时把 global 记录与指定 `workspaceId` 的记录合并；同名 workspace 记录覆盖 global 记录（含 `enabled`），其余 workspace 记录追加。`effective` 标记来自 workspace 的记录。
- **密钥处理**：HTTP headers 与 stdio env 值只保存在 `0600` 状态文件中；所有 API 响应把值替换为 `***`（只暴露 key 名与 `hasSecrets`）。PATCH 时传 `***` 表示保留原值；创建时不能使用 `***` 占位。
- 校验：名称唯一（同 scope/workspace）、URL 仅 http(s) 且拒绝 userinfo/空白、stdio command 非空且不含 NUL/换行、args/headers/env 数量与长度上限。
- 注册表本身不启动 MCP server 进程；供运行配置与后续客户端接线使用。

## 本机 Agent 能力目录（S6-5）

```text
GET /system/agent-catalog?refresh=1   # 浏览器会话鉴权，只读
```

在现有 `local_agents` 探测基础上返回每种已知 Agent 的：

- 安装状态、版本、路径、可执行性与失败原因（缺 Node/未安装等）；
- `capabilities`：模型开关/flag、effort 取值、权限模式列表；
- `adapter`：是否结构化流式适配（Claude `stream-json`、Codex `jsonl` > resume 支持）以及始终可用的 `terminalFallback`；Gemini/OpenCode/Aider/Goose/Cursor Agent 为终端回退；
- `knownCount` / `availableCount` / `generatedAt`。

## 安全边界与已知限制

- 本模块不执行任何外部命令或网络请求；不返回 key 值/绝对家目录路径。
- S6-4（内嵌浏览器 / Design Mode / Snapshots / 桌面自动化）未包含在本模块；插件市场安装、MCP 进程生命周期管理与多账户 vault 仍为后续工作。
- 工作台前端已提供「生态中心」面板（Header 更多操作 → 生态中心…，见 `docs/ECOSYSTEM.md`），覆盖 Automations、内置 Skills 安装、MCP 注册表与 Agent 能力目录。

## 测试

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_s6_extensions -v
```
