#!/usr/bin/env python3
"""Native coding loop tests with a fake OpenAI-compatible endpoint."""
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NATIVE = ROOT / "native_coder.py"


class FakeModel(BaseHTTPRequestHandler):
    turns = 0

    def log_message(self, fmt, *args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        messages = payload.get("messages") or []
        assistant_turns = sum(1 for row in messages if row.get("role") == "assistant")
        if assistant_turns == 0:
            action = {
                "action": "write_file", "path": "generated.py",
                "content": "def answer():\n    return 42\n",
            }
        else:
            action = {"action": "finish", "summary": "created generated.py"}
        body = json.dumps({
            "choices": [{"message": {"content": json.dumps(action)}}],
        }).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class NativeCoderTest(unittest.TestCase):
    def test_native_model_writes_file_in_worktree(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        repo = root / "repo"
        repo.mkdir()
        (repo / "README.md").write_text("base\n", "utf-8")
        server = ThreadingHTTPServer(("127.0.0.1", 0), FakeModel)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        providers = {
            "deepseek": {
                "apiKey": "test-key",
                "baseUrl": "http://127.0.0.1:%d/v1" % server.server_address[1],
                "model": "mock-coder",
            }
        }
        providers_path = root / "providers.json"
        providers_path.write_text(json.dumps(providers), "utf-8")
        env = dict(os.environ)
        env.update({
            "BRIDGE_STATE_DIR": str(root),
            "BRIDGE_PROVIDERS": str(providers_path),
            "AGENT_OFFICE_PROMPT": "create generated.py",
        })
        proc = subprocess.run(
            [sys.executable, str(NATIVE), "--provider", "deepseek", "--max-turns", "4"],
            cwd=str(repo), env=env, capture_output=True, text=True, timeout=30)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("finish: created generated.py", proc.stdout)
        self.assertEqual((repo / "generated.py").read_text("utf-8"),
                         "def answer():\n    return 42\n")

    def test_native_model_cannot_escape_worktree(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        repo = root / "repo"
        repo.mkdir()
        (repo / "README.md").write_text("base\n", "utf-8")
        server = ThreadingHTTPServer(("127.0.0.1", 0), EscapeModel)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        providers_path = root / "providers.json"
        providers_path.write_text(json.dumps({"deepseek": {
            "apiKey": "test-key",
            "baseUrl": "http://127.0.0.1:%d/v1" % server.server_address[1],
            "model": "mock-coder",
        }}), "utf-8")
        env = dict(os.environ)
        env.update({
            "BRIDGE_STATE_DIR": str(root),
            "BRIDGE_PROVIDERS": str(providers_path),
            "AGENT_OFFICE_PROMPT": "try to escape",
        })
        proc = subprocess.run(
            [sys.executable, str(NATIVE), "--provider", "deepseek", "--max-turns", "2"],
            cwd=str(repo), env=env, capture_output=True, text=True, timeout=30)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("must stay inside the worktree", proc.stdout)
        self.assertFalse((root / "escaped.py").exists())


class EscapeModel(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(length)
        body = json.dumps({"choices": [{"message": {"content": json.dumps({
            "action": "write_file", "path": "../escaped.py", "content": "bad\n"
        })}}]}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    unittest.main()
