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
- ``GET  /extensions/external-agents``          external agents status + lists
- ``POST /extensions/external-agents/invites``  create an invite + instruction
- ``POST /extensions/external-agents/invites/<id>/revoke``  revoke an invite
- ``POST /extensions/external-agents/agents/<id>/remove``   remove an agent
- ``POST /extensions/external-agents/tasks``    dispatch a task to an agent
- ``GET  /extensions/external-agents/tasks``    list external agent tasks
- ``POST /extensions/external-agents/tasks/<id>/ack``       acknowledge a result
- ``POST /extensions/external-agents/tunnel/start``          start public tunnel
- ``POST /extensions/external-agents/tunnel/stop``           stop public tunnel
- ``GET  /extensions/workbench/delivery``       read-only delivery card
- ``POST /extensions/workbench/review``         run an AI code review
- ``POST /extensions/workbench/rework``         start a bounded rework run
"""

from __future__ import annotations

import os
import re
import socket
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

import bots as _bots
import competitor_radar
import delivery_card
import external_agents as _external_agents
import extensions as _extensions
import mcp_runtime
import needs_you
import orchestration as _orchestration
import rework
import tunnel as _tunnel
import worktree_board

MAX_PLUGIN_PATH = 4096
EXTERNAL_AGENTS_PATH = "/extensions/external-agents"
EXTERNAL_AGENTS_MAX_BASE_URL = 300
_EXTERNAL_LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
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


def _format_base_url(hostname, port):
    host = str(hostname or "").strip() or "127.0.0.1"
    if ":" in host and not host.startswith("["):
        host = "[" + host + "]"
    return "http://%s:%d" % (host, int(port))


def _host_header_name(request_host):
    text = str(request_host or "").strip()
    if not text:
        return ""
    try:
        parsed = urlsplit("//" + text)
        name = parsed.hostname or ""
    except Exception:
        return ""
    return str(name).strip().lower()


def _detect_lan_ip():
    sock = None
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        address = str(sock.getsockname()[0] or "").strip()
    except Exception:
        return ""
    finally:
        if sock is not None:
            try:
                sock.close()
            except Exception:
                pass
    if not address or address.startswith("127.") or address == "::1":
        return ""
    return address


def detect_base_url(request_host, port=8790):
    """Pick the URL a friend's external agent should use to reach us."""
    try:
        port_value = int(port)
    except (TypeError, ValueError):
        port_value = 8790
    if port_value <= 0:
        port_value = 8790
    hostname = _host_header_name(request_host)
    if hostname and hostname not in _EXTERNAL_LOCAL_HOSTS:
        return _format_base_url(hostname, port_value)
    lan_ip = _detect_lan_ip()
    if lan_ip:
        return _format_base_url(lan_ip, port_value)
    return "http://127.0.0.1:%d" % port_value


def _validate_base_url(value):
    text = str(value or "").strip()
    invalid = bool(
        not text or len(text) > EXTERNAL_AGENTS_MAX_BASE_URL
        or any(ch.isspace() for ch in text))
    parsed = None
    if not invalid:
        if not (text.startswith("http://") or text.startswith("https://")):
            invalid = True
        else:
            try:
                parsed = urlsplit(text)
                if not parsed.hostname:
                    invalid = True
            except Exception:
                invalid = True
    if invalid or parsed is None:
        raise _extensions.ExtensionError(
            "接入地址无效：需以 http:// 或 https:// 开头且不超过 300 字符",
            "invalid_base_url", 400)
    return text.rstrip("/")


def _external_invite_instruction(base_url, code):
    return (
        "你是外部 Agent，请接入我的 Agent Office 并待命（保持命令运行，不要退出）。\n"
        "在终端执行：\n"
        'curl -fsSL "%s/join/%s" | python3 - --name "<朋友Agent>"\n'
        "接入后我会在工作台给你派任务；收到任务请直接执行并回传结果。"
    ) % (base_url, code)


def _handler_request_host(handler):
    try:
        headers = getattr(handler, "headers", None)
        if headers is None:
            return ""
        return str(headers.get("Host") or "").strip()
    except Exception:
        return ""


class ExtensionRuntime:
    """Delegate ``/extensions`` runtime + local plugin routes."""

    def __init__(self, state_dir, store, runtime=None, orchestration=None,
                 workspaces=None, radar=None, workflows=None, pr_watches=None,
                 agent_chat_module=None, local_agents=None,
                 worker_hooks_getter=None, provider_chat_fn=None,
                 provider_ids_fn=None, automations=None):
        self.state_dir = Path(state_dir)
        self.store = store
        self.provider_ids_fn = provider_ids_fn
        self.runtime = runtime or mcp_runtime.McpRuntime(state_dir)
        self.orchestration = orchestration
        self.workspaces = workspaces
        self.pr_watches = pr_watches
        self.radar = radar or competitor_radar.CompetitorRadar(
            state_dir,
            create_run=(self._create_run if orchestration else None),
            workspace_provider=self._default_workspace,
        )
        self.external_agents = None
        try:
            self.external_agents = _external_agents.ExternalAgentStore(
                state_dir)
        except Exception as exc:
            print("External agents disabled: " + str(exc)[:300],
                  file=sys.stderr)
        self.external_agents_host = (
            os.environ.get("AO_EXTERNAL_AGENTS_HOST") or "0.0.0.0")
        try:
            self.external_agents_port = int(
                os.environ.get("AO_EXTERNAL_AGENTS_PORT") or "8790")
        except (TypeError, ValueError):
            self.external_agents_port = 8790
        self.external_agent_server = None
        if self.external_agents is not None:
            try:
                self.external_agent_server = (
                    _external_agents.ExternalAgentServer(
                        self.external_agents,
                        host=self.external_agents_host,
                        port=self.external_agents_port,
                        public_base_getter=lambda: self._external_tunnel_base()))
                host, port = self.external_agent_server.start()
                self.external_agents_host = str(host)
                self.external_agents_port = int(port)
            except Exception as exc:
                print("External agent server disabled: " + str(exc)[:300],
                      file=sys.stderr)
        self.tunnel_manager = None
        try:
            self.tunnel_manager = _tunnel.TunnelManager(state_dir)
        except Exception as exc:
            print("Tunnel manager disabled: " + str(exc)[:300],
                  file=sys.stderr)
        self.needs_you = None
        try:
            self.needs_you = needs_you.NeedsYouCollector(
                state_dir,
                orchestration=orchestration,
                workflows=workflows,
                agent_chat_module=agent_chat_module,
                workspaces=workspaces,
                external_agents=self.external_agents,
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
        self.rework = None
        try:
            self.rework = rework.ReworkManager(
                state_dir,
                code_workspaces=workspaces,
                provider_chat_fn=provider_chat_fn,
                provider_ids_fn=provider_ids_fn,
            )
        except Exception as exc:
            print("Rework disabled: " + str(exc)[:300], file=sys.stderr)
        try:
            self.needs_you.rework = self.rework
        except Exception:
            pass
        self.delivery_card = None
        try:
            self.delivery_card = delivery_card.DeliveryCard(
                state_dir,
                code_workspaces=workspaces,
                orchestration=orchestration,
                pr_watches=pr_watches,
                rework=self.rework,
            )
        except Exception as exc:
            print("Delivery card disabled: " + str(exc)[:300],
                  file=sys.stderr)
        self.automations = automations
        self.bots = None
        try:
            self.bots = _bots.BotStore(state_dir, automations=automations)
        except Exception as exc:
            print("AI colleague bots disabled: " + str(exc)[:300],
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
        if (path == EXTERNAL_AGENTS_PATH
                or path.startswith(EXTERNAL_AGENTS_PATH + "/")):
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
        request_host = _handler_request_host(handler)
        try:
            payload, status = self._dispatch(
                method, path, qs,
                _body_object(body) if body is not None else {},
                request_host=request_host)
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
        except rework.ReworkError as exc:
            payload = {"error": str(exc), "code": exc.code}
            status = int(getattr(exc, "status", 400) or 400)
        except _bots.BotError as exc:
            payload = {"error": str(exc), "code": exc.code}
            status = int(getattr(exc, "status", 400) or 400)
        except _external_agents.ExternalAgentError as exc:
            payload = {"error": exc.message, "code": exc.code}
            status = int(getattr(exc, "status", 400) or 400)
        except _tunnel.TunnelError as exc:
            payload = {"error": exc.message, "code": exc.code}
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

    def _dispatch(self, method, path, qs, body, request_host=""):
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
        if (len(parts) >= 2 and parts[0] == "extensions"
                and parts[1] == "external-agents"):
            return self._dispatch_external(
                method, parts, qs, body, request_host)
        raise _extensions.ExtensionError("not found", "not_found", 404)

    # ---------------------------------------------------- external agents
    def _external_store(self):
        store = getattr(self, "external_agents", None)
        if store is None:
            raise _extensions.ExtensionError(
                "外部 Agent 服务暂不可用", "external_agents_unavailable", 503)
        return store

    def _external_port_value(self):
        server = getattr(self, "external_agent_server", None)
        port = getattr(self, "external_agents_port", 8790)
        if server is not None:
            port = getattr(server, "port", port)
        try:
            return int(port)
        except (TypeError, ValueError):
            return 8790

    def _tunnel_status(self):
        manager = getattr(self, "tunnel_manager", None)
        if manager is None:
            return {
                "running": False,
                "url": "",
                "port": 0,
                "pid": 0,
                "startedAt": "",
                "binary": "",
                "available": False,
            }
        try:
            status = manager.status()
        except Exception:
            status = None
        if not isinstance(status, dict):
            return {
                "running": False,
                "url": "",
                "port": 0,
                "pid": 0,
                "startedAt": "",
                "binary": "",
                "available": False,
            }
        return status

    def _external_tunnel_base(self):
        status = self._tunnel_status()
        if not status.get("running"):
            return ""
        url = str(status.get("url") or "").strip()
        if not url:
            return ""
        return url.rstrip("/")

    def _external_public_base(self, request_host):
        tunnel_base = self._external_tunnel_base()
        if tunnel_base:
            return tunnel_base
        return detect_base_url(request_host, self._external_port_value())

    def _external_a2a_payload(self, base_url):
        store = self._external_store()
        key = store.a2a_key()
        return {
            "enabled": True,
            "key": key,
            "cardUrl": base_url + "/.well-known/agent-card.json",
            "endpointUrl": base_url + "/a2a?key=" + key,
        }

    def _external_server_status(self, request_host):
        server = getattr(self, "external_agent_server", None)
        host = getattr(self, "external_agents_host", "0.0.0.0")
        port = getattr(self, "external_agents_port", 8790)
        running = False
        if server is not None:
            running = bool(getattr(server, "running", False))
            host = getattr(server, "host", host)
            port = getattr(server, "port", port)
        try:
            port_value = int(port)
        except (TypeError, ValueError):
            port_value = 8790
        return {
            "running": running,
            "host": str(host or "0.0.0.0"),
            "port": port_value,
            "baseUrl": self._external_public_base(request_host),
            "directBaseUrl": detect_base_url(request_host, port_value),
        }

    def _external_status_payload(self, request_host):
        store = self._external_store()
        agents = store.list_agents().get("agents") or []
        if not isinstance(agents, list):
            agents = []
        invites = store.list_invites().get("invites") or []
        if not isinstance(invites, list):
            invites = []
        tasks = store.list_tasks(limit=20).get("tasks") or []
        if not isinstance(tasks, list):
            tasks = []
        public_base = self._external_public_base(request_host)
        return {
            "ok": True,
            "server": self._external_server_status(request_host),
            "tunnel": self._tunnel_status(),
            "a2a": self._external_a2a_payload(public_base),
            "agents": agents,
            "invites": invites[:10],
            "tasks": tasks[:20],
        }

    def _create_external_invite(self, body, request_host):
        store = self._external_store()
        payload = body if isinstance(body, dict) else {}
        raw_base = payload.get("baseUrl")
        base_url = ""
        if isinstance(raw_base, str):
            if raw_base.strip():
                base_url = _validate_base_url(raw_base)
        elif raw_base is not None:
            raise _extensions.ExtensionError(
                "接入地址无效：需以 http:// 或 https:// 开头且不超过 300 字符",
                "invalid_base_url", 400)
        if not base_url:
            base_url = self._external_tunnel_base()
        if not base_url:
            port_value = self._external_server_status(request_host)["port"]
            base_url = detect_base_url(request_host, port_value)
        invite = store.create_invite().get("invite") or {}
        return {
            "ok": True,
            "invite": invite,
            "baseUrl": base_url,
            "instruction": _external_invite_instruction(
                base_url, str(invite.get("code") or "")),
        }

    def _create_external_task(self, body):
        store = self._external_store()
        payload = body if isinstance(body, dict) else {}
        created = store.create_task(payload.get("agentId"), payload)
        return {"ok": True, "task": created.get("task")}

    def _list_external_tasks(self, qs):
        store = self._external_store()
        agent_id = _qs_first(qs, "agentId")
        raw_limit = _qs_first(qs, "limit")
        limit = 20
        if raw_limit:
            try:
                limit = int(raw_limit)
            except (TypeError, ValueError):
                raise _extensions.ExtensionError(
                    "limit 必须是整数", "bad_limit", 400)
        tasks = store.list_tasks(agent_id, limit).get("tasks") or []
        if not isinstance(tasks, list):
            tasks = []
        return {"ok": True, "tasks": tasks}

    def _start_external_tunnel(self):
        server = getattr(self, "external_agent_server", None)
        if server is None or not bool(getattr(server, "running", False)):
            raise _extensions.ExtensionError(
                "外部 Agent 对外服务未启动",
                "external_server_not_running", 409)
        manager = getattr(self, "tunnel_manager", None)
        if manager is None:
            raise _extensions.ExtensionError(
                "公网隧道不可用", "tunnel_unavailable", 503)
        try:
            port_value = int(getattr(server, "port", 0) or 0)
        except (TypeError, ValueError):
            port_value = 0
        if port_value <= 0:
            port_value = self._external_port_value()
        status = manager.start(port_value)
        if not isinstance(status, dict):
            status = self._tunnel_status()
        url = str(status.get("url") or "").strip().rstrip("/")
        base_url = url or self._external_public_base("")
        return {
            "ok": True,
            "tunnel": status,
            "baseUrl": base_url,
            "a2a": self._external_a2a_payload(base_url),
        }

    def _stop_external_tunnel(self):
        manager = getattr(self, "tunnel_manager", None)
        if manager is not None:
            manager.stop()
        return {"ok": True, "tunnel": self._tunnel_status()}

    def _dispatch_external(self, method, parts, qs, body, request_host=""):
        if len(parts) == 2:
            if method != "GET":
                raise _method_not_allowed()
            return self._external_status_payload(request_host), 200
        if len(parts) == 3:
            action = parts[2]
            if action == "status":
                if method != "GET":
                    raise _method_not_allowed()
                return self._external_status_payload(request_host), 200
            if action == "invites":
                if method != "POST":
                    raise _method_not_allowed()
                return self._create_external_invite(
                    body, request_host), 201
            if action == "tasks":
                if method == "POST":
                    return self._create_external_task(body), 201
                if method == "GET":
                    return self._list_external_tasks(qs), 200
                raise _method_not_allowed()
            raise _extensions.ExtensionError("not found", "not_found", 404)
        if (len(parts) == 4 and parts[2] == "tunnel"
                and parts[3] in ("start", "stop")):
            if method != "POST":
                raise _method_not_allowed()
            if parts[3] == "start":
                return self._start_external_tunnel(), 200
            return self._stop_external_tunnel(), 200
        if len(parts) == 5 and parts[2] == "invites" and parts[4] == "revoke":
            if method != "POST":
                raise _method_not_allowed()
            return self._external_store().revoke_invite(parts[3]), 200
        if len(parts) == 5 and parts[2] == "agents" and parts[4] == "remove":
            if method != "POST":
                raise _method_not_allowed()
            return self._external_store().remove_agent(parts[3]), 200
        if len(parts) == 5 and parts[2] == "tasks" and parts[4] == "ack":
            if method != "POST":
                raise _method_not_allowed()
            return self._external_store().ack_task(parts[3]), 200
        raise _extensions.ExtensionError("not found", "not_found", 404)

    # ----------------------------------------------------------- workbench
    def _dispatch_workbench(self, method, parts, qs, body):
        if len(parts) >= 3 and parts[2] == "bots":
            return self._dispatch_bots(method, parts, qs, body)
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
        if action == "cleanup":
            if method != "POST":
                raise _method_not_allowed()
            if self.worktree_board is None:
                raise _extensions.ExtensionError(
                    "工作树服务暂不可用", "workbench_unavailable", 503)
            return {
                "ok": True,
                **self.worktree_board.cleanup_worktrees(body),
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
        if action in ("review", "rework"):
            if method != "POST":
                raise _method_not_allowed()
            manager = getattr(self, "rework", None)
            if manager is None:
                raise _extensions.ExtensionError(
                    "返工服务不可用", "rework_unavailable", 503)
            payload = body if isinstance(body, dict) else {}
            code_run_id = payload.get("codeRunId")
            if action == "review":
                result = manager.review(code_run_id, payload)
                return {
                    "ok": True,
                    "verdict": result.get("verdict"),
                    "rework": result.get("rework"),
                }, 200
            result = manager.request_rework(code_run_id, payload)
            return {
                "ok": True,
                "attempt": result.get("attempt"),
                "codeRunId": result.get("codeRunId", ""),
                "rework": result.get("rework"),
            }, 200
        raise _extensions.ExtensionError("not found", "not_found", 404)

    def _dispatch_bots(self, method, parts, qs, body):
        store = getattr(self, "bots", None)
        if store is None:
            raise _extensions.ExtensionError(
                "AI 同事服务暂不可用", "bots_unavailable", 503)
        rest = parts[3:]
        payload = body if isinstance(body, dict) else {}
        if not rest:
            if method == "GET":
                return {"ok": True, **store.list_bots()}, 200
            if method == "POST":
                return {"ok": True, **store.create_bot(payload)}, 201
            raise _method_not_allowed()
        if len(rest) == 1:
            if method != "GET":
                raise _method_not_allowed()
            return {"ok": True, **store.get_bot(rest[0])}, 200
        if len(rest) == 2:
            bot_id, action = rest[0], rest[1]
            if action == "runs":
                if method != "GET":
                    raise _method_not_allowed()
                raw_limit = _qs_first(qs, "limit")
                limit = 20
                if raw_limit:
                    try:
                        limit = int(raw_limit)
                    except (TypeError, ValueError):
                        limit = 20
                return {"ok": True, **store.list_runs(bot_id, limit)}, 200
            handlers = {
                "update": store.update_bot,
                "disable": lambda bid, _body: store.disable_bot(bid),
                "enable": lambda bid, _body: store.enable_bot(bid),
                "delete": store.delete_bot,
                "memory": store.write_memory,
                "bind-automation": store.bind_automation,
                "unbind-automation": store.unbind_automation,
            }
            handler = handlers.get(action)
            if handler is None:
                raise _extensions.ExtensionError("not found", "not_found", 404)
            if method != "POST":
                raise _method_not_allowed()
            return {"ok": True, **handler(bot_id, payload)}, 200
        raise _extensions.ExtensionError("not found", "not_found", 404)

    def on_pr_watch_action(self, watch, observed=None, action=None):
        if self.rework is None:
            return
        try:
            self.rework.handle_pr_action(watch, observed, action)
        except Exception:
            pass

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
