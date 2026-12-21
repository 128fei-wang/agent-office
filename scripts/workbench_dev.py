#!/usr/bin/env python3
"""Development dogfooding CLI for driving the local Agent Office workbench.

This helper is repo tooling for the v1.93-v1.98 development cycle (see
docs/workbench/README.md). It talks only to the local loopback bridge using the
browser-session token from ``$BRIDGE_STATE_DIR/browser-session.token`` (default
``~/.agent-office``) and never prints the token.

Examples:
  python3 scripts/workbench_dev.py health
  python3 scripts/workbench_dev.py add-workspace /path/to/agent-office --name "Agent Office"
  python3 scripts/workbench_dev.py new-session ws-xxxx --agent claude --title "Agent Office 开发主会话"
  python3 scripts/workbench_dev.py dispatch <sessionId> --task-file docs/workbench/tasks/v1.93/T93-1_session_context.md --agent claude --base-branch feature/v1.93-session-quick-ask
  python3 scripts/workbench_dev.py list <sessionId>
  python3 scripts/workbench_dev.py show <sessionId> <dispatchId>
  python3 scripts/workbench_dev.py accept <taskId> [--dispatch <dispatchId>]
  python3 scripts/workbench_dev.py gates <sessionId>
  python3 scripts/workbench_dev.py answer <gateId> "批准"
  python3 scripts/workbench_dev.py stop <dispatchId>
  python3 scripts/workbench_dev.py retry <dispatchId> --feedback "请补测试"
"""
import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_URL = os.environ.get("AO_BRIDGE_URL") or "http://127.0.0.1:8787"
MAX_SPEC_CHARS = 8000
TASK_HEADING = re.compile(r"^#\s+(T[\w.-]+)\s*[·:：\-—]?\s*(.*)$")


def state_dir():
    return Path(os.environ.get("BRIDGE_STATE_DIR") or (Path.home() / ".agent-office")).expanduser()


def browser_token():
    path = state_dir() / "browser-session.token"
    try:
        token = path.read_text(encoding="utf-8").strip()
    except OSError:
        raise SystemExit("找不到浏览器会话令牌 %s（请先启动本机工作台）" % path)
    if len(token) < 16:
        raise SystemExit("浏览器会话令牌无效：%s" % path)
    return token


def call(method, path, body=None, timeout=60.0, auth=True):
    url = DEFAULT_URL.rstrip("/") + path
    headers = {"Accept": "application/json"}
    if auth:
        headers["X-Agent-Office-Session"] = browser_token()
    data = None
    if method != "GET":
        data = json.dumps(body if body is not None else {}, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
            try:
                return resp.status, (json.loads(raw) if raw else {})
            except ValueError:
                return resp.status, {"raw": raw[:500]}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            payload = json.loads(raw)
        except ValueError:
            payload = {"error": raw[:800]}
        return exc.code, payload
    except urllib.error.URLError as exc:
        raise SystemExit("无法连接本机 bridge %s：%s" % (url, exc))


def _fail(prefix, status, payload):
    error = payload.get("error") if isinstance(payload, dict) else str(payload)
    code = payload.get("code") if isinstance(payload, dict) else ""
    detail = " [%s]" % code if code else ""
    print("%s（HTTP %s）%s：%s" % (prefix, status, detail, error), file=sys.stderr)
    extra = payload.get("details") if isinstance(payload, dict) else None
    if extra:
        print(json.dumps(extra, ensure_ascii=False, indent=2), file=sys.stderr)
    raise SystemExit(2)


def _print_json(payload):
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def cmd_health(args):
    status, payload = call("GET", "/health", auth=False, timeout=5)
    if status != 200:
        _fail("健康检查失败", status, payload)
    print("ok=%s version=%s bootId=%s" % (
        payload.get("ok"), payload.get("version"),
        str(payload.get("bootId") or "")[:8]))


def cmd_add_workspace(args):
    body = {"path": str(Path(args.path).expanduser().resolve()), "projectMode": args.mode}
    if args.name:
        body["name"] = args.name
    status, payload = call("POST", "/code/workspaces", body)
    if status not in (200, 201):
        _fail("添加工作区失败", status, payload)
    ws = payload.get("workspace") or {}
    print("workspaceId=%s name=%s path=%s base=%s" % (
        ws.get("id"), ws.get("name"), ws.get("path"), ws.get("base")))


def cmd_new_session(args):
    body = {
        "workspaceId": args.workspace_id,
        "agentKind": args.agent,
        "title": args.title,
        "permissionMode": args.permission_mode,
    }
    if args.model:
        body["model"] = args.model
    if args.effort:
        body["effort"] = args.effort
    if args.provider:
        body["providerId"] = args.provider
    status, payload = call("POST", "/agent-sessions", body, timeout=60)
    if status not in (200, 201):
        _fail("创建主会话失败", status, payload)
    session = payload.get("session") or {}
    print("sessionId=%s status=%s" % (session.get("id"), session.get("status")))


def cmd_sessions(args):
    status, payload = call("GET", "/agent-sessions?includeArchived=1")
    if status != 200:
        _fail("读取会话列表失败", status, payload)
    rows = payload.get("sessions") or []
    if args.json:
        _print_json(rows)
        return
    for row in rows:
        print("%s  %-10s %-9s %s  %s" % (
            row.get("id"), row.get("status"), row.get("agentKind"),
            row.get("workspaceId"), row.get("title")))


def task_meta(path):
    text = Path(path).read_text(encoding="utf-8")
    task_id = ""
    heading = ""
    for line in text.splitlines():
        match = TASK_HEADING.match(line.strip())
        if match:
            task_id = match.group(1)
            heading = match.group(2).strip()
            break
    if not task_id:
        task_id = Path(path).stem.split("_")[0]
    return task_id, heading, text


def cmd_dispatch(args):
    task_id, heading, spec = task_meta(args.task_file)
    title = args.title or ("%s · %s" % (task_id, heading) if heading else task_id)
    title = " ".join(title.split())[:120]
    spec_text = spec.strip()
    if len(spec_text) > MAX_SPEC_CHARS:
        raise SystemExit(
            "任务单 %s 有 %d 字符，超过工作台 spec 上限 %d；请精简任务单后再派工" % (
                args.task_file, len(spec_text), MAX_SPEC_CHARS))
    body = {
        "title": title,
        "spec": spec_text,
        "agentKind": args.agent,
        "permissionMode": args.permission_mode,
        "baseBranch": args.base_branch,
        "concurrency": args.concurrency,
    }
    if args.model:
        body["model"] = args.model
    if args.effort:
        body["effort"] = args.effort
    if args.allow_empty_diff:
        body["allowEmptyDiff"] = True
    status, payload = call(
        "POST", "/agent-sessions/%s/workers" % args.session_id, body, timeout=180)
    if status not in (200, 201):
        _fail("派工失败", status, payload)
    run = payload.get("run") or {}
    task = payload.get("task") or {}
    dispatch = payload.get("dispatch") or {}
    code_run = payload.get("codeRun") or {}
    print("title=%s" % title)
    print("runId=%s taskId=%s dispatchId=%s" % (
        run.get("id"), task.get("id"), dispatch.get("id")))
    print("codeRunId=%s status=%s branch=%s" % (
        code_run.get("id"), code_run.get("status") or dispatch.get("status"),
        code_run.get("branch") or ""))


def cmd_list(args):
    status, payload = call("GET", "/agent-sessions/%s/workers" % args.session_id, timeout=30)
    if status != 200:
        _fail("读取 Worker 列表失败", status, payload)
    if args.json:
        _print_json(payload)
        return
    workers = payload.get("workers") or []
    summary = payload.get("summary") or {}
    print("workers=%d summary=%s" % (len(workers), json.dumps(summary, ensure_ascii=False)))
    for row in workers:
        gate = "gate" if row.get("gateOpen") or row.get("openGateCount") else "    "
        print("%s %-13s %-9s %-10s %s  %s" % (
            row.get("dispatchId") or "-", str(row.get("status") or "-")[:13],
            str(row.get("taskId") or "-")[:9], gate,
            str(row.get("agentName") or "")[:10], str(row.get("title") or "")[:60]))


def cmd_show(args):
    status, payload = call(
        "GET", "/agent-sessions/%s/workers/%s" % (args.session_id, args.dispatch_id),
        timeout=30)
    if status != 200:
        _fail("读取 Worker 详情失败", status, payload)
    worker = payload.get("worker") or payload
    print("title=%s" % worker.get("title"))
    print("dispatchId=%s status=%s taskStatus=%s" % (
        worker.get("dispatchId"), worker.get("status"), worker.get("taskStatus")))
    code_run = worker.get("codeRun") or {}
    if code_run:
        print("codeRun: id=%s status=%s branch=%s" % (
            code_run.get("id"), code_run.get("status"), code_run.get("branch")))
    print("errors=%s" % (worker.get("error") or worker.get("failedStage") or "-"))
    print("diffStat=%s" % (worker.get("diffStat") or "-"))
    files = worker.get("changedFiles") or []
    if files:
        print("changedFiles=%s" % ", ".join(str(item) for item in files[:20]))
    print("tests=%s" % ((worker.get("tests") or "-")[:500]))
    gates = worker.get("gates") or []
    for gate in gates:
        print("gate %s: %s | options=%s" % (
            gate.get("id"), gate.get("question"), gate.get("options")))
    tail = worker.get("outputTail") or ""
    if tail:
        print("--- outputTail ---")
        print(tail[-2000:])


def cmd_accept(args):
    body = {"dispatchId": args.dispatch} if args.dispatch else {}
    status, payload = call(
        "POST", "/orchestration/tasks/%s/accept" % args.task_id, body, timeout=180)
    if status not in (200, 201):
        _fail("验收失败", status, payload)
    print("task=%s status=%s mergedToBase=%s mergeCommit=%s" % (
        args.task_id, (payload.get("task") or {}).get("status"),
        payload.get("mergedToBase"), payload.get("mergeCommit")))
    if not payload.get("mergedToBase"):
        print("注意：任务已验收但未合入，请查看 baseMerge：%s" % json.dumps(
            payload.get("baseMerge") or {}, ensure_ascii=False))


def cmd_stop(args):
    status, payload = call(
        "POST", "/orchestration/dispatches/%s/stop" % args.dispatch_id, {}, timeout=60)
    if status not in (200, 201):
        _fail("停止失败", status, payload)
    print("dispatchId=%s stopped=%s" % (args.dispatch_id, payload.get("stopped", True)))


def cmd_retry(args):
    body = {}
    if args.feedback:
        body["instruction"] = args.feedback
    status, payload = call(
        "POST", "/orchestration/dispatches/%s/retry" % args.dispatch_id, body, timeout=120)
    if status not in (200, 201):
        _fail("重试失败", status, payload)
    dispatch = payload.get("dispatch") or {}
    print("newDispatchId=%s status=%s" % (dispatch.get("id"), dispatch.get("status")))


def cmd_gates(args):
    status, payload = call("GET", "/agent-sessions/%s/workers" % args.session_id, timeout=30)
    if status != 200:
        _fail("读取 Gate 列表失败", status, payload)
    gates = payload.get("gates") or []
    for gate in gates:
        print("%s  task=%s  %s  options=%s" % (
            gate.get("id"), gate.get("taskId"), gate.get("question"),
            gate.get("options")))


def cmd_answer(args):
    status, payload = call(
        "POST", "/orchestration/gates/%s/resolve" % args.gate_id,
        {"resolution": args.resolution}, timeout=30)
    if status not in (200, 201):
        _fail("回答 Gate 失败", status, payload)
    print("gate=%s resolved" % args.gate_id)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Agent Office 工作台开发辅助 CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("health", help="查看本机工作台版本与健康")
    p.set_defaults(func=cmd_health)

    p = sub.add_parser("add-workspace", help="把本地仓库添加为工作区")
    p.add_argument("path")
    p.add_argument("--name", default="")
    p.add_argument("--mode", default="git", choices=("git", "folder"))
    p.set_defaults(func=cmd_add_workspace)

    p = sub.add_parser("new-session", help="创建开发主会话")
    p.add_argument("workspace_id")
    p.add_argument("--agent", default="claude")
    p.add_argument("--title", required=True)
    p.add_argument("--model", default="")
    p.add_argument("--effort", default="")
    p.add_argument("--permission-mode", default="auto-edits",
                   choices=("supervised", "auto-edits", "auto", "full"))
    p.add_argument("--provider", default="")
    p.set_defaults(func=cmd_new_session)

    p = sub.add_parser("sessions", help="列出主会话")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_sessions)

    p = sub.add_parser("dispatch", help="从任务单派一个 Worker")
    p.add_argument("session_id")
    p.add_argument("--task-file", required=True)
    p.add_argument("--agent", default="claude")
    p.add_argument("--base-branch", required=True)
    p.add_argument("--title", default="")
    p.add_argument("--model", default="")
    p.add_argument("--effort", default="")
    p.add_argument("--permission-mode", default="auto-edits",
                   choices=("supervised", "auto-edits", "auto", "full"))
    p.add_argument("--concurrency", type=int, default=1)
    p.add_argument("--allow-empty-diff", action="store_true")
    p.set_defaults(func=cmd_dispatch)

    p = sub.add_parser("list", help="列出会话绑定的 Worker")
    p.add_argument("session_id")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_list)

    p = sub.add_parser("show", help="查看 Worker 详情摘要")
    p.add_argument("session_id")
    p.add_argument("dispatch_id")
    p.set_defaults(func=cmd_show)

    p = sub.add_parser("accept", help="验收并合入任务")
    p.add_argument("task_id")
    p.add_argument("--dispatch", default="")
    p.set_defaults(func=cmd_accept)

    p = sub.add_parser("stop", help="停止 Worker")
    p.add_argument("dispatch_id")
    p.set_defaults(func=cmd_stop)

    p = sub.add_parser("retry", help="重试 Worker")
    p.add_argument("dispatch_id")
    p.add_argument("--feedback", default="")
    p.set_defaults(func=cmd_retry)

    p = sub.add_parser("gates", help="列出会话里待回答的 Gate")
    p.add_argument("session_id")
    p.set_defaults(func=cmd_gates)

    p = sub.add_parser("answer", help="回答一个 Gate")
    p.add_argument("gate_id")
    p.add_argument("resolution")
    p.set_defaults(func=cmd_answer)

    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
