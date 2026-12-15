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
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("task-add")
    p.add_argument("--title", required=True)
    p.add_argument("--spec", default="")
    p.add_argument("--deps", default="")

    sub.add_parser("task-list")
    sub.add_parser("inbox")

    p = sub.add_parser("dispatch")
    p.add_argument("--task", required=True)
    p.add_argument("--agent-name", default="")
    p.add_argument("--agent-cmd", default="")

    p = sub.add_parser("accept")
    p.add_argument("--task", required=True)
    p.add_argument("--dispatch", default="")

    p = sub.add_parser("retry")
    p.add_argument("--task", required=True)

    p = sub.add_parser("stop")
    p.add_argument("--dispatch", required=True)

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
        payload = {"title": args.title, "spec": args.spec,
                   "deps": [x.strip() for x in args.deps.split(",") if x.strip()]}
        action = "task-add"
    elif cmd == "task-list":
        payload, action = {}, "task-list"
    elif cmd == "inbox":
        payload, action = {}, "inbox"
    elif cmd == "dispatch":
        payload = {"taskId": args.task, "agentName": args.agent_name,
                   "agentCmd": args.agent_cmd}
        action = "dispatch"
    elif cmd == "accept":
        payload = {"taskId": args.task, "dispatchId": args.dispatch}
        action = "accept"
    elif cmd == "retry":
        payload, action = {"taskId": args.task}, "retry"
    elif cmd == "stop":
        payload, action = {"dispatchId": args.dispatch}, "stop"
    elif cmd == "say":
        payload, action = {"text": args.text}, "say"
    else:
        payload, action = {"summary": args.summary}, "finish"

    result = call(args.url, args.run, args.token, action, payload)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
