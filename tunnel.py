#!/usr/bin/env python3
"""Cloudflare quick tunnel lifecycle manager (T200-1).

Spawns ``cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<port>``,
watches its merged output for the public ``https://*.trycloudflare.com`` URL
and, when cloudflared is not installed, downloads the latest release binary
into ``<state_dir>/bin/``.  Pure standard library; no bridge/frontend imports.
"""
from __future__ import annotations

import io
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.request
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

TUNNEL_URL_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")
DEFAULT_URL_TIMEOUT = 25.0
DEFAULT_DOWNLOAD_TIMEOUT = 60.0
TUNNEL_HOST = "https://github.com/cloudflare/cloudflared/releases/latest/download/"
USER_AGENT = "agent-office"
STOP_TIMEOUT = 3.0
TAIL_LIMIT = 200

CLOUDFLARED_ASSETS = {
    ("darwin", "arm64"): "cloudflared-darwin-arm64.tgz",
    ("darwin", "x64"): "cloudflared-darwin-amd64.tgz",
    ("linux", "x64"): "cloudflared-linux-amd64",
    ("linux", "arm64"): "cloudflared-linux-arm64",
    ("win32", "x64"): "cloudflared-windows-amd64.exe",
}


class TunnelError(RuntimeError):
    """Domain error carrying an HTTP status and stable machine code."""

    def __init__(self, message, code="tunnel_failed", status=503):
        super().__init__(str(message))
        self.message = str(message)
        self.code = str(code or "tunnel_failed")
        self.status = int(status)


def urlopen(request, timeout=None):
    """Patchable wrapper around ``urllib.request.urlopen``."""
    return urllib.request.urlopen(request, timeout=timeout)


# --------------------------------------------------------------- helpers
def _platform_key(value=None):
    text = str(value if value is not None else sys.platform).lower()
    if text.startswith("darwin"):
        return "darwin"
    if text.startswith("linux"):
        return "linux"
    if text.startswith(("win", "cygwin")):
        return "win32"
    return text


def _machine_key(value=None):
    text = str(value if value is not None else platform.machine()).lower()
    if text in ("arm64", "aarch64", "armv8", "armv8l", "arm64e"):
        return "arm64"
    if text in ("x86_64", "amd64", "x64", "x86-64"):
        return "x64"
    return text


def cloudflared_asset(platform_name=None, machine=None):
    key = _platform_key(platform_name)
    arch = _machine_key(machine)
    asset = CLOUDFLARED_ASSETS.get((key, arch))
    if not asset:
        raise TunnelError(
            "下载 cloudflared 失败：不支持的平台 %s/%s" % (key, arch),
            "tunnel_binary_unavailable", 503)
    return asset


def _is_executable_file(path):
    if not path:
        return False
    try:
        return os.path.isfile(path) and os.access(path, os.X_OK)
    except OSError:
        return False


def _format_time(value):
    if value is None:
        value = time.time()
    if isinstance(value, str):
        return value
    if isinstance(value, datetime):
        moment = value
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=timezone.utc)
        return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            return time.strftime(
                "%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(value)))
        except (OverflowError, OSError, ValueError):
            pass
    return str(value)


def _validate_port(port):
    if isinstance(port, bool):
        raise TunnelError("无效端口", "bad_port", 400)
    try:
        value = int(port)
    except (TypeError, ValueError):
        raise TunnelError("无效端口", "bad_port", 400)
    if isinstance(port, float) and not port.is_integer():
        raise TunnelError("无效端口", "bad_port", 400)
    if value < 1 or value > 65535:
        raise TunnelError("无效端口", "bad_port", 400)
    return value


def _parse_timeout(value, default):
    if value is None:
        return float(default)
    try:
        result = float(value)
    except (TypeError, ValueError):
        return float(default)
    if result < 0:
        return float(default)
    return result


class TunnelManager:
    """Owns at most one cloudflared quick-tunnel subprocess."""

    def __init__(self, state_dir, *, binary=None, env=None, popen=None,
                 now=None, url_timeout=None, download_timeout=60.0,
                 opener=None, urlopen=None):
        self._state_dir = Path(state_dir)
        self._binary_arg = "" if binary is None else str(binary)
        self._env_explicit = env is not None
        self._env = os.environ if env is None else env
        self._popen = popen
        self._now = time.time if now is None else now
        self._opener = opener if opener is not None else urlopen
        if url_timeout is None:
            url_timeout = self._env.get("AGENT_OFFICE_TUNNEL_URL_TIMEOUT")
        self._url_timeout = _parse_timeout(url_timeout, DEFAULT_URL_TIMEOUT)
        self._download_timeout = _parse_timeout(
            download_timeout, DEFAULT_DOWNLOAD_TIMEOUT)
        self._lock = threading.RLock()
        self._start_lock = threading.RLock()
        self._download_lock = threading.Lock()
        self._proc = None
        self._reader_thread = None
        self._token = None
        self._running = False
        self._url = ""
        self._port = 0
        self._pid = 0
        self._started_at = ""
        self._pending_url = ""
        self._url_event = threading.Event()
        self._tail = deque(maxlen=12)

    # ------------------------------------------------------- binary lookup
    def _state_binary(self):
        name = "cloudflared.exe" if _platform_key() == "win32" else "cloudflared"
        return self._state_dir / "bin" / name

    def _which(self, name):
        if not name:
            return ""
        if os.sep in name or (os.altsep and os.altsep in name):
            return ""
        if self._env_explicit:
            raw_path = self._env.get("PATH") or ""
            if not str(raw_path).strip():
                return ""
            return shutil.which(name, path=str(raw_path)) or ""
        return shutil.which(name) or ""

    def _resolve_binary(self):
        candidate = ""
        source = ""
        if self._binary_arg.strip():
            candidate = self._binary_arg.strip()
            source = "arg"
        if not candidate:
            raw = self._env.get("AGENT_OFFICE_CLOUDFLARED_BIN")
            text = "" if raw is None else str(raw).strip()
            if text:
                candidate = text
                source = "env"
        if candidate:
            expanded = os.path.expanduser(candidate)
            if _is_executable_file(expanded):
                return expanded, source
            found = self._which(expanded)
            if found and _is_executable_file(found):
                return found, source
        state_binary = str(self._state_binary())
        if _is_executable_file(state_binary):
            return state_binary, "state"
        found = self._which("cloudflared")
        if found and _is_executable_file(found):
            return found, "path"
        return "", "missing"

    def binary_info(self):
        with self._lock:
            path, source = self._resolve_binary()
            return {
                "available": bool(path),
                "binary": path,
                "source": source,
            }

    def _no_download(self):
        return str(
            self._env.get("AGENT_OFFICE_TUNNEL_NO_DOWNLOAD") or ""
        ).strip() == "1"

    def ensure_binary(self):
        with self._lock:
            path, _source = self._resolve_binary()
            if path:
                return path
            if self._no_download():
                raise TunnelError(
                    "未安装 cloudflared，请安装 cloudflared 或设置 "
                    "AGENT_OFFICE_CLOUDFLARED_BIN",
                    "tunnel_binary_unavailable", 503)
        with self._download_lock:
            with self._lock:
                path, _source = self._resolve_binary()
                if path:
                    return path
                if self._no_download():
                    raise TunnelError(
                        "未安装 cloudflared，请安装 cloudflared 或设置 "
                        "AGENT_OFFICE_CLOUDFLARED_BIN",
                        "tunnel_binary_unavailable", 503)
            return self._download_and_install()

    # ------------------------------------------------------------ download
    def _download_and_install(self):
        asset = cloudflared_asset()
        url = TUNNEL_HOST + asset
        try:
            data = self._download_asset(url)
            payload = self._extract_binary(asset, data)
            if not payload:
                raise ValueError("cloudflared 可执行文件为空")
            return self._install_binary(payload)
        except TunnelError:
            raise
        except Exception as exc:
            raise TunnelError(
                "下载 cloudflared 失败：%s" % exc,
                "tunnel_binary_unavailable", 503)

    def _download_asset(self, url):
        request = urllib.request.Request(
            url, headers={"User-Agent": USER_AGENT})
        timeout = self._download_timeout
        opener = self._opener if self._opener is not None else urlopen
        try:
            try:
                response = opener(request, timeout=timeout)
            except TypeError:
                response = opener(request)
        except TunnelError:
            raise
        except Exception as exc:
            raise TunnelError(
                "下载 cloudflared 失败：%s" % exc,
                "tunnel_binary_unavailable", 503)
        try:
            if isinstance(response, (bytes, bytearray)):
                return bytes(response)
            status = getattr(response, "status", None)
            if status is None:
                status = getattr(response, "code", None)
            if isinstance(status, int) and status != 200:
                raise TunnelError(
                    "下载 cloudflared 失败：HTTP %s" % status,
                    "tunnel_binary_unavailable", 503)
            read = getattr(response, "read", None)
            if not callable(read):
                raise TunnelError(
                    "下载 cloudflared 失败：响应不可读",
                    "tunnel_binary_unavailable", 503)
            return bytes(read() or b"")
        except TunnelError:
            raise
        except Exception as exc:
            raise TunnelError(
                "下载 cloudflared 失败：%s" % exc,
                "tunnel_binary_unavailable", 503)
        finally:
            close = getattr(response, "close", None)
            if callable(close):
                try:
                    close()
                except Exception:
                    pass

    def _extract_binary(self, asset, data):
        if not asset.endswith(".tgz"):
            return data
        try:
            with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
                member = None
                for item in archive.getmembers():
                    if (item.isfile()
                            and os.path.basename(item.name.rstrip("/")) == "cloudflared"):
                        member = item
                        break
                if member is None:
                    raise ValueError("归档中未找到 cloudflared")
                handle = archive.extractfile(member)
                if handle is None:
                    raise ValueError("无法读取归档中的 cloudflared")
                return handle.read()
        except TunnelError:
            raise
        except Exception as exc:
            raise TunnelError(
                "下载 cloudflared 失败：解压归档失败：%s" % exc,
                "tunnel_binary_unavailable", 503)

    def _install_binary(self, payload):
        dest = self._state_binary()
        parent = dest.parent
        tmp = ""
        try:
            parent.mkdir(parents=True, exist_ok=True)
            try:
                os.chmod(str(parent), 0o700)
            except OSError:
                pass
            fd, tmp = tempfile.mkstemp(
                prefix=".cloudflared.", dir=str(parent))
            with os.fdopen(fd, "wb") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(tmp, 0o755)
            os.replace(tmp, str(dest))
            os.chmod(str(dest), 0o755)
            tmp = ""
            return str(dest)
        except TunnelError:
            raise
        except Exception as exc:
            raise TunnelError(
                "下载 cloudflared 失败：写入失败：%s" % exc,
                "tunnel_binary_unavailable", 503)
        finally:
            if tmp:
                try:
                    os.remove(tmp)
                except OSError:
                    pass

    # --------------------------------------------------------- subprocess
    def _clear_state_locked(self):
        self._running = False
        self._url = ""
        self._port = 0
        self._pid = 0
        self._started_at = ""

    def _alive_locked(self, proc):
        if proc is None:
            return False
        poll = getattr(proc, "poll", None)
        if not callable(poll):
            return True
        try:
            return poll() is None
        except Exception:
            return False

    def _wait_exit(self, proc, timeout):
        wait = getattr(proc, "wait", None)
        if not callable(wait):
            return True
        try:
            wait(timeout=timeout)
            return True
        except subprocess.TimeoutExpired:
            return False
        except TypeError:
            try:
                wait()
                return True
            except Exception:
                return False
        except Exception:
            return True

    def _reap(self, proc):
        if proc is None:
            return
        self._wait_exit(proc, STOP_TIMEOUT)

    def _close_stream(self, proc):
        stream = getattr(proc, "stdout", None) if proc is not None else None
        close = getattr(stream, "close", None)
        if callable(close):
            try:
                close()
            except Exception:
                pass

    def _terminate_process(self, proc):
        if proc is None:
            return
        poll = getattr(proc, "poll", None)
        if callable(poll):
            try:
                if poll() is not None:
                    self._reap(proc)
                    return
            except Exception:
                pass
        terminate = getattr(proc, "terminate", None)
        if callable(terminate):
            try:
                terminate()
            except Exception:
                pass
        if not self._wait_exit(proc, STOP_TIMEOUT):
            kill = getattr(proc, "kill", None)
            if callable(kill):
                try:
                    kill()
                except Exception:
                    pass
            self._wait_exit(proc, STOP_TIMEOUT)

    def _refresh_locked(self):
        if not self._running:
            return
        proc = self._proc
        if proc is not None and self._alive_locked(proc):
            return
        if proc is not None:
            self._reap(proc)
        self._token = None
        self._proc = None
        self._reader_thread = None
        self._pending_url = ""
        self._clear_state_locked()

    def _tail_text_locked(self):
        lines = [line.strip() for line in self._tail if line.strip()]
        if not lines:
            return ""
        text = " | ".join(lines[-5:])
        if len(text) > TAIL_LIMIT:
            text = text[-TAIL_LIMIT:]
        return text

    def _spawn_reader(self, proc, token):
        thread = threading.Thread(
            target=self._read_output, args=(proc, token),
            name="ao-cloudflared-reader", daemon=True)
        thread.start()
        return thread

    def _read_output(self, proc, token):
        stream = getattr(proc, "stdout", None)
        try:
            if stream is not None:
                for raw in stream:
                    if isinstance(raw, str):
                        text = raw
                    elif isinstance(raw, (bytes, bytearray)):
                        text = raw.decode("utf-8", "replace")
                    else:
                        text = str(raw)
                    with self._lock:
                        if self._token is not token:
                            break
                        line = text.strip()
                        if line:
                            self._tail.append(line)
                        if not self._pending_url:
                            match = TUNNEL_URL_RE.search(text)
                            if match:
                                self._pending_url = match.group(0)
                                self._url_event.set()
        except Exception:
            pass
        finally:
            with self._lock:
                if self._token is token and not self._pending_url:
                    self._url_event.set()
            wait = getattr(proc, "wait", None)
            if callable(wait):
                try:
                    wait()
                except TypeError:
                    try:
                        wait()
                    except Exception:
                        pass
                except Exception:
                    pass
            close = getattr(stream, "close", None)
            if callable(close):
                try:
                    close()
                except Exception:
                    pass
            with self._lock:
                if (self._token is token and self._proc is proc
                        and not self._alive_locked(proc)):
                    self._token = None
                    self._proc = None
                    self._reader_thread = None
                    self._pending_url = ""
                    self._clear_state_locked()

    def _wait_for_url(self, token, event):
        deadline = time.monotonic() + self._url_timeout
        while True:
            with self._lock:
                if self._token is not token:
                    return ""
                if self._pending_url:
                    return self._pending_url
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return ""
            if event.wait(timeout=min(remaining, 0.1)):
                with self._lock:
                    if self._pending_url:
                        return self._pending_url
                    if self._token is not token:
                        return ""
                # Event fired without a URL: output stream closed / exited.
                return ""

    def start(self, port):
        port = _validate_port(port)
        with self._start_lock:
            with self._lock:
                self._refresh_locked()
                if self._running and self._proc is not None:
                    return self.status()
            binary = self.ensure_binary()
            command = [
                binary, "tunnel", "--no-autoupdate", "--url",
                "http://127.0.0.1:%d" % port,
            ]
            popen_fn = self._popen or subprocess.Popen
            try:
                proc = popen_fn(
                    command, stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT, text=True, bufsize=1)
            except Exception as exc:
                raise TunnelError(
                    "公网隧道启动失败：%s" % exc, "tunnel_failed", 503)
            token = object()
            event = threading.Event()
            with self._lock:
                self._proc = proc
                self._token = token
                self._pending_url = ""
                self._tail.clear()
                self._url_event = event
                self._clear_state_locked()
                self._reader_thread = self._spawn_reader(proc, token)
            url = self._wait_for_url(token, event)
            with self._lock:
                if (url and self._token is token
                        and self._proc is proc
                        and self._alive_locked(proc)):
                    self._running = True
                    self._url = url
                    self._port = port
                    try:
                        self._pid = int(getattr(proc, "pid", 0) or 0)
                    except (TypeError, ValueError):
                        self._pid = 0
                    value = self._now() if callable(self._now) else self._now
                    self._started_at = _format_time(value)
                    started = True
                else:
                    started = False
                tail = self._tail_text_locked()
            if started:
                return self.status()
            self._terminate_process(proc)
            reader = self._reader_thread
            if reader is not None and reader is not threading.current_thread():
                reader.join(timeout=0.5)
            if reader is None or not reader.is_alive():
                self._close_stream(proc)
            with self._lock:
                if self._token is token or self._proc is proc:
                    self._token = None
                    self._proc = None
                    self._reader_thread = None
                self._pending_url = ""
                self._clear_state_locked()
            detail = tail or "未获取到公网地址"
            prefix = "公网隧道启动超时/失败："
            room = 200 - len(prefix)
            if len(detail) > room:
                detail = detail[-room:]
            raise TunnelError(prefix + detail, "tunnel_timeout", 503)

    def stop(self):
        with self._start_lock:
            with self._lock:
                proc = self._proc
                reader = self._reader_thread
                self._token = None
                self._proc = None
                self._reader_thread = None
                self._pending_url = ""
                self._url_event = threading.Event()
                self._tail.clear()
                self._clear_state_locked()
            self._terminate_process(proc)
            if reader is not None and reader is not threading.current_thread():
                reader.join(timeout=0.5)
            if reader is None or not reader.is_alive():
                self._close_stream(proc)
            with self._lock:
                if self._proc is None:
                    self._clear_state_locked()
            return self.status()

    def status(self):
        with self._lock:
            self._refresh_locked()
            path, _source = self._resolve_binary()
            running = bool(self._running)
            return {
                "running": running,
                "url": self._url if running else "",
                "port": int(self._port) if running else 0,
                "pid": int(self._pid) if running else 0,
                "startedAt": self._started_at if running else "",
                "binary": path,
                "available": bool(path),
            }
