#!/usr/bin/env python3
"""External agent collaboration backend (invites, access, task queue, results).

Storage lives in ``<state>/external-agents.json`` (0600, atomic replace,
RLock, corrupt-file quarantine).  ``ExternalAgentServer`` exposes a small
standalone HTTP surface (``/join/<code>`` and ``/api/*``) using only the
Python standard library; it does not depend on the bridge or its routes.
"""
from __future__ import annotations

import calendar
import hashlib
import hmac
import json
import os
import re
import secrets
import tempfile
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, unquote, urlsplit

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 8
INVITE_TTL_SECONDS = 30 * 60
ONLINE_WINDOW_SECONDS = 60.0
MAX_NAME = 60
MAX_NOTE = 200
MAX_SKILLS = 10
MAX_SKILL_LENGTH = 40
MAX_TITLE = 120
FALLBACK_TITLE_LENGTH = 60
MAX_PROMPT = 8000
MAX_OUTPUT = 20000
MAX_ACTIVE_TASKS = 50
MAX_POLL_TASKS = 5
MAX_INVITES_LISTED = 20
MAX_BODY_BYTES = 2_000_000
POLL_INTERVAL = 2
HEARTBEAT_INTERVAL = 15
STATUS_ONLINE = "online"
STATUS_OFFLINE = "offline"
DEFAULT_SCRIPT_NAME = "external_agent_join.py"
JOIN_GONE_MESSAGE = "接入码已使用或已过期，请在 Agent Office 重新生成"
JOIN_ROUTE_RE = re.compile(r"^/join/([^/]+)$")
TASK_ROUTE_RE = re.compile(r"^/api/tasks/([^/]+)/(claim|result)$")
_MODULE_LOCK = threading.RLock()


class ExternalAgentError(RuntimeError):
    """Domain error carrying an HTTP status and stable machine code."""

    def __init__(self, message: str, code: str = "bad_request",
                 status: int = 400) -> None:
        super().__init__(str(message))
        self.message = str(message)
        self.code = str(code or "bad_request")
        self.status = int(status)


# --------------------------------------------------------------- helpers
def _iso(ts: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))


def _parse_iso(value: Any) -> Optional[float]:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    if text.endswith("Z"):
        try:
            return float(calendar.timegm(
                time.strptime(text, "%Y-%m-%dT%H:%M:%SZ")))
        except (ValueError, OverflowError):
            pass
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except (ValueError, OverflowError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    try:
        return float(parsed.timestamp())
    except (OverflowError, OSError, ValueError):
        return None


def _clip_text(value: Any, limit: int) -> str:
    if value is None:
        return ""
    text = value if isinstance(value, str) else str(value)
    text = text.strip()
    return text[:limit] if len(text) > limit else text


def _atomic_write_json(path: Path, payload: Dict[str, Any]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(str(path.parent), 0o700)
    except OSError:
        pass
    fd, tmp = tempfile.mkstemp(
        prefix="." + path.name + ".", dir=str(path.parent))
    try:
        os.chmod(tmp, 0o600)
        with open(tmp, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, str(path))
    finally:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass


# --------------------------------------------------------------- store
class ExternalAgentStore:
    """JSON-backed store for external agent invites, agents and tasks."""

    def __init__(self, state_dir: Any,
                 *, now: Optional[Callable[[], Any]] = None,
                 online_window: float = ONLINE_WINDOW_SECONDS) -> None:
        self.state_dir = Path(state_dir).expanduser()
        self.path = self.state_dir / "external-agents.json"
        self.now = now
        self.online_window = float(online_window)
        self._lock = threading.RLock()

    # ------------------------------------------------------- storage io
    @staticmethod
    def _empty() -> Dict[str, Any]:
        return {"version": 1, "invites": [], "agents": [], "tasks": []}

    def _now_ts(self) -> float:
        value: Any = None
        if callable(self.now):
            try:
                value = self.now()
            except Exception:
                value = None
        elif isinstance(self.now, (int, float)):
            value = self.now
        if isinstance(value, datetime):
            if value.tzinfo is None:
                value = value.replace(tzinfo=timezone.utc)
            return float(value.timestamp())
        if isinstance(value, (int, float)):
            return float(value)
        if isinstance(value, str):
            parsed = _parse_iso(value)
            if parsed is not None:
                return parsed
        return time.time()

    def _corrupt_backup(self) -> str:
        stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime(self._now_ts()))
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

    def _load(self) -> Dict[str, Any]:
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
        for key in ("invites", "agents", "tasks"):
            rows = parsed.get(key)
            if isinstance(rows, list):
                data[key] = [dict(row) for row in rows if isinstance(row, dict)]
        stored_key = parsed.get("a2aKey")
        if isinstance(stored_key, str) and stored_key.strip():
            data["a2aKey"] = stored_key.strip()
        else:
            data["a2aKey"] = secrets.token_hex(16)
            try:
                self._save(data)
            except OSError:
                pass
        return data

    def _save(self, data: Dict[str, Any]) -> None:
        payload: Dict[str, Any] = {
            "version": 1,
            "invites": data.get("invites") or [],
            "agents": data.get("agents") or [],
            "tasks": data.get("tasks") or [],
        }
        key = data.get("a2aKey")
        if isinstance(key, str) and key:
            payload["a2aKey"] = key
        _atomic_write_json(self.path, payload)

    # ----------------------------------------------------- small helpers
    @staticmethod
    def _new_id(prefix: str, rows: List[Dict[str, Any]]) -> str:
        existing = {str(row.get("id") or "") for row in rows}
        while True:
            candidate = prefix + secrets.token_hex(6)
            if candidate not in existing:
                return candidate

    @staticmethod
    def _new_code(invites: List[Dict[str, Any]]) -> str:
        existing = {str(row.get("code") or "") for row in invites}
        while True:
            code = "".join(
                secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
            if code not in existing:
                return code

    @staticmethod
    def _sorted_desc(rows: List[Dict[str, Any]], field: str
                     ) -> List[Dict[str, Any]]:
        indexed = list(enumerate(rows))
        indexed.sort(
            key=lambda item: (str(item[1].get(field) or ""), item[0]),
            reverse=True)
        return [row for _, row in indexed]

    @staticmethod
    def _sorted_asc(rows: List[Dict[str, Any]], field: str
                    ) -> List[Dict[str, Any]]:
        indexed = list(enumerate(rows))
        indexed.sort(
            key=lambda item: (str(item[1].get(field) or ""), item[0]))
        return [row for _, row in indexed]

    @staticmethod
    def _find_invite(data: Dict[str, Any], invite_id: str
                     ) -> Optional[Dict[str, Any]]:
        for row in data["invites"]:
            if invite_id and str(row.get("id") or "") == invite_id:
                return row
        return None

    @staticmethod
    def _find_task(data: Dict[str, Any], task_id: str
                   ) -> Optional[Dict[str, Any]]:
        for row in data["tasks"]:
            if task_id and str(row.get("id") or "") == task_id:
                return row
        return None

    @staticmethod
    def _parse_skills(value: Any) -> List[str]:
        if not isinstance(value, (list, tuple)):
            return []
        out: List[str] = []
        for item in value:
            if len(out) >= MAX_SKILLS:
                break
            if item is None:
                continue
            text = item.strip() if isinstance(item, str) else str(item).strip()
            if not text:
                continue
            out.append(text[:MAX_SKILL_LENGTH])
        return out

    @staticmethod
    def _coerce_int(value: Any, default: int = 0) -> int:
        if isinstance(value, bool):
            return int(value)
        if isinstance(value, int):
            return value
        if isinstance(value, float):
            return int(value)
        if isinstance(value, str):
            try:
                return int(value.strip())
            except ValueError:
                return default
        return default

    def _invite_status(self, invite: Dict[str, Any], now_ts: float) -> str:
        if str(invite.get("revokedAt") or ""):
            return "revoked"
        if str(invite.get("usedAt") or "") or str(invite.get("agentId") or ""):
            return "claimed"
        expires = _parse_iso(invite.get("expiresAt"))
        if expires is None or now_ts >= expires:
            return "expired"
        return "pending"

    def _invite_view(self, invite: Dict[str, Any], now_ts: float,
                     *, include_code: bool = False) -> Dict[str, Any]:
        view: Dict[str, Any] = {
            "id": str(invite.get("id") or ""),
        }
        if include_code:
            view["code"] = str(invite.get("code") or "")
        view.update({
            "createdAt": str(invite.get("createdAt") or ""),
            "expiresAt": str(invite.get("expiresAt") or ""),
            "usedAt": str(invite.get("usedAt") or ""),
            "agentId": str(invite.get("agentId") or ""),
            "revokedAt": str(invite.get("revokedAt") or ""),
            "status": self._invite_status(invite, now_ts),
        })
        return view

    def _agent_status(self, agent: Dict[str, Any], now_ts: float) -> str:
        if str(agent.get("removedAt") or ""):
            return STATUS_OFFLINE
        last_seen = _parse_iso(agent.get("lastSeenAt"))
        if last_seen is None:
            return STATUS_OFFLINE
        if (now_ts - last_seen) <= self.online_window:
            return STATUS_ONLINE
        return STATUS_OFFLINE

    def _agent_view(self, agent: Dict[str, Any], now_ts: float
                    ) -> Dict[str, Any]:
        capabilities = agent.get("capabilities")
        return {
            "id": str(agent.get("id") or ""),
            "name": str(agent.get("name") or ""),
            "note": str(agent.get("note") or ""),
            "status": self._agent_status(agent, now_ts),
            "capabilities": (
                [str(item) for item in capabilities]
                if isinstance(capabilities, list) else []),
            "lastSeenAt": str(agent.get("lastSeenAt") or ""),
            "createdAt": str(agent.get("createdAt") or ""),
        }

    @staticmethod
    def _token_agent(data: Dict[str, Any], token: Any
                     ) -> Optional[Dict[str, Any]]:
        if not isinstance(token, str):
            return None
        token_text = token.strip()
        if not token_text:
            return None
        digest = hashlib.sha256(token_text.encode("utf-8")).hexdigest()
        for agent in data["agents"]:
            if str(agent.get("removedAt") or ""):
                continue
            stored = str(agent.get("tokenHash") or "")
            if stored and hmac.compare_digest(stored, digest):
                return agent
        return None

    def _require_token_agent(self, data: Dict[str, Any], agent_id: Any,
                             token: Any) -> Dict[str, Any]:
        target = str(agent_id or "").strip()
        agent = None
        for row in data["agents"]:
            if target and str(row.get("id") or "") == target:
                agent = row
                break
        matched = self._token_agent(data, token)
        if (agent is None or matched is None
                or str(matched.get("id") or "") != target):
            raise ExternalAgentError(
                "无效的访问令牌", "unauthorized", 401)
        return agent

    def _invite_by_code(self, data: Dict[str, Any], code: Any
                        ) -> Optional[Dict[str, Any]]:
        target = str(code or "").strip()
        if not target:
            return None
        for row in data["invites"]:
            if str(row.get("code") or "") == target:
                return row
        return None

    # -------------------------------------------------------- invites
    def create_invite(self) -> Dict[str, Any]:
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            invite = {
                "id": self._new_id("ext-inv-", data["invites"]),
                "code": self._new_code(data["invites"]),
                "createdAt": _iso(now_ts),
                "expiresAt": _iso(now_ts + INVITE_TTL_SECONDS),
                "usedAt": "",
                "agentId": "",
                "revokedAt": "",
            }
            data["invites"].append(invite)
            self._save(data)
            return {"ok": True,
                    "invite": self._invite_view(invite, now_ts,
                                                include_code=True)}

    def list_invites(self) -> Dict[str, Any]:
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            rows = self._sorted_desc(data["invites"], "createdAt")
            return {"ok": True, "invites": [
                self._invite_view(row, now_ts)
                for row in rows[:MAX_INVITES_LISTED]
            ]}

    def revoke_invite(self, invite_id: str) -> Dict[str, Any]:
        target_id = str(invite_id or "").strip()
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            invite = self._find_invite(data, target_id)
            if invite is None:
                raise ExternalAgentError(
                    "接入码不存在", "invite_not_found", 404)
            if self._invite_status(invite, now_ts) == "claimed":
                raise ExternalAgentError(
                    "接入码已被使用，无法撤销", "invite_used", 409)
            if not str(invite.get("revokedAt") or ""):
                invite["revokedAt"] = _iso(now_ts)
                self._save(data)
            return {"ok": True,
                    "invite": self._invite_view(invite, now_ts)}

    def claim_invite(self, code: str,
                     body: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        payload = body if isinstance(body, dict) else {}
        name = payload.get("name")
        name_text = name.strip() if isinstance(name, str) else ""
        if not name_text or len(name_text) > MAX_NAME:
            raise ExternalAgentError(
                "名称不能为空且不能超过 60 个字符", "invalid_name", 400)
        note = _clip_text(payload.get("note"), MAX_NOTE)
        capabilities = self._parse_skills(payload.get("skills"))
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            invite = self._invite_by_code(data, code)
            if invite is None:
                raise ExternalAgentError(
                    "接入码不存在", "invite_not_found", 404)
            if self._invite_status(invite, now_ts) != "pending":
                raise ExternalAgentError(
                    JOIN_GONE_MESSAGE, "invite_unavailable", 410)
            token = "ext-tok-" + secrets.token_hex(16)
            stamp = _iso(now_ts)
            agent = {
                "id": self._new_id("ext-agt-", data["agents"]),
                "name": name_text,
                "note": note,
                "capabilities": capabilities,
                "inviteId": str(invite.get("id") or ""),
                "tokenHash": hashlib.sha256(
                    token.encode("utf-8")).hexdigest(),
                "createdAt": stamp,
                "lastSeenAt": stamp,
                "removedAt": "",
            }
            data["agents"].append(agent)
            invite["usedAt"] = stamp
            invite["agentId"] = agent["id"]
            self._save(data)
            return {
                "ok": True,
                "agent": self._agent_view(agent, now_ts),
                "token": token,
                "pollInterval": POLL_INTERVAL,
                "heartbeatInterval": HEARTBEAT_INTERVAL,
            }

    # --------------------------------------------------------- agents
    def authenticate(self, token: str) -> Dict[str, Any]:
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            agent = self._token_agent(data, token)
            if agent is None:
                raise ExternalAgentError(
                    "无效的访问令牌", "unauthorized", 401)
            return self._agent_view(agent, now_ts)

    def heartbeat(self, agent_id: str, token: str) -> Dict[str, Any]:
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            agent = self._require_token_agent(data, agent_id, token)
            agent["lastSeenAt"] = _iso(now_ts)
            self._save(data)
            return {"ok": True, "agent": self._agent_view(agent, now_ts)}

    def list_agents(self) -> Dict[str, Any]:
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            pending: Dict[str, int] = {}
            for task in data["tasks"]:
                if str(task.get("status") or "") in ("queued", "running"):
                    aid = str(task.get("agentId") or "")
                    pending[aid] = pending.get(aid, 0) + 1
            agents = [
                row for row in data["agents"]
                if not str(row.get("removedAt") or "")]
            agents = self._sorted_desc(agents, "createdAt")
            out: List[Dict[str, Any]] = []
            for row in agents:
                aid = str(row.get("id") or "")
                view = self._agent_view(row, now_ts)
                view["pendingTasks"] = pending.get(aid, 0)
                view["inviteId"] = str(row.get("inviteId") or "")
                out.append(view)
            return {"ok": True, "agents": out}

    def remove_agent(self, agent_id: str) -> Dict[str, Any]:
        target_id = str(agent_id or "").strip()
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            agent = None
            for row in data["agents"]:
                if target_id and str(row.get("id") or "") == target_id:
                    agent = row
                    break
            if agent is None or str(agent.get("removedAt") or ""):
                raise ExternalAgentError(
                    "外部 Agent 不存在", "agent_not_found", 404)
            stamp = _iso(now_ts)
            agent["removedAt"] = stamp
            for task in data["tasks"]:
                if (str(task.get("agentId") or "") == target_id
                        and str(task.get("status") or "")
                        in ("queued", "running")):
                    task["status"] = "failed"
                    task["completedAt"] = stamp
                    task["result"] = {
                        "ok": False,
                        "output": "外部 Agent 已被移除",
                        "exitCode": -1,
                        "durationMs": 0,
                    }
            self._save(data)
            return {"ok": True, "removed": target_id}

    # ---------------------------------------------------------- tasks
    def create_task(self, agent_id: str,
                    body: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        payload = body if isinstance(body, dict) else {}
        prompt_raw = payload.get("prompt")
        if prompt_raw is None:
            prompt = ""
        elif isinstance(prompt_raw, str):
            prompt = prompt_raw.strip()
        else:
            prompt = str(prompt_raw).strip()
        target_id = str(agent_id or "").strip()
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            agent = None
            for row in data["agents"]:
                if (target_id and str(row.get("id") or "") == target_id
                        and not str(row.get("removedAt") or "")):
                    agent = row
                    break
            if agent is None:
                raise ExternalAgentError(
                    "外部 Agent 不存在", "agent_not_found", 404)
            if not prompt:
                raise ExternalAgentError(
                    "任务说明不能为空", "invalid_prompt", 400)
            if len(prompt) > MAX_PROMPT:
                raise ExternalAgentError(
                    "任务说明不能超过 8000 字", "prompt_too_long", 400)
            title_raw = payload.get("title")
            if title_raw is None:
                title = ""
            elif isinstance(title_raw, str):
                title = title_raw.strip()
            else:
                title = str(title_raw).strip()
            if not title:
                lines = prompt.splitlines()
                first_line = lines[0].strip() if lines else ""
                title = first_line[:FALLBACK_TITLE_LENGTH].strip()
            if not title:
                title = prompt[:FALLBACK_TITLE_LENGTH].strip()
            if len(title) > MAX_TITLE:
                raise ExternalAgentError(
                    "任务标题不能超过 120 字", "invalid_title", 400)
            active = sum(
                1 for row in data["tasks"]
                if str(row.get("status") or "") in ("queued", "running"))
            if active >= MAX_ACTIVE_TASKS:
                raise ExternalAgentError(
                    "排队或执行中的任务已达上限（50）", "task_limit", 409)
            task = {
                "id": self._new_id("ext-task-", data["tasks"]),
                "agentId": target_id,
                "title": title,
                "prompt": prompt,
                "status": "queued",
                "createdAt": _iso(now_ts),
                "claimedAt": "",
                "completedAt": "",
                "result": None,
                "acknowledgedAt": "",
            }
            context_value = payload.get("a2aContextId")
            if isinstance(context_value, str) and context_value.strip():
                task["a2aContextId"] = context_value.strip()
            data["tasks"].append(task)
            self._save(data)
            return {"ok": True, "task": dict(task)}

    def list_tasks(self, agent_id: str = "",
                   limit: int = 20) -> Dict[str, Any]:
        target_id = str(agent_id or "").strip()
        try:
            limit_value = int(limit)
        except (TypeError, ValueError):
            limit_value = 20
        limit_value = max(1, min(100, limit_value))
        with self._lock, _MODULE_LOCK:
            data = self._load()
            rows = data["tasks"]
            if target_id:
                rows = [
                    row for row in rows
                    if str(row.get("agentId") or "") == target_id]
            rows = self._sorted_desc(rows, "createdAt")
            return {"ok": True,
                    "tasks": [dict(row) for row in rows[:limit_value]]}

    def get_task(self, task_id: str) -> Optional[Dict[str, Any]]:
        """Return a read-only copy of one task, or None when absent."""
        target_id = str(task_id or "").strip()
        if not target_id:
            return None
        with self._lock, _MODULE_LOCK:
            data = self._load()
            task = self._find_task(data, target_id)
            return dict(task) if task is not None else None

    def set_task_a2a_context(self, task_id: str,
                             context_id: str) -> Optional[Dict[str, Any]]:
        target_id = str(task_id or "").strip()
        context = str(context_id or "").strip()
        if not target_id or not context:
            return None
        with self._lock, _MODULE_LOCK:
            data = self._load()
            task = self._find_task(data, target_id)
            if task is None:
                return None
            task["a2aContextId"] = context
            self._save(data)
            return dict(task)

    def ack_task(self, task_id: str) -> Dict[str, Any]:
        target_id = str(task_id or "").strip()
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            task = self._find_task(data, target_id)
            if task is None:
                raise ExternalAgentError(
                    "任务不存在", "task_not_found", 404)
            if not str(task.get("acknowledgedAt") or ""):
                task["acknowledgedAt"] = _iso(now_ts)
                self._save(data)
            return {"ok": True, "task": dict(task)}

    def pending_results(self) -> List[Dict[str, Any]]:
        with self._lock, _MODULE_LOCK:
            data = self._load()
            rows = [
                dict(row) for row in data["tasks"]
                if str(row.get("status") or "") in ("completed", "failed")
                and not str(row.get("acknowledgedAt") or "")]
            return self._sorted_desc(rows, "completedAt")

    # ------------------------------------------------------ agent api
    def poll_tasks(self, agent_id: str, token: str) -> Dict[str, Any]:
        with self._lock, _MODULE_LOCK:
            data = self._load()
            agent = self._require_token_agent(data, agent_id, token)
            aid = str(agent.get("id") or "")
            rows = [
                row for row in data["tasks"]
                if str(row.get("agentId") or "") == aid
                and str(row.get("status") or "") == "queued"]
            rows = self._sorted_asc(rows, "createdAt")
            return {"ok": True, "tasks": [
                {
                    "id": str(row.get("id") or ""),
                    "title": str(row.get("title") or ""),
                    "prompt": str(row.get("prompt") or ""),
                    "createdAt": str(row.get("createdAt") or ""),
                }
                for row in rows[:MAX_POLL_TASKS]
            ]}

    def claim_task(self, agent_id: str, token: str,
                   task_id: str) -> Dict[str, Any]:
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            agent = self._require_token_agent(data, agent_id, token)
            task = self._find_task(data, str(task_id or "").strip())
            if (task is None
                    or str(task.get("agentId") or "")
                    != str(agent.get("id") or "")):
                raise ExternalAgentError(
                    "任务不存在", "task_not_found", 404)
            status = str(task.get("status") or "")
            if status == "queued":
                task["status"] = "running"
                task["claimedAt"] = _iso(now_ts)
                self._save(data)
            elif status != "running":
                raise ExternalAgentError(
                    "任务不在排队状态", "task_not_queued", 409)
            return {"ok": True, "task": {
                "id": str(task.get("id") or ""),
                "title": str(task.get("title") or ""),
                "prompt": str(task.get("prompt") or ""),
            }}

    def submit_result(self, agent_id: str, token: str, task_id: str,
                      body: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        payload = body if isinstance(body, dict) else {}
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            agent = self._require_token_agent(data, agent_id, token)
            task = self._find_task(data, str(task_id or "").strip())
            if (task is None
                    or str(task.get("agentId") or "")
                    != str(agent.get("id") or "")):
                raise ExternalAgentError(
                    "任务不存在", "task_not_found", 404)
            if str(task.get("status") or "") != "running":
                raise ExternalAgentError(
                    "任务不在执行中", "task_not_running", 409)
            ok_value = payload.get("ok")
            if isinstance(ok_value, bool):
                ok = ok_value
            elif isinstance(ok_value, str):
                ok = ok_value.strip().lower() in ("1", "true", "yes", "ok")
            else:
                ok = bool(ok_value) if ok_value is not None else False
            raw_output = payload.get("output")
            if raw_output is None:
                output = ""
            elif isinstance(raw_output, str):
                output = raw_output
            else:
                output = str(raw_output)
            if len(output) > MAX_OUTPUT:
                output = output[-MAX_OUTPUT:]
            exit_code = self._coerce_int(payload.get("exitCode"), 0)
            duration_ms = max(
                0, self._coerce_int(payload.get("durationMs"), 0))
            task["status"] = "completed" if ok else "failed"
            task["completedAt"] = _iso(now_ts)
            task["result"] = {
                "ok": ok,
                "output": output,
                "exitCode": exit_code,
                "durationMs": duration_ms,
            }
            self._save(data)
            return {"ok": True, "task": dict(task)}

    # ------------------------------------------------------ extra read
    def a2a_key(self) -> str:
        """Return the persistent A2A key, generating it on first use."""
        with self._lock, _MODULE_LOCK:
            data = self._load()
            key = data.get("a2aKey")
            if not isinstance(key, str) or not key:
                key = secrets.token_hex(16)
                data["a2aKey"] = key
                self._save(data)
            return key

    def join_code_state(self, code: str) -> Optional[str]:
        """Return pending/claimed/expired/revoked for a join code, or None."""
        target = str(code or "").strip()
        if not target:
            return None
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            for row in data["invites"]:
                if str(row.get("code") or "") == target:
                    return self._invite_status(row, now_ts)
            return None

    def status(self) -> Dict[str, Any]:
        with self._lock, _MODULE_LOCK:
            data = self._load()
            now_ts = self._now_ts()
            active = [
                row for row in data["agents"]
                if not str(row.get("removedAt") or "")]
            online = [
                row for row in active
                if self._agent_status(row, now_ts) == STATUS_ONLINE]
            pending_invites = [
                row for row in data["invites"]
                if self._invite_status(row, now_ts) == "pending"]
            queued = sum(
                1 for row in data["tasks"]
                if str(row.get("status") or "") == "queued")
            running = sum(
                1 for row in data["tasks"]
                if str(row.get("status") or "") == "running")
            pending_results = sum(
                1 for row in data["tasks"]
                if str(row.get("status") or "") in ("completed", "failed")
                and not str(row.get("acknowledgedAt") or ""))
            return {
                "ok": True,
                "agents": len(active),
                "onlineAgents": len(online),
                "invites": len(data["invites"]),
                "pendingInvites": len(pending_invites),
                "tasks": len(data["tasks"]),
                "queuedTasks": queued,
                "runningTasks": running,
                "pendingResults": pending_results,
            }


# ---------------------------------------------------------------- a2a
A2A_CARD_PATH = "/.well-known/agent-card.json"
A2A_ROUTE = "/a2a"
A2A_UNAUTHORIZED_MESSAGE = "unauthorized: 需要有效的 A2A key"
A2A_STATE_MAP = {
    "queued": "submitted",
    "running": "working",
    "completed": "completed",
    "failed": "failed",
}


def to_a2a_task(task: Any) -> Dict[str, Any]:
    """Render a stored task as an A2A Task object."""
    row = task if isinstance(task, dict) else {}
    task_id = str(row.get("id") or "")
    state = A2A_STATE_MAP.get(str(row.get("status") or ""), "submitted")
    timestamp = (
        str(row.get("completedAt") or "")
        or str(row.get("claimedAt") or "")
        or str(row.get("createdAt") or "")
    )
    context_id = str(row.get("a2aContextId") or "").strip()
    if not context_id:
        context_id = "ctx-" + (task_id.split("-")[-1] if task_id else "")
    prompt = row.get("prompt")
    prompt_text = (
        prompt if isinstance(prompt, str)
        else ("" if prompt is None else str(prompt)))
    message_id = "msg-" + (
        task_id.split("-")[-1] if task_id else "unknown")
    raw_result = row.get("result")
    result = raw_result if isinstance(raw_result, dict) else None
    artifacts: List[Dict[str, Any]] = []
    if result is not None:
        output_text = str(result.get("output") or "")
        artifacts.append({
            "artifactId": task_id + "-output",
            "name": "output",
            "description": "外部 Agent 输出",
            "parts": [{"kind": "text", "text": output_text[:MAX_OUTPUT]}],
        })
    status: Dict[str, Any] = {
        "state": state,
        "timestamp": timestamp,
        "message": None,
    }
    if state == "failed":
        failure_output = result.get("output") if result is not None else None
        failure_text = str(failure_output or "任务失败")
        status["message"] = {
            "role": "agent",
            "parts": [{"kind": "text", "text": failure_text[:2000]}],
        }
    return {
        "id": task_id,
        "kind": "task",
        "contextId": context_id,
        "status": status,
        "history": [{
            "role": "user",
            "messageId": message_id,
            "parts": [{"kind": "text", "text": prompt_text}],
        }],
        "artifacts": artifacts,
    }


_a2a_task = to_a2a_task


# --------------------------------------------------------------- http
class _ExternalHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class _ExternalRequestHandler(BaseHTTPRequestHandler):
    server_version = "AgentOfficeExternalAgents/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A002
        # Never log request paths or headers: they can contain invite codes
        # and bearer tokens.
        return

    @property
    def store(self) -> ExternalAgentStore:
        return getattr(self.server, "store")

    @property
    def script_path(self) -> Path:
        return getattr(self.server, "script_path")

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except OSError:
            pass

    def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send(status, body, "application/json")

    def _send_text(self, status: int, text: str,
                   content_type: str = "text/plain; charset=utf-8") -> None:
        self._send(status, text.encode("utf-8"), content_type)

    def _not_found(self) -> None:
        self._send_json(404, {"error": "接口不存在", "code": "not_found"})

    def _bearer_token(self) -> str:
        header = (self.headers.get("Authorization") or "").strip()
        parts = header.split()
        if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1]:
            return parts[1]
        raise ExternalAgentError(
            "未授权：缺少有效的访问令牌", "unauthorized", 401)

    def _read_json(self) -> Dict[str, Any]:
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length or 0)
        except (TypeError, ValueError):
            raise ExternalAgentError(
                "请求体长度无效", "bad_request", 400)
        if length < 0 or length > MAX_BODY_BYTES:
            raise ExternalAgentError(
                "请求体过大或无效", "bad_request", 400)
        raw = self.rfile.read(length) if length > 0 else b""
        if not raw:
            raise ExternalAgentError(
                "请求体不能为空", "invalid_json", 400)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise ExternalAgentError(
                "请求体不是合法 JSON", "invalid_json", 400)
        if not isinstance(data, dict):
            raise ExternalAgentError(
                "请求体必须是 JSON 对象", "invalid_json", 400)
        return data

    def _request_host(self) -> str:
        host = (self.headers.get("Host") or "").strip()
        if host and all(
                ch.isalnum() or ch in ".:-[]_%" for ch in host):
            return host
        address = self.server.server_address
        host_part = str(address[0] or "")
        if host_part in ("", "0.0.0.0", "::"):
            host_part = "127.0.0.1"
        if ":" in host_part and not host_part.startswith("["):
            host_part = "[" + host_part + "]"
        return "%s:%d" % (host_part, int(address[1]))

    def _public_base(self) -> str:
        request_host = self._request_host()
        getter = getattr(self.server, "public_base_getter", None)
        if callable(getter):
            try:
                public = getter()
            except Exception:
                public = None
            if (isinstance(public, str)
                    and public.strip().lower().startswith(
                        ("http://", "https://"))):
                public = public.strip()
                try:
                    public_host = urlsplit(public).hostname
                    request_hostname = urlsplit(
                        "http://" + request_host).hostname
                except ValueError:
                    public_host = request_hostname = None
                if (public_host is not None and request_hostname is not None
                        and public_host.lower() == request_hostname.lower()):
                    return public.rstrip("/")
        raw_proto = (self.headers.get("X-Forwarded-Proto") or "")
        proto = raw_proto.split(",", 1)[0].strip().lower()
        if proto not in ("http", "https"):
            proto = "http"
        return proto + "://" + request_host

    def _a2a_authorized(self) -> bool:
        try:
            expected = self.store.a2a_key()
        except Exception:
            return False
        expected_bytes = expected.encode("utf-8")
        candidates: List[str] = []
        query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
        for value in query.get("key") or []:
            text = str(value).strip()
            if text:
                candidates.append(text)
        header = (self.headers.get("Authorization") or "").strip()
        parts = header.split()
        if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1]:
            candidates.append(parts[1].strip())
        for candidate in candidates:
            if hmac.compare_digest(
                    candidate.encode("utf-8"), expected_bytes):
                return True
        return False

    def _a2a_result(self, request_id: Any, result: Any) -> None:
        self._send_json(200, {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": result,
        })

    def _a2a_error(self, request_id: Any, code: int, message: str,
                   status: int = 200) -> None:
        self._send_json(status, {
            "jsonrpc": "2.0",
            "id": request_id,
            "error": {"code": int(code), "message": str(message)},
        })

    def _handle_agent_card(self) -> None:
        base = self._public_base()
        card = {
            "name": "Agent Office External Agent",
            "description": (
                "Agent Office 外部 Agent 协作入口：把任务交给已接入的外部 Agent "
                "执行并回传文本结果"),
            "url": base + A2A_ROUTE + "?key=" + self.store.a2a_key(),
            "version": "1.0.0",
            "protocolVersion": "0.3.0",
            "capabilities": {
                "streaming": False,
                "pushNotifications": False,
                "stateTransitionHistory": False,
            },
            "defaultInputModes": ["text/plain"],
            "defaultOutputModes": ["text/plain"],
            "skills": [{
                "id": "external-agent-task",
                "name": "外部 Agent 任务",
                "description": "把一段任务说明交给已接入的外部 Agent 执行并返回文本结果",
                "tags": ["agent-office", "external-agent", "text"],
            }],
        }
        self._send_json(200, card)

    def _handle_a2a(self) -> None:
        if not self._a2a_authorized():
            self._a2a_error(
                None, -32001, A2A_UNAUTHORIZED_MESSAGE, status=401)
            return
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length or 0)
        except (TypeError, ValueError):
            self._a2a_error(None, -32700, "Parse error")
            return
        if length < 0 or length > MAX_BODY_BYTES:
            self._a2a_error(None, -32700, "Parse error")
            return
        raw = self.rfile.read(length) if length > 0 else b""
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            self._a2a_error(None, -32700, "Parse error")
            return
        if not isinstance(payload, dict):
            self._a2a_error(None, -32600, "Invalid Request")
            return
        request_id = payload.get("id") if "id" in payload else None
        method = payload.get("method")
        if not isinstance(method, str) or not method.strip():
            self._a2a_error(request_id, -32600, "Invalid Request")
            return
        method = method.strip()
        params = payload.get("params")
        if not isinstance(params, dict):
            params = {}
        if method == "message/send":
            self._handle_a2a_message_send(request_id, params)
            return
        if method == "tasks/get":
            self._handle_a2a_tasks_get(request_id, params)
            return
        self._a2a_error(request_id, -32601, "Method not found: " + method)

    def _handle_a2a_message_send(self, request_id: Any,
                                 params: Dict[str, Any]) -> None:
        message = params.get("message")
        message = message if isinstance(message, dict) else {}
        parts = message.get("parts")
        texts: List[str] = []
        if isinstance(parts, list):
            for part in parts:
                if not isinstance(part, dict):
                    continue
                kind = part.get("kind")
                if kind is None:
                    kind = part.get("type")
                if kind != "text":
                    continue
                text = part.get("text")
                if text is None:
                    continue
                texts.append(text if isinstance(text, str) else str(text))
        prompt = "\n".join(texts).strip()
        if not prompt:
            self._a2a_error(request_id, -32602, "message.parts 不能为空")
            return
        if len(prompt) > MAX_PROMPT:
            self._a2a_error(request_id, -32602, "任务说明不能超过 8000 字")
            return
        metadata = params.get("metadata")
        metadata = metadata if isinstance(metadata, dict) else {}
        requested_agent = metadata.get("agentId")
        requested_id = (
            str(requested_agent).strip()
            if requested_agent is not None else "")
        agents = self.store.list_agents().get("agents") or []
        chosen: Optional[Dict[str, Any]] = None
        if requested_id:
            for row in agents:
                if str(row.get("id") or "") == requested_id:
                    chosen = row
                    break
            if chosen is None:
                self._a2a_error(request_id, -32002, "外部 Agent 不存在或不可用")
                return
        else:
            for row in agents:
                if str(row.get("status") or "") == STATUS_ONLINE:
                    chosen = row
                    break
            if chosen is None and agents:
                chosen = agents[0]
            if chosen is None:
                self._a2a_error(request_id, -32002, "没有已接入的外部 Agent")
                return
        agent_id = str(chosen.get("id") or "")
        try:
            created = self.store.create_task(agent_id, {"prompt": prompt})
        except ExternalAgentError as exc:
            self._a2a_error(request_id, -32000, exc.message)
            return
        task = created.get("task") if isinstance(created, dict) else None
        task = dict(task) if isinstance(task, dict) else {}
        task_id = str(task.get("id") or "")
        raw_context = params.get("contextId")
        if isinstance(raw_context, str) and raw_context.strip():
            context_id = raw_context.strip()
        else:
            context_id = "ctx-" + task_id[-8:]
        updated = self.store.set_task_a2a_context(task_id, context_id)
        if isinstance(updated, dict):
            task = updated
        else:
            task["a2aContextId"] = context_id
        self._a2a_result(request_id, to_a2a_task(task))

    def _handle_a2a_tasks_get(self, request_id: Any,
                              params: Dict[str, Any]) -> None:
        raw_id = params.get("id")
        if raw_id is None or (isinstance(raw_id, str) and not raw_id.strip()):
            raw_id = params.get("taskId")
        if raw_id is None or (isinstance(raw_id, str) and not raw_id.strip()):
            self._a2a_error(request_id, -32602, "缺少任务 id")
            return
        task = self.store.get_task(str(raw_id).strip())
        if task is None:
            self._a2a_error(request_id, -32001, "Task not found")
            return
        self._a2a_result(request_id, to_a2a_task(task))

    def _handle_join(self, path: str) -> None:
        match = JOIN_ROUTE_RE.match(path)
        if not match:
            self._not_found()
            return
        code = unquote(match.group(1))
        state = self.store.join_code_state(code)
        if state is None:
            self._send_text(404, "接入码不存在")
            return
        if state != "pending":
            self._send_text(410, JOIN_GONE_MESSAGE)
            return
        try:
            script = self.script_path.read_text(encoding="utf-8")
        except OSError:
            self._send_text(404, "连接器脚本不存在")
            return
        base = self._public_base()
        content = script.replace(
            "__AO_JOIN_BASE__", base).replace("__AO_JOIN_CODE__", code)
        self._send(200, content.encode("utf-8"),
                   "text/x-python; charset=utf-8")

    def _handle(self, method: str) -> None:
        try:
            path = urlsplit(self.path).path
            if method == "GET" and path == A2A_CARD_PATH:
                self._handle_agent_card()
                return
            if method == "POST" and path == A2A_ROUTE:
                self._handle_a2a()
                return
            if method == "GET" and path.startswith("/join/"):
                self._handle_join(path)
                return
            if method == "POST" and path == "/api/claim":
                body = self._read_json()
                result = self.store.claim_invite(
                    str(body.get("code") or ""), body)
                self._send_json(200, result)
                return
            if method == "POST" and path == "/api/heartbeat":
                token = self._bearer_token()
                agent = self.store.authenticate(token)
                result = self.store.heartbeat(
                    str(agent.get("id") or ""), token)
                self._send_json(200, result)
                return
            if method == "GET" and path == "/api/tasks":
                token = self._bearer_token()
                agent = self.store.authenticate(token)
                result = self.store.poll_tasks(
                    str(agent.get("id") or ""), token)
                self._send_json(200, result)
                return
            match = TASK_ROUTE_RE.match(path)
            if method == "POST" and match:
                task_id = unquote(match.group(1))
                action = match.group(2)
                token = self._bearer_token()
                agent = self.store.authenticate(token)
                agent_id = str(agent.get("id") or "")
                if action == "claim":
                    result = self.store.claim_task(
                        agent_id, token, task_id)
                else:
                    body = self._read_json()
                    result = self.store.submit_result(
                        agent_id, token, task_id, body)
                self._send_json(200, result)
                return
            self._not_found()
        except ExternalAgentError as exc:
            self._send_json(exc.status,
                            {"error": exc.message, "code": exc.code})
        except Exception:
            try:
                self._send_json(500, {
                    "error": "服务器内部错误",
                    "code": "internal_error",
                })
            except Exception:
                pass

    def do_GET(self) -> None:
        self._handle("GET")

    def do_POST(self) -> None:
        self._handle("POST")

    def _unsupported(self) -> None:
        self._not_found()

    do_PUT = _unsupported
    do_DELETE = _unsupported
    do_PATCH = _unsupported
    do_OPTIONS = _unsupported


class ExternalAgentServer:
    """Standalone threading HTTP server exposing ``/join`` and ``/api/*``."""

    def __init__(self, store: ExternalAgentStore, host: str = "0.0.0.0",
                 port: int = 8790, script_path: Any = None,
                 public_base_getter: Optional[Callable[[], Any]] = None) -> None:
        self.store = store
        self.host = str(host or "0.0.0.0")
        self._requested_port = int(port)
        self.port = int(port)
        self.script_path = (
            Path(script_path) if script_path is not None
            else Path(__file__).resolve().parent / DEFAULT_SCRIPT_NAME)
        self.public_base_getter = public_base_getter
        self._server: Optional[_ExternalHTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self._lock = threading.RLock()

    @property
    def running(self) -> bool:
        thread = self._thread
        return (self._server is not None and thread is not None
                and thread.is_alive())

    @property
    def base_url(self) -> str:
        return "http://%s:%d" % (self.host, self.port)

    def status(self) -> Dict[str, Any]:
        return {
            "running": self.running,
            "host": self.host,
            "port": self.port,
            "baseUrl": self.base_url,
        }

    def start(self) -> Tuple[str, int]:
        with self._lock:
            if (self._server is not None and self._thread is not None
                    and self._thread.is_alive()):
                return (self.host, int(self._server.server_address[1]))
            httpd = _ExternalHTTPServer(
                (self.host, self._requested_port), _ExternalRequestHandler)
            setattr(httpd, "store", self.store)
            setattr(httpd, "script_path", self.script_path)
            setattr(httpd, "public_base_getter", self.public_base_getter)
            actual_port = int(httpd.server_address[1])
            thread = threading.Thread(
                target=httpd.serve_forever,
                kwargs={"poll_interval": 0.1},
                name="external-agents-http",
                daemon=True)
            thread.start()
            self.port = actual_port
            self._server = httpd
            self._thread = thread
            return (self.host, actual_port)

    def stop(self) -> None:
        with self._lock:
            httpd = self._server
            thread = self._thread
            self._server = None
            self._thread = None
            if httpd is not None:
                try:
                    httpd.shutdown()
                except Exception:
                    pass
                try:
                    httpd.server_close()
                except Exception:
                    pass
            if (thread is not None and thread.is_alive()
                    and thread is not threading.current_thread()):
                try:
                    thread.join(timeout=2.0)
                except Exception:
                    pass
