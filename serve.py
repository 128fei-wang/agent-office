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
import mimetypes
import os
import re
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

WORKSPACE_PREFIX = "workspace"
CLASSIC_PREFIX = "classic"
WORKSPACE_FORBIDDEN_TOP_LEVEL = {"src", "node_modules", "tests", "scripts", ".git"}
WORKSPACE_CONTENT_TYPES = {
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
}
VITE_ASSET_ATTR_RE = re.compile(
    r'(\b(?:src|href)\s*=\s*)(["\'])(?:\./)(assets/[^"\']+)',
    re.IGNORECASE,
)


def web_dist_dir():
    """Return the built React application directory for the current project."""
    return Path.cwd() / "web" / "dist"


def _read_workspace_index():
    """Read web/dist/index.html only when it resolves inside web/dist."""
    try:
        root = web_dist_dir().resolve()
        candidate = (root / "index.html").resolve()
        candidate.relative_to(root)
        return candidate.read_text(encoding="utf-8")
    except (OSError, RuntimeError, UnicodeError, ValueError):
        return None


def _rewrite_root_vite_assets(data):
    """Resolve Vite's relative ./assets URLs through the guarded workspace route."""
    return VITE_ASSET_ATTR_RE.sub(
        lambda match: (
            "%s%s/workspace/%s"
            % (match.group(1), match.group(2), match.group(3))
        ),
        data,
    )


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


def _workspace_route_info(path):
    """Classify a URL path for the isolated React workspace.

    Returns ``(kind, rel)`` where kind is one of ``redirect``, ``target``,
    ``invalid`` or ``not-workspace``. Workspace paths must decode to a relative
    path inside ``web/dist`` using safe, non-empty segments only.
    """
    raw_path = urlparse(path).path
    if raw_path.startswith("//"):
        return "not-workspace", ""
    lowered_raw = raw_path.lower()
    if "%2f" in lowered_raw or "%5c" in lowered_raw:
        decoded_probe = unquote(raw_path).lstrip("/")
        if (decoded_probe == WORKSPACE_PREFIX or
                decoded_probe.startswith(WORKSPACE_PREFIX + "/")):
            return "invalid", ""
    decoded = unquote(raw_path)
    normalized = decoded.lstrip("/")
    if not (normalized == WORKSPACE_PREFIX or
            normalized.startswith(WORKSPACE_PREFIX + "/")):
        return "not-workspace", ""
    if "\x00" in decoded or "\\" in decoded:
        return "invalid", ""
    if normalized == WORKSPACE_PREFIX:
        return "redirect", ""
    if normalized == WORKSPACE_PREFIX + "/":
        return "target", ""
    rel = normalized[len(WORKSPACE_PREFIX) + 1:]
    if decoded.startswith("//"):
        return "invalid", ""
    # Check both one-pass and two-pass decoding so encoded dot segments cannot
    # be smuggled into a later normalization step.
    for candidate in (rel, unquote(rel)):
        parts = candidate.split("/")
        if any(not part or part in (".", "..") or part.startswith(".") for part in parts):
            return "invalid", ""
    return "target", rel


def _classic_route_info(path):
    """Classify the legacy entry alias without mapping arbitrary files."""
    raw_path = path.split("?", 1)[0]
    decoded = unquote(raw_path)
    normalized = decoded.lstrip("/")
    mentions_classic = (
        normalized == CLASSIC_PREFIX or
        normalized.startswith(CLASSIC_PREFIX + "/")
    )
    if raw_path.startswith("//"):
        return "invalid" if mentions_classic else "not-classic"
    if not mentions_classic:
        return "not-classic"
    if "\x00" in decoded or "\\" in decoded:
        return "invalid"
    lowered_raw = raw_path.lower()
    if "%2f" in lowered_raw or "%5c" in lowered_raw:
        return "invalid"
    if normalized == CLASSIC_PREFIX:
        return "redirect"
    if normalized == CLASSIC_PREFIX + "/":
        return "target"
    return "invalid"


def _workspace_rel_is_public(rel):
    if rel in ("", "index.html"):
        return True
    if not rel or rel.startswith("/") or rel.endswith("/") or "\\" in rel:
        return False
    parts = rel.split("/")
    if any(not part or part in (".", "..") or part.startswith(".") for part in parts):
        return False
    if parts[0] == "assets":
        return len(parts) >= 2
    if len(parts) == 1:
        return parts[0] not in WORKSPACE_FORBIDDEN_TOP_LEVEL
    return False


def resolve_workspace_file(rel):
    """Resolve a public relative path inside ``web/dist`` without escapes."""
    if not _workspace_rel_is_public(rel) or rel in ("", "index.html"):
        return None
    try:
        root = web_dist_dir().resolve()
        candidate = root.joinpath(*rel.split("/")).resolve()
        candidate.relative_to(root)
    except (OSError, RuntimeError, ValueError):
        return None
    if not candidate.is_file():
        return None
    return candidate


def workspace_content_type(path):
    suffix = Path(path).suffix.lower()
    if suffix in WORKSPACE_CONTENT_TYPES:
        return WORKSPACE_CONTENT_TYPES[suffix]
    guessed, _encoding = mimetypes.guess_type(str(path))
    return guessed or "application/octet-stream"


def is_public(path):
    """Return True when ``path`` (a URL path, no query string) may be served."""
    classic_kind = _classic_route_info(path)
    if classic_kind != "not-classic":
        return classic_kind in ("redirect", "target")
    workspace_kind, workspace_rel = _workspace_route_info(path)
    if workspace_kind != "not-workspace":
        if workspace_kind == "redirect":
            return True
        if workspace_kind == "target":
            return _workspace_rel_is_public(workspace_rel)
        return False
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

    def _workspace_redirect(self):
        self.send_response(302)
        self.send_header("Location", "/workspace/")
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _classic_redirect(self):
        self.send_response(302)
        self.send_header("Location", "/classic/")
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _send_workspace_error(self, status, message, head=False):
        body = message.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def _workspace_not_found(self, head=False):
        self._send_workspace_error(404, "未找到工作区资源。\n", head=head)

    def _serve_workspace_index(self, head=False):
        data = _read_workspace_index()
        if data is None:
            self._send_workspace_error(
                503,
                "新工作区尚未构建。\n请先在 web/ 目录运行 pnpm build，然后刷新页面。\n",
                head=head,
            )
            return
        body = self._inject_scripts(data, name="index.html", dev_fetch=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def _send_html_body(self, data, head=False):
        body = data.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def _serve_default_index(self, head=False):
        data = _read_workspace_index()
        if data is None:
            self._serve_html("index.html", head=head, dev_fetch=False)
            return
        data = _rewrite_root_vite_assets(data)
        data = self._inject_scripts(data, name="index.html", dev_fetch=False)
        self._send_html_body(data, head=head)

    def _serve_workspace_file(self, rel, head=False):
        if not _workspace_rel_is_public(rel):
            self._workspace_not_found(head=head)
            return
        if rel in ("", "index.html"):
            self._serve_workspace_index(head=head)
            return
        file_path = resolve_workspace_file(rel)
        if file_path is None:
            self._workspace_not_found(head=head)
            return
        try:
            body = file_path.read_bytes()
        except OSError:
            self._workspace_not_found(head=head)
            return
        self.send_response(200)
        self.send_header("Content-Type", workspace_content_type(file_path))
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def _route(self):
        if not is_public(urlparse(self.path).path):
            self.send_error(404)
            return False
        return True

    def _inject_scripts(self, data, name="index.html", dev_fetch=True):
        token = session_token()
        version = app_version()
        inject = ""
        if BRIDGE_URL:
            inject += ("<script>try{localStorage.setItem("
                       "'agent-office.bridge-url', %s);}catch(e){}</script>\n"
                       % json.dumps(BRIDGE_URL))
        if token:
            inject += ("<script>window.AGENT_OFFICE_SESSION = %s;</script>\n"
                       % json.dumps(token))
            if dev_fetch and DEV_MODE and name.startswith("dev-"):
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
        return data

    def _serve_html(self, name="index.html", head=False, dev_fetch=True):
        try:
            data = (Path.cwd() / name).read_text(encoding="utf-8")
        except OSError:
            self.send_error(404)
            return
        data = self._inject_scripts(data, name=name, dev_fetch=dev_fetch)
        self._send_html_body(data, head=head)

    def _dispatch(self, head=False):
        workspace_kind, workspace_rel = _workspace_route_info(self.path)
        if workspace_kind == "redirect":
            self._workspace_redirect()
            return
        if workspace_kind == "target":
            self._serve_workspace_file(workspace_rel, head=head)
            return
        if workspace_kind == "invalid":
            self._workspace_not_found(head=head)
            return
        classic_kind = _classic_route_info(self.path)
        if classic_kind == "redirect":
            self._classic_redirect()
            return
        if classic_kind == "target":
            self._serve_html("index.html", head=head, dev_fetch=False)
            return
        if classic_kind == "invalid":
            self.send_error(404)
            return
        rel = unquote(urlparse(self.path).path).lstrip("/")
        if rel == "":
            self._serve_default_index(head=head)
            return
        if rel in ("index.html", "starring.html", "workbench.html",
                   "work.html", "board.html", "session.html", "team.html"):
            # Keep /index.html on the legacy app: old self-check pages and
            # bookmarks load it directly, while / is the new React default.
            self._serve_html(rel, head=head, dev_fetch=False)
            return
        # Dev self-check pages talk to the bridge directly, so they need the
        # same session token injection as index.html. This path is only
        # enabled by AGENT_OFFICE_DEV=1.
        if DEV_MODE and "/" not in rel and fnmatch.fnmatch(rel, "dev-*.html"):
            self._serve_html(rel, head=head, dev_fetch=True)
            return
        if self._route():
            if head:
                super().do_HEAD()
            else:
                super().do_GET()

    def do_GET(self):
        self._dispatch(head=False)

    def do_HEAD(self):
        self._dispatch(head=True)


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
