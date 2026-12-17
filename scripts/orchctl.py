#!/usr/bin/env python3
"""Coordinator CLI for Agent Office orchestration runs (stdlib only)."""
import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_URL = os.environ.get("AO_ORCH_URL") or os.environ.get("AGENT_OFFICE_BRIDGE_URL") or "http://127.0.0.1:8787"
DEFAULT_RUN = os.environ.get("AO_ORCH_RUN") or os.environ.get("AGENT_OFFICE_ORCH_RUN") or ""
DEFAULT_TOKEN = os.environ.get("AO_ORCH_TOKEN") or os.environ.get("AGENT_OFFICE_ORCH_COORDINATOR_TOKEN") or ""
DEFAULT_SOURCE = (
    os.environ.get("AO_ORCH_FROM") or
    os.environ.get("AGENT_OFFICE_ORCH_FROM") or "")


def call(url, run_id, token, action, payload):
    endpoint = "%s/orchestration/coordinator/%s/%s" % (
        url.rstrip("/"), urllib.parse.quote(run_id), action)
    req = urllib.request.Request(
        endpoint, method="POST",
        data=json.dumps(payload or {}).encode("utf-8"),
        headers={"Content-Type": "application/json",
                 "X-Orchestration-Token": token})
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            body = exc.read().decode("utf-8")
        except Exception:
            body = ""
        raise SystemExit("error %s: %s" % (exc.code, body[:1000]))


def _add_dispatch_options(p):
    p.add_argument("--agent-name", default="")
    p.add_argument("--agent-cmd", default="")
    p.add_argument("--environment", "--env", dest="environment", default="",
                   help="target host environment/name; equivalent to --on")
    p.add_argument("--on", "--host", dest="on", default="",
                   help="target paired host id/name/environment; defaults to local")
    p.add_argument("--permission-mode", default="",
                   choices=("supervised", "auto-edits", "auto", "full"),
                   help="worker permission mode; it must be present in the "
                        "selected Agent's capabilities.permissionModes")
    p.add_argument("--model", default="")
    p.add_argument("--effort", default="")
    p.add_argument("--provider", "--provider-id", dest="provider_id", default="")
    p.add_argument("--handoff-token-budget", type=int, default=None,
                   help="portable handoff budget in tokens (default 16000)")
    p.add_argument("--base", default="")
    p.add_argument("--base-branch", default="")
    p.add_argument("--setup-command", default="")
    p.add_argument("--setup-mode", default="",
                   choices=("", "run", "inherit", "skip"))
    p.add_argument("--readiness-command", default="",
                   help="readiness probe shell command")
    p.add_argument("--readiness-timeout", type=float, default=None,
                   help="readiness probe timeout in seconds (0.1-600)")
    p.add_argument("--worktree-mode", default="",
                   choices=("", "new-top-level", "new-child", "reuse", "folder"))
    p.add_argument("--worktree", "--worktree-path", dest="worktree", default="")
    p.add_argument("--branch", default="")
    p.add_argument("--reuse-worktree", action="store_true")
    p.add_argument("--reuse-from-dispatch", default="")
    p.add_argument("--reuse-from-code-run", default="")
    p.add_argument("--parent-dispatch", default="")
    p.add_argument("--parent-worktree", default="")
    p.add_argument("--keep-open", action="store_true",
                   help="retain the worker and suppress automatic release")
    p.add_argument("--auto-release-at", default="",
                   help="absolute ISO-8601 auto-release time")
    p.add_argument("--auto-release-seconds", type=int, default=None,
                   help="auto-release delay after terminal state; 0 disables")
    p.add_argument("--test-command", default="")


def _add_source_option(p):
    p.add_argument(
        "--from", "--source", dest="source", default=argparse.SUPPRESS,
        help="caller handle or audit source recorded with this request")


def _add_mailbox_filters(p):
    p.add_argument("--thread", "--thread-id", dest="thread_id", default="",
                   help="filter messages by thread id")
    p.add_argument("--unread", action="store_true",
                   help="only return unread mailbox messages")
    p.add_argument("--target", default="",
                   help="filter by coordinator or dispatch id")
    p.add_argument(
        "--priority", default="",
        choices=("", "low", "normal", "high", "urgent"),
        help="filter or send with a priority")


def _mailbox_filters(args):
    payload = {
        "threadId": getattr(args, "thread_id", ""),
        "target": getattr(args, "target", ""),
        "priority": getattr(args, "priority", ""),
    }
    if getattr(args, "unread", False):
        payload["unread"] = True
    if getattr(args, "status", ""):
        payload["status"] = args.status
    return payload


def _add_run_target(p, removed=False):
    p.add_argument("run_id", nargs="?", default="",
                   help="run id (same as AO_ORCH_RUN or the bound current run)")
    p.add_argument("--id", "--run-id", dest="target_run", default="",
                   help="run id")
    if removed:
        p.add_argument("--removed", action="store_true",
                       help="include removed/archived run history")
    _add_source_option(p)


def _resolve_current_run(args):
    payload = {}
    if getattr(args, "source", ""):
        payload["from"] = args.source
    try:
        result = call(args.url, "_", args.token, "run-current", payload)
    except SystemExit:
        return ""
    if not isinstance(result, dict):
        return ""
    run = result.get("run") if isinstance(result.get("run"), dict) else {}
    return str(run.get("id") or result.get("currentRunId") or "").strip()


def _optional_dispatch_fields(args):
    payload = {}
    for arg, key in (
            ("permission_mode", "permissionMode"),
            ("model", "model"), ("effort", "effort"),
            ("provider_id", "providerId"),
            ("base", "base"), ("base_branch", "baseBranch"),
            ("setup_command", "setupCommand"),
            ("setup_mode", "setupMode"),
            ("readiness_command", "readinessCommand"),
            ("worktree_mode", "worktreeMode"),
            ("worktree", "worktree"), ("branch", "branch"),
            ("reuse_from_dispatch", "reuseFromDispatchId"),
            ("reuse_from_code_run", "reuseFromCodeRunId"),
            ("parent_dispatch", "parentDispatchId"),
            ("parent_worktree", "parentWorktree"),
            ("auto_release_at", "autoReleaseAt"),
            ("test_command", "testCommand")):
        value = getattr(args, arg, "")
        if value:
            payload[key] = value
    for arg, key in (("environment", "environment"), ("on", "on")):
        value = getattr(args, arg, "")
        if value:
            payload[key] = value
    if getattr(args, "readiness_timeout", None) is not None:
        payload["readinessTimeout"] = args.readiness_timeout
    if getattr(args, "handoff_token_budget", None) is not None:
        payload["handoffTokenBudget"] = args.handoff_token_budget
    if getattr(args, "auto_release_seconds", None) is not None:
        payload["autoReleaseSeconds"] = args.auto_release_seconds
    if getattr(args, "reuse_worktree", False):
        payload["reuseWorktree"] = True
    if getattr(args, "keep_open", False):
        payload["keepOpen"] = True
    return payload


def _parse_task_ids(raw):
    value = str(raw or "").strip()
    if not value:
        return []
    if value.startswith("["):
        try:
            parsed = json.loads(value)
        except ValueError:
            raise SystemExit("--tasks must be a JSON array or comma-separated ids")
        if not isinstance(parsed, list):
            raise SystemExit("--tasks JSON must be an array")
        return [str(item).strip() for item in parsed if str(item).strip()]
    return [item.strip() for item in value.split(",") if item.strip()]


def _looks_like_route(value):
    text = str(value or "").strip()
    lowered = text.lower()
    return bool(
        text.startswith("@") or lowered in ("all", "idle") or
        lowered.startswith(("agent:", "worktree:")))


def main():
    parser = argparse.ArgumentParser(description="Agent Office coordinator CLI")
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--run", default=None,
                        help="run id; defaults to the bound current run")
    parser.add_argument("--token", default=DEFAULT_TOKEN)
    parser.add_argument("--request-id", default="",
                        help="idempotency key; replaying the same id returns the original result")
    parser.add_argument(
        "--from", "--source", dest="source", default=DEFAULT_SOURCE,
        help="caller handle or audit source recorded with this request")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("task-add")
    p.add_argument("--title", required=True)
    p.add_argument("--spec", default="")
    p.add_argument("--spec-file", default="",
                   help="read the task spec from a file, or - for stdin")
    p.add_argument("--deps", default="")
    p.add_argument("--model", default="")
    p.add_argument("--effort", default="")
    p.add_argument("--provider", "--provider-id", dest="provider_id", default="")
    p.add_argument("--base-branch", default="")
    p.add_argument("--setup-command", default="")
    p.add_argument("--setup-mode", default="",
                   choices=("", "run", "inherit", "skip"))
    p.add_argument("--readiness-command", default="")
    p.add_argument("--readiness-timeout", type=float, default=None)
    p.add_argument("--handoff-token-budget", type=int, default=None)
    p.add_argument("--parent", default="",
                   help="parent task id in the same run")
    p.add_argument("--auto-release-at", default=None,
                   help="task default absolute auto-release time")
    p.add_argument("--auto-release-seconds", type=int, default=None,
                   help="task default release delay after terminal state")
    _add_source_option(p)

    p = sub.add_parser("task-cancel")
    p.add_argument("--task", required=True)
    p.add_argument("--reason", default="")
    _add_source_option(p)

    p = sub.add_parser("task-list")
    p.add_argument("--ready", action="store_true")
    p.add_argument("--brief", action="store_true")
    _add_source_option(p)

    p = sub.add_parser("task-update")
    p.add_argument("--task", required=True)
    p.add_argument("--status", default="")
    p.add_argument("--result", default=None)
    p.add_argument("--note", default=None)
    p.add_argument("--dispatch", default="")
    p.add_argument("--auto-release-at", default=None)
    p.add_argument("--auto-release-seconds", type=int, default=None)
    p.add_argument("--no-auto-release", action="store_true")
    _add_source_option(p)

    p = sub.add_parser("request-show")
    p.add_argument("--id", dest="request_id_query", default="")
    _add_source_option(p)

    p = sub.add_parser("run-list",
                       help="list runs, optionally including removed history")
    p.add_argument("--removed", action="store_true")
    _add_source_option(p)
    p = sub.add_parser("run-current")
    _add_source_option(p)
    p = sub.add_parser("run-use", help="bind this coordinator to a run")
    _add_run_target(p)
    p = sub.add_parser("run-show", help="show one run and its tasks")
    _add_run_target(p, removed=True)
    p = sub.add_parser("run-remove", help="archive/remove a run from active lists")
    _add_run_target(p)

    p = sub.add_parser("run", help="run history commands")
    run_sub = p.add_subparsers(dest="run_command", required=True)
    r = run_sub.add_parser("list",
                           help="list runs, optionally including removed history")
    r.add_argument("--removed", action="store_true")
    _add_source_option(r)
    r = run_sub.add_parser("current", help="show the current bound run")
    _add_source_option(r)
    r = run_sub.add_parser("use", help="bind this coordinator to a run")
    _add_run_target(r)
    r = run_sub.add_parser("show", help="show one run and its tasks")
    _add_run_target(r, removed=True)
    r = run_sub.add_parser("remove", help="archive/remove a run")
    _add_run_target(r)

    p = sub.add_parser("run-update")
    p.add_argument("--provider", "--provider-id", dest="provider_id", default="")
    p.add_argument("--model", default="")
    p.add_argument("--effort", default="")
    p.add_argument("--coordinator-provider", default="")
    p.add_argument("--coordinator-model", default="")
    p.add_argument("--coordinator-effort", default="")
    p.add_argument("--handoff-token-budget", type=int, default=None)
    p.add_argument("--auto-release-at", default=None)
    p.add_argument("--auto-release-seconds", type=int, default=None)
    p.add_argument("--no-auto-release", action="store_true")
    _add_source_option(p)
    p = sub.add_parser("state")
    _add_source_option(p)
    p = sub.add_parser("inbox")
    _add_mailbox_filters(p)
    p.add_argument("--status", default="",
                   choices=("", "queued", "delivering", "delivered",
                            "cancelled", "failed"))
    _add_source_option(p)

    p = sub.add_parser("mailbox",
                       help="query the persisted Run mailbox by thread/unread")
    _add_mailbox_filters(p)
    p.add_argument("--status", default="",
                   choices=("", "queued", "delivering", "delivered",
                            "cancelled", "failed"))
    _add_source_option(p)

    p = sub.add_parser("mark-read",
                       help="mark one message, a thread, or the whole mailbox read")
    p.add_argument("message_id", nargs="?", default="",
                   help="message id (same as --message)")
    p.add_argument("--message", "--id", dest="message", default="",
                   help="mark one message read")
    p.add_argument("--thread", "--thread-id", dest="thread", default="",
                   help="mark every message in a thread read")
    p.add_argument("--all", action="store_true",
                   help="mark every message in this Run read")
    _add_source_option(p)

    p = sub.add_parser("gate-create")
    p.add_argument("--task", required=True)
    p.add_argument("--question", required=True)
    p.add_argument("--options", default="")
    _add_source_option(p)

    p = sub.add_parser("gate-list")
    _add_source_option(p)

    p = sub.add_parser("gate-resolve")
    p.add_argument("--gate", required=True)
    p.add_argument("--resolution", required=True)
    _add_source_option(p)

    p = sub.add_parser("dispatch")
    p.add_argument("--task", required=True)
    _add_dispatch_options(p)
    _add_source_option(p)

    p = sub.add_parser(
        "start-group",
        help="start 2-4 workers as a batch; excess workers queue in order")
    p.add_argument("--task", action="append", default=[],
                   help="task id to start (repeat 2-4 times)")
    p.add_argument("--tasks", default="",
                   help="comma-separated or JSON array of 2-4 task ids")
    p.add_argument("--specs", default="",
                   help="JSON array of 2-4 worker specs; each requires taskId")
    p.add_argument("--specs-file", default="",
                   help="read --specs JSON from a file, or - for stdin")
    _add_dispatch_options(p)
    _add_source_option(p)

    p = sub.add_parser("agent-list",
                       help="probe installed local agents and capabilities")
    p.add_argument("--agent", default="",
                   help="query one local agent id")
    p.add_argument("--refresh", action="store_true",
                   help="ignore the short detection cache")
    _add_source_option(p)

    p = sub.add_parser("workspace-list",
                       help="list code workspaces with project mode")
    _add_source_option(p)
    p = sub.add_parser("workspace-add",
                       help="register a Git repository or folder project")
    p.add_argument("--path", required=True)
    p.add_argument("--name", default="")
    p.add_argument("--project-mode", choices=("git", "folder"), default="git")
    _add_source_option(p)

    p = sub.add_parser(
        "host", help="pair, inspect and configure local/remote execution hosts")
    host_sub = p.add_subparsers(dest="host_command", required=True)
    h = host_sub.add_parser("list", help="list local and paired hosts")
    _add_source_option(h)
    h = host_sub.add_parser("show", help="show one host and its project setups")
    h.add_argument("--host", "--on", "--environment", dest="host", required=True)
    _add_source_option(h)
    h = host_sub.add_parser(
        "config", help="enable/disable the pairing server or configure transports")
    h.add_argument("--enable", action="store_true")
    h.add_argument("--disable", action="store_true")
    h.add_argument("--name", default="")
    h.add_argument("--environment", default="")
    h.add_argument("--transport",
                   choices=("lan", "tailscale", "ssh"), default="")
    h.add_argument("--endpoint", default="")
    h.add_argument("--ssh-command", default="",
                   help="command argv/string; token is passed on stdin, never argv")
    h.add_argument("--timeout", type=float, default=None)
    _add_source_option(h)
    h = host_sub.add_parser(
        "pairing-code", help="issue a single-use pairing code and QR payload")
    h.add_argument("--scope", "--scopes", dest="scopes", default="",
                   help="comma-separated allowed scopes: read,supervised,full")
    h.add_argument("--ttl", "--expires-in", dest="ttl", type=float, default=None)
    h.add_argument("--transport",
                   choices=("lan", "tailscale", "ssh"), default="")
    h.add_argument("--endpoint", default="")
    h.add_argument("--ssh-command", default="")
    _add_source_option(h)
    h = host_sub.add_parser(
        "pair", help="claim a pairing code/QR payload and request device approval")
    h.add_argument("--uri", "--qr-payload", "--pairing-uri", dest="uri",
                   default="")
    h.add_argument("--code", default="")
    h.add_argument("--host-id", default="")
    h.add_argument("--host-name", default="")
    h.add_argument("--endpoint", default="")
    h.add_argument("--transport",
                   choices=("lan", "tailscale", "ssh"), default="")
    h.add_argument("--ssh-command", default="")
    h.add_argument("--name", default="", help="local device name")
    h.add_argument("--scope", default="supervised",
                   choices=("read", "supervised", "full"))
    _add_source_option(h)
    h = host_sub.add_parser(
        "pair-status", help="poll approval and exchange the 30-day session")
    h.add_argument("--id", "--pairing", dest="pairing_id", required=True)
    _add_source_option(h)
    h = host_sub.add_parser("devices", help="list pending/approved/revoked devices")
    _add_source_option(h)
    h = host_sub.add_parser("approve", help="approve a pending paired device")
    h.add_argument("--device", required=True)
    h.add_argument("--scope", default="",
                   choices=("", "read", "supervised", "full"))
    _add_source_option(h)
    h = host_sub.add_parser("revoke", help="revoke a device and its sessions")
    h.add_argument("--device", required=True)
    h.add_argument("--reason", default="")
    _add_source_option(h)
    h = host_sub.add_parser("remove", help="forget a paired remote host locally")
    h.add_argument("--host", required=True)
    _add_source_option(h)

    p = sub.add_parser(
        "project", help="configure per-host project setup commands")
    project_sub = p.add_subparsers(dest="project_command", required=True)
    pr = project_sub.add_parser("setups", help="list host-specific project setups")
    pr.add_argument("--project", default="")
    pr.add_argument("--host", default="")
    _add_source_option(pr)
    pr = project_sub.add_parser("setup", help="set a host-specific project setup")
    pr.add_argument("--project", required=True)
    pr.add_argument("--host", "--on", "--environment", dest="host",
                    required=True)
    pr.add_argument("--command", "--setup-command", dest="setup_command",
                    required=True)
    pr.add_argument("--mode", "--setup-mode", dest="mode", default="run",
                    choices=("run", "inherit", "skip"))
    pr.add_argument("--path", default="",
                    help="project path on the target host (defaults to local path)")
    _add_source_option(pr)

    p = sub.add_parser("accept")
    p.add_argument("--task", required=True)
    p.add_argument("--dispatch", default="")
    _add_source_option(p)

    p = sub.add_parser("retry")
    p.add_argument("--task", required=True)
    p.add_argument("--instruction", default="")
    _add_dispatch_options(p)
    _add_source_option(p)

    p = sub.add_parser("stop")
    p.add_argument("--dispatch", required=True)
    _add_source_option(p)

    p = sub.add_parser("worker-release", aliases=["release"],
                       help="release a settled worker and safely clean its worktree")
    p.add_argument("--dispatch", required=True)
    p.add_argument("--reason", default="")
    _add_source_option(p)

    p = sub.add_parser("worker-abandon", aliases=["abandon"],
                       help="fence a worker without claiming its process stopped")
    p.add_argument("--dispatch", required=True)
    p.add_argument("--reason", default="")
    _add_source_option(p)

    p = sub.add_parser("worker-keep-open", aliases=["keep-open"],
                       help="enable/disable keep-open and adjust auto release")
    p.add_argument("--dispatch", required=True)
    p.add_argument("--off", action="store_true",
                   help="disable keep-open and allow auto release")
    p.add_argument("--auto-release-at", default=None)
    p.add_argument("--auto-release-seconds", type=int, default=None)
    _add_source_option(p)

    p = sub.add_parser("worker-list",
                       help="list workers, resources and helper manifests")
    p.add_argument("--include-remote", action="store_true",
                   help="include paired-host dispatches (default: true)")
    p.add_argument("--state", default="",
                   choices=("", "active", "reclaimable", "retained",
                            "release_unknown", "release_failed", "released"))
    _add_source_option(p)

    p = sub.add_parser("resources", help="alias for worker-list resource ledger")
    p.add_argument("--include-remote", action="store_true")
    p.add_argument("--state", default="",
                   choices=("", "active", "reclaimable", "retained",
                            "release_unknown", "release_failed", "released"))
    _add_source_option(p)

    p = sub.add_parser("worker-show")
    p.add_argument("--dispatch", required=True)
    _add_source_option(p)

    p = sub.add_parser("worker-read")
    p.add_argument("--dispatch", required=True)
    p.add_argument("--cursor", type=int, default=0)
    p.add_argument("--limit", type=int, default=40)
    _add_source_option(p)

    p = sub.add_parser("send")
    p.add_argument("--dispatch", "--to", dest="dispatch", default="",
                   help="worker dispatch id, or use --target coordinator")
    p.add_argument("--target", default="",
                   help="coordinator, dispatch id, or @all/@idle/@agent:<name>/"
                        "@worktree:<branch-or-path>")
    p.add_argument("--route", default="",
                   help="@all, @idle, @agent:<name>, @worktree:<branch-or-path>, "
                        "or a route JSON object")
    p.add_argument("--text", "--body", dest="text", required=True)
    p.add_argument("--mode", choices=("queue", "immediate", "interrupt"),
                   default="",
                   help="delivery mode: queue waits for the next turn; "
                        "immediate wakes coordinator or queues at the worker "
                        "boundary; interrupt stops and redispatches")
    p.add_argument("--interrupt", action="store_true",
                   help="legacy alias for --mode interrupt")
    p.add_argument("--priority", default="",
                   choices=("", "low", "normal", "high", "urgent"),
                   help="message priority; higher priority is delivered first")
    p.add_argument("--thread", "--thread-id", dest="thread_id", default="",
                   help="attach the message to an existing thread id")
    p.add_argument("--parent", "--parent-message",
                   dest="parent_message", default="",
                   help="reply to a message; inherits its thread when needed")
    p.add_argument("--provider", "--provider-id", dest="provider_id", default="")
    p.add_argument("--model", default="")
    p.add_argument("--effort", default="")
    p.add_argument("--handoff-token-budget", type=int, default=None)
    _add_source_option(p)

    p = sub.add_parser("queue-list",
                       help="list persisted queue messages for the run")
    p.add_argument("--target", default="",
                   help="coordinator or dispatch id")
    p.add_argument("--thread", "--thread-id", dest="thread_id", default="",
                   help="filter messages by thread id")
    p.add_argument("--unread", action="store_true",
                   help="only return unread messages")
    p.add_argument("--priority", default="",
                   choices=("", "low", "normal", "high", "urgent"),
                   help="filter by message priority")
    p.add_argument("--status", default="",
                   choices=("", "queued", "delivering", "delivered",
                            "cancelled", "failed"))
    _add_source_option(p)

    p = sub.add_parser("queue-edit", help="edit a queued message before delivery")
    p.add_argument("--message", "--id", dest="message", required=True)
    p.add_argument("--text", required=True)
    _add_source_option(p)

    p = sub.add_parser("queue-cancel",
                       help="withdraw an undelivered queued message")
    p.add_argument("--message", "--id", dest="message", required=True)
    p.add_argument("--reason", default="")
    _add_source_option(p)

    p = sub.add_parser("queue-send-now",
                       help="deliver a queued message at the next safe boundary")
    p.add_argument("--message", "--id", dest="message", required=True)
    _add_source_option(p)

    p = sub.add_parser("handoff-list",
                       help="list portable handoffs recorded for this run")
    p.add_argument("--task", default="")
    p.add_argument("--dispatch", default="")
    _add_source_option(p)

    p = sub.add_parser("handoff-show",
                       help="show one handoff summary and migration text")
    p.add_argument("--id", dest="handoff_id", required=True)
    _add_source_option(p)

    p = sub.add_parser("history-search",
                       help="search original transcripts/records with locators")
    p.add_argument("--query", default="")
    p.add_argument("--cursor", type=int, default=0)
    p.add_argument("--limit", type=int, default=20)
    p.add_argument("--handoff", default="")
    p.add_argument("--record", default="")
    p.add_argument("--offset", type=int, default=None)
    p.add_argument("--max-chars", type=int, default=4000)
    _add_source_option(p)

    p = sub.add_parser("say")
    p.add_argument("--text", required=True)
    _add_source_option(p)

    p = sub.add_parser("finish")
    p.add_argument("--summary", default="")
    _add_source_option(p)

    p = sub.add_parser(
        "migrate", help="export/import durable run migration packages")
    migrate_sub = p.add_subparsers(dest="migrate_command", required=True)
    export = migrate_sub.add_parser(
        "export", help="export a run, offline queue and optional Git changes")
    export.add_argument("--state", required=True,
                        help="explicit source BRIDGE_STATE_DIR (never implicit)")
    export.add_argument("--run-id", required=True)
    export.add_argument("--out", required=True,
                        help="explicit migration package JSON path")
    export.add_argument("--repo", default="")
    export.add_argument("--request-id", dest="migrate_request_id", default="")
    export.add_argument("--no-git", action="store_true")
    export.add_argument("--force", action="store_true")
    imp = migrate_sub.add_parser(
        "import", help="import into an explicit target state and repository")
    imp.add_argument("--state", required=True,
                     help="explicit target BRIDGE_STATE_DIR (never implicit)")
    imp.add_argument("--package", required=True)
    imp.add_argument("--repo", default="")
    imp.add_argument("--request-id", dest="migrate_request_id", default="")

    args = parser.parse_args()
    if args.command == "migrate":
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        if root not in sys.path:
            sys.path.insert(0, root)
        import machine_migration
        try:
            if args.migrate_command == "export":
                result = machine_migration.export_migration_package(
                    args.state,
                    args.run_id,
                    args.out,
                    repo_path=args.repo,
                    include_git=not args.no_git,
                    request_id=(
                        args.migrate_request_id or args.request_id or ""),
                    force=args.force,
                )
            else:
                result = machine_migration.import_migration_package(
                    args.state,
                    args.package,
                    repo_path=args.repo,
                    request_id=(
                        args.migrate_request_id or args.request_id or ""),
                )
        except machine_migration.MigrationError as exc:
            print(json.dumps(
                exc.public(), ensure_ascii=False, indent=2), file=sys.stderr)
            return 1
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    if not args.token:
        raise SystemExit("--token or AO_ORCH_TOKEN is required")

    cmd = args.command
    if cmd == "run":
        cmd = "run-" + args.run_command
    elif cmd == "host":
        cmd = "host-" + {
            "list": "list",
            "show": "show",
            "config": "config",
            "pair": "pair",
            "pair-status": "pair-status",
            "pairing-code": "pairing-code",
            "devices": "device-list",
            "approve": "device-approve",
            "revoke": "device-revoke",
            "remove": "remove",
        }[args.host_command]
    elif cmd == "project":
        cmd = "project-setup-" + (
            "list" if args.project_command == "setups" else "set")
    explicit_run = args.run or ""
    target_run = (getattr(args, "run_id", "") or
                  getattr(args, "target_run", "") or "")
    if cmd in ("run-use", "run-remove") and not target_run:
        target_run = explicit_run
    if cmd == "run-show" and not target_run:
        target_run = explicit_run or _resolve_current_run(args)
    if cmd in (
            "run-list", "run-current", "run-use", "run-show", "run-remove",
            "host-list", "host-show", "host-config", "host-pair",
            "host-pair-status", "host-pairing-code", "host-device-list",
            "host-device-approve", "host-device-revoke", "host-remove",
            "project-setup-list", "project-setup-set"):
        scope_run = explicit_run or "_"
    else:
        scope_run = explicit_run
        if not scope_run:
            scope_run = _resolve_current_run(args) or DEFAULT_RUN
        if not scope_run:
            raise SystemExit("--run or AO_ORCH_RUN is required")
    if cmd in ("run-use", "run-show", "run-remove") and not target_run:
        raise SystemExit("run id is required (positional or --id)")

    if cmd.startswith("host-"):
        action = cmd
        if cmd == "host-list":
            payload = {}
        elif cmd == "host-show":
            payload = {"hostId": args.host}
        elif cmd == "host-config":
            payload = {}
            if args.enable and args.disable:
                raise SystemExit("--enable and --disable are mutually exclusive")
            if args.enable:
                payload["enabled"] = True
            elif args.disable:
                payload["enabled"] = False
            if args.name:
                payload["name"] = args.name
            if args.environment:
                payload["environment"] = args.environment
            if args.transport:
                payload["transport"] = args.transport
            if args.endpoint:
                payload["endpoint"] = args.endpoint
            if args.ssh_command:
                payload["command"] = args.ssh_command
            if args.timeout is not None:
                payload["timeout"] = args.timeout
        elif cmd == "host-pairing-code":
            payload = {}
            if args.scopes:
                payload["allowedScopes"] = [
                    item.strip() for item in args.scopes.split(",")
                    if item.strip()]
            if args.ttl is not None:
                payload["expiresIn"] = args.ttl
            if args.transport:
                payload["transport"] = args.transport
            if args.endpoint:
                payload["endpoint"] = args.endpoint
            if args.ssh_command:
                payload["command"] = args.ssh_command
        elif cmd == "host-pair":
            payload = {
                "requestedScope": args.scope,
                "deviceName": args.name,
            }
            if args.uri:
                payload["qrPayload"] = args.uri
            else:
                if not args.code:
                    raise SystemExit("--uri or --code is required")
                payload.update({
                    "code": args.code,
                    "hostId": args.host_id,
                    "hostName": args.host_name,
                    "transport": args.transport or "lan",
                    "endpoint": args.endpoint,
                })
                if args.ssh_command:
                    payload["command"] = args.ssh_command
        elif cmd == "host-pair-status":
            payload = {"pairingId": args.pairing_id}
        elif cmd == "host-device-list":
            payload = {}
        elif cmd == "host-device-approve":
            payload = {"deviceId": args.device}
            if args.scope:
                payload["scope"] = args.scope
        elif cmd == "host-device-revoke":
            payload = {"deviceId": args.device, "reason": args.reason}
        elif cmd == "host-remove":
            payload = {"hostId": args.host}
        else:
            raise SystemExit("unsupported host command: " + cmd)
    elif cmd in ("project-setup-list", "project-setup-set"):
        action = cmd
        if cmd == "project-setup-list":
            payload = {"projectId": args.project, "hostId": args.host}
        else:
            payload = {
                "projectId": args.project,
                "hostId": args.host,
                "command": args.setup_command,
                "mode": args.mode,
                "path": args.path,
            }
    elif cmd == "task-add":
        spec = args.spec
        if args.spec_file:
            try:
                spec = sys.stdin.read() if args.spec_file == "-" else open(
                    args.spec_file, "r", encoding="utf-8").read()
            except OSError as exc:
                raise SystemExit("could not read spec file: %s" % exc)
        raw_deps = (args.deps or "").strip()
        if raw_deps.startswith("["):
            try:
                deps = [str(x).strip() for x in json.loads(raw_deps) if str(x).strip()]
            except ValueError:
                raise SystemExit("--deps must be a JSON array or comma-separated ids")
        else:
            deps = [x.strip() for x in raw_deps.split(",") if x.strip()]
        payload = {"title": args.title, "spec": spec, "deps": deps}
        if args.parent:
            payload["parent"] = args.parent
        for arg, key in (
                ("model", "model"), ("effort", "effort"),
                ("provider_id", "providerId"),
                ("base_branch", "baseBranch"),
                ("setup_command", "setupCommand"),
                ("setup_mode", "setupMode"),
                ("readiness_command", "readinessCommand")):
            if getattr(args, arg):
                payload[key] = getattr(args, arg)
        if getattr(args, "readiness_timeout", None) is not None:
            payload["readinessTimeout"] = args.readiness_timeout
        if getattr(args, "handoff_token_budget", None) is not None:
            payload["handoffTokenBudget"] = args.handoff_token_budget
        if args.auto_release_at is not None:
            payload["autoReleaseAt"] = args.auto_release_at
        if args.auto_release_seconds is not None:
            payload["autoReleaseSeconds"] = args.auto_release_seconds
        action = "task-add"
    elif cmd == "task-cancel":
        payload, action = {"taskId": args.task, "reason": args.reason}, "task-cancel"
    elif cmd == "task-list":
        payload = {"ready": bool(args.ready), "brief": bool(args.brief)}
        action = "task-list"
    elif cmd == "task-update":
        payload = {"taskId": args.task}
        if args.status:
            payload["status"] = args.status
        if args.result is not None:
            payload["result"] = args.result
        if args.note is not None:
            payload["note"] = args.note
        if args.dispatch:
            payload["dispatchId"] = args.dispatch
        if args.auto_release_at is not None:
            payload["autoReleaseAt"] = args.auto_release_at
        if args.auto_release_seconds is not None:
            payload["autoReleaseSeconds"] = args.auto_release_seconds
        if args.no_auto_release:
            payload["autoReleaseSeconds"] = 0
        action = "task-update"
    elif cmd == "request-show":
        payload = {"requestId": args.request_id_query or getattr(args, "request_id", "")}
        action = "request-show"
    elif cmd == "run-list":
        payload = {"removed": bool(args.removed)}
        action = "run-list"
    elif cmd == "run-current":
        payload, action = {}, "run-current"
    elif cmd == "run-use":
        payload = {"runId": target_run}
        action = "run-use"
    elif cmd == "run-show":
        payload = {"runId": target_run, "removed": bool(args.removed)}
        action = "run-show"
    elif cmd == "run-remove":
        payload = {"runId": target_run}
        action = "run-remove"
    elif cmd == "run-update":
        payload = {}
        for arg, key in (
                ("provider_id", "providerId"), ("model", "model"),
                ("effort", "effort"),
                ("coordinator_provider", "coordinatorProviderId"),
                ("coordinator_model", "coordinatorModel"),
                ("coordinator_effort", "coordinatorEffort")):
            if getattr(args, arg):
                payload[key] = getattr(args, arg)
        if args.handoff_token_budget is not None:
            payload["handoffTokenBudget"] = args.handoff_token_budget
        if args.auto_release_at is not None:
            payload["autoReleaseAt"] = args.auto_release_at
        if args.auto_release_seconds is not None:
            payload["autoReleaseSeconds"] = args.auto_release_seconds
        if args.no_auto_release:
            payload["autoReleaseSeconds"] = 0
        action = "run-update"
    elif cmd == "state":
        payload, action = {}, "state"
    elif cmd == "inbox":
        payload, action = _mailbox_filters(args), "inbox"
    elif cmd == "mailbox":
        payload, action = _mailbox_filters(args), "mailbox"
    elif cmd == "mark-read":
        message_id = args.message or args.message_id
        selectors = sum([
            int(bool(message_id)), int(bool(args.thread)), int(bool(args.all))])
        if selectors != 1:
            raise SystemExit(
                "mark-read requires exactly one of --message <id>, "
                "--thread <threadId>, or --all")
        payload = {}
        if message_id:
            payload["messageId"] = message_id
        elif args.thread:
            payload["threadId"] = args.thread
        else:
            payload["all"] = True
        action = "mark-read"
    elif cmd == "gate-create":
        payload = {"taskId": args.task, "question": args.question,
                   "options": [x.strip() for x in args.options.split(",") if x.strip()]}
        action = "gate-create"
    elif cmd == "gate-list":
        payload, action = {}, "gate-list"
    elif cmd == "gate-resolve":
        payload = {"gateId": args.gate, "resolution": args.resolution}
        action = "gate-resolve"
    elif cmd == "dispatch":
        payload = {"taskId": args.task, "agentName": args.agent_name,
                   "agentCmd": args.agent_cmd}
        payload.update(_optional_dispatch_fields(args))
        action = "dispatch"
    elif cmd == "start-group":
        raw_specs = args.specs
        if args.specs_file:
            try:
                raw_specs = (
                    sys.stdin.read() if args.specs_file == "-" else
                    open(args.specs_file, "r", encoding="utf-8").read())
            except OSError as exc:
                raise SystemExit("could not read specs file: %s" % exc)
        task_ids = list(args.task) + _parse_task_ids(args.tasks)
        if raw_specs:
            if task_ids:
                raise SystemExit(
                    "--specs cannot be combined with --task or --tasks")
            try:
                items = json.loads(raw_specs)
            except ValueError as exc:
                raise SystemExit("--specs must be valid JSON: %s" % exc)
            if not isinstance(items, list) or not all(
                    isinstance(item, dict) and
                    str(item.get("taskId") or "").strip()
                    for item in items):
                raise SystemExit(
                    "--specs must be a JSON array of objects with taskId")
        else:
            items = task_ids
        if len(items) < 2 or len(items) > 4:
            raise SystemExit("start-group requires 2-4 task ids/specs")
        payload = _optional_dispatch_fields(args)
        payload["tasks"] = items
        action = "start-group"
    elif cmd == "agent-list":
        payload = {"agent": args.agent, "refresh": bool(args.refresh)}
        action = "agent-list"
    elif cmd == "workspace-list":
        payload, action = {}, "workspace-list"
    elif cmd == "workspace-add":
        payload = {"path": args.path, "name": args.name,
                   "projectMode": args.project_mode}
        action = "workspace-add"
    elif cmd == "accept":
        payload = {"taskId": args.task, "dispatchId": args.dispatch}
        action = "accept"
    elif cmd == "retry":
        payload = {"taskId": args.task}
        if args.agent_name:
            payload["agentName"] = args.agent_name
        if args.agent_cmd:
            payload["agentCmd"] = args.agent_cmd
        payload.update(_optional_dispatch_fields(args))
        if args.instruction:
            payload["instruction"] = args.instruction
            payload["newInstruction"] = args.instruction
        action = "retry"
    elif cmd == "stop":
        payload, action = {"dispatchId": args.dispatch}, "stop"
    elif cmd in ("worker-release", "release"):
        payload = {"dispatchId": args.dispatch, "reason": args.reason}
        action = "worker-release"
    elif cmd in ("worker-abandon", "abandon"):
        payload = {"dispatchId": args.dispatch, "reason": args.reason}
        action = "worker-abandon"
    elif cmd in ("worker-keep-open", "keep-open"):
        payload = {
            "dispatchId": args.dispatch,
            "keepOpen": not bool(args.off),
        }
        if args.auto_release_at is not None:
            payload["autoReleaseAt"] = args.auto_release_at
        if args.auto_release_seconds is not None:
            payload["autoReleaseSeconds"] = args.auto_release_seconds
        action = "worker-keep-open"
    elif cmd in ("worker-list", "resources"):
        payload = {
            "includeRemote": True if args.include_remote else None,
            "state": args.state,
        }
        if payload["includeRemote"] is None:
            payload.pop("includeRemote")
        if not payload["state"]:
            payload.pop("state")
        action = "worker-list" if cmd == "worker-list" else "resource-list"
    elif cmd == "worker-show":
        payload, action = {"dispatchId": args.dispatch}, "worker-show"
    elif cmd == "worker-read":
        payload = {"dispatchId": args.dispatch, "cursor": args.cursor,
                   "limit": args.limit}
        action = "worker-read"
    elif cmd == "send":
        if args.route and (args.target or args.dispatch):
            raise SystemExit(
                "--route cannot be combined with --target or --dispatch")
        route = args.route
        if route.strip().startswith("{"):
            try:
                route = json.loads(route)
            except ValueError as exc:
                raise SystemExit("--route JSON must be valid: %s" % exc)
            if not isinstance(route, dict):
                raise SystemExit("--route JSON must be an object")
        target = args.target or args.dispatch
        dispatch_id = args.dispatch
        if (not args.route and not args.target and target and
                _looks_like_route(target)):
            target = target.strip()
            dispatch_id = ""
        if not target and not dispatch_id and not route:
            raise SystemExit("--dispatch, --target, or --route is required")
        mode = args.mode or ("interrupt" if args.interrupt else "immediate")
        payload = {"text": args.text, "mode": mode,
                   "interrupt": bool(args.interrupt)}
        if target:
            payload["target"] = target
        if dispatch_id:
            payload["dispatchId"] = dispatch_id
        if route:
            payload["route"] = route
        if args.priority:
            payload["priority"] = args.priority
        if args.thread_id:
            payload["threadId"] = args.thread_id
        if args.parent_message:
            payload["parentMessageId"] = args.parent_message
        if args.provider_id:
            payload["providerId"] = args.provider_id
        if args.model:
            payload["model"] = args.model
        if args.effort:
            payload["effort"] = args.effort
        if args.handoff_token_budget is not None:
            payload["handoffTokenBudget"] = args.handoff_token_budget
        action = "send"
    elif cmd == "queue-list":
        payload = {
            "target": args.target, "status": args.status,
            "threadId": args.thread_id, "priority": args.priority,
        }
        if args.unread:
            payload["unread"] = True
        action = "queue-list"
    elif cmd == "queue-edit":
        payload = {"messageId": args.message, "text": args.text}
        action = "queue-edit"
    elif cmd == "queue-cancel":
        payload = {"messageId": args.message, "reason": args.reason}
        action = "queue-cancel"
    elif cmd == "queue-send-now":
        payload = {"messageId": args.message}
        action = "queue-send-now"
    elif cmd == "handoff-list":
        payload = {"taskId": args.task, "dispatchId": args.dispatch}
        action = "handoff-list"
    elif cmd == "handoff-show":
        payload = {"handoffId": args.handoff_id}
        action = "handoff-show"
    elif cmd == "history-search":
        payload = {
            "query": args.query, "cursor": args.cursor,
            "limit": args.limit, "handoffId": args.handoff,
            "recordId": args.record, "maxChars": args.max_chars,
        }
        if args.offset is not None:
            payload["offset"] = args.offset
        action = "history-search"
    elif cmd == "say":
        payload, action = {"text": args.text}, "say"
    else:
        payload, action = {"summary": args.summary}, "finish"
    if getattr(args, "request_id", ""):
        payload["requestId"] = args.request_id
    if getattr(args, "source", ""):
        payload.setdefault("from", args.source)

    result = call(args.url, scope_run, args.token, action, payload)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
