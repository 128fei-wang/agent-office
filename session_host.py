#!/usr/bin/env python3
"""Standalone, recoverable local session/process host.

The host is deliberately split into three roles:

* the daemon owns loopback HTTP control, authentication and durable metadata;
* a per-session wrapper process owns command execution and exit evidence;
* the command runs in its own process group so stopping it never kills the
  wrapper that must record the outcome.

Only Python 3.9 standard-library modules are used.
"""
from __future__ import annotations

import argparse
import base64
import calendar
import ctypes
import errno
import fcntl
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import shlex
import signal
import stat
import struct
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import ProxyHandler, Request, build_opener

try:
    import terminal as _terminal_module
except Exception:  # pragma: no cover - optional process-host dependency
    _terminal_module = None


VERSION = "0.1.0"
PROTOCOL_VERSION = 1
HOST = "127.0.0.1"

MAX_BODY_BYTES = 1024 * 1024
MAX_RESPONSE_BYTES = 1024 * 1024
MAX_LOG_BYTES = 4 * 1024 * 1024
MAX_READ_BYTES = 65536
MAX_COMMAND_CHARS = 65536
MAX_ENV_BYTES = 256 * 1024
MAX_WAIT_SECONDS = 60.0
DEFAULT_WAIT_SECONDS = 10.0
DEFAULT_STOP_GRACE = 3.0
DEFAULT_ENSURE_TIMEOUT = 10.0
DEFAULT_IDLE_EXIT_SECONDS = 0.0
START_READY_TIMEOUT = 5.0
KILL_CONFIRM_TIMEOUT = 5.0
STARTUP_STALE_SECONDS = 10.0
MAINTENANCE_INTERVAL = 0.15
PTY_START_TIMEOUT = 5.0
PTY_MAX_PER_RUN = 4
PTY_MAX_SESSIONS = 12
PTY_DEFAULT_WAIT = 10.0
PTY_MAX_WAIT = 20.0

TERMINAL_STATUSES = frozenset(("exited", "stopped", "exited_unknown", "released"))
ACTIVE_STATUSES = frozenset((
    "starting", "running", "running_unverified", "stopping",
))
_SESSION_ID_RE = re.compile(r"^sess-[A-Za-z0-9_-]{4,120}$")
_PTY_ID_RE = re.compile(r"^term-[A-Za-z0-9_-]{4,120}$")
_NO_PROXY_OPENER = build_opener(ProxyHandler({}))
_LIBPROC = None
_LIBPROC_LOADED = False


class SessionHostError(RuntimeError):
    """Unified client/server error with a stable machine-readable code."""

    def __init__(self, message, code="session_host_error", status=500, payload=None):
        super().__init__(str(message))
        self.code = str(code or "session_host_error")
        self.status = int(status or 500)
        self.payload = dict(payload or {}) if isinstance(payload, dict) else {}

    def public(self):
        out = dict(self.payload)
        out["error"] = str(self)
        out["code"] = self.code
        return out


def _now_iso(timestamp=None):
    value = time.time() if timestamp is None else float(timestamp)
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(value))


def _is_finite_number(value):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(float(value)))


def _positive_int(value):
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value


def _nullable_int(value):
    if isinstance(value, bool):
        return None
    return value if isinstance(value, int) else None


def _env_truthy(name):
    value = str(os.environ.get(name, "")).strip().lower()
    return value in ("1", "true", "yes", "on")


def _default_stop_grace():
    raw = os.environ.get("AGENT_OFFICE_SESSION_STOP_GRACE")
    if raw is None or str(raw).strip() == "":
        return DEFAULT_STOP_GRACE
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return DEFAULT_STOP_GRACE
    if not math.isfinite(value) or value < 0 or value > 300:
        return DEFAULT_STOP_GRACE
    return value


def _resolve_stop_grace(value):
    if value is None:
        return _default_stop_grace()
    if not _is_finite_number(value):
        raise SessionHostError("graceSeconds must be a finite number",
                               "bad_request", 400)
    value = float(value)
    if value < 0 or value > 300:
        raise SessionHostError("graceSeconds must be between 0 and 300",
                               "bad_request", 400)
    return value


def _resolve_idle_exit_seconds(value):
    if value is None:
        raw = os.environ.get("AGENT_OFFICE_SESSION_HOST_IDLE_EXIT_SECONDS")
        if raw is None or str(raw).strip() == "":
            return DEFAULT_IDLE_EXIT_SECONDS
        try:
            value = float(raw)
        except (TypeError, ValueError):
            return DEFAULT_IDLE_EXIT_SECONDS
    elif not _is_finite_number(value):
        raise SessionHostError("idleExitSeconds must be a finite number",
                               "bad_request", 400)
    value = float(value)
    if value <= 0:
        return 0.0
    return min(value, 3600.0)


def _ensure_private_dir(path):
    path = Path(path)
    try:
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(str(path), 0o700)
    except OSError:
        raise SessionHostError("could not prepare private state directory",
                               "state_dir_error", 500)
    return path


def _fsync_dir(path):
    try:
        fd = os.open(str(path), os.O_RDONLY)
    except OSError:
        return
    try:
        try:
            os.fsync(fd)
        except OSError:
            pass
    finally:
        os.close(fd)


def _atomic_write_json(path, payload, mode=0o600):
    path = Path(path)
    text = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    data = text.encode("utf-8")
    fd, tmp_name = tempfile.mkstemp(prefix=".tmp-", dir=str(path.parent))
    try:
        os.fchmod(fd, mode)
        view = memoryview(data)
        while view:
            written = os.write(fd, view)
            view = view[written:]
        try:
            os.fsync(fd)
        except OSError:
            pass
        os.close(fd)
        fd = -1
        os.replace(tmp_name, str(path))
        try:
            os.chmod(str(path), mode)
        except OSError:
            pass
        _fsync_dir(path.parent)
        return os.stat(str(path))
    finally:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            os.unlink(tmp_name)
        except OSError:
            pass


def _read_json_file(path, default=None):
    try:
        with open(str(path), "r", encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError, TypeError):
        return default


def _unlink_quiet(path):
    try:
        os.unlink(str(path))
        return True
    except OSError:
        return False


def _unlink_if_same_inode(path, expected_identity):
    try:
        current = os.stat(str(path))
    except OSError:
        return False
    if (current.st_dev, current.st_ino) != tuple(expected_identity):
        return False
    return _unlink_quiet(path)


def _valid_session_id(value):
    return isinstance(value, str) and bool(_SESSION_ID_RE.match(value))


def _pid_alive(pid):
    pid = _positive_int(pid)
    if pid is None:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError as exc:
        return exc.errno == errno.EPERM


def _reap_child_nonblocking(pid):
    """Reap a direct child that already exited; ignore non-children."""
    try:
        os.waitpid(pid, os.WNOHANG)
    except (ChildProcessError, OSError, TypeError):
        pass


def _group_alive(pgid):
    pgid = _positive_int(pgid)
    if pgid is None:
        return False
    try:
        os.killpg(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError as exc:
        return exc.errno == errno.EPERM


def _linux_proc_start(pid):
    try:
        with open("/proc/%d/stat" % pid, "r", encoding="utf-8") as handle:
            raw = handle.read()
    except OSError:
        return None
    close_paren = raw.rfind(")")
    if close_paren < 0:
        return None
    fields = raw[close_paren + 1:].split()
    # After comm (field 2), fields[0] is state (field 3), so field 22
    # (starttime) is at index 19.
    if len(fields) <= 19:
        return None
    return "linux:" + fields[19]


_LIBPROC_LOCK = threading.Lock()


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
                    # Publish only after initialization completes so another
                    # daemon thread can never observe loaded=True with
                    # _LIBPROC=None and fall back to the incompatible ps
                    # timestamp format for a single liveness check.
                    _LIBPROC_LOADED = True
    if _LIBPROC is None:
        return None
    # PROC_PIDTBSDINFO = 3; on macOS the structure is 136 bytes and the
    # uint64 pbi_start_tvsec / pbi_start_tvusec pair starts at offset 120.
    buffer = ctypes.create_string_buffer(136)
    try:
        size = _LIBPROC.proc_pidinfo(
            int(pid), 3, 0, buffer, 136)
    except (OSError, ValueError):
        return None
    if size < 136:
        return None
    seconds, micros = struct.unpack_from("<QQ", buffer.raw, 120)
    if seconds <= 0:
        return None
    return "darwin:%d.%06d" % (seconds, micros)


def _proc_start(pid):
    pid = _positive_int(pid)
    if pid is None:
        return None
    if sys.platform.startswith("linux"):
        value = _linux_proc_start(pid)
        if value:
            return value
        if os.path.isdir("/proc"):
            # procfs is available but the entry is unreadable (often the
            # process is exiting). Never fall back to the incompatible ps
            # timestamp format, which would look like a PID reuse mismatch.
            return None
    elif sys.platform == "darwin":
        value = _darwin_proc_start(pid)
        if value:
            return value
        if _LIBPROC_LOADED and _LIBPROC is not None:
            # libproc is available but returned no identity for this PID
            # (typically exiting/zombie). Mixing in the ps format here would
            # produce a false proc_start mismatch.
            return None
    env = {
        "PATH": os.environ.get("PATH") or "/usr/bin:/bin",
        "LC_ALL": "C",
        "LANG": "C",
    }
    try:
        result = subprocess.run(
            ["ps", "-p", str(pid), "-o", "lstart="],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=1.0,
            env=env,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    value = " ".join((result.stdout or "").split())
    return ("ps:" + value) if value else None


def _signal_name(returncode):
    if isinstance(returncode, bool) or not isinstance(returncode, int):
        return None
    if returncode >= 0:
        return None
    number = -returncode
    try:
        return signal.Signals(number).name
    except ValueError:
        return "SIG%d" % number


def _send_group_signal(pgid, sig):
    """Return (sent, error_code), where ESRCH means the group already vanished."""
    if _positive_int(pgid) is None:
        return False, "missing_pgid"
    try:
        os.killpg(pgid, sig)
        return True, None
    except ProcessLookupError:
        return False, None
    except PermissionError:
        return False, "permission_denied"
    except OSError as exc:
        if exc.errno == errno.ESRCH:
            return False, None
        return False, errno.errorcode.get(exc.errno, "os_error")


def _send_pid_signal(pid, sig):
    if _positive_int(pid) is None:
        return False, "missing_pid"
    try:
        os.kill(pid, sig)
        return True, None
    except ProcessLookupError:
        return False, None
    except PermissionError:
        return False, "permission_denied"
    except OSError as exc:
        if exc.errno == errno.ESRCH:
            return False, None
        return False, errno.errorcode.get(exc.errno, "os_error")


def _trim_incomplete_utf8(data):
    """Drop only a trailing, incomplete UTF-8 sequence from a byte chunk."""
    if not data:
        return data
    n = len(data)
    i = n - 1
    while i >= 0 and (n - i) <= 4 and (data[i] & 0xC0) == 0x80:
        i -= 1
    if i < 0:
        return data
    lead = data[i]
    if lead < 0x80:
        return data
    if 0xC2 <= lead <= 0xDF:
        needed = 2
    elif 0xE0 <= lead <= 0xEF:
        needed = 3
    elif 0xF0 <= lead <= 0xF4:
        needed = 4
    else:
        return data
    if n - i < needed:
        return data[:i]
    return data


def _pid_identity_state(pid, stored_start):
    """Classify a PID against its recorded start identity.

    Returns (pid_alive, observed_start, state, matches). ``state`` is one of
    process_absent, pid_missing, match, mismatch, unreadable, stored_missing.
    """
    pid = _positive_int(pid)
    if pid is None:
        return False, None, "pid_missing", False
    alive = _pid_alive(pid)
    if not alive:
        return False, None, "process_absent", False
    observed = _proc_start(pid)
    if not stored_start:
        return True, observed, "stored_missing", False
    if not observed:
        return True, None, "unreadable", False
    matches = observed == stored_start
    return True, observed, ("match" if matches else "mismatch"), matches


def resolve_state_dir(state_dir=None):
    """Resolve state directory with the documented precedence."""
    if state_dir is not None and str(state_dir).strip() != "":
        raw = str(state_dir)
    elif str(os.environ.get("AGENT_OFFICE_SESSION_HOST_DIR") or "").strip():
        raw = str(os.environ["AGENT_OFFICE_SESSION_HOST_DIR"])
    elif str(os.environ.get("BRIDGE_STATE_DIR") or "").strip():
        raw = os.path.join(str(os.environ["BRIDGE_STATE_DIR"]), "session-host")
    else:
        raw = os.path.join(str(Path.home()), ".agent-office", "session-host")
    return Path(os.path.abspath(os.path.expanduser(raw)))


class _DaemonLock:
    def __init__(self, path, started_at):
        self.path = Path(path)
        self.started_at = started_at
        self.fd = -1
        self.identity = None

    def acquire(self):
        try:
            fd = os.open(str(self.path), os.O_RDWR | os.O_CREAT, 0o600)
            os.fchmod(fd, 0o600)
        except OSError:
            raise SessionHostError("could not open daemon lock",
                                   "daemon_lock_error", 500)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            raise SessionHostError("daemon is already running for this state directory",
                                   "daemon_already_running", 409)
        current = os.fstat(fd)
        self.identity = (current.st_dev, current.st_ino)
        self.fd = fd
        lease = {
            "pid": os.getpid(),
            "startedAt": self.started_at,
            "lease": secrets.token_hex(8),
        }
        data = (json.dumps(lease, sort_keys=True) + "\n").encode("utf-8")
        try:
            os.ftruncate(fd, 0)
            os.lseek(fd, 0, os.SEEK_SET)
            os.write(fd, data)
            try:
                os.fsync(fd)
            except OSError:
                pass
        except OSError:
            pass

    def release(self):
        if self.fd < 0:
            return
        fd = self.fd
        self.fd = -1
        if self.identity is not None:
            _unlink_if_same_inode(self.path, self.identity)
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            pass
        try:
            os.close(fd)
        except OSError:
            pass


class _DaemonLogger:
    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.Lock()
        try:
            self.fd = os.open(
                str(self.path),
                os.O_WRONLY | os.O_CREAT | os.O_APPEND,
                0o600,
            )
            os.fchmod(self.fd, 0o600)
        except OSError:
            self.fd = -1

    def info(self, message):
        if self.fd < 0:
            return
        safe = " ".join(str(message).splitlines())
        line = ("[%s] %s\n" % (_now_iso(), safe)).encode("utf-8", "replace")
        with self._lock:
            try:
                os.write(self.fd, line)
            except OSError:
                pass

    def close(self):
        if self.fd < 0:
            return
        with self._lock:
            try:
                os.close(self.fd)
            except OSError:
                pass
            self.fd = -1


# ---------------------------------------------------------------------------
# Wrapper process


def _read_and_unlink_spec(spec_path):
    path = str(spec_path)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("spec is not a regular file")
        chunks = []
        remaining = MAX_BODY_BYTES + 1
        while remaining > 0:
            chunk = os.read(fd, min(65536, remaining))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        raw = b"".join(chunks)
    finally:
        os.close(fd)
    # The spec may contain environment secrets, so remove it before spawning
    # the command or doing any slower work.
    os.unlink(path)
    if len(raw) > MAX_BODY_BYTES:
        raise ValueError("spec is too large")
    payload = json.loads(raw.decode("utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("spec must be a JSON object")
    return payload


def _write_log_state(path, truncated):
    _atomic_write_json(path, {
        "truncated": bool(truncated),
        "capBytes": MAX_LOG_BYTES,
        "updatedAt": _now_iso(),
    })


def _logged_reader(pipe, log_path, log_state_path):
    fd = -1
    truncated = False
    try:
        fd = os.open(
            str(log_path),
            os.O_WRONLY | os.O_CREAT | os.O_TRUNC,
            0o600,
        )
        os.fchmod(fd, 0o600)
    except OSError:
        fd = -1
    written_total = 0
    try:
        while True:
            try:
                # read1() returns as soon as any bytes are available, keeping
                # live output observable while the command is still running.
                chunk = pipe.read1(65536)
            except (OSError, ValueError):
                break
            if not chunk:
                break
            if fd < 0:
                continue
            if written_total >= MAX_LOG_BYTES:
                if not truncated:
                    truncated = True
                    try:
                        _write_log_state(log_state_path, True)
                    except OSError:
                        pass
                continue
            allowed = MAX_LOG_BYTES - written_total
            to_write = chunk[:allowed]
            try:
                view = memoryview(to_write)
                while view:
                    n = os.write(fd, view)
                    view = view[n:]
                written_total += len(to_write)
                if len(to_write) < len(chunk) and not truncated:
                    truncated = True
                    try:
                        _write_log_state(log_state_path, True)
                    except OSError:
                        pass
            except OSError:
                pass
    finally:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            pipe.close()
        except OSError:
            pass
    return truncated


def _daemon_process_alive(spec):
    pid = _positive_int(spec.get("daemonPid"))
    if pid is None or not _pid_alive(pid):
        return False
    expected = spec.get("daemonProcStart")
    observed = _proc_start(pid)
    if expected and observed:
        return observed == expected
    if expected and not observed:
        return False
    return True


def _stop_command_group(proc, pgid, grace_seconds):
    """TERM -> wait -> KILL for wrapper-owned timeout fallback."""
    sequence = []
    forced = False
    requested_at = _now_iso()
    pid = proc.pid

    def alive():
        # poll() reaps our direct child; otherwise its zombie can keep the
        # process group visible to killpg(..., 0) until the wrapper exits.
        proc.poll()
        return _group_alive(pgid) or (proc.poll() is None)

    if alive():
        sent, _ = _send_group_signal(pgid, signal.SIGTERM)
        if not sent and _pid_alive(pid):
            sent, _ = _send_pid_signal(pid, signal.SIGTERM)
        if sent:
            sequence.append("SIGTERM")
        deadline = time.monotonic() + max(0.0, float(grace_seconds))
        while alive() and time.monotonic() < deadline:
            time.sleep(0.05)
        if alive():
            sent, _ = _send_group_signal(pgid, signal.SIGKILL)
            if not sent and _pid_alive(pid):
                sent, _ = _send_pid_signal(pid, signal.SIGKILL)
            if sent:
                sequence.append("SIGKILL")
                forced = True
            kill_deadline = time.monotonic() + KILL_CONFIRM_TIMEOUT
            while alive() and time.monotonic() < kill_deadline:
                time.sleep(0.05)
    return {
        "sequence": sequence,
        "forced": forced,
        "confirmed": not alive(),
        "requestedAt": requested_at,
    }


def _write_worker_exit(exit_path, payload):
    path = Path(exit_path)
    _ensure_private_dir(path.parent)
    _atomic_write_json(path, payload)


def _worker_main(argv):
    parser = argparse.ArgumentParser(prog="session_host.py _worker")
    parser.add_argument("--spec", required=True)
    try:
        args = parser.parse_args(argv)
    except SystemExit:
        return 2

    try:
        spec = _read_and_unlink_spec(args.spec)
    except Exception:
        return 1

    session_id = str(spec.get("sessionId") or "")
    command = spec.get("command")
    cwd = spec.get("cwd")
    env_overrides = spec.get("env") if isinstance(spec.get("env"), dict) else {}
    log_path = spec.get("logPath")
    exit_path = spec.get("exitPath")
    ready_path = spec.get("readyPath")
    log_state_path = spec.get("logStatePath")
    timeout_value = spec.get("timeout")
    if not isinstance(timeout_value, (int, float)) or isinstance(timeout_value, bool):
        timeout_value = None
    else:
        timeout_value = float(timeout_value)
        if not math.isfinite(timeout_value) or timeout_value <= 0:
            timeout_value = None
    try:
        stop_grace = max(0.0, float(spec.get("stopGrace", DEFAULT_STOP_GRACE)))
    except (TypeError, ValueError):
        stop_grace = DEFAULT_STOP_GRACE

    started_epoch = time.time()
    started_monotonic = time.monotonic()
    exited = False

    def fail_before_spawn(reason, code=127):
        nonlocal exited
        ended_at = _now_iso()
        payload = {
            "exitCode": code,
            "signal": None,
            "endedAt": ended_at,
            "timedOut": False,
            "reason": reason,
            "sessionId": session_id,
            "pid": None,
            "pgid": None,
            "signalSequence": [],
            "forced": False,
            "logTruncated": False,
        }
        try:
            if ready_path:
                _atomic_write_json(ready_path, {
                    "sessionId": session_id,
                    "pid": None,
                    "pgid": None,
                    "procStart": None,
                    "startedAt": _now_iso(started_epoch),
                    "startedEpoch": started_epoch,
                    "wrapperPid": os.getpid(),
                    "error": reason,
                })
        except OSError:
            pass
        try:
            if exit_path:
                _write_worker_exit(exit_path, payload)
                exited = True
        except OSError:
            pass
        return 1

    if not isinstance(command, str) or not command.strip():
        return fail_before_spawn("invalid_command")
    if not isinstance(cwd, str) or not os.path.isdir(cwd):
        return fail_before_spawn("invalid_cwd")
    if not log_path or not exit_path or not ready_path or not log_state_path:
        return fail_before_spawn("invalid_spec")

    child_env = dict(os.environ)
    for key, value in env_overrides.items():
        if isinstance(key, str) and isinstance(value, str):
            child_env[key] = value

    try:
        proc = subprocess.Popen(
            ["/bin/sh", "-c", command],
            cwd=cwd,
            env=child_env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
            close_fds=True,
        )
    except OSError:
        return fail_before_spawn("spawn_failed", code=127)

    started_epoch = time.time()
    started_monotonic = time.monotonic()
    pgid = proc.pid
    proc_start = _proc_start(proc.pid)
    reader = threading.Thread(
        target=_logged_reader,
        args=(proc.stdout, log_path, log_state_path),
        name="session-log-" + session_id,
        daemon=True,
    )
    reader.start()

    try:
        _atomic_write_json(ready_path, {
            "sessionId": session_id,
            "pid": proc.pid,
            "pgid": pgid,
            "procStart": proc_start,
            "startedAt": _now_iso(started_epoch),
            "startedEpoch": started_epoch,
            "wrapperPid": os.getpid(),
        })
    except OSError:
        pass

    deadline = started_monotonic + timeout_value if timeout_value is not None else None
    timed_out = False
    timeout_triggered_at = None
    signal_sequence = []
    forced = False
    triggered_by_wrapper = False

    while True:
        returncode = proc.poll()
        if returncode is not None:
            break
        now = time.monotonic()
        if deadline is not None and now >= deadline:
            # When the daemon is alive it owns the timeout stop. If it died,
            # the wrapper takes over so timeout still works without a daemon.
            if not _daemon_process_alive(spec):
                timed_out = True
                triggered_by_wrapper = True
                timeout_triggered_at = _now_iso()
                stop_info = _stop_command_group(proc, pgid, stop_grace)
                signal_sequence = list(stop_info["sequence"])
                forced = bool(stop_info["forced"])
                kill_deadline = time.monotonic() + KILL_CONFIRM_TIMEOUT
                while proc.poll() is None and time.monotonic() < kill_deadline:
                    time.sleep(0.03)
                break
        time.sleep(0.05)

    returncode = proc.poll()
    if returncode is None:
        try:
            returncode = proc.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            returncode = None

    # Let the reader drain buffered pipe data, but do not hang forever if a
    # background grandchild inherited stdout after the shell exited.
    reader.join(timeout=1.0)
    if reader.is_alive():
        try:
            proc.stdout.close()
        except (OSError, AttributeError):
            pass
        reader.join(timeout=1.0)

    ended_epoch = time.time()
    ended_at = _now_iso(ended_epoch)
    signal_name = _signal_name(returncode)

    if not triggered_by_wrapper and deadline is not None and \
            time.monotonic() >= deadline and signal_name in ("SIGTERM", "SIGKILL"):
        timed_out = True
        timeout_triggered_at = timeout_triggered_at or _now_iso(deadline - started_monotonic + started_epoch)

    if timed_out:
        reason = "timeout"
    elif signal_name:
        reason = "signal"
    elif returncode == 0:
        reason = "exited"
    else:
        reason = "nonzero_exit"

    # A daemon-driven stop delivers the signal from outside the wrapper.
    # Preserve the observed terminating signal when the wrapper did not run
    # its own fallback signal loop.
    if not signal_sequence and signal_name in ("SIGTERM", "SIGKILL"):
        signal_sequence = [signal_name]
    if signal_name == "SIGKILL":
        forced = True

    log_truncated = False
    try:
        marker = _read_json_file(log_state_path, {})
        log_truncated = bool(isinstance(marker, dict) and marker.get("truncated"))
    except OSError:
        pass
    try:
        if os.path.exists(str(log_path)) and os.path.getsize(str(log_path)) >= MAX_LOG_BYTES:
            log_truncated = log_truncated or os.path.getsize(str(log_path)) > MAX_LOG_BYTES
    except OSError:
        pass

    exit_payload = {
        "exitCode": returncode if isinstance(returncode, int) else None,
        "signal": signal_name,
        "endedAt": ended_at,
        "timedOut": bool(timed_out),
        "reason": reason,
        "sessionId": session_id,
        "pid": proc.pid,
        "pgid": pgid,
        "signalSequence": signal_sequence,
        "forced": bool(forced),
        "timeoutTriggeredAt": timeout_triggered_at,
        "logTruncated": bool(log_truncated),
    }
    try:
        _write_worker_exit(exit_path, exit_payload)
        exited = True
    except OSError:
        pass
    return 0 if exited else 1


# ---------------------------------------------------------------------------
# Client transport and public library


def _daemon_info_path(state_dir):
    return Path(state_dir) / "daemon.json"


def _load_daemon_info(state_dir):
    info = _read_json_file(_daemon_info_path(state_dir))
    if not isinstance(info, dict):
        return None
    pid = _positive_int(info.get("pid"))
    port = _positive_int(info.get("port"))
    token = info.get("token")
    started = info.get("startedAt")
    version = info.get("version")
    if (pid is None or port is None or port > 65535
            or not isinstance(token, str) or not token
            or not isinstance(started, str)
            or not isinstance(version, str)):
        return None
    return {
        "pid": pid,
        "port": port,
        "token": token,
        "startedAt": started,
        "version": version,
    }


def _public_daemon_info(info):
    return {
        "pid": info["pid"],
        "port": info["port"],
        "startedAt": info["startedAt"],
        "version": info["version"],
        "host": HOST,
    }


def _health_check(info, timeout=0.6):
    if not isinstance(info, dict) or not info.get("token"):
        return False
    url = "http://%s:%d/health" % (HOST, int(info["port"]))
    request = Request(url, method="GET")
    request.add_header("Authorization", "Bearer " + str(info["token"]))
    try:
        response = _NO_PROXY_OPENER.open(request, timeout=timeout)
        try:
            raw = response.read(MAX_RESPONSE_BYTES)
            payload = json.loads(raw.decode("utf-8"))
        finally:
            response.close()
    except (HTTPError, URLError, OSError, ValueError, UnicodeDecodeError):
        return False
    return (isinstance(payload, dict) and payload.get("ok") is True
            and payload.get("pid") == info.get("pid"))

def _ensure_connection(state_dir=None, autostart=None,
                       timeout=DEFAULT_ENSURE_TIMEOUT,
                       idle_exit_seconds=None):
    directory = resolve_state_dir(state_dir)
    _ensure_private_dir(directory)
    idle_exit = _resolve_idle_exit_seconds(idle_exit_seconds)
    if autostart is None:
        autostart = not _env_truthy("AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART")
    autostart = bool(autostart)

    info = _load_daemon_info(directory)
    if info is not None and _health_check(info):
        return info
    if not autostart:
        raise SessionHostError(
            "session host daemon is unavailable",
            "daemon_unavailable",
            503,
        )

    ensure_lock_path = directory / "ensure.lock"
    try:
        fd = os.open(str(ensure_lock_path), os.O_RDWR | os.O_CREAT, 0o600)
        os.fchmod(fd, 0o600)
    except OSError:
        raise SessionHostError("could not open ensure lock",
                               "state_dir_error", 500)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
        except OSError:
            raise SessionHostError("could not acquire ensure lock",
                                   "state_dir_error", 500)

        info = _load_daemon_info(directory)
        if info is not None and _health_check(info):
            return info

        script = str(Path(__file__).resolve())
        try:
            command = [
                sys.executable, script, "serve", "--state-dir", str(directory),
            ]
            if idle_exit_seconds is not None:
                command.extend(["--idle-exit-seconds", str(idle_exit)])
            daemon_proc = subprocess.Popen(
                command,
                cwd=str(directory),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
                close_fds=True,
            )
            threading.Thread(
                target=_reap_subprocess,
                args=(daemon_proc,),
                name="session-host-daemon-reaper",
                daemon=True,
            ).start()
        except OSError:
            raise SessionHostError("could not launch session host daemon",
                                   "daemon_unavailable", 503)

        deadline = time.monotonic() + max(0.5, float(timeout))
        while time.monotonic() < deadline:
            info = _load_daemon_info(directory)
            if info is not None and _health_check(info):
                return info
            time.sleep(0.05)
        raise SessionHostError(
            "session host daemon did not become ready",
            "daemon_unavailable",
            503,
        )
    finally:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            pass
        try:
            os.close(fd)
        except OSError:
            pass


def _reap_subprocess(proc):
    try:
        proc.wait()
    except Exception:
        pass


def ensure_daemon(state_dir=None, autostart=None, timeout=DEFAULT_ENSURE_TIMEOUT,
                  idle_exit_seconds=None):
    """Ensure a healthy daemon exists and return public connection metadata.

    The bearer token stays private in daemon.json and is intentionally omitted
    from this return value.
    """
    info = _ensure_connection(
        state_dir, autostart=autostart, timeout=timeout,
        idle_exit_seconds=idle_exit_seconds)
    out = _public_daemon_info(info)
    out["stateDir"] = str(resolve_state_dir(state_dir))
    return out


def _request_url(info, method, path, body=None, timeout=15.0):
    url = "http://%s:%d%s" % (HOST, int(info["port"]), path)
    data = None
    headers = {
        "Authorization": "Bearer " + str(info["token"]),
        "Accept": "application/json",
    }
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = Request(url, data=data, headers=headers, method=method)
    try:
        response = _NO_PROXY_OPENER.open(request, timeout=timeout)
        try:
            raw = response.read(MAX_RESPONSE_BYTES)
            status = response.getcode()
        finally:
            response.close()
    except HTTPError as exc:
        status = int(exc.code)
        try:
            raw = exc.read(MAX_RESPONSE_BYTES)
        except Exception:
            raw = b""
        finally:
            try:
                exc.close()
            except Exception:
                pass
        payload = None
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            payload = None
        if isinstance(payload, dict):
            code = str(payload.get("code") or "http_error")
            message = str(payload.get("error") or "session host request failed")
            raise SessionHostError(message, code, status, payload)
        raise SessionHostError("session host request failed",
                               "http_error", status)
    except (URLError, OSError, TimeoutError):
        raise SessionHostError("session host daemon is unavailable",
                               "daemon_unavailable", 503)

    try:
        payload = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise SessionHostError("session host returned invalid JSON",
                               "invalid_response", 502)
    if status < 200 or status >= 300:
        if isinstance(payload, dict):
            raise SessionHostError(
                str(payload.get("error") or "session host request failed"),
                str(payload.get("code") or "http_error"),
                status,
                payload,
            )
        raise SessionHostError("session host request failed",
                               "http_error", status)
    return payload


def _api_call(method, path, body=None, state_dir=None, autostart=None,
              timeout=15.0, idle_exit_seconds=None):
    info = _ensure_connection(
        state_dir, autostart=autostart, idle_exit_seconds=idle_exit_seconds)
    return _request_url(info, method, path, body=body, timeout=timeout)


def start_session(command, cwd=None, env=None, label="", request_id="",
                  timeout=None, state_dir=None, autostart=None,
                  idle_exit_seconds=None):
    payload = {
        "command": command,
        "cwd": str(cwd) if cwd is not None else os.getcwd(),
        "env": dict(env or {}),
        "label": label,
        "requestId": request_id,
    }
    if timeout is not None:
        payload["timeout"] = timeout
    return _api_call("POST", "/sessions", payload,
                     state_dir=state_dir, autostart=autostart,
                     idle_exit_seconds=idle_exit_seconds)


def get_session(session_id, state_dir=None, autostart=None):
    return _api_call("GET", "/sessions/" + str(session_id),
                     state_dir=state_dir, autostart=autostart)


def list_sessions(state_dir=None, include_released=False, all_sessions=False,
                  autostart=None):
    include = bool(include_released or all_sessions)
    query = "?includeReleased=true" if include else ""
    return _api_call("GET", "/sessions" + query,
                     state_dir=state_dir, autostart=autostart)


def read_session_log(session_id, cursor=0, max_bytes=MAX_READ_BYTES,
                     state_dir=None, autostart=None):
    if isinstance(cursor, bool) or not isinstance(cursor, int) or cursor < 0:
        raise SessionHostError("cursor must be a non-negative integer",
                               "bad_request", 400)
    if isinstance(max_bytes, bool) or not isinstance(max_bytes, int) or max_bytes <= 0:
        raise SessionHostError("maxBytes must be a positive integer",
                               "bad_request", 400)
    query = urlencode({"cursor": cursor, "maxBytes": max_bytes})
    return _api_call("GET", "/sessions/%s/read?%s" % (session_id, query),
                     state_dir=state_dir, autostart=autostart)


def wait_session(session_id, timeout_seconds=DEFAULT_WAIT_SECONDS,
                 state_dir=None, autostart=None):
    if not _is_finite_number(timeout_seconds) or float(timeout_seconds) < 0:
        raise SessionHostError("timeoutSeconds must be a non-negative number",
                               "bad_request", 400)
    request_timeout = max(
        15.0, min(float(timeout_seconds), MAX_WAIT_SECONDS) + 5.0)
    return _api_call(
        "POST",
        "/sessions/%s/wait" % session_id,
        {"timeoutSeconds": timeout_seconds},
        state_dir=state_dir,
        autostart=autostart,
        timeout=request_timeout,
    )


def stop_session(session_id, reason="", grace_seconds=None, state_dir=None,
                 autostart=None):
    payload = {"reason": reason}
    if grace_seconds is not None:
        payload["graceSeconds"] = grace_seconds
    return _api_call(
        "POST",
        "/sessions/%s/stop" % session_id,
        payload,
        state_dir=state_dir,
        autostart=autostart,
        timeout=30.0,
    )


def release_session(session_id, state_dir=None, autostart=None):
    return _api_call("POST", "/sessions/%s/release" % session_id, {},
                     state_dir=state_dir, autostart=autostart)


def _pty_api(method, action, payload=None, state_dir=None, autostart=None,
             timeout=15.0, idle_exit_seconds=None):
    return _api_call(
        method,
        "/pty/" + action,
        payload,
        state_dir=state_dir,
        autostart=autostart,
        timeout=timeout,
        idle_exit_seconds=idle_exit_seconds,
    )


def start_pty(run_id, cwd, cols=100, rows=30, terminal_id="",
              state_dir=None, autostart=None, idle_exit_seconds=None):
    return _pty_api(
        "POST",
        "start",
        {
            "runId": str(run_id or ""),
            "cwd": str(cwd or ""),
            "cols": cols,
            "rows": rows,
            "terminalId": str(terminal_id or ""),
        },
        state_dir=state_dir,
        autostart=autostart,
        idle_exit_seconds=idle_exit_seconds,
    )


def list_pty(run_id, state_dir=None, autostart=None):
    return _pty_api(
        "POST",
        "list",
        {"runId": str(run_id or "")},
        state_dir=state_dir,
        autostart=autostart,
    )


def attach_pty(run_id, terminal_id="", state_dir=None, autostart=None):
    return _pty_api(
        "POST",
        "attach",
        {"runId": str(run_id or ""), "terminalId": str(terminal_id or "")},
        state_dir=state_dir,
        autostart=autostart,
    )


def read_pty(run_id, cursor=0, wait=PTY_DEFAULT_WAIT, terminal_id="",
             state_dir=None, autostart=None):
    try:
        wait_value = max(0.0, min(float(wait), PTY_MAX_WAIT))
    except (TypeError, ValueError):
        raise SessionHostError("wait must be a number", "bad_request", 400)
    return _pty_api(
        "POST",
        "read",
        {
            "runId": str(run_id or ""),
            "terminalId": str(terminal_id or ""),
            "cursor": cursor,
            "wait": wait_value,
        },
        state_dir=state_dir,
        autostart=autostart,
        timeout=max(8.0, wait_value + 5.0),
    )


def write_pty(run_id, data, terminal_id="", state_dir=None, autostart=None):
    return _pty_api(
        "POST",
        "input",
        {
            "runId": str(run_id or ""),
            "terminalId": str(terminal_id or ""),
            "data": data,
        },
        state_dir=state_dir,
        autostart=autostart,
    )


def resize_pty(run_id, cols, rows, terminal_id="", state_dir=None,
               autostart=None):
    return _pty_api(
        "POST",
        "resize",
        {
            "runId": str(run_id or ""),
            "terminalId": str(terminal_id or ""),
            "cols": cols,
            "rows": rows,
        },
        state_dir=state_dir,
        autostart=autostart,
    )


def stop_pty(run_id, terminal_id="", grace_seconds=None, state_dir=None,
             autostart=None):
    payload = {
        "runId": str(run_id or ""),
        "terminalId": str(terminal_id or ""),
    }
    if grace_seconds is not None:
        payload["graceSeconds"] = grace_seconds
    return _pty_api(
        "POST",
        "stop",
        payload,
        state_dir=state_dir,
        autostart=autostart,
        timeout=30.0,
    )


def pty_has_active(state_dir=None):
    directory = resolve_state_dir(state_dir) / "pty"
    try:
        paths = sorted(directory.glob("*.json"))
    except OSError:
        return False
    for path in paths:
        meta = _read_json_file(path)
        if not isinstance(meta, dict):
            continue
        if str(meta.get("status") or "") in ("stopped", "lost"):
            continue
        owner_pid = _positive_int(meta.get("ownerPid"))
        if owner_pid is None:
            continue
        alive, _observed, state, matches = _pid_identity_state(
            owner_pid, meta.get("ownerProcStart"))
        if alive and (matches or state == "stored_missing"):
            return True
    return False


def get_health(state_dir=None, autostart=None):
    return _api_call("GET", "/health", state_dir=state_dir, autostart=autostart)


def shutdown_daemon(state_dir=None):
    directory = resolve_state_dir(state_dir)
    info = _load_daemon_info(directory)
    if info is None or not _health_check(info):
        return {
            "ok": True,
            "stopped": False,
            "running": False,
            "stateDir": str(directory),
        }
    pid = info["pid"]
    try:
        _request_url(info, "POST", "/shutdown", {}, timeout=5.0)
    except SessionHostError as exc:
        if exc.code not in ("daemon_unavailable", "request_failed"):
            raise
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        _reap_child_nonblocking(pid)
        if not _pid_alive(pid) and not _health_check(info, timeout=0.2):
            return {
                "ok": True,
                "stopped": True,
                "running": False,
                "pid": pid,
                "version": info["version"],
                "stateDir": str(directory),
            }
        time.sleep(0.05)
    raise SessionHostError("session host daemon did not stop in time",
                           "shutdown_timeout", 504)


# ---------------------------------------------------------------------------
# Daemon-side session manager


def _valid_exit_payload(payload):
    if not isinstance(payload, dict):
        return False
    if "exitCode" not in payload or "endedAt" not in payload or "timedOut" not in payload:
        return False
    code = payload.get("exitCode")
    if code is not None and (isinstance(code, bool) or not isinstance(code, int)):
        return False
    if not isinstance(payload.get("endedAt"), str) or not payload.get("endedAt"):
        return False
    if not isinstance(payload.get("timedOut"), bool):
        return False
    sig = payload.get("signal")
    if sig is not None and not isinstance(sig, str):
        return False
    reason = payload.get("reason")
    if reason is not None and not isinstance(reason, str):
        return False
    return True


def _validate_start_payload(body):
    if not isinstance(body, dict):
        raise SessionHostError("request body must be a JSON object",
                               "bad_request", 400)
    command = body.get("command")
    if not isinstance(command, str) or not command.strip():
        raise SessionHostError("command must be a non-empty string",
                               "bad_request", 400)
    if "\x00" in command or len(command) > MAX_COMMAND_CHARS:
        raise SessionHostError("command is invalid or too long",
                               "bad_request", 400)

    raw_cwd = body.get("cwd")
    if raw_cwd is None:
        cwd_path = Path.cwd()
    else:
        if not isinstance(raw_cwd, str) or "\x00" in raw_cwd or not raw_cwd.strip():
            raise SessionHostError("cwd must be a non-empty path",
                                   "bad_request", 400)
        cwd_path = Path(os.path.expanduser(raw_cwd))
    try:
        cwd_path = cwd_path.resolve(strict=True)
    except (OSError, RuntimeError):
        raise SessionHostError("cwd does not exist",
                               "invalid_cwd", 400)
    if not cwd_path.is_dir():
        raise SessionHostError("cwd is not a directory",
                               "invalid_cwd", 400)

    raw_env = body.get("env")
    env = {}
    if raw_env is not None:
        if not isinstance(raw_env, dict):
            raise SessionHostError("env must be an object with string values",
                                   "bad_request", 400)
        total = 0
        for key, value in raw_env.items():
            if (not isinstance(key, str) or not key or "=" in key
                    or "\x00" in key or len(key) > 512):
                raise SessionHostError("env contains an invalid key",
                                       "bad_request", 400)
            if not isinstance(value, str) or "\x00" in value or len(value) > MAX_ENV_BYTES:
                raise SessionHostError("env contains an invalid value",
                                       "bad_request", 400)
            total += len(key.encode("utf-8")) + len(value.encode("utf-8"))
            if total > MAX_ENV_BYTES:
                raise SessionHostError("env is too large",
                                       "bad_request", 400)
            env[key] = value

    label = body.get("label", "")
    if label is None:
        label = ""
    if not isinstance(label, str) or len(label) > 200 or "\x00" in label:
        raise SessionHostError("label must be a string of at most 200 characters",
                               "bad_request", 400)

    request_id = body.get("requestId", "")
    if request_id is None:
        request_id = ""
    if not isinstance(request_id, str) or len(request_id) > 256 or "\x00" in request_id:
        raise SessionHostError("requestId must be a string of at most 256 characters",
                               "bad_request", 400)
    request_id = request_id.strip()

    timeout = body.get("timeout")
    if timeout is not None:
        if not _is_finite_number(timeout):
            raise SessionHostError("timeout must be a finite number",
                                   "bad_request", 400)
        timeout = float(timeout)
        if timeout <= 0 or timeout > 7 * 24 * 60 * 60:
            raise SessionHostError("timeout must be greater than 0 and at most 7 days",
                                   "bad_request", 400)

    return {
        "command": command,
        "cwd": str(cwd_path),
        "env": env,
        "label": label,
        "requestId": request_id,
        "timeout": timeout,
    }


def _validate_reason(value):
    if value is None:
        return ""
    if not isinstance(value, str) or len(value) > 500 or "\x00" in value:
        raise SessionHostError("reason must be a string of at most 500 characters",
                               "bad_request", 400)
    return value.strip()


def _parse_timeout_seconds(value, default=DEFAULT_WAIT_SECONDS):
    if value is None:
        return float(default)
    if not _is_finite_number(value):
        raise SessionHostError("timeoutSeconds must be a finite number",
                               "bad_request", 400)
    number = float(value)
    if number < 0:
        raise SessionHostError("timeoutSeconds must not be negative",
                               "bad_request", 400)
    return min(number, MAX_WAIT_SECONDS)


def _clamp_pty_size(cols, rows):
    try:
        cols = int(cols)
    except (TypeError, ValueError):
        cols = 100
    try:
        rows = int(rows)
    except (TypeError, ValueError):
        rows = 30
    return max(20, min(400, cols)), max(4, min(200, rows))


class _PtyManager:
    """Discover and control workbench PTYs owned by independent host processes.

    The session-host daemon is a control plane: each PTY has a separate owner
    process so bridge and daemon restarts can both warm-reattach to the same
    shell. Owner credentials live only in 0600 metadata and are never returned
    by the public API.
    """

    def __init__(self, state_dir, logger):
        self.state_dir = Path(state_dir)
        self.directory = _ensure_private_dir(self.state_dir / "pty")
        self.specs_dir = _ensure_private_dir(self.directory / "specs")
        self.logger = logger
        self.lock = threading.RLock()

    def available(self):
        return bool(_terminal_module is not None
                    and _terminal_module.available())

    def _meta_path(self, terminal_id):
        return self.directory / (terminal_id + ".json")

    def _all_meta_paths(self):
        try:
            return sorted(self.directory.glob("*.json"))
        except OSError:
            return []

    def _load_meta(self, path):
        payload = _read_json_file(path)
        return payload if isinstance(payload, dict) else None

    def _write_meta(self, path, meta):
        _ensure_private_dir(Path(path).parent)
        _atomic_write_json(path, meta)

    def _owner_alive(self, meta):
        owner_pid = _positive_int(meta.get("ownerPid"))
        if owner_pid is None:
            return False
        stored = meta.get("ownerProcStart")
        alive, _observed, state, matches = _pid_identity_state(
            owner_pid, stored)
        if state == "stored_missing":
            return bool(alive)
        return bool(matches)

    def _public(self, meta):
        def nullable_int(key):
            value = meta.get(key)
            return value if isinstance(value, int) and not isinstance(
                value, bool) else None

        return {
            "id": str(meta.get("id") or ""),
            "runId": str(meta.get("runId") or ""),
            "cwd": str(meta.get("cwd") or ""),
            "shell": str(meta.get("shell") or ""),
            "cols": _clamp_pty_size(meta.get("cols"), meta.get("rows"))[0],
            "rows": _clamp_pty_size(meta.get("cols"), meta.get("rows"))[1],
            "alive": bool(meta.get("alive")),
            "exitCode": nullable_int("exitCode"),
            "createdAt": meta.get("createdAt"),
            "lastActiveAt": meta.get("lastActiveAt"),
            "status": str(meta.get("status") or "running"),
            "hostedBy": "session_host",
            "attached": True,
        }

    def _request_owner(self, meta, method, path, body=None, timeout=15.0):
        port = _positive_int(meta.get("port"))
        token = meta.get("token")
        if port is None or port > 65535 or not isinstance(token, str) or not token:
            raise SessionHostError("terminal host metadata is incomplete",
                                   "terminal_lost", 409)
        url = "http://127.0.0.1:%d%s" % (port, path)
        data = None
        headers = {
            "Authorization": "Bearer " + token,
            "Accept": "application/json",
        }
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        request = Request(url, data=data, headers=headers, method=method)
        try:
            response = _NO_PROXY_OPENER.open(request, timeout=timeout)
            try:
                raw = response.read(MAX_RESPONSE_BYTES)
                status = response.getcode()
            finally:
                response.close()
        except HTTPError as exc:
            status = int(exc.code)
            try:
                raw = exc.read(MAX_RESPONSE_BYTES)
            except Exception:
                raw = b""
            finally:
                try:
                    exc.close()
                except Exception:
                    pass
            payload = None
            try:
                payload = json.loads(raw.decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                payload = None
            if isinstance(payload, dict):
                raise SessionHostError(
                    str(payload.get("error") or "terminal request failed"),
                    str(payload.get("code") or "terminal_error"),
                    status,
                    payload,
                )
            raise SessionHostError("terminal request failed",
                                   "terminal_error", status)
        except (URLError, OSError, TimeoutError):
            raise SessionHostError(
                "terminal host is unavailable",
                "terminal_lost",
                409,
                {"terminalId": str(meta.get("id") or "")},
            )
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise SessionHostError("terminal host returned invalid JSON",
                                   "invalid_response", 502)
        if status < 200 or status >= 300:
            if isinstance(payload, dict):
                raise SessionHostError(
                    str(payload.get("error") or "terminal request failed"),
                    str(payload.get("code") or "terminal_error"),
                    status,
                    payload,
                )
            raise SessionHostError("terminal request failed",
                                   "terminal_error", status)
        if not isinstance(payload, dict):
            raise SessionHostError("terminal host returned invalid payload",
                                   "invalid_response", 502)
        return payload

    def _sync_meta(self, path, meta, probe=True):
        if not self._owner_alive(meta):
            if meta.get("status") not in ("stopped", "lost"):
                meta["status"] = "lost"
                meta["alive"] = False
                meta["error"] = "terminal_host_exited"
                self._write_meta(path, meta)
            return meta
        if not probe:
            return meta
        status = self._request_owner(meta, "GET", "/status", timeout=2.0)
        changed = False
        for key in ("cols", "rows", "alive", "exitCode", "status",
                    "lastActiveAt"):
            if key in status and meta.get(key) != status.get(key):
                meta[key] = status.get(key)
                changed = True
        if changed:
            self._write_meta(path, meta)
        return meta

    def _load_all_for_run(self, run_id):
        run_id = str(run_id or "").strip()
        if not run_id:
            raise SessionHostError("runId is required", "bad_run", 400)
        rows = []
        with self.lock:
            for path in self._all_meta_paths():
                meta = self._load_meta(path)
                if not isinstance(meta, dict):
                    continue
                if str(meta.get("runId") or "") != run_id:
                    continue
                if not _valid_pty_id(str(meta.get("id") or "")):
                    continue
                rows.append((path, meta))
        rows.sort(key=lambda item: float(item[1].get("createdAt") or 0.0))
        return rows

    def _resolve(self, run_id, terminal_id=""):
        terminal_id = str(terminal_id or "").strip()
        if terminal_id:
            if not _valid_pty_id(terminal_id):
                raise SessionHostError("terminal not found",
                                       "terminal_not_found", 404)
            path = self._meta_path(terminal_id)
            meta = self._load_meta(path)
            if not isinstance(meta, dict):
                raise SessionHostError("terminal not found",
                                       "terminal_not_found", 404)
            if str(meta.get("runId") or "") != str(run_id or "").strip():
                raise SessionHostError("terminal not found",
                                       "terminal_not_found", 404)
            status = str(meta.get("status") or "")
            if status == "stopped":
                raise SessionHostError("terminal has stopped",
                                       "terminal_stopped", 409)
            if status == "lost" or not self._owner_alive(meta):
                meta["status"] = "lost"
                meta["alive"] = False
                self._write_meta(path, meta)
                raise SessionHostError("terminal session was lost",
                                       "terminal_lost", 409)
            return path, meta
        for path, meta in reversed(self._load_all_for_run(run_id)):
            if str(meta.get("status") or "") in ("stopped", "lost"):
                continue
            if self._owner_alive(meta):
                return path, meta
        raise SessionHostError("terminal is not started",
                               "terminal_not_started", 409)

    def _public_list(self, run_id):
        rows = []
        for path, meta in self._load_all_for_run(run_id):
            if str(meta.get("status") or "") in ("stopped", "lost"):
                continue
            if not self._owner_alive(meta):
                self._sync_meta(path, meta, probe=False)
                continue
            try:
                self._sync_meta(path, meta, probe=True)
            except SessionHostError:
                continue
            if str(meta.get("status") or "") not in ("stopped", "lost"):
                rows.append(self._public(meta))
        return rows

    def _owner_env(self):
        env = {
            "PATH": os.environ.get("PATH") or "/usr/local/bin:/usr/bin:/bin",
            "HOME": str(Path.home()),
            "TMPDIR": os.environ.get("TMPDIR") or "/tmp",
            "LANG": os.environ.get("LANG") or "en_US.UTF-8",
            "PYTHONDONTWRITEBYTECODE": "1",
        }
        return env

    def _prune_if_needed(self, run_id):
        def live_rows(rows):
            return [
                (path, meta) for path, meta in rows
                if str(meta.get("status") or "") not in ("stopped", "lost")
                and self._owner_alive(meta)
            ]

        while True:
            run_rows = live_rows(self._load_all_for_run(run_id))
            if len(run_rows) < PTY_MAX_PER_RUN:
                break
            self.stop(run_id, str(run_rows[0][1].get("id") or ""),
                      grace_seconds=0.5)
        with self.lock:
            all_rows = []
            for path in self._all_meta_paths():
                meta = self._load_meta(path)
                if isinstance(meta, dict):
                    all_rows.append((path, meta))
            all_rows.sort(key=lambda item: float(item[1].get("createdAt") or 0.0))
            live = live_rows(all_rows)
        if len(live) >= PTY_MAX_SESSIONS:
            victim = live[0][1]
            self.stop(str(victim.get("runId") or ""),
                      str(victim.get("id") or ""), grace_seconds=0.5)

    def start(self, run_id, cwd=None, cols=100, rows=30, terminal_id=""):
        if not self.available():
            raise SessionHostError("interactive terminal is not available",
                                   "terminal_unsupported", 501)
        run_id = str(run_id or "").strip()
        if not run_id or "\x00" in run_id or len(run_id) > 256:
            raise SessionHostError("runId is required", "bad_run", 400)
        raw_cwd = str(cwd or "").strip()
        if not raw_cwd or "\x00" in raw_cwd:
            raise SessionHostError("run worktree is required",
                                   "worktree_missing", 409)
        try:
            cwd_path = Path(os.path.expanduser(raw_cwd)).resolve(strict=True)
        except (OSError, RuntimeError):
            raise SessionHostError("run worktree does not exist",
                                   "worktree_missing", 409)
        if not cwd_path.is_dir():
            raise SessionHostError("run worktree is not a directory",
                                   "worktree_missing", 409)
        cols, rows = _clamp_pty_size(cols, rows)
        requested_id = str(terminal_id or "").strip()
        if requested_id and _valid_pty_id(requested_id):
            path = self._meta_path(requested_id)
            meta = self._load_meta(path)
            if (isinstance(meta, dict)
                    and str(meta.get("runId") or "") == run_id
                    and str(meta.get("status") or "") not in ("stopped", "lost")
                    and self._owner_alive(meta)):
                size = self.resize(run_id, cols, rows, requested_id)
                meta = self._load_meta(path) or meta
                return {
                    "ok": True,
                    "replayed": True,
                    "terminal": {
                        **self._public(meta),
                        "cols": size.get("cols", cols),
                        "rows": size.get("rows", rows),
                    },
                    "terminals": self._public_list(run_id),
                }

        self._prune_if_needed(run_id)
        new_id = "term-" + secrets.token_hex(6)
        meta_path = self._meta_path(new_id)
        spec_path = self.specs_dir / (
            new_id + "-" + secrets.token_hex(4) + ".json")
        token = secrets.token_hex(32)
        spec = {
            "id": new_id,
            "runId": run_id,
            "cwd": str(cwd_path),
            "shell": _terminal_module.default_shell(),
            "cols": cols,
            "rows": rows,
            "token": token,
            "metadataPath": str(meta_path),
        }
        _atomic_write_json(spec_path, spec)
        script = Path(__file__).resolve().with_name("terminal.py")
        proc = None
        try:
            proc = subprocess.Popen(
                [sys.executable, str(script), "_pty_host", str(spec_path)],
                cwd=str(self.state_dir),
                env=self._owner_env(),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
                close_fds=True,
            )
        except OSError:
            _unlink_quiet(spec_path)
            raise SessionHostError("terminal process could not start",
                                   "terminal_start_failed", 500)

        deadline = time.monotonic() + PTY_START_TIMEOUT
        meta = None
        last_error = None
        while time.monotonic() < deadline:
            candidate = self._load_meta(meta_path)
            if isinstance(candidate, dict) and _positive_int(
                    candidate.get("ownerPid")) == proc.pid:
                candidate["ownerProcStart"] = _proc_start(proc.pid)
                try:
                    status = self._request_owner(
                        candidate, "GET", "/status", timeout=1.0)
                    candidate.update({
                        key: status.get(key) for key in (
                            "cols", "rows", "alive", "exitCode", "status",
                            "lastActiveAt")
                        if key in status
                    })
                    candidate["status"] = (
                        "running" if candidate.get("alive") else "exited")
                    self._write_meta(meta_path, candidate)
                    meta = candidate
                    break
                except SessionHostError as exc:
                    last_error = exc
            if proc.poll() is not None:
                break
            time.sleep(0.03)
        if meta is None:
            _unlink_quiet(spec_path)
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except OSError:
                    pass
            _reap_child_nonblocking(proc.pid)
            raise SessionHostError(
                "terminal host did not become ready"
                + (": " + last_error.code if last_error else ""),
                "terminal_start_failed",
                500,
            )
        return {
            "ok": True,
            "terminal": self._public(meta),
            "terminals": self._public_list(run_id),
        }

    def list(self, run_id):
        return {
            "ok": True,
            "terminals": self._public_list(run_id),
        }

    def attach(self, run_id, terminal_id=""):
        path, meta = self._resolve(run_id, terminal_id)
        self._sync_meta(path, meta, probe=True)
        return {
            "ok": True,
            "terminal": self._public(meta),
            "terminals": self._public_list(run_id),
        }

    def _snapshot_read(self, meta, cursor):
        snapshot = meta.get("snapshot") if isinstance(
            meta.get("snapshot"), dict) else {}
        try:
            raw_buffer = base64.b64decode(
                str(snapshot.get("buffer") or ""), validate=True)
        except (ValueError, TypeError):
            raw_buffer = b""
        total_value = snapshot.get("total")
        if not isinstance(total_value, int) or isinstance(total_value, bool):
            total_value = len(raw_buffer)
        total_value = max(total_value, len(raw_buffer))
        start = total_value - len(raw_buffer)
        cursor = max(0, int(cursor or 0))
        reset = cursor < start
        if reset:
            cursor = start
        end = min(total_value, cursor + MAX_READ_BYTES)
        chunk = raw_buffer[cursor - start:end - start] if end > cursor else b""
        cols, rows = _clamp_pty_size(meta.get("cols"), meta.get("rows"))
        return {
            "id": str(meta.get("id") or ""),
            "cursor": end,
            "data": base64.b64encode(chunk).decode("ascii"),
            "reset": reset,
            "alive": False,
            "exitCode": snapshot.get("exitCode"),
            "cols": cols,
            "rows": rows,
            "shell": str(meta.get("shell") or ""),
            "cwd": str(meta.get("cwd") or ""),
            "status": "stopped",
            "hostedBy": "session_host",
            "attached": True,
        }

    def read(self, run_id, cursor=0, wait=PTY_DEFAULT_WAIT,
             terminal_id=""):
        try:
            cursor = max(0, int(cursor or 0))
        except (TypeError, ValueError):
            raise SessionHostError("cursor must be an integer",
                                   "bad_request", 400)
        try:
            wait_value = max(0.0, min(float(wait or 0), PTY_MAX_WAIT))
        except (TypeError, ValueError):
            raise SessionHostError("wait must be a number",
                                   "bad_request", 400)
        path, meta = self._resolve(run_id, terminal_id)
        try:
            result = self._request_owner(
                meta, "POST", "/read",
                {"cursor": cursor, "wait": wait_value},
                timeout=max(5.0, wait_value + 5.0),
            )
        except SessionHostError as exc:
            fresh = self._load_meta(path)
            if (isinstance(fresh, dict)
                    and str(fresh.get("status") or "") == "stopped"
                    and isinstance(fresh.get("snapshot"), dict)):
                return {
                    "ok": True,
                    "terminal": self._snapshot_read(fresh, cursor),
                }
            raise exc
        result["runId"] = str(meta.get("runId") or "")
        result["cwd"] = str(meta.get("cwd") or result.get("cwd") or "")
        result["id"] = str(meta.get("id") or result.get("id") or "")
        result["status"] = (
            "running" if result.get("alive") else "exited")
        result["hostedBy"] = "session_host"
        result["attached"] = True
        return {"ok": True, "terminal": result}

    def write(self, run_id, data, terminal_id=""):
        path, meta = self._resolve(run_id, terminal_id)
        try:
            return self._request_owner(meta, "POST", "/input", {"data": data})
        except SessionHostError:
            if not self._owner_alive(self._load_meta(path) or meta):
                raise SessionHostError("terminal session was lost",
                                       "terminal_lost", 409)
            raise

    def resize(self, run_id, cols, rows, terminal_id=""):
        cols, rows = _clamp_pty_size(cols, rows)
        path, meta = self._resolve(run_id, terminal_id)
        try:
            result = self._request_owner(
                meta, "POST", "/resize", {"cols": cols, "rows": rows})
        except SessionHostError:
            if not self._owner_alive(self._load_meta(path) or meta):
                raise SessionHostError("terminal session was lost",
                                       "terminal_lost", 409)
            raise
        meta["cols"] = result.get("cols", cols)
        meta["rows"] = result.get("rows", rows)
        self._write_meta(path, meta)
        return {"ok": True, "cols": meta["cols"], "rows": meta["rows"]}

    def _stop_one(self, path, meta, grace_seconds):
        if not self._owner_alive(meta):
            fresh = self._load_meta(path)
            proof = fresh.get("stopProof") if isinstance(fresh, dict) else None
            if isinstance(proof, dict) and proof.get("confirmed") is True:
                return proof
            proof = {
                "requestedAt": _now_iso(),
                "endedAt": _now_iso(),
                "reason": "stop",
                "confirmed": False,
                "signaled": False,
                "signalSequence": [],
                "pid": meta.get("pid"),
                "pidAlive": False,
                "groupAlive": False,
                "descendantsChecked": False,
                "detail": "terminal_owner_absent",
            }
            raise SessionHostError(
                "terminal stop could not be verified",
                "stop_unconfirmed",
                502,
                {"stopProof": proof, "terminalId": meta.get("id")},
            )
        payload = {"graceSeconds": grace_seconds}
        try:
            result = self._request_owner(
                meta, "POST", "/stop", payload,
                timeout=max(5.0, min(grace_seconds or 2.0, 5.0) + 5.0),
            )
        except SessionHostError as exc:
            fresh = self._load_meta(path)
            proof = fresh.get("stopProof") if isinstance(fresh, dict) else None
            if isinstance(proof, dict) and proof.get("confirmed") is True:
                return proof
            if exc.code == "stop_unconfirmed":
                raise
            raise SessionHostError(
                "terminal stop could not be verified: " + exc.code,
                "stop_unconfirmed",
                502,
                {"stopProof": exc.payload.get("stopProof") or {
                    "confirmed": False,
                    "detail": exc.code,
                }},
            )
        proof = result.get("stopProof")
        if not isinstance(proof, dict) or proof.get("confirmed") is not True:
            raise SessionHostError(
                "terminal stop could not be verified",
                "stop_unconfirmed",
                502,
                {"stopProof": proof if isinstance(proof, dict) else {
                    "confirmed": False}},
            )
        fresh = self._load_meta(path) or meta
        fresh["status"] = "stopped"
        fresh["alive"] = False
        fresh["stopProof"] = proof
        fresh["exitCode"] = proof.get("exitCode")
        self._write_meta(path, fresh)
        owner_pid = _positive_int(fresh.get("ownerPid"))
        deadline = time.monotonic() + 1.5
        while owner_pid and time.monotonic() < deadline:
            _reap_child_nonblocking(owner_pid)
            if not _pid_alive(owner_pid):
                break
            time.sleep(0.03)
        return proof

    def stop(self, run_id, terminal_id="", grace_seconds=None):
        try:
            grace = max(
                0.0, min(
                    float(2.0 if grace_seconds is None else grace_seconds),
                    PTY_MAX_WAIT))
        except (TypeError, ValueError):
            grace = 2.0
        run_id = str(run_id or "").strip()
        if not run_id:
            raise SessionHostError("runId is required", "bad_run", 400)
        requested_id = str(terminal_id or "").strip()
        targets = []
        if requested_id:
            if _valid_pty_id(requested_id):
                path = self._meta_path(requested_id)
                meta = self._load_meta(path)
                if (isinstance(meta, dict)
                        and str(meta.get("runId") or "") == run_id
                        and str(meta.get("status") or "") not in (
                            "stopped", "lost")):
                    targets.append((path, meta))
        else:
            for path, meta in self._load_all_for_run(run_id):
                if str(meta.get("status") or "") not in ("stopped", "lost"):
                    targets.append((path, meta))
        proofs = []
        for path, meta in targets:
            proofs.append(self._stop_one(path, meta, grace))
        first_proof = proofs[0] if proofs else None
        return {
            "ok": True,
            "alive": False,
            "stopped": bool(proofs),
            "stopProof": first_proof,
            "stopProofs": proofs,
            "terminals": self._public_list(run_id),
        }

    def has_active(self):
        with self.lock:
            for path in self._all_meta_paths():
                meta = self._load_meta(path)
                if not isinstance(meta, dict):
                    continue
                if str(meta.get("status") or "") in ("stopped", "lost"):
                    continue
                if self._owner_alive(meta):
                    return True
        return False


def _valid_pty_id(value):
    return isinstance(value, str) and bool(_PTY_ID_RE.match(value))


class _SessionManager:
    def __init__(self, state_dir, logger, started_at):
        self.state_dir = Path(state_dir)
        self.log_dir = _ensure_private_dir(self.state_dir / "logs")
        self.sessions_dir = _ensure_private_dir(self.state_dir / "sessions")
        self.specs_dir = _ensure_private_dir(self.state_dir / "specs")
        self.pty = _PtyManager(self.state_dir, logger)
        self.logger = logger
        self.started_at = started_at
        self.daemon_proc_start = _proc_start(os.getpid())
        self.lock = threading.RLock()
        self._operation_locks = {}
        self._timeout_inflight = set()
        self._adopt_existing()

    def _operation_lock(self, session_id):
        with self.lock:
            lock = self._operation_locks.get(session_id)
            if lock is None:
                lock = threading.Lock()
                self._operation_locks[session_id] = lock
            return lock

    def _metadata_path(self, session_id):
        return self.sessions_dir / (session_id + ".json")

    def _session_paths(self, session_id):
        session_dir = self.sessions_dir / session_id
        return {
            "dir": session_dir,
            "log": self.log_dir / (session_id + ".log"),
            "exit": session_dir / "exit.json",
            "ready": session_dir / "ready.json",
            "logState": session_dir / "log-state.json",
        }

    def _all_metadata_paths(self):
        try:
            return sorted(self.sessions_dir.glob("*.json"))
        except OSError:
            return []

    def _load_metadata_locked(self, metadata_path):
        payload = _read_json_file(metadata_path)
        if not isinstance(payload, dict):
            return None
        return payload

    def _write_metadata_locked(self, metadata_path, meta):
        _ensure_private_dir(Path(metadata_path).parent)
        _atomic_write_json(metadata_path, meta)

    def _public_session(self, meta, liveness, proof):
        keys = (
            "id", "pid", "pgid", "procStart", "label", "cwd", "status",
            "createdAt", "startedAt", "endedAt", "exitCode", "signal",
            "timedOut", "reason", "requestId", "commandPreview", "logPath",
            "exitPath", "logTruncated", "stopProof", "releaseProof",
            "adopted", "timeoutSeconds",
        )
        out = {key: meta.get(key) for key in keys}
        out["verified"] = bool(meta.get("verified", False))
        out["liveness"] = dict(liveness)
        out["proof"] = dict(proof)
        return out

    def _merge_ready_locked(self, meta, session_id):
        paths = self._session_paths(session_id)
        ready_path = paths["ready"]
        ready = _read_json_file(ready_path)
        if isinstance(ready, dict) and _positive_int(ready.get("pid")) is not None:
            ready_pid = _positive_int(ready.get("pid"))
            current_pid = _positive_int(meta.get("pid"))
            if current_pid is None or current_pid == ready_pid:
                meta["pid"] = ready_pid
                meta["pgid"] = _positive_int(ready.get("pgid")) or ready_pid
                if isinstance(ready.get("procStart"), str) and ready.get("procStart"):
                    meta["procStart"] = ready.get("procStart")
                if isinstance(ready.get("startedAt"), str):
                    meta["startedAt"] = ready.get("startedAt")
                if _is_finite_number(ready.get("startedEpoch")):
                    meta["startedAtEpoch"] = float(ready.get("startedEpoch"))
                if _positive_int(ready.get("wrapperPid")) is not None:
                    meta["wrapperPid"] = _positive_int(ready.get("wrapperPid"))
        if os.path.exists(str(ready_path)):
            _unlink_quiet(ready_path)

    def _refresh_locked(self, metadata_path, meta, persist=True):
        before = json.dumps(meta, sort_keys=True, ensure_ascii=False) if persist else None
        session_id = str(meta.get("id") or "")
        if not _valid_session_id(session_id):
            session_id = Path(metadata_path).stem
            meta["id"] = session_id
        paths = self._session_paths(session_id)
        meta["logPath"] = str(paths["log"])
        meta["exitPath"] = str(paths["exit"])

        exit_exists = os.path.isfile(str(paths["exit"]))
        exit_data = _read_json_file(paths["exit"]) if exit_exists else None
        exit_valid = _valid_exit_payload(exit_data) if exit_exists else False
        marker = _read_json_file(paths["logState"], {})
        log_truncated = bool(
            (isinstance(marker, dict) and marker.get("truncated"))
            or (exit_valid and exit_data.get("logTruncated"))
        )
        meta["logTruncated"] = log_truncated

        pid = _positive_int(meta.get("pid"))
        pgid = _positive_int(meta.get("pgid"))
        stored_start = meta.get("procStart") if isinstance(meta.get("procStart"), str) else None
        pid_alive, observed_start, identity_state, identity_matches = \
            _pid_identity_state(pid, stored_start)
        group_alive = _group_alive(pgid)
        wrapper_pid = _positive_int(meta.get("wrapperPid"))
        wrapper_alive = _pid_alive(wrapper_pid)
        liveness_verified = (
            (not pid_alive and pid is not None)
            or (pid_alive and identity_matches)
        )
        liveness = {
            "pidAlive": bool(pid_alive),
            "groupAlive": bool(group_alive),
            "wrapperAlive": bool(wrapper_alive),
            "identityVerified": bool(identity_matches),
            "identityState": identity_state,
            "verified": bool(liveness_verified),
            "procStart": stored_start,
            "observedProcStart": observed_start,
            "checkedAt": _now_iso(),
        }

        release_proof = meta.get("releaseProof") if isinstance(meta.get("releaseProof"), dict) else None
        stop_proof = meta.get("stopProof") if isinstance(meta.get("stopProof"), dict) else None
        stop_confirmed = bool(stop_proof and stop_proof.get("confirmed") is True)
        stop_in_flight = bool(meta.get("stopInFlight"))

        exit_code = None
        signal = None
        ended_at = None
        timed_out = False
        reason = None
        exit_verified = False

        if exit_valid:
            exit_code = _nullable_int(exit_data.get("exitCode"))
            sig_value = exit_data.get("signal")
            signal = sig_value if isinstance(sig_value, str) and sig_value else None
            ended_at = exit_data.get("endedAt")
            timed_out = bool(exit_data.get("timedOut"))
            rv = exit_data.get("reason")
            reason = rv if isinstance(rv, str) else None
            exit_verified = True

        if exit_valid and stop_confirmed:
            # Keep historical proof intact, while filling evidence that the
            # wrapper wrote just after process-group confirmation.
            if stop_proof.get("exitCode") is None and exit_code is not None:
                stop_proof["exitCode"] = exit_code
            if "timedOut" not in stop_proof:
                stop_proof["timedOut"] = bool(timed_out)
            meta["stopProof"] = stop_proof

        # If a wrapper timed out while the daemon was down, its exit evidence
        # is complete and the daemon confirms the group is absent before
        # materialising the same proof shape used for daemon-driven stops.
        if (exit_valid and timed_out and not stop_confirmed
                and not pid_alive and not group_alive):
            raw_seq = exit_data.get("signalSequence")
            sequence = [str(item) for item in raw_seq
                        if isinstance(item, str)] if isinstance(raw_seq, list) else []
            stop_proof = {
                "requestedAt": exit_data.get("timeoutTriggeredAt")
                or meta.get("startedAt") or exit_data.get("endedAt"),
                "endedAt": exit_data.get("endedAt"),
                "reason": "timeout",
                "confirmed": True,
                "signaled": bool(sequence),
                "signalSequence": sequence,
                "pgid": pgid,
                "exitCode": exit_code,
                "forced": bool("SIGKILL" in sequence or exit_data.get("forced")),
                "pidAlive": False,
                "groupAlive": False,
                "alreadyGone": False,
                "timedOut": True,
                "exitEvidence": True,
                "source": "exit_evidence",
                "groupVerifiedGone": True,
                "descendantsChecked": True,
            }
            meta["stopProof"] = stop_proof
            stop_confirmed = True
            meta["stopInFlight"] = False

        if stop_confirmed and not exit_valid:
            exit_code = _nullable_int(stop_proof.get("exitCode"))
            signal = None
            ended_at = stop_proof.get("endedAt") or ended_at
            timed_out = bool(stop_proof.get("timedOut"))
            reason = stop_proof.get("reason") or reason or "stop"
        elif stop_confirmed and exit_valid:
            ended_at = exit_data.get("endedAt") or stop_proof.get("endedAt")
            timed_out = bool(timed_out or stop_proof.get("timedOut"))
            reason = exit_data.get("reason") or stop_proof.get("reason")

        if release_proof:
            underlying_status = None
            if stop_confirmed:
                underlying_status = "stopped"
            elif exit_valid:
                underlying_status = "exited"
            elif pid_alive and identity_matches:
                underlying_status = "running"
            elif pid is None and identity_state == "pid_missing":
                underlying_status = "starting"
            elif pid_alive:
                underlying_status = "running_unverified" if identity_state in (
                    "unreadable", "stored_missing") else "exited_unknown"
            else:
                underlying_status = "exited_unknown"
            status = "released"
            verified = bool(exit_verified or stop_confirmed)
            proof = {
                "kind": "release_proof",
                "verified": True,
                "underlyingStatus": underlying_status,
                "exitVerified": bool(exit_verified),
                "logRetained": bool(release_proof.get("logRetained", True)),
            }
        elif stop_confirmed:
            meta["stopInFlight"] = False
            status = "stopped"
            verified = True
            proof = {
                "kind": "stop_proof",
                "verified": True,
                "confirmed": True,
                "exitEvidence": bool(exit_valid),
                "exitCodeKnown": exit_code is not None,
                "alreadyGone": bool(stop_proof.get("alreadyGone")),
            }
        elif exit_valid:
            timeout_unconfirmed = bool(
                timed_out and not stop_confirmed
                and ((pid_alive and identity_matches) or group_alive)
            )
            if stop_in_flight and ((pid_alive and identity_matches) or group_alive):
                status = "stopping"
                verified = False
                proof = {"kind": "stop_in_flight", "verified": False}
            elif timeout_unconfirmed:
                status = "exited"
                verified = False
                proof = {
                    "kind": "exit_json",
                    "verified": False,
                    "reason": "timeout_stop_unconfirmed",
                    "exitCodeKnown": exit_code is not None,
                    "pidAlive": bool(pid_alive and identity_matches),
                    "groupAlive": bool(group_alive),
                }
            else:
                status = "exited"
                verified = True
                proof = {
                    "kind": "exit_json",
                    "verified": True,
                    "exitCodeKnown": exit_code is not None,
                    "signal": signal,
                }
        elif stop_in_flight:
            status = "stopping"
            verified = False
            proof = {
                "kind": "stop_in_flight",
                "verified": False,
            }
        elif pid is None:
            if identity_state == "pid_missing":
                # Startup is normally only milliseconds wide because start
                # waits for ready.json. Give crashed launches a conservative
                # grace window before declaring the outcome unknown.
                try:
                    created = os.path.getmtime(str(metadata_path))
                except OSError:
                    created = 0.0
                if time.time() - created < STARTUP_STALE_SECONDS:
                    status = "starting"
                    proof = {"kind": "startup_pending", "verified": False}
                else:
                    status = "exited_unknown"
                    proof = {
                        "kind": "process_liveness",
                        "verified": False,
                        "reason": "startup_never_ready",
                        "exitCodeKnown": False,
                    }
                verified = False
            else:
                status = "exited_unknown"
                verified = False
                proof = {
                    "kind": "process_liveness",
                    "verified": False,
                    "reason": "pid_missing",
                    "exitCodeKnown": False,
                }
        elif pid_alive:
            if identity_matches:
                status = "running"
                verified = True
                proof = {
                    "kind": "process_identity",
                    "verified": True,
                    "procStart": stored_start,
                }
            elif identity_state == "mismatch":
                status = "exited_unknown"
                verified = False
                proof = {
                    "kind": "process_identity",
                    "verified": False,
                    "reason": "proc_start_mismatch",
                    "exitCodeKnown": False,
                }
            else:
                status = "running_unverified"
                verified = False
                proof = {
                    "kind": "process_identity_unverified",
                    "verified": False,
                    "reason": identity_state,
                }
        elif wrapper_alive:
            # The command process has ended but its wrapper is still draining
            # the output reader and atomically writing exit.json. Treat this
            # short window as non-terminal instead of reporting exited_unknown
            # before the exit evidence becomes visible.
            status = "stopping"
            verified = False
            proof = {
                "kind": "wrapper_finalizing",
                "verified": False,
                "reason": "exit_evidence_pending",
                "wrapperAlive": True,
                "pidAlive": False,
                "groupAlive": bool(group_alive),
                "exitCodeKnown": False,
            }
        else:
            status = "exited_unknown"
            verified = False
            proof = {
                "kind": "process_liveness",
                "verified": True,
                "reason": "process_absent_without_exit_evidence",
                "exitCodeKnown": False,
                "exitJsonPresent": bool(exit_exists),
                "exitJsonValid": bool(exit_valid) if exit_exists else None,
            }

        if not exit_valid and not stop_confirmed:
            exit_code = None
            signal = None
            ended_at = None
            timed_out = False
            if status in ("running", "running_unverified", "starting", "stopping"):
                reason = None
            elif status == "exited_unknown":
                reason = None
        elif stop_confirmed and status == "stopped" and not exit_valid:
            exit_code = _nullable_int(stop_proof.get("exitCode"))
            signal = None
            ended_at = stop_proof.get("endedAt")
            timed_out = bool(stop_proof.get("timedOut"))
            reason = stop_proof.get("reason") or "stop"

        meta["status"] = status
        meta["verified"] = bool(verified)
        meta["exitCode"] = exit_code
        meta["signal"] = signal
        meta["timedOut"] = bool(timed_out)
        meta["endedAt"] = ended_at
        meta["reason"] = reason
        meta["proof"] = proof

        if persist and json.dumps(meta, sort_keys=True, ensure_ascii=False) != before:
            self._write_metadata_locked(metadata_path, meta)
        return self._public_session(meta, liveness, proof), liveness

    def _adopt_existing(self):
        self.logger.info("daemon adoption scan started")
        with self.lock:
            for metadata_path in self._all_metadata_paths():
                meta = self._load_metadata_locked(metadata_path)
                if not isinstance(meta, dict):
                    continue
                session_id = str(meta.get("id") or metadata_path.stem)
                if not _valid_session_id(session_id):
                    continue
                had_active_intent = (
                    meta.get("status") in ACTIVE_STATUSES
                    and not isinstance(meta.get("releaseProof"), dict)
                )
                if not isinstance(meta.get("stopProof"), dict) or \
                        meta.get("stopProof", {}).get("confirmed") is not True:
                    if had_active_intent:
                        meta["adopted"] = True
                stop_marker_was_set = bool(meta.get("stopInFlight"))
                if stop_marker_was_set:
                    # The old daemon's stop thread no longer exists after a
                    # restart; clear its in-memory marker so the session is
                    # immediately observable/adoptable again.
                    meta["stopInFlight"] = False
                if meta.get("adopted") or stop_marker_was_set:
                    # _refresh_locked snapshots meta on entry, so persist
                    # adoption/marker cleanup before any non-changing refresh.
                    self._write_metadata_locked(metadata_path, meta)
                self._merge_ready_locked(meta, session_id)
                public, _ = self._refresh_locked(metadata_path, meta, persist=True)
                if public.get("adopted"):
                    self.logger.info(
                        "session %s reconciled status=%s" %
                        (session_id, public.get("status")))
        self.logger.info("daemon adoption scan complete")

    def get_session(self, session_id):
        if not _valid_session_id(session_id):
            raise SessionHostError("session not found", "not_found", 404)
        with self.lock:
            path = self._metadata_path(session_id)
            meta = self._load_metadata_locked(path)
            if meta is None:
                raise SessionHostError("session not found", "not_found", 404)
            public, _ = self._refresh_locked(path, meta, persist=True)
            return public

    def list_sessions(self, include_released=False):
        results = []
        with self.lock:
            for path in self._all_metadata_paths():
                meta = self._load_metadata_locked(path)
                if meta is None:
                    continue
                session_id = str(meta.get("id") or path.stem)
                if not _valid_session_id(session_id):
                    continue
                public, _ = self._refresh_locked(path, meta, persist=True)
                if not include_released and public.get("status") == "released":
                    continue
                results.append(public)
        results.sort(
            key=lambda item: (str(item.get("createdAt") or ""), str(item.get("id") or "")),
            reverse=True,
        )
        return {"sessions": results, "count": len(results)}

    def _wait_for_ready(self, ready_path, exit_path, timeout):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            ready = _read_json_file(ready_path)
            if isinstance(ready, dict):
                return ready
            if os.path.isfile(str(exit_path)):
                # The worker should have written ready first; this is a final
                # guard against a very fast spawn failure.
                return None
            time.sleep(0.02)
        return None

    def start_session(self, body):
        payload = _validate_start_payload(body)
        request_id = payload["requestId"]
        grace = _default_stop_grace()
        with self.lock:
            if request_id:
                for existing_path in self._all_metadata_paths():
                    meta = self._load_metadata_locked(existing_path)
                    if not isinstance(meta, dict):
                        continue
                    if meta.get("requestId") == request_id:
                        session_id = str(meta.get("id") or existing_path.stem)
                        if not _valid_session_id(session_id):
                            continue
                        public, _ = self._refresh_locked(existing_path, meta, persist=True)
                        public["replayed"] = True
                        return public, True

            session_id = "sess-" + secrets.token_hex(8)
            while self._metadata_path(session_id).exists():
                session_id = "sess-" + secrets.token_hex(8)
            paths = self._session_paths(session_id)
            _ensure_private_dir(paths["dir"])
            now = _now_iso()
            command_sha = hashlib.sha256(payload["command"].encode("utf-8")).hexdigest()
            meta = {
                "id": session_id,
                "pid": None,
                "pgid": None,
                "procStart": None,
                "wrapperPid": None,
                "label": payload["label"],
                "cwd": payload["cwd"],
                "status": "starting",
                "createdAt": now,
                "startedAt": None,
                "startedAtEpoch": None,
                "endedAt": None,
                "exitCode": None,
                "signal": None,
                "timedOut": False,
                "reason": None,
                "requestId": request_id,
                "commandPreview": "sha256:" + command_sha,
                "logPath": str(paths["log"]),
                "exitPath": str(paths["exit"]),
                "logTruncated": False,
                "timeoutSeconds": payload["timeout"],
                "stopGrace": grace,
                "stopInFlight": False,
                "stopProof": None,
                "releaseProof": None,
                "adopted": False,
                "verified": False,
                "proof": {"kind": "startup_pending", "verified": False},
            }
            metadata_path = self._metadata_path(session_id)
            self._write_metadata_locked(metadata_path, meta)

            spec_path = self.specs_dir / (
                session_id + "-" + secrets.token_hex(6) + ".json")
            spec = {
                "sessionId": session_id,
                "command": payload["command"],
                "cwd": payload["cwd"],
                "env": payload["env"],
                "logPath": str(paths["log"]),
                "exitPath": str(paths["exit"]),
                "readyPath": str(paths["ready"]),
                "logStatePath": str(paths["logState"]),
                "timeout": payload["timeout"],
                "stopGrace": grace,
                "daemonPid": os.getpid(),
                "daemonProcStart": self.daemon_proc_start,
            }
            _atomic_write_json(spec_path, spec)
            ready = None
            try:
                try:
                    wrapper = subprocess.Popen(
                        [sys.executable, str(Path(__file__).resolve()),
                         "_worker", "--spec", str(spec_path)],
                        cwd=str(self.state_dir),
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        start_new_session=True,
                        close_fds=True,
                    )
                except OSError:
                    self._refresh_locked(metadata_path, meta, persist=True)
                    raise SessionHostError(
                        "could not launch session worker",
                        "start_failed",
                        500,
                    )
                threading.Thread(
                    target=_reap_subprocess,
                    args=(wrapper,),
                    name="session-worker-reaper-" + session_id,
                    daemon=True,
                ).start()
                meta["wrapperPid"] = wrapper.pid
                ready = self._wait_for_ready(
                    paths["ready"], paths["exit"], START_READY_TIMEOUT)
            finally:
                # The worker unlinks the spec immediately. This is a fallback
                # for a launch failure before the worker gets to run.
                if os.path.exists(str(spec_path)):
                    _unlink_quiet(spec_path)

            if not isinstance(ready, dict) or _positive_int(ready.get("pid")) is None:
                if _positive_int(meta.get("wrapperPid")) is not None:
                    _send_group_signal(meta["wrapperPid"], signal.SIGTERM)
                self._refresh_locked(metadata_path, meta, persist=True)
                raise SessionHostError("worker did not report a started command",
                                       "start_failed", 500)

            meta["pid"] = _positive_int(ready.get("pid"))
            meta["pgid"] = _positive_int(ready.get("pgid")) or meta["pid"]
            meta["procStart"] = ready.get("procStart") if isinstance(
                ready.get("procStart"), str) and ready.get("procStart") else None
            meta["startedAt"] = ready.get("startedAt") if isinstance(
                ready.get("startedAt"), str) else _now_iso()
            meta["startedAtEpoch"] = (
                float(ready.get("startedEpoch"))
                if _is_finite_number(ready.get("startedEpoch"))
                else time.time()
            )
            if _positive_int(ready.get("wrapperPid")) is not None:
                meta["wrapperPid"] = _positive_int(ready.get("wrapperPid"))
            self._write_metadata_locked(metadata_path, meta)
            _unlink_quiet(paths["ready"])
            public, liveness = self._refresh_locked(metadata_path, meta, persist=True)

            # A very short command can exit before ready is processed. Give
            # the wrapper a brief, bounded chance to publish exit.json so
            # start does not return a transient false exited_unknown.
            if public.get("status") == "exited_unknown" and not liveness.get("pidAlive"):
                deadline = time.monotonic() + 0.35
                while time.monotonic() < deadline and not os.path.isfile(str(paths["exit"])):
                    time.sleep(0.02)
                public, _ = self._refresh_locked(metadata_path, meta, persist=True)

            public["replayed"] = False
            return public, False

    def _stop_unverified_locked(self, metadata_path, meta, proof):
        fresh = self._load_metadata_locked(metadata_path)
        if fresh is not None:
            meta = fresh
        meta["stopProof"] = proof
        meta["stopInFlight"] = False
        meta["proof"] = {
            "kind": "stop_unverified",
            "verified": False,
            "confirmed": False,
            "detail": proof.get("detail"),
        }
        self._write_metadata_locked(metadata_path, meta)
        # Recompute the persisted public state from live evidence so a failed
        # stop never leaves the metadata parked in the transient stopping
        # state. The caller still receives the explicit 502 proof above.
        self._refresh_locked(metadata_path, meta, persist=True)
        raise SessionHostError(
            "stop could not be verified",
            "stop_unverified",
            502,
            payload={"stopProof": proof},
        )

    def _wait_gone(self, pid, stored_start, pgid, timeout):
        deadline = time.monotonic() + timeout
        while True:
            group_alive = _group_alive(pgid)
            pid_alive, _, _identity_state, identity_matches = \
                _pid_identity_state(pid, stored_start)
            original_alive = bool(pid_alive and identity_matches)
            if not group_alive and not original_alive:
                return True, False, original_alive
            if time.monotonic() >= deadline:
                return False, bool(group_alive), original_alive
            time.sleep(0.05)

    def _signal_for_stop(self, pid, stored_start, pgid, sig, sequence):
        group_alive = _group_alive(pgid)
        pid_alive, _, _identity_state, identity_matches = \
            _pid_identity_state(pid, stored_start)
        sent_any = False
        error = None
        if group_alive:
            sent, error = _send_group_signal(pgid, sig)
            sent_any = sent_any or sent
        if not group_alive and pid_alive and identity_matches:
            sent, error2 = _send_pid_signal(pid, sig)
            sent_any = sent_any or sent
            if error is None:
                error = error2
        if sent_any:
            name = signal.Signals(sig).name
            if name not in sequence:
                sequence.append(name)
        return sent_any, error

    def _stop_session(self, session_id, reason="", grace_seconds=None,
                      timed_out=False):
        if not _valid_session_id(session_id):
            raise SessionHostError("session not found", "not_found", 404)
        reason = _validate_reason(reason) or ("timeout" if timed_out else "stop")
        grace = _resolve_stop_grace(grace_seconds)
        op_lock = self._operation_lock(session_id)
        with op_lock:
            with self.lock:
                metadata_path = self._metadata_path(session_id)
                meta = self._load_metadata_locked(metadata_path)
                if meta is None:
                    raise SessionHostError("session not found", "not_found", 404)
                public, liveness = self._refresh_locked(metadata_path, meta, persist=True)
                status = public.get("status")
                stop_proof = public.get("stopProof") if isinstance(
                    public.get("stopProof"), dict) else {}
                if status == "released" or (
                        status == "stopped" and stop_proof.get("confirmed") is True):
                    public["alreadySettled"] = True
                    return public
                if status == "exited" and not liveness.get("groupAlive"):
                    public["alreadySettled"] = True
                    return public

                pid = _positive_int(meta.get("pid"))
                pgid = _positive_int(meta.get("pgid"))
                stored_start = meta.get("procStart") if isinstance(
                    meta.get("procStart"), str) else None
                identity_state = liveness.get("identityState")
                raw_pid_alive = bool(liveness.get("pidAlive"))
                group_alive = bool(liveness.get("groupAlive"))
                original_alive = bool(raw_pid_alive and identity_state == "match")
                requested_at = _now_iso()

                if status == "starting" and pid is None:
                    proof = {
                        "requestedAt": requested_at,
                        "endedAt": _now_iso(),
                        "reason": reason,
                        "confirmed": False,
                        "signaled": False,
                        "signalSequence": [],
                        "pgid": pgid,
                        "exitCode": None,
                        "forced": False,
                        "pidAlive": False,
                        "groupAlive": False,
                        "alreadyGone": False,
                        "detail": "session_start_not_ready",
                        "groupVerifiedGone": False,
                        "descendantsChecked": True,
                    }
                    self._stop_unverified_locked(metadata_path, meta, proof)

                if raw_pid_alive and not original_alive:
                    proof = {
                        "requestedAt": requested_at,
                        "endedAt": _now_iso(),
                        "reason": reason,
                        "confirmed": False,
                        "signaled": False,
                        "signalSequence": [],
                        "pgid": pgid,
                        "exitCode": None,
                        "forced": False,
                        "pidAlive": bool(original_alive),
                        "groupAlive": bool(group_alive),
                        "alreadyGone": False,
                        "detail": "process_identity_unverified",
                        "identityState": identity_state,
                        "groupVerifiedGone": False,
                        "descendantsChecked": True,
                    }
                    self._stop_unverified_locked(metadata_path, meta, proof)

                if not raw_pid_alive and not group_alive:
                    ended_at = _now_iso()
                    proof = {
                        "requestedAt": requested_at,
                        "endedAt": ended_at,
                        "reason": reason,
                        "confirmed": True,
                        "signaled": False,
                        "signalSequence": [],
                        "pgid": pgid,
                        "exitCode": None,
                        "forced": False,
                        "pidAlive": False,
                        "groupAlive": False,
                        "alreadyGone": True,
                        "exitEvidence": False,
                        "timedOut": bool(timed_out),
                        "groupVerifiedGone": True,
                        "descendantsChecked": True,
                    }
                    meta["stopProof"] = proof
                    meta["endedAt"] = ended_at
                    meta["timedOut"] = bool(timed_out)
                    self._write_metadata_locked(metadata_path, meta)
                    final_public, _ = self._refresh_locked(
                        metadata_path, meta, persist=True)
                    final_public["alreadySettled"] = False
                    return final_public

                exit_path = self._session_paths(session_id)["exit"]
                meta["stopInFlight"] = True
                self._write_metadata_locked(metadata_path, meta)
                snapshot = {
                    "pid": pid,
                    "pgid": pgid,
                    "stored_start": stored_start,
                    "metadata_path": metadata_path,
                    "exit_path": exit_path,
                }

            sequence = []
            forced = False
            stopped_ok = False
            error_code = None
            final_group_alive = _group_alive(snapshot["pgid"])
            final_original_alive = bool(
                _pid_identity_state(snapshot["pid"], snapshot["stored_start"])[3])

            if final_group_alive or final_original_alive:
                sent, error_code = self._signal_for_stop(
                    snapshot["pid"], snapshot["stored_start"],
                    snapshot["pgid"], signal.SIGTERM, sequence)
                if error_code and not sent:
                    final_group_alive = _group_alive(snapshot["pgid"])
                    stopped_ok = False
                else:
                    stopped_ok, final_group_alive, final_original_alive = \
                        self._wait_gone(
                            snapshot["pid"], snapshot["stored_start"],
                            snapshot["pgid"], grace)
                    if not stopped_ok:
                        sent_kill, kill_error = self._signal_for_stop(
                            snapshot["pid"], snapshot["stored_start"],
                            snapshot["pgid"], signal.SIGKILL, sequence)
                        if kill_error and not sent_kill:
                            error_code = kill_error
                        forced = True
                        stopped_ok, final_group_alive, final_original_alive = \
                            self._wait_gone(
                                snapshot["pid"], snapshot["stored_start"],
                                snapshot["pgid"], KILL_CONFIRM_TIMEOUT)
            else:
                stopped_ok = True

            exit_data = None
            if stopped_ok:
                exit_deadline = time.monotonic() + 1.5
                while True:
                    exit_data = _read_json_file(snapshot["exit_path"])
                    if _valid_exit_payload(exit_data):
                        break
                    if time.monotonic() >= exit_deadline:
                        break
                    time.sleep(0.02)

            if not stopped_ok or error_code:
                with self.lock:
                    proof = {
                        "requestedAt": requested_at,
                        "endedAt": _now_iso(),
                        "reason": reason,
                        "confirmed": False,
                        "signaled": bool(sequence),
                        "signalSequence": list(sequence),
                        "pgid": snapshot["pgid"],
                        "exitCode": None,
                        "forced": bool(forced),
                        "pidAlive": bool(final_original_alive),
                        "groupAlive": bool(final_group_alive),
                        "alreadyGone": False,
                        "detail": error_code or "process_group_still_alive",
                        "groupVerifiedGone": False,
                        "descendantsChecked": True,
                    }
                    self._stop_unverified_locked(
                        snapshot["metadata_path"], meta, proof)

            with self.lock:
                meta = self._load_metadata_locked(snapshot["metadata_path"])
                if meta is None:
                    raise SessionHostError("session not found", "not_found", 404)
                if isinstance(meta.get("releaseProof"), dict):
                    meta["stopInFlight"] = False
                    self._write_metadata_locked(snapshot["metadata_path"], meta)
                    public, _ = self._refresh_locked(
                        snapshot["metadata_path"], meta, persist=True)
                    public["alreadySettled"] = True
                    return public
                exit_code = None
                exit_signal = None
                ended_at = _now_iso()
                exit_timed_out = False
                if _valid_exit_payload(exit_data):
                    exit_code = _nullable_int(exit_data.get("exitCode"))
                    sig_val = exit_data.get("signal")
                    exit_signal = sig_val if isinstance(sig_val, str) else None
                    ended_at = exit_data.get("endedAt") or ended_at
                    exit_timed_out = bool(exit_data.get("timedOut"))
                proof = {
                    "requestedAt": requested_at,
                    "endedAt": ended_at,
                    "reason": reason if not timed_out else "timeout",
                    "confirmed": True,
                    "signaled": bool(sequence),
                    "signalSequence": list(sequence),
                    "pgid": snapshot["pgid"],
                    "exitCode": exit_code,
                    "forced": bool(forced or "SIGKILL" in sequence),
                    "pidAlive": False,
                    "groupAlive": False,
                    "alreadyGone": not bool(sequence),
                    "timedOut": bool(timed_out or exit_timed_out),
                    "exitEvidence": bool(_valid_exit_payload(exit_data)),
                    "groupVerifiedGone": True,
                    "descendantsChecked": True,
                }
                meta["stopProof"] = proof
                meta["stopInFlight"] = False
                meta["endedAt"] = ended_at
                meta["timedOut"] = bool(timed_out or exit_timed_out)
                if _valid_exit_payload(exit_data):
                    meta["exitCode"] = exit_code
                    meta["signal"] = exit_signal
                else:
                    meta["exitCode"] = None
                    meta["signal"] = None
                meta["reason"] = proof["reason"]
                self._write_metadata_locked(snapshot["metadata_path"], meta)
                final_public, _ = self._refresh_locked(
                    snapshot["metadata_path"], meta, persist=True)
                final_public["alreadySettled"] = False
                return final_public

    def stop_session(self, session_id, reason="", grace_seconds=None,
                     timed_out=False):
        return self._stop_session(
            session_id,
            reason=reason,
            grace_seconds=grace_seconds,
            timed_out=timed_out,
        )

    def release_session(self, session_id):
        if not _valid_session_id(session_id):
            raise SessionHostError("session not found", "not_found", 404)
        op_lock = self._operation_lock(session_id)
        with op_lock:
            with self.lock:
                metadata_path = self._metadata_path(session_id)
                meta = self._load_metadata_locked(metadata_path)
                if meta is None:
                    raise SessionHostError("session not found", "not_found", 404)
                public, _ = self._refresh_locked(metadata_path, meta, persist=True)
                status = public.get("status")
                if status in ACTIVE_STATUSES:
                    raise SessionHostError(
                        "session is still active",
                        "session_active",
                        409,
                        payload={"status": status},
                    )
                if status == "released":
                    public["alreadyReleased"] = True
                    return public
                if status not in ("exited", "stopped", "exited_unknown"):
                    raise SessionHostError(
                        "session is not in a releasable terminal state",
                        "session_active",
                        409,
                        payload={"status": status},
                    )
                proof = {
                    "releasedAt": _now_iso(),
                    "statusAtRelease": status,
                    "confirmed": True,
                    "logRetained": True,
                }
                meta["releaseProof"] = proof
                meta["status"] = "released"
                self._write_metadata_locked(metadata_path, meta)
                final_public, _ = self._refresh_locked(
                    metadata_path, meta, persist=True)
                final_public["alreadyReleased"] = False
                return final_public

    def read_session_log(self, session_id, cursor=0, max_bytes=MAX_READ_BYTES):
        if not _valid_session_id(session_id):
            raise SessionHostError("session not found", "not_found", 404)
        if isinstance(cursor, bool) or not isinstance(cursor, int) or cursor < 0:
            raise SessionHostError("cursor must be a non-negative integer",
                                   "bad_request", 400)
        if isinstance(max_bytes, bool) or not isinstance(max_bytes, int) or max_bytes <= 0:
            raise SessionHostError("maxBytes must be a positive integer",
                                   "bad_request", 400)
        max_bytes = min(max_bytes, MAX_READ_BYTES)
        with self.lock:
            metadata_path = self._metadata_path(session_id)
            meta = self._load_metadata_locked(metadata_path)
            if meta is None:
                raise SessionHostError("session not found", "not_found", 404)
            public, _ = self._refresh_locked(metadata_path, meta, persist=True)
            log_path = self._session_paths(session_id)["log"]

        total = 0
        raw = b""
        try:
            with open(str(log_path), "rb") as handle:
                handle.seek(0, os.SEEK_END)
                file_size = handle.tell()
                start = min(cursor, file_size)
                handle.seek(start)
                raw = handle.read(max_bytes)
                if start + len(raw) < file_size:
                    trimmed = _trim_incomplete_utf8(raw)
                    if trimmed:
                        raw = trimmed
                    elif raw:
                        lead = raw[0]
                        if 0xC2 <= lead <= 0xDF:
                            needed = 2
                        elif 0xE0 <= lead <= 0xEF:
                            needed = 3
                        elif 0xF0 <= lead <= 0xF4:
                            needed = 4
                        else:
                            needed = len(raw)
                        if needed > len(raw):
                            raw = raw + handle.read(needed - len(raw))
                total = handle.seek(0, os.SEEK_END)
        except FileNotFoundError:
            total = 0
            raw = b""
        except OSError:
            raise SessionHostError("could not read session log",
                                   "log_read_error", 500)

        start = min(cursor, total)
        next_cursor = start + len(raw)
        chunk = raw.decode("utf-8", "replace")
        return {
            "session": public,
            "chunk": chunk,
            "nextCursor": next_cursor,
            "eof": next_cursor >= total,
            "totalBytes": total,
        }

    def wait_session(self, session_id, timeout_seconds=DEFAULT_WAIT_SECONDS):
        timeout_value = _parse_timeout_seconds(timeout_seconds)
        deadline = time.monotonic() + timeout_value
        while True:
            public = self.get_session(session_id)
            if public.get("status") in TERMINAL_STATUSES:
                # If the command just exited, its wrapper can still be in the
                # few-millisecond window before exit.json is atomically
                # replaced. Wait for that evidence (or for the wrapper itself
                # to disappear) instead of returning a transient
                # exited_unknown.
                pending_wrapper = (
                    public.get("status") == "exited_unknown"
                    and (public.get("liveness") or {}).get("wrapperAlive")
                )
                if not pending_wrapper:
                    public["waitTimedOut"] = False
                    return public
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                public["waitTimedOut"] = True
                return public
            time.sleep(min(0.1, remaining))

    def _run_timeout_stop(self, session_id):
        try:
            meta = None
            with self.lock:
                meta = self._load_metadata_locked(self._metadata_path(session_id))
            grace = None
            if isinstance(meta, dict) and _is_finite_number(meta.get("stopGrace")):
                grace = float(meta["stopGrace"])
            self.stop_session(
                session_id,
                reason="timeout",
                grace_seconds=grace,
                timed_out=True,
            )
            self.logger.info("session %s timeout stop settled" % session_id)
        except SessionHostError as exc:
            self.logger.info(
                "session %s timeout stop code=%s" % (session_id, exc.code))
        except Exception as exc:
            self.logger.info(
                "session %s timeout error=%s" % (session_id, type(exc).__name__))
        finally:
            with self.lock:
                self._timeout_inflight.discard(session_id)

    def maintenance_tick(self):
        due = []
        with self.lock:
            for path in self._all_metadata_paths():
                meta = self._load_metadata_locked(path)
                if not isinstance(meta, dict):
                    continue
                session_id = str(meta.get("id") or path.stem)
                if not _valid_session_id(session_id):
                    continue
                public, _ = self._refresh_locked(path, meta, persist=True)
                if public.get("status") not in ("running", "running_unverified", "starting"):
                    continue
                timeout_value = meta.get("timeoutSeconds")
                if not _is_finite_number(timeout_value) or float(timeout_value) <= 0:
                    continue
                start_epoch = meta.get("startedAtEpoch")
                if not _is_finite_number(start_epoch):
                    continue
                # Give the wrapper's own deadline check a small scheduling
                # margin so an alive-daemon timeout is observed as timed out
                # when the wrapper writes exit.json.
                if time.time() - float(start_epoch) >= float(timeout_value) + 0.03:
                    if session_id not in self._timeout_inflight:
                        self._timeout_inflight.add(session_id)
                        due.append(session_id)
        for session_id in due:
            thread = threading.Thread(
                target=self._run_timeout_stop,
                args=(session_id,),
                name="session-timeout-" + session_id,
                daemon=True,
            )
            thread.start()

    def has_active_sessions(self):
        """Return whether any session still has live process/wrapper activity."""
        if self.pty.has_active():
            return True
        with self.lock:
            for path in self._all_metadata_paths():
                meta = self._load_metadata_locked(path)
                if not isinstance(meta, dict):
                    continue
                public, liveness = self._refresh_locked(
                    path, meta, persist=False)
                if (public.get("status") in ACTIVE_STATUSES or
                        liveness.get("groupAlive") or
                        liveness.get("wrapperAlive")):
                    return True
        return False

    def run_maintenance(self, stop_event):
        while not stop_event.wait(MAINTENANCE_INTERVAL):
            try:
                self.maintenance_tick()
            except Exception as exc:
                self.logger.info("maintenance error=%s" % type(exc).__name__)

# ---------------------------------------------------------------------------
# HTTP server


class _SessionHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, manager, token, shutdown_callback):
        self.manager = manager
        self.auth_token = token
        self.shutdown_callback = shutdown_callback
        super().__init__(address, _SessionRequestHandler)


class _SessionRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 15.0

    def log_message(self, fmt, *args):
        # Never mirror request paths or headers into stderr/daemon logs.
        return

    def _send_json(self, status, payload):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(int(status))
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            self.wfile.write(data)
            self.wfile.flush()
        except OSError:
            pass

    def _authorized(self):
        expected = str(self.server.auth_token)
        auth = self.headers.get("Authorization", "")
        candidates = []
        if auth.startswith("Bearer "):
            candidates.append(auth[len("Bearer "):])
        alternate = self.headers.get("X-Agent-Office-Session-Host")
        if alternate is not None:
            candidates.append(alternate.strip())
        expected_bytes = expected.encode("utf-8")
        for supplied in candidates:
            try:
                if hmac.compare_digest(
                        supplied.encode("utf-8"), expected_bytes):
                    return True
            except (TypeError, UnicodeEncodeError):
                continue
        return False

    def _path_parts(self):
        parsed = urlsplit(self.path)
        parts = [part for part in parsed.path.split("/") if part]
        return parsed, parts

    def _read_json_body(self, allow_empty=False):
        encoding = self.headers.get("Transfer-Encoding")
        if encoding and encoding.lower() != "identity":
            raise SessionHostError("chunked request bodies are not supported",
                                   "bad_request", 400)
        length_header = self.headers.get("Content-Length")
        if length_header is None:
            if allow_empty:
                return {}
            raise SessionHostError("request body is required",
                                   "bad_request", 400)
        try:
            length = int(length_header)
        except (TypeError, ValueError):
            raise SessionHostError("invalid Content-Length",
                                   "bad_request", 400)
        if length < 0:
            raise SessionHostError("invalid Content-Length",
                                   "bad_request", 400)
        if length > MAX_BODY_BYTES:
            raise SessionHostError("request body is too large",
                                   "payload_too_large", 413)
        if length == 0:
            if allow_empty:
                return {}
            raise SessionHostError("request body is required",
                                   "bad_request", 400)
        raw = self.rfile.read(length)
        if len(raw) != length:
            raise SessionHostError("incomplete request body",
                                   "bad_request", 400)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise SessionHostError("request body must be valid JSON",
                                   "invalid_json", 400)
        if not isinstance(payload, dict):
            raise SessionHostError("request body must be a JSON object",
                                   "bad_request", 400)
        return payload

    def _handle(self, method):
        try:
            parsed, parts = self._path_parts()
            path = parsed.path
            protected = (path.startswith("/sessions")
                         or path.startswith("/pty")
                         or path in ("/health", "/shutdown"))
            if protected and not self._authorized():
                self._send_json(401, {
                    "error": "unauthorized",
                    "code": "unauthorized",
                })
                return

            if method == "GET" and path == "/health":
                manager = self.server.manager
                self._send_json(200, {
                    "ok": True,
                    "pid": os.getpid(),
                    "version": VERSION,
                    "protocolVersion": PROTOCOL_VERSION,
                    "startedAt": manager.started_at,
                    "uptimeSeconds": round(
                        max(0.0, time.time() - _iso_to_epoch(manager.started_at)), 3),
                    "host": HOST,
                })
                return

            if method == "POST" and path == "/shutdown":
                self._read_json_body(allow_empty=True)
                self._send_json(200, {
                    "ok": True,
                    "stopping": True,
                    "pid": os.getpid(),
                })
                self.server.shutdown_callback()
                return

            if parts and parts[0] == "pty":
                manager = self.server.manager
                action = parts[1] if len(parts) > 1 else ""
                if not action:
                    raise SessionHostError("unknown pty action",
                                           "bad_op", 400)
                if method == "GET" and action == "list":
                    query = parse_qs(parsed.query, keep_blank_values=True)
                    run_id = query.get("runId", [""])[-1]
                    self._send_json(200, manager.pty.list(run_id))
                    return
                if method != "POST":
                    self._send_json(405, {
                        "error": "method not allowed",
                        "code": "method_not_allowed",
                    })
                    return
                body = self._read_json_body(allow_empty=True)
                if action == "start":
                    result = manager.pty.start(
                        body.get("runId"),
                        body.get("cwd"),
                        body.get("cols"),
                        body.get("rows"),
                        body.get("terminalId", ""),
                    )
                elif action == "list":
                    result = manager.pty.list(body.get("runId"))
                elif action == "attach":
                    result = manager.pty.attach(
                        body.get("runId"), body.get("terminalId", ""))
                elif action == "read":
                    result = manager.pty.read(
                        body.get("runId"),
                        cursor=body.get("cursor", 0),
                        wait=body.get("wait", PTY_DEFAULT_WAIT),
                        terminal_id=body.get("terminalId", ""),
                    )
                elif action == "input":
                    result = manager.pty.write(
                        body.get("runId"),
                        body.get("data"),
                        body.get("terminalId", ""),
                    )
                elif action == "resize":
                    result = manager.pty.resize(
                        body.get("runId"),
                        body.get("cols"),
                        body.get("rows"),
                        body.get("terminalId", ""),
                    )
                elif action == "stop":
                    result = manager.pty.stop(
                        body.get("runId"),
                        body.get("terminalId", ""),
                        grace_seconds=body.get("graceSeconds"),
                    )
                else:
                    raise SessionHostError("unknown pty action",
                                           "bad_op", 400)
                self._send_json(200, result)
                return

            if not parts or parts[0] != "sessions":
                self._send_json(404, {
                    "error": "not found",
                    "code": "not_found",
                })
                return

            manager = self.server.manager
            if len(parts) == 1:
                if method == "POST":
                    body = self._read_json_body()
                    public, replayed = manager.start_session(body)
                    self._send_json(200 if replayed else 201, public)
                    return
                if method == "GET":
                    query = parse_qs(parsed.query, keep_blank_values=True)
                    include = any(
                        str(query.get(key, [""])[-1]).lower() in ("1", "true", "yes", "on")
                        for key in ("includeReleased", "all")
                    )
                    self._send_json(200, manager.list_sessions(include_released=include))
                    return

            if len(parts) >= 2:
                session_id = parts[1]
                if len(parts) == 2 and method == "GET":
                    self._send_json(200, manager.get_session(session_id))
                    return
                if len(parts) == 3:
                    action = parts[2]
                    if action in ("read", "log") and method == "GET":
                        query = parse_qs(parsed.query, keep_blank_values=True)
                        cursor_raw = query.get("cursor", ["0"])[-1]
                        max_raw = query.get("maxBytes", [str(MAX_READ_BYTES)])[-1]
                        try:
                            cursor = int(cursor_raw)
                        except (TypeError, ValueError):
                            raise SessionHostError("cursor must be an integer",
                                                   "bad_request", 400)
                        try:
                            max_bytes = int(max_raw)
                        except (TypeError, ValueError):
                            raise SessionHostError("maxBytes must be an integer",
                                                   "bad_request", 400)
                        self._send_json(200, manager.read_session_log(
                            session_id, cursor=cursor, max_bytes=max_bytes))
                        return
                    if action == "stop" and method == "POST":
                        body = self._read_json_body(allow_empty=True)
                        result = manager.stop_session(
                            session_id,
                            reason=body.get("reason", ""),
                            grace_seconds=body.get("graceSeconds"),
                        )
                        self._send_json(200, result)
                        return
                    if action == "release" and method == "POST":
                        self._read_json_body(allow_empty=True)
                        self._send_json(200, manager.release_session(session_id))
                        return
                    if action == "wait" and method in ("POST", "GET"):
                        if method == "POST":
                            body = self._read_json_body(allow_empty=True)
                            timeout_value = body.get("timeoutSeconds", DEFAULT_WAIT_SECONDS)
                        else:
                            query = parse_qs(parsed.query, keep_blank_values=True)
                            raw = query.get(
                                "timeoutSeconds", [str(DEFAULT_WAIT_SECONDS)])[-1]
                            try:
                                timeout_value = float(raw)
                            except (TypeError, ValueError):
                                raise SessionHostError(
                                    "timeoutSeconds must be a number",
                                    "bad_request", 400)
                        self._send_json(200, manager.wait_session(
                            session_id, timeout_seconds=timeout_value))
                        return

            self._send_json(404, {
                "error": "not found",
                "code": "not_found",
            })
        except SessionHostError as exc:
            self._send_json(exc.status, exc.public())
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception as exc:
            self.server.manager.logger.info(
                "request error=%s" % type(exc).__name__)
            self._send_json(500, {
                "error": "internal session host error",
                "code": "internal_error",
            })

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def _unsupported_method(self):
        try:
            _parsed, _parts = self._path_parts()
            path = _parsed.path
            protected = (path.startswith("/sessions")
                         or path.startswith("/pty")
                         or path in ("/health", "/shutdown"))
            if protected and not self._authorized():
                self._send_json(401, {
                    "error": "unauthorized",
                    "code": "unauthorized",
                })
                return
            self._send_json(405, {
                "error": "method not allowed",
                "code": "method_not_allowed",
            })
        except (BrokenPipeError, ConnectionResetError):
            return

    def do_PUT(self):
        self._unsupported_method()

    def do_DELETE(self):
        self._unsupported_method()

    def do_PATCH(self):
        self._unsupported_method()


def _iso_to_epoch(value):
    try:
        return float(calendar.timegm(
            time.strptime(str(value), "%Y-%m-%dT%H:%M:%SZ")))
    except (ValueError, OverflowError):
        return time.time()


def serve_daemon(state_dir=None, idle_exit_seconds=None):
    """Run the loopback daemon in the foreground until SIGTERM/SIGINT."""
    directory = _ensure_private_dir(resolve_state_dir(state_dir))
    idle_exit = _resolve_idle_exit_seconds(idle_exit_seconds)
    started_at = _now_iso()
    lock = _DaemonLock(directory / "daemon.lock", started_at)
    lock.acquire()
    logger = _DaemonLogger(directory / "daemon.log")
    daemon_json = directory / "daemon.json"
    daemon_json_identity = None
    stop_event = threading.Event()
    server = None
    server_thread = None
    maintenance_thread = None
    previous_handlers = {}
    received_signal = [None]

    def request_stop():
        stop_event.set()

    def signal_handler(signum, _frame):
        received_signal[0] = signum
        stop_event.set()

    try:
        try:
            previous_handlers[signal.SIGTERM] = signal.signal(
                signal.SIGTERM, signal_handler)
            previous_handlers[signal.SIGINT] = signal.signal(
                signal.SIGINT, signal_handler)
        except (ValueError, OSError):
            pass

        # A lock holder is authoritative; daemon.json is ours to replace.
        _unlink_quiet(daemon_json)
        manager = _SessionManager(directory, logger, started_at)
        token = secrets.token_hex(32)
        server = _SessionHTTPServer(
            (HOST, 0), manager, token, request_stop)
        port = int(server.server_address[1])
        daemon_payload = {
            "pid": os.getpid(),
            "port": port,
            "token": token,
            "startedAt": started_at,
            "version": VERSION,
            "protocolVersion": PROTOCOL_VERSION,
            "host": HOST,
        }
        written_stat = _atomic_write_json(daemon_json, daemon_payload)
        daemon_json_identity = (written_stat.st_dev, written_stat.st_ino)
        logger.info("daemon ready pid=%s port=%s" % (os.getpid(), port))

        maintenance_thread = threading.Thread(
            target=manager.run_maintenance,
            args=(stop_event,),
            name="session-host-maintenance",
            daemon=True,
        )
        maintenance_thread.start()
        server_thread = threading.Thread(
            target=server.serve_forever,
            kwargs={"poll_interval": 0.2},
            name="session-host-http",
            daemon=True,
        )
        server_thread.start()

        idle_since = time.monotonic()
        while not stop_event.wait(0.25):
            if idle_exit <= 0:
                continue
            if manager.has_active_sessions():
                idle_since = None
            elif idle_since is None:
                idle_since = time.monotonic()
            elif time.monotonic() - idle_since >= idle_exit:
                logger.info(
                    "daemon idle exit seconds=%s" % idle_exit)
                break
        if received_signal[0] is not None:
            logger.info("shutdown requested signal=%s" % received_signal[0])
    finally:
        stop_event.set()
        if server is not None:
            try:
                server.shutdown()
            except Exception:
                pass
            try:
                server.server_close()
            except Exception:
                pass
        if server_thread is not None:
            server_thread.join(timeout=2.0)
        if maintenance_thread is not None:
            maintenance_thread.join(timeout=2.0)
        if daemon_json_identity is not None:
            _unlink_if_same_inode(daemon_json, daemon_json_identity)
        lock.release()
        logger.info("daemon stopped pid=%s" % os.getpid())
        logger.close()
        for sig, handler in previous_handlers.items():
            try:
                signal.signal(sig, handler)
            except (ValueError, OSError):
                pass
    return 0


# ---------------------------------------------------------------------------
# CLI


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message):
        raise SessionHostError(message, "bad_request", 400)


def _add_shared_cli_flags(parser, include_no_autostart=True):
    parser.add_argument(
        "--state-dir",
        default=argparse.SUPPRESS,
        metavar="DIR",
        help="session host state directory",
    )
    if include_no_autostart:
        parser.add_argument(
            "--no-autostart",
            action="store_true",
            default=argparse.SUPPRESS,
            help="do not start a daemon automatically",
        )


def _build_parser():
    parser = _JsonArgumentParser(
        prog="session_host.py",
        description="Standalone local session/process host",
    )
    parser.add_argument(
        "--state-dir",
        default=None,
        metavar="DIR",
        help="session host state directory",
    )
    parser.add_argument(
        "--no-autostart",
        action="store_true",
        default=None,
        help="do not start a daemon automatically",
    )
    sub = parser.add_subparsers(dest="command", parser_class=_JsonArgumentParser)

    p_serve = sub.add_parser("serve", help="run the daemon in the foreground")
    _add_shared_cli_flags(p_serve, include_no_autostart=False)
    p_serve.add_argument(
        "--idle-exit-seconds", type=float, default=None,
        help="exit when no session is active for this many seconds")

    p_start = sub.add_parser("start", help="start a session")
    _add_shared_cli_flags(p_start)
    p_start.add_argument("--cwd", default=None, help="working directory")
    p_start.add_argument("--label", default="", help="session label")
    p_start.add_argument("--request-id", default="", help="idempotency key")
    p_start.add_argument("--timeout", type=float, default=None,
                         help="session timeout in seconds")
    p_start.add_argument("--command", dest="command_text", default=None,
                         help="shell command string")
    p_start.add_argument(
        "command_args",
        nargs=argparse.REMAINDER,
        metavar="COMMAND",
        help="command argv after --",
    )

    p_status = sub.add_parser("status", help="show session status")
    _add_shared_cli_flags(p_status)
    p_status.add_argument("session_id")

    p_list = sub.add_parser("list", help="list sessions")
    _add_shared_cli_flags(p_list)
    p_list.add_argument("--all", action="store_true",
                        help="include released sessions")

    p_read = sub.add_parser("read", help="read a session log incrementally")
    _add_shared_cli_flags(p_read)
    p_read.add_argument("session_id")
    p_read.add_argument("--cursor", type=int, default=0)
    p_read.add_argument("--max-bytes", type=int, default=MAX_READ_BYTES)

    p_wait = sub.add_parser("wait", help="wait for a terminal state")
    _add_shared_cli_flags(p_wait)
    p_wait.add_argument("session_id")
    p_wait.add_argument("--timeout", type=float, default=DEFAULT_WAIT_SECONDS)

    p_stop = sub.add_parser("stop", help="stop a session and verify proof")
    _add_shared_cli_flags(p_stop)
    p_stop.add_argument("session_id")
    p_stop.add_argument("--reason", default="")
    p_stop.add_argument("--grace", type=float, default=None)

    p_release = sub.add_parser("release", help="release a terminal session")
    _add_shared_cli_flags(p_release)
    p_release.add_argument("session_id")

    p_health = sub.add_parser("health", help="check daemon health")
    _add_shared_cli_flags(p_health)

    p_shutdown = sub.add_parser("shutdown",
                                help="gracefully stop the daemon without killing sessions")
    _add_shared_cli_flags(p_shutdown)

    return parser


def _print_json(stream, payload):
    stream.write(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    stream.flush()


def main(argv=None):
    args_list = list(sys.argv[1:] if argv is None else argv)
    if args_list and args_list[0] == "_worker":
        return _worker_main(args_list[1:])

    try:
        parser = _build_parser()
        args = parser.parse_args(args_list)
        if not getattr(args, "command", None):
            raise SessionHostError("a subcommand is required",
                                   "bad_request", 400)
        state_dir = getattr(args, "state_dir", None)
        no_autostart = bool(getattr(args, "no_autostart", False))
        autostart = False if no_autostart else None

        if args.command == "serve":
            return serve_daemon(
                state_dir=state_dir,
                idle_exit_seconds=getattr(args, "idle_exit_seconds", None))

        if args.command == "start":
            command_args = list(args.command_args or [])
            if command_args and command_args[0] == "--":
                command_args = command_args[1:]
            if args.command_text and command_args:
                raise SessionHostError(
                    "use either --command or trailing command arguments",
                    "bad_request", 400)
            if args.command_text:
                command = args.command_text
            elif command_args:
                command = shlex.join(command_args)
            else:
                raise SessionHostError("command is required",
                                       "bad_request", 400)
            result = start_session(
                command,
                cwd=args.cwd,
                label=args.label,
                request_id=args.request_id,
                timeout=args.timeout,
                state_dir=state_dir,
                autostart=autostart,
            )
        elif args.command == "status":
            result = get_session(args.session_id, state_dir=state_dir,
                                 autostart=autostart)
        elif args.command == "list":
            result = list_sessions(state_dir=state_dir,
                                   include_released=bool(args.all),
                                   autostart=autostart)
        elif args.command == "read":
            result = read_session_log(
                args.session_id,
                cursor=args.cursor,
                max_bytes=args.max_bytes,
                state_dir=state_dir,
                autostart=autostart,
            )
        elif args.command == "wait":
            result = wait_session(
                args.session_id,
                timeout_seconds=args.timeout,
                state_dir=state_dir,
                autostart=autostart,
            )
        elif args.command == "stop":
            result = stop_session(
                args.session_id,
                reason=args.reason,
                grace_seconds=args.grace,
                state_dir=state_dir,
                autostart=autostart,
            )
        elif args.command == "release":
            result = release_session(args.session_id, state_dir=state_dir,
                                     autostart=autostart)
        elif args.command == "health":
            result = get_health(state_dir=state_dir, autostart=autostart)
        elif args.command == "shutdown":
            result = shutdown_daemon(state_dir=state_dir)
        else:
            raise SessionHostError("unknown subcommand", "bad_request", 400)

        _print_json(sys.stdout, result)
        return 0
    except SessionHostError as exc:
        _print_json(sys.stderr, exc.public())
        return 2 if exc.status in (400, 413) else 1
    except KeyboardInterrupt:
        _print_json(sys.stderr, {
            "error": "interrupted",
            "code": "interrupted",
        })
        return 130
    except Exception:
        _print_json(sys.stderr, {
            "error": "internal session host error",
            "code": "internal_error",
        })
        return 1


if __name__ == "__main__":
    sys.exit(main())
