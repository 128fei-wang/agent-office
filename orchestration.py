#!/usr/bin/env python3
"""Local orchestration store: runs, tasks, dispatches, messages and gates.

This is the Agent Office equivalent of Orca's supervised worker model, kept
small and local:

  Run       durable objective + workspace + worker command
  Task      work item with dependencies and a review gate
  Dispatch  one attempt at a task in its own code-run worktree
  Message   coordinator inbox (system/user/worker notes)
  Gate      an explicit question that blocks a task

The store is deliberately independent of the HTTP server. The bridge owns the
worker lifecycle (starting code runs, polling them, stopping them) and calls
back into this module with the settled state.
"""
from __future__ import annotations

import copy
import datetime
import hmac
import json
import os
import re
import secrets
import tempfile
import threading
import time
from pathlib import Path

import handoff

try:
    import local_agents
except Exception:  # local capability checks are optional
    local_agents = None

MAX_TEXT = 12000
TASK_STATUSES = ("pending", "ready", "dispatched", "review", "racing",
                 "done", "failed", "blocked")
DISPATCH_ACTIVE = ("queued", "starting", "running")
DISPATCH_TERMINAL = ("completed", "failed", "stopped", "superseded")
DISPATCH_LIVE = ("queued", "starting", "running", "idle", "waiting",
                 "waiting_input", "waiting_approval")
DISPATCH_IDLE = ("queued", "idle", "waiting", "waiting_input",
                 "waiting_approval")
PERMISSION_MODES = ("supervised", "auto-edits", "auto", "full")
PERMISSION_MODE_RANK = {mode: rank for rank, mode in enumerate(PERMISSION_MODES)}
DEFAULT_PERMISSION_MODE = "auto-edits"
GATE_KINDS = ("question", "approval", "push")
DEFAULT_GATE_KIND = "question"
MESSAGE_MODES = ("queue", "immediate", "interrupt")
MESSAGE_STATUSES = ("queued", "delivering", "delivered", "cancelled", "failed")
MESSAGE_ACTIVE_STATUSES = ("queued", "delivering")
MESSAGE_PRIORITIES = ("low", "normal", "high", "urgent")
MESSAGE_PRIORITY_RANK = {
    "low": 0, "normal": 1, "high": 2, "urgent": 3,
}
DEFAULT_MESSAGE_PRIORITY = "normal"
EFFORT_LEVELS = ("minimal", "low", "medium", "high", "xhigh", "max")
SETUP_MODES = ("run", "inherit", "skip")
AUTO_RELEASE_POLICIES = ("safe", "retain")
DEFAULT_AUTO_RELEASE_POLICY = "safe"
WORKTREE_MODES = ("new-top-level", "new-child", "reuse", "folder")
READINESS_STATUSES = ("not_configured", "pending", "running", "ready",
                      "failed", "timeout")
DEFAULT_READINESS_TIMEOUT = 30.0
GOAL_STATUSES = ("active", "met", "max_reached", "paused", "cleared")
GOAL_CHECK_SOURCES = ("command", "coordinator")
GOAL_DEFAULT_MAX_ITERATIONS = 5
GOAL_MAX_ITERATIONS = 20
GOAL_CRITERIA_MAX = 4000
GOAL_VERIFY_COMMAND_MAX = 2000
GOAL_HISTORY_LIMIT = 20
GOAL_EVENT_SUMMARY_MAX = 2000
DEFAULT_HANDOFF_TOKEN_BUDGET = handoff.DEFAULT_TOKEN_BUDGET
DEFAULT_AUTO_RELEASE_SECONDS = 120
MAX_AUTO_RELEASE_SECONDS = 7 * 24 * 3600
AUTO_RELEASE_STATUSES = ("completed", "failed", "stopped")

REMOTE_SYNC_FIELDS = (
    "providerId", "provider", "model", "effort", "modelApplied",
    "effortApplied", "runtimeOptions", "modelNote", "providerApplied",
    "providerAgent", "selectionDelivery", "providerSwitched",
    "requestedProviderId", "requestedModel", "requestedEffort",
    "previousProviderId", "setupCommand", "setupMode", "setupKey",
    "setupStatus", "setupExecuted", "setupReused",
    "setupReusedFromRunId", "setupExitCode", "setupOutput", "setupError",
    "setupLog", "readinessCommand", "readinessTimeout", "readinessStatus",
    "readinessReady", "readinessProbed", "readinessExitCode",
    "readinessOutput", "readinessError", "readinessLog",
    "readinessStartedAt", "readinessEndedAt", "branch", "worktree",
    "remoteHostId", "remoteJobId", "remoteRunId", "remoteTaskId",
    "remoteCodeRunId", "remoteStatus", "remoteEvents", "remoteCodeRun",
    "remoteOutputTail", "remoteLiveness", "remoteFailure", "failedStage",
    "errorDetails", "summary", "error", "diff", "diffStat", "tests",
    "outcome", "autoReleaseAt", "autoReleaseSeconds", "autoReleasePolicy",
    "autoReleasePolicySource", "keepOpen",
)


class OrchestrationError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400, details=None):
        super().__init__(message)
        self.code = code
        self.status = status
        self.details = dict(details or {}) if isinstance(details, dict) else {}


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _utc_iso(epoch):
    return datetime.datetime.fromtimestamp(
        float(epoch), datetime.timezone.utc
    ).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_utc_timestamp(value):
    """Return an aware UTC datetime for an ISO timestamp or epoch value."""
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ValueError("boolean is not a timestamp")
    if isinstance(value, (int, float)):
        try:
            return datetime.datetime.fromtimestamp(
                float(value), datetime.timezone.utc)
        except (OSError, OverflowError, ValueError):
            raise ValueError("timestamp is out of range")
    raw = str(value).strip()
    if not raw:
        return None
    if re.match(r"^[0-9]+(?:\.[0-9]+)?$", raw):
        try:
            return datetime.datetime.fromtimestamp(
                float(raw), datetime.timezone.utc)
        except (OSError, OverflowError, ValueError):
            raise ValueError("timestamp is out of range")
    try:
        parsed = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("timestamp must be ISO-8601 or Unix epoch seconds")
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=datetime.timezone.utc)
    return parsed.astimezone(datetime.timezone.utc)


def _normalize_auto_release_at(value):
    parsed = _parse_utc_timestamp(value)
    if parsed is None:
        return ""
    return parsed.replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")


def _validate_auto_release_at(value):
    try:
        return _normalize_auto_release_at(value)
    except ValueError as exc:
        raise OrchestrationError(str(exc), "bad_auto_release_at", 400)


def _validate_auto_release_seconds(value, default=None):
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        raise OrchestrationError(
            "autoReleaseSeconds must be between 0 and %d" %
            MAX_AUTO_RELEASE_SECONDS, "bad_auto_release_seconds", 400)
    try:
        seconds = int(float(value))
    except (TypeError, ValueError):
        raise OrchestrationError(
            "autoReleaseSeconds must be between 0 and %d" %
            MAX_AUTO_RELEASE_SECONDS, "bad_auto_release_seconds", 400)
    if seconds < 0 or seconds > MAX_AUTO_RELEASE_SECONDS:
        raise OrchestrationError(
            "autoReleaseSeconds must be between 0 and %d" %
            MAX_AUTO_RELEASE_SECONDS, "bad_auto_release_seconds", 400)
    return seconds


def _validate_auto_release_policy(value, default=""):
    if value is None or value == "":
        return default
    if not isinstance(value, str):
        raise OrchestrationError(
            "autoReleasePolicy must be one of: " +
            ", ".join(AUTO_RELEASE_POLICIES),
            "bad_auto_release_policy", 400)
    policy = value.strip().lower()
    if not policy:
        return default
    if policy not in AUTO_RELEASE_POLICIES:
        raise OrchestrationError(
            "autoReleasePolicy must be one of: " +
            ", ".join(AUTO_RELEASE_POLICIES),
            "bad_auto_release_policy", 400)
    return policy


def _normalize_auto_release_seconds(value):
    if value is None or value == "":
        return ""
    try:
        return _validate_auto_release_seconds(value)
    except OrchestrationError:
        return ""


def _text(value, limit=MAX_TEXT):
    return str(value or "").strip()[:limit]


def _list(value):
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


def _verbatim(value):
    """Keep a user instruction intact; only coerce None to an empty string."""
    return "" if value is None else str(value)


def _mid(prefix):
    return prefix + "-" + secrets.token_hex(6)


def _gate_depth(value):
    try:
        return max(0, min(100, int(value or 0)))
    except (TypeError, ValueError):
        return 0


def _validate_permission_mode(value):
    if not isinstance(value, str) or value not in PERMISSION_MODE_RANK:
        raise OrchestrationError(
            "permissionMode must be one of: " + ", ".join(PERMISSION_MODES),
            "bad_permission_mode", 400)
    return value


def _validate_message_mode(value):
    mode = _text(value, 20).lower()
    if not mode:
        mode = "immediate"
    if mode not in MESSAGE_MODES:
        raise OrchestrationError(
            "mode must be one of: " + ", ".join(MESSAGE_MODES),
            "bad_mode", 400)
    return mode


def _validate_message_status(value):
    status = _text(value, 20).lower()
    if not status or status == "all":
        return ""
    if status not in MESSAGE_STATUSES:
        raise OrchestrationError(
            "status must be one of: " + ", ".join(MESSAGE_STATUSES),
            "bad_status", 400)
    return status


def _validate_message_priority(value, default=DEFAULT_MESSAGE_PRIORITY):
    if value is None:
        return default
    if not isinstance(value, str):
        raise OrchestrationError(
            "priority must be one of: " + ", ".join(MESSAGE_PRIORITIES),
            "bad_priority", 400)
    priority = value.strip().lower()
    if not priority:
        return default
    if priority not in MESSAGE_PRIORITY_RANK:
        raise OrchestrationError(
            "priority must be one of: " + ", ".join(MESSAGE_PRIORITIES),
            "bad_priority", 400)
    return priority


def _message_priority_rank(value):
    priority = _text(value, 20).lower()
    return MESSAGE_PRIORITY_RANK.get(priority, MESSAGE_PRIORITY_RANK[
        DEFAULT_MESSAGE_PRIORITY])


def _optional_bool_filter(value):
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return value
    text = _text(value, 20).lower()
    if text in ("1", "true", "yes", "on"):
        return True
    if text in ("0", "false", "no", "off"):
        return False
    raise OrchestrationError(
        "unread filter must be true or false", "bad_unread_filter", 400)


def _path_key(value):
    text = _text(value, 500)
    if not text:
        return ""
    return os.path.normpath(os.path.expanduser(text)).rstrip("/") or "/"


def parse_message_route(body):
    """Return a normalized route spec, or None for a direct target.

    Selectors may be passed as ``route`` (string or object) or as a
    ``target``/``to`` value using the ``@all`` syntax.
    """
    body = body if isinstance(body, dict) else {}
    explicit = "route" in body
    raw = body.get("route") if explicit else (
        body.get("target") if "target" in body else body.get("to"))
    if not explicit:
        if not isinstance(raw, str):
            return None
        candidate = raw.strip()
        lowered = candidate.lower()
        if not (candidate.startswith("@") or
                lowered in ("all", "idle") or
                lowered.startswith(("agent:", "worktree:"))):
            return None
    if isinstance(raw, str):
        value = raw.strip()
        if not value:
            raise OrchestrationError(
                "route cannot be empty", "bad_route", 400)
        lowered = value.lower()
        if lowered in ("@all", "all"):
            return {"kind": "all", "value": "", "selector": "@all"}
        if lowered in ("@idle", "idle"):
            return {"kind": "idle", "value": "", "selector": "@idle"}
        for prefix in ("@agent:", "agent:"):
            if lowered.startswith(prefix):
                name = value[len(prefix):].strip()
                if not name:
                    raise OrchestrationError(
                        "@agent requires a worker name",
                        "bad_route", 400)
                return {
                    "kind": "agent", "value": name,
                    "selector": "@agent:" + name,
                }
        for prefix in ("@worktree:", "worktree:"):
            if lowered.startswith(prefix):
                selector = value[len(prefix):].strip()
                if not selector:
                    raise OrchestrationError(
                        "@worktree requires a branch or path",
                        "bad_route", 400)
                return {
                    "kind": "worktree", "value": selector,
                    "selector": "@worktree:" + selector,
                }
        raise OrchestrationError(
            "route must be @all, @idle, @agent:<name>, or "
            "@worktree:<branch-or-path>", "bad_route", 400)
    if not isinstance(raw, dict):
        raise OrchestrationError("route must be a string or object",
                                 "bad_route", 400)
    kind = _text(
        raw.get("kind") or raw.get("type") or raw.get("mode"), 40).lower()
    selector_value = _text(
        raw.get("value") or raw.get("selector") or raw.get("target"), 500)
    if not kind:
        if any(key in raw for key in ("agent", "agentName")):
            kind = "agent"
        elif any(key in raw for key in ("worktree", "branch", "path")):
            kind = "worktree"
        else:
            nested_selector = raw.get("selector") or raw.get("target")
            if isinstance(nested_selector, str) and nested_selector.strip():
                return parse_message_route({"route": nested_selector})
    if kind in ("all", "@all"):
        return {"kind": "all", "value": "", "selector": "@all"}
    if kind in ("idle", "@idle"):
        return {"kind": "idle", "value": "", "selector": "@idle"}
    if kind in ("agent", "@agent"):
        name = _text(
            raw.get("agent") or raw.get("agentName") or
            raw.get("name") or selector_value, 80)
        if not name:
            raise OrchestrationError(
                "@agent requires a worker name", "bad_route", 400)
        return {
            "kind": "agent", "value": name,
            "selector": "@agent:" + name,
        }
    if kind in ("worktree", "@worktree"):
        selector = _text(
            raw.get("worktree") or raw.get("branch") or raw.get("path") or
            selector_value, 500)
        if not selector:
            raise OrchestrationError(
                "@worktree requires a branch or path", "bad_route", 400)
        return {
            "kind": "worktree", "value": selector,
            "selector": "@worktree:" + selector,
        }
    raise OrchestrationError(
        "route must be @all, @idle, @agent:<name>, or "
        "@worktree:<branch-or-path>", "bad_route", 400)


def _validate_model(value):
    model = _text(value, 200)
    if not model:
        return ""
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}", model):
        raise OrchestrationError(
            "model must use letters, digits and ._:/@+- only (max 200 chars)",
            "bad_model", 400)
    return model


def _validate_effort(value):
    effort = _text(value, 20).lower()
    if not effort:
        return ""
    if effort not in EFFORT_LEVELS:
        raise OrchestrationError(
            "effort must be one of: " + ", ".join(EFFORT_LEVELS),
            "bad_effort", 400)
    return effort


def _validate_provider_id(value):
    provider = _text(value, 80)
    if not provider:
        return ""
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}", provider):
        raise OrchestrationError(
            "providerId must use letters, digits, dot, underscore or hyphen",
            "bad_provider", 400)
    return provider


def _provider_from_body(body, default=""):
    raw = body.get("providerId")
    if not _text(raw, 80):
        raw = body.get("provider")
    return _validate_provider_id(raw) or default


def _validate_handoff_budget(value, default=DEFAULT_HANDOFF_TOKEN_BUDGET):
    try:
        return handoff.normalize_budget(value, default)
    except ValueError as exc:
        raise OrchestrationError(str(exc), "bad_handoff_budget", 400)


def _validate_base_branch(value):
    branch = _text(value, 200)
    if not branch:
        return ""
    bad = (
        branch.startswith(("-", "/", ".")) or branch.endswith(("/", ".", ".lock"))
        or ".." in branch or "//" in branch or "@{" in branch
        or branch in ("HEAD", "@")
        or not re.fullmatch(r"[A-Za-z0-9._/-]+", branch)
        or any(part in ("", ".", "..") for part in branch.split("/"))
    )
    if bad:
        raise OrchestrationError(
            "baseBranch is not a valid Git branch name",
            "bad_base_branch", 400)
    return branch


def _validate_setup_mode(value, default="run"):
    mode = _text(value, 20).lower()
    if not mode:
        return default
    if mode not in SETUP_MODES:
        raise OrchestrationError(
            "setupMode must be one of: " + ", ".join(SETUP_MODES),
            "bad_setup_mode", 400)
    return mode


def _validate_worktree_mode(value):
    mode = _text(value, 40).lower()
    if not mode:
        return ""
    if mode not in WORKTREE_MODES:
        raise OrchestrationError(
            "worktreeMode must be one of: " + ", ".join(WORKTREE_MODES),
            "bad_worktree_mode", 400)
    return mode


def _validate_readiness_timeout(value, default=DEFAULT_READINESS_TIMEOUT):
    raw = str(value).strip() if value is not None else ""
    if not raw:
        return float(default)
    try:
        timeout = float(raw)
    except (TypeError, ValueError):
        raise OrchestrationError(
            "readinessTimeout must be a number between 0.1 and 600 seconds",
            "bad_readiness_timeout", 400)
    if timeout < 0.1 or timeout > 600:
        raise OrchestrationError(
            "readinessTimeout must be between 0.1 and 600 seconds",
            "bad_readiness_timeout", 400)
    return round(timeout, 3)


def _validate_goal_body(body):
    if not isinstance(body, dict):
        raise OrchestrationError("goal must be an object", "bad_goal", 400)
    criteria_raw = body.get("criteria")
    if not isinstance(criteria_raw, str):
        raise OrchestrationError(
            "criteria must be a string", "bad_goal_criteria", 400)
    criteria = criteria_raw.strip()
    if not criteria:
        raise OrchestrationError(
            "criteria must not be empty", "bad_goal_criteria", 400)
    if len(criteria) > GOAL_CRITERIA_MAX:
        raise OrchestrationError(
            "criteria must be at most %d characters" % GOAL_CRITERIA_MAX,
            "bad_goal_criteria", 400)
    verify_value = body.get("verifyCommand", "")
    if not isinstance(verify_value, str):
        raise OrchestrationError(
            "verifyCommand must be a string",
            "bad_goal_verify_command", 400)
    verify_command = verify_value.strip()
    if len(verify_command) > GOAL_VERIFY_COMMAND_MAX:
        raise OrchestrationError(
            "verifyCommand must be at most %d characters" %
            GOAL_VERIFY_COMMAND_MAX,
            "bad_goal_verify_command", 400)
    max_iterations = body.get(
        "maxIterations", GOAL_DEFAULT_MAX_ITERATIONS)
    if (isinstance(max_iterations, bool) or
            not isinstance(max_iterations, int) or
            max_iterations < 1 or max_iterations > GOAL_MAX_ITERATIONS):
        raise OrchestrationError(
            "maxIterations must be an integer between 1 and %d" %
            GOAL_MAX_ITERATIONS,
            "bad_goal_max_iterations", 400)
    return criteria, verify_command, max_iterations


def _new_goal_record(body, now=""):
    criteria, verify_command, max_iterations = _validate_goal_body(body)
    stamp = now or _now()
    return {
        "criteria": criteria,
        "verifyCommand": verify_command,
        "maxIterations": max_iterations,
        "iterations": 0,
        "status": "active",
        "lastCheck": None,
        "history": [],
        "createdAt": stamp,
        "updatedAt": stamp,
    }


def _normalize_goal_check(value):
    if not isinstance(value, dict):
        return None
    source = _text(value.get("source"), 20).lower()
    if source not in GOAL_CHECK_SOURCES:
        source = "coordinator"
    exit_code = value.get("exitCode")
    if isinstance(exit_code, bool) or not isinstance(exit_code, int):
        exit_code = None
    summary = value.get("summary")
    summary = summary if isinstance(summary, str) else ""
    return {
        "at": _text(value.get("at"), 80) or _now(),
        "met": bool(value.get("met")),
        "source": source,
        "exitCode": exit_code,
        "summary": summary[:MAX_TEXT],
    }


def _normalize_goal_record(value, now=""):
    if not isinstance(value, dict):
        return None, value is not None
    try:
        criteria, verify_command, max_iterations = _validate_goal_body(value)
    except OrchestrationError:
        return None, True
    status = _text(value.get("status"), 20).lower()
    if status not in GOAL_STATUSES:
        # An unknown persisted status must not start autonomous work.
        status = "paused"
    iterations = value.get("iterations")
    if isinstance(iterations, bool) or not isinstance(iterations, int):
        iterations = 0
    iterations = max(0, min(max_iterations, iterations))
    last_check = _normalize_goal_check(value.get("lastCheck"))
    history = []
    raw_history = value.get("history")
    if isinstance(raw_history, list):
        for item in raw_history[-GOAL_HISTORY_LIMIT:]:
            check = _normalize_goal_check(item)
            if check is None:
                continue
            iteration = item.get("iteration")
            if isinstance(iteration, bool) or not isinstance(iteration, int):
                iteration = 0
            history.append({
                "at": check["at"],
                "iteration": max(0, min(max_iterations, iteration)),
                "met": check["met"],
                "source": check["source"],
                "exitCode": check["exitCode"],
                "summary": check["summary"],
            })
    stamp = now or _now()
    goal = {
        "criteria": criteria,
        "verifyCommand": verify_command,
        "maxIterations": max_iterations,
        "iterations": iterations,
        "status": status,
        "lastCheck": last_check,
        "history": history,
        "createdAt": _text(value.get("createdAt"), 80) or stamp,
        "updatedAt": _text(value.get("updatedAt"), 80) or stamp,
    }
    return goal, goal != value


def _goal_summary_tail(summary, limit=GOAL_EVENT_SUMMARY_MAX):
    text = "" if summary is None else str(summary)
    if len(text) <= limit:
        return text
    return text[-limit:]


def _goal_check_body(headline, check, extra=""):
    source = _text((check or {}).get("source"), 20) or "coordinator"
    exit_code = (check or {}).get("exitCode")
    exit_text = "无" if exit_code is None else str(exit_code)
    parts = [str(headline or "").rstrip("。") + "。"]
    if extra:
        parts.append(str(extra))
    parts.append("来源：%s；退出码：%s。" % (source, exit_text))
    summary = _goal_summary_tail((check or {}).get("summary"))
    if summary.strip():
        parts.append("摘要：" + summary.strip())
    return "\n".join(parts)


def _goal_continuation_text(goal, iteration, note=""):
    goal = goal if isinstance(goal, dict) else {}
    max_iterations = int(goal.get("maxIterations") or
                         GOAL_DEFAULT_MAX_ITERATIONS)
    criteria = str(goal.get("criteria") or "")
    verify_command = str(goal.get("verifyCommand") or "")
    check = goal.get("lastCheck") if isinstance(
        goal.get("lastCheck"), dict) else {}
    source = _text(check.get("source"), 20) or "coordinator"
    exit_code = check.get("exitCode")
    exit_text = "无" if exit_code is None else str(exit_code)
    summary = _goal_summary_tail(check.get("summary")).strip() or "(无输出)"
    completion = (
        "系统将在本轮结束后执行 verifyCommand。请继续修改并推进工作，"
        "直到验证命令返回 0。"
        if verify_command else
        "系统将通过你的最终回复判定完成。完成目标后，请在最终回复的最后一行"
        "单独输出 GOAL_MET（必须独占一行，不能附加其他文字）。"
    )
    prefix = "【Goal 自动继续 #%d/%d】" % (
        max(1, int(iteration or 1)), max_iterations)
    if note:
        prefix += " " + str(note)
    return "\n".join([
        prefix,
        "目标完成标准（criteria）：",
        criteria,
        "",
        completion,
        "",
        "上次评估未满足：",
        "- 来源：" + source,
        "- 退出码：" + exit_text,
        "- 证据摘要：",
        summary,
    ])


def _dispatch_occupies_slot(dispatch):
    """Whether a dispatch currently consumes one of the run's Worker slots.

    A dispatch queued solely because a batch exceeded the concurrency limit is
    persisted and visible, but it does not consume a slot until it is claimed.
    Ordinary newly-created dispatches still count immediately so concurrent
    start requests cannot oversubscribe the run.
    """
    if not isinstance(dispatch, dict):
        return False
    status = dispatch.get("status")
    if status in ("starting", "running"):
        return True
    return status == "queued" and not bool(dispatch.get("queuedForSlot"))


def _first_text(*values):
    for value in values:
        text = _text(value, 4000)
        if text:
            return text
    return ""


def _source_from_body(body):
    if not isinstance(body, dict):
        return ""
    raw = body.get("source")
    if not _text(raw, 160):
        raw = body.get("from")
    if not _text(raw, 160):
        raw = body.get("createdBy")
    return _text(raw, 160)


def _host_identifier(body):
    body = body if isinstance(body, dict) else {}
    raw = (body.get("hostId") or body.get("on") or body.get("host") or
           body.get("targetHost") or "")
    return _text(raw, 160)


def _placement_from_body(body, environment="", host_id="", transport="",
                         default_local=True):
    body = body if isinstance(body, dict) else {}
    item_host = _host_identifier(body)
    item_env = _text(
        body.get("environment") or body.get("env"), 160)
    resolved_host = item_host or item_env or _text(host_id, 160)
    resolved_env = item_env or _text(environment, 160) or resolved_host
    if not resolved_host:
        resolved_host = "local"
    if not resolved_env:
        resolved_env = "local"
    resolved_transport = _text(
        body.get("transport") or transport, 32).lower()
    if not resolved_transport:
        resolved_transport = "local" if resolved_host == "local" else ""
    return {
        "hostId": resolved_host,
        "environment": resolved_env,
        "transport": resolved_transport,
    }


def _parent_from_body(body):
    if not isinstance(body, dict):
        return ""
    raw = body.get("parentTaskId")
    if not _text(raw, 80):
        raw = body.get("parentId")
    if not _text(raw, 80):
        raw = body.get("parent")
    if isinstance(raw, dict):
        raw = raw.get("id") or raw.get("taskId")
    return _text(raw, 80)


def _fill_defaults(record, defaults):
    if not isinstance(record, dict):
        return False
    changed = False
    for key, value in defaults.items():
        if key not in record:
            record[key] = value
            changed = True
    return changed


def _run_defaults():
    return {
        "objective": "", "workspaceId": "", "mainSessionId": "",
        "environment": "local", "hostId": "local", "transport": "local",
        "permissionMode": DEFAULT_PERMISSION_MODE, "mode": "board",
        "coordinatorCmd": "", "coordinatorAgent": "coordinator",
        "coordinatorProviderId": "", "coordinatorProvider": "",
        "coordinatorModel": "", "coordinatorEffort": "",
        "coordinatorRuntimeOptions": {}, "coordinatorProviderApplied": False,
        "coordinatorModelApplied": False, "coordinatorEffortApplied": False,
        "coordinatorToken": "", "coordinatorStatus": "idle",
        "coordinatorError": "", "coordinatorTurns": 0,
        "coordinatorSessionId": "",
        "coordinatorSessionStartedAt": "",
        "coordinatorSessionEndedAt": "",
        "coordinatorSessionReason": "",
        "coordinatorSessionMessageId": "",
        "coordinatorSessionRequestId": "",
        "coordinatorSessionStatus": "",
        "coordinatorSessionExitCode": None,
        "coordinatorSessionTimedOut": False,
        "coordinatorSessionActive": False,
        "coordinatorSessionLogCursor": 0,
        "coordinatorAgentSessionId": "",
        "coordinatorAgentSessionKind": "",
        "coordinatorAgentSessionProviderId": "",
        "coordinatorAgentSessionModel": "",
        "coordinatorAgentSessionEffort": "",
        "coordinatorAgentSessionUpdatedAt": "",
        "coordinatorAgentSessionResumed": False,
        "coordinatorPending": "", "coordinatorEvents": [],
        "coordinatorRequests": {}, "messageQueue": [], "messageQueueSeq": 0,
        "agentCmd": "", "raceCmd": "", "agentName": "worker",
        "executor": "cli", "providerId": "nvidia", "provider": "nvidia",
        "model": "", "effort": "",
        "handoffTokenBudget": DEFAULT_HANDOFF_TOKEN_BUDGET,
        "baseBranch": "", "setupCommand": "", "setupMode": "run",
        "allowEmptyDiff": False,
        "readinessCommand": "",
        "readinessTimeout": DEFAULT_READINESS_TIMEOUT,
        "testCommand": "", "base": "", "allowedPaths": [],
        "allowedTools": [], "timeout": 2400, "concurrency": 4,
        "maxWorkers": 4, "auto": False, "status": "ready",
        "autoReleaseSeconds": DEFAULT_AUTO_RELEASE_SECONDS,
        "autoReleaseAt": "",
        "autoReleasePolicy": DEFAULT_AUTO_RELEASE_POLICY,
        "createdAt": "", "updatedAt": "", "source": "",
        "removed": False, "removedAt": "", "removedBy": "",
        "lastUsedBy": "", "lastUsedAt": "", "updatedBy": "",
        "lastSource": "",
        "goal": None, "goalRevision": 0, "goalScheduleSeq": 0,
        "goalEvaluatedTurnIds": [], "goalPendingEval": {},
    }


def _task_defaults():
    return {
        "runId": "", "title": "", "spec": "", "deps": [],
        "status": "pending", "result": "", "note": "",
        "dispatchIds": [], "winnerDispatchId": "",
        "parentTaskId": "", "parentDispatchId": "", "depth": 0,
        "gateOpen": False, "order": 0, "createdAt": "", "updatedAt": "",
        "source": "", "removed": False, "removedAt": "",
        "removedBy": "", "model": "", "effort": "", "providerId": "",
        "baseBranch": "", "setupCommand": "", "setupMode": "",
        "allowEmptyDiff": False,
        "readinessCommand": "",
        "readinessTimeout": DEFAULT_READINESS_TIMEOUT,
        "handoffTokenBudget": DEFAULT_HANDOFF_TOKEN_BUDGET,
        "autoReleaseSeconds": "", "autoReleaseAt": "",
        "autoReleasePolicy": "",
    }


def _dispatch_defaults():
    return {
        "runId": "", "taskId": "", "parentDispatchId": "",
        "parentWorktree": "", "depth": 0,
        "environment": "local", "hostId": "local", "transport": "local",
        "hostSetupApplied": False, "setupExplicit": False,
        "allowEmptyDiff": False,
        "permissionMode": DEFAULT_PERMISSION_MODE, "status": "queued",
        "agentName": "worker", "agentCmd": "", "model": "", "effort": "",
        "providerId": "nvidia", "provider": "nvidia", "source": "",
        "removed": False, "removedAt": "", "removedBy": "",
        "startedAt": "", "endedAt": "", "summary": "", "error": "",
        "outcome": "", "codeRunId": "", "runnerRunId": "", "worktree": "",
        "branch": "", "diff": "", "diffStat": "", "tests": "",
        "keepOpen": False, "continuedFromDispatchId": "",
        "autoReleaseAt": "", "autoReleaseSeconds": "",
        "autoReleasePolicy": DEFAULT_AUTO_RELEASE_POLICY,
        "autoReleasePolicySource": "",
        "autoReleaseSource": "", "releaseState": "",
        "releaseRetainReason": "", "released": False, "releasedAt": "",
        "releasedBy": "", "releaseMode": "", "releaseReason": "",
        "releaseProof": {}, "autoReleaseAttemptedAt": "",
        "autoReleaseRetryAt": "", "autoReleaseError": "",
        "worktreeState": "", "worktreeReleasedAt": "",
        "worktreeRetainReason": "", "worktreeRetainDetail": "",
        "worktreeCheckedAt": "", "abandoned": False, "abandonedAt": "",
        "abandonedBy": "", "abandonReason": "", "fenced": False,
        "reuseFromDispatchId": "", "reuseFromCodeRunId": "",
        "cascadeStopped": False, "stoppedByDispatchId": "",
        "stopReason": "", "stopProof": {}, "cascadeIncomplete": False,
        "remoteHostId": "", "remoteJobId": "", "remoteRunId": "",
        "remoteTaskId": "", "remoteCodeRunId": "", "remoteStatus": "",
        "remoteEvents": [], "remoteCodeRun": {}, "remoteOutputTail": "",
        "remoteLiveness": {}, "remoteFailure": {},
    }


def _message_defaults():
    return {
        "runId": "", "taskId": "", "dispatchId": "", "type": "system",
        "subject": "", "body": "", "createdAt": "", "read": False,
        "readAt": "", "readBy": "", "source": "",
        "priority": DEFAULT_MESSAGE_PRIORITY,
        "threadId": "", "parentMessageId": "",
    }


def _effective_permission_mode(record):
    value = record.get("permissionMode") if isinstance(record, dict) else None
    if isinstance(value, str) and value in PERMISSION_MODE_RANK:
        return value
    return DEFAULT_PERMISSION_MODE


def _validate_agent_permission_mode(agent_cmd, permission_mode):
    """Reject a known built-in agent that cannot honor the selected mode."""
    if not local_agents or not _text(agent_cmd):
        return
    check = getattr(local_agents, "permission_support", None)
    if not callable(check):
        return
    support = check(agent_cmd, permission_mode)
    if not support.get("known") or support.get("supported"):
        return
    modes = support.get("permissionModes") or []
    raise OrchestrationError(
        "%s does not support permissionMode '%s'; supported modes: %s" % (
            support.get("agent") or "agent",
            permission_mode,
            ", ".join(modes) if modes else "(none)"),
        "permission_mode_unsupported", 409)


def _resolve_dispatch_permission_mode(run, parent, body):
    run_mode = _effective_permission_mode(run)
    parent_mode = _effective_permission_mode(parent) if parent else None
    if "permissionMode" in body:
        mode = _validate_permission_mode(body.get("permissionMode"))
    else:
        mode = parent_mode if parent_mode is not None else run_mode
    if PERMISSION_MODE_RANK[mode] > PERMISSION_MODE_RANK[run_mode]:
        raise OrchestrationError(
            "permissionMode cannot exceed the run permission mode",
            "permission_escalation", 409)
    if (parent_mode is not None and
            PERMISSION_MODE_RANK[mode] > PERMISSION_MODE_RANK[parent_mode]):
        raise OrchestrationError(
            "permissionMode cannot exceed the parent dispatch permission mode",
            "permission_escalation", 409)
    return mode


def _validate_transition_permission_mode(run, source, body):
    """Keep follow-up/retry/steer transitions within the source and Run caps."""
    run_mode = _effective_permission_mode(run)
    source_mode = _effective_permission_mode(source) if source else run_mode
    if isinstance(body, dict) and "permissionMode" in body:
        mode = _validate_permission_mode(body.get("permissionMode"))
    else:
        mode = source_mode
    if PERMISSION_MODE_RANK[mode] > PERMISSION_MODE_RANK[run_mode]:
        raise OrchestrationError(
            "permissionMode cannot exceed the run permission mode",
            "permission_escalation", 409)
    if (source and
            PERMISSION_MODE_RANK[mode] > PERMISSION_MODE_RANK[source_mode]):
        raise OrchestrationError(
            "permissionMode cannot exceed the source dispatch permission mode",
            "permission_escalation", 409)
    return mode


class OrchestrationStore:
    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.RLock()
        self._save_version = 0
        self._load_changed = False
        self.data = self._load()
        if self._load_changed:
            self._save()

    # ------------------------------------------------------------- storage
    def _empty(self):
        return {"version": 1, "runs": [], "tasks": [], "dispatches": [],
                "messages": [], "gates": [], "handoffs": [],
                "coordinatorBindings": {}, "next": 1}

    def _normalize_source(self, row):
        changed = False
        source = _text(
            row.get("source") or row.get("from") or
            row.get("createdBy"), 160)
        if "source" not in row:
            changed = True
        if row.get("source") != source:
            row["source"] = source
            changed = True
        if "from" not in row:
            changed = True
        if row.get("from") != source:
            row["from"] = source
            changed = True
        return changed

    def _normalize_run_record(self, run):
        if not isinstance(run, dict):
            return False
        changed = _fill_defaults(run, _run_defaults())
        goal = run.get("goal")
        if goal is not None:
            normalized_goal, goal_changed = _normalize_goal_record(goal)
            if goal_changed:
                run["goal"] = normalized_goal
                changed = True
        goal_revision = run.get("goalRevision")
        if (isinstance(goal_revision, bool) or
                not isinstance(goal_revision, int) or goal_revision < 0):
            run["goalRevision"] = 1 if run.get("goal") else 0
            changed = True
        elif run.get("goal") and goal_revision < 1:
            run["goalRevision"] = 1
            changed = True
        schedule_seq = run.get("goalScheduleSeq")
        if (isinstance(schedule_seq, bool) or
                not isinstance(schedule_seq, int) or schedule_seq < 0):
            run["goalScheduleSeq"] = 0
            changed = True
        evaluated = run.get("goalEvaluatedTurnIds")
        if not isinstance(evaluated, list):
            run["goalEvaluatedTurnIds"] = []
            changed = True
        else:
            clean_evaluated = [
                _text(item, 200) for item in evaluated
                if _text(item, 200)][-50:]
            if clean_evaluated != evaluated:
                run["goalEvaluatedTurnIds"] = clean_evaluated
                changed = True
        if not isinstance(run.get("goalPendingEval"), dict):
            run["goalPendingEval"] = {}
            changed = True
        if (not run.get("removed") and
                (run.get("archived") or run.get("removedAt"))):
            run["removed"] = True
            changed = True
        changed = self._normalize_source(run) or changed
        return changed

    def _normalize_task_record(self, task):
        if not isinstance(task, dict):
            return False
        changed = _fill_defaults(task, _task_defaults())
        raw_parent = (
            task.get("parentTaskId") or task.get("parentId") or
            task.get("parent") or "")
        if isinstance(raw_parent, dict):
            raw_parent = raw_parent.get("id") or raw_parent.get("taskId") or ""
        parent_id = _text(raw_parent, 80)
        if parent_id and task.get("parentTaskId") != parent_id:
            task["parentTaskId"] = parent_id
            changed = True
        changed = self._normalize_source(task) or changed
        if not task.get("removed") and task.get("removedAt"):
            task["removed"] = True
            changed = True
        return changed

    def _normalize_dispatch_record(self, dispatch):
        if not isinstance(dispatch, dict):
            return False
        changed = _fill_defaults(dispatch, _dispatch_defaults())
        changed = self._normalize_source(dispatch) or changed
        if not dispatch.get("removed") and dispatch.get("removedAt"):
            dispatch["removed"] = True
            changed = True
        return changed

    def _normalize_message_record(self, message):
        if not isinstance(message, dict):
            return False
        changed = _fill_defaults(message, _message_defaults())
        priority = _text(message.get("priority"), 20).lower()
        if priority not in MESSAGE_PRIORITY_RANK:
            priority = DEFAULT_MESSAGE_PRIORITY
        if message.get("priority") != priority:
            message["priority"] = priority
            changed = True
        if not isinstance(message.get("read"), bool):
            message["read"] = bool(message.get("read"))
            changed = True
        changed = self._normalize_source(message) or changed
        return changed

    def _normalize_loaded(self, data):
        changed = False
        for row in data.get("runs") or []:
            changed = self._normalize_run_record(row) or changed
        for row in data.get("tasks") or []:
            changed = self._normalize_task_record(row) or changed
        for row in data.get("dispatches") or []:
            changed = self._normalize_dispatch_record(row) or changed
        for row in data.get("messages") or []:
            changed = self._normalize_message_record(row) or changed
        if "coordinatorBindings" not in data:
            data["coordinatorBindings"] = {}
            changed = True
        return changed

    def _load(self):
        try:
            raw = json.loads(self.path.read_text("utf-8"))
        except (OSError, ValueError):
            return self._empty()
        if not isinstance(raw, dict):
            return self._empty()
        out = self._empty()
        for key in out:
            if key in raw and isinstance(raw[key], type(out[key])):
                out[key] = raw[key]
            elif key == "coordinatorBindings" and key not in raw:
                self._load_changed = True
        self._load_changed = self._normalize_loaded(out) or self._load_changed
        return out

    def _save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.lock:
            self._save_version += 1
            version = self._save_version
            payload = json.dumps(self.data, ensure_ascii=False, indent=2)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(self.path.parent), prefix=".orchestration-", suffix=".json")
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

    # -------------------------------------------------------------- lookups
    def _run(self, run_id, include_removed=False):
        row = next((r for r in self.data["runs"] if r["id"] == run_id), None)
        if row and row.get("removed") and not include_removed:
            return None
        return row

    def _task(self, task_id):
        return next((t for t in self.data["tasks"] if t["id"] == task_id), None)

    def _dispatch(self, dispatch_id):
        return next((d for d in self.data["dispatches"]
                     if d["id"] == dispatch_id), None)

    def _handoff_row(self, handoff_id):
        return next((h for h in self.data.get("handoffs", [])
                     if h.get("id") == handoff_id), None)

    def find_run_by_coordinator_token(self, token, include_removed=False):
        supplied = str(token or "").strip()
        if not supplied:
            return None
        with self.lock:
            for run in self.data["runs"]:
                if run.get("removed") and not include_removed:
                    continue
                expected = str(run.get("coordinatorToken") or "")
                if expected and hmac.compare_digest(supplied, expected):
                    return dict(run)
        return None

    # --------------------------------------------------------------- goals
    def _public_goal(self, goal):
        if not isinstance(goal, dict):
            return None
        return copy.deepcopy(goal)

    def _cancel_goal_continuations_locked(
            self, run, reason, decrement_iterations=False):
        canceled_ids = set()
        canceled = 0
        now = _now()
        for row in self._message_queue_rows(run):
            if (not row.get("goalContinuation") or
                    row.get("status") != "queued"):
                continue
            row["status"] = "cancelled"
            row["cancelledAt"] = now
            row["updatedAt"] = now
            row["error"] = _text(reason, 500)
            row["deliveryError"] = row["error"]
            canceled_ids.add(row.get("id"))
            canceled += 1
        if canceled_ids:
            events = run.get("coordinatorEvents") or []
            kept = [
                event for event in events
                if event.get("messageId") not in canceled_ids]
            if len(kept) != len(events):
                run["coordinatorEvents"] = kept
                run["coordinatorPending"] = (
                    kept[0].get("reason") if kept else "")
        if decrement_iterations and canceled:
            goal = run.get("goal")
            if isinstance(goal, dict):
                goal["iterations"] = max(
                    0, int(goal.get("iterations") or 0) - canceled)
        return canceled

    def _queued_goal_continuation_locked(self, run):
        return next((
            row for row in self._message_queue_rows(run)
            if row.get("goalContinuation") and
            row.get("status") == "queued"), None)

    def _enqueue_goal_continuation_locked(self, run, goal, note=""):
        if run.get("status") == "paused":
            return None
        if self._queued_goal_continuation_locked(run) is not None:
            return None
        current_iteration = int(goal.get("iterations") or 0)
        max_iterations = int(goal.get("maxIterations") or 0)
        if current_iteration >= max_iterations:
            return None
        next_iteration = current_iteration + 1
        run["goalScheduleSeq"] = int(
            run.get("goalScheduleSeq") or 0) + 1
        goal["iterations"] = next_iteration
        goal["updatedAt"] = _now()
        request_id = "goal:%s:%s:%s" % (
            int(run.get("goalRevision") or 0),
            next_iteration,
            int(run.get("goalScheduleSeq") or 0),
        )
        text = _goal_continuation_text(goal, next_iteration, note=note)
        body = {
            "target": "coordinator",
            "mode": "queue",
            "priority": "normal",
            "text": text,
            "createdBy": "goal",
            "source": "goal",
            "requestId": request_id,
        }
        created, _, _ = self._enqueue_targets_locked(
            run, body, [("coordinator", "coordinator", None)],
            replay=False,
            internal_goal={
                "iteration": next_iteration,
                "revision": int(run.get("goalRevision") or 0),
            })
        return created[0] if created else None

    def get_goal(self, run_id):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError(
                    "run not found", "not_found", 404)
            return self._public_goal(run.get("goal"))

    def set_goal(self, run_id, body):
        goal = _new_goal_record(body)
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError(
                    "run not found", "not_found", 404)
            now = goal["createdAt"]
            self._cancel_goal_continuations_locked(
                run, "goal_replaced")
            run["goalRevision"] = int(
                run.get("goalRevision") or 0) + 1
            run["goalEvaluatedTurnIds"] = []
            run["goalPendingEval"] = {}
            run["goal"] = goal
            run["updatedAt"] = now
            self._message(
                run_id, kind="goal", subject="Goal 已设置",
                body="目标完成标准已设置；最大自动继续次数：%d。" %
                     goal["maxIterations"],
                source="goal")
            self._save()
            return self._public_goal(goal)

    def pause_goal(self, run_id, paused):
        if not isinstance(paused, bool):
            raise OrchestrationError(
                "paused must be true or false",
                "bad_goal_paused", 400)
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError(
                    "run not found", "not_found", 404)
            goal = run.get("goal")
            if not isinstance(goal, dict):
                raise OrchestrationError(
                    "run has no goal", "goal_not_set", 409)
            status = goal.get("status")
            if status in ("met", "max_reached", "cleared"):
                raise OrchestrationError(
                    "goal is already terminal",
                    "goal_terminal", 409)
            changed = False
            scheduled = False
            now = _now()
            if paused:
                if status == "active":
                    goal["status"] = "paused"
                    goal["updatedAt"] = now
                    run["updatedAt"] = now
                    run["goalPendingEval"] = {}
                    self._cancel_goal_continuations_locked(
                        run, "goal_paused",
                        decrement_iterations=True)
                    self._message(
                        run_id, kind="goal", subject="Goal 已暂停",
                        body="目标已暂停；不会自动继续或执行评估。",
                        source="goal")
                    changed = True
            elif status == "paused":
                goal["status"] = "active"
                goal["updatedAt"] = now
                run["updatedAt"] = now
                last_check = goal.get("lastCheck")
                if (isinstance(last_check, dict) and
                        not bool(last_check.get("met")) and
                        int(goal.get("iterations") or 0) <
                        int(goal.get("maxIterations") or 0) and
                        run.get("auto") and
                        run.get("status") not in ("paused", "done")):
                    message = self._enqueue_goal_continuation_locked(
                        run, goal, note="暂停恢复后触发")
                    scheduled = message is not None
                self._message(
                    run_id, kind="goal", subject="Goal 已恢复",
                    body=("目标已恢复，并排队一次自动继续。"
                          if scheduled else "目标已恢复。"),
                    source="goal")
                changed = True
            if changed:
                self._save()
            return self._public_goal(goal), scheduled

    def clear_goal(self, run_id):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError(
                    "run not found", "not_found", 404)
            goal = run.get("goal")
            if not isinstance(goal, dict):
                return None
            if goal.get("status") != "cleared":
                now = _now()
                goal["status"] = "cleared"
                goal["updatedAt"] = now
                run["updatedAt"] = now
                self._cancel_goal_continuations_locked(
                    run, "goal_cleared")
                run["goalPendingEval"] = {}
                self._message(
                    run_id, kind="goal", subject="Goal 已清除",
                    body="目标已清除；历史记录保留供审计，不再自动继续。",
                    source="goal")
                self._save()
            return self._public_goal(goal)

    def begin_goal_evaluation(self, run_id, turn_id, coordinator_met=False):
        turn_id = _text(turn_id, 200)
        with self.lock:
            run = self._run(run_id)
            if not run:
                return {"skip": True, "reason": "run_not_found"}
            goal = run.get("goal")
            if (not isinstance(goal, dict) or
                    goal.get("status") != "active" or
                    run.get("status") == "paused"):
                if run.get("goalPendingEval"):
                    run["goalPendingEval"] = {}
                    self._save()
                reason = ("run_paused" if run.get("status") == "paused"
                          else "goal_inactive")
                return {"skip": True, "reason": reason}
            if not turn_id:
                turn_id = "turn-%d" % int(time.time() * 1000000)
            evaluated = list(run.get("goalEvaluatedTurnIds") or [])
            if turn_id in evaluated:
                if run.get("goalPendingEval"):
                    run["goalPendingEval"] = {}
                    self._save()
                return {"skip": True, "reason": "duplicate_turn"}
            revision = int(run.get("goalRevision") or 0)
            pending = run.get("goalPendingEval")
            if isinstance(pending, dict) and pending.get("turnId") == turn_id:
                if int(pending.get("goalRevision") or 0) != revision:
                    run["goalPendingEval"] = {}
                    self._save()
                    return {"skip": True, "reason": "stale_goal"}
                return {
                    "skip": False,
                    "goal": self._public_goal(goal),
                    "goalRevision": revision,
                    "turnId": turn_id,
                    "coordinatorMet": bool(
                        pending.get("coordinatorMet")),
                    "resumed": True,
                }
            if isinstance(pending, dict) and pending.get("turnId"):
                return {"skip": True, "reason": "evaluation_pending"}
            run["goalPendingEval"] = {
                "turnId": turn_id,
                "coordinatorMet": bool(coordinator_met),
                "goalRevision": revision,
                "startedAt": _now(),
            }
            run["updatedAt"] = _now()
            self._save()
            return {
                "skip": False,
                "goal": self._public_goal(goal),
                "goalRevision": revision,
                "turnId": turn_id,
                "coordinatorMet": bool(coordinator_met),
                "resumed": False,
            }

    def apply_goal_evaluation(
            self, run_id, turn_id, met, source, exit_code, summary):
        turn_id = _text(turn_id, 200)
        source = _text(source, 20).lower()
        if source not in GOAL_CHECK_SOURCES:
            source = "coordinator"
        if isinstance(exit_code, bool) or not isinstance(exit_code, int):
            exit_code = None
        summary = "" if summary is None else str(summary)[:MAX_TEXT]
        with self.lock:
            run = self._run(run_id)
            if not run:
                return {"applied": False, "reason": "run_not_found"}
            goal = run.get("goal")
            if (not isinstance(goal, dict) or
                    goal.get("status") != "active" or
                    run.get("status") == "paused"):
                pending = run.get("goalPendingEval")
                if (isinstance(pending, dict) and
                        pending.get("turnId") == turn_id):
                    run["goalPendingEval"] = {}
                    self._save()
                reason = ("run_paused" if run.get("status") == "paused"
                          else "goal_inactive")
                return {
                    "applied": False,
                    "reason": reason,
                    "goal": self._public_goal(goal),
                }
            revision = int(run.get("goalRevision") or 0)
            pending = run.get("goalPendingEval")
            if (not isinstance(pending, dict) or
                    pending.get("turnId") != turn_id or
                    int(pending.get("goalRevision") or 0) != revision):
                return {
                    "applied": False,
                    "reason": "stale_evaluation",
                    "goal": self._public_goal(goal),
                }
            evaluated = list(run.get("goalEvaluatedTurnIds") or [])
            if turn_id in evaluated:
                run["goalPendingEval"] = {}
                self._save()
                return {
                    "applied": False,
                    "reason": "duplicate_turn",
                    "goal": self._public_goal(goal),
                }
            now = _now()
            iteration = int(goal.get("iterations") or 0)
            check = {
                "at": now,
                "met": bool(met),
                "source": source,
                "exitCode": exit_code,
                "summary": summary,
            }
            history_item = {
                "at": now,
                "iteration": iteration,
                "met": bool(met),
                "source": source,
                "exitCode": exit_code,
                "summary": summary,
            }
            history = list(goal.get("history") or [])
            history.append(history_item)
            goal["history"] = history[-GOAL_HISTORY_LIMIT:]
            goal["lastCheck"] = dict(check)
            goal["updatedAt"] = now
            evaluated.append(turn_id)
            run["goalEvaluatedTurnIds"] = evaluated[-50:]
            run["goalPendingEval"] = {}
            run["updatedAt"] = now
            scheduled = False
            auto_message_id = ""
            max_iterations = int(goal.get("maxIterations") or 0)
            if bool(met):
                goal["status"] = "met"
                self._cancel_goal_continuations_locked(
                    run, "goal_met")
                self._message(
                    run_id, kind="goal",
                    subject="目标完成标准已满足",
                    body=_goal_check_body(
                        "目标完成标准已满足", check),
                    source="goal")
            else:
                existing = self._queued_goal_continuation_locked(run)
                if existing is not None:
                    if run.get("status") == "done" or not run.get("auto"):
                        run["status"] = "running"
                        run["auto"] = True
                    self._message(
                        run_id, kind="goal",
                        subject="Goal 未满足，等待已排队自动继续",
                        body=_goal_check_body(
                            "目标完成标准未满足",
                            check,
                            extra="已有待投递的自动继续消息，不重复排队。"),
                        source="goal")
                elif iteration < max_iterations:
                    message = self._enqueue_goal_continuation_locked(
                        run, goal)
                    scheduled = message is not None
                    auto_message_id = (
                        message.get("id") if message else "")
                    if scheduled and (
                            run.get("status") == "done" or
                            not run.get("auto")):
                        run["status"] = "running"
                        run["auto"] = True
                    self._message(
                        run_id, kind="goal",
                        subject="Goal 未满足，已排队自动继续",
                        body=_goal_check_body(
                            "目标完成标准未满足",
                            check,
                            extra="已排队第 %d/%d 次自动继续。" % (
                                int(goal.get("iterations") or 0),
                                max_iterations)),
                        source="goal")
                else:
                    goal["status"] = "max_reached"
                    self._message(
                        run_id, kind="goal",
                        subject="目标已达到最大自动继续次数",
                        body=_goal_check_body(
                            "目标已达到最大自动继续次数",
                            check,
                            extra="已自动继续 %d/%d 次；不再自动继续。" % (
                                iteration, max_iterations)),
                        source="goal")
            self._save()
            return {
                "applied": True,
                "goal": self._public_goal(goal),
                "scheduled": scheduled,
                "autoMessageId": auto_message_id,
                "goalRevision": revision,
            }

    def pending_goal_evaluations(self):
        with self.lock:
            rows = []
            for run in self.data.get("runs") or []:
                if run.get("removed"):
                    continue
                pending = run.get("goalPendingEval")
                if not isinstance(pending, dict) or not pending.get("turnId"):
                    continue
                goal = run.get("goal")
                rows.append({
                    "runId": run.get("id") or "",
                    "turnId": pending.get("turnId") or "",
                    "goalRevision": int(
                        pending.get("goalRevision") or 0),
                    "goalStatus": (
                        goal.get("status")
                        if isinstance(goal, dict) else ""),
                    "runStatus": run.get("status") or "",
                    "runAuto": bool(run.get("auto")),
                })
            return rows

    def discard_goal_pending_eval(self, run_id, turn_id=""):
        with self.lock:
            run = self._run(run_id)
            if not run:
                return False
            pending = run.get("goalPendingEval")
            if not isinstance(pending, dict) or not pending:
                return False
            if turn_id and pending.get("turnId") != turn_id:
                return False
            run["goalPendingEval"] = {}
            self._save()
            return True

    def record_handoff(self, run_id, row):
        """Persist one bounded handoff summary without duplicating raw logs."""
        if not isinstance(row, dict):
            raise OrchestrationError("handoff must be an object",
                                     "bad_handoff", 400)
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            entry = dict(row)
            entry["runId"] = run_id
            entry["id"] = _text(entry.get("id"), 80) or _mid("handoff")
            entry["createdAt"] = _text(entry.get("createdAt"), 80) or _now()
            # Replace an idempotently replayed handoff instead of duplicating.
            existing = self._handoff_row(entry["id"])
            if existing is not None:
                existing.update(entry)
                entry = existing
            else:
                self.data.setdefault("handoffs", []).append(entry)
            self._save()
            return dict(entry)

    def get_handoff(self, handoff_id, run_id=""):
        with self.lock:
            row = self._handoff_row(_text(handoff_id, 80))
            if not row:
                return None
            if run_id and row.get("runId") != run_id:
                return None
            return dict(row)

    def public_handoff(self, row, include_text=False):
        return handoff.compact(row or {}, include_text=include_text)

    def list_handoffs(self, run_id, task_id="", dispatch_id="",
                      include_removed=False):
        with self.lock:
            if not self._run(run_id, include_removed=include_removed):
                raise OrchestrationError("run not found", "not_found", 404)
            rows = [row for row in self.data.get("handoffs", [])
                    if row.get("runId") == run_id]
            if task_id:
                rows = [row for row in rows if row.get("taskId") == task_id]
            if dispatch_id:
                rows = [row for row in rows
                        if row.get("sourceDispatchId") == dispatch_id]
            rows.sort(key=lambda row: row.get("createdAt") or "")
            return [handoff.compact(row) for row in rows]

    def _message(self, run_id, task_id="", dispatch_id="", kind="system",
                 subject="", body="", source="", priority=DEFAULT_MESSAGE_PRIORITY,
                 thread_id="", parent_message_id=""):
        message_id = _mid("omsg")
        msg = {
            "id": message_id, "runId": run_id, "taskId": task_id,
            "dispatchId": dispatch_id, "type": kind,
            "subject": _text(subject, 300), "body": _text(body, MAX_TEXT),
            "createdAt": _now(), "read": False,
            "readAt": "", "readBy": "",
            "source": _text(source, 160) or "system",
            "from": _text(source, 160) or "system",
            "priority": _validate_message_priority(priority),
            "threadId": _text(thread_id, 80) or message_id,
            "parentMessageId": _text(parent_message_id, 80),
        }
        self.data["messages"].append(msg)
        return msg

    # ----------------------------------------------------------------- runs
    def create_run(self, body):
        body = body if isinstance(body, dict) else {}
        objective = _text(body.get("objective"), 4000)
        workspace_id = _text(body.get("workspaceId"), 120)
        if not objective:
            raise OrchestrationError("objective is required", "objective_required")
        if not workspace_id:
            raise OrchestrationError("workspaceId is required", "workspace_required")
        main_session_id = _text(body.get("mainSessionId"), 120)
        if main_session_id and not re.match(r"^[A-Za-z0-9._:-]{1,120}$", main_session_id):
            raise OrchestrationError("invalid mainSessionId", "bad_main_session", 400)
        concurrency = body.get("concurrency", 4)
        try:
            concurrency = max(1, min(4, int(concurrency)))
        except (TypeError, ValueError):
            concurrency = 4
        coordinator_cmd = _text(body.get("coordinatorCmd"), 4000)
        worker_cmd = _text(body.get("workerCmd"), 4000) or _text(body.get("agentCmd"), 4000)
        permission_mode = (
            _validate_permission_mode(body.get("permissionMode"))
            if "permissionMode" in body else DEFAULT_PERMISSION_MODE)
        _validate_agent_permission_mode(worker_cmd, permission_mode)
        provider_id = _provider_from_body(body, "nvidia")
        model = _validate_model(body.get("model"))
        effort = _validate_effort(body.get("effort"))
        coordinator_provider = _validate_provider_id(
            body.get("coordinatorProviderId") or
            body.get("coordinatorProvider") or
            body.get("coordinatorProviderID") or "")
        coordinator_model = _validate_model(body.get("coordinatorModel"))
        coordinator_effort = _validate_effort(body.get("coordinatorEffort"))
        coordinator_runtime = (
            dict(body.get("coordinatorRuntimeOptions"))
            if isinstance(body.get("coordinatorRuntimeOptions"), dict) else {})
        handoff_budget = _validate_handoff_budget(
            body.get("handoffTokenBudget"))
        base_branch = _validate_base_branch(
            body.get("baseBranch") or body.get("base_branch"))
        setup_command = _text(body.get("setupCommand"), 4000)
        setup_mode = _validate_setup_mode(
            body.get("setupMode") or body.get("setup"), "run")
        allow_empty_diff = bool(body.get("allowEmptyDiff"))
        readiness_command = _text(
            body.get("readinessCommand") or body.get("readyCommand"), 4000)
        readiness_timeout = _validate_readiness_timeout(
            body.get("readinessTimeout", body.get("readyTimeout")))
        auto_release_seconds = _validate_auto_release_seconds(
            body.get("autoReleaseSeconds"),
            DEFAULT_AUTO_RELEASE_SECONDS)
        auto_release_at = (
            _validate_auto_release_at(body.get("autoReleaseAt"))
            if "autoReleaseAt" in body else "")
        auto_release_policy = _validate_auto_release_policy(
            body.get("autoReleasePolicy"),
            DEFAULT_AUTO_RELEASE_POLICY)
        source = _source_from_body(body)
        placement = _placement_from_body(body)
        with self.lock:
            now = _now()
            run = {
                "id": _mid("run"),
                "objective": objective,
                "workspaceId": workspace_id,
                "mainSessionId": main_session_id,
                "environment": placement["environment"],
                "hostId": placement["hostId"],
                "transport": placement["transport"],
                "permissionMode": permission_mode,
                "mode": "coordinator" if coordinator_cmd else "board",
                "coordinatorCmd": coordinator_cmd,
                "coordinatorAgent": _text(body.get("coordinatorAgent"), 80) or "coordinator",
                "coordinatorProviderId": coordinator_provider,
                "coordinatorProvider": coordinator_provider,
                "coordinatorModel": coordinator_model,
                "coordinatorEffort": coordinator_effort,
                "coordinatorRuntimeOptions": coordinator_runtime,
                "coordinatorProviderApplied": bool(
                    coordinator_runtime.get("providerApplied")),
                "coordinatorModelApplied": bool(
                    coordinator_runtime.get("modelApplied")),
                "coordinatorEffortApplied": bool(
                    coordinator_runtime.get("effortApplied")),
                "coordinatorToken": secrets.token_hex(24) if coordinator_cmd else "",
                "coordinatorStatus": "idle",
                "coordinatorError": "",
                "coordinatorTurns": 0,
                "coordinatorSessionId": "",
                "coordinatorSessionStartedAt": "",
                "coordinatorSessionEndedAt": "",
                "coordinatorSessionReason": "",
                "coordinatorSessionMessageId": "",
                "coordinatorSessionRequestId": "",
                "coordinatorSessionStatus": "",
                "coordinatorSessionExitCode": None,
                "coordinatorSessionTimedOut": False,
                "coordinatorSessionActive": False,
                "coordinatorSessionLogCursor": 0,
                "coordinatorAgentSessionId": "",
                "coordinatorAgentSessionKind": "",
                "coordinatorAgentSessionProviderId": "",
                "coordinatorAgentSessionModel": "",
                "coordinatorAgentSessionEffort": "",
                "coordinatorAgentSessionUpdatedAt": "",
                "coordinatorAgentSessionResumed": False,
                "coordinatorPending": "",
                "coordinatorEvents": [],
                "coordinatorRequests": {},
                "messageQueue": [],
                "messageQueueSeq": 0,
                "agentCmd": worker_cmd,
                "raceCmd": _text(body.get("raceCmd"), 4000),
                "agentName": _text(body.get("agentName"), 80) or "worker",
                "executor": "native" if body.get("executor") == "native" else "cli",
                "providerId": provider_id,
                "provider": provider_id,
                "model": model,
                "effort": effort,
                "handoffTokenBudget": handoff_budget,
                "baseBranch": base_branch,
                "setupCommand": setup_command,
                "setupMode": setup_mode,
                "allowEmptyDiff": allow_empty_diff,
                "readinessCommand": readiness_command,
                "readinessTimeout": readiness_timeout,
                "testCommand": _text(body.get("testCommand"), 600),
                "base": _text(body.get("base"), 120),
                "allowedPaths": _list(body.get("allowedPaths")),
                "allowedTools": _list(body.get("allowedTools")),
                "timeout": max(30, min(3600, int(body.get("timeout") or 2400))),
                "concurrency": concurrency,
                "maxWorkers": concurrency,
                "autoReleaseSeconds": auto_release_seconds,
                "autoReleaseAt": auto_release_at,
                "autoReleasePolicy": auto_release_policy,
                "auto": False,
                "status": "ready",
                "source": source,
                "from": source,
                "removed": False,
                "removedAt": "",
                "removedBy": "",
                "lastUsedBy": "",
                "lastUsedAt": "",
                "updatedBy": "",
                "lastSource": "",
                "goal": None,
                "goalRevision": 0,
                "goalScheduleSeq": 0,
                "goalEvaluatedTurnIds": [],
                "goalPendingEval": {},
                "createdAt": now,
                "updatedAt": now,
            }
            self.data["runs"].append(run)
            self._save()
            self._message(run["id"], subject="Run created", body=objective,
                          source=source or "system")
            self._save()
            return self.public_run(run)

    def update_run(self, run_id, body):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            if "permissionMode" in body or "agentCmd" in body:
                next_permission = (
                    _validate_permission_mode(body.get("permissionMode"))
                    if "permissionMode" in body
                    else _effective_permission_mode(run))
                next_agent_cmd = (
                    _text(body.get("agentCmd"), 4000)
                    if "agentCmd" in body else run.get("agentCmd") or "")
                _validate_agent_permission_mode(
                    next_agent_cmd, next_permission)
            if "permissionMode" in body:
                run["permissionMode"] = _validate_permission_mode(
                    body.get("permissionMode"))
            if "auto" in body:
                run["auto"] = bool(body.get("auto"))
                if run.get("status") != "done":
                    run["status"] = "running" if run["auto"] else "paused"
            if "concurrency" in body:
                try:
                    run["concurrency"] = max(1, min(4, int(body.get("concurrency"))))
                except (TypeError, ValueError):
                    raise OrchestrationError("concurrency must be 1-4", "bad_concurrency")
                run["maxWorkers"] = run["concurrency"]
            if "agentName" in body:
                run["agentName"] = _text(body.get("agentName"), 80) or "worker"
            if any(key in body for key in (
                    "environment", "env", "hostId", "on", "host",
                    "targetHost")):
                placement = _placement_from_body(
                    body, environment=run.get("environment") or "",
                    host_id=run.get("hostId") or "",
                    transport=run.get("transport") or "")
                run.update(placement)
            if "agentCmd" in body:
                run["agentCmd"] = _text(body.get("agentCmd"), 4000)
            if "coordinatorCmd" in body:
                run["coordinatorCmd"] = _text(body.get("coordinatorCmd"), 4000)
            if ("coordinatorProviderId" in body or
                    "coordinatorProvider" in body):
                provider = _validate_provider_id(
                    body.get("coordinatorProviderId") or
                    body.get("coordinatorProvider") or "")
                run["coordinatorProviderId"] = provider
                run["coordinatorProvider"] = provider
            if "coordinatorModel" in body:
                run["coordinatorModel"] = _validate_model(
                    body.get("coordinatorModel"))
            if "coordinatorEffort" in body:
                run["coordinatorEffort"] = _validate_effort(
                    body.get("coordinatorEffort"))
            if "coordinatorRuntimeOptions" in body:
                runtime = body.get("coordinatorRuntimeOptions")
                runtime = dict(runtime) if isinstance(runtime, dict) else {}
                run["coordinatorRuntimeOptions"] = runtime
                run["coordinatorProviderApplied"] = bool(
                    runtime.get("providerApplied"))
                run["coordinatorModelApplied"] = bool(
                    runtime.get("modelApplied"))
                run["coordinatorEffortApplied"] = bool(
                    runtime.get("effortApplied"))
                run["coordinatorCmd"] = _text(
                    runtime.get("command") or run.get("coordinatorCmd"), 4000)
            if "handoffTokenBudget" in body:
                run["handoffTokenBudget"] = _validate_handoff_budget(
                    body.get("handoffTokenBudget"))
            if "raceCmd" in body:
                run["raceCmd"] = _text(body.get("raceCmd"), 4000)
            if "allowedPaths" in body:
                run["allowedPaths"] = _list(body.get("allowedPaths"))
            if "allowedTools" in body:
                run["allowedTools"] = _list(body.get("allowedTools"))
            if "providerId" in body or "provider" in body:
                provider = _provider_from_body(body, run.get("providerId") or "nvidia")
                run["providerId"] = provider
                run["provider"] = provider
            if "model" in body:
                run["model"] = _validate_model(body.get("model"))
            if "effort" in body:
                run["effort"] = _validate_effort(body.get("effort"))
            if "baseBranch" in body or "base_branch" in body:
                run["baseBranch"] = _validate_base_branch(
                    body.get("baseBranch") if "baseBranch" in body
                    else body.get("base_branch"))
            if "setupCommand" in body:
                run["setupCommand"] = _text(body.get("setupCommand"), 4000)
            if "setupMode" in body or "setup" in body:
                run["setupMode"] = _validate_setup_mode(
                    body.get("setupMode") if "setupMode" in body
                    else body.get("setup"), "run")
            if "allowEmptyDiff" in body:
                run["allowEmptyDiff"] = bool(body.get("allowEmptyDiff"))
            if "readinessCommand" in body or "readyCommand" in body:
                run["readinessCommand"] = _text(
                    body.get("readinessCommand")
                    if "readinessCommand" in body else body.get("readyCommand"),
                    4000)
            if "readinessTimeout" in body or "readyTimeout" in body:
                run["readinessTimeout"] = _validate_readiness_timeout(
                    body.get("readinessTimeout")
                    if "readinessTimeout" in body else body.get("readyTimeout"))
            if "timeout" in body:
                try:
                    run["timeout"] = max(30, min(3600, int(body.get("timeout"))))
                except (TypeError, ValueError):
                    raise OrchestrationError("timeout must be 30-3600", "bad_timeout")
            if "autoReleaseSeconds" in body:
                run["autoReleaseSeconds"] = _validate_auto_release_seconds(
                    body.get("autoReleaseSeconds"),
                    DEFAULT_AUTO_RELEASE_SECONDS)
            if "autoReleaseAt" in body:
                run["autoReleaseAt"] = _validate_auto_release_at(
                    body.get("autoReleaseAt"))
            if "autoReleasePolicy" in body:
                run["autoReleasePolicy"] = _validate_auto_release_policy(
                    body.get("autoReleasePolicy"),
                    DEFAULT_AUTO_RELEASE_POLICY)
            source = _source_from_body(body)
            if source:
                run["updatedBy"] = source
                run["lastSource"] = source
            run["updatedAt"] = _now()
            self._save()
            return self.public_run(run)

    def remove_run(self, run_id, removed_by=""):
        with self.lock:
            run = self._run(run_id, include_removed=True)
            if not run:
                return None
            if run.get("removed"):
                return self.public_run(run)
            now = _now()
            run["removed"] = True
            run["archived"] = True
            run["removedAt"] = now
            run["removedBy"] = _text(removed_by, 160) or "user"
            run["updatedAt"] = now
            for task in self.data["tasks"]:
                if task.get("runId") != run_id or task.get("removed"):
                    continue
                task["removed"] = True
                task["removedAt"] = now
                task["removedBy"] = run["removedBy"]
            for dispatch in self.data["dispatches"]:
                if dispatch.get("runId") != run_id or dispatch.get("removed"):
                    continue
                dispatch["removed"] = True
                dispatch["removedAt"] = now
                dispatch["removedBy"] = run["removedBy"]
            bindings = self.data.setdefault("coordinatorBindings", {})
            for key in [key for key, value in bindings.items()
                        if value == run_id]:
                bindings.pop(key, None)
            self._save()
            return self.public_run(run)

    def delete_run(self, run_id, removed_by=""):
        return self.remove_run(run_id, removed_by=removed_by) is not None

    def bind_run(self, run_id, handles=(), source=""):
        if isinstance(handles, str):
            handles = [handles]
        keys = []
        for handle in handles or []:
            key = _text(handle, 200)
            if key and key not in keys:
                keys.append(key)
        if not keys:
            raise OrchestrationError("caller handle is required",
                                     "caller_required", 400)
        with self.lock:
            run = self._run(run_id)
            if not run:
                removed = self._run(run_id, include_removed=True)
                if removed:
                    raise OrchestrationError(
                        "run has been removed; use --removed to inspect history",
                        "run_removed", 404)
                raise OrchestrationError("run not found", "not_found", 404)
            bindings = self.data.setdefault("coordinatorBindings", {})
            for key in keys:
                bindings[key] = run_id
            now = _now()
            run["lastUsedBy"] = _text(source, 160) or run.get("lastUsedBy") or ""
            run["lastUsedAt"] = now
            if _text(source, 160):
                run["lastSource"] = _text(source, 160)
            run["updatedAt"] = now
            self._save()
            return self.public_run(run)

    def is_run_bound(self, handles, run_id):
        if isinstance(handles, str):
            handles = [handles]
        wanted = _text(run_id, 80)
        if not wanted:
            return False
        with self.lock:
            bindings = self.data.get("coordinatorBindings") or {}
            return any(bindings.get(_text(handle, 200)) == wanted
                       for handle in handles or [])

    def current_run(self, handles=(), fallback_run_id=""):
        if isinstance(handles, str):
            handles = [handles]
        with self.lock:
            bindings = self.data.setdefault("coordinatorBindings", {})
            for handle in handles or []:
                key = _text(handle, 200)
                bound = _text(bindings.get(key), 80)
                if not bound:
                    continue
                run = self._run(bound)
                if run:
                    return self.public_run(run)
                bindings.pop(key, None)
            fallback = _text(fallback_run_id, 80)
            if fallback:
                run = self._run(fallback)
                if run:
                    return self.public_run(run)
            return None

    # ---------------------------------------------------------------- tasks
    def add_task(self, run_id, body):
        body = body if isinstance(body, dict) else {}
        title = _text(body.get("title"), 300)
        spec = _verbatim(body.get("spec")).strip()
        if not title:
            raise OrchestrationError("task title is required", "title_required")
        deps = _list(body.get("deps"))
        parent_id = _parent_from_body(body)
        source = _source_from_body(body)
        model = _validate_model(body.get("model"))
        effort = _validate_effort(body.get("effort"))
        provider_id = _provider_from_body(body)
        base_branch = _validate_base_branch(
            body.get("baseBranch") or body.get("base_branch"))
        setup_command = _text(body.get("setupCommand"), 4000)
        setup_mode = _validate_setup_mode(
            body.get("setupMode") or body.get("setup"), "")
        readiness_command = _text(
            body.get("readinessCommand") or body.get("readyCommand"), 4000)
        readiness_timeout = _validate_readiness_timeout(
            body.get("readinessTimeout", body.get("readyTimeout")))
        handoff_budget = _validate_handoff_budget(
            body.get("handoffTokenBudget"))
        auto_release_seconds = (
            _validate_auto_release_seconds(body.get("autoReleaseSeconds"))
            if "autoReleaseSeconds" in body else "")
        if auto_release_seconds is None:
            auto_release_seconds = ""
        auto_release_at = (
            _validate_auto_release_at(body.get("autoReleaseAt"))
            if "autoReleaseAt" in body else "")
        auto_release_policy = (
            _validate_auto_release_policy(body.get("autoReleasePolicy"))
            if "autoReleasePolicy" in body else "")
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            known = {t["id"] for t in self.data["tasks"] if t["runId"] == run_id}
            bad = [dep for dep in deps if dep not in known]
            if bad:
                raise OrchestrationError("unknown dependency: " + ", ".join(bad),
                                         "bad_dependency")
            if parent_id:
                parent = self._task(parent_id)
                if not parent or parent.get("runId") != run_id:
                    raise OrchestrationError(
                        "parent task not found in this run: " + parent_id,
                        "parent_not_found", 404)
            task = {
                "id": _mid("otask"),
                "runId": run_id,
                "title": title,
                "spec": spec,
                "deps": deps,
                "status": "pending",
                "result": "",
                "note": "",
                "dispatchIds": [],
                "winnerDispatchId": "",
                "parentTaskId": parent_id,
                "parentDispatchId": _text(body.get("parentDispatchId"), 80),
                "depth": int(body.get("depth") or 0),
                "source": source,
                "from": source,
                "removed": False,
                "removedAt": "",
                "removedBy": "",
                "model": model,
                "effort": effort,
                "providerId": provider_id,
                "baseBranch": base_branch,
                "setupCommand": setup_command,
                "setupMode": setup_mode,
                "readinessCommand": readiness_command,
                "readinessTimeout": readiness_timeout,
                "handoffTokenBudget": (
                    handoff_budget
                    if "handoffTokenBudget" in body else
                    _validate_handoff_budget(
                        run.get("handoffTokenBudget"),
                        DEFAULT_HANDOFF_TOKEN_BUDGET)),
                "autoReleaseSeconds": auto_release_seconds,
                "autoReleaseAt": auto_release_at,
                "autoReleasePolicy": auto_release_policy,
                "gateOpen": False,
                "order": len([t for t in self.data["tasks"] if t["runId"] == run_id]),
                "createdAt": _now(),
                "updatedAt": _now(),
            }
            if "allowEmptyDiff" in body:
                task["allowEmptyDiff"] = bool(body.get("allowEmptyDiff"))
            self.data["tasks"].append(task)
            self._message(run_id, task["id"], subject="Task added",
                          body=title, source=source or "system")
            self._save()
            return self.public_task(task)

    def update_task(self, task_id, body):
        with self.lock:
            task = self._task(task_id)
            if not task:
                raise OrchestrationError("task not found", "not_found", 404)
            if "title" in body:
                task["title"] = _text(body.get("title"), 300) or task["title"]
            if "spec" in body:
                task["spec"] = _verbatim(body.get("spec")).strip()
            if "deps" in body:
                deps = _list(body.get("deps"))
                known = {t["id"] for t in self.data["tasks"]
                         if t["runId"] == task["runId"] and t["id"] != task_id}
                if any(dep not in known for dep in deps):
                    raise OrchestrationError("unknown dependency", "bad_dependency")
                task["deps"] = deps
            if any(key in body for key in
                   ("parentTaskId", "parentId", "parent")):
                parent_id = _parent_from_body(body)
                if parent_id:
                    parent = self._task(parent_id)
                    if not parent or parent.get("runId") != task["runId"]:
                        raise OrchestrationError(
                            "parent task not found in this run: " + parent_id,
                            "parent_not_found", 404)
                    cursor = parent
                    seen = set()
                    while cursor and cursor.get("id") not in seen:
                        if cursor.get("id") == task_id:
                            raise OrchestrationError(
                                "task parent would create a cycle",
                                "parent_cycle", 409)
                        seen.add(cursor.get("id"))
                        cursor = self._task(
                            _text(cursor.get("parentTaskId"), 80))
                task["parentTaskId"] = parent_id
            if "autoReleaseSeconds" in body:
                seconds = _validate_auto_release_seconds(
                    body.get("autoReleaseSeconds"))
                task["autoReleaseSeconds"] = (
                    "" if seconds is None else seconds)
            if "autoReleaseAt" in body:
                task["autoReleaseAt"] = _validate_auto_release_at(
                    body.get("autoReleaseAt"))
            if "autoReleasePolicy" in body:
                task["autoReleasePolicy"] = _validate_auto_release_policy(
                    body.get("autoReleasePolicy"))
            source = _source_from_body(body)
            if source:
                task["updatedBy"] = source
                task["lastSource"] = source
            task["updatedAt"] = _now()
            self._save()
            return self.public_task(task)

    def update_task_status(self, task_id, body):
        """Coordinator task-update: pending/ready/failed/blocked plus result/note."""
        with self.lock:
            task = self._task(task_id)
            if not task:
                raise OrchestrationError("task not found", "not_found", 404)
            status = _text(body.get("status"), 40).lower()
            if status:
                if status == "completed":
                    raise OrchestrationError(
                        "use accept to complete a task with code changes",
                        "use_accept", 409)
                if status not in ("pending", "ready", "failed", "blocked"):
                    raise OrchestrationError("unsupported task status", "bad_status")
                active = [d for d in self.data["dispatches"]
                          if d["taskId"] == task_id and
                          d["status"] in DISPATCH_ACTIVE]
                if status in ("pending", "ready") and active:
                    raise OrchestrationError("stop active dispatches before changing status",
                                             "active_dispatch", 409)
                if status == "ready" and task.get("gateOpen"):
                    raise OrchestrationError("task has an open gate", "gate_open", 409)
                task["status"] = status
                if status == "ready":
                    task["circuitBroken"] = False
            if "result" in body:
                task["result"] = _text(body.get("result"), 4000)
            if "note" in body:
                task["note"] = _text(body.get("note"), 1000)
                self._message(task["runId"], task_id, "", "note",
                              "Task note", task["note"] or "(cleared)",
                              source=_source_from_body(body) or "system")
            if "autoReleaseSeconds" in body:
                seconds = _validate_auto_release_seconds(
                    body.get("autoReleaseSeconds"))
                task["autoReleaseSeconds"] = (
                    "" if seconds is None else seconds)
            if "autoReleaseAt" in body:
                task["autoReleaseAt"] = _validate_auto_release_at(
                    body.get("autoReleaseAt"))
            if "autoReleasePolicy" in body:
                task["autoReleasePolicy"] = _validate_auto_release_policy(
                    body.get("autoReleasePolicy"))
            source = _source_from_body(body)
            if source:
                task["updatedBy"] = source
                task["lastSource"] = source
            task["updatedAt"] = _now()
            self._save()
            return self.public_task(task)

    def append_dispatch_note(self, dispatch_id, note):
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError("dispatch not found", "not_found", 404)
            text = _text(note, 500)
            if not text:
                raise OrchestrationError("note is required", "note_required")
            dispatch.setdefault("notes", []).append({"text": text, "at": _now()})
            self._save()
            return self.public_dispatch(dispatch)

    def followup_task(self, source_task_id, body):
        """Create a follow-up task when a finished worker gets a new message."""
        body = body or {}
        with self.lock:
            source = self._task(source_task_id)
            if not source:
                raise OrchestrationError("task not found", "not_found", 404)
            run = self._run(source["runId"])
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            task = self._add_followup_task_locked(source, run, body)
            self._message(run["id"], task["id"], body.get("parentDispatchId") or "",
                          "system", "Follow-up task", task["title"])
            self._save()
            return self.public_task(task)

    def _add_followup_task_locked(self, source, run, body):
        body = body or {}
        title = (_text(body.get("title"), 300) or
                 ("Follow-up: " + source["title"])[:300])
        spec = (_verbatim(body.get("spec")).strip() or
                source.get("spec") or source["title"])
        deps = _list(body.get("deps"))
        if source.get("status") == "done":
            deps = [source["id"]]
        known = {t["id"] for t in self.data["tasks"] if t["runId"] == run["id"]}
        if any(dep not in known for dep in deps):
            raise OrchestrationError("unknown dependency", "bad_dependency")
        now = _now()
        audit_source = _source_from_body(body)
        auto_release_seconds = _normalize_auto_release_seconds(
            source.get("autoReleaseSeconds"))
        if "autoReleaseSeconds" in body:
            validated_seconds = _validate_auto_release_seconds(
                body.get("autoReleaseSeconds"))
            auto_release_seconds = (
                "" if validated_seconds is None else validated_seconds)
        auto_release_policy = (
            _validate_auto_release_policy(body.get("autoReleasePolicy"))
            if "autoReleasePolicy" in body else
            _validate_auto_release_policy(
                source.get("autoReleasePolicy")))
        task = {
            "id": _mid("otask"), "runId": run["id"], "title": title,
            "spec": spec, "deps": deps, "status": "pending",
            "result": "", "note": "",
            "dispatchIds": [], "winnerDispatchId": "",
            "parentTaskId": _parent_from_body(body),
            "parentDispatchId": _text(body.get("parentDispatchId"), 80),
            "depth": int(body.get("depth") or 0),
            "gateOpen": False,
            "source": audit_source,
            "from": audit_source,
            "removed": False,
            "removedAt": "",
            "removedBy": "",
            "followupOfTaskId": source["id"],
            "keepOpen": bool(body.get("keepOpen")),
            "continuationOfDispatchId": _text(
                body.get("continuationOfDispatchId"), 80),
            "contextSummary": _text(body.get("contextSummary"), 2000),
            "sourceMessageId": _text(body.get("sourceMessageId"), 80),
            "handoffId": _text(body.get("handoffId"), 80),
            "handoffReason": _text(body.get("handoffReason"), 40),
            "newInstruction": _verbatim(body.get("newInstruction")),
            "autoReleaseSeconds": auto_release_seconds,
            "autoReleaseAt": (
                _validate_auto_release_at(body.get("autoReleaseAt"))
                if "autoReleaseAt" in body else ""),
            "autoReleasePolicy": auto_release_policy,
            "handoffTokenBudget": _validate_handoff_budget(
                body.get("handoffTokenBudget"),
                run.get("handoffTokenBudget") or
                DEFAULT_HANDOFF_TOKEN_BUDGET),
            "model": _validate_model(body.get("model")),
            "effort": _validate_effort(body.get("effort")),
            "providerId": _provider_from_body(body),
            "baseBranch": _validate_base_branch(
                body.get("baseBranch") or body.get("base_branch")),
            "setupCommand": _text(body.get("setupCommand"), 4000),
            "setupMode": _validate_setup_mode(
                body.get("setupMode") or body.get("setup"), ""),
            "readinessCommand": _text(
                body.get("readinessCommand") or body.get("readyCommand"), 4000),
            "readinessTimeout": _validate_readiness_timeout(
                body.get("readinessTimeout", body.get("readyTimeout"))),
            "order": len([t for t in self.data["tasks"]
                          if t["runId"] == run["id"]]),
            "createdAt": now, "updatedAt": now,
        }
        self.data["tasks"].append(task)
        return task

    def tasks_for_run(self, run_id):
        with self.lock:
            return [self.public_task(t) for t in self.data["tasks"]
                    if t["runId"] == run_id]

    def ready_tasks(self, run_id):
        with self.lock:
            tasks = [t for t in self.data["tasks"] if t["runId"] == run_id]
            by_id = {t["id"]: t for t in tasks}
            out = []
            for task in tasks:
                if task["status"] not in ("pending", "ready"):
                    continue
                if task.get("gateOpen"):
                    continue
                if any(by_id.get(dep, {}).get("status") != "done"
                       for dep in task.get("deps") or []):
                    continue
                if any(d["taskId"] == task["id"] and
                       d["status"] in DISPATCH_ACTIVE
                       for d in self.data["dispatches"]):
                    continue
                out.append(task)
            out.sort(key=lambda row: (row.get("order", 0), row["createdAt"]))
            return [self.public_task(t) for t in out]

    def _all_dispatches(self):
        with self.lock:
            return list(self.data["dispatches"])

    def active_dispatches(self, run_id):
        with self.lock:
            return [d for d in self.data["dispatches"]
                    if d["runId"] == run_id and d["status"] in DISPATCH_ACTIVE]

    def all_tasks_done(self, run_id):
        with self.lock:
            tasks = [t for t in self.data["tasks"] if t["runId"] == run_id]
            return bool(tasks) and all(t["status"] == "done" for t in tasks)

    # ------------------------------------------------------------ dispatches
    def create_dispatch(self, task_id, body=None, slot_limit=None,
                        queue_for_slot=False):
        body = dict(body or {})
        with self.lock:
            task = self._task(task_id)
            if not task:
                raise OrchestrationError("task not found", "not_found", 404)
            run = self._run(task["runId"])
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            if slot_limit is not None:
                limit = max(1, min(4, int(slot_limit)))
                occupied = self._occupying_dispatches_locked(run["id"])
                if len(occupied) >= limit:
                    if not queue_for_slot:
                        raise OrchestrationError(
                            "active worker limit reached (%d)" % limit,
                            "concurrency_limit", 409)
                    queued = self._queued_for_slot_locked(run["id"])
                    body["queuedForSlot"] = True
                    body["queueReason"] = (
                        _text(body.get("queueReason"), 80) or
                        "concurrency_limit")
                    body["queuePosition"] = max(
                        [int(row.get("queuePosition") or 0) for row in queued] or
                        [0]) + 1
                else:
                    body["queuedForSlot"] = False
                    body["queueReason"] = ""
                    body["queuePosition"] = 0
            dispatch = self._add_dispatch_locked(run, task, body)
            self._message(
                run["id"], task_id, dispatch["id"], "system",
                "Dispatch queued", dispatch["agentName"] + " · " + task["title"])
            self._save()
            return self.public_dispatch(dispatch)

    def _add_dispatch_locked(self, run, task, body):
        body = body if isinstance(body, dict) else {}
        task_id = task["id"]
        source = _source_from_body(body)
        race = bool(body.get("race"))
        if task["status"] in ("done", "dispatched", "racing") and not race:
            raise OrchestrationError("task is not ready for a dispatch",
                                     "task_not_ready", 409)
        if task.get("gateOpen"):
            raise OrchestrationError("task has an open gate", "gate_open", 409)
        continued_from_id = _text(body.get("continuedFromDispatchId"), 80)
        retry_of_id = _text(body.get("retryOf"), 80)
        continued_old = (self._dispatch(continued_from_id)
                         if continued_from_id else None)
        retry_old = self._dispatch(retry_of_id) if retry_of_id else None
        parent_id = _text(body.get("parentDispatchId"), 80)
        lineage_source = continued_old or retry_old
        if not parent_id and lineage_source:
            parent_id = _text(lineage_source.get("parentDispatchId"), 80)
        parent = self._dispatch(parent_id) if parent_id else None
        if parent_id and not parent:
            raise OrchestrationError("parent dispatch not found",
                                     "parent_not_found", 404)
        if parent and parent.get("runId") != run["id"]:
            raise OrchestrationError(
                "parent dispatch must belong to the same run",
                "parent_not_found", 404)
        depth = (int(parent.get("depth") or 0) + 1) if parent else 0
        if depth > 2:
            raise OrchestrationError("nested worker depth limit is 2",
                                     "depth_limit", 409)
        permission_mode = _resolve_dispatch_permission_mode(run, parent, body)
        reuse_from_id = _text(body.get("reuseFromDispatchId"), 80)
        reuse_from_dispatch = (self._dispatch(reuse_from_id)
                               if reuse_from_id else None)

        project_mode = _text(body.get("projectMode"), 20).lower()
        if project_mode not in ("git", "folder"):
            project_mode = "git"
        project_worktree = _text(body.get("projectWorktree"), 500)
        requested_worktree = _text(
            body.get("worktree") or body.get("worktreePath") or
            body.get("reuseWorktreePath"), 500)
        reuse_branch = _text(body.get("branch"), 200)
        reuse_flag = bool(body.get("reuseWorktree"))
        reuse_selector = bool(
            requested_worktree or reuse_branch or reuse_from_id or
            body.get("reuseFromCodeRunId") or
            (reuse_flag and (continued_from_id or parent_id)))
        requested_mode = _validate_worktree_mode(
            body.get("worktreeMode") or body.get("placement"))
        if project_mode == "folder":
            worktree_mode = "folder"
        elif requested_mode:
            worktree_mode = requested_mode
        elif reuse_selector or reuse_flag:
            worktree_mode = "reuse"
        elif parent and not body.get("keepOpen"):
            worktree_mode = "new-child"
        else:
            worktree_mode = "new-top-level"
        if worktree_mode == "reuse" and not reuse_selector:
            raise OrchestrationError(
                "reuse worktree requires worktree, branch, reuseFromDispatchId, "
                "reuseFromCodeRunId, or reuseWorktree on a child/continuation",
                "bad_worktree_mode", 400)
        if worktree_mode == "new-child" and not (parent_id or body.get("parentWorktree")):
            raise OrchestrationError(
                "new-child worktree requires parentDispatchId or parentWorktree",
                "parent_required", 400)

        # Resolution order is request > task > parent/continuation > run.
        # Worker-level options on a retry/continuation must preserve the
        # original attempt rather than silently reverting to the Run default.
        upstream = parent or continued_old or retry_old or {}
        placement = _placement_from_body(
            body,
            environment=(_text((upstream or {}).get("environment"), 160) or
                         _text(run.get("environment"), 160) or "local"),
            host_id=(_text((upstream or {}).get("hostId"), 160) or
                     _text(run.get("hostId"), 160) or "local"),
            transport=(_text((upstream or {}).get("transport"), 32) or
                       _text(run.get("transport"), 32)),
        )

        def pick(key, validator=lambda value: value, default=""):
            for source in (body, task, upstream):
                if isinstance(source, dict) and key in source:
                    value = source.get(key)
                    if value is not None and str(value).strip() != "":
                        return validator(value)
            if isinstance(run, dict) and key in run:
                value = run.get(key)
                if value is not None and str(value).strip() != "":
                    return validator(value)
            return default

        body_provider = _provider_from_body(body)
        provider_id = _validate_provider_id(
            body_provider or
            (task or {}).get("providerId") or
            (upstream or {}).get("providerId") or
            run.get("providerId") or "nvidia") or "nvidia"
        # ``previous*`` describes the attempt being replaced.  On a first
        # dispatch that is the Run baseline, not a task override.
        old_provider = _validate_provider_id(
            body.get("previousProviderId") or
            (upstream or {}).get("providerId") or
            run.get("providerId") or "")
        old_model = _validate_model(
            (upstream or {}).get("model")
            if upstream else run.get("model"))
        old_effort = _validate_effort(
            (upstream or {}).get("effort")
            if upstream else run.get("effort"))
        if "model" in body and body.get("model") is not None:
            model = _validate_model(body.get("model"))
        elif _text((task or {}).get("model"), 200):
            model = _validate_model(task.get("model"))
        elif provider_id == old_provider:
            model = _validate_model(
                (upstream or {}).get("model")
                if upstream else run.get("model"))
        else:
            model = ""
        if "effort" in body and body.get("effort") is not None:
            effort = _validate_effort(body.get("effort"))
        elif _text((task or {}).get("effort"), 20):
            effort = _validate_effort(task.get("effort"))
        elif provider_id == old_provider:
            effort = _validate_effort(
                (upstream or {}).get("effort")
                if upstream else run.get("effort"))
        else:
            effort = ""
        provider_switched = bool(
            (old_provider and provider_id != old_provider) or
            body.get("providerSwitched"))
        model_switched = bool(
            model != old_model or effort != old_effort or
            body.get("modelSwitched"))
        handoff_budget = _validate_handoff_budget(
            body.get("handoffTokenBudget")
            if body.get("handoffTokenBudget") is not None
            else (upstream or {}).get("handoffTokenBudget")
            if (upstream or {}).get("handoffTokenBudget") is not None
            else run.get("handoffTokenBudget"),
            DEFAULT_HANDOFF_TOKEN_BUDGET)
        # Lifecycle policy: dispatch request > task override > upstream
        # retry/continuation seconds > run default. An absolute timestamp stays
        # attached to the dispatch/task that supplied it; child helpers inherit
        # only the relative policy so they get their own completion window.
        auto_release_at = ""
        auto_release_seconds = ""
        auto_release_source = ""
        if "autoReleaseAt" in body:
            auto_release_at = _validate_auto_release_at(
                body.get("autoReleaseAt"))
            if auto_release_at:
                auto_release_source = "dispatch:autoReleaseAt"
        if not auto_release_at and "autoReleaseSeconds" in body:
            seconds = _validate_auto_release_seconds(
                body.get("autoReleaseSeconds"))
            auto_release_seconds = "" if seconds is None else seconds
            auto_release_source = "dispatch:autoReleaseSeconds"
        if not auto_release_source and _text(
                (task or {}).get("autoReleaseAt"), 80):
            auto_release_at = _validate_auto_release_at(
                task.get("autoReleaseAt"))
            auto_release_source = "task:autoReleaseAt"
        if (not auto_release_source and
                (task or {}).get("autoReleaseSeconds") not in (None, "")):
            auto_release_seconds = _validate_auto_release_seconds(
                task.get("autoReleaseSeconds"))
            auto_release_source = "task:autoReleaseSeconds"
        if (not auto_release_source and
                (upstream or {}).get("autoReleaseSeconds") not in (None, "")):
            auto_release_seconds = _validate_auto_release_seconds(
                upstream.get("autoReleaseSeconds"))
            auto_release_source = "upstream:autoReleaseSeconds"
        if not auto_release_source and _text(
                run.get("autoReleaseAt"), 80):
            auto_release_at = _validate_auto_release_at(
                run.get("autoReleaseAt"))
            auto_release_source = "run:autoReleaseAt"
        if not auto_release_source:
            auto_release_seconds = _validate_auto_release_seconds(
                run.get("autoReleaseSeconds"),
                DEFAULT_AUTO_RELEASE_SECONDS)
            auto_release_source = "run:default"

        auto_release_policy = ""
        auto_release_policy_source = ""
        for candidate, label in (
                (body.get("autoReleasePolicy"),
                 "dispatch:autoReleasePolicy"),
                ((task or {}).get("autoReleasePolicy"),
                 "task:autoReleasePolicy"),
                ((upstream or {}).get("autoReleasePolicy"),
                 "upstream:autoReleasePolicy"),
                (run.get("autoReleasePolicy"),
                 "run:autoReleasePolicy")):
            if candidate in (None, ""):
                continue
            auto_release_policy = _validate_auto_release_policy(candidate)
            auto_release_policy_source = label
            break
        if not auto_release_policy:
            auto_release_policy = DEFAULT_AUTO_RELEASE_POLICY
            auto_release_policy_source = "run:default"

        base_branch = _text(
            body.get("baseBranch") or body.get("base_branch") or
            (task or {}).get("baseBranch") or "", 200)
        if not base_branch and worktree_mode != "new-child":
            base_branch = _text((upstream or {}).get("baseBranch") or
                                run.get("baseBranch") or "", 200)
        base_branch = _validate_base_branch(base_branch)

        setup_command = _first_text(
            body.get("setupCommand"), (task or {}).get("setupCommand"),
            (upstream or {}).get("setupCommand"), run.get("setupCommand"))
        setup_mode_raw = (
            body.get("setupMode") if "setupMode" in body
            else body.get("setup") if "setup" in body
            else (task or {}).get("setupMode") or
            (upstream or {}).get("setupMode") or
            run.get("setupMode"))
        setup_mode = _validate_setup_mode(setup_mode_raw, "run")
        readiness_command = _first_text(
            body.get("readinessCommand") or body.get("readyCommand"),
            (task or {}).get("readinessCommand") or
            (task or {}).get("readyCommand"),
            (upstream or {}).get("readinessCommand") or
            (upstream or {}).get("readyCommand"),
            run.get("readinessCommand") or run.get("readyCommand"))
        readiness_timeout = pick(
            "readinessTimeout", _validate_readiness_timeout,
            DEFAULT_READINESS_TIMEOUT)
        allow_empty_diff = pick("allowEmptyDiff", bool, False)

        dispatch_id = _mid("disp")
        setup_source = None
        if retry_old or continued_old:
            setup_source = retry_old or continued_old
        elif worktree_mode == "reuse":
            setup_source = reuse_from_dispatch or parent
        setup_key = (_text(body.get("setupKey"), 160) or
                     _text((setup_source or {}).get("setupKey"), 160) or
                     dispatch_id)
        agent_cmd = _text(body.get("agentCmd"), 4000) or run["agentCmd"]
        _validate_agent_permission_mode(agent_cmd, permission_mode)
        parent_worktree = _text(
            body.get("parentWorktree") or
            (parent or {}).get("worktree") or
            (continued_old or {}).get("worktree") or "", 500)
        dispatch = {
            "id": dispatch_id,
            "runId": run["id"],
            "taskId": task_id,
            "source": source,
            "from": source,
            "environment": placement["environment"],
            "hostId": placement["hostId"],
            "transport": placement["transport"],
            "hostSetupApplied": bool(body.get("hostSetupApplied")),
            "setupExplicit": bool(
                body.get("setupExplicit") or
                any(key in body for key in (
                    "setupCommand", "setupMode", "setup"))),
            "removed": False,
            "removedAt": "",
            "removedBy": "",
            "projectMode": project_mode,
            "parentDispatchId": parent_id,
            "parentWorktree": parent_worktree,
            "depth": depth,
            "permissionMode": permission_mode,
            "model": model,
            "effort": effort,
            "modelApplied": False,
            "effortApplied": False,
            "runtimeOptions": {},
            "modelNote": "",
            "providerNote": "",
            "providerId": provider_id,
            "provider": provider_id,
            "providerApplied": False,
            "providerSwitched": provider_switched,
            "modelSwitched": model_switched,
            "previousProviderId": old_provider,
            "previousModel": old_model,
            "previousEffort": old_effort,
            "requestedProviderId": provider_id,
            "requestedModel": model,
            "requestedEffort": effort,
            "expectedPaths": _list(body.get("expectedPaths")) or
                             list(run.get("allowedPaths") or []),
            "allowedTools": _list(body.get("allowedTools")) or
                            list(run.get("allowedTools") or []),
            "toolCalls": [],
            "timeout": int(body.get("timeout") or run.get("timeout") or 2400),
            "agentName": _text(body.get("agentName"), 80) or run["agentName"],
            "agentCmd": agent_cmd,
            "executor": body.get("executor") or run["executor"],
            "testCommand": _text(body.get("testCommand"), 600) or run["testCommand"],
            "base": _text(body.get("base"), 200) or run["base"],
            "baseBranch": base_branch,
            "setupCommand": setup_command,
            "setupMode": setup_mode,
            "setupKey": setup_key,
            "allowEmptyDiff": allow_empty_diff,
            "setupStatus": (
                "skipped" if setup_mode == "skip" else
                ("pending" if setup_command else "not_configured")),
            "setupExecuted": False,
            "setupReused": False,
            "setupReusedFromRunId": "",
            "setupExitCode": None,
            "setupOutput": "",
            "setupError": "",
            "setupLog": "",
            "readinessCommand": readiness_command,
            "readinessTimeout": readiness_timeout,
            "readinessStatus": (
                "pending" if readiness_command else "not_configured"),
            "readinessReady": False,
            "readinessProbed": False,
            "readinessExitCode": None,
            "readinessOutput": "",
            "readinessError": "",
            "readinessLog": "",
            "readinessStartedAt": "",
            "readinessEndedAt": "",
            "worktreeMode": worktree_mode,
            "worktreeReused": False,
            "requestedWorktree": requested_worktree,
            "reuseBranch": reuse_branch,
            "reuseWorktree": reuse_flag,
            "reuseFromDispatchId": reuse_from_id,
            "reuseFromCodeRunId": _text(body.get("reuseFromCodeRunId"), 80),
            "status": "queued",
            "codeRunId": "",
            "runnerRunId": "",
            "worktree": project_worktree if project_mode == "folder" else "",
            "branch": "",
            "diff": "",
            "diffStat": "",
            "tests": "",
            "summary": "",
            "error": "",
            "outcome": "",
            "startedAt": _now(),
            "endedAt": "",
            "race": bool(body.get("race")),
            "token": secrets.token_hex(24),
            "workerOutcome": "",
            "workerSummary": "",
            "attempt": max(1, int(body.get("attempt") or 1)),
            "retryOf": _text(body.get("retryOf"), 80),
            "startFailures": max(0, int(body.get("startFailures") or 0)),
            "failedStage": "",
            "errorDetails": {},
            "residualResources": list(body.get("residualResources") or []),
            "circuitBroken": False,
            "queuedForSlot": bool(body.get("queuedForSlot")),
            "queueReason": _text(body.get("queueReason"), 80),
            "queuePosition": max(0, int(body.get("queuePosition") or 0)),
            "queuedAt": _now() if body.get("queuedForSlot") else "",
            "queueStartedAt": "",
            "keepOpen": bool(body.get("keepOpen")),
            "autoReleaseAt": auto_release_at,
            "autoReleaseSeconds": auto_release_seconds,
            "autoReleasePolicy": auto_release_policy,
            "autoReleasePolicySource": auto_release_policy_source,
            "autoReleaseSource": auto_release_source,
            "continuedFromDispatchId": continued_from_id,
            "continuedFromCodeRunId": _text(
                body.get("continuedFromCodeRunId"), 80),
            "continuedFromWorktree": _text(
                body.get("continuedFromWorktree"), 500),
            "continuationBase": _text(body.get("continuationBase"), 200),
            "deliveryMessageId": _text(body.get("deliveryMessageId"), 80),
            "contextSummary": _text(body.get("contextSummary"), 2000),
            "handoffId": _text(body.get("handoffId"), 80),
            "handoffReason": _text(body.get("handoffReason"), 40),
            "handoffTokenBudget": handoff_budget,
            "newInstruction": _verbatim(body.get("newInstruction")),
        }
        _fill_defaults(dispatch, _dispatch_defaults())
        self.data["dispatches"].append(dispatch)
        for source_dispatch, retain_reason in (
                (continued_old, "continued"),
                (reuse_from_dispatch, "reused_worktree"),
                (parent if worktree_mode == "reuse" else None,
                 "reused_worktree")):
            if (source_dispatch and
                    source_dispatch.get("id") != dispatch_id and
                    not source_dispatch.get("releasedAt")):
                source_dispatch["autoReleaseSeconds"] = 0
                source_dispatch["autoReleaseAt"] = ""
                source_dispatch["releaseState"] = "retained"
                source_dispatch["releaseRetainReason"] = retain_reason
        task["dispatchIds"].append(dispatch["id"])
        task["status"] = "racing" if race else "dispatched"
        task["updatedAt"] = _now()
        return dispatch

    def _occupying_dispatches_locked(self, run_id):
        return [d for d in self.data["dispatches"]
                if d.get("runId") == run_id and _dispatch_occupies_slot(d)]

    def _queued_for_slot_locked(self, run_id):
        rows = [d for d in self.data["dispatches"]
                if d.get("runId") == run_id and
                d.get("status") == "queued" and d.get("queuedForSlot")]
        rows.sort(key=lambda d: (int(d.get("queuePosition") or 0),
                                 d.get("createdAt") or d.get("startedAt") or ""))
        return rows

    def occupying_dispatches(self, run_id):
        with self.lock:
            return list(self._occupying_dispatches_locked(run_id))

    def queued_dispatches(self, run_id):
        with self.lock:
            return [self.public_dispatch(row)
                    for row in self._queued_for_slot_locked(run_id)]

    def claim_queued_dispatch(self, dispatch_id):
        """Atomically reserve a free concurrency slot for a deferred dispatch."""
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch or dispatch.get("status") != "queued" or \
                    not dispatch.get("queuedForSlot"):
                return None
            run = self._run(dispatch.get("runId") or "")
            if not run:
                return None
            limit = max(1, min(4, int(run.get("concurrency") or 4)))
            if len(self._occupying_dispatches_locked(run["id"])) >= limit:
                return None
            dispatch["status"] = "starting"
            dispatch["queueStartedAt"] = _now()
            self._save()
            return self.public_dispatch(dispatch)

    def attach_code_run(self, dispatch_id, code_run):
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError("dispatch not found", "not_found", 404)
            dispatch["codeRunId"] = str(code_run.get("id") or "")
            dispatch["runnerRunId"] = str(code_run.get("runnerRunId") or "")
            dispatch["worktree"] = str(code_run.get("worktree") or "")
            dispatch["branch"] = str(code_run.get("branch") or "")
            dispatch["failedStage"] = ""
            for key in (
                    "providerId", "provider", "model", "effort",
                    "modelApplied", "effortApplied", "runtimeOptions",
                    "modelNote", "baseBranch", "setupCommand", "setupMode",
                    "setupKey", "setupStatus", "setupExecuted", "setupReused",
                    "setupReusedFromRunId", "setupExitCode", "setupOutput",
                    "setupError", "setupLog", "worktreeMode", "worktreeReused",
                    "parentWorktree", "parentRunId", "parentDispatchId",
                    "projectMode", "readinessCommand", "readinessTimeout",
                    "readinessStatus", "readinessReady", "readinessProbed",
                    "readinessExitCode", "readinessOutput", "readinessError",
                    "readinessLog", "readinessStartedAt", "readinessEndedAt",
                    "providerApplied", "providerAgent", "previousProviderId",
                    "providerNote", "selectionDelivery", "providerSwitched"):
                if key in code_run:
                    dispatch[key] = code_run.get(key)
            if code_run.get("model"):
                dispatch["model"] = code_run.get("model")
            if code_run.get("effort"):
                dispatch["effort"] = code_run.get("effort")
            dispatch["status"] = "running"
            dispatch["startedAt"] = dispatch.get("startedAt") or _now()
            self._save()
            return self.public_dispatch(dispatch)

    def configure_dispatch_host(self, dispatch_id, host_id="local",
                                environment="", transport="",
                                setup=None):
        """Persist resolved placement and apply a host-scoped setup override."""
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError("dispatch not found", "not_found", 404)
            resolved_host = _text(host_id, 160) or "local"
            dispatch["hostId"] = resolved_host
            dispatch["environment"] = (
                _text(environment, 160) or resolved_host)
            dispatch["transport"] = (
                _text(transport, 32).lower() or
                ("local" if resolved_host == "local" else ""))
            if isinstance(setup, dict) and not dispatch.get("setupExplicit"):
                command = _text(
                    setup.get("command") or setup.get("setupCommand"), 4000)
                mode = _text(
                    setup.get("mode") or setup.get("setupMode"), 20).lower()
                if mode not in SETUP_MODES:
                    mode = "run"
                dispatch["setupCommand"] = command
                dispatch["setupMode"] = mode
                dispatch["setupStatus"] = (
                    "skipped" if mode == "skip" else
                    ("pending" if command else "not_configured"))
                dispatch["hostSetupApplied"] = True
            dispatch["updatedAt"] = _now()
            self._save()
            return self.public_dispatch(dispatch)

    def _copy_remote_fields_locked(self, dispatch, remote):
        remote = remote if isinstance(remote, dict) else {}
        for key in REMOTE_SYNC_FIELDS:
            if key not in remote:
                continue
            value = remote.get(key)
            if key == "remoteEvents":
                dispatch[key] = list(value or [])[-200:]
            elif key == "remoteCodeRun":
                dispatch[key] = (
                    dict(value) if isinstance(value, dict) else {})
            elif key in ("setupOutput", "readinessOutput"):
                dispatch[key] = _text(value, 20000)
            elif key in ("setupError", "readinessError"):
                dispatch[key] = _text(value, 2000)
            elif key in ("diff",):
                dispatch[key] = str(value or "")[:240000]
            elif key in ("tests",):
                dispatch[key] = str(value or "")[:40000]
            elif key in ("summary", "remoteOutputTail"):
                dispatch[key] = str(value or "")[:12000]
            elif key == "error":
                dispatch[key] = _text(value, 2000)
            elif key in ("errorDetails", "remoteFailure", "runtimeOptions",
                         "remoteLiveness"):
                dispatch[key] = (
                    dict(value) if isinstance(value, dict) else {})
            else:
                dispatch[key] = value

    def attach_remote_run(self, dispatch_id, remote):
        """Record that a Dispatch is running on a paired host relay."""
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError("dispatch not found", "not_found", 404)
            remote = remote if isinstance(remote, dict) else {}
            dispatch["remoteHostId"] = _text(
                remote.get("remoteHostId") or dispatch.get("hostId"), 160)
            dispatch["remoteJobId"] = _text(remote.get("remoteJobId"), 160)
            dispatch["remoteRunId"] = _text(remote.get("remoteRunId"), 160)
            dispatch["remoteTaskId"] = _text(remote.get("remoteTaskId"), 160)
            dispatch["remoteStatus"] = _text(
                remote.get("status") or "running", 40)
            self._copy_remote_fields_locked(dispatch, remote)
            if dispatch.get("status") in DISPATCH_ACTIVE:
                dispatch["status"] = "running"
                dispatch["startedAt"] = dispatch.get("startedAt") or _now()
            dispatch["failedStage"] = ""
            self._save()
            return self.public_dispatch(dispatch)

    def sync_remote_dispatch(self, dispatch_id, remote):
        """Merge a relay status/result snapshot without settling the attempt."""
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                return None
            if dispatch.get("status") in DISPATCH_TERMINAL:
                return self.public_dispatch(dispatch)
            remote = remote if isinstance(remote, dict) else {}
            self._copy_remote_fields_locked(dispatch, remote)
            remote_status = _text(
                remote.get("remoteStatus") or remote.get("status"), 40)
            if remote_status:
                dispatch["remoteStatus"] = remote_status
            if (dispatch.get("status") in ("queued", "starting") and
                    remote_status in ("queued", "starting", "running")):
                dispatch["status"] = "running"
                dispatch["startedAt"] = dispatch.get("startedAt") or _now()
            self._save()
            return self.public_dispatch(dispatch)

    def mark_remote_failure(self, dispatch_id, error, code,
                            stage="remote_poll", retryable=False,
                            automatic_retry=False, details=None):
        """Fail a running remote attempt without counting it as a start retry."""
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                return None
            if dispatch.get("status") in DISPATCH_TERMINAL:
                return self.public_dispatch(dispatch)
            now = _now()
            info = dict(details or {}) if isinstance(details, dict) else {}
            info.update({
                "code": _text(code, 80) or "remote_error",
                "failedStage": _text(stage, 80) or "remote_poll",
                "retryable": bool(retryable),
                "automaticRetry": bool(automatic_retry),
                "retryPolicy": "manual_only" if retryable else "never",
            })
            dispatch["status"] = "failed"
            dispatch["error"] = _text(error, 2000)
            dispatch["failedStage"] = _text(stage, 80) or "remote_poll"
            dispatch["errorDetails"] = info
            dispatch["remoteFailure"] = dict(info)
            dispatch["remoteStatus"] = "unreachable"
            dispatch["outcome"] = "failed"
            dispatch["endedAt"] = now
            self._schedule_dispatch_auto_release_locked(dispatch)
            task = self._task(dispatch["taskId"])
            if task:
                others = [
                    item for item in self.data["dispatches"]
                    if item.get("taskId") == task["id"] and
                    item.get("id") != dispatch_id and
                    item.get("status") in DISPATCH_ACTIVE]
                if not others:
                    task["status"] = "failed"
                    task["error"] = dispatch["error"]
                task["updatedAt"] = now
            self._message(
                dispatch["runId"], dispatch["taskId"], dispatch["id"],
                "failure", "Remote dispatch failed", dispatch["error"])
            self._save()
            return self.public_dispatch(dispatch)

    def fail_dispatch(self, dispatch_id, error, stage="worker_start", residual=None,
                      details=None):
        """Fail a Dispatch that could not start.

        Consecutive start failures in one retry chain are counted; three in a
        row trip the circuit breaker and fail the Task so the coordinator
        cannot loop on an unreachable/misconfigured worker. A worker's own
        failed report goes through report_worker/settle_dispatch and does NOT
        advance this count.
        """
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                return None
            if dispatch["status"] in DISPATCH_TERMINAL:
                return self.public_dispatch(dispatch)
            dispatch["status"] = "failed"
            dispatch["error"] = _text(error, 2000)
            dispatch["failedStage"] = _text(stage, 80) or "worker_start"
            dispatch["residualResources"] = _list(residual)
            if isinstance(details, dict):
                dispatch["errorDetails"] = dict(details)
                for key in (
                        "codeRunId", "runnerRunId", "worktree", "branch",
                        "baseBranch", "providerId", "provider", "model",
                        "effort", "modelApplied", "effortApplied",
                        "runtimeOptions", "modelNote", "setupCommand",
                        "setupMode", "setupKey", "setupStatus",
                        "setupExecuted", "setupReused", "setupReusedFromRunId",
                        "setupExitCode", "setupOutput", "setupError",
                        "setupLog", "worktreeMode", "worktreeReused",
                        "parentWorktree", "parentDispatchId", "projectMode",
                        "readinessCommand", "readinessTimeout",
                        "readinessStatus", "readinessReady", "readinessProbed",
                        "readinessExitCode", "readinessOutput",
                        "readinessError", "readinessLog",
                        "readinessStartedAt", "readinessEndedAt"):
                    if key in details:
                        dispatch[key] = details.get(key)
            dispatch["endedAt"] = _now()
            self._schedule_dispatch_auto_release_locked(dispatch)
            count = int(dispatch.get("startFailures") or 0) + 1
            dispatch["startFailures"] = count
            task = self._task(dispatch["taskId"])
            if task:
                active_other = any(
                    d["taskId"] == task["id"] and
                    d["status"] in DISPATCH_ACTIVE and d["id"] != dispatch["id"]
                    for d in self.data["dispatches"])
                if not active_other:
                    task["status"] = "failed"
                    task["error"] = dispatch["error"]
                if count >= 3:
                    dispatch["circuitBroken"] = True
                    task["status"] = "failed"
                    task["circuitBroken"] = True
                    task["error"] = ("circuit broken after %d consecutive start failures: %s"
                                     % (count, dispatch["error"]))
                    self._message(task["runId"], task["id"], dispatch["id"],
                                  "failure", "Circuit broken",
                                  task["error"])
            self._message(dispatch["runId"], dispatch["taskId"], dispatch["id"],
                          "failure", "Dispatch failed to start", dispatch["error"])
            self._save()
            return self.public_dispatch(dispatch)

    def _dispatch_auto_release_seconds_locked(self, dispatch):
        raw = dispatch.get("autoReleaseSeconds")
        if raw in (None, ""):
            task = self._task(dispatch.get("taskId") or "") or {}
            raw = task.get("autoReleaseSeconds")
        if raw in (None, ""):
            run = self._run(dispatch.get("runId") or "") or {}
            raw = run.get("autoReleaseSeconds")
        try:
            return _validate_auto_release_seconds(
                raw, DEFAULT_AUTO_RELEASE_SECONDS)
        except OrchestrationError:
            return DEFAULT_AUTO_RELEASE_SECONDS

    def _schedule_dispatch_auto_release_locked(self, dispatch,
                                               now_epoch=None):
        if not dispatch.get("autoReleaseAt"):
            seconds = self._dispatch_auto_release_seconds_locked(dispatch)
            if seconds and int(seconds) > 0:
                when = time.time() if now_epoch is None else float(now_epoch)
                dispatch["autoReleaseAt"] = _utc_iso(when + int(seconds))
        status = _text(dispatch.get("status"), 40).lower()
        if dispatch.get("releasedAt") or dispatch.get("released"):
            dispatch["releaseState"] = "released"
            dispatch["releaseRetainReason"] = ""
        elif status == "superseded":
            dispatch["releaseState"] = "retained"
            dispatch["releaseRetainReason"] = "superseded"
        elif dispatch.get("keepOpen"):
            dispatch["releaseState"] = "retained"
            dispatch["releaseRetainReason"] = "keep_open"
        elif dispatch.get("autoReleaseAt"):
            dispatch["releaseState"] = "scheduled"
            dispatch["releaseRetainReason"] = ""
        else:
            dispatch["releaseState"] = "retained"
            dispatch["releaseRetainReason"] = "auto_release_disabled"

    def configure_dispatch_lifecycle(self, dispatch_id, body, actor=""):
        """Update keep-open/auto-release policy without touching worktrees."""
        body = body if isinstance(body, dict) else {}
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError(
                    "dispatch not found", "not_found", 404)
            if dispatch.get("releasedAt") or dispatch.get("released"):
                raise OrchestrationError(
                    "dispatch resource is already released",
                    "dispatch_released", 409)
            if "keepOpen" in body:
                dispatch["keepOpen"] = bool(body.get("keepOpen"))
            if "autoReleaseSeconds" in body:
                dispatch["autoReleaseSeconds"] = _validate_auto_release_seconds(
                    body.get("autoReleaseSeconds"))
                dispatch["autoReleaseAt"] = ""
                dispatch["autoReleaseSource"] = "dispatch:autoReleaseSeconds"
            if "autoReleaseAt" in body:
                dispatch["autoReleaseAt"] = _validate_auto_release_at(
                    body.get("autoReleaseAt"))
                dispatch["autoReleaseSource"] = "dispatch:autoReleaseAt"
            if "autoReleasePolicy" in body:
                dispatch["autoReleasePolicy"] = _validate_auto_release_policy(
                    body.get("autoReleasePolicy"),
                    DEFAULT_AUTO_RELEASE_POLICY)
                dispatch["autoReleasePolicySource"] = (
                    "dispatch:autoReleasePolicy")
            status = _text(dispatch.get("status"), 40).lower()
            if status in DISPATCH_TERMINAL:
                self._schedule_dispatch_auto_release_locked(dispatch)
            elif dispatch.get("keepOpen"):
                dispatch["releaseRetainReason"] = "keep_open"
            if actor:
                dispatch["updatedBy"] = _text(actor, 160)
            self._save()
            return self.public_dispatch(dispatch)

    def mark_dispatch_released(self, dispatch_id, mode="manual", reason="",
                               actor="", proof=None, worktree=None):
        """Persist a verified runtime release and its worktree disposition."""
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError(
                    "dispatch not found", "not_found", 404)
            already = bool(
                dispatch.get("releasedAt") or dispatch.get("released"))
            self._schedule_dispatch_auto_release_locked(dispatch)
            if already:
                return self.public_dispatch(dispatch), True
            status = _text(dispatch.get("status"), 40).lower()
            if status not in DISPATCH_TERMINAL:
                raise OrchestrationError(
                    "only a settled terminal dispatch can be released",
                    "worker_active", 409)
            worktree = worktree if isinstance(worktree, dict) else {}
            now = _now()
            dispatch["released"] = True
            dispatch["releasedAt"] = now
            dispatch["releasedBy"] = _text(actor, 160) or (
                "auto-release" if mode == "auto" else "coordinator")
            dispatch["releaseMode"] = (
                "auto" if mode == "auto" else "manual")
            dispatch["releaseReason"] = _text(reason, 200) or (
                "auto_release" if mode == "auto" else "release_requested")
            dispatch["releaseState"] = "released"
            dispatch["releaseRetainReason"] = ""
            dispatch["releaseProof"] = (
                dict(proof) if isinstance(proof, dict) else {})
            dispatch["worktreeCheckedAt"] = now
            dispatch["worktreeState"] = (
                _text(worktree.get("state"), 40) or
                ("released" if worktree.get("released") else "retained"))
            dispatch["worktreeReleasedAt"] = (
                now if worktree.get("released") else "")
            dispatch["worktreeRetainReason"] = (
                "" if worktree.get("released") else
                _text(worktree.get("reason"), 80))
            dispatch["worktreeRetainDetail"] = (
                "" if worktree.get("released") else
                _text(worktree.get("detail"), 500))
            if worktree.get("reason"):
                dispatch["releaseProof"]["worktreeReason"] = _text(
                    worktree.get("reason"), 80)
            dispatch["autoReleaseError"] = ""
            dispatch["autoReleaseRetryAt"] = ""
            self._save()
            return self.public_dispatch(dispatch), False

    def record_dispatch_worktree_attempt(self, dispatch_id, worktree):
        """Update worktree cleanup after an already-released terminal retry."""
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError(
                    "dispatch not found", "not_found", 404)
            worktree = worktree if isinstance(worktree, dict) else {}
            now = _now()
            dispatch["worktreeCheckedAt"] = now
            dispatch["worktreeState"] = (
                _text(worktree.get("state"), 40) or "retained")
            if worktree.get("released"):
                dispatch["worktreeReleasedAt"] = now
                dispatch["worktreeRetainReason"] = ""
                dispatch["worktreeRetainDetail"] = ""
            else:
                dispatch["worktreeReleasedAt"] = ""
                dispatch["worktreeRetainReason"] = _text(
                    worktree.get("reason"), 80)
                dispatch["worktreeRetainDetail"] = _text(
                    worktree.get("detail"), 500)
            proof = dict(dispatch.get("releaseProof") or {})
            if worktree.get("reason"):
                proof["worktreeReason"] = _text(
                    worktree.get("reason"), 80)
            else:
                proof.pop("worktreeReason", None)
            dispatch["releaseProof"] = proof
            self._save()
            return self.public_dispatch(dispatch)

    def mark_dispatch_release_failed(self, dispatch_id, error, code="",
                                     retry_after_epoch=None):
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                return None
            if dispatch.get("releasedAt") or dispatch.get("released"):
                return self.public_dispatch(dispatch)
            dispatch["releaseState"] = "release_failed"
            dispatch["autoReleaseError"] = _text(error, 1000)
            dispatch["autoReleaseAttemptedAt"] = _now()
            if retry_after_epoch:
                dispatch["autoReleaseRetryAt"] = _utc_iso(retry_after_epoch)
            proof = dict(dispatch.get("releaseProof") or {})
            proof["error"] = {
                "code": _text(code, 80) or "release_failed",
                "message": _text(error, 1000),
            }
            dispatch["releaseProof"] = proof
            self._save()
            return self.public_dispatch(dispatch)

    def abandon_dispatch(self, dispatch_id, reason="", actor=""):
        """Fence a worker without claiming that its process was stopped."""
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError(
                    "dispatch not found", "not_found", 404)
            already = bool(dispatch.get("abandoned"))
            if not already:
                dispatch["abandoned"] = True
                dispatch["abandonedAt"] = _now()
                dispatch["abandonedBy"] = (
                    _text(actor, 160) or "coordinator")
                dispatch["abandonReason"] = (
                    _text(reason, 300) or "abandon_requested")
            dispatch["fenced"] = True
            self._save()
            return self.public_dispatch(dispatch), already

    def due_auto_release_candidates(self, now_epoch=None):
        now = time.time() if now_epoch is None else float(now_epoch)
        with self.lock:
            due = []
            for dispatch in self.data["dispatches"]:
                status = _text(dispatch.get("status"), 40).lower()
                if status not in AUTO_RELEASE_STATUSES:
                    continue
                if (dispatch.get("releasedAt") or dispatch.get("released") or
                        dispatch.get("keepOpen") or
                        dispatch.get("abandoned")):
                    continue
                if not dispatch.get("autoReleaseAt"):
                    continue
                try:
                    due_at = _parse_utc_timestamp(
                        dispatch.get("autoReleaseAt"))
                    retry_at = _parse_utc_timestamp(
                        dispatch.get("autoReleaseRetryAt"))
                except ValueError:
                    continue
                if not due_at or due_at.timestamp() > now:
                    continue
                if retry_at and retry_at.timestamp() > now:
                    continue
                due.append(self.public_dispatch(dispatch, include_diff=False))
            return due

    def settle_dispatch(self, dispatch_id, status, code_run=None, stop_info=None):
        code_run = code_run or {}
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                return None
            if dispatch["status"] in DISPATCH_TERMINAL:
                return self.public_dispatch(dispatch)
            if dispatch.get("workerOutcome") == "failed" and status == "completed":
                status = "failed"
            dispatch["status"] = status
            dispatch["endedAt"] = _now()
            dispatch["codeRunId"] = str(code_run.get("id") or dispatch.get("codeRunId") or "")
            dispatch["runnerRunId"] = str(code_run.get("runnerRunId") or dispatch.get("runnerRunId") or "")
            dispatch["worktree"] = str(code_run.get("worktree") or dispatch.get("worktree") or "")
            dispatch["branch"] = str(code_run.get("branch") or dispatch.get("branch") or "")
            dispatch["diff"] = str(code_run.get("diff") or "")[:240000]
            dispatch["diffStat"] = str(code_run.get("diffStat") or "")[:4000]
            dispatch["tests"] = str(code_run.get("testOutput") or "")[:40000]
            dispatch["summary"] = str((code_run.get("claim") or {}).get("summary") or "")[:3000]
            dispatch["error"] = str(code_run.get("failReason") or
                                    code_run.get("reviewReason") or "")[:2000]
            if code_run.get("failedStage"):
                dispatch["failedStage"] = _text(
                    code_run.get("failedStage"), 80)
            if isinstance(code_run.get("errorDetails"), dict):
                dispatch["errorDetails"] = dict(code_run["errorDetails"])
            if isinstance(code_run.get("remoteFailure"), dict):
                dispatch["remoteFailure"] = dict(code_run["remoteFailure"])
            dispatch["outcome"] = status
            if status == "stopped":
                info = stop_info if isinstance(stop_info, dict) else {}
                proof = (dict(info.get("proof"))
                         if isinstance(info.get("proof"), dict) else {})
                dispatch["stopReason"] = _text(
                    info.get("reason") or dispatch.get("stopReason") or
                    "stop_requested", 80)
                dispatch["cascadeStopped"] = bool(
                    info.get("cascadeStopped") or
                    dispatch.get("cascadeStopped"))
                dispatch["stoppedByDispatchId"] = _text(
                    info.get("stoppedByDispatchId") or
                    dispatch.get("stoppedByDispatchId"), 80)
                dispatch["stopProof"] = proof
                dispatch["cascadeIncomplete"] = bool(
                    info.get("cascadeIncomplete"))
            self._schedule_dispatch_auto_release_locked(dispatch)
            task = self._task(dispatch["taskId"])
            run = self._run(dispatch["runId"])
            if task:
                if status == "completed":
                    task["status"] = "review"
                elif status in ("failed", "stopped"):
                    others = [d for d in self.data["dispatches"]
                              if d["taskId"] == task["id"] and
                              d["status"] in DISPATCH_ACTIVE and d["id"] != dispatch_id]
                    if not others:
                        task["status"] = "failed" if status == "failed" else "ready"
                task["updatedAt"] = _now()
            if run:
                run["updatedAt"] = _now()
                if (run.get("mode") != "coordinator"
                        and self.all_tasks_done(run["id"])):
                    run["status"] = "done"
                    run["auto"] = False
            self._message(dispatch["runId"], dispatch["taskId"], dispatch_id,
                          "completion" if status == "completed" else "failure",
                          "Dispatch " + status,
                          dispatch["summary"] or dispatch["error"] or status)
            self._save()
            return self.public_dispatch(dispatch)

    def accept_task(self, task_id, dispatch_id="", body=None):
        body = body or {}
        with self.lock:
            task = self._task(task_id)
            if not task:
                raise OrchestrationError("task not found", "not_found", 404)
            if task.get("gateOpen"):
                raise OrchestrationError("task has an open gate", "gate_open", 409)
            candidates = [d for d in self.data["dispatches"]
                          if d["taskId"] == task_id and d["status"] == "completed"]
            if not candidates:
                raise OrchestrationError("task has no completed dispatch",
                                         "no_completed_dispatch", 409)
            chosen = None
            if dispatch_id:
                chosen = next((d for d in candidates if d["id"] == dispatch_id), None)
            if not chosen:
                chosen = candidates[-1]
            for item in self.data["dispatches"]:
                if item["taskId"] == task_id and item["id"] != chosen["id"]:
                    item["status"] = "superseded"
                    item["releaseState"] = "retained"
                    item["releaseRetainReason"] = "superseded"
            task["winnerDispatchId"] = chosen["id"]
            task["status"] = "done"
            task["updatedAt"] = _now()
            run = self._run(task["runId"])
            # A coordinator owns the run lifecycle: it may add follow-up
            # tasks after accepting the current one, and only its explicit
            # finish ends the run.
            if (run and run.get("mode") != "coordinator"
                    and self.all_tasks_done(run["id"])):
                run["status"] = "done"
                run["auto"] = False
            self._message(task["runId"], task_id, chosen["id"], "system",
                          "Task accepted", _text(body.get("note"), 1000) or task["title"])
            self._save()
            return self.public_task(task)

    def choose_winner(self, task_id, dispatch_id):
        return self.accept_task(task_id, dispatch_id, {})

    def retry_dispatch(self, dispatch_id, body=None):
        body = dict(body or {})
        with self.lock:
            old = self._dispatch(dispatch_id)
            if not old:
                raise OrchestrationError("dispatch not found", "not_found", 404)
            task = self._task(old["taskId"])
            if not task:
                raise OrchestrationError("task not found", "not_found", 404)
            if task["status"] in ("done", "dispatched", "racing"):
                raise OrchestrationError("task is not ready for retry",
                                         "task_not_ready", 409)
            if old.get("circuitBroken") or task.get("circuitBroken"):
                raise OrchestrationError(
                    "retry chain is circuit broken; reopen the task explicitly",
                    "circuit_broken", 409)
            run_for_permission = self._run(old.get("runId") or "") or {}
            old_permission_mode = _effective_permission_mode(old)
            requested_permission_mode = (
                _validate_permission_mode(body.get("permissionMode"))
                if "permissionMode" in body
                else old_permission_mode)
            if (PERMISSION_MODE_RANK[requested_permission_mode] >
                    PERMISSION_MODE_RANK[old_permission_mode]):
                raise OrchestrationError(
                    "permissionMode cannot exceed the source dispatch permission mode",
                    "permission_escalation", 409)
            if (PERMISSION_MODE_RANK[requested_permission_mode] >
                    PERMISSION_MODE_RANK[
                        _effective_permission_mode(run_for_permission)]):
                raise OrchestrationError(
                    "permissionMode cannot exceed the run permission mode",
                    "permission_escalation", 409)
            if old.get("status") == "completed":
                # Rejecting a finished worker and retrying must not leave it
                # as an accept candidate for the task.
                old["status"] = "superseded"
            task["status"] = "pending"
            self._save()
        reuse_flag = bool(old.get("reuseWorktree"))
        retry_worktree = old.get("requestedWorktree") or (
            old.get("worktree") if reuse_flag or old.get("worktreeMode") == "reuse"
            else "")
        run = self._run(old.get("runId") or "") or {}
        old_provider = _text(old.get("providerId") or "", 80)
        requested_provider = _provider_from_body(body)
        provider_changed = bool(
            requested_provider and requested_provider != old_provider)
        provider_id = (
            requested_provider or old_provider or
            _text(run.get("providerId") or "", 80) or "nvidia")
        if "model" in body and body.get("model") is not None:
            model = _validate_model(body.get("model"))
        else:
            model = "" if provider_changed else _text(old.get("model"), 200)
        if "effort" in body and body.get("effort") is not None:
            effort = _validate_effort(body.get("effort"))
        else:
            effort = "" if provider_changed else _text(old.get("effort"), 20)
        instruction_keys = ("newInstruction", "instruction", "feedback", "text")
        new_instruction = ""
        for key in instruction_keys:
            if key in body:
                new_instruction = _verbatim(body.get(key))
                break
        handoff_budget = _validate_handoff_budget(
            body.get("handoffTokenBudget")
            if body.get("handoffTokenBudget") is not None
            else old.get("handoffTokenBudget")
            if old.get("handoffTokenBudget") is not None
            else run.get("handoffTokenBudget"),
            DEFAULT_HANDOFF_TOKEN_BUDGET)
        placement = _placement_from_body(
            body,
            environment=old.get("environment") or "local",
            host_id=old.get("hostId") or "local",
            transport=old.get("transport") or "")
        payload = {
            "agentName": old.get("agentName"), "agentCmd": old.get("agentCmd"),
            "executor": old.get("executor"), "providerId": provider_id,
            "permissionMode": requested_permission_mode,
            "model": model,
            "effort": effort,
            "baseBranch": old.get("baseBranch") or "",
            "setupCommand": old.get("setupCommand") or "",
            "setupMode": old.get("setupMode") or "run",
            "setupKey": old.get("setupKey") or "",
            "allowEmptyDiff": bool(old.get("allowEmptyDiff")),
            "readinessCommand": old.get("readinessCommand") or "",
            "readinessTimeout": old.get("readinessTimeout") or
                                 DEFAULT_READINESS_TIMEOUT,
            "projectMode": old.get("projectMode") or "git",
            "projectWorktree": (
                old.get("worktree") if old.get("projectMode") == "folder"
                else ""),
            "environment": placement["environment"],
            "hostId": placement["hostId"],
            "transport": placement["transport"],
            "hostSetupApplied": bool(old.get("hostSetupApplied")),
            "worktreeMode": old.get("worktreeMode") or "new-top-level",
            "parentDispatchId": old.get("parentDispatchId") or "",
            "parentWorktree": old.get("parentWorktree") or "",
            "worktree": retry_worktree or "",
            "branch": old.get("reuseBranch") or "",
            "reuseWorktree": reuse_flag,
            "reuseFromDispatchId": old.get("reuseFromDispatchId") or "",
            "reuseFromCodeRunId": old.get("reuseFromCodeRunId") or "",
            "testCommand": old.get("testCommand"), "base": old.get("base"),
            "expectedPaths": old.get("expectedPaths") or [],
            "allowedTools": old.get("allowedTools") or [],
            "timeout": old.get("timeout"),
            "attempt": int(old.get("attempt") or 1) + 1,
            "retryOf": old.get("id") or "",
            "startFailures": int(old.get("startFailures") or 0),
            "providerSwitched": provider_changed,
            "previousProviderId": old_provider,
            "previousModel": _text(old.get("model"), 200),
            "previousEffort": _text(old.get("effort"), 20),
            "modelSwitched": bool(
                model != _text(old.get("model"), 200) or
                effort != _text(old.get("effort"), 20)),
            "requestedProviderId": provider_id,
            "requestedModel": model,
            "requestedEffort": effort,
            "handoffId": _text(body.get("handoffId"), 80),
            "handoffReason": _text(
                body.get("handoffReason") or "retry", 40),
            "handoffTokenBudget": handoff_budget,
            "newInstruction": new_instruction,
            "keepOpen": bool(body.get("keepOpen", old.get("keepOpen"))),
            "autoReleaseSeconds": old.get("autoReleaseSeconds"),
            "autoReleaseAt": "",
            "autoReleasePolicy": old.get("autoReleasePolicy") or "",
            "source": _source_from_body(body) or old.get("source") or "retry",
        }
        for key in (
                "agentName", "agentCmd", "executor", "baseBranch", "setupCommand",
                "setupMode", "setupKey", "allowEmptyDiff", "readinessCommand",
                "readinessTimeout",
                "projectMode", "projectWorktree", "worktreeMode",
                "environment", "hostId", "transport", "hostSetupApplied",
                "parentDispatchId", "parentWorktree", "worktree", "branch",
                "reuseWorktree", "reuseFromDispatchId", "reuseFromCodeRunId",
                "testCommand", "base", "expectedPaths", "allowedTools",
                "timeout", "contextSummary", "source", "from",
                "autoReleaseSeconds", "autoReleaseAt", "autoReleasePolicy",
                "keepOpen"):
            if key in body and body.get(key) is not None:
                payload[key] = body.get(key)
        if "providerSwitched" not in body:
            payload["providerSwitched"] = provider_changed
        else:
            payload["providerSwitched"] = bool(body.get("providerSwitched"))
        return self.create_dispatch(task["id"], payload)

    def record_tool(self, dispatch_id, tool, args=None, result="", ok=True):
        tool = _text(tool, 80)
        if not tool:
            raise OrchestrationError("tool name is required", "tool_required")
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError("dispatch not found", "not_found", 404)
            allowed = list(dispatch.get("allowedTools") or [])
            entry = {
                "id": _mid("tool"), "tool": tool, "args": args or {},
                "result": _text(result, 2000), "ok": bool(ok),
                "allowed": not allowed or tool in allowed,
                "at": _now(),
            }
            dispatch.setdefault("toolCalls", []).append(entry)
            if len(dispatch["toolCalls"]) > 100:
                dispatch["toolCalls"] = dispatch["toolCalls"][-100:]
            self._message(dispatch["runId"], dispatch["taskId"], dispatch_id,
                          "tool", "Tool " + ("allowed" if entry["allowed"] else "BLOCKED"),
                          tool)
            self._save()
            if not entry["allowed"]:
                raise OrchestrationError("tool is not allowed: " + tool,
                                         "tool_not_allowed", 403)
            return entry

    def report_worker(self, dispatch_id, outcome, summary=""):
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError("dispatch not found", "not_found", 404)
            if dispatch["status"] in DISPATCH_TERMINAL:
                raise OrchestrationError("dispatch is already settled",
                                         "dispatch_settled", 409)
            if outcome not in ("succeeded", "failed"):
                raise OrchestrationError("outcome must be succeeded or failed",
                                         "bad_outcome")
            dispatch["workerOutcome"] = outcome
            dispatch["workerSummary"] = _text(summary, 4000)
            self._message(dispatch["runId"], dispatch["taskId"], dispatch_id,
                          "worker_done", "Worker reported " + outcome,
                          dispatch["workerSummary"] or outcome)
            if outcome == "failed":
                dispatch["status"] = "failed"
                dispatch["error"] = dispatch["workerSummary"] or "worker failed"
                dispatch["endedAt"] = dispatch.get("endedAt") or _now()
                self._schedule_dispatch_auto_release_locked(dispatch)
                task = self._task(dispatch["taskId"])
                if task:
                    task["status"] = "failed"
            self._save()
            return self.public_dispatch(dispatch)

    def worker_ask(self, dispatch_id, question, options=None):
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError("dispatch not found", "not_found", 404)
            task = self._task(dispatch["taskId"])
            if not task:
                raise OrchestrationError("task not found", "not_found", 404)
            gate = self.create_gate(task["id"], {
                "question": question, "options": options or [],
                "dispatchId": dispatch_id,
            })
            self._message(dispatch["runId"], task["id"], dispatch_id,
                          "question", "Worker question", question)
            self._save()
            return gate

    def worker_approval(self, dispatch_id, body=None):
        body = body if isinstance(body, dict) else {}
        with self.lock:
            dispatch = self._dispatch(dispatch_id)
            if not dispatch:
                raise OrchestrationError("dispatch not found", "not_found", 404)
            task = self._task(dispatch["taskId"])
            if not task:
                raise OrchestrationError("task not found", "not_found", 404)
            requested_kind = body.get("kind")
            if requested_kind is None:
                requested_kind = "action"
            if not isinstance(requested_kind, str) or requested_kind not in (
                    "action", "push"):
                raise OrchestrationError(
                    "approval kind must be action or push",
                    "bad_approval_kind", 400)
            gate_kind = "push" if requested_kind == "push" else "approval"
            action = _text(body.get("action"), 600)
            detail = _text(body.get("detail"), 1500)
            question = _text(body.get("question"), 2000)
            if not question:
                if not action:
                    raise OrchestrationError(
                        "action or question is required",
                        "approval_action_required", 400)
                worker_name = dispatch.get("agentName") or "worker"
                label = "push approval" if gate_kind == "push" else "approval"
                question = worker_name + " requests " + label + ": " + action
                if detail:
                    question += "\n" + detail
                question = _text(question, 2000)
            options = _list(body.get("options")) or ["批准", "拒绝"]
            gate = self.create_gate(task["id"], {
                "question": question,
                "options": options,
                "dispatchId": dispatch_id,
                "kind": gate_kind,
            })
            subject_prefix = ("Push approval request" if gate_kind == "push"
                              else "Worker approval request")
            subject = subject_prefix + " · " + (
                dispatch.get("agentName") or "worker")
            lines = []
            if action:
                lines.append("Action: " + action)
            if detail:
                lines.append("Detail: " + detail)
            if not lines:
                lines.append(question)
            self._message(dispatch["runId"], task["id"], dispatch_id,
                          "approval", subject, "\n".join(lines))
            self._save()
            return gate

    def spawn_child(self, parent_dispatch_id, body):
        with self.lock:
            parent = self._dispatch(parent_dispatch_id)
            if not parent:
                raise OrchestrationError("parent dispatch not found",
                                         "parent_not_found", 404)
            if int(parent.get("depth") or 0) >= 2:
                raise OrchestrationError("nested worker depth limit is 2",
                                         "depth_limit", 409)
            run = self._run(parent["runId"])
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            title = _text(body.get("title"), 300)
            if not title:
                raise OrchestrationError("child task title is required",
                                         "title_required")
            permission_mode = _resolve_dispatch_permission_mode(run, parent, body)
            task = {
                "id": _mid("otask"), "runId": run["id"], "title": title,
                "spec": _text(body.get("spec"), 8000) or title, "deps": [],
                "status": "pending", "result": "", "note": "",
                "dispatchIds": [], "winnerDispatchId": "",
                "parentTaskId": _text(parent.get("taskId"), 80),
                "parentDispatchId": parent_dispatch_id,
                "depth": int(parent.get("depth") or 0) + 1,
                "gateOpen": False,
                "source": _source_from_body(body) or "worker",
                "from": _source_from_body(body) or "worker",
                "removed": False, "removedAt": "", "removedBy": "",
                "order": len([t for t in self.data["tasks"]
                              if t["runId"] == run["id"]]),
                "createdAt": _now(), "updatedAt": _now(),
            }
            self.data["tasks"].append(task)
            self._message(run["id"], task["id"], parent_dispatch_id,
                          "system", "Nested task", title)
            try:
                dispatch = self.create_dispatch(task["id"], {
                    "parentDispatchId": parent_dispatch_id,
                    "parentWorktree": parent.get("worktree") or "",
                    "agentName": body.get("agentName") or parent.get("agentName"),
                    "agentCmd": body.get("agentCmd") or parent.get("agentCmd"),
                    "executor": parent.get("executor"),
                    "providerId": body.get("providerId") or parent.get("providerId"),
                    "model": body.get("model") if body.get("model") is not None
                             else parent.get("model"),
                    "effort": body.get("effort") if body.get("effort") is not None
                              else parent.get("effort"),
                    "setupCommand": (
                        body.get("setupCommand")
                        if body.get("setupCommand") is not None
                        else parent.get("setupCommand")),
                    "setupMode": body.get("setupMode") or parent.get("setupMode"),
                    "expectedPaths": body.get("expectedPaths") or parent.get("expectedPaths"),
                    "permissionMode": permission_mode,
                    "timeout": body.get("timeout") or parent.get("timeout"),
                    "testCommand": body.get("testCommand") or parent.get("testCommand"),
                    "source": _source_from_body(body) or "worker",
                })
            except Exception:
                self.data["tasks"] = [
                    row for row in self.data["tasks"]
                    if row.get("id") != task["id"]]
                self.data["messages"] = [
                    row for row in self.data.get("messages") or []
                    if not (row.get("runId") == run["id"] and
                            row.get("taskId") == task["id"])]
                self._save()
                raise
        return task, dispatch

    def descendants(self, dispatch_id):
        with self.lock:
            out, stack = [], [dispatch_id]
            seen = {dispatch_id}
            while stack:
                current = stack.pop()
                children = [d for d in self.data["dispatches"]
                            if d.get("parentDispatchId") == current]
                for child in children:
                    child_id = child.get("id") or ""
                    if not child_id or child_id in seen:
                        continue
                    seen.add(child_id)
                    out.append(child)
                    stack.append(child_id)
            return out

    # --------------------------------------------------------------- gates
    def create_gate(self, task_id, body):
        body = body if isinstance(body, dict) else {}
        kind = body.get("kind")
        if kind is None:
            kind = DEFAULT_GATE_KIND
        if not isinstance(kind, str) or kind not in GATE_KINDS:
            raise OrchestrationError(
                "gate kind must be one of: " + ", ".join(GATE_KINDS),
                "bad_gate_kind", 400)
        question = _text(body.get("question"), 2000)
        if not question:
            raise OrchestrationError("gate question is required", "question_required")
        with self.lock:
            task = self._task(task_id)
            if not task:
                raise OrchestrationError("task not found", "not_found", 404)
            dispatch_id = _text(body.get("dispatchId"), 80)
            dispatch = self._dispatch(dispatch_id) if dispatch_id else None
            if dispatch:
                agent_name = _text(dispatch.get("agentName"), 80)
                parent_dispatch_id = _text(dispatch.get("parentDispatchId"), 80)
                depth = _gate_depth(dispatch.get("depth"))
            else:
                agent_name = _text(body.get("agentName"), 80)
                parent_dispatch_id = _text(body.get("parentDispatchId"), 80)
                depth = _gate_depth(body.get("depth"))
            gate = {
                "id": _mid("gate"), "runId": task["runId"], "taskId": task_id,
                "dispatchId": dispatch_id, "kind": kind,
                "agentName": agent_name,
                "parentDispatchId": parent_dispatch_id,
                "depth": depth,
                "question": question, "options": _list(body.get("options")),
                "resolution": "", "status": "open", "createdAt": _now(),
                "resolvedAt": "", "resolvedBy": "",
            }
            self.data["gates"].append(gate)
            task["gateOpen"] = True
            self._message(task["runId"], task_id, "", "question",
                          "Gate opened", question)
            self._save()
            return gate

    def _public_gate(self, gate):
        if not gate:
            return None
        out = dict(gate)
        kind = out.get("kind")
        out["kind"] = (
            kind if isinstance(kind, str) and kind in GATE_KINDS
            else DEFAULT_GATE_KIND)
        out["agentName"] = _text(out.get("agentName"), 80)
        out["parentDispatchId"] = _text(out.get("parentDispatchId"), 80)
        out["depth"] = _gate_depth(out.get("depth"))
        return out

    def get_gate(self, gate_id):
        with self.lock:
            gate = next((g for g in self.data["gates"]
                         if g["id"] == gate_id), None)
            return self._public_gate(gate)

    def list_gates(self, run_id):
        with self.lock:
            return [self._public_gate(g) for g in self.data["gates"]
                    if g["runId"] == run_id]

    def resolve_gate(self, gate_id, resolution, resolved_by="coordinator"):
        answer = _text(resolution, 4000)
        if not answer:
            raise OrchestrationError("a gate answer is required", "answer_required")
        with self.lock:
            gate = next((g for g in self.data["gates"] if g["id"] == gate_id), None)
            if not gate:
                raise OrchestrationError("gate not found", "not_found", 404)
            if gate["status"] != "open":
                raise OrchestrationError("gate is already resolved", "gate_closed", 409)
            gate["resolution"] = answer
            gate["status"] = "resolved"
            gate["resolvedAt"] = _now()
            gate["resolvedBy"] = _text(resolved_by, 80) or "coordinator"
            task = self._task(gate["taskId"])
            if task:
                task["gateOpen"] = any(g["taskId"] == task["id"] and
                                       g["status"] == "open"
                                       for g in self.data["gates"])
            self._message(gate["runId"], gate["taskId"], gate.get("dispatchId") or "",
                          "answer", "Gate resolved", answer)
            self._save()
            return self._public_gate(gate)

    def cancel_task(self, task_id, reason=""):
        with self.lock:
            task = self._task(task_id)
            if not task:
                raise OrchestrationError("task not found", "not_found", 404)
            if task["status"] == "done":
                raise OrchestrationError("accepted task cannot be cancelled",
                                         "task_done", 409)
            active = [d for d in self.data["dispatches"]
                      if d["taskId"] == task_id and
                      d["status"] in DISPATCH_ACTIVE]
            if active:
                raise OrchestrationError("stop active dispatches before cancelling",
                                         "active_dispatch", 409)
            task["status"] = "failed"
            task["cancelled"] = True
            task["error"] = _text(reason, 1000) or "cancelled by coordinator"
            task["updatedAt"] = _now()
            self._message(task["runId"], task_id, "", "system",
                          "Task cancelled", task["error"])
            self._save()
            return self.public_task(task)

    # -------------------------------------------------------------- messages
    @staticmethod
    def _thread_identity(row):
        row = row or {}
        return _text(
            row.get("threadId") or row.get("thread_id") or row.get("id"), 80)

    def _find_message_in_run_locked(self, run, message_id):
        wanted = _text(message_id, 80)
        if not wanted:
            return None, ""
        for row in self._message_queue_rows(run):
            if row.get("id") == wanted:
                return row, "queue"
        for row in self.data.get("messages", []):
            if row.get("runId") == run.get("id") and row.get("id") == wanted:
                return row, "message"
        return None, ""

    def _resolve_thread_locked(self, run, body):
        body = body if isinstance(body, dict) else {}
        parent_id = _text(
            body.get("parentMessageId") or body.get("parentMessage") or
            body.get("replyTo"), 80)
        parent = None
        parent_thread = ""
        if parent_id:
            parent, _ = self._find_message_in_run_locked(run, parent_id)
            if not parent:
                raise OrchestrationError(
                    "parent message not found in this run",
                    "parent_not_found", 404)
            parent_thread = self._thread_identity(parent)
        provided_thread = _text(
            body.get("threadId") or body.get("thread"), 80)
        if provided_thread and parent_thread and provided_thread != parent_thread:
            raise OrchestrationError(
                "threadId does not match the parent message thread",
                "thread_mismatch", 409,
                {"threadId": provided_thread,
                 "parentThreadId": parent_thread})
        return provided_thread or parent_thread, parent_id

    def _dispatch_is_live_locked(self, dispatch):
        if not dispatch or dispatch.get("removed"):
            return False
        if dispatch.get("fenced") or dispatch.get("abandoned"):
            return False
        if dispatch.get("released") or dispatch.get("releasedAt"):
            return False
        status = _text(dispatch.get("status"), 40).lower()
        if not status or status in DISPATCH_TERMINAL:
            return False
        if status in ("released", "archived", "cancelled", "canceled"):
            return False
        return True

    def _dispatch_is_idle_locked(self, run, dispatch):
        if not self._dispatch_is_live_locked(dispatch):
            return False
        status = _text(dispatch.get("status"), 40).lower()
        if status in DISPATCH_IDLE or bool(dispatch.get("idle")):
            return True
        if dispatch.get("waitingOnHuman") or dispatch.get("waitingForInput"):
            return True
        worker_state = _text(
            dispatch.get("workerState") or dispatch.get("activity"), 40).lower()
        if worker_state in ("idle", "waiting", "waiting_input",
                            "waiting_approval"):
            return True
        remote_status = _text(dispatch.get("remoteStatus"), 40).lower()
        if remote_status in ("queued", "idle", "waiting", "waiting_input",
                             "waiting_approval"):
            return True
        task = self._task(dispatch.get("taskId") or "")
        if task and task.get("gateOpen"):
            return True
        for gate in self.data.get("gates", []):
            if gate.get("runId") != run.get("id") or gate.get("status") != "open":
                continue
            if gate.get("taskId") != dispatch.get("taskId"):
                continue
            gate_dispatch = _text(gate.get("dispatchId"), 80)
            if not gate_dispatch or gate_dispatch == dispatch.get("id"):
                return True
        return False

    @staticmethod
    def _branch_key(value):
        branch = _text(value, 200)
        if branch.startswith("refs/heads/"):
            return branch[len("refs/heads/"):]
        return branch

    def _dispatch_matches_worktree(self, dispatch, selector):
        wanted_branch = self._branch_key(selector)
        for key in ("branch", "reuseBranch"):
            branch = self._branch_key(dispatch.get(key))
            if branch and branch == wanted_branch:
                return True
        wanted_path = _path_key(selector)
        if not wanted_path:
            return False
        for key in ("worktree", "requestedWorktree"):
            path = _path_key(dispatch.get(key))
            if path and path == wanted_path:
                return True
        return False

    def _resolve_route_locked(self, run, route):
        candidates = [
            row for row in self.data.get("dispatches", [])
            if row.get("runId") == run.get("id") and not row.get("removed")]
        kind = route.get("kind")
        value = _text(route.get("value"), 500)
        matched = []
        excluded = []
        for dispatch in candidates:
            live = self._dispatch_is_live_locked(dispatch)
            if kind == "all":
                ok = live
            elif kind == "idle":
                ok = self._dispatch_is_idle_locked(run, dispatch)
            elif kind == "agent":
                ok = bool(
                    live and
                    _text(dispatch.get("agentName"), 80).casefold() ==
                    value.casefold())
            elif kind == "worktree":
                ok = bool(
                    live and self._dispatch_matches_worktree(dispatch, value))
            else:
                ok = False
            if ok:
                matched.append(dispatch)
            elif kind == "all" and live is False:
                excluded.append(dispatch)
        return {
            "kind": kind,
            "selector": route.get("selector") or "",
            "value": value,
            "matched": len(matched),
            "targetIds": [row.get("id") or "" for row in matched],
            "targetAgentNames": [
                _text(row.get("agentName"), 80) for row in matched],
            "targetBranches": [
                _text(row.get("branch"), 200) for row in matched],
            "excludedTargetIds": [row.get("id") or "" for row in excluded],
        }, matched

    def resolve_message_route(self, run_id, route_or_body, require_match=False):
        try:
            if isinstance(route_or_body, dict) and any(
                    key in route_or_body for key in (
                        "kind", "type", "agent", "agentName", "worktree",
                        "branch", "path")):
                route = parse_message_route({"route": route_or_body})
            elif isinstance(route_or_body, str):
                route = parse_message_route({"route": route_or_body})
            else:
                route = parse_message_route(route_or_body)
        except OrchestrationError:
            raise
        if not route:
            raise OrchestrationError(
                "a routing selector is required", "bad_route", 400)
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            info, targets = self._resolve_route_locked(run, route)
            if require_match and not targets:
                raise OrchestrationError(
                    "no live worker matches " + info["selector"],
                    "route_no_match", 404, {"route": info})
            info["targets"] = [
                self.public_dispatch(row) for row in targets]
            return info

    def add_message(self, run_id, body):
        body = body if isinstance(body, dict) else {}
        source = _source_from_body(body)
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            priority = _validate_message_priority(body.get("priority"))
            thread_id, parent_id = self._resolve_thread_locked(run, body)
            msg = self._message(run_id, _text(body.get("taskId"), 80),
                                _text(body.get("dispatchId"), 80),
                                _text(body.get("type"), 40) or "note",
                                _text(body.get("subject"), 300),
                                _text(body.get("body"), MAX_TEXT),
                                source=source or "system",
                                priority=priority, thread_id=thread_id,
                                parent_message_id=parent_id)
            self._save()
            return self.public_message(msg)

    def list_messages(self, run_id, since="", thread_id="", unread=None,
                      include_removed=False):
        wanted_unread = _optional_bool_filter(unread)
        wanted_thread = _text(thread_id, 80)
        with self.lock:
            if not self._run(run_id, include_removed=include_removed):
                raise OrchestrationError("run not found", "not_found", 404)
            rows = [m for m in self.data["messages"] if m["runId"] == run_id]
        if since:
            rows = [m for m in rows if m["createdAt"] > since or m["id"] == since]
        if wanted_thread:
            rows = [
                m for m in rows
                if self._thread_identity(m) == wanted_thread]
        if wanted_unread is not None:
            rows = [m for m in rows if bool(m.get("read")) != wanted_unread]
        return [self.public_message(row) for row in rows[-200:]]

    # --------------------------------------------------------- message queue
    def _message_queue_rows(self, run):
        rows = run.get("messageQueue")
        if not isinstance(rows, list):
            rows = []
            run["messageQueue"] = rows
        return rows

    def _public_queue_message(self, row):
        out = dict(row or {})
        source = _text(
            out.get("source") or out.get("from") or out.get("createdBy"), 160)
        out["source"] = source
        out["from"] = source
        out["id"] = _text(out.get("id"), 80)
        priority = _text(out.get("priority"), 20).lower()
        out["priority"] = (
            priority if priority in MESSAGE_PRIORITY_RANK else
            DEFAULT_MESSAGE_PRIORITY)
        out["priorityRank"] = _message_priority_rank(out["priority"])
        out["threadId"] = self._thread_identity(out)
        out["parentMessageId"] = _text(out.get("parentMessageId"), 80)
        out["read"] = bool(out.get("read"))
        out["unread"] = not out["read"]
        out["readAt"] = _text(out.get("readAt"), 80)
        out["readBy"] = _text(out.get("readBy"), 160)
        out["target"] = _text(out.get("target"), 80) or "coordinator"
        out["targetType"] = (
            "coordinator" if out["target"] == "coordinator" else
            (_text(out.get("targetType"), 20) or "worker"))
        out["targetLabel"] = _text(out.get("targetLabel"), 120) or (
            "coordinator" if out["target"] == "coordinator" else out["target"])
        out["text"] = _verbatim(out.get("text"))
        mode = _text(out.get("mode"), 20)
        out["mode"] = mode if mode in MESSAGE_MODES else "queue"
        status = _text(out.get("status"), 20)
        out["status"] = status if status in MESSAGE_STATUSES else "queued"
        out["createdBy"] = _text(out.get("createdBy"), 80) or "user"
        permission_mode = _text(out.get("permissionMode"), 20)
        out["permissionMode"] = (
            permission_mode if permission_mode in PERMISSION_MODE_RANK else "")
        for key in (
                "createdAt", "updatedAt", "editedAt", "deliveredAt",
                "deliveryStartedAt", "cancelledAt", "failedAt", "sentNowAt",
                "requestId", "deliveryAction", "deliveredToDispatchId",
                "deliveryDispatchId", "deliveryTaskId", "deliveryBoundary",
                "deferredReason", "blockedReason", "originalTarget",
                "forwardedFromTarget", "forwardedAt", "recoveredAt",
                "interruptProof", "deliveryNote", "previousMode",
                "broadcastId", "routeKind", "routeSelector"):
            value = out.get(key)
            out[key] = value if isinstance(value, (dict, list)) or key == "interruptProof" else _text(value, 300)
        out["error"] = _text(out.get("error") or out.get("deliveryError"), 1000)
        out["deliveryError"] = out["error"]
        out["order"] = int(out.get("order") or 0)
        out["keepOpen"] = bool(out.get("keepOpen"))
        if out.get("goalContinuation"):
            out["goalContinuation"] = True
            try:
                out["goalIteration"] = max(
                    1, int(out.get("goalIteration") or 1))
            except (TypeError, ValueError):
                out["goalIteration"] = 1
            try:
                out["goalRevision"] = max(
                    0, int(out.get("goalRevision") or 0))
            except (TypeError, ValueError):
                out["goalRevision"] = 0
        out.pop("token", None)
        return out

    def _find_queue_message(self, run, message_id):
        return next((row for row in self._message_queue_rows(run)
                     if row.get("id") == message_id), None)

    def _queue_target(self, run, body):
        dispatch_hint = _text(
            body.get("dispatchId") or body.get("dispatch"), 80)
        raw = body.get("target") if "target" in body else body.get("to")
        if raw is None or not str(raw).strip():
            raw = dispatch_hint
        if isinstance(raw, bool) or not isinstance(raw, (str, int)):
            raise OrchestrationError("target is required",
                                     "bad_target", 400)
        target = str(raw).strip()
        for prefix in ("dispatch:", "worker:"):
            if target.startswith(prefix):
                target = target[len(prefix):].strip()
                break
        if target in ("worker", "dispatch"):
            target = dispatch_hint
        if not target:
            raise OrchestrationError(
                "target must be coordinator or a dispatch id",
                "bad_target", 400)
        if target == "coordinator":
            return target, "coordinator", None
        dispatch = self._dispatch(target)
        if not dispatch or dispatch.get("runId") != run["id"]:
            raise OrchestrationError("target dispatch not found",
                                     "target_not_found", 404)
        return target, "worker", dispatch

    def dispatch_is_live(self, dispatch_id):
        with self.lock:
            return self._dispatch_is_live_locked(self._dispatch(dispatch_id))

    @staticmethod
    def _queue_mode(body):
        if "mode" in body or "deliveryMode" in body:
            raw = body.get("mode") if "mode" in body else body.get("deliveryMode")
            if not isinstance(raw, str) or raw.strip().lower() not in MESSAGE_MODES:
                raise OrchestrationError(
                    "mode must be one of: " + ", ".join(MESSAGE_MODES),
                    "bad_mode", 400)
            return raw.strip().lower()
        if body.get("interrupt"):
            return "interrupt"
        return "immediate"

    @staticmethod
    def _queue_state_error(message, action="modify"):
        action_labels = {
            "edit": "edited",
            "cancel": "cancelled",
            "send": "sent now",
            "deliver": "delivered",
            "modify": "modified",
        }
        label = action_labels.get(action, action + "d")
        status = message.get("status")
        if status == "delivered":
            raise OrchestrationError(
                "delivered message cannot be " + label,
                "message_already_delivered", 409)
        if status == "delivering":
            raise OrchestrationError(
                "message is being delivered and cannot be " + label,
                "message_delivering", 409)
        if status == "cancelled":
            raise OrchestrationError(
                "cancelled message cannot be " + label,
                "message_cancelled", 409)
        if status == "failed":
            raise OrchestrationError(
                "failed message cannot be " + label,
                "message_failed", 409)

    def _new_queue_message_locked(self, run, body, target, target_type,
                                  dispatch, seq, mode, priority, thread_id,
                                  parent_id, request_id, broadcast_id="",
                                  route_info=None):
        text = _verbatim(
            body.get("text") if "text" in body else body.get("body"))
        now = _now()
        active = self._dispatch_is_live_locked(dispatch)
        if target_type == "coordinator":
            boundary = (
                "coordinator_turn_interrupt" if mode == "interrupt"
                else "coordinator_turn")
            deferred = (
                "等待协调者当前轮结束后处理"
                if mode == "queue" and
                run.get("coordinatorStatus") in ("working", "waking")
                else "")
        elif mode == "interrupt":
            boundary = ("worker_stop_proof" if active else "worker_idle")
            deferred = ""
        elif active:
            boundary = "worker_turn_end"
            deferred = (
                "当前 runner 不支持无打断注入，将在当前轮次结束后的续作边界立即投递"
                if mode == "immediate" else "等待 Worker 当前轮次自然结束")
        else:
            boundary = "worker_idle"
            deferred = ""
        if not thread_id:
            thread_id = _mid("thr")
        return {
            "id": _mid("qmsg"),
            "runId": run["id"],
            "target": target,
            "targetType": target_type,
            "targetLabel": (
                "coordinator" if target_type == "coordinator" else
                _text((dispatch or {}).get("agentName"), 80) or target),
            "text": text,
            "mode": mode,
            "status": "queued",
            "priority": priority,
            "threadId": thread_id,
            "parentMessageId": _text(parent_id, 80),
            "read": False,
            "readAt": "",
            "readBy": "",
            "broadcastId": _text(broadcast_id, 80),
            "routeKind": _text((route_info or {}).get("kind"), 40),
            "routeSelector": _text((route_info or {}).get("selector"), 500),
            "order": seq,
            "createdAt": now,
            "updatedAt": now,
            "editedAt": "",
            "createdBy": _text(body.get("createdBy"), 80) or "user",
            "source": _source_from_body(body),
            "from": _source_from_body(body),
            "providerId": _provider_from_body(body),
            "model": _validate_model(body.get("model")),
            "effort": _validate_effort(body.get("effort")),
            "permissionMode": (
                _validate_permission_mode(body.get("permissionMode"))
                if body.get("permissionMode") not in (None, "") else ""),
            "handoffTokenBudget": _validate_handoff_budget(
                body.get("handoffTokenBudget")),
            "requestId": request_id,
            "deliveredAt": "",
            "deliveryStartedAt": "",
            "deliveryAction": "",
            "deliveredToDispatchId": "",
            "deliveryDispatchId": "",
            "deliveryTaskId": "",
            "deliveryBoundary": boundary,
            "deferredReason": deferred,
            "blockedReason": "",
            "error": "",
            "originalText": text if body.get("editedAt") else "",
            "keepOpen": False,
        }

    def _enqueue_targets_locked(self, run, body, targets, route_info=None,
                                replay=False, internal_goal=None):
        request_id = _text(
            body.get("requestId") or body.get("idempotencyKey"), 160)
        rows = self._message_queue_rows(run)
        if replay and request_id:
            existing = [
                row for row in rows
                if row.get("requestId") == request_id]
            if existing:
                return existing, request_id, True
        mode = self._queue_mode(body)
        priority = _validate_message_priority(body.get("priority"))
        text = _verbatim(
            body.get("text") if "text" in body else body.get("body"))
        if not text.strip():
            raise OrchestrationError("text is required", "text_required")
        thread_id, parent_id = self._resolve_thread_locked(run, body)
        if not thread_id:
            thread_id = _mid("thr")
        broadcast_id = _mid("bc") if len(targets) > 1 else ""
        max_order = max([int(row.get("order") or 0) for row in rows] or [0])
        seq = max(int(run.get("messageQueueSeq") or 0), max_order)
        created = []
        for target, target_type, dispatch in targets:
            seq += 1
            message = self._new_queue_message_locked(
                run, body, target, target_type, dispatch, seq, mode,
                priority, thread_id, parent_id, request_id, broadcast_id,
                route_info=route_info)
            if internal_goal and target_type == "coordinator":
                message["goalContinuation"] = True
                message["goalIteration"] = max(
                    1, int((internal_goal or {}).get("iteration") or 1))
                message["goalRevision"] = max(
                    0, int((internal_goal or {}).get("revision") or 0))
                message["createdBy"] = "goal"
                message["source"] = "goal"
                message["from"] = "goal"
            rows.append(message)
            created.append(message)
            if target_type == "coordinator":
                if internal_goal:
                    reason = "goal_continue"
                else:
                    reason = (
                        "queued_message_interrupt" if mode == "interrupt" else
                        ("queued_message_immediate" if mode == "immediate"
                         else "queued_message"))
                self._append_coordinator_event_locked(
                    run, reason, message["id"],
                    priority=(mode != "queue"),
                    message_priority=priority, delivery_mode=mode)
        run["messageQueueSeq"] = seq
        return created, request_id, False

    def enqueue_message(self, run_id, body):
        body = body or {}
        if parse_message_route(body):
            batch = self.enqueue_routed_messages(run_id, body)
            messages = list(batch.get("messages") or [])
            if len(messages) == 1:
                out = dict(messages[0])
                out["replayed"] = bool(batch.get("replayed"))
                out["route"] = batch.get("route") or {}
                return out
            return batch
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            target_data = self._queue_target(run, body)
            created, _, replayed = self._enqueue_targets_locked(
                run, body, [target_data], replay=True)
            if not replayed:
                self._save()
            out = self._public_queue_message(created[0])
            out["replayed"] = replayed
            return out

    def enqueue_routed_messages(self, run_id, body):
        body = body if isinstance(body, dict) else {}
        route = parse_message_route(body)
        if not route:
            raise OrchestrationError(
                "a routing selector is required", "bad_route", 400)
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            request_id = _text(
                body.get("requestId") or body.get("idempotencyKey"), 160)
            if request_id:
                existing = [
                    row for row in self._message_queue_rows(run)
                    if row.get("requestId") == request_id]
                if existing:
                    first = existing[0]
                    info = {
                        "kind": first.get("routeKind") or "",
                        "selector": first.get("routeSelector") or "",
                        "value": "",
                        "matched": len(existing),
                        "targetIds": [
                            row.get("target") or "" for row in existing],
                    }
                    return {
                        "ok": True,
                        "runId": run_id,
                        "route": info,
                        "broadcastId": first.get("broadcastId") or "",
                        "messages": [
                            self._public_queue_message(row)
                            for row in existing],
                        "count": len(existing),
                        "replayed": True,
                    }
            info, matched = self._resolve_route_locked(run, route)
            if not matched:
                raise OrchestrationError(
                    "no live worker matches " + info["selector"],
                    "route_no_match", 404, {"route": info})
            targets = [
                (row["id"], "worker", row) for row in matched]
            created, _, replayed = self._enqueue_targets_locked(
                run, body, targets, route_info=info, replay=True)
            if not replayed:
                self._save()
            info["targets"] = [
                self.public_dispatch(row) for row in matched]
            info["matched"] = len(created)
            return {
                "ok": True,
                "runId": run_id,
                "route": info,
                "broadcastId": (
                    created[0].get("broadcastId") if created else ""),
                "messages": [
                    self._public_queue_message(row) for row in created],
                "count": len(created),
                "replayed": replayed,
            }

    def list_queue(self, run_id, target="", status="",
                   include_removed=False, thread_id="", unread=None,
                   priority=""):
        wanted_status = _validate_message_status(status)
        wanted_target = _text(target, 80)
        wanted_thread = _text(thread_id, 80)
        wanted_unread = _optional_bool_filter(unread)
        wanted_priority = _validate_message_priority(priority, "") if priority else ""
        with self.lock:
            run = self._run(run_id, include_removed=include_removed)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            rows = list(self._message_queue_rows(run))
        if wanted_target:
            rows = [row for row in rows if row.get("target") == wanted_target]
        if wanted_status:
            rows = [row for row in rows
                    if row.get("status") == wanted_status]
        if wanted_thread:
            rows = [
                row for row in rows
                if self._thread_identity(row) == wanted_thread]
        if wanted_priority:
            rows = [
                row for row in rows
                if _validate_message_priority(
                    row.get("priority")) == wanted_priority]
        if wanted_unread is not None:
            rows = [
                row for row in rows
                if bool(row.get("read")) != wanted_unread]
        rows.sort(key=lambda row: (
            -_message_priority_rank(row.get("priority")),
            int(row.get("order") or 0),
            row.get("createdAt") or "",
            row.get("id") or ""))
        return [self._public_queue_message(row) for row in rows]

    def _thread_summaries(self, rows):
        groups = {}
        for row in rows:
            thread_id = self._thread_identity(row)
            group = groups.setdefault(thread_id, {
                "threadId": thread_id,
                "count": 0,
                "unreadCount": 0,
                "latestAt": "",
                "targets": [],
                "priorities": [],
            })
            group["count"] += 1
            if not row.get("read"):
                group["unreadCount"] += 1
            created = _text(
                row.get("createdAt") or row.get("updatedAt"), 80)
            if created and created > group["latestAt"]:
                group["latestAt"] = created
            target = _text(row.get("target"), 80)
            if target and target not in group["targets"]:
                group["targets"].append(target)
            priority = _validate_message_priority(row.get("priority"))
            if priority not in group["priorities"]:
                group["priorities"].append(priority)
        return sorted(
            groups.values(),
            key=lambda row: (row.get("latestAt") or "",
                             row.get("threadId") or ""),
            reverse=True)

    def unread_counts(self, run_id, thread_id=""):
        wanted_thread = _text(thread_id, 80)
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            queue_rows = list(self._message_queue_rows(run))
            message_rows = [
                row for row in self.data.get("messages", [])
                if row.get("runId") == run_id]
        if wanted_thread:
            queue_rows = [
                row for row in queue_rows
                if self._thread_identity(row) == wanted_thread]
            message_rows = [
                row for row in message_rows
                if self._thread_identity(row) == wanted_thread]
        by_thread = {}
        for row in list(queue_rows) + list(message_rows):
            if row.get("read"):
                continue
            thread = self._thread_identity(row)
            by_thread[thread] = int(by_thread.get(thread, 0)) + 1
        return {
            "runId": run_id,
            "threadId": wanted_thread,
            "unreadCount": len([
                row for row in queue_rows if not row.get("read")]),
            "notificationUnreadCount": len([
                row for row in message_rows if not row.get("read")]),
            "byThread": by_thread,
        }

    def list_mailbox(self, run_id, target="", status="", thread_id="",
                     unread=None, priority=""):
        wanted_thread = _text(thread_id, 80)
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            all_rows = list(self._message_queue_rows(run))
        rows = self.list_queue(
            run_id, target=target, status=status,
            thread_id=wanted_thread, unread=unread, priority=priority)
        total_unread = len([row for row in all_rows if not row.get("read")])
        filtered_unread = len([
            row for row in rows if bool(row.get("unread"))])
        return {
            "ok": True,
            "runId": run_id,
            "messages": rows,
            "count": len(rows),
            "unreadCount": total_unread,
            "filteredUnreadCount": filtered_unread,
            "filters": {
                "target": _text(target, 80),
                "status": _validate_message_status(status),
                "threadId": wanted_thread,
                "unread": _optional_bool_filter(unread),
                "priority": (
                    _validate_message_priority(priority, "")
                    if priority else ""),
            },
            "threads": self._thread_summaries(
                rows if (wanted_thread or unread is not None or
                         _text(target, 80) or _text(status, 80) or priority)
                else all_rows),
        }

    def mark_messages_read(self, run_id, message_id="", thread_id="",
                           all_messages=False, read=True, actor=""):
        wanted_id = _text(message_id, 80)
        wanted_thread = _text(thread_id, 80)
        selector_count = (
            int(bool(wanted_id)) + int(bool(wanted_thread)) +
            int(bool(all_messages)))
        if selector_count != 1:
            raise OrchestrationError(
                "pass exactly one of messageId, threadId, or all",
                "bad_read_selector", 400)
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            queue_rows = list(self._message_queue_rows(run))
            legacy_rows = [
                row for row in self.data.get("messages", [])
                if row.get("runId") == run_id]
            selected = []
            if wanted_id:
                found_queue = next(
                    (row for row in queue_rows
                     if row.get("id") == wanted_id), None)
                if found_queue:
                    selected.append(found_queue)
                else:
                    found_legacy = next(
                        (row for row in legacy_rows
                         if row.get("id") == wanted_id), None)
                    if not found_legacy:
                        raise OrchestrationError(
                            "message not found in this run",
                            "message_not_found", 404)
                    selected.append(found_legacy)
            elif wanted_thread:
                selected = [
                    row for row in list(queue_rows) + list(legacy_rows)
                    if self._thread_identity(row) == wanted_thread]
                if not selected:
                    raise OrchestrationError(
                        "thread not found in this run",
                        "thread_not_found", 404)
            else:
                selected = list(queue_rows) + list(legacy_rows)
            now = _now()
            changed_ids = []
            mark_read = bool(read)
            for row in selected:
                if bool(row.get("read")) == mark_read:
                    continue
                row["read"] = mark_read
                row["readAt"] = now if mark_read else ""
                row["readBy"] = _text(actor, 160) if mark_read else ""
                if row.get("id") not in changed_ids:
                    changed_ids.append(row.get("id") or "")
            if changed_ids:
                self._save()
            queue_ids = {row.get("id") for row in queue_rows}
            public_rows = [
                self._public_queue_message(row)
                if row.get("id") in queue_ids else self.public_message(row)
                for row in selected]
            counts = self.unread_counts(run_id)
            exported = self._thread_summaries(queue_rows)
        return {
            "ok": True,
            "runId": run_id,
            "action": "mark_read" if mark_read else "mark_unread",
            "read": mark_read,
            "selector": (
                {"type": "message", "messageId": wanted_id}
                if wanted_id else
                {"type": "thread", "threadId": wanted_thread}
                if wanted_thread else {"type": "all"}),
            "matched": len(selected),
            "updated": len(changed_ids),
            "messageIds": changed_ids,
            "messages": public_rows,
            "unreadCount": counts["unreadCount"],
            "notificationUnreadCount": counts["notificationUnreadCount"],
            "threads": exported,
        }

    def get_queue_message(self, run_id, message_id):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            message = self._find_queue_message(run, message_id)
            if not message:
                raise OrchestrationError("queue message not found",
                                         "message_not_found", 404)
            return self._public_queue_message(message)

    def edit_queue_message(self, run_id, message_id, body):
        body = body or {}
        if "mode" in body:
            raw_mode = body.get("mode")
            if (not isinstance(raw_mode, str) or
                    raw_mode.strip().lower() not in MESSAGE_MODES):
                raise OrchestrationError(
                    "mode must be one of: " + ", ".join(MESSAGE_MODES),
                    "bad_mode", 400)
            raise OrchestrationError(
                "queue edit only changes text; use send-now or cancel to change delivery",
                "immutable_field", 409)
        if "status" in body:
            raw_status = body.get("status")
            if (not isinstance(raw_status, str) or
                    raw_status.strip().lower() not in MESSAGE_STATUSES):
                raise OrchestrationError(
                    "status must be one of: " + ", ".join(MESSAGE_STATUSES),
                    "bad_status", 400)
            if raw_status.strip().lower() != "queued":
                raise OrchestrationError(
                    "queue edit cannot change status",
                    "immutable_field", 409)
        text = _text(
            body.get("text") if "text" in body else body.get("body"),
            MAX_TEXT)
        if not text:
            raise OrchestrationError("text is required", "text_required")
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            message = self._find_queue_message(run, message_id)
            if not message:
                raise OrchestrationError("queue message not found",
                                         "message_not_found", 404)
            if message.get("status") != "queued":
                self._queue_state_error(message, "edit")
            if message.get("text") != text:
                if not message.get("originalText"):
                    message["originalText"] = message.get("text") or ""
                message["text"] = text
                message["editedAt"] = _now()
                message["updatedAt"] = message["editedAt"]
            self._save()
            return self._public_queue_message(message)

    def cancel_queue_message(self, run_id, message_id, reason=""):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            message = self._find_queue_message(run, message_id)
            if not message:
                raise OrchestrationError("queue message not found",
                                         "message_not_found", 404)
            if message.get("status") != "queued":
                self._queue_state_error(message, "cancel")
            now = _now()
            message["status"] = "cancelled"
            message["cancelledAt"] = now
            message["updatedAt"] = now
            message["error"] = _text(reason, 500)
            events = run.setdefault("coordinatorEvents", [])
            before = len(events)
            events[:] = [event for event in events
                         if event.get("messageId") != message_id]
            if len(events) != before:
                run["coordinatorPending"] = events[0]["reason"] if events else ""
            self._save()
            return self._public_queue_message(message)

    def request_queue_send_now(self, run_id, message_id):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            message = self._find_queue_message(run, message_id)
            if not message:
                raise OrchestrationError("queue message not found",
                                         "message_not_found", 404)
            if message.get("status") != "queued":
                self._queue_state_error(message, "send")
            now = _now()
            message["previousMode"] = message.get("mode") or "queue"
            message["mode"] = "immediate"
            message["sentNowAt"] = now
            message["updatedAt"] = now
            target = message.get("target") or "coordinator"
            if target == "coordinator":
                events = run.setdefault("coordinatorEvents", [])
                events[:] = [event for event in events
                             if event.get("messageId") != message_id]
                self._append_coordinator_event_locked(
                    run, "queued_message_send_now", message_id, priority=True)
                message["deliveryBoundary"] = "coordinator_turn"
                message["deferredReason"] = (
                    "等待协调者当前轮结束后立即处理"
                    if run.get("coordinatorStatus") in ("working", "waking")
                    else "")
            else:
                dispatch = self._dispatch(target)
                active = bool(dispatch and
                              self._dispatch_is_live_locked(dispatch))
                message["deliveryBoundary"] = (
                    "worker_turn_end" if active else "worker_idle")
                message["deferredReason"] = (
                    "当前 runner 不支持无打断注入，将在当前轮次结束后的续作边界立即投递"
                    if active else "")
            message["blockedReason"] = ""
            self._save()
            return self._public_queue_message(message)

    def begin_queue_delivery(self, run_id, message_id):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            message = self._find_queue_message(run, message_id)
            if not message:
                raise OrchestrationError("queue message not found",
                                         "message_not_found", 404)
            if message.get("status") != "queued":
                self._queue_state_error(message, "deliver")
            now = _now()
            message["status"] = "delivering"
            message["deliveryStartedAt"] = now
            message["updatedAt"] = now
            self._save()
            return self._public_queue_message(message)

    def annotate_queue_message(self, run_id, message_id, fields):
        allowed = {
            "keepOpen", "deliveryBoundary", "deferredReason", "blockedReason",
            "deliveryAction", "deliveredToDispatchId", "deliveryDispatchId",
            "deliveryTaskId", "restartAt", "sendNowRequestedAt",
            "interruptProof",
        }
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            message = self._find_queue_message(run, message_id)
            if not message:
                raise OrchestrationError("queue message not found",
                                         "message_not_found", 404)
            changed = False
            for key, value in (fields or {}).items():
                if key not in allowed:
                    continue
                if key in ("deferredReason", "blockedReason", "deliveryAction"):
                    value = _text(value, 500)
                elif key == "keepOpen":
                    value = bool(value)
                elif key == "interruptProof":
                    value = dict(value) if isinstance(value, dict) else {}
                else:
                    value = _text(value, 300)
                if message.get(key) != value:
                    message[key] = value
                    changed = True
            if changed:
                message["updatedAt"] = _now()
                self._save()
            return self._public_queue_message(message)

    def complete_queue_delivery(self, run_id, message_id, action="",
                                delivered_to_dispatch_id="",
                                delivered_at="", keep_open=None,
                                proof=None, note=""):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            message = self._find_queue_message(run, message_id)
            if not message:
                raise OrchestrationError("queue message not found",
                                         "message_not_found", 404)
            if message.get("status") == "delivered":
                return self._public_queue_message(message)
            if message.get("status") == "cancelled":
                raise OrchestrationError("cancelled message cannot be delivered",
                                         "message_cancelled", 409)
            now = delivered_at or _now()
            message["status"] = "delivered"
            message["deliveredAt"] = now
            message["updatedAt"] = now
            message["deliveryAction"] = _text(action, 80)
            if delivered_to_dispatch_id:
                message["deliveredToDispatchId"] = _text(
                    delivered_to_dispatch_id, 80)
            if keep_open is not None:
                message["keepOpen"] = bool(keep_open)
            note_text = _text(note, 500)
            if note_text:
                message["deliveryNote"] = note_text
            if isinstance(proof, dict):
                message["interruptProof"] = dict(proof)
            message["error"] = ""
            message["deliveryError"] = ""
            message["deferredReason"] = ""
            message["blockedReason"] = ""
            self._save()
            return self._public_queue_message(message)

    def fail_queue_message(self, run_id, message_id, error):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            message = self._find_queue_message(run, message_id)
            if not message:
                raise OrchestrationError("queue message not found",
                                         "message_not_found", 404)
            if message.get("status") == "delivered":
                raise OrchestrationError("message is already delivered",
                                         "message_already_delivered", 409)
            if message.get("status") == "cancelled":
                raise OrchestrationError("message is cancelled",
                                         "message_cancelled", 409)
            now = _now()
            message["status"] = "failed"
            message["failedAt"] = now
            message["updatedAt"] = now
            message["error"] = _text(error, 1000)
            message["deliveryError"] = message["error"]
            self._save()
            return self._public_queue_message(message)

    def finish_coordinator_run(self, run_id):
        """Atomically guard pending queue messages and close a coordinator run."""
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            now = _now()
            changed = False
            for row in self._message_queue_rows(run):
                if (row.get("target") != "coordinator" or
                        row.get("status") != "delivering"):
                    continue
                row["status"] = "delivered"
                row["deliveredAt"] = now
                row["updatedAt"] = now
                row["deliveryAction"] = "coordinator_turn"
                row["error"] = ""
                row["deliveryError"] = ""
                row["deferredReason"] = ""
                row["blockedReason"] = ""
                changed = True
            pending = [
                row for row in self._message_queue_rows(run)
                if row.get("target") == "coordinator" and
                row.get("status") == "queued"
            ]
            if pending:
                if changed:
                    self._save()
                ids = ", ".join(str(row.get("id") or "") for row in pending[:10])
                raise OrchestrationError(
                    "cannot finish with queued coordinator messages: " + ids,
                    "pending_queue_messages", 409)
            run["auto"] = False
            run["status"] = "done"
            run["coordinatorStatus"] = "idle"
            run["coordinatorPending"] = ""
            run["coordinatorEvents"] = []
            run["updatedAt"] = now
            self._save()
            return self.public_run(run)

    def defer_queue_message(self, run_id, message_id, reason="",
                            blocked_reason=""):
        with self.lock:
            run = self._run(run_id)
            message = self._find_queue_message(run, message_id) if run else None
            if not run or not message or message.get("status") != "queued":
                return None
            next_reason = _text(reason, 500)
            next_blocked = _text(blocked_reason, 300)
            if (message.get("deferredReason") == next_reason and
                    message.get("blockedReason") == next_blocked):
                return self._public_queue_message(message)
            message["deferredReason"] = next_reason
            message["blockedReason"] = next_blocked
            message["updatedAt"] = _now()
            self._save()
            return self._public_queue_message(message)

    def pending_queue_messages(self, run_id, target="", priority=False):
        rows = self.list_queue(run_id, target=target, status="queued")
        if priority:
            rows.sort(key=lambda row: (
                -_message_priority_rank(row.get("priority")),
                0 if row.get("mode") in ("immediate", "interrupt") else 1,
                int(row.get("order") or 0),
                row.get("createdAt") or "",
                row.get("id") or ""))
        return rows

    def retarget_worker_queue(self, run_id, old_target, new_target,
                              exclude_id=""):
        with self.lock:
            run = self._run(run_id)
            if not run:
                return []
            target_dispatch = self._dispatch(new_target)
            if not target_dispatch or target_dispatch.get("runId") != run_id:
                raise OrchestrationError("target dispatch not found",
                                         "target_not_found", 404)
            now = _now()
            moved = []
            for message in self._message_queue_rows(run):
                if (message.get("status") != "queued" or
                        message.get("target") != old_target or
                        message.get("id") == exclude_id):
                    continue
                if not message.get("originalTarget"):
                    message["originalTarget"] = old_target
                message["forwardedFromTarget"] = old_target
                message["target"] = new_target
                message["targetType"] = "worker"
                message["targetLabel"] = (
                    _text(target_dispatch.get("agentName"), 80) or new_target)
                message["forwardedAt"] = now
                message["updatedAt"] = now
                moved.append(self._public_queue_message(message))
            if moved:
                self._save()
            return moved

    def queue_worker_continuation(self, old_dispatch_id, message_id, body):
        """Atomically create a keep-open follow-up task/dispatch for a queued
        message and mark the message as delivering."""
        body = body or {}
        with self.lock:
            old_dispatch = self._dispatch(old_dispatch_id)
            if not old_dispatch:
                raise OrchestrationError("dispatch not found",
                                         "not_found", 404)
            run = self._run(old_dispatch.get("runId") or "")
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            source_task = self._task(old_dispatch.get("taskId") or "")
            if not source_task:
                raise OrchestrationError("task not found", "not_found", 404)
            message = self._find_queue_message(run, message_id)
            if not message:
                raise OrchestrationError("queue message not found",
                                         "message_not_found", 404)
            if message.get("status") != "queued":
                self._queue_state_error(message, "deliver")
            if message.get("target") != old_dispatch_id:
                raise OrchestrationError(
                    "queue message target changed before delivery",
                    "target_changed", 409)
            now = _now()
            context_summary = _text(body.get("contextSummary"), 2000)
            requested_dispatch = dict(body.get("dispatch") or {})
            requested_dispatch["permissionMode"] = (
                _validate_transition_permission_mode(
                    run, old_dispatch, requested_dispatch))
            follow_body = dict(body.get("task") or {})
            follow_body.setdefault("title",
                                   ("Follow-up: " + source_task["title"])[:300])
            follow_body.setdefault("spec", body.get("spec") or
                                   source_task.get("spec") or source_task["title"])
            follow_body["parentDispatchId"] = old_dispatch_id
            follow_body["depth"] = int(old_dispatch.get("depth") or 0)
            follow_body["keepOpen"] = True
            follow_body["continuationOfDispatchId"] = old_dispatch_id
            follow_body["contextSummary"] = context_summary
            follow_body["sourceMessageId"] = message_id
            for key in ("handoffId", "handoffReason", "newInstruction",
                        "handoffTokenBudget"):
                if key in body and body.get(key) is not None:
                    follow_body.setdefault(key, body.get(key))
            follow_task = self._add_followup_task_locked(
                source_task, run, follow_body)
            dispatch_body = dict(requested_dispatch)
            for key in (
                    "agentName", "agentCmd", "executor", "providerId",
                    "model", "effort", "permissionMode", "expectedPaths",
                    "allowedTools", "timeout", "testCommand", "setupCommand",
                    "setupMode", "setupKey", "handoffId", "handoffReason",
                    "newInstruction", "handoffTokenBudget",
                    "providerSwitched"):
                if not dispatch_body.get(key) and old_dispatch.get(key) is not None:
                    dispatch_body[key] = old_dispatch.get(key)
            for key in ("handoffId", "handoffReason", "newInstruction",
                        "handoffTokenBudget"):
                if key in body and body.get(key) is not None:
                    dispatch_body[key] = body.get(key)
            dispatch_body["base"] = (
                body.get("base") or dispatch_body.get("base") or
                old_dispatch.get("base") or "")
            if old_dispatch.get("parentDispatchId"):
                dispatch_body.setdefault(
                    "parentDispatchId",
                    old_dispatch.get("parentDispatchId") or "")
                dispatch_body.setdefault(
                    "parentWorktree",
                    old_dispatch.get("parentWorktree") or "")
            dispatch_body["keepOpen"] = True
            dispatch_body["continuedFromDispatchId"] = old_dispatch_id
            dispatch_body["continuedFromCodeRunId"] = (
                old_dispatch.get("codeRunId") or "")
            dispatch_body["continuedFromWorktree"] = (
                old_dispatch.get("worktree") or "")
            dispatch_body["continuationBase"] = (
                dispatch_body["base"] or "")
            dispatch_body["deliveryMessageId"] = message_id
            dispatch_body["contextSummary"] = context_summary
            try:
                dispatch = self._add_dispatch_locked(
                    run, follow_task, dispatch_body)
            except Exception:
                self.data["tasks"] = [
                    row for row in self.data["tasks"]
                    if row.get("id") != follow_task["id"]]
                self._save()
                raise
            if run.get("mode") != "coordinator" and run.get("status") == "done":
                run["status"] = "running"
                run["updatedAt"] = now
            message["status"] = "delivering"
            message["deliveryStartedAt"] = now
            message["updatedAt"] = now
            message["deliveryDispatchId"] = dispatch["id"]
            message["deliveryTaskId"] = follow_task["id"]
            message["keepOpen"] = True
            message["deliveryBoundary"] = "worker_turn_end"
            message["deferredReason"] = ""
            message["blockedReason"] = ""
            self._message(
                run["id"], follow_task["id"], dispatch["id"], "system",
                "Keep-open continuation", message.get("text") or "")
            self._save()
            return {
                "message": self._public_queue_message(message),
                "task": self.public_task(follow_task),
                "dispatch": self.public_dispatch(dispatch),
            }

    def recover_message_queue(self, run_id=""):
        """Repair interrupted queue deliveries from the durable state file.

        Coordinator messages interrupted before a turn completes are restored
        to queued and re-armed in order. Worker messages whose continuation
        was already started are acknowledged; those whose dispatch was not yet
        started remain ``delivering`` so the bridge tick can resume that exact
        dispatch without creating a duplicate.
        """
        changed_total = 0
        with self.lock:
            runs = ([self._run(run_id)] if run_id else list(self.data["runs"]))
            for run in runs:
                if not run:
                    continue
                rows = self._message_queue_rows(run)
                changed = False
                if not isinstance(run.get("messageQueueSeq"), int):
                    run["messageQueueSeq"] = max(
                        [int(row.get("order") or 0) for row in rows] or [0])
                    changed = True
                now = _now()
                for message in rows:
                    if not isinstance(message, dict):
                        continue
                    if message.get("status") == "delivering":
                        if message.get("target") == "coordinator":
                            message["status"] = "queued"
                            message["recoveredAt"] = now
                            message["deliveryStartedAt"] = ""
                            message["updatedAt"] = now
                            changed = True
                        else:
                            delivery_id = message.get("deliveryDispatchId") or ""
                            delivery_dispatch = (
                                self._dispatch(delivery_id) if delivery_id else None)
                            if (delivery_dispatch and
                                    delivery_dispatch.get("codeRunId")):
                                message["status"] = "delivered"
                                message["deliveredAt"] = (
                                    delivery_dispatch.get("startedAt") or now)
                                message["deliveryAction"] = "followup"
                                message["deliveredToDispatchId"] = delivery_dispatch["id"]
                                message["updatedAt"] = now
                                changed = True
                            elif (delivery_dispatch and
                                  delivery_dispatch.get("status") in
                                  DISPATCH_TERMINAL):
                                error_text = _text(
                                    delivery_dispatch.get("error") or
                                    "continuation dispatch ended before a code run started",
                                    1000)
                                message["status"] = "failed"
                                message["failedAt"] = now
                                message["error"] = error_text
                                message["deliveryError"] = error_text
                                message["updatedAt"] = now
                                changed = True
                            elif not delivery_dispatch:
                                message["status"] = "queued"
                                message["recoveredAt"] = now
                                message["deliveryStartedAt"] = ""
                                message["updatedAt"] = now
                                changed = True
                events = run.setdefault("coordinatorEvents", [])
                pending_coord = sorted(
                    [row for row in rows
                     if row.get("target") == "coordinator" and
                     row.get("status") == "queued"],
                    key=lambda row: (
                        -_message_priority_rank(row.get("priority")),
                        0 if row.get("mode") in ("immediate", "interrupt")
                        else 1,
                        int(row.get("order") or 0),
                        row.get("createdAt") or "",
                        row.get("id") or ""))
                for message in pending_coord:
                    if any(event.get("messageId") == message.get("id")
                           for event in events):
                        continue
                    event = {
                        "id": _mid("cev"),
                        "reason": "queued_message_recovered",
                        "at": now,
                        "messageId": message.get("id"),
                        "priority": _validate_message_priority(
                            message.get("priority")),
                        "priorityRank": _message_priority_rank(
                            message.get("priority")),
                        "deliveryMode": _text(
                            message.get("mode"), 20) or "queue",
                    }
                    score = self._coordinator_event_score_locked(run, event)
                    insert_at = len(events)
                    for index, existing in enumerate(events):
                        if not existing.get("messageId"):
                            continue
                        if self._coordinator_event_score_locked(
                                run, existing) < score:
                            insert_at = index
                            break
                    events.insert(insert_at, event)
                    changed = True
                if events:
                    pending_reason = events[0].get("reason") or "wake"
                else:
                    pending_reason = ""
                if run.get("coordinatorPending") != pending_reason:
                    run["coordinatorPending"] = pending_reason
                    changed = True
                if changed:
                    self._save()
                    changed_total += 1
        return changed_total

    # -------------------------------------------------------------- public
    def public_message(self, message):
        if not message:
            return None
        out = dict(message)
        _fill_defaults(out, _message_defaults())
        priority = _text(out.get("priority"), 20).lower()
        out["priority"] = (
            priority if priority in MESSAGE_PRIORITY_RANK else
            DEFAULT_MESSAGE_PRIORITY)
        out["priorityRank"] = _message_priority_rank(out["priority"])
        out["threadId"] = self._thread_identity(out)
        out["parentMessageId"] = _text(out.get("parentMessageId"), 80)
        out["read"] = bool(out.get("read"))
        out["unread"] = not out["read"]
        out["readAt"] = _text(out.get("readAt"), 80)
        out["readBy"] = _text(out.get("readBy"), 160)
        source = _text(
            out.get("source") or out.get("from") or
            out.get("createdBy"), 160)
        out["source"] = source
        out["from"] = source
        if not _text(out.get("createdBy"), 160):
            out["createdBy"] = source
        return out

    def _coordinator_event_score_locked(self, run, event):
        event = event or {}
        row = None
        message_id = _text(event.get("messageId"), 80)
        if message_id:
            row = self._find_queue_message(run, message_id)
        priority = _text(
            event.get("priority") or
            ((row or {}).get("priority")), 20).lower()
        mode = _text(
            event.get("deliveryMode") or
            ((row or {}).get("mode")), 20).lower()
        mode_rank = 1 if mode in ("immediate", "interrupt") else 0
        return _message_priority_rank(priority) * 10 + mode_rank

    def _append_coordinator_event_locked(self, run, reason, message_id="",
                                         priority=False, message_priority="",
                                         delivery_mode=""):
        events = run.setdefault("coordinatorEvents", [])
        event = {
            "id": _mid("cev"),
            "reason": _text(reason, 200) or "wake",
            "at": _now(),
        }
        if message_id:
            event["messageId"] = _text(message_id, 80)
            row = self._find_queue_message(run, message_id) or {}
            next_priority = _validate_message_priority(
                message_priority or row.get("priority"))
            next_mode = _text(
                delivery_mode or row.get("mode") or "queue", 20).lower()
            event["priority"] = next_priority
            event["priorityRank"] = _message_priority_rank(next_priority)
            event["deliveryMode"] = next_mode
            score = self._coordinator_event_score_locked(run, event)
            if priority:
                higher_until = -1
                lower_at = None
                for index, existing in enumerate(events):
                    if not existing.get("messageId"):
                        continue
                    existing_score = self._coordinator_event_score_locked(
                        run, existing)
                    if existing_score >= score:
                        higher_until = index
                    elif existing_score < score and lower_at is None:
                        lower_at = index
                if higher_until < 0:
                    insert_at = 0
                elif lower_at is not None and lower_at > higher_until:
                    insert_at = lower_at
                else:
                    insert_at = higher_until + 1
            else:
                insert_at = len(events)
                for index, existing in enumerate(events):
                    if not existing.get("messageId"):
                        continue
                    if self._coordinator_event_score_locked(
                            run, existing) < score:
                        insert_at = index
                        break
            events.insert(insert_at, event)
        elif priority:
            events.insert(0, event)
        else:
            events.append(event)
        if len(events) > 200:
            # Queued-message events must survive generic wake churn.
            message_events = [row for row in events if row.get("messageId")]
            generic = [row for row in events if not row.get("messageId")]
            if len(message_events) >= 200:
                kept = message_events[-200:]
            else:
                kept = message_events + generic[-(200 - len(message_events)):]
            keep_ids = {row.get("id") for row in kept}
            run["coordinatorEvents"] = [
                row for row in events if row.get("id") in keep_ids][-200:]
        run["coordinatorPending"] = (
            run["coordinatorEvents"][0]["reason"]
            if run["coordinatorEvents"] else "")
        return event

    def enqueue_coordinator_event(self, run_id, reason):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            event = self._append_coordinator_event_locked(run, reason)
            self._save()
            return event

    def pop_coordinator_event(self, run_id):
        with self.lock:
            run = self._run(run_id)
            if not run:
                return None
            events = run.setdefault("coordinatorEvents", [])
            if not events:
                run["coordinatorPending"] = ""
                return None
            event = events.pop(0)
            run["coordinatorPending"] = events[0]["reason"] if events else ""
            self._save()
            return event

    def pending_coordinator_events(self, run_id):
        with self.lock:
            run = self._run(run_id)
            return list((run or {}).get("coordinatorEvents") or [])

    def get_coordinator_request(self, run_id, request_id, scope_key=""):
        if not request_id:
            return None
        with self.lock:
            run = self._run(run_id)
            requests = (run or {}).get("coordinatorRequests", {})
            if not isinstance(requests, dict):
                return None
            if scope_key and isinstance(requests.get(scope_key), dict):
                return copy.deepcopy(requests[scope_key])
            if scope_key:
                # Older bridge versions stored the request id as the key and
                # did not persist a scope or payload fingerprint.
                legacy = requests.get(request_id)
                if (isinstance(legacy, dict) and
                        not legacy.get("scopeKey") and
                        not legacy.get("fingerprint")):
                    return copy.deepcopy(legacy)
                return None
            direct = requests.get(request_id)
            if isinstance(direct, dict):
                return copy.deepcopy(direct)
            matches = [
                row for row in requests.values()
                if isinstance(row, dict) and
                str(row.get("requestId") or "") == request_id]
            return copy.deepcopy(matches[-1]) if matches else None

    def remember_coordinator_request(self, run_id, request_id, entry,
                                     scope_key=""):
        if not request_id:
            return
        with self.lock:
            run = self._run(run_id)
            if not run:
                return
            requests = run.setdefault("coordinatorRequests", {})
            if not isinstance(requests, dict):
                requests = {}
                run["coordinatorRequests"] = requests
            key = _text(scope_key, 160) or request_id
            row = copy.deepcopy(entry)
            row.setdefault("requestId", request_id)
            if scope_key:
                row.setdefault("scopeKey", key)
            requests.pop(key, None)
            requests[key] = row
            if len(requests) > 200:
                for stale in list(requests.keys())[:len(requests) - 200]:
                    requests.pop(stale, None)
            self._save()

    def set_coordinator(self, run_id, **fields):
        allowed = {"coordinatorStatus", "coordinatorError", "coordinatorTurns",
                   "coordinatorPending", "coordinatorEvents", "auto", "status",
                   "coordinatorSessionId", "coordinatorSessionStartedAt",
                   "coordinatorSessionEndedAt", "coordinatorSessionReason",
                   "coordinatorSessionMessageId",
                   "coordinatorSessionRequestId",
                   "coordinatorSessionStatus",
                   "coordinatorSessionExitCode",
                   "coordinatorSessionTimedOut",
                   "coordinatorSessionActive",
                   "coordinatorSessionLogCursor",
                   "coordinatorAgentSessionId",
                   "coordinatorAgentSessionKind",
                   "coordinatorAgentSessionProviderId",
                   "coordinatorAgentSessionModel",
                   "coordinatorAgentSessionEffort",
                   "coordinatorAgentSessionUpdatedAt",
                   "coordinatorAgentSessionResumed"}
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            for key, value in fields.items():
                if key not in allowed:
                    continue
                if key == "coordinatorSessionId":
                    value = _text(value, 120)
                elif key in ("coordinatorSessionStartedAt",
                             "coordinatorSessionEndedAt"):
                    value = _text(value, 80)
                elif key == "coordinatorSessionReason":
                    value = _text(value, 160)
                elif key == "coordinatorSessionMessageId":
                    value = _text(value, 120)
                elif key == "coordinatorSessionRequestId":
                    value = _text(value, 256)
                elif key == "coordinatorSessionStatus":
                    value = _text(value, 40)
                elif key == "coordinatorSessionExitCode":
                    if (isinstance(value, bool) or
                            (value is not None and
                             not isinstance(value, int))):
                        value = None
                elif key == "coordinatorSessionTimedOut":
                    value = bool(value)
                elif key == "coordinatorSessionActive":
                    value = bool(value)
                elif key == "coordinatorSessionLogCursor":
                    try:
                        value = max(0, int(value or 0))
                    except (TypeError, ValueError):
                        value = 0
                elif key == "coordinatorAgentSessionId":
                    value = _text(value, 200)
                elif key == "coordinatorAgentSessionKind":
                    value = _text(value, 20).lower()
                elif key == "coordinatorAgentSessionProviderId":
                    value = _text(value, 80).lower()
                elif key == "coordinatorAgentSessionModel":
                    value = _text(value, 200)
                elif key == "coordinatorAgentSessionEffort":
                    value = _text(value, 20).lower()
                elif key == "coordinatorAgentSessionUpdatedAt":
                    value = _text(value, 80)
                elif key == "coordinatorAgentSessionResumed":
                    value = bool(value)
                run[key] = value
            run["updatedAt"] = _now()
            self._save()
            return self.public_run(run)

    def session_work(self, session_id, limit=60):
        """Read-only run/task/worker activity bound to one main session."""
        session_id = _text(session_id, 120)
        try:
            limit = max(20, min(200, int(limit or 60)))
        except (TypeError, ValueError):
            limit = 60
        with self.lock:
            runs = [
                run for run in self.data["runs"]
                if _text(run.get("mainSessionId"), 120) == session_id and
                not run.get("removed")
            ] if session_id else []
            runs.sort(
                key=lambda row: str(row.get("updatedAt") or row.get("createdAt") or ""),
                reverse=True)
            run_rows = []
            activity = []
            summary = {
                "activeRuns": 0, "activeWorkers": 0,
                "waitingGates": 0, "failedWorkers": 0,
            }
            for run in runs:
                run_id = str(run.get("id") or "")
                run_status = str(run.get("status") or "")
                tasks = [
                    task for task in self.data["tasks"]
                    if task.get("runId") == run_id and not task.get("removed")
                ]
                dispatches = [
                    row for row in self.data["dispatches"]
                    if row.get("runId") == run_id and not row.get("removed")
                ]
                gates = [
                    gate for gate in self.data.get("gates", [])
                    if gate.get("runId") == run_id
                ]
                active = [
                    row for row in dispatches
                    if row.get("status") in DISPATCH_ACTIVE
                ]
                review = [
                    task for task in tasks if task.get("status") == "review"
                ]
                if run_status == "running":
                    summary["activeRuns"] += 1
                summary["activeWorkers"] += len(active)
                summary["waitingGates"] += len([
                    gate for gate in gates if gate.get("status") == "open"])
                summary["failedWorkers"] += len([
                    row for row in dispatches if row.get("status") == "failed"])
                updated = str(run.get("updatedAt") or run.get("createdAt") or "")
                run_rows.append({
                    "id": run_id,
                    "objective": _text(run.get("objective"), 200),
                    "status": run_status,
                    "taskCount": len(tasks),
                    "activeCount": len(active),
                    "reviewCount": len(review),
                    "updatedAt": updated,
                })
                created = str(run.get("createdAt") or updated)
                activity.append({
                    "id": "run:%s:created" % run_id,
                    "kind": "run_created",
                    "runId": run_id, "taskId": "", "dispatchId": "",
                    "label": "创建 Run",
                    "detail": _text(run.get("objective"), 500),
                    "status": run_status, "at": created,
                })
                if run_status and run_status != "ready":
                    activity.append({
                        "id": "run:%s:%s" % (run_id, run_status),
                        "kind": "run_status",
                        "runId": run_id, "taskId": "", "dispatchId": "",
                        "label": "Run " + run_status,
                        "detail": _text(run.get("objective"), 500),
                        "status": run_status, "at": updated,
                    })
                for task in tasks:
                    task_status = str(task.get("status") or "")
                    activity.append({
                        "id": "task:%s:%s" % (task.get("id"), task_status),
                        "kind": "task_status",
                        "runId": run_id, "taskId": str(task.get("id") or ""),
                        "dispatchId": "",
                        "label": _text(task.get("title"), 120) or "任务",
                        "detail": ("状态：" + task_status)[:500],
                        "status": task_status,
                        "at": str(task.get("updatedAt") or task.get("createdAt") or ""),
                    })
                for gate in gates:
                    gate_status = str(gate.get("status") or "")
                    approval = str(gate.get("kind") or "") in ("approval", "push")
                    activity.append({
                        "id": "gate:%s" % gate.get("id"),
                        "kind": "worker_approval" if approval else "worker_ask",
                        "runId": run_id,
                        "taskId": str(gate.get("taskId") or ""),
                        "dispatchId": str(gate.get("dispatchId") or ""),
                        "label": "等待审批" if approval else "Worker 提问",
                        "detail": _text(gate.get("question"), 500),
                        "status": gate_status,
                        "at": str(
                            gate.get("createdAt") if gate_status == "open"
                            else (gate.get("resolvedAt") or
                                  gate.get("createdAt") or "")),
                    })
                for dispatch in dispatches:
                    dispatch_status = str(dispatch.get("status") or "")
                    worker_name = _text(dispatch.get("agentName"), 80) or "Worker"
                    for call in list(dispatch.get("toolCalls") or [])[-5:]:
                        args = call.get("args")
                        try:
                            args_text = (
                                json.dumps(args, ensure_ascii=False)
                                if args is not None else "")
                        except Exception:
                            args_text = str(args)
                        result_text = str(call.get("result") or "")
                        detail = args_text
                        if result_text:
                            detail = (args_text + " → " + result_text) if args_text else result_text
                        activity.append({
                            "id": "tool:%s" % (call.get("id") or ""),
                            "kind": "worker_tool",
                            "runId": run_id,
                            "taskId": str(dispatch.get("taskId") or ""),
                            "dispatchId": str(dispatch.get("id") or ""),
                            "label": _text(call.get("tool"), 80) or "Worker 工具",
                            "detail": detail[:500],
                            "status": "ok" if call.get("ok", True) else "failed",
                            "at": str(call.get("at") or dispatch.get("startedAt") or ""),
                        })
                    if dispatch_status in DISPATCH_TERMINAL:
                        detail = _text(
                            dispatch.get("summary") or dispatch.get("error") or
                            dispatch.get("outcome") or "", 500)
                        activity.append({
                            "id": "dispatch:%s:%s" % (
                                dispatch.get("id"), dispatch_status),
                            "kind": ("worker_done"
                                     if dispatch_status == "completed"
                                     else "worker_status"),
                            "runId": run_id,
                            "taskId": str(dispatch.get("taskId") or ""),
                            "dispatchId": str(dispatch.get("id") or ""),
                            "label": worker_name,
                            "detail": detail,
                            "status": dispatch_status,
                            "at": str(
                                dispatch.get("endedAt") or
                                dispatch.get("updatedAt") or
                                dispatch.get("startedAt") or ""),
                        })
                    elif dispatch_status in DISPATCH_ACTIVE:
                        activity.append({
                            "id": "dispatch:%s:%s" % (
                                dispatch.get("id"), dispatch_status),
                            "kind": "worker_status",
                            "runId": run_id,
                            "taskId": str(dispatch.get("taskId") or ""),
                            "dispatchId": str(dispatch.get("id") or ""),
                            "label": worker_name,
                            "detail": dispatch_status,
                            "status": dispatch_status,
                            "at": str(
                                dispatch.get("startedAt") or
                                dispatch.get("createdAt") or updated),
                        })
            activity.sort(
                key=lambda row: (str(row.get("at") or ""),
                                 str(row.get("id") or "")),
                reverse=True)
            return {
                "runs": run_rows,
                "activity": activity[:limit],
                "summary": summary,
            }

    def public_run(self, run):
        if not run:
            return None
        tasks = [t for t in self.data["tasks"] if t["runId"] == run["id"]]
        dispatches = [d for d in self.data["dispatches"] if d["runId"] == run["id"]]
        out = dict(run)
        _fill_defaults(out, _run_defaults())
        out["mainSessionId"] = _text(out.get("mainSessionId"), 120)
        out["goal"] = self._public_goal(out.get("goal"))
        out.pop("goalRevision", None)
        out.pop("goalScheduleSeq", None)
        out.pop("goalEvaluatedTurnIds", None)
        out.pop("goalPendingEval", None)
        queue_rows = out.get("messageQueue")
        if not isinstance(queue_rows, list):
            queue_rows = []
        out["messageQueue"] = [self._public_queue_message(row) for row in queue_rows]
        out["permissionMode"] = _effective_permission_mode(run)
        out["model"] = _text(out.get("model"), 200)
        out["effort"] = _text(out.get("effort"), 20)
        out["providerId"] = _text(out.get("providerId"), 80) or "nvidia"
        out["provider"] = out["providerId"]
        out["coordinatorProviderId"] = _text(
            out.get("coordinatorProviderId") or
            out.get("coordinatorProvider"), 80)
        out["coordinatorProvider"] = out["coordinatorProviderId"]
        out["coordinatorModel"] = _text(out.get("coordinatorModel"), 200)
        out["coordinatorEffort"] = _text(out.get("coordinatorEffort"), 20)
        out["coordinatorAgentSessionId"] = _text(
            out.get("coordinatorAgentSessionId"), 200)
        out["coordinatorAgentSessionKind"] = _text(
            out.get("coordinatorAgentSessionKind"), 20).lower()
        out["coordinatorAgentSessionProviderId"] = _text(
            out.get("coordinatorAgentSessionProviderId"), 80).lower()
        out["coordinatorAgentSessionModel"] = _text(
            out.get("coordinatorAgentSessionModel"), 200)
        out["coordinatorAgentSessionEffort"] = _text(
            out.get("coordinatorAgentSessionEffort"), 20).lower()
        out["coordinatorAgentSessionUpdatedAt"] = _text(
            out.get("coordinatorAgentSessionUpdatedAt"), 80)
        out["coordinatorAgentSessionResumed"] = bool(
            out.get("coordinatorAgentSessionResumed"))
        runtime = out.get("coordinatorRuntimeOptions")
        out["coordinatorRuntimeOptions"] = (
            dict(runtime) if isinstance(runtime, dict) else {})
        out["coordinatorProviderApplied"] = bool(
            out.get("coordinatorProviderApplied"))
        out["coordinatorModelApplied"] = bool(
            out.get("coordinatorModelApplied"))
        out["coordinatorEffortApplied"] = bool(
            out.get("coordinatorEffortApplied"))
        try:
            out["handoffTokenBudget"] = _validate_handoff_budget(
                out.get("handoffTokenBudget"))
        except OrchestrationError:
            out["handoffTokenBudget"] = DEFAULT_HANDOFF_TOKEN_BUDGET
        out["baseBranch"] = _text(out.get("baseBranch"), 200)
        out["setupCommand"] = _text(out.get("setupCommand"), 4000)
        out["setupMode"] = (
            out.get("setupMode")
            if out.get("setupMode") in SETUP_MODES else "run")
        out["allowEmptyDiff"] = bool(out.get("allowEmptyDiff"))
        out["source"] = _text(
            out.get("source") or out.get("from") or
            out.get("createdBy"), 160)
        out["from"] = out["source"]
        out["environment"] = _text(out.get("environment"), 160) or "local"
        out["hostId"] = _text(out.get("hostId"), 160) or "local"
        out["transport"] = (
            _text(out.get("transport"), 32) or
            ("local" if out["hostId"] == "local" else ""))
        out["removed"] = bool(out.get("removed") or out.get("archived"))
        out["archived"] = bool(out.get("archived") or out["removed"])
        out["removedAt"] = _text(out.get("removedAt"), 80)
        out["removedBy"] = _text(out.get("removedBy"), 160)
        out["lastUsedBy"] = _text(out.get("lastUsedBy"), 160)
        out["lastUsedAt"] = _text(out.get("lastUsedAt"), 80)
        out["updatedBy"] = _text(out.get("updatedBy"), 160)
        out["lastSource"] = _text(out.get("lastSource"), 160)
        out["readinessCommand"] = _text(
            out.get("readinessCommand") or out.get("readyCommand"), 4000)
        try:
            out["readinessTimeout"] = _validate_readiness_timeout(
                out.get("readinessTimeout", out.get("readyTimeout")))
        except OrchestrationError:
            out["readinessTimeout"] = DEFAULT_READINESS_TIMEOUT
        try:
            out["autoReleaseSeconds"] = _validate_auto_release_seconds(
                out.get("autoReleaseSeconds"),
                DEFAULT_AUTO_RELEASE_SECONDS)
        except OrchestrationError:
            out["autoReleaseSeconds"] = DEFAULT_AUTO_RELEASE_SECONDS
        try:
            out["autoReleaseAt"] = _normalize_auto_release_at(
                out.get("autoReleaseAt"))
        except ValueError:
            out["autoReleaseAt"] = ""
        try:
            out["autoReleasePolicy"] = _validate_auto_release_policy(
                out.get("autoReleasePolicy"),
                DEFAULT_AUTO_RELEASE_POLICY)
        except OrchestrationError:
            out["autoReleasePolicy"] = DEFAULT_AUTO_RELEASE_POLICY
        out.pop("coordinatorToken", None)
        out.pop("coordinatorRequests", None)
        out["coordinatorQueue"] = len(out.get("coordinatorEvents") or [])
        out["pendingMessageCount"] = sum(
            1 for row in queue_rows
            if isinstance(row, dict) and row.get("status") in MESSAGE_ACTIVE_STATUSES)
        out["queuedMessageCount"] = sum(
            1 for row in queue_rows
            if isinstance(row, dict) and row.get("status") == "queued")
        out["unreadCount"] = sum(
            1 for row in queue_rows
            if isinstance(row, dict) and not row.get("read"))
        out["threadCount"] = len({
            self._thread_identity(row) for row in queue_rows
            if isinstance(row, dict)})
        out["taskCount"] = len(tasks)
        out["doneCount"] = sum(1 for t in tasks if t["status"] == "done")
        out["reviewCount"] = sum(1 for t in tasks if t["status"] == "review")
        out["activeCount"] = sum(1 for d in dispatches
                                 if d["status"] in DISPATCH_ACTIVE)
        return out

    def public_task(self, task):
        if not task:
            return None
        out = dict(task)
        _fill_defaults(out, _task_defaults())
        source = _text(
            out.get("source") or out.get("from") or
            out.get("createdBy"), 160)
        out["source"] = source
        out["from"] = source
        raw_parent = (
            out.get("parentTaskId") or out.get("parentId") or
            out.get("parent") or "")
        if isinstance(raw_parent, dict):
            raw_parent = raw_parent.get("id") or raw_parent.get("taskId") or ""
        parent_id = _text(raw_parent, 80)
        out["parentTaskId"] = parent_id
        out["parentId"] = parent_id
        out["parent"] = parent_id
        try:
            out["depth"] = max(0, int(out.get("depth") or 0))
        except (TypeError, ValueError):
            out["depth"] = 0
        out["childTaskIds"] = []
        for row in self.data["tasks"]:
            if row.get("runId") != task.get("runId"):
                continue
            raw_parent = (
                row.get("parentTaskId") or row.get("parentId") or
                row.get("parent") or "")
            if isinstance(raw_parent, dict):
                raw_parent = raw_parent.get("id") or raw_parent.get("taskId") or ""
            if _text(raw_parent, 80) == out.get("id"):
                out["childTaskIds"].append(row["id"])
        out["removed"] = bool(out.get("removed") or out.get("removedAt"))
        out["result"] = str(out.get("result") or "")
        out["note"] = str(out.get("note") or "")
        out["allowEmptyDiff"] = bool(out.get("allowEmptyDiff"))
        out["autoReleaseSeconds"] = _normalize_auto_release_seconds(
            out.get("autoReleaseSeconds"))
        try:
            out["autoReleaseAt"] = _normalize_auto_release_at(
                out.get("autoReleaseAt"))
        except ValueError:
            out["autoReleaseAt"] = ""
        try:
            out["autoReleasePolicy"] = _validate_auto_release_policy(
                out.get("autoReleasePolicy"))
        except OrchestrationError:
            out["autoReleasePolicy"] = ""
        rows = [d for d in self.data["dispatches"]
                if d["taskId"] == task["id"]]
        out["dispatches"] = [self.public_dispatch(d, include_diff=False)
                             for d in rows]
        out["dispatchCount"] = len(rows)
        return out

    def public_dispatch(self, dispatch, include_diff=True):
        if not dispatch:
            return None
        out = dict(dispatch)
        _fill_defaults(out, _dispatch_defaults())
        source = _text(
            out.get("source") or out.get("from") or
            out.get("createdBy"), 160)
        out["source"] = source
        out["from"] = source
        out["environment"] = _text(out.get("environment"), 160) or "local"
        out["hostId"] = _text(out.get("hostId"), 160) or "local"
        out["transport"] = (
            _text(out.get("transport"), 32) or
            ("local" if out["hostId"] == "local" else ""))
        out["hostSetupApplied"] = bool(out.get("hostSetupApplied"))
        out["setupExplicit"] = bool(out.get("setupExplicit"))
        out["removed"] = bool(out.get("removed") or out.get("removedAt"))
        out["removedAt"] = _text(out.get("removedAt"), 80)
        out["removedBy"] = _text(out.get("removedBy"), 160)
        out["permissionMode"] = _effective_permission_mode(dispatch)
        parent_id = _text(out.get("parentDispatchId"), 80)
        out["parentDispatchId"] = parent_id
        ancestors = []
        cursor = parent_id
        seen = {out.get("id") or ""}
        while cursor and cursor not in seen:
            seen.add(cursor)
            parent_row = self._dispatch(cursor)
            if (not parent_row or
                    parent_row.get("runId") != out.get("runId")):
                break
            ancestors.append(parent_row["id"])
            cursor = _text(parent_row.get("parentDispatchId"), 80)
        ancestors.reverse()
        try:
            stored_depth = max(0, int(out.get("depth") or 0))
        except (TypeError, ValueError):
            stored_depth = 0
        out["depth"] = max(stored_depth, len(ancestors))
        child_ids = [
            row["id"] for row in self.data.get("dispatches") or []
            if row.get("runId") == out.get("runId") and
            row.get("parentDispatchId") == out.get("id")
        ]
        out["childDispatchIds"] = child_ids
        out["lineage"] = {
            "rootDispatchId": ancestors[0] if ancestors else out.get("id") or "",
            "parentDispatchId": parent_id,
            "depth": out["depth"],
            "ancestorIds": ancestors,
            "path": ancestors + [out.get("id") or ""],
            "childDispatchIds": child_ids,
            "isChild": bool(parent_id or ancestors),
        }
        parent_dispatch = self._dispatch(parent_id) if parent_id else None
        out["parentPermissionMode"] = (
            _effective_permission_mode(parent_dispatch)
            if parent_dispatch else "")
        out["model"] = _text(out.get("model"), 200)
        out["effort"] = _text(out.get("effort"), 20)
        out["modelApplied"] = bool(out.get("modelApplied"))
        out["effortApplied"] = bool(out.get("effortApplied"))
        out["runtimeOptions"] = (
            dict(out.get("runtimeOptions"))
            if isinstance(out.get("runtimeOptions"), dict) else {})
        out["modelNote"] = _text(out.get("modelNote"), 500)
        out["providerId"] = _text(out.get("providerId"), 80) or "nvidia"
        out["provider"] = _text(out.get("provider"), 80) or out["providerId"]
        out["providerApplied"] = bool(out.get("providerApplied"))
        out["providerSwitched"] = bool(out.get("providerSwitched"))
        out["modelSwitched"] = bool(out.get("modelSwitched"))
        out["providerAgent"] = _text(out.get("providerAgent"), 40)
        out["previousProviderId"] = _text(
            out.get("previousProviderId"), 80)
        out["providerNote"] = _text(out.get("providerNote"), 500)
        out["selectionDelivery"] = _text(out.get("selectionDelivery"), 40)
        out["requestedProviderId"] = _text(
            out.get("requestedProviderId") or out["providerId"], 80)
        out["requestedModel"] = _text(
            out.get("requestedModel") or out["model"], 200)
        out["requestedEffort"] = _text(
            out.get("requestedEffort") or out["effort"], 20)
        out["baseBranch"] = _text(out.get("baseBranch"), 200)
        out["projectMode"] = (
            "folder" if out.get("projectMode") == "folder" else "git")
        out["worktreeMode"] = (
            out.get("worktreeMode")
            if out.get("worktreeMode") in WORKTREE_MODES
            else "new-top-level")
        out["worktreeReused"] = bool(out.get("worktreeReused"))
        out["requestedWorktree"] = _text(out.get("requestedWorktree"), 500)
        out["reuseWorktree"] = bool(out.get("reuseWorktree"))
        out["reuseFromDispatchId"] = _text(out.get("reuseFromDispatchId"), 80)
        out["reuseFromCodeRunId"] = _text(out.get("reuseFromCodeRunId"), 80)
        out["parentWorktree"] = _text(out.get("parentWorktree"), 500)
        out["cascadeStopped"] = bool(out.get("cascadeStopped"))
        out["stoppedByDispatchId"] = _text(
            out.get("stoppedByDispatchId"), 80)
        out["stopReason"] = _text(out.get("stopReason"), 80)
        out["stopProof"] = (
            dict(out.get("stopProof"))
            if isinstance(out.get("stopProof"), dict) else {})
        out["cascadeIncomplete"] = bool(out.get("cascadeIncomplete"))
        out["setupCommand"] = _text(out.get("setupCommand"), 4000)
        out["setupMode"] = (
            out.get("setupMode")
            if out.get("setupMode") in SETUP_MODES else "run")
        out["setupKey"] = _text(out.get("setupKey"), 160)
        out["allowEmptyDiff"] = bool(out.get("allowEmptyDiff"))
        out["setupStatus"] = _text(out.get("setupStatus"), 40) or (
            "not_configured" if not out["setupCommand"] else "pending")
        out["setupExecuted"] = bool(out.get("setupExecuted"))
        out["setupReused"] = bool(out.get("setupReused"))
        out["setupReusedFromRunId"] = _text(
            out.get("setupReusedFromRunId"), 80)
        out["setupExitCode"] = out.get("setupExitCode")
        out["setupOutput"] = _text(out.get("setupOutput"), 20000)
        out["setupError"] = _text(out.get("setupError"), 2000)
        out["setupLog"] = _text(out.get("setupLog"), 500)
        out["readinessCommand"] = _text(
            out.get("readinessCommand") or out.get("readyCommand"), 4000)
        try:
            out["readinessTimeout"] = _validate_readiness_timeout(
                out.get("readinessTimeout", out.get("readyTimeout")))
        except OrchestrationError:
            out["readinessTimeout"] = DEFAULT_READINESS_TIMEOUT
        readiness_status = _text(out.get("readinessStatus"), 40).lower()
        if readiness_status not in READINESS_STATUSES:
            readiness_status = (
                "pending" if out["readinessCommand"] else "not_configured")
        out["readinessStatus"] = readiness_status
        out["readinessReady"] = (
            bool(out.get("readinessReady")) and readiness_status == "ready")
        out["readinessProbed"] = (
            bool(out.get("readinessProbed")) or
            readiness_status in ("ready", "failed", "timeout"))
        out["readinessExitCode"] = out.get("readinessExitCode")
        out["readinessOutput"] = _text(out.get("readinessOutput"), 20000)
        out["readinessError"] = _text(out.get("readinessError"), 2000)
        out["readinessLog"] = _text(out.get("readinessLog"), 500)
        out["readinessStartedAt"] = _text(out.get("readinessStartedAt"), 80)
        out["readinessEndedAt"] = _text(out.get("readinessEndedAt"), 80)
        out["failedStage"] = _text(out.get("failedStage"), 80)
        out["queuedForSlot"] = bool(out.get("queuedForSlot"))
        out["queueReason"] = _text(out.get("queueReason"), 80)
        try:
            out["queuePosition"] = max(0, int(out.get("queuePosition") or 0))
        except (TypeError, ValueError):
            out["queuePosition"] = 0
        out["queuedAt"] = _text(out.get("queuedAt"), 80)
        out["queueStartedAt"] = _text(out.get("queueStartedAt"), 80)
        out["errorDetails"] = (
            dict(out.get("errorDetails"))
            if isinstance(out.get("errorDetails"), dict) else {})
        out["keepOpen"] = bool(out.get("keepOpen"))
        out["autoReleaseSeconds"] = _normalize_auto_release_seconds(
            out.get("autoReleaseSeconds"))
        try:
            out["autoReleaseAt"] = _normalize_auto_release_at(
                out.get("autoReleaseAt"))
        except ValueError:
            out["autoReleaseAt"] = ""
        try:
            out["autoReleasePolicy"] = _validate_auto_release_policy(
                out.get("autoReleasePolicy"),
                DEFAULT_AUTO_RELEASE_POLICY)
        except OrchestrationError:
            out["autoReleasePolicy"] = DEFAULT_AUTO_RELEASE_POLICY
        out["autoReleasePolicySource"] = _text(
            out.get("autoReleasePolicySource"), 80) or (
                "run:default" if out["autoReleasePolicy"] ==
                DEFAULT_AUTO_RELEASE_POLICY else "")
        out["autoReleaseSource"] = _text(
            out.get("autoReleaseSource"), 80)
        out["releaseState"] = _text(
            out.get("releaseState"), 40) or (
                "released" if out.get("releasedAt") else "")
        out["releaseRetainReason"] = _text(
            out.get("releaseRetainReason"), 80)
        out["released"] = bool(
            out.get("released") or out.get("releasedAt"))
        out["releasedAt"] = _text(out.get("releasedAt"), 80)
        out["releasedBy"] = _text(out.get("releasedBy"), 160)
        out["releaseMode"] = _text(out.get("releaseMode"), 40)
        out["releaseReason"] = _text(out.get("releaseReason"), 200)
        out["releaseProof"] = (
            dict(out.get("releaseProof"))
            if isinstance(out.get("releaseProof"), dict) else {})
        out["autoReleaseAttemptedAt"] = _text(
            out.get("autoReleaseAttemptedAt"), 80)
        out["autoReleaseRetryAt"] = _text(
            out.get("autoReleaseRetryAt"), 80)
        out["autoReleaseError"] = _text(
            out.get("autoReleaseError"), 1000)
        out["worktreeState"] = _text(out.get("worktreeState"), 40)
        out["worktreeReleasedAt"] = _text(
            out.get("worktreeReleasedAt"), 80)
        out["worktreeRetainReason"] = _text(
            out.get("worktreeRetainReason"), 80)
        out["worktreeRetainDetail"] = _text(
            out.get("worktreeRetainDetail"), 500)
        out["worktreeCheckedAt"] = _text(
            out.get("worktreeCheckedAt"), 80)
        out["abandoned"] = bool(out.get("abandoned"))
        out["abandonedAt"] = _text(out.get("abandonedAt"), 80)
        out["abandonedBy"] = _text(out.get("abandonedBy"), 160)
        out["abandonReason"] = _text(out.get("abandonReason"), 300)
        out["fenced"] = bool(out.get("fenced") or out["abandoned"])
        status = _text(out.get("status"), 40).lower()
        out["lifecycle"] = {
            "settled": status in DISPATCH_TERMINAL,
            "ended": status in DISPATCH_TERMINAL,
            "destroyed": bool(out["releasedAt"]),
            "released": bool(out["releasedAt"]),
            "fenced": out["fenced"],
            "releaseState": out["releaseState"],
            "retainReason": out["releaseRetainReason"],
        }
        out["continuedFromDispatchId"] = _text(
            out.get("continuedFromDispatchId"), 80)
        out["continuedFromCodeRunId"] = _text(
            out.get("continuedFromCodeRunId"), 80)
        out["continuedFromWorktree"] = _text(
            out.get("continuedFromWorktree"), 500)
        out["continuationBase"] = _text(out.get("continuationBase"), 200)
        out["contextSummary"] = _text(out.get("contextSummary"), 2000)
        out["deliveryMessageId"] = _text(out.get("deliveryMessageId"), 80)
        out["handoffId"] = _text(out.get("handoffId"), 80)
        out["handoffReason"] = _text(out.get("handoffReason"), 40)
        try:
            out["handoffTokenBudget"] = _validate_handoff_budget(
                out.get("handoffTokenBudget"))
        except OrchestrationError:
            out["handoffTokenBudget"] = DEFAULT_HANDOFF_TOKEN_BUDGET
        out["newInstruction"] = _verbatim(out.get("newInstruction"))
        for key in (
                "remoteHostId", "remoteJobId", "remoteRunId",
                "remoteTaskId", "remoteCodeRunId", "remoteStatus"):
            out[key] = _text(out.get(key), 160)
        out["remoteEvents"] = list(out.get("remoteEvents") or [])[-200:]
        remote_code = out.get("remoteCodeRun")
        remote_code = dict(remote_code) if isinstance(
            remote_code, dict) else {}
        for credential_key in (
                "token", "sessionToken", "pollToken", "authorization",
                "apiKey"):
            remote_code.pop(credential_key, None)
        out["remoteCodeRun"] = remote_code
        out["remoteOutputTail"] = str(
            out.get("remoteOutputTail") or "")[-12000:]
        remote_liveness = out.get("remoteLiveness")
        out["remoteLiveness"] = (
            dict(remote_liveness)
            if isinstance(remote_liveness, dict) else {})
        remote_failure = out.get("remoteFailure")
        out["remoteFailure"] = (
            dict(remote_failure)
            if isinstance(remote_failure, dict) else {})
        handoff_row = (
            self._handoff_row(out["handoffId"])
            if out["handoffId"] else None)
        out["handoff"] = (
            handoff.compact(handoff_row) if handoff_row else {})
        out.pop("token", None)
        if not include_diff:
            out["diff"] = ""
            out["tests"] = ""
        out["diff"] = str(out.get("diff") or "")[:240000]
        calls = list(out.get("toolCalls") or [])
        out["toolCount"] = len(calls)
        out["toolCalls"] = calls[-30:]
        return out

    def snapshot(self, run_id, include_diff=False, include_removed=False):
        with self.lock:
            run = self._run(run_id, include_removed=include_removed)
            if not run:
                removed = self._run(run_id, include_removed=True)
                if removed:
                    raise OrchestrationError(
                        "run has been removed; use --removed to inspect history",
                        "run_removed", 404)
                raise OrchestrationError("run not found", "not_found", 404)
            task_rows = [t for t in self.data["tasks"]
                         if t.get("runId") == run_id]
            tasks = [self.public_task(t) for t in task_rows
                     if include_removed or not
                     (t.get("removed") or t.get("removedAt"))]
            for task in tasks:
                for dispatch in task["dispatches"]:
                    full = self._dispatch(dispatch["id"])
                    dispatch.update(self.public_dispatch(full, include_diff))
            dispatch_rows = [d for d in self.data["dispatches"]
                             if d.get("runId") == run_id]
            dispatches = [
                self.public_dispatch(d, include_diff)
                for d in dispatch_rows
                if include_removed or not
                (d.get("removed") or d.get("removedAt"))]
            gates = [self._public_gate(g) for g in self.data["gates"]
                     if g["runId"] == run_id]
            messages = self.list_messages(
                run_id, include_removed=include_removed)
            queue = self.list_queue(
                run_id, include_removed=include_removed)
            payload = {
                "run": self.public_run(run),
                "tasks": tasks,
                "dispatches": dispatches,
                "messages": messages,
                "gates": gates,
                "queue": queue,
                "unreadCount": len([
                    row for row in queue if not row.get("read")]),
                "notificationUnreadCount": len([
                    row for row in messages if not row.get("read")]),
                "threads": self._thread_summaries(queue),
                "handoffs": self.list_handoffs(
                    run_id, include_removed=include_removed),
            }
            if include_removed:
                payload["removed"] = {
                    "run": bool(run.get("removed")),
                    "runId": run_id if run.get("removed") else "",
                    "tasks": [
                        self.public_task(t) for t in task_rows
                        if t.get("removed") or t.get("removedAt")],
                    "dispatches": [
                        self.public_dispatch(d, include_diff=False)
                        for d in dispatch_rows
                        if d.get("removed") or d.get("removedAt")],
                }
            return payload

    def list_runs(self, include_removed=False):
        with self.lock:
            rows = [row for row in self.data["runs"]
                    if include_removed or not row.get("removed")]
            rows = sorted(rows,
                          key=lambda r: r.get("createdAt", ""), reverse=True)
            return [self.public_run(r) for r in rows]
