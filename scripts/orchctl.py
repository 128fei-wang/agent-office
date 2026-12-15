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


def main():
    parser = argparse.ArgumentParser(description="Agent Office coordinator CLI")
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--run", default=DEFAULT_RUN)
    parser.add_argument("--token", default=DEFAULT_TOKEN)
    parser.add_argument("--request-id", default="",
                        help="idempotency key; replaying the same id returns the original result")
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

    p = sub.add_parser("task-cancel")
    p.add_argument("--task", required=True)
    p.add_argument("--reason", default="")

    p = sub.add_parser("task-list")
    p.add_argument("--ready", action="store_true")
    p.add_argument("--brief", action="store_true")

    p = sub.add_parser("task-update")
    p.add_argument("--task", required=True)
    p.add_argument("--status", default="")
    p.add_argument("--result", default=None)
    p.add_argument("--note", default=None)
    p.add_argument("--dispatch", default="")

    p = sub.add_parser("request-show")
    p.add_argument("--id", dest="request_id_query", default="")

    sub.add_parser("run-current")
    sub.add_parser("state")
    sub.add_parser("inbox")

    p = sub.add_parser("gate-create")
    p.add_argument("--task", required=True)
    p.add_argument("--question", required=True)
    p.add_argument("--options", default="")

    sub.add_parser("gate-list")

    p = sub.add_parser("gate-resolve")
    p.add_argument("--gate", required=True)
    p.add_argument("--resolution", required=True)

    p = sub.add_parser("dispatch")
    p.add_argument("--task", required=True)
    p.add_argument("--agent-name", default="")
    p.add_argument("--agent-cmd", default="")
    p.add_argument("--permission-mode", default="",
                   choices=("supervised", "auto-edits", "auto", "full"))
    p.add_argument("--model", default="")
    p.add_argument("--effort", default="")
    p.add_argument("--provider", "--provider-id", dest="provider_id", default="")
    p.add_argument("--base", default="")
    p.add_argument("--base-branch", default="")
    p.add_argument("--setup-command", default="")
    p.add_argument("--setup-mode", default="",
                   choices=("", "run", "inherit", "skip"))
    p.add_argument("--worktree-mode", default="",
                   choices=("", "new-top-level", "new-child", "reuse"))
    p.add_argument("--worktree", "--worktree-path", dest="worktree", default="")
    p.add_argument("--branch", default="")
    p.add_argument("--reuse-worktree", action="store_true")
    p.add_argument("--reuse-from-dispatch", default="")
    p.add_argument("--reuse-from-code-run", default="")
    p.add_argument("--parent-dispatch", default="")
    p.add_argument("--parent-worktree", default="")
    p.add_argument("--test-command", default="")

    p = sub.add_parser("accept")
    p.add_argument("--task", required=True)
    p.add_argument("--dispatch", default="")

    p = sub.add_parser("retry")
    p.add_argument("--task", required=True)

    p = sub.add_parser("stop")
    p.add_argument("--dispatch", required=True)

    sub.add_parser("worker-list")

    p = sub.add_parser("worker-show")
    p.add_argument("--dispatch", required=True)

    p = sub.add_parser("worker-read")
    p.add_argument("--dispatch", required=True)
    p.add_argument("--cursor", type=int, default=0)
    p.add_argument("--limit", type=int, default=40)

    p = sub.add_parser("send")
    p.add_argument("--dispatch", "--to", dest="dispatch", default="",
                   help="worker dispatch id, or use --target coordinator")
    p.add_argument("--target", default="",
                   help="coordinator or a dispatch id (defaults to --dispatch)")
    p.add_argument("--text", "--body", dest="text", required=True)
    p.add_argument("--mode", choices=("queue", "immediate", "interrupt"),
                   default="",
                   help="delivery mode: queue waits for the next turn; "
                        "immediate wakes coordinator or queues at the worker "
                        "boundary; interrupt stops and redispatches")
    p.add_argument("--interrupt", action="store_true",
                   help="legacy alias for --mode interrupt")

    p = sub.add_parser("queue-list",
                       help="list persisted queue messages for the run")
    p.add_argument("--target", default="",
                   help="coordinator or dispatch id")
    p.add_argument("--status", default="",
                   choices=("", "queued", "delivering", "delivered",
                            "cancelled", "failed"))

    p = sub.add_parser("queue-edit", help="edit a queued message before delivery")
    p.add_argument("--message", "--id", dest="message", required=True)
    p.add_argument("--text", required=True)

    p = sub.add_parser("queue-cancel",
                       help="withdraw an undelivered queued message")
    p.add_argument("--message", "--id", dest="message", required=True)
    p.add_argument("--reason", default="")

    p = sub.add_parser("queue-send-now",
                       help="deliver a queued message at the next safe boundary")
    p.add_argument("--message", "--id", dest="message", required=True)

    p = sub.add_parser("say")
    p.add_argument("--text", required=True)

    p = sub.add_parser("finish")
    p.add_argument("--summary", default="")

    args = parser.parse_args()
    if not args.run:
        raise SystemExit("--run or AO_ORCH_RUN is required")
    if not args.token:
        raise SystemExit("--token or AO_ORCH_TOKEN is required")

    cmd = args.command
    if cmd == "task-add":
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
        for arg, key in (
                ("model", "model"), ("effort", "effort"),
                ("provider_id", "providerId"),
                ("base_branch", "baseBranch"),
                ("setup_command", "setupCommand"),
                ("setup_mode", "setupMode")):
            if getattr(args, arg):
                payload[key] = getattr(args, arg)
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
        action = "task-update"
    elif cmd == "request-show":
        payload = {"requestId": args.request_id_query or getattr(args, "request_id", "")}
        action = "request-show"
    elif cmd == "run-current":
        payload, action = {}, "run-current"
    elif cmd == "state":
        payload, action = {}, "state"
    elif cmd == "inbox":
        payload, action = {}, "inbox"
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
        for arg, key in (
                ("permission_mode", "permissionMode"),
                ("model", "model"), ("effort", "effort"),
                ("provider_id", "providerId"),
                ("base", "base"), ("base_branch", "baseBranch"),
                ("setup_command", "setupCommand"),
                ("setup_mode", "setupMode"),
                ("worktree_mode", "worktreeMode"),
                ("worktree", "worktree"), ("branch", "branch"),
                ("reuse_from_dispatch", "reuseFromDispatchId"),
                ("reuse_from_code_run", "reuseFromCodeRunId"),
                ("parent_dispatch", "parentDispatchId"),
                ("parent_worktree", "parentWorktree"),
                ("test_command", "testCommand")):
            if getattr(args, arg):
                payload[key] = getattr(args, arg)
        if args.reuse_worktree:
            payload["reuseWorktree"] = True
        action = "dispatch"
    elif cmd == "accept":
        payload = {"taskId": args.task, "dispatchId": args.dispatch}
        action = "accept"
    elif cmd == "retry":
        payload, action = {"taskId": args.task}, "retry"
    elif cmd == "stop":
        payload, action = {"dispatchId": args.dispatch}, "stop"
    elif cmd == "worker-list":
        payload, action = {}, "worker-list"
    elif cmd == "worker-show":
        payload, action = {"dispatchId": args.dispatch}, "worker-show"
    elif cmd == "worker-read":
        payload = {"dispatchId": args.dispatch, "cursor": args.cursor,
                   "limit": args.limit}
        action = "worker-read"
    elif cmd == "send":
        target = args.target or args.dispatch
        if not target:
            raise SystemExit("--dispatch or --target is required")
        mode = args.mode or ("interrupt" if args.interrupt else "immediate")
        payload = {"target": target, "dispatchId": args.dispatch,
                   "text": args.text, "mode": mode,
                   "interrupt": bool(args.interrupt)}
        action = "send"
    elif cmd == "queue-list":
        payload = {"target": args.target, "status": args.status}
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
    elif cmd == "say":
        payload, action = {"text": args.text}, "say"
    else:
        payload, action = {"summary": args.summary}, "finish"
    if getattr(args, "request_id", ""):
        payload["requestId"] = args.request_id

    result = call(args.url, args.run, args.token, action, payload)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
