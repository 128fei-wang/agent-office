#!/usr/bin/env python3
"""Portable handoff construction and bounded history readback.

The module is intentionally independent from the orchestration store.  It
turns thread/task/run evidence into a deterministic, token-bounded handoff
while keeping the new instruction outside that budget.  Omitted source text
is never rewritten here; callers retain the original transcript/records and
can use the readback helpers below to search or page through them.
"""
from __future__ import annotations

import json
import math
import re
import secrets
import time

DEFAULT_TOKEN_BUDGET = 16000
MIN_TOKEN_BUDGET = 64
MAX_TOKEN_BUDGET = 128000


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _text(value):
    return str(value or "").strip()


def _new_id():
    return "handoff-" + secrets.token_hex(6)


def normalize_budget(value, default=DEFAULT_TOKEN_BUDGET):
    """Validate and normalize a token budget."""
    if value is None or str(value).strip() == "":
        return int(default)
    try:
        budget = int(value)
    except (TypeError, ValueError):
        raise ValueError(
            "handoff token budget must be an integer between %d and %d" % (
                MIN_TOKEN_BUDGET, MAX_TOKEN_BUDGET))
    if budget < MIN_TOKEN_BUDGET or budget > MAX_TOKEN_BUDGET:
        raise ValueError(
            "handoff token budget must be between %d and %d" % (
                MIN_TOKEN_BUDGET, MAX_TOKEN_BUDGET))
    return budget


def estimate_tokens(value):
    """Estimate tokens deterministically without external tokenizers.

    ASCII text follows the common four-characters-per-token approximation;
    non-ASCII characters are counted as one token each so CJK history does
    not accidentally consume several times the configured budget.
    """
    text = str(value or "")
    weighted = sum(1.0 if ord(char) > 127 else 0.25 for char in text)
    return int(math.ceil(weighted)) if weighted else 0


def _truncate_to_tokens(text, max_tokens):
    if max_tokens <= 0 or not text:
        return ""
    if estimate_tokens(text) <= max_tokens:
        return text
    low, high = 0, len(text)
    while low < high:
        middle = (low + high + 1) // 2
        if estimate_tokens(text[:middle]) <= max_tokens:
            low = middle
        else:
            high = middle - 1
    return text[:low]


def _unique(items):
    out = []
    for item in items:
        value = _text(item)
        if value and value not in out:
            out.append(value)
    return out


def _constraint_lines(spec):
    text = str(spec or "")
    lines = [re.sub(r"\s+", " ", line).strip()[:500]
             for line in text.splitlines() if line.strip()]
    pattern = re.compile(
        r"(?i)(must|never|do not|don't|only|constraint|acceptance|"
        r"allowed|forbidden|required|keep|preserve|no regression|"
        r"must not|cannot|should not|不得|不要|必须|只能|仅限|验收|"
        r"保留|不回归|兼容|范围|边界)")
    picked = [line for line in lines if pattern.search(line)]
    if not picked:
        picked = lines[:8]
    return _unique(picked)[:40]


def _changed_files(source):
    rows = []
    for key in ("changedFiles", "filesModified", "files"):
        value = source.get(key) if isinstance(source, dict) else None
        if isinstance(value, list):
            rows.extend(value)
    diff = str((source or {}).get("diff") or "")
    for line in diff.splitlines():
        if not line.startswith("diff --git "):
            continue
        rest = line[len("diff --git "):].strip()
        match = re.match(r'^"a/(.*?)" "b/(.*?)"$', rest)
        if not match:
            match = re.match(r"^a/(.+?) b/(.+)$", rest)
        if match:
            rows.append(match.group(2) or match.group(1))
        elif " b/" in rest:
            rows.append(rest.split(" b/", 1)[1])
    return _unique(rows)[:200]


def _verification_lines(source, task):
    rows = []
    source = source or {}
    for key in ("verification", "verificationConclusion", "testSummary"):
        value = source.get(key)
        if isinstance(value, list):
            rows.extend(value)
        elif value:
            rows.append(value)
    for key in ("summary", "workerSummary", "claimSummary"):
        if source.get(key):
            rows.append("%s: %s" % (key, source.get(key)))
    claim = source.get("claim")
    if isinstance(claim, dict) and claim.get("summary"):
        rows.append("claim.summary: " + str(claim.get("summary")))
    for key in ("tests", "testOutput"):
        if source.get(key):
            rows.append("%s:\n%s" % (key, source.get(key)))
    if source.get("testCommand"):
        rows.append("testCommand: " + str(source.get("testCommand")))
    if source.get("diffStat"):
        rows.append("diffStat: " + str(source.get("diffStat")))
    if task and task.get("result"):
        rows.append("task.result: " + str(task.get("result")))
    return rows


def _unfinished_lines(source, task, run):
    rows = []
    source = source or {}
    task = task or {}
    run = run or {}
    for key in ("unfinished", "remaining", "next", "nextSteps", "risks"):
        value = source.get(key)
        if isinstance(value, list):
            rows.extend(value)
        elif value:
            rows.append("%s: %s" % (key, value))
    if source.get("error"):
        rows.append("source error: " + str(source.get("error")))
    if source.get("failReason"):
        rows.append("failReason: " + str(source.get("failReason")))
    if source.get("reviewReason"):
        rows.append("reviewReason: " + str(source.get("reviewReason")))
    if task.get("note"):
        rows.append("task note: " + str(task.get("note")))
    if task.get("status") and task.get("status") != "done":
        rows.append("task status: " + str(task.get("status")))
    if source.get("status") and source.get("status") not in (
            "completed", "done", "committed"):
        rows.append("source status: " + str(source.get("status")))
    if not rows:
        rows.append("No explicit unfinished items recorded; verify before finishing.")
    return rows


def normalize_history(history):
    """Normalize a history list without truncating any source text."""
    if history is None:
        return []
    if isinstance(history, str):
        history = [{"id": "history", "kind": "thread", "label": "thread",
                    "text": history}]
    if not isinstance(history, list):
        history = [history]
    out = []
    for index, item in enumerate(history):
        if isinstance(item, dict):
            text = item.get("text")
            if text is None:
                text = item.get("body")
            if text is None:
                text = item.get("content")
            text = "" if text is None else str(text)
            row = dict(item)
            row["text"] = text
            row.setdefault("id", "record-%d" % (index + 1))
            row.setdefault("kind", "history")
            row.setdefault("label", row.get("subject") or row["id"])
            out.append(row)
        else:
            out.append({
                "id": "record-%d" % (index + 1),
                "kind": "history", "label": "record-%d" % (index + 1),
                "text": str(item or ""),
            })
    return out


def _history_priority(record, focus_ids):
    rec_id = str(record.get("id") or "")
    kind = str(record.get("kind") or "")
    if rec_id in focus_ids:
        base = 0
    elif kind in ("worker", "dispatch", "worker_done", "completion",
                  "failure", "question", "approval", "note"):
        base = 10
    elif kind in ("message", "coordinator", "user", "system"):
        base = 20
    else:
        base = 30
    return base


def _build_history_text(records, max_tokens, omitted, focus_ids):
    """Pack prioritized history into max_tokens, recording every omission."""
    if not records or max_tokens <= 0:
        for record in records:
            omitted.append({
                "recordId": record.get("id"),
                "kind": record.get("kind") or "",
                "label": record.get("label") or record.get("id") or "",
                "reason": "token_budget",
                "originalChars": len(record.get("text") or ""),
                "includedChars": 0,
                "omittedChars": len(record.get("text") or ""),
                "offset": 0,
                "length": len(record.get("text") or ""),
            })
        return ""
    ordered = sorted(
        enumerate(records),
        key=lambda pair: (_history_priority(pair[1], focus_ids), -pair[0]))
    included = []
    remaining = max_tokens
    for _, record in ordered:
        text = str(record.get("text") or "")
        if not text:
            continue
        prefix = "\n[%s · %s]\n" % (
            record.get("id") or "record",
            record.get("label") or record.get("kind") or "history")
        prefix_tokens = estimate_tokens(prefix)
        if remaining <= prefix_tokens:
            omitted.append({
                "recordId": record.get("id"),
                "kind": record.get("kind") or "",
                "label": record.get("label") or record.get("id") or "",
                "reason": "token_budget",
                "originalChars": len(text),
                "includedChars": 0,
                "omittedChars": len(text),
                "offset": 0,
                "length": len(text),
            })
            continue
        available = remaining - prefix_tokens
        piece = _truncate_to_tokens(text, available)
        if not piece:
            omitted.append({
                "recordId": record.get("id"),
                "kind": record.get("kind") or "",
                "label": record.get("label") or record.get("id") or "",
                "reason": "token_budget",
                "originalChars": len(text),
                "includedChars": 0,
                "omittedChars": len(text),
                "offset": 0,
                "length": len(text),
            })
            continue
        included.append(prefix + piece)
        remaining -= prefix_tokens + estimate_tokens(piece)
        if len(piece) < len(text):
            omitted.append({
                "recordId": record.get("id"),
                "kind": record.get("kind") or "",
                "label": record.get("label") or record.get("id") or "",
                "reason": "token_budget",
                "originalChars": len(text),
                "includedChars": len(piece),
                "omittedChars": len(text) - len(piece),
                "offset": len(piece),
                "length": len(text) - len(piece),
            })
    return "\n".join(included)


def _readback_info(run_id="", handoff_id="", kind="orchestration"):
    if kind == "code":
        return {
            "runId": _text(run_id),
            "parentRunId": _text(run_id),
            "detailEndpoint": "/code/runs/" + _text(run_id),
            "historyEndpoint": (
                "/code/runs/%s/history" % run_id if run_id else ""),
            "readback": (
                "Search the parent code run history with ?query=... or page "
                "with ?recordId=...&offset=...; full source records remain."),
        }
    return {
        "runId": _text(run_id),
        "handoffId": _text(handoff_id),
        "detailEndpoint": (
            "/orchestration/runs/%s/handoffs/%s" % (run_id, handoff_id)
            if run_id and handoff_id else ""),
        "historyEndpoint": (
            "/orchestration/runs/%s/history" % run_id if run_id else ""),
        "cli": ("python3 scripts/orchctl.py handoff-show --id %s" %
                handoff_id if handoff_id else ""),
        "historyCli": (
            "python3 scripts/orchctl.py history-search --query <text>"
            if run_id else ""),
    }


def build_handoff(run=None, task=None, source_dispatch=None, history=None,
                  instruction="", target=None, reason="retry",
                  budget_tokens=DEFAULT_TOKEN_BUDGET, handoff_id="",
                  kind="orchestration", created_at=""):
    """Build a bounded portable handoff.

    ``instruction`` is copied verbatim and is never counted in the summary
    budget.  The resulting ``summary``/``handoffText`` is guaranteed to stay
    at or below ``budget_tokens`` under :func:`estimate_tokens`.
    """
    run = run or {}
    task = task or {}
    source = source_dispatch or {}
    target = target or {}
    budget = normalize_budget(budget_tokens)
    handoff_id = _text(handoff_id) or _new_id()
    instruction_text = "" if instruction is None else str(instruction)
    records = normalize_history(history)
    focus_ids = {
        str(source.get("id") or ""),
        str(source.get("dispatchId") or ""),
        str(task.get("id") or ""),
        str(run.get("id") or ""),
    } - {""}

    goal_parts = []
    run_objective = _text(run.get("objective"))
    if run_objective:
        goal_parts.append(run_objective)
    task_title = _text(task.get("title"))
    if task_title and task_title not in goal_parts:
        goal_parts.append("Task: " + task_title)
    goal = "\n".join(goal_parts) or "(objective not recorded)"

    spec_text = str(task.get("spec") or run.get("objective") or "")
    constraints = _constraint_lines(spec_text)
    if not constraints and task_title:
        constraints = [task_title]
    changed = _changed_files(source)
    verification = _verification_lines(source, task)
    unfinished = _unfinished_lines(source, task, run)

    status_bits = [
        "provider=" + str(source.get("providerId") or source.get("provider") or ""),
        "model=" + str(source.get("model") or ""),
        "effort=" + str(source.get("effort") or ""),
        "status=" + str(source.get("status") or ""),
    ]
    source_line = " | ".join(bit for bit in status_bits if not bit.endswith("="))

    fixed_sections = [
        ("constraints", "Key Constraints", constraints),
        ("goal", "Task Goal", [goal]),
        ("changedFiles", "Changed Files", changed or ["(none recorded)"]),
        ("verification", "Verification Conclusions",
         verification or ["(no verification result recorded)"]),
        ("unfinished", "Unfinished Items", unfinished),
    ]

    header = (
        "PORTABLE HANDOFF v1\n"
        "id=%s reason=%s budgetTokens=%d\n" % (handoff_id, reason, budget)
    )
    if source_line:
        header += "source: " + source_line + "\n"

    omitted = []
    remaining = max(0, budget - estimate_tokens(header))
    rendered = []
    prepared = []
    for key, title, rows in fixed_sections:
        section_lines = ["## " + title] + [
            "- " + _text(row) for row in rows if _text(row)]
        section = "\n".join(section_lines)
        prepared.append((key, section, estimate_tokens(section + "\n")))
    total_fixed_tokens = sum(item[2] for item in prepared)
    if total_fixed_tokens <= remaining:
        for key, section, section_tokens in prepared:
            rendered.append(section)
            remaining -= section_tokens
    else:
        # Pack every evidence section under tight budgets.  Using the full
        # remaining budget for the first long section would drop changed
        # files, verification results and unfinished work entirely.
        for index, (key, section, section_tokens) in enumerate(prepared):
            sections_left = len(prepared) - index
            if remaining <= 0:
                allowance = 0
            elif sections_left == 1:
                allowance = remaining
            else:
                allowance = max(1, remaining // sections_left)
            if section_tokens <= remaining and (
                    sections_left == 1 or section_tokens <= allowance):
                rendered.append(section)
                remaining -= section_tokens
                continue
            piece = _truncate_to_tokens(section, allowance)
            included = piece.rstrip()
            if included:
                rendered.append(included)
                used = estimate_tokens(included)
                remaining = max(0, remaining - used)
                omitted.append({
                    "section": key,
                    "reason": "token_budget",
                    "originalChars": len(section),
                    "includedChars": len(included),
                    "omittedChars": len(section) - len(included),
                    "offset": len(included),
                    "length": len(section) - len(included),
                })
            else:
                omitted.append({
                    "section": key,
                    "reason": "token_budget",
                    "originalChars": len(section),
                    "includedChars": 0,
                    "omittedChars": len(section),
                    "offset": 0,
                    "length": len(section),
                })

    history_title = "## Thread History (bounded; full records remain searchable)"
    history_prefix_tokens = estimate_tokens(history_title + "\n")
    history_text = ""
    if records:
        if remaining > history_prefix_tokens:
            history_text = _build_history_text(
                records, remaining - history_prefix_tokens, omitted, focus_ids)
        else:
            _build_history_text(records, 0, omitted, focus_ids)
        if history_text:
            rendered.append(history_title + "\n" + history_text)
        else:
            omitted.append({
                "section": "history",
                "reason": "token_budget",
                "originalChars": sum(len(row.get("text") or "") for row in records),
                "includedChars": 0,
                "omittedChars": sum(len(row.get("text") or "") for row in records),
                "offset": 0,
                "length": sum(len(row.get("text") or "") for row in records),
            })

    handoff_text = header + "\n".join(rendered)
    # The per-section accounting can leave a small rounding surplus.  Enforce
    # the hard budget on the complete migrated text as the final invariant.
    if estimate_tokens(handoff_text) > budget:
        original = handoff_text
        handoff_text = _truncate_to_tokens(handoff_text, budget)
        omitted.append({
            "section": "handoff",
            "reason": "token_budget",
            "originalChars": len(original),
            "includedChars": len(handoff_text),
            "omittedChars": len(original) - len(handoff_text),
            "offset": len(handoff_text),
            "length": len(original) - len(handoff_text),
        })

    readback = _readback_info(
        run.get("id") or source.get("runId") or "",
        handoff_id, kind=kind)
    if kind == "code":
        readback["parentRunId"] = _text(
            run.get("id") or source.get("id") or "")
        readback["detailEndpoint"] = (
            "/code/runs/" + readback["parentRunId"]
            if readback["parentRunId"] else "")

    readback_note = (
        "History readback: " +
        (readback.get("historyEndpoint") or
         readback.get("detailEndpoint") or "original transcript/records") +
        " (use ?query=... or history-search; omitted text stays in source records)")
    instruction_block = ""
    if instruction_text:
        instruction_block = (
            "\n\n## NEW INSTRUCTION (verbatim; outside handoff budget)\n" +
            instruction_text)
    prompt = handoff_text + "\n\n" + readback_note + instruction_block

    normalized_target = {
        "providerId": _text(target.get("providerId") or target.get("provider")),
        "model": _text(target.get("model")),
        "effort": _text(target.get("effort")),
        "agentName": _text(target.get("agentName")),
        "agentKind": _text(target.get("agentKind")),
    }
    handoff_tokens = estimate_tokens(handoff_text)
    instruction_tokens = estimate_tokens(instruction_text)
    return {
        "version": 1,
        "id": handoff_id,
        "runId": _text(run.get("id") or source.get("runId")),
        "taskId": _text(task.get("id") or source.get("taskId")),
        "sourceDispatchId": _text(
            source.get("id") or source.get("dispatchId")),
        "reason": _text(reason) or "retry",
        "createdAt": _text(created_at) or _now(),
        "budgetTokens": budget,
        "estimatedTokens": handoff_tokens,
        "instructionTokens": instruction_tokens,
        "totalEstimatedTokens": handoff_tokens + instruction_tokens,
        "budgetSatisfied": handoff_tokens <= budget,
        "instructionPreserved": True,
        "truncated": bool(omitted),
        "handoffText": handoff_text,
        "summary": handoff_text,
        "prompt": prompt,
        "instruction": instruction_text,
        "fields": {
            "goal": goal,
            "constraints": constraints,
            "changedFiles": changed,
            "verification": verification,
            "unfinished": unfinished,
        },
        "source": {
            "providerId": _text(
                source.get("providerId") or source.get("provider")),
            "model": _text(source.get("model")),
            "effort": _text(source.get("effort")),
            "agentName": _text(source.get("agentName")),
            "status": _text(source.get("status")),
            "worktree": _text(source.get("worktree")),
            "branch": _text(source.get("branch")),
            "codeRunId": _text(source.get("codeRunId")),
        },
        "target": normalized_target,
        "sourceRefs": [{
            "id": row.get("id"), "kind": row.get("kind") or "",
            "label": row.get("label") or "", "chars": len(row.get("text") or ""),
        } for row in records],
        "omitted": {
            "truncated": bool(omitted),
            "count": len(omitted),
            "items": omitted,
            "originalChars": sum(item.get("originalChars") or 0
                                 for item in omitted),
            "omittedChars": sum(item.get("omittedChars") or 0
                                for item in omitted),
        },
        "readback": readback,
    }


def build_code_run_handoff(parent, instruction="", comments=None,
                           budget_tokens=DEFAULT_TOKEN_BUDGET):
    """Build a portable handoff for a Code Workspace continuation."""
    parent = parent or {}
    review_comments = [row for row in (comments or [])
                       if isinstance(row, dict)]
    comment_text = "\n".join(
        "- %s:%s: %s" % (
            row.get("file") or "", row.get("line") or 0,
            row.get("body") or "") for row in review_comments)
    history = []
    if comment_text:
        history.append({
            "id": "code-run-%s-comments" % parent.get("id"),
            "kind": "review", "label": "review comments",
            "text": comment_text,
        })
    if parent.get("agentOutput"):
        history.append({
            "id": "code-run-%s-output" % parent.get("id"),
            "kind": "worker", "label": "parent output",
            "text": str(parent.get("agentOutput")),
        })
    parent_prompt = str(parent.get("prompt") or "")
    goal = parent_prompt[:1000]
    if len(parent_prompt) > len(goal):
        goal += "\n[full parent prompt remains in the live prompt/run record]"
    run = {
        "id": parent.get("id") or "",
        "objective": goal or "Code Workspace continuation",
    }
    task = {
        "id": parent.get("taskId") or "",
        "title": "Continue Code Workspace run %s" % (parent.get("id") or ""),
        "spec": parent.get("prompt") or "",
        "status": parent.get("status") or "",
    }
    source = {
        "id": parent.get("id") or "",
        "runId": parent.get("id") or "",
        "providerId": parent.get("providerId") or parent.get("provider") or "",
        "model": parent.get("model") or "",
        "effort": parent.get("effort") or "",
        "agentName": "code-workspace",
        "status": parent.get("status") or "",
        "worktree": parent.get("worktree") or "",
        "branch": parent.get("branch") or "",
        "diff": parent.get("diff") or "",
        "diffStat": parent.get("diffStat") or "",
        "tests": parent.get("testOutput") or parent.get("tests") or "",
        "testCommand": parent.get("testCommand") or "",
        "summary": parent.get("summary") or "",
        "failReason": parent.get("failReason") or "",
        "reviewReason": parent.get("reviewReason") or "",
    }
    return build_handoff(
        run=run, task=task, source_dispatch=source, history=history,
        instruction=instruction or "", target={}, reason="continue",
        budget_tokens=budget_tokens, kind="code")


def readback(history, query="", cursor=0, limit=20, max_chars=4000,
             record_ids=None, offset=None):
    """Search or page through the unabridged history records.

    Returns bounded previews and exact record/character locators.  This is
    the server-side primitive used by the bridge readback API.
    """
    records = normalize_history(history)
    wanted = {str(item) for item in (record_ids or []) if str(item)}
    if wanted:
        records = [row for row in records if str(row.get("id")) in wanted]
    query = str(query or "")
    cursor = max(0, int(cursor or 0))
    limit = max(1, min(100, int(limit or 20)))
    max_chars = max(200, min(20000, int(max_chars or 4000)))
    matches = []
    previews = []
    for index, record in enumerate(records):
        text = str(record.get("text") or "")
        if offset is not None and record.get("id") in wanted:
            try:
                start = max(0, min(len(text), int(offset)))
            except (TypeError, ValueError):
                start = 0
            end = min(len(text), start + max_chars)
            previews.append({
                "recordId": record.get("id"),
                "kind": record.get("kind") or "",
                "label": record.get("label") or "",
                "offset": start,
                "nextOffset": end if end < len(text) else None,
                "chars": len(text),
                "text": text[start:end],
            })
            continue
        if query:
            haystack = text.lower()
            needle = query.lower()
            position = 0
            while True:
                found = haystack.find(needle, position)
                if found < 0:
                    break
                visible_span = min(len(query), max_chars)
                padding = max(0, max_chars - visible_span)
                start = max(0, found - padding // 2)
                end = min(len(text), start + max_chars)
                if end - start < max_chars:
                    start = max(0, end - max_chars)
                matches.append({
                    "recordId": record.get("id"),
                    "kind": record.get("kind") or "",
                    "label": record.get("label") or "",
                    "offset": found,
                    "start": start,
                    "end": end,
                    "chars": len(text),
                    "preview": text[start:end],
                })
                position = found + max(1, len(query))
                if len(matches) >= 1000:
                    break
            if len(matches) >= 1000:
                break
            continue
        previews.append({
            "recordId": record.get("id"),
            "kind": record.get("kind") or "",
            "label": record.get("label") or "",
            "offset": 0,
            "chars": len(text),
            "text": text[:max_chars],
            "truncated": len(text) > max_chars,
        })
    if query:
        total = len(matches)
        rows = matches[cursor:cursor + limit]
        next_cursor = cursor + len(rows)
        return {
            "query": query,
            "matches": rows,
            "total": total,
            "cursor": cursor,
            "nextCursor": next_cursor if next_cursor < total else None,
        }
    total = len(previews)
    rows = previews[cursor:cursor + limit]
    next_cursor = cursor + len(rows)
    return {
        "records": rows,
        "total": total,
        "cursor": cursor,
        "nextCursor": next_cursor if next_cursor < total else None,
    }


def compact(handoff_row, include_text=False):
    """Return a UI/API-safe handoff summary."""
    row = handoff_row or {}
    fields = row.get("fields") if isinstance(row.get("fields"), dict) else {}
    omitted = row.get("omitted") if isinstance(row.get("omitted"), dict) else {}
    summary = str(row.get("summary") or row.get("handoffText") or "")
    out = {
        "id": row.get("id") or "",
        "runId": row.get("runId") or "",
        "taskId": row.get("taskId") or "",
        "sourceDispatchId": row.get("sourceDispatchId") or "",
        "reason": row.get("reason") or "",
        "createdAt": row.get("createdAt") or "",
        "budgetTokens": row.get("budgetTokens") or DEFAULT_TOKEN_BUDGET,
        "estimatedTokens": row.get("estimatedTokens") or 0,
        "instructionTokens": row.get("instructionTokens") or 0,
        "totalEstimatedTokens": row.get("totalEstimatedTokens") or 0,
        "budgetSatisfied": bool(row.get("budgetSatisfied")),
        "instructionPreserved": row.get("instructionPreserved", True),
        "truncated": bool(row.get("truncated")),
        "omitted": {
            "truncated": bool(omitted.get("truncated")),
            "count": omitted.get("count") or 0,
            "originalChars": omitted.get("originalChars") or 0,
            "omittedChars": omitted.get("omittedChars") or 0,
        },
        "fields": fields,
        "source": row.get("source") or {},
        "target": row.get("target") or {},
        "readback": row.get("readback") or {},
        "summary": summary if include_text else summary[:2000],
        "summaryTruncated": bool(len(summary) > 2000 and not include_text),
    }
    if include_text:
        out["handoffText"] = row.get("handoffText") or row.get("summary") or ""
        out["prompt"] = row.get("prompt") or ""
        out["instruction"] = row.get("instruction") or ""
        out["sourceRefs"] = row.get("sourceRefs") or []
        out["omittedItems"] = omitted.get("items") or []
    return out


def from_json(value):
    if isinstance(value, dict):
        return value
    try:
        parsed = json.loads(str(value or "{}"))
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}
