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
import stat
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


# Stop walking once this many regular files have been counted; the returned
# size is then a lower bound of the directory's total size.
_DIRECTORY_SIZE_MAX_FILES = 50000


def _directory_size(path, max_files=_DIRECTORY_SIZE_MAX_FILES):
    """Best-effort total size in bytes of a directory tree (no symlink following).

    Traversal stops after ``max_files`` regular files have been counted,
    returning the lower bound accumulated so far.  ``max_files`` of ``None``
    or a non-positive value means no limit.
    """
    if not path or not isinstance(path, str):
        return 0
    try:
        if not os.path.isdir(path):
            return 0
    except OSError:
        return 0
    limit = 0
    if max_files is not None:
        try:
            limit = int(max_files)
        except (TypeError, ValueError):
            limit = 0
        if limit < 0:
            limit = 0
    total = 0
    seen = 0
    try:
        for root, _dirs, files in os.walk(path, followlinks=False):
            for name in files:
                try:
                    st = os.lstat(os.path.join(root, name))
                except OSError:
                    continue
                if not stat.S_ISREG(st.st_mode):
                    continue
                seen += 1
                total += st.st_size
                if limit > 0 and seen >= limit:
                    return total
    except Exception:
        return total
    return total


def _simulate_run(store, run):
    """Read-only prediction of what a real cleanup would do for one run.

    Returns ``None`` when the store cannot be inspected read-only.
    """
    if not isinstance(run, dict):
        return None
    inspect = getattr(store, "_inspect_worktree_locked", None)
    if not callable(inspect):
        return None
    run_id = str(run.get("id") or "").strip()
    find = getattr(store, "_find_run", None)
    if run_id and callable(find):
        try:
            live = find(run_id)
        except Exception:
            live = None
        if isinstance(live, dict):
            run = live
    try:
        lock = getattr(store, "lock", None)
        if (lock is not None and hasattr(lock, "__enter__") and
                hasattr(lock, "__exit__")):
            with lock:
                inspection = inspect(run)
        else:
            inspection = inspect(run)
    except Exception:
        return None
    if not isinstance(inspection, dict):
        return None

    raw_reasons = inspection.get("retainReasons")
    reasons = (
        [item for item in raw_reasons if isinstance(item, str)]
        if isinstance(raw_reasons, (list, tuple)) else [])
    exists = bool(inspection.get("exists"))
    registered = bool(inspection.get("registered"))
    already_released = bool(
        run.get("worktreeReleasedAt") or
        run.get("worktreeState") == "released")
    if already_released and not exists and not registered:
        worktree = "already"
    elif reasons:
        worktree = "missing" if reasons == ["worktree_missing"] else "retain"
    elif not exists:
        worktree = "already"
    else:
        worktree = "release"

    branch = "skip"
    branch_reasons = []
    if worktree in ("release", "already", "missing"):
        resource = inspection.get("branchResource")
        br = resource if isinstance(resource, dict) else {}
        project_mode = str(inspection.get("projectMode") or "git")
        if project_mode == "folder":
            branch = "retain"
            branch_reasons = ["folder_project"]
        elif not br.get("exists"):
            branch = "absent"
            branch_reasons = []
        else:
            raw_branch_reasons = br.get("retainReasons")
            branch_reasons = (
                [item for item in raw_branch_reasons if isinstance(item, str)]
                if isinstance(raw_branch_reasons, (list, tuple)) else [])
            if br.get("merged") is True:
                branch_reasons = [
                    item for item in branch_reasons
                    if item != "unpushed_commits"]
            branch = "retain" if branch_reasons else "delete"
    return {
        "worktree": worktree,
        "worktreeReasons": reasons if worktree == "retain" else [],
        "branch": branch,
        "branchReasons": branch_reasons if branch == "retain" else [],
    }


def cleanup_worktrees(store, *, dry_run=False, keep_days=0, now=None,
                      released_by="cleanup", workspace_id=""):
    """Sweep terminal code runs: release worktree (safety-checked) then
    delete safe branch.

    ``now`` is UTC epoch seconds (defaults to ``time.time()``); tests can
    inject it.  ``keep_days > 0`` skips runs whose ``endedAt`` (falling back
    to ``createdAt``) is newer than ``now - keep_days * 86400``; unparseable
    timestamps are treated as old enough.

    ``workspace_id`` restricts the sweep to runs belonging to that workspace;
    an empty string covers all workspaces.

    ``dry_run=True`` never calls the store's mutating primitives and only
    reports the candidate statistics.
    """
    dry_run = bool(dry_run)
    workspace_id = str(workspace_id or "").strip()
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
    kept_active_by_status: Dict[str, int] = {}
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
    plan_inspected = 0
    plan_unknown = 0
    plan_release_worktrees = 0
    plan_already_worktrees = 0
    plan_retain_worktrees = 0
    plan_retain_worktree_reasons: Dict[str, int] = {}
    plan_delete_branches = 0
    plan_retain_branches = 0
    plan_retain_branch_reasons: Dict[str, int] = {}
    plan_absent_branches = 0
    plan_reclaimable_bytes = 0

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
        if (workspace_id and
                str(run.get("workspaceId") or "").strip() != workspace_id):
            continue
        scanned += 1
        status = str(run.get("status") or "").strip().lower()
        if status not in TERMINAL_RUN_STATUSES:
            kept_active += 1
            _bump(kept_active_by_status, status or "unknown")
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
            simulation = _simulate_run(store, run)
            if simulation is None:
                plan_unknown += 1
            else:
                plan_inspected += 1
                worktree = simulation.get("worktree")
                if worktree == "release":
                    plan_release_worktrees += 1
                    plan_reclaimable_bytes += _directory_size(
                        run.get("worktree"))
                elif worktree in ("already", "missing"):
                    plan_already_worktrees += 1
                elif worktree == "retain":
                    plan_retain_worktrees += 1
                    wt_reasons = simulation.get("worktreeReasons") or []
                    _bump(plan_retain_worktree_reasons,
                          wt_reasons[0] if wt_reasons else "retained")
                branch = simulation.get("branch")
                if branch == "delete":
                    plan_delete_branches += 1
                elif branch == "absent":
                    plan_absent_branches += 1
                elif branch == "retain":
                    plan_retain_branches += 1
                    br_reasons = simulation.get("branchReasons") or []
                    _bump(plan_retain_branch_reasons,
                          br_reasons[0] if br_reasons else "branch_retained")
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

        attempt_branch = False
        if rel.get("released"):
            if rel.get("already"):
                already_released += 1
            else:
                released += 1
            attempt_branch = True
        elif rel.get("retained"):
            raw_reasons = rel.get("reasons")
            reasons = (
                [item for item in raw_reasons if isinstance(item, str)]
                if isinstance(raw_reasons, (list, tuple)) else [])
            if not reasons:
                single = rel.get("reason")
                reasons = [single] if isinstance(single, str) and single else []
            if reasons == ["worktree_missing"]:
                # Directory already gone: nothing left to release, and the
                # branch may still be safe to delete.
                already_released += 1
                attempt_branch = True
            else:
                retained += 1
                _bump(retain_reasons, _first_reason(rel, "retained"))
        if attempt_branch:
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

        if rel.get("ok") is False:
            record_error(_first_reason(rel, "release failed"))

    result = {
        "ok": True,
        "dryRun": dry_run,
        "keepDays": keep_days_value,
        "workspaceId": workspace_id,
        "scanned": scanned,
        "eligible": eligible,
        "keptActive": kept_active,
        "keptActiveByStatus": kept_active_by_status,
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
    if dry_run and plan_inspected > 0:
        result["plan"] = {
            "inspected": plan_inspected,
            "unknown": plan_unknown,
            "releaseWorktrees": plan_release_worktrees,
            "alreadyReleasedWorktrees": plan_already_worktrees,
            "retainWorktrees": plan_retain_worktrees,
            "retainWorktreeReasons": plan_retain_worktree_reasons,
            "deleteBranches": plan_delete_branches,
            "retainBranches": plan_retain_branches,
            "retainBranchReasons": plan_retain_branch_reasons,
            "absentBranches": plan_absent_branches,
            "reclaimableBytes": plan_reclaimable_bytes,
        }
    return result
