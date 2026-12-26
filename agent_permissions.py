#!/usr/bin/env python3
"""Scoped permission rules, deterministic risk classification and audit log.

Used by the main-session owner (auto-allow) and the bridge HTTP API
(rule management / audit read). The store is a small 0600 JSON file guarded
by a thread lock plus an advisory file lock so multiple session owners and the
bridge can append rules/audit entries safely.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

try:  # POSIX advisory lock; best-effort on other platforms
    import fcntl
except Exception:  # pragma: no cover
    fcntl = None  # type: ignore

SCOPES = ("once", "session", "project", "user")
PERSISTENT_SCOPES = ("session", "project", "user")
RISKS = ("low", "medium", "high")
RISK_RANK = {"low": 0, "medium": 1, "high": 2}
RISK_SCOPES = {
    "low": ("once", "session", "project", "user"),
    "medium": ("once", "session", "project"),
    "high": ("once",),
}
TOOL_SCOPE_SUFFIX = ":*"
MAX_RULES = 500
MAX_AUDIT = 8000
READ_ONLY_TOOLS = {
    "read", "glob", "grep", "ls", "list", "todowrite", "notebookread",
    "webfetch", "websearch", "think",
}
TOOL_KEY_ALIASES = {
    "bash": "Bash", "shell": "Bash", "exec": "Bash",
    "edit": "Edit", "multiedit": "Edit", "write": "Write",
    "read": "Read", "glob": "Glob", "grep": "Grep",
    "ls": "LS", "notebookedit": "NotebookEdit",
    "notebookread": "NotebookRead", "webfetch": "WebFetch",
    "websearch": "WebSearch", "task": "Task", "todowrite": "TodoWrite",
}
SENSITIVE_NAMES = {
    ".env", "providers.json", "id_rsa", "id_ed25519", "id_ecdsa",
    "credentials.json", "auth.json", "browser-session.token",
}
SENSITIVE_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".keystore")
SHELL_HIGH_RULES = (
    r"\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r|\brm\s+-rf\b",
    r"\bsudo\b", r"\bdoas\b", r"\bmkfs\b", r"\bdd\s+if=",
    r"\bgit\s+push\b[^\n]*(--force|\s-f\b)",
    r"\b(curl|wget)\b[^\n]*\|\s*(sh|bash|zsh)\b",
    r"\bchmod\s+(-R\s+)?777\b", r"\bchown\s+-R\b",
    r"\b(shutdown|reboot|halt)\b", r">\s*/dev/",
    r"\bkill\s+-9\s+1\b", r":\(\)\s*\{\s*:\|:&",
)
SHELL_HIGH_RE = [re.compile(pattern, re.IGNORECASE) for pattern in SHELL_HIGH_RULES]


class PermissionRuleError(RuntimeError):
    def __init__(self, message: str, code: str = "bad_request",
                 status: int = 400) -> None:
        super().__init__(str(message))
        self.code = str(code or "bad_request")
        self.status = int(status)


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def normalize_tool_key(tool_name: Any) -> str:
    raw = str(tool_name or "").strip()
    if not raw:
        return "Tool"
    lowered = raw.lower()
    if lowered in TOOL_KEY_ALIASES:
        return TOOL_KEY_ALIASES[lowered]
    return raw[:80]


def tool_scope_resource_key(tool_key: Any) -> str:
    """Tool-wide resource key used by Bash session/project allow rules."""
    return normalize_tool_key(tool_key) + TOOL_SCOPE_SUFFIX


def _is_tool_scope_key(resource_key: Any, tool_key: str) -> bool:
    return str(resource_key or "") == tool_key + TOOL_SCOPE_SUFFIX


def _hash_text(value: str) -> str:
    return hashlib.sha256(str(value or "").encode("utf-8")).hexdigest()


def _compact(value: Any, limit: int = 160) -> str:
    text = " ".join(str(value or "").split())
    return text if len(text) <= limit else text[:limit - 1] + "…"


def _normalize_path(raw: str, workspace_path: str = "") -> str:
    path = os.path.expanduser(str(raw or "").strip())
    if not path:
        return ""
    if not os.path.isabs(path) and workspace_path:
        path = os.path.join(workspace_path, path)
    path = os.path.abspath(path)
    try:
        real_workspace = os.path.realpath(workspace_path) if workspace_path else ""
        if real_workspace and os.path.exists(path):
            path = os.path.realpath(path)
    except OSError:
        pass
    return os.path.normpath(path)


def _is_inside(path: str, workspace_path: str) -> bool:
    if not workspace_path or not path:
        return True
    root = _normalize_path(workspace_path)
    candidate = _normalize_path(path)
    try:
        return os.path.commonpath([root, candidate]) == root
    except ValueError:
        return False


def _is_sensitive_path(path: str) -> bool:
    parts = [part for part in str(path or "").split(os.sep) if part]
    if any(part in (".ssh", ".gnupg", ".aws") for part in parts):
        return True
    name = parts[-1].lower() if parts else ""
    if name in SENSITIVE_NAMES or name.startswith(".env."):
        return True
    return any(name.endswith(suffix) for suffix in SENSITIVE_SUFFIXES)


def classify_request(tool_name: Any, tool_input: Any,
                     workspace_path: str = "") -> Dict[str, Any]:
    """Deterministically classify one permission request (no LLM)."""
    tool_key = normalize_tool_key(tool_name)
    payload = tool_input if isinstance(tool_input, dict) else {}
    raw_path = ""
    for key in ("file_path", "path", "notebook_path", "target_file"):
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            raw_path = value.strip()
            break
    command = payload.get("command") or payload.get("cmd") or ""
    if not isinstance(command, str):
        command = json.dumps(command, ensure_ascii=False, default=str)

    if raw_path:
        normalized = _normalize_path(raw_path, workspace_path)
        inside = _is_inside(normalized, workspace_path)
        sensitive = _is_sensitive_path(normalized)
        if not inside or sensitive:
            risk = "high"
        elif tool_key.lower() in READ_ONLY_TOOLS:
            risk = "low"
        else:
            risk = "medium"
        resource_key = tool_key + ":" + normalized
        resource_label = tool_key + " · " + _compact(normalized, 140)
    elif command:
        command_text = " ".join(command.split())
        lowered = command_text.lower()
        high = any(regex.search(lowered) for regex in SHELL_HIGH_RE)
        if high:
            risk = "high"
        elif tool_key.lower() in READ_ONLY_TOOLS:
            risk = "low"
        else:
            risk = "medium"
        resource_key = "%s:cmd:%s" % (
            tool_key, _hash_text(command_text)[:32])
        resource_label = tool_key + " · " + _compact(command_text, 140)
    else:
        try:
            canonical = json.dumps(
                payload, ensure_ascii=False, sort_keys=True, default=str)
        except Exception:
            canonical = str(payload)
        risk = "low" if tool_key.lower() in READ_ONLY_TOOLS else "medium"
        resource_key = "%s:input:%s" % (
            tool_key, _hash_text(canonical)[:32])
        resource_label = tool_key + " · " + _compact(canonical, 140)

    return {
        "toolKey": tool_key,
        "resourceKey": resource_key,
        "resourceLabel": resource_label,
        "risk": risk,
        "allowedScopes": list(RISK_SCOPES[risk]),
    }


def _atomic_write_json(path: Path, payload: Dict[str, Any]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(str(path.parent), 0o700)
    except OSError:
        pass
    fd, tmp = tempfile.mkstemp(prefix="." + path.name + ".", dir=str(path.parent))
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


def _entry_hash(entry: Dict[str, Any]) -> str:
    body = {key: value for key, value in entry.items() if key != "hash"}
    return _hash_text(json.dumps(
        body, ensure_ascii=False, sort_keys=True, separators=(",", ":")))


class PermissionStore:
    def __init__(self, state_dir: Any) -> None:
        self.state_dir = Path(state_dir).expanduser()
        self.path = self.state_dir / "agent-permissions.json"
        self.settings_path = (
            self.state_dir / "agent-permissions-settings.json")
        self.lock_path = self.state_dir / "agent-permissions.lock"
        self._thread_lock = threading.RLock()

    @contextmanager
    def _locked(self):
        with self._thread_lock:
            try:
                self.state_dir.mkdir(parents=True, exist_ok=True)
                try:
                    os.chmod(str(self.state_dir), 0o700)
                except OSError:
                    pass
                lock_fd = os.open(
                    str(self.lock_path), os.O_CREAT | os.O_RDWR, 0o600)
            except OSError:
                lock_fd = -1
            try:
                if lock_fd >= 0 and fcntl is not None:
                    try:
                        fcntl.flock(lock_fd, fcntl.LOCK_EX)
                    except OSError:
                        pass
                yield
            finally:
                if lock_fd >= 0:
                    if fcntl is not None:
                        try:
                            fcntl.flock(lock_fd, fcntl.LOCK_UN)
                        except OSError:
                            pass
                    try:
                        os.close(lock_fd)
                    except OSError:
                        pass

    def _load(self) -> Dict[str, Any]:
        data: Any = None
        try:
            with open(self.path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
        except Exception:
            data = None
        if not isinstance(data, dict):
            data = {}
        rules = data.get("rules") if isinstance(data.get("rules"), list) else []
        audit = data.get("audit") if isinstance(data.get("audit"), list) else []
        raw_settings = data.get("settings")
        auto_allow_all = False
        if (isinstance(raw_settings, dict) and
                isinstance(raw_settings.get("autoAllowAll"), bool)):
            auto_allow_all = raw_settings["autoAllowAll"]
        return {
            "version": 1,
            "rules": [row for row in rules if isinstance(row, dict)],
            "audit": [row for row in audit if isinstance(row, dict)],
            "settings": {"autoAllowAll": auto_allow_all},
        }

    def _save(self, data: Dict[str, Any]) -> None:
        _atomic_write_json(self.path, data)

    def _append_audit_locked(self, data: Dict[str, Any], session_id: str,
                             event: str, workspace_id: str = "",
                             **fields: Any) -> Dict[str, Any]:
        audit = data.setdefault("audit", [])
        prev_hash = str(audit[-1].get("hash") or "genesis") if audit else "genesis"
        seq = max(
            [int(row.get("seq") or 0) for row in audit] or [0]) + 1
        entry: Dict[str, Any] = {
            "seq": seq,
            "ts": now_iso(),
            "auditId": "aud-" + secrets.token_hex(6),
            "sessionId": str(session_id or ""),
            "workspaceId": str(workspace_id or ""),
            "event": str(event or ""),
            "prevHash": prev_hash,
        }
        for key, value in fields.items():
            if value is None or value == "":
                continue
            entry[key] = value
        entry["hash"] = _entry_hash(entry)
        audit.append(entry)
        if len(audit) > MAX_AUDIT:
            data["audit"] = audit[-MAX_AUDIT:]
        return entry

    def _load_settings_locked(self) -> bool:
        """Read the global switch from its dedicated settings file.

        Settings live in their own file (not inside agent-permissions.json)
        so long-lived host processes still running an older release, whose
        store rewrites agent-permissions.json without a ``settings`` key,
        cannot silently reset the master switch. A legacy embedded
        ``settings`` object is honoured only while the dedicated file does
        not exist yet.
        """
        try:
            with open(self.settings_path, "r", encoding="utf-8") as handle:
                raw = json.load(handle)
        except Exception:
            raw = None
        if isinstance(raw, dict):
            value = raw.get("autoAllowAll")
            return value if isinstance(value, bool) else False
        try:
            exists = self.settings_path.exists()
        except OSError:
            exists = False
        if exists:
            return False
        legacy = self._load().get("settings")
        value = legacy.get("autoAllowAll") if isinstance(legacy, dict) else None
        return value if isinstance(value, bool) else False

    def _save_settings_locked(self, enabled: bool) -> None:
        _atomic_write_json(self.settings_path,
                           {"version": 1, "autoAllowAll": bool(enabled)})

    def get_settings(self) -> Dict[str, Any]:
        with self._locked():
            enabled = self._load_settings_locked()
        return {"autoAllowAll": enabled}

    def auto_allow_all(self) -> bool:
        """Whether the global auto-allow switch is currently on."""
        return bool(self.get_settings().get("autoAllowAll"))

    def set_auto_allow_all(self, enabled: bool,
                           actor: str = "user") -> Dict[str, Any]:
        enabled = bool(enabled)
        with self._locked():
            changed = self._load_settings_locked() != enabled
            self._save_settings_locked(enabled)
            if changed:
                data = self._load()
                data["settings"] = {"autoAllowAll": enabled}
                self._append_audit_locked(
                    data, "", "auto_allow_all",
                    autoAllowAll=("on" if enabled else "off"),
                    actor=_compact(actor or "user", 80))
                self._save(data)
        return {"autoAllowAll": enabled}

    def list_rules(self, session_id: str = "",
                   workspace_id: str = "") -> List[Dict[str, Any]]:
        with self._locked():
            data = self._load()
        out: List[Dict[str, Any]] = []
        for rule in data["rules"]:
            scope = str(rule.get("scope") or "")
            if scope == "user":
                out.append(dict(rule))
            elif scope == "project" and workspace_id and str(
                    rule.get("workspaceId") or "") == str(workspace_id):
                out.append(dict(rule))
            elif scope == "session" and session_id and str(
                    rule.get("sessionId") or "") == str(session_id):
                out.append(dict(rule))
        out.sort(key=lambda row: str(row.get("createdAt") or ""), reverse=True)
        return out

    def match_rule(self, session_id: str, workspace_id: str, tool_key: str,
                   resource_key: str, action: str = "allow",
                   risk: str = "") -> Optional[Dict[str, Any]]:
        """Find the most specific rule for a request.

        Exact resource rules always win. Tool-scoped allow rules
        (``<toolKey>:*``, used for Bash so a session/project approval is not
        tied to one exact command string) only match when the caller supplies
        the request risk and it does not exceed the rule's risk, so high-risk
        commands always come back to the user.
        """
        rules = self.list_rules(
            session_id=session_id, workspace_id=workspace_id)
        order = {"session": 0, "project": 1, "user": 2}
        tool_key = normalize_tool_key(tool_key)
        resource_key = str(resource_key or "")
        requested_risk = str(risk or "").strip().lower()
        requested_rank = RISK_RANK.get(requested_risk)
        candidates = []
        for rule in rules:
            if str(rule.get("action") or "") != action:
                continue
            if str(rule.get("toolKey") or "") != tool_key:
                continue
            rule_resource = str(rule.get("resourceKey") or "")
            if rule_resource == resource_key:
                candidates.append((0, rule))
                continue
            if (action != "allow" or
                    not _is_tool_scope_key(rule_resource, tool_key)):
                continue
            if requested_rank is None:
                continue
            rule_rank = RISK_RANK.get(
                str(rule.get("risk") or "medium").lower(), 1)
            if requested_rank <= rule_rank:
                candidates.append((1, rule))
        if not candidates:
            return None
        candidates.sort(key=lambda item: (
            item[0], order.get(str(item[1].get("scope")), 9)))
        return candidates[0][1]

    def create_rule(self, scope: str, action: str, tool_key: str,
                    resource_key: str, resource_label: str = "",
                    session_id: str = "", workspace_id: str = "",
                    risk: str = "medium", created_by: str = "user") -> Dict[str, Any]:
        scope = str(scope or "session").strip().lower()
        action = str(action or "allow").strip().lower()
        risk = str(risk or "medium").strip().lower()
        if scope not in PERSISTENT_SCOPES:
            raise PermissionRuleError(
                "scope must be session, project or user", "bad_scope", 400)
        if action not in ("allow", "deny"):
            raise PermissionRuleError(
                "action must be allow or deny", "bad_action", 400)
        if risk not in RISKS:
            risk = "medium"
        if scope not in RISK_SCOPES[risk]:
            raise PermissionRuleError(
                "high-risk requests can only be allowed once",
                "scope_not_allowed", 400)
        if scope == "session" and not session_id:
            raise PermissionRuleError(
                "session scope requires sessionId", "bad_scope", 400)
        if scope == "project" and not workspace_id:
            raise PermissionRuleError(
                "project scope requires workspaceId", "bad_scope", 400)
        tool_key = normalize_tool_key(tool_key)
        resource_key = str(resource_key or "").strip()
        if not resource_key:
            raise PermissionRuleError(
                "resourceKey is required", "resource_required", 400)

        def mutate(data: Dict[str, Any]) -> Dict[str, Any]:
            for rule in data["rules"]:
                if (rule.get("scope") == scope and
                        rule.get("action") == action and
                        rule.get("toolKey") == tool_key and
                        rule.get("resourceKey") == resource_key and
                        str(rule.get("sessionId") or "") == str(session_id or "") and
                        str(rule.get("workspaceId") or "") == str(workspace_id or "")):
                    return {"rule": dict(rule), "created": False}
            rule = {
                "id": "rule-" + secrets.token_hex(5),
                "scope": scope,
                "action": action,
                "toolKey": tool_key,
                "resourceKey": resource_key,
                "resourceLabel": _compact(resource_label or tool_key, 180),
                "workspaceId": str(workspace_id or ""),
                "sessionId": str(session_id or ""),
                "risk": risk,
                "createdAt": now_iso(),
                "createdBy": _compact(created_by or "user", 80),
                "expiresAt": "",
                "version": 1,
            }
            data["rules"].append(rule)
            if len(data["rules"]) > MAX_RULES:
                data["rules"] = data["rules"][-MAX_RULES:]
            self._append_audit_locked(
                data, session_id, "rule_created",
                workspace_id=workspace_id, ruleId=rule["id"],
                toolKey=tool_key, risk=risk, decision=action, scope=scope,
                resourceHash=_hash_text(resource_key)[:24],
                resourcePreview=rule["resourceLabel"])
            return {"rule": dict(rule), "created": True}

        with self._locked():
            data = self._load()
            result = mutate(data)
            if result["created"]:
                self._save(data)
            return result["rule"]

    def revoke_rule(self, rule_id: str, actor: str = "user") -> Dict[str, Any]:
        rule_id = str(rule_id or "").strip()
        if not rule_id:
            raise PermissionRuleError("ruleId is required", "rule_required", 400)

        def mutate(data: Dict[str, Any]) -> Dict[str, Any]:
            index = next((
                i for i, row in enumerate(data["rules"])
                if row.get("id") == rule_id), -1)
            if index < 0:
                raise PermissionRuleError("rule not found", "not_found", 404)
            rule = data["rules"].pop(index)
            self._append_audit_locked(
                data, str(rule.get("sessionId") or ""), "rule_revoked",
                workspace_id=str(rule.get("workspaceId") or ""),
                ruleId=rule_id, toolKey=str(rule.get("toolKey") or ""),
                risk=str(rule.get("risk") or ""),
                decision=str(rule.get("action") or ""),
                scope=str(rule.get("scope") or ""),
                resourceHash=_hash_text(str(rule.get("resourceKey") or ""))[:24],
                resourcePreview=str(rule.get("resourceLabel") or ""),
                by=_compact(actor or "user", 80))
            return rule

        with self._locked():
            data = self._load()
            rule = mutate(data)
            self._save(data)
        revoked = dict(rule)
        revoked["revoked"] = True
        return revoked

    def append_audit(self, session_id: str, event: str,
                     workspace_id: str = "", **fields: Any) -> Dict[str, Any]:
        with self._locked():
            data = self._load()
            entry = self._append_audit_locked(
                data, session_id, event, workspace_id=workspace_id, **fields)
            self._save(data)
            return entry

    def list_audit(self, session_id: str, limit: int = 50,
                   cursor: str = "") -> Dict[str, Any]:
        try:
            limit = max(1, min(200, int(limit or 50)))
        except (TypeError, ValueError):
            limit = 50
        with self._locked():
            data = self._load()
        rows = [
            dict(row) for row in data["audit"]
            if str(row.get("sessionId") or "") == str(session_id or "")
        ]
        rows.sort(key=lambda row: int(row.get("seq") or 0), reverse=True)
        if cursor:
            try:
                before = int(str(cursor).strip())
                rows = [row for row in rows if int(row.get("seq") or 0) < before]
            except (TypeError, ValueError):
                pass
        page = rows[:limit]
        next_cursor = ""
        if len(rows) > limit and page:
            next_cursor = str(page[-1].get("seq") or "")
        return {"entries": page, "nextCursor": next_cursor}

    def verify_chain(self) -> Dict[str, Any]:
        with self._locked():
            data = self._load()
        previous = "genesis"
        for index, row in enumerate(data["audit"]):
            if str(row.get("prevHash") or "") != previous:
                return {"ok": False, "count": len(data["audit"]),
                        "brokenAt": index + 1}
            if _entry_hash(row) != str(row.get("hash") or ""):
                return {"ok": False, "count": len(data["audit"]),
                        "brokenAt": index + 1}
            previous = str(row.get("hash") or "")
        return {"ok": True, "count": len(data["audit"]), "brokenAt": 0}
