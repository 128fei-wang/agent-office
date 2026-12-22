# T96-1 · 主会话行内批注后端（session_annotations.py + agent_chat.py 路由）

## 目标
用户在主会话改动 diff 上按行写批注（open），可删除 / 标记已解决，可一键把全部 open 批注拼成一条消息发回主 Agent（queue 模式）并标为 sent。只新增模块与 5 条会话子路由，不改现有消息/审批/文件逻辑。

## 现有基础（先读）
- `agent_chat.py`：`_session_dir(session_id)`、`_read_session(session_id)`（不存在抛 `AgentChatError(..., "not_found", 404)`）、`_sessions_root()`、`_send_message(session_id, body)`（`body={"text","mode":"queue","requestId"}`；owner 不可用抛 `OwnerUnavailable`；不拦截已归档）、`_dispatch` 中 GET/POST 分支与末尾 `AgentChatError` 处理、`REQUEST_ID_RE`。
- `agent_permissions.py` / `needs_you.py`：0600 原子写、RLock、损坏文件备份的现有写法。
- `tests/test_agent_chat.py`：临时 `BRIDGE_STATE_DIR` 测试写法。

## 文件白名单
- 新建 `session_annotations.py`（~260 行）
- 新建 `tests/test_session_annotations.py`
- 改 `agent_chat.py`（只加 import、5 条 annotations 路由分支及必要小 helper；不重构其它逻辑）

## 接口契约
### 1) 存储 `<state>/agent-sessions/<sessionId>/annotations.json`
- JSON `{"version": 1, "annotations": [...]}`；权限 0600；临时文件 + `os.replace` 原子替换；模块级 `RLock`；损坏 JSON 备份为 `annotations.json.corrupt-<ts>` 并当空处理（不抛 500）。
- annotation：`{id, file, line, lineEnd, lineContent, body, status, createdAt, sentAt, requestId}`
  - `id = "ann-" + 12 位 hex`；`file` 工作区内相对路径（≤500 字符，禁止绝对路径、`..` 段、以 `/` 开头）；`line` int ≥1；`lineEnd` int ≥ line（缺省 = line）；`lineContent` ≤500；`body` 去首尾空白后 1..2000；`status ∈ open|sent|resolved`；`createdAt/sentAt` ISO UTC（sentAt 默认 ""）；`requestId` 默认 ""。
  - 每个会话最多 100 条（含所有状态），超限 409 `annotation_limit`。
- 异常类 `AnnotationError(message, code="bad_request", status=400)`。
- 模块函数（第一参数 `session_dir: Path`，纯文件读写）：
  - `list_annotations(session_dir)` → `{"ok": True, "annotations": [...], "counts": {"total": n, "open": n, "sent": n, "resolved": n}}`（createdAt 倒序）
  - `add_annotation(session_dir, body)` → annotation；错误码：400 `invalid_file` / `invalid_line` / `empty_body` / `body_too_long`，409 `annotation_limit`
  - `resolve_annotation(session_dir, annotation_id)` → annotation（status→resolved；找不到 404 `not_found`）
  - `delete_annotation(session_dir, annotation_id)` → `{"ok": True, "deleted": id}`（找不到 404）
  - `send_annotations(session_dir, session_id, send_fn=None, now=None)` → `{"ok": True, "sentAt", "requestId", "annotations": [...已标 sent], "counts"}`：
    - 取全部 `status == "open"` 的批注；无 → 抛 400 `no_open_annotations`。
    - 文本（按 file 再 line 排序，段间空一行）：
      ```
      请根据以下行内批注修改（共 N 条）：

      1. <file>:<line>[-<lineEnd>]
         行内容：<lineContent 或 "（未提供）">
         批注：<body>

      汇总：涉及 K 个文件、N 条批注。处理后请运行相关检查并汇报。
      ```
    - `requestId = "annot-" + 12 位 hex`；调用 `send_fn(text, "queue", request_id)`；`send_fn is None` 时抛 RuntimeError（防误用）。
    - 发送成功后本次批注 `status→sent`、`sentAt`、`requestId` 并保存；发送失败不改状态。

### 2) `agent_chat.py` 路由（已有 GET/POST 分支内加判断；先 `_read_session` 校验会话）
- GET `/agent-sessions/<id>/annotations` → `list_annotations(_session_dir(id))`
- POST `/agent-sessions/<id>/annotations` → `add_annotation` → 201
- POST `/agent-sessions/<id>/annotations/<aid>/resolve` → `resolve_annotation`
- POST `/agent-sessions/<id>/annotations/<aid>/delete` → `delete_annotation`
- POST `/agent-sessions/<id>/annotations/send`：`record.archivedAt` 非空 → 409 `session_archived`；`_owner_meta(session_dir)` 为空 → 409 `session_not_running`；否则 `send_annotations(..., send_fn=lambda text, mode, rid: _send_message(id, {"text": text, "mode": mode, "requestId": rid}))` → 200
- `AnnotationError` → `AgentChatError`（保留 code/status，中文消息）；其它路由与 `bridge.py` 0 行变化。

## 验收命令
- `python3 -m unittest tests.test_session_annotations`
- `python3 -m unittest tests.test_agent_chat`
- `bash scripts/check.sh`

## 测试要求（tests/test_session_annotations.py）
1. 新增 / 列表 / counts / 倒序 / lineEnd 缺省；id 为 `ann-12hex`。
2. 校验：非法 file（绝对路径、`../x`、空）、line<1、lineEnd<line、空 body、body>2000、第 101 条 → 对应错误码；100 条可写。
3. 文件 0600；损坏 JSON 自动备份并恢复为空（不抛）。
4. resolve / delete 正常与 404。
5. `send_annotations`：无 open → 400 `no_open_annotations`；3 条（含 sent/resolved 各 1）→ `send_fn` 文本含 2 条、排序、`file:line`、行内容、批注与汇总；成功后 sent + requestId + sentAt；`send_fn` 抛错时状态不变。
6. agent_chat 集成（临时 state）：路由至少覆盖列表/新增/发送（fake owner 或 fake `_send_message`）与未知会话 404。

## 交付格式
变更文件清单 / 验收命令与输出 / 未完成与风险 / 需主线程接线事项。
