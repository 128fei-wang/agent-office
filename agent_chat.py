#!/usr/bin/env python3
"""Bridge-side manager and HTTP routes for Agent Office main sessions."""
from __future__ import annotations

import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import unquote

SESSION_ID_RE = re.compile(r"^ags-[a-f0-9]{8,32}$")
REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{1,160}$")
MODEL_RE = re.compile(r"^[A-Za-z0-9._:/@+-]{0,120}$")
EFFORT_VALUES = ("low", "medium", "high", "xhigh", "max")
PERMISSION_MODES = ("supervised", "auto-edits", "auto")
SUPPORTED_AGENTS = ("claude", "codex")
ACTIVE_STATUSES = ("starting", "running", "waiting_permission", "idle")
MAX_EVENTS_RESPONSE = 1000
MAX_DIFF_PATCH = 120000
OWNER_START_TIMEOUT = 10.0

SYSTEM_PROMPT = (
    "你是 Agent Office 工作台主会话里的主 Agent。你直接负责用户当前打开的工作区，"
    "可以阅读代码、修改文件、运行命令和测试，并直接向用户汇报结果。"
    "请先阅读仓库中的 CLAUDE.md、AGENTS.md 等说明并遵守其中的规则。"
    "工作台会展示你的工具调用、改动与测试输出；需要用户确认的操作会由工作台弹出审批。"
    "不要执行 git push、删除重要文件或破坏性操作，除非用户明确要求。"
    "回答使用中文：先给结论，再给必要的改动说明与测试结果。"
)

_CONFIG: Dict[str, Any] = {
    "state_dir": None,
    "root": None,
    "local_agents": None,
    "workspace_getter": None,
    "redact": None,
    "bridge_url": None,
    "path_env": None,
}
_LOCK = threading.RLock()


class AgentChatError(RuntimeError):
    def __init__(self, message: str, code: str = "bad_request", status: int = 400) -> None:
        super().__init__(str(message))
        self.code = str(code or "bad_request")
        self.status = int(status)


class OwnerUnavailable(AgentChatError):
    def __init__(self, message: str = "会话宿主不可用") -> None:
        super().__init__(message, "owner_unavailable", 503)


def configure(
    state_dir: Any,
    root: Any,
    local_agents: Any = None,
    workspace_getter: Optional[Callable[[str], Any]] = None,
    redact: Optional[Callable[[Any], Any]] = None,
    bridge_url: Optional[Callable[[], str]] = None,
    path_env: Optional[Callable[[], str]] = None,
) -> None:
    _CONFIG["state_dir"] = Path(state_dir).expanduser()
    _CONFIG["root"] = Path(root).expanduser()
    _CONFIG["local_agents"] = local_agents
    _CONFIG["workspace_getter"] = workspace_getter
    _CONFIG["redact"] = redact
    _CONFIG["bridge_url"] = bridge_url
    _CONFIG["path_env"] = path_env


def _state_root() -> Path:
    base = _CONFIG.get("state_dir")
    if not base:
        raise AgentChatError("agent chat is not configured", "not_configured", 503)
    return Path(base) / "agent-sessions"


def _sessions_root(create: bool = False) -> Path:
    root = _state_root()
    if create:
        root.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(str(root), 0o700)
        except OSError:
            pass
    return root


def _session_dir(session_id: str) -> Path:
    if not SESSION_ID_RE.match(str(session_id or "")):
        raise AgentChatError("session not found", "not_found", 404)
    return _sessions_root() / session_id


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _redacted(value: Any) -> Any:
    redact = _CONFIG.get("redact")
    if callable(redact):
        try:
            return redact(value)
        except Exception:
            return value
    return value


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


def _read_json(path: Path) -> Optional[Dict[str, Any]]:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _write_session(record: Dict[str, Any]) -> None:
    directory = _session_dir(record["id"])
    _atomic_write_json(directory / "session.json", record)


def _read_session(session_id: str) -> Dict[str, Any]:
    directory = _session_dir(session_id)
    record = _read_json(directory / "session.json")
    if not record or record.get("id") != session_id:
        raise AgentChatError("session not found", "not_found", 404)
    return record


def _public_session(record: Dict[str, Any]) -> Dict[str, Any]:
    keys = (
        "id", "workspaceId", "workspaceName", "workspacePath", "title",
        "agentKind", "agentName", "model", "effort", "permissionMode",
        "status", "agentSessionId", "lastSeq", "queuedCount", "lastError",
        "ownerAlive", "createdAt", "updatedAt",
    )
    return {key: record.get(key) for key in keys if record.get(key) is not None}


def _local_agents_module() -> Any:
    module = _CONFIG.get("local_agents")
    if module is None:
        try:
            import local_agents as module  # type: ignore
        except Exception:
            module = None
    return module


def _agent_entries(force: bool = False) -> List[Dict[str, Any]]:
    module = _local_agents_module()
    if module is None:
        raise AgentChatError("local agent detection is unavailable", "no_local_agents", 503)
    try:
        rows = module.detect(force=bool(force), include_missing=True)
    except TypeError:
        rows = module.detect()
    except Exception as exc:
        raise AgentChatError("本机 Agent 检测失败: " + str(exc)[:200],
                             "detect_failed", 500)
    out: List[Dict[str, Any]] = []
    for wanted in SUPPORTED_AGENTS:
        entry = next((row for row in rows if str(row.get("id") or "").lower() == wanted), None)
        if entry is None:
            entry = {
                "id": wanted,
                "name": "Claude Code" if wanted == "claude" else "Codex CLI",
                "found": False,
                "available": False,
                "reason": "未检测到可执行文件",
            }
        found = bool(entry.get("found") and entry.get("executable"))
        available = bool(entry.get("available") and entry.get("versionOk", True))
        reason = str(entry.get("reason") or "")
        if not found:
            reason = ("未检测到 Claude Code（claude）。请先安装并登录后点击刷新检查。"
                      if wanted == "claude"
                      else "未检测到 Codex CLI（codex）。请先安装并登录后点击刷新检查。")
        elif not available and not reason:
            reason = "Agent CLI 无法正常运行，请检查安装与 Node/系统依赖。"
        capabilities = entry.get("capabilities") if isinstance(entry.get("capabilities"), dict) else {}
        modes = capabilities.get("permissionModes") or entry.get("permissionModes") or []
        out.append({
            "id": entry.get("id") or wanted,
            "name": entry.get("name") or wanted,
            "found": found,
            "available": available,
            "version": str(entry.get("version") or ""),
            "path": str(entry.get("path") or ""),
            "reason": reason,
            "supportsModel": bool(entry.get("supportsModel", True)),
            "supportsEffort": bool(entry.get("supportsEffort", False)),
            "supportedEfforts": list(entry.get("supportedEfforts") or []),
            "permissionModes": list(modes),
            "installHint": (
                "Claude Code 需本机安装并登录；Codex 需本机安装并登录。" if not found else ""),
        })
    return out


def _default_agent_kind(entries: List[Dict[str, Any]]) -> str:
    for row in entries:
        if row.get("available"):
            return str(row.get("id") or "")
    return ""


def _workspace_for(workspace_id: str) -> Dict[str, Any]:
    getter = _CONFIG.get("workspace_getter")
    workspace = None
    if callable(getter):
        try:
            workspace = getter(str(workspace_id or ""))
        except Exception:
            workspace = None
    if not isinstance(workspace, dict):
        raise AgentChatError("工作区不存在", "workspace_not_found", 404)
    path = str(workspace.get("path") or "").strip()
    if not path or not Path(path).is_dir():
        raise AgentChatError("工作区目录不存在或不可访问", "bad_workspace", 400)
    return workspace


def _path_env() -> str:
    path_fn = _CONFIG.get("path_env")
    parts: List[str] = []
    if callable(path_fn):
        try:
            parts.append(str(path_fn() or ""))
        except Exception:
            pass
    parts.append(str(os.environ.get("PATH") or ""))
    return os.pathsep.join([part for part in parts if part])


def _bridge_url() -> str:
    fn = _CONFIG.get("bridge_url")
    if callable(fn):
        try:
            return str(fn() or "") or "http://127.0.0.1:8787"
        except Exception:
            pass
    return "http://127.0.0.1:8787"


def _owner_path(session_dir: Path) -> Path:
    return session_dir / "owner.json"


def _owner_meta(session_dir: Path) -> Optional[Dict[str, Any]]:
    meta = _read_json(_owner_path(session_dir))
    if not meta or not meta.get("port") or not meta.get("token"):
        return None
    return meta


def _owner_pid_alive(meta: Dict[str, Any]) -> bool:
    try:
        pid = int(meta.get("pid") or 0)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def _owner_request(
    session_dir: Path,
    method: str,
    path: str,
    body: Optional[Dict[str, Any]] = None,
    timeout: float = 8.0,
) -> Dict[str, Any]:
    meta = _owner_meta(session_dir)
    if not meta:
        raise OwnerUnavailable("会话宿主未就绪")
    url = "http://127.0.0.1:%s%s" % (meta["port"], path)
    data = None
    headers = {"Authorization": "Bearer " + str(meta["token"])}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with opener.open(request, timeout=timeout) as response:
            raw = response.read().decode("utf-8", "replace")
            payload = json.loads(raw) if raw else {}
            return payload if isinstance(payload, dict) else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            payload = json.loads(raw) if raw else {}
        except Exception:
            payload = {}
        if isinstance(payload, dict) and payload.get("error"):
            raise AgentChatError(
                str(payload.get("error") or "会话操作失败"),
                str(payload.get("code") or "owner_error"),
                int(exc.code or 500),
            )
        raise AgentChatError("会话宿主返回错误（HTTP %s）" % exc.code,
                             "owner_error", int(exc.code or 500))
    except (urllib.error.URLError, OSError, TimeoutError, ValueError) as exc:
        raise OwnerUnavailable("会话宿主不可用: " + str(exc)[:160])


def _record_from_summary(record: Dict[str, Any], summary: Dict[str, Any]) -> None:
    if not isinstance(summary, dict):
        return
    if summary.get("status"):
        record["status"] = str(summary.get("status"))
    if "agentSessionId" in summary:
        record["agentSessionId"] = str(summary.get("agentSessionId") or "")
    if summary.get("lastSeq") is not None:
        record["lastSeq"] = int(summary.get("lastSeq") or 0)
    if summary.get("queuedCount") is not None:
        record["queuedCount"] = int(summary.get("queuedCount") or 0)
    if summary.get("lastError") is not None:
        record["lastError"] = str(summary.get("lastError") or "")
    record["ownerAlive"] = bool(summary.get("ownerAlive", True))
    if summary.get("updatedAt"):
        record["updatedAt"] = str(summary.get("updatedAt"))


def _events_from_disk(session_dir: Path) -> List[Dict[str, Any]]:
    path = session_dir / "events.jsonl"
    if not path.is_file():
        return []
    events: List[Dict[str, Any]] = []
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except Exception:
                    continue
                if isinstance(row, dict) and isinstance(row.get("seq"), int):
                    events.append(row)
    except OSError:
        return []
    events.sort(key=lambda row: int(row.get("seq") or 0))
    return events


def _apply_events_to_record(record: Dict[str, Any], events: List[Dict[str, Any]]) -> None:
    if events:
        record["lastSeq"] = max(int(record.get("lastSeq") or 0),
                                max(int(row.get("seq") or 0) for row in events))
        for row in reversed(events):
            if row.get("type") == "session_ready" and row.get("agentSessionId"):
                if not record.get("agentSessionId"):
                    record["agentSessionId"] = str(row.get("agentSessionId") or "")
                break
        for row in reversed(events):
            if row.get("type") == "status" and row.get("status"):
                record["status"] = str(row.get("status"))
                break
            if row.get("type") == "exited":
                break


def _refresh_record(record: Dict[str, Any]) -> Dict[str, Any]:
    session_dir = _session_dir(record["id"])
    meta = _owner_meta(session_dir)
    if meta:
        try:
            status_payload = _owner_request(session_dir, "GET", "/status", timeout=1.2)
            _record_from_summary(record, status_payload)
            record["ownerAlive"] = True
            _write_session(record)
            return record
        except (OwnerUnavailable, AgentChatError):
            record["ownerAlive"] = False
    else:
        record["ownerAlive"] = False
    # Owner unavailable: reconstruct the latest state from the event log.
    events = _events_from_disk(session_dir)
    if events:
        _apply_events_to_record(record, events)
        last_status = str(record.get("status") or "")
        if last_status in ACTIVE_STATUSES:
            record["status"] = "exited"
            record["lastError"] = "会话宿主已退出，可点击「恢复会话」继续。"
            record["updatedAt"] = _now_iso()
    elif record.get("status") in ACTIVE_STATUSES:
        record["status"] = "failed"
        record["lastError"] = record.get("lastError") or "会话未能启动，请查看编码配置后重试。"
    _write_session(record)
    return record


def _validate_model_effort(model: Any, effort: Any) -> Tuple[str, str]:
    model_text = str(model or "").strip()
    effort_text = str(effort or "").strip().lower()
    if model_text and not MODEL_RE.match(model_text):
        raise AgentChatError("模型名称包含不支持的字符", "invalid_model", 400)
    if effort_text and effort_text not in EFFORT_VALUES:
        raise AgentChatError("Effort 仅支持 " + " / ".join(EFFORT_VALUES),
                             "invalid_effort", 400)
    return model_text, effort_text


def _permission_mode(value: Any) -> str:
    mode = str(value or "").strip().lower() or "auto-edits"
    if mode not in PERMISSION_MODES:
        raise AgentChatError("不支持的权限模式", "invalid_permission_mode", 400)
    return mode


def _build_spec(
    record: Dict[str, Any],
    owner_token: str,
    resume_session_id: str = "",
) -> Dict[str, Any]:
    session_dir = _session_dir(record["id"])
    return {
        "version": 1,
        "sessionId": record["id"],
        "sessionDir": str(session_dir),
        "workspaceId": record.get("workspaceId") or "",
        "cwd": record.get("workspacePath") or "",
        "agentKind": record.get("agentKind") or "claude",
        "binary": record.get("_binary") or "",
        "model": record.get("model") or "",
        "effort": record.get("effort") or "",
        "permissionMode": record.get("permissionMode") or "auto-edits",
        "systemPrompt": SYSTEM_PROMPT,
        "ownerToken": owner_token,
        "resumeSessionId": resume_session_id or "",
        "bridgeUrl": _bridge_url(),
        "env": {
            "PATH": _path_env(),
            "AO_BRIDGE_URL": _bridge_url(),
            "AO_AGENT_SESSION_ID": record["id"],
        },
    }


def _spawn_owner(record: Dict[str, Any], resume_session_id: str = "") -> Dict[str, Any]:
    session_dir = _session_dir(record["id"])
    session_dir.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(str(session_dir), 0o700)
    except OSError:
        pass
    root = _CONFIG.get("root")
    if not root:
        raise AgentChatError("agent chat is not configured", "not_configured", 503)
    host_path = Path(root) / "agent_chat_host.py"
    if not host_path.is_file():
        raise AgentChatError("主会话运行时缺失（agent_chat_host.py）",
                             "runtime_missing", 500)
    token = secrets.token_urlsafe(24)
    spec = _build_spec(record, token, resume_session_id=resume_session_id)
    spec_path = session_dir / "owner-spec.json"
    _atomic_write_json(spec_path, spec)
    env = dict(os.environ)
    env["PATH"] = _path_env()
    env["AO_BRIDGE_URL"] = _bridge_url()
    log_path = session_dir / "owner.log"
    try:
        log_handle = open(log_path, "ab")
        try:
            os.chmod(str(log_path), 0o600)
        except OSError:
            pass
        proc = subprocess.Popen(
            [sys.executable, str(host_path), "--spec", str(spec_path)],
            cwd=str(root),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=log_handle,
            start_new_session=True,
        )
        log_handle.close()
        record["ownerPid"] = proc.pid
    except Exception as exc:
        raise AgentChatError("无法启动会话宿主: " + str(exc)[:200],
                             "owner_start_failed", 500)
    deadline = time.time() + OWNER_START_TIMEOUT
    while time.time() < deadline:
        meta = _owner_meta(session_dir)
        if meta and _owner_pid_alive(meta):
            return meta
        if proc.poll() is not None:
            break
        time.sleep(0.05)
    tail = ""
    try:
        raw = log_path.read_bytes()[-800:]
        tail = raw.decode("utf-8", "replace").strip()
    except OSError:
        tail = ""
    detail = ("会话宿主启动失败" + ("：" + tail[-300:] if tail else ""))
    record["status"] = "failed"
    record["lastError"] = detail
    record["updatedAt"] = _now_iso()
    record["ownerAlive"] = False
    _write_session(record)
    raise AgentChatError(detail, "owner_start_failed", 500)


def _create_session(body: Dict[str, Any]) -> Dict[str, Any]:
    workspace_id = str(body.get("workspaceId") or "").strip()
    if not workspace_id:
        raise AgentChatError("请选择工作区", "workspace_required", 400)
    workspace = _workspace_for(workspace_id)
    workspace_path = str(workspace.get("path") or "")
    workspace_name = str(workspace.get("name") or Path(workspace_path).name or "工作区")
    agent_kind = str(body.get("agentKind") or "").strip().lower()
    if agent_kind not in SUPPORTED_AGENTS:
        raise AgentChatError("请选择可用的主会话 Agent（Claude Code 或 Codex）",
                             "invalid_agent", 400)
    entries = _agent_entries(force=False)
    entry = next((row for row in entries if row.get("id") == agent_kind), None)
    if not entry or not entry.get("available"):
        reason = (entry or {}).get("reason") or "该 Agent 不可用"
        raise AgentChatError("Agent 不可用：" + str(reason), "agent_unavailable", 400)
    permission_mode = _permission_mode(body.get("permissionMode"))
    model, effort = _validate_model_effort(body.get("model"), body.get("effort"))
    if model and not entry.get("supportsModel", True):
        raise AgentChatError("该 Agent 不支持指定模型", "model_not_supported", 400)
    if effort:
        supported = [str(x) for x in (entry.get("supportedEfforts") or [])]
        if supported and effort not in supported:
            raise AgentChatError("该 Agent 不支持该 Effort 档位", "effort_not_supported", 400)
    title = str(body.get("title") or "").strip()[:120] or (workspace_name + " 主会话")
    with _LOCK:
        session_id = "ags-" + secrets.token_hex(6)
        directory = _session_dir(session_id)
        directory.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(str(directory), 0o700)
        except OSError:
            pass
        now = _now_iso()
        record: Dict[str, Any] = {
            "id": session_id,
            "workspaceId": workspace_id,
            "workspaceName": workspace_name,
            "workspacePath": workspace_path,
            "title": title,
            "agentKind": agent_kind,
            "agentName": str(entry.get("name") or agent_kind),
            "model": model,
            "effort": effort,
            "permissionMode": permission_mode,
            "status": "starting",
            "agentSessionId": "",
            "lastSeq": 0,
            "queuedCount": 0,
            "lastError": "",
            "ownerAlive": False,
            "createdAt": now,
            "updatedAt": now,
            "_binary": str(entry.get("path") or ""),
        }
        _write_session(record)
        _spawn_owner(record)
        try:
            status_payload = _owner_request(directory, "GET", "/status", timeout=2.0)
            _record_from_summary(record, status_payload)
        except (OwnerUnavailable, AgentChatError):
            pass
        record["ownerAlive"] = True
        record["updatedAt"] = _now_iso()
        _write_session(record)
        if record.get("status") == "failed":
            raise AgentChatError(
                str(record.get("lastError") or "Agent 启动失败"),
                "agent_start_failed", 502)
        return _public_session(record)


def _list_sessions(workspace_id: str = "") -> List[Dict[str, Any]]:
    root = _sessions_root()
    if not root.is_dir():
        return []
    sessions: List[Dict[str, Any]] = []
    for child in root.iterdir():
        if not child.is_dir() or not SESSION_ID_RE.match(child.name):
            continue
        record = _read_json(child / "session.json")
        if not record or record.get("id") != child.name:
            continue
        if workspace_id and str(record.get("workspaceId") or "") != workspace_id:
            continue
        try:
            record = _refresh_record(record)
        except AgentChatError:
            pass
        sessions.append(_public_session(record))
    sessions.sort(key=lambda row: str(row.get("updatedAt") or ""), reverse=True)
    return sessions


def _get_session(session_id: str) -> Dict[str, Any]:
    record = _read_session(session_id)
    record = _refresh_record(record)
    return _public_session(record)


def _events_for(session_id: str, since: int) -> Dict[str, Any]:
    record = _read_session(session_id)
    session_dir = _session_dir(session_id)
    since = max(0, int(since))
    try:
        payload = _owner_request(
            session_dir, "GET", "/events?since=%d&limit=%d" % (since, MAX_EVENTS_RESPONSE),
            timeout=3.0)
        events = payload.get("events") if isinstance(payload.get("events"), list) else []
        next_seq = int(payload.get("nextSeq") or since)
        _record_from_summary(record, payload)
        record["lastSeq"] = max(int(record.get("lastSeq") or 0), next_seq)
        record["ownerAlive"] = True
        if record.get("lastError") and record.get("status") not in ("failed", "exited"):
            pass
        record["updatedAt"] = record.get("updatedAt") or _now_iso()
        _write_session(record)
        return {
            "ok": True,
            "session": _public_session(record),
            "events": events,
            "nextSeq": next_seq,
            "hasMore": bool(payload.get("hasMore")),
        }
    except OwnerUnavailable:
        events = _events_from_disk(session_dir)
        _apply_events_to_record(record, events)
        if record.get("status") in ACTIVE_STATUSES:
            record["status"] = "exited"
            record["lastError"] = record.get("lastError") or "会话宿主已退出，可点击「恢复会话」继续。"
        record["ownerAlive"] = False
        _write_session(record)
    filtered = [row for row in events if int(row.get("seq") or 0) > since]
    has_more = len(filtered) > MAX_EVENTS_RESPONSE
    filtered = filtered[:MAX_EVENTS_RESPONSE]
    last_seq = max([int(row.get("seq") or 0) for row in events] or [since])
    record["lastSeq"] = max(int(record.get("lastSeq") or 0), last_seq)
    return {
        "ok": True,
        "session": _public_session(record),
        "events": filtered,
        "nextSeq": last_seq,
        "hasMore": has_more,
    }


def _send_message(session_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    record = _read_session(session_id)
    session_dir = _session_dir(session_id)
    text = str(body.get("text") or "")
    if not text.strip():
        raise AgentChatError("消息不能为空", "empty_message", 400)
    if len(text) > 64000:
        raise AgentChatError("消息过长", "message_too_long", 413)
    mode = str(body.get("mode") or "").strip().lower()
    if mode not in ("queue", "immediate", "interrupt"):
        mode = "immediate"
    request_id = str(body.get("requestId") or "").strip()[:120]
    if request_id and not REQUEST_ID_RE.match(request_id):
        raise AgentChatError("requestId 格式无效", "invalid_request_id", 400)
    payload = _owner_request(
        session_dir, "POST", "/send",
        {"text": text, "mode": mode, "requestId": request_id}, timeout=15.0)
    if not payload.get("ok"):
        raise AgentChatError(str(payload.get("error") or "发送失败"),
                             str(payload.get("code") or "send_failed"), 502)
    _record_from_summary(record, payload)
    record["updatedAt"] = _now_iso()
    _write_session(record)
    result: Dict[str, Any] = {
        "ok": True,
        "accepted": True,
        "queued": bool(payload.get("queued")),
        "session": _public_session(record),
    }
    return result


def _respond_permission(session_id: str, request_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    record = _read_session(session_id)
    session_dir = _session_dir(session_id)
    if not REQUEST_ID_RE.match(str(request_id or "")):
        raise AgentChatError("审批请求 ID 无效", "invalid_request_id", 400)
    decision = str(body.get("decision") or "").strip().lower()
    if decision not in ("allow", "allow_always", "deny"):
        raise AgentChatError("无效的审批决定", "invalid_decision", 400)
    reason = str(body.get("reason") or "")[:500]
    payload = _owner_request(
        session_dir, "POST", "/permission",
        {"requestId": request_id, "decision": decision, "reason": reason}, timeout=15.0)
    if not payload.get("ok"):
        raise AgentChatError(str(payload.get("error") or "审批提交失败"),
                             str(payload.get("code") or "permission_failed"), 502)
    _record_from_summary(record, payload)
    record["updatedAt"] = _now_iso()
    _write_session(record)
    return {"ok": True, "session": _public_session(record)}


def _interrupt_session(session_id: str) -> Dict[str, Any]:
    record = _read_session(session_id)
    session_dir = _session_dir(session_id)
    payload = _owner_request(session_dir, "POST", "/interrupt", {}, timeout=10.0)
    if not payload.get("ok"):
        raise AgentChatError(str(payload.get("error") or "打断失败"),
                             str(payload.get("code") or "interrupt_failed"), 502)
    _record_from_summary(record, payload)
    record["updatedAt"] = _now_iso()
    _write_session(record)
    return {"ok": True, "session": _public_session(record)}


def _stop_session(session_id: str) -> Dict[str, Any]:
    record = _read_session(session_id)
    session_dir = _session_dir(session_id)
    try:
        payload = _owner_request(session_dir, "POST", "/stop", {}, timeout=10.0)
        if not payload.get("ok"):
            raise AgentChatError(str(payload.get("error") or "停止失败"),
                                 str(payload.get("code") or "stop_failed"), 502)
        _record_from_summary(record, payload)
    except OwnerUnavailable:
        record["status"] = "stopped"
        record["ownerAlive"] = False
        record["queuedCount"] = 0
    record["status"] = "stopped"
    record["ownerAlive"] = False
    record["updatedAt"] = _now_iso()
    _write_session(record)
    return {"ok": True, "session": _public_session(record)}


def _resume_session(session_id: str) -> Dict[str, Any]:
    record = _read_session(session_id)
    session_dir = _session_dir(session_id)
    with _LOCK:
        meta = _owner_meta(session_dir)
        if meta and _owner_pid_alive(meta):
            try:
                payload = _owner_request(session_dir, "POST", "/resume", {}, timeout=15.0)
                if payload.get("ok"):
                    _record_from_summary(record, payload)
                    record["updatedAt"] = _now_iso()
                    _write_session(record)
                    return {"ok": True, "session": _public_session(record)}
                raise AgentChatError(
                    str(payload.get("error") or "恢复会话失败"),
                    str(payload.get("code") or "resume_failed"), 502)
            except OwnerUnavailable:
                record["ownerAlive"] = False
        # Owner is gone: re-detect the binary and spawn a fresh owner resuming
        # the persisted agent session id when available.
        entries = _agent_entries(force=True)
        entry = next((row for row in entries if row.get("id") == record.get("agentKind")), None)
        if not entry or not entry.get("available"):
            raise AgentChatError("Agent 不可用，无法恢复会话", "agent_unavailable", 400)
        record["_binary"] = str(entry.get("path") or "")
        resume_id = str(record.get("agentSessionId") or "")
        _spawn_owner(record, resume_session_id=resume_id)
        record["status"] = "starting"
        record["ownerAlive"] = True
        record["lastError"] = ""
        record["updatedAt"] = _now_iso()
        _write_session(record)
        try:
            status_payload = _owner_request(session_dir, "GET", "/status", timeout=2.0)
            _record_from_summary(record, status_payload)
            _write_session(record)
        except (OwnerUnavailable, AgentChatError):
            pass
        if record.get("status") == "failed":
            raise AgentChatError(str(record.get("lastError") or "恢复会话失败"),
                                 "resume_failed", 502)
        return {"ok": True, "session": _public_session(record)}


def _git(path: str, args: List[str], timeout: float = 10.0) -> Tuple[int, str, str]:
    try:
        proc = subprocess.run(
            ["git", "-C", path, *args],
            capture_output=True, text=True, timeout=timeout,
            env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"},
        )
        return proc.returncode, proc.stdout or "", proc.stderr or ""
    except Exception as exc:
        return 1, "", str(exc)


def _session_diff(session_id: str) -> Dict[str, Any]:
    record = _read_session(session_id)
    path = str(record.get("workspacePath") or "")
    empty = {"summary": "工作区暂无未提交改动", "stat": "", "patch": "",
             "truncated": False, "files": []}
    if not path or not Path(path).is_dir():
        return {"ok": True, "diff": empty}
    code, out, _ = _git(path, ["rev-parse", "--is-inside-work-tree"])
    if code != 0 or out.strip() != "true":
        empty["summary"] = "当前工作区不是 Git 仓库，无法显示 Git 改动"
        return {"ok": True, "diff": empty}
    _, status_out, _ = _git(path, ["status", "--porcelain=v1"])
    files: List[Dict[str, Any]] = []
    for line in status_out.splitlines():
        if len(line) < 4:
            continue
        code_text = line[:2].strip() or "M"
        file_path = line[3:].strip()
        if " -> " in file_path:
            file_path = file_path.split(" -> ", 1)[1].strip()
        files.append({"path": file_path, "status": code_text,
                      "additions": None, "deletions": None})
    _, diff_out, _ = _git(path, ["diff", "--no-color", "--no-ext-diff"])
    _, stat_out, _ = _git(path, ["diff", "--stat", "--no-color"])
    truncated = len(diff_out) > MAX_DIFF_PATCH
    if truncated:
        diff_out = diff_out[:MAX_DIFF_PATCH] + "\n…（diff 过长已截断）"
    summary = ("工作区暂无未提交改动" if not files
               else "%d 个文件有未提交改动" % len(files))
    return {"ok": True, "diff": {
        "summary": summary,
        "stat": stat_out.strip(),
        "patch": diff_out,
        "truncated": truncated,
        "files": files,
    }}


def _read_body(handler: Any) -> Dict[str, Any]:
    try:
        body = handler.read_json()
    except Exception:
        raise AgentChatError("请求体不是有效的 JSON", "bad_request", 400)
    return body if isinstance(body, dict) else {}


def _int_query(qs: Dict[str, Any], key: str, default: int = 0) -> int:
    raw = (qs or {}).get(key)
    value = raw[0] if isinstance(raw, list) and raw else raw
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def handle_http(handler: Any, method: str, path: str, qs: Optional[Dict[str, Any]] = None) -> None:
    def send(payload: Dict[str, Any], status: int = 200) -> None:
        handler.send_json(_redacted(payload), status)

    if not getattr(handler, "browser", False):
        send({"error": "browser session required", "code": "unauthorized"}, 401)
        return
    try:
        parts = [unquote(part) for part in path.split("/") if part]
        if not parts or parts[0] != "agent-sessions":
            raise AgentChatError("not found", "not_found", 404)
        if method == "GET":
            if len(parts) == 1:
                workspace_id = str(((qs or {}).get("workspaceId") or [""])[0] or "")
                sessions = _list_sessions(workspace_id)
                send({"ok": True, "sessions": sessions})
                return
            if len(parts) == 2 and parts[1] == "agents":
                refresh = str(((qs or {}).get("refresh") or ["0"])[0] or "") in ("1", "true", "yes")
                entries = _agent_entries(force=refresh)
                send({"ok": True, "agents": entries,
                      "defaultAgentKind": _default_agent_kind(entries)})
                return
            if len(parts) == 2:
                send({"ok": True, "session": _get_session(parts[1])})
                return
            if len(parts) == 3 and parts[2] == "events":
                since = _int_query(qs or {}, "since", 0)
                send(_events_for(parts[1], since))
                return
            if len(parts) == 3 and parts[2] == "diff":
                send(_session_diff(parts[1]))
                return
            raise AgentChatError("not found", "not_found", 404)
        if method == "POST":
            body = _read_body(handler)
            if len(parts) == 1:
                send({"ok": True, "session": _create_session(body)}, 201)
                return
            if len(parts) == 3 and parts[2] == "messages":
                send(_send_message(parts[1], body))
                return
            if len(parts) == 4 and parts[2] == "permissions":
                send(_respond_permission(parts[1], parts[3], body))
                return
            if len(parts) == 3 and parts[2] == "interrupt":
                send(_interrupt_session(parts[1]))
                return
            if len(parts) == 3 and parts[2] == "stop":
                send(_stop_session(parts[1]))
                return
            if len(parts) == 3 and parts[2] == "resume":
                send(_resume_session(parts[1]))
                return
            raise AgentChatError("not found", "not_found", 404)
        raise AgentChatError("method not allowed", "method_not_allowed", 405)
    except AgentChatError as exc:
        send({"error": str(exc), "code": exc.code}, exc.status)
    except Exception as exc:
        send({"error": "agent session operation failed: " + str(exc)[:200],
              "code": "agent_session_failed"}, 500)
