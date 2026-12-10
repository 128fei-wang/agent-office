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
import errno
import fcntl
import os
import pty
import signal
import struct
import subprocess
import termios
import threading
import time
from pathlib import Path

MAX_BUFFER = 400_000
MAX_READ = 65_536
MAX_INPUT = 65_536
MAX_SESSIONS = 12
MAX_PER_RUN = 4
DEFAULT_WAIT = 10.0
SHELLS = ("/bin/zsh", "/bin/bash", "/bin/sh", "/usr/bin/zsh", "/usr/bin/bash")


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
        try:
            self._set_winsize(self._fd, self.cols, self.rows)
        except OSError as exc:
            raise TerminalError("terminal resize failed: " + str(exc)[:120],
                                "resize_failed", 409)
        return {"cols": self.cols, "rows": self.rows}

    def _tree_pids(self):
        """The shell and every descendant, including foreground jobs.

        An interactive shell puts a foreground job in its own process group, so
        ``killpg(shell_pid)`` alone leaves a long-running ``sleep``/server
        behind and keeps the PTY slave open. macOS ``ps sess`` reports 0 for
        these processes, so walk the parent/child tree instead.
        """
        if self._pid <= 0:
            return []
        try:
            out = subprocess.run(
                ["ps", "-axo", "pid=,ppid="], capture_output=True,
                text=True, timeout=2)
            children = {}
            for line in (out.stdout or "").splitlines():
                parts = line.split()
                if len(parts) < 2:
                    continue
                try:
                    pid, ppid = int(parts[0]), int(parts[1])
                except ValueError:
                    continue
                children.setdefault(ppid, []).append(pid)
            pids, stack, seen = [], [self._pid], set()
            while stack:
                pid = stack.pop()
                if pid in seen:
                    continue
                seen.add(pid)
                pids.append(pid)
                stack.extend(children.get(pid, []))
            return [pid for pid in pids if pid > 0 and pid != os.getpid()]
        except (OSError, subprocess.SubprocessError):
            return [self._pid] if self._pid > 0 else []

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


if __name__ == "__main__":  # pragma: no cover - manual probe
    print("terminal available:", available())
    print("default shell:", default_shell())
