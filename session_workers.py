"""Session-scoped worker views and direct dispatch for main sessions (v1.89).

The module is intentionally free of bridge imports: bridge/agent_chat inject
callbacks through ``agent_chat.configure(session_worker_hooks=...)`` so the
existing orchestration validation, worker start, event parsing and liveness
logic stay in one place.
"""
import json
import re
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

DISPATCH_ACTIVE = ("queued", "starting", "running")
DISPATCH_TERMINAL = ("completed", "failed", "stopped", "superseded")
PERMISSION_MODES = ("supervised", "auto-edits", "auto", "full")
DEFAULT_PERMISSION_MODE = "auto-edits"
MAX_EVENT_TEXT = 8000
MAX_LIST_OUTPUT = 2000
MAX_DETAIL_OUTPUT = 8000
AGENT_PROVIDER = {"claude": "anthropic", "codex": "openai"}


class WorkerError(RuntimeError):
    def __init__(self, message: str, code: str = "worker_error",
                 status: int = 400) -> None:
        super().__init__(str(message))
        self.code = str(code or "worker_error")
        self.status = int(status or 400)


def _text(value: Any, limit: int = 4000) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        value = str(value)
    return value.strip()[:limit]


def _clip_value(value: Any, depth: int = 0) -> Any:
    """Keep JSON shape while bounding every string and nesting depth."""
    if depth > 6:
        return _text(value, 500)
    if isinstance(value, str):
        return value[:MAX_EVENT_TEXT]
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    if isinstance(value, list):
        return [_clip_value(item, depth + 1) for item in value[:50]]
    if isinstance(value, dict):
        out: Dict[str, Any] = {}
        for index, (key, item) in enumerate(value.items()):
            if index >= 60:
                break
            out[str(key)[:80]] = _clip_value(item, depth + 1)
        return out
    return _text(value, 500)


def _sanitize_event(event: Any) -> Dict[str, Any]:
    if isinstance(event, dict):
        return _clip_value(event, 0)
    return {"kind": "text", "text": _clip_value(event)}


def _sanitize_events(events: Any) -> List[Dict[str, Any]]:
    if not isinstance(events, list):
        return []
    return [_sanitize_event(row) for row in events]


def _diff_files(diff_text: Any, limit: int = 50) -> List[str]:
    files: List[str] = []
    for line in str(diff_text or "").splitlines():
        match = re.match(r"^diff --git a/(.+?) b/(.+)$", line)
        if not match:
            continue
        path = match.group(2).strip()
        if path and path not in files:
            files.append(path)
        if len(files) >= limit:
            break
    return files


def _parse_iso(value: Any) -> Optional[datetime]:
    text = _text(value, 80)
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _elapsed_ms(started: Any, ended: Any = "") -> int:
    start = _parse_iso(started)
    if not start:
        return 0
    end = _parse_iso(ended) or datetime.now(timezone.utc)
    try:
        return max(0, int((end - start).total_seconds() * 1000))
    except Exception:
        return 0


def _public_gate(gate: Any) -> Dict[str, Any]:
    row = gate if isinstance(gate, dict) else {}
    options: List[str] = []
    for item in row.get("options") or []:
        text = _text(item, 200)
        if text:
            options.append(text)
        if len(options) >= 10:
            break
    return {
        "id": _text(row.get("id"), 80),
        "kind": _text(row.get("kind"), 40) or "question",
        "question": _text(row.get("question"), 2000),
        "options": options,
        "status": _text(row.get("status"), 40) or "open",
        "taskId": _text(row.get("taskId"), 80),
        "dispatchId": _text(row.get("dispatchId"), 80),
        "agentName": _text(row.get("agentName"), 80),
        "createdAt": _text(row.get("createdAt"), 80),
        "resolvedAt": _text(row.get("resolvedAt"), 80),
        "resolution": _text(row.get("resolution"), 1000),
    }


def _hooks_store(hooks: Dict[str, Any]) -> Any:
    getter = hooks.get("orchestration") if isinstance(hooks, dict) else None
    if not callable(getter):
        raise WorkerError("编排服务暂不可用", "orchestration_unavailable", 503)
    store = getter()
    if store is None:
        raise WorkerError("编排服务暂不可用", "orchestration_unavailable", 503)
    return store


def _data_rows(store: Any, key: str) -> List[Dict[str, Any]]:
    data = getattr(store, "data", None)
    if not isinstance(data, dict):
        return []
    rows = data.get(key)
    return rows if isinstance(rows, list) else []


def _bound_runs(store: Any, session_id: str) -> List[Dict[str, Any]]:
    runs = [
        run for run in _data_rows(store, "runs")
        if _text(run.get("mainSessionId"), 120) == session_id
        and not run.get("removed")
    ]
    runs.sort(
        key=lambda row: str(row.get("updatedAt") or row.get("createdAt") or ""),
        reverse=True)
    return runs


def _run_ids(store: Any, session_id: str) -> List[str]:
    return [str(run.get("id") or "") for run in _bound_runs(store, session_id)]


def _gates_for_run(store: Any, run_id: str) -> List[Dict[str, Any]]:
    try:
        rows = store.list_gates(run_id)
    except Exception:
        rows = []
    return [row for row in (rows or []) if isinstance(row, dict)]


def _open_gates_for_task(gates: List[Dict[str, Any]], task_id: str,
                         dispatch_id: str = "") -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for gate in gates:
        if str(gate.get("status") or "") != "open":
            continue
        if _text(gate.get("taskId"), 80) != task_id:
            continue
        gate_dispatch = _text(gate.get("dispatchId"), 80)
        if dispatch_id and gate_dispatch and gate_dispatch != dispatch_id:
            continue
        out.append(_public_gate(gate))
    return out


def _latest_dispatch(dispatches: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not dispatches:
        return None

    def key(row: Dict[str, Any]) -> Tuple[str, int, str]:
        return (
            str(row.get("createdAt") or row.get("startedAt") or ""),
            int(row.get("attempt") or 0),
            str(row.get("id") or ""),
        )

    return sorted(dispatches, key=key)[-1]


def _tool_calls_preview(calls: Any, limit: int = 5) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    if not isinstance(calls, list):
        return out
    for call in calls[-limit:]:
        if not isinstance(call, dict):
            continue
        args = call.get("args")
        if isinstance(args, (dict, list)):
            try:
                args_text = json.dumps(args, ensure_ascii=False)
            except Exception:
                args_text = str(args)
        else:
            args_text = _text(args, 300)
        out.append({
            "id": _text(call.get("id"), 80),
            "tool": _text(call.get("tool"), 80) or "tool",
            "args": _clip_value(args if isinstance(args, (dict, list)) else args_text),
            "result": _text(call.get("result"), 400),
            "ok": bool(call.get("ok", True)),
            "at": _text(call.get("at"), 60),
        })
    return out


def _public_dispatch(store: Any, dispatch: Dict[str, Any],
                     include_diff: bool = False) -> Dict[str, Any]:
    public = getattr(store, "public_dispatch", None)
    if callable(public):
        try:
            row = public(dispatch, include_diff=include_diff)
            if isinstance(row, dict):
                return row
        except Exception:
            pass
    return dict(dispatch)


def _public_task(store: Any, task: Dict[str, Any]) -> Dict[str, Any]:
    public = getattr(store, "public_task", None)
    if callable(public):
        try:
            row = public(task)
            if isinstance(row, dict):
                return row
        except Exception:
            pass
    return dict(task)


def _public_run(store: Any, run: Dict[str, Any]) -> Dict[str, Any]:
    public = getattr(store, "public_run", None)
    if callable(public):
        try:
            row = public(run)
            if isinstance(row, dict):
                return row
        except Exception:
            pass
    return dict(run)


def _worker_row(store: Any, run: Dict[str, Any], task: Dict[str, Any],
                dispatch: Optional[Dict[str, Any]],
                gates: List[Dict[str, Any]]) -> Dict[str, Any]:
    task_id = _text(task.get("id"), 80)
    run_id = _text(run.get("id"), 80)
    spec = str(task.get("spec") or "")
    row: Dict[str, Any] = {
        "dispatchId": "",
        "runId": run_id,
        "runObjective": _text(run.get("objective"), 300),
        "taskId": task_id,
        "title": _text(task.get("title"), 300) or "任务",
        "specPreview": spec[:200],
        "agentName": _text(run.get("agentName"), 80) or "Worker",
        "status": "pending",
        "taskStatus": _text(task.get("status"), 40) or "pending",
        "attempt": 0,
        "createdAt": _text(task.get("createdAt"), 80),
        "startedAt": "",
        "endedAt": "",
        "elapsedMs": 0,
        "liveness": {"state": "unverifiable", "proof": "no_dispatch"},
        "waitingOnHuman": False,
        "gateOpen": bool(task.get("gateOpen")),
        "openGateCount": 0,
        "gates": [],
        "toolCount": 0,
        "toolCalls": [],
        "outputTail": "",
        "diffStat": "",
        "changedFiles": [],
        "tests": "",
        "error": "",
        "failedStage": "",
        "codeRunId": "",
        "retryOf": "",
        "circuitBroken": bool(task.get("circuitBroken")),
        "released": False,
        "releaseState": "",
        "reviewReady": False,
        "permissionMode": _text(task.get("permissionMode") or run.get("permissionMode"), 40),
        "model": _text(task.get("model") or run.get("model"), 200),
        "effort": _text(task.get("effort") or run.get("effort"), 20),
        "baseBranch": _text(task.get("baseBranch") or run.get("baseBranch"), 200),
    }
    if not dispatch:
        open_gates = _open_gates_for_task(gates, task_id)
        row["gates"] = open_gates
        row["openGateCount"] = len(open_gates)
        row["waitingOnHuman"] = bool(open_gates or row["gateOpen"])
        return row
    pub = _public_dispatch(store, dispatch, include_diff=False)
    status = _text(pub.get("status"), 40) or "queued"
    open_gates = _open_gates_for_task(gates, task_id, str(dispatch.get("id") or ""))
    task_status = _text(task.get("status"), 40) or "pending"
    dispatch_id = _text(dispatch.get("id"), 80)
    started_at = _text(pub.get("startedAt") or dispatch.get("startedAt"), 80)
    ended_at = _text(pub.get("endedAt") or dispatch.get("endedAt"), 80)
    if status in DISPATCH_TERMINAL and not ended_at:
        ended_at = _text(pub.get("updatedAt") or dispatch.get("updatedAt"), 80)
    created_at = _text(pub.get("createdAt") or dispatch.get("createdAt"), 80)
    acceptance = task_status == "done" or (
        _text(task.get("winnerDispatchId"), 80) == dispatch_id and task_status == "done")
    review_ready = bool(
        status == "completed" and not acceptance and task_status != "failed"
    ) or (task_status == "review" and status in DISPATCH_TERMINAL and status != "failed")
    output_tail = _text(
        dispatch.get("outputTail") or pub.get("outputTail") or
        pub.get("summary") or pub.get("error") or dispatch.get("error") or "",
        MAX_LIST_OUTPUT)
    row.update({
        "dispatchId": dispatch_id,
        "agentName": (
            _text(pub.get("agentName"), 80) or
            _text(run.get("agentName"), 80) or "Worker"),
        "status": status,
        "taskStatus": task_status,
        "attempt": int(pub.get("attempt") or dispatch.get("attempt") or 1),
        "createdAt": created_at or row["createdAt"],
        "startedAt": started_at,
        "endedAt": ended_at,
        "elapsedMs": _elapsed_ms(started_at or created_at, ended_at),
        "liveness": {
            "state": "live" if status in DISPATCH_ACTIVE else (
                "exited" if status in DISPATCH_TERMINAL else "unverifiable"),
            "proof": "dispatch_status",
        },
        "waitingOnHuman": bool(open_gates or task.get("gateOpen")),
        "gateOpen": bool(task.get("gateOpen")),
        "openGateCount": len(open_gates),
        "gates": open_gates,
        "toolCount": int(pub.get("toolCount") or len(pub.get("toolCalls") or []) or 0),
        "toolCalls": _tool_calls_preview(pub.get("toolCalls") or dispatch.get("toolCalls")),
        "outputTail": output_tail,
        "diffStat": _text(pub.get("diffStat") or dispatch.get("diffStat"), 300),
        "changedFiles": _diff_files(dispatch.get("diff") or "", 20),
        "tests": _text(dispatch.get("tests") or pub.get("tests"), 1000),
        "error": _text(pub.get("error") or dispatch.get("error"), 500),
        "failedStage": _text(pub.get("failedStage") or dispatch.get("failedStage"), 80),
        "codeRunId": _text(pub.get("codeRunId") or dispatch.get("codeRunId"), 80),
        "retryOf": _text(pub.get("retryOf") or dispatch.get("retryOf"), 80),
        "circuitBroken": bool(pub.get("circuitBroken") or task.get("circuitBroken")),
        "released": bool(pub.get("released") or dispatch.get("released")),
        "releaseState": _text(pub.get("releaseState") or dispatch.get("releaseState"), 40),
        "reviewReady": review_ready,
        "permissionMode": _text(pub.get("permissionMode"), 40) or row["permissionMode"],
        "model": _text(pub.get("model"), 200) or row["model"],
        "effort": _text(pub.get("effort"), 20) or row["effort"],
        "baseBranch": _text(pub.get("baseBranch"), 200) or row["baseBranch"],
        "queuePosition": int(pub.get("queuePosition") or 0),
        "queueReason": _text(pub.get("queueReason"), 80),
    })
    return row


def _worker_rank(row: Dict[str, Any]) -> int:
    if row.get("openGateCount") or (row.get("waitingOnHuman") and row["status"] not in DISPATCH_TERMINAL):
        return 0
    if row.get("reviewReady"):
        return 1
    if row.get("status") == "failed":
        return 2
    if row.get("status") in DISPATCH_ACTIVE:
        return 3
    if row.get("status") == "pending":
        return 3
    if row.get("status") == "completed":
        return 4
    return 5


def _sort_workers(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    ordered = sorted(rows, key=lambda row: str(row.get("createdAt") or ""), reverse=True)
    ordered.sort(key=_worker_rank)
    return ordered


def _summary(rows: List[Dict[str, Any]]) -> Dict[str, int]:
    summary = {
        "total": len(rows), "active": 0, "waiting": 0,
        "review": 0, "failed": 0, "done": 0,
    }
    for row in rows:
        status = str(row.get("status") or "")
        if row.get("openGateCount"):
            summary["waiting"] += 1
        if row.get("reviewReady"):
            summary["review"] += 1
        if status in DISPATCH_ACTIVE:
            summary["active"] += 1
        if status == "failed":
            summary["failed"] += 1
        if status == "completed" and not row.get("reviewReady"):
            summary["done"] += 1
    return summary


def _attach_live_activity(row: Dict[str, Any], dispatch: Optional[Dict[str, Any]],
                          hooks: Optional[Dict[str, Any]]) -> None:
    """Fill 最近活动 for active workers from their parsed live log events."""
    if not dispatch or row.get("toolCalls"):
        return
    if str(row.get("status") or "") not in DISPATCH_ACTIVE:
        return
    events_fn = hooks.get("worker_events") if isinstance(hooks, dict) else None
    if not callable(events_fn):
        return
    try:
        events = events_fn(dispatch) or []
    except Exception:
        return
    if not isinstance(events, list):
        return
    calls: List[Dict[str, Any]] = []
    tail_text = ""
    for item in events:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "")
        if kind == "tool":
            calls.append({
                "id": _text(item.get("id"), 80),
                "tool": _text(item.get("name"), 80) or "工具",
                "args": _text(item.get("command"), 300),
                "result": _text(item.get("output"), 400),
                "ok": str(item.get("status") or "") != "failed",
                "at": "",
            })
        elif kind == "text":
            tail_text = _text(item.get("text"), 2000)
    if calls:
        row["toolCount"] = max(int(row.get("toolCount") or 0), len(calls))
        row["toolCalls"] = _tool_calls_preview(calls, limit=5)
    if tail_text and not row.get("outputTail"):
        row["outputTail"] = tail_text


def list_workers(store: Any, session_id: str, hooks: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    session_id = _text(session_id, 120)
    runs = _bound_runs(store, session_id)
    run_rows: List[Dict[str, Any]] = []
    workers: List[Dict[str, Any]] = []
    open_gates: List[Dict[str, Any]] = []
    for run in runs:
        run_id = _text(run.get("id"), 80)
        tasks = [
            task for task in _data_rows(store, "tasks")
            if task.get("runId") == run_id and not task.get("removed")
        ]
        dispatches = [
            row for row in _data_rows(store, "dispatches")
            if row.get("runId") == run_id and not row.get("removed")
        ]
        gates = _gates_for_run(store, run_id)
        open_gates.extend(
            _public_gate(gate) for gate in gates
            if str(gate.get("status") or "") == "open")
        for task in tasks:
            task_id = _text(task.get("id"), 80)
            task_dispatches = [
                row for row in dispatches if row.get("taskId") == task_id
            ]
            latest = _latest_dispatch(task_dispatches)
            row = _worker_row(store, run, task, latest, gates)
            _attach_live_activity(row, latest, hooks)
            workers.append(row)
        run_rows.append({
            "id": run_id,
            "objective": _text(run.get("objective"), 300),
            "status": _text(run.get("status"), 40),
            "taskCount": len(tasks),
            "workers": len(tasks),
            "updatedAt": _text(run.get("updatedAt") or run.get("createdAt"), 80),
            "createdAt": _text(run.get("createdAt"), 80),
        })
    workers = _sort_workers(workers)
    return {
        "ok": True,
        "sessionId": session_id,
        "runs": run_rows,
        "workers": workers,
        "gates": open_gates,
        "summary": _summary(workers),
    }


def _find_dispatch(store: Any, session_id: str,
                   dispatch_id: str) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    dispatch_id = _text(dispatch_id, 80)
    if not dispatch_id:
        raise WorkerError("缺少 Worker 标识", "invalid_worker_request", 400)
    run_ids = set(_run_ids(store, session_id))
    if not run_ids:
        raise WorkerError("Worker 不存在或不属于当前会话", "worker_not_found", 404)
    lookup = getattr(store, "_dispatch", None)
    dispatch = lookup(dispatch_id) if callable(lookup) else None
    if not isinstance(dispatch, dict):
        dispatch = next(
            (row for row in _data_rows(store, "dispatches")
             if row.get("id") == dispatch_id), None)
    if not isinstance(dispatch, dict) or dispatch.get("runId") not in run_ids:
        raise WorkerError("Worker 不存在或不属于当前会话", "worker_not_found", 404)
    run = next((row for row in _bound_runs(store, session_id)
                if row.get("id") == dispatch.get("runId")), None)
    task_lookup = getattr(store, "_task", None)
    task = task_lookup(dispatch.get("taskId")) if callable(task_lookup) else None
    if not isinstance(task, dict):
        task = next((row for row in _data_rows(store, "tasks")
                     if row.get("id") == dispatch.get("taskId")), None)
    if not isinstance(task, dict):
        raise WorkerError("Worker 关联任务不存在", "worker_not_found", 404)
    return run or {}, task, dispatch


def _cursor_args(cursor: Any, limit: Any) -> Tuple[int, int]:
    try:
        start = max(0, int(cursor or 0))
    except (TypeError, ValueError):
        start = 0
    try:
        page_size = max(1, min(100, int(limit or 40)))
    except (TypeError, ValueError):
        page_size = 40
    return start, page_size


def _page_events(events: List[Dict[str, Any]], cursor: Any,
                 limit: Any) -> Dict[str, Any]:
    start, page_size = _cursor_args(cursor, limit)
    start = min(start, len(events))
    rows = events[start:start + page_size]
    next_cursor = start + len(rows)
    return {
        "events": rows,
        "cursor": next_cursor,
        "nextCursor": next_cursor if next_cursor < len(events) else None,
        "total": len(events),
    }


def worker_events(store: Any, session_id: str, dispatch_id: str,
                  hooks: Dict[str, Any], cursor: Any = 0,
                  limit: Any = 40) -> Dict[str, Any]:
    run, task, dispatch = _find_dispatch(store, session_id, dispatch_id)
    events_fn = hooks.get("worker_events") if isinstance(hooks, dict) else None
    raw_events = events_fn(dispatch) if callable(events_fn) else []
    events = _sanitize_events(raw_events)
    page = _page_events(events, cursor, limit)
    liveness_fn = hooks.get("worker_liveness") if isinstance(hooks, dict) else None
    liveness = liveness_fn(dispatch) if callable(liveness_fn) else {}
    observation_fn = hooks.get("worker_observation") if isinstance(hooks, dict) else None
    observation = (observation_fn(dispatch, raw_events)
                   if callable(observation_fn) else {})
    return {
        "ok": True,
        "dispatchId": _text(dispatch.get("id"), 80),
        "runId": _text(dispatch.get("runId"), 80),
        "taskId": _text(dispatch.get("taskId"), 80),
        "events": page["events"],
        "cursor": page["cursor"],
        "nextCursor": page["nextCursor"],
        "total": page["total"],
        "liveness": _clip_value(liveness or {}),
        "observation": _clip_value(observation or {}),
    }


def worker_detail(store: Any, session_id: str, dispatch_id: str,
                  hooks: Dict[str, Any], cursor: Any = 0,
                  limit: Any = 40) -> Dict[str, Any]:
    run, task, dispatch = _find_dispatch(store, session_id, dispatch_id)
    detail_fn = hooks.get("worker_detail") if isinstance(hooks, dict) else None
    payload = detail_fn(dispatch) if callable(detail_fn) else {}
    if not isinstance(payload, dict):
        payload = {}
    gates = _gates_for_run(store, str(run.get("id") or ""))
    row = _worker_row(store, run, task, dispatch, gates)
    liveness_fn = hooks.get("worker_liveness") if isinstance(hooks, dict) else None
    observation_fn = hooks.get("worker_observation") if isinstance(hooks, dict) else None
    events_fn = hooks.get("worker_events") if isinstance(hooks, dict) else None
    raw_events = payload.get("events")
    if not isinstance(raw_events, list):
        raw_events = events_fn(dispatch) if callable(events_fn) else []
    liveness = payload.get("liveness")
    if not isinstance(liveness, dict) or not liveness:
        liveness = liveness_fn(dispatch) if callable(liveness_fn) else {}
    observation = payload.get("observation")
    if not isinstance(observation, dict) or not observation:
        observation = (observation_fn(dispatch, raw_events)
                       if callable(observation_fn) else {})
    events = _sanitize_events(raw_events)
    page = _page_events(events, cursor, limit)
    dispatch_pub = payload.get("dispatch")
    if not isinstance(dispatch_pub, dict):
        dispatch_pub = _public_dispatch(store, dispatch, include_diff=True)
    output_tail = _text(payload.get("outputTail"), MAX_DETAIL_OUTPUT)
    detail = {
        "dispatch": _clip_value(dispatch_pub),
        "codeRun": _clip_value(payload.get("codeRun") or None),
        "outputTail": output_tail,
        "resource": _clip_value(payload.get("resource") or {}),
        "helpers": _clip_value(payload.get("helpers") or []),
        "liveness": _clip_value(liveness or {}),
        "observation": _clip_value(observation or {}),
        "files": _diff_files(dispatch_pub.get("diff") or "", 100),
    }
    row["liveness"] = liveness if isinstance(liveness, dict) else row["liveness"]
    return {
        "ok": True,
        "worker": row,
        "detail": detail,
        "events": page["events"],
        "cursor": page["cursor"],
        "nextCursor": page["nextCursor"],
        "total": page["total"],
        "liveness": _clip_value(liveness or {}),
        "observation": _clip_value(observation or {}),
    }


def _store_error(exc: Exception, prefix: str) -> WorkerError:
    code = _text(getattr(exc, "code", ""), 60) or "worker_request_failed"
    try:
        status = int(getattr(exc, "status", 400) or 400)
    except (TypeError, ValueError):
        status = 400
    if status < 400 or status > 599:
        status = 400
    message = str(exc) or prefix
    translations = {
        "concurrency_limit": "当前并发已满，请等待运行中的 Worker 完成后再派",
        "objective_required": "请填写任务标题",
        "title_required": "请填写任务标题",
        "workspace_required": "当前会话未关联工作区，无法派 Worker",
        "gate_open": "任务有待回答的提问，暂时不能派发",
        "provider_not_configured": "Provider 未配置密钥，无法启动 Worker",
        "bad_provider": "Provider 配置无效",
        "task_not_ready": "任务当前状态不能派发 Worker",
        "circuit_broken": "该 Worker 连续启动失败，已停止自动重试",
    }
    if code in translations:
        message = translations[code]
    elif not re.search(r"[\u4e00-\u9fff]", message):
        message = prefix + "：" + message
    return WorkerError(message[:400], code, status)


def dispatch_worker(store: Any, session: Dict[str, Any], body: Dict[str, Any],
                    hooks: Dict[str, Any], local_agents: Any = None,
                    provider_ready_fn: Any = None) -> Dict[str, Any]:
    body = body if isinstance(body, dict) else {}
    session_id = _text(session.get("id"), 120)
    if str(session.get("archivedAt") or ""):
        raise WorkerError("已归档会话不能派 Worker", "session_archived", 409)
    title = " ".join(str(body.get("title") or "").split()).strip()
    if not title:
        raise WorkerError("请填写任务标题", "invalid_worker_request", 400)
    if len(title) > 120:
        raise WorkerError("任务标题不能超过 120 个字符", "invalid_worker_request", 400)
    spec = str(body.get("spec") or "").strip()
    if not spec:
        raise WorkerError("请填写任务说明", "invalid_worker_request", 400)
    if len(spec) > 8000:
        raise WorkerError("任务说明不能超过 8000 个字符", "invalid_worker_request", 400)
    workspace_id = _text(session.get("workspaceId"), 120)
    if not workspace_id:
        raise WorkerError("当前会话未关联工作区，无法派 Worker", "workspace_required", 400)
    agent_kind = _text(body.get("agentKind") or body.get("agent") or "claude", 40).lower()
    if local_agents is None or not hasattr(local_agents, "detect"):
        raise WorkerError("Agent 检测不可用", "agents_unavailable", 503)
    try:
        entries = local_agents.detect()
    except Exception:
        entries = []
    entry = next(
        (row for row in entries if isinstance(row, dict) and
         str(row.get("id") or "").lower() == agent_kind), None)
    if not entry:
        raise WorkerError("未知的 Agent：" + agent_kind, "invalid_worker_request", 400)
    name = _text(entry.get("name"), 80) or agent_kind
    command = _text(entry.get("command"), 4000)
    if not entry.get("found") or not entry.get("versionOk", True) or not command:
        raise WorkerError(
            "未检测到可用的 %s，请先在设置中安装并检查" % name,
            "agent_unavailable", 400)
    provider_ready = False
    if callable(provider_ready_fn):
        try:
            provider_ready = bool(provider_ready_fn(agent_kind))
        except Exception:
            provider_ready = False
    if hasattr(local_agents, "readiness"):
        try:
            info = local_agents.readiness(entry, provider_ready=provider_ready)
        except Exception:
            info = {}
        state = _text((info or {}).get("state"), 40)
        if state in ("not_installed", "version_unusable", "permission_denied"):
            raise WorkerError(
                _text((info or {}).get("reason"), 300) or
                "%s 当前不可用，请先在设置中检查" % name,
                "agent_unavailable", 400)
        if state == "needs_login" and not provider_ready:
            raise WorkerError(
                "%s 尚未登录，请先在设置中登录或配置对应 Provider 密钥" % name,
                "agent_needs_login", 400)
    permission_mode = _text(body.get("permissionMode") or DEFAULT_PERMISSION_MODE, 40)
    if permission_mode not in PERMISSION_MODES:
        raise WorkerError("不支持的权限模式", "invalid_worker_request", 400)
    model = _text(body.get("model"), 200)
    effort = _text(body.get("effort"), 20)
    base_branch = _text(body.get("baseBranch"), 200)
    allow_empty_diff = bool(body.get("allowEmptyDiff"))
    try:
        concurrency = max(1, min(4, int(body.get("concurrency") or 4)))
    except (TypeError, ValueError):
        concurrency = 4
    provider_id = AGENT_PROVIDER.get(agent_kind, "") if provider_ready else ""
    run_body: Dict[str, Any] = {
        "objective": title,
        "workspaceId": workspace_id,
        "mainSessionId": session_id,
        "workerCmd": command,
        "agentCmd": command,
        "agentName": name,
        "concurrency": concurrency,
        "permissionMode": permission_mode,
        "allowEmptyDiff": allow_empty_diff,
        "source": "main-session",
    }
    if provider_id:
        run_body["providerId"] = provider_id
    if model:
        run_body["model"] = model
    if effort:
        run_body["effort"] = effort
    if base_branch:
        run_body["baseBranch"] = base_branch
    validate_creation = hooks.get("creation_validate") if isinstance(hooks, dict) else None
    if callable(validate_creation):
        try:
            validate_creation(run_body)
        except Exception as exc:
            raise _store_error(exc, "Worker 参数校验失败")
    try:
        run = store.create_run(run_body)
    except Exception as exc:
        raise _store_error(exc, "创建 Worker 运行失败")
    if not isinstance(run, dict) or not run.get("id"):
        raise WorkerError("创建 Worker 运行失败", "worker_create_failed", 500)
    task_body: Dict[str, Any] = {
        "title": title, "spec": spec, "source": "main-session",
        "allowEmptyDiff": allow_empty_diff,
    }
    for key in ("model", "effort", "providerId", "baseBranch"):
        if run_body.get(key):
            task_body[key] = run_body[key]
    try:
        task = store.add_task(run["id"], task_body)
    except Exception as exc:
        raise _store_error(exc, "创建 Worker 任务失败")
    if not isinstance(task, dict) or not task.get("id"):
        raise WorkerError("创建 Worker 任务失败", "worker_create_failed", 500)
    dispatch_body: Dict[str, Any] = {
        "agentName": name,
        "agentCmd": command,
        "source": "main-session",
        "allowEmptyDiff": allow_empty_diff,
    }
    for key in ("model", "effort", "providerId", "baseBranch"):
        if run_body.get(key):
            dispatch_body[key] = run_body[key]
    validate_dispatch = hooks.get("worker_validate") if isinstance(hooks, dict) else None
    if callable(validate_dispatch):
        try:
            validate_dispatch(run, task, dispatch_body)
        except Exception as exc:
            raise _store_error(exc, "Worker 派发校验失败")
    try:
        dispatch = store.create_dispatch(
            task["id"], dispatch_body, slot_limit=concurrency)
    except Exception as exc:
        cancel = getattr(store, "cancel_task", None)
        if callable(cancel):
            try:
                cancel(task["id"], reason="worker_dispatch_failed")
            except Exception:
                pass
        raise _store_error(exc, "派发 Worker 失败")
    if not isinstance(dispatch, dict) or not dispatch.get("id"):
        raise WorkerError("派发 Worker 失败", "worker_create_failed", 500)
    start = hooks.get("worker_start") if isinstance(hooks, dict) else None
    if not callable(start):
        raise WorkerError("Worker 启动能力不可用", "worker_start_unavailable", 503)
    try:
        code_run = start(dispatch)
    except Exception as exc:
        record = hooks.get("record_failure") if isinstance(hooks, dict) else None
        if callable(record):
            try:
                record(dispatch, exc)
            except Exception:
                pass
        raise WorkerError(
            "Worker 启动失败：" + _text(str(exc), 300),
            "worker_start_failed", 502)
    lookup = getattr(store, "_dispatch", None)
    live = lookup(dispatch["id"]) if callable(lookup) else None
    if not isinstance(live, dict):
        live = dispatch
    dispatch_pub = _public_dispatch(store, live, include_diff=False)
    task_lookup = getattr(store, "_task", None)
    live_task = task_lookup(task["id"]) if callable(task_lookup) else None
    if not isinstance(live_task, dict):
        live_task = task
    task_pub = _public_task(store, live_task)
    code_summary: Dict[str, Any] = {}
    if isinstance(code_run, dict):
        for key in ("id", "status", "branch", "runnerRunId",
                    "worktreeMode", "baseBranch"):
            value = code_run.get(key)
            if value not in (None, ""):
                code_summary[key] = value
    return {
        "ok": True,
        "sessionId": session_id,
        "run": {
            "id": _text(run.get("id"), 80),
            "objective": _text(run.get("objective"), 300),
            "status": _text(run.get("status"), 40) or "ready",
            "mainSessionId": session_id,
            "workspaceId": workspace_id,
            "createdAt": _text(run.get("createdAt"), 80),
        },
        "task": {
            "id": _text(task.get("id"), 80),
            "title": _text(task.get("title"), 300),
            "status": _text(task_pub.get("status"), 40) or "ready",
        },
        "dispatch": dispatch_pub,
        "codeRun": code_summary,
    }
