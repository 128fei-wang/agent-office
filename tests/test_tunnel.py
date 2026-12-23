#!/usr/bin/env python3
"""Tests for the cloudflared quick tunnel manager (T200-1)."""
from __future__ import annotations

import io
import os
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import tunnel  # noqa: E402
from tunnel import (  # noqa: E402
    DEFAULT_URL_TIMEOUT,
    TUNNEL_HOST,
    TUNNEL_URL_RE,
    TunnelError,
    TunnelManager,
)

FAKE_URL = "https://fake-relay-123.trycloudflare.com"


def make_script(path, body):
    path.write_text("#!/bin/sh\n" + body + "\n", encoding="utf-8")
    os.chmod(str(path), 0o755)
    return path


def make_tgz(payload, member="cloudflared"):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as archive:
        info = tarfile.TarInfo(member)
        info.size = len(payload)
        info.mode = 0o755
        archive.addfile(info, io.BytesIO(payload))
    return buf.getvalue()


class FakeResponse:
    def __init__(self, data, status=200):
        self.data = data
        self.status = status
        self.closed = False

    def read(self):
        return self.data

    def close(self):
        self.closed = True


class FakeOpener:
    def __init__(self, data=b"", status=200, error=None):
        self.data = data
        self.status = status
        self.error = error
        self.calls = []
        self.responses = []

    def __call__(self, request, timeout=None):
        self.calls.append((request, timeout))
        if self.error is not None:
            raise self.error
        response = FakeResponse(self.data, self.status)
        self.responses.append(response)
        return response


class TunnelTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp_obj = tempfile.TemporaryDirectory(prefix="ao-tunnel-test-")
        self.root = Path(self.tmp_obj.name).resolve()
        self.state = self.root / "state"
        self.state.mkdir(mode=0o700)

    def tearDown(self):
        self.tmp_obj.cleanup()

    def isolated_env(self, **extra):
        env = {"PATH": ""}
        env.update(extra)
        return env

    def recording_popen(self, created):
        def _popen(*args, **kwargs):
            proc = subprocess.Popen(*args, **kwargs)
            created.append(proc)
            return proc
        return _popen

    def assert_tunnel_error(self, code, status, fn, *args, **kwargs):
        with self.assertRaises(TunnelError) as raised:
            fn(*args, **kwargs)
        self.assertEqual(raised.exception.code, code)
        self.assertEqual(raised.exception.status, status)
        return raised.exception


class TunnelErrorTest(unittest.TestCase):
    def test_defaults_and_attributes(self):
        exc = TunnelError("boom")
        self.assertIsInstance(exc, RuntimeError)
        self.assertEqual(str(exc), "boom")
        self.assertEqual(exc.message, "boom")
        self.assertEqual(exc.code, "tunnel_failed")
        self.assertEqual(exc.status, 503)

        custom = TunnelError("bad", "bad_port", 400)
        self.assertEqual(custom.message, "bad")
        self.assertEqual(custom.code, "bad_port")
        self.assertEqual(custom.status, 400)

    def test_module_constants(self):
        self.assertEqual(DEFAULT_URL_TIMEOUT, 25.0)
        self.assertEqual(
            TUNNEL_HOST,
            "https://github.com/cloudflare/cloudflared/releases/latest/download/")
        self.assertTrue(TUNNEL_URL_RE.search(
            "INF |  https://fake-relay-123.trycloudflare.com  |"))
        self.assertEqual(
            TUNNEL_URL_RE.search("x https://a-b-1.trycloudflare.com y").group(0),
            "https://a-b-1.trycloudflare.com")


class BinaryResolutionTest(TunnelTestBase):
    def test_sources_and_precedence(self):
        script = make_script(self.root / "fake-cloudflared", "exit 0")

        arg_mgr = TunnelManager(
            self.state, binary=str(script), env=self.isolated_env())
        info = arg_mgr.binary_info()
        self.assertEqual(info, {
            "available": True, "binary": str(script), "source": "arg"})

        env_mgr = TunnelManager(
            self.state, binary="",
            env=self.isolated_env(
                AGENT_OFFICE_CLOUDFLARED_BIN=str(script)))
        info = env_mgr.binary_info()
        self.assertEqual(info["source"], "env")
        self.assertTrue(info["available"])
        self.assertEqual(info["binary"], str(script))

        # arg wins over env.
        both = TunnelManager(
            self.state, binary=str(script),
            env=self.isolated_env(
                AGENT_OFFICE_CLOUDFLARED_BIN="/nonexistent/cloudflared"))
        self.assertEqual(both.binary_info()["source"], "arg")

        state_dir = self.root / "state-with-bin"
        state_bin = state_dir / "bin" / "cloudflared"
        state_bin.parent.mkdir(parents=True)
        make_script(state_bin, "exit 0")
        state_mgr = TunnelManager(state_dir, env=self.isolated_env())
        info = state_mgr.binary_info()
        self.assertEqual(info["source"], "state")
        self.assertEqual(info["binary"], str(state_bin))
        self.assertTrue(info["available"])

        path_dir = self.root / "path-bin"
        path_dir.mkdir()
        path_bin = make_script(path_dir / "cloudflared", "exit 0")
        path_mgr = TunnelManager(
            self.state, env=self.isolated_env(PATH=str(path_dir)))
        info = path_mgr.binary_info()
        self.assertEqual(info["source"], "path")
        self.assertEqual(info["binary"], str(path_bin))
        self.assertTrue(info["available"])

        # state beats PATH.
        state_mgr2 = TunnelManager(
            state_dir, env=self.isolated_env(PATH=str(path_dir)))
        self.assertEqual(state_mgr2.binary_info()["source"], "state")

    def test_missing_binary_no_download(self):
        mgr = TunnelManager(
            self.state, binary="",
            env=self.isolated_env(
                AGENT_OFFICE_CLOUDFLARED_BIN="",
                AGENT_OFFICE_TUNNEL_NO_DOWNLOAD="1"))
        info = mgr.binary_info()
        self.assertIs(info["available"], False)
        self.assertEqual(info["binary"], "")
        self.assertEqual(info["source"], "missing")
        exc = self.assert_tunnel_error(
            "tunnel_binary_unavailable", 503, mgr.start, 8790)
        self.assertTrue(exc.message.startswith("未安装 cloudflared"))
        self.assertFalse((self.state / "bin").exists())
        self.assertIs(mgr.status()["running"], False)

    def test_ensure_binary_with_no_download_raises(self):
        mgr = TunnelManager(
            self.state,
            env=self.isolated_env(AGENT_OFFICE_TUNNEL_NO_DOWNLOAD="1"))
        self.assert_tunnel_error(
            "tunnel_binary_unavailable", 503, mgr.ensure_binary)


class DownloadTest(TunnelTestBase):
    def test_asset_mapping(self):
        cases = {
            ("darwin", "arm64"): "cloudflared-darwin-arm64.tgz",
            ("darwin", "x86_64"): "cloudflared-darwin-amd64.tgz",
            ("linux", "x86_64"): "cloudflared-linux-amd64",
            ("linux", "aarch64"): "cloudflared-linux-arm64",
            ("win32", "AMD64"): "cloudflared-windows-amd64.exe",
        }
        for (plat, machine), expected in cases.items():
            self.assertEqual(
                tunnel.cloudflared_asset(plat, machine), expected)
        with self.assertRaises(TunnelError) as raised:
            tunnel.cloudflared_asset("sunos", "sparc")
        self.assertEqual(raised.exception.code, "tunnel_binary_unavailable")
        self.assertEqual(raised.exception.status, 503)

    def _payload_for(self, asset, payload):
        return make_tgz(payload) if asset.endswith(".tgz") else payload

    def test_auto_download_installs_executable(self):
        asset = tunnel.cloudflared_asset()
        payload = b"#!/bin/sh\necho fake-cloudflared\n"
        data = self._payload_for(asset, payload)
        opener = FakeOpener(data=data)
        mgr = TunnelManager(
            self.state,
            env=self.isolated_env(
                AGENT_OFFICE_CLOUDFLARED_BIN="",
                AGENT_OFFICE_TUNNEL_NO_DOWNLOAD="0"),
            opener=opener, download_timeout=7.5)
        path = mgr.ensure_binary()
        expected = self.state / "bin" / (
            "cloudflared.exe" if sys.platform.startswith("win")
            else "cloudflared")
        self.assertEqual(path, str(expected))
        self.assertEqual(Path(path), expected)
        self.assertTrue(expected.is_file())
        self.assertTrue(os.access(str(expected), os.X_OK))
        self.assertEqual(stat.S_IMODE(expected.stat().st_mode), 0o755)
        self.assertEqual(expected.read_bytes(), payload)
        self.assertTrue(str(expected).startswith(str(self.state)))

        self.assertEqual(len(opener.calls), 1)
        request, timeout = opener.calls[0]
        self.assertEqual(request.full_url, TUNNEL_HOST + asset)
        self.assertEqual(request.get_header("User-agent"), "agent-office")
        self.assertEqual(timeout, 7.5)
        self.assertTrue(opener.responses[0].closed)

        info = mgr.binary_info()
        self.assertEqual(info["source"], "state")
        self.assertEqual(info["binary"], str(expected))
        self.assertIs(info["available"], True)
        # Existing binary is reused without a second download.
        self.assertEqual(mgr.ensure_binary(), str(expected))
        self.assertEqual(len(opener.calls), 1)

    def test_patchable_urlopen(self):
        asset = tunnel.cloudflared_asset()
        payload = b"fake-binary"
        data = self._payload_for(asset, payload)
        opener = FakeOpener(data=data)
        mgr = TunnelManager(
            self.state,
            env=self.isolated_env(
                AGENT_OFFICE_TUNNEL_NO_DOWNLOAD="0"))
        with mock.patch.object(tunnel, "urlopen", opener):
            path = mgr.ensure_binary()
        self.assertEqual(Path(path).read_bytes(), payload)
        self.assertEqual(len(opener.calls), 1)

    def test_patchable_urllib_urlopen(self):
        asset = tunnel.cloudflared_asset()
        payload = b"fake-binary-2"
        data = self._payload_for(asset, payload)
        opener = FakeOpener(data=data)
        mgr = TunnelManager(
            self.state,
            env=self.isolated_env(
                AGENT_OFFICE_TUNNEL_NO_DOWNLOAD="0"))
        with mock.patch.object(tunnel.urllib.request, "urlopen", opener):
            path = mgr.ensure_binary()
        self.assertEqual(Path(path).read_bytes(), payload)

    def test_download_network_failure(self):
        opener = FakeOpener(error=OSError("network unreachable"))
        mgr = TunnelManager(
            self.state,
            env=self.isolated_env(
                AGENT_OFFICE_TUNNEL_NO_DOWNLOAD="0"),
            opener=opener)
        exc = self.assert_tunnel_error(
            "tunnel_binary_unavailable", 503, mgr.ensure_binary)
        self.assertTrue(exc.message.startswith("下载 cloudflared 失败："))
        self.assertFalse((self.state / "bin" / "cloudflared").exists())

    def test_download_http_error(self):
        opener = FakeOpener(data=b"oops", status=500)
        mgr = TunnelManager(
            self.state,
            env=self.isolated_env(
                AGENT_OFFICE_TUNNEL_NO_DOWNLOAD="0"),
            opener=opener)
        exc = self.assert_tunnel_error(
            "tunnel_binary_unavailable", 503, mgr.ensure_binary)
        self.assertIn("HTTP 500", exc.message)

    def test_download_corrupt_archive(self):
        opener = FakeOpener(data=b"not a tar.gz")
        mgr = TunnelManager(
            self.state,
            env=self.isolated_env(
                AGENT_OFFICE_TUNNEL_NO_DOWNLOAD="0"),
            opener=opener)
        with mock.patch.object(
                tunnel, "cloudflared_asset",
                return_value="cloudflared-darwin-arm64.tgz"):
            exc = self.assert_tunnel_error(
                "tunnel_binary_unavailable", 503, mgr.ensure_binary)
        self.assertTrue(exc.message.startswith("下载 cloudflared 失败："))


class StartStopTest(TunnelTestBase):
    def test_start_status_and_stop(self):
        script = make_script(
            self.root / "cloudflared-ok",
            'echo "INF |  %s  |" >&2\nsleep 30' % FAKE_URL)
        created = []
        mgr = TunnelManager(
            self.state, binary=str(script), url_timeout=5,
            popen=self.recording_popen(created))
        try:
            status = mgr.start(8790)
            self.assertIs(status["running"], True)
            self.assertEqual(status["url"], FAKE_URL)
            self.assertEqual(status["port"], 8790)
            self.assertGreater(status["pid"], 0)
            self.assertEqual(status["binary"], str(script))
            self.assertIs(status["available"], True)
            self.assertTrue(status["startedAt"])
            self.assertEqual(
                set(status),
                {"running", "url", "port", "pid", "startedAt",
                 "binary", "available"})
            self.assertEqual(len(created), 1)

            stopped = mgr.stop()
            self.assertIs(stopped["running"], False)
            self.assertEqual(stopped["url"], "")
            self.assertEqual(stopped["pid"], 0)
            status = mgr.status()
            self.assertIs(status["running"], False)
            self.assertEqual(status["url"], "")
            self.assertEqual(created[0].poll() is not None, True)
        finally:
            mgr.stop()

    def test_reader_marks_stopped_when_process_exits(self):
        script = make_script(
            self.root / "cloudflared-short",
            'echo "INF |  %s  |" >&2\nsleep 0.5' % FAKE_URL)
        mgr = TunnelManager(self.state, binary=str(script), url_timeout=5)
        try:
            status = mgr.start(8790)
            self.assertIs(status["running"], True)
            deadline = time.monotonic() + 4.0
            while time.monotonic() < deadline:
                if not mgr.status()["running"]:
                    break
                time.sleep(0.05)
            stopped = mgr.status()
            self.assertIs(stopped["running"], False)
            self.assertEqual(stopped["url"], "")
            self.assertEqual(stopped["pid"], 0)
        finally:
            mgr.stop()

    def test_start_timeout_terminates_process(self):
        script = make_script(self.root / "cloudflared-silent", "sleep 5")
        created = []
        mgr = TunnelManager(
            self.state, binary=str(script), url_timeout=0.4,
            popen=self.recording_popen(created))
        began = time.monotonic()
        exc = self.assert_tunnel_error(
            "tunnel_timeout", 503, mgr.start, 8790)
        elapsed = time.monotonic() - began
        self.assertLess(elapsed, 4.0)
        self.assertTrue(exc.message.startswith("公网隧道启动超时/失败："))
        self.assertEqual(len(created), 1)
        self.assertIsNotNone(created[0].poll())
        status = mgr.status()
        self.assertIs(status["running"], False)
        self.assertEqual(status["url"], "")
        self.assertEqual(status["pid"], 0)

    def test_early_exit_raises_timeout(self):
        script = make_script(
            self.root / "cloudflared-exit",
            'echo "ERROR tunnel failed to start" >&2\nexit 1')
        mgr = TunnelManager(
            self.state, binary=str(script), url_timeout=5)
        exc = self.assert_tunnel_error(
            "tunnel_timeout", 503, mgr.start, 8790)
        self.assertTrue(exc.message.startswith("公网隧道启动超时/失败："))
        self.assertIn("ERROR tunnel failed to start", exc.message)
        self.assertLessEqual(
            len(exc.message.replace("公网隧道启动超时/失败：", "")), 200)
        status = mgr.status()
        self.assertIs(status["running"], False)
        self.assertEqual(status["url"], "")
        self.assertEqual(status["pid"], 0)

    def test_port_validation(self):
        script = make_script(
            self.root / "cloudflared-any",
            'echo "INF |  %s  |" >&2\nexec sleep 30' % FAKE_URL)
        created = []
        mgr = TunnelManager(
            self.state, binary=str(script), url_timeout=5,
            popen=self.recording_popen(created))
        try:
            for bad in (0, 70000, -1, "abc", None, True, 1.5):
                exc = self.assert_tunnel_error(
                    "bad_port", 400, mgr.start, bad)
                self.assertEqual(exc.message, "无效端口")
            self.assertEqual(created, [])
            self.assertIs(mgr.status()["running"], False)
        finally:
            mgr.stop()

    def test_start_and_stop_are_idempotent(self):
        script = make_script(
            self.root / "cloudflared-idem",
            'echo "INF |  %s  |" >&2\nexec sleep 30' % FAKE_URL)
        created = []
        mgr = TunnelManager(
            self.state, binary=str(script), url_timeout=5,
            popen=self.recording_popen(created))
        try:
            first = mgr.start(8790)
            second = mgr.start(8790)
            self.assertEqual(first["url"], second["url"])
            self.assertEqual(first["pid"], second["pid"])
            self.assertEqual(len(created), 1)
            mgr.stop()
            mgr.stop()
            self.assertIs(mgr.status()["running"], False)
            self.assertEqual(len(created), 1)
            # Can start again after stop.
            third = mgr.start(8791)
            self.assertIs(third["running"], True)
            self.assertEqual(third["port"], 8791)
            self.assertEqual(len(created), 2)
        finally:
            mgr.stop()

    def test_env_url_timeout_and_now_injection(self):
        script = make_script(
            self.root / "cloudflared-now",
            'echo "INF |  %s  |" >&2\nexec sleep 30' % FAKE_URL)
        fixed = datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
        mgr = TunnelManager(
            self.state, binary=str(script),
            env={"PATH": "", "AGENT_OFFICE_TUNNEL_URL_TIMEOUT": "5"},
            now=lambda: fixed)
        try:
            status = mgr.start(8790)
            self.assertEqual(status["startedAt"], "2026-01-02T03:04:05Z")
        finally:
            mgr.stop()

        silent = make_script(
            self.root / "cloudflared-slow", "exec sleep 5")
        mgr2 = TunnelManager(
            self.state, binary=str(silent),
            env={"PATH": "", "AGENT_OFFICE_TUNNEL_URL_TIMEOUT": "0.3"})
        began = time.monotonic()
        self.assert_tunnel_error("tunnel_timeout", 503, mgr2.start, 8790)
        self.assertLess(time.monotonic() - began, 3.0)

    def test_now_accepts_timestamp_or_iso_string(self):
        script = make_script(
            self.root / "cloudflared-ts",
            'echo "INF |  %s  |" >&2\nexec sleep 30' % FAKE_URL)
        mgr = TunnelManager(
            self.state, binary=str(script), now=lambda: 1766400000.0)
        try:
            status = mgr.start(8790)
            self.assertEqual(status["startedAt"], "2025-12-22T10:40:00Z")
        finally:
            mgr.stop()

        mgr2 = TunnelManager(
            self.state, binary=str(script), now=lambda: "2026-05-06T01:02:03Z")
        try:
            status = mgr2.start(8790)
            self.assertEqual(status["startedAt"], "2026-05-06T01:02:03Z")
        finally:
            mgr2.stop()


if __name__ == "__main__":
    unittest.main()
