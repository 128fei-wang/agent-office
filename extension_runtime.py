#!/usr/bin/env python3
"""Browser routes for the MCP stdio runtime and local plugin registry (E1).

``bridge.py`` is line-budgeted, so the ``/extensions`` runtime routes live
here and are delegated from ``handle_extensions`` after the browser-session
check.  All responses pass through the bridge secret redaction; MCP logs are
additionally scrubbed by ``mcp_runtime`` against the server's configured
env/headers values.

Routes (browser session required, inherited from ``handle_extensions``):

- ``GET  /extensions/mcp-runtime``              list every server's status
- ``GET  /extensions/mcp-servers/<id>/status``  single runtime status
- ``POST /extensions/mcp-servers/<id>/start``   spawn a stdio server
- ``POST /extensions/mcp-servers/<id>/stop``    stop with a stop proof
- ``POST /extensions/mcp-servers/<id>/restart`` stop then start
- ``GET  /extensions/mcp-servers/<id>/logs``    bounded, redacted log tail
- ``GET  /extensions/mcp-servers/<id>/health``  loopback/stdio health probe
- ``POST /extensions/mcp-servers/<id>/test``    same probe (explicit action)
- ``DELETE /extensions/mcp-servers/<id>``       refused while still running
- ``GET  /extensions/plugins``                  local plugin registry
- ``GET  /extensions/plugins/<id>``             plugin manifest summary
- ``POST /extensions/plugins/install``          install directory/zip path
- ``POST /extensions/plugins/<id>/enable``      enable an installed plugin
- ``POST /extensions/plugins/<id>/disable``     disable an installed plugin
- ``DELETE /extensions/plugins/<id>``           tombstone uninstall
- ``GET  /extensions/needs-you``                unified read-only Needs You inbox
- ``GET  /extensions/workbench/delivery``       read-only delivery card
"""

from __future__ import annotations

import re
import sys
from pathlib import Path
from urllib.parse import unquote

import competitor_radar
import delivery_card
import extensions as _extensions
import mcp_runtime
import needs_you
import orchestration as _orchestration
import worktree_board

MAX_PLUGIN_PATH = 4096
_PLUGIN_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_SERVER_ID_RE = re.compile(r"^mcp-[0-9a-f]{12}$")


def _plugin_id(value):
    text = str(value or "")
    if (not _PLUGIN_ID_RE.match(text) or ".." in text
            or text.endswith(".") or text.endswith("-")):
        raise _extensions.ExtensionError(
            "invalid plugin id", "invalid_id", 400)
    return text


def _server_id(value):
    text = str(value or "")
    if not _SERVER_ID_RE.match(text):
        raise _extensions.ExtensionError(
            "invalid MCP server id", "bad_server_id", 400)
    return text


def _body_object(body):
    if body is None:
        return {}
    if not isinstance(body, dict):
        raise _extensions.ExtensionError(
            "request body must be an object", "bad_request", 400)
    return body


def _method_not_allowed():
    return _extensions.ExtensionError(
        "method not allowed", "method_not_allowed", 405)


def _qs_first(qs, key):
    raw = qs.get(key) if isinstance(qs, dict) else None
    if isinstance(raw, (list, tuple)):
        raw = raw[0] if raw else ""
    if raw is None:
        return ""
    return str(raw).strip()


class ExtensionRuntime:
    """Delegate ``/extensions`` runtime + local plugin routes."""

    def __init__(self, state_dir, store, runtime=None, orchestration=None,
                 workspaces=None, radar=None, workflows=None, pr_watches=None,
                 agent_chat_module=None, local_agents=None,
                 worker_hooks_getter=None, provider_chat_fn=None):
        self.state_dir = Path(state_dir)
        self.store = store
        self.runtime = runtime or mcp_runtime.McpRuntime(state_dir)
        self.orchestration = orchestration
        self.workspaces = workspaces
        self.pr_watches = pr_watches
        self.radar = radar or competitor_radar.CompetitorRadar(
            state_dir,
            create_run=(self._create_run if orchestration else None),
            workspace_provider=self._default_workspace,
        )
        self.needs_you = None
        try:
            self.needs_you = needs_you.NeedsYouCollector(
                state_dir,
                orchestration=orchestration,
                workflows=workflows,
                agent_chat_module=agent_chat_module,
                workspaces=workspaces,
            )
        except Exception as exc:
            print("Needs You collector disabled: " + str(exc)[:300],
                  file=sys.stderr)
        self.worktree_board = None
        try:
            self.worktree_board = worktree_board.WorktreeBoard(
                state_dir,
                orchestration=orchestration,
                workspaces=workspaces,
                pr_watches=pr_watches,
                workflows=workflows,
                agent_chat_module=agent_chat_module,
                local_agents=local_agents,
                worker_hooks_getter=worker_hooks_getter,
                provider_chat_fn=provider_chat_fn,
            )
        except Exception as exc:
            print("Worktree board disabled: " + str(exc)[:300],
                  file=sys.stderr)
        self.delivery_card = None
        try:
            self.delivery_card = delivery_card.DeliveryCard(
                state_dir,
                code_workspaces=workspaces,
                orchestration=orchestration,
                pr_watches=pr_watches,
            )
        except Exception as exc:
            print("Delivery card disabled: " + str(exc)[:300],
                  file=sys.stderr)

    def _create_run(self, body):
        return self.orchestration.create_run(body)

    def _default_workspace(self):
        if not self.workspaces:
            return ""
        try:
            rows = self.workspaces.list_workspaces()
        except Exception:
            return ""
        for row in rows or []:
            if isinstance(row, dict) and row.get("id"):
                return str(row["id"])
        return ""

    # ------------------------------------------------------------- routing
    def handles(self, method, path):
        if not isinstance(path, str):
            return False
        if path == "/extensions/mcp-runtime":
            return True
        if path == "/extensions/radar" or path.startswith(
                "/extensions/radar/"):
            return True
        if path == "/extensions/plugins" or path.startswith(
                "/extensions/plugins/"):
            return True
        if path == "/extensions/workbench/delivery":
            return True
        if path == "/extensions/workbench" or path.startswith(
                "/extensions/workbench/"):
            return True
        if path == "/extensions/needs-you":
            return True
        if path.startswith("/extensions/mcp-servers/"):
            parts = [part for part in path.split("/") if part]
            if len(parts) >= 4:
                return True
            # Existing single-server routes stay in bridge.py; only DELETE is
            # intercepted so a running stdio process cannot be orphaned.
            if len(parts) == 3 and method == "DELETE":
                return True
        return False

    def handle(self, handler, method, path, qs=None, body=None,
               redact=None, secrets=None):
        qs = qs if isinstance(qs, dict) else {}
        try:
            payload, status = self._dispatch(
                method, path, qs,
                _body_object(body) if body is not None else {})
        except _extensions.ExtensionError as exc:
            payload = {"error": str(exc), "code": exc.code}
            status = exc.status
        except mcp_runtime.McpRuntimeError as exc:
            payload = {"error": str(exc), "code": exc.code}
            if exc.details:
                payload["details"] = exc.details
            status = exc.status
        except competitor_radar.RadarError as exc:
            payload = {"error": str(exc), "code": exc.code}
            status = exc.status
        except worktree_board.WorktreeBoardError as exc:
            payload = {"error": str(exc), "code": exc.code}
            status = int(getattr(exc, "status", 400) or 400)
        except delivery_card.DeliveryCardError as exc:
            payload = {"error": str(exc), "code": exc.code}
            status = int(getattr(exc, "status", 400) or 400)
        except _orchestration.OrchestrationError as exc:
            payload = {"error": str(exc), "code": exc.code}
            status = int(getattr(exc, "status", 400) or 400)
        except Exception:
            payload = {
                "error": "extension runtime operation failed",
                "code": "extension_runtime_failed",
            }
            status = 500
        if callable(redact):
            try:
                secret_values = (
                    secrets() if callable(secrets) else (secrets or []))
                payload = redact(payload, secret_values)
            except Exception:
                pass
        handler.send_json(payload, status)

    def _dispatch(self, method, path, qs, body):
        parts = [unquote(part) for part in path.split("/") if part]
        if path == "/extensions/mcp-runtime":
            if method != "GET":
                raise _method_not_allowed()
            listed = self.runtime.list_status()
            return {
                "servers": listed["servers"],
                "count": listed["count"],
            }, 200
        if (len(parts) >= 2 and parts[0] == "extensions"
                and parts[1] == "mcp-servers"):
            return self._dispatch_mcp(method, parts, qs)
        if (len(parts) >= 2 and parts[0] == "extensions"
                and parts[1] == "plugins"):
            return self._dispatch_plugins(method, parts, body)
        if (len(parts) >= 2 and parts[0] == "extensions"
                and parts[1] == "radar"):
            return self._dispatch_radar(method, parts, body)
        if (len(parts) >= 2 and parts[0] == "extensions"
                and parts[1] == "workbench"):
            return self._dispatch_workbench(method, parts, qs, body)
        if len(parts) == 2 and parts[0] == "extensions" and parts[1] == "needs-you":
            if method != "GET":
                raise _method_not_allowed()
            collector = getattr(self, "needs_you", None)
            if collector is None or not callable(getattr(collector, "collect", None)):
                raise _extensions.ExtensionError(
                    "Needs You 服务暂不可用", "needs_you_unavailable", 503)
            try:
                result = collector.collect()
            except Exception:
                raise _extensions.ExtensionError(
                    "Needs You 服务暂不可用", "needs_you_unavailable", 503)
            return result, 200
        raise _extensions.ExtensionError("not found", "not_found", 404)

    # ----------------------------------------------------------- workbench
    def _dispatch_workbench(self, method, parts, qs, body):
        if len(parts) != 3:
            raise _extensions.ExtensionError("not found", "not_found", 404)
        action = parts[2]
        if action == "worktrees":
            if method != "GET":
                raise _method_not_allowed()
            if self.worktree_board is None:
                raise _extensions.ExtensionError(
                    "工作树服务暂不可用", "workbench_unavailable", 503)
            workspace_id = _qs_first(qs, "workspaceId")
            raw_limit = _qs_first(qs, "limit")
            limit = 50
            if raw_limit:
                try:
                    limit = int(raw_limit)
                except (TypeError, ValueError):
                    raise _extensions.ExtensionError(
                        "limit 必须是整数", "bad_limit", 400)
            limit = max(1, min(200, limit))
            return {
                "ok": True,
                **self.worktree_board.list_cards(workspace_id, limit),
            }, 200
        if action == "delivery":
            if method != "GET":
                raise _method_not_allowed()
            card = getattr(self, "delivery_card", None)
            if card is None or not callable(getattr(card, "get", None)):
                raise _extensions.ExtensionError(
                    "交付卡服务暂不可用", "delivery_unavailable", 503)
            try:
                return card.get(_qs_first(qs, "codeRunId")), 200
            except delivery_card.DeliveryCardError:
                raise
            except _extensions.ExtensionError:
                raise
            except Exception:
                raise _extensions.ExtensionError(
                    "交付卡聚合失败", "delivery_failed", 500)
        if action == "race":
            if method != "POST":
                raise _method_not_allowed()
            if self.worktree_board is None:
                raise _extensions.ExtensionError(
                    "工作树服务暂不可用", "workbench_unavailable", 503)
            return {
                "ok": True,
                **self.worktree_board.launch_race(body),
            }, 201
        raise _extensions.ExtensionError("not found", "not_found", 404)

    # ------------------------------------------------------------- radar
    def _dispatch_radar(self, method, parts, body):
        if len(parts) == 2:
            if method != "GET":
                raise _method_not_allowed()
            return {"radar": self.radar.get_state()}, 200
        if len(parts) == 3 and parts[2] == "refresh":
            if method != "POST":
                raise _method_not_allowed()
            workspace_id = ""
            if isinstance(body, dict):
                workspace_id = str(body.get("workspaceId") or "").strip()
            report = self.radar.generate_report(
                workspace_id=workspace_id, trigger="manual")
            return {
                "report": report,
                "radar": self.radar.get_state(),
            }, 200
        if len(parts) == 3 and parts[2] == "matrix":
            if method != "POST":
                raise _method_not_allowed()
            result = self.radar.update_matrix(body)
            return {
                "matrix": result["matrix"],
                "updated": result["updated"],
                "radar": self.radar.get_state(),
            }, 200
        if (len(parts) == 4 and parts[2] == "reports"):
            if method != "GET":
                raise _method_not_allowed()
            return {"report": self.radar.get_report(parts[3])}, 200
        raise _extensions.ExtensionError("not found", "not_found", 404)

    # --------------------------------------------------------------- MCP
    def _is_alive(self, server_id):
        try:
            row = self.runtime.status(server_id)
        except mcp_runtime.McpRuntimeError:
            return False
        return bool(row.get("processAlive"))

    def _dispatch_mcp(self, method, parts, qs):
        if len(parts) < 3:
            raise _extensions.ExtensionError("not found", "not_found", 404)
        server_id = _server_id(parts[2])
        if len(parts) == 3:
            if method != "DELETE":
                raise _extensions.ExtensionError("not found", "not_found", 404)
            if self._is_alive(server_id):
                raise _extensions.ExtensionError(
                    "MCP server is running; stop it before deleting",
                    "server_running", 409)
            return self.store.delete_server(server_id), 200
        if len(parts) != 4:
            raise _extensions.ExtensionError("not found", "not_found", 404)
        action = parts[3]
        if action == "status":
            if method != "GET":
                raise _method_not_allowed()
            return {"status": self.runtime.status(server_id)}, 200
        if action == "logs":
            if method != "GET":
                raise _method_not_allowed()
            tail = None
            raw = qs.get("tail") if isinstance(qs, dict) else None
            if isinstance(raw, (list, tuple)):
                raw = raw[0] if raw else ""
            if raw is not None and str(raw).strip() != "":
                tail = str(raw).strip()
            logs = (self.runtime.logs(server_id) if tail is None
                    else self.runtime.logs(server_id, tail))
            return {"logs": logs, "serverId": server_id}, 200
        if action in ("health", "test"):
            expected = "GET" if action == "health" else "POST"
            if method != expected:
                raise _method_not_allowed()
            return {"health": self.runtime.health(server_id)}, 200
        if action in ("start", "stop", "restart"):
            if method != "POST":
                raise _method_not_allowed()
            if action == "start":
                row = self.runtime.start(server_id)
            elif action == "stop":
                row = self.runtime.stop(server_id)
            else:
                row = self.runtime.restart(server_id)
            return {"ok": True, "action": action, "status": row}, 200
        raise _extensions.ExtensionError("not found", "not_found", 404)

    # ----------------------------------------------------------- plugins
    def _dispatch_plugins(self, method, parts, body):
        if len(parts) == 2:
            if method != "GET":
                raise _method_not_allowed()
            rows = self.store.local_plugins(include_removed=False)
            return {"plugins": rows, "count": len(rows)}, 200
        if len(parts) == 3 and parts[2] == "install":
            if method != "POST":
                raise _method_not_allowed()
            raw = body.get("path")
            if not isinstance(raw, str):
                raise _extensions.ExtensionError(
                    "plugin path is required", "invalid_source", 400)
            path_value = raw.strip()
            if (not path_value or len(path_value) > MAX_PLUGIN_PATH
                    or "\x00" in path_value or "\n" in path_value
                    or "\r" in path_value):
                raise _extensions.ExtensionError(
                    "plugin path is invalid", "invalid_source", 400)
            return self.store.install_local_plugin(path_value), 200
        if len(parts) == 3:
            plugin_id = _plugin_id(parts[2])
            if method == "GET":
                return {"plugin": self.store.get_local_plugin(plugin_id)}, 200
            if method == "DELETE":
                return self.store.uninstall_local_plugin(plugin_id), 200
            raise _method_not_allowed()
        if len(parts) == 4 and parts[3] in ("enable", "disable"):
            if method != "POST":
                raise _method_not_allowed()
            plugin_id = _plugin_id(parts[2])
            return self.store.enable_local_plugin(
                plugin_id, parts[3] == "enable"), 200
        raise _extensions.ExtensionError("not found", "not_found", 404)
