#!/usr/bin/env python3
"""Interactive local PTY sessions for Workbench.

A Workbench session is a code run bound to an isolated git worktree. This
module gives that run a real interactive shell: a POSIX pseudo-terminal, an
incremental byte buffer and resize support. It is deliberately small, uses
only the standard library and never leaves the run's worktree as the initial
working directory.

Security boundaries:

* The bridge exposes these helpers only to a browser session (the random token
  injected by ``serve.py``) and only for a known code run.
* The shell starts with a minimal environment built by the bridge process. It
  does not inherit arbitrary bridge environment variables.
* There is no remote transport. The PTY lives on this machine and dies with
  the bridge process.

Windows has no POSIX PTY here; ``available()`` reports that explicitly and
the Workbench falls back to the agent log.
"""
from __future__ import annotations

import base64
import ctypes
import errno
import fcntl
import hmac
import json
import os
import pty
import secrets
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

MAX_BUFFER = 400_000
MAX_READ = 65_536
MAX_INPUT = 65_536
MAX_SESSIONS = 12
MAX_PER_RUN = 4
DEFAULT_WAIT = 10.0
MAX_WAIT = 20.0
MAX_STOP_GRACE = 5.0
MAX_BODY_BYTES = 1024 * 1024
SHELLS = ("/bin/zsh", "/bin/bash", "/bin/sh", "/usr/bin/zsh", "/usr/bin/bash")
_LIBPROC = None
_LIBPROC_LOADED = False
_LIBPROC_LOCK = threading.Lock()


def available() -> bool:
    return os.name == "posix" and hasattr(os, "forkpty")


def default_shell() -> str:
    candidate = (os.environ.get("SHELL") or "").strip()
    if candidate and Path(candidate).exists() and Path(candidate).name in (
            "zsh", "bash", "sh", "fish"):
        return candidate
    for path in SHELLS:
        if Path(path).exists():
            return path
    return "/bin/sh"


def _clamp_size(cols, rows):
    try:
        cols = int(cols)
    except (TypeError, ValueError):
        cols = 100
    try:
        rows = int(rows)
    except (TypeError, ValueError):
        rows = 30
    return max(20, min(400, cols)), max(4, min(200, rows))


def _minimal_env(shell, cwd):
    env = {
        "PATH": os.environ.get("PATH") or "/usr/local/bin:/usr/bin:/bin",
        "HOME": str(Path.home()),
        "SHELL": shell,
        "TERM": "xterm-256color",
        "COLORTERM": "truecolor",
        "LANG": os.environ.get("LANG") or "en_US.UTF-8",
        "PWD": str(cwd),
        "TMPDIR": os.environ.get("TMPDIR") or "/tmp",
        "AGENT_OFFICE_TERMINAL": "1",
    }
    for key in ("USER", "LOGNAME", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK"):
        value = os.environ.get(key)
        if value:
            env[key] = value
    return env


def _now_iso(timestamp=None):
    value = time.time() if timestamp is None else float(timestamp)
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(value))


def _pid_alive(pid):
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def _libproc():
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
                    library.proc_listchildpids.argtypes = [
                        ctypes.c_int,
                        ctypes.c_void_p,
                        ctypes.c_int,
                    ]
                    library.proc_listchildpids.restype = ctypes.c_int
                    _LIBPROC = library
                except (OSError, AttributeError):
                    _LIBPROC = None
                finally:
                    _LIBPROC_LOADED = True
    return _LIBPROC


def _darwin_proc_identity(pid):
    library = _libproc()
    if library is None:
        return None
    buffer = ctypes.create_string_buffer(136)
    try:
        size = library.proc_pidinfo(int(pid), 3, 0, buffer, 136)
    except (OSError, ValueError):
        return None
    if size < 136:
        return None
    seconds, micros = struct.unpack_from("<QQ", buffer.raw, 120)
    if seconds <= 0:
        return None
    return "darwin:%d.%06d" % (seconds, micros)


def _darwin_children(pid):
    library = _libproc()
    if library is None:
        return []
    buffer = ctypes.create_string_buffer(4096 * 4)
    try:
        count = library.proc_listchildpids(
            int(pid), buffer, ctypes.sizeof(buffer))
    except (OSError, ValueError):
        return []
    if count <= 0:
        return []
    count = min(count, 4096)
    values = ctypes.cast(
        buffer, ctypes.POINTER(ctypes.c_int))
    return [
        int(values[index]) for index in range(count)
        if int(values[index]) > 0
    ]


def _linux_children_map():
    children = {}
    try:
        entries = os.listdir("/proc")
    except OSError:
        return children
    for name in entries:
        if not name.isdigit():
            continue
        try:
            raw = Path("/proc/%s/stat" % name).read_text(encoding="utf-8")
        except OSError:
            continue
        close_paren = raw.rfind(")")
        if close_paren < 0:
            continue
        fields = raw[close_paren + 1:].split()
        if len(fields) < 2:
            continue
        try:
            children.setdefault(int(fields[1]), []).append(int(name))
        except ValueError:
            continue
    return children


def _child_pids(pid):
    if sys.platform == "darwin":
        return _darwin_children(pid)
    if sys.platform.startswith("linux"):
        return list(_linux_children_map().get(int(pid), []))
    try:
        result = subprocess.run(
            ["ps", "-axo", "pid=,ppid="],
            capture_output=True,
            text=True,
            timeout=2,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    children = {}
    for line in (result.stdout or "").splitlines():
        parts = line.split()
        if len(parts) < 2:
            continue
        try:
            child_pid, parent_pid = int(parts[0]), int(parts[1])
        except ValueError:
            continue
        children.setdefault(parent_pid, []).append(child_pid)
    return list(children.get(int(pid), []))


def _proc_start(pid):
    """Best-effort process identity used to distinguish PID reuse."""
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return None
    if pid <= 0:
        return None
    if sys.platform == "darwin":
        value = _darwin_proc_identity(pid)
        if value:
            return value
    if sys.platform.startswith("linux") and os.path.isfile("/proc/%d/stat" % pid):
        try:
            raw = Path("/proc/%d/stat" % pid).read_text(encoding="utf-8")
        except OSError:
            return None
        close_paren = raw.rfind(")")
        if close_paren >= 0:
            fields = raw[close_paren + 1:].split()
            if len(fields) > 19:
                return "linux:" + fields[19]
    try:
        result = subprocess.run(
            ["ps", "-p", str(pid), "-o", "lstart="],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=1.0,
            env={
                "PATH": os.environ.get("PATH") or "/usr/bin:/bin",
                "LC_ALL": "C",
                "LANG": "C",
            },
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    value = " ".join((result.stdout or "").split())
    return ("ps:" + value) if value else None


def _pid_identity_alive(pid, stored_start):
    if not _pid_alive(pid):
        return False
    if not stored_start:
        return True
    observed = _proc_start(pid)
    if not observed:
        return True
    return observed == stored_start


def _atomic_write_json(path, payload, mode=0o600):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    text = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    data = text.encode("utf-8")
    fd, temp_name = tempfile.mkstemp(prefix=".tmp-", dir=str(path.parent))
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
        os.replace(temp_name, str(path))
        try:
            os.chmod(str(path), mode)
        except OSError:
            pass
    finally:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            os.unlink(temp_name)
        except OSError:
            pass


class TerminalError(RuntimeError):
    def __init__(self, message, code="terminal_error", status=400):
        super().__init__(message)
        self.code = code
        self.status = status


class PtySession:
    def __init__(self, session_id, run_id, cwd, shell, cols, rows):
        if not available():
            raise TerminalError("interactive terminal needs a POSIX host",
                                "terminal_unsupported", 501)
        cwd = Path(cwd).expanduser()
        if cwd.is_absolute() and cwd.is_dir():
            cwd = cwd.resolve()
        else:
            raise TerminalError("run worktree does not exist",
                                "worktree_missing", 409)
        self.id = session_id
        self.run_id = run_id
        self.cwd = str(cwd)
        self.shell = shell
        self.cols, self.rows = _clamp_size(cols, rows)
        self.created_at = time.time()
        self.last_active = time.time()
        self._buffer = bytearray()
        self._total = 0
        self._alive = True
        self._exit_code = None
        self._lock = threading.Condition()
        self._reader = None
        self._pid = 0
        self._proc_start = None
        self._fd = -1
        self._fork()

    # ------------------------------------------------------------- lifecycle

    def _fork(self):
        pid, fd = pty.fork()
        if pid == 0:  # child
            try:
                # Do not leak the bridge's listening socket, state lock or log
                # files into an interactive shell. stdin/stdout/stderr (0-2)
                # already point at the PTY slave.
                os.closerange(3, 4096)
                os.chdir(self.cwd)
                env = _minimal_env(self.shell, self.cwd)
                argv = [self.shell]
                if Path(self.shell).name in ("zsh", "bash"):
                    argv.append("-i")
                os.execvpe(self.shell, argv, env)
            except BaseException:
                os._exit(126)
        self._pid = pid
        self._proc_start = _proc_start(pid)
        self._fd = fd
        try:
            self._set_winsize(fd, self.cols, self.rows)
        except OSError:
            pass
        self._reader = threading.Thread(
            target=self._read_loop, name="agent-office-terminal-" + self.id,
            daemon=True)
        self._reader.start()

    def _set_winsize(self, fd, cols, rows):
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    def _read_loop(self):
        while True:
            try:
                chunk = os.read(self._fd, 65536)
            except OSError as exc:
                if exc.errno == errno.EINTR:
                    continue
                break
            if not chunk:
                break
            with self._lock:
                self._buffer.extend(chunk)
                self._total += len(chunk)
                if len(self._buffer) > MAX_BUFFER:
                    del self._buffer[:len(self._buffer) - MAX_BUFFER]
                self.last_active = time.time()
                self._lock.notify_all()
        self._finish()

    def _finish(self):
        code = None
        try:
            _, status = os.waitpid(self._pid, 0)
            code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else None
        except (ChildProcessError, OSError):
            pass
        with self._lock:
            self._alive = False
            self._exit_code = code
            self._lock.notify_all()
        try:
            os.close(self._fd)
        except OSError:
            pass

    @property
    def alive(self):
        with self._lock:
            return self._alive

    def describe(self):
        return {
            "id": self.id,
            "runId": self.run_id,
            "cwd": self.cwd,
            "shell": Path(self.shell).name,
            "cols": self.cols,
            "rows": self.rows,
            "alive": self.alive,
            "exitCode": self._exit_code,
            "createdAt": self.created_at,
            "lastActiveAt": self.last_active,
            "status": "running" if self.alive else "exited",
            "hostedBy": "terminal_owner",
        }

    # ---------------------------------------------------------------- stream

    def read(self, cursor=0, wait=DEFAULT_WAIT):
        cursor = max(0, int(cursor or 0))
        with self._lock:
            start = self._total - len(self._buffer)
            if cursor < start:
                cursor = start
                reset = True
            else:
                reset = False
            if cursor >= self._total and self._alive and wait:
                self._lock.wait(wait)
                start = self._total - len(self._buffer)
                if cursor < start:
                    cursor = start
                    reset = True
            end = min(self._total, cursor + MAX_READ)
            chunk = bytes(self._buffer[cursor - start:end - start]) if end > cursor else b""
            self.last_active = time.time()
            return {
                "cursor": end,
                "data": base64.b64encode(chunk).decode("ascii"),
                "reset": reset,
                "alive": self._alive,
                "exitCode": self._exit_code,
                "cols": self.cols,
                "rows": self.rows,
                "shell": Path(self.shell).name,
                "cwd": self.cwd,
            }

    def write(self, data):
        if not isinstance(data, str) or not data:
            raise TerminalError("input must be a non-empty string", "bad_input", 400)
        raw = data.encode("utf-8")
        if len(raw) > MAX_INPUT:
            raise TerminalError("input is too large", "input_too_large", 413)
        with self._lock:
            if not self._alive:
                raise TerminalError("terminal has exited", "terminal_exited", 409)
            self.last_active = time.time()
        try:
            os.write(self._fd, raw)
        except OSError as exc:
            raise TerminalError("terminal is not writable: " + str(exc)[:120],
                                "terminal_write_failed", 409)

    def resize(self, cols, rows):
        self.cols, self.rows = _clamp_size(cols, rows)
        if not self.alive:
            raise TerminalError("terminal has exited", "terminal_exited", 409)
        try:
            self._set_winsize(self._fd, self.cols, self.rows)
        except OSError as exc:
            raise TerminalError("terminal resize failed: " + str(exc)[:120],
                                "resize_failed", 409)
        return {"cols": self.cols, "rows": self.rows}

    def _tree_pids(self, root_pid=None):
        """The shell and every descendant, including foreground jobs.

        An interactive shell puts a foreground job in its own process group, so
        ``killpg(shell_pid)`` alone leaves a long-running ``sleep``/server
        behind and keeps the PTY slave open. macOS ``ps sess`` reports 0 for
        these processes, so walk the parent/child tree instead.
        """
        root = self._pid if root_pid is None else root_pid
        if root <= 0:
            return []
        pids, stack, seen = [], [root], set()
        while stack and len(seen) < 4096:
            pid = stack.pop()
            if pid in seen:
                continue
            seen.add(pid)
            pids.append(pid)
            stack.extend(_child_pids(pid))
        return [pid for pid in pids if pid > 0 and pid != os.getpid()]

    def _capture_process_tree(self):
        captured = []
        seen = set()
        for pid in self._tree_pids():
            if pid <= 0 or pid == os.getpid() or pid in seen:
                continue
            seen.add(pid)
            captured.append((pid, _proc_start(pid)))
        return captured

    def snapshot(self):
        with self._lock:
            return {
                "buffer": base64.b64encode(bytes(self._buffer)).decode("ascii"),
                "total": int(self._total),
                "alive": bool(self._alive),
                "exitCode": self._exit_code,
                "cols": self.cols,
                "rows": self.rows,
                "shell": Path(self.shell).name,
                "cwd": self.cwd,
            }

    def terminate(self, grace=2.0):
        """Stop the shell and its descendants, returning verified evidence."""
        try:
            grace = max(0.0, min(float(grace), MAX_STOP_GRACE))
        except (TypeError, ValueError):
            grace = 2.0
        requested_at = _now_iso()
        captured = self._capture_process_tree()
        sequence = []
        forced = False
        already_gone = not self.alive and not any(
            _pid_identity_alive(pid, start) for pid, start in captured)
        if not already_gone:
            written = set()
            for pid, start in captured:
                if pid <= 0 or pid == os.getpid() or pid in written:
                    continue
                if not _pid_identity_alive(pid, start):
                    continue
                try:
                    os.kill(pid, signal.SIGTERM)
                    written.add(pid)
                except (ProcessLookupError, PermissionError, OSError):
                    pass
            if written:
                sequence.append("SIGTERM")
            deadline = time.monotonic() + grace
            while time.monotonic() < deadline:
                if not self.alive and not any(
                        _pid_identity_alive(pid, start)
                        for pid, start in captured):
                    break
                time.sleep(0.04)
            current = self._capture_process_tree()
            known = {(pid, start) for pid, start in captured}
            for pid, start in current:
                if (pid, start) not in known:
                    captured.append((pid, start))
            if self.alive or any(
                    _pid_identity_alive(pid, start)
                    for pid, start in captured):
                killed = False
                for pid, start in captured:
                    if pid <= 0 or pid == os.getpid():
                        continue
                    if not _pid_identity_alive(pid, start):
                        continue
                    try:
                        os.kill(pid, signal.SIGKILL)
                        killed = True
                    except (ProcessLookupError, PermissionError, OSError):
                        pass
                if killed:
                    sequence.append("SIGKILL")
                    forced = True
                kill_deadline = time.monotonic() + 3.0
                while time.monotonic() < kill_deadline:
                    if not self.alive and not any(
                            _pid_identity_alive(pid, start)
                            for pid, start in captured):
                        break
                    time.sleep(0.04)
        reader = self._reader
        if reader is not None and reader is not threading.current_thread():
            reader.join(timeout=1.0)
        remaining = [
            pid for pid, start in captured
            if _pid_identity_alive(pid, start)
        ]
        shell_alive = self.alive or _pid_identity_alive(
            self._pid, self._proc_start)
        reader_alive = bool(reader and reader.is_alive())
        confirmed = (not shell_alive) and (not remaining) and (not reader_alive)
        proof = {
            "requestedAt": requested_at,
            "endedAt": _now_iso(),
            "reason": "stop",
            "confirmed": bool(confirmed),
            "signaled": bool(sequence),
            "signalSequence": sequence,
            "pid": self._pid,
            "pgid": self._pid,
            "exitCode": self._exit_code,
            "forced": bool(forced),
            "pidAlive": bool(shell_alive),
            "groupAlive": bool(remaining),
            "alreadyGone": bool(already_gone),
            "descendantsChecked": True,
            "groupVerifiedGone": bool(not remaining),
        }
        return proof

    def stop(self):
        with self._lock:
            if not self._alive:
                return False
        for pid in self._tree_pids():
            if pid <= 0 or pid == os.getpid():
                continue
            try:
                os.kill(pid, signal.SIGTERM)
            except (ProcessLookupError, PermissionError, OSError):
                pass
        def _force():
            for _ in range(20):
                if not self._reader or not self._reader.is_alive():
                    return
                time.sleep(0.1)
            for pid in self._tree_pids():
                if pid <= 0 or pid == os.getpid():
                    continue
                try:
                    os.kill(pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError, OSError):
                    pass
        threading.Thread(target=_force, name="agent-office-terminal-stop",
                         daemon=True).start()
        return True

    def force_kill(self):
        for pid in self._tree_pids():
            if pid <= 0 or pid == os.getpid():
                continue
            try:
                os.kill(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError, OSError):
                pass


class TerminalManager:
    """Up to four live PTYs per code run, bounded and disposable.

    Sessions are keyed by terminal id; a run without an explicit id resolves to
    its newest live shell so older clients keep working.
    """

    def __init__(self):
        self._sessions = {}
        self._lock = threading.RLock()

    def available(self):
        return available()

    def _for_run_locked(self, run_id):
        run_id = str(run_id or "")
        return sorted(
            (session for session in self._sessions.values()
             if session.run_id == run_id),
            key=lambda session: session.created_at)

    def _resolve_locked(self, run_id, terminal_id=""):
        run_id = str(run_id or "").strip()
        if not run_id:
            raise TerminalError("run id is required", "bad_run", 400)
        terminal_id = str(terminal_id or "").strip()
        if terminal_id:
            session = self._sessions.get(terminal_id)
            if not session or session.run_id != run_id:
                raise TerminalError("terminal not found", "terminal_not_found", 404)
            return session
        alive = [s for s in self._for_run_locked(run_id) if s.alive]
        if not alive:
            raise TerminalError("terminal is not started", "terminal_not_started", 409)
        return alive[-1]

    def _drop_locked(self, session):
        self._sessions.pop(session.id, None)
        session.stop()

    def _prune_locked(self, run_id):
        sessions = self._for_run_locked(run_id)
        while len(sessions) >= MAX_PER_RUN:
            self._drop_locked(sessions.pop(0))
        if len(self._sessions) >= MAX_SESSIONS:
            oldest = sorted(self._sessions.values(), key=lambda s: s.last_active)
            while len(self._sessions) >= MAX_SESSIONS and oldest:
                self._drop_locked(oldest.pop(0))

    def start(self, run_id, cwd, cols=100, rows=30, terminal_id=""):
        run_id = str(run_id or "").strip()
        if not run_id:
            raise TerminalError("run id is required", "bad_run", 400)
        with self._lock:
            terminal_id = str(terminal_id or "").strip()
            if terminal_id:
                session = self._sessions.get(terminal_id)
                if session and session.run_id == run_id and session.alive:
                    session.resize(cols, rows)
                    return session
                if session:
                    self._sessions.pop(terminal_id, None)
            self._prune_locked(run_id)
            session_id = "term-" + os.urandom(6).hex()
            session = PtySession(session_id, run_id, cwd, default_shell(), cols, rows)
            self._sessions[session_id] = session
            return session

    def list(self, run_id):
        with self._lock:
            return [session.describe() for session in self._for_run_locked(run_id)]

    def get(self, run_id, terminal_id=""):
        with self._lock:
            return self._resolve_locked(run_id, terminal_id)

    def read(self, run_id, cursor=0, wait=DEFAULT_WAIT, terminal_id=""):
        return self.get(run_id, terminal_id).read(cursor, wait)

    def write(self, run_id, data, terminal_id=""):
        return self.get(run_id, terminal_id).write(data)

    def resize(self, run_id, cols, rows, terminal_id=""):
        return self.get(run_id, terminal_id).resize(cols, rows)

    def stop(self, run_id, terminal_id=""):
        with self._lock:
            terminal_id = str(terminal_id or "").strip()
            if terminal_id:
                session = self._sessions.get(terminal_id)
                if not session or session.run_id != str(run_id or ""):
                    return False
                self._sessions.pop(terminal_id, None)
                stopped = session.stop()
                return stopped
            sessions = self._for_run_locked(run_id)
            for session in sessions:
                self._sessions.pop(session.id, None)
        for session in sessions:
            session.stop()
        return bool(sessions)

    def stop_all(self):
        with self._lock:
            sessions = list(self._sessions.values())
            self._sessions.clear()
        for session in sessions:
            session.stop()
        deadline = time.time() + 1.2
        while time.time() < deadline and any(
                session._reader and session._reader.is_alive()
                for session in sessions):
            time.sleep(0.05)
        for session in sessions:
            session.force_kill()


class _PtyOwnerServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, session, token, metadata_path):
        self.session = session
        self.auth_token = token
        self.metadata_path = Path(metadata_path)
        self.stop_event = threading.Event()
        super().__init__(address, _PtyOwnerHandler)


class _PtyOwnerHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 30.0

    def log_message(self, fmt, *args):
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
        supplied = self.headers.get("Authorization", "")
        if not supplied.startswith("Bearer "):
            return False
        supplied = supplied[len("Bearer "):]
        try:
            return hmac.compare_digest(
                supplied.encode("utf-8"),
                str(self.server.auth_token).encode("utf-8"),
            )
        except (TypeError, UnicodeEncodeError):
            return False

    def _read_body(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            raise TerminalError("invalid Content-Length", "bad_request", 400)
        if length < 0 or length > MAX_BODY_BYTES:
            raise TerminalError("request body is too large", "payload_too_large", 413)
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        if len(raw) != length:
            raise TerminalError("incomplete request body", "bad_request", 400)
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise TerminalError("request body must be valid JSON", "invalid_json", 400)
        if not isinstance(payload, dict):
            raise TerminalError("request body must be an object", "bad_request", 400)
        return payload

    def _persist_final(self, proof):
        session = self.server.session
        descriptor = session.describe()
        snapshot = session.snapshot()
        owner_proc_start = None
        try:
            existing = json.loads(
                self.server.metadata_path.read_text(encoding="utf-8"))
            if isinstance(existing, dict):
                owner_proc_start = existing.get("ownerProcStart")
        except (OSError, ValueError):
            pass
        meta = {
            "id": session.id,
            "runId": session.run_id,
            "cwd": session.cwd,
            "shell": descriptor["shell"],
            "cols": descriptor["cols"],
            "rows": descriptor["rows"],
            "alive": False,
            "exitCode": descriptor["exitCode"],
            "createdAt": descriptor["createdAt"],
            "lastActiveAt": time.time(),
            "status": "stopped" if proof.get("confirmed") else "running",
            "hostedBy": "session_host",
            "ownerPid": os.getpid(),
            "ownerProcStart": owner_proc_start,
            "pid": session._pid,
            "stopProof": proof,
            "snapshot": snapshot if proof.get("confirmed") else None,
        }
        try:
            _atomic_write_json(self.server.metadata_path, meta)
        except OSError:
            pass

    def _handle(self, method):
        try:
            parsed = urlsplit(self.path)
            path = parsed.path
            if not self._authorized():
                self._send_json(401, {
                    "error": "unauthorized",
                    "code": "unauthorized",
                })
                return
            session = self.server.session
            if method == "GET" and path == "/status":
                descriptor = session.describe()
                self._send_json(200, descriptor)
                return
            if method == "POST" and path == "/read":
                body = self._read_body()
                cursor = body.get("cursor", 0)
                wait = body.get("wait", DEFAULT_WAIT)
                try:
                    cursor = max(0, int(cursor or 0))
                except (TypeError, ValueError):
                    raise TerminalError("cursor must be an integer",
                                        "bad_request", 400)
                try:
                    wait = max(0.0, min(float(wait or 0), MAX_WAIT))
                except (TypeError, ValueError):
                    wait = DEFAULT_WAIT
                result = session.read(cursor, wait)
                result.update({
                    "id": session.id,
                    "createdAt": session.created_at,
                    "status": "running" if result.get("alive") else "exited",
                    "hostedBy": "session_host",
                })
                self._send_json(200, result)
                return
            if method == "POST" and path == "/input":
                body = self._read_body()
                session.write(body.get("data"))
                self._send_json(200, {"ok": True})
                return
            if method == "POST" and path == "/resize":
                body = self._read_body()
                size = session.resize(body.get("cols"), body.get("rows"))
                self._send_json(200, {"ok": True, **size})
                return
            if method == "POST" and path == "/stop":
                body = self._read_body()
                grace = body.get("graceSeconds", 2.0)
                proof = session.terminate(grace)
                self._persist_final(proof)
                if not proof.get("confirmed"):
                    self._send_json(502, {
                        "error": "terminal stop could not be verified",
                        "code": "stop_unconfirmed",
                        "stopProof": proof,
                        "terminal": session.describe(),
                    })
                    return
                self._send_json(200, {
                    "ok": True,
                    "alive": False,
                    "stopped": True,
                    "stopProof": proof,
                    "terminal": session.describe(),
                })
                self.server.stop_event.set()
                threading.Thread(
                    target=self.server.shutdown,
                    name="agent-office-pty-owner-shutdown",
                    daemon=True,
                ).start()
                return
            self._send_json(404, {"error": "not found", "code": "not_found"})
        except TerminalError as exc:
            self._send_json(exc.status, {"error": str(exc), "code": exc.code})
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception:
            self._send_json(500, {
                "error": "terminal host error",
                "code": "terminal_host_error",
            })

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")


def _serve_pty_owner(spec_path):
    try:
        spec = json.loads(Path(spec_path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return 2
    try:
        os.unlink(str(spec_path))
    except OSError:
        pass
    session_id = str(spec.get("id") or "")
    run_id = str(spec.get("runId") or "")
    cwd = str(spec.get("cwd") or "")
    token = str(spec.get("token") or "")
    metadata_path = str(spec.get("metadataPath") or "")
    if (not session_id or not run_id or not token
            or not metadata_path or not cwd):
        return 2
    try:
        session = PtySession(
            session_id,
            run_id,
            cwd,
            str(spec.get("shell") or default_shell()),
            spec.get("cols"),
            spec.get("rows"),
        )
    except TerminalError:
        return 1

    server = None
    stopped = False
    try:
        server = _PtyOwnerServer(
            ("127.0.0.1", 0), session, token, metadata_path)
        port = int(server.server_address[1])
        descriptor = session.describe()
        meta = {
            **descriptor,
            "hostedBy": "session_host",
            "ownerPid": os.getpid(),
            "pid": session._pid,
            "port": port,
            "token": token,
            "lastActiveAt": time.time(),
        }
        _atomic_write_json(metadata_path, meta)

        def _interrupt(_signum, _frame):
            raise KeyboardInterrupt

        previous = {}
        for sig in (signal.SIGTERM, signal.SIGINT):
            try:
                previous[sig] = signal.signal(sig, _interrupt)
            except (ValueError, OSError):
                pass
        try:
            server.serve_forever(poll_interval=0.2)
        except KeyboardInterrupt:
            pass
        finally:
            for sig, handler in previous.items():
                try:
                    signal.signal(sig, handler)
                except (ValueError, OSError):
                    pass
        stopped = server.stop_event.is_set()
    finally:
        if server is not None:
            try:
                server.server_close()
            except Exception:
                pass
        if not stopped and session.alive:
            session.terminate(1.0)
    return 0


if __name__ == "__main__":  # pragma: no cover - manual probe
    if len(sys.argv) == 3 and sys.argv[1] == "_pty_host":
        sys.exit(_serve_pty_owner(sys.argv[2]))
    print("terminal available:", available())
    print("default shell:", default_shell())
