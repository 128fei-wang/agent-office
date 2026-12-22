#!/usr/bin/env python3
"""Multi-agent collaboration timeline for Agent Office.

Ported from the standalone timeline suite into the Python standard library:

- Claude Code / Codex JSONL log adapters -> normalized nodes and edges
- outbound / delivered / reply / failed / inbound receipt state machine
- per-session JSON store persisted to a ``0600`` atomic file
- adapter turning an Agent Office run snapshot into a timeline

Secrets are redacted on ingress through the injected ``redact`` callback and
callers are expected to redact API responses as well. Python 3.9 stdlib only.
"""

from __future__ import annotations

import copy
import datetime
import hashlib
import json
import math
import os
import re
import secrets
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import unquote

VERSION = 1
MAX_SESSIONS = 50
MAX_NODES_PER_SESSION = 2000
MAX_EDGES_PER_SESSION = 4000
MAX_IMPORT_CHARS = 1_000_000
MAX_IMPORT_LINES = 5000
MAX_BODY_CHARS = 20_000
MAX_TITLE_CHARS = 240
MAX_FIELD_CHARS = 4000
MAX_ACTION_TEXT = 400
MAX_ACTIONS = 40
MAX_ID_CHARS = 160
MAX_LABEL_CHARS = 120
MAX_SESSION_TITLE_CHARS = 80
EXPORT_FORMATS = ("json", "markdown")
RECEIPT_EVENTS = ("outbound", "delivered", "reply", "failed", "inbound")

_SESSION_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$")
_MESSAGE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$")
_SECRET_PATTERNS = (
    (re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]{8,}"), r"\1[redacted]"),
    (re.compile(r"\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|xox[baprs])[-_][A-Za-z0-9_-]{8,}"),
     "[redacted]"),
)

STATUS = {
    "WAITING": "waiting",
    "DELIVERED": "delivered",
    "REPLIED": "replied",
    "FAILED": "failed",
    "IN": "in",
    "ACTIVE": "active",
}
TRANSITIONS = {
    "waiting": ["delivered", "failed"],
    "delivered": ["replied", "failed"],
    "replied": [],
    "failed": [],
}
REQUIRED = {
    "outbound": ["target"],
    "delivered": ["messageId"],
    "reply": ["messageId"],
    "failed": ["messageId", "reason"],
    "inbound": ["from", "body"],
}
TOOL_ICON = {
    "Edit": "✎", "Write": "✎", "MultiEdit": "✎", "Read": "▸", "Glob": "▸",
    "Grep": "▸", "Bash": "▶", "Run": "▶", "function_call": "▶",
    "read_file": "▶", "WebFetch": "🌐",
}
_AGENT_KEYS = ("codex", "claude", "gemini", "deepseek", "antigravity")


class TimelineError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400):
        super().__init__(str(message))
        self.code = code
        self.status = int(status)


# ----------------------------------------------------------------- helpers
def _now_ms():
    return int(time.time() * 1000)


def _iso_from_ms(ms):
    try:
        return datetime.datetime.fromtimestamp(
            float(ms) / 1000.0, datetime.timezone.utc
        ).strftime("%Y-%m-%dT%H:%M:%SZ")
    except Exception:
        return _iso_from_ms(_now_ms())


def _js_round(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0
    if not math.isfinite(number):
        return 0
    return int(math.floor(number + 0.5))


def _base36(number):
    number = int(abs(number))
    alphabet = "0123456789abcdefghijklmnopqrstuvwxyz"
    if number == 0:
        return "0"
    out = ""
    while number:
        number, rem = divmod(number, 36)
        out = alphabet[rem] + out
    return out


def fmt_time(value):
    if value is None or value == "" or isinstance(value, bool):
        return ""
    if isinstance(value, (int, float)):
        if not math.isfinite(float(value)):
            return ""
        return _iso_from_ms(int(value))[11:16]
    match = re.search(r"T(\d{2}):(\d{2})", str(value))
    return (match.group(1) + ":" + match.group(2)) if match else ""


def to_ts(value):
    if value is None or value == "" or isinstance(value, bool):
        return _now_ms()
    if isinstance(value, (int, float)):
        number = float(value)
        if not math.isfinite(number):
            return _now_ms()
        return int(number)
    text = str(value).strip()
    if re.fullmatch(r"\d+(\.\d+)?", text):
        return int(float(text))
    try:
        parsed = datetime.datetime.fromisoformat(
            text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=datetime.timezone.utc)
        return int(parsed.timestamp() * 1000)
    except Exception:
        return _now_ms()


def duration_text(sec):
    if sec is None:
        return ""
    try:
        number = float(sec)
    except (TypeError, ValueError):
        return ""
    if number < 60:
        return "%d 秒" % _js_round(number)
    return "%d 分钟" % _js_round(number / 60.0)


def _text(value, limit=MAX_FIELD_CHARS):
    if value is None:
        return ""
    if not isinstance(value, str):
        value = str(value)
    return value[:limit]


def _truncate(value, limit):
    return _text(value, limit)


def basic_redact(text, limit=MAX_FIELD_CHARS):
    out = str(text or "")
    for pattern, replacement in _SECRET_PATTERNS:
        out = pattern.sub(replacement, out)
    return out[:limit]


def _redact_tree(value, redact):
    if redact is None:
        return value
    if isinstance(value, str):
        try:
            return str(redact(value))
        except Exception:
            return value
    if isinstance(value, list):
        return [_redact_tree(item, redact) for item in value]
    if isinstance(value, dict):
        return {key: _redact_tree(item, redact)
                for key, item in value.items()}
    return value


def _validate_session_id(value, field="sessionId"):
    session_id = _text(value, 200).strip()
    if not _SESSION_ID_RE.match(session_id):
        raise TimelineError(
            field + " must match [A-Za-z0-9][A-Za-z0-9._:-]{0,119}",
            "invalid_session", 400)
    return session_id


def _validate_message_id(value):
    if value is None:
        return ""
    out = _text(value, MAX_ID_CHARS).strip()
    if out and not _MESSAGE_ID_RE.match(out):
        raise TimelineError("invalid messageId", "invalid_message_id", 400)
    return out


def _query_first(qs, key, default=""):
    if not isinstance(qs, dict):
        return default
    value = qs.get(key, default)
    if isinstance(value, (list, tuple)):
        value = value[0] if value else default
    if value is None:
        return default
    return str(value)


def _header_value(handler, name):
    headers = getattr(handler, "headers", None)
    if headers is None:
        return ""
    value = None
    try:
        value = headers.get(name)
        if value is None:
            value = headers.get(str(name).lower())
    except Exception:
        value = None
    if value is None and hasattr(headers, "keys"):
        try:
            for key in headers.keys():
                if str(key).lower() == str(name).lower():
                    value = headers.get(key)
                    break
        except Exception:
            value = None
    return str(value or "")


def _normalize_export_format(value, default="json"):
    text = str(value or default).strip().lower()
    if text in ("", "json", ".json"):
        return "json"
    if text in ("md", "markdown", ".md", ".markdown"):
        return "markdown"
    raise TimelineError(
        "format must be json or markdown", "invalid_format", 400)


def _optional_ts(value):
    if value is None or value == "" or isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)):
        number = float(value)
        return int(number) if math.isfinite(number) else 0
    text = str(value).strip()
    if re.fullmatch(r"\d+(\.\d+)?", text):
        try:
            return int(float(text))
        except (TypeError, ValueError, OverflowError):
            return 0
    try:
        parsed = datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=datetime.timezone.utc)
        return int(parsed.timestamp() * 1000)
    except Exception:
        return 0


# ----------------------------------------------------------- log adapters
def text_from_content(content):
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts = []
    for block in content:
        if isinstance(block, dict) and block.get("type") == "text":
            text = block.get("text")
            if isinstance(text, str):
                parts.append(text)
    return "\n".join(parts).strip()


def summarize_input(value):
    if value is None:
        return ""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except Exception:
            return value[:60]
    if isinstance(value, dict):
        for key in ("file_path", "path", "command", "pattern"):
            candidate = value.get(key)
            if candidate:
                return str(candidate)[:120]
        try:
            return json.dumps(value, ensure_ascii=False)[:60]
        except Exception:
            return ""
    return str(value)[:60]


def actions_from_content(content):
    if not isinstance(content, list):
        return []
    actions = []
    for block in content:
        if not isinstance(block, dict):
            continue
        if block.get("type") not in ("tool_use", "function_call"):
            continue
        name = str(block.get("name") or block.get("tool_name") or "tool")
        raw = block.get("input")
        if raw is None:
            raw = block.get("arguments")
        icon = TOOL_ICON.get(name, "·")
        text = (name + " " + summarize_input(raw)).strip()[:MAX_ACTION_TEXT]
        actions.append({"icon": icon, "text": text})
        if len(actions) >= MAX_ACTIONS:
            break
    return actions


def parse_claude_line(line, ctx):
    try:
        obj = json.loads(line)
    except Exception:
        return None
    if not isinstance(obj, dict):
        return None
    if obj.get("type") in ("checkpoint", "system"):
        return None
    if obj.get("sessionId"):
        ctx["sessionId"] = obj.get("sessionId")
    if obj.get("cwd"):
        ctx["cwd"] = obj.get("cwd")
    msg = obj.get("message") if isinstance(obj.get("message"), dict) else {}
    sidechain = bool(obj.get("isSidechain"))
    role = msg.get("role") or obj.get("type")
    body = text_from_content(msg.get("content"))
    actions = actions_from_content(msg.get("content"))
    content = msg.get("content")
    has_tool_result = isinstance(content, list) and any(
        isinstance(block, dict) and block.get("type") == "tool_result"
        for block in content)
    if obj.get("type") == "user" and has_tool_result:
        return None

    timestamp = obj.get("timestamp") or _iso_from_ms(_now_ms())
    base = {
        "id": str(obj.get("uuid") or ctx.get("seq")),
        "ts": timestamp,
        "time": fmt_time(timestamp),
        "parentId": obj.get("parentUuid") or None,
        "sourceRef": {
            "sessionId": obj.get("sessionId") or ctx.get("sessionId"),
            "messageUuid": obj.get("uuid"),
        },
    }
    origin = msg.get("origin")
    if obj.get("type") == "user" and (
            not isinstance(origin, dict) or origin.get("kind") == "human"):
        return dict(base, type="user", agent="you", title="你", body=body,
                    status="none")
    if obj.get("type") == "assistant" or role == "assistant":
        return dict(
            base, type="child_node" if sidechain else "result",
            agent=ctx.get("agentId"), title=ctx.get("agentName"),
            body=body, actions=actions, status="active")
    return None


def parse_codex_line(line, ctx):
    try:
        obj = json.loads(line)
    except Exception:
        return None
    if not isinstance(obj, dict):
        return None
    payload = obj.get("payload") if isinstance(obj.get("payload"), dict) else {}
    if obj.get("ordinal") is not None:
        node_id = "evt-" + str(obj.get("ordinal"))
    else:
        node_id = str(ctx.get("seq"))
    timestamp = obj.get("timestamp") or _iso_from_ms(_now_ms())
    base = {
        "id": node_id,
        "ts": timestamp,
        "time": fmt_time(timestamp),
        "sourceRef": {"sessionId": ctx.get("sessionId"),
                      "messageUuid": node_id},
    }
    if obj.get("type") == "session_meta":
        ctx["sessionId"] = payload.get("session_id") or ctx.get("sessionId")
        ctx["cwd"] = payload.get("cwd") or ctx.get("cwd")
        return None
    if (obj.get("type") == "event_msg" and
            payload.get("type") == "user_message"):
        body = payload.get("message") or payload.get("text") or ""
        return dict(base, type="user", agent="you", title="你", body=body,
                    status="none")
    if obj.get("type") != "response_item":
        return None
    if payload.get("type") == "message":
        content = payload.get("content")
        body = text_from_content(content) or (
            content if isinstance(content, str) else "")
        if payload.get("role") == "user":
            return dict(base, type="user", agent="you", title="你", body=body,
                        status="none")
        pending = ctx.get("pendingActions") or []
        actions = list(pending)
        pending.clear()
        return dict(
            base, type="result", agent=ctx.get("agentId"),
            title=ctx.get("agentName"), body=body, actions=actions,
            status="delivered" if body else "active")
    if payload.get("type") == "function_call":
        act = {
            "icon": "▶",
            "text": (str(payload.get("name") or "call") + " " +
                     summarize_input(payload.get("arguments"))).strip()[
                         :MAX_ACTION_TEXT],
        }
        pending = ctx.setdefault("pendingActions", [])
        if len(pending) < MAX_ACTIONS:
            pending.append(act)
        return None
    return None


def finalize(nodes):
    edges = []
    last_user = None
    for index, node in enumerate(nodes):
        if node.get("type") == "user":
            last_user = node
        if node.get("type") in ("result", "child_node") and last_user:
            edges.append({
                "id": "e-%d" % index,
                "from": last_user.get("id"),
                "to": node.get("id"),
                "kind": "replied",
                "color": "green",
            })
    for node in nodes:
        if node.get("type") in ("result", "child_node"):
            node["status"] = "delivered" if node.get("body") else "active"
    return nodes, edges


def detect_agent(first_line):
    try:
        parsed = json.loads(first_line)
    except Exception:
        return "claude"
    return "codex" if isinstance(parsed, dict) and "payload" in parsed \
        else "claude"


def adapt_text(text, agent="auto"):
    if agent not in ("auto", "claude", "codex"):
        raise TimelineError("agent must be auto, claude or codex",
                            "bad_input", 400)
    if not isinstance(text, str):
        raise TimelineError("content must be a string", "bad_input", 400)
    if len(text) > MAX_IMPORT_CHARS:
        raise TimelineError("content is too large", "payload_too_large", 413)
    lines = [line for line in re.split(r"\r?\n", text) if line.strip()]
    if len(lines) > MAX_IMPORT_LINES:
        raise TimelineError("too many log lines", "payload_too_large", 413)
    if not lines:
        return {"session": {"messageCount": 0}, "nodes": [], "edges": []}
    chosen = detect_agent(lines[0]) if agent == "auto" else agent
    ctx = {
        "seq": 0,
        "agentId": "codex" if chosen == "codex" else "claude",
        "agentName": "Codex" if chosen == "codex" else "Claude Code",
        "sessionId": None,
        "cwd": None,
        "pendingActions": [],
    }
    nodes = []
    for line in lines:
        ctx["seq"] += 1
        if chosen == "codex":
            node = parse_codex_line(line, ctx)
        else:
            node = parse_claude_line(line, ctx)
        if node:
            nodes.append(node)
            if len(nodes) > MAX_NODES_PER_SESSION:
                raise TimelineError("too many nodes", "payload_too_large",
                                    413)
    nodes, edges = finalize(nodes)
    return {
        "session": {
            "id": ctx.get("sessionId"),
            "cwd": ctx.get("cwd"),
            "adapter": chosen,
            "messageCount": len(nodes),
        },
        "nodes": nodes,
        "edges": edges,
    }


def adapt_run_timeline(snapshot):
    """Convert an Agent Office run snapshot into timeline nodes/edges."""
    snapshot = snapshot if isinstance(snapshot, dict) else {}
    run = snapshot.get("run") if isinstance(snapshot.get("run"), dict) else {}
    run_id = _text(run.get("id"), 120).strip()
    if not run_id:
        raise TimelineError("run not found", "run_not_found", 404)
    session_id = "run:" + run_id
    objective = _text(run.get("objective"), 4000).strip() or "运行"
    created_raw = run.get("createdAt") or run.get("updatedAt") or ""
    base_ts = to_ts(created_raw) if created_raw else _now_ms()
    tasks = {}
    for row in snapshot.get("tasks") or []:
        if isinstance(row, dict) and row.get("id"):
            tasks[str(row["id"])] = row
    dispatches = [
        row for row in snapshot.get("dispatches") or []
        if isinstance(row, dict) and row.get("id") and not row.get("removed")]
    messages = [
        row for row in snapshot.get("messages") or []
        if isinstance(row, dict) and not row.get("removed")]
    gates = [
        row for row in snapshot.get("gates") or []
        if isinstance(row, dict) and row.get("id") and not row.get("removed")]

    nodes = []
    edges = []
    order = [0]

    def add_node(node):
        order[0] += 1
        node = dict(node)
        node["_order"] = order[0]
        nodes.append(node)
        return node

    def add_edge(edge):
        edges.append(edge)

    worker_events_map = (
        snapshot.get("workerEvents")
        if isinstance(snapshot.get("workerEvents"), dict) else {})
    activity_budget = [80]

    def add_dispatch_steps(dispatch_id, parent_node_id, agent_key,
                           agent_name, start_ts, end_ts, raw_events):
        """Render bounded worker activity (tools / prose) as child rows."""
        if activity_budget[0] <= 0 or not isinstance(raw_events, list):
            return
        steps = [row for row in raw_events if isinstance(row, dict)]
        if not steps:
            return
        span = (end_ts - start_ts) if (end_ts is not None and
                                       end_ts > start_ts) else 0
        for index, step in enumerate(steps):
            if activity_budget[0] <= 0:
                break
            kind = str(step.get("kind") or "")
            if kind == "tool":
                name = _text(step.get("name"), 60) or "工具"
                command = _text(step.get("command"), 300)
                output = _text(step.get("output"), 240)
                if output:
                    body = (command + "\n→ " + output) if command else output
                else:
                    body = command
                node_type, title = "tool", name
                status = ("failed" if str(step.get("status") or "") == "failed"
                          else "none")
            elif kind == "text":
                body = _text(step.get("text"), 1200)
                if not body:
                    continue
                node_type = "step"
                title = agent_name + " · 输出"
                status = "none"
            else:
                continue
            ts = (start_ts + int(span * (index + 1) / (len(steps) + 1))
                  if span else start_ts + (index + 1))
            add_node({
                "id": "step:%s:%d" % (dispatch_id, index),
                "type": node_type,
                "agent": agent_key,
                "agentLabel": agent_name,
                "parentId": parent_node_id,
                "title": title,
                "body": body,
                "status": status,
                "ts": ts,
                "time": fmt_time(ts),
                "sourceRef": {
                    "sessionId": session_id, "kind": "dispatch_step",
                    "dispatchId": dispatch_id,
                },
            })
            activity_budget[0] -= 1

    objective_node = add_node({
        "id": "run-objective",
        "type": "user",
        "agent": "you",
        "agentLabel": "你",
        "title": "你",
        "body": objective,
        "status": "none",
        "ts": base_ts,
        "time": fmt_time(base_ts),
        "sourceRef": {"sessionId": session_id, "kind": "run",
                      "runId": run_id},
    })
    last_user_id = objective_node["id"]

    messages_by_dispatch = {}
    for message in messages:
        dispatch_id = str(message.get("dispatchId") or "")
        if dispatch_id:
            messages_by_dispatch.setdefault(dispatch_id, []).append(message)

    dispatch_node_ids = {}
    dispatch_agent_names = {}
    for dispatch in dispatches:
        dispatch_id = str(dispatch.get("id"))
        task_id = str(dispatch.get("taskId") or "")
        task = tasks.get(task_id) or {}
        task_title = _text(
            task.get("title") or task_id or "未命名任务", MAX_TITLE_CHARS)
        agent_name = _text(
            dispatch.get("agentName") or dispatch.get("provider") or
            "Worker", MAX_LABEL_CHARS)
        agent_key = _agent_key(agent_name)
        dispatch_agent_names[dispatch_id] = agent_name
        related = messages_by_dispatch.get(dispatch_id) or []
        completion_msgs = [
            row for row in related
            if str(row.get("type") or "") in (
                "completion", "worker_done", "failure")]
        start_raw = (dispatch.get("startedAt") or dispatch.get("createdAt") or
                     (completion_msgs[0].get("createdAt")
                      if completion_msgs else "") or created_raw)
        start_ts = to_ts(start_raw) if start_raw else base_ts
        end_raw = dispatch.get("endedAt") or ""
        if not end_raw and completion_msgs:
            end_raw = completion_msgs[-1].get("createdAt") or ""
        end_ts = to_ts(end_raw) if end_raw else None
        raw_status = str(dispatch.get("status") or "queued").lower()
        node_id = "dispatch:" + dispatch_id
        dispatch_node_ids[dispatch_id] = node_id
        actions = []
        if dispatch.get("branch"):
            actions.append({
                "icon": "⑂",
                "text": _truncate("分支 " + str(dispatch.get("branch")),
                                  MAX_ACTION_TEXT),
            })
        if dispatch.get("diffStat"):
            actions.append({
                "icon": "✎",
                "text": "改动",
                "diff": _truncate(str(dispatch.get("diffStat")), 160),
            })
        base_node = {
            "id": node_id,
            "type": "outbound",
            "agent": "you",
            "agentLabel": "你",
            "target": agent_key,
            "agentLabel": agent_name,
            "title": "发给 " + agent_name,
            "body": task_title,
            "ts": start_ts,
            "time": fmt_time(start_ts),
            "actions": actions,
            "sourceRef": {
                "sessionId": session_id, "kind": "dispatch",
                "dispatchId": dispatch_id, "taskId": task_id,
            },
        }
        duration_sec = None
        if end_ts is not None and end_ts >= start_ts:
            duration_sec = max(0, _js_round((end_ts - start_ts) / 1000.0))
        add_dispatch_steps(
            dispatch_id, node_id, agent_key, agent_name, start_ts, end_ts,
            worker_events_map.get(dispatch_id) or [])
        if raw_status == "completed":
            node = dict(
                base_node, status="replied",
                durationSec=duration_sec,
                durationText=duration_text(duration_sec),
                duration=duration_text(duration_sec))
            add_node(node)
            reply_body = str(
                dispatch.get("summary") or dispatch.get("outcome") or ""
            ).strip()
            if reply_body.lower() in ("completed", "complete", "done"):
                reply_body = ""
            if not reply_body:
                for message in reversed(completion_msgs):
                    candidate = str(message.get("body") or "").strip()
                    if candidate and candidate != "completed":
                        reply_body = candidate
                        break
            if not reply_body:
                reply_body = "已完成"
            reply_ts = end_ts if end_ts is not None else start_ts
            reply_id = "dispatch-reply:" + dispatch_id
            add_node({
                "id": reply_id,
                "type": "reply",
                "agent": agent_key,
                "agentLabel": agent_name,
                "target": "you",
                "parentId": node_id,
                "title": agent_name + " 回复",
                "body": reply_body,
                "status": "replied",
                "ts": reply_ts,
                "time": fmt_time(reply_ts),
                "sourceRef": {
                    "sessionId": session_id, "kind": "dispatch_reply",
                    "dispatchId": dispatch_id, "taskId": task_id,
                },
            })
            add_edge({
                "id": "edge-reply-" + dispatch_id,
                "from": node_id,
                "to": reply_id,
                "kind": "replied",
                "color": "green",
                "label": duration_text(duration_sec),
                "target": agent_key,
            })
        elif raw_status in (
                "failed", "stopped", "cancelled", "canceled", "timeout",
                "error", "superseded"):
            reason = (dispatch.get("error") or dispatch.get("stopReason") or
                      dispatch.get("outcome") or raw_status)
            node = dict(
                base_node, status="failed",
                failReason=_truncate(str(reason), 500))
            add_node(node)
            add_edge({
                "id": "edge-fail-" + dispatch_id,
                "from": node_id,
                "kind": "failed",
                "dashed": True,
                "target": agent_key,
            })
        elif raw_status in ("queued", "pending", "starting", "created"):
            add_node(dict(base_node, status="waiting"))
        else:
            add_node(dict(base_node, status="active"))

    for dispatch in dispatches:
        parent_id = str(dispatch.get("parentDispatchId") or "")
        child_id = str(dispatch.get("id"))
        if parent_id and parent_id in dispatch_node_ids:
            add_edge({
                "id": "edge-child-" + child_id,
                "from": dispatch_node_ids[parent_id],
                "to": dispatch_node_ids[child_id],
                "kind": "child",
                "color": "gray",
            })

    for gate in gates:
        gate_id = str(gate.get("id"))
        dispatch_id = str(gate.get("dispatchId") or "")
        agent_name = _text(
            gate.get("agentName") or dispatch_agent_names.get(dispatch_id) or
            "Worker", MAX_LABEL_CHARS)
        agent_key = _agent_key(agent_name)
        question = _text(gate.get("question"), 4000).strip() or "需要确认"
        start_ts = to_ts(gate.get("createdAt") or created_raw)
        resolved = str(gate.get("status") or "") == "resolved"
        actions = []
        options = gate.get("options")
        if isinstance(options, list):
            for option in options[:6]:
                actions.append({
                    "icon": "○",
                    "text": _truncate(str(option), 200),
                })
        gate_node_id = "gate:" + gate_id
        if resolved:
            end_raw = gate.get("resolvedAt") or ""
            end_ts = to_ts(end_raw) if end_raw else start_ts
            duration_sec = max(0, _js_round((end_ts - start_ts) / 1000.0))
            add_node({
                "id": gate_node_id,
                "type": "outbound",
                "agent": agent_key,
                "agentLabel": agent_name,
                "target": "you",
                "title": agent_name + " 提问",
                "body": question,
                "actions": actions,
                "status": "replied",
                "durationSec": duration_sec,
                "durationText": duration_text(duration_sec),
                "duration": duration_text(duration_sec),
                "ts": start_ts,
                "time": fmt_time(start_ts),
                "sourceRef": {
                    "sessionId": session_id, "kind": "gate",
                    "gateId": gate_id, "dispatchId": dispatch_id,
                },
            })
            reply_id = "gate-reply:" + gate_id
            reply_ts = end_ts
            add_node({
                "id": reply_id,
                "type": "reply",
                "agent": "you",
                "agentLabel": "你",
                "target": agent_key,
                "parentId": gate_node_id,
                "title": "你 已回应",
                "body": _text(gate.get("resolution"), 4000).strip() or
                "已回应",
                "status": "replied",
                "ts": reply_ts,
                "time": fmt_time(reply_ts),
                "sourceRef": {
                    "sessionId": session_id, "kind": "gate_reply",
                    "gateId": gate_id,
                },
            })
            add_edge({
                "id": "edge-gate-" + gate_id,
                "from": gate_node_id,
                "to": reply_id,
                "kind": "replied",
                "color": "green",
                "label": duration_text(duration_sec),
                "target": "you",
            })
        else:
            add_node({
                "id": gate_node_id,
                "type": "outbound",
                "agent": agent_key,
                "agentLabel": agent_name,
                "target": "you",
                "title": agent_name + " 提问",
                "body": question,
                "actions": actions,
                "status": "active",
                "ts": start_ts,
                "time": fmt_time(start_ts),
                "sourceRef": {
                    "sessionId": session_id, "kind": "gate",
                    "gateId": gate_id, "dispatchId": dispatch_id,
                },
            })

    sorted_messages = sorted(
        messages, key=lambda row: to_ts(row.get("createdAt") or ""))
    seen_message_types = ("system", "note", "question", "answer",
                          "completion", "tool", "approval")
    for message in sorted_messages:
        msg_type = str(message.get("type") or "").lower()
        message_id = str(message.get("id") or ("msg-%d" % len(nodes)))
        body = _text(message.get("body") or message.get("subject"),
                     4000).strip()
        created = message.get("createdAt") or ""
        ts = to_ts(created) if created else base_ts
        if msg_type == "user":
            node = add_node({
                "id": "msg:" + message_id,
                "type": "user",
                "agent": "you",
                "agentLabel": "你",
                "title": "你",
                "body": body,
                "status": "none",
                "ts": ts,
                "time": fmt_time(ts),
                "sourceRef": {"sessionId": session_id, "messageUuid": message_id},
            })
            last_user_id = node["id"]
        elif msg_type == "coordinator":
            node_id = "msg:" + message_id
            add_node({
                "id": node_id,
                "type": "result",
                "agent": "coordinator",
                "agentLabel": "协调者",
                "title": "协调者",
                "body": body,
                "status": "delivered" if body else "active",
                "ts": ts,
                "time": fmt_time(ts),
                "sourceRef": {"sessionId": session_id, "messageUuid": message_id},
            })
            if last_user_id:
                add_edge({
                    "id": "edge-msg-" + message_id,
                    "from": last_user_id,
                    "to": node_id,
                    "kind": "replied",
                    "color": "green",
                })
        elif msg_type == "worker_done":
            if str(message.get("dispatchId") or "") in dispatch_node_ids:
                continue
            agent_name = _text(
                message.get("agentName") or message.get("from") or "Worker",
                MAX_LABEL_CHARS)
            agent_key = _agent_key(agent_name)
            node_id = "msg:" + message_id
            add_node({
                "id": node_id,
                "type": "result",
                "agent": agent_key,
                "agentLabel": agent_name,
                "title": agent_name,
                "body": body,
                "status": "delivered" if body else "active",
                "ts": ts,
                "time": fmt_time(ts),
                "sourceRef": {"sessionId": session_id, "messageUuid": message_id},
            })
            if last_user_id:
                add_edge({
                    "id": "edge-msg-" + message_id,
                    "from": last_user_id,
                    "to": node_id,
                    "kind": "replied",
                    "color": "green",
                })
        elif msg_type == "failure":
            if str(message.get("dispatchId") or "") in dispatch_node_ids:
                continue
            agent_name = _text(
                message.get("agentName") or message.get("from") or "Worker",
                MAX_LABEL_CHARS)
            add_node({
                "id": "msg:" + message_id,
                "type": "result",
                "agent": _agent_key(agent_name),
                "agentLabel": agent_name,
                "title": agent_name,
                "body": body,
                "status": "failed",
                "failReason": _truncate(body or "失败", 500),
                "ts": ts,
                "time": fmt_time(ts),
                "sourceRef": {"sessionId": session_id, "messageUuid": message_id},
            })
        elif msg_type in seen_message_types or not msg_type:
            continue

    nodes.sort(key=lambda row: (row.get("ts") or 0, row.get("_order") or 0))
    for node in nodes:
        node.pop("_order", None)
    node_ids = {str(node.get("id")) for node in nodes}
    clean_edges = []
    seen_edge_ids = set()
    for edge in edges:
        if not edge.get("from") or str(edge.get("from")) not in node_ids:
            continue
        if edge.get("to") and str(edge.get("to")) not in node_ids:
            continue
        edge_id = str(edge.get("id") or "")
        if not edge_id or edge_id in seen_edge_ids:
            edge_id = edge_id + "-" + str(len(clean_edges))
        seen_edge_ids.add(edge_id)
        clean = dict(edge)
        clean["id"] = edge_id
        clean["sessionId"] = session_id
        clean_edges.append(clean)
    last_ts = max([int(node.get("ts") or 0) for node in nodes] or [base_ts])
    session = {
        "id": session_id,
        "title": _truncate(objective, 90),
        "project": _text(run.get("workspaceId") or "", 120),
        "adapter": "agent-office-run",
        "source": "run",
        "createdAt": base_ts,
        "lastEventAt": last_ts,
        "messageCount": len(nodes),
    }
    return {
        "session": session,
        "nodes": nodes,
        "edges": clean_edges,
        "summary": summarize_nodes(nodes),
    }


def _agent_key(name):
    text = str(name or "").strip().lower()
    for key in _AGENT_KEYS:
        if key in text:
            return key
    if "coordinator" in text or "协调" in text:
        return "coordinator"
    slug = re.sub(r"[^a-z0-9]+", "-", text).strip("-")[:40]
    return slug or "worker"


def summarize_nodes(nodes):
    waiting = sum(
        1 for node in nodes
        if node.get("status") in ("active", "waiting", "in"))
    total_sec = sum(
        float(node.get("durationSec") or 0) for node in nodes
        if node.get("durationSec") and node.get("status") == "replied")
    return {
        "messageCount": len(nodes),
        "waitingCount": waiting,
        "repliedCount": sum(
            1 for node in nodes
            if node.get("type") == "outbound" and
            node.get("status") == "replied"),
        "failedCount": sum(
            1 for node in nodes if node.get("status") == "failed"),
        "totalSec": _js_round(total_sec),
    }


def _canonical_json(value):
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
        default=str)


def _run_snapshot_version(snapshot, adapted=None):
    snapshot = snapshot if isinstance(snapshot, dict) else {}
    run = snapshot.get("run") if isinstance(snapshot.get("run"), dict) else {}
    stamps = [
        int(node.get("ts") or 0)
        for node in (adapted or {}).get("nodes") or []
        if isinstance(node, dict)
    ]
    stamps.extend([
        _optional_ts(run.get("updatedAt")),
        _optional_ts(run.get("createdAt")),
    ])
    updated_at = max(stamps or [0])
    if updated_at <= 0:
        updated_at = _now_ms()
    if isinstance(adapted, dict):
        stable_value = {
            "session": adapted.get("session"),
            "summary": adapted.get("summary"),
            "nodes": adapted.get("nodes"),
            "edges": adapted.get("edges"),
        }
    else:
        stable_value = snapshot
    fingerprint = hashlib.sha256(
        _canonical_json(stable_value).encode("utf-8")).hexdigest()
    return updated_at, fingerprint


def _redact_export_value(value, redact):
    if isinstance(value, str):
        limit = max(len(value), MAX_FIELD_CHARS)
        out = basic_redact(value, limit=limit)
        if callable(redact):
            try:
                out = str(redact(out))
            except Exception:
                pass
            out = basic_redact(out, limit=max(len(out), MAX_FIELD_CHARS))
        return out
    if isinstance(value, list):
        return [_redact_export_value(item, redact) for item in value]
    if isinstance(value, tuple):
        return [_redact_export_value(item, redact) for item in value]
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            safe_key = (_redact_export_value(key, redact)
                        if isinstance(key, str) else key)
            out[safe_key] = _redact_export_value(item, redact)
        return out
    return value


def _markdown_inline(value):
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n")
    return " ".join(line.strip() for line in text.split("\n") if line.strip())


def _markdown_code(value):
    text = _markdown_inline(value).replace("`", "'")
    return "`" + (text or "—") + "`"


def _markdown_body_lines(value):
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n")
    lines = text.split("\n")
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    return [
        ("> " + line.rstrip()) if line.strip() else ">"
        for line in lines
    ]


def _markdown_export(data):
    session = data.get("session") if isinstance(
        data.get("session"), dict) else {}
    nodes = data.get("nodes") if isinstance(data.get("nodes"), list) else []
    edges = data.get("edges") if isinstance(data.get("edges"), list) else []
    summary = data.get("summary") if isinstance(
        data.get("summary"), dict) else summarize_nodes(nodes)
    title = _markdown_inline(
        session.get("title") or session.get("id") or "未命名会话")
    lines = ["# 协作时间线：" + title, ""]
    lines.append("- 会话 ID：" + _markdown_code(session.get("id") or "—"))
    if session.get("project"):
        lines.append("- 项目：" + _markdown_inline(session.get("project")))
    if session.get("adapter"):
        lines.append("- 适配器：" + _markdown_inline(session.get("adapter")))
    if session.get("source"):
        lines.append("- 来源：" + _markdown_inline(session.get("source")))

    total_duration = duration_text(summary.get("totalSec") or 0) or "0 秒"
    lines.extend([
        "",
        "## 统计",
        "",
        "- 事件数：" + str(summary.get("messageCount", len(nodes)) or 0),
        "- 等待中：" + str(summary.get("waitingCount", 0) or 0),
        "- 已回复：" + str(summary.get("repliedCount", 0) or 0),
        "- 未送达：" + str(summary.get("failedCount", 0) or 0),
        "- 总用时：" + total_duration,
        "",
        "## 节点",
        "",
    ])
    if not nodes:
        lines.append("- 暂无节点")
        lines.append("")
    for index, node in enumerate(nodes, 1):
        if not isinstance(node, dict):
            continue
        node_title = _markdown_inline(
            node.get("title") or node.get("type") or "事件")
        lines.append("### %d. %s · %s" % (
            index, node.get("time") or "—", node_title))
        lines.append("- 类型：%s · 状态：%s" % (
            _markdown_inline(node.get("type") or "event"),
            _markdown_inline(node.get("status") or "none")))
        agent_name = _markdown_inline(
            node.get("agentLabel") or node.get("agent") or "—")
        target_name = _markdown_inline(node.get("target") or "")
        if target_name:
            lines.append("- 关系：%s → %s" % (agent_name, target_name))
        else:
            lines.append("- Agent：" + agent_name)
        duration = node.get("duration") or node.get("durationText")
        if duration:
            lines.append("- 用时：" + _markdown_inline(duration))
        if node.get("body"):
            lines.extend(["- 内容：", ""])
            lines.extend(_markdown_body_lines(node.get("body")))
            lines.append("")
        if node.get("failReason"):
            lines.append("- 未送达原因：" +
                         _markdown_inline(node.get("failReason")))
        action_lines = []
        for action in node.get("actions") or []:
            if not isinstance(action, dict):
                continue
            text = _markdown_inline(" ".join(part for part in [
                str(action.get("icon") or ""),
                str(action.get("text") or "")] if part))
            if action.get("diff"):
                text = (text + "（" + _markdown_inline(action.get("diff")) +
                        "）").strip()
            if text:
                action_lines.append(text)
        if action_lines:
            lines.append("- 动作：")
            for action_text in action_lines[:MAX_ACTIONS]:
                lines.append("  - " + action_text)
        lines.append("")

    lines.extend(["## 边关系", ""])
    edge_lines = []
    for edge in edges:
        if not isinstance(edge, dict):
            continue
        from_id = edge.get("from") or "—"
        to_id = edge.get("to") or "（未送达）"
        detail = "- %s → %s · %s" % (
            _markdown_code(from_id), _markdown_code(to_id),
            _markdown_inline(edge.get("kind") or "related"))
        if edge.get("label"):
            detail += " · " + _markdown_inline(edge.get("label"))
        edge_lines.append(detail)
    lines.extend(edge_lines or ["- 暂无连线"])
    return "\n".join(lines).rstrip() + "\n"


# ------------------------------------------------------------------ store
class TimelineStore:
    def __init__(self, state_dir, redact=None, clock=None):
        self.path = Path(state_dir) / "timeline.json"
        self.lock = threading.RLock()
        self.redact = redact
        self.clock = clock or _now_ms
        self.data = self._load()

    def _empty(self):
        return {"version": VERSION, "sessions": {}, "nodes": {},
                "edges": {}}

    def _corrupt_backup(self):
        backup = self.path.with_name(
            self.path.name + ".corrupt-" +
            _iso_from_ms(_now_ms()).replace(":", ""))
        try:
            os.replace(self.path, backup)
        except OSError:
            pass

    def _load(self):
        if not self.path.exists():
            return self._empty()
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except Exception:
            self._corrupt_backup()
            return self._empty()
        if not isinstance(raw, dict):
            return self._empty()
        data = self._empty()
        sessions = raw.get("sessions")
        if isinstance(sessions, dict):
            for key, row in sessions.items():
                if isinstance(row, dict) and _SESSION_ID_RE.match(str(key)):
                    row = dict(row)
                    row["id"] = str(key)
                    data["sessions"][str(key)] = row
        nodes = raw.get("nodes")
        if isinstance(nodes, dict):
            for sid, rows in nodes.items():
                if not isinstance(rows, dict) or sid not in data["sessions"]:
                    continue
                clean = {}
                for nid, node in rows.items():
                    if isinstance(node, dict) and node.get("id"):
                        clean[str(nid)] = node
                data["nodes"][str(sid)] = clean
        edges = raw.get("edges")
        if isinstance(edges, dict):
            for sid, rows in edges.items():
                if not isinstance(rows, dict) or sid not in data["sessions"]:
                    continue
                clean = {}
                for eid, edge in rows.items():
                    if isinstance(edge, dict) and edge.get("id"):
                        clean[str(eid)] = edge
                data["edges"][str(sid)] = clean
        return data

    def _save_locked(self):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        payload = json.dumps(self.data, ensure_ascii=False, indent=2)
        fd, tmp = tempfile.mkstemp(
            dir=str(self.path.parent), prefix=".timeline-",
            suffix=".json")
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                fd = None
                handle.write(payload)
                handle.flush()
                try:
                    os.fsync(handle.fileno())
                except OSError:
                    pass
            os.replace(tmp, self.path)
            os.chmod(self.path, 0o600)
        except Exception:
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    def _redact(self, value):
        return _redact_tree(value, self.redact)

    def _drop_session_locked(self, session_id):
        self.data["sessions"].pop(session_id, None)
        self.data["nodes"].pop(session_id, None)
        self.data["edges"].pop(session_id, None)

    def _ensure_session_locked(self, session_id, patch=None):
        session_id = _validate_session_id(session_id)
        sessions = self.data["sessions"]
        now = int(self.clock())
        if session_id not in sessions:
            if len(sessions) >= MAX_SESSIONS:
                oldest = min(
                    sessions,
                    key=lambda sid: int(
                        (sessions.get(sid) or {}).get("lastEventAt") or 0))
                if oldest != session_id:
                    self._drop_session_locked(oldest)
            sessions[session_id] = self._redact({
                "id": session_id,
                "title": session_id[:12],
                "project": "",
                "adapter": None,
                "source": "import",
                "createdAt": now,
                "lastEventAt": now,
                "messageCount": 0,
            })
        row = sessions[session_id]
        if isinstance(patch, dict):
            if "title" in patch and patch.get("title"):
                row["title"] = _text(patch.get("title"), MAX_TITLE_CHARS)
            if "project" in patch and patch.get("project") is not None:
                row["project"] = _text(patch.get("project"), 500)
            if "adapter" in patch and patch.get("adapter") is not None:
                row["adapter"] = _text(patch.get("adapter"), 80) or None
            if "source" in patch and patch.get("source"):
                row["source"] = _text(patch.get("source"), 40)
            row = self._redact(row)
            sessions[session_id] = row
        return sessions[session_id]

    def ensure_session(self, session_id, patch=None):
        with self.lock:
            row = self._ensure_session_locked(session_id, patch)
            self._save_locked()
            return copy.deepcopy(row)

    def upsert_session(self, session_id, patch=None):
        with self.lock:
            row = self._ensure_session_locked(session_id, patch)
            row["lastEventAt"] = int(self.clock())
            row = self._redact(row)
            self.data["sessions"][session_id] = row
            self._save_locked()
            return copy.deepcopy(row)

    def get_session(self, session_id):
        with self.lock:
            row = self.data["sessions"].get(str(session_id))
            return copy.deepcopy(row) if row else None

    def list_sessions(self):
        with self.lock:
            rows = []
            for row in self.data["sessions"].values():
                item = copy.deepcopy(row)
                item["summary"] = self.summary(item["id"])
                rows.append(item)
            rows.sort(
                key=lambda row: int(row.get("lastEventAt") or 0),
                reverse=True)
            return rows

    def rename_session(self, session_id, title):
        session_id = _validate_session_id(session_id)
        if not isinstance(title, str):
            raise TimelineError(
                "title must be a string", "invalid_title", 400)
        clean = title.strip()
        if not clean or len(clean) > MAX_SESSION_TITLE_CHARS:
            raise TimelineError(
                "title must be 1..80 characters", "invalid_title", 400)
        with self.lock:
            previous = self.data["sessions"].get(session_id)
            if not isinstance(previous, dict):
                raise TimelineError("session not found", "not_found", 404)
            row = copy.deepcopy(previous)
            safe_title = self._redact(clean)
            if not isinstance(safe_title, str):
                safe_title = str(safe_title)
            safe_title = _text(
                safe_title, MAX_SESSION_TITLE_CHARS).strip()
            row["title"] = safe_title or session_id[:MAX_SESSION_TITLE_CHARS]
            self.data["sessions"][session_id] = row
            try:
                self._save_locked()
            except Exception:
                self.data["sessions"][session_id] = previous
                raise TimelineError(
                    "failed to save timeline",
                    "timeline_save_failed", 500)
            return copy.deepcopy(row)

    def delete_session(self, session_id):
        session_id = _validate_session_id(session_id)
        with self.lock:
            if session_id not in self.data["sessions"]:
                raise TimelineError("session not found", "not_found", 404)
            snapshot = {
                "session": copy.deepcopy(
                    self.data["sessions"].get(session_id)),
                "nodes": copy.deepcopy(
                    self.data["nodes"].get(session_id)),
                "edges": copy.deepcopy(
                    self.data["edges"].get(session_id)),
            }
            self._drop_session_locked(session_id)
            try:
                self._save_locked()
            except Exception:
                self.data["sessions"][session_id] = snapshot["session"]
                if snapshot["nodes"] is not None:
                    self.data["nodes"][session_id] = snapshot["nodes"]
                if snapshot["edges"] is not None:
                    self.data["edges"][session_id] = snapshot["edges"]
                raise TimelineError(
                    "failed to save timeline",
                    "timeline_save_failed", 500)
            return {"ok": True, "deleted": session_id}

    def export_session(self, session_id, fmt="json"):
        session_id = _validate_session_id(session_id)
        fmt = _normalize_export_format(fmt)
        data = self.timeline(session_id)
        if not data.get("session"):
            raise TimelineError("session not found", "not_found", 404)
        exported = _redact_export_value({
            "session": data.get("session"),
            "summary": data.get("summary") or summarize_nodes(
                data.get("nodes") or []),
            "nodes": data.get("nodes") or [],
            "edges": data.get("edges") or [],
        }, self.redact)
        if fmt == "json":
            return json.dumps(
                exported, ensure_ascii=False, indent=2) + "\n"
        return _markdown_export(exported)

    def _sanitize_node(self, session_id, node):
        if not isinstance(node, dict):
            raise TimelineError("node must be an object", "bad_node", 400)
        raw_id = _text(node.get("id") or "", 240).strip()
        if not raw_id:
            raise TimelineError("node id is required", "bad_node", 400)
        raw_id = raw_id[:MAX_ID_CHARS]
        ts_raw = node.get("ts")
        if ts_raw is None or ts_raw == "":
            ts_raw = node.get("time")
        ts = to_ts(ts_raw) if ts_raw not in (None, "") else int(self.clock())
        actions = []
        if isinstance(node.get("actions"), list):
            for act in node["actions"][:MAX_ACTIONS]:
                if not isinstance(act, dict):
                    continue
                entry = {
                    "icon": _text(act.get("icon") or "·", 8),
                    "text": _text(act.get("text") or "", MAX_ACTION_TEXT),
                }
                if act.get("diff"):
                    entry["diff"] = _text(act.get("diff"), 160)
                actions.append(entry)
        out = {
            "id": raw_id,
            "sessionId": session_id,
            "ts": ts,
            "time": node.get("time") or fmt_time(ts),
            "type": _text(node.get("type") or "result", 40),
            "agent": _text(node.get("agent") or "worker", 80),
            "target": _text(node.get("target") or "", 80) or None,
            "title": _text(node.get("title") or "", MAX_TITLE_CHARS),
            "body": _text(node.get("body") or "", MAX_BODY_CHARS),
            "status": _text(node.get("status") or "none", 40),
            "parentId": (_text(node.get("parentId"), MAX_ID_CHARS).strip()
                         or None),
            "actions": actions,
            "sourceRef": (copy.deepcopy(node.get("sourceRef"))
                          if isinstance(node.get("sourceRef"), dict) else {}),
        }
        for key in ("agentLabel", "duration", "durationText", "failReason",
                    "link"):
            if node.get(key) not in (None, ""):
                out[key] = _text(node.get(key), 500)
        for key in ("durationSec",):
            if node.get(key) is not None:
                try:
                    out[key] = max(0, _js_round(node.get(key)))
                except Exception:
                    pass
        bubble = node.get("bubble")
        if isinstance(bubble, dict) and bubble.get("text"):
            out["bubble"] = {
                "text": _text(bubble.get("text"), 300),
                "cls": _text(bubble.get("cls") or "g", 8),
            }
        return self._redact(out)

    def upsert_node(self, session_id, node):
        session_id = _validate_session_id(session_id)
        with self.lock:
            self._ensure_session_locked(session_id)
            nodes = self.data["nodes"].setdefault(session_id, {})
            clean = self._sanitize_node(session_id, node)
            node_id = clean["id"]
            prev = nodes.get(node_id)
            if prev:
                merged = dict(prev)
                for key, value in clean.items():
                    if key == "actions" and not value:
                        continue
                    if key in ("sourceRef", "bubble") and not value:
                        continue
                    merged[key] = value
                clean = merged
            elif len(nodes) >= MAX_NODES_PER_SESSION:
                raise TimelineError("too many nodes in session",
                                    "session_full", 413)
            nodes[node_id] = clean
            self._touch_session_locked(session_id)
            self._save_locked()
            return copy.deepcopy(clean)

    def find_node(self, session_id, node_id):
        with self.lock:
            node = (self.data["nodes"].get(str(session_id)) or {}).get(
                str(node_id))
            return copy.deepcopy(node) if node else None

    def nodes_of_session(self, session_id):
        with self.lock:
            rows = list((self.data["nodes"].get(str(session_id)) or {}).values())
            rows = sorted(rows, key=lambda row: int(row.get("ts") or 0))
            return copy.deepcopy(rows)

    def _sanitize_edge(self, session_id, edge):
        if not isinstance(edge, dict):
            raise TimelineError("edge must be an object", "bad_edge", 400)
        edge_id = _text(edge.get("id") or "", 240).strip()[:MAX_ID_CHARS]
        if not edge_id:
            raise TimelineError("edge id is required", "bad_edge", 400)
        out = {
            "id": edge_id,
            "sessionId": session_id,
            "from": _text(edge.get("from") or "", MAX_ID_CHARS),
            "to": _text(edge.get("to") or "", MAX_ID_CHARS) or None,
            "kind": _text(edge.get("kind") or "replied", 40),
            "color": _text(edge.get("color") or "green", 20),
            "dashed": bool(edge.get("dashed")),
            "label": _text(edge.get("label") or "", 120),
            "target": _text(edge.get("target") or "", 80) or None,
        }
        return self._redact(out)

    def upsert_edge(self, session_id, edge):
        session_id = _validate_session_id(session_id)
        with self.lock:
            self._ensure_session_locked(session_id)
            edges = self.data["edges"].setdefault(session_id, {})
            clean = self._sanitize_edge(session_id, edge)
            edge_id = clean["id"]
            if edge_id not in edges and len(edges) >= MAX_EDGES_PER_SESSION:
                raise TimelineError("too many edges in session",
                                    "session_full", 413)
            prev = edges.get(edge_id)
            if prev:
                merged = dict(prev)
                merged.update(clean)
                clean = merged
            edges[edge_id] = clean
            self._save_locked()
            return copy.deepcopy(clean)

    def edges_of_session(self, session_id):
        with self.lock:
            rows = list((self.data["edges"].get(str(session_id)) or {}).values())
            return copy.deepcopy(rows)

    def _touch_session_locked(self, session_id):
        row = self.data["sessions"].get(session_id)
        if row:
            row["lastEventAt"] = int(self.clock())
            row["messageCount"] = len(
                self.data["nodes"].get(session_id) or {})

    def summary(self, session_id):
        return summarize_nodes(self.nodes_of_session(session_id))

    def timeline(self, session_id):
        with self.lock:
            session = self.get_session(session_id)
            nodes = self.nodes_of_session(session_id)
            edges = self.edges_of_session(session_id)
            return {
                "session": session,
                "nodes": nodes,
                "edges": edges,
                "summary": summarize_nodes(nodes),
            }

    def events(self, session_id, since=0):
        try:
            since_ms = int(float(since or 0))
        except (TypeError, ValueError):
            since_ms = 0
        with self.lock:
            rows = [
                row for row in self.nodes_of_session(session_id)
                if int(row.get("ts") or 0) > since_ms]
            return {"nodes": rows,
                    "edges": self.edges_of_session(session_id)}


# --------------------------------------------------------- state machine
class Normalizer:
    def __init__(self, store):
        self.store = store
        self.seq = 0

    def _next_id(self, prefix):
        self.seq += 1
        return "%s-%s-%d" % (
            prefix, _base36(int(self.store.clock())), self.seq)

    def ingest_adapted(self, session_id, adapted, session_patch=None):
        session_id = _validate_session_id(session_id)
        adapted = adapted if isinstance(adapted, dict) else {}
        patch = session_patch if isinstance(session_patch, dict) else {}
        session = adapted.get("session") if isinstance(
            adapted.get("session"), dict) else {}
        title = (patch.get("title") or session.get("cwd") or session_id)
        project = session.get("cwd") or patch.get("project") or ""
        adapter = session.get("adapter") or patch.get("adapter")
        self.store.upsert_session(session_id, {
            "title": title,
            "project": project,
            "adapter": adapter,
            "source": patch.get("source") or "import",
        })
        node_ids = set()
        for raw in adapted.get("nodes") or []:
            if not isinstance(raw, dict):
                continue
            node = dict(raw)
            ts_source = raw.get("ts")
            if ts_source is None or ts_source == "":
                ts_source = raw.get("time")
            node["ts"] = to_ts(ts_source) if ts_source not in (
                None, "") else int(self.store.clock())
            if not node.get("time"):
                node["time"] = fmt_time(node["ts"])
            saved = self.store.upsert_node(session_id, node)
            node_ids.add(saved["id"])
        for edge in adapted.get("edges") or []:
            if not isinstance(edge, dict):
                continue
            if str(edge.get("from") or "") not in node_ids:
                continue
            if edge.get("to") and str(edge.get("to")) not in node_ids:
                continue
            clean = {
                "id": edge.get("id") or self._next_id("edge"),
                "from": edge.get("from"),
                "to": edge.get("to") or None,
                "kind": edge.get("kind") or "replied",
                "color": edge.get("color") or "green",
                "dashed": bool(edge.get("dashed")),
                "label": edge.get("label") or "",
                "target": edge.get("target") or None,
            }
            self.store.upsert_edge(session_id, clean)
        for node in self.store.nodes_of_session(session_id):
            if node.get("parentId") and node.get("type") == "child_node":
                edge_id = ("edge-child-" + str(node.get("id")))[
                    :MAX_ID_CHARS]
                self.store.upsert_edge(session_id, {
                    "id": edge_id,
                    "from": node.get("parentId"),
                    "to": node.get("id"),
                    "kind": "child",
                    "color": "gray",
                })
        return self.store.timeline(session_id)

    def record_outbound(self, session_id, receipt):
        session_id = _validate_session_id(session_id)
        self.store.ensure_session(session_id, {"source": "broker"})
        ts = to_ts(receipt.get("ts"))
        message_id = _validate_message_id(
            receipt.get("messageId")) or self._next_id("msg")
        target = _text(receipt.get("target"), 120).strip()
        node = self.store.upsert_node(session_id, {
            "id": message_id,
            "type": "outbound",
            "agent": _text(receipt.get("from") or "you", 80),
            "target": target,
            "title": _text(receipt.get("title") or
                           ("发给 " + target), MAX_TITLE_CHARS),
            "body": _text(receipt.get("body") or "", MAX_BODY_CHARS),
            "status": STATUS["WAITING"],
            "ts": ts,
            "time": fmt_time(ts),
            "sourceRef": {"sessionId": session_id,
                          "messageUuid": message_id},
        })
        return {"ok": True, "node": node}

    def record_delivered(self, session_id, receipt):
        message_id = _text(receipt.get("messageId"), MAX_ID_CHARS)
        node = self.store.find_node(session_id, message_id)
        if not node:
            return {"ok": False, "reason": "出站消息不存在"}
        if not self._can_transition(node.get("status"), STATUS["DELIVERED"]):
            return {"ok": False,
                    "reason": "状态 %s 不能转 delivered" % node.get("status")}
        node["status"] = STATUS["DELIVERED"]
        node = self.store.upsert_node(session_id, node)
        self.store.upsert_edge(session_id, {
            "id": "edge-del-" + message_id,
            "from": message_id,
            "kind": "delivered",
            "target": node.get("target"),
        })
        return {"ok": True, "node": node}

    def record_reply(self, session_id, receipt):
        message_id = _text(receipt.get("messageId"), MAX_ID_CHARS)
        outbound = self.store.find_node(session_id, message_id)
        if not outbound:
            return {"ok": False, "reason": "出站消息不存在"}
        if outbound.get("status") not in ("waiting", "delivered"):
            return {"ok": False,
                    "reason": "状态 %s 不能收 reply" % outbound.get("status")}
        ts = to_ts(receipt.get("ts"))
        reply_id = _validate_message_id(
            receipt.get("replyId")) or self._next_id("reply")
        start = outbound.get("ts")
        try:
            start_ms = int(start) if start is not None else ts
        except (TypeError, ValueError):
            start_ms = ts
        duration_sec = max(0, _js_round((ts - start_ms) / 1000.0))
        actions = []
        if isinstance(receipt.get("actions"), list):
            for act in receipt["actions"][:MAX_ACTIONS]:
                if isinstance(act, dict):
                    entry = {
                        "icon": _text(act.get("icon") or "·", 8),
                        "text": _text(act.get("text") or "",
                                      MAX_ACTION_TEXT),
                    }
                    if act.get("diff"):
                        entry["diff"] = _text(act.get("diff"), 160)
                    actions.append(entry)
        reply_node = self.store.upsert_node(session_id, {
            "id": reply_id,
            "type": "reply",
            "agent": _text(receipt.get("from") or outbound.get("target"),
                           80),
            "target": outbound.get("agent"),
            "parentId": outbound.get("id"),
            "title": _text(receipt.get("title") or
                           ("%s 回复" % outbound.get("target")),
                           MAX_TITLE_CHARS),
            "body": _text(receipt.get("body") or "", MAX_BODY_CHARS),
            "actions": actions,
            "status": STATUS["REPLIED"],
            "ts": ts,
            "time": fmt_time(ts),
            "sourceRef": {"sessionId": session_id, "messageUuid": reply_id},
        })
        outbound["status"] = STATUS["REPLIED"]
        outbound["durationSec"] = duration_sec
        outbound["durationText"] = duration_text(duration_sec)
        outbound["duration"] = duration_text(duration_sec)
        saved = self.store.upsert_node(session_id, outbound)
        self.store.upsert_edge(session_id, {
            "id": "edge-reply-" + message_id,
            "from": outbound.get("id"),
            "to": reply_node.get("id"),
            "kind": "replied",
            "color": "green",
            "label": outbound.get("durationText") or "",
            "target": outbound.get("target"),
        })
        return {"ok": True, "outbound": saved, "replyNode": reply_node,
                "durationSec": duration_sec}

    def record_failed(self, session_id, receipt):
        message_id = _text(receipt.get("messageId"), MAX_ID_CHARS)
        node = self.store.find_node(session_id, message_id)
        if not node:
            return {"ok": False, "reason": "出站消息不存在"}
        if not self._can_transition(node.get("status"), STATUS["FAILED"]):
            return {"ok": False,
                    "reason": "状态 %s 不能转 failed" % node.get("status")}
        node["status"] = STATUS["FAILED"]
        node["failReason"] = _text(
            receipt.get("reason") or "没有送达", 500)
        saved = self.store.upsert_node(session_id, node)
        self.store.upsert_edge(session_id, {
            "id": "edge-fail-" + message_id,
            "from": message_id,
            "kind": "failed",
            "dashed": True,
            "target": node.get("target"),
        })
        return {"ok": True, "node": saved}

    def record_inbound(self, session_id, receipt):
        session_id = _validate_session_id(session_id)
        self.store.ensure_session(session_id, {"source": "broker"})
        ts = to_ts(receipt.get("ts"))
        sender = _text(receipt.get("from"), 80).strip()
        message_id = _validate_message_id(
            receipt.get("messageId")) or self._next_id("in")
        node = self.store.upsert_node(session_id, {
            "id": message_id,
            "type": "inbound",
            "agent": sender,
            "target": sender,
            "title": _text(receipt.get("title") or
                           ("%s 发来" % sender), MAX_TITLE_CHARS),
            "body": _text(receipt.get("body") or "", MAX_BODY_CHARS),
            "status": STATUS["IN"],
            "ts": ts,
            "time": fmt_time(ts),
            "sourceRef": {"sessionId": session_id,
                          "messageUuid": message_id},
        })
        self.store.upsert_edge(session_id, {
            "id": "edge-in-" + message_id,
            "from": message_id,
            "kind": "inbound",
            "color": "blue",
            "target": sender,
        })
        return {"ok": True, "node": node}

    def _can_transition(self, current, target):
        return target in (TRANSITIONS.get(current) or [])


class BrokerGateway:
    def __init__(self, store):
        self.normalizer = Normalizer(store)

    def handle(self, event_type, session_id, receipt):
        errors = self._validate(event_type, receipt)
        if errors:
            return {"ok": False, "errors": errors}
        try:
            session_id = _validate_session_id(session_id)
        except TimelineError:
            return {"ok": False, "errors": ["sessionId 无效"]}
        if event_type == "outbound":
            return self.normalizer.record_outbound(session_id, receipt)
        if event_type == "delivered":
            return self.normalizer.record_delivered(session_id, receipt)
        if event_type == "reply":
            return self.normalizer.record_reply(session_id, receipt)
        if event_type == "failed":
            return self.normalizer.record_failed(session_id, receipt)
        if event_type == "inbound":
            return self.normalizer.record_inbound(session_id, receipt)
        return {"ok": False, "errors": ["未知事件类型: %s" % event_type]}

    def _validate(self, event_type, receipt):
        errors = []
        if not isinstance(receipt, dict):
            return ["回执报文必须是 JSON 对象"]
        for field in REQUIRED.get(event_type) or []:
            value = receipt.get(field)
            if value is None or value == "":
                errors.append("缺少字段 " + field)
        return errors

    def ingest_adapted(self, session_id, adapted, patch=None):
        return self.normalizer.ingest_adapted(session_id, adapted, patch)


# ------------------------------------------------------ import/run helpers
def derive_session_id(adapted, requested="", fallback_text=""):
    if requested:
        return _validate_session_id(requested)
    candidate = (adapted.get("session") or {}).get("id")
    if candidate and _SESSION_ID_RE.match(str(candidate)):
        return str(candidate)
    digest = hashlib.sha256(
        (str(fallback_text or "") + "|" + str(candidate or "")).encode(
            "utf-8")).hexdigest()[:12]
    return "sess-" + digest


def import_jsonl(store, gateway, body):
    """Validate and persist a JSONL import. Returns the stored timeline."""
    body = body if isinstance(body, dict) else {}
    content = body.get("content")
    if not isinstance(content, str):
        raise TimelineError("content must be a string", "bad_input", 400)
    if not content.strip():
        raise TimelineError("content is required", "bad_input", 400)
    if len(content) > MAX_IMPORT_CHARS:
        raise TimelineError("content is too large", "payload_too_large", 413)
    agent = body.get("agent") or "auto"
    if agent not in ("auto", "claude", "codex"):
        raise TimelineError("agent must be auto, claude or codex",
                            "bad_input", 400)
    adapted = adapt_text(content, agent)
    if not adapted.get("nodes"):
        raise TimelineError("未解析到有效节点", "no_nodes", 400)
    session_id = derive_session_id(
        adapted, requested=_text(body.get("sessionId"), 120).strip(),
        fallback_text=content[:4096])
    file_name = _text(body.get("fileName") or body.get("title"), 160).strip()
    project = _text((adapted.get("session") or {}).get("cwd"), 500)
    title = file_name or project or session_id
    timeline = gateway.ingest_adapted(session_id, adapted, {
        "title": title,
        "project": project,
        "adapter": (adapted.get("session") or {}).get("adapter"),
        "source": "import",
    })
    return timeline


# -------------------------------------------------------------- self-test
def run_self_test():
    sample_claude = "\n".join([
        '{"type":"user","uuid":"u1","parentUuid":null,'
        '"timestamp":"2026-12-17T14:05:00.000Z","sessionId":"sess-claude-001",'
        '"isSidechain":false,"message":{"role":"user","content":"登录后回到原来的页面。",'
        '"origin":{"kind":"human"}}}',
        '{"type":"assistant","uuid":"a1","parentUuid":"u1",'
        '"timestamp":"2026-12-17T14:12:03.000Z","sessionId":"sess-claude-001",'
        '"isSidechain":false,"message":{"role":"assistant","content":['
        '{"type":"text","text":"已在 redirect.ts 保存 returnTo。"},'
        '{"type":"tool_use","name":"Edit","input":{"file_path":"src/auth/redirect.ts","diff":"+24 -3"}}]}}',
        '{"type":"user","uuid":"u2","parentUuid":"a1",'
        '"timestamp":"2026-12-17T14:12:04.000Z","sessionId":"sess-claude-001",'
        '"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"a1","content":"ok"}]}}',
        '{"type":"assistant","uuid":"s1","parentUuid":"a2",'
        '"timestamp":"2026-12-17T14:33:10.000Z","sessionId":"sess-claude-001",'
        '"isSidechain":true,"message":{"role":"assistant","content":[{"type":"text","text":"子会话"}]}}',
    ])
    assert len(adapt_text(sample_claude)["nodes"]) == 3
    store = TimelineStore(tempfile.mkdtemp(prefix="ao-timeline-selftest-"))
    broker = BrokerGateway(store)
    broker.handle("outbound", "sess-test", {
        "messageId": "m1", "from": "claude", "target": "codex",
        "body": "登录页算限流吗？"})
    broker.handle("delivered", "sess-test", {"messageId": "m1"})
    result = broker.handle("reply", "sess-test", {
        "messageId": "m1", "from": "codex", "body": "只限 /api/*。"})
    assert result.get("ok"), result
    assert store.find_node("sess-test", "m1")["status"] == "replied"
    print("timeline self-test ok")


def handle_http(handler, method, path, qs=None, body=None, store=None,
                gateway=None, orchestration=None, all_secrets=None,
                run_secrets=None, redact=None, worker_events=None):
    """HTTP route adapter used by bridge.py for /timeline/* endpoints."""
    if not getattr(handler, "browser", False):
        handler.send_json({
            "error": "browser session required",
            "code": "unauthorized",
        }, 401)
        return
    if not store or not gateway:
        handler.send_json({
            "error": "timeline backend is not available",
            "code": "no_timeline",
        }, 503)
        return
    qs = qs if isinstance(qs, dict) else {}
    parts = [part for part in path.split("/") if part]
    all_secrets = list(all_secrets() if callable(all_secrets) else [])
    extra_secrets = []
    redact = redact if callable(redact) else (lambda payload, secrets: payload)
    try:
        if method == "GET":
            if (len(parts) == 2 and parts[0] == "timeline" and
                    parts[1] == "sessions"):
                payload = {"ok": True, "sessions": store.list_sessions()}
            elif (len(parts) == 4 and parts[0] == "timeline" and
                  parts[1] == "sessions" and parts[3] == "timeline"):
                session_id = unquote(parts[2])
                if not store.get_session(session_id):
                    raise TimelineError(
                        "session not found", "not_found", 404)
                payload = {"ok": True,
                           "timeline": store.timeline(session_id)}
            elif (len(parts) == 4 and parts[0] == "timeline" and
                  parts[1] == "sessions" and parts[3] == "events"):
                session_id = unquote(parts[2])
                if not store.get_session(session_id):
                    raise TimelineError(
                        "session not found", "not_found", 404)
                since = _query_first(qs, "since", "0")
                data = store.events(session_id, since)
                payload = {"ok": True, "nodes": data["nodes"],
                           "edges": data["edges"]}
            elif (len(parts) == 4 and parts[0] == "timeline" and
                  parts[1] == "sessions" and
                  parts[3] in ("export", "export.json", "export.md",
                               "export.markdown")):
                session_id = unquote(parts[2])
                suffix_format = {
                    "export.json": "json",
                    "export.md": "markdown",
                    "export.markdown": "markdown",
                }.get(parts[3], "")
                requested_format = _query_first(qs, "format", "")
                if not requested_format:
                    requested_format = suffix_format
                if not requested_format:
                    accept = _header_value(handler, "Accept").lower()
                    if "text/markdown" in accept or "text/x-markdown" in accept:
                        requested_format = "markdown"
                    elif "application/json" in accept:
                        requested_format = "json"
                export_format = _normalize_export_format(
                    requested_format or "json")
                payload = {
                    "ok": True,
                    "format": export_format,
                    "content": store.export_session(
                        session_id, export_format),
                }
            elif (len(parts) == 3 and parts[0] == "timeline" and
                  parts[1] == "runs"):
                if not orchestration:
                    raise TimelineError(
                        "orchestration is unavailable",
                        "no_orchestration", 503)
                run_id = unquote(parts[2])
                snapshot = orchestration.snapshot(
                    run_id, include_diff=False)
                if callable(worker_events):
                    worker_map = {}
                    for item in (snapshot.get("dispatches") or []):
                        if not isinstance(item, dict) or not item.get("id"):
                            continue
                        if item.get("removed"):
                            continue
                        try:
                            raw_events = worker_events(item) or []
                        except Exception:
                            raw_events = []
                        if isinstance(raw_events, list) and raw_events:
                            worker_map[str(item["id"])] = raw_events[:24]
                    snapshot = dict(snapshot)
                    snapshot["workerEvents"] = worker_map
                if callable(run_secrets):
                    extra_secrets = list(run_secrets(run_id) or [])
                adapted = adapt_run_timeline(snapshot)
                updated_at, fingerprint = _run_snapshot_version(
                    snapshot, adapted)
                adapted["updatedAt"] = updated_at
                adapted["fingerprint"] = fingerprint
                payload = {
                    "ok": True,
                    "timeline": adapted,
                    "updatedAt": updated_at,
                    "fingerprint": fingerprint,
                }
            else:
                raise TimelineError("not found", "not_found", 404)
        elif method == "POST":
            if (len(parts) == 3 and parts[0] == "timeline" and
                    parts[1] == "sessions" and parts[2] == "import"):
                payload = {
                    "ok": True,
                    "timeline": import_jsonl(
                        store, gateway,
                        body if isinstance(body, dict) else {}),
                }
            elif (len(parts) == 3 and parts[0] == "timeline" and
                  parts[1] == "broker" and
                  parts[2] in RECEIPT_EVENTS):
                raw_body = body if isinstance(body, dict) else {}
                session_id = str(raw_body.get("sessionId") or "")
                receipt = (raw_body.get("receipt")
                           if isinstance(raw_body.get("receipt"), dict)
                           else raw_body)
                result = gateway.handle(parts[2], session_id, receipt)
                if not result.get("ok"):
                    errors = result.get("errors") or [
                        result.get("reason") or "broker failed"]
                    raise TimelineError(
                        "; ".join(str(item) for item in errors),
                        "broker_rejected", 422)
                payload = {"ok": True, "result": result}
            elif (len(parts) == 4 and parts[0] == "timeline" and
                  parts[1] == "sessions" and parts[3] == "receipt"):
                raw_body = body if isinstance(body, dict) else {}
                event_type = str(raw_body.get("event") or "").strip().lower()
                if event_type not in RECEIPT_EVENTS:
                    raise TimelineError(
                        "event must be one of " + ", ".join(RECEIPT_EVENTS),
                        "invalid_event", 400)
                session_id = unquote(parts[2])
                if isinstance(raw_body.get("receipt"), dict):
                    receipt = dict(raw_body["receipt"])
                else:
                    receipt = dict(raw_body)
                receipt.pop("event", None)
                result = gateway.handle(event_type, session_id, receipt)
                if not result.get("ok"):
                    errors = result.get("errors") or [
                        result.get("reason") or "broker failed"]
                    raise TimelineError(
                        "; ".join(str(item) for item in errors),
                        "broker_rejected", 422)
                payload = {"ok": True, "result": result}
                if isinstance(result.get("node"), dict):
                    payload["node"] = result["node"]
            else:
                raise TimelineError("not found", "not_found", 404)
        elif method == "PATCH":
            if (len(parts) == 3 and parts[0] == "timeline" and
                    parts[1] == "sessions"):
                raw_body = body if isinstance(body, dict) else {}
                if "title" not in raw_body:
                    raise TimelineError(
                        "title is required", "invalid_title", 400)
                row = store.rename_session(
                    unquote(parts[2]), raw_body.get("title"))
                payload = {"ok": True, "session": row}
            else:
                raise TimelineError("not found", "not_found", 404)
        elif method == "DELETE":
            if (len(parts) == 3 and parts[0] == "timeline" and
                    parts[1] == "sessions"):
                result = store.delete_session(unquote(parts[2]))
                payload = {"ok": True, **result}
            else:
                raise TimelineError("not found", "not_found", 404)
        else:
            raise TimelineError(
                "method not allowed", "method_not_allowed", 405)
    except TimelineError as exc:
        handler.send_json(redact(
            {"error": str(exc), "code": exc.code},
            all_secrets + extra_secrets), exc.status)
        return
    except Exception as exc:
        status = int(getattr(exc, "status", 0) or 0)
        code = str(getattr(exc, "code", "") or "")
        if status and code:
            handler.send_json(redact(
                {"error": str(exc), "code": code},
                all_secrets + extra_secrets), status)
            return
        handler.send_json(redact(
            {"error": "timeline operation failed",
             "code": "timeline_failed"},
            all_secrets + extra_secrets), 500)
        return
    handler.send_json(redact(payload, all_secrets + extra_secrets))


if __name__ == "__main__":
    if "--test" in sys.argv:
        run_self_test()
    else:
        print("import timeline from bridge.py; APIs live under /timeline")
