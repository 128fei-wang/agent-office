#!/usr/bin/env python3
"""Remote host registry, pairing server and scoped relay transport.

This module is deliberately independent from the HTTP bridge.  The bridge
owns request authentication and worker lifecycle; this module owns durable
host/device/session state and the small transport adapter surface used by
paired machines.

Security invariants:

* pairing codes are stored and compared as hashes;
* device poll secrets and 30-day session tokens are stored as hashes on the
  pairing server;
* public host/device/session payloads never include credentials;
* errors never echo supplied pairing codes or tokens, and :func:`redact_secrets`
  recursively removes known credentials plus credential-shaped strings.
"""
from __future__ import annotations

import datetime
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import shlex
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlparse, urlunparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

SCOPES = ("read", "supervised", "full")
SCOPE_RANK = {scope: rank for rank, scope in enumerate(SCOPES)}
TRANSPORTS = ("local", "lan", "tailscale", "ssh")
DEVICE_STATUSES = ("pending", "approved", "revoked")
SETUP_MODES = ("run", "inherit", "skip")
SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
PAIRING_CODE_TTL_SECONDS = 300
CLAIM_TTL_SECONDS = 15 * 60
MAX_RELAY_JOBS = 500

PAIRING_PREFIX = "ao_pair_"
POLL_PREFIX = "ao_poll_"
SESSION_PREFIX = "ao_sess_"

_CREDENTIAL_RE = re.compile(
    r"(?<![A-Za-z0-9_-])ao_(?:pair|poll|sess)_[A-Za-z0-9_-]{8,}")
_BEARER_RE = re.compile(
    r"(?i)\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}")
_KEY_VALUE_SECRET_RE = re.compile(
    r"(?i)([\"']?(?:--)?(?:access[_-]?token|session[_-]?token|"
    r"poll[_-]?token|pairing[_-]?token|api[_-]?key|token|secret|"
    r"password|passwd|authorization|credential)[\"']?\s*[=:]\s*)"
    r"([\"']?)([^\"'\s,;&}]+)\2")
_FLAG_SECRET_RE = re.compile(
    r"(?i)((?:--?)(?:access[_-]?token|session[_-]?token|poll[_-]?token|"
    r"pairing[_-]?token|api[_-]?key|token|secret|password|passwd|"
    r"authorization|credential)\s+)([^\s,;&]+)")
_COMMAND_SECRET_FLAG_RE = re.compile(
    r"(?i)(?:^|[\s=])(?:--?)?(?:access[_-]?token|session[_-]?token|"
    r"poll[_-]?token|pairing[_-]?token|api[_-]?key|token|secret|password|"
    r"passwd|authorization|credential)(?:=|\s|$)")
_COMMAND_ENV_SECRET_RE = re.compile(
    r"(?i)(?:^|\s)[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|"
    r"CREDENTIAL)=[^\s]+")
_SSH_ALIAS_RE = re.compile(r"[A-Za-z0-9@\[][A-Za-z0-9._:@%\[\]-]{0,252}")


class _NoRedirect(HTTPRedirectHandler):
    """Never follow redirects: bearer tokens stay on the configured host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def now_iso(timestamp=None):
    value = time.time() if timestamp is None else float(timestamp)
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(value))


def _text(value, limit=2000):
    return str(value or "").strip()[:limit]


def _token(prefix, size=24):
    return prefix + secrets.token_urlsafe(size)


def _secret_hash(value):
    return hashlib.sha256(str(value or "").encode("utf-8")).hexdigest()


def _timestamp_seconds(value):
    raw = _text(value, 120)
    if not raw:
        return 0.0
    try:
        seconds = float(raw)
        if seconds != seconds or abs(seconds) == float("inf"):
            raise ValueError("non-finite timestamp")
        return seconds
    except ValueError:
        parsed = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=datetime.timezone.utc)
        return parsed.timestamp()


def _timeout_seconds(value, default=8.0, strict=False):
    if value in (None, ""):
        return float(default)
    try:
        seconds = float(value)
    except (TypeError, ValueError):
        seconds = float("nan")
    if seconds != seconds or seconds < 0.5 or seconds > 120.0:
        if strict:
            raise RemoteHostError(
                "transport timeout must be between 0.5 and 120 seconds",
                "bad_transport_config", 400, stage="host_placement")
        return float(default)
    return seconds


def _scope(value, default="read"):
    raw = _text(value, 24).lower()
    if not raw:
        raw = default
    if raw not in SCOPE_RANK:
        raise RemoteHostError(
            "scope must be one of: " + ", ".join(SCOPES),
            "bad_scope", 400, stage="remote_auth")
    return raw


def _scope_list(values, default=("read", "supervised")):
    if values in (None, ""):
        raw = list(default)
    elif isinstance(values, str):
        raw = [part.strip() for part in values.split(",") if part.strip()]
    elif isinstance(values, (list, tuple)):
        raw = list(values)
    else:
        raise RemoteHostError("scopes must be a list or comma-separated string",
                              "bad_scope", 400, stage="remote_auth")
    out = []
    for item in raw:
        scope = _scope(item)
        if scope not in out:
            out.append(scope)
    if not out:
        raise RemoteHostError("at least one scope is required",
                              "bad_scope", 400, stage="remote_auth")
    return sorted(out, key=lambda value: SCOPE_RANK[value])


def _scope_allows(granted, required):
    return SCOPE_RANK[_scope(granted)] >= SCOPE_RANK[_scope(required)]


def _transport(value, default="lan"):
    raw = _text(value, 24).lower()
    if not raw:
        raw = default
    if raw not in TRANSPORTS:
        raise RemoteHostError(
            "transport must be one of: " + ", ".join(TRANSPORTS),
            "bad_transport", 400, stage="host_placement")
    return raw


def _transport_mode(value, default="run"):
    raw = _text(value, 24).lower()
    if not raw:
        raw = default
    if raw not in SETUP_MODES:
        raise RemoteHostError(
            "setup mode must be one of: " + ", ".join(SETUP_MODES),
            "bad_setup_mode", 400, stage="host_placement")
    return raw


def _safe_command(value):
    if value is None:
        return []
    if isinstance(value, str):
        value = _text(value, 1000)
        if not value:
            return []
        if (_CREDENTIAL_RE.search(value) or _BEARER_RE.search(value) or
                _KEY_VALUE_SECRET_RE.search(value) or
                _FLAG_SECRET_RE.search(value) or
                _COMMAND_SECRET_FLAG_RE.search(value) or
                _COMMAND_ENV_SECRET_RE.search(value)):
            raise RemoteHostError(
                "transport command must not contain credentials",
                "bad_transport_config", 400, stage="host_placement")
        try:
            parsed = shlex.split(value)
        except ValueError as exc:
            raise RemoteHostError(
                "transport command could not be parsed: " + str(exc)[:120],
                "bad_transport_config", 400, stage="host_placement")
        return parsed
    if not isinstance(value, (list, tuple)):
        raise RemoteHostError(
            "transport command must be a string or argument list",
            "bad_transport_config", 400, stage="host_placement")
    out = [_text(item, 1000) for item in value]
    out = [item for item in out if item]
    for item in out:
        if (_CREDENTIAL_RE.search(item) or _BEARER_RE.search(item) or
                _KEY_VALUE_SECRET_RE.search(item) or
                _FLAG_SECRET_RE.search(item) or
                _COMMAND_SECRET_FLAG_RE.search(item) or
                _COMMAND_ENV_SECRET_RE.search(item)):
            raise RemoteHostError(
                "transport command must not contain credentials",
                "bad_transport_config", 400, stage="host_placement")
    return out


def _loopback_host(host):
    if host in ("localhost",):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _private_or_tailnet(host):
    if _loopback_host(host):
        return True
    try:
        address = ipaddress.ip_address(host)
        return bool(address.is_private or address in ipaddress.ip_network(
            "100.64.0.0/10"))
    except ValueError:
        return host.endswith(".ts.net") or host.endswith(".local")


def _validate_endpoint(value, transport_kind="lan", required=True):
    endpoint = _text(value, 1000)
    if not endpoint:
        if required:
            raise RemoteHostError(
                "remote host endpoint is required",
                "remote_endpoint_required", 400, stage="host_placement")
        return ""
    if transport_kind == "local":
        if endpoint not in ("local", "local://bridge", "local://"):
            raise RemoteHostError(
                "local transport must use local://bridge",
                "bad_endpoint", 400, stage="host_placement")
        return "local://bridge"
    if transport_kind == "ssh":
        # SSH endpoints are host aliases, not URLs.  The actual command is
        # supplied explicitly through transportConfig.command.
        if not _SSH_ALIAS_RE.fullmatch(endpoint):
            raise RemoteHostError(
                "SSH endpoint must be a host alias without whitespace",
                "bad_endpoint", 400, stage="host_placement")
        return endpoint
    parsed = urlparse(endpoint)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise RemoteHostError(
            "remote endpoint must be an http:// or https:// URL",
            "bad_endpoint", 400, stage="host_placement")
    if parsed.username or parsed.password:
        raise RemoteHostError(
            "remote endpoint must not embed credentials",
            "bad_endpoint", 400, stage="host_placement")
    host = parsed.hostname.lower()
    if parsed.scheme == "http" and not _private_or_tailnet(host):
        raise RemoteHostError(
            "remote endpoint must use https unless it is loopback, LAN or Tailscale",
            "insecure_endpoint", 400, stage="host_placement")
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        raise RemoteHostError(
            "remote endpoint must be an origin URL without path or query",
            "bad_endpoint", 400, stage="host_placement")
    return urlunparse((parsed.scheme, parsed.netloc, "", "", "", ""))


def _transport_entry(body, default_kind="lan"):
    body = body if isinstance(body, dict) else {}
    kind = _transport(body.get("kind") or body.get("transport"), default_kind)
    if kind == "local":
        raise RemoteHostError(
            "pairing server transport cannot be local",
            "bad_transport", 400, stage="host_placement")
    endpoint = body.get("endpoint") or body.get("url") or body.get("baseUrl") or ""
    command = body.get("command") or body.get("sshCommand") or body.get("args")
    endpoint = _validate_endpoint(
        endpoint, kind, required=kind in ("lan", "tailscale"))
    command = _safe_command(command)
    if kind == "ssh" and not command:
        raise RemoteHostError(
            "SSH transport requires transportConfig.command (token travels on stdin)",
            "remote_transport_config", 400, stage="host_placement")
    entry = {
        "kind": kind,
        "endpoint": endpoint,
        "enabled": bool(body.get("enabled", True)),
    }
    if command:
        entry["command"] = command
    if body.get("timeout") is not None:
        entry["timeout"] = _timeout_seconds(
            body.get("timeout"), 8.0, strict=True)
    return entry


def redact_text(value, secrets_list=()):
    text = str(value or "")
    known = sorted({str(item) for item in secrets_list if item},
                   key=len, reverse=True)
    for secret in known:
        text = text.replace(secret, "[redacted]")
    text = _CREDENTIAL_RE.sub("[redacted]", text)
    text = _BEARER_RE.sub(lambda match: match.group(1) + "[redacted]", text)
    text = _FLAG_SECRET_RE.sub(
        lambda match: match.group(1) + "[redacted]", text)
    text = _KEY_VALUE_SECRET_RE.sub(
        lambda match: match.group(1) + match.group(2) + "[redacted]" +
        match.group(2), text)
    return text


def redact_secrets(value, secrets_list=()):
    """Recursively remove credentials from strings, keys, lists and objects."""
    known = tuple(secrets_list or ())
    if isinstance(value, str):
        return redact_text(value, known)
    if isinstance(value, list):
        return [redact_secrets(item, known) for item in value]
    if isinstance(value, tuple):
        return tuple(redact_secrets(item, known) for item in value)
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            safe_key = redact_text(key, known) if isinstance(key, str) else key
            out[safe_key] = redact_secrets(item, known)
        return out
    return value


class RemoteHostError(RuntimeError):
    def __init__(self, message, code="remote_error", status=400,
                 stage="remote", retryable=False, automatic_retry=False,
                 details=None):
        safe_message = redact_text(message)
        super().__init__(safe_message)
        self.code = str(code or "remote_error")
        self.status = int(status or 400)
        self.stage = str(stage or "remote")
        self.retryable = bool(retryable)
        self.automatic_retry = False if automatic_retry is None else bool(
            automatic_retry)
        details = dict(details or {}) if isinstance(details, dict) else {}
        details.setdefault("code", self.code)
        details.setdefault("failedStage", self.stage)
        details.setdefault("retryable", self.retryable)
        details.setdefault("automaticRetry", self.automatic_retry)
        details.setdefault(
            "retryPolicy",
            "manual_only" if self.retryable else "never")
        self.details = redact_secrets(details, [])

    def public(self):
        return {
            "error": str(self),
            "code": self.code,
            "failedStage": self.stage,
            "retryable": self.retryable,
            "automaticRetry": self.automatic_retry,
            "details": dict(self.details),
        }


def build_pairing_payload(info):
    """Build a parseable QR/URI payload for a one-time pairing code."""
    info = info if isinstance(info, dict) else {}
    query = {
        "hostId": _text(info.get("hostId"), 120),
        "name": _text(info.get("hostName") or info.get("name"), 120),
        "environment": _text(info.get("environment"), 120),
        "transport": _transport(info.get("transport"), "lan"),
        "endpoint": _text(info.get("endpoint"), 1000),
        "code": _text(info.get("code"), 300),
        "scopes": ",".join(_scope_list(info.get("scopes"),
                                        ("read", "supervised"))),
    }
    command = _safe_command(info.get("command"))
    if command:
        query["command"] = json.dumps(command, ensure_ascii=False,
                                      separators=(",", ":"))
    expires_at = _text(info.get("expiresAt"), 80)
    if not expires_at and info.get("expiresAtTs") is not None:
        try:
            expires_at = now_iso(_timestamp_seconds(info.get("expiresAtTs")))
        except (OverflowError, OSError, ValueError):
            expires_at = ""
    if expires_at:
        query["expiresAt"] = expires_at
    return "agent-office://pair?" + urlencode(query)


def parse_pairing_payload(raw, now=None, enforce_expiry=False):
    """Parse an agent-office pairing URI or JSON QR payload.

    Error messages intentionally do not echo the supplied credential.
    """
    if isinstance(raw, dict):
        data = dict(raw)
    else:
        value = _text(raw, 8000)
        if not value:
            raise RemoteHostError("pairing payload is required",
                                  "pairing_payload_invalid", 400,
                                  stage="pairing")
        if value.startswith("{"):
            try:
                data = json.loads(value)
            except ValueError:
                raise RemoteHostError("pairing payload is not valid JSON",
                                      "pairing_payload_invalid", 400,
                                      stage="pairing")
            if not isinstance(data, dict):
                raise RemoteHostError("pairing payload must be an object",
                                      "pairing_payload_invalid", 400,
                                      stage="pairing")
        else:
            parsed = urlparse(value)
            if parsed.scheme != "agent-office" or parsed.netloc != "pair":
                raise RemoteHostError(
                    "pairing payload must use agent-office://pair",
                    "pairing_payload_invalid", 400, stage="pairing")
            query = parse_qs(parsed.query, keep_blank_values=False)
            data = {key: values[0] for key, values in query.items() if values}
    code = _text(data.get("code") or data.get("pairingCode"), 300)
    if not code:
        raise RemoteHostError("pairing code is required",
                              "pairing_payload_invalid", 400, stage="pairing")
    transport = _transport(data.get("transport"), "lan")
    if transport == "local":
        raise RemoteHostError(
            "pairing payload transport cannot be local",
            "bad_transport", 400, stage="pairing")
    endpoint = _text(data.get("endpoint") or data.get("baseUrl"), 1000)
    command = data.get("command") or data.get("transportCommand") or []
    if isinstance(command, str) and command.strip().startswith("["):
        try:
            command = json.loads(command)
        except ValueError:
            raise RemoteHostError("pairing transport command is invalid",
                                  "pairing_payload_invalid", 400,
                                  stage="pairing")
    command = _safe_command(command)
    endpoint = _validate_endpoint(
        endpoint, transport, required=transport in ("lan", "tailscale"))
    if transport == "ssh" and not command:
        raise RemoteHostError(
            "SSH pairing payload is missing its transport command",
            "remote_transport_config", 400, stage="pairing")
    expires_raw = data.get("expiresAt") or data.get("expiresAtTs") or ""
    expires_ts = 0.0
    expires_at = ""
    if expires_raw:
        try:
            expires_ts = _timestamp_seconds(expires_raw)
        except (OverflowError, OSError, ValueError):
            raise RemoteHostError(
                "pairing payload expiry is invalid",
                "pairing_payload_invalid", 400, stage="pairing")
        if expires_ts > 0:
            expires_at = now_iso(expires_ts)
    if (enforce_expiry and expires_ts > 0 and
            expires_ts <= (time.time() if now is None else float(now))):
        raise RemoteHostError(
            "pairing payload has expired",
            "pairing_payload_expired", 410, stage="pairing")
    return {
        "code": code,
        "hostId": _text(data.get("hostId") or data.get("host"), 120),
        "hostName": _text(data.get("name") or data.get("hostName"), 120),
        "environment": _text(data.get("environment"), 120),
        "transport": transport,
        "endpoint": endpoint,
        "command": command,
        "scopes": _scope_list(data.get("scopes"),
                              ("read", "supervised")),
        "expiresAt": expires_at,
        "expiresAtTs": expires_ts,
    }


class HostTransport:
    """Small transport adapter used by client-to-host relay calls."""

    def __init__(self, host, timeout=8.0):
        self.host = dict(host or {})
        self.kind = _transport(self.host.get("transport"), "lan")
        self.timeout = _timeout_seconds(timeout, 8.0, strict=False)
        config = self.host.get("transportConfig")
        self.config = dict(config) if isinstance(config, dict) else {}

    def _endpoint(self):
        return _text(
            self.host.get("endpoint") or self.config.get("endpoint")
            or self.host.get("baseUrl"), 1000)

    def _http(self, method, path, payload=None, token=""):
        endpoint = _validate_endpoint(self._endpoint(), self.kind, True)
        url = endpoint.rstrip("/") + "/" + str(path or "").lstrip("/")
        headers = {"Accept": "application/json",
                   "X-Agent-Office-Transport": self.kind}
        data = None
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if token:
            headers["Authorization"] = "Bearer " + str(token)
        request = Request(url, method=method, data=data, headers=headers)
        try:
            opener = build_opener(_NoRedirect())
            with opener.open(request, timeout=self.timeout) as response:
                raw = response.read().decode("utf-8", "replace")
                try:
                    body = json.loads(raw) if raw else {}
                except ValueError:
                    raise RemoteHostError(
                        "remote host returned a non-JSON response",
                        "remote_bad_response", 502,
                        stage="remote_transport")
                if not isinstance(body, dict):
                    raise RemoteHostError(
                        "remote host returned an invalid response",
                        "remote_bad_response", 502,
                        stage="remote_transport")
                return body
        except HTTPError as exc:
            raw = ""
            try:
                raw = exc.read().decode("utf-8", "replace")
            except Exception:
                raw = ""
            try:
                body = json.loads(raw) if raw else {}
            except ValueError:
                body = {}
            if not isinstance(body, dict):
                body = {}
            code = _text(body.get("code"), 80) or "remote_http_error"
            message = redact_text(
                _text(body.get("error"), 600) or
                ("remote host returned HTTP %s" % exc.code),
                [token])
            stage = (
                _text(body.get("failedStage"), 80) or
                ("remote_auth" if exc.code in (401, 403)
                 else "remote_transport"))
            retryable = exc.code >= 500 and code not in (
                "remote_disabled", "remote_host_offline")
            details = dict(body.get("details") or {}) if isinstance(
                body.get("details"), dict) else {}
            for key in (
                    "failedStage", "retryable", "automaticRetry",
                    "retryPolicy", "remoteCode", "remoteFailure",
                    "jobId", "runId", "taskId"):
                if key in body:
                    details.setdefault(key, body.get(key))
            raise RemoteHostError(
                message, code, exc.code, stage=stage,
                retryable=retryable, automatic_retry=False,
                details=details)
        except (URLError, TimeoutError, socket.timeout, OSError) as exc:
            safe_reason = redact_text(str(exc), [token])[:200]
            raise RemoteHostError(
                "remote host is unreachable: " + safe_reason,
                "remote_host_unreachable", 503,
                stage="remote_transport", retryable=True,
                automatic_retry=False,
                details={"hostId": _text(self.host.get("id"), 120)})

    def _ssh(self, method, path, payload=None, token=""):
        command = _safe_command(
            self.config.get("command") or self.host.get("command"))
        if not command:
            raise RemoteHostError(
                "SSH transport command is not configured",
                "remote_transport_config", 400,
                stage="host_placement")
        request_payload = {
            "method": method,
            "path": "/" + str(path or "").lstrip("/"),
            "payload": payload or {},
            "token": str(token or ""),
            "endpoint": self._endpoint(),
        }
        timeout = _timeout_seconds(
            self.config.get("timeout"), self.timeout, strict=False)
        try:
            result = subprocess.run(
                command, input=json.dumps(request_payload, ensure_ascii=False),
                capture_output=True, text=True, timeout=timeout,
                check=False)
        except subprocess.TimeoutExpired:
            raise RemoteHostError(
                "SSH transport timed out",
                "remote_host_unreachable", 503,
                stage="remote_transport", retryable=True,
                automatic_retry=False,
                details={"hostId": _text(self.host.get("id"), 120)})
        except OSError as exc:
            raise RemoteHostError(
                "SSH transport could not start: " +
                redact_text(str(exc), [token])[:200],
                "remote_host_unreachable", 503,
                stage="remote_transport", retryable=True,
                automatic_retry=False,
                details={"hostId": _text(self.host.get("id"), 120)})
        raw = str(result.stdout or "")
        try:
            envelope = json.loads(raw) if raw.strip() else {}
        except ValueError:
            envelope = {}
        if not isinstance(envelope, dict):
            envelope = {}
        if result.returncode != 0:
            raise RemoteHostError(
                "SSH transport failed with exit code %s" % result.returncode,
                "remote_host_unreachable", 503,
                stage="remote_transport", retryable=True,
                automatic_retry=False,
                details={"hostId": _text(self.host.get("id"), 120)})
        status = int(envelope.get("status") or 200)
        body = envelope.get("body")
        if not isinstance(body, dict):
            body = {}
        if status >= 400:
            code = _text(body.get("code"), 80) or "remote_http_error"
            raise RemoteHostError(
                redact_text(
                    _text(body.get("error"), 600) or
                    ("remote host returned HTTP %s" % status), [token]),
                code, status,
                stage="remote_auth" if status in (401, 403)
                      else "remote_transport",
                retryable=status >= 500 and code != "remote_disabled",
                automatic_retry=False,
                details=redact_secrets(
                    body.get("details") if isinstance(
                        body.get("details"), dict) else {}, [token]))
        return body

    def request(self, method, path, payload=None, token="",
                required_scope="read"):
        if self.kind == "local":
            raise RemoteHostError("local transport does not use the network",
                                  "bad_transport", 400, stage="host_placement")
        if self.kind == "ssh":
            return self._ssh(method, path, payload, token)
        return self._http(method, path, payload, token)


class HostStore:
    """Durable host registry, pairing server and scoped session store."""

    def __init__(self, path, now=None, default_enabled=False,
                 host_name="", host_id=""):
        self.path = Path(path)
        self.now = now or time.time
        self.lock = threading.RLock()
        self._save_version = 0
        self.data = self._load(default_enabled, host_name, host_id)

    # ------------------------------------------------------------- storage
    def _empty(self, default_enabled=False, host_name="", host_id=""):
        current = self.now()
        return {
            "version": 1,
            "server": {
                "enabled": bool(default_enabled),
                "hostId": _text(host_id, 120) or ("host-" + secrets.token_hex(6)),
                "name": _text(host_name, 120) or socket.gethostname() or "Agent Office host",
                "environment": "",
                "transports": [],
                "createdAt": now_iso(current),
                "updatedAt": now_iso(current),
            },
            "pairingCodes": [],
            "devices": [],
            "sessions": [],
            "hosts": [],
            "pendingPairings": [],
            "projectSetups": {},
            "relayJobs": {},
        }

    def _load(self, default_enabled, host_name, host_id):
        try:
            raw = json.loads(self.path.read_text("utf-8"))
        except (OSError, ValueError):
            raw = None
        out = self._empty(default_enabled, host_name, host_id)
        if not isinstance(raw, dict):
            return out
        for key in out:
            if key in raw and isinstance(raw[key], type(out[key])):
                out[key] = raw[key]
        server = out.setdefault("server", {})
        for key, value in self._empty(
                default_enabled, host_name, host_id)["server"].items():
            server.setdefault(key, value)
        if not isinstance(server.get("transports"), list):
            server["transports"] = []
        return out

    def _save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            os.chmod(self.path.parent, 0o700)
        except OSError:
            pass
        with self.lock:
            self._save_version += 1
            version = self._save_version
            payload = json.dumps(self.data, ensure_ascii=False, indent=2)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(self.path.parent), prefix=".remote-hosts-", suffix=".json")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            with self.lock:
                if version != self._save_version:
                    os.unlink(tmp_name)
                    return
                os.replace(tmp_name, self.path)
            try:
                os.chmod(self.path, 0o600)
            except OSError:
                pass
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    # --------------------------------------------------------------- public
    def server_public(self):
        with self.lock:
            server = dict(self.data.get("server") or {})
            return redact_secrets({
                "enabled": bool(server.get("enabled")),
                "hostId": server.get("hostId") or "",
                "name": server.get("name") or "",
                "environment": server.get("environment") or "",
                "transports": [
                    {
                        "kind": row.get("kind") or "",
                        "endpoint": row.get("endpoint") or "",
                        "enabled": bool(row.get("enabled", True)),
                        "configured": bool(row.get("command") or row.get("endpoint")),
                    }
                    for row in (server.get("transports") or [])
                    if isinstance(row, dict)
                ],
                "pairingEnabled": bool(server.get("enabled")),
                "createdAt": server.get("createdAt") or "",
                "updatedAt": server.get("updatedAt") or "",
            })

    def local_host(self):
        return {
            "id": "local",
            "name": "This machine",
            "environment": "local",
            "kind": "local",
            "transport": "local",
            "endpoint": "local://bridge",
            "status": "online",
            "scope": "full",
            "scopes": list(SCOPES),
            "authorized": True,
            "isLocal": True,
            "enabled": True,
            "lastSeenAt": "",
            "lastCheckedAt": "",
            "lastError": "",
            "createdAt": "",
            "updatedAt": "",
        }

    def _public_host(self, row):
        row = row if isinstance(row, dict) else {}
        return redact_secrets({
            "id": row.get("id") or row.get("hostId") or "",
            "name": row.get("name") or "",
            "environment": row.get("environment") or row.get("id") or "",
            "kind": row.get("kind") or "paired",
            "transport": row.get("transport") or "lan",
            "endpoint": row.get("endpoint") or row.get("baseUrl") or "",
            "status": row.get("status") or "offline",
            "scope": row.get("scope") or "read",
            "scopes": list(SCOPES),
            "authorized": bool(row.get("authorized", True)),
            "isLocal": False,
            "enabled": bool(row.get("enabled", True)),
            "lastSeenAt": row.get("lastSeenAt") or "",
            "lastCheckedAt": row.get("lastCheckedAt") or "",
            "lastError": row.get("lastError") or "",
            "createdAt": row.get("createdAt") or "",
            "updatedAt": row.get("updatedAt") or "",
        })

    def _public_pairing(self, pairing):
        pairing = pairing if isinstance(pairing, dict) else {}
        return redact_secrets({
            "id": pairing.get("id") or "",
            "deviceId": pairing.get("deviceId") or "",
            "hostId": pairing.get("hostId") or "",
            "hostName": pairing.get("hostName") or "",
            "environment": pairing.get("environment") or "",
            "transport": pairing.get("transport") or "",
            "endpoint": pairing.get("endpoint") or "",
            "scope": pairing.get("scope") or "",
            "status": pairing.get("status") or "pending",
            "approvalRequired": pairing.get("status") == "pending",
            "createdAt": pairing.get("createdAt") or "",
            "expiresAt": pairing.get("pollExpiresAt") or "",
        })

    def secret_values(self):
        """Return all plaintext credentials held by this local registry."""
        values = []
        with self.lock:
            for row in self.data.get("hosts") or []:
                token = row.get("token") or row.get("sessionToken")
                if token:
                    values.append(str(token))
            for row in self.data.get("pendingPairings") or []:
                token = row.get("pollToken")
                if token:
                    values.append(str(token))
        return values

    def server_secret_values(self):
        """Return known credential-shaped values plus stored hashes for tests."""
        values = list(self.secret_values())
        with self.lock:
            for row in self.data.get("sessions") or []:
                if row.get("tokenHash"):
                    values.append(str(row.get("tokenHash")))
            for row in self.data.get("devices") or []:
                if row.get("pollHash"):
                    values.append(str(row.get("pollHash")))
            for row in self.data.get("pairingCodes") or []:
                if row.get("codeHash"):
                    values.append(str(row.get("codeHash")))
        return values

    # ---------------------------------------------------------- server config
    def configure_server(self, body=None, default_endpoint=""):
        body = body if isinstance(body, dict) else {}
        with self.lock:
            server = self.data.setdefault("server", {})
            if "enabled" in body:
                server["enabled"] = bool(body.get("enabled"))
            if body.get("name") is not None:
                server["name"] = _text(body.get("name"), 120) or server.get("name")
            if body.get("environment") is not None:
                env = _text(body.get("environment"), 120)
                if env.lower() == "local":
                    raise RemoteHostError(
                        "environment 'local' is reserved for this machine",
                        "environment_reserved", 400,
                        stage="host_placement")
                server["environment"] = env
            raw_transports = body.get("transports")
            if isinstance(raw_transports, list):
                server["transports"] = [
                    _transport_entry(row or {}, "lan")
                    for row in raw_transports
                ]
            elif body.get("transport") or body.get("endpoint"):
                server["transports"] = [_transport_entry(body, "lan")]
            elif (server.get("enabled") and not server.get("transports") and
                  default_endpoint):
                server["transports"] = [{
                    "kind": "lan",
                    "endpoint": _validate_endpoint(default_endpoint, "lan", True),
                    "enabled": True,
                }]
            server["updatedAt"] = now_iso(self.now())
            self._save()
            return self.server_public()

    def _require_pairing_enabled(self):
        if not bool((self.data.get("server") or {}).get("enabled")):
            raise RemoteHostError(
                "remote pairing server is disabled; enable it explicitly first",
                "remote_disabled", 503, stage="remote_transport",
                retryable=False, automatic_retry=False)

    def _choose_transport(self, requested="", endpoint="", command=None,
                          default_endpoint=""):
        server = self.data.get("server") or {}
        configured = [
            row for row in (server.get("transports") or [])
            if isinstance(row, dict) and row.get("enabled", True)
        ]
        if requested or endpoint:
            kind = _transport(requested or (
                configured[0].get("kind") if configured else "lan"))
            if kind == "local":
                raise RemoteHostError(
                    "pairing transport cannot be local",
                    "bad_transport", 400, stage="host_placement")
            chosen = next(
                (row for row in configured if row.get("kind") == kind), {})
            chosen_endpoint = (
                endpoint or chosen.get("endpoint") or
                (default_endpoint if kind in ("lan", "tailscale") else ""))
            selected = {
                "kind": kind,
                "endpoint": chosen_endpoint,
                "command": _safe_command(command) if command is not None
                           else chosen.get("command") or [],
                "enabled": True,
            }
            selected["endpoint"] = _validate_endpoint(
                selected["endpoint"], kind,
                required=kind in ("lan", "tailscale"))
            if kind == "ssh" and not selected["command"]:
                raise RemoteHostError(
                    "SSH pairing requires a configured command",
                    "remote_transport_config", 400,
                    stage="host_placement")
            return selected
        if not configured:
            if default_endpoint:
                selected = {
                    "kind": "lan",
                    "endpoint": _validate_endpoint(
                        default_endpoint, "lan", True),
                    "command": [],
                    "enabled": True,
                }
                return selected
            raise RemoteHostError(
                "no transport endpoint is configured for pairing",
                "remote_transport_config", 400,
                stage="host_placement")
        row = configured[0]
        kind = _transport(row.get("kind"), "lan")
        if kind == "local":
            raise RemoteHostError(
                "pairing transport cannot be local",
                "bad_transport", 400, stage="host_placement")
        endpoint_value = _validate_endpoint(
            row.get("endpoint"), kind, required=kind in ("lan", "tailscale"))
        return {
            "kind": kind,
            "endpoint": endpoint_value,
            "command": list(row.get("command") or []),
            "enabled": True,
        }

    # ------------------------------------------------------------- pairing
    def issue_pairing_code(self, body=None, default_endpoint=""):
        body = body if isinstance(body, dict) else {}
        with self.lock:
            self._require_pairing_enabled()
            server = self.data.get("server") or {}
            scopes = _scope_list(
                body.get("allowedScopes") or body.get("scopes"),
                ("read", "supervised"))
            try:
                ttl = float(body.get("expiresIn") or body.get("ttlSeconds") or
                            PAIRING_CODE_TTL_SECONDS)
            except (TypeError, ValueError):
                raise RemoteHostError(
                    "pairing code TTL must be a number of seconds",
                    "bad_pairing_ttl", 400, stage="pairing")
            ttl = max(1.0, min(3600.0, ttl))
            selected = self._choose_transport(
                body.get("transport"), body.get("endpoint"),
                body.get("command"), default_endpoint=default_endpoint)
            code = _token(PAIRING_PREFIX, 18)
            now = self.now()
            row = {
                "id": "paircode-" + secrets.token_hex(5),
                "codeHash": _secret_hash(code),
                "hostId": server.get("hostId") or "",
                "hostName": server.get("name") or "Agent Office host",
                "environment": _text(
                    body.get("environment") or server.get("environment"), 120),
                "transport": selected["kind"],
                "endpoint": selected.get("endpoint") or "",
                "command": selected.get("command") or [],
                "allowedScopes": scopes,
                "createdAt": now_iso(now),
                "expiresAt": now_iso(now + ttl),
                "expiresAtTs": now + ttl,
                "usedAt": "",
                "usedByDeviceId": "",
            }
            self.data.setdefault("pairingCodes", []).append(row)
            codes = self.data["pairingCodes"]
            if len(codes) > 100:
                self.data["pairingCodes"] = codes[-100:]
            payload = build_pairing_payload({
                "hostId": row["hostId"],
                "hostName": row["hostName"],
                "environment": row["environment"],
                "transport": row["transport"],
                "endpoint": row["endpoint"],
                "command": row["command"],
                "code": code,
                "scopes": scopes,
                "expiresAt": row["expiresAt"],
            })
            self._save()
            return {
                "ok": True,
                "code": code,
                "qrPayload": payload,
                "pairingUri": payload,
                "transport": row["transport"],
                "endpoint": row["endpoint"],
                "scopes": scopes,
                "expiresAt": row["expiresAt"],
                "host": {
                    "id": row["hostId"],
                    "name": row["hostName"],
                    "environment": row["environment"],
                    "transport": row["transport"],
                    "endpoint": row["endpoint"],
                },
            }

    def _find_pairing_code(self, code_hash):
        for row in self.data.get("pairingCodes") or []:
            if hmac.compare_digest(str(row.get("codeHash") or ""), code_hash):
                return row
        return None

    def claim_pairing_code(self, body=None):
        body = body if isinstance(body, dict) else {}
        raw_payload = body.get("qrPayload") or body.get("pairingUri")
        if raw_payload:
            parsed = parse_pairing_payload(raw_payload)
            code = parsed.get("code") or ""
        else:
            code = _text(body.get("code") or body.get("pairingCode"), 300)
            if not code:
                raise RemoteHostError(
                    "pairing code is required",
                    "pairing_payload_invalid", 400, stage="pairing")
        with self.lock:
            self._require_pairing_enabled()
            now = self.now()
            row = self._find_pairing_code(_secret_hash(code))
            if not row:
                raise RemoteHostError(
                    "pairing code is invalid",
                    "pairing_code_invalid", 403, stage="pairing")
            if row.get("usedAt"):
                raise RemoteHostError(
                    "pairing code has already been used",
                    "pairing_code_used", 410, stage="pairing")
            if float(row.get("expiresAtTs") or 0) <= now:
                raise RemoteHostError(
                    "pairing code has expired",
                    "pairing_code_expired", 410, stage="pairing")
            requested = _scope(
                body.get("requestedScope") or body.get("scope"),
                "supervised")
            allowed = list(row.get("allowedScopes") or [])
            if requested not in allowed:
                raise RemoteHostError(
                    "requested scope is not allowed by this pairing code",
                    "remote_scope_denied", 403, stage="remote_auth",
                    details={"requiredScope": requested,
                             "allowedScopes": allowed})
            device_name = _text(
                body.get("deviceName") or body.get("name"), 100
            ) or "Remote device"
            poll_token = _token(POLL_PREFIX, 24)
            device = {
                "id": "device-" + secrets.token_hex(6),
                "name": device_name,
                "fingerprintHash": _secret_hash(body.get("deviceFingerprint"))
                if body.get("deviceFingerprint") else "",
                "requestedScope": requested,
                "allowedScopes": allowed,
                "status": "pending",
                "grantedScope": "",
                "pollHash": _secret_hash(poll_token),
                "pollExpiresAt": now_iso(now + CLAIM_TTL_SECONDS),
                "pollExpiresAtTs": now + CLAIM_TTL_SECONDS,
                "createdAt": now_iso(now),
                "updatedAt": now_iso(now),
                "approvedAt": "",
                "revokedAt": "",
            }
            row["usedAt"] = now_iso(now)
            row["usedByDeviceId"] = device["id"]
            self.data.setdefault("devices", []).append(device)
            self._save()
            return {
                "ok": True,
                "deviceId": device["id"],
                "device": self._public_device(device),
                "status": "pending",
                "approvalRequired": True,
                "pollToken": poll_token,
                "expiresAt": device["pollExpiresAt"],
                "host": {
                    "id": row.get("hostId") or "",
                    "name": row.get("hostName") or "",
                    "environment": row.get("environment") or "",
                    "transport": row.get("transport") or "",
                    "endpoint": row.get("endpoint") or "",
                },
            }

    def _public_device(self, device):
        device = device if isinstance(device, dict) else {}
        return redact_secrets({
            "id": device.get("id") or "",
            "name": device.get("name") or "",
            "status": device.get("status") or "pending",
            "requestedScope": device.get("requestedScope") or "",
            "allowedScopes": list(device.get("allowedScopes") or []),
            "grantedScope": device.get("grantedScope") or "",
            "createdAt": device.get("createdAt") or "",
            "updatedAt": device.get("updatedAt") or "",
            "approvedAt": device.get("approvedAt") or "",
            "revokedAt": device.get("revokedAt") or "",
            "claimExpiresAt": device.get("pollExpiresAt") or "",
        })

    def _find_device(self, device_id):
        for row in self.data.get("devices") or []:
            if str(row.get("id") or "") == str(device_id or ""):
                return row
        return None

    def _authenticate_claim(self, body):
        body = body if isinstance(body, dict) else {}
        device_id = _text(body.get("deviceId"), 120)
        poll_token = _text(
            body.get("pollToken") or body.get("claimSecret"), 300)
        device = self._find_device(device_id)
        if not device or not poll_token or not hmac.compare_digest(
                str(device.get("pollHash") or ""), _secret_hash(poll_token)):
            raise RemoteHostError(
                "device pairing claim is unauthorized",
                "remote_unauthorized", 401, stage="remote_auth")
        if device.get("status") == "revoked":
            raise RemoteHostError(
                "device pairing claim was revoked",
                "device_revoked", 403, stage="remote_auth")
        if float(device.get("pollExpiresAtTs") or 0) <= self.now():
            raise RemoteHostError(
                "device pairing claim has expired",
                "claim_expired", 410, stage="pairing")
        return device

    def claim_status(self, body=None):
        body = body if isinstance(body, dict) else {}
        with self.lock:
            self._require_pairing_enabled()
            device = self._authenticate_claim(body)
            return {
                "ok": True,
                "status": device.get("status") or "pending",
                "device": self._public_device(device),
            }

    def approve_device(self, device_id, body=None):
        body = body if isinstance(body, dict) else {}
        with self.lock:
            device = self._find_device(device_id)
            if not device:
                raise RemoteHostError(
                    "device not found", "device_not_found", 404,
                    stage="pairing")
            if device.get("status") == "revoked":
                raise RemoteHostError(
                    "revoked device cannot be approved",
                    "device_revoked", 409, stage="pairing")
            if float(device.get("pollExpiresAtTs") or 0) <= self.now():
                raise RemoteHostError(
                    "pairing claim has expired",
                    "claim_expired", 410, stage="pairing")
            scope = _scope(
                body.get("scope") or device.get("requestedScope"),
                "supervised")
            allowed = list(device.get("allowedScopes") or [])
            if scope not in allowed or SCOPE_RANK[scope] > SCOPE_RANK[
                    device.get("requestedScope") or "read"]:
                raise RemoteHostError(
                    "approved scope cannot exceed the pairing request",
                    "remote_scope_denied", 403, stage="remote_auth",
                    details={"requiredScope": scope,
                             "allowedScopes": allowed,
                             "requestedScope": device.get("requestedScope")})
            now = self.now()
            device["status"] = "approved"
            device["grantedScope"] = scope
            device["approvedAt"] = now_iso(now)
            device["updatedAt"] = now_iso(now)
            self._save()
            return self._public_device(device)

    def revoke_device(self, device_id, reason=""):
        with self.lock:
            device = self._find_device(device_id)
            if not device:
                raise RemoteHostError(
                    "device not found", "device_not_found", 404,
                    stage="pairing")
            now = self.now()
            device["status"] = "revoked"
            device["revokedAt"] = now_iso(now)
            device["updatedAt"] = now_iso(now)
            device["revokeReason"] = _text(reason, 200)
            for session in self.data.get("sessions") or []:
                if session.get("deviceId") == device_id and not session.get(
                        "revokedAt"):
                    session["revokedAt"] = now_iso(now)
                    session["updatedAt"] = now_iso(now)
            self._save()
            return self._public_device(device)

    def list_devices(self):
        with self.lock:
            rows = [self._public_device(row)
                    for row in self.data.get("devices") or []]
            rows.sort(key=lambda row: row.get("createdAt") or "", reverse=True)
            return rows

    def admin_status(self):
        """Public maintenance snapshot available only to full-scope tokens."""
        with self.lock:
            return redact_secrets({
                "server": self.server_public(),
                "devices": self.list_devices(),
                "hostCount": len(self.data.get("hosts") or []),
                "pendingPairingCount": len(
                    self.data.get("pendingPairings") or []),
                "relayJobCount": len(self.data.get("relayJobs") or {}),
            })

    def exchange_session(self, body=None):
        body = body if isinstance(body, dict) else {}
        with self.lock:
            self._require_pairing_enabled()
            device = self._authenticate_claim(body)
            if device.get("status") == "pending":
                raise RemoteHostError(
                    "device approval is still pending",
                    "device_pending", 409, stage="pairing",
                    details={"deviceId": device.get("id") or ""})
            if device.get("status") != "approved":
                raise RemoteHostError(
                    "device is not approved",
                    "device_revoked", 403, stage="remote_auth")
            scope = _scope(device.get("grantedScope"), "read")
            now = self.now()
            for row in self.data.get("sessions") or []:
                if row.get("deviceId") == device.get("id") and not row.get(
                        "revokedAt"):
                    row["revokedAt"] = now_iso(now)
                    row["updatedAt"] = now_iso(now)
            raw = _token(SESSION_PREFIX, 32)
            session = {
                "id": "session-" + secrets.token_hex(6),
                "deviceId": device.get("id") or "",
                "tokenHash": _secret_hash(raw),
                "scope": scope,
                "createdAt": now_iso(now),
                "createdAtTs": now,
                "lastUsedAt": now_iso(now),
                "lastUsedTs": now,
                "expiresAt": now_iso(now + SESSION_TTL_SECONDS),
                "expiresAtTs": now + SESSION_TTL_SECONDS,
                "revokedAt": "",
                "updatedAt": now_iso(now),
            }
            self.data.setdefault("sessions", []).append(session)
            sessions = self.data["sessions"]
            if len(sessions) > 500:
                self.data["sessions"] = sessions[-500:]
            self._save()
            return {
                "ok": True,
                "status": "approved",
                "sessionToken": raw,
                "tokenType": "Bearer",
                "scope": scope,
                "expiresAt": session["expiresAt"],
                "expiresInSeconds": SESSION_TTL_SECONDS,
                "device": self._public_device(device),
                "host": self.server_public(),
            }

    def authenticate_session(self, raw_token, required_scope="read"):
        token = _text(raw_token, 500)
        required = _scope(required_scope, "read")
        if not token:
            raise RemoteHostError(
                "remote session token is required",
                "remote_unauthorized", 401, stage="remote_auth")
        with self.lock:
            self._require_pairing_enabled()
            token_hash = _secret_hash(token)
            session = None
            for row in self.data.get("sessions") or []:
                if hmac.compare_digest(
                        str(row.get("tokenHash") or ""), token_hash):
                    session = row
                    break
            if not session:
                raise RemoteHostError(
                    "remote session token is invalid",
                    "remote_unauthorized", 401, stage="remote_auth")
            now = self.now()
            if session.get("revokedAt"):
                raise RemoteHostError(
                    "remote session was revoked",
                    "remote_session_revoked", 403, stage="remote_auth")
            if float(session.get("expiresAtTs") or 0) <= now:
                session["revokedAt"] = now_iso(now)
                session["updatedAt"] = now_iso(now)
                self._save()
                raise RemoteHostError(
                    "remote session has expired",
                    "remote_session_expired", 401, stage="remote_auth")
            device = self._find_device(session.get("deviceId") or "")
            if not device or device.get("status") != "approved":
                raise RemoteHostError(
                    "remote device is no longer approved",
                    "remote_session_revoked", 403, stage="remote_auth")
            granted = session.get("scope") or "read"
            if not _scope_allows(granted, required):
                raise RemoteHostError(
                    "remote token scope '%s' cannot perform '%s'" % (
                        granted, required),
                    "remote_scope_denied", 403, stage="remote_auth",
                    details={"requiredScope": required,
                             "grantedScope": granted,
                             "scopes": list(SCOPES)})
            if now - float(session.get("lastUsedTs") or 0) >= 60:
                session["lastUsedAt"] = now_iso(now)
                session["lastUsedTs"] = now
                session["updatedAt"] = now_iso(now)
                self._save()
            return {
                "sessionId": session.get("id") or "",
                "deviceId": session.get("deviceId") or "",
                "deviceName": device.get("name") or "",
                "scope": granted,
                "requiredScope": required,
                "createdAt": session.get("createdAt") or "",
                "lastUsedAt": session.get("lastUsedAt") or "",
                "expiresAt": session.get("expiresAt") or "",
            }

    # -------------------------------------------------------------- clients
    def _find_host(self, identifier):
        ident = _text(identifier, 160)
        if not ident:
            return None
        for row in self.data.get("hosts") or []:
            if str(row.get("id") or "") == ident:
                return row
        lowered = ident.lower()
        env_matches = [
            row for row in self.data.get("hosts") or []
            if str(row.get("environment") or "").lower() == lowered]
        if len(env_matches) == 1:
            return env_matches[0]
        if len(env_matches) > 1:
            raise RemoteHostError(
                "host environment selector is ambiguous",
                "environment_conflict", 409, stage="host_placement",
                details={"hostIds": [
                    str(row.get("id") or "") for row in env_matches]})
        name_matches = [
            row for row in self.data.get("hosts") or []
            if str(row.get("name") or "").lower() == lowered]
        if len(name_matches) == 1:
            return name_matches[0]
        if len(name_matches) > 1:
            raise RemoteHostError(
                "host name selector is ambiguous",
                "host_ambiguous", 409, stage="host_placement",
                details={"hostIds": [
                    str(row.get("id") or "") for row in name_matches]})
        return None

    def _find_host_exact_id(self, host_id):
        ident = _text(host_id, 160)
        for row in self.data.get("hosts") or []:
            if str(row.get("id") or "") == ident:
                return row
        return None

    def _validate_environment(self, value):
        env = _text(value, 120)
        if env.lower() in ("local", "local:default"):
            raise RemoteHostError(
                "environment 'local' is reserved for this machine",
                "environment_reserved", 400, stage="host_placement")
        return env

    def register_host(self, body=None):
        body = body if isinstance(body, dict) else {}
        token = _text(
            body.get("sessionToken") or body.get("token"), 500)
        if not token:
            raise RemoteHostError(
                "a paired session token is required",
                "remote_unauthorized", 400, stage="remote_auth")
        kind = _transport(body.get("transport"), "lan")
        if kind == "local":
            raise RemoteHostError(
                "remote host registration cannot use local transport",
                "bad_transport", 400, stage="host_placement")
        config = body.get("transportConfig")
        config = dict(config) if isinstance(config, dict) else {}
        if body.get("command") is not None and "command" not in config:
            config["command"] = body.get("command")
        if config.get("command") is not None:
            config["command"] = _safe_command(config.get("command"))
        if body.get("timeout") is not None and "timeout" not in config:
            config["timeout"] = body.get("timeout")
        if config.get("timeout") is not None:
            config["timeout"] = _timeout_seconds(
                config.get("timeout"), 8.0, strict=True)
        if kind == "ssh":
            config["command"] = _safe_command(config.get("command"))
            if not config["command"]:
                raise RemoteHostError(
                    "SSH host requires transportConfig.command",
                    "remote_transport_config", 400,
                    stage="host_placement")
        endpoint = _validate_endpoint(
            body.get("endpoint") or body.get("baseUrl") or config.get("endpoint"),
            kind, required=kind in ("lan", "tailscale"))
        scope = _scope(body.get("scope"), "supervised")
        host_id = _text(
            body.get("hostId") or body.get("id"), 120
        ) or ("host-" + secrets.token_hex(6))
        if host_id.lower() == "local":
            raise RemoteHostError(
                "host id 'local' is reserved", "environment_reserved", 400,
                stage="host_placement")
        environment = self._validate_environment(
            body.get("environment") or host_id)
        with self.lock:
            duplicate = next((
                row for row in self.data.get("hosts") or []
                if str(row.get("id") or "") != host_id and
                str(row.get("environment") or "").lower() ==
                environment.lower()), None)
            if duplicate:
                raise RemoteHostError(
                    "host environment is already assigned to " +
                    str(duplicate.get("id") or ""),
                    "environment_conflict", 409, stage="host_placement")
        now = now_iso(self.now())
        manual_offline = bool(body.get("offline")) or str(
            body.get("status") or "").lower() == "offline"
        status = "offline" if manual_offline else "online"
        existing_row = self._find_host_exact_id(host_id) or {}
        row = dict(existing_row)
        row.update({
            "id": host_id,
            "name": _text(body.get("name"), 120) or row.get("name") or host_id,
            "environment": environment,
            "kind": _text(body.get("kind"), 40) or row.get("kind") or "paired",
            "transport": kind,
            "endpoint": endpoint,
            "transportConfig": config,
            "token": token,
            "scope": scope,
            "enabled": bool(body.get("enabled", True)),
            "status": status,
            "authorized": bool(body.get("authorized", True)),
            "manualOffline": manual_offline,
            "lastSeenAt": row.get("lastSeenAt") or "",
            "lastCheckedAt": row.get("lastCheckedAt") or "",
            "lastError": "",
            "createdAt": row.get("createdAt") or now,
            "updatedAt": now,
        })
        with self.lock:
            rows = self.data.setdefault("hosts", [])
            existing = next(
                (i for i, item in enumerate(rows)
                 if item.get("id") == host_id), None)
            if existing is None:
                rows.append(row)
            else:
                rows[existing] = row
            self._save()
            return self._public_host(row)

    def update_host(self, host_id, body=None):
        body = body if isinstance(body, dict) else {}
        with self.lock:
            row = self._find_host(host_id)
            if not row:
                raise RemoteHostError(
                    "host not found", "host_not_found", 404,
                    stage="host_placement")
            if "name" in body:
                row["name"] = _text(body.get("name"), 120) or row.get("name")
            if "environment" in body:
                environment = self._validate_environment(
                    body.get("environment"))
                duplicate = next((
                    item for item in self.data.get("hosts") or []
                    if item.get("id") != row.get("id") and
                    str(item.get("environment") or "").lower() ==
                    environment.lower()), None)
                if duplicate:
                    raise RemoteHostError(
                        "host environment is already assigned to " +
                        str(duplicate.get("id") or ""),
                        "environment_conflict", 409,
                        stage="host_placement")
                row["environment"] = environment
            if "scope" in body:
                row["scope"] = _scope(body.get("scope"), row.get("scope") or "read")
            if "token" in body or "sessionToken" in body:
                token = _text(
                    body.get("sessionToken") or body.get("token"), 500)
                if not token:
                    raise RemoteHostError(
                        "session token cannot be empty",
                        "remote_unauthorized", 400, stage="remote_auth")
                row["token"] = token
                row["authorized"] = True
                row["lastError"] = ""
                if not row.get("manualOffline"):
                    row["status"] = "online"
            if "transport" in body or "endpoint" in body or (
                    "transportConfig" in body or "command" in body or
                    "timeout" in body):
                kind = _transport(
                    body.get("transport") or row.get("transport"), "lan")
                config = body.get("transportConfig")
                config = (dict(config) if isinstance(config, dict)
                          else dict(row.get("transportConfig") or {}))
                if "command" in body:
                    config["command"] = _safe_command(body.get("command"))
                elif config.get("command") is not None:
                    config["command"] = _safe_command(config.get("command"))
                if "timeout" in body:
                    config["timeout"] = _timeout_seconds(
                        body.get("timeout"), 8.0, strict=True)
                elif config.get("timeout") is not None:
                    config["timeout"] = _timeout_seconds(
                        config.get("timeout"), 8.0, strict=True)
                endpoint = _validate_endpoint(
                    body.get("endpoint") or row.get("endpoint"),
                    kind, required=kind in ("lan", "tailscale"))
                if kind == "ssh" and not config.get("command"):
                    raise RemoteHostError(
                        "SSH host requires transportConfig.command",
                        "remote_transport_config", 400,
                        stage="host_placement")
                row["transport"] = kind
                row["endpoint"] = endpoint
                row["transportConfig"] = config
            if "offline" in body:
                row["manualOffline"] = bool(body.get("offline"))
                row["status"] = "offline" if row["manualOffline"] else "online"
                if not row["manualOffline"]:
                    row["lastError"] = ""
            if "status" in body:
                status = _text(body.get("status"), 24).lower()
                if status not in ("online", "offline", "unauthorized"):
                    raise RemoteHostError(
                        "host status must be online, offline or unauthorized",
                        "bad_host_status", 400, stage="host_placement")
                row["status"] = status
                row["manualOffline"] = status == "offline"
                row["authorized"] = status != "unauthorized"
            if "enabled" in body:
                row["enabled"] = bool(body.get("enabled"))
            row["updatedAt"] = now_iso(self.now())
            self._save()
            return self._public_host(row)

    def remove_host(self, host_id):
        with self.lock:
            row = self._find_host(host_id)
            if not row:
                return False
            self.data["hosts"] = [
                item for item in self.data.get("hosts") or []
                if item.get("id") != row.get("id")]
            self.data["pendingPairings"] = [
                item for item in self.data.get("pendingPairings") or []
                if item.get("hostId") != row.get("id")]
            self._save()
            return True

    def list_hosts(self):
        with self.lock:
            rows = [self.local_host()]
            rows.extend(self._public_host(row)
                        for row in self.data.get("hosts") or [])
            return rows

    def host_detail(self, identifier):
        if str(identifier or "").strip().lower() in (
                "", "local", "local:default"):
            host = self.local_host()
        else:
            with self.lock:
                row = self._find_host(identifier)
                if not row:
                    raise RemoteHostError(
                        "host not found", "host_not_found", 404,
                        stage="host_placement")
                host = self._public_host(row)
        host["setups"] = self.list_project_setups(host_id=host["id"])
        return host

    def _resolve_row(self, identifier, error=True):
        ident = _text(identifier, 160)
        if ident.lower() in ("", "local", "local:default"):
            return None
        row = self._find_host(ident)
        if not row and ident.lower() in ("this", "self", "localhost"):
            return None
        if not row:
            if error:
                raise RemoteHostError(
                    "host not found: " + ident,
                    "host_not_found", 404, stage="host_placement")
            return None
        return row

    def _check_scope(self, row, required_scope):
        required = _scope(required_scope, "read")
        granted = _scope(row.get("scope"), "read")
        if not _scope_allows(granted, required):
            raise RemoteHostError(
                "host token scope '%s' cannot perform '%s'" % (
                    granted, required),
                "remote_scope_denied", 403, stage="remote_auth",
                retryable=False, automatic_retry=False,
                details={"hostId": row.get("id") or "",
                         "requiredScope": required,
                         "grantedScope": granted})

    def _host_connection(self, row):
        config = dict(row.get("transportConfig") or {})
        return {
            "id": row.get("id"),
            "name": row.get("name"),
            "environment": row.get("environment"),
            "transport": row.get("transport") or "lan",
            "endpoint": row.get("endpoint") or "",
            "baseUrl": row.get("endpoint") or "",
            "transportConfig": config,
            "scope": row.get("scope") or "read",
            "token": row.get("token") or row.get("sessionToken") or "",
        }

    def resolve_host(self, identifier="", required_scope="supervised",
                     probe=False):
        """Resolve local/remote host, failing explicitly instead of falling back."""
        ident = _text(identifier, 160)
        if ident.lower() in ("", "local", "local:default", "this",
                             "self", "localhost"):
            return self.local_host()
        with self.lock:
            row = self._resolve_row(ident, error=True)
            if not row.get("enabled", True):
                raise RemoteHostError(
                    "host is disabled: " + ident,
                    "remote_host_offline", 503, stage="remote_transport",
                    retryable=True, automatic_retry=False,
                    details={"hostId": ident})
            self._check_scope(row, required_scope)
            if not row.get("authorized", True):
                raise RemoteHostError(
                    "host authorization is invalid: " + ident,
                    "remote_unauthorized", 401, stage="remote_auth",
                    retryable=False, automatic_retry=False,
                    details={"hostId": ident})
            if row.get("manualOffline"):
                raise RemoteHostError(
                    "host is offline: " + ident,
                    "remote_host_offline", 503, stage="remote_transport",
                    retryable=True, automatic_retry=False,
                    details={"hostId": ident})
            if not probe:
                if row.get("status") != "online":
                    code = (
                        "remote_unauthorized"
                        if row.get("status") == "unauthorized"
                        else "remote_host_offline")
                    raise RemoteHostError(
                        "host is not available: " + ident,
                        code, 503 if code == "remote_host_offline" else 401,
                        stage=("remote_auth" if code == "remote_unauthorized"
                               else "remote_transport"),
                        retryable=code == "remote_host_offline",
                        automatic_retry=False,
                        details={"hostId": row.get("id") or ident})
                return self._host_connection(row)
        # Probe outside the lock so a slow network cannot block state readers.
        connection = self._host_connection(row)
        transport = HostTransport(connection)
        try:
            body = transport.request(
                "GET", "/remote/host", token=connection["token"],
                required_scope="read")
            with self.lock:
                current = self._find_host(row.get("id") or "")
                if current:
                    current["status"] = "online"
                    current["authorized"] = True
                    current["lastError"] = ""
                    current["lastCheckedAt"] = now_iso(self.now())
                    current["lastSeenAt"] = now_iso(self.now())
                    if _text(body.get("scope"), 24) in SCOPE_RANK:
                        current["scope"] = _text(body.get("scope"), 24)
                    self._save()
                    connection = self._host_connection(current)
            return connection
        except RemoteHostError as exc:
            with self.lock:
                current = self._find_host(row.get("id") or "")
                if current:
                    current["lastCheckedAt"] = now_iso(self.now())
                    current["lastError"] = exc.code
                    if exc.code in ("remote_unauthorized",
                                    "remote_session_revoked",
                                    "remote_session_expired"):
                        current["status"] = "unauthorized"
                        current["authorized"] = False
                    elif exc.code in ("remote_host_unreachable",
                                      "remote_host_offline",
                                      "remote_disabled"):
                        current["status"] = "offline"
                    self._save()
            raise

    def host_request(self, identifier, method, path, payload=None,
                     required_scope="read"):
        connection = self.resolve_host(
            identifier, required_scope=required_scope,
            probe=False)
        if connection.get("id") == "local":
            raise RemoteHostError(
                "local host does not use a remote relay",
                "host_not_remote", 400, stage="host_placement")
        transport = HostTransport(connection)
        try:
            result = transport.request(
                method, path, payload=payload, token=connection.get("token"),
                required_scope=required_scope)
        except RemoteHostError as exc:
            with self.lock:
                current = self._find_host(connection.get("id") or "")
                if current:
                    current["lastError"] = exc.code
                    current["lastCheckedAt"] = now_iso(self.now())
                    if exc.code in ("remote_unauthorized",
                                    "remote_session_revoked",
                                    "remote_session_expired",
                                    "remote_scope_denied"):
                        current["status"] = "unauthorized"
                        current["authorized"] = False
                    elif exc.code in ("remote_host_unreachable",
                                      "remote_host_offline"):
                        current["status"] = "offline"
                    self._save()
            raise
        with self.lock:
            current = self._find_host(connection.get("id") or "")
            if current:
                current["status"] = "online"
                current["authorized"] = True
                current["lastError"] = ""
                current["lastCheckedAt"] = now_iso(self.now())
                current["lastSeenAt"] = now_iso(self.now())
                self._save()
        return result

    # ---------------------------------------------------------- client pair
    def _pending_id(self, identifier):
        ident = _text(identifier, 160)
        for row in self.data.get("pendingPairings") or []:
            if str(row.get("id") or "") == ident:
                return row
            if str(row.get("deviceId") or "") == ident:
                return row
        return None

    def begin_pairing(self, body=None):
        body = body if isinstance(body, dict) else {}
        raw = body.get("qrPayload") or body.get("pairingUri") or body.get("uri")
        if raw:
            info = parse_pairing_payload(
                raw, now=self.now(), enforce_expiry=True)
        else:
            code = _text(body.get("code") or body.get("pairingCode"), 300)
            if not code:
                raise RemoteHostError(
                    "pairing code or QR payload is required",
                    "pairing_payload_invalid", 400, stage="pairing")
            info = parse_pairing_payload({
                "code": code,
                "hostId": body.get("hostId") or "",
                "hostName": body.get("hostName") or body.get("name") or "",
                "environment": body.get("environment") or "",
                "transport": body.get("transport") or "lan",
                "endpoint": body.get("endpoint") or "",
                "command": body.get("command") or [],
                "scopes": body.get("scopes") or ["read", "supervised"],
            })
        requested_scope = _scope(
            body.get("requestedScope") or body.get("scope"),
            "supervised")
        if requested_scope not in info.get("scopes", []):
            raise RemoteHostError(
                "requested scope is not allowed by the pairing payload",
                "remote_scope_denied", 403, stage="remote_auth",
                details={"requiredScope": requested_scope,
                         "allowedScopes": info.get("scopes") or []})
        connection = {
            "id": info.get("hostId") or "",
            "name": info.get("hostName") or "",
            "transport": info.get("transport") or "lan",
            "endpoint": info.get("endpoint") or "",
            "transportConfig": {
                "command": info.get("command") or [],
            },
        }
        transport = HostTransport(connection)
        claimed = transport.request(
            "POST", "/remote/pair/claim", payload={
                "code": info.get("code") or "",
                "deviceName": body.get("deviceName") or body.get("name") or
                              socket.gethostname() or "Agent Office device",
                "requestedScope": requested_scope,
                "deviceFingerprint": body.get("deviceFingerprint") or "",
            }, token="", required_scope="read")
        now = now_iso(self.now())
        pending = {
            "id": "pair-" + secrets.token_hex(5),
            "deviceId": claimed.get("deviceId") or "",
            "hostId": _text(
                (claimed.get("host") or {}).get("id") or
                info.get("hostId"), 120),
            "hostName": _text(
                (claimed.get("host") or {}).get("name") or
                info.get("hostName"), 120),
            "environment": _text(
                (claimed.get("host") or {}).get("environment") or
                info.get("environment"), 120),
            "transport": info.get("transport") or "lan",
            "endpoint": info.get("endpoint") or "",
            "transportConfig": {"command": info.get("command") or []},
            "scope": requested_scope,
            "pollToken": claimed.get("pollToken") or "",
            "pollExpiresAt": claimed.get("expiresAt") or "",
            "requestExpiresAtTs": self.now() + CLAIM_TTL_SECONDS,
            "status": "pending",
            "createdAt": now,
            "updatedAt": now,
        }
        if not pending["deviceId"] or not pending["pollToken"]:
            raise RemoteHostError(
                "remote pairing server returned an invalid claim",
                "remote_bad_response", 502, stage="remote_transport")
        with self.lock:
            rows = self.data.setdefault("pendingPairings", [])
            rows.append(pending)
            if len(rows) > 50:
                self.data["pendingPairings"] = rows[-50:]
            self._save()
            return self._public_pairing(pending)

    def refresh_pairing(self, identifier, exchange=True):
        with self.lock:
            pending = self._pending_id(identifier)
            if not pending:
                raise RemoteHostError(
                    "pairing request not found",
                    "pairing_request_not_found", 404, stage="pairing")
            if self.now() > float(pending.get("requestExpiresAtTs") or 0):
                pending["status"] = "expired"
                pending["updatedAt"] = now_iso(self.now())
                self._save()
                raise RemoteHostError(
                    "pairing claim has expired",
                    "claim_expired", 410, stage="pairing")
            connection = {
                "id": pending.get("hostId") or "",
                "transport": pending.get("transport") or "lan",
                "endpoint": pending.get("endpoint") or "",
                "transportConfig": pending.get("transportConfig") or {},
            }
            poll_body = {
                "deviceId": pending.get("deviceId") or "",
                "pollToken": pending.get("pollToken") or "",
            }
        transport = HostTransport(connection)
        status = transport.request(
            "POST", "/remote/session/status", payload=poll_body,
            token="", required_scope="read")
        device_status = status.get("status") or "pending"
        if device_status in ("revoked", "rejected"):
            with self.lock:
                current = self._pending_id(identifier)
                if current:
                    current["status"] = "revoked"
                    current["updatedAt"] = now_iso(self.now())
                    self._save()
                return self._public_pairing(current or pending)
        if device_status != "approved" or not exchange:
            with self.lock:
                current = self._pending_id(identifier)
                if current:
                    current["status"] = device_status
                    current["updatedAt"] = now_iso(self.now())
                    self._save()
                return self._public_pairing(current or pending)
        session = transport.request(
            "POST", "/remote/session/exchange", payload=poll_body,
            token="", required_scope="read")
        token = _text(session.get("sessionToken"), 500)
        if not token:
            raise RemoteHostError(
                "remote pairing server did not issue a session token",
                "remote_bad_response", 502, stage="remote_transport")
        host = self.register_host({
            "hostId": pending.get("hostId") or "",
            "name": pending.get("hostName") or pending.get("hostId") or "",
            "environment": pending.get("environment") or pending.get("hostId"),
            "transport": pending.get("transport") or "lan",
            "endpoint": pending.get("endpoint") or "",
            "transportConfig": pending.get("transportConfig") or {},
            "sessionToken": token,
            "scope": session.get("scope") or pending.get("scope") or "read",
        })
        with self.lock:
            self.data["pendingPairings"] = [
                row for row in self.data.get("pendingPairings") or []
                if row.get("id") != pending.get("id")]
            self._save()
        return {
            "ok": True,
            "status": "approved",
            "device": self._public_device(session.get("device") or {}),
            "host": host,
        }

    def list_pending_pairings(self):
        with self.lock:
            return [self._public_pairing(row)
                    for row in self.data.get("pendingPairings") or []]

    # -------------------------------------------------------- project setups
    def _project_id(self, value):
        project_id = _text(value, 160)
        if not project_id:
            raise RemoteHostError(
                "project id is required", "project_required", 400,
                stage="host_placement")
        return project_id

    def _setup_public(self, project_id, host_id, row):
        host = self.local_host()
        if host_id != "local":
            with self.lock:
                found = self._find_host(host_id)
                host = self._public_host(found) if found else {
                    "id": host_id, "name": host_id, "environment": ""}
        last_run = row.get("lastRun")
        last_run = dict(last_run) if isinstance(last_run, dict) else {}
        return redact_secrets({
            "projectId": project_id,
            "hostId": host_id,
            "hostName": host.get("name") or host_id,
            "environment": host.get("environment") or "",
            "transport": host.get("transport") or "",
            "command": row.get("command") or "",
            "mode": row.get("mode") or "run",
            "path": row.get("path") or "",
            "enabled": bool(row.get("enabled", True)),
            "createdAt": row.get("createdAt") or "",
            "updatedAt": row.get("updatedAt") or "",
            "lastRun": last_run,
        })

    def set_project_setup(self, project_id, body=None):
        body = body if isinstance(body, dict) else {}
        project_id = self._project_id(project_id)
        host_identifier = _text(
            body.get("hostId") or body.get("host") or body.get("on") or
            body.get("environment") or "local", 160)
        if host_identifier.lower() in ("", "local", "local:default"):
            host_id = "local"
        else:
            with self.lock:
                host = self._resolve_row(host_identifier, error=True)
                host_id = str(host.get("id") or "")
        command = _text(body.get("command") or body.get("setupCommand"), 4000)
        mode = _transport_mode(body.get("mode") or body.get("setupMode"), "run")
        path = _text(body.get("path") or body.get("projectPath"), 1000)
        if path and not path.startswith("/"):
            raise RemoteHostError(
                "project setup path must be absolute",
                "bad_project_path", 400, stage="host_placement")
        now = now_iso(self.now())
        with self.lock:
            projects = self.data.setdefault("projectSetups", {})
            hosts = projects.setdefault(project_id, {})
            previous = hosts.get(host_id) if isinstance(
                hosts.get(host_id), dict) else {}
            row = {
                "command": command,
                "mode": mode,
                "path": path,
                "enabled": bool(body.get("enabled", True)),
                "createdAt": previous.get("createdAt") or now,
                "updatedAt": now,
                "lastRun": dict(previous.get("lastRun") or {}),
            }
            hosts[host_id] = row
            self._save()
            return self._setup_public(project_id, host_id, row)

    def delete_project_setup(self, project_id, host_identifier):
        project_id = self._project_id(project_id)
        host_identifier = _text(host_identifier, 160)
        with self.lock:
            projects = self.data.setdefault("projectSetups", {})
            hosts = projects.get(project_id) or {}
            target = next(
                (host_id for host_id in hosts
                 if str(host_id) == host_identifier), None)
            if not target:
                return False
            hosts.pop(target, None)
            if not hosts:
                projects.pop(project_id, None)
            self._save()
            return True

    def list_project_setups(self, project_id="", host_id=""):
        project_filter = _text(project_id, 160)
        host_filter = _text(host_id, 160)
        rows = []
        with self.lock:
            for pid, hosts in (self.data.get("projectSetups") or {}).items():
                if project_filter and pid != project_filter:
                    continue
                for hid, row in (hosts or {}).items():
                    if host_filter and hid != host_filter:
                        continue
                    if not isinstance(row, dict):
                        continue
                    rows.append(self._setup_public(pid, hid, row))
        rows.sort(key=lambda row: (row.get("projectId") or "",
                                   row.get("hostId") or ""))
        return rows

    def project_setup(self, project_id, host_id):
        pid = self._project_id(project_id)
        hid = _text(host_id, 160) or "local"
        with self.lock:
            row = ((self.data.get("projectSetups") or {}).get(pid) or {}).get(hid)
            return self._setup_public(pid, hid, row) if isinstance(row, dict) else None

    def record_project_setup_run(self, host_id, project_id, update):
        pid = _text(project_id, 160)
        hid = _text(host_id, 160) or "local"
        if not pid or not isinstance(update, dict):
            return
        with self.lock:
            row = ((self.data.get("projectSetups") or {}).get(pid) or {}).get(hid)
            if not isinstance(row, dict):
                return
            last = dict(row.get("lastRun") or {})
            last.update(redact_secrets({
                "dispatchId": _text(update.get("dispatchId"), 120),
                "runId": _text(update.get("runId"), 120),
                "status": _text(update.get("status"), 40),
                "executed": bool(update.get("executed")),
                "reused": bool(update.get("reused")),
                "exitCode": update.get("exitCode"),
                "error": _text(update.get("error"), 1000),
                "output": _text(update.get("output"), 4000),
                "endedAt": _text(update.get("endedAt"), 80) or
                           now_iso(self.now()),
            }))
            row["lastRun"] = last
            self._save()

    # ----------------------------------------------------------- relay jobs
    def register_relay_job(self, job_id, row):
        job_id = _text(job_id, 120)
        if not job_id:
            return None
        record = dict(row or {})
        record.update({
            "jobId": job_id,
            "createdAt": record.get("createdAt") or now_iso(self.now()),
        })
        with self.lock:
            jobs = self.data.setdefault("relayJobs", {})
            jobs[job_id] = redact_secrets(record)
            if len(jobs) > MAX_RELAY_JOBS:
                for key in list(jobs)[:len(jobs) - MAX_RELAY_JOBS]:
                    jobs.pop(key, None)
            self._save()
            return dict(jobs[job_id])

    def get_relay_job(self, job_id):
        with self.lock:
            row = (self.data.get("relayJobs") or {}).get(_text(job_id, 120))
            return dict(row) if isinstance(row, dict) else None

