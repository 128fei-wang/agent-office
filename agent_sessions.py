#!/usr/bin/env python3
"""Pure helpers for persistent coordinator agent sessions.

The module only parses bounded CLI output and builds validated resume
commands. It does not read files, inspect environment secrets, or execute
processes. Callers that launch agents remain responsible for process
lifecycle, timeouts, logging, and secret redaction.
"""
from __future__ import annotations

import json
import re
import shlex

import local_agents


SESSION_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{4,200}$")
_SESSION_ID_ALNUM_RE = re.compile(r"[A-Za-z0-9]")
_MAX_OUTPUT_CHARS = 4_000_000
_MAX_LINE_CHARS = 512_000
_MAX_LINES = 50_000
_MAX_ERROR_SCAN_CHARS = 2_000_000
_CLAUDE_PROMPT_RE = re.compile(
    r'(?<!\S)(?:-p|--print)\s+'
    r'(?:"\$AGENT_OFFICE_PROMPT"|\$AGENT_OFFICE_PROMPT)'
    r'(?=\s|$)'
)

_CLAUDE_INVALID_PHRASES = (
    "no conversation found",
    "session not found",
    "session does not exist",
    "session id not found",
    "no session found",
    "invalid session",
    "invalid session id",
    "conversation not found",
    "no conversation found for",
    "invalid conversation",
    "cannot resume session",
    "could not resume session",
    "unable to resume session",
    "failed to resume session",
    "cannot resume conversation",
    "could not resume conversation",
    "unable to resume conversation",
    "failed to resume conversation",
    "error resuming session",
    "error resuming conversation",
)

_CODEX_INVALID_PHRASES = (
    "session not found",
    "thread not found",
    "conversation not found",
    "no such session",
    "invalid session",
    "invalid thread",
    "cannot resume session",
    "cannot resume thread",
    "could not resume session",
    "could not resume thread",
    "unable to resume session",
    "unable to resume thread",
    "failed to resume session",
    "failed to resume thread",
    "error resuming session",
    "error resuming thread",
)


def is_valid_session_id(value) -> bool:
    """Return whether *value* is a safe, plausible opaque session id."""
    if not isinstance(value, str):
        return False
    if not SESSION_ID_RE.fullmatch(value):
        return False
    return bool(_SESSION_ID_ALNUM_RE.search(value))


def detect_kind(command) -> str:
    """Identify a built-in agent command shape, or return an empty string."""
    raw = command if isinstance(command, str) else str(command or "")
    if not raw:
        return ""
    try:
        kind = local_agents.agent_kind(raw, allow_coordinator=True)
    except Exception:
        return ""
    return str(kind or "")


def resume_supported(kind) -> bool:
    """Only the built-in Claude coordinator command is enabled for resume.

    Codex CLI exposes ``codex exec resume`` with an explicit session id, but
    the current built-in coordinator command intentionally stays on plain
    output: changing it to JSONL would alter existing coordinator text
    parsing, and the real CLI event shape has not been exercised in tests.
    """
    return str(kind or "").strip().lower() == "claude"


def _iter_bounded_json_objects(output):
    if output is None:
        return
    raw = output if isinstance(output, str) else str(output)
    if len(raw) > _MAX_OUTPUT_CHARS:
        raw = raw[:_MAX_OUTPUT_CHARS]
    raw = raw.replace("\r\n", "\n").replace("\r", "\n")
    seen = 0
    for line in raw.split("\n"):
        seen += 1
        if seen > _MAX_LINES:
            break
        if not line or len(line) > _MAX_LINE_CHARS:
            continue
        stripped = line.strip()
        if not stripped.startswith("{"):
            continue
        try:
            obj = json.loads(stripped)
        except (TypeError, ValueError, RecursionError):
            continue
        if isinstance(obj, dict):
            yield obj


def _candidate_values(kind, obj):
    if kind == "claude":
        if "session_id" in obj:
            yield obj.get("session_id")
        return
    if kind != "codex":
        return
    if obj.get("type") == "thread.started":
        yield obj.get("thread_id")
        yield obj.get("session_id")
        yield obj.get("conversation_id")
        thread = obj.get("thread")
        if isinstance(thread, dict):
            yield thread.get("id")
            yield thread.get("thread_id")
        return
    yield obj.get("thread_id")
    yield obj.get("session_id")
    yield obj.get("conversation_id")


def extract_session_id(kind, output, old_session_id="") -> str:
    """Extract a valid session id from bounded structured CLI output.

    The first valid id is remembered. When an older id is supplied, the first
    different valid id wins so a resumed turn can rotate to a new session.
    Malformed lines, non-JSON noise, truncation, and unsafe ids are ignored.
    """
    kind = str(kind or "").strip().lower()
    if kind not in ("claude", "codex"):
        return ""
    old = old_session_id if isinstance(old_session_id, str) else ""
    first_valid = ""
    for obj in _iter_bounded_json_objects(output):
        for candidate in _candidate_values(kind, obj):
            if not is_valid_session_id(candidate):
                continue
            if not first_valid:
                first_valid = candidate
            if candidate != old:
                return candidate
    return first_valid


def build_resume_command(kind, command, session_id) -> str:
    """Return a resume command, or ``""`` when resume cannot be used safely.

    Only the built-in Claude coordinator stream-json shape is rewritten. The
    prompt variable is preserved verbatim so shell expansion and built-in
    command detection continue to work. No untrusted text is interpolated:
    the id must pass the strict allow-list and is still shell-quoted.
    """
    raw = command if isinstance(command, str) else str(command or "")
    kind = str(kind or "").strip().lower()
    if not raw or kind != "claude" or not resume_supported(kind):
        return ""
    if not is_valid_session_id(session_id):
        return ""
    if detect_kind(raw) != "claude":
        return ""
    try:
        tokens = shlex.split(raw, posix=True)
    except ValueError:
        return ""
    if "$AGENT_OFFICE_PROMPT" not in tokens:
        return ""
    if not ("-p" in tokens or "--print" in tokens):
        return ""
    output_format = ""
    for index, token in enumerate(tokens):
        if token == "--output-format" and index + 1 < len(tokens):
            output_format = tokens[index + 1]
            break
        if token.startswith("--output-format="):
            output_format = token.split("=", 1)[1]
            break
    if output_format != "stream-json":
        return ""
    for token in tokens:
        if (token in ("--resume", "-r", "--session-id") or
                token.startswith("--resume=") or
                token.startswith("--session-id=")):
            return ""
    match = _CLAUDE_PROMPT_RE.search(raw)
    if not match:
        return ""
    quoted = shlex.quote(session_id)
    return raw[:match.end()] + " --resume " + quoted + raw[match.end():]


def session_invalid_error(kind, output) -> bool:
    """Recognize conservative session-missing/resume-failed errors only."""
    kind = str(kind or "").strip().lower()
    if kind not in ("claude", "codex") or output is None:
        return False
    raw = output if isinstance(output, str) else str(output)
    if len(raw) > _MAX_ERROR_SCAN_CHARS:
        half = _MAX_ERROR_SCAN_CHARS // 2
        raw = raw[:half] + "\n" + raw[-half:]
    lowered = raw.lower()
    phrases = (
        _CLAUDE_INVALID_PHRASES
        if kind == "claude" else _CODEX_INVALID_PHRASES
    )
    if any(phrase in lowered for phrase in phrases):
        return True
    if kind == "claude" and "--resume" in lowered:
        return any(marker in lowered for marker in (
            "failed", "error", "invalid", "not found", "does not exist",
            "cannot", "could not", "unable",
        ))
    return False


class SessionAdapter:
    """Small, deterministic adapter for one agent kind."""

    def __init__(self, kind):
        self.kind = str(kind or "").strip().lower()
        self.resume_supported = resume_supported(self.kind)

    def extract_session_id(self, output, old_session_id=""):
        return extract_session_id(
            self.kind, output, old_session_id=old_session_id)

    def build_resume_command(self, command, session_id):
        return build_resume_command(self.kind, command, session_id)

    def session_invalid_error(self, output):
        return session_invalid_error(self.kind, output)


_ADAPTERS = {
    "claude": SessionAdapter("claude"),
    "codex": SessionAdapter("codex"),
}


def get_adapter(kind):
    """Return a stable adapter for a supported agent kind, or ``None``."""
    normalized = str(kind or "").strip().lower()
    if normalized in _ADAPTERS:
        return _ADAPTERS[normalized]
    return None

