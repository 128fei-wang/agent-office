#!/usr/bin/env python3
"""Local static server with no-store caching for Agent Office.

Only the web app is public. The repo root also contains source, secrets and
dev files (``.git``, ``tests/``, ``scripts/``, ``dev-*.html``, ``*.py``,
``docs/``, ``build/``, …) which must return 404, never be served.

index.html is served with the browser-session token injected as
``window.AGENT_OFFICE_SESSION``. The bridge issues that token (a random secret
written to the state dir) and requires it from browser callers; serving it only
through index.html keeps the browser able to talk to the bridge without putting
any credential in a raw static file the browser fetches on its own.
"""
import fnmatch
import json
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

# Root-level files the app links to directly (in addition to any root *.css).
ALLOWED_FILES = {
    "index.html",
    "starring.html",
    "workbench.html",
    "work.html",
    "board.html",
    "session.html",
    "team.html",
    "site.webmanifest",
    "sw.js",
    "favicon.ico",
    "favicon.svg",
}
# Directories whose contents are public front-end assets.
ALLOWED_DIRS = {"src", "assets", "vendor"}
# Development self-check pages are normally hidden from the public server.
# The deep-check runner opts in explicitly; production keeps them 404.
DEV_MODE = os.environ.get("AGENT_OFFICE_DEV") == "1"
# Optional override used by deep-check: point every page at a temporary bridge
# on a non-default port without touching the user's installed 8787 bridge.
BRIDGE_URL = (os.environ.get("AGENT_OFFICE_BRIDGE_URL") or "").strip().rstrip("/")

STATE_DIR = Path(os.environ.get("BRIDGE_STATE_DIR") or (Path.home() / ".agent-office")).expanduser()
SESSION_FILE = STATE_DIR / "browser-session.token"


def session_token():
    """Read the browser-session token the bridge wrote, or '' if not yet issued."""
    try:
        return SESSION_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def app_version():
    """Read the running version from the repo VERSION file, or '' when absent."""
    try:
        return (Path.cwd() / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def is_public(path):
    """Return True when ``path`` (a URL path, no query string) may be served."""
    rel = unquote(path).lstrip("/")
    if rel in ("", "index.html"):
        return True  # directory index → index.html
    parts = rel.split("/")
    if any(part in ("", ".", "..") for part in parts):
        return False
    if len(parts) == 1:
        name = parts[0]
        if DEV_MODE and fnmatch.fnmatch(name, "dev-*.html"):
            return True
        return name in ALLOWED_FILES or name.endswith(".css")
    return parts[0] in ALLOWED_DIRS


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def _route(self):
        if not is_public(urlparse(self.path).path):
            self.send_error(404)
            return False
        return True

    def _serve_html(self, name="index.html"):
        token = session_token()
        version = app_version()
        try:
            data = (Path.cwd() / name).read_text(encoding="utf-8")
        except OSError:
            self.send_error(404)
            return
        inject = ""
        if BRIDGE_URL:
            inject += ("<script>try{localStorage.setItem("
                       "'agent-office.bridge-url', %s);}catch(e){}</script>\n"
                       % json.dumps(BRIDGE_URL))
        if token:
            inject += ("<script>window.AGENT_OFFICE_SESSION = %s;</script>\n"
                       % json.dumps(token))
            if DEV_MODE and name.startswith("dev-"):
                # Dev pages run their own raw fetch calls against the bridge.
                # Mirror the app's session-header wrapper so the full browser
                # suite exercises the same authenticated path as the UI.
                inject += (
                    "<script>(function(){var t=window.AGENT_OFFICE_SESSION;"
                    "if(!t||!window.fetch)return;var b='http://127.0.0.1:8787';"
                    "try{b=localStorage.getItem('agent-office.bridge-url')||b;}catch(e){}"
                    "var f=window.fetch;window.fetch=function(i,o){o=o||{};"
                    "var u=typeof i==='string'?i:(i&&i.url)||'';"
                    "if(u.indexOf(b)===0){var h=new Headers(o.headers||{});"
                    "if(!h.has('X-Agent-Office-Session'))h.set('X-Agent-Office-Session',t);"
                    "o=Object.assign({},o,{headers:h});}return f.call(window,i,o);};"
                    "})();</script>\n")
        if version:
            inject += ("<script>window.AGENT_OFFICE_VERSION = %s;</script>\n"
                       % json.dumps(version))
        if inject:
            head_close = data.lower().find("</head>")
            if head_close >= 0:
                data = data[:head_close] + inject + data[head_close:]
            else:
                data = inject + data
        body = data.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        rel = unquote(urlparse(self.path).path).lstrip("/")
        if rel in ("", "index.html", "starring.html", "workbench.html",
                   "work.html", "board.html", "session.html", "team.html"):
            self._serve_html("index.html" if rel == "" else rel)
            return
        # Dev self-check pages talk to the bridge directly, so they need the
        # same session token injection as index.html. This path is only
        # enabled by AGENT_OFFICE_DEV=1.
        if DEV_MODE and fnmatch.fnmatch(rel, "dev-*.html"):
            self._serve_html(rel)
            return
        if self._route():
            super().do_GET()

    def do_HEAD(self):
        if self._route():
            super().do_HEAD()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 5173
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"Agent Office static server on http://127.0.0.1:{port} (no-cache)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
