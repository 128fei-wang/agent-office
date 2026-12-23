#!/usr/bin/env python3
"""Read-only unified "Needs You" aggregation across six sources.

Sources:
- Main-session pending permissions (``agent_chat.pending_permission_items()``)
- Unresolved orchestration gates
- Failed / waiting worker dispatches (orchestration)
- Pending workflow asks
- Unacknowledged external agent task results
- Rework circuit-breaker escalations (``rework.escalations()``)

The collector never writes to disk, never stores read state, and never changes
any source's submit API.  Source failures are isolated so a partial outage
still returns the remaining items.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

OPEN_GATE_TERMINAL_STATUSES = frozenset({
    "resolved",
    "rejected",
    "cancelled",
    "canceled",
    "closed",
    "expired",
    "approved",
    "declined",
    "denied",
    "dismissed",
    "answered",
    "failed",
    "completed",
    "done",
    "timed_out",
    "timeout",
    "superseded",
    "revoked",
})

FAILED_DISPATCH_STATUSES = frozenset({"failed", "error"})

WAITING_DISPATCH_STATUSES = frozenset({
    "waiting",
    "waiting_human",
    "waiting_input",
    "waiting_approval",
    "idle",
    "queued",
})

CANCELLED_TASK_STATUSES = frozenset({"cancelled", "canceled"})

PERMISSION_TITLE_LIMIT = 120
DEFAULT_TITLE_LIMIT = 120
PERMISSION_DETAIL_LIMIT = 300
QUESTION_DETAIL_LIMIT = 500
DISPATCH_DETAIL_LIMIT = 300
EXTERNAL_DETAIL_LIMIT = 300
GATE_OPTIONS_LIMIT = 10
INPUT_SUMMARY_LIMIT = 300

REWORK_REASON_LABELS = {
    "rework_limit_reached": "返工次数达上限",
    "rework_budget_exhausted": "token 预算耗尽",
}


def _utc_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _text(value: Any, limit: Optional[int] = None) -> str:
    if value is None:
        return ""
    text = value if isinstance(value, str) else str(value)
    text = text.strip()
    if limit is not None and len(text) > limit:
        text = text[:limit]
    return text


def _clip(value: Any, limit: int) -> str:
    return _text(value, limit)


def _first_nonempty(*values: Any) -> str:
    for value in values:
        text = _text(value)
        if text:
            return text
    return ""


def _input_summary(value: Any, limit: int = INPUT_SUMMARY_LIMIT) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        text = value
    else:
        try:
            text = json.dumps(value, ensure_ascii=False, sort_keys=True)
        except Exception:
            text = str(value)
    return _text(text, limit)


def _options(value: Any, limit: Optional[int] = None) -> List[str]:
    if not isinstance(value, (list, tuple)):
        return []
    out: List[str] = []
    for item in value:
        if item is None:
            continue
        if isinstance(item, str):
            text = item
        elif isinstance(item, dict):
            text = _first_nonempty(
                item.get("label"), item.get("text"),
                item.get("value"), item.get("title"))
        else:
            text = str(item)
        if not text:
            continue
        out.append(text)
        if limit is not None and len(out) >= limit:
            break
    return out


def _is_gate_open(gate: Dict[str, Any]) -> bool:
    if _text(gate.get("resolution")):
        return False
    status = _text(gate.get("status")).lower()
    return status not in OPEN_GATE_TERMINAL_STATUSES


def _nonnegative_int(value: Any, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return parsed if parsed >= 0 else default


def _rework_reason_label(value: Any) -> str:
    reason = _text(value)
    if reason in REWORK_REASON_LABELS:
        return REWORK_REASON_LABELS[reason]
    lowered = reason.lower()
    if "budget" in lowered or "token" in lowered:
        return REWORK_REASON_LABELS["rework_budget_exhausted"]
    return REWORK_REASON_LABELS["rework_limit_reached"]


def _dispatch_time(dispatch: Dict[str, Any]) -> str:
    return _first_nonempty(
        dispatch.get("endedAt"),
        dispatch.get("updatedAt"),
        dispatch.get("createdAt"),
    )


def _dispatch_waiting_on_human(dispatch: Dict[str, Any]) -> bool:
    if dispatch.get("waitingOnHuman") or dispatch.get("waitingForInput"):
        return True
    observation = dispatch.get("observation")
    if isinstance(observation, dict):
        if observation.get("waitingOnHuman") is True:
            return True
    return False


class NeedsYouCollector:
    """Aggregate all "Needs You" sources into one read-only item list."""

    def __init__(self, state_dir, *, orchestration=None, workflows=None,
                 agent_chat_module=None, workspaces=None,
                 external_agents=None, rework=None):
        self.state_dir = Path(state_dir) if state_dir is not None else None
        self.orchestration = orchestration
        self.workflows = workflows
        self.agent_chat_module = agent_chat_module
        self.workspaces = workspaces
        self.external_agents = external_agents
        self.rework = rework

    # ------------------------------------------------------------- public
    def collect(self) -> Dict[str, Any]:
        items: List[Dict[str, Any]] = []
        for source in (
            self._collect_permissions,
            self._collect_orchestration,
            self._collect_workflow_asks,
            self._collect_external_agents,
            self._collect_rework_escalations,
        ):
            try:
                rows = source()
            except Exception:
                rows = []
            if isinstance(rows, list):
                items.extend(row for row in rows if isinstance(row, dict))

        items.sort(
            key=lambda row: (
                str(row.get("createdAt") or ""),
                str(row.get("id") or ""),
            ),
            reverse=True,
        )
        by_kind: Dict[str, int] = {}
        for row in items:
            kind = str(row.get("kind") or "")
            by_kind[kind] = by_kind.get(kind, 0) + 1
        return {
            "ok": True,
            "items": items,
            "counts": {"total": len(items), "byKind": by_kind},
            "generatedAt": _utc_now(),
        }

    # -------------------------------------------------------- permissions
    def _collect_permissions(self) -> List[Dict[str, Any]]:
        module = self.agent_chat_module
        if module is None:
            return []
        pending_fn = getattr(module, "pending_permission_items", None)
        if not callable(pending_fn):
            return []
        try:
            raw_items = pending_fn()
        except Exception:
            return []
        if not isinstance(raw_items, list):
            return []
        items: List[Dict[str, Any]] = []
        for raw in raw_items:
            if not isinstance(raw, dict):
                continue
            try:
                session_id = str(raw.get("sessionId") or "")
                request_id = str(raw.get("requestId") or "")
                tool_name = _text(raw.get("toolName") or raw.get("tool_name")) or "工具"
                detail = _first_nonempty(
                    raw.get("description"),
                    raw.get("resourceLabel"),
                    _input_summary(raw.get("input")),
                )
                items.append({
                    "id": "permission:%s:%s" % (session_id, request_id),
                    "kind": "permission",
                    "source": "main_session",
                    "workspaceId": str(raw.get("workspaceId") or ""),
                    "title": _clip(
                        "主会话需要确认：" + tool_name, PERMISSION_TITLE_LIMIT),
                    "detail": _clip(detail, PERMISSION_DETAIL_LIMIT),
                    "createdAt": str(raw.get("createdAt") or ""),
                    "actions": [{"id": "open", "label": "去处理"}],
                    "risk": str(raw.get("risk") or "medium"),
                    "options": [],
                    "deepLink": {
                        "view": "main",
                        "sessionId": session_id,
                        "requestId": request_id,
                    },
                })
            except Exception:
                continue
        return items

    # ------------------------------------------------------ orchestration
    def _collect_orchestration(self) -> List[Dict[str, Any]]:
        orch = self.orchestration
        if orch is None:
            return []
        list_runs = getattr(orch, "list_runs", None)
        if not callable(list_runs):
            return []
        try:
            runs = list_runs()
        except Exception:
            return []
        if not isinstance(runs, list):
            return []

        items: List[Dict[str, Any]] = []
        seen_gates = set()
        open_gates_by_dispatch = set()
        open_gates_by_task = set()

        for run in runs:
            if not isinstance(run, dict):
                continue
            if run.get("removed") or run.get("archived"):
                continue
            run_id = _text(run.get("id"))
            if not run_id:
                continue
            workspace_id = str(run.get("workspaceId") or "")
            tasks = self._tasks_for_run(run, run_id)
            task_by_id: Dict[str, Dict[str, Any]] = {}
            for task in tasks:
                task_id = _text(task.get("id"))
                if task_id and task_id not in task_by_id:
                    task_by_id[task_id] = task

            gates = self._gates_for_run(run_id)
            for gate in gates:
                try:
                    if not isinstance(gate, dict):
                        continue
                    if not _is_gate_open(gate):
                        continue
                    gate_id = _text(gate.get("id"))
                    if not gate_id or gate_id in seen_gates:
                        continue
                    seen_gates.add(gate_id)
                    task_id = _text(gate.get("taskId"))
                    dispatch_id = _text(gate.get("dispatchId"))
                    if dispatch_id:
                        open_gates_by_dispatch.add(dispatch_id)
                    if task_id:
                        open_gates_by_task.add(task_id)
                    task = task_by_id.get(task_id) if task_id else None
                    label = (
                        _text((task or {}).get("title"))
                        or _text(gate.get("agentName"))
                        or "Worker"
                    )
                    items.append({
                        "id": "gate:%s" % gate_id,
                        "kind": "gate",
                        "source": "orchestration",
                        "workspaceId": workspace_id,
                        "title": _clip(
                            "Worker 提问：" + label, DEFAULT_TITLE_LIMIT),
                        "detail": _clip(
                            gate.get("question"), QUESTION_DETAIL_LIMIT),
                        "createdAt": str(gate.get("createdAt") or ""),
                        "actions": [{"id": "answer", "label": "回答"}],
                        "risk": "medium",
                        "options": _options(gate.get("options"),
                                            GATE_OPTIONS_LIMIT),
                        "deepLink": {
                            "view": "worktrees",
                            "runId": run_id,
                            "taskId": task_id,
                            "dispatchId": dispatch_id,
                            "gateId": gate_id,
                        },
                    })
                except Exception:
                    continue

            try:
                items.extend(self._dispatch_items_for_run(
                    run, run_id, workspace_id, tasks, task_by_id,
                    open_gates_by_dispatch, open_gates_by_task))
            except Exception:
                continue
        return items

    def _gates_for_run(self, run_id: str) -> List[Dict[str, Any]]:
        list_gates = getattr(self.orchestration, "list_gates", None)
        if not callable(list_gates) or not run_id:
            return []
        try:
            rows = list_gates(run_id)
        except Exception:
            return []
        if not isinstance(rows, list):
            return []
        return [row for row in rows if isinstance(row, dict)]

    def _tasks_for_run(self, run: Dict[str, Any],
                       run_id: str) -> List[Dict[str, Any]]:
        rows = None
        tasks_for_run = getattr(self.orchestration, "tasks_for_run", None)
        if callable(tasks_for_run) and run_id:
            try:
                rows = tasks_for_run(run_id)
            except Exception:
                rows = None
        if not isinstance(rows, list):
            rows = run.get("tasks")
        if not isinstance(rows, list):
            data = getattr(self.orchestration, "data", None)
            if isinstance(data, dict) and isinstance(data.get("tasks"), list):
                rows = [
                    row for row in data["tasks"]
                    if isinstance(row, dict)
                    and str(row.get("runId") or "") == run_id
                ]
        if not isinstance(rows, list):
            return []
        return [
            row for row in rows
            if isinstance(row, dict)
            and not (row.get("removed") or row.get("removedAt")
                     or row.get("archived"))
        ]

    def _dispatches_for_run(self, run: Dict[str, Any], run_id: str,
                            tasks: List[Dict[str, Any]]
                            ) -> List[Dict[str, Any]]:
        rows: List[Dict[str, Any]] = []
        seen = set()

        def add(dispatch: Any, task_hint: Optional[Dict[str, Any]] = None):
            if not isinstance(dispatch, dict):
                return
            if (dispatch.get("removed") or dispatch.get("removedAt")
                    or dispatch.get("archived")):
                return
            dispatch_id = _text(dispatch.get("id"))
            if dispatch_id and dispatch_id in seen:
                return
            if dispatch_id:
                seen.add(dispatch_id)
            row = dict(dispatch)
            task_id = _text(row.get("taskId"))
            if not task_id and task_hint is not None:
                task_id = _text(task_hint.get("id"))
            if task_id:
                row["taskId"] = task_id
            rows.append(row)

        for task in tasks:
            task_dispatches = task.get("dispatches")
            if isinstance(task_dispatches, list):
                for dispatch in task_dispatches:
                    add(dispatch, task)

        run_dispatches = run.get("dispatches")
        if isinstance(run_dispatches, list):
            for dispatch in run_dispatches:
                add(dispatch)

        data = getattr(self.orchestration, "data", None)
        if isinstance(data, dict) and isinstance(data.get("dispatches"), list):
            for dispatch in data["dispatches"]:
                if (isinstance(dispatch, dict)
                        and str(dispatch.get("runId") or "") == run_id):
                    add(dispatch)
        return rows

    def _dispatch_items_for_run(
        self,
        run: Dict[str, Any],
        run_id: str,
        workspace_id: str,
        tasks: List[Dict[str, Any]],
        task_by_id: Dict[str, Dict[str, Any]],
        open_gates_by_dispatch: set,
        open_gates_by_task: set,
    ) -> List[Dict[str, Any]]:
        dispatches = self._dispatches_for_run(run, run_id, tasks)
        failed_best: Dict[str, Any] = {}
        waiting_items: List[Dict[str, Any]] = []
        seen_waiting = set()

        for index, dispatch in enumerate(dispatches):
            dispatch_id = _text(dispatch.get("id"))
            if not dispatch_id:
                continue
            task_id = _text(dispatch.get("taskId"))
            task = task_by_id.get(task_id) if task_id else None
            task_status = _text((task or {}).get("status")).lower()
            if task_status in CANCELLED_TASK_STATUSES:
                continue
            status = _text(dispatch.get("status")).lower()
            task_title = (
                _text((task or {}).get("title"))
                or _text(dispatch.get("agentName"))
                or "Worker"
            )

            if status in FAILED_DISPATCH_STATUSES:
                detail = _first_nonempty(
                    dispatch.get("error"), dispatch.get("failedStage"))
                item = {
                    "id": "dispatch_failed:%s" % dispatch_id,
                    "kind": "dispatch_failed",
                    "source": "orchestration",
                    "workspaceId": workspace_id,
                    "title": _clip(
                        "Worker 失败：" + task_title, DEFAULT_TITLE_LIMIT),
                    "detail": _clip(detail, DISPATCH_DETAIL_LIMIT),
                    "createdAt": _dispatch_time(dispatch),
                    "actions": [{"id": "inspect", "label": "查看 Worker"}],
                    "risk": "medium",
                    "options": [],
                    "deepLink": {
                        "view": "worktrees",
                        "runId": run_id,
                        "taskId": task_id,
                        "dispatchId": dispatch_id,
                    },
                }
                key = task_id or ("dispatch:" + dispatch_id)
                recency = (_dispatch_time(dispatch), index)
                current = failed_best.get(key)
                if current is None or recency > current[0]:
                    failed_best[key] = (recency, item)
                continue

            if status in WAITING_DISPATCH_STATUSES:
                if status == "queued":
                    waiting_human = _dispatch_waiting_on_human(dispatch)
                    gate_open = bool((task or {}).get("gateOpen"))
                    if not (waiting_human or gate_open):
                        continue
                if (dispatch_id in open_gates_by_dispatch
                        or (task_id and task_id in open_gates_by_task)):
                    continue
                if dispatch_id in seen_waiting:
                    continue
                seen_waiting.add(dispatch_id)
                detail = _first_nonempty(
                    status, dispatch.get("queueReason"))
                waiting_items.append({
                    "id": "dispatch_waiting:%s" % dispatch_id,
                    "kind": "dispatch_waiting",
                    "source": "orchestration",
                    "workspaceId": workspace_id,
                    "title": _clip(
                        "Worker 等待：" + task_title, DEFAULT_TITLE_LIMIT),
                    "detail": _clip(detail, DISPATCH_DETAIL_LIMIT),
                    "createdAt": _dispatch_time(dispatch),
                    "actions": [{"id": "inspect", "label": "查看 Worker"}],
                    "risk": "medium",
                    "options": [],
                    "deepLink": {
                        "view": "worktrees",
                        "runId": run_id,
                        "taskId": task_id,
                        "dispatchId": dispatch_id,
                    },
                })

        items = [row[1] for row in failed_best.values()]
        items.extend(waiting_items)
        return items

    # ---------------------------------------------------- external agents
    def _collect_external_agents(self) -> List[Dict[str, Any]]:
        store = self.external_agents
        if store is None:
            return []
        pending_fn = getattr(store, "pending_results", None)
        if not callable(pending_fn):
            return []
        try:
            rows = pending_fn()
        except Exception:
            return []
        if not isinstance(rows, list):
            return []
        items: List[Dict[str, Any]] = []
        for task in rows:
            if not isinstance(task, dict):
                continue
            try:
                task_id = _text(task.get("id"))
                if not task_id:
                    continue
                title_text = _text(task.get("title")) or task_id
                result = task.get("result")
                result = result if isinstance(result, dict) else {}
                failed = (
                    _text(task.get("status")).lower() == "failed"
                    or result.get("ok") is False)
                prefix = "外部 Agent 失败：" if failed else "外部 Agent 完成："
                detail = _text(result.get("output"))
                if len(detail) > EXTERNAL_DETAIL_LIMIT:
                    detail = detail[-EXTERNAL_DETAIL_LIMIT:]
                items.append({
                    "id": "external_result:%s" % task_id,
                    "kind": "external_result",
                    "source": "external_agents",
                    "workspaceId": "",
                    "title": _clip(prefix + title_text, DEFAULT_TITLE_LIMIT),
                    "detail": detail,
                    "createdAt": str(task.get("completedAt") or ""),
                    "actions": [{"id": "view", "label": "查看结果"}],
                    "risk": "low",
                    "options": [],
                    "deepLink": {
                        "view": "external",
                        "agentId": str(task.get("agentId") or ""),
                        "taskId": task_id,
                    },
                })
            except Exception:
                continue
        return items

    # --------------------------------------------------------------- rework
    def _collect_rework_escalations(self) -> List[Dict[str, Any]]:
        rework = self.rework
        if rework is None:
            return []
        escalations_fn = getattr(rework, "escalations", None)
        if not callable(escalations_fn):
            return []
        try:
            rows = escalations_fn()
        except Exception:
            return []
        if not isinstance(rows, list):
            return []
        items: List[Dict[str, Any]] = []
        seen = set()
        for row in rows:
            if not isinstance(row, dict):
                continue
            try:
                chain_id = _text(row.get("chainId"))
                if not chain_id or chain_id in seen:
                    continue
                seen.add(chain_id)
                code_run_id = _text(row.get("codeRunId")) or chain_id
                label = _text(row.get("title")) or "返工已达上限"
                attempts = _nonnegative_int(row.get("attempts"), 0)
                max_attempts = _nonnegative_int(row.get("maxAttempts"), 0)
                if max_attempts <= 0:
                    max_attempts = _nonnegative_int(row.get("max"), 0)
                budget = _nonnegative_int(row.get("budgetTokens"), 0)
                spent = _nonnegative_int(row.get("spentTokens"), 0)
                reason = _rework_reason_label(row.get("reason"))
                items.append({
                    "id": "rework:" + chain_id,
                    "kind": "rework_exhausted",
                    "source": "rework",
                    "workspaceId": "",
                    "title": _clip(
                        "返工升级：" + label, DEFAULT_TITLE_LIMIT),
                    "detail": (
                        "已自动返工 %d/%d 次 · 原因：%s · "
                        "已用 %d/%d tokens"
                        % (attempts, max_attempts, reason,
                           spent, budget)),
                    "createdAt": str(row.get("escalatedAt") or ""),
                    "actions": [{"id": "view", "label": "查看交付卡"}],
                    "risk": "medium",
                    "options": [],
                    "deepLink": {
                        "view": "worktrees",
                        "codeRunId": code_run_id,
                        "open": "delivery",
                    },
                })
            except Exception:
                continue
        return items

    # ------------------------------------------------------------ workflows
    def _collect_workflow_asks(self) -> List[Dict[str, Any]]:
        wf = self.workflows
        if wf is None:
            return []
        list_asks = getattr(wf, "list_asks", None)
        if not callable(list_asks):
            return []
        try:
            rows = list_asks(status="pending")
        except TypeError:
            try:
                rows = list_asks("pending")
            except Exception:
                return []
        except Exception:
            return []
        if not isinstance(rows, list):
            return []
        items: List[Dict[str, Any]] = []
        seen = set()
        for raw in rows:
            if not isinstance(raw, dict):
                continue
            try:
                status = _text(raw.get("status")).lower()
                if status and status != "pending":
                    continue
                ask_id = _text(raw.get("id"))
                if not ask_id or ask_id in seen:
                    continue
                seen.add(ask_id)
                workflow_name = (
                    _text(raw.get("workflowName"))
                    or _text(raw.get("workflowId"))
                    or "工作流"
                )
                items.append({
                    "id": "workflow_ask:%s" % ask_id,
                    "kind": "workflow_ask",
                    "source": "workflows",
                    "workspaceId": "",
                    "title": _clip(
                        "工作流需要回答：" + workflow_name,
                        DEFAULT_TITLE_LIMIT),
                    "detail": _clip(
                        raw.get("question"), QUESTION_DETAIL_LIMIT),
                    "createdAt": str(raw.get("createdAt") or ""),
                    "actions": [{"id": "answer", "label": "回答"}],
                    "risk": "medium",
                    "options": _options(raw.get("options")),
                    "deepLink": {
                        "view": "workflows",
                        "workflowRunId": str(raw.get("runId") or ""),
                        "stepId": str(raw.get("stepId") or ""),
                        "workflowId": str(raw.get("workflowId") or ""),
                    },
                })
            except Exception:
                continue
        return items


def collect(state_dir=None, *, orchestration=None, workflows=None,
            agent_chat_module=None, workspaces=None,
            external_agents=None, rework=None) -> Dict[str, Any]:
    """Module-level convenience wrapper around :class:`NeedsYouCollector`."""
    return NeedsYouCollector(
        state_dir,
        orchestration=orchestration,
        workflows=workflows,
        agent_chat_module=agent_chat_module,
        workspaces=workspaces,
        external_agents=external_agents,
        rework=rework,
    ).collect()
