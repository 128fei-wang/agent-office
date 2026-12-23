# T99-1 · AI 同事后端核心（bots.py：模板 / 存储 / 记忆 / 自动化绑定 / 运行聚合 + 路由）
## 目标
新增 `bots.py`（~450 行）：8 个内置模板、`<state>/bots.json` + `<state>/bots/<id>/SOUL.md`、`MEMORY.md` 文件即真相存储、CRUD/停用启用/删除（confirm）/记忆写入/绑定解绑自动化/最近运行聚合；在 `extension_runtime.py` 接入 `/extensions/workbench/bots*` 路由并用 `bridge.py` 单行传入 `AUTOMATIONS`。不改 `automations.py`。
## 现有基础（先读）
- `automations.py`：`AutomationStore.get_automation(id)` → `{"automation": {...}}` 或抛 `AutomationError(code="not_found", status=404)`；`list_runs(automation_id="", limit=50)` → `{"runs": [{id, automationId, automationName, trigger, status, actionType, result, error, createdAt, finishedAt}], "total"}`。
- `extension_runtime.py`：`ExtensionRuntime.__init__(...)`、`handle()` 的 except 链（参考 `rework.ReworkError` 处理）、`_dispatch()` → `_dispatch_workbench(method, parts, qs, body)`（`parts = ["extensions","workbench",...]`；`handles()` 已覆盖 `/extensions/workbench/` 前缀）。
- `bridge.py` 第 ~484 行 `EXT_RUNTIME = extension_runtime.ExtensionRuntime(... provider_ids_fn=lambda: _configured_providers())`；`AUTOMATIONS` 在其上方已定义。**该行只能原地追加 `, automations=AUTOMATIONS`，不得换行/增行**。
- `rework.py` / `external_agents.py`：0600 原子写（mkstemp + fchmod + fsync + os.replace）、RLock、损坏备份 `*.corrupt-<ts>`、`Error(message, code, status)` 写法。
- `tests/test_extension_runtime.py`：`FakeHandler`（`.browser=True`、`.send_json(payload, status)` 记录 `.response = (payload, status)`）与直接构造 `ExtensionRuntime(state, store, runtime=mcp_runtime.McpRuntime(state), ...)` 的路由测试写法。
## 文件白名单
- 新建 `bots.py`
- 新建 `tests/test_bots.py`
- 修改 `extension_runtime.py`（仅 bots 分支/构造参数/异常捕获/import）
- 修改 `bridge.py`（仅 EXT_RUNTIME 那一行末尾追加 `, automations=AUTOMATIONS`，总行数保持 21564）
- 禁止改 `automations.py` 或其它文件 / commit / push / 删除文件 / 测试指向真实 `~/.agent-office`
## 接口契约
### 常量与错误
- `BotError(RuntimeError)`：`__init__(message, code="bad_request", status=400)`。
- `BOT_TEMPLATES`（顺序固定）：`fix-ci 修 CI`、`release 发布`、`watch 巡检`、`research 调研`、`daily-brief 每日简报`、`review 审阅`、`tests 补测试`、`docs 文档`；每条 `{id, name, description, purpose, soul}`，description 一句话，purpose 1..500 字中文，soul 为多行中文 Markdown 草稿（`# SOUL` + 职责/原则/边界，≥40 字）。模板不创建工作流/自动化。
- `AGENT_KINDS = ("claude","codex","gemini")`、`PERMISSION_MODES = ("supervised","auto-edits","auto")`、`MAX_BOTS=100`、`MAX_NAME=40`、`MAX_PURPOSE=500`、`MAX_AVATAR=8`、`MAX_MODEL=60`、`MAX_WORKSPACE=120`、`MAX_SOUL=20000`、`MAX_MEMORY=20000`；`BOT_ID_RE = ^bot-[0-9a-f]{12}$`。
### `class BotStore(state_dir, automations=None, now=None)`
- 存储：`<state>/bots.json` `{"version":1,"bots":[record...]}`（0600 原子、RLock、损坏备份 `bots.json.corrupt-<ts>` 当空）；record 字段：`id,name,avatar,purpose,templateId,workspaceId,agentKind,model,permissionMode,automationIds,createdAt,updatedAt,disabledAt`（**不存 soul/memory**）。`<state>/bots/<id>/SOUL.md`、`MEMORY.md`（目录 0700、文件 0600 原子写；文件即真相：`_public` 每次读磁盘，缺失返回 ""）。`now` 可注入返回 ISO 字符串。
- `public bot`：record 全部字段 + `soul,memory`（磁盘内容）+ `soulFile: "bots/<id>/SOUL.md"`、`memoryFile: "bots/<id>/MEMORY.md"` + `enabled: not bool(disabledAt)`。数组（automationIds）与嵌套对象深拷贝。
- `templates()` → 深拷贝列表。
- `list_bots()` → `{"bots":[...], "templates":[...], "count": n}`，bots 按 createdAt 倒序。
- `get_bot(bot_id)` → `{"bot": public}`；非法 id 或不存在 → 404 `not_found`。
- `create_bot(body)` → `{"bot": public}`；id=`bot-`+12hex；校验：
  - `name` str strip 必填 1..40 → 否则 400 `bad_name`（中文消息）；`purpose` 必填 1..500 → 400 `bad_purpose`；`avatar` 可选 strip ≤8 → 400 `bad_avatar`；
  - `templateId` 可选；非空必须是模板 id → 400 `bad_template`；空串允许（自定义）；
  - `agentKind` 缺省 `"claude"`，必须在 AGENT_KINDS → 400 `bad_agent`；`permissionMode` 缺省 `"auto-edits"`，必须在 PERMISSION_MODES → 400 `bad_permission_mode`；
  - `model` 可选 ≤60 → 400 `bad_model`；`workspaceId` 可选 ≤120 → 400 `bad_workspace`；
  - `soul` 可选 str ≤20000 → 400 `soul_too_large`；未提供则用模板 soul（无模板则 ""）。创建时写 SOUL.md 与空 MEMORY.md；
  - 数量 ≥ MAX_BOTS → 400 `too_many_bots`。
- `update_bot(bot_id, body)` → `{"bot": public}`；支持 `name,avatar,purpose,workspaceId,agentKind,model,permissionMode,soul`（`templateId` 不可改、`automationIds` 不可经此改）；提供字段按上面规则校验；写 `soul` 时原子写 SOUL.md；`updatedAt=now`。
- `disable_bot(bot_id)`：`disabledAt=now`（已停用幂等不变），返回 `{"bot"}`；`enable_bot(bot_id)`：`disabledAt=""`，返回 `{"bot"}`。
- `delete_bot(bot_id, body)`：`body.get("confirm") is True` 否则 400 `confirm_required`；从 bots.json 移除并 `shutil.rmtree(<state>/bots/<id>, ignore_errors=True)`（仅当 id 匹配 BOT_ID_RE）；**绝不触碰 automations 存储**；返回 `{"ok": True, "deleted": bot_id}`。
- `write_memory(bot_id, body)`：`mode` ∈ `append|overwrite` 否则 400 `bad_memory_mode`；`content` 非 str 转 ""；overwrite → content；append → 旧内容非空且 content 非空时 `old + "\n" + content`，否则 `old + content`；结果长度 > 20000 → 400 `memory_too_large`（不写盘）；原子写 MEMORY.md；返回 `{"bot"}`。
- `bind_automation(bot_id, body)`：`automationId` 非空否则 400 `bad_automation`；`self.automations is None` → 503 `automations_unavailable`；调 `get_automation(aid)`，任何异常或不存在 → 404 `automation_not_found`；已存在则不重复；保存返回 `{"bot"}`。`unbind_automation(bot_id, body)`：不依赖 automations 存储；移除（幂等）；返回 `{"bot"}`。
- `list_runs(bot_id, limit=20)`：bot 不存在 404；`self.automations is None` → 503 `automations_unavailable`；遍历 `bot.automationIds` 调 `self.automations.list_runs(automation_id=aid, limit=limit)`（单条异常跳过），合并按 `createdAt` 倒序去重取前 `max(1,min(20,limit))`；返回 `{"runs":[...], "count": n}`。
### ExtensionRuntime（改 `extension_runtime.py` + `bridge.py` 单行）
- `import bots as _bots`；`__init__` 末尾追加参数 `automations=None`，保存 `self.automations = automations`；初始化 `self.bots = None; try: self.bots = _bots.BotStore(state_dir, automations=automations) except Exception: print(... stderr)`。
- `handle()` 的 except 链增加 `except _bots.BotError as exc: payload = {"error": str(exc), "code": exc.code}; status = int(getattr(exc, "status", 400) or 400)`。
- `_dispatch_workbench` 开头：`if len(parts) >= 3 and parts[2] == "bots": return self._dispatch_bots(method, parts, qs, body)`；新增 `_dispatch_bots`（store 为 None → 503 `bots_unavailable` "AI 同事服务暂不可用"）：
  - `rest = parts[3:]`；GET `[]` → `{"ok":True, **list_bots()}` 200；POST `[]` → `{"ok":True, **create_bot(body)}` 201；GET `[id]` → `{"ok":True, **get_bot(id)}` 200；
  - POST `[id, action]`：`update` → `update_bot`；`disable`/`enable` → 对应；`delete` → `{"ok":True, **delete_bot(id, body)}`；`memory` → `write_memory`；`bind-automation`/`unbind-automation` → 对应；结果 `{"ok":True, **result}` 200；
  - GET `[id, "runs"]` → `{"ok":True, **list_runs(id, limit)}` 200（`limit` 取 `_qs_first(qs,"limit")`，非法/空用 20）；
  - 方法不匹配 → `_method_not_allowed()`；其它 → 404 `not_found`。
- 路由必须对未认证/非法路径安全：id 非法（如 `../x`、超长）按 404 处理，不拼路径。
## 验收命令
- `python3 -m unittest tests.test_bots`
- `python3 -m unittest tests.test_extension_runtime`
- `bash scripts/check.sh`（含 bridge.py 行数预算）
## 测试要求（tests/test_bots.py，临时 state；fake automations 实现 `get_automation`/`list_runs`）
1. 模板 8 个、id 顺序、字段非空。
2. create 默认值与校验（name/purpose/avatar/template/agent/permission/model 各错误码）；模板带出 soul 文件 0600；自定义 soul；bots.json 0600 且不含 soul/memory。
3. 文件即真相：改磁盘 SOUL.md/MEMORY.md 后 get_bot 反映。
4. update 各字段 + soul 写盘 + updatedAt 变化 + 404；disable/enable 幂等。
5. memory append/overwrite/超限不写盘/非法 mode/0600。
6. bind 去重、不存在 automation 404、automations=None 503、unbind 幂等。
7. runs 聚合两 automation 倒序取前 ≤20、未绑定空、未知 bot 404、503。
8. delete 无 confirm 400、confirm 删除记录与目录、fake automations 未被调用删除、再 get 404。
9. 损坏 bots.json 备份当空；新实例重载。
10. 路由：用 `ExtensionRuntime(state, store, runtime=..., automations=fake)` + FakeHandler 走 `handle` 或 `_dispatch`，覆盖 GET/POST 创建/get/update/disable/enable/memory/bind/runs/delete 及 405/404。
## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
