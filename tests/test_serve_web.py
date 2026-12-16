"""Tests for serve.py's isolated React workspace route and legacy routes."""
import http.client
import os
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import serve  # noqa: E402


class QuietHandler(serve.Handler):
    def log_message(self, fmt, *args):
        pass


class ServeWebTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="ao-serve-web-test-")
        self.root = Path(self.temp.name)
        self.dist = self.root / "web" / "dist"
        (self.dist / "assets").mkdir(parents=True)
        (self.root / "web" / "src").mkdir(parents=True)
        (self.root / "web" / "node_modules" / "pkg").mkdir(parents=True)
        (self.root / "tests").mkdir()
        (self.root / "scripts").mkdir()
        (self.root / "docs").mkdir()
        self.state_dir = self.root / "state"
        self.state_dir.mkdir(mode=0o700)
        self.token = "test-session-token-0123456789abcdef"
        self.token_file = self.state_dir / "browser-session.token"
        self.token_file.write_text(self.token + "\n", encoding="utf-8")

        self.dist_index = (
            "<!doctype html><html><head><title>Workspace Build</title></head>"
            "<body><main>workspace-root</main></body></html>"
        )
        (self.dist / "index.html").write_text(self.dist_index, encoding="utf-8")
        (self.dist / "assets" / "app.js").write_text(
            "console.log('workspace');\n", encoding="utf-8"
        )
        (self.dist / "assets" / "app.css").write_text(
            "body { color: inherit; }\n", encoding="utf-8"
        )
        (self.dist / "assets" / "mark.svg").write_text(
            "<svg xmlns='http://www.w3.org/2000/svg'></svg>\n", encoding="utf-8"
        )
        (self.dist / "assets" / "icon.png").write_bytes(b"\x89PNG\r\n\x1a\n")
        (self.dist / "assets" / "favicon.ico").write_bytes(b"\x00\x00\x01\x00")
        (self.dist / "assets" / "data.json").write_text('{"ok":true}\n', encoding="utf-8")
        (self.dist / "assets" / "font.woff2").write_bytes(b"wOF2-test")
        (self.dist / "favicon.ico").write_bytes(b"\x00\x00\x01\x00")

        (self.root / "VERSION").write_text("9.9.9-web-test\n", encoding="utf-8")
        (self.root / "index.html").write_text(
            "<!doctype html><html><head><title>Legacy Index</title></head>"
            "<body>legacy-index</body></html>",
            encoding="utf-8",
        )
        (self.root / "work.html").write_text(
            "<!doctype html><html><head><title>Legacy Work</title></head>"
            "<body>legacy-work</body></html>",
            encoding="utf-8",
        )
        (self.root / "dev-check.html").write_text(
            "<!doctype html><html><head><title>Dev Check</title></head>"
            "<body>dev-check</body></html>",
            encoding="utf-8",
        )

        # Markers ensure forbidden paths would leak if routing ever regressed.
        self.secret = "PRIVATE-MARKER-NOT-FOR-WEB"
        (self.root / "serve.py").write_text(self.secret, encoding="utf-8")
        (self.root / "private.txt").write_text(self.secret, encoding="utf-8")
        (self.root / "web" / "src" / "App.tsx").write_text(self.secret, encoding="utf-8")
        (self.root / "web" / "node_modules" / "pkg" / "index.js").write_text(
            self.secret, encoding="utf-8"
        )
        (self.root / "tests" / "private.py").write_text(self.secret, encoding="utf-8")
        (self.root / "scripts" / "check.sh").write_text(self.secret, encoding="utf-8")
        (self.root / "docs" / "private.md").write_text(self.secret, encoding="utf-8")
        os.symlink(self.root / "private.txt", self.dist / "assets" / "escape.js")

        self.original_cwd = os.getcwd()
        self.original_state_dir = serve.STATE_DIR
        self.original_session_file = serve.SESSION_FILE
        self.original_bridge_url = serve.BRIDGE_URL
        self.original_dev_mode = serve.DEV_MODE
        os.chdir(self.root)
        serve.STATE_DIR = self.state_dir
        serve.SESSION_FILE = self.token_file
        serve.BRIDGE_URL = "http://127.0.0.1:9876"
        serve.DEV_MODE = False

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        os.chdir(self.original_cwd)
        serve.STATE_DIR = self.original_state_dir
        serve.SESSION_FILE = self.original_session_file
        serve.BRIDGE_URL = self.original_bridge_url
        serve.DEV_MODE = self.original_dev_mode
        self.temp.cleanup()

    def request(self, method, path):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            connection.request(method, path, headers={"Host": "127.0.0.1:%d" % self.port})
            response = connection.getresponse()
            body = response.read()
            headers = {key.lower(): value for key, value in response.getheaders()}
            return response.status, headers, body
        finally:
            connection.close()

    def test_workspace_root_redirects_for_get_and_head(self):
        for method in ("GET", "HEAD"):
            with self.subTest(method=method):
                status, headers, body = self.request(method, "/workspace")
                self.assertEqual(status, 302)
                self.assertEqual(headers.get("location"), "/workspace/")
                self.assertIn("no-store", headers.get("cache-control", ""))
                self.assertEqual(body, b"")

    def test_workspace_index_injects_session_bridge_and_version(self):
        for path in ("/workspace/", "/workspace/index.html", "/workspace/?cache=1"):
            with self.subTest(path=path):
                status, headers, body = self.request("GET", path)
                self.assertEqual(status, 200)
                self.assertEqual(headers.get("content-type"), "text/html; charset=utf-8")
                self.assertIn("no-store", headers.get("cache-control", ""))
                text = body.decode("utf-8")
                self.assertIn("workspace-root", text)
                self.assertIn(
                    'window.AGENT_OFFICE_SESSION = "%s"' % self.token,
                    text,
                )
                self.assertIn(
                    'localStorage.setItem(\'agent-office.bridge-url\', "http://127.0.0.1:9876")',
                    text,
                )
                self.assertIn('window.AGENT_OFFICE_VERSION = "9.9.9-web-test"', text)
                self.assertLess(text.index("window.AGENT_OFFICE_SESSION"), text.index("</head>"))
                self.assertLess(text.index("window.AGENT_OFFICE_VERSION"), text.index("</head>"))
                self.assertNotIn("window.fetch=function", text)
                self.assertNotIn(str(self.root), text)

        status, headers, body = self.request("HEAD", "/workspace/")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("content-type"), "text/html; charset=utf-8")
        self.assertIn("no-store", headers.get("cache-control", ""))
        self.assertEqual(body, b"")
        self.assertGreater(int(headers.get("content-length", "0")), 0)

    def test_missing_workspace_build_returns_chinese_hint_without_paths(self):
        disabled = self.root / "web" / "dist-disabled"
        os.rename(self.dist, disabled)
        try:
            status, headers, body = self.request("GET", "/workspace/")
            self.assertIn(status, (404, 503))
            self.assertEqual(headers.get("content-type"), "text/plain; charset=utf-8")
            self.assertIn("no-store", headers.get("cache-control", ""))
            text = body.decode("utf-8")
            self.assertIn("pnpm build", text)
            self.assertIn("尚未构建", text)
            self.assertNotIn(str(self.root), text)
            self.assertNotIn("Traceback", text)
            self.assertNotIn("serve.py", text)

            head_status, head_headers, head_body = self.request("HEAD", "/workspace/")
            self.assertEqual(head_status, status)
            self.assertEqual(head_body, b"")
            self.assertEqual(head_headers.get("content-length"), headers.get("content-length"))
        finally:
            os.rename(disabled, self.dist)

    def test_workspace_assets_have_safe_mime_headers_and_head(self):
        cases = {
            "/workspace/assets/app.js?v=7": "text/javascript; charset=utf-8",
            "/workspace/assets/app.css": "text/css; charset=utf-8",
            "/workspace/assets/mark.svg": "image/svg+xml",
            "/workspace/assets/icon.png": "image/png",
            "/workspace/assets/favicon.ico": "image/x-icon",
            "/workspace/assets/data.json": "application/json; charset=utf-8",
            "/workspace/assets/font.woff2": "font/woff2",
            "/workspace/favicon.ico": "image/x-icon",
        }
        for path, expected_type in cases.items():
            with self.subTest(path=path):
                status, headers, body = self.request("GET", path)
                self.assertEqual(status, 200)
                self.assertEqual(headers.get("content-type"), expected_type)
                self.assertIn("no-store", headers.get("cache-control", ""))
                self.assertEqual(int(headers.get("content-length", "0")), len(body))

        for path in ("/workspace/assets/app.js", "/workspace/assets/mark.svg"):
            with self.subTest(head=path):
                get_status, get_headers, get_body = self.request("GET", path)
                head_status, head_headers, head_body = self.request("HEAD", path)
                self.assertEqual((get_status, head_status), (200, 200))
                self.assertEqual(head_body, b"")
                self.assertEqual(head_headers.get("content-type"), get_headers.get("content-type"))
                self.assertEqual(
                    head_headers.get("content-length"), get_headers.get("content-length")
                )
                self.assertEqual(int(get_headers["content-length"]), len(get_body))
                self.assertIn("no-store", head_headers.get("cache-control", ""))

    def test_workspace_rejects_traversal_encoded_paths_and_symlink_escape(self):
        paths = [
            "/workspace/../serve.py",
            "/workspace/%2e%2e/serve.py",
            "/workspace/%252e%252e/serve.py",
            "/workspace/assets/../../serve.py",
            "/workspace/assets/%2e%2e/%2e%2e/serve.py",
            "/workspace/assets/..%2f..%2fserve.py",
            "/workspace/%2e%2e%2fweb%2fdist%2findex.html",
            "/workspace//assets/app.js",
            "/workspace/assets/",
            "/workspace/assets",
            "/workspace/./index.html",
            "/workspace/index.html/",
            "/workspace/assets/escape.js",
        ]
        for path in paths:
            with self.subTest(path=path):
                status, _headers, body = self.request("GET", path)
                self.assertEqual(status, 404, path)
                self.assertNotIn(self.secret.encode("utf-8"), body)
                self.assertNotIn(b"workspace-root", body)

        status, _headers, body = self.request("HEAD", "/workspace/%2e%2e/serve.py")
        self.assertEqual(status, 404)
        self.assertEqual(body, b"")

    def test_workspace_and_repo_private_paths_are_not_public(self):
        paths = [
            "/workspace/src/App.tsx",
            "/workspace/node_modules/pkg/index.js",
            "/serve.py",
            "/private.txt",
            "/web/src/App.tsx",
            "/web/dist/index.html",
            "/tests/private.py",
            "/scripts/check.sh",
            "/docs/private.md",
        ]
        for path in paths:
            with self.subTest(path=path):
                status, _headers, body = self.request("GET", path)
                self.assertEqual(status, 404, path)
                self.assertNotIn(self.secret.encode("utf-8"), body)
                self.assertNotIn(b"workspace-root", body)

    def test_legacy_entries_keep_injection_and_dev_behavior_stays_separate(self):
        for path, marker in (
            ("/", b"legacy-index"),
            ("/index.html", b"legacy-index"),
            ("/work.html", b"legacy-work"),
        ):
            with self.subTest(path=path):
                status, headers, body = self.request("GET", path)
                self.assertEqual(status, 200)
                self.assertEqual(headers.get("content-type"), "text/html; charset=utf-8")
                self.assertIn("no-store", headers.get("cache-control", ""))
                self.assertIn(marker, body)
                text = body.decode("utf-8")
                self.assertIn("window.AGENT_OFFICE_SESSION", text)
                self.assertIn("window.AGENT_OFFICE_VERSION", text)
                self.assertNotIn("window.fetch=function", text)

        status, _headers, _body = self.request("GET", "/dev-check.html")
        self.assertEqual(status, 404)

        serve.DEV_MODE = True
        status, _headers, body = self.request("GET", "/dev-check.html")
        self.assertEqual(status, 200)
        self.assertIn(b"window.fetch=function", body)
        status, _headers, workspace_body = self.request("GET", "/workspace/")
        self.assertEqual(status, 200)
        self.assertNotIn(b"window.fetch=function", workspace_body)

    def test_is_public_boundaries(self):
        public_paths = [
            "/",
            "/index.html",
            "/work.html",
            "/work.css",
            "/src/session.js",
            "/assets/logo.png",
            "/vendor/xterm/xterm.js",
            "/workspace",
            "/workspace/",
            "/workspace/index.html",
            "/workspace/assets/app.js",
            "/workspace/favicon.ico",
        ]
        private_paths = [
            "/serve.py",
            "/private.txt",
            "/web/src/App.tsx",
            "/tests/test_serve_web.py",
            "/scripts/check.sh",
            "/workspace/src/App.tsx",
            "/workspace/node_modules/pkg/index.js",
            "/workspace/../serve.py",
            "/workspace/%2e%2e/serve.py",
            "/workspace/%252e%252e/serve.py",
            "/workspace/assets/..%2fserve.py",
            "/workspace//assets/app.js",
            "/workspace/assets/",
            "/workspace/.env",
        ]
        for path in public_paths:
            self.assertTrue(serve.is_public(path), path)
        for path in private_paths:
            self.assertFalse(serve.is_public(path), path)


if __name__ == "__main__":
    unittest.main()
