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

import json
import os
import secrets
import tempfile
import threading
import time
from pathlib import Path

MAX_TEXT = 12000
TASK_STATUSES = ("pending", "ready", "dispatched", "review", "racing",
                 "done", "failed", "blocked")
DISPATCH_ACTIVE = ("queued", "starting", "running")
DISPATCH_TERMINAL = ("completed", "failed", "stopped", "superseded")
PERMISSION_MODES = ("supervised", "auto-edits", "auto", "full")
PERMISSION_MODE_RANK = {mode: rank for rank, mode in enumerate(PERMISSION_MODES)}
DEFAULT_PERMISSION_MODE = "auto-edits"
GATE_KINDS = ("question", "approval", "push")
DEFAULT_GATE_KIND = "question"


class OrchestrationError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400):
        super().__init__(message)
        self.code = code
        self.status = status


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _text(value, limit=MAX_TEXT):
    return str(value or "").strip()[:limit]


def _list(value):
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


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


def _effective_permission_mode(record):
    value = record.get("permissionMode") if isinstance(record, dict) else None
    if isinstance(value, str) and value in PERMISSION_MODE_RANK:
        return value
    return DEFAULT_PERMISSION_MODE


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


class OrchestrationStore:
    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.RLock()
        self._save_version = 0
        self.data = self._load()

    # ------------------------------------------------------------- storage
    def _empty(self):
        return {"version": 1, "runs": [], "tasks": [], "dispatches": [],
                "messages": [], "gates": [], "next": 1}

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
    def _run(self, run_id):
        return next((r for r in self.data["runs"] if r["id"] == run_id), None)

    def _task(self, task_id):
        return next((t for t in self.data["tasks"] if t["id"] == task_id), None)

    def _dispatch(self, dispatch_id):
        return next((d for d in self.data["dispatches"]
                     if d["id"] == dispatch_id), None)

    def _message(self, run_id, task_id="", dispatch_id="", kind="system",
                 subject="", body=""):
        msg = {
            "id": _mid("omsg"), "runId": run_id, "taskId": task_id,
            "dispatchId": dispatch_id, "type": kind,
            "subject": _text(subject, 300), "body": _text(body, MAX_TEXT),
            "createdAt": _now(), "read": False,
        }
        self.data["messages"].append(msg)
        return msg

    # ----------------------------------------------------------------- runs
    def create_run(self, body):
        objective = _text(body.get("objective"), 4000)
        workspace_id = _text(body.get("workspaceId"), 120)
        if not objective:
            raise OrchestrationError("objective is required", "objective_required")
        if not workspace_id:
            raise OrchestrationError("workspaceId is required", "workspace_required")
        concurrency = body.get("concurrency", 2)
        try:
            concurrency = max(1, min(4, int(concurrency)))
        except (TypeError, ValueError):
            concurrency = 2
        coordinator_cmd = _text(body.get("coordinatorCmd"), 4000)
        worker_cmd = _text(body.get("workerCmd"), 4000) or _text(body.get("agentCmd"), 4000)
        permission_mode = (
            _validate_permission_mode(body.get("permissionMode"))
            if "permissionMode" in body else DEFAULT_PERMISSION_MODE)
        with self.lock:
            run = {
                "id": _mid("run"),
                "objective": objective,
                "workspaceId": workspace_id,
                "permissionMode": permission_mode,
                "mode": "coordinator" if coordinator_cmd else "board",
                "coordinatorCmd": coordinator_cmd,
                "coordinatorAgent": _text(body.get("coordinatorAgent"), 80) or "coordinator",
                "coordinatorToken": secrets.token_hex(24) if coordinator_cmd else "",
                "coordinatorStatus": "idle",
                "coordinatorError": "",
                "coordinatorTurns": 0,
                "coordinatorPending": "",
                "coordinatorEvents": [],
                "coordinatorRequests": {},
                "agentCmd": worker_cmd,
                "raceCmd": _text(body.get("raceCmd"), 4000),
                "agentName": _text(body.get("agentName"), 80) or "worker",
                "executor": "native" if body.get("executor") == "native" else "cli",
                "providerId": _text(body.get("providerId"), 80) or "nvidia",
                "testCommand": _text(body.get("testCommand"), 600),
                "base": _text(body.get("base"), 120),
                "allowedPaths": _list(body.get("allowedPaths")),
                "allowedTools": _list(body.get("allowedTools")),
                "timeout": max(30, min(3600, int(body.get("timeout") or 1200))),
                "concurrency": concurrency,
                "maxWorkers": concurrency,
                "auto": False,
                "status": "ready",
                "createdAt": _now(),
                "updatedAt": _now(),
            }
            self.data["runs"].append(run)
            self._save()
            self._message(run["id"], subject="Run created", body=objective)
            self._save()
            return self.public_run(run)

    def update_run(self, run_id, body):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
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
            if "agentName" in body:
                run["agentName"] = _text(body.get("agentName"), 80) or "worker"
            if "agentCmd" in body:
                run["agentCmd"] = _text(body.get("agentCmd"), 4000)
            if "raceCmd" in body:
                run["raceCmd"] = _text(body.get("raceCmd"), 4000)
            if "allowedPaths" in body:
                run["allowedPaths"] = _list(body.get("allowedPaths"))
            if "allowedTools" in body:
                run["allowedTools"] = _list(body.get("allowedTools"))
            if "timeout" in body:
                try:
                    run["timeout"] = max(30, min(3600, int(body.get("timeout"))))
                except (TypeError, ValueError):
                    raise OrchestrationError("timeout must be 30-3600", "bad_timeout")
            run["updatedAt"] = _now()
            self._save()
            return self.public_run(run)

    def delete_run(self, run_id):
        with self.lock:
            run = self._run(run_id)
            if not run:
                return False
            self.data["runs"] = [r for r in self.data["runs"] if r["id"] != run_id]
            self.data["tasks"] = [t for t in self.data["tasks"] if t["runId"] != run_id]
            self.data["dispatches"] = [d for d in self.data["dispatches"]
                                       if d["runId"] != run_id]
            self.data["messages"] = [m for m in self.data["messages"]
                                     if m["runId"] != run_id]
            self.data["gates"] = [g for g in self.data["gates"]
                                  if g["runId"] != run_id]
            self._save()
            return True

    # ---------------------------------------------------------------- tasks
    def add_task(self, run_id, body):
        title = _text(body.get("title"), 300)
        spec = _text(body.get("spec"), 8000)
        if not title:
            raise OrchestrationError("task title is required", "title_required")
        deps = _list(body.get("deps"))
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            known = {t["id"] for t in self.data["tasks"] if t["runId"] == run_id}
            bad = [dep for dep in deps if dep not in known]
            if bad:
                raise OrchestrationError("unknown dependency: " + ", ".join(bad),
                                         "bad_dependency")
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
                "parentDispatchId": _text(body.get("parentDispatchId"), 80),
                "depth": int(body.get("depth") or 0),
                "gateOpen": False,
                "order": len([t for t in self.data["tasks"] if t["runId"] == run_id]),
                "createdAt": _now(),
                "updatedAt": _now(),
            }
            self.data["tasks"].append(task)
            self._message(run_id, task["id"], subject="Task added", body=title)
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
                task["spec"] = _text(body.get("spec"), 8000)
            if "deps" in body:
                deps = _list(body.get("deps"))
                known = {t["id"] for t in self.data["tasks"]
                         if t["runId"] == task["runId"] and t["id"] != task_id}
                if any(dep not in known for dep in deps):
                    raise OrchestrationError("unknown dependency", "bad_dependency")
                task["deps"] = deps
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
                              "Task note", task["note"] or "(cleared)")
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
            title = _text(body.get("title"), 300) or ("Follow-up: " + source["title"])[:300]
            spec = _text(body.get("spec"), 8000) or source.get("spec") or source["title"]
            deps = _list(body.get("deps"))
            if source.get("status") == "done":
                deps = [source["id"]]
            task = {
                "id": _mid("otask"), "runId": run["id"], "title": title,
                "spec": spec, "deps": deps, "status": "pending",
                "result": "", "note": "",
                "dispatchIds": [], "winnerDispatchId": "",
                "parentDispatchId": _text(body.get("parentDispatchId"), 80),
                "depth": int(body.get("depth") or 0),
                "gateOpen": False,
                "followupOfTaskId": source["id"],
                "order": len([t for t in self.data["tasks"]
                              if t["runId"] == run["id"]]),
                "createdAt": _now(), "updatedAt": _now(),
            }
            if any(not any(t["id"] == dep for t in self.data["tasks"]) for dep in deps):
                raise OrchestrationError("unknown dependency", "bad_dependency")
            self.data["tasks"].append(task)
            self._message(run["id"], task["id"], body.get("parentDispatchId") or "",
                          "system", "Follow-up task", title)
            self._save()
            return self.public_task(task)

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
    def create_dispatch(self, task_id, body=None):
        body = body or {}
        with self.lock:
            task = self._task(task_id)
            if not task:
                raise OrchestrationError("task not found", "not_found", 404)
            run = self._run(task["runId"])
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            race = bool(body.get("race"))
            if task["status"] in ("done", "dispatched", "racing") and not race:
                raise OrchestrationError("task is not ready for a dispatch",
                                         "task_not_ready", 409)
            if task.get("gateOpen"):
                raise OrchestrationError("task has an open gate", "gate_open", 409)
            parent_id = _text(body.get("parentDispatchId"), 80)
            parent = self._dispatch(parent_id) if parent_id else None
            if parent_id and not parent:
                raise OrchestrationError("parent dispatch not found",
                                         "parent_not_found", 404)
            depth = (int(parent.get("depth") or 0) + 1) if parent else 0
            if depth > 2:
                raise OrchestrationError("nested worker depth limit is 2",
                                         "depth_limit", 409)
            permission_mode = _resolve_dispatch_permission_mode(run, parent, body)
            dispatch = {
                "id": _mid("disp"),
                "runId": run["id"],
                "taskId": task_id,
                "parentDispatchId": parent_id,
                "depth": depth,
                "permissionMode": permission_mode,
                "expectedPaths": _list(body.get("expectedPaths")) or
                                 list(run.get("allowedPaths") or []),
                "allowedTools": _list(body.get("allowedTools")) or
                                list(run.get("allowedTools") or []),
                "toolCalls": [],
                "timeout": int(body.get("timeout") or run.get("timeout") or 1200),
                "agentName": _text(body.get("agentName"), 80) or run["agentName"],
                "agentCmd": _text(body.get("agentCmd"), 4000) or run["agentCmd"],
                "executor": body.get("executor") or run["executor"],
                "providerId": _text(body.get("providerId"), 80) or run["providerId"],
                "testCommand": _text(body.get("testCommand"), 600) or run["testCommand"],
                "base": _text(body.get("base"), 120) or run["base"],
                "status": "queued",
                "codeRunId": "",
                "runnerRunId": "",
                "worktree": "",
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
                "residualResources": list(body.get("residualResources") or []),
                "circuitBroken": False,
            }
            self.data["dispatches"].append(dispatch)
            task["dispatchIds"].append(dispatch["id"])
            task["status"] = "racing" if race else "dispatched"
            task["updatedAt"] = _now()
            self._message(
                run["id"], task_id, dispatch["id"], "system",
                "Dispatch queued", dispatch["agentName"] + " · " + task["title"])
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
            dispatch["status"] = "running"
            dispatch["startedAt"] = dispatch.get("startedAt") or _now()
            self._save()
            return self.public_dispatch(dispatch)

    def fail_dispatch(self, dispatch_id, error, stage="worker_start", residual=None):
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
            dispatch["endedAt"] = _now()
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

    def settle_dispatch(self, dispatch_id, status, code_run=None):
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
            dispatch["outcome"] = status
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

    def retry_dispatch(self, dispatch_id):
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
            if old.get("status") == "completed":
                # Rejecting a finished worker and retrying must not leave it
                # as an accept candidate for the task.
                old["status"] = "superseded"
            task["status"] = "pending"
            self._save()
        return self.create_dispatch(task["id"], {
            "agentName": old.get("agentName"), "agentCmd": old.get("agentCmd"),
            "executor": old.get("executor"), "providerId": old.get("providerId"),
            "permissionMode": _effective_permission_mode(old),
            "testCommand": old.get("testCommand"), "base": old.get("base"),
            "expectedPaths": old.get("expectedPaths") or [],
            "allowedTools": old.get("allowedTools") or [],
            "timeout": old.get("timeout"),
            "attempt": int(old.get("attempt") or 1) + 1,
            "retryOf": old.get("id") or "",
            "startFailures": int(old.get("startFailures") or 0),
        })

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
                "status": "pending", "dispatchIds": [], "winnerDispatchId": "",
                "parentDispatchId": parent_dispatch_id,
                "depth": int(parent.get("depth") or 0) + 1,
                "gateOpen": False,
                "order": len([t for t in self.data["tasks"]
                              if t["runId"] == run["id"]]),
                "createdAt": _now(), "updatedAt": _now(),
            }
            self.data["tasks"].append(task)
            self._message(run["id"], task["id"], parent_dispatch_id,
                          "system", "Nested task", title)
            self._save()
            dispatch = self.create_dispatch(task["id"], {
                "parentDispatchId": parent_dispatch_id,
                "agentName": body.get("agentName") or parent.get("agentName"),
                "agentCmd": body.get("agentCmd") or parent.get("agentCmd"),
                "executor": parent.get("executor"),
                "providerId": parent.get("providerId"),
                "expectedPaths": body.get("expectedPaths") or parent.get("expectedPaths"),
                "permissionMode": permission_mode,
                "timeout": body.get("timeout") or parent.get("timeout"),
            })
        return task, dispatch

    def descendants(self, dispatch_id):
        out, stack = [], [dispatch_id]
        while stack:
            current = stack.pop()
            children = [d for d in self.data["dispatches"]
                        if d.get("parentDispatchId") == current]
            out.extend(children)
            stack.extend([d["id"] for d in children])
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
    def add_message(self, run_id, body):
        with self.lock:
            if not self._run(run_id):
                raise OrchestrationError("run not found", "not_found", 404)
            msg = self._message(run_id, _text(body.get("taskId"), 80),
                                _text(body.get("dispatchId"), 80),
                                _text(body.get("type"), 40) or "note",
                                _text(body.get("subject"), 300),
                                _text(body.get("body"), MAX_TEXT))
            self._save()
            return msg

    def list_messages(self, run_id, since=""):
        with self.lock:
            rows = [m for m in self.data["messages"] if m["runId"] == run_id]
        if since:
            rows = [m for m in rows if m["createdAt"] > since or m["id"] == since]
        return rows[-200:]

    # -------------------------------------------------------------- public
    def enqueue_coordinator_event(self, run_id, reason):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            events = run.setdefault("coordinatorEvents", [])
            event = {"id": _mid("cev"), "reason": _text(reason, 200) or "wake",
                     "at": _now()}
            events.append(event)
            if len(events) > 100:
                run["coordinatorEvents"] = events[-100:]
            run["coordinatorPending"] = run["coordinatorEvents"][0]["reason"]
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

    def get_coordinator_request(self, run_id, request_id):
        if not request_id:
            return None
        with self.lock:
            run = self._run(run_id)
            entry = (run or {}).get("coordinatorRequests", {}).get(request_id)
            return dict(entry) if entry else None

    def remember_coordinator_request(self, run_id, request_id, entry):
        if not request_id:
            return
        with self.lock:
            run = self._run(run_id)
            if not run:
                return
            requests = run.setdefault("coordinatorRequests", {})
            requests[request_id] = dict(entry)
            if len(requests) > 200:
                for key in list(requests.keys())[:len(requests) - 200]:
                    requests.pop(key, None)
            self._save()

    def set_coordinator(self, run_id, **fields):
        allowed = {"coordinatorStatus", "coordinatorError", "coordinatorTurns",
                   "coordinatorPending", "coordinatorEvents", "auto", "status"}
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            for key, value in fields.items():
                if key in allowed:
                    run[key] = value
            run["updatedAt"] = _now()
            self._save()
            return self.public_run(run)

    def public_run(self, run):
        if not run:
            return None
        tasks = [t for t in self.data["tasks"] if t["runId"] == run["id"]]
        dispatches = [d for d in self.data["dispatches"] if d["runId"] == run["id"]]
        out = dict(run)
        out["permissionMode"] = _effective_permission_mode(run)
        out.pop("coordinatorToken", None)
        out.pop("coordinatorRequests", None)
        out["coordinatorQueue"] = len(out.get("coordinatorEvents") or [])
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
        out["permissionMode"] = _effective_permission_mode(dispatch)
        out.pop("token", None)
        if not include_diff:
            out["diff"] = ""
            out["tests"] = ""
        out["diff"] = str(out.get("diff") or "")[:240000]
        calls = list(out.get("toolCalls") or [])
        out["toolCount"] = len(calls)
        out["toolCalls"] = calls[-30:]
        return out

    def snapshot(self, run_id, include_diff=False):
        with self.lock:
            run = self._run(run_id)
            if not run:
                raise OrchestrationError("run not found", "not_found", 404)
            tasks = [self.public_task(t) for t in self.data["tasks"]
                     if t["runId"] == run_id]
            for task in tasks:
                for dispatch in task["dispatches"]:
                    full = self._dispatch(dispatch["id"])
                    dispatch.update(self.public_dispatch(full, include_diff))
            dispatches = [self.public_dispatch(d, include_diff)
                          for d in self.data["dispatches"] if d["runId"] == run_id]
            gates = [self._public_gate(g) for g in self.data["gates"]
                     if g["runId"] == run_id]
            return {
                "run": self.public_run(run),
                "tasks": tasks,
                "dispatches": dispatches,
                "messages": self.list_messages(run_id),
                "gates": gates,
            }

    def list_runs(self):
        with self.lock:
            rows = sorted(self.data["runs"],
                          key=lambda r: r.get("createdAt", ""), reverse=True)
            return [self.public_run(r) for r in rows]
