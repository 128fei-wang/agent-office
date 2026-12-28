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

import agent_permissions
import session_workers
import session_files
import session_annotations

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
    "provider_settings_getter": None,
    "orchestration_getter": None,
    "session_worker_hooks": None,
    "provider_chat": None,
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
    provider_settings_getter: Optional[Callable[[str], Any]] = None,
    orchestration_getter: Optional[Callable[[str, int], Any]] = None,
    session_worker_hooks: Optional[Callable[[], Dict[str, Any]]] = None,
    provider_chat: Optional[Callable[..., Any]] = None,
) -> None:
    _CONFIG["state_dir"] = Path(state_dir).expanduser()
    _CONFIG["root"] = Path(root).expanduser()
    _CONFIG["local_agents"] = local_agents
    _CONFIG["workspace_getter"] = workspace_getter
    _CONFIG["redact"] = redact
    _CONFIG["bridge_url"] = bridge_url
    _CONFIG["path_env"] = path_env
    _CONFIG["provider_settings_getter"] = provider_settings_getter
    _CONFIG["orchestration_getter"] = orchestration_getter
    _CONFIG["session_worker_hooks"] = session_worker_hooks
    _CONFIG["provider_chat"] = provider_chat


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
        "providerId", "ownerAlive", "archivedAt", "createdAt", "updatedAt",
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


def _agent_provider_ready(agent_kind: str) -> bool:
    if agent_kind == "claude":
        if os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"):
            return True
        provider_ids = ("anthropic", "claude")
    else:
        if os.environ.get("OPENAI_API_KEY"):
            return True
        provider_ids = ("openai", "codex")
    for provider_id in provider_ids:
        settings = _provider_settings(provider_id)
        if isinstance(settings, dict) and settings.get("configured"):
            return True
    return False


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
        entry = dict(entry)
        if module is not None and hasattr(module, "readiness"):
            try:
                entry.update(module.readiness(
                    entry, force=bool(force),
                    provider_ready=_agent_provider_ready(wanted)))
            except Exception:
                pass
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
            "command": str(entry.get("command") or ""),
            "reason": reason,
            "supportsModel": bool(entry.get("supportsModel", True)),
            "supportsEffort": bool(entry.get("supportsEffort", False)),
            "supportedEfforts": list(entry.get("supportedEfforts") or []),
            "permissionModes": list(modes),
            "state": str(
                entry.get("state") or
                ("ready" if available else
                 ("not_installed" if not found else "unknown"))),
            "login": entry.get("login") if isinstance(entry.get("login"), dict) else None,
            "install": entry.get("install") if isinstance(entry.get("install"), dict) else None,
            "installHint": (
                "Claude Code 需本机安装并登录；Codex 需本机安装并登录。"
                if not found else ""),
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


def _provider_settings(provider_id: str) -> Optional[Dict[str, Any]]:
    getter = _CONFIG.get("provider_settings_getter")
    if callable(getter):
        try:
            settings = getter(provider_id)
            return settings if isinstance(settings, dict) else None
        except Exception:
            return None
    return None


def _provider_env(record: Dict[str, Any]) -> Dict[str, str]:
    provider_id = str(record.get("providerId") or "").strip().lower()
    if not provider_id:
        return {}
    settings = _provider_settings(provider_id)
    if not settings:
        return {}
    env: Dict[str, str] = {}
    api_key = str(settings.get("apiKey") or "").strip()
    base_url = str(settings.get("baseUrl") or "").strip().rstrip("/")
    kind = str(record.get("agentKind") or "").lower()
    if kind == "claude":
        if api_key:
            key_env = str(settings.get("keyEnv") or "ANTHROPIC_API_KEY")
            env[key_env] = api_key
            if key_env != "ANTHROPIC_API_KEY" and settings.get("authType") == "x-api-key":
                env["ANTHROPIC_API_KEY"] = api_key
        if base_url:
            if base_url.endswith("/v1"):
                base_url = base_url[:-3]
            env["ANTHROPIC_BASE_URL"] = base_url
    elif kind == "codex":
        if api_key:
            env["OPENAI_API_KEY"] = api_key
        if base_url:
            env["OPENAI_BASE_URL"] = base_url
    return env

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
        "stateDir": str(_CONFIG.get("state_dir") or ""),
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
    # Provider keys are injected only into the owner process environment;
    # they must never be written to owner-spec.json or the session log.
    env.update(_provider_env(record))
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
    provider_id = str(body.get("providerId") or "").strip().lower()
    if provider_id:
        la = _local_agents_module()
        mapped = ""
        if la is not None and hasattr(la, "provider_agent_id"):
            try:
                mapped = str(la.provider_agent_id(provider_id) or "")
            except Exception:
                mapped = ""
        if not mapped:
            raise AgentChatError("未知的 Provider: " + provider_id, "unknown_provider", 400)
        if mapped != agent_kind:
            raise AgentChatError("Provider 与所选 Agent 不匹配", "provider_mismatch", 400)
        settings = _provider_settings(provider_id)
        if not settings:
            raise AgentChatError("Provider 配置不可读: " + provider_id, "unknown_provider", 400)
        if not settings.get("configured"):
            raise AgentChatError(
                str(settings.get("name") or provider_id) + " 尚未配置 API Key，请先在设置中配置并测试连接",
                "provider_not_configured", 400)
        default_model = str(settings.get("model") or "").strip()
        if not model and default_model and MODEL_RE.match(default_model):
            model = default_model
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
            "providerId": provider_id,
            "status": "starting",
            "agentSessionId": "",
            "lastSeq": 0,
            "queuedCount": 0,
            "lastError": "",
            "ownerAlive": False,
            "archivedAt": "",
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


def _list_sessions(workspace_id: str = "", include_archived: bool = False,
                   query: str = "") -> List[Dict[str, Any]]:
    root = _sessions_root()
    if not root.is_dir():
        return []
    needle = str(query or "").strip().lower()
    sessions: List[Dict[str, Any]] = []
    for child in root.iterdir():
        if not child.is_dir() or not SESSION_ID_RE.match(child.name):
            continue
        record = _read_json(child / "session.json")
        if not record or record.get("id") != child.name:
            continue
        if workspace_id and str(record.get("workspaceId") or "") != workspace_id:
            continue
        if not include_archived and str(record.get("archivedAt") or ""):
            continue
        if needle:
            haystack = " ".join(str(record.get(key) or "") for key in (
                "title", "workspaceName", "agentName")).lower()
            if needle not in haystack:
                continue
        try:
            record = _refresh_record(record)
        except AgentChatError:
            pass
        if not include_archived and str(record.get("archivedAt") or ""):
            continue
        sessions.append(_public_session(record))
    sessions.sort(key=lambda row: str(row.get("updatedAt") or ""), reverse=True)
    return sessions


_PENDING_PERMISSION_INPUT_LIMIT = 300
_ORIGINAL_LIST_SESSIONS = _list_sessions


def _pending_session_records() -> List[Dict[str, Any]]:
    """Read-only session listing that never refreshes or rewrites session.json."""
    lister = globals().get("_list_sessions")
    if (callable(lister) and lister is not _ORIGINAL_LIST_SESSIONS):
        try:
            rows = lister(include_archived=False)
        except TypeError:
            rows = lister()
        if not isinstance(rows, list):
            return []
        return [
            row for row in rows
            if isinstance(row, dict)
            and not str(row.get("archivedAt") or "")
        ]
    root = _sessions_root()
    if not root.is_dir():
        return []
    try:
        children = list(root.iterdir())
    except OSError:
        return []
    records: List[Dict[str, Any]] = []
    for child in children:
        if not child.is_dir() or not SESSION_ID_RE.match(child.name):
            continue
        record = _read_json(child / "session.json")
        if not record or record.get("id") != child.name:
            continue
        if str(record.get("archivedAt") or ""):
            continue
        records.append(record)
    records.sort(key=lambda row: str(row.get("updatedAt") or ""), reverse=True)
    return records


def _pending_events_from_disk(session_dir: Path) -> List[Dict[str, Any]]:
    events = _events_from_disk(session_dir)
    if events:
        return events
    path = session_dir / "events.jsonl"
    if not path.is_file():
        return []
    rows: List[Dict[str, Any]] = []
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
                if isinstance(row, dict):
                    rows.append(row)
    except OSError:
        return []
    rows.sort(key=lambda row: int(row.get("seq") or 0))
    return rows


def _open_permission_events(events: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    last_request: Dict[str, Tuple[int, Dict[str, Any]]] = {}
    last_resolved: Dict[str, int] = {}
    order = 0
    for row in events:
        if not isinstance(row, dict):
            continue
        order += 1
        kind = str(row.get("type") or "")
        try:
            seq_value = int(row.get("seq"))
        except (TypeError, ValueError):
            seq_value = order
        request_id = str(row.get("requestId") or row.get("request_id") or "")
        if not request_id:
            continue
        if kind == "permission_request":
            last_request[request_id] = (seq_value, row)
        elif kind == "permission_resolved":
            if seq_value > last_resolved.get(request_id, -1):
                last_resolved[request_id] = seq_value
    rows = [
        row for request_id, (seq_value, row) in last_request.items()
        if seq_value > last_resolved.get(request_id, -1)
    ]
    rows.sort(key=lambda row: int(row.get("seq") or 0))
    return rows


def _pending_permission_input_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        text = value
    else:
        try:
            text = json.dumps(value, ensure_ascii=False, sort_keys=True)
        except Exception:
            text = str(value)
    return str(text).strip()[: _PENDING_PERMISSION_INPUT_LIMIT]


def _pending_permission_item(
    raw: Dict[str, Any],
    session_id: str,
    session_title: str,
    workspace_id: str,
    created_at: Any,
) -> Optional[Dict[str, Any]]:
    request_id = str(
        raw.get("requestId") or raw.get("request_id") or "").strip()
    if not request_id:
        return None
    tool_name = str(
        raw.get("toolName") or raw.get("tool_name") or "").strip() or "工具"
    scopes_raw = raw.get("allowedScopes")
    if not isinstance(scopes_raw, (list, tuple)):
        scopes_raw = raw.get("allowed_scopes")
    allowed_scopes = (
        [str(item) for item in scopes_raw if item is not None]
        if isinstance(scopes_raw, (list, tuple)) else []
    )
    return {
        "sessionId": session_id,
        "sessionTitle": session_title,
        "workspaceId": workspace_id,
        "requestId": request_id,
        "toolName": tool_name,
        "description": str(raw.get("description") or ""),
        "risk": str(raw.get("risk") or "medium"),
        "allowedScopes": allowed_scopes,
        "resourceLabel": str(raw.get("resourceLabel") or ""),
        "input": _pending_permission_input_text(raw.get("input")),
        "createdAt": str(created_at or ""),
    }


def _pending_permissions_for_session(
    record: Dict[str, Any],
) -> List[Dict[str, Any]]:
    session_id = str(record.get("id") or "")
    if not session_id or not SESSION_ID_RE.match(session_id):
        return []
    session_dir = _sessions_root() / session_id
    status = str(record.get("status") or "").strip().lower()
    owner_alive = bool(record.get("ownerAlive"))
    if status != "waiting_permission" and not owner_alive:
        return []
    session_title = str(record.get("title") or "")
    workspace_id = str(record.get("workspaceId") or "")

    if status == "waiting_permission" or owner_alive:
        summary = None
        try:
            summary = _owner_request(
                session_dir, "GET", "/status", timeout=1.0)
        except Exception:
            summary = None
        if (isinstance(summary, dict)
                and isinstance(summary.get("pendingPermissions"), list)):
            event_times: Dict[str, str] = {}
            for event in _pending_events_from_disk(session_dir):
                if event.get("type") != "permission_request":
                    continue
                request_id = str(
                    event.get("requestId") or event.get("request_id") or "")
                if request_id and event.get("ts"):
                    event_times[request_id] = str(event.get("ts"))
            items: List[Dict[str, Any]] = []
            for raw in summary.get("pendingPermissions") or []:
                if not isinstance(raw, dict):
                    continue
                item = _pending_permission_item(
                    raw, session_id, session_title, workspace_id,
                    event_times.get(
                        str(raw.get("requestId")
                            or raw.get("request_id") or ""))
                    or record.get("updatedAt")
                    or summary.get("updatedAt")
                    or "")
                if item is not None:
                    items.append(item)
            return items

    rows = _pending_events_from_disk(session_dir)
    if not rows:
        try:
            rows = _session_events_all(session_id)
        except Exception:
            rows = []
    items = []
    for event in _open_permission_events(rows):
        item = _pending_permission_item(
            event, session_id, session_title, workspace_id,
            event.get("ts") or record.get("updatedAt") or "")
        if item is not None:
            items.append(item)
    return items


def pending_permission_items() -> List[Dict[str, Any]]:
    """Read-only: list pending main-session permissions across sessions."""
    items: List[Dict[str, Any]] = []
    try:
        records = _pending_session_records()
    except Exception:
        return []
    for record in records:
        try:
            items.extend(_pending_permissions_for_session(record))
        except Exception:
            continue
    items.sort(
        key=lambda row: str(row.get("createdAt") or ""), reverse=True)
    return items


def _rename_session(session_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    title = str((body or {}).get("title") or "").strip()
    if not title:
        raise AgentChatError("会话标题不能为空", "invalid_title", 400)
    if len(title) > 120:
        raise AgentChatError("会话标题不能超过 120 个字符", "invalid_title", 400)
    with _LOCK:
        record = _read_session(session_id)
        if str(record.get("title") or "") == title:
            return _public_session(record)
        record["title"] = title
        record["updatedAt"] = _now_iso()
        _write_session(record)
        return _public_session(record)


def _archive_session(session_id: str, archived: bool) -> Dict[str, Any]:
    record = _read_session(session_id)
    try:
        record = _refresh_record(record)
    except AgentChatError:
        pass
    with _LOCK:
        record = _read_session(session_id)
        if archived:
            if str(record.get("archivedAt") or ""):
                return _public_session(record)
            status = str(record.get("status") or "").strip().lower()
            if status in ("starting", "running", "waiting_permission"):
                raise AgentChatError(
                    "会话仍在执行，停止或等待完成后再归档",
                    "session_active", 409)
            record["archivedAt"] = _now_iso()
        else:
            if not str(record.get("archivedAt") or ""):
                return _public_session(record)
            record["archivedAt"] = ""
        record["updatedAt"] = _now_iso()
        _write_session(record)
        return _public_session(record)


def _permission_store() -> agent_permissions.PermissionStore:
    state_dir = _CONFIG.get("state_dir")
    if not state_dir:
        raise AgentChatError("权限服务未配置", "not_configured", 503)
    return agent_permissions.PermissionStore(state_dir)


def _permission_rules(session_id: str = "", workspace_id: str = "") -> Dict[str, Any]:
    store = _permission_store()
    return {"ok": True, "rules": store.list_rules(
        session_id=session_id, workspace_id=workspace_id)}


def _window_days(value: Any, default: int = 7) -> int:
    if isinstance(value, bool):
        return default
    if isinstance(value, int):
        days = value
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            return default
        try:
            days = int(text)
        except ValueError:
            return default
    else:
        return default
    return max(1, min(90, days))


def _permission_settings() -> Dict[str, Any]:
    store = _permission_store()
    receipt = store.expire_trust_if_due()
    settings = store.get_settings()
    if isinstance(receipt, dict):
        # Report the just-expired state on this read; the persisted view is
        # now closed with lastReceipt attached.
        settings = dict(settings)
        settings.update({
            "autoAllowAll": False,
            "trustUntil": None,
            "trustRemainingSeconds": 0,
            "trustExpired": True,
            "lastReceipt": receipt,
        })
    return {"ok": True, "settings": settings}


def _permission_forecast(session_id: str = "",
                         window_days: Any = 7) -> Dict[str, Any]:
    days = _window_days(window_days)
    store = _permission_store()
    forecast = store.permission_forecast(
        session_id=str(session_id or ""), window_days=days)
    return {"ok": True, "forecast": forecast}


def _set_permission_settings(body: Dict[str, Any]) -> Dict[str, Any]:
    payload = body if isinstance(body, dict) else {}
    value = payload.get("autoAllowAll")
    if "autoAllowAll" not in payload or not isinstance(value, bool):
        raise AgentChatError("autoAllowAll 必须是布尔值", "invalid_settings", 400)
    enabled = bool(value)
    allow_high_risk: Optional[bool] = None
    if "autoAllowHighRisk" in payload:
        raw_high = payload.get("autoAllowHighRisk")
        if not isinstance(raw_high, bool):
            raise AgentChatError(
                "autoAllowHighRisk 必须是布尔值", "invalid_settings", 400)
        allow_high_risk = bool(raw_high)
    ttl_minutes: Optional[int] = None
    if "ttlMinutes" in payload and payload.get("ttlMinutes") is not None:
        raw_ttl = payload.get("ttlMinutes")
        if (isinstance(raw_ttl, bool) or
                not isinstance(raw_ttl, int) or
                not (0 <= raw_ttl <= 1440)):
            raise AgentChatError(
                "ttlMinutes 必须是 0–1440 的整数", "invalid_settings", 400)
        ttl_minutes = int(raw_ttl)
    session_id = str(payload.get("sessionId") or "").strip()
    window_days = _window_days(
        payload.get("windowDays") if "windowDays" in payload else 7)

    store = _permission_store()
    forecast: Optional[Dict[str, Any]] = None
    forecast_args: Optional[Dict[str, int]] = None
    if enabled:
        forecast = store.permission_forecast(
            session_id=session_id, window_days=window_days)
        forecast_args = {
            "requests": int(forecast.get("requests") or 0),
            "highRisk": int(forecast.get("highRisk") or 0),
        }
    result = store.set_auto_allow_all(
        enabled, actor="user", allow_high_risk=allow_high_risk,
        ttl_minutes=(ttl_minutes if enabled else None),
        forecast=forecast_args)
    settings = result.get("settings") if isinstance(
        result.get("settings"), dict) else {}
    resolved = 0
    if enabled and settings.get("autoAllowAll"):
        allow_high = settings.get("autoAllowHighRisk") is not False
        try:
            records = _pending_session_records()
        except Exception:
            records = []
        for record in records:
            if not isinstance(record, dict):
                continue
            session_id_value = str(record.get("id") or "")
            if not session_id_value:
                continue
            try:
                pending_items = _pending_permissions_for_session(record)
            except Exception:
                continue
            for item in pending_items:
                if not isinstance(item, dict):
                    continue
                request_id = str(item.get("requestId") or "")
                if not request_id:
                    continue
                if (not allow_high and
                        str(item.get("risk") or "") == "high"):
                    continue
                try:
                    _respond_permission(
                        session_id_value, request_id,
                        {"decision": "allow", "scope": "once"})
                    resolved += 1
                except Exception:
                    continue
    return {
        "ok": True,
        "settings": settings,
        "resolvedPending": resolved,
        "receipt": result.get("receipt"),
        "forecast": forecast if enabled else None,
    }


def _revoke_permission_rule(rule_id: str) -> Dict[str, Any]:
    store = _permission_store()
    try:
        rule = store.revoke_rule(rule_id)
    except agent_permissions.PermissionRuleError as exc:
        raise AgentChatError(str(exc), exc.code, exc.status)
    return {"ok": True, "rule": rule}


def _session_audit(session_id: str, limit: int = 50,
                   cursor: str = "") -> Dict[str, Any]:
    _read_session(session_id)
    store = _permission_store()
    result = store.list_audit(session_id, limit=limit, cursor=cursor)
    chain = store.verify_chain()
    return {
        "ok": True,
        "entries": result.get("entries") or [],
        "nextCursor": result.get("nextCursor") or "",
        "chain": chain,
        "chainValid": bool(chain.get("ok")),
        "brokenAt": chain.get("brokenAt") or 0,
    }


def _session_work(session_id: str, limit: int = 60) -> Dict[str, Any]:
    _read_session(session_id)
    getter = _CONFIG.get("orchestration_getter")
    if not callable(getter):
        raise AgentChatError("编排服务暂不可用", "orchestration_unavailable", 503)
    limit = max(20, min(200, int(limit or 60)))
    try:
        work = getter(session_id, limit)
    except AgentChatError:
        raise
    except Exception as exc:
        raise AgentChatError("编排服务暂不可用: " + str(exc)[:160],
                             "orchestration_unavailable", 503)
    if not isinstance(work, dict):
        raise AgentChatError("编排服务暂不可用", "orchestration_unavailable", 503)
    return {
        "ok": True,
        "sessionId": session_id,
        "runs": work.get("runs") if isinstance(work.get("runs"), list) else [],
        "activity": (
            work.get("activity") if isinstance(work.get("activity"), list) else []),
        "summary": work.get("summary") if isinstance(work.get("summary"), dict) else {},
    }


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
        if events:
            next_seq = max(
                [int(row.get("seq") or 0) for row in events] + [since])
        latest_seq = int(payload.get("latestSeq") or record.get("lastSeq") or next_seq)
        _record_from_summary(record, payload)
        record["lastSeq"] = max(int(record.get("lastSeq") or 0), latest_seq)
        record["ownerAlive"] = True
        record["updatedAt"] = record.get("updatedAt") or _now_iso()
        _write_session(record)
        return {
            "ok": True,
            "session": _public_session(record),
            "events": events,
            "nextSeq": next_seq,
            "latestSeq": latest_seq,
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
    latest_seq = max([int(row.get("seq") or 0) for row in events] or [since])
    next_seq = max([int(row.get("seq") or 0) for row in filtered] or [since])
    record["lastSeq"] = max(int(record.get("lastSeq") or 0), latest_seq)
    return {
        "ok": True,
        "session": _public_session(record),
        "events": filtered,
        "nextSeq": next_seq,
        "latestSeq": latest_seq,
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
    scope = str(body.get("scope") or "").strip().lower()
    if scope and scope not in ("once", "session", "project", "user"):
        raise AgentChatError("不支持的授权范围", "invalid_scope", 400)
    reason = str(body.get("reason") or "")[:500]
    forward = {"requestId": request_id, "decision": decision, "reason": reason}
    if scope:
        forward["scope"] = scope
    payload = _owner_request(
        session_dir, "POST", "/permission", forward, timeout=15.0)
    if not payload.get("ok"):
        try:
            status = int(payload.get("httpStatus") or 502)
        except (TypeError, ValueError):
            status = 502
        raise AgentChatError(str(payload.get("error") or "审批提交失败"),
                             str(payload.get("code") or "permission_failed"),
                             status)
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


MAX_FILE_DIFF_PATCH = 60000


def _untracked_file_patch(workspace: str, rel_path: str, limit: int = 60000) -> str:
    safe = Path(str(rel_path or "")).as_posix()
    if not safe or safe.startswith("/") or ".." in safe.split("/"):
        return ""
    target = Path(workspace) / safe
    try:
        raw = target.read_bytes()
    except OSError:
        return ""
    if b"\x00" in raw[:8192]:
        return "diff --git a/%s b/%s\n二进制文件（未跟踪，不显示内容）\n" % (safe, safe)
    text = raw.decode("utf-8", errors="replace")
    lines = text.splitlines()
    body = "\n".join("+" + line for line in lines)
    patch = (
        "diff --git a/%s b/%s\nnew file mode 100644\n--- /dev/null\n+++ b/%s\n"
        "@@ -0,0 +1,%d @@\n%s\n" % (safe, safe, safe, max(1, len(lines)), body))
    if len(patch) > limit:
        patch = patch[:limit] + "\n…（该文件 diff 过长已截断）"
    return patch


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
    _, status_out, _ = _git(path, ["status", "--porcelain=v1", "-uall"])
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
    for row in files:
        rel_file = str(row.get("path") or "")
        patch_text = ""
        if rel_file and not rel_file.startswith(".."):
            if str(row.get("status") or "").startswith("?"):
                patch_text = _untracked_file_patch(path, rel_file)
            else:
                _, file_diff, _ = _git(
                    path, ["diff", "--no-color", "--no-ext-diff", "--", rel_file])
                if not file_diff.strip():
                    _, file_diff, _ = _git(
                        path, ["diff", "--cached", "--no-color", "--no-ext-diff",
                               "--", rel_file])
                patch_text = file_diff
        file_truncated = len(patch_text) > MAX_FILE_DIFF_PATCH
        if file_truncated:
            patch_text = patch_text[:MAX_FILE_DIFF_PATCH] + "\n…（该文件 diff 过长已截断）"
        row["patch"] = patch_text
        row["patchTruncated"] = file_truncated
    summary = ("工作区暂无未提交改动" if not files
               else "%d 个文件有未提交改动" % len(files))
    return {"ok": True, "diff": {
        "summary": summary,
        "stat": stat_out.strip(),
        "patch": diff_out,
        "truncated": truncated,
        "files": files,
    }}


PROTECTED_COMMIT_NAMES = {
    ".env", "providers.json", "credentials.json", ".npmrc", ".netrc",
    "id_rsa", "id_ed25519", ".claude.json",
}
PROTECTED_COMMIT_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".keystore", ".jks")


def _is_protected_commit_path(path: str) -> bool:
    name = Path(str(path or "")).name
    lower = name.lower()
    if lower == ".env.example":
        return False
    if lower in PROTECTED_COMMIT_NAMES or lower.startswith(".env."):
        return True
    return any(lower.endswith(suffix) for suffix in PROTECTED_COMMIT_SUFFIXES)


def _git_run(path: str, args: List[str], timeout: float = 15.0,
             identity: bool = False) -> Tuple[int, str, str]:
    argv = ["git"]
    if identity:
        argv.extend(["-c", "user.name=Agent Office",
                     "-c", "user.email=agent-office@local"])
    argv.extend(["-C", path] + list(args))
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout,
                              env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"})
        return proc.returncode, proc.stdout or "", proc.stderr or ""
    except Exception as exc:
        return 1, "", str(exc)


def _status_rows(path: str) -> List[Dict[str, Any]]:
    code, out, _ = _git_run(path, ["status", "--porcelain=v1", "-uall"])
    if code != 0:
        return []
    rows: List[Dict[str, Any]] = []
    for line in out.splitlines():
        if len(line) < 4:
            continue
        code_text = line[:2]
        file_path = line[3:].strip()
        if " -> " in file_path:
            file_path = file_path.split(" -> ", 1)[1].strip()
        rows.append({"status": code_text.strip() or "M", "path": file_path,
                     "untracked": code_text == "??"})
    return rows


def _is_git_worktree(path: str) -> bool:
    if not path or not Path(path).is_dir():
        return False
    code, out, _ = _git_run(path, ["rev-parse", "--is-inside-work-tree"])
    return code == 0 and out.strip() == "true"


def _session_events_all(session_id: str) -> List[Dict[str, Any]]:
    record = _read_session(session_id)
    session_dir = _session_dir(session_id)
    try:
        payload = _owner_request(
            session_dir, "GET", "/events?since=0&limit=2000", timeout=3.0)
        events = payload.get("events")
        if isinstance(events, list):
            return [row for row in events if isinstance(row, dict)]
    except (OwnerUnavailable, AgentChatError):
        pass
    events = _events_from_disk(session_dir)
    _apply_events_to_record(record, events)
    return events


def _checkpoint_events(session_id: str) -> List[Dict[str, Any]]:
    rows = [row for row in _session_events_all(session_id)
            if row.get("type") == "checkpoint" and row.get("checkpointId")]
    rows.sort(key=lambda row: int(row.get("seq") or 0), reverse=True)
    return rows


def _public_checkpoint(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": str(row.get("checkpointId") or ""),
        "createdAt": str(row.get("ts") or ""),
        "seq": int(row.get("seq") or 0),
        "hasChanges": bool(row.get("hasChanges")),
        "untracked": list(row.get("untracked") or []),
        "summary": str(row.get("summary") or ""),
    }


def _checkpoints_for(session_id: str) -> Dict[str, Any]:
    _read_session(session_id)
    return {"ok": True, "checkpoints": [
        _public_checkpoint(row) for row in _checkpoint_events(session_id)]}


def _rollback_session(session_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    record = _read_session(session_id)
    if body.get("confirm") is not True:
        raise AgentChatError("回滚需要明确确认（confirm: true）", "confirmation_required", 400)
    rows = _checkpoint_events(session_id)
    if not rows:
        raise AgentChatError("没有可回滚的检查点", "checkpoint_not_found", 404)
    requested = str(body.get("checkpointId") or "").strip()
    chosen = None
    if requested:
        chosen = next((row for row in rows
                       if str(row.get("checkpointId")) == requested), None)
        if not chosen:
            raise AgentChatError("检查点不存在", "checkpoint_not_found", 404)
    else:
        chosen = rows[0]
    workspace = str(record.get("workspacePath") or "")
    if not _is_git_worktree(workspace):
        raise AgentChatError("当前工作区不是 Git 仓库，无法回滚", "not_git", 400)
    checkpoint_untracked = {
        str(item) for item in (chosen.get("untracked") or []) if item}
    current_rows = _status_rows(workspace)
    removed: List[str] = []
    root = Path(workspace).resolve()
    for row in current_rows:
        if not row.get("untracked"):
            continue
        rel = str(row.get("path") or "")
        if not rel or rel in checkpoint_untracked:
            continue
        try:
            candidate = (root / rel).resolve()
            candidate.relative_to(root)
        except Exception:
            continue
        try:
            if candidate.is_file() or candidate.is_symlink():
                candidate.unlink()
                removed.append(rel)
        except OSError:
            continue
    tracked_count = sum(1 for row in current_rows if not row.get("untracked"))
    snapshot = str(chosen.get("snapshot") or "").strip()
    if snapshot:
        code, _, err = _git_run(workspace, ["checkout", snapshot, "--", "."])
        if code != 0:
            raise AgentChatError("回滚失败: " + (err.strip()[:200] or "git checkout failed"),
                                 "rollback_failed", 409)
        _git_run(workspace, ["reset", "-q"])
    else:
        _git_run(workspace, ["reset", "-q"])
        code, _, err = _git_run(workspace, ["checkout", "--", "."])
        if code != 0:
            raise AgentChatError("回滚失败: " + (err.strip()[:200] or "git checkout failed"),
                                 "rollback_failed", 409)
    record["updatedAt"] = _now_iso()
    _write_session(record)
    return {
        "ok": True,
        "session": _public_session(record),
        "restored": {
            "tracked": tracked_count,
            "removed": removed,
            "checkpointId": str(chosen.get("checkpointId") or ""),
        },
    }


def _commit_session(session_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    record = _read_session(session_id)
    message = " ".join(str(body.get("message") or "").split()).strip()
    if not message:
        raise AgentChatError("请填写提交说明", "invalid_commit_message", 400)
    if len(message) > 200:
        raise AgentChatError("提交说明不能超过 200 个字符", "invalid_commit_message", 400)
    workspace = str(record.get("workspacePath") or "")
    if not _is_git_worktree(workspace):
        raise AgentChatError("当前工作区不是 Git 仓库，无法提交", "not_git", 400)
    rows = _status_rows(workspace)
    if not rows:
        raise AgentChatError("工作区没有可提交的改动", "no_changes", 409)
    protected = [str(row["path"]) for row in rows
                 if _is_protected_commit_path(str(row.get("path") or ""))]
    if protected:
        raise AgentChatError(
            "检测到可能包含密钥的文件，已拒绝提交：" + "、".join(protected[:5]),
            "protected_files", 400)
    files = [str(row["path"]) for row in rows]
    code, _, err = _git_run(workspace, ["add", "-A", "--", "."])
    if code != 0:
        raise AgentChatError("暂存改动失败: " + err.strip()[:200], "commit_failed", 500)
    needs_identity = False
    for key in ("user.name", "user.email"):
        rc, out, _ = _git_run(workspace, ["config", "--get", key])
        if rc != 0 or not out.strip():
            needs_identity = True
            break
    code, out, err = _git_run(
        workspace, ["commit", "-m", message], identity=needs_identity)
    if code != 0:
        _git_run(workspace, ["reset", "-q"])
        raise AgentChatError("提交失败: " + (err.strip() or out.strip())[:240],
                             "commit_failed", 409)
    _, hash_out, _ = _git_run(workspace, ["rev-parse", "HEAD"])
    _, short_out, _ = _git_run(workspace, ["rev-parse", "--short", "HEAD"])
    _, subject_out, _ = _git_run(workspace, ["log", "-1", "--format=%s"])
    commit_hash = hash_out.strip()
    record["updatedAt"] = _now_iso()
    _write_session(record)
    return {
        "ok": True,
        "session": _public_session(record),
        "commit": {
            "hash": commit_hash,
            "shortHash": short_out.strip() or commit_hash[:7],
            "subject": subject_out.strip() or message,
            "files": files,
        },
    }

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


def _session_worker_hooks() -> Dict[str, Any]:
    getter = _CONFIG.get("session_worker_hooks")
    hooks = getter() if callable(getter) else None
    if not isinstance(hooks, dict):
        raise AgentChatError("Worker 服务暂不可用", "worker_service_unavailable", 503)
    return hooks


def _session_worker_store(hooks: Dict[str, Any]) -> Any:
    getter = hooks.get("orchestration")
    store = getter() if callable(getter) else None
    if store is None:
        raise AgentChatError("编排服务暂不可用", "orchestration_unavailable", 503)
    return store


def _session_worker_call(fn: Callable[[], Any]) -> Any:
    try:
        return fn()
    except session_workers.WorkerError as exc:
        raise AgentChatError(str(exc), exc.code, exc.status)


def _session_workers_list(session_id: str) -> Dict[str, Any]:
    _read_session(session_id)
    hooks = _session_worker_hooks()
    store = _session_worker_store(hooks)
    return _session_worker_call(
        lambda: session_workers.list_workers(store, session_id, hooks))


def _session_worker_events(session_id: str, dispatch_id: str, cursor: Any,
                           limit: Any) -> Dict[str, Any]:
    _read_session(session_id)
    hooks = _session_worker_hooks()
    store = _session_worker_store(hooks)
    return _session_worker_call(lambda: session_workers.worker_events(
        store, session_id, dispatch_id, hooks, cursor, limit))


def _session_worker_detail(session_id: str, dispatch_id: str, cursor: Any = 0,
                           limit: Any = 40) -> Dict[str, Any]:
    _read_session(session_id)
    hooks = _session_worker_hooks()
    store = _session_worker_store(hooks)
    return _session_worker_call(lambda: session_workers.worker_detail(
        store, session_id, dispatch_id, hooks, cursor, limit))


def _session_worker_dispatch(session_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    record = _read_session(session_id)
    hooks = _session_worker_hooks()
    store = _session_worker_store(hooks)
    return _session_worker_call(lambda: session_workers.dispatch_worker(
        store, record, body, hooks, local_agents=_CONFIG.get("local_agents"),
        provider_ready_fn=_agent_provider_ready))


def _session_workspace_path(record: Dict[str, Any]) -> str:
    path = str(record.get("workspacePath") or "").strip()
    if not path:
        raise AgentChatError("当前会话未关联工作区", "workspace_required", 400)
    return path


def _session_file_call(fn: Callable[[], Any]) -> Any:
    try:
        return fn()
    except session_files.SessionFileError as exc:
        raise AgentChatError(str(exc), exc.code, exc.status)


def _session_files_list(session_id: str, path: str = "",
                        depth: Any = 1) -> Dict[str, Any]:
    record = _read_session(session_id)
    workspace = _session_workspace_path(record)
    result = _session_file_call(
        lambda: session_files.list_tree(workspace, path, depth))
    return {"sessionId": session_id, **result}


def _session_file_read(session_id: str, path: str) -> Dict[str, Any]:
    record = _read_session(session_id)
    workspace = _session_workspace_path(record)
    result = _session_file_call(
        lambda: session_files.read_file(workspace, path))
    return {"sessionId": session_id, **result}


def _session_file_write(session_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    record = _read_session(session_id)
    if str(record.get("archivedAt") or ""):
        raise AgentChatError(
            "会话已归档，取消归档后才能保存文件", "session_archived", 409)
    workspace = _session_workspace_path(record)
    expected = body.get("expectedHash", body.get("expected_hash", ""))
    result = _session_file_call(lambda: session_files.write_file(
        workspace, body.get("path"), body.get("content"), expected))
    return {"sessionId": session_id, **result}


def _session_file_commands(session_id: str) -> Dict[str, Any]:
    record = _read_session(session_id)
    workspace = _session_workspace_path(record)
    result = _session_file_call(
        lambda: session_files.project_commands(workspace))
    return {"sessionId": session_id, **result}


def _session_terminal(session_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    record = _read_session(session_id)
    archived = bool(str(record.get("archivedAt") or ""))
    op = str(body.get("op") or "").strip().lower()
    if op not in ("start", "list", "attach", "read", "input", "resize", "stop"):
        raise AgentChatError("未知的终端操作", "bad_op", 400)
    hooks = _session_worker_hooks()
    available = hooks.get("terminal_available")
    if callable(available) and not available():
        raise AgentChatError(
            "当前环境不支持交互式终端", "terminal_unsupported", 501)
    terminal_id = str(body.get("terminalId") or "").strip()
    try:
        if op == "list":
            fn = hooks.get("terminal_list")
            if not callable(fn):
                raise AgentChatError("终端服务暂不可用", "terminal_unsupported", 503)
            return {"ok": True, "terminals": fn(session_id) or []}
        if op == "read":
            fn = hooks.get("terminal_read")
            if not callable(fn):
                raise AgentChatError("终端服务暂不可用", "terminal_unsupported", 503)
            try:
                cursor = max(0, int(body.get("cursor") or 0))
            except (TypeError, ValueError):
                cursor = 0
            try:
                wait = float(body.get("wait", 10) or 0)
            except (TypeError, ValueError):
                wait = 10.0
            return {"ok": True, "terminal": fn(
                session_id, cursor, max(0.0, min(20.0, wait)), terminal_id)}
        if op == "attach":
            fn = hooks.get("terminal_attach")
            if not callable(fn):
                raise AgentChatError("终端服务暂不可用", "terminal_unsupported", 503)
            return fn(session_id, terminal_id)
        if archived:
            raise AgentChatError(
                "会话已归档，取消归档后才能操作终端", "session_archived", 409)
        if op == "start":
            workspace = _session_workspace_path(record)
            if not Path(workspace).is_dir():
                raise AgentChatError("工作区目录不存在", "workspace_missing", 404)
            workspace = str(Path(workspace).resolve())
            try:
                cols = max(20, min(300, int(body.get("cols") or 100)))
            except (TypeError, ValueError):
                cols = 100
            try:
                rows = max(5, min(120, int(body.get("rows") or 30)))
            except (TypeError, ValueError):
                rows = 30
            fn = hooks.get("terminal_start")
            if not callable(fn):
                raise AgentChatError("终端服务暂不可用", "terminal_unsupported", 503)
            return fn(session_id, workspace, cols, rows, terminal_id)
        if op == "input":
            fn = hooks.get("terminal_write")
            if not callable(fn):
                raise AgentChatError("终端服务暂不可用", "terminal_unsupported", 503)
            return fn(session_id, body.get("data"), terminal_id)
        if op == "resize":
            fn = hooks.get("terminal_resize")
            if not callable(fn):
                raise AgentChatError("终端服务暂不可用", "terminal_unsupported", 503)
            return {"ok": True, **(fn(
                session_id, body.get("cols"), body.get("rows"), terminal_id) or {})}
        fn = hooks.get("terminal_stop")
        if not callable(fn):
            raise AgentChatError("终端服务暂不可用", "terminal_unsupported", 503)
        return fn(session_id, terminal_id,
                  grace_seconds=body.get("graceSeconds"))
    except AgentChatError:
        raise
    except Exception as exc:
        status = int(getattr(exc, "status", 0) or 0)
        code = str(getattr(exc, "code", "") or "")
        if status and code and 400 <= status <= 599:
            raise AgentChatError(str(exc)[:300] or "terminal error", code, status)
        raise AgentChatError("终端操作失败：" + str(exc)[:200], "terminal_failed", 500)


def _session_context_module() -> Any:
    import session_context
    return session_context


def _session_context_error(exc: Exception) -> AgentChatError:
    return AgentChatError(
        str(exc), str(getattr(exc, "code", "") or "bad_request"),
        int(getattr(exc, "status", 400) or 400))


def _session_context_record(session_id: str) -> Dict[str, Any]:
    try:
        return _read_session(session_id)
    except AgentChatError as exc:
        if exc.status == 404:
            raise AgentChatError("会话不存在", "session_not_found", 404)
        raise


def _context_settings() -> Dict[str, Any]:
    module = _session_context_module()
    state_dir = _CONFIG.get("state_dir")
    if not state_dir:
        raise AgentChatError("上下文设置服务未配置", "not_configured", 503)
    try:
        settings = module.load_context_settings(state_dir)
    except module.SessionContextError as exc:
        raise _session_context_error(exc)
    return {"ok": True, "settings": settings}


def _set_context_settings(body: Any) -> Dict[str, Any]:
    if not isinstance(body, dict):
        raise AgentChatError("设置必须是对象", "invalid_settings", 400)
    module = _session_context_module()
    state_dir = _CONFIG.get("state_dir")
    if not state_dir:
        raise AgentChatError("上下文设置服务未配置", "not_configured", 503)
    try:
        settings = module.save_context_settings(state_dir, body)
    except module.SessionContextError as exc:
        raise AgentChatError(str(exc), "invalid_settings", 400)
    return {"ok": True, "settings": settings}


def _loaded_context_settings() -> Dict[str, Any]:
    module = _session_context_module()
    state_dir = _CONFIG.get("state_dir")
    if not state_dir:
        return module.context_settings_defaults()
    try:
        return module.load_context_settings(state_dir)
    except module.SessionContextError:
        return module.context_settings_defaults()


def _session_context_get(session_id: str) -> Dict[str, Any]:
    module = _session_context_module()
    _session_context_record(session_id)
    try:
        events = _session_events_all(session_id)
        settings = _loaded_context_settings()
        context = module.estimate_context(
            events,
            budget_tokens=settings.get("budgetTokens"),
            warn_ratio=settings.get("warnRatio"),
            critical_ratio=settings.get("criticalRatio"))
    except module.SessionContextError as exc:
        raise _session_context_error(exc)
    return {"ok": True, "context": context}


def _session_quick_ask(session_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    module = _session_context_module()
    record = _session_context_record(session_id)
    # Quick-ask is strictly read-only: read events from disk instead of
    # contacting the owner process, and never rewrite session state.
    events = _events_from_disk(_session_dir(session_id))
    try:
        return module.quick_ask(
            record, events, body,
            provider_chat=_CONFIG.get("provider_chat"),
            provider_settings_getter=_CONFIG.get("provider_settings_getter"))
    except module.SessionContextError as exc:
        raise _session_context_error(exc)


def _session_handoff(session_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    module = _session_context_module()
    record = _session_context_record(session_id)
    body = body if isinstance(body, dict) else {}
    try:
        events = _session_events_all(session_id)
        raw_budget = (
            body.get("budgetTokens") if "budgetTokens" in body
            else body.get("budget"))
        if raw_budget is None:
            raw_budget = _loaded_context_settings().get("handoffBudgetTokens")
        result = module.build_handoff(record, events, budget=raw_budget)
    except module.SessionContextError as exc:
        raise _session_context_error(exc)
    return {"ok": True, "handoff": result}


def _annotation_call(fn: Callable[[], Any]) -> Any:
    try:
        return fn()
    except session_annotations.AnnotationError as exc:
        raise AgentChatError(str(exc), exc.code, exc.status)


def _session_annotations_list(session_id: str) -> Dict[str, Any]:
    _read_session(session_id)
    return _annotation_call(
        lambda: session_annotations.list_annotations(_session_dir(session_id)))


def _session_annotation_add(session_id: str, body: Dict[str, Any]) -> Dict[str, Any]:
    _read_session(session_id)
    annotation = _annotation_call(
        lambda: session_annotations.add_annotation(_session_dir(session_id), body))
    return {"ok": True, "annotation": annotation}


def _session_annotation_resolve(session_id: str,
                                annotation_id: str) -> Dict[str, Any]:
    _read_session(session_id)
    annotation = _annotation_call(
        lambda: session_annotations.resolve_annotation(
            _session_dir(session_id), annotation_id))
    return {"ok": True, "annotation": annotation}


def _session_annotation_delete(session_id: str,
                               annotation_id: str) -> Dict[str, Any]:
    _read_session(session_id)
    return _annotation_call(
        lambda: session_annotations.delete_annotation(
            _session_dir(session_id), annotation_id))


def _session_annotations_send(session_id: str) -> Dict[str, Any]:
    record = _read_session(session_id)
    if str(record.get("archivedAt") or ""):
        raise AgentChatError(
            "会话已归档，取消归档后才能发送批注", "session_archived", 409)
    session_dir = _session_dir(session_id)
    if not _owner_meta(session_dir):
        raise AgentChatError(
            "会话未在运行，无法发送批注", "session_not_running", 409)
    return _annotation_call(lambda: session_annotations.send_annotations(
        session_dir, session_id,
        send_fn=lambda text, mode, rid: _send_message(
            session_id, {"text": text, "mode": mode, "requestId": rid})))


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
                params = qs or {}
                def _q(key: str) -> str:
                    raw = params.get(key)
                    if isinstance(raw, list):
                        return str(raw[0] or "") if raw else ""
                    return str(raw or "")
                include_archived = _q("includeArchived").lower() in (
                    "1", "true", "yes")
                sessions = _list_sessions(
                    _q("workspaceId"), include_archived=include_archived,
                    query=_q("query"))
                send({"ok": True, "sessions": sessions})
                return
            if len(parts) == 2 and parts[1] == "agents":
                refresh = str(((qs or {}).get("refresh") or ["0"])[0] or "") in ("1", "true", "yes")
                entries = _agent_entries(force=refresh)
                send({"ok": True, "agents": entries,
                      "defaultAgentKind": _default_agent_kind(entries)})
                return
            if len(parts) == 3 and parts[1] == "permissions" and parts[2] == "rules":
                params = qs or {}
                def _q(key: str) -> str:
                    raw = params.get(key)
                    if isinstance(raw, list):
                        return str(raw[0] or "") if raw else ""
                    return str(raw or "")
                send(_permission_rules(_q("sessionId"), _q("workspaceId")))
                return
            if len(parts) == 3 and parts[1] == "permissions" and parts[2] == "settings":
                send(_permission_settings())
                return
            if len(parts) == 3 and parts[1] == "context" and parts[2] == "settings":
                send(_context_settings())
                return
            if len(parts) == 3 and parts[1] == "permissions" and parts[2] == "forecast":
                params = qs or {}
                raw_session = params.get("sessionId")
                if isinstance(raw_session, list):
                    session_id = str(raw_session[0] or "") if raw_session else ""
                else:
                    session_id = str(raw_session or "")
                raw_days = params.get("windowDays")
                if isinstance(raw_days, list):
                    window_raw = raw_days[0] if raw_days else None
                else:
                    window_raw = raw_days
                send(_permission_forecast(session_id, window_raw))
                return
            if len(parts) == 3 and parts[2] == "context":
                send(_session_context_get(parts[1]))
                return
            if len(parts) == 2:
                send({"ok": True, "session": _get_session(parts[1])})
                return
            if len(parts) == 3 and parts[2] == "audit":
                limit = _int_query(qs or {}, "limit", 50)
                params = qs or {}
                raw_cursor = params.get("cursor")
                cursor = (
                    str(raw_cursor[0] or "") if isinstance(raw_cursor, list) and raw_cursor
                    else str(raw_cursor or ""))
                send(_session_audit(parts[1], limit, cursor))
                return
            if len(parts) == 3 and parts[2] == "events":
                since = _int_query(qs or {}, "since", 0)
                send(_events_for(parts[1], since))
                return
            if len(parts) == 3 and parts[2] == "diff":
                send(_session_diff(parts[1]))
                return
            if len(parts) == 3 and parts[2] == "checkpoints":
                send(_checkpoints_for(parts[1]))
                return
            if len(parts) == 3 and parts[2] == "work":
                limit = _int_query(qs or {}, "limit", 60)
                send(_session_work(parts[1], limit))
                return
            if len(parts) == 3 and parts[2] in ("files", "file", "commands"):
                params = qs or {}
                def _query(key: str) -> str:
                    raw = params.get(key)
                    if isinstance(raw, list):
                        return str(raw[0] or "") if raw else ""
                    return str(raw or "")
                if parts[2] == "files":
                    send(_session_files_list(
                        parts[1], _query("path"), _query("depth") or 1))
                    return
                if parts[2] == "file":
                    send(_session_file_read(parts[1], _query("path")))
                    return
                send(_session_file_commands(parts[1]))
                return
            if len(parts) == 3 and parts[2] == "annotations":
                send(_session_annotations_list(parts[1]))
                return
            if len(parts) == 3 and parts[2] == "workers":
                send(_session_workers_list(parts[1]))
                return
            if len(parts) == 4 and parts[2] == "workers":
                send(_session_worker_detail(parts[1], parts[3]))
                return
            if (len(parts) == 5 and parts[2] == "workers" and
                    parts[4] == "events"):
                params = qs or {}
                raw_cursor = params.get("cursor")
                if isinstance(raw_cursor, list):
                    raw_cursor = raw_cursor[0] if raw_cursor else 0
                raw_limit = params.get("limit")
                if isinstance(raw_limit, list):
                    raw_limit = raw_limit[0] if raw_limit else 40
                send(_session_worker_events(
                    parts[1], parts[3], raw_cursor, raw_limit))
                return
            raise AgentChatError("not found", "not_found", 404)
        if method == "POST":
            body = _read_body(handler)
            if len(parts) == 1:
                send({"ok": True, "session": _create_session(body)}, 201)
                return
            if len(parts) == 3 and parts[1] == "permissions" and parts[2] == "settings":
                send(_set_permission_settings(body))
                return
            if len(parts) == 3 and parts[1] == "context" and parts[2] == "settings":
                send(_set_context_settings(body))
                return
            if len(parts) == 3 and parts[2] == "messages":
                send(_send_message(parts[1], body))
                return
            if len(parts) == 3 and parts[2] == "quick-ask":
                send(_session_quick_ask(parts[1], body))
                return
            if len(parts) == 3 and parts[2] == "handoff":
                send(_session_handoff(parts[1], body))
                return
            if len(parts) == 3 and parts[2] == "file":
                send(_session_file_write(parts[1], body))
                return
            if len(parts) == 3 and parts[2] == "annotations":
                send(_session_annotation_add(parts[1], body), 201)
                return
            if (len(parts) == 4 and parts[2] == "annotations" and
                    parts[3] == "send"):
                send(_session_annotations_send(parts[1]))
                return
            if (len(parts) == 5 and parts[2] == "annotations" and
                    parts[4] in ("resolve", "delete")):
                if parts[4] == "resolve":
                    send(_session_annotation_resolve(parts[1], parts[3]))
                else:
                    send(_session_annotation_delete(parts[1], parts[3]))
                return
            if len(parts) == 3 and parts[2] == "terminal":
                send(_session_terminal(parts[1], body))
                return
            if len(parts) == 3 and parts[2] == "workers":
                send(_session_worker_dispatch(parts[1], body), 201)
                return
            if len(parts) == 4 and parts[2] == "permissions":
                send(_respond_permission(parts[1], parts[3], body))
                return
            if (len(parts) == 5 and parts[1] == "permissions" and
                    parts[2] == "rules" and parts[4] == "revoke"):
                send(_revoke_permission_rule(parts[3]))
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
            if len(parts) == 3 and parts[2] == "commit":
                send(_commit_session(parts[1], body))
                return
            if len(parts) == 3 and parts[2] == "rollback":
                send(_rollback_session(parts[1], body))
                return
            if len(parts) == 3 and parts[2] == "rename":
                send({"ok": True, "session": _rename_session(parts[1], body)})
                return
            if len(parts) == 3 and parts[2] == "archive":
                send({"ok": True, "session": _archive_session(parts[1], True)})
                return
            if len(parts) == 3 and parts[2] == "unarchive":
                send({"ok": True, "session": _archive_session(parts[1], False)})
                return
            raise AgentChatError("not found", "not_found", 404)
        raise AgentChatError("method not allowed", "method_not_allowed", 405)
    except AgentChatError as exc:
        send({"error": str(exc), "code": exc.code}, exc.status)
    except Exception as exc:
        send({"error": "agent session operation failed: " + str(exc)[:200],
              "code": "agent_session_failed"}, 500)
