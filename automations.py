#!/usr/bin/env python3
"""Local-first automations for Agent Office (S6-2).

An automation binds a trigger (interval schedule or per-automation Webhook token)
to a safe server-side action:

- ``start_workflow`` starts a Durable Workflow with an optional payload template.
- ``create_run`` creates a board-mode Orchestration Run from an objective template.

Every trigger execution is recorded in a bounded audit log. Webhook calls can be
replayed idempotently with an ``Idempotency-Key`` header or ``requestId`` body
field. Definitions, tokens and the audit log live in a ``0600`` atomic JSON file
under the bridge state directory. Standard library only (Python 3.9).
"""

from __future__ import annotations

import datetime
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import tempfile
import threading
import time
from pathlib import Path

VERSION = 1
DEFAULT_EVERY_SECONDS = 60
MIN_EVERY_SECONDS = 1
MAX_EVERY_SECONDS = 7 * 24 * 3600
MAX_RUNS = 200
MAX_IDEMPOTENCY_KEYS = 300
MAX_PAYLOAD_BYTES = 64 * 1024
MAX_OBJECTIVE_CHARS = 4000
MAX_NAME_CHARS = 120
MAX_DESCRIPTION_CHARS = 500
MAX_ERROR_CHARS = 400

_BRANCH_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$")
_ID_RE = re.compile(r"^auto-[0-9a-f]{12}$")
_SECRET_PATTERNS = (
    (re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]{8,}"), r"\1[redacted]"),
    (re.compile(r"\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|xox[baprs])[-_][A-Za-z0-9_-]{8,}"),
     "[redacted]"),
)


class AutomationError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400):
        super().__init__(str(message))
        self.code = code
        self.status = int(status)


def _now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime(
        "%Y-%m-%dT%H:%M:%SZ")


def _now_ts():
    return time.time()


def _iso_from_ts(ts):
    return datetime.datetime.fromtimestamp(
        ts, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _text(value, limit):
    if value is None:
        return ""
    if not isinstance(value, str):
        raise AutomationError("expected a string", "bad_input", 400)
    text = value.strip()
    if len(text) > limit:
        raise AutomationError(
            "value exceeds %d characters" % limit, "bad_input", 400)
    return text


def basic_redact(text, limit=MAX_ERROR_CHARS):
    out = str(text or "")
    for pattern, replacement in _SECRET_PATTERNS:
        out = pattern.sub(replacement, out)
    out = re.sub(r"\s+", " ", out).strip()
    return out[:limit]


def _json_size(value):
    try:
        return len(json.dumps(value, ensure_ascii=False).encode("utf-8"))
    except (TypeError, ValueError):
        raise AutomationError("payload must be JSON serializable",
                              "bad_payload", 400)


def _validate_json_value(value, depth=0):
    if depth > 6:
        raise AutomationError("payload is nested too deeply",
                              "bad_payload", 400)
    if value is None or isinstance(value, (bool, int, float)):
        if isinstance(value, float) and (value != value or value in (
                float("inf"), float("-inf"))):
            raise AutomationError("payload contains a non-finite number",
                                  "bad_payload", 400)
        return
    if isinstance(value, str):
        if len(value) > 8000:
            raise AutomationError("payload string is too long",
                                  "bad_payload", 400)
        return
    if isinstance(value, list):
        if len(value) > 200:
            raise AutomationError("payload list is too long",
                                  "bad_payload", 400)
        for item in value:
            _validate_json_value(item, depth + 1)
        return
    if isinstance(value, dict):
        if len(value) > 200:
            raise AutomationError("payload object is too large",
                                  "bad_payload", 400)
        for key, item in value.items():
            if not isinstance(key, str) or len(key) > 120:
                raise AutomationError("payload key is invalid",
                                      "bad_payload", 400)
            _validate_json_value(item, depth + 1)
        return
    raise AutomationError("payload must be JSON serializable",
                          "bad_payload", 400)


def _validate_payload(value):
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise AutomationError("payload must be a JSON object",
                              "bad_payload", 400)
    _validate_json_value(value)
    if _json_size(value) > MAX_PAYLOAD_BYTES:
        raise AutomationError("payload is larger than 64KB",
                              "bad_payload", 400)
    return value


_TEMPLATE_RE = re.compile(r"\{\{\s*([A-Za-z0-9_.-]{1,80})\s*\}\}")


def render_template(template, payload):
    """Render ``{{key}}`` placeholders from top-level payload scalars."""
    payload = payload if isinstance(payload, dict) else {}

    def replace(match):
        key = match.group(1)
        value = payload.get(key, "")
        if isinstance(value, (dict, list)):
            return ""
        if value is None:
            return ""
        return str(value)[:200]

    text = _TEMPLATE_RE.sub(replace, str(template or ""))
    return text[:MAX_OBJECTIVE_CHARS]


def _validate_trigger(trigger):
    if not isinstance(trigger, dict):
        raise AutomationError("trigger must be an object", "bad_trigger", 400)
    kind = str(trigger.get("type") or "").strip().lower()
    if kind == "interval":
        raw = trigger.get("everySeconds", DEFAULT_EVERY_SECONDS)
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            raise AutomationError("everySeconds must be a number",
                                  "bad_trigger", 400)
        every = int(raw)
        if every < MIN_EVERY_SECONDS or every > MAX_EVERY_SECONDS:
            raise AutomationError(
                "everySeconds must be between %d and %d" % (
                    MIN_EVERY_SECONDS, MAX_EVERY_SECONDS),
                "bad_trigger", 400)
        return {"type": "interval", "everySeconds": every}
    if kind == "webhook":
        return {"type": "webhook"}
    raise AutomationError("trigger.type must be interval or webhook",
                          "bad_trigger", 400)


def _validate_action(action):
    if not isinstance(action, dict):
        raise AutomationError("action must be an object", "bad_action", 400)
    kind = str(action.get("type") or "").strip().lower()
    if kind == "start_workflow":
        workflow_id = _text(action.get("workflowId"), 120)
        if not workflow_id:
            raise AutomationError("action.workflowId is required",
                                  "bad_action", 400)
        payload = _validate_payload(action.get("payload") or {})
        return {"type": "start_workflow", "workflowId": workflow_id,
                "payload": payload}
    if kind == "create_run":
        workspace_id = _text(action.get("workspaceId"), 120)
        if not workspace_id:
            raise AutomationError("action.workspaceId is required",
                                  "bad_action", 400)
        base_branch = _text(action.get("baseBranch"), 200)
        if base_branch and not _BRANCH_RE.match(base_branch):
            raise AutomationError("action.baseBranch is not a valid branch",
                                  "bad_action", 400)
        objective = _text(action.get("objective"), MAX_OBJECTIVE_CHARS)
        return {"type": "create_run", "workspaceId": workspace_id,
                "baseBranch": base_branch, "objective": objective}
    raise AutomationError("action.type must be start_workflow or create_run",
                          "bad_action", 400)


def _digest_token(token):
    return hashlib.sha256(str(token or "").encode("utf-8")).hexdigest()


class AutomationStore:
    def __init__(self, state_dir, start_workflow=None, create_run=None,
                 redact=None, clock=None):
        self.path = Path(state_dir) / "automations.json"
        self.lock = threading.RLock()
        self.start_workflow = start_workflow
        self.create_run = create_run
        self.redact = redact or basic_redact
        self.clock = clock or _now_ts
        self._stop = threading.Event()
        self._thread = None
        self.data = self._load()

    # ------------------------------------------------------------ storage
    def _empty(self):
        return {
            "version": VERSION,
            "automations": [],
            "runs": [],
            "webhookIdempotency": {},
            "next": 1,
        }

    def _load(self):
        if not self.path.exists():
            return self._empty()
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except Exception:
            backup = self.path.with_name(
                self.path.name + ".corrupt-" + _now_iso().replace(":", ""))
            try:
                os.replace(self.path, backup)
            except OSError:
                pass
            return self._empty()
        if not isinstance(raw, dict):
            return self._empty()
        data = self._empty()
        data["automations"] = [
            row for row in raw.get("automations") or []
            if isinstance(row, dict) and row.get("id")]
        data["runs"] = [
            row for row in raw.get("runs") or [] if isinstance(row, dict)]
        idem = raw.get("webhookIdempotency")
        data["webhookIdempotency"] = (
            dict(idem) if isinstance(idem, dict) else {})
        if isinstance(raw.get("next"), int) and raw["next"] > 0:
            data["next"] = raw["next"]
        return data

    def _save_locked(self):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        payload = json.dumps(self.data, ensure_ascii=False, indent=2)
        fd, tmp = tempfile.mkstemp(
            dir=str(self.path.parent), prefix=".automations-", suffix=".json")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, self.path)
            try:
                os.chmod(self.path, 0o600)
            except OSError:
                pass
        except Exception:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    # ------------------------------------------------------------ helpers
    def _find_locked(self, automation_id):
        for row in self.data["automations"]:
            if row.get("id") == automation_id:
                return row
        return None

    def _public_automation(self, row):
        trigger = dict(row.get("trigger") or {})
        if trigger.get("type") == "webhook":
            trigger = {
                "type": "webhook",
                "webhookConfigured": bool(trigger.get("token")),
                "webhookPath": "/automations/webhook",
            }
        return {
            "id": row.get("id"),
            "name": row.get("name"),
            "description": row.get("description") or "",
            "enabled": bool(row.get("enabled", True)),
            "trigger": trigger,
            "action": json.loads(json.dumps(row.get("action") or {})),
            "createdAt": row.get("createdAt") or "",
            "updatedAt": row.get("updatedAt") or "",
            "lastTriggeredAt": row.get("lastTriggeredAt") or "",
            "triggerCount": int(row.get("triggerCount") or 0),
        }

    def _public_run(self, row):
        return {
            "id": row.get("id"),
            "automationId": row.get("automationId"),
            "automationName": row.get("automationName") or "",
            "trigger": row.get("trigger") or "",
            "status": row.get("status") or "",
            "actionType": row.get("actionType") or "",
            "result": row.get("result"),
            "error": row.get("error") or "",
            "createdAt": row.get("createdAt") or "",
            "finishedAt": row.get("finishedAt") or "",
        }

    def _new_id(self, prefix):
        return prefix + secrets.token_hex(6)

    def _prune_idempotency_locked(self):
        keys = list(self.data["webhookIdempotency"].items())
        if len(keys) <= MAX_IDEMPOTENCY_KEYS:
            return
        keys.sort(key=lambda item: str(item[1].get("createdAt") or ""))
        for key, _ in keys[:len(keys) - MAX_IDEMPOTENCY_KEYS]:
            self.data["webhookIdempotency"].pop(key, None)

    # -------------------------------------------------------------- CRUD
    def list_automations(self):
        with self.lock:
            rows = [self._public_automation(row)
                    for row in self.data["automations"]]
        rows.sort(key=lambda row: row.get("createdAt") or "", reverse=True)
        return {"automations": rows, "count": len(rows)}

    def get_automation(self, automation_id):
        with self.lock:
            row = self._find_locked(automation_id)
            if not row:
                raise AutomationError("automation not found", "not_found", 404)
            return {"automation": self._public_automation(row)}

    def create_automation(self, body):
        body = body if isinstance(body, dict) else {}
        name = _text(body.get("name"), MAX_NAME_CHARS)
        if not name:
            raise AutomationError("name is required", "bad_name", 400)
        description = _text(body.get("description"), MAX_DESCRIPTION_CHARS)
        trigger = _validate_trigger(body.get("trigger"))
        action = _validate_action(body.get("action"))
        enabled = bool(body.get("enabled", True))
        now = _now_iso()
        webhook_token = ""
        if trigger["type"] == "webhook":
            webhook_token = secrets.token_urlsafe(24)
            trigger = {"type": "webhook", "token": webhook_token}
        row = {
            "id": self._new_id("auto-"),
            "name": name,
            "description": description,
            "enabled": enabled,
            "trigger": trigger,
            "action": action,
            "createdAt": now,
            "updatedAt": now,
            "lastTriggeredAt": "",
            "triggerCount": 0,
        }
        with self.lock:
            self.data["automations"].append(row)
            self._save_locked()
            public = self._public_automation(row)
        result = {"automation": public}
        if webhook_token:
            result["webhookUrl"] = "/automations/webhook/" + webhook_token
        return result

    def update_automation(self, automation_id, body):
        body = body if isinstance(body, dict) else {}
        with self.lock:
            row = self._find_locked(automation_id)
            if not row:
                raise AutomationError("automation not found", "not_found", 404)
            if "name" in body:
                name = _text(body.get("name"), MAX_NAME_CHARS)
                if not name:
                    raise AutomationError("name is required", "bad_name", 400)
                row["name"] = name
            if "description" in body:
                row["description"] = _text(
                    body.get("description"), MAX_DESCRIPTION_CHARS)
            if "enabled" in body:
                row["enabled"] = bool(body.get("enabled"))
            if "trigger" in body:
                trigger = _validate_trigger(body.get("trigger"))
                previous = row.get("trigger") or {}
                if (trigger["type"] == "webhook"
                        and previous.get("type") == "webhook"
                        and previous.get("token")):
                    trigger = {"type": "webhook",
                               "token": previous.get("token")}
                elif trigger["type"] == "webhook":
                    trigger = {"type": "webhook",
                               "token": secrets.token_urlsafe(24)}
                row["trigger"] = trigger
            if "action" in body:
                row["action"] = _validate_action(body.get("action"))
            row["updatedAt"] = _now_iso()
            self._save_locked()
            public = self._public_automation(row)
        return {"automation": public}

    def delete_automation(self, automation_id):
        with self.lock:
            row = self._find_locked(automation_id)
            if not row:
                raise AutomationError("automation not found", "not_found", 404)
            self.data["automations"] = [
                item for item in self.data["automations"]
                if item.get("id") != automation_id]
            self._save_locked()
        return {"ok": True, "removed": True, "id": automation_id}

    def rotate_webhook(self, automation_id):
        with self.lock:
            row = self._find_locked(automation_id)
            if not row:
                raise AutomationError("automation not found", "not_found", 404)
            trigger = row.get("trigger") or {}
            if trigger.get("type") != "webhook":
                raise AutomationError(
                    "automation is not webhook triggered",
                    "not_webhook", 409)
            token = secrets.token_urlsafe(24)
            row["trigger"] = {"type": "webhook", "token": token}
            row["updatedAt"] = _now_iso()
            self._save_locked()
            public = self._public_automation(row)
        return {"automation": public,
                "webhookUrl": "/automations/webhook/" + token}

    def list_runs(self, automation_id="", limit=50):
        try:
            limit = max(1, min(MAX_RUNS, int(limit or 50)))
        except (TypeError, ValueError):
            limit = 50
        with self.lock:
            rows = [self._public_run(row) for row in self.data["runs"]
                    if not automation_id
                    or row.get("automationId") == automation_id]
        rows.sort(key=lambda row: row.get("createdAt") or "", reverse=True)
        return {"runs": rows[:limit], "total": len(rows)}

    # --------------------------------------------------------- execution
    def _execute(self, row, payload, trigger, idempotency_key="",
                 triggered_iso=""):
        now = triggered_iso or _now_iso()
        action = row.get("action") or {}
        action_type = str(action.get("type") or "")
        record = {
            "id": self._new_id("arun-"),
            "automationId": row.get("id"),
            "automationName": row.get("name") or "",
            "trigger": trigger,
            "status": "failed",
            "actionType": action_type,
            "result": None,
            "error": "",
            "createdAt": now,
            "finishedAt": "",
        }
        try:
            if action_type == "start_workflow":
                if not callable(self.start_workflow):
                    raise AutomationError("workflow backend is unavailable",
                                          "no_workflows", 503)
                wf_payload = dict(action.get("payload") or {})
                for key, value in (payload or {}).items():
                    wf_payload[key] = value
                _validate_payload(wf_payload)
                key = idempotency_key or (
                    "automation:%s:%s" % (row.get("id"), record["id"]))
                result = self.start_workflow(
                    str(action.get("workflowId") or ""),
                    wf_payload,
                    key)
                if isinstance(result, tuple) and len(result) == 2:
                    wf_run, created = result
                else:
                    wf_run, created = result, True
                record["result"] = {
                    "workflowRunId": str((wf_run or {}).get("id") or ""),
                    "workflowId": str(
                        (wf_run or {}).get("workflowId") or ""),
                    "created": bool(created),
                    "status": str((wf_run or {}).get("status") or ""),
                }
            elif action_type == "create_run":
                if not callable(self.create_run):
                    raise AutomationError("orchestration is unavailable",
                                          "no_orchestration", 503)
                template = str(action.get("objective") or row.get("name") or "")
                objective = render_template(template, payload or {})
                if not objective.strip():
                    objective = str(row.get("name") or "自动化运行")
                body = {
                    "objective": objective[:MAX_OBJECTIVE_CHARS],
                    "workspaceId": str(action.get("workspaceId") or ""),
                    "source": "automation:" + str(row.get("id") or ""),
                }
                if action.get("baseBranch"):
                    body["baseBranch"] = str(action.get("baseBranch"))
                created_run = self.create_run(body)
                summary = created_run.get("run") if isinstance(
                    created_run, dict) and created_run.get("run") else created_run
                record["result"] = {
                    "runId": str((summary or {}).get("id") or ""),
                    "status": str((summary or {}).get("status") or ""),
                }
            else:
                raise AutomationError("unknown action type",
                                      "bad_action", 400)
            record["status"] = "ok"
        except Exception as exc:
            code = getattr(exc, "code", "") or "action_failed"
            message = str(exc) or exc.__class__.__name__
            record["error"] = self.redact(code + ": " + message)
        record["finishedAt"] = _now_iso()
        with self.lock:
            live = self._find_locked(record["automationId"] or "")
            if live is not None:
                live["lastTriggeredAt"] = record["createdAt"]
                live["triggerCount"] = int(live.get("triggerCount") or 0) + 1
                live["updatedAt"] = record["finishedAt"]
            self.data["runs"].append(record)
            if len(self.data["runs"]) > MAX_RUNS:
                self.data["runs"] = self.data["runs"][-MAX_RUNS:]
            self._save_locked()
            public = self._public_run(record)
        return {"ok": record["status"] == "ok", "run": public}

    def run_now(self, automation_id):
        with self.lock:
            row = self._find_locked(automation_id)
            if not row:
                raise AutomationError("automation not found", "not_found", 404)
            snapshot = json.loads(json.dumps(row))
        return self._execute(snapshot, {}, "manual")

    def trigger_webhook(self, token, body, idempotency_key=""):
        token = str(token or "").strip()
        if not token or len(token) > 200:
            raise AutomationError("invalid webhook token",
                                  "invalid_webhook", 404)
        digest = _digest_token(token)
        with self.lock:
            row = next(
                (item for item in self.data["automations"]
                 if (item.get("trigger") or {}).get("type") == "webhook"
                 and hmac.compare_digest(
                     _digest_token((item.get("trigger") or {}).get("token")),
                     digest)),
                None)
            if not row:
                raise AutomationError("invalid webhook token",
                                      "invalid_webhook", 404)
            if not row.get("enabled", True):
                raise AutomationError("automation is disabled",
                                      "automation_disabled", 409)
            key = str(idempotency_key or "").strip()[:160]
            if key:
                cache_key = row["id"] + ":" + key
                cached = self.data["webhookIdempotency"].get(cache_key)
                if cached:
                    run_row = next(
                        (item for item in self.data["runs"]
                         if item.get("id") == cached.get("runId")), None)
                    return {
                        "ok": bool((run_row or {}).get("status") == "ok"),
                        "existing": True,
                        "run": self._public_run(run_row) if run_row else None,
                    }, False
            snapshot = json.loads(json.dumps(row))
        payload = body if isinstance(body, dict) else {"value": body}
        _validate_payload(payload)
        result = self._execute(snapshot, payload, "webhook", idempotency_key=key)
        if key:
            with self.lock:
                self.data["webhookIdempotency"][row["id"] + ":" + key] = {
                    "runId": (result.get("run") or {}).get("id"),
                    "createdAt": _now_iso(),
                }
                self._prune_idempotency_locked()
                self._save_locked()
        return result, True

    def tick(self, now=None):
        now = float(self.clock() if now is None else now)
        due = []
        with self.lock:
            for row in self.data["automations"]:
                if not row.get("enabled", True):
                    continue
                trigger = row.get("trigger") or {}
                if trigger.get("type") != "interval":
                    continue
                every = int(trigger.get("everySeconds") or DEFAULT_EVERY_SECONDS)
                last = row.get("lastTriggeredAt") or row.get("createdAt") or ""
                try:
                    last_ts = datetime.datetime.strptime(
                        last, "%Y-%m-%dT%H:%M:%SZ").replace(
                            tzinfo=datetime.timezone.utc).timestamp()
                except ValueError:
                    last_ts = now - every
                if now - last_ts >= every:
                    due.append(json.loads(json.dumps(row)))
        executed = []
        # Truncate to whole seconds so the persisted timestamp cannot land
        # before the clock value used to decide "due".
        triggered_iso = _iso_from_ts(int(now))
        for snapshot in due:
            executed.append(self._execute(
                snapshot, {}, "interval", triggered_iso=triggered_iso))
        return {"triggered": len(executed), "runs": executed}

    # --------------------------------------------------------- background
    def start_background(self, interval=1.0):
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()

        def loop():
            while not self._stop.wait(interval):
                try:
                    self.tick()
                except Exception as exc:  # keep the loop alive
                    print("automation tick failed: " +
                          self.redact(str(exc), 300), file=sys.stderr)

        self._thread = threading.Thread(
            target=loop, name="agent-office-automations", daemon=True)
        self._thread.start()

    def stop_background(self):
        self._stop.set()
        thread = self._thread
        if thread and thread.is_alive():
            thread.join(timeout=1.5)
        self._thread = None
