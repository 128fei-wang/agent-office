#!/usr/bin/env python3
"""Local MCP stdio process supervisor.

The MCP configuration registry remains owned by ``extensions.py`` in
``<state>/mcp-servers.json``. This module only supervises local stdio
processes; HTTP transports are never spawned. A loopback-only HTTP health
probe is available as an explicit read-only operation.

Runtime state and bounded logs are private local files (directories ``0700``,
files ``0600``). Registry env and header values are never written to runtime
state or logs and are always redacted from public responses.
"""

from __future__ import annotations

import copy
import ctypes
import errno
import hashlib
import ipaddress
import json
import os
import re
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

import extensions

STATE_VERSION = 1
MAX_LOG_BYTES = 64 * 1024
LOG_READ_BYTES = MAX_LOG_BYTES
LOG_SUMMARY_CHARS = 2000
DEFAULT_STOP_GRACE = 3.0
KILL_CONFIRM_TIMEOUT = 1.0
DEFAULT_HTTP_TIMEOUT = 1.5
MAX_HTTP_TIMEOUT = 5.0
DEFAULT_LOG_TAIL_LINES = 200
MAX_LOG_TAIL_LINES = 2000
MASK = extensions.MASK

_URL_CREDENTIAL_RE = re.compile(r"(https?://)([^/\s:@]+:[^/\s@]*@)")
_BEARER_RE = re.compile(r"(?i)\b(Bearer|Basic)\s+([^\s\"',;]+)")
_SECRET_ASSIGN_RE = re.compile(
    r"(?i)\b([A-Z0-9_.-]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|"
    r"AUTHORIZATION)[A-Z0-9_.-]*)(\s*[=:]\s*)(\"[^\"]*\"|'[^']*'|[^\s,;]+)")

_LIBPROC = None
_LIBPROC_LOADED = False
_LIBPROC_LOCK = threading.Lock()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class McpRuntimeError(RuntimeError):
    """Structured runtime error with a stable machine-readable code."""

    def __init__(
            self, message, code="runtime_error", status=400, details=None):
        super().__init__(str(message))
        self.code = code
        self.status = int(status)
        self.details = dict(details) if isinstance(details, dict) else {}


def _now_iso(timestamp=None):
    value = time.time() if timestamp is None else float(timestamp)
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(value))


def _pid_alive(pid):
    try:
        value = int(pid)
    except (TypeError, ValueError):
        return False
    if value <= 0:
        return False
    try:
        os.kill(value, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError as exc:
        return exc.errno == errno.EPERM


def _group_alive(pgid):
    try:
        value = int(pgid)
    except (TypeError, ValueError):
        return False
    if value <= 0:
        return False
    try:
        os.killpg(value, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError as exc:
        return exc.errno == errno.EPERM


def _send_group_signal(pgid, sig):
    """Return (sent, code). Missing groups are reported as already gone."""
    if not isinstance(pgid, int) or pgid <= 0:
        return False, "missing_pgid"
    try:
        os.killpg(pgid, sig)
        return True, ""
    except ProcessLookupError:
        return False, ""
    except PermissionError:
        return False, "permission_denied"
    except OSError as exc:
        if exc.errno == errno.ESRCH:
            return False, ""
        return False, errno.errorcode.get(exc.errno, "os_error")


def _linux_proc_start(pid):
    try:
        raw = Path("/proc/%d/stat" % int(pid)).read_text(encoding="utf-8")
    except OSError:
        return None
    close_paren = raw.rfind(")")
    if close_paren < 0:
        return None
    fields = raw[close_paren + 1:].split()
    if len(fields) <= 19:
        return None
    return "linux:" + fields[19]


def _darwin_proc_start(pid):
    global _LIBPROC, _LIBPROC_LOADED
    if not _LIBPROC_LOADED:
        with _LIBPROC_LOCK:
            if not _LIBPROC_LOADED:
                try:
                    library = ctypes.CDLL(
                        "/usr/lib/libproc.dylib", use_errno=True)
                    library.proc_pidinfo.argtypes = [
                        ctypes.c_int,
                        ctypes.c_int,
                        ctypes.c_uint64,
                        ctypes.c_void_p,
                        ctypes.c_int,
                    ]
                    library.proc_pidinfo.restype = ctypes.c_int
                    _LIBPROC = library
                except (OSError, AttributeError):
                    _LIBPROC = None
                finally:
                    _LIBPROC_LOADED = True
    if _LIBPROC is None:
        return None
    buffer = ctypes.create_string_buffer(136)
    try:
        size = _LIBPROC.proc_pidinfo(int(pid), 3, 0, buffer, 136)
    except (OSError, ValueError):
        return None
    if size < 136:
        return None
    seconds, micros = struct.unpack_from("<QQ", buffer.raw, 120)
    if seconds <= 0:
        return None
    return "darwin:%d.%06d" % (seconds, micros)


def _proc_start(pid):
    """Best-effort PID start identity used to avoid signalling reused PIDs."""
    try:
        value = int(pid)
    except (TypeError, ValueError):
        return ""
    if value <= 0:
        return ""
    if sys.platform.startswith("linux"):
        observed = _linux_proc_start(value)
        if observed:
            return observed
        if os.path.isdir("/proc"):
            return ""
    elif sys.platform == "darwin":
        observed = _darwin_proc_start(value)
        if observed:
            return observed
        if _LIBPROC_LOADED and _LIBPROC is not None:
            return ""
    env = {
        "PATH": os.environ.get("PATH") or "/usr/bin:/bin",
        "LC_ALL": "C",
        "LANG": "C",
    }
    try:
        result = subprocess.run(
            ["ps", "-p", str(value), "-o", "lstart="],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=1.0,
            env=env,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    text = " ".join((result.stdout or "").split())
    return ("ps:" + text) if text else ""


def _observed_command(pid):
    """Return a normalized command line for best-effort identity matching."""
    try:
        value = int(pid)
    except (TypeError, ValueError):
        return ""
    if value <= 0:
        return ""
    if sys.platform.startswith("linux"):
        try:
            raw = Path("/proc/%d/cmdline" % value).read_bytes()
        except OSError:
            raw = b""
        if raw:
            text = raw.decode("utf-8", "replace").replace("\x00", " ")
            return " ".join(text.split())
    env = {
        "PATH": os.environ.get("PATH") or "/usr/bin:/bin",
        "LC_ALL": "C",
        "LANG": "C",
    }
    try:
        result = subprocess.run(
            ["ps", "-p", str(value), "-o", "command="],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=1.0,
            env=env,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return " ".join((result.stdout or "").split())


def _command_fingerprint(parts):
    if isinstance(parts, str):
        normalized = " ".join(parts.split())
    else:
        normalized = " ".join(str(item) for item in parts)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def _signal_name(returncode):
    if isinstance(returncode, bool) or not isinstance(returncode, int):
        return ""
    if returncode >= 0:
        return ""
    try:
        return signal.Signals(-returncode).name
    except ValueError:
        return "SIG%d" % (-returncode)


def _secret_values(row):
    """Collect secret values for output redaction, never for persistence."""
    raw = []
    for field in ("env", "headers"):
        values = row.get(field)
        if not isinstance(values, dict):
            continue
        for value in values.values():
            if isinstance(value, str) and value:
                raw.append(value)
    expanded = set(raw)
    for value in raw:
        parts = value.split()
        if len(parts) == 2 and parts[0].lower() in ("bearer", "basic"):
            if len(parts[1]) >= 4:
                expanded.add(parts[1])
    return sorted(expanded, key=len, reverse=True)


def _redact_text(value, secrets=None):
    text = str(value or "")
    for secret in sorted(
            {item for item in (secrets or [])
             if isinstance(item, str) and item},
            key=len, reverse=True):
        text = text.replace(secret, MASK)
    text = _URL_CREDENTIAL_RE.sub(r"\1" + MASK + "@", text)
    text = _BEARER_RE.sub(r"\1 " + MASK, text)

    def replace_assignment(match):
        return match.group(1) + match.group(2) + MASK

    return _SECRET_ASSIGN_RE.sub(replace_assignment, text)


def _atomic_write_bytes(path, payload, mode=0o600):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=str(path.parent))
    try:
        os.fchmod(fd, mode)
        view = memoryview(payload)
        while view:
            written = os.write(fd, view)
            view = view[written:]
        try:
            os.fsync(fd)
        except OSError:
            pass
        os.close(fd)
        fd = -1
        os.replace(tmp, str(path))
        try:
            os.chmod(str(path), mode)
        except OSError:
            pass
        try:
            dir_fd = os.open(str(path.parent), os.O_RDONLY)
            try:
                os.fsync(dir_fd)
            finally:
                os.close(dir_fd)
        except OSError:
            pass
    finally:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            os.unlink(tmp)
        except OSError:
            pass


def _atomic_write_text(path, text, mode=0o600):
    return _atomic_write_bytes(path, text.encode("utf-8"), mode)


def _ensure_private_dir(path):
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        os.chmod(str(path), 0o700)
    except OSError:
        pass
    return path


def _is_loopback_host(hostname):
    host = str(hostname or "").strip().lower()
    if host == "localhost":
        return True
    if not host:
        return False
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


class McpRuntime:
    """Supervise stdio MCP servers registered in ``extensions.py``."""

    def __init__(
            self, state_dir, stop_grace=DEFAULT_STOP_GRACE,
            log_limit=MAX_LOG_BYTES, http_timeout=DEFAULT_HTTP_TIMEOUT,
            environ=None):
        self.state_dir = Path(state_dir)
        self.runtime_dir = self.state_dir / "mcp-runtime"
        self.log_dir = self.runtime_dir / "logs"
        self.path = self.runtime_dir / "state.json"
        self.lock_path = self.runtime_dir / "runtime.lock"
        self.stop_grace = max(0.0, float(stop_grace))
        self.log_limit = max(1024, min(int(log_limit), MAX_LOG_BYTES))
        self.http_timeout = max(
            0.1, min(float(http_timeout), MAX_HTTP_TIMEOUT))
        self._environ = (
            dict(environ) if isinstance(environ, dict) else None)
        self._state_lock = threading.RLock()
        self._log_lock = threading.RLock()
        self._op_lock = threading.RLock()
        self._op_local = threading.local()
        self._processes = {}
        self._readers = {}
        self._stopping_pids = {}
        self._log_secrets = {}
        self._log_truncated = set()
        _ensure_private_dir(self.runtime_dir)
        _ensure_private_dir(self.log_dir)
        self.data = self._load_state()
        self.reconcile()

    # --------------------------------------------------------------- storage
    def _empty_state(self):
        return {"version": STATE_VERSION, "servers": {}}

    def _load_state(self):
        if not self.path.exists():
            return self._empty_state()
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                raise ValueError("state must be an object")
            try:
                os.chmod(str(self.path), 0o600)
            except OSError:
                pass
            servers = raw.get("servers")
            if not isinstance(servers, dict):
                servers = {}
            return {"version": STATE_VERSION, "servers": {
                str(key): dict(value)
                for key, value in servers.items()
                if isinstance(value, dict)
            }}
        except Exception:
            backup = self.path.with_name(
                self.path.name + ".corrupt-" +
                _now_iso().replace(":", "").replace("-", ""))
            try:
                os.replace(str(self.path), str(backup))
                os.chmod(str(backup), 0o600)
            except OSError:
                pass
            return self._empty_state()

    def _refresh_state_locked(self):
        disk = self._load_state()
        self.data = disk
        return self.data

    def _save_state_locked(self):
        _ensure_private_dir(self.runtime_dir)
        text = json.dumps(
            self.data, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
        _atomic_write_text(self.path, text, 0o600)

    def _ensure_lock_file(self):
        _ensure_private_dir(self.runtime_dir)
        try:
            fd = os.open(
                str(self.lock_path),
                os.O_CREAT | os.O_EXCL | os.O_WRONLY,
                0o600,
            )
        except FileExistsError:
            return
        except OSError:
            try:
                os.chmod(str(self.lock_path), 0o600)
            except OSError:
                pass
            return
        try:
            os.fchmod(fd, 0o600)
        finally:
            os.close(fd)

    class _OperationLock:
        def __init__(self, owner):
            self.owner = owner
            self.handle = None
            self.nested = False

        def __enter__(self):
            depth = getattr(self.owner._op_local, "depth", 0)
            if depth > 0:
                self.nested = True
                self.owner._op_local.depth = depth + 1
                return self
            self.owner._op_lock.acquire()
            try:
                _ensure_private_dir(self.owner.runtime_dir)
                self.owner._ensure_lock_file()
                self.handle = open(
                    str(self.owner.lock_path), "a+", encoding="utf-8")
                try:
                    os.chmod(str(self.owner.lock_path), 0o600)
                except OSError:
                    pass
                try:
                    import fcntl
                    fcntl.flock(self.handle.fileno(), fcntl.LOCK_EX)
                except (ImportError, OSError):
                    pass
            except Exception as exc:
                if self.handle is not None:
                    try:
                        self.handle.close()
                    except OSError:
                        pass
                self.owner._op_lock.release()
                raise McpRuntimeError(
                    "could not acquire MCP runtime lock",
                    "state_dir_error" if isinstance(exc, OSError)
                    else "runtime_error",
                    500) from exc
            self.owner._op_local.depth = 1
            return self

        def __exit__(self, exc_type, exc, tb):
            if self.nested:
                depth = getattr(self.owner._op_local, "depth", 1)
                self.owner._op_local.depth = max(0, depth - 1)
                return False
            try:
                try:
                    import fcntl
                    fcntl.flock(self.handle.fileno(), fcntl.LOCK_UN)
                except (ImportError, OSError):
                    pass
                self.handle.close()
            finally:
                self.owner._op_local.depth = 0
                self.owner._op_lock.release()
            return False

    def _operation(self):
        return self._OperationLock(self)

    # -------------------------------------------------------------- registry
    def _registry_rows(self):
        store = extensions.ExtensionStore(self.state_dir)
        with store.lock:
            return [copy.deepcopy(row) for row in store.data.get("servers", [])
                    if isinstance(row, dict)]

    def _registry_row(self, server_id):
        for row in self._registry_rows():
            if row.get("id") == server_id:
                return row
        raise McpRuntimeError(
            "MCP server not found", "unknown_server", 404)

    # ------------------------------------------------------------------- log
    def _log_path(self, server_id):
        if not re.match(r"^mcp-[0-9a-f]{12}$", str(server_id or "")):
            raise McpRuntimeError(
                "invalid MCP server id", "bad_server_id", 400)
        return self.log_dir / (server_id + ".log")

    def _reset_log(self, server_id):
        path = self._log_path(server_id)
        _ensure_private_dir(self.log_dir)
        with self._log_lock:
            fd = os.open(
                str(path), os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600)
            try:
                os.fchmod(fd, 0o600)
            finally:
                os.close(fd)
            self._log_truncated.discard(server_id)

    def _append_log(self, server_id, chunk, secrets=None):
        if not chunk:
            return
        path = self._log_path(server_id)
        with self._log_lock:
            _ensure_private_dir(self.log_dir)
            previous = b""
            try:
                if path.is_file() and not path.is_symlink():
                    with open(str(path), "rb") as handle:
                        previous = handle.read(self.log_limit)
            except OSError:
                previous = b""
            combined = previous + chunk
            safe_text = _redact_text(
                combined.decode("utf-8", "replace"), secrets or [])
            safe = safe_text.encode("utf-8")
            if len(safe) > self.log_limit:
                safe = safe[-self.log_limit:]
                self._log_truncated.add(server_id)
            try:
                _atomic_write_bytes(path, safe, 0o600)
            except OSError:
                pass

    def _read_server_log(self, server_id, limit=LOG_READ_BYTES):
        path = self._log_path(server_id)
        with self._log_lock:
            if not path.is_file() or path.is_symlink():
                return b"", False
            try:
                try:
                    os.chmod(str(path), 0o600)
                except OSError:
                    pass
                size = path.stat().st_size
                with open(str(path), "rb") as handle:
                    if size > limit:
                        handle.seek(-limit, os.SEEK_END)
                    data = handle.read(limit)
                return data, size > limit
            except OSError:
                return b"", False

    def _log_tail_safe(self, server_id, row=None):
        data, _ = self._read_server_log(
            server_id, LOG_SUMMARY_CHARS * 4)
        text = data.decode("utf-8", "replace")
        secrets = _secret_values(row) if row is not None else []
        safe = _redact_text(text, secrets)
        if len(safe) > LOG_SUMMARY_CHARS:
            safe = safe[-LOG_SUMMARY_CHARS:]
        return safe

    # -------------------------------------------------------------- identity
    def _tracked_proc(self, server_id):
        return self._processes.get(server_id)

    def _identity_check(self, row):
        pid = row.get("pid")
        if not _pid_alive(pid):
            return {
                "observedPidAlive": False,
                "identityVerified": False,
                "identityState": "process_absent",
            }
        stored_start = str(row.get("procStart") or "")
        observed_start = _proc_start(pid)
        if stored_start:
            if not observed_start:
                return {
                    "observedPidAlive": True,
                    "identityVerified": False,
                    "identityState": "unreadable",
                }
            matches = observed_start == stored_start
            return {
                "observedPidAlive": True,
                "identityVerified": matches,
                "identityState": "match" if matches else "mismatch",
            }
        stored_command = str(row.get("observedCommandHash") or "")
        observed_command = _observed_command(pid)
        if stored_command and observed_command:
            matches = _command_fingerprint(observed_command) == stored_command
            return {
                "observedPidAlive": True,
                "identityVerified": matches,
                "identityState": (
                    "command_match" if matches else "command_mismatch"),
            }
        return {
            "observedPidAlive": True,
            "identityVerified": False,
            "identityState": "stored_missing",
        }

    # ------------------------------------------------------------- lifecycle
    def _record_process_exit(self, server_id, pid, returncode):
        with self._operation():
            with self._state_lock:
                self._refresh_state_locked()
                row = self.data["servers"].get(server_id)
                if not row or row.get("pid") != pid:
                    return
                filled_exit = False
                if row.get("exitCode") is None:
                    row["exitCode"] = (
                        returncode if isinstance(returncode, int) else None)
                    row["exitSignal"] = _signal_name(returncode)
                    filled_exit = True
                if row.get("status") == "stopped" and isinstance(
                        row.get("stopProof"), dict) and row["stopProof"].get(
                            "confirmed"):
                    if filled_exit:
                        self._save_state_locked()
                    if self._processes.get(server_id) is not None:
                        proc = self._processes.get(server_id)
                        if proc is not None and proc.pid == pid:
                            self._processes.pop(server_id, None)
                    return
                if row.get("status") in ("exited", "failed", "stopped"):
                    if filled_exit:
                        self._save_state_locked()
                    if self._processes.get(server_id) is not None:
                        proc = self._processes.get(server_id)
                        if proc is not None and proc.pid == pid:
                            self._processes.pop(server_id, None)
                    return
                now = _now_iso()
                row["stoppedAt"] = row.get("stoppedAt") or now
                row["updatedAt"] = now
                if row.get("stopRequested"):
                    row["status"] = "stopped"
                elif row.get("status") not in ("stopped",):
                    row["status"] = "exited" if returncode == 0 else "failed"
                    if returncode != 0:
                        row["errorCode"] = "nonzero_exit"
                        row["error"] = (
                            "process exited with code %s" % returncode
                            if isinstance(returncode, int)
                            else "process exited unexpectedly"
                        )
                self._save_state_locked()
                if self._processes.get(server_id) is not None:
                    proc = self._processes.get(server_id)
                    if proc is not None and proc.pid == pid:
                        self._processes.pop(server_id, None)

    def _drain_output(self, server_id, proc, secrets):
        stream = proc.stdout
        try:
            while True:
                reader = getattr(stream, "read1", None)
                chunk = reader(4096) if callable(reader) else stream.read(4096)
                if not chunk:
                    break
                if isinstance(chunk, str):
                    chunk = chunk.encode("utf-8", "replace")
                self._append_log(server_id, chunk, secrets)
        except (OSError, ValueError):
            pass
        finally:
            try:
                stream.close()
            except (OSError, AttributeError):
                pass
            try:
                if proc.stdin is not None:
                    proc.stdin.close()
            except (OSError, ValueError, AttributeError):
                pass
            try:
                returncode = proc.wait()
            except (OSError, AttributeError):
                returncode = proc.poll()
            if returncode is not None and \
                    self._stopping_pids.get(server_id) != proc.pid:
                self._record_process_exit(server_id, proc.pid, returncode)

    def _sync_row_locked(self, server_id, row):
        if row.get("status") not in ("running", "unknown"):
            return False
        pid = row.get("pid")
        proc = self._tracked_proc(server_id)
        if proc is not None:
            rc = proc.poll()
            if rc is None:
                return False
            self._record_process_exit(server_id, proc.pid, rc)
            return True
        identity = self._identity_check(row)
        state = identity["identityState"]
        if state == "process_absent":
            if row.get("stopRequested"):
                row["status"] = "stopped"
            elif row.get("status") == "running":
                row["status"] = "exited"
                row["errorCode"] = "process_lost"
                row["error"] = "tracked process is no longer present"
                row["stoppedAt"] = row.get("stoppedAt") or _now_iso()
            else:
                row["status"] = "exited"
                row["errorCode"] = row.get("errorCode") or "process_lost"
                row["stoppedAt"] = row.get("stoppedAt") or _now_iso()
            row["updatedAt"] = _now_iso()
            return True
        if identity["identityVerified"]:
            if row.get("status") != "running":
                row["status"] = "running"
                row["errorCode"] = ""
                row["error"] = ""
                row["updatedAt"] = _now_iso()
                return True
            return False
        if state in ("mismatch", "command_mismatch", "unreadable",
                     "stored_missing"):
            if row.get("status") != "unknown" or \
                    row.get("identityState") != state:
                row["status"] = "unknown"
                row["identityState"] = state
                row["errorCode"] = (
                    "identity_mismatch" if state in
                    ("mismatch", "command_mismatch")
                    else "identity_unverified")
                row["error"] = (
                    "PID identity does not match the started process; "
                    "refusing to signal it"
                    if state in ("mismatch", "command_mismatch")
                    else "could not verify PID identity")
                row["updatedAt"] = _now_iso()
                return True
        return False

    def reconcile(self):
        with self._operation():
            with self._state_lock:
                self._refresh_state_locked()
                changed = []
                for server_id in list(self.data["servers"].keys()):
                    row = self.data["servers"].get(server_id)
                    if row is None:
                        continue
                    if self._sync_row_locked(server_id, row):
                        changed.append(server_id)
                if changed:
                    self._save_state_locked()
                public = [
                    self._public_row(
                        server_id, self.data["servers"].get(server_id))
                    for server_id in sorted(self.data["servers"])
                ]
            return {
                "reconciled": len(self.data["servers"]),
                "changed": changed,
                "servers": public,
            }

    def _public_row(self, server_id, row, registry_row=None):
        row = row if isinstance(row, dict) else {}
        registry_row = registry_row if isinstance(registry_row, dict) else {}
        identity = self._identity_check(row) if row.get("pid") else {
            "observedPidAlive": False,
            "identityVerified": False,
            "identityState": "not_started",
        }
        status_value = row.get("status") or "unknown"
        if status_value not in ("running", "exited", "stopped", "failed",
                                "unknown"):
            status_value = "unknown"
        secrets_row = registry_row or row
        return {
            "serverId": server_id,
            "name": registry_row.get("name") or row.get("name") or "",
            "transport": (
                registry_row.get("transport") or row.get("transport") or ""),
            "status": status_value,
            "pid": row.get("pid"),
            "pgid": row.get("pgid"),
            "startedAt": row.get("startedAt") or "",
            "stoppedAt": row.get("stoppedAt") or "",
            "updatedAt": row.get("updatedAt") or "",
            "checkedAt": _now_iso(),
            "exitCode": row.get("exitCode"),
            "exitSignal": row.get("exitSignal") or "",
            "errorCode": row.get("errorCode") or "",
            "error": _redact_text(
                row.get("error") or "", _secret_values(secrets_row)),
            "identityState": identity["identityState"],
            "identityVerified": bool(identity["identityVerified"]),
            "pidAlive": bool(identity["observedPidAlive"]),
            "processAlive": bool(
                status_value == "running" and identity["identityVerified"]),
            "logTail": self._log_tail_safe(server_id, secrets_row),
            "logTruncated": bool(
                row.get("logTruncated") or server_id in self._log_truncated),
            "stopProof": (
                dict(row.get("stopProof"))
                if isinstance(row.get("stopProof"), dict) else None),
        }

    def _start_locked(self, server_id):
        registry_row = self._registry_row(server_id)
        if (registry_row.get("transport") or "http") != "stdio":
            raise McpRuntimeError(
                "HTTP MCP servers are not spawned by McpRuntime; "
                "use health() for a loopback probe",
                "unsupported_transport",
                400,
            )
        self._refresh_state_locked()
        existing = self.data["servers"].get(server_id)
        if existing:
            self._sync_row_locked(server_id, existing)
        existing = self.data["servers"].get(server_id)
        if existing and existing.get("status") == "running":
            raise McpRuntimeError(
                "MCP server is already running",
                "already_running",
                409,
                details={"status": self._public_row(server_id, existing,
                                                     registry_row)},
            )
        if existing and existing.get("status") == "unknown":
            identity = self._identity_check(existing)
            if identity["observedPidAlive"] and identity["identityState"] in (
                    "unreadable", "stored_missing"):
                raise McpRuntimeError(
                    "cannot verify whether the recorded process is still "
                    "running; refusing to start a duplicate",
                    "identity_unverified",
                    409,
                    details={"status": self._public_row(
                        server_id, existing, registry_row)},
                )
        command = registry_row.get("command")
        args = registry_row.get("args") or []
        if not isinstance(command, str) or not command.strip():
            raise McpRuntimeError(
                "stdio MCP server command is missing",
                "invalid_command",
                400,
            )
        if not isinstance(args, list) or not all(
                isinstance(item, str) for item in args):
            raise McpRuntimeError(
                "stdio MCP server args are invalid",
                "invalid_args",
                400,
            )

        env = dict(self._environ if self._environ is not None else os.environ)
        for key, value in (registry_row.get("env") or {}).items():
            if isinstance(key, str) and isinstance(value, str):
                env[key] = value
        secrets = _secret_values(registry_row)
        self._reset_log(server_id)
        started_at = _now_iso()
        try:
            proc = subprocess.Popen(
                [command] + list(args),
                env=env,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                start_new_session=True,
                close_fds=True,
                bufsize=0,
            )
        except (OSError, ValueError) as exc:
            safe_error = _redact_text(str(exc), secrets)
            row = {
                "serverId": server_id,
                "name": registry_row.get("name") or "",
                "transport": "stdio",
                "status": "failed",
                "pid": None,
                "pgid": None,
                "startedAt": started_at,
                "stoppedAt": _now_iso(),
                "updatedAt": _now_iso(),
                "exitCode": None,
                "exitSignal": "",
                "errorCode": "spawn_failed",
                "error": safe_error,
                "commandFingerprint": _command_fingerprint([command] + args),
                "observedCommandHash": "",
                "procStart": "",
                "stopRequested": False,
                "stopProof": None,
                "logTruncated": False,
            }
            self.data["servers"][server_id] = row
            self._save_state_locked()
            raise McpRuntimeError(
                "failed to start MCP server: " + safe_error,
                "spawn_failed",
                500,
            ) from exc

        try:
            pgid = os.getpgid(proc.pid)
        except OSError:
            pgid = proc.pid
        proc_start = _proc_start(proc.pid)
        observed_command = _observed_command(proc.pid)
        row = {
            "serverId": server_id,
            "name": registry_row.get("name") or "",
            "transport": "stdio",
            "status": "running",
            "pid": proc.pid,
            "pgid": pgid,
            "startedAt": started_at,
            "stoppedAt": "",
            "updatedAt": started_at,
            "exitCode": None,
            "exitSignal": "",
            "errorCode": "",
            "error": "",
            "commandFingerprint": _command_fingerprint([command] + args),
            "observedCommandHash": (
                _command_fingerprint(observed_command)
                if observed_command else ""),
            "procStart": proc_start,
            "stopRequested": False,
            "stopProof": None,
            "logTruncated": False,
            "identityState": "match" if proc_start else "command_match",
        }
        self.data["servers"][server_id] = row
        self._processes[server_id] = proc
        self._log_secrets[server_id] = secrets
        try:
            self._save_state_locked()
        except Exception:
            try:
                os.killpg(pgid, signal.SIGKILL)
            except OSError:
                pass
            try:
                proc.wait(timeout=1.0)
            except (OSError, subprocess.SubprocessError):
                pass
            self._processes.pop(server_id, None)
            for pipe in (proc.stdin, proc.stdout):
                try:
                    if pipe is not None:
                        pipe.close()
                except (OSError, AttributeError):
                    pass
            raise
        reader = threading.Thread(
            target=self._drain_output,
            args=(server_id, proc, secrets),
            name="mcp-log-" + server_id,
            daemon=True,
        )
        self._readers[server_id] = reader
        reader.start()
        return self._public_row(server_id, row, registry_row)

    def start(self, server_id):
        with self._operation():
            with self._state_lock:
                return self._start_locked(server_id)

    def _stop_locked(self, server_id):
        registry_row = None
        try:
            registry_row = self._registry_row(server_id)
        except McpRuntimeError:
            registry_row = None
        self._refresh_state_locked()
        row = self.data["servers"].get(server_id)
        if row is None:
            if registry_row is None:
                raise McpRuntimeError(
                    "MCP server not found", "unknown_server", 404)
            public = self._public_row(server_id, None, registry_row)
            public.update({
                "ok": True,
                "alreadyStopped": True,
                "stopProof": {
                    "confirmed": True,
                    "alreadyGone": True,
                    "signaled": False,
                    "signalSequence": [],
                    "forced": False,
                    "timedOut": False,
                    "pid": None,
                    "pgid": None,
                    "pidAlive": False,
                    "groupAlive": False,
                    "identityVerified": False,
                    "reason": "never_started",
                    "requestedAt": _now_iso(),
                    "confirmedAt": _now_iso(),
                },
            })
            return public

        existing_proof = row.get("stopProof")
        if (row.get("status") == "stopped"
                and isinstance(existing_proof, dict)
                and existing_proof.get("confirmed")):
            public = self._public_row(server_id, row, registry_row)
            public.update({"ok": True, "alreadyStopped": True})
            return public

        self._sync_row_locked(server_id, row)
        row = self.data["servers"].get(server_id)
        if (row.get("status") == "stopped"
                and isinstance(row.get("stopProof"), dict)
                and row["stopProof"].get("confirmed")):
            public = self._public_row(server_id, row, registry_row)
            public.update({"ok": True, "alreadyStopped": True})
            return public

        pid = row.get("pid")
        pgid = row.get("pgid")
        identity = self._identity_check(row) if pid else {
            "observedPidAlive": False,
            "identityVerified": False,
            "identityState": "process_absent",
        }
        requested_at = _now_iso()
        proof = {
            "confirmed": False,
            "alreadyGone": False,
            "signaled": False,
            "signalSequence": [],
            "forced": False,
            "timedOut": False,
            "pid": pid,
            "pgid": pgid,
            "pidAlive": bool(_pid_alive(pid)),
            "groupAlive": bool(_group_alive(pgid)),
            "identityVerified": bool(identity["identityVerified"]),
            "identityState": identity["identityState"],
            "reason": "",
            "requestedAt": requested_at,
            "confirmedAt": "",
        }
        proc = self._tracked_proc(server_id)
        if (pid and identity["observedPidAlive"]
                and not identity["identityVerified"]):
            proof["reason"] = "identity_mismatch"
            row["status"] = "unknown"
            row["identityState"] = identity["identityState"]
            row["errorCode"] = "identity_mismatch"
            row["error"] = (
                "PID identity does not match; refusing to signal it")
            row["stopProof"] = proof
            row["updatedAt"] = _now_iso()
            self._save_state_locked()
            public = self._public_row(server_id, row, registry_row)
            public.update({"ok": False, "alreadyStopped": False})
            return public

        row["stopRequested"] = True
        self._stopping_pids[server_id] = pid
        row["updatedAt"] = _now_iso()
        if not pid or not identity["observedPidAlive"]:
            proof.update({
                "confirmed": True,
                "alreadyGone": True,
                "reason": "already_gone",
                "confirmedAt": _now_iso(),
            })
            row["status"] = "stopped"
            row["stoppedAt"] = row.get("stoppedAt") or _now_iso()
            row["errorCode"] = ""
            row["error"] = ""
            row["stopProof"] = proof
            self._save_state_locked()
            public = self._public_row(server_id, row, registry_row)
            public.update({"ok": True, "alreadyStopped": True})
            return public

        if proc is not None:
            try:
                if proc.stdin is not None:
                    proc.stdin.close()
            except (OSError, ValueError):
                pass

        sent, error_code = _send_group_signal(pgid, signal.SIGTERM)
        if sent:
            proof["signaled"] = True
            proof["signalSequence"].append("SIGTERM")
        elif error_code:
            proof["reason"] = error_code

        def alive():
            if proc is not None:
                proc.poll()
            return _pid_alive(pid) or _group_alive(pgid)

        deadline = time.monotonic() + self.stop_grace
        while alive() and time.monotonic() < deadline:
            time.sleep(0.03)
        if alive():
            proof["timedOut"] = True
            sent_kill, kill_error = _send_group_signal(pgid, signal.SIGKILL)
            if sent_kill:
                proof["signaled"] = True
                proof["signalSequence"].append("SIGKILL")
                proof["forced"] = True
            elif kill_error:
                proof["reason"] = kill_error
            kill_deadline = time.monotonic() + KILL_CONFIRM_TIMEOUT
            while alive() and time.monotonic() < kill_deadline:
                time.sleep(0.03)

        if proc is not None:
            try:
                proc.poll()
            except OSError:
                pass
            if proc.returncode is not None:
                row["exitCode"] = proc.returncode
                row["exitSignal"] = _signal_name(proc.returncode)
        elif proof["signalSequence"] and not row.get("exitSignal"):
            row["exitSignal"] = proof["signalSequence"][-1]

        pid_alive = _pid_alive(pid)
        group_alive = _group_alive(pgid)
        proof["pidAlive"] = bool(pid_alive)
        proof["groupAlive"] = bool(group_alive)
        confirmed = not pid_alive and not group_alive
        if confirmed:
            proof["reason"] = proof["reason"] or "stopped"
            proof["confirmed"] = True
            proof["confirmedAt"] = _now_iso()
            row["status"] = "stopped"
            row["stoppedAt"] = _now_iso()
            row["errorCode"] = ""
            row["error"] = ""
        elif not proof["reason"]:
            proof["reason"] = "still_alive"
        row["stopProof"] = proof
        row["identityState"] = (
            "process_absent" if confirmed and not pid_alive
            else row.get("identityState") or identity["identityState"])
        row["updatedAt"] = _now_iso()
        self._save_state_locked()
        if confirmed:
            self._readers.get(server_id)
            self._processes.pop(server_id, None)
        else:
            self._stopping_pids.pop(server_id, None)
        public = self._public_row(server_id, row, registry_row)
        public.update({"ok": bool(confirmed), "alreadyStopped": False})
        return public

    def _join_reader(self, server_id, timeout=1.0):
        reader = self._readers.pop(server_id, None)
        self._log_secrets.pop(server_id, None)
        if reader is not None:
            reader.join(timeout=timeout)
        self._stopping_pids.pop(server_id, None)

    def stop(self, server_id):
        with self._operation():
            with self._state_lock:
                result = self._stop_locked(server_id)
            if result.get("ok"):
                self._join_reader(server_id)
            return result

    def restart(self, server_id):
        with self._operation():
            with self._state_lock:
                registry_row = self._registry_row(server_id)
                if (registry_row.get("transport") or "http") != "stdio":
                    raise McpRuntimeError(
                        "HTTP MCP servers are not spawned by McpRuntime; "
                        "use health() for a loopback probe",
                        "unsupported_transport",
                        400,
                    )
                stopped = self._stop_locked(server_id)
            if not stopped.get("ok") or not (
                    stopped.get("stopProof") or {}).get("confirmed"):
                proof = stopped.get("stopProof") or {}
                raise McpRuntimeError(
                    "could not confirm the previous process stopped",
                    "stop_unknown",
                    409,
                    details={"stopProof": proof},
                )
            self._join_reader(server_id)
            with self._state_lock:
                result = self._start_locked(server_id)
                result["restarted"] = True
                result["previousStopProof"] = stopped.get("stopProof") or {}
                return result

    # --------------------------------------------------------------- queries
    def status(self, server_id):
        with self._operation():
            with self._state_lock:
                registry_row = None
                for candidate in self._registry_rows():
                    if candidate.get("id") == server_id:
                        registry_row = candidate
                        break
                self._refresh_state_locked()
                row = self.data["servers"].get(server_id)
                if row is None and registry_row is None:
                    raise McpRuntimeError(
                        "MCP server not found", "unknown_server", 404)
                if row is not None and self._sync_row_locked(server_id, row):
                    self._save_state_locked()
                    row = self.data["servers"].get(server_id)
                return self._public_row(server_id, row, registry_row)

    def list_status(self):
        with self._operation():
            with self._state_lock:
                self._refresh_state_locked()
                registry_by_id = {
                    row.get("id"): row for row in self._registry_rows()
                    if row.get("id")
                }
                ids = sorted(
                    set(self.data["servers"].keys()) |
                    set(registry_by_id.keys()))
                changed = False
                for server_id in ids:
                    row = self.data["servers"].get(server_id)
                    if row is not None and self._sync_row_locked(
                            server_id, row):
                        changed = True
                if changed:
                    self._save_state_locked()
                servers = [
                    self._public_row(
                        server_id,
                        self.data["servers"].get(server_id),
                        registry_by_id.get(server_id),
                    )
                    for server_id in ids
                ]
                return {"servers": servers, "count": len(servers)}

    def logs(self, server_id, tail=DEFAULT_LOG_TAIL_LINES):
        if isinstance(tail, bool):
            raise McpRuntimeError("tail must be an integer", "bad_tail", 400)
        try:
            tail_count = int(tail)
        except (TypeError, ValueError):
            raise McpRuntimeError("tail must be an integer", "bad_tail", 400)
        if tail_count <= 0 or tail_count > MAX_LOG_TAIL_LINES:
            raise McpRuntimeError(
                "tail must be between 1 and %d" % MAX_LOG_TAIL_LINES,
                "bad_tail", 400)
        registry_row = None
        for candidate in self._registry_rows():
            if candidate.get("id") == server_id:
                registry_row = candidate
                break
        with self._state_lock:
            row = self.data["servers"].get(server_id)
        if registry_row is None and row is None:
            raise McpRuntimeError(
                "MCP server not found", "unknown_server", 404)
        data, truncated = self._read_server_log(server_id, LOG_READ_BYTES)
        text = data.decode("utf-8", "replace")
        safe = _redact_text(text, _secret_values(registry_row or row or {}))
        lines = safe.splitlines()
        if len(lines) > tail_count:
            lines = lines[-tail_count:]
            truncated = True
        result_text = "\n".join(lines)
        return {
            "serverId": server_id,
            "lines": lines,
            "text": result_text,
            "count": len(lines),
            "tail": tail_count,
            "truncated": truncated,
            "bytes": len(result_text.encode("utf-8")),
        }

    def health(self, server_id):
        registry_row = self._registry_row(server_id)
        transport = registry_row.get("transport") or "http"
        checked_at = _now_iso()
        if transport == "stdio":
            status_row = self.status(server_id)
            return {
                "serverId": server_id,
                "transport": "stdio",
                "healthy": bool(status_row.get("processAlive")),
                "ok": bool(status_row.get("processAlive")),
                "status": status_row.get("status"),
                "checkedAt": checked_at,
                "identityVerified": status_row.get("identityVerified"),
                "pid": status_row.get("pid"),
                "errorCode": (
                    "" if status_row.get("processAlive")
                    else status_row.get("errorCode") or "not_running"),
            }

        raw_url = str(registry_row.get("url") or "")
        parsed = urlparse(raw_url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return {
                "serverId": server_id,
                "transport": "http",
                "healthy": False,
                "ok": False,
                "status": "invalid_url",
                "checkedAt": checked_at,
                "errorCode": "invalid_url",
                "error": "invalid HTTP URL",
            }
        if parsed.username is not None or parsed.password is not None:
            return {
                "serverId": server_id,
                "transport": "http",
                "healthy": False,
                "ok": False,
                "status": "invalid_url",
                "checkedAt": checked_at,
                "errorCode": "invalid_url",
                "error": "HTTP URL must not contain credentials",
            }
        if not _is_loopback_host(parsed.hostname):
            return {
                "serverId": server_id,
                "transport": "http",
                "healthy": False,
                "ok": False,
                "status": "unsupported_host",
                "checkedAt": checked_at,
                "errorCode": "non_loopback",
                "error": "HTTP health probe only allows loopback URLs",
            }

        secrets = _secret_values(registry_row)
        headers = {
            str(key): str(value)
            for key, value in (registry_row.get("headers") or {}).items()
            if isinstance(key, str) and isinstance(value, str)
        }
        opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            _NoRedirect(),
        )

        def probe(method):
            request = urllib.request.Request(
                raw_url, headers=headers, method=method)
            try:
                with opener.open(
                        request, timeout=self.http_timeout) as response:
                    return {
                        "reachable": True,
                        "healthy": 200 <= response.status < 400,
                        "statusCode": response.status,
                        "method": method,
                    }
            except urllib.error.HTTPError as exc:
                code = int(exc.code)
                try:
                    exc.close()
                except OSError:
                    pass
                return {
                    "reachable": True,
                    "healthy": 200 <= code < 400,
                    "statusCode": code,
                    "method": method,
                }
            except (urllib.error.URLError, OSError, ValueError) as exc:
                reason = getattr(exc, "reason", exc)
                return {
                    "reachable": False,
                    "healthy": False,
                    "statusCode": None,
                    "method": method,
                    "error": _redact_text(str(reason), secrets),
                }

        result = probe("HEAD")
        if result.get("statusCode") in (405, 501):
            result = probe("GET")
        safe_error = _redact_text(result.get("error") or "", secrets)
        return {
            "serverId": server_id,
            "transport": "http",
            "healthy": bool(result.get("healthy")),
            "ok": bool(result.get("healthy")),
            "reachable": bool(result.get("reachable")),
            "status": "healthy" if result.get("healthy") else "unhealthy",
            "statusCode": result.get("statusCode"),
            "method": result.get("method"),
            "checkedAt": checked_at,
            "latency": None,
            "errorCode": (
                "" if result.get("healthy")
                else "probe_failed" if not result.get("reachable")
                else "unhealthy_status"),
            "error": safe_error,
        }
