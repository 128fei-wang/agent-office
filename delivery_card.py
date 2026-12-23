#!/usr/bin/env python3
"""Read-only delivery card aggregation for a Code Run (v1.96).

``GET /extensions/workbench/delivery?codeRunId=`` delegates here through
``extension_runtime``.  The module never writes to any store: it follows the
``continuedBy`` chain to its tail, joins orchestration task/run/dispatch and
PR-watch metadata, and reads main-session annotations straight from disk.
Every section degrades to an empty value when its dependency is missing or
raises, so a partial outage still returns a complete delivery card.
"""
from __future__ import annotations

import copy
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

MAX_CHAIN_HOPS = 20
MAX_DIFF_FILES = 50
TEST_OUTPUT_LIMIT = 4000
TITLE_LIMIT = 120
ERROR_TEXT_LIMIT = 300
DEFAULT_REWORK_MAX = 3

_AGENT_KIND_RE = re.compile(
    r"cursor-agent|opencode|claude|codex|gemini|aider|goose")


class DeliveryCardError(RuntimeError):
    """Flat API error with a stable code and HTTP status."""

    def __init__(self, message="bad request", code="bad_request", status=400):
        self.code = str(code or "bad_request")
        try:
            self.status = int(status or 400)
        except (TypeError, ValueError):
            self.status = 400
        super().__init__(str(message))


def _text(value: Any, limit: Optional[int] = None) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        value = str(value)
    value = value.strip()
    if limit is not None and len(value) > limit:
        value = value[:limit]
    return value


def _nonnegative_int(value: Any, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return parsed if parsed >= 0 else default


def _ts_key(value: Any) -> float:
    raw = _text(value, 80)
    if not raw:
        return 0.0
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        try:
            return float(raw)
        except ValueError:
            return 0.0
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    try:
        return parsed.timestamp()
    except (OSError, OverflowError, ValueError):
        return 0.0


def _is_not_found(exc: Exception) -> bool:
    if getattr(exc, "code", None) == "not_found":
        return True
    status = getattr(exc, "status", None)
    try:
        if status is not None and int(status) == 404:
            return True
    except (TypeError, ValueError):
        pass
    message = str(exc).strip().lower()
    return message in ("run not found", "code run not found", "not found")


def _successor_id(raw: Any) -> str:
    if isinstance(raw, dict):
        raw = raw.get("id") or raw.get("runId") or raw.get("codeRunId") or ""
    return _text(raw, 80)


def _pick_text(key: str, limit: int, *sources: Any) -> str:
    for source in sources:
        if isinstance(source, dict):
            value = _text(source.get(key), limit)
            if value:
                return value
    return ""


class DeliveryCard:
    """Read-only aggregator behind ``GET /extensions/workbench/delivery``."""

    def __init__(self, state_dir, *, code_workspaces=None, orchestration=None,
                 pr_watches=None, rework=None, session_annotations=None):
        self.state_dir = (Path(state_dir)
                          if state_dir not in (None, "") else None)
        self.code_workspaces = code_workspaces
        self.orchestration = orchestration
        self.pr_watches = pr_watches
        self.rework = rework
        self.session_annotations = session_annotations

    # ------------------------------------------------------------- public
    def get(self, code_run_id) -> Dict[str, Any]:
        requested = _text(code_run_id, 120)
        if not requested:
            raise DeliveryCardError(
                "codeRunId is required", "bad_request", 400)
        start_run = self._start_run(requested)
        chain = self._resolve_chain(requested, start_run)
        root = chain[0]
        tail = chain[-1]
        tail_id = _text(tail.get("id"), 80) or requested
        chain_ids = [cid for cid in
                     (_text(row.get("id"), 80) for row in chain) if cid]
        entry = self._orchestration_entry(chain_ids)
        target = self._build_target(tail, root, entry, tail_id)
        diff = self._build_diff(tail_id)
        checks = self._build_checks(tail, tail_id)
        comments = self._build_comments(tail_id)
        verdicts, rework, rework_available = (
            self._build_rework_with_verdicts(requested))
        delivery = {
            "target": target,
            "diff": diff,
            "checks": checks,
            "comments": comments,
            "annotations": {
                "count": self._annotations_count(target["mainSessionId"]),
            },
            "verdicts": verdicts,
            "rework": rework,
            "evidence": self._build_evidence(diff, checks),
            "actions": self._build_actions(
                checks["prUrl"], rework_available=rework_available),
        }
        return {"ok": True, "delivery": delivery}

    # -------------------------------------------------------------- runs
    def _get_run_optional(self, run_id: str) -> Optional[Dict[str, Any]]:
        store = self.code_workspaces
        get_run = getattr(store, "get_run", None) if store is not None else None
        if not callable(get_run):
            return None
        try:
            run = get_run(run_id)
        except Exception:
            return None
        return run if isinstance(run, dict) else None

    def _start_run(self, run_id: str) -> Dict[str, Any]:
        store = self.code_workspaces
        if store is None:
            return {}
        get_run = getattr(store, "get_run", None)
        if not callable(get_run):
            return {}
        try:
            run = get_run(run_id)
        except Exception as exc:
            if _is_not_found(exc):
                raise DeliveryCardError(
                    "code run not found", "not_found", 404)
            return {}
        if run is None:
            raise DeliveryCardError("code run not found", "not_found", 404)
        return run if isinstance(run, dict) else {}

    def _resolve_chain(self, start_id: str,
                       start_run: Dict[str, Any]) -> List[Dict[str, Any]]:
        runs: List[Dict[str, Any]] = []
        visited = set()
        current_id = start_id
        current_run = start_run if isinstance(start_run, dict) else {}
        for hop in range(MAX_CHAIN_HOPS + 1):
            row = dict(current_run) if isinstance(current_run, dict) else {}
            row_id = _text(row.get("id"), 80) or current_id
            if row_id in visited:
                break
            visited.add(row_id)
            row["id"] = row_id
            runs.append(row)
            if hop >= MAX_CHAIN_HOPS:
                break
            successor = _successor_id(row.get("continuedBy"))
            if not successor or successor in visited:
                break
            following = self._get_run_optional(successor)
            if following is None:
                break
            current_id = successor
            current_run = following
        if not runs:
            runs.append({"id": start_id})
        return runs

    # ----------------------------------------------------- orchestration
    def _orchestration_entry(self, chain_ids: List[str]) -> Dict[str, Any]:
        empty = {"run": None, "task": None, "dispatch": None}
        orchestration = self.orchestration
        if orchestration is None or not chain_ids:
            return empty
        list_runs = getattr(orchestration, "list_runs", None)
        tasks_for_run = getattr(orchestration, "tasks_for_run", None)
        if not callable(list_runs) or not callable(tasks_for_run):
            return empty
        try:
            runs = list_runs()
        except Exception:
            return empty
        if not isinstance(runs, list):
            return empty
        wanted = set(chain_ids)
        mapping: Dict[str, Dict[str, Any]] = {}
        for run in runs:
            if not isinstance(run, dict):
                continue
            if run.get("removed") or run.get("archived"):
                continue
            run_id = _text(run.get("id"), 80)
            if not run_id:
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
                if (task.get("removed") or task.get("archived")
                        or task.get("removedAt")):
                    continue
                dispatches = task.get("dispatches")
                if not isinstance(dispatches, list):
                    dispatches = []
                for dispatch in dispatches:
                    if not isinstance(dispatch, dict):
                        continue
                    if (dispatch.get("removed") or dispatch.get("archived")
                            or dispatch.get("removedAt")):
                        continue
                    code_run_id = _text(dispatch.get("codeRunId"), 80)
                    if code_run_id not in wanted:
                        continue
                    current = mapping.get(code_run_id)
                    if current is not None:
                        previous_ts = _ts_key(
                            current["dispatch"].get("createdAt"))
                        new_ts = _ts_key(dispatch.get("createdAt"))
                        if new_ts < previous_ts:
                            continue
                    mapping[code_run_id] = {
                        "run": run,
                        "task": task,
                        "dispatch": dispatch,
                    }
        for code_run_id in reversed(chain_ids):
            if code_run_id in mapping:
                return mapping[code_run_id]
        return empty

    # ------------------------------------------------------------ target
    @staticmethod
    def _agent_kind(tail: Dict[str, Any], orch_run: Dict[str, Any],
                    dispatch: Dict[str, Any]) -> str:
        for source in (tail, orch_run, dispatch):
            if not isinstance(source, dict):
                continue
            value = (_text(source.get("agentKind"), 40)
                     or _text(source.get("providerAgent"), 40))
            if value:
                return value
        for source in (dispatch, orch_run, tail):
            if not isinstance(source, dict):
                continue
            for key in ("agentName", "agentCmd"):
                text = _text(source.get(key), 4000).lower()
                if not text:
                    continue
                match = _AGENT_KIND_RE.search(text)
                if match:
                    return match.group(0)
        return "claude"

    def _build_target(self, tail: Dict[str, Any], root: Dict[str, Any],
                      entry: Dict[str, Any], tail_id: str) -> Dict[str, Any]:
        orch_run = entry.get("run") if isinstance(entry.get("run"), dict) else {}
        task = entry.get("task") if isinstance(entry.get("task"), dict) else {}
        dispatch = (entry.get("dispatch")
                    if isinstance(entry.get("dispatch"), dict) else {})
        title = _text(task.get("title"), TITLE_LIMIT)
        if not title:
            for source in (orch_run, tail, root):
                title = _text(source.get("objective"), TITLE_LIMIT)
                if title:
                    break
        if not title:
            for source in (tail, root):
                prompt = source.get("prompt")
                if not isinstance(prompt, str):
                    continue
                for line in prompt.strip().splitlines():
                    candidate = line.strip()
                    if candidate:
                        title = candidate[:TITLE_LIMIT]
                        break
                if title:
                    break
        if not title:
            title = tail_id
        model = (_text(tail.get("model"), 200)
                 or _text(orch_run.get("model"), 200)
                 or _text(dispatch.get("model"), 200))
        return {
            "codeRunId": tail_id,
            "workspaceId": _pick_text(
                "workspaceId", 120, tail, orch_run, root),
            "title": title,
            "agentKind": self._agent_kind(tail, orch_run, dispatch),
            "model": model,
            "status": _text(tail.get("status"), 40),
            "branch": _text(tail.get("branch"), 200),
            "worktree": _text(tail.get("worktree"), 500),
            "createdAt": _text(tail.get("createdAt"), 80),
            "endedAt": _text(tail.get("endedAt"), 80),
            "mainSessionId": _pick_text(
                "mainSessionId", 120, tail, orch_run, root),
        }

    # -------------------------------------------------------------- diff
    @staticmethod
    def _normalize_diff(raw: Any, scope: str) -> Optional[Dict[str, Any]]:
        if not isinstance(raw, dict):
            return None
        stats = raw.get("stats")
        stats = stats if isinstance(stats, dict) else {}
        raw_files = stats.get("files")
        raw_files = raw_files if isinstance(raw_files, list) else []
        paths: List[str] = []
        for item in raw_files:
            if isinstance(item, str):
                path = item.strip()
            elif isinstance(item, dict):
                path = _text(item.get("path") or item.get("file"), 500)
            else:
                path = ""
            if path:
                paths.append(path)
        if "filesChanged" in stats:
            files_changed = _nonnegative_int(stats.get("filesChanged"), 0)
        else:
            files_changed = len(paths)
        return {
            "scope": scope,
            "files": paths[:MAX_DIFF_FILES],
            "filesChanged": files_changed,
            "additions": _nonnegative_int(stats.get("additions"), 0),
            "deletions": _nonnegative_int(stats.get("deletions"), 0),
            "truncated": bool(raw.get("truncated")),
        }

    def _empty_diff(self, scope: str = "turn") -> Dict[str, Any]:
        return {
            "scope": scope,
            "files": [],
            "filesChanged": 0,
            "additions": 0,
            "deletions": 0,
            "truncated": False,
        }

    def _build_diff(self, tail_id: str) -> Dict[str, Any]:
        store = self.code_workspaces
        get_diff = getattr(store, "get_diff", None) if store is not None else None
        if not callable(get_diff):
            return self._empty_diff("turn")
        try:
            raw = get_diff(tail_id, scope="turn")
        except Exception:
            return self._empty_diff("turn")
        current = self._normalize_diff(raw, "turn")
        if current is None:
            return self._empty_diff("turn")
        if current["filesChanged"] != 0:
            return current
        try:
            fallback = get_diff(tail_id, scope="uncommitted")
        except Exception:
            return self._empty_diff("uncommitted")
        normalized = self._normalize_diff(fallback, "uncommitted")
        if normalized is None:
            return self._empty_diff("uncommitted")
        return normalized

    # ------------------------------------------------------------ checks
    def _list_watches(self) -> List[Dict[str, Any]]:
        store = self.pr_watches
        if callable(store):
            try:
                store = store()
            except Exception:
                return []
        if store is None:
            return []
        list_watches = getattr(store, "list_watches", None)
        if not callable(list_watches):
            return []
        try:
            rows = list_watches()
        except Exception:
            return []
        if not isinstance(rows, list):
            return []
        return [row for row in rows if isinstance(row, dict)]

    def _match_pr_watch(self, tail_id: str) -> Optional[Dict[str, Any]]:
        best: Optional[Dict[str, Any]] = None
        best_key = None
        for row in self._list_watches():
            if _text(row.get("codeRunId"), 80) != tail_id:
                continue
            updated = _text(row.get("updatedAt"), 80)
            key = (_ts_key(updated), updated, _text(row.get("id"), 80))
            if best_key is None or key >= best_key:
                best, best_key = row, key
        return best

    @staticmethod
    def _pr_watch_payload(watch: Optional[Dict[str, Any]]) -> Any:
        if watch is None:
            return None
        info = watch.get("lastActionInfo")
        return {
            "id": _text(watch.get("id"), 80),
            "prUrl": _text(watch.get("prUrl"), 500),
            "enabled": bool(watch.get("enabled")),
            "lastActionAt": _text(watch.get("lastActionAt"), 80),
            "lastActionInfo": (copy.deepcopy(info)
                               if isinstance(info, dict) else {}),
            "lastError": _text(watch.get("lastError"), ERROR_TEXT_LIMIT),
        }

    def _build_checks(self, tail: Dict[str, Any],
                      tail_id: str) -> Dict[str, Any]:
        commit = (_text(tail.get("mergeCommit"), 80)
                  or _text(tail.get("checkpointCommit"), 80))
        test_output = tail.get("testOutput")
        if not isinstance(test_output, str):
            test_output = "" if test_output is None else str(test_output)
        return {
            "commit": commit,
            "pushedAt": _text(tail.get("pushedAt"), 80),
            "pushedRemote": _text(tail.get("pushedRemote"), 200),
            "prUrl": _text(tail.get("prUrl"), 500),
            "prWatch": self._pr_watch_payload(self._match_pr_watch(tail_id)),
            "tests": {
                "command": _text(tail.get("testCommand"), 4000),
                "outputTail": test_output[-TEST_OUTPUT_LIMIT:],
            },
        }

    # ---------------------------------------------------------- comments
    def _build_comments(self, tail_id: str) -> Dict[str, int]:
        empty = {"total": 0, "open": 0, "sent": 0}
        store = self.code_workspaces
        list_comments = (getattr(store, "list_comments", None)
                         if store is not None else None)
        if not callable(list_comments):
            return empty
        try:
            rows = list_comments(tail_id)
        except Exception:
            return empty
        if not isinstance(rows, list):
            return empty
        total = len(rows)
        sent = 0
        cancelled = 0
        for row in rows:
            status = ""
            if isinstance(row, dict):
                status = _text(row.get("deliveryStatus"), 24).lower()
            if status == "delivered":
                sent += 1
            elif status in ("cancelled", "canceled"):
                cancelled += 1
        return {
            "total": total,
            "open": max(0, total - sent - cancelled),
            "sent": sent,
        }

    # ------------------------------------------------------- annotations
    def _annotations_count(self, main_session_id: Any) -> int:
        session_id = _text(main_session_id, 120)
        if (not session_id or self.state_dir is None
                or "/" in session_id or "\\" in session_id
                or "\x00" in session_id or session_id in (".", "..")
                or ".." in session_id):
            return 0
        path = self.state_dir / "agent-sessions" / session_id / "annotations.json"
        try:
            if not path.is_file():
                return 0
            with open(path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
        except Exception:
            return 0
        if not isinstance(data, dict):
            return 0
        rows = data.get("annotations")
        if not isinstance(rows, list):
            return 0
        return len(rows)

    # ------------------------------------------------------------ rework
    @staticmethod
    def _empty_rework() -> Dict[str, Any]:
        return {
            "attempts": 0,
            "max": DEFAULT_REWORK_MAX,
            "history": [],
            "budgetTokens": 0,
            "spentTokens": 0,
            "escalated": False,
            "escalatedAt": "",
        }

    def _build_rework_with_verdicts(self, code_run_id: str):
        verdicts: List[Any] = []
        default = self._empty_rework()
        rework = self.rework
        if rework is None:
            return verdicts, default, False
        summary_fn = getattr(rework, "delivery_summary", None)
        if not callable(summary_fn):
            return verdicts, default, False
        try:
            summary = summary_fn(code_run_id)
        except Exception:
            return verdicts, default, False
        if isinstance(summary, dict) and isinstance(summary.get("rework"), dict):
            summary = summary["rework"]
        if not isinstance(summary, dict):
            return verdicts, default, False
        raw_verdicts = summary.get("verdicts")
        if isinstance(raw_verdicts, list):
            verdicts = copy.deepcopy(raw_verdicts)
        history = summary.get("history")
        raw_max = _nonnegative_int(summary.get("max"), 0)
        raw_max_attempts = _nonnegative_int(summary.get("maxAttempts"), 0)
        maximum = max(raw_max, raw_max_attempts)
        if maximum <= 0:
            maximum = DEFAULT_REWORK_MAX
        return verdicts, {
            "attempts": _nonnegative_int(summary.get("attempts"), 0),
            "max": maximum,
            "history": (copy.deepcopy(history)
                        if isinstance(history, list) else []),
            "budgetTokens": _nonnegative_int(
                summary.get("budgetTokens"), 0),
            "spentTokens": _nonnegative_int(
                summary.get("spentTokens"), 0),
            "escalated": bool(summary.get("escalated")),
            "escalatedAt": _text(summary.get("escalatedAt"), 80),
        }, True

    def _build_rework(self, code_run_id: str) -> Dict[str, Any]:
        return self._build_rework_with_verdicts(code_run_id)[1]

    # ---------------------------------------------------------- evidence
    @staticmethod
    def _build_evidence(diff: Dict[str, Any],
                        checks: Dict[str, Any]) -> List[Dict[str, str]]:
        command = _text((checks.get("tests") or {}).get("command"), 4000)
        commit = _text(checks.get("commit"), 80)
        pr_url = _text(checks.get("prUrl"), 500)
        return [
            {
                "id": "diff",
                "label": "改动",
                "value": "%d 个文件 +%d -%d" % (
                    diff.get("filesChanged", 0),
                    diff.get("additions", 0),
                    diff.get("deletions", 0)),
            },
            {
                "id": "tests",
                "label": "测试",
                "value": command or "未记录测试命令",
            },
            {
                "id": "commit",
                "label": "Commit",
                "value": commit or "未提交",
            },
            {
                "id": "pr",
                "label": "PR",
                "value": pr_url or "未创建 PR",
            },
        ]

    def _build_actions(self, pr_url: str,
                       rework_available: Optional[bool] = None
                       ) -> List[Dict[str, str]]:
        actions = [
            {"id": "copy_summary", "label": "复制摘要"},
            {"id": "open_worker", "label": "查看 Worker 详情"},
        ]
        if pr_url:
            actions.append({
                "id": "open_pr",
                "label": "打开 PR",
                "url": pr_url,
            })
        if rework_available is None:
            rework_available = self.rework is not None
        if rework_available:
            actions.append({"id": "ai_review", "label": "AI 审阅"})
            actions.append({"id": "request_rework", "label": "发回返工"})
        return actions
