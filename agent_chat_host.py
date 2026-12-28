#!/usr/bin/env python3
"""Owner process for a persistent Agent Office main-session agent.

This process is launched detached from bridge.py (like session_host PTY
owners).  It owns the agent CLI child process (stdin/stdout JSONL), appends a
normalized event log to disk, and exposes a loopback-only authenticated
control endpoint so the bridge can be restarted without killing the session.
"""
from __future__ import annotations

import argparse
import hmac
import json
import os
import re
import secrets
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, urlparse

try:
    import agent_permissions
except Exception:  # pragma: no cover - permissions fall back to session-only
    agent_permissions = None  # type: ignore

SESSION_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{4,200}$")
MAX_BODY_BYTES = 1024 * 1024
MAX_TEXT_CHARS = 64000
MAX_TOOL_RESULT_CHARS = 4000
MAX_EVENT_FIELDS_CHARS = 12000
OWNER_VERSION = 1


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _truncate(value: Any, limit: int = MAX_TOOL_RESULT_CHARS) -> str:
    text = value if isinstance(value, str) else str(value if value is not None else "")
    if len(text) <= limit:
        return text
    return text[: max(0, limit - 24)] + "\n…（内容已截断）"


def _atomic_write_json(path: Path, payload: Dict[str, Any]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(str(path.parent), 0o700)
    except OSError:
        pass
    fd, tmp = tempfile_mkstemp(path.parent, path.name)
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


def tempfile_mkstemp(directory: Path, name: str):
    import tempfile

    return tempfile.mkstemp(prefix="." + name + ".", dir=str(directory))


def _bounded(obj: Any, limit: int = MAX_EVENT_FIELDS_CHARS) -> Any:
    """Trim oversized strings in event payloads recursively."""
    if isinstance(obj, str):
        return obj if len(obj) <= limit else obj[:limit] + "…（已截断）"
    if isinstance(obj, list):
        return [_bounded(item, limit) for item in obj[:200]]
    if isinstance(obj, dict):
        out: Dict[str, Any] = {}
        for key, value in list(obj.items())[:80]:
            out[str(key)] = _bounded(value, limit)
        return out
    if obj is None or isinstance(obj, (bool, int, float)):
        return obj
    return _bounded(str(obj), limit)


def _extract_result_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: List[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                text = item.get("text")
                if isinstance(text, str):
                    parts.append(text)
                elif item.get("type") == "image":
                    parts.append("[图片]")
        return "\n".join(parts)
    if isinstance(content, dict):
        if isinstance(content.get("text"), str):
            return content["text"]
        return json.dumps(content, ensure_ascii=False)
    return str(content if content is not None else "")


def _git_cmd(workspace_dir: str, args: List[str], timeout: float = 10.0,
             identity: bool = False) -> subprocess.CompletedProcess:
    argv = ["git"]
    if identity:
        argv.extend(["-c", "user.name=Agent Office",
                     "-c", "user.email=agent-office@local"])
    argv.extend(["-C", workspace_dir] + list(args))
    return subprocess.run(
        argv, capture_output=True, text=True, timeout=timeout,
        env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"})


def _git_status_entries(workspace_dir: str) -> List[Dict[str, str]]:
    try:
        proc = _git_cmd(workspace_dir, ["status", "--porcelain=v1", "-uall"])
    except Exception:
        return []
    if proc.returncode != 0:
        return []
    rows: List[Dict[str, str]] = []
    for line in (proc.stdout or "").splitlines():
        if len(line) < 4:
            continue
        code_text = line[:2]
        path = line[3:].strip()
        if " -> " in path:
            path = path.split(" -> ", 1)[1].strip()
        rows.append({"status": code_text.strip() or "M", "path": path,
                     "untracked": code_text == "??"})
    return rows


class SessionOwner:
    def __init__(self, spec: Dict[str, Any], spec_path: Path) -> None:
        self.spec = dict(spec or {})
        self.spec_path = spec_path
        self.session_id = str(self.spec.get("sessionId") or "")
        self.session_dir = Path(str(self.spec.get("sessionDir") or "")).expanduser()
        self.workspace_id = str(self.spec.get("workspaceId") or "")
        state_dir = str(self.spec.get("stateDir") or "").strip()
        if not state_dir:
            try:
                state_dir = str(self.session_dir.parent.parent)
            except Exception:
                state_dir = ""
        self.permission_store = (
            agent_permissions.PermissionStore(state_dir)
            if agent_permissions is not None and state_dir else None)
        self.workspace_dir = str(self.spec.get("cwd") or "")
        self.agent_kind = str(self.spec.get("agentKind") or "claude").lower()
        self.binary = str(self.spec.get("binary") or "")
        self.model = str(self.spec.get("model") or "")
        self.effort = str(self.spec.get("effort") or "")
        self.permission_mode = str(self.spec.get("permissionMode") or "auto-edits")
        self.system_prompt = str(self.spec.get("systemPrompt") or "")
        self.extra_env = dict(self.spec.get("env") or {})
        self.owner_token = str(self.spec.get("ownerToken") or "")
        self.events_path = self.session_dir / "events.jsonl"
        self.stderr_path = self.session_dir / "stderr.log"
        self.owner_path = self.session_dir / "owner.json"
        self.lock = threading.RLock()
        self.write_lock = threading.Lock()
        self.events: List[Dict[str, Any]] = []
        self.seq = 0
        self.status = "starting"
        self.agent_session_id = str(self.spec.get("resumeSessionId") or "")
        self.queued: List[Dict[str, Any]] = []
        self.pending: Dict[str, Dict[str, Any]] = {}
        self.always_allow: set = set()
        self.stream_buffer = ""
        self.stream_flushed_at = 0.0
        self.proc: Optional[subprocess.Popen] = None
        self.proc_generation = 0
        self.turn_active = False
        self.stop_requested = False
        self.last_error = ""
        self.started_at = _now_iso()
        self.updated_at = self.started_at
        self._load_existing_events()

    # ------------------------------------------------------------------ storage
    def _load_existing_events(self) -> None:
        self.session_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(str(self.session_dir), 0o700)
        except OSError:
            pass
        existing: List[Dict[str, Any]] = []
        if self.events_path.is_file():
            try:
                with open(self.events_path, "r", encoding="utf-8", errors="replace") as handle:
                    for line in handle:
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            item = json.loads(line)
                        except Exception:
                            continue
                        if isinstance(item, dict) and isinstance(item.get("seq"), int):
                            existing.append(item)
            except OSError:
                existing = []
        existing.sort(key=lambda row: int(row.get("seq") or 0))
        self.events = existing
        self.seq = max([int(row.get("seq") or 0) for row in existing] or [0])
        for row in reversed(existing):
            if row.get("type") == "session_ready" and row.get("agentSessionId"):
                if not self.agent_session_id:
                    self.agent_session_id = str(row.get("agentSessionId") or "")
                break
        if existing:
            last = existing[-1]
            if last.get("type") == "status" and last.get("status"):
                self.status = str(last.get("status"))
            elif last.get("type") == "exited":
                self.status = "exited"

    def _append_event_locked(self, event_type: str, fields: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        self.seq += 1
        event: Dict[str, Any] = {
            "seq": self.seq,
            "ts": _now_iso(),
            "type": str(event_type),
        }
        for key, value in (fields or {}).items():
            if key in ("seq", "ts", "type"):
                continue
            event[key] = _bounded(value)
        self.events.append(event)
        if len(self.events) > 6000:
            self.events = self.events[-5000:]
        line = json.dumps(event, ensure_ascii=False) + "\n"
        try:
            fd = os.open(str(self.events_path), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            try:
                os.write(fd, line.encode("utf-8"))
            finally:
                os.close(fd)
        except OSError:
            pass
        self.updated_at = str(event["ts"])
        return event

    def emit(self, event_type: str, fields: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        with self.lock:
            return self._append_event_locked(event_type, fields)

    def _flush_stream_locked(self) -> None:
        """Emit buffered assistant partial text as one ``assistant_delta`` event."""
        text = self.stream_buffer
        if not text:
            return
        self.stream_buffer = ""
        self.stream_flushed_at = time.monotonic()
        self._append_event_locked("assistant_delta", {"text": text})

    def set_status_locked(self, status: str, error: str = "") -> None:
        changed = status != self.status
        self.status = status
        if error:
            self.last_error = error
        if changed:
            self._append_event_locked("status", {"status": status})

    def set_status(self, status: str, error: str = "") -> None:
        with self.lock:
            self.set_status_locked(status, error)

    def summary_locked(self) -> Dict[str, Any]:
        return {
            "status": self.status,
            "agentSessionId": self.agent_session_id,
            "lastSeq": self.seq,
            "queuedCount": len(self.queued),
            "pendingPermissions": [
                {"requestId": key, **value.get("public", {})}
                for key, value in self.pending.items()
            ],
            "lastError": self.last_error,
            "ownerAlive": True,
            "pid": os.getpid(),
            "updatedAt": self.updated_at,
        }

    def summary(self) -> Dict[str, Any]:
        with self.lock:
            return self.summary_locked()

    def events_since(self, since: int, limit: int = 1000) -> Dict[str, Any]:
        with self.lock:
            if since < 0:
                since = 0
            rows = [row for row in self.events if int(row.get("seq") or 0) > since]
            has_more = len(rows) > limit
            rows = rows[:limit]
            next_seq = max(
                [int(row.get("seq") or 0) for row in rows] or [since])
            payload = self.summary_locked()
            payload.update({
                "ok": True,
                "events": rows,
                "nextSeq": next_seq,
                "latestSeq": self.seq,
                "hasMore": has_more,
            })
            return payload

    # --------------------------------------------------------------- processes
    def _agent_env(self) -> Dict[str, str]:
        env = dict(os.environ)
        env.update({str(k): str(v) for k, v in self.extra_env.items()})
        env["AO_AGENT_SESSION_ID"] = self.session_id
        env["AO_AGENT_KIND"] = self.agent_kind
        env.setdefault("AO_BRIDGE_URL", str(self.spec.get("bridgeUrl") or "http://127.0.0.1:8787"))
        return env

    def _claude_command(self, resume_session_id: str = "") -> List[str]:
        mode_map = {
            "supervised": "manual",
            "auto-edits": "acceptEdits",
            "auto": "auto",
        }
        claude_mode = mode_map.get(self.permission_mode, "acceptEdits")
        argv = [
            self.binary,
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--permission-mode",
            claude_mode,
            "--permission-prompt-tool",
            "stdio",
        ]
        if self.system_prompt:
            argv.extend(["--append-system-prompt", self.system_prompt])
        if self.model:
            argv.extend(["--model", self.model])
        if self.effort:
            argv.extend(["--effort", self.effort])
        if resume_session_id:
            argv.extend(["--resume", resume_session_id])
        return argv

    def _codex_parent_args(self) -> List[str]:
        argv = [
            self.binary,
            "exec",
            "--json",
            "--sandbox",
            "workspace-write",
            "-c",
            "sandbox_workspace_write.network_access=true",
        ]
        if self.model:
            argv.extend(["--model", self.model])
        if self.effort:
            argv.extend(["-c", "model_reasoning_effort=" + self.effort])
        return argv

    def _spawn_claude_locked(self, resume_session_id: str = "") -> Optional[subprocess.Popen]:
        argv = self._claude_command(resume_session_id)
        self.proc_generation += 1
        generation = self.proc_generation
        try:
            proc = subprocess.Popen(
                argv,
                cwd=self.workspace_dir or None,
                env=self._agent_env(),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
                bufsize=0,
            )
        except Exception as exc:
            message = "无法启动 Agent 进程: " + str(exc)[:240]
            self._append_event_locked("error", {"message": message, "code": "spawn_failed"})
            self.set_status_locked("failed", message)
            return None
        self.proc = proc
        self.turn_active = False
        self.stop_requested = False
        self.last_error = ""
        self._append_event_locked("status", {"status": "idle"})
        self.status = "idle"
        threading.Thread(
            target=self._read_claude_stdout, args=(proc, generation), daemon=True
        ).start()
        threading.Thread(
            target=self._read_stderr, args=(proc, generation), daemon=True
        ).start()
        threading.Thread(
            target=self._wait_process, args=(proc, generation, "claude"), daemon=True
        ).start()
        return proc

    def _spawn_codex_turn_locked(self, text: str) -> bool:
        self._checkpoint_locked()
        argv = self._codex_parent_args()
        if self.agent_session_id:
            argv.extend(["resume", self.agent_session_id, "-"])
        else:
            argv.append("-")
        self.proc_generation += 1
        generation = self.proc_generation
        try:
            proc = subprocess.Popen(
                argv,
                cwd=self.workspace_dir or None,
                env=self._agent_env(),
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
                bufsize=0,
            )
        except Exception as exc:
            message = "无法启动 Codex 进程: " + str(exc)[:240]
            self._append_event_locked("error", {"message": message, "code": "spawn_failed"})
            self.set_status_locked("failed", message)
            return False
        self.proc = proc
        self.turn_active = True
        try:
            if proc.stdin is not None:
                proc.stdin.write(text.encode("utf-8"))
                proc.stdin.flush()
                proc.stdin.close()
        except Exception:
            pass
        self.set_status_locked("running")
        threading.Thread(
            target=self._read_codex_stdout, args=(proc, generation), daemon=True
        ).start()
        threading.Thread(
            target=self._read_stderr, args=(proc, generation), daemon=True
        ).start()
        threading.Thread(
            target=self._wait_process, args=(proc, generation, "codex"), daemon=True
        ).start()
        return True

    def start_initial_agent(self) -> None:
        with self.lock:
            if self.agent_kind == "codex":
                self.set_status_locked("idle")
                return
            if not self.binary or not os.path.exists(self.binary):
                message = "未找到 Claude Code 可执行文件: " + (self.binary or "(空)")
                self._append_event_locked("error", {"message": message, "code": "agent_missing"})
                self.set_status_locked("failed", message)
                return
            self._spawn_claude_locked(self.agent_session_id)

    def _read_stderr(self, proc: subprocess.Popen, generation: int) -> None:
        try:
            for raw in iter(proc.stderr.readline, b""):
                if not raw:
                    break
                text = raw.decode("utf-8", "replace")
                try:
                    with open(self.stderr_path, "ab") as handle:
                        handle.write(text.encode("utf-8", "replace"))
                        if handle.tell() > 256 * 1024:
                            handle.seek(0)
                            handle.truncate(0)
                except OSError:
                    pass
        except Exception:
            pass

    def _wait_process(self, proc: subprocess.Popen, generation: int, kind: str) -> None:
        try:
            code = proc.wait()
        except Exception:
            code = -1
        with self.lock:
            if generation != self.proc_generation:
                return
            if self.stop_requested:
                return
            if kind == "codex":
                # Codex turn process ended; the JSONL reader already finalized
                # or we finalize here if no result event was seen.
                self.turn_active = False
                if self.status == "running":
                    if code not in (0, None):
                        self._append_event_locked("error", {
                            "message": "Codex 进程异常退出（退出码 %s）" % code,
                            "code": "agent_exited",
                        })
                        self.set_status_locked("failed")
                    else:
                        self._append_event_locked("turn_complete", {
                            "subtype": "success", "isError": False})
                        self.set_status_locked("idle")
                return
            self.turn_active = False
            self._fail_pending_locked("会话进程已退出")
            self._append_event_locked("exited", {"code": code})
            if code not in (0, None):
                self.last_error = "Agent 进程异常退出（退出码 %s）" % code
                self._append_event_locked("error", {
                    "message": self.last_error, "code": "agent_exited"})
                self.set_status_locked("failed", self.last_error)
            else:
                self.set_status_locked("exited")
            self.queued = []

    def _checkpoint_locked(self) -> Optional[str]:
        workspace = self.workspace_dir
        if not workspace or not os.path.isdir(workspace):
            return None
        try:
            inside = _git_cmd(workspace, ["rev-parse", "--is-inside-work-tree"])
        except Exception:
            return None
        if inside.returncode != 0 or (inside.stdout or "").strip() != "true":
            return None
        rows = _git_status_entries(workspace)
        untracked = [row["path"] for row in rows if row.get("untracked")]
        snapshot = ""
        try:
            proc = _git_cmd(
                workspace, ["stash", "create"], identity=True, timeout=15.0)
            if proc.returncode == 0:
                snapshot = (proc.stdout or "").strip()
        except Exception:
            snapshot = ""
        has_changes = bool(snapshot) or bool(untracked) or bool(rows)
        checkpoint_id = "chk-" + secrets.token_hex(4)
        summary = ("回合前检查点" if not rows
                   else "%d 个文件存在未提交改动" % len(rows))
        self._append_event_locked("checkpoint", {
            "checkpointId": checkpoint_id,
            "snapshot": snapshot,
            "untracked": untracked,
            "hasChanges": has_changes,
            "summary": summary,
        })
        return checkpoint_id

    def _fail_pending_locked(self, reason: str) -> None:
        if not self.pending:
            return
        for request_id in list(self.pending.keys()):
            self._append_event_locked("permission_resolved", {
                "requestId": request_id, "decision": "cancelled", "reason": reason})
        self.pending = {}

    # -------------------------------------------------------------- claude I/O
    def _write_claude_line(self, payload: Dict[str, Any]) -> bool:
        with self.write_lock:
            proc = self.proc
            if proc is None or proc.stdin is None or proc.poll() is not None:
                return False
            try:
                line = json.dumps(payload, ensure_ascii=False) + "\n"
                proc.stdin.write(line.encode("utf-8"))
                proc.stdin.flush()
                return True
            except Exception:
                return False

    def _auto_allow_policy(self) -> Dict[str, Any]:
        """Read the global auto-allow policy fresh on every request."""
        store = self.permission_store
        if store is None:
            return {"enabled": False, "allowHighRisk": False}
        try:
            policy = store.auto_allow_policy()
            if not isinstance(policy, dict):
                return {"enabled": False, "allowHighRisk": False}
            return {
                "enabled": bool(policy.get("enabled")),
                "allowHighRisk": bool(policy.get("allowHighRisk")),
            }
        except Exception:
            return {"enabled": False, "allowHighRisk": False}

    def _auto_allow_all_enabled(self) -> bool:
        """Compatibility wrapper: effective switch state."""
        return bool(self._auto_allow_policy().get("enabled"))

    def _resolve_auto_allow_all_locked(
            self, request_id: str, tool_input: Dict[str, Any], tool_key: str,
            classification: Dict[str, Any]) -> bool:
        """Allow one request via the global switch; False if the write fails."""
        ok = self._write_claude_line({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": request_id,
                "response": {"behavior": "allow", "updatedInput": tool_input},
            },
        })
        if not ok:
            return False
        self._append_event_locked("permission_resolved", {
            "requestId": request_id,
            "decision": "allow", "auto": True, "autoAllowAll": True,
            "toolKey": tool_key,
            "risk": classification["risk"],
            "resourceLabel": classification["resourceLabel"],
        })
        if self.permission_store is not None and agent_permissions is not None:
            try:
                self.permission_store.append_audit(
                    self.session_id, "resolved", self.workspace_id,
                    requestId=request_id, toolKey=tool_key,
                    risk=classification["risk"],
                    decision="auto_allow", scope="auto_allow_all",
                    resourceHash=agent_permissions._hash_text(
                        classification["resourceKey"])[:24],
                    resourcePreview=classification["resourceLabel"])
            except Exception:
                pass
        return True

    def _send_claude_text_locked(self, text: str) -> bool:
        ok = self._write_claude_line({
            "type": "user",
            "message": {"role": "user", "content": [{"type": "text", "text": text}]},
        })
        if ok:
            self.stream_buffer = ""
            self.turn_active = True
            self.set_status_locked("running")
        return ok

    def _read_claude_stdout(self, proc: subprocess.Popen, generation: int) -> None:
        try:
            for raw in iter(proc.stdout.readline, b""):
                if not raw:
                    break
                text = raw.decode("utf-8", "replace").strip()
                if not text:
                    continue
                try:
                    obj = json.loads(text)
                except Exception:
                    continue
                if not isinstance(obj, dict):
                    continue
                with self.lock:
                    if generation != self.proc_generation:
                        return
                    self._handle_claude_event_locked(obj)
        except Exception:
            pass

    def _handle_claude_event_locked(self, obj: Dict[str, Any]) -> None:
        kind = str(obj.get("type") or "")
        if kind == "system":
            if obj.get("subtype") == "init":
                sid = str(obj.get("session_id") or "")
                if SESSION_ID_RE.match(sid):
                    self.agent_session_id = sid
                fields: Dict[str, Any] = {
                    "agentSessionId": self.agent_session_id,
                    "cwd": str(obj.get("cwd") or self.workspace_dir),
                    "model": str(obj.get("model") or self.model),
                    "permissionMode": self.permission_mode,
                }
                self._append_event_locked("session_ready", fields)
            return
        if kind == "assistant":
            self._flush_stream_locked()
            message = obj.get("message") if isinstance(obj.get("message"), dict) else {}
            content = message.get("content") if isinstance(message.get("content"), list) else []
            for block in content:
                if not isinstance(block, dict):
                    continue
                block_type = str(block.get("type") or "")
                if block_type == "text":
                    text = str(block.get("text") or "").strip()
                    if text:
                        self._append_event_locked("assistant_text", {"text": text})
                elif block_type == "tool_use":
                    self._append_event_locked("tool_use", {
                        "toolUseId": str(block.get("id") or ""),
                        "name": str(block.get("name") or "工具"),
                        "input": block.get("input") if isinstance(block.get("input"), dict) else {"value": block.get("input")},
                    })
            return
        if kind == "user":
            self._flush_stream_locked()
            message = obj.get("message") if isinstance(obj.get("message"), dict) else {}
            content = message.get("content") if isinstance(message.get("content"), list) else []
            for block in content:
                if not isinstance(block, dict):
                    continue
                if block.get("type") == "tool_result":
                    text = _extract_result_content(block.get("content"))
                    self._append_event_locked("tool_result", {
                        "toolUseId": str(block.get("tool_use_id") or ""),
                        "content": _truncate(text, MAX_TOOL_RESULT_CHARS),
                        "isError": bool(block.get("is_error")),
                    })
            return
        if kind == "control_request":
            request = obj.get("request") if isinstance(obj.get("request"), dict) else {}
            subtype = str(request.get("subtype") or "")
            if subtype != "can_use_tool":
                return
            request_id = str(obj.get("request_id") or ("perm-" + secrets.token_hex(4)))
            tool_name = str(request.get("display_name") or request.get("tool_name") or "工具")
            raw_tool_key = str(request.get("tool_name") or tool_name)
            tool_input = request.get("input") if isinstance(request.get("input"), dict) else {}
            if agent_permissions is not None:
                classification = agent_permissions.classify_request(
                    raw_tool_key, tool_input, self.workspace_dir)
            else:
                classification = {
                    "toolKey": raw_tool_key, "resourceKey": raw_tool_key,
                    "resourceLabel": tool_name, "risk": "medium",
                    "allowedScopes": ["once", "session", "project"],
                }
            public = {
                "requestId": request_id,
                "toolName": tool_name,
                "toolKey": classification["toolKey"],
                "input": tool_input,
                "description": str(request.get("description") or ""),
                "risk": classification["risk"],
                "allowedScopes": classification["allowedScopes"],
                "resourceLabel": classification["resourceLabel"],
            }
            tool_key = classification["toolKey"]
            self._append_event_locked("permission_request", public)
            if self.permission_store is not None and agent_permissions is not None:
                try:
                    self.permission_store.append_audit(
                        self.session_id, "requested",
                        self.workspace_id, requestId=request_id,
                        toolKey=tool_key, risk=classification["risk"],
                        resourceHash=agent_permissions._hash_text(
                            classification["resourceKey"])[:24],
                        resourcePreview=classification["resourceLabel"])
                except Exception:
                    pass
            policy = self._auto_allow_policy()
            if (policy.get("enabled") and
                    (policy.get("allowHighRisk") or
                     classification.get("risk") != "high") and
                    self._resolve_auto_allow_all_locked(
                        request_id, tool_input, tool_key, classification)):
                return
            matched_rule = None
            if self.permission_store is not None and agent_permissions is not None:
                try:
                    matched_rule = self.permission_store.match_rule(
                        self.session_id, self.workspace_id, tool_key,
                        classification["resourceKey"],
                        risk=classification["risk"])
                except Exception:
                    matched_rule = None
            legacy_auto = (
                matched_rule is None and bool(tool_key) and
                tool_key in self.always_allow and
                classification.get("risk") != "high")
            if matched_rule is not None or legacy_auto:
                ok = self._write_claude_line({
                    "type": "control_response",
                    "response": {
                        "subtype": "success",
                        "request_id": request_id,
                        "response": {"behavior": "allow",
                                     "updatedInput": tool_input},
                    },
                })
                if ok:
                    scope = (str(matched_rule.get("scope") or "session")
                             if matched_rule else "session")
                    rule_id = (str(matched_rule.get("id") or "")
                               if matched_rule else "")
                    self._append_event_locked("permission_resolved", {
                        "requestId": request_id,
                        "decision": "allow_always", "auto": True,
                        "scope": scope, "ruleId": rule_id,
                        "toolKey": tool_key,
                        "risk": classification["risk"],
                        "resourceLabel": classification["resourceLabel"]})
                    if self.permission_store is not None:
                        try:
                            self.permission_store.append_audit(
                                self.session_id, "resolved",
                                self.workspace_id, requestId=request_id,
                                toolKey=tool_key,
                                risk=classification["risk"],
                                decision="auto_allow", scope=scope,
                                ruleId=rule_id,
                                resourceHash=agent_permissions._hash_text(
                                    classification["resourceKey"])[:24],
                                resourcePreview=classification["resourceLabel"])
                        except Exception:
                            pass
                    return
            self.pending[request_id] = {
                "public": public,
                "toolName": raw_tool_key,
                "input": tool_input,
                "classification": classification,
            }
            self.set_status_locked("waiting_permission")
            return
        if kind == "result":
            self._flush_stream_locked()
            subtype = str(obj.get("subtype") or "")
            is_error = bool(obj.get("is_error")) or subtype not in ("success", "")
            fields = {
                "subtype": subtype or ("error" if is_error else "success"),
                "isError": is_error,
                "resultText": _truncate(str(obj.get("result") or ""), 4000) if obj.get("result") is not None else "",
                "durationMs": obj.get("duration_ms"),
                "costUsd": obj.get("total_cost_usd"),
            }
            if isinstance(obj.get("usage"), dict):
                fields["usage"] = obj.get("usage")
            self._append_event_locked("turn_complete", fields)
            self.turn_active = False
            if self.queued and self.proc is not None and self.proc.poll() is None:
                next_item = self.queued.pop(0)
                self._checkpoint_locked()
                if self._send_claude_text_locked(str(next_item.get("text") or "")):
                    return
            self.set_status_locked("idle")
            return
        if kind == "stream_event":
            # --include-partial-messages yields live text deltas; buffer them
            # into bounded assistant_delta events so the thread can render the
            # reply while the model is still generating.
            inner = obj.get("event") if isinstance(obj.get("event"), dict) else {}
            etype = str(inner.get("type") or "")
            if etype == "content_block_delta":
                delta = inner.get("delta") if isinstance(inner.get("delta"), dict) else {}
                if str(delta.get("type") or "") == "text_delta":
                    chunk = str(delta.get("text") or "")
                    if chunk:
                        self.stream_buffer += chunk
                        if (len(self.stream_buffer) >= 40 or
                                time.monotonic() - self.stream_flushed_at >= 0.2):
                            self._flush_stream_locked()
            elif etype in ("content_block_stop", "message_stop"):
                self._flush_stream_locked()
            return
        # control_response, rate_limit_event, etc. are ignored for now.

    # --------------------------------------------------------------- codex I/O
    def _read_codex_stdout(self, proc: subprocess.Popen, generation: int) -> None:
        saw_result = False
        try:
            for raw in iter(proc.stdout.readline, b""):
                if not raw:
                    break
                text = raw.decode("utf-8", "replace").strip()
                if not text:
                    continue
                try:
                    obj = json.loads(text)
                except Exception:
                    continue
                if not isinstance(obj, dict):
                    continue
                with self.lock:
                    if generation != self.proc_generation:
                        return
                    event_type = str(obj.get("type") or "")
                    if event_type == "thread.started":
                        tid = str(obj.get("thread_id") or "")
                        if SESSION_ID_RE.match(tid):
                            self.agent_session_id = tid
                            self._append_event_locked("session_ready", {
                                "agentSessionId": tid,
                                "cwd": self.workspace_dir,
                                "model": self.model,
                                "permissionMode": self.permission_mode,
                            })
                    elif event_type == "item.completed":
                        item = obj.get("item") if isinstance(obj.get("item"), dict) else {}
                        self._handle_codex_item_locked(item)
                    elif event_type == "turn.completed":
                        saw_result = True
                        usage = obj.get("usage") if isinstance(obj.get("usage"), dict) else {}
                        self._append_event_locked("turn_complete", {
                            "subtype": "success",
                            "isError": False,
                            "usage": usage,
                        })
                        self.turn_active = False
                        if self.queued and self.agent_kind == "codex":
                            next_item = self.queued.pop(0)
                            self.turn_active = False
                            threading.Thread(
                                target=self._codex_next_turn,
                                args=(str(next_item.get("text") or ""),),
                                daemon=True,
                            ).start()
                        else:
                            self.set_status_locked("idle")
                    elif event_type in ("turn.failed", "error"):
                        saw_result = True
                        error = obj.get("error") if isinstance(obj.get("error"), dict) else {}
                        message = str(error.get("message") or obj.get("message") or "Codex 回合失败")
                        self._append_event_locked("error", {
                            "message": message[:1200], "code": "codex_turn_failed"})
                        self._append_event_locked("turn_complete", {
                            "subtype": "error", "isError": True, "resultText": message[:1000]})
                        self.turn_active = False
                        self.set_status_locked("idle")
        except Exception:
            pass
        finally:
            if saw_result:
                pass

    def _codex_next_turn(self, text: str) -> None:
        with self.lock:
            if self.agent_kind == "codex" and not self.stop_requested:
                self._spawn_codex_turn_locked(text)

    def _handle_codex_item_locked(self, item: Dict[str, Any]) -> None:
        item_type = str(item.get("type") or "")
        item_id = str(item.get("id") or "")
        if item_type in ("agent_message", "assistant_message"):
            text = str(item.get("text") or "").strip()
            if text:
                self._append_event_locked("assistant_text", {"text": text})
        elif item_type == "command_execution":
            command = str(item.get("command") or "")
            self._append_event_locked("tool_use", {
                "toolUseId": item_id,
                "name": "Bash",
                "input": {"command": command},
            })
            output = str(item.get("aggregated_output") or "")
            exit_code = item.get("exit_code")
            self._append_event_locked("tool_result", {
                "toolUseId": item_id,
                "content": _truncate(output, MAX_TOOL_RESULT_CHARS),
                "isError": bool(exit_code not in (0, None)),
            })
        elif item_type == "file_change":
            changes = item.get("changes") if isinstance(item.get("changes"), list) else []
            paths = []
            for change in changes:
                if isinstance(change, dict):
                    path = change.get("path") or change.get("file")
                    if path:
                        paths.append(str(path))
            self._append_event_locked("tool_use", {
                "toolUseId": item_id,
                "name": "Edit",
                "input": {"file_path": ", ".join(paths) or "(文件修改)", "changes": changes},
            })
            self._append_event_locked("tool_result", {
                "toolUseId": item_id,
                "content": "已修改: " + (", ".join(paths) or "文件"),
                "isError": False,
            })
        elif item_type == "error":
            self._append_event_locked("error", {
                "message": str(item.get("message") or "Codex 错误")[:1200],
                "code": "codex_item_error",
            })

    # ------------------------------------------------------------ control ops
    def send_message(self, text: str, mode: str, request_id: str) -> Dict[str, Any]:
        text = str(text or "")
        if not text.strip():
            return {"ok": False, "error": "消息不能为空", "code": "empty_message", "httpStatus": 400}
        if len(text) > MAX_TEXT_CHARS:
            return {"ok": False, "error": "消息过长", "code": "message_too_long", "httpStatus": 413}
        mode = str(mode or "").lower()
        if mode not in ("queue", "immediate", "interrupt"):
            mode = "queue"
        request_id = str(request_id or ("msg-" + secrets.token_hex(4)))[:80]
        with self.lock:
            if self.agent_kind == "codex":
                if self.stop_requested:
                    return {"ok": False, "error": "会话已停止", "code": "session_stopped", "httpStatus": 409}
                active = self.turn_active and self.proc is not None and self.proc.poll() is None
                if active or self.queued:
                    self.queued.append({"text": text, "requestId": request_id, "mode": mode})
                    self._append_event_locked("user_message", {
                        "text": text, "requestId": request_id, "queued": True})
                    return {"ok": True, "accepted": True, "queued": True,
                            **self.summary_locked()}
                self._append_event_locked("user_message", {
                    "text": text, "requestId": request_id, "queued": False})
                ok = self._spawn_codex_turn_locked(text)
                if not ok:
                    return {"ok": False, "error": self.last_error or "无法启动 Codex",
                            "code": "spawn_failed", "httpStatus": 500}
                return {"ok": True, "accepted": True, "queued": False,
                        **self.summary_locked()}
            proc = self.proc
            if proc is None or proc.poll() is not None:
                return {"ok": False, "error": "会话未运行，请先恢复会话",
                        "code": "session_not_running", "httpStatus": 409}
            if self.status == "waiting_permission" or self.turn_active or self.queued:
                self.queued.append({"text": text, "requestId": request_id, "mode": mode})
                self._append_event_locked("user_message", {
                    "text": text, "requestId": request_id, "queued": True})
                if mode == "interrupt" and self.turn_active:
                    self._send_interrupt_locked()
                return {"ok": True, "accepted": True, "queued": True,
                        **self.summary_locked()}
            self._checkpoint_locked()
            self._append_event_locked("user_message", {
                "text": text, "requestId": request_id, "queued": False})
            ok = self._send_claude_text_locked(text)
            if not ok:
                self.last_error = "无法写入 Agent 输入"
                self._append_event_locked("error", {
                    "message": self.last_error, "code": "send_failed"})
                return {"ok": False, "error": self.last_error,
                        "code": "send_failed", "httpStatus": 502}
            return {"ok": True, "accepted": True, "queued": False,
                    **self.summary_locked()}

    def respond_permission(self, request_id: str, decision: str, reason: str = "",
                           scope: str = "") -> Dict[str, Any]:
        decision = str(decision or "").lower()
        if decision not in ("allow", "allow_always", "deny"):
            return {"ok": False, "error": "无效的审批决定", "code": "bad_decision", "httpStatus": 400}
        with self.lock:
            pending = self.pending.get(request_id)
            if not pending:
                return {"ok": False, "error": "审批请求不存在或已处理",
                        "code": "permission_not_found", "httpStatus": 404}
            classification = pending.get("classification") or {}
            allowed_scopes = list(
                classification.get("allowedScopes") or
                ["once", "session", "project"])
            chosen_scope = str(scope or "").strip().lower() or "session"
            if decision == "allow_always":
                if chosen_scope not in ("session", "project", "user"):
                    return {"ok": False, "error": "不支持的授权范围",
                            "code": "bad_scope", "httpStatus": 400}
                if chosen_scope not in allowed_scopes:
                    return {
                        "ok": False,
                        "error": "高风险操作只能允许一次，不能持久放行",
                        "code": "scope_not_allowed", "httpStatus": 400,
                    }
            proc = self.proc
            if proc is None or proc.poll() is not None:
                return {"ok": False, "error": "会话进程未运行",
                        "code": "session_not_running", "httpStatus": 409}
            if decision == "deny":
                response = {"behavior": "deny",
                            "message": str(reason or "用户拒绝了该操作")[:500],
                            "interrupt": False}
            else:
                response = {"behavior": "allow", "updatedInput": pending.get("input") or {}}
            ok = self._write_claude_line({
                "type": "control_response",
                "response": {
                    "subtype": "success",
                    "request_id": request_id,
                    "response": response,
                },
            })
            if not ok:
                return {"ok": False, "error": "无法写入审批结果", "code": "send_failed", "httpStatus": 502}
            rule_id = ""
            if decision == "allow_always":
                tool_key = str(classification.get("toolKey") or "")
                if not tool_key and agent_permissions is not None:
                    tool_key = agent_permissions.normalize_tool_key(
                        pending.get("toolName"))
                resource_key = str(
                    classification.get("resourceKey") or
                    pending.get("toolName") or "")
                resource_label = str(classification.get("resourceLabel") or "")
                risk = str(classification.get("risk") or "medium")
                # Bash commands differ every turn, so an exact command hash rule
                # would almost never match again. Session/project trust therefore
                # becomes a tool-scoped rule; high-risk commands still prompt.
                if (tool_key == "Bash" and agent_permissions is not None and
                        chosen_scope in ("session", "project") and
                        risk != "high"):
                    resource_key = agent_permissions.tool_scope_resource_key(
                        tool_key)
                    scope_label = ("本会话" if chosen_scope == "session"
                                   else "本项目")
                    resource_label = (
                        "Bash · %s全部命令（高风险仍需确认）" % scope_label)
                if self.permission_store is not None and agent_permissions is not None:
                    try:
                        rule = self.permission_store.create_rule(
                            chosen_scope, "allow", tool_key, resource_key,
                            resource_label,
                            session_id=self.session_id,
                            workspace_id=self.workspace_id,
                            risk=risk)
                        rule_id = str(rule.get("id") or "")
                    except Exception:
                        # Persisting the rule failed; keep allowing in-session.
                        chosen_scope = "once"
                if not rule_id and tool_key and (
                        chosen_scope == "once" or self.permission_store is None):
                    self.always_allow.add(tool_key)
            self.pending.pop(request_id, None)
            resolved_fields = {
                "requestId": request_id, "decision": decision,
                "toolKey": classification.get("toolKey") or "",
                "risk": classification.get("risk") or "",
                "resourceLabel": classification.get("resourceLabel") or "",
            }
            if decision == "allow_always" and chosen_scope != "once":
                resolved_fields["scope"] = chosen_scope
                if rule_id:
                    resolved_fields["ruleId"] = rule_id
            if decision == "deny" and reason:
                resolved_fields["reason"] = str(reason)[:500]
            self._append_event_locked("permission_resolved", resolved_fields)
            if self.permission_store is not None and agent_permissions is not None:
                try:
                    self.permission_store.append_audit(
                        self.session_id, "resolved", self.workspace_id,
                        requestId=request_id,
                        toolKey=classification.get("toolKey") or "",
                        risk=classification.get("risk") or "",
                        decision=("deny" if decision == "deny" else
                                  ("auto_allow" if False else "allow")),
                        scope=(chosen_scope if decision == "allow_always" else "once"),
                        ruleId=rule_id,
                        reason=str(reason or "")[:500],
                        resourceHash=agent_permissions._hash_text(
                            classification.get("resourceKey") or "")[:24],
                        resourcePreview=classification.get("resourceLabel") or "")
                except Exception:
                    pass
            if not self.pending and self.status == "waiting_permission":
                self.set_status_locked("running" if self.turn_active else "idle")
            return {"ok": True, **self.summary_locked()}

    def _send_interrupt_locked(self) -> bool:
        if self.agent_kind == "codex":
            proc = self.proc
            if proc is not None and proc.poll() is None:
                try:
                    os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
                except Exception:
                    pass
            return True
        return self._write_claude_line({
            "type": "control_request",
            "request_id": "int-" + secrets.token_hex(4),
            "request": {"subtype": "interrupt"},
        })

    def interrupt(self) -> Dict[str, Any]:
        with self.lock:
            if self.turn_active:
                self._send_interrupt_locked()
            return {"ok": True, **self.summary_locked()}

    def stop(self) -> Dict[str, Any]:
        with self.lock:
            self.stop_requested = True
            self.proc_generation += 1
            proc = self.proc
            self.proc = None
            self.turn_active = False
            self.queued = []
            self._fail_pending_locked("会话已停止")
            self.set_status_locked("stopped")
            summary = self.summary_locked()
        if proc is not None and proc.poll() is None:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            except Exception:
                pass
            deadline = time.time() + 2.0
            while time.time() < deadline and proc.poll() is None:
                time.sleep(0.05)
            if proc.poll() is None:
                try:
                    os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                except Exception:
                    pass
        return {"ok": True, "stopped": True, **summary}

    def resume(self) -> Dict[str, Any]:
        with self.lock:
            proc = self.proc
            if proc is not None and proc.poll() is None and self.status in (
                    "idle", "running", "waiting_permission"):
                return {"ok": True, "already": True, **self.summary_locked()}
            if self.agent_kind == "codex":
                self.stop_requested = False
                self.turn_active = False
                self.last_error = ""
                self.set_status_locked("idle")
                return {"ok": True, "resumed": True, **self.summary_locked()}
            self.stop_requested = False
            new_proc = self._spawn_claude_locked(self.agent_session_id)
            if new_proc is None:
                return {"ok": False, "error": self.last_error or "无法恢复会话",
                        "code": "resume_failed", "httpStatus": 500, **self.summary_locked()}
            return {"ok": True, "resumed": True, **self.summary_locked()}

    # ----------------------------------------------------------------- HTTP
    def make_handler(owner: "SessionOwner"):
        class Handler(BaseHTTPRequestHandler):
            server_version = "AgentOfficeChatOwner/" + str(OWNER_VERSION)

            def log_message(self, format, *args):
                return

            def _authorized(self) -> bool:
                auth = str(self.headers.get("Authorization") or "")
                token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
                return bool(token) and hmac.compare_digest(token, owner.owner_token)

            def _send(self, status: int, payload: Dict[str, Any], close_after: bool = False) -> None:
                raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(int(status))
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(raw)
                if close_after:
                    threading.Thread(target=self.server.shutdown, daemon=True).start()

            def _read_json(self) -> Dict[str, Any]:
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                except ValueError:
                    length = 0
                if length <= 0 or length > MAX_BODY_BYTES:
                    return {}
                raw = self.rfile.read(length)
                try:
                    data = json.loads(raw.decode("utf-8"))
                except Exception:
                    return {}
                return data if isinstance(data, dict) else {}

            def _handle(self, method: str) -> None:
                if not self._authorized():
                    self._send(401, {"error": "unauthorized", "code": "unauthorized"})
                    return
                parsed = urlparse(self.path)
                path = parsed.path.rstrip("/") or "/"
                qs = parse_qs(parsed.query)
                try:
                    if method == "GET":
                        if path == "/status":
                            self._send(200, {"ok": True, **owner.summary()})
                        elif path == "/events":
                            try:
                                since = int((qs.get("since") or ["0"])[0])
                            except ValueError:
                                since = 0
                            limit_raw = (qs.get("limit") or ["1000"])[0]
                            try:
                                limit = max(1, min(2000, int(limit_raw)))
                            except ValueError:
                                limit = 1000
                            self._send(200, owner.events_since(since, limit))
                        else:
                            self._send(404, {"error": "not found", "code": "not_found"})
                        return
                    if method != "POST":
                        self._send(405, {"error": "method not allowed", "code": "method_not_allowed"})
                        return
                    body = self._read_json()
                    if path == "/send":
                        result = owner.send_message(
                            body.get("text"), body.get("mode"), body.get("requestId"))
                    elif path == "/permission":
                        result = owner.respond_permission(
                            str(body.get("requestId") or ""),
                            str(body.get("decision") or ""),
                            str(body.get("reason") or ""),
                            str(body.get("scope") or ""))
                    elif path == "/interrupt":
                        result = owner.interrupt()
                    elif path == "/stop":
                        result = owner.stop()
                        self._send(200, result, close_after=True)
                        return
                    elif path == "/resume":
                        result = owner.resume()
                    else:
                        self._send(404, {"error": "not found", "code": "not_found"})
                        return
                    status = int(result.pop("httpStatus", 200) or 200)
                    if not result.get("ok") and status == 200:
                        status = 400
                    self._send(status, result)
                except Exception as exc:
                    self._send(500, {"error": "owner operation failed: " + str(exc)[:200],
                                     "code": "owner_failed"})

            def do_GET(self):
                self._handle("GET")

            def do_POST(self):
                self._handle("POST")

        return Handler

    def serve(self) -> int:
        Handler = SessionOwner.make_handler(self)
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = True
        port = server.server_address[1]
        try:
            _atomic_write_json(self.owner_path, {
                "version": OWNER_VERSION,
                "pid": os.getpid(),
                "port": port,
                "token": self.owner_token,
                "startedAt": self.started_at,
            })
        except Exception as exc:
            print("owner metadata write failed: " + str(exc)[:200], file=sys.stderr)
            return 1
        try:
            if self.spec_path.exists():
                self.spec_path.unlink()
        except OSError:
            pass
        self.start_initial_agent()
        try:
            server.serve_forever(poll_interval=0.2)
        except KeyboardInterrupt:
            pass
        finally:
            try:
                server.server_close()
            except Exception:
                pass
            try:
                self.stop()
            except Exception:
                pass
        return 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Agent Office main-session owner")
    parser.add_argument("--spec", required=True)
    args = parser.parse_args(argv)
    spec_path = Path(args.spec).expanduser()
    try:
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
    except Exception as exc:
        print("invalid owner spec: " + str(exc)[:200], file=sys.stderr)
        return 2
    if not isinstance(spec, dict) or not spec.get("sessionId") or not spec.get("sessionDir"):
        print("owner spec missing sessionId/sessionDir", file=sys.stderr)
        return 2
    owner = SessionOwner(spec, spec_path)
    return owner.serve()


if __name__ == "__main__":
    sys.exit(main())
