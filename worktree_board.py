"""Worktree board aggregation and same-prompt Agent race backend (v1.94).

This module only reads existing stores and delegates creation/startup to the
existing orchestration hooks.  It intentionally contains no bridge imports so
the wiring layer can inject every dependency.
"""
from __future__ import annotations

import re
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import code_cleanup

try:
    import orchestration as _orchestration
except Exception:  # pragma: no cover - repository module is always present
    _orchestration = None

try:
    import session_workers as _session_workers
except Exception:  # pragma: no cover
    _session_workers = None

DEFAULT_PERMISSION_MODE = "auto-edits"
PERMISSION_MODES = ("supervised", "auto-edits", "auto", "full")
PERMISSION_MODE_RANK = {mode: rank for rank, mode in enumerate(PERMISSION_MODES)}
if _orchestration is not None:
    PERMISSION_MODES = tuple(
        getattr(_orchestration, "PERMISSION_MODES", PERMISSION_MODES))
    DEFAULT_PERMISSION_MODE = getattr(
        _orchestration, "DEFAULT_PERMISSION_MODE", DEFAULT_PERMISSION_MODE)
    _rank = getattr(_orchestration, "PERMISSION_MODE_RANK", None)
    if isinstance(_rank, dict) and _rank:
        PERMISSION_MODE_RANK = dict(_rank)
    else:
        PERMISSION_MODE_RANK = {
            mode: rank for rank, mode in enumerate(PERMISSION_MODES)}

_AGENT_PROVIDER = dict(
    getattr(_session_workers, "AGENT_PROVIDER", {}) or {}) or {
        "claude": "anthropic", "codex": "openai"}

STATUS_WEIGHT = {
    "blocked": 0, "review": 1, "working": 2,
    "failed": 3, "done": 4, "idle": 5,
}
RACE_MIN_AGENTS = 2
RACE_MAX_AGENTS = 4
RACE_PROMPT_MAX = 8000
TITLE_MAX = 120
EFFORT_LEVELS = ("minimal", "low", "medium", "high", "xhigh", "max")
AGENT_KIND_RE = re.compile(
    r"cursor-agent|opencode|claude|codex|gemini|aider|goose")
MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$")


class WorktreeBoardError(RuntimeError):
    def __init__(self, message, code="bad_request", status=400):
        super().__init__(str(message))
        self.code = str(code or "bad_request")
        try:
            self.status = int(status or 400)
        except (TypeError, ValueError):
            self.status = 400


def _text(value: Any, limit: int = 4000) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        value = str(value)
    return value.strip()[:limit]


def _int(value: Any, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _nonnegative_int(value: Any) -> int:
    return max(0, _int(value, 0))


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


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


def _ts_key(value: Any) -> float:
    parsed = _parse_iso(value)
    if parsed is None:
        return 0.0
    try:
        return parsed.timestamp()
    except (OSError, OverflowError, ValueError):
        return 0.0


def _latest_iso(*values: Any) -> str:
    best = ""
    best_key = None
    for value in values:
        text = _text(value, 80)
        if not text:
            continue
        parsed = _parse_iso(text)
        key = ((1, parsed.timestamp(), text) if parsed is not None
               else (0, 0.0, text))
        if best_key is None or key > best_key:
            best = text
            best_key = key
    return best


def _is_chinese(text: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", str(text or "")))


def _orchestration_error_type():
    cls = (getattr(_orchestration, "OrchestrationError", None)
           if _orchestration is not None else None)
    return cls if isinstance(cls, type) else None


def _hook_error(exc: Exception, prefix: str) -> WorktreeBoardError:
    if isinstance(exc, WorktreeBoardError):
        return exc
    orch_cls = _orchestration_error_type()
    if orch_cls is not None and isinstance(exc, orch_cls):
        code = _text(getattr(exc, "code", ""), 60) or "bad_request"
        status = _int(getattr(exc, "status", 400), 400) or 400
        if status < 400 or status > 599:
            status = 400
        return WorktreeBoardError(str(exc) or prefix, code, status)
    message = str(exc) or prefix
    if not _is_chinese(message):
        message = prefix + "：" + message
    return WorktreeBoardError(message[:400], "bad_request", 400)


def _store_error(exc: Exception, prefix: str) -> WorktreeBoardError:
    if isinstance(exc, WorktreeBoardError):
        return exc
    code = _text(getattr(exc, "code", ""), 60) or "bad_request"
    status = _int(getattr(exc, "status", 400), 400) or 400
    if status < 400 or status > 599:
        status = 400
    message = str(exc) or prefix
    orch_cls = _orchestration_error_type()
    preserve = orch_cls is not None and isinstance(exc, orch_cls)
    if not preserve and not _is_chinese(message):
        message = prefix + "：" + message
    return WorktreeBoardError(message[:400], code, status)


def _validate_permission_mode(value: Any) -> str:
    fn = (getattr(_orchestration, "_validate_permission_mode", None)
          if _orchestration is not None else None)
    if callable(fn):
        return fn(value)
    if not isinstance(value, str) or value not in PERMISSION_MODE_RANK:
        raise WorktreeBoardError(
            "permissionMode must be one of: " + ", ".join(PERMISSION_MODES),
            "bad_permission_mode", 400)
    return value


def _validate_model(value: Any) -> str:
    fn = (getattr(_orchestration, "_validate_model", None)
          if _orchestration is not None else None)
    if callable(fn):
        return fn(value)
    model = _text(value, 200)
    if not model:
        return ""
    if not MODEL_RE.fullmatch(model):
        raise WorktreeBoardError(
            "model must use letters, digits and ._:/@+- only (max 200 chars)",
            "bad_model", 400)
    return model


def _validate_effort(value: Any) -> str:
    fn = (getattr(_orchestration, "_validate_effort", None)
          if _orchestration is not None else None)
    if callable(fn):
        return fn(value)
    effort = _text(value, 20).lower()
    if not effort:
        return ""
    if effort not in EFFORT_LEVELS:
        raise WorktreeBoardError(
            "effort must be one of: " + ", ".join(EFFORT_LEVELS),
            "bad_effort", 400)
    return effort


def _validate_base_branch(value: Any) -> str:
    fn = (getattr(_orchestration, "_validate_base_branch", None)
          if _orchestration is not None else None)
    if callable(fn):
        return fn(value)
    branch = _text(value, 200)
    if not branch:
        return ""
    bad = (
        branch.startswith(("-", "/", ".")) or
        branch.endswith(("/", ".", ".lock")) or ".." in branch or
        "//" in branch or "@{" in branch or branch in ("HEAD", "@") or
        not re.fullmatch(r"[A-Za-z0-9._/-]+", branch) or
        any(part in ("", ".", "..") for part in branch.split("/")))
    if bad:
        raise WorktreeBoardError(
            "baseBranch is not a valid Git branch name", "bad_base_branch", 400)
    return branch


def derive_status(run=None, dispatch=None, pr_watch=None,
                  gate_open=False) -> Dict[str, str]:
    """Resolve one worktree status from gate, dispatch, PR and code run."""
    if gate_open:
        return {"status": "blocked", "reason": "gate_open"}
    if isinstance(dispatch, dict) and dispatch:
        dstatus = _text(dispatch.get("status"), 40).lower()
        if dstatus == "queued":
            return {"status": "idle", "reason": "queued"}
        if dstatus in ("starting", "running"):
            return {"status": "working", "reason": dstatus}
        if dstatus in ("idle", "waiting", "waiting_input", "waiting_approval"):
            return {"status": "blocked", "reason": dstatus}
        if dstatus == "failed":
            return {"status": "failed", "reason": "dispatch_failed"}
        if dstatus in ("stopped", "superseded"):
            return {"status": "idle", "reason": dstatus}
        if dstatus == "completed":
            task_status = _text(dispatch.get("taskStatus"), 40).lower()
            if task_status == "done":
                return {"status": "done", "reason": "accepted"}
            last = (pr_watch.get("lastStatus")
                    if isinstance(pr_watch, dict) else None)
            last = last if isinstance(last, dict) else {}
            checks = last.get("checks")
            checks = checks if isinstance(checks, dict) else {}
            if _int(checks.get("failing"), 0) > 0:
                return {"status": "blocked", "reason": "pr_checks_failing"}
            if _text(last.get("mergeable"), 40).upper() == "CONFLICTING":
                return {"status": "blocked", "reason": "pr_conflict"}
            if _text(last.get("reviewDecision"), 60).upper() == "CHANGES_REQUESTED":
                return {"status": "blocked", "reason": "pr_changes_requested"}
            if _text(last.get("state"), 40).upper() == "MERGED":
                return {"status": "done", "reason": "pr_merged"}
            return {"status": "review", "reason": "awaiting_acceptance"}
        return {"status": "idle", "reason": "unknown"}
    if isinstance(run, dict) and run:
        rstatus = _text(run.get("status"), 40).lower()
        if rstatus in ("starting", "running", "queued"):
            return {"status": "working", "reason": rstatus}
        if rstatus == "waiting_approval":
            return {"status": "review", "reason": "awaiting_acceptance"}
        if rstatus in ("done", "committed"):
            return {"status": "done", "reason": rstatus}
        if rstatus == "failed":
            return {"status": "failed", "reason": "run_failed"}
        if rstatus == "stopped":
            return {"status": "idle", "reason": "stopped"}
        return {"status": "idle", "reason": "unknown"}
    return {"status": "idle", "reason": "unknown"}


def _card_title(task: Any, run: Any, code_run: Any) -> str:
    candidates: List[Any] = []
    if isinstance(task, dict):
        candidates.append(task.get("title"))
    if isinstance(run, dict):
        candidates.append(run.get("objective"))
    if isinstance(code_run, dict):
        prompt = code_run.get("prompt")
        if isinstance(prompt, str):
            lines = prompt.strip().splitlines()
            candidates.append(lines[0] if lines else "")
    for value in candidates:
        text = _text(value, 4000)
        if text:
            return text[:TITLE_MAX]
    return ""


def _agent_kind(dispatch: Any, run: Any, code_run: Any) -> str:
    names: List[Any] = []
    cmds: List[Any] = []
    if isinstance(dispatch, dict):
        names.append(dispatch.get("agentName"))
        cmds.append(dispatch.get("agentCmd"))
    if isinstance(run, dict):
        names.append(run.get("agentName"))
        cmds.append(run.get("agentCmd"))
    if isinstance(code_run, dict):
        cmds.append(code_run.get("agentCmd"))
    for value in names + cmds:
        text = _text(value, 4000).lower()
        if not text:
            continue
        match = AGENT_KIND_RE.search(text)
        if match:
            return match.group(0)
    return ""


def _normalized_checks(raw: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {
        "total": 0, "passing": 0, "failing": 0, "pending": 0,
    }
    if isinstance(raw, dict):
        for key in ("total", "passing", "failing", "pending", "skipped"):
            if key in raw:
                out[key] = _nonnegative_int(raw.get(key))
    return out


def _pr_info(watch: Any, pr_url: str) -> Optional[Dict[str, Any]]:
    if not isinstance(watch, dict):
        return None
    status = watch.get("lastStatus")
    status = status if isinstance(status, dict) else {}
    failing_raw = status.get("failingChecks")
    failing: List[Any] = []
    if isinstance(failing_raw, list):
        for row in failing_raw[:50]:
            if isinstance(row, dict):
                failing.append(dict(row))
            elif isinstance(row, str):
                failing.append({
                    "name": _text(row, 200), "status": "", "conclusion": "",
                })
    return {
        "url": _text(watch.get("prUrl"), 500) or pr_url,
        "state": _text(status.get("state"), 40),
        "mergeable": _text(status.get("mergeable"), 40),
        "reviewDecision": _text(status.get("reviewDecision"), 60),
        "checks": _normalized_checks(status.get("checks")),
        "failingChecks": failing,
        "watchId": _text(watch.get("id"), 80),
        "updatedAt": _text(watch.get("updatedAt"), 80),
    }


def _comments_count(watch: Any, code_run: Any) -> int:
    count = 0
    if isinstance(watch, dict):
        status = watch.get("lastStatus")
        if isinstance(status, dict):
            count = _nonnegative_int(status.get("commentsCount"))
    if count > 0:
        return count
    comments = (code_run.get("reviewComments")
                if isinstance(code_run, dict) else None)
    return len(comments) if isinstance(comments, list) else 0


class WorktreeBoard:
    def __init__(self, state_dir, *, orchestration=None, workspaces=None,
                 pr_watches=None, workflows=None, agent_chat_module=None,
                 local_agents=None, worker_hooks_getter=None,
                 provider_chat_fn=None):
        self.state_dir = str(state_dir or "")
        self.orchestration = orchestration
        self.workspaces = workspaces
        self.pr_watches = pr_watches
        self.workflows = workflows
        self.agent_chat_module = agent_chat_module
        self.local_agents = local_agents
        self.worker_hooks_getter = worker_hooks_getter
        self.provider_chat_fn = provider_chat_fn

    # ------------------------------------------------------------- cards

    def _pr_watch_store(self):
        store = self.pr_watches
        if callable(store):
            try:
                return store()
            except Exception:
                return None
        return store

    def _list_watches(self) -> List[Dict[str, Any]]:
        store = self._pr_watch_store()
        list_watches = (getattr(store, "list_watches", None)
                        if store is not None else None)
        if not callable(list_watches):
            return []
        try:
            rows = list_watches()
        except Exception:
            return []
        if not isinstance(rows, list):
            return []
        return [row for row in rows if isinstance(row, dict)]

    def _orchestration_index(self):
        mapping: Dict[str, Dict[str, Any]] = {}
        gates_cache: Dict[str, List[Dict[str, Any]]] = {}
        if self.orchestration is None:
            return mapping, gates_cache
        list_runs = getattr(self.orchestration, "list_runs", None)
        if not callable(list_runs):
            return mapping, gates_cache
        try:
            runs = list_runs()
        except Exception:
            runs = []
        if not isinstance(runs, list):
            runs = []
        tasks_for_run = getattr(self.orchestration, "tasks_for_run", None)
        for run in runs:
            if not isinstance(run, dict):
                continue
            if run.get("removed") or run.get("archived"):
                continue
            run_id = _text(run.get("id"), 80)
            if not run_id or not callable(tasks_for_run):
                continue
            try:
                tasks = tasks_for_run(run_id)
            except Exception:
                tasks = []
            if not isinstance(tasks, list):
                tasks = []
            for task in tasks:
                if not isinstance(task, dict):
                    continue
                if (task.get("removed") or task.get("archived") or
                        task.get("removedAt")):
                    continue
                dispatches = task.get("dispatches")
                if not isinstance(dispatches, list):
                    dispatches = []
                for dispatch in dispatches:
                    if not isinstance(dispatch, dict):
                        continue
                    if (dispatch.get("removed") or
                            dispatch.get("archived") or
                            dispatch.get("removedAt")):
                        continue
                    code_run_id = _text(dispatch.get("codeRunId"), 80)
                    if not code_run_id:
                        continue
                    current = mapping.get(code_run_id)
                    if current is not None:
                        previous_ts = _ts_key(
                            current["dispatch"].get("createdAt"))
                        new_ts = _ts_key(dispatch.get("createdAt"))
                        if new_ts < previous_ts:
                            continue
                    mapping[code_run_id] = {
                        "run": run, "task": task, "dispatch": dispatch,
                    }
        return mapping, gates_cache

    def _gates_for_run(self, run: Any,
                       gates_cache: Dict[str, List[Dict[str, Any]]]
                       ) -> List[Dict[str, Any]]:
        run_id = _text((run or {}).get("id") if isinstance(run, dict) else "", 80)
        if not run_id:
            return []
        if run_id in gates_cache:
            return gates_cache[run_id]
        list_gates = getattr(self.orchestration, "list_gates", None)
        gates: List[Dict[str, Any]] = []
        if callable(list_gates):
            try:
                rows = list_gates(run_id)
            except Exception:
                rows = []
            if isinstance(rows, list):
                gates = [row for row in rows if isinstance(row, dict)]
        gates_cache[run_id] = gates
        return gates

    def _gate_open_for(self, task: Any, dispatch: Any, run: Any,
                       gates_cache: Dict[str, List[Dict[str, Any]]]) -> bool:
        if isinstance(task, dict) and task.get("gateOpen"):
            return True
        if not isinstance(run, dict):
            return False
        if not isinstance(task, dict) and not isinstance(dispatch, dict):
            return False
        task_id = _text((task or {}).get("id"), 80) if isinstance(task, dict) else ""
        dispatch_id = (_text((dispatch or {}).get("id"), 80)
                       if isinstance(dispatch, dict) else "")
        for gate in self._gates_for_run(run, gates_cache):
            if _text(gate.get("status"), 20).lower() != "open":
                continue
            gate_dispatch = _text(gate.get("dispatchId"), 80)
            gate_task = _text(gate.get("taskId"), 80)
            if gate_dispatch:
                if dispatch_id and gate_dispatch == dispatch_id:
                    return True
            elif task_id and gate_task == task_id:
                return True
        return False

    @staticmethod
    def _watch_for(code_run: Dict[str, Any], run: Any,
                   watches: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        code_run_id = _text(code_run.get("id"), 80)
        pool: List[Dict[str, Any]] = []
        if code_run_id:
            pool = [row for row in watches
                    if _text(row.get("codeRunId"), 80) == code_run_id]
        if not pool and isinstance(run, dict):
            run_id = _text(run.get("id"), 80)
            if run_id:
                pool = [row for row in watches
                        if _text(row.get("runId"), 80) == run_id]
        if not pool:
            return None
        return max(pool, key=lambda row: (
            _ts_key(row.get("createdAt")),
            _text(row.get("createdAt"), 80),
            _text(row.get("id"), 80),
        ))

    def list_cards(self, workspace_id="", limit=50) -> Dict[str, Any]:
        generated_at = _now_iso()
        if self.orchestration is None or self.workspaces is None:
            return {
                "cards": [],
                "count": 0,
                "total": 0,
                "hasMore": False,
                "generatedAt": generated_at,
            }
        workspace_id = _text(workspace_id, 120)
        limit_value = _int(limit, 50) if limit is not None else 50
        limit_value = max(1, min(200, limit_value))

        names: Dict[str, str] = {}
        list_workspaces = getattr(self.workspaces, "list_workspaces", None)
        if callable(list_workspaces):
            try:
                workspace_rows = list_workspaces()
            except Exception:
                workspace_rows = []
            if isinstance(workspace_rows, list):
                for row in workspace_rows:
                    if not isinstance(row, dict):
                        continue
                    wid = _text(row.get("id"), 120)
                    if wid:
                        names[wid] = _text(row.get("name"), 120)

        list_runs = getattr(self.workspaces, "list_runs", None)
        code_runs: List[Dict[str, Any]] = []
        if callable(list_runs):
            try:
                rows = list_runs(workspace_id)
            except Exception:
                rows = []
            if isinstance(rows, list):
                code_runs = [row for row in rows if isinstance(row, dict)]

        index, gates_cache = self._orchestration_index()
        watches = self._list_watches()
        cards: List[Dict[str, Any]] = []

        for code_run in code_runs:
            code_run_id = _text(code_run.get("id"), 80)
            if not code_run_id:
                continue
            entry = index.get(code_run_id) or {}
            run = entry.get("run") if isinstance(entry.get("run"), dict) else None
            task = entry.get("task") if isinstance(entry.get("task"), dict) else None
            dispatch = (entry.get("dispatch")
                        if isinstance(entry.get("dispatch"), dict) else None)
            watch = self._watch_for(code_run, run, watches)
            gate_open = self._gate_open_for(task, dispatch, run, gates_cache)
            dispatch_status = None
            if dispatch is not None:
                dispatch_status = {
                    "status": _text(dispatch.get("status"), 40).lower(),
                    "taskStatus": _text(
                        (task or {}).get("status"), 40).lower(),
                }
            resolved = derive_status(
                run=code_run, dispatch=dispatch_status,
                pr_watch=watch, gate_open=gate_open)
            workspace_id_value = (
                _text(code_run.get("workspaceId"), 120) or
                _text((run or {}).get("workspaceId"), 120))
            pr_url = (_text(code_run.get("prUrl"), 500) or
                      _text((watch or {}).get("prUrl"), 500))
            agent_name = (
                _text((dispatch or {}).get("agentName"), 80) or
                _text((run or {}).get("agentName"), 80))
            model = (
                _text((dispatch or {}).get("model"), 200) or
                _text((run or {}).get("model"), 200) or
                _text(code_run.get("model"), 200))
            branch = (
                _text(code_run.get("branch"), 200) or
                _text((dispatch or {}).get("branch"), 200))
            worktree = (
                _text(code_run.get("worktree"), 500) or
                _text((dispatch or {}).get("worktree"), 500))
            created_at = (
                _text(code_run.get("createdAt"), 80) or
                _text((dispatch or {}).get("createdAt"), 80))
            ended_at = (
                _text(code_run.get("endedAt"), 80) or
                _text((dispatch or {}).get("endedAt"), 80))
            updated_at = _latest_iso(
                code_run.get("updatedAt"), code_run.get("endedAt"),
                (dispatch or {}).get("updatedAt"),
                (run or {}).get("updatedAt"))
            card = {
                "id": code_run_id,
                "codeRunId": code_run_id,
                "runId": _text((run or {}).get("id"), 80),
                "dispatchId": _text((dispatch or {}).get("id"), 80),
                "taskId": _text((task or {}).get("id"), 80),
                "workspaceId": workspace_id_value,
                "workspaceName": names.get(workspace_id_value, ""),
                "title": _card_title(task, run, code_run),
                "branch": branch,
                "worktree": worktree,
                "agentName": agent_name,
                "agentKind": _agent_kind(dispatch, run, code_run),
                "model": model,
                "status": resolved["status"],
                "statusReason": resolved["reason"],
                "prUrl": pr_url,
                "pr": _pr_info(watch, pr_url),
                "commentsCount": _comments_count(watch, code_run),
                "sessionId": _text((run or {}).get("mainSessionId"), 120),
                "createdAt": created_at,
                "updatedAt": updated_at,
                "endedAt": ended_at,
            }
            cards.append(card)

        cards.sort(key=lambda card: (
            STATUS_WEIGHT.get(card.get("status"), 5),
            -_ts_key(card.get("updatedAt")),
        ))
        total = len(cards)
        cards = cards[:limit_value]
        return {
            "cards": cards,
            "count": len(cards),
            "total": total,
            "hasMore": total > len(cards),
            "generatedAt": generated_at,
        }

    # ------------------------------------------------------------- cleanup

    @staticmethod
    def _cleanup_keep_days(body: Dict[str, Any]) -> int:
        raw = body.get("keepDays", 0)
        value: Optional[int] = None
        if isinstance(raw, bool):
            value = None
        elif isinstance(raw, int):
            value = raw
        elif isinstance(raw, str):
            text = raw.strip()
            if re.fullmatch(r"-?\d+", text):
                try:
                    value = int(text)
                except ValueError:
                    value = None
        if value is None or value < 0 or value > 3650:
            raise WorktreeBoardError(
                "keepDays 必须是 0-3650 的整数", "bad_keep_days", 400)
        return value

    def cleanup_worktrees(self, body: Any = None) -> Dict[str, Any]:
        if self.workspaces is None:
            raise WorktreeBoardError(
                "工作树服务暂不可用", "workbench_unavailable", 503)
        body = body if isinstance(body, dict) else {}
        dry_run = bool(body.get("dryRun"))
        keep_days = self._cleanup_keep_days(body)
        workspace_id = _text(body.get("workspaceId"), 120)
        try:
            return code_cleanup.cleanup_worktrees(
                self.workspaces, dry_run=dry_run, keep_days=keep_days,
                workspace_id=workspace_id)
        except WorktreeBoardError:
            raise
        except Exception:
            raise WorktreeBoardError(
                "清理旧工作树失败", "cleanup_failed", 500)

    # ------------------------------------------------------------- race

    def _live_dispatch(self, dispatch_id: Any) -> Optional[Dict[str, Any]]:
        dispatch_id = _text(dispatch_id, 80)
        if not dispatch_id or self.orchestration is None:
            return None
        lookup = getattr(self.orchestration, "_dispatch", None)
        if not callable(lookup):
            return None
        try:
            live = lookup(dispatch_id)
        except Exception:
            return None
        return live if isinstance(live, dict) else None

    def _live_dispatch_status(self, dispatch: Any) -> str:
        live = self._live_dispatch((dispatch or {}).get("id"))
        source = live if isinstance(live, dict) else (dispatch or {})
        return _text(source.get("status"), 40) or "queued"

    def _provider_ready(self, agent_kind: str) -> bool:
        module = self.agent_chat_module
        fn = (getattr(module, "_agent_provider_ready", None)
              if module is not None else None)
        if not callable(fn):
            return False
        try:
            return bool(fn(agent_kind))
        except Exception:
            return False

    def launch_race(self, body: Dict[str, Any]) -> Dict[str, Any]:
        if self.orchestration is None or self.workspaces is None:
            raise WorktreeBoardError(
                "工作树服务暂不可用", "workbench_unavailable", 503)
        body = body if isinstance(body, dict) else {}

        workspace_id = _text(body.get("workspaceId"), 120)
        if not workspace_id:
            raise WorktreeBoardError("请选择工作区", "workspace_not_found", 404)
        get_workspace = getattr(self.workspaces, "get_workspace", None)
        workspace = None
        if callable(get_workspace):
            try:
                workspace = get_workspace(workspace_id)
            except Exception:
                workspace = None
        if not isinstance(workspace, dict) or not workspace:
            raise WorktreeBoardError("工作区不存在", "workspace_not_found", 404)

        raw_prompt = body.get("prompt")
        prompt = raw_prompt.strip() if isinstance(raw_prompt, str) else ""
        if not prompt:
            raise WorktreeBoardError("请填写竞速题目", "bad_race_prompt", 400)
        if len(prompt) > RACE_PROMPT_MAX:
            raise WorktreeBoardError(
                "题目不能超过 8000 个字符", "bad_race_prompt", 400)

        raw_agents = body.get("agents")
        if not isinstance(raw_agents, list):
            raise WorktreeBoardError(
                "请提供 2–4 个竞速 Agent", "bad_race_agents", 400)
        if len(raw_agents) < RACE_MIN_AGENTS:
            raise WorktreeBoardError(
                "请至少选择 2 个 Agent", "bad_race_agents", 400)
        if len(raw_agents) > RACE_MAX_AGENTS:
            raise WorktreeBoardError(
                "最多选择 4 个 Agent", "bad_race_agents", 400)
        for item in raw_agents:
            if not isinstance(item, dict):
                raise WorktreeBoardError(
                    "竞速 Agent 配置格式不正确", "bad_race_agents", 400)

        agents_mod = self.local_agents
        if agents_mod is None:
            try:
                import local_agents as agents_mod  # type: ignore
            except Exception:
                agents_mod = None
        if agents_mod is None or not callable(
                getattr(agents_mod, "detect", None)):
            raise WorktreeBoardError(
                "Agent 检测不可用", "agents_unavailable", 503)
        try:
            entries = agents_mod.detect()
        except Exception:
            entries = []
        if not isinstance(entries, list):
            entries = []

        raw_body_permission = _text(body.get("permissionMode"), 40)
        if raw_body_permission:
            body_permission = _validate_permission_mode(raw_body_permission)
        else:
            body_permission = DEFAULT_PERMISSION_MODE

        resolved_agents: List[Dict[str, Any]] = []
        seen_combos = set()
        for raw in raw_agents:
            agent_kind = _text(raw.get("agentKind"), 40).lower()
            if not agent_kind:
                raise WorktreeBoardError(
                    "请为每个竞速 Agent 指定 agentKind",
                    "bad_race_agents", 400)
            entry = next(
                (row for row in entries
                 if isinstance(row, dict) and
                 str(row.get("id") or "").lower() == agent_kind),
                None)
            if not entry:
                raise WorktreeBoardError(
                    "未知的 Agent：" + agent_kind, "agent_unavailable", 400)
            agent_name = _text(entry.get("name"), 80) or agent_kind
            command = _text(entry.get("command"), 4000)
            if (not entry.get("found") or
                    not entry.get("available", True) or
                    not entry.get("versionOk", True) or not command):
                raise WorktreeBoardError(
                    "未检测到可用的 %s，请先在设置中安装并检查" % agent_name,
                    "agent_unavailable", 400)
            provider_ready = self._provider_ready(agent_kind)
            readiness_fn = getattr(agents_mod, "readiness", None)
            info: Dict[str, Any] = {}
            if callable(readiness_fn):
                try:
                    raw_info = readiness_fn(
                        entry, provider_ready=provider_ready)
                    if isinstance(raw_info, dict):
                        info = raw_info
                except Exception:
                    info = {}
            state = _text(info.get("state"), 40).lower()
            if state in ("not_installed", "version_unusable",
                         "permission_denied"):
                raise WorktreeBoardError(
                    _text(info.get("reason"), 300) or
                    "%s 当前不可用，请先在设置中检查" % agent_name,
                    "agent_unavailable", 400)
            if state == "needs_login" and not provider_ready:
                raise WorktreeBoardError(
                    "%s 尚未登录，请先在设置中登录或配置对应 Provider 密钥"
                    % agent_name,
                    "agent_needs_login", 400)

            raw_permission = _text(raw.get("permissionMode"), 40)
            permission_mode = (
                _validate_permission_mode(raw_permission)
                if raw_permission else body_permission)
            model = _validate_model(raw.get("model"))
            effort = _validate_effort(raw.get("effort"))
            combo = (agent_kind, model, effort, permission_mode)
            if combo in seen_combos:
                raise WorktreeBoardError(
                    "同一 Agent 组合不能重复", "duplicate_race_agent", 400)
            seen_combos.add(combo)
            provider_id = (
                _AGENT_PROVIDER.get(agent_kind, "")
                if provider_ready else "")
            resolved_agents.append({
                "agentKind": agent_kind,
                "agentName": agent_name,
                "command": command,
                "model": model,
                "effort": effort,
                "permissionMode": permission_mode,
                "providerId": provider_id,
            })

        base_branch = _validate_base_branch(body.get("baseBranch"))

        hooks: Dict[str, Any] = {}
        if callable(self.worker_hooks_getter):
            try:
                raw_hooks = self.worker_hooks_getter()
            except Exception as exc:
                raise WorktreeBoardError(
                    "Worker 校验不可用：" + _text(str(exc), 200),
                    "workbench_hooks_unavailable", 503)
            if isinstance(raw_hooks, dict):
                hooks = raw_hooks

        first = resolved_agents[0]
        max_permission = max(
            (agent["permissionMode"] for agent in resolved_agents),
            key=lambda mode: PERMISSION_MODE_RANK.get(mode, 0))
        run_body: Dict[str, Any] = {
            "workspaceId": workspace_id,
            "objective": prompt[:120],
            "source": "workbench-race",
            "concurrency": len(resolved_agents),
            "permissionMode": max_permission,
            "agentName": first["agentName"],
            "agentCmd": first["command"],
            "workerCmd": first["command"],
        }
        if first["providerId"]:
            run_body["providerId"] = first["providerId"]
        if first["model"]:
            run_body["model"] = first["model"]
        if first["effort"]:
            run_body["effort"] = first["effort"]
        if base_branch:
            run_body["baseBranch"] = base_branch

        creation_validate = hooks.get("creation_validate")
        if callable(creation_validate):
            try:
                creation_validate(run_body)
            except Exception as exc:
                raise _hook_error(exc, "竞速参数校验失败")

        try:
            run = self.orchestration.create_run(run_body)
        except Exception as exc:
            raise _store_error(exc, "创建竞速运行失败")
        if not isinstance(run, dict) or not _text(run.get("id"), 80):
            raise WorktreeBoardError(
                "创建竞速运行失败", "race_create_failed", 500)
        run_id = _text(run.get("id"), 80)

        worker_validate = hooks.get("worker_validate")
        worker_start = hooks.get("worker_start")
        record_failure = hooks.get("record_failure")
        items: List[Dict[str, Any]] = []
        success_count = 0

        for index, agent in enumerate(resolved_agents, start=1):
            task_body = {
                "title": "竞速 %d · %s" % (index, agent["agentName"]),
                "spec": prompt,
                "source": "workbench-race",
            }
            try:
                task = self.orchestration.add_task(run_id, task_body)
            except Exception as exc:
                raise _store_error(exc, "创建竞速任务失败")
            if not isinstance(task, dict) or not _text(task.get("id"), 80):
                raise WorktreeBoardError(
                    "创建竞速任务失败", "race_create_failed", 500)

            dispatch_body: Dict[str, Any] = {
                "agentName": agent["agentName"],
                "agentCmd": agent["command"],
                "source": "workbench-race",
                "permissionMode": agent["permissionMode"],
            }
            for key in ("model", "effort", "providerId"):
                if agent.get(key):
                    dispatch_body[key] = agent[key]
            if base_branch:
                dispatch_body["baseBranch"] = base_branch

            if callable(worker_validate):
                try:
                    worker_validate(run, task, dispatch_body)
                except Exception as exc:
                    raise _hook_error(exc, "Worker 派发校验失败")

            try:
                dispatch = self.orchestration.create_dispatch(
                    task["id"], dispatch_body)
            except Exception as exc:
                raise _store_error(exc, "派发竞速 Worker 失败")
            if not isinstance(dispatch, dict) or not _text(
                    dispatch.get("id"), 80):
                raise WorktreeBoardError(
                    "派发竞速 Worker 失败", "race_create_failed", 500)

            item: Dict[str, Any] = {
                "agentKind": agent["agentKind"],
                "agentName": agent["agentName"],
                "status": _text(dispatch.get("status"), 40) or "queued",
                "taskId": _text(task.get("id"), 80),
                "dispatchId": _text(dispatch.get("id"), 80),
                "codeRunId": "",
                "error": "",
            }
            if not callable(worker_start):
                item["error"] = "Worker 启动能力不可用"
                item["status"] = self._live_dispatch_status(dispatch)
                items.append(item)
                continue
            try:
                code_run = worker_start(dispatch)
            except Exception as exc:
                if callable(record_failure):
                    try:
                        record_failure(dispatch, exc)
                    except Exception:
                        pass
                item["error"] = (
                    _text(str(exc), 300) or
                    exc.__class__.__name__ or "worker_start_failed")
                item["status"] = self._live_dispatch_status(dispatch)
                items.append(item)
                continue

            code_run_id = ""
            if isinstance(code_run, dict):
                code_run_id = _text(code_run.get("id"), 80)
            elif isinstance(code_run, str):
                code_run_id = _text(code_run, 80)
            live = self._live_dispatch(dispatch.get("id"))
            if isinstance(live, dict):
                if not code_run_id:
                    code_run_id = _text(live.get("codeRunId"), 80)
                item["status"] = _text(live.get("status"), 40) or item["status"]
            if not code_run_id and isinstance(code_run, dict):
                code_run_id = _text(code_run.get("codeRunId"), 80)
            item["codeRunId"] = code_run_id
            success_count += 1
            items.append(item)

        return {
            "run": {
                "id": run_id,
                "objective": (_text(run.get("objective"), 300) or
                              prompt[:120]),
                "status": _text(run.get("status"), 40) or "ready",
                "workspaceId": (_text(run.get("workspaceId"), 120) or
                                workspace_id),
            },
            "items": items,
            "count": success_count,
        }
