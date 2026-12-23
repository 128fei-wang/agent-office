#!/usr/bin/env python3
"""AI colleagues (bots): templates, storage, memory and automation bindings.

State lives in ``<state>/bots.json`` (0600, atomic replace, RLock; corrupt
files are quarantined as ``bots.json.corrupt-<ts>`` and treated as empty).
Each bot's ``SOUL.md`` and ``MEMORY.md`` live under ``<state>/bots/<id>/``
(directory 0700, files 0600 atomic write) and are the source of truth: every
public view re-reads them from disk, missing files read as "".

The record stored in ``bots.json`` never contains ``soul`` or ``memory``.
Standard library only; routes live in ``extension_runtime.py``.
"""
from __future__ import annotations

import copy
import datetime
import json
import os
import re
import secrets
import shutil
import tempfile
import threading
import time
from pathlib import Path

VERSION = 1
MAX_BOTS = 100
MAX_NAME = 40
MAX_PURPOSE = 500
MAX_AVATAR = 8
MAX_MODEL = 60
MAX_WORKSPACE = 120
MAX_SOUL = 20000
MAX_MEMORY = 20000
DEFAULT_RUN_LIMIT = 20
MAX_RUN_LIMIT = 20
AGENT_KINDS = ("claude", "codex", "gemini")
PERMISSION_MODES = ("supervised", "auto-edits", "auto")
MEMORY_MODES = ("append", "overwrite")
BOT_ID_RE = re.compile(r"^bot-[0-9a-f]{12}$")

BOT_TEMPLATES = [
    {
        "id": "fix-ci",
        "name": "修 CI",
        "description": "排查失败的持续集成任务并给出最小修复。",
        "purpose": "负责定位失败的 CI 流水线根因，提交最小且可验证的修复，让构建与测试重新通过。",
        "soul": (
            "# SOUL\n\n"
            "## 职责\n"
            "- 关注失败或卡住的 CI 流水线，尽快定位失败步骤与根因。\n"
            "- 用最小改动修复代码、配置或测试，并附上验证证据。\n\n"
            "## 原则\n"
            "- 先复现再动手，不凭猜测修改代码。\n"
            "- 修复范围保持聚焦，不顺带重构无关模块。\n\n"
            "## 边界\n"
            "- 不直接合并或发布，不改动生产配置与密钥。\n"
            "- 涉及权限或外部服务的问题先说明情况，再给出建议。\n"
        ),
    },
    {
        "id": "release",
        "name": "发布",
        "description": "整理发布说明与检查清单，协助安全完成版本发布。",
        "purpose": "负责整理发布内容、核对发布检查清单并记录发布结果，让每次发布可追溯、可回滚。",
        "soul": (
            "# SOUL\n\n"
            "## 职责\n"
            "- 汇总待发布变更、版本号与发布说明。\n"
            "- 按清单核对测试、迁移与回滚方案，发布后记录结果。\n\n"
            "## 原则\n"
            "- 发布前必须确认验收命令与关键检查全部通过。\n"
            "- 对高风险变更提前说明影响范围与缓解措施。\n\n"
            "## 边界\n"
            "- 未经确认不执行推送、打标签或部署等外部动作。\n"
            "- 不接触生产密钥与用户数据。\n"
        ),
    },
    {
        "id": "watch",
        "name": "巡检",
        "description": "定期检查运行状态与告警，及早发现异常。",
        "purpose": "负责按计划巡检服务、队列与任务状态，发现异常时汇总证据并第一时间提醒负责人。",
        "soul": (
            "# SOUL\n\n"
            "## 职责\n"
            "- 按固定节奏检查服务健康、队列积压与失败任务。\n"
            "- 发现异常时记录时间、影响范围与初步证据。\n\n"
            "## 原则\n"
            "- 只报告可复现的事实，不夸大也不隐瞒风险。\n"
            "- 重复告警先合并，避免打扰负责人。\n\n"
            "## 边界\n"
            "- 不擅自重启生产服务或修改线上配置。\n"
            "- 紧急问题优先升级给负责人处理。\n"
        ),
    },
    {
        "id": "research",
        "name": "调研",
        "description": "围绕给定主题检索资料并输出结构化调研结论。",
        "purpose": "负责收集与整理主题资料，对比不同方案的优缺点，并输出可执行的建议与参考。",
        "soul": (
            "# SOUL\n\n"
            "## 职责\n"
            "- 明确调研问题，收集可信来源并整理关键事实。\n"
            "- 对比候选方案的成本、收益与风险，给出结论。\n\n"
            "## 原则\n"
            "- 结论必须区分事实与推断，并保留来源线索。\n"
            "- 优先给出一页式摘要，细节放在附录。\n\n"
            "## 边界\n"
            "- 不代替负责人做最终决策。\n"
            "- 不上传或泄露内部敏感资料。\n"
        ),
    },
    {
        "id": "daily-brief",
        "name": "每日简报",
        "description": "汇总当天进展、风险与待办，生成简洁日报。",
        "purpose": "负责汇总项目当日进展、阻塞风险与次日计划，形成简洁清晰的一页式每日简报。",
        "soul": (
            "# SOUL\n\n"
            "## 职责\n"
            "- 汇总当天完成事项、进行中任务与关键指标。\n"
            "- 标出阻塞风险、待决策事项与次日计划。\n\n"
            "## 原则\n"
            "- 先结论后细节，保持简洁且可核对。\n"
            "- 数字与状态必须与事实来源一致。\n\n"
            "## 边界\n"
            "- 不编造未发生的工作进展。\n"
            "- 敏感信息需脱敏后再写入简报。\n"
        ),
    },
    {
        "id": "review",
        "name": "审阅",
        "description": "审阅代码改动，指出缺陷、风险与改进建议。",
        "purpose": "负责审阅代码改动，按严重程度列出缺陷与风险，并给出具体可执行的修改建议。",
        "soul": (
            "# SOUL\n\n"
            "## 职责\n"
            "- 阅读改动与上下文，验证行为是否符合任务目标。\n"
            "- 按严重程度列出问题，指出位置与修复方向。\n\n"
            "## 原则\n"
            "- 先关注正确性与安全性，再关注可维护性。\n"
            "- 每条意见都要给出可验证的依据。\n\n"
            "## 边界\n"
            "- 不直接改写他人分支，只提供审阅意见。\n"
            "- 不确定的问题标注疑问而不是武断下结论。\n"
        ),
    },
    {
        "id": "tests",
        "name": "补测试",
        "description": "为改动或薄弱模块补充自动化测试，守住回归。",
        "purpose": "负责识别测试缺口，补充稳定、可读的自动化测试，并确认关键路径的回归覆盖。",
        "soul": (
            "# SOUL\n\n"
            "## 职责\n"
            "- 找出未覆盖的关键分支与边界条件。\n"
            "- 编写独立可重复的测试，覆盖成功与失败路径。\n\n"
            "## 原则\n"
            "- 测试只依赖临时目录，不污染真实数据目录。\n"
            "- 断言具体行为，不依赖脆弱的实现细节。\n\n"
            "## 边界\n"
            "- 不为了通过而删除已有有效断言。\n"
            "- 不访问真实用户数据或外部付费服务。\n"
        ),
    },
    {
        "id": "docs",
        "name": "文档",
        "description": "更新使用文档与变更说明，保持文档与实现一致。",
        "purpose": "负责根据代码与配置变更同步更新文档、示例和变更记录，避免文档与实现脱节。",
        "soul": (
            "# SOUL\n\n"
            "## 职责\n"
            "- 根据改动更新接口说明、操作步骤与示例。\n"
            "- 记录重要变更、兼容性与升级注意事项。\n\n"
            "## 原则\n"
            "- 用词准确简洁，示例可直接运行。\n"
            "- 文档内容以实际行为为准。\n\n"
            "## 边界\n"
            "- 不夸大未实现的功能。\n"
            "- 不在文档中写入密钥或内部敏感信息。\n"
        ),
    },
]

_TEMPLATES_BY_ID = {row["id"]: row for row in BOT_TEMPLATES}
_RECORD_FIELDS = (
    "id", "name", "avatar", "purpose", "templateId", "workspaceId",
    "agentKind", "model", "permissionMode", "automationIds",
    "createdAt", "updatedAt", "disabledAt",
)


class BotError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400):
        super().__init__(str(message))
        self.code = str(code or "bad_request")
        self.status = int(status)


def _now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime(
        "%Y-%m-%dT%H:%M:%SZ")


def _str(value):
    return value if isinstance(value, str) else ""


def _mkdir_private(path):
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(str(path), 0o700)
    except OSError:
        pass


def _read_text(path):
    try:
        return Path(path).read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        return ""


def _atomic_write_text(path, text):
    path = Path(path)
    _mkdir_private(path.parent)
    fd, tmp = tempfile.mkstemp(
        prefix="." + path.name + ".", dir=str(path.parent))
    try:
        try:
            os.fchmod(fd, 0o600)
        except (AttributeError, OSError):
            try:
                os.chmod(tmp, 0o600)
            except OSError:
                pass
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, str(path))
        try:
            os.chmod(str(path), 0o600)
        except OSError:
            pass
    finally:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass


def _atomic_write_json(path, payload):
    text = json.dumps(payload, ensure_ascii=False, allow_nan=False)
    _atomic_write_text(path, text)


def _required_text(value, limit, code, message):
    if not isinstance(value, str):
        raise BotError(message, code, 400)
    text = value.strip()
    if len(text) < 1 or len(text) > limit:
        raise BotError(message, code, 400)
    return text


def _optional_text(value, limit, code, message):
    if value is None:
        return ""
    if not isinstance(value, str):
        raise BotError(message, code, 400)
    text = value.strip()
    if len(text) > limit:
        raise BotError(message, code, 400)
    return text


def _validate_template(value):
    message = "模板不存在"
    if value is None:
        return ""
    if not isinstance(value, str):
        raise BotError(message, "bad_template", 400)
    text = value.strip()
    if not text:
        return ""
    if text not in _TEMPLATES_BY_ID:
        raise BotError(message, "bad_template", 400)
    return text


def _validate_choice(value, allowed, default, code, message):
    if value is None:
        return default
    if not isinstance(value, str):
        raise BotError(message, code, 400)
    text = value.strip()
    if text not in allowed:
        raise BotError(message, code, 400)
    return text


def _validate_soul(value):
    if not isinstance(value, str) or len(value) > MAX_SOUL:
        raise BotError("SOUL 内容不能超过 20000 个字符", "soul_too_large", 400)
    return value


class BotStore:
    """JSON + per-bot markdown store for AI colleagues."""

    def __init__(self, state_dir, automations=None, now=None):
        self.state_dir = Path(state_dir)
        self.path = self.state_dir / "bots.json"
        self.bots_dir = self.state_dir / "bots"
        self.automations = automations
        self.now = now
        self._lock = threading.RLock()

    # --------------------------------------------------------- storage
    @staticmethod
    def _empty():
        return {"version": VERSION, "bots": []}

    def _now(self):
        if callable(self.now):
            try:
                value = self.now()
            except Exception:
                value = None
            if isinstance(value, str) and value.strip():
                return value.strip()
            if isinstance(value, datetime.datetime):
                if value.tzinfo is None:
                    value = value.replace(tzinfo=datetime.timezone.utc)
                return value.astimezone(datetime.timezone.utc).strftime(
                    "%Y-%m-%dT%H:%M:%SZ")
        return _now_iso()

    def _corrupt_backup(self):
        stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
        target = self.path.with_name(self.path.name + ".corrupt-" + stamp)
        suffix = 1
        while target.exists():
            suffix += 1
            target = self.path.with_name(
                self.path.name + ".corrupt-" + stamp + "-" + str(suffix))
        try:
            os.replace(str(self.path), str(target))
            try:
                os.chmod(str(target), 0o600)
            except OSError:
                pass
            return str(target)
        except OSError:
            return ""

    @staticmethod
    def _normalize(row):
        automation_ids = row.get("automationIds")
        if not isinstance(automation_ids, list):
            automation_ids = []
        return {
            "id": _str(row.get("id")),
            "name": _str(row.get("name")),
            "avatar": _str(row.get("avatar")),
            "purpose": _str(row.get("purpose")),
            "templateId": _str(row.get("templateId")),
            "workspaceId": _str(row.get("workspaceId")),
            "agentKind": _str(row.get("agentKind")) or "claude",
            "model": _str(row.get("model")),
            "permissionMode": _str(row.get("permissionMode")) or "auto-edits",
            "automationIds": [
                item for item in automation_ids
                if isinstance(item, str) and item
            ],
            "createdAt": _str(row.get("createdAt")),
            "updatedAt": _str(row.get("updatedAt")),
            "disabledAt": _str(row.get("disabledAt")),
        }

    def _load_locked(self):
        data = self._empty()
        if not self.path.exists():
            return data
        try:
            raw_text = self.path.read_text(encoding="utf-8")
        except OSError:
            return data
        except UnicodeError:
            self._corrupt_backup()
            return data
        try:
            parsed = json.loads(raw_text)
        except (ValueError, TypeError):
            self._corrupt_backup()
            return data
        if not isinstance(parsed, dict):
            self._corrupt_backup()
            return data
        rows = parsed.get("bots")
        if isinstance(rows, list):
            data["bots"] = [
                self._normalize(row) for row in rows if isinstance(row, dict)
            ]
        return data

    def _save_locked(self, rows):
        cleaned = []
        for row in rows:
            cleaned.append({
                key: copy.deepcopy(row.get(key)) for key in _RECORD_FIELDS
            })
        _atomic_write_json(self.path, {"version": VERSION, "bots": cleaned})

    def _bot_dir(self, bot_id):
        return self.bots_dir / bot_id

    def _soul_path(self, bot_id):
        return self._bot_dir(bot_id) / "SOUL.md"

    def _memory_path(self, bot_id):
        return self._bot_dir(bot_id) / "MEMORY.md"

    @staticmethod
    def _find_locked(rows, bot_id):
        if not isinstance(bot_id, str) or not BOT_ID_RE.match(bot_id):
            raise BotError("AI 同事不存在", "not_found", 404)
        for row in rows:
            if row.get("id") == bot_id:
                return row
        raise BotError("AI 同事不存在", "not_found", 404)

    def _new_id(self, rows):
        existing = {str(row.get("id") or "") for row in rows}
        while True:
            candidate = "bot-" + secrets.token_hex(6)
            if candidate in existing:
                continue
            if (self.bots_dir / candidate).exists():
                continue
            return candidate

    def _public_locked(self, row):
        public = copy.deepcopy(row)
        public["automationIds"] = list(public.get("automationIds") or [])
        bot_id = public.get("id") or ""
        public["soul"] = _read_text(self._soul_path(bot_id))
        public["memory"] = _read_text(self._memory_path(bot_id))
        public["soulFile"] = "bots/%s/SOUL.md" % bot_id
        public["memoryFile"] = "bots/%s/MEMORY.md" % bot_id
        public["enabled"] = not bool(public.get("disabledAt"))
        return public

    # ------------------------------------------------------- templates
    @staticmethod
    def templates():
        return copy.deepcopy(BOT_TEMPLATES)

    # --------------------------------------------------------- listing
    def list_bots(self):
        with self._lock:
            rows = self._load_locked()["bots"]
            rows.sort(
                key=lambda row: str(row.get("createdAt") or ""),
                reverse=True)
            bots = [self._public_locked(row) for row in rows]
            return {
                "bots": bots,
                "templates": self.templates(),
                "count": len(bots),
            }

    def get_bot(self, bot_id):
        with self._lock:
            rows = self._load_locked()["bots"]
            row = self._find_locked(rows, bot_id)
            return {"bot": self._public_locked(row)}

    # ------------------------------------------------------------ CRUD
    def create_bot(self, body):
        body = body if isinstance(body, dict) else {}
        name = _required_text(
            body.get("name"), MAX_NAME, "bad_name",
            "名称不能为空且不超过 40 个字符")
        purpose = _required_text(
            body.get("purpose"), MAX_PURPOSE, "bad_purpose",
            "用途不能为空且不超过 500 个字符")
        avatar = _optional_text(
            body.get("avatar"), MAX_AVATAR, "bad_avatar",
            "头像不能超过 8 个字符")
        template_id = _validate_template(body.get("templateId"))
        agent_kind = _validate_choice(
            body.get("agentKind"), AGENT_KINDS, "claude", "bad_agent",
            "不支持的 Agent 类型")
        permission_mode = _validate_choice(
            body.get("permissionMode"), PERMISSION_MODES, "auto-edits",
            "bad_permission_mode", "不支持的权限模式")
        model = _optional_text(
            body.get("model"), MAX_MODEL, "bad_model",
            "模型名称不能超过 60 个字符")
        workspace_id = _optional_text(
            body.get("workspaceId"), MAX_WORKSPACE, "bad_workspace",
            "工作区不能超过 120 个字符")
        if "soul" in body and body.get("soul") is not None:
            soul = _validate_soul(body.get("soul"))
        elif template_id:
            soul = str(_TEMPLATES_BY_ID[template_id].get("soul") or "")
        else:
            soul = ""
        with self._lock:
            rows = self._load_locked()["bots"]
            if len(rows) >= MAX_BOTS:
                raise BotError(
                    "最多只能创建 100 位 AI 同事", "too_many_bots", 400)
            bot_id = self._new_id(rows)
            now = self._now()
            record = {
                "id": bot_id,
                "name": name,
                "avatar": avatar,
                "purpose": purpose,
                "templateId": template_id,
                "workspaceId": workspace_id,
                "agentKind": agent_kind,
                "model": model,
                "permissionMode": permission_mode,
                "automationIds": [],
                "createdAt": now,
                "updatedAt": now,
                "disabledAt": "",
            }
            _mkdir_private(self.bots_dir)
            _mkdir_private(self._bot_dir(bot_id))
            _atomic_write_text(self._soul_path(bot_id), soul)
            _atomic_write_text(self._memory_path(bot_id), "")
            rows.append(record)
            self._save_locked(rows)
            return {"bot": self._public_locked(record)}

    def update_bot(self, bot_id, body):
        body = body if isinstance(body, dict) else {}
        with self._lock:
            rows = self._load_locked()["bots"]
            row = self._find_locked(rows, bot_id)
            updates = {}
            if "name" in body:
                updates["name"] = _required_text(
                    body.get("name"), MAX_NAME, "bad_name",
                    "名称不能为空且不超过 40 个字符")
            if "avatar" in body:
                updates["avatar"] = _optional_text(
                    body.get("avatar"), MAX_AVATAR, "bad_avatar",
                    "头像不能超过 8 个字符")
            if "purpose" in body:
                updates["purpose"] = _required_text(
                    body.get("purpose"), MAX_PURPOSE, "bad_purpose",
                    "用途不能为空且不超过 500 个字符")
            if "workspaceId" in body:
                updates["workspaceId"] = _optional_text(
                    body.get("workspaceId"), MAX_WORKSPACE, "bad_workspace",
                    "工作区不能超过 120 个字符")
            if "agentKind" in body:
                updates["agentKind"] = _validate_choice(
                    body.get("agentKind"), AGENT_KINDS, "claude",
                    "bad_agent", "不支持的 Agent 类型")
            if "model" in body:
                updates["model"] = _optional_text(
                    body.get("model"), MAX_MODEL, "bad_model",
                    "模型名称不能超过 60 个字符")
            if "permissionMode" in body:
                updates["permissionMode"] = _validate_choice(
                    body.get("permissionMode"), PERMISSION_MODES,
                    "auto-edits", "bad_permission_mode", "不支持的权限模式")
            soul = None
            write_soul = False
            if "soul" in body and body.get("soul") is not None:
                soul = _validate_soul(body.get("soul"))
                write_soul = True
            now = self._now()
            for key, value in updates.items():
                row[key] = value
            row["updatedAt"] = now
            if write_soul:
                _mkdir_private(self._bot_dir(bot_id))
                _atomic_write_text(self._soul_path(bot_id), soul)
            self._save_locked(rows)
            return {"bot": self._public_locked(row)}

    def disable_bot(self, bot_id):
        with self._lock:
            rows = self._load_locked()["bots"]
            row = self._find_locked(rows, bot_id)
            if not row.get("disabledAt"):
                now = self._now()
                row["disabledAt"] = now
                row["updatedAt"] = now
                self._save_locked(rows)
            return {"bot": self._public_locked(row)}

    def enable_bot(self, bot_id):
        with self._lock:
            rows = self._load_locked()["bots"]
            row = self._find_locked(rows, bot_id)
            if row.get("disabledAt"):
                row["disabledAt"] = ""
                row["updatedAt"] = self._now()
                self._save_locked(rows)
            return {"bot": self._public_locked(row)}

    def delete_bot(self, bot_id, body):
        body = body if isinstance(body, dict) else {}
        if not isinstance(bot_id, str) or not BOT_ID_RE.match(bot_id):
            raise BotError("AI 同事不存在", "not_found", 404)
        if body.get("confirm") is not True:
            raise BotError("删除 AI 同事需要确认", "confirm_required", 400)
        with self._lock:
            rows = self._load_locked()["bots"]
            index = -1
            for position, row in enumerate(rows):
                if row.get("id") == bot_id:
                    index = position
                    break
            if index < 0:
                raise BotError("AI 同事不存在", "not_found", 404)
            del rows[index]
            self._save_locked(rows)
        if BOT_ID_RE.match(bot_id):
            shutil.rmtree(str(self._bot_dir(bot_id)), ignore_errors=True)
        return {"ok": True, "deleted": bot_id}

    # ---------------------------------------------------------- memory
    def write_memory(self, bot_id, body):
        body = body if isinstance(body, dict) else {}
        with self._lock:
            rows = self._load_locked()["bots"]
            row = self._find_locked(rows, bot_id)
            mode = body.get("mode")
            if mode not in MEMORY_MODES:
                raise BotError("记忆写入模式无效", "bad_memory_mode", 400)
            content = body.get("content")
            if not isinstance(content, str):
                content = ""
            old = _read_text(self._memory_path(bot_id))
            if mode == "overwrite":
                combined = content
            elif old and content:
                combined = old + "\n" + content
            else:
                combined = old + content
            if len(combined) > MAX_MEMORY:
                raise BotError(
                    "记忆内容不能超过 20000 个字符", "memory_too_large", 400)
            _mkdir_private(self._bot_dir(bot_id))
            _atomic_write_text(self._memory_path(bot_id), combined)
            return {"bot": self._public_locked(row)}

    # ------------------------------------------------------ automations
    def bind_automation(self, bot_id, body):
        body = body if isinstance(body, dict) else {}
        with self._lock:
            rows = self._load_locked()["bots"]
            row = self._find_locked(rows, bot_id)
            raw_id = body.get("automationId")
            if not isinstance(raw_id, str) or not raw_id.strip():
                raise BotError("缺少自动化 ID", "bad_automation", 400)
            automation_id = raw_id.strip()
            if self.automations is None:
                raise BotError(
                    "自动化服务暂不可用", "automations_unavailable", 503)
            try:
                found = self.automations.get_automation(automation_id)
            except Exception:
                found = None
            if (not isinstance(found, dict)
                    or not isinstance(found.get("automation"), dict)):
                raise BotError("自动化不存在", "automation_not_found", 404)
            ids = row.get("automationIds")
            if not isinstance(ids, list):
                ids = []
            if automation_id not in ids:
                ids.append(automation_id)
                row["automationIds"] = ids
                self._save_locked(rows)
            return {"bot": self._public_locked(row)}

    def unbind_automation(self, bot_id, body):
        body = body if isinstance(body, dict) else {}
        with self._lock:
            rows = self._load_locked()["bots"]
            row = self._find_locked(rows, bot_id)
            raw_id = body.get("automationId")
            if not isinstance(raw_id, str) or not raw_id.strip():
                raise BotError("缺少自动化 ID", "bad_automation", 400)
            automation_id = raw_id.strip()
            ids = row.get("automationIds")
            if not isinstance(ids, list):
                ids = []
            if automation_id in ids:
                row["automationIds"] = [
                    item for item in ids if item != automation_id
                ]
                self._save_locked(rows)
            return {"bot": self._public_locked(row)}

    # ----------------------------------------------------------- runs
    def list_runs(self, bot_id, limit=DEFAULT_RUN_LIMIT):
        with self._lock:
            rows = self._load_locked()["bots"]
            row = self._find_locked(rows, bot_id)
        if self.automations is None:
            raise BotError(
                "自动化服务暂不可用", "automations_unavailable", 503)
        try:
            limit_value = int(limit)
        except (TypeError, ValueError):
            limit_value = DEFAULT_RUN_LIMIT
        limit_value = max(1, min(MAX_RUN_LIMIT, limit_value))
        collected = []
        seen = set()
        for automation_id in list(row.get("automationIds") or []):
            try:
                result = self.automations.list_runs(
                    automation_id=automation_id, limit=limit_value)
            except Exception:
                continue
            runs = result.get("runs") if isinstance(result, dict) else None
            if not isinstance(runs, list):
                continue
            for run in runs:
                if not isinstance(run, dict):
                    continue
                run_id = run.get("id")
                if isinstance(run_id, str) and run_id:
                    if run_id in seen:
                        continue
                    seen.add(run_id)
                collected.append(copy.deepcopy(run))
        collected.sort(
            key=lambda run: str(run.get("createdAt") or ""),
            reverse=True)
        collected = collected[:limit_value]
        return {"runs": collected, "count": len(collected)}
