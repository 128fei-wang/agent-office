"""Bulk cleanup for terminal code runs' worktrees and branches (T2130-1).

The sweep only delegates to the existing safety-checked primitives on the
code workspace store:

- ``release_run_worktree(run_id, reason="cleanup", released_by=...)``
- ``delete_run_branch(run_id, released_by=..., allow_merged_unpushed=True)``
  (merged local branches may be deleted without having been pushed; all other
  retain reasons and non-force deletion still apply)

Both primitives re-inspect the worktree/branch and return ``retained`` with
``retainReasons`` whenever discarding would be unsafe, so this module never
performs destructive git operations itself.

Listing failures (``store.list_runs`` raising, or returning a non-list) are
surfaced as exceptions to the caller; per-run release/branch failures are
counted in ``errors`` / ``errorSamples`` so one bad run cannot abort the
sweep.
"""
from __future__ import annotations

import os
import re
import time
from datetime import datetime, timezone
from typing import Any, Dict, Optional

TERMINAL_RUN_STATUSES = frozenset({
    "done", "failed", "cancelled", "canceled", "stopped", "timeout",
    "timed_out",
})

MAX_ERROR_SAMPLES = 5
MAX_ERROR_SAMPLE_CHARS = 200
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]+")
_FRACTION_RE = re.compile(r"(\.\d{6})\d+")


def _clean_text(value: Any, limit: int = MAX_ERROR_SAMPLE_CHARS) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        value = str(value)
    text = _CONTROL_RE.sub(" ", value)
    text = " ".join(text.split())
    return text[:limit]


def _parse_timestamp(value: Any) -> Optional[float]:
    """Parse an ISO-8601 timestamp (``Z`` = UTC) into epoch seconds."""
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        try:
            return float(value)
        except (OverflowError, ValueError):
            return None
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    # Python 3.9's fromisoformat accepts only 3 or 6 fractional digits.
    text = _FRACTION_RE.sub(r"\1", text)
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    try:
        return parsed.timestamp()
    except (OSError, OverflowError, ValueError):
        return None


def _bump(mapping: Dict[str, int], key: str) -> None:
    mapping[key] = mapping.get(key, 0) + 1


def _first_reason(payload: Dict[str, Any], default: str) -> str:
    reason = payload.get("reason")
    if isinstance(reason, str) and reason.strip():
        return reason.strip()[:120]
    reasons = payload.get("reasons")
    if isinstance(reasons, (list, tuple)):
        for item in reasons:
            if isinstance(item, str) and item.strip():
                return item.strip()[:120]
    return default


def _has_local_work(store, run, branch_cache=None) -> bool:
    """True if the run still has a worktree directory on disk or its branch exists."""
    if not isinstance(run, dict):
        return False
    wt = str(run.get("worktree") or "")
    if wt and os.path.isdir(wt):
        return True
    branch = str(run.get("branch") or "").strip()
    if not branch:
        return False
    repo_fn = getattr(store, "_workspace_repo_for_run", None)
    git_fn = getattr(store, "_git", None)
    if callable(repo_fn) and callable(git_fn):
        try:
            repo, err = repo_fn(run)
            if repo and not err:
                cache = branch_cache if branch_cache is not None else {}
                key = str(repo)
                if key not in cache:
                    result = git_fn(
                        repo, "for-each-ref", "--format=%(refname:short)",
                        "refs/heads/")
                    if getattr(result, "returncode", 1) != 0:
                        return run.get("branchCleanupState") not in (
                            "deleted", "absent")
                    stdout = str(getattr(result, "stdout", "") or "")
                    cache[key] = {
                        line.strip() for line in stdout.splitlines()
                        if line.strip()
                    }
                return branch in cache[key]
        except Exception:
            pass
    return run.get("branchCleanupState") not in ("deleted", "absent")


def cleanup_worktrees(store, *, dry_run=False, keep_days=0, now=None,
                      released_by="cleanup"):
    """Sweep terminal code runs: release worktree (safety-checked) then
    delete safe branch.

    ``now`` is UTC epoch seconds (defaults to ``time.time()``); tests can
    inject it.  ``keep_days > 0`` skips runs whose ``endedAt`` (falling back
    to ``createdAt``) is newer than ``now - keep_days * 86400``; unparseable
    timestamps are treated as old enough.

    ``dry_run=True`` never calls the store's mutating primitives and only
    reports the candidate statistics.
    """
    dry_run = bool(dry_run)
    try:
        keep_days_value = int(keep_days or 0)
    except (TypeError, ValueError):
        keep_days_value = 0
    if keep_days_value < 0:
        keep_days_value = 0
    current = float(now) if now is not None else time.time()
    cutoff = current - keep_days_value * 86400 if keep_days_value > 0 else None

    rows = store.list_runs()
    if not isinstance(rows, list):
        raise ValueError("store.list_runs() must return a list")

    scanned = 0
    eligible = 0
    kept_active = 0
    kept_recent = 0
    already_clean = 0
    branch_cache: Dict[str, set] = {}
    by_status: Dict[str, int] = {}
    released = 0
    already_released = 0
    retained = 0
    retain_reasons: Dict[str, int] = {}
    branches_deleted = 0
    branches_retained = 0
    branches_absent = 0
    branch_retain_reasons: Dict[str, int] = {}
    errors = 0
    error_samples = []

    def record_error(value: Any) -> None:
        nonlocal errors
        errors += 1
        if len(error_samples) < MAX_ERROR_SAMPLES:
            sample = _clean_text(value)
            if sample:
                error_samples.append(sample)

    for run in rows:
        if not isinstance(run, dict):
            continue
        scanned += 1
        status = str(run.get("status") or "").strip().lower()
        if status not in TERMINAL_RUN_STATUSES:
            kept_active += 1
            continue
        if cutoff is not None:
            stamp = _parse_timestamp(run.get("endedAt") or run.get("createdAt"))
            if stamp is not None and stamp >= cutoff:
                kept_recent += 1
                continue
        if not _has_local_work(store, run, branch_cache):
            already_clean += 1
            continue
        eligible += 1
        _bump(by_status, status)
        if dry_run:
            continue

        run_id = str(run.get("id") or "").strip()
        if not run_id:
            record_error("run is missing id")
            continue

        try:
            rel = store.release_run_worktree(
                run_id, reason="cleanup", released_by=released_by)
        except Exception as exc:
            record_error(str(exc) or exc.__class__.__name__)
            continue
        if not isinstance(rel, dict):
            record_error("release_run_worktree returned invalid result")
            continue

        if rel.get("released"):
            if rel.get("already"):
                already_released += 1
            else:
                released += 1
            try:
                br = store.delete_run_branch(
                    run_id, released_by=released_by,
                    allow_merged_unpushed=True)
            except Exception as exc:
                record_error(str(exc) or exc.__class__.__name__)
                br = None
            if isinstance(br, dict):
                if br.get("deleted"):
                    branches_deleted += 1
                elif br.get("already") or br.get("state") == "absent":
                    branches_absent += 1
                elif br.get("retained"):
                    branches_retained += 1
                    _bump(branch_retain_reasons,
                          _first_reason(br, "branch_retained"))
                else:
                    branches_retained += 1
                    _bump(branch_retain_reasons,
                          _first_reason(br, "branch_retained"))
            elif br is not None:
                record_error("delete_run_branch returned invalid result")
        elif rel.get("retained"):
            retained += 1
            _bump(retain_reasons, _first_reason(rel, "retained"))

        if rel.get("ok") is False:
            record_error(_first_reason(rel, "release failed"))

    return {
        "ok": True,
        "dryRun": dry_run,
        "keepDays": keep_days_value,
        "scanned": scanned,
        "eligible": eligible,
        "keptActive": kept_active,
        "keptRecent": kept_recent,
        "alreadyClean": already_clean,
        "byStatus": by_status,
        "released": released,
        "alreadyReleased": already_released,
        "retained": retained,
        "retainReasons": retain_reasons,
        "branchesDeleted": branches_deleted,
        "branchesRetained": branches_retained,
        "branchesAbsent": branches_absent,
        "branchRetainReasons": branch_retain_reasons,
        "errors": errors,
        "errorSamples": error_samples,
    }
